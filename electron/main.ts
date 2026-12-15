import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeImage, Notification, shell, webContents } from "electron";
import {
  AGENT_ORDER,
  type AgentConfig,
  type AgentId,
  type AppPreferences,
  type AppStateSnapshot,
  type CreateGroupThreadInput,
  type CreateLocalPluginInput,
  type ExportPluginBundleInput,
  type ExportPluginBundleResult,
  type GitCommitReviewToken,
  type LocalFileOpenRequest,
  type LocalFileRequest,
  type LocalFileWriteRequest,
  type PermissionMode,
  type PluginScope,
  type PluginSettingsMap,
  type ProbeExternalAdapterInput,
  type ProbeExternalAdapterResult,
  type ReadPluginEditableSourceInput,
  type ReadPluginEditableSourceResult,
  type ReasoningEffort,
  type SendMessageInput,
  type SlashCommand,
  type StreamEvent,
  type Thread,
  type WorktreeMergeReviewToken,
  type WorkspaceSearchRequest,
  type WorktreeSafetySummary,
} from "../shared/types";
import { AgentOrchestrator } from "./agents/registry";
import { AttachmentStore, MAX_ATTACHMENT_IMPORT_BATCH } from "./attachments/AttachmentStore";
import {
  openResolvedLocalTarget,
  readAuthorizedLocalTarget,
  resolveAuthorizedLocalTarget,
  searchWorkspaceContent,
  writeLocalFile,
} from "./files/LocalFileService";
import { expandHome } from "./files/localPathResolver";
import { readWorkspaceRulesFile, writeWorkspaceAgentsMd } from "./files/workspaceRules";
import { GitService } from "./git/GitService";
import { WorktreeWriteGate } from "./git/WorktreeWriteGate";
import { PluginService } from "./plugins/PluginService";
import { PreviewService } from "./preview/PreviewService";
import {
  filterAuthorizedImageImportPaths,
  isAuthorizedLocalTarget,
  isAuthorizedWorkspaceAddition,
  isAuthorizedWorkspaceDirectory,
  isOwnedWebviewGuest,
  sanitizeCaptureFileName,
  tryRealpath,
  UserAuthorizedPathSet,
  writeFileAtomically,
} from "./security/workspaceAccess";
import { formatThreadAsMarkdown, LocalStore } from "./store/LocalStore";
import { handleAuthorizedTerminalWrite, TerminalService } from "./terminal/TerminalService";

app.setName("Orchestrator");
const customDataDir = process.env.ORCHESTRATOR_DATA_DIR?.trim();
if (customDataDir) {
  app.setPath("userData", path.resolve(customDataDir));
}

// Acquire single-instance lock BEFORE loading or writing LocalStore/state.json
// so two GUI instances can never race on or overwrite the same persisted history.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.exit(0);
}

let store!: LocalStore;
let gitService!: GitService;
let pluginService!: PluginService;
let orchestrator!: AgentOrchestrator;
let attachmentStore!: AttachmentStore;
let previewService!: PreviewService;
let terminalService!: TerminalService;
let worktreeWriteGate!: WorktreeWriteGate;

if (hasSingleInstanceLock) {
  const customStatePath = customDataDir
    ? path.join(path.resolve(customDataDir), "state.json")
    : undefined;
  const customWorktreeDir = customDataDir
    ? path.join(path.resolve(customDataDir), "worktrees")
    : undefined;
  const customAttachmentsDir = customDataDir
    ? path.join(path.resolve(customDataDir), "attachments")
    : undefined;
  const customPluginsDir = customDataDir
    ? path.join(path.resolve(customDataDir), "plugins")
    : undefined;
  attachmentStore = new AttachmentStore(customAttachmentsDir);
  store = new LocalStore(customStatePath, {
    attachmentsDir: customAttachmentsDir,
    attachmentStore,
  });
  gitService = new GitService(customWorktreeDir);
  worktreeWriteGate = new WorktreeWriteGate();
  pluginService = new PluginService(store, { globalPluginsDir: customPluginsDir });
  orchestrator = new AgentOrchestrator(store, gitService, pluginService, worktreeWriteGate);
  previewService = new PreviewService();
  terminalService = new TerminalService();
}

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
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      try {
        win.webContents.send("orchestrator:stream-event", event);
      } catch {
        // Ignore teardown race if renderer webContents closes mid-broadcast
      }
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
  const prefs = store.getData({ includeAttachmentPreviews: false }).preferences;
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
    const win = BrowserWindow.getAllWindows().find(
      (item) => !item.isDestroyed() && !item.webContents.isDestroyed(),
    );
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        try {
          win.webContents.send("orchestrator:stream-event", {
            type: "focus-thread",
            threadId: summary.threadId,
          } satisfies StreamEvent);
        } catch {
          // Ignore teardown race if renderer webContents closes mid-focus
        }
      }
    }
  });

  notification.show();
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidAgentId(value: unknown): value is AgentId {
  return typeof value === "string" && AGENT_ORDER.includes(value as AgentId);
}

function isSafeExternalUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Paths the user explicitly selected via system dialogs (may be outside workspaces). */
const userAuthorizedExternalPaths = new UserAuthorizedPathSet();

function collectAuthorizedWorkspaceRoots(): string[] {
  const persisted = store.getData({ includeAttachmentPreviews: false });
  const allowedRoots: string[] = [];
  for (const ws of persisted.workspaces) {
    if (ws.path) allowedRoots.push(ws.path);
  }
  for (const thread of persisted.threads) {
    if (thread.worktreePath) allowedRoots.push(thread.worktreePath);
    for (const turn of thread.turns) {
      if (turn.parallelWorktree?.status === "active" && turn.parallelWorktree.path) {
        allowedRoots.push(turn.parallelWorktree.path);
      }
    }
  }
  return allowedRoots;
}

function isAuthorizedWorkspaceDir(targetDir: unknown): boolean {
  return isAuthorizedWorkspaceDirectory(targetDir, collectAuthorizedWorkspaceRoots());
}

function isValidPluginScope(value: unknown): value is PluginScope {
  return value === "global" || value === "workspace";
}

function resolveAuthorizedPluginWorkspacePath(
  workspacePath: unknown,
  requireWorkspace = false,
): { ok: true; workspacePath?: string } | { ok: false; error: string } {
  if (workspacePath === undefined || workspacePath === null || workspacePath === "") {
    if (requireWorkspace) {
      return { ok: false, error: "安全限制：工作区级插件操作需要指定已添加的工作区目录。" };
    }
    return { ok: true, workspacePath: undefined };
  }
  if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) {
    return { ok: false, error: "安全限制：工作区路径无效或不在已添加的工作区内。" };
  }
  return { ok: true, workspacePath };
}

function getLocalTargetAuthPolicy() {
  return {
    authorizedRoots: collectAuthorizedWorkspaceRoots(),
    userAuthorizedPaths: userAuthorizedExternalPaths,
  };
}

function isAuthorizedFilesystemPath(targetPath: unknown): boolean {
  if (!isNonEmptyString(targetPath)) return false;
  return isAuthorizedLocalTarget(
    targetPath,
    collectAuthorizedWorkspaceRoots(),
    userAuthorizedExternalPaths,
  );
}

function collectActiveParallelWorktreePaths(
  turns: Thread["turns"],
  parallelGroupId?: string,
): string[] {
  const paths: string[] = [];
  for (const turn of turns) {
    const wt = turn.parallelWorktree;
    if (!wt || wt.status !== "active" || !wt.path) continue;
    if (parallelGroupId && turn.parallelGroupId !== parallelGroupId) continue;
    paths.push(wt.path);
  }
  return paths;
}

