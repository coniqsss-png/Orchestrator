import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, nativeImage, Notification, shell, webContents } from "electron";
import {
  AGENT_ORDER,
  type AgentConfig,
  type AgentId,
  type AppPreferences,
  type AppStateSnapshot,
  type CreateGroupThreadInput,
  type LocalFileOpenRequest,
  type LocalFileRequest,
  type LocalFileWriteRequest,
  type ReasoningEffort,
  type SendMessageInput,
  type SlashCommand,
  type StreamEvent,
  type Thread,
  type WorkspaceSearchRequest,
} from "../shared/types";
import { AgentOrchestrator } from "./agents/registry";
import { AttachmentStore } from "./attachments/AttachmentStore";
import {
  openLocalTarget,
  readLocalTarget,
  searchWorkspaceContent,
  writeLocalFile,
} from "./files/LocalFileService";
import { GitService } from "./git/GitService";
import { PreviewService } from "./preview/PreviewService";
import { formatThreadAsMarkdown, LocalStore } from "./store/LocalStore";
import { TerminalService } from "./terminal/TerminalService";

const store = new LocalStore();
const gitService = new GitService();
const orchestrator = new AgentOrchestrator(store, gitService);
const attachmentStore = new AttachmentStore();
const previewService = new PreviewService();
const terminalService = new TerminalService();

function buildStateSnapshot(): AppStateSnapshot {
  const persisted = store.getData();
  return {
    workspaces: persisted.workspaces,
    threads: persisted.threads,
    agentConfigs: persisted.agentConfigs,
    agentDetections: orchestrator.getDetections(),
    activeRunThreadIds: orchestrator.getActiveThreadIds(),
    slashCommands: persisted.slashCommands,
    preferences: persisted.preferences,
  };
}

function broadcastToRenderers(event: StreamEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("orchestrator:stream-event", event);
    }
  }
}

