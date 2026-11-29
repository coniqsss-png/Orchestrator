import { execFile } from "node:child_process";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell, webContents } from "electron";
import type {
  AgentConfig,
  AgentId,
  AppStateSnapshot,
  SendMessageInput,
  StreamEvent,
  Thread,
} from "../shared/types";
import { AgentOrchestrator } from "./agents/registry";
import { AttachmentStore } from "./attachments/AttachmentStore";
import { GitService } from "./git/GitService";
import { PreviewService } from "./preview/PreviewService";
import { LocalStore } from "./store/LocalStore";

const store = new LocalStore();
const orchestrator = new AgentOrchestrator(store);
const attachmentStore = new AttachmentStore();
const gitService = new GitService();
const previewService = new PreviewService();

function buildStateSnapshot(): AppStateSnapshot {
  const persisted = store.getData();
  return {
    workspaces: persisted.workspaces,
    threads: persisted.threads,
    agentConfigs: persisted.agentConfigs,
    agentDetections: orchestrator.getDetections(),
    activeRunThreadIds: orchestrator.getActiveThreadIds(),
  };
}

function broadcastToRenderers(event: StreamEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send("orchestrator:stream-event", event);
    }
  }
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#ffffff",
    title: "Orchestrator",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition: process.platform === "darwin" ? { x: 15, y: 15 } : undefined,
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
      await orchestrator.detectAll();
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
        (["deepseek-harness", "zcode", "codex"] as AgentId[]).find(
          (id) => detections[id].status === "ready",
        ) ??
        "deepseek-harness";
      const thread = store.createThread(workspaceId, chosenAgent);
      return { state: buildStateSnapshot(), thread };
    },
  );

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
          | "agentId"
          | "permissionMode"
          | "model"
          | "reasoningEffort"
          | "members"
          | "memberEfforts"
          | "autoRelayEnabled"
          | "maxAutoRelays"
        >
      >,
    ) => {
      store.updateThreadSettings(threadId, patch);
      return buildStateSnapshot();
    },
  );

  ipcMain.handle("orchestrator:delete-thread", async (_event, threadId: string) => {
    orchestrator.abortThread(threadId);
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

  ipcMain.handle("orchestrator:send-message", async (_event, input: SendMessageInput) =>
    orchestrator.sendMessage(input),
  );

  ipcMain.handle("orchestrator:abort-run", async (_event, threadId: string) => {
    orchestrator.abortThread(threadId);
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
  registerIpcHandlers();
  orchestrator.subscribe(broadcastToRenderers);
  previewService.subscribe((state) => {
    broadcastToRenderers({ type: "preview-updated", state });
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
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