async function disposeWorktreeServices(paths: Iterable<string>): Promise<void> {
  const seen = new Set<string>();
  for (const rawPath of paths) {
    if (!rawPath) continue;
    const normalized = path.resolve(rawPath);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    terminalService.dispose(normalized);
    await previewService.stopWorkspace(normalized);
  }
}

function resolveAppIconPath(): string | undefined {
  const candidates = [path.resolve(__dirname, "../../build/icon.png")];
  if (process.resourcesPath) {
    candidates.push(path.resolve(process.resourcesPath, "icon.png"));
  }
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
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: true,
    },
  });

  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete (webPreferences as Record<string, unknown>).preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;

    const targetUrl = params.src ?? "";
    if (targetUrl && targetUrl !== "about:blank" && !isSafeExternalUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  win.webContents.on("did-attach-webview", (_event, guest) => {
    guest.on("will-navigate", (navEvent, navUrl) => {
      if (navUrl !== "about:blank" && !isSafeExternalUrl(navUrl)) {
        navEvent.preventDefault();
      }
    });
    guest.on("will-redirect", (navEvent, navUrl) => {
      if (navUrl !== "about:blank" && !isSafeExternalUrl(navUrl)) {
        navEvent.preventDefault();
      }
    });
    guest.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url).catch(() => undefined);
      }
      return { action: "deny" };
    });
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url).catch(() => undefined);
    }
    return { action: "deny" };
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const rendererHtmlPath = path.join(__dirname, "../renderer/index.html");
  const rendererHtmlUrl = pathToFileURL(rendererHtmlPath).href;
  let allowedDevOrigin: string | null = null;
  if (devUrl) {
    try {
      allowedDevOrigin = new URL(devUrl).origin;
    } catch {
      allowedDevOrigin = null;
    }
  }

  // Prevent main privileged window from navigating away to untrusted origins or dropped files
  win.webContents.on("will-navigate", (event, url) => {
    if (allowedDevOrigin) {
      try {
        if (new URL(url).origin === allowedDevOrigin) return;
      } catch {
        // fall through to deny
      }
    } else if (
      url === rendererHtmlUrl ||
      url.startsWith(`${rendererHtmlUrl}#`) ||
      url.startsWith(`${rendererHtmlUrl}?`)
    ) {
      return;
    }
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url).catch(() => undefined);
    }
  });

  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(rendererHtmlPath);
  }

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle("orchestrator:get-state", async () => buildStateSnapshot());

  ipcMain.handle("orchestrator:rescan-agents", async () => orchestrator.detectAll());

  ipcMain.handle(
    "orchestrator:update-agent-config",
    async (_event, agentId: AgentId, patch: Partial<AgentConfig>) => {
      if (!isValidAgentId(agentId)) {
        throw new Error(`无效的智能体标识：${String(agentId)}`);
      }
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
    const picked = result.filePaths[0] ?? null;
    if (picked) {
      userAuthorizedExternalPaths.add(picked);
    }
    return picked;
  });

  ipcMain.handle("orchestrator:add-workspace", async (_event, folderPath: string) => {
    const existingPaths = store
      .getData({ includeAttachmentPreviews: false })
      .workspaces.map((ws) => ws.path);
    if (!isAuthorizedWorkspaceAddition(folderPath, existingPaths, userAuthorizedExternalPaths)) {
      throw new Error("安全限制：仅允许添加通过系统目录选择器授权的有效本地项目目录。");
    }
    store.addWorkspace(folderPath.trim());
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
    for (const filePath of result.filePaths) {
      userAuthorizedExternalPaths.add(filePath);
    }
    return attachmentStore.importFiles(result.filePaths);
  });

  ipcMain.handle("orchestrator:import-image-paths", async (_event, filePaths: string[]) => {
    const safePaths = filterAuthorizedImageImportPaths(
      filePaths,
      collectAuthorizedWorkspaceRoots(),
      userAuthorizedExternalPaths,
      MAX_ATTACHMENT_IMPORT_BATCH,
    );
    if (safePaths.length === 0) return [];
    return attachmentStore.importFiles(safePaths);
  });

  ipcMain.handle("orchestrator:save-clipboard-image", async (_event, dataUrl: string, name?: string) => {
    if (typeof dataUrl !== "string") {
      throw new Error("无效的图片数据。");
    }
    return attachmentStore.saveDataUrl(dataUrl, name);
  });

  ipcMain.handle(
    "orchestrator:remove-workspace",
    async (_event, workspaceId: string, options?: { force?: boolean; keepWorktrees?: boolean }) => {
      if (!isNonEmptyString(workspaceId)) {
        return { ok: false, error: "无效的工作区 ID。", state: buildStateSnapshot() };
      }
      const workspace = store.getWorkspace(workspaceId);
      const threads = store
        .getData({ includeAttachmentPreviews: false })
        .threads.filter((item) => item.workspaceId === workspaceId);
      const force = Boolean(options?.force);
      const keepWorktrees = Boolean(options?.keepWorktrees);

      const lockResult = orchestrator.tryAcquireThreadsForRemoval(
        threads.map((item) => item.id),
        "workspace",
      );
      if (!lockResult.ok) {
        return {
          ok: false,
          error: lockResult.error,
          state: buildStateSnapshot(),
        };
      }
      const lockedThreadIds = lockResult.lockedThreadIds;

      let removeLease: Awaited<ReturnType<WorktreeWriteGate["tryAcquireForPaths"]>> | undefined;
      try {
      if (!keepWorktrees) {
        const worktreeLockPaths = Array.from(
          new Set(
            threads.flatMap((item) => [
              ...collectActiveParallelWorktreePaths(item.turns),
              ...(item.worktreePath ? [item.worktreePath] : []),
            ]),
          ),
        );
        if (worktreeLockPaths.length > 0) {
          if (workspace?.path) {
            worktreeLockPaths.push(workspace.path);
          }
          removeLease = await worktreeWriteGate.tryAcquireForPaths(worktreeLockPaths, {
            kind: "worktree-remove",
            label: "移除工作区及关联 Worktree",
          });
          if (!removeLease.ok) {
            return {
              ok: false,
              code: "worktree_busy" as const,
              lockHolder: removeLease.holder,
              error: removeLease.error,
              state: buildStateSnapshot(),
            };
          }
        }
        if (!force) {
          const safetyItems: WorktreeSafetySummary[] = [];
          for (const thread of threads) {
            const parRisky = await orchestrator.inspectParallelWorktreesSafety(
              thread.turns,
              thread.worktreePath ?? workspace?.path,
            );
            safetyItems.push(...parRisky);
            if (thread.worktreePath && workspace) {
              const wtSafety = await gitService.inspectWorktreeSafety(
                workspace.path,
                thread.worktreePath,
                thread.worktreeBranch,
                {
                  baseBranch: thread.worktreeBaseBranch,
                  baseHead: thread.worktreeBaseHead,
                },
              );
              if (wtSafety.hasPotentialDataLoss) {
                safetyItems.push(wtSafety);
              }
            }
          }
          if (safetyItems.length > 0) {
            return {
              ok: false,
              requiresForce: true,
              safetyItems,
              error: `该工作区下有 ${safetyItems.length} 个 Worktree 含有未提交改动、未跟踪文件或未合入提交，已拦截移除。你可以选择保留磁盘上的 Worktree 分支，或确认后强制丢弃。`,
              state: buildStateSnapshot(),
            };
          }
        }

        const cleanupErrors: string[] = [];
        for (const thread of threads) {
          orchestrator.abortThread(thread.id);
          await disposeWorktreeServices([
            ...collectActiveParallelWorktreePaths(thread.turns),
            ...(thread.worktreePath ? [thread.worktreePath] : []),
          ]);
          const parRes = await orchestrator.cleanupParallelWorktreesForTurns(
            thread.turns,
            thread.worktreePath ?? workspace?.path,
            { force },
          );
          if (!parRes.ok && parRes.error) {
            cleanupErrors.push(parRes.error);
          }
          if (thread.worktreePath && workspace) {
            const wtRes = await gitService.removeWorktree(
              workspace.path,
              thread.worktreePath,
              thread.worktreeBranch,
              {
                force,
                baseBranch: thread.worktreeBaseBranch,
                baseHead: thread.worktreeBaseHead,
              },
            );
            if (!wtRes.ok && wtRes.error) {
              cleanupErrors.push(wtRes.error);
            }
          }
        }
        if (cleanupErrors.length > 0) {
          return {
            ok: false,
            error: `部分 Worktree 清理失败，已停止移除工作区以防失去追踪：${cleanupErrors.join("；")}`,
            state: buildStateSnapshot(),
          };
        }
      } else {
        for (const thread of threads) {
          orchestrator.abortThread(thread.id);
          await disposeWorktreeServices([
            ...collectActiveParallelWorktreePaths(thread.turns),
            ...(thread.worktreePath ? [thread.worktreePath] : []),
          ]);
        }
      }

      if (workspace) {
        terminalService.dispose(workspace.path);
        await previewService.stopWorkspace(workspace.path);
      }
      store.removeWorkspace(workspaceId);
      return { ok: true, state: buildStateSnapshot() };
      } finally {
        if (removeLease?.ok) {
          removeLease.lease.release();
        }
        for (const lockedId of lockedThreadIds) {
          orchestrator.endThreadMutation(lockedId);
        }
      }
    },
  );

  ipcMain.handle(
    "orchestrator:create-thread",
    async (_event, workspaceId: string, agentId?: AgentId) => {
      if (!isNonEmptyString(workspaceId)) {
        throw new Error("无效的工作区 ID。");
      }
      const detections = orchestrator.getDetections();
      const chosenAgent =
        (isValidAgentId(agentId) ? agentId : undefined) ??
        AGENT_ORDER.find(
          (id) => store.getAgentConfig(id).enabled !== false && detections[id]?.status === "ready",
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
      if (!input || !isNonEmptyString(input.workspaceId)) {
        throw new Error("无效的群聊创建参数。");
      }
      const thread = store.createGroupThread(input);
      return { state: buildStateSnapshot(), thread };
    },
  );

  ipcMain.handle(
    "orchestrator:create-worktree-thread",
    async (_event, workspaceId: string, branchHint?: string) => {
      const workspace = isNonEmptyString(workspaceId) ? store.getWorkspace(workspaceId) : undefined;
      if (!workspace) {
        return { ok: false, error: "项目目录不存在。" };
      }
      const headRef = await gitService.getHeadRef(workspace.path);
      const created = await gitService.createWorktree(
        workspace.path,
        branchHint,
        headRef.headSha ? { startPoint: headRef.headSha } : undefined,
      );
      if (!created.ok || !created.worktreePath || !created.branch) {
        return { ok: false, error: created.error ?? "创建 Worktree 失败。" };
      }
      try {
        const detections = orchestrator.getDetections();
        const chosenAgent =
          AGENT_ORDER.find(
            (id) => store.getAgentConfig(id).enabled !== false && detections[id]?.status === "ready",
          ) ??
          AGENT_ORDER.find((id) => store.getAgentConfig(id).enabled !== false) ??
          "deepseek-harness";
        const thread = store.createThread(workspaceId, chosenAgent, {
          path: created.worktreePath,
          branch: created.branch,
          ...(headRef.branch ? { baseBranch: headRef.branch } : {}),
          ...(headRef.headSha ? { baseHead: headRef.headSha } : {}),
        });
        return { ok: true, state: buildStateSnapshot(), thread };
      } catch (error) {
        await gitService
          .removeWorktree(workspace.path, created.worktreePath, created.branch)
          .catch(() => undefined);
        return {
          ok: false,
          error: error instanceof Error ? error.message : "创建 Worktree 会话失败。",
        };
      }
    },
  );

  ipcMain.handle(
    "orchestrator:prepare-worktree-merge-review",
    async (_event, threadId: string) => {
      if (!isNonEmptyString(threadId)) {
        return { ok: false, status: "error", error: "当前会话未绑定 Worktree 分支。" };
      }
      return orchestrator.prepareWorktreeMergeReview(threadId);
    },
  );

  ipcMain.handle(
    "orchestrator:merge-worktree-thread",
    async (_event, threadId: string, review?: WorktreeMergeReviewToken) => {
      if (!isNonEmptyString(threadId)) {
        return { ok: false, error: "当前会话未绑定 Worktree 分支。", state: buildStateSnapshot() };
      }
      const result = await orchestrator.mergeWorktreeThread(threadId, review);
      return { ...result, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle(
    "orchestrator:remove-worktree-thread",
    async (_event, threadId: string, options?: { force?: boolean }) => {
      const thread = isNonEmptyString(threadId) ? store.getThread(threadId) : undefined;
      const workspace = thread ? store.getWorkspace(thread.workspaceId) : undefined;
      if (!thread || !workspace || !thread.worktreePath) {
        return { ok: false, error: "当前会话未绑定 Worktree。", state: buildStateSnapshot() };
      }
      const force = Boolean(options?.force);
      const lockResult = orchestrator.tryAcquireThreadsForRemoval([threadId], "worktree");
      if (!lockResult.ok) {
        return {
          ok: false,
          error: lockResult.error,
          state: buildStateSnapshot(),
        };
      }
      let removeLease: Awaited<ReturnType<WorktreeWriteGate["tryAcquireForPaths"]>> | undefined;
      try {
        removeLease = await worktreeWriteGate.tryAcquireForPaths(
          [thread.worktreePath, workspace.path],
          {
            kind: "worktree-remove",
            label: "移除隔离工作树",
            threadId,
            threadTitle: thread.title,
          },
        );
        if (!removeLease.ok) {
          return {
            ok: false,
            code: "worktree_busy" as const,
            lockHolder: removeLease.holder,
            error: removeLease.error,
            state: buildStateSnapshot(),
          };
        }
        if (!force) {
          const safety = await gitService.inspectWorktreeSafety(
            workspace.path,
            thread.worktreePath,
            thread.worktreeBranch,
            {
              baseBranch: thread.worktreeBaseBranch,
              baseHead: thread.worktreeBaseHead,
            },
          );
          if (safety.hasPotentialDataLoss) {
            return {
              ok: false,
              requiresForce: true,
              safety,
              error:
                safety.warning ??
                "该 Worktree 包含未提交改动、未跟踪文件或未合入提交，默认已拦截清理。",
              state: buildStateSnapshot(),
            };
          }
        }
        orchestrator.abortThread(threadId);
        terminalService.dispose(thread.worktreePath);
        await previewService.stopWorkspace(thread.worktreePath);
        const result = await gitService.removeWorktree(
          workspace.path,
          thread.worktreePath,
          thread.worktreeBranch,
          {
            force,
            baseBranch: thread.worktreeBaseBranch,
            baseHead: thread.worktreeBaseHead,
          },
        );
        if (result.ok) {
          store.clearThreadWorktree(threadId);
        }
        return { ...result, state: buildStateSnapshot() };
      } finally {
        if (removeLease?.ok) {
          removeLease.lease.release();
        }
        orchestrator.endThreadMutation(threadId);
      }
    },
  );

  ipcMain.handle("orchestrator:rename-thread", async (_event, threadId: string, title: string) => {
    if (!isNonEmptyString(threadId) || typeof title !== "string") {
      return buildStateSnapshot();
    }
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
      if (!isNonEmptyString(threadId) || !patch || typeof patch !== "object" || Array.isArray(patch)) {
        return buildStateSnapshot();
      }
      orchestrator.updateThreadSettings(threadId, patch);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle(
    "orchestrator:delete-thread",
    async (_event, threadId: string, options?: { force?: boolean; keepWorktrees?: boolean }) => {
      if (!isNonEmptyString(threadId)) {
        return { ok: false, error: "无效的会话 ID。", state: buildStateSnapshot() };
      }
      const thread = store.getThread(threadId);
      const workspace = thread ? store.getWorkspace(thread.workspaceId) : undefined;
      const force = Boolean(options?.force);
      const keepWorktrees = Boolean(options?.keepWorktrees);

      const lockResult = orchestrator.tryAcquireThreadsForRemoval([threadId], "thread");
      if (!lockResult.ok) {
        return {
          ok: false,
          error: lockResult.error,
          state: buildStateSnapshot(),
        };
      }
      let removeLease: Awaited<ReturnType<WorktreeWriteGate["tryAcquireForPaths"]>> | undefined;
      try {
      if (thread && !keepWorktrees) {
        const worktreeLockPaths = Array.from(
          new Set([
            ...collectActiveParallelWorktreePaths(thread.turns),
            ...(thread.worktreePath ? [thread.worktreePath] : []),
          ]),
        );
        if (worktreeLockPaths.length > 0) {
          if (workspace?.path) {
            worktreeLockPaths.push(workspace.path);
          }
          removeLease = await worktreeWriteGate.tryAcquireForPaths(worktreeLockPaths, {
            kind: "worktree-remove",
            label: "删除会话及关联 Worktree",
            threadId,
            threadTitle: thread.title,
          });
          if (!removeLease.ok) {
            return {
              ok: false,
              code: "worktree_busy" as const,
              lockHolder: removeLease.holder,
              error: removeLease.error,
              state: buildStateSnapshot(),
            };
          }
        }
        if (!force) {
          const safetyItems: WorktreeSafetySummary[] = [];
          const parRisky = await orchestrator.inspectParallelWorktreesSafety(
            thread.turns,
            thread.worktreePath ?? workspace?.path,
          );
          safetyItems.push(...parRisky);
          if (thread.worktreePath && workspace) {
            const wtSafety = await gitService.inspectWorktreeSafety(
              workspace.path,
              thread.worktreePath,
              thread.worktreeBranch,
              {
                baseBranch: thread.worktreeBaseBranch,
                baseHead: thread.worktreeBaseHead,
              },
            );
            if (wtSafety.hasPotentialDataLoss) {
              safetyItems.push(wtSafety);
            }
          }
          if (safetyItems.length > 0) {
            return {
              ok: false,
              requiresForce: true,
              safetyItems,
              error:
                safetyItems.length === 1
                  ? (safetyItems[0]?.warning ??
                    "该会话关联的 Worktree 包含未提交或未合入改动，已拦截删除。")
                  : `该会话关联的 ${safetyItems.length} 个 Worktree 包含未提交改动、未跟踪文件或未合入提交，已拦截删除。`,
              state: buildStateSnapshot(),
            };
          }
        }

        orchestrator.abortThread(threadId);
        await disposeWorktreeServices([
          ...collectActiveParallelWorktreePaths(thread.turns),
          ...(thread.worktreePath ? [thread.worktreePath] : []),
        ]);
        const cleanupErrors: string[] = [];
        const parRes = await orchestrator.cleanupParallelWorktreesForTurns(
          thread.turns,
          thread.worktreePath ?? workspace?.path,
          { force },
        );
        if (!parRes.ok && parRes.error) {
          cleanupErrors.push(parRes.error);
        }
        if (thread.worktreePath && workspace) {
          const wtRes = await gitService.removeWorktree(
            workspace.path,
            thread.worktreePath,
            thread.worktreeBranch,
            {
              force,
              baseBranch: thread.worktreeBaseBranch,
              baseHead: thread.worktreeBaseHead,
            },
          );
          if (!wtRes.ok && wtRes.error) {
            cleanupErrors.push(wtRes.error);
          }
        }
        if (cleanupErrors.length > 0) {
          return {
            ok: false,
            error: `清理关联 Worktree 失败，已保留会话记录以免代码失去追踪：${cleanupErrors.join("；")}`,
            state: buildStateSnapshot(),
          };
        }
      } else {
        orchestrator.abortThread(threadId);
        if (thread) {
          await disposeWorktreeServices([
            ...collectActiveParallelWorktreePaths(thread.turns),
            ...(thread.worktreePath ? [thread.worktreePath] : []),
          ]);
        }
      }

      store.deleteThread(threadId);
      return { ok: true, state: buildStateSnapshot() };
      } finally {
        if (removeLease?.ok) {
          removeLease.lease.release();
        }
        orchestrator.endThreadMutation(threadId);
      }
    },
  );

  ipcMain.handle(
    "orchestrator:clear-thread-session",
    async (_event, threadId: string, agentId: AgentId, memberId?: string) => {
      if (!isNonEmptyString(threadId) || !isValidAgentId(agentId)) {
        return buildStateSnapshot();
      }
      store.clearThreadSession(threadId, agentId, memberId);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle(
    "orchestrator:compact-thread-session",
    async (_event, threadId: string, agentId: AgentId, memberId?: string, focusNote?: string) => {
      if (!isNonEmptyString(threadId) || !isValidAgentId(agentId)) {
        throw new Error("无效的会话或智能体参数，无法压缩上下文。");
      }
      const result = await orchestrator.compactThreadParticipant(
        threadId,
        agentId,
        typeof memberId === "string" && memberId.trim() ? memberId : undefined,
        typeof focusNote === "string" ? focusNote : undefined,
      );
      if (!result.ok || !result.compacted) {
        throw new Error(result.error ?? "智能上下文压缩未完成，请稍后重试。");
      }
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:send-message", async (_event, input: SendMessageInput) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || !isNonEmptyString(input.threadId)) {
      return { ok: false, error: "消息发送参数无效。" };
    }
    return orchestrator.sendMessage(input);
  });

  ipcMain.handle(
    "orchestrator:retry-turn",
    async (
      _event,
      threadId: string,
      turnId: string,
      options?: { rollbackCode?: boolean; onBusy?: "reject" | "wait" },
    ) => {
      if (!isNonEmptyString(threadId) || !isNonEmptyString(turnId)) {
        return { ok: false, error: "重试参数无效。", state: buildStateSnapshot() };
      }
      const safeOptions =
        options && typeof options === "object"
          ? {
              rollbackCode: Boolean(options.rollbackCode),
              ...(options.onBusy === "wait" ? { onBusy: "wait" as const } : {}),
            }
          : undefined;
      const result = await orchestrator.retryTurn(threadId, turnId, safeOptions);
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
      options?: { rollbackCode?: boolean; onBusy?: "reject" | "wait" },
    ) => {
      if (
        !isNonEmptyString(threadId) ||
        !isNonEmptyString(userTurnId) ||
        typeof newPrompt !== "string"
      ) {
        return { ok: false, error: "编辑重发参数无效。", state: buildStateSnapshot() };
      }
      const safeOptions =
        options && typeof options === "object"
          ? {
              rollbackCode: Boolean(options.rollbackCode),
              ...(options.onBusy === "wait" ? { onBusy: "wait" as const } : {}),
            }
          : undefined;
      const result = await orchestrator.editAndResendTurn(
        threadId,
        userTurnId,
        newPrompt,
        safeOptions,
      );
      return { ...result, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle(
    "orchestrator:fork-thread",
    async (_event, threadId: string, upToTurnId: string) => {
      if (!isNonEmptyString(threadId) || !isNonEmptyString(upToTurnId)) {
        return { ok: false, error: "分叉参数无效。" };
      }
      const forked = store.forkThread(threadId, upToTurnId);
      if (!forked) {
        return { ok: false, error: "未找到要分叉的会话或消息轮次。" };
      }
      return { ok: true, thread: forked, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle("orchestrator:export-thread-markdown", async (_event, threadId: string) => {
    if (!isNonEmptyString(threadId)) {
      return { ok: false, error: "无效的会话 ID。" };
    }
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
    const exportDir = path.dirname(dialogResult.filePath);
    let exportLease: Awaited<ReturnType<WorktreeWriteGate["tryAcquireForPaths"]>> | undefined;
    if (isAuthorizedWorkspaceDir(exportDir)) {
      exportLease = await worktreeWriteGate.tryAcquireForPaths([dialogResult.filePath], {
        kind: "file-save",
        label: "导出 Markdown",
        threadId,
        threadTitle: thread.title,
      });
      if (!exportLease.ok) {
        return { ok: false, error: exportLease.error };
      }
    }
    try {
      writeFileAtomically(dialogResult.filePath, markdown);
      return { ok: true, filePath: dialogResult.filePath };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "写入 Markdown 文件失败",
      };
    } finally {
      if (exportLease?.ok) {
        exportLease.lease.release();
      }
    }
  });

  ipcMain.handle(
    "orchestrator:continue-group-chat",
    async (
      _event,
      threadId: string,
      extraRounds?: number,
      options?: { onBusy?: "reject" | "wait" },
    ) => {
      if (!isNonEmptyString(threadId)) {
        return { ok: false, error: "无效的群聊会话 ID。" };
      }
      const safeExtraRounds =
        typeof extraRounds === "number" && Number.isFinite(extraRounds)
          ? Math.floor(extraRounds)
          : undefined;
      const safeOptions =
        options && typeof options === "object" && options.onBusy === "wait"
          ? { onBusy: "wait" as const }
          : undefined;
      return orchestrator.continueGroupChat(threadId, safeExtraRounds, safeOptions);
    },
  );

  ipcMain.handle("orchestrator:abort-run", async (_event, threadId: string) => {
    if (!isNonEmptyString(threadId)) return;
    orchestrator.abortThread(threadId);
  });

  ipcMain.handle("orchestrator:cancel-worktree-waiter", async (_event, waiterId: string) => {
    if (!isNonEmptyString(waiterId)) {
      return { ok: false, canceled: false };
    }
    return { ok: true, canceled: orchestrator.cancelWorktreeWaiter(waiterId) };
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
        overridePermissionMode?: PermissionMode;
        onBusy?: "reject" | "wait";
      },
    ) => {
      if (!input || typeof input !== "object" || !isNonEmptyString(input.threadId)) {
        return { ok: false, error: "交接确认参数无效。" };
      }
      return orchestrator.confirmPendingRelay(input);
    },
  );

  ipcMain.handle("orchestrator:cancel-pending-relay", async (_event, threadId: string) => {
    if (!isNonEmptyString(threadId)) {
      return buildStateSnapshot();
    }
    orchestrator.cancelPendingRelay(threadId);
    return buildStateSnapshot();
  });

  ipcMain.handle(
    "orchestrator:prepare-parallel-adoption-review",
    async (_event, threadId: string, turnId: string) => {
      if (!isNonEmptyString(threadId) || !isNonEmptyString(turnId)) {
        return { ok: false, status: "error", error: "采纳方案参数无效。" };
      }
      return orchestrator.prepareParallelAdoptionReview(threadId, turnId);
    },
  );

  ipcMain.handle(
    "orchestrator:adopt-parallel-worktree",
    async (_event, threadId: string, turnId: string, review?: WorktreeMergeReviewToken) => {
      if (!isNonEmptyString(threadId) || !isNonEmptyString(turnId)) {
        return { ok: false, error: "采纳方案参数无效。" };
      }
      const winnerWtPath = store
        .getThread(threadId)
        ?.turns.find((t) => t.id === turnId)
        ?.parallelWorktree?.path;
      const result = await orchestrator.adoptParallelWorktree(threadId, turnId, review);
      if (result.ok && winnerWtPath) {
        await disposeWorktreeServices([winnerWtPath]);
      }
      return { ...result, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle(
    "orchestrator:discard-parallel-worktrees",
    async (_event, threadId: string, parallelGroupId: string, options?: { force?: boolean }) => {
      if (!isNonEmptyString(threadId) || !isNonEmptyString(parallelGroupId)) {
        return { ok: false, error: "清理对比分支参数无效。" };
      }
      const preThread = store.getThread(threadId);
      const preActivePaths = preThread
        ? collectActiveParallelWorktreePaths(preThread.turns, parallelGroupId)
        : [];
      const result = await orchestrator.discardParallelWorktrees(
        threadId,
        parallelGroupId,
        options,
      );
      if (preActivePaths.length > 0) {
        const postThread = store.getThread(threadId);
        const remainingActive = new Set(
          postThread
            ? collectActiveParallelWorktreePaths(postThread.turns, parallelGroupId).map((p) =>
                path.resolve(p),
              )
            : [],
        );
        const disposedPaths = preActivePaths.filter((p) => !remainingActive.has(path.resolve(p)));
        await disposeWorktreeServices(disposedPaths);
      }
      return { ...result, state: buildStateSnapshot() };
    },
  );

  ipcMain.handle("orchestrator:git-status", async (_event, cwd: string) => {
    if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) {
      return { isGitRepo: false, branch: "", ahead: 0, behind: 0, files: [], headSummary: "" };
    }
    return gitService.getStatus(cwd);
  });
  ipcMain.handle("orchestrator:git-diff", async (_event, cwd: string, filePath?: string, staged?: boolean) => {
    if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) return "";
    return gitService.getDiff(cwd, filePath, staged);
  });
  ipcMain.handle("orchestrator:git-stage-file", async (_event, cwd: string, filePath: string) => {
    if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) {
      return { isGitRepo: false, branch: "", ahead: 0, behind: 0, files: [], headSummary: "" };
    }
    const acquired = await worktreeWriteGate.tryAcquireForPaths([cwd], {
      kind: "git-stage",
      label: "暂存文件",
    });
    if (!acquired.ok) throw new Error(acquired.error);
    try {
      return await gitService.stageFile(cwd, filePath);
    } finally {
      acquired.lease.release();
    }
  });
  ipcMain.handle("orchestrator:git-unstage-file", async (_event, cwd: string, filePath: string) => {
    if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) {
      return { isGitRepo: false, branch: "", ahead: 0, behind: 0, files: [], headSummary: "" };
    }
    const acquired = await worktreeWriteGate.tryAcquireForPaths([cwd], {
      kind: "git-stage",
      label: "取消暂存文件",
    });
    if (!acquired.ok) throw new Error(acquired.error);
    try {
      return await gitService.unstageFile(cwd, filePath);
    } finally {
      acquired.lease.release();
    }
  });
  ipcMain.handle("orchestrator:git-stage-all", async (_event, cwd: string) => {
    if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) {
      return { isGitRepo: false, branch: "", ahead: 0, behind: 0, files: [], headSummary: "" };
    }
    const acquired = await worktreeWriteGate.tryAcquireForPaths([cwd], {
      kind: "git-stage",
      label: "全部暂存",
    });
    if (!acquired.ok) throw new Error(acquired.error);
    try {
      return await gitService.stageAll(cwd);
    } finally {
      acquired.lease.release();
    }
  });
  ipcMain.handle(
    "orchestrator:git-commit",
    async (_event, cwd: string, message: string, review?: GitCommitReviewToken) => {
      if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) {
        return { ok: false, error: "安全限制：仅允许在已添加的工作区目录内执行 Git 提交。" };
      }
      const acquired = await worktreeWriteGate.tryAcquireForPaths([cwd], {
        kind: "git-commit",
        label: "Git 提交",
      });
      if (!acquired.ok) {
        return {
          ok: false,
          code: "worktree_busy" as const,
          lockHolder: acquired.holder,
          error: acquired.error,
        };
      }
      try {
        return await gitService.commit(cwd, message, review);
      } finally {
        acquired.lease.release();
      }
    },
  );
  ipcMain.handle("orchestrator:list-workspace-files", async (_event, cwd: string) => {
    if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) return [];
    return gitService.listWorkspaceFiles(cwd);
  });
  ipcMain.handle(
    "orchestrator:get-checkpoint-diff",
    async (_event, cwd: string, beforeTree: string, afterTree?: string) => {
      if (!isNonEmptyString(cwd) || !isAuthorizedWorkspaceDir(cwd)) return "";
      return gitService.getCheckpointDiff(cwd, beforeTree, afterTree);
    },
  );
  ipcMain.handle(
    "orchestrator:rollback-checkpoint",
    async (_event, threadId: string, turnId: string) => {
      if (!isNonEmptyString(threadId) || !isNonEmptyString(turnId)) {
        return { ok: false, error: "检查点回滚参数无效。" };
      }
      const result = await orchestrator.rollbackToCheckpoint(threadId, turnId);
      return result.ok ? { ...result, state: buildStateSnapshot() } : result;
    },
  );

  ipcMain.handle("orchestrator:terminal-start", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) {
      return { running: false, buffer: "" };
    }
    return terminalService.start(workspacePath);
  });
  ipcMain.handle("orchestrator:terminal-write", async (_event, workspacePath: string, data: string) => {
    if (!isNonEmptyString(workspacePath) || typeof data !== "string") return;
    handleAuthorizedTerminalWrite(terminalService, workspacePath, data, isAuthorizedWorkspaceDir);
  });
  ipcMain.handle("orchestrator:terminal-stop", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) return;
    terminalService.stop(workspacePath);
  });
  ipcMain.handle("orchestrator:terminal-clear", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) return;
    terminalService.clear(workspacePath);
  });

  ipcMain.handle("orchestrator:update-preferences", async (_event, patch: Partial<AppPreferences>) => {
    if (patch && typeof patch === "object" && !Array.isArray(patch)) {
      store.updatePreferences(patch);
    }
    return buildStateSnapshot();
  });

  ipcMain.handle("orchestrator:save-slash-commands", async (_event, commands: SlashCommand[]) => {
    if (Array.isArray(commands)) {
      store.saveSlashCommands(commands);
    }
    return buildStateSnapshot();
  });

  ipcMain.handle(
    "orchestrator:update-workspace-rules",
    async (_event, workspaceId: string, rules: string, syncToAgentsMd?: boolean) => {
      if (!isNonEmptyString(workspaceId)) {
        return buildStateSnapshot();
      }
      const safeRules = typeof rules === "string" ? rules : "";
      if (syncToAgentsMd) {
        const ws = store.getWorkspace(workspaceId);
        if (ws && fs.existsSync(ws.path)) {
          const acquired = await worktreeWriteGate.tryAcquireForPaths([ws.path], {
            kind: "rules-sync",
            label: "同步 AGENTS.md",
          });
          if (!acquired.ok) {
            throw new Error(acquired.error);
          }
          try {
            store.updateWorkspaceRules(workspaceId, safeRules);
            writeWorkspaceAgentsMd(ws.path, safeRules);
          } finally {
            acquired.lease.release();
          }
          return buildStateSnapshot();
        }
      }
      store.updateWorkspaceRules(workspaceId, safeRules);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:read-workspace-rules-file", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) {
      return { content: "", source: null };
    }
    return readWorkspaceRulesFile(workspacePath);
  });

  ipcMain.handle("orchestrator:open-in-finder", async (_event, targetPath: string) => {
    if (!isNonEmptyString(targetPath) || !isAuthorizedFilesystemPath(targetPath)) return;
    const realTarget = tryRealpath(targetPath);
    if (!realTarget) return;
    shell.showItemInFolder(realTarget);
  });

  ipcMain.handle("orchestrator:open-in-terminal", async (_event, targetPath: string) => {
    if (!isNonEmptyString(targetPath) || !isAuthorizedFilesystemPath(targetPath)) return;
    const realResolved = tryRealpath(targetPath);
    if (!realResolved) return;
    let targetDir = realResolved;
    try {
      const stat = fs.statSync(realResolved);
      if (!stat.isDirectory()) {
        targetDir = path.dirname(realResolved);
      }
    } catch {
      return;
    }
    if (process.platform === "darwin") {
      await new Promise<void>((resolve) => {
        execFile("open", ["-a", "Terminal", targetDir], { timeout: 10_000 }, () => resolve());
      });
    } else {
      await shell.openPath(targetDir);
    }
  });

  ipcMain.handle("orchestrator:open-external-url", async (_event, url: string) => {
    if (isSafeExternalUrl(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle("orchestrator:read-local-path", async (_event, input: LocalFileRequest) => {
    return readAuthorizedLocalTarget(input, getLocalTargetAuthPolicy());
  });

  ipcMain.handle("orchestrator:open-local-path", async (_event, input: LocalFileOpenRequest) => {
    const resolution = resolveAuthorizedLocalTarget(input, getLocalTargetAuthPolicy(), "open");
    if (!resolution.ok) {
      return { ok: false, error: resolution.error };
    }
    return openResolvedLocalTarget(resolution.realPath, input);
  });

  ipcMain.handle("orchestrator:write-local-file", async (_event, input: LocalFileWriteRequest) => {
    if (!input || !isNonEmptyString(input.targetPath) || typeof input.content !== "string") {
      return { ok: false, error: "保存文件参数无效。" };
    }
    if (!isAuthorizedWorkspaceDir(input.cwd)) {
      return {
        ok: false,
        error: "安全限制：仅允许在已添加的工作区目录内保存文件。",
      };
    }
    const cleanedTarget = expandHome(input.targetPath.trim().replace(/^file:\/\//i, ""));
    const lockTarget = path.isAbsolute(cleanedTarget)
      ? path.resolve(cleanedTarget)
      : input.cwd
        ? path.resolve(input.cwd, cleanedTarget.replace(/^\.\//, ""))
        : path.resolve(cleanedTarget);
    const lockPaths = input.cwd
      ? [
          input.cwd,
          ...(isAuthorizedWorkspaceDir(path.dirname(lockTarget)) ? [lockTarget] : []),
        ]
      : [lockTarget];
    const acquired = await worktreeWriteGate.tryAcquireForPaths(lockPaths, {
      kind: "file-save",
      label: "保存文件",
    });
    if (!acquired.ok) {
      return {
        ok: false,
        code: "worktree_busy" as const,
        lockHolder: acquired.holder,
        error: acquired.error,
      };
    }
    try {
      return writeLocalFile(input);
    } finally {
      acquired.lease.release();
    }
  });

  ipcMain.handle(
    "orchestrator:search-workspace-content",
    async (_event, input: WorkspaceSearchRequest) => {
      if (!input || !isNonEmptyString(input.cwd) || !isAuthorizedWorkspaceDir(input.cwd)) {
        return { ok: false, matches: [], error: "工作区目录无效或不在已添加的工作区内。" };
      }
      return searchWorkspaceContent(input);
    },
  );

  ipcMain.handle("orchestrator:preview-get-state", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) {
      throw new Error("无效的工作区路径，或不在已添加的工作区内。");
    }
    return previewService.getState(workspacePath);
  });

  ipcMain.handle(
    "orchestrator:preview-start",
    async (
      _event,
      input: { workspacePath: string; targetId?: string; cwd?: string; command?: string },
    ) => {
      if (!input || !isNonEmptyString(input.workspacePath) || !isAuthorizedWorkspaceDir(input.workspacePath)) {
        throw new Error("无效的预览启动参数，或不在已添加的工作区内。");
      }
      return previewService.startDevServer(input);
    },
  );

  ipcMain.handle("orchestrator:preview-stop", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) {
      throw new Error("无效的工作区路径，或不在已添加的工作区内。");
    }
    return previewService.stopDevServer(workspacePath);
  });

  ipcMain.handle(
    "orchestrator:preview-build",
    async (
      _event,
      input: { workspacePath: string; targetId?: string; cwd?: string; command?: string },
    ) => {
      if (!input || !isNonEmptyString(input.workspacePath) || !isAuthorizedWorkspaceDir(input.workspacePath)) {
        throw new Error("无效的编译参数，或不在已添加的工作区内。");
      }
      return previewService.runBuild(input);
    },
  );

  ipcMain.handle("orchestrator:preview-clear-logs", async (_event, workspacePath: string) => {
    if (!isNonEmptyString(workspacePath) || !isAuthorizedWorkspaceDir(workspacePath)) {
      throw new Error("无效的工作区路径，或不在已添加的工作区内。");
    }
    return previewService.clearLogs(workspacePath);
  });

  ipcMain.handle(
    "orchestrator:capture-webview",
    async (event, guestWebContentsId: number, name?: string) => {
      if (
        typeof guestWebContentsId !== "number" ||
        !Number.isInteger(guestWebContentsId) ||
        guestWebContentsId <= 0
      ) {
        throw new Error("预览页面标识无效，无法截图。");
      }
      const guest = webContents.fromId(guestWebContentsId);
      if (!isOwnedWebviewGuest(guest, event.sender)) {
        throw new Error("预览页面尚未加载完成或无权访问，无法截图。");
      }
      const image = await guest!.capturePage();
      if (image.isEmpty()) {
        throw new Error("预览页面尚未渲染内容，无法截图。");
      }
      const dataUrl = image.toDataURL();
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(11, 19);
      const safeName = sanitizeCaptureFileName(name, `preview-${timestamp}.png`);
      return attachmentStore.saveDataUrl(dataUrl, safeName);
    },
  );

  // ============================================================================
  // Plugin Library & External Plugin SDK IPCs
  // ============================================================================

  ipcMain.handle("orchestrator:plugins-get-snapshot", async (_event, workspacePath?: string) => {
    const wsCheck = resolveAuthorizedPluginWorkspacePath(workspacePath, false);
    if (!wsCheck.ok) {
      throw new Error(wsCheck.error);
    }
    return pluginService.getSnapshot(wsCheck.workspacePath);
  });

  ipcMain.handle("orchestrator:plugins-rescan", async (_event, workspacePath?: string) => {
    const wsCheck = resolveAuthorizedPluginWorkspacePath(workspacePath, false);
    if (!wsCheck.ok) {
      throw new Error(wsCheck.error);
    }
    return pluginService.rescan(wsCheck.workspacePath);
  });

  ipcMain.handle(
    "orchestrator:plugins-toggle",
    async (_event, input: { pluginId: string; enabled: boolean; workspacePath?: string }) => {
      if (!input || !isNonEmptyString(input.pluginId)) {
        return { ok: false, error: "无效的插件 ID。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(input.workspacePath, false);
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      return pluginService.togglePlugin(input.pluginId, Boolean(input.enabled), wsCheck.workspacePath);
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-update-settings",
    async (
      _event,
      input: { pluginId: string; settings: PluginSettingsMap; workspacePath?: string },
    ) => {
      if (!input || !isNonEmptyString(input.pluginId)) {
        return { ok: false, error: "无效的插件 ID。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(input.workspacePath, false);
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      return pluginService.updatePluginSettings(
        input.pluginId,
        input.settings,
        wsCheck.workspacePath,
      );
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-install-marketplace",
    async (
      _event,
      input: {
        pluginId: string;
        scope: PluginScope;
        workspacePath?: string;
        registryId?: string;
      },
    ) => {
      if (!input || !isNonEmptyString(input.pluginId) || !isValidPluginScope(input.scope)) {
        return { ok: false, error: "无效的插件安装参数。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      const withWorkspacePluginLock = async <T>(
        label: string,
        fn: () => Promise<T> | T,
        onBusy: (error: string) => T,
      ): Promise<T> => {
        if (input.scope !== "workspace" || !wsCheck.workspacePath) {
          return fn();
        }
        const acquired = await worktreeWriteGate.tryAcquireForPaths([wsCheck.workspacePath], {
          kind: "file-save",
          label,
        });
        if (!acquired.ok) {
          return onBusy(acquired.error);
        }
        try {
          return await fn();
        } finally {
          acquired.lease.release();
        }
      };
      return withWorkspacePluginLock(
        "安装工作区插件",
        () =>
          pluginService.installMarketplacePlugin(
            input.pluginId,
            input.scope,
            wsCheck.workspacePath,
            isNonEmptyString(input.registryId) ? input.registryId : undefined,
          ),
        (error) => ({ ok: false, error, snapshot: pluginService.getSnapshot(wsCheck.workspacePath) }),
      );
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-pick-and-import",
    async (_event, input: { scope: PluginScope; workspacePath?: string }) => {
      if (!input || !isValidPluginScope(input.scope)) {
        return { ok: false, error: "无效的导入作用域。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }

      const focused = BrowserWindow.getFocusedWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: "选择本地插件目录（包含 orchestrator.plugin.json）",
        properties: ["openDirectory"],
      };
      const picked = focused
        ? await dialog.showOpenDialog(focused, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (picked.canceled || picked.filePaths.length === 0) {
        return {
          ok: false,
          canceled: true,
          snapshot: pluginService.getSnapshot(wsCheck.workspacePath),
        };
      }
      const sourceDir = picked.filePaths[0];
      if (!sourceDir) {
        return {
          ok: false,
          canceled: true,
          snapshot: pluginService.getSnapshot(wsCheck.workspacePath),
        };
      }
      if (input.scope === "workspace" && wsCheck.workspacePath) {
        const acquired = await worktreeWriteGate.tryAcquireForPaths([wsCheck.workspacePath], {
          kind: "file-save",
          label: "导入工作区插件",
        });
        if (!acquired.ok) {
          return {
            ok: false,
            error: acquired.error,
            snapshot: pluginService.getSnapshot(wsCheck.workspacePath),
          };
        }
        try {
          return await pluginService.importLocalPlugin(sourceDir, input.scope, wsCheck.workspacePath);
        } finally {
          acquired.lease.release();
        }
      }
      return pluginService.importLocalPlugin(sourceDir, input.scope, wsCheck.workspacePath);
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-create-local",
    async (_event, input: CreateLocalPluginInput) => {
      if (!input || typeof input !== "object" || !isValidPluginScope(input.scope)) {
        return {
          ok: false,
          error: "无效的本地插件创建参数。",
          snapshot: pluginService.getSnapshot(),
        };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      if (input.scope === "workspace" && wsCheck.workspacePath) {
        const acquired = await worktreeWriteGate.tryAcquireForPaths([wsCheck.workspacePath], {
          kind: "file-save",
          label: "创建工作区插件",
        });
        if (!acquired.ok) {
          return {
            ok: false,
            error: acquired.error,
            snapshot: pluginService.getSnapshot(wsCheck.workspacePath),
          };
        }
        try {
          return await pluginService.createLocalPlugin({
            manifest: input.manifest,
            files: Array.isArray(input.files) ? input.files : undefined,
            scope: input.scope,
            workspacePath: wsCheck.workspacePath,
            overwrite: Boolean(input.overwrite),
          });
        } finally {
          acquired.lease.release();
        }
      }
      return pluginService.createLocalPlugin({
        manifest: input.manifest,
        files: Array.isArray(input.files) ? input.files : undefined,
        scope: input.scope,
        workspacePath: wsCheck.workspacePath,
        overwrite: Boolean(input.overwrite),
      });
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-uninstall",
    async (_event, input: { pluginId: string; scope: PluginScope; workspacePath?: string }) => {
      if (!input || !isNonEmptyString(input.pluginId) || !isValidPluginScope(input.scope)) {
        return { ok: false, error: "无效的插件卸载参数。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      if (input.scope === "workspace" && wsCheck.workspacePath) {
        const acquired = await worktreeWriteGate.tryAcquireForPaths([wsCheck.workspacePath], {
          kind: "file-save",
          label: "卸载工作区插件",
        });
        if (!acquired.ok) {
          return {
            ok: false,
            error: acquired.error,
            snapshot: pluginService.getSnapshot(wsCheck.workspacePath),
          };
        }
        try {
          return await pluginService.uninstallPlugin(input.pluginId, input.scope, wsCheck.workspacePath);
        } finally {
          acquired.lease.release();
        }
      }
      return pluginService.uninstallPlugin(input.pluginId, input.scope, wsCheck.workspacePath);
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-export",
    async (_event, input: ExportPluginBundleInput): Promise<ExportPluginBundleResult> => {
      if (!input || !isNonEmptyString(input.pluginId) || !isValidPluginScope(input.scope)) {
        return { ok: false, error: "无效的插件导出参数。" };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error };
      }
      return pluginService.exportPluginBundle({
        pluginId: input.pluginId,
        scope: input.scope,
        workspacePath: wsCheck.workspacePath,
      });
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-read-source",
    async (_event, input: ReadPluginEditableSourceInput): Promise<ReadPluginEditableSourceResult> => {
      if (!input || !isNonEmptyString(input.pluginId) || !isValidPluginScope(input.scope)) {
        return { ok: false, error: "无效的插件源码读取参数。" };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error };
      }
      return pluginService.readPluginEditableSource({
        pluginId: input.pluginId,
        scope: input.scope,
        workspacePath: wsCheck.workspacePath,
      });
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-probe-adapter",
    async (_event, input: ProbeExternalAdapterInput): Promise<ProbeExternalAdapterResult> => {
      if (
        !input ||
        !isNonEmptyString(input.pluginId) ||
        !isNonEmptyString(input.adapterId) ||
        !isValidPluginScope(input.scope)
      ) {
        const error = "无效的外接适配器探测参数。";
        return { ok: false, reachable: false, latencyMs: 0, detail: error, error };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, reachable: false, latencyMs: 0, detail: wsCheck.error, error: wsCheck.error };
      }
      return pluginService.probeExternalAdapter({
        pluginId: input.pluginId,
        adapterId: input.adapterId,
        scope: input.scope,
        workspacePath: wsCheck.workspacePath,
      });
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-open-dir",
    async (_event, input: { pluginId?: string; scope: PluginScope; workspacePath?: string }) => {
      if (!input || !isValidPluginScope(input.scope)) {
        return { ok: false, error: "无效的插件目录参数。" };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(
        input.workspacePath,
        input.scope === "workspace",
      );
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error };
      }
      const createRootIfMissing = !isNonEmptyString(input.pluginId);
      let openDirLease: Awaited<ReturnType<WorktreeWriteGate["tryAcquireForPaths"]>> | undefined;
      if (createRootIfMissing && input.scope === "workspace" && wsCheck.workspacePath) {
        openDirLease = await worktreeWriteGate.tryAcquireForPaths([wsCheck.workspacePath], {
          kind: "file-save",
          label: "创建工作区插件目录",
        });
        if (!openDirLease.ok) {
          return { ok: false, error: openDirLease.error };
        }
      }
      let resolved: ReturnType<PluginService["resolveManagedPluginDir"]>;
      try {
        resolved = pluginService.resolveManagedPluginDir({
          pluginId: isNonEmptyString(input.pluginId) ? input.pluginId : undefined,
          scope: input.scope,
          workspacePath: wsCheck.workspacePath,
          createRootIfMissing,
        });
      } finally {
        if (openDirLease?.ok) {
          openDirLease.lease.release();
        }
      }
      if (!resolved.ok) {
        return { ok: false, error: resolved.error };
      }
      const openErr = await shell.openPath(resolved.dir);
      if (openErr) {
        return { ok: false, error: openErr };
      }
      return { ok: true };
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-add-registry",
    async (_event, input: { name?: string; url: string; workspacePath?: string }) => {
      if (!input || !isNonEmptyString(input.url)) {
        return { ok: false, error: "无效的 Registry URL。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(input.workspacePath, false);
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      return pluginService.addPluginRegistry({
        name: typeof input.name === "string" ? input.name : undefined,
        url: input.url,
        workspacePath: wsCheck.workspacePath,
      });
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-remove-registry",
    async (_event, input: { registryId: string; workspacePath?: string }) => {
      if (!input || !isNonEmptyString(input.registryId)) {
        return { ok: false, error: "无效的 Registry ID。", snapshot: pluginService.getSnapshot() };
      }
      const wsCheck = resolveAuthorizedPluginWorkspacePath(input.workspacePath, false);
      if (!wsCheck.ok) {
        return { ok: false, error: wsCheck.error, snapshot: pluginService.getSnapshot() };
      }
      return pluginService.removePluginRegistry(input.registryId, wsCheck.workspacePath);
    },
  );

  ipcMain.handle(
    "orchestrator:plugins-refresh-registries",
    async (_event, workspacePath?: string) => {
      const wsCheck = resolveAuthorizedPluginWorkspacePath(workspacePath, false);
      if (!wsCheck.ok) {
        throw new Error(wsCheck.error);
      }
      return pluginService.refreshPluginRegistries(wsCheck.workspacePath);
    },
  );
}

if (hasSingleInstanceLock) {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed());
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } else if (app.isReady()) {
      createMainWindow();
    }
  });

  app
    .whenReady()
    .then(() => {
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
      pluginService.subscribe((workspacePath) => {
        broadcastToRenderers({ type: "plugins-updated", workspacePath });
      });
      createMainWindow();
      void orchestrator.detectAll();

      app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createMainWindow();
        }
      });
    })
    .catch((error) => {
      console.error("[main] Failed to initialize application:", error);
    });
}

let quitCleanupCompleted = false;
function cleanupChildProcesses(force: boolean): void {
  if (!hasSingleInstanceLock) return;
  if (quitCleanupCompleted) return;
  quitCleanupCompleted = true;
  orchestrator.abortAll(force);
  previewService.stopAll(force);
  terminalService.stopAll(force);
}

// Defer process teardown until `will-quit` (after renderer `beforeunload` unsaved-file prompts
// succeed) so cancelling Cmd+Q never kills active AI turns, preview servers, or terminals.
app.on("will-quit", () => {
  cleanupChildProcesses(true);
});

let signalShutdownTriggered = false;
function handleProcessSignal(signal: "SIGINT" | "SIGTERM"): void {
  if (signalShutdownTriggered) return;
  signalShutdownTriggered = true;
  cleanupChildProcesses(true);
  process.exit(signal === "SIGINT" ? 130 : 143);
}

if (hasSingleInstanceLock) {
  process.on("SIGINT", () => handleProcessSignal("SIGINT"));
  process.on("SIGTERM", () => handleProcessSignal("SIGTERM"));
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