function showDesktopNotificationIfUnfocused(summary: {
  threadId: string;
  workspaceName: string;
  title: string;
  kind: "completed" | "error" | "confirm";
  detail: string;
}): void {
  const prefs = store.getData().preferences;
  if (!prefs.desktopNotifications || !Notification.isSupported()) return;

  const mainWin = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed());
  if (mainWin && mainWin.isFocused()) return;

  const heading =
    summary.kind === "confirm"
      ? `待确认交接 · ${summary.workspaceName}`
      : summary.kind === "error"
        ? `执行出错 · ${summary.workspaceName}`
        : `任务已完成 · ${summary.workspaceName}`;

  const notification = new Notification({
    title: heading,
    subtitle: summary.title,
    body: summary.detail,
    silent: false,
  });

  notification.on("click", () => {
    const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed());
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send("orchestrator:stream-event", {
        type: "focus-thread",
        threadId: summary.threadId,
      } satisfies StreamEvent);
    }
  });

  notification.show();
}

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.resolve(__dirname, "../../build/icon.png"),
    path.resolve(process.resourcesPath || "", "icon.png"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function createMainWindow(): BrowserWindow {
  const appIconPath = resolveAppIconPath();
  const win = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#ffffff",
    title: "Orchestrator",
    ...(appIconPath ? { icon: appIconPath } : {}),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: process.platform === "darwin" ? { x: 16, y: 18 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
    },
  });

  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;

    const targetUrl = params.src ?? "";
    if (
      targetUrl &&
      targetUrl !== "about:blank" &&
      !/^https?:\/\//i.test(targetUrl)
    ) {
      event.preventDefault();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, "../renderer/index.html"));
  }

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle("orchestrator:get-state", async () => buildStateSnapshot());

  ipcMain.handle("orchestrator:rescan-agents", async () => orchestrator.detectAll());

  ipcMain.handle(
    "orchestrator:update-agent-config",
    async (_event, agentId: AgentId, patch: Partial<AgentConfig>) => {
      store.updateAgentConfig(agentId, patch);
      await orchestrator.detectOne(agentId);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:pick-workspace-folder", async () => {
    const focused = BrowserWindow.getFocusedWindow();
    const result = focused
      ? await dialog.showOpenDialog(focused, {
          title: "选择本地项目目录",
          properties: ["openDirectory", "createDirectory"],
        })
      : await dialog.showOpenDialog({
          title: "选择本地项目目录",
          properties: ["openDirectory", "createDirectory"],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle("orchestrator:add-workspace", async (_event, folderPath: string) => {
    store.addWorkspace(folderPath);
    return buildStateSnapshot();
  });

  ipcMain.handle("orchestrator:pick-images", async () => {
    const focused = BrowserWindow.getFocusedWindow();
    const options: Electron.OpenDialogOptions = {
      title: "选择图片",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    };
    const result = focused
      ? await dialog.showOpenDialog(focused, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    return attachmentStore.importFiles(result.filePaths);
  });

  ipcMain.handle("orchestrator:import-image-paths", async (_event, filePaths: string[]) =>
    attachmentStore.importFiles(filePaths),
  );

  ipcMain.handle("orchestrator:save-clipboard-image", async (_event, dataUrl: string, name?: string) =>
    attachmentStore.saveDataUrl(dataUrl, name),
  );

  ipcMain.handle("orchestrator:remove-workspace", async (_event, workspaceId: string) => {
    const threads = store.getData().threads.filter((item) => item.workspaceId === workspaceId);
    for (const thread of threads) {
      orchestrator.abortThread(thread.id);
    }
    store.removeWorkspace(workspaceId);
    return buildStateSnapshot();
  });

  ipcMain.handle(
    "orchestrator:create-thread",
    async (_event, workspaceId: string, agentId?: AgentId) => {
      const detections = orchestrator.getDetections();
      const chosenAgent =
        agentId ??
        AGENT_ORDER.find(
          (id) => store.getAgentConfig(id).enabled !== false && detections[id].status === "ready",
        ) ??
        AGENT_ORDER.find((id) => store.getAgentConfig(id).enabled !== false) ??
        "deepseek-harness";
      const thread = store.createThread(workspaceId, chosenAgent);
      return { state: buildStateSnapshot(), thread };
    },
  );

  ipcMain.handle(
    "orchestrator:create-group-thread",
    async (_event, input: CreateGroupThreadInput) => {
      const thread = store.createGroupThread(input);
      return { state: buildStateSnapshot(), thread };
    },
  );

  ipcMain.handle(
    "orchestrator:create-worktree-thread",
    async (_event, workspaceId: string, branchHint?: string) => {
      const workspace = store.getWorkspace(workspaceId);
      if (!workspace) {
        return { ok: false, error: "项目目录不存在。" };
      }
      const created = await gitService.createWorktree(workspace.path, branchHint);
      if (!created.ok || !created.worktreePath || !created.branch) {
        return { ok: false, error: created.error ?? "创建 Worktree 失败。" };
      }
      const detections = orchestrator.getDetections();
      const chosenAgent =
        AGENT_ORDER.find(
          (id) => store.getAgentConfig(id).enabled !== false && detections[id].status === "ready",
        ) ??
        AGENT_ORDER.find((id) => store.getAgentConfig(id).enabled !== false) ??
        "deepseek-harness";
      const thread = store.createThread(workspaceId, chosenAgent, {
        path: created.worktreePath,
        branch: created.branch,
      });
      return { ok: true, state: buildStateSnapshot(), thread };
    },
  );

  ipcMain.handle("orchestrator:merge-worktree-thread", async (_event, threadId: string) => {
    const thread = store.getThread(threadId);
    const workspace = thread ? store.getWorkspace(thread.workspaceId) : undefined;
    if (!thread || !workspace || !thread.worktreeBranch) {
      return { ok: false, error: "当前会话未绑定 Worktree 分支。", state: buildStateSnapshot() };
    }
    const result = await gitService.mergeWorktree(
      workspace.path,
      thread.worktreeBranch,
      thread.worktreePath,
    );
    return { ...result, state: buildStateSnapshot() };
  });

  ipcMain.handle("orchestrator:remove-worktree-thread", async (_event, threadId: string) => {
    const thread = store.getThread(threadId);
    const workspace = thread ? store.getWorkspace(thread.workspaceId) : undefined;
    if (!thread || !workspace || !thread.worktreePath) {
      return { ok: false, error: "当前会话未绑定 Worktree。", state: buildStateSnapshot() };
    }
    orchestrator.abortThread(threadId);
    terminalService.stop(thread.worktreePath);
    await previewService.stopDevServer(thread.worktreePath, false);
    const result = await gitService.removeWorktree(
      workspace.path,
      thread.worktreePath,
      thread.worktreeBranch,
    );
    if (result.ok) {
      store.clearThreadWorktree(threadId);
    }
    return { ...result, state: buildStateSnapshot() };
  });

  ipcMain.handle("orchestrator:rename-thread", async (_event, threadId: string, title: string) => {
    store.renameThread(threadId, title);
    return buildStateSnapshot();
  });

  ipcMain.handle(
    "orchestrator:update-thread-settings",
    async (
      _event,
      threadId: string,
      patch: Partial<
        Pick<
          Thread,
          | "workspaceId"
          | "title"
          | "mode"
          | "agentId"
          | "permissionMode"
          | "model"
          | "reasoningEffort"
          | "members"
          | "groupMode"
          | "groupTopic"
          | "groupMaxRounds"
          | "memberEfforts"
          | "autoRelayEnabled"
          | "relayMode"
          | "maxAutoRelays"
        >
      >,
    ) => {
      store.updateThreadSettings(threadId, patch);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:delete-thread", async (_event, threadId: string) => {
    const thread = store.getThread(threadId);
    const workspace = thread ? store.getWorkspace(thread.workspaceId) : undefined;
    orchestrator.abortThread(threadId);
    if (thread?.worktreePath && workspace) {
      terminalService.stop(thread.worktreePath);
      await previewService.stopDevServer(thread.worktreePath, false);
      await gitService.removeWorktree(workspace.path, thread.worktreePath, thread.worktreeBranch);
    }
    store.deleteThread(threadId);
    return buildStateSnapshot();
  });

  ipcMain.handle(
    "orchestrator:clear-thread-session",
    async (_event, threadId: string, agentId: AgentId, memberId?: string) => {
      store.clearThreadSession(threadId, agentId, memberId);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle(
    "orchestrator:compact-thread-session",
    async (_event, threadId: string, agentId: AgentId, memberId?: string, focusNote?: string) => {
      await orchestrator.compactThreadParticipant(threadId, agentId, memberId, focusNote);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:send-message", async (_event, input: SendMessageInput) =>
    orchestrator.sendMessage(input),
  );

  ipcMain.handle(
    "orchestrator:retry-turn",
    async (_event, threadId: string, turnId: string, options?: { rollbackCode?: boolean }) => {
      const result = await orchestrator.retryTurn(threadId, turnId, options);
      return { ...result, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle(
    "orchestrator:edit-and-resend-turn",
    async (
      _event,
      threadId: string,
      userTurnId: string,
      newPrompt: string,
      options?: { rollbackCode?: boolean },
    ) => {
      const result = await orchestrator.editAndResendTurn(threadId, userTurnId, newPrompt, options);
      return { ...result, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle(
    "orchestrator:fork-thread",
    async (_event, threadId: string, upToTurnId: string) => {
      const forked = store.forkThread(threadId, upToTurnId);
      if (!forked) {
        return { ok: false, error: "未找到要分叉的会话或消息轮次。" };
      }
      return { ok: true, thread: forked, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle("orchestrator:export-thread-markdown", async (_event, threadId: string) => {
    const thread = store.getThread(threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const workspace = store.getWorkspace(thread.workspaceId);
    const markdown = formatThreadAsMarkdown(thread, workspace?.name);
    const safeName =
      thread.title
        .replace(/[\\/:*?"<>|]/g, "-")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60) || "orchestrator-chat";
    const defaultPath = workspace
      ? path.join(workspace.path, `${safeName}.md`)
      : `${safeName}.md`;

    const focused = BrowserWindow.getFocusedWindow();
    const saveOptions: Electron.SaveDialogOptions = {
      title: "导出对话为 Markdown",
      defaultPath,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    };
    const dialogResult = focused
      ? await dialog.showSaveDialog(focused, saveOptions)
      : await dialog.showSaveDialog(saveOptions);

    if (dialogResult.canceled || !dialogResult.filePath) {
      return { ok: false, canceled: true };
    }
    try {
      fs.writeFileSync(dialogResult.filePath, markdown, "utf8");
      return { ok: true, filePath: dialogResult.filePath };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "写入 Markdown 文件失败",
      };
    }
  });

  ipcMain.handle(
    "orchestrator:continue-group-chat",
    async (_event, threadId: string, extraRounds?: number) =>
      orchestrator.continueGroupChat(threadId, extraRounds),
  );

  ipcMain.handle("orchestrator:abort-run", async (_event, threadId: string) => {
    orchestrator.abortThread(threadId);
  });

  ipcMain.handle(
    "orchestrator:confirm-pending-relay",
    async (
      _event,
      input: {
        threadId: string;
        extraNote?: string;
        overrideParticipantKey?: string;
        overrideEffort?: ReasoningEffort;
      },
    ) => orchestrator.confirmPendingRelay(input),
  );

  ipcMain.handle("orchestrator:cancel-pending-relay", async (_event, threadId: string) => {
    orchestrator.cancelPendingRelay(threadId);
    return buildStateSnapshot();
  });

  ipcMain.handle("orchestrator:git-status", async (_event, cwd: string) => gitService.getStatus(cwd));
  ipcMain.handle("orchestrator:git-diff", async (_event, cwd: string, filePath?: string, staged?: boolean) =>
    gitService.getDiff(cwd, filePath, staged),
  );
  ipcMain.handle("orchestrator:git-stage-file", async (_event, cwd: string, filePath: string) =>
    gitService.stageFile(cwd, filePath),
  );
  ipcMain.handle("orchestrator:git-unstage-file", async (_event, cwd: string, filePath: string) =>
    gitService.unstageFile(cwd, filePath),
  );
  ipcMain.handle("orchestrator:git-stage-all", async (_event, cwd: string) => gitService.stageAll(cwd));
  ipcMain.handle("orchestrator:git-commit", async (_event, cwd: string, message: string) =>
    gitService.commit(cwd, message),
  );
  ipcMain.handle("orchestrator:list-workspace-files", async (_event, cwd: string) =>
    gitService.listWorkspaceFiles(cwd),
  );
  ipcMain.handle(
    "orchestrator:get-checkpoint-diff",
    async (_event, cwd: string, beforeTree: string, afterTree?: string) =>
      gitService.getCheckpointDiff(cwd, beforeTree, afterTree),
  );
  ipcMain.handle(
    "orchestrator:rollback-checkpoint",
    async (_event, cwd: string, threadId: string, turnId: string, targetTree: string) => {
      const result = await gitService.rollbackToTree(cwd, targetTree);
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
      store.updateTurn(
        threadId,
        turnId,
        (turn) => {
          if (turn.checkpoint) {
            turn.checkpoint.rolledBackAt = new Date().toISOString();
          }
        },
        true,
      );
      return { ok: true, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle("orchestrator:terminal-start", async (_event, workspacePath: string) =>
    terminalService.start(workspacePath),
  );
  ipcMain.handle("orchestrator:terminal-write", async (_event, workspacePath: string, data: string) => {
    terminalService.write(workspacePath, data);
  });
  ipcMain.handle("orchestrator:terminal-stop", async (_event, workspacePath: string) => {
    terminalService.stop(workspacePath);
  });
  ipcMain.handle("orchestrator:terminal-clear", async (_event, workspacePath: string) => {
    terminalService.clear(workspacePath);
  });

  ipcMain.handle("orchestrator:update-preferences", async (_event, patch: Partial<AppPreferences>) => {
    store.updatePreferences(patch);
    return buildStateSnapshot();
  });

  ipcMain.handle("orchestrator:save-slash-commands", async (_event, commands: SlashCommand[]) => {
    store.saveSlashCommands(commands);
    return buildStateSnapshot();
  });

  ipcMain.handle(
    "orchestrator:update-workspace-rules",
    async (_event, workspaceId: string, rules: string, syncToAgentsMd?: boolean) => {
      store.updateWorkspaceRules(workspaceId, rules);
      if (syncToAgentsMd) {
        const ws = store.getWorkspace(workspaceId);
        if (ws && fs.existsSync(ws.path)) {
          fs.writeFileSync(path.join(ws.path, "AGENTS.md"), `${rules.trim()}\n`, "utf8");
        }
      }
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:read-workspace-rules-file", async (_event, workspacePath: string) => {
    const candidates = [
      { file: "AGENTS.md", full: path.join(workspacePath, "AGENTS.md") },
      { file: ".orchestrator/rules.md", full: path.join(workspacePath, ".orchestrator", "rules.md") },
      { file: "CLAUDE.md", full: path.join(workspacePath, "CLAUDE.md") },
    ];
    for (const item of candidates) {
      try {
        if (fs.existsSync(item.full) && fs.statSync(item.full).isFile()) {
          return { content: fs.readFileSync(item.full, "utf8"), source: item.file };
        }
      } catch {
        // ignore
      }
    }
    return { content: "", source: null };
  });

  ipcMain.handle("orchestrator:open-in-finder", async (_event, targetPath: string) => {
    shell.showItemInFolder(targetPath);
  });

  ipcMain.handle("orchestrator:open-in-terminal", async (_event, targetPath: string) => {
    if (process.platform === "darwin") {
      execFile("open", ["-a", "Terminal", targetPath]);
    } else {
      await shell.openPath(targetPath);
    }
  });

  ipcMain.handle("orchestrator:open-external-url", async (_event, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle("orchestrator:read-local-path", async (_event, input: LocalFileRequest) =>
    readLocalTarget(input),
  );

  ipcMain.handle("orchestrator:open-local-path", async (_event, input: LocalFileOpenRequest) =>
    openLocalTarget(input),
  );

  ipcMain.handle("orchestrator:write-local-file", async (_event, input: LocalFileWriteRequest) =>
    writeLocalFile(input),
  );

  ipcMain.handle(
    "orchestrator:search-workspace-content",
    async (_event, input: WorkspaceSearchRequest) => searchWorkspaceContent(input),
  );

  ipcMain.handle("orchestrator:preview-get-state", async (_event, workspacePath: string) =>
    previewService.getState(workspacePath),
  );

  ipcMain.handle(
    "orchestrator:preview-start",
    async (
      _event,
      input: { workspacePath: string; targetId?: string; cwd?: string; command?: string },
    ) => previewService.startDevServer(input),
  );

  ipcMain.handle("orchestrator:preview-stop", async (_event, workspacePath: string) =>
    previewService.stopDevServer(workspacePath),
  );

  ipcMain.handle(
    "orchestrator:preview-build",
    async (
      _event,
      input: { workspacePath: string; targetId?: string; cwd?: string; command?: string },
    ) => previewService.runBuild(input),
  );

  ipcMain.handle("orchestrator:preview-clear-logs", async (_event, workspacePath: string) =>
    previewService.clearLogs(workspacePath),
  );

  ipcMain.handle(
    "orchestrator:capture-webview",
    async (_event, guestWebContentsId: number, name?: string) => {
      const guest = webContents.fromId(guestWebContentsId);
      if (!guest || guest.isDestroyed()) {
        throw new Error("预览页面尚未加载完成，无法截图。");
      }
      const image = await guest.capturePage();
      const dataUrl = image.toDataURL();
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(11, 19);
      return attachmentStore.saveDataUrl(dataUrl, name || `preview-${timestamp}.png`);
    },
  );
}

app.setName("Orchestrator");

app.whenReady().then(() => {
  if (process.platform === "darwin" && !app.isPackaged) {
    const devIconPath = resolveAppIconPath();
    if (devIconPath) {
      const iconImg = nativeImage.createFromPath(devIconPath);
      if (!iconImg.isEmpty()) {
        app.dock?.setIcon(iconImg);
      }
    }
  }
  registerIpcHandlers();
  orchestrator.subscribe(broadcastToRenderers);
  orchestrator.onRunComplete(showDesktopNotificationIfUnfocused);
  previewService.subscribe((state) => {
    broadcastToRenderers({ type: "preview-updated", state });
  });
  terminalService.subscribe((event) => {
    broadcastToRenderers(event);
  });
  createMainWindow();
  void orchestrator.detectAll();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  orchestrator.abortAll();
  previewService.stopAll();
  terminalService.stopAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
