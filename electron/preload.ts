import { contextBridge, ipcRenderer } from "electron";
import type { OrchestratorApi, StreamEvent } from "../shared/types";

const api: OrchestratorApi = {
  getState: () => ipcRenderer.invoke("orchestrator:get-state"),
  rescanAgents: () => ipcRenderer.invoke("orchestrator:rescan-agents"),
  updateAgentConfig: (agentId, patch) =>
    ipcRenderer.invoke("orchestrator:update-agent-config", agentId, patch),

  pickWorkspaceFolder: () => ipcRenderer.invoke("orchestrator:pick-workspace-folder"),
  addWorkspace: (folderPath) => ipcRenderer.invoke("orchestrator:add-workspace", folderPath),
  removeWorkspace: (workspaceId, options) =>
    ipcRenderer.invoke("orchestrator:remove-workspace", workspaceId, options),

  pickImages: () => ipcRenderer.invoke("orchestrator:pick-images"),
  importImagePaths: (filePaths) => ipcRenderer.invoke("orchestrator:import-image-paths", filePaths),
  saveClipboardImage: (dataUrl, name) =>
    ipcRenderer.invoke("orchestrator:save-clipboard-image", dataUrl, name),

  createThread: (workspaceId, agentId) =>
    ipcRenderer.invoke("orchestrator:create-thread", workspaceId, agentId),
  createGroupThread: (input) => ipcRenderer.invoke("orchestrator:create-group-thread", input),
  createWorktreeThread: (workspaceId, branchHint) =>
    ipcRenderer.invoke("orchestrator:create-worktree-thread", workspaceId, branchHint),
  prepareWorktreeMergeReview: (threadId) =>
    ipcRenderer.invoke("orchestrator:prepare-worktree-merge-review", threadId),
  mergeWorktreeThread: (threadId, review) =>
    ipcRenderer.invoke("orchestrator:merge-worktree-thread", threadId, review),
  removeWorktreeThread: (threadId, options) =>
    ipcRenderer.invoke("orchestrator:remove-worktree-thread", threadId, options),
  renameThread: (threadId, title) => ipcRenderer.invoke("orchestrator:rename-thread", threadId, title),
  updateThreadSettings: (threadId, patch) =>
    ipcRenderer.invoke("orchestrator:update-thread-settings", threadId, patch),
  deleteThread: (threadId, options) =>
    ipcRenderer.invoke("orchestrator:delete-thread", threadId, options),
  clearThreadSession: (threadId, agentId, memberId) =>
    ipcRenderer.invoke("orchestrator:clear-thread-session", threadId, agentId, memberId),
  compactThreadSession: (threadId, agentId, memberId, focusNote) =>
    ipcRenderer.invoke("orchestrator:compact-thread-session", threadId, agentId, memberId, focusNote),

  sendMessage: (input) => ipcRenderer.invoke("orchestrator:send-message", input),
  retryTurn: (threadId, turnId, options) =>
    ipcRenderer.invoke("orchestrator:retry-turn", threadId, turnId, options),
  editAndResendTurn: (threadId, userTurnId, newPrompt, options) =>
    ipcRenderer.invoke("orchestrator:edit-and-resend-turn", threadId, userTurnId, newPrompt, options),
  forkThread: (threadId, upToTurnId) =>
    ipcRenderer.invoke("orchestrator:fork-thread", threadId, upToTurnId),
  exportThreadMarkdown: (threadId) =>
    ipcRenderer.invoke("orchestrator:export-thread-markdown", threadId),
  continueGroupChat: (threadId, extraRounds, options) =>
    ipcRenderer.invoke("orchestrator:continue-group-chat", threadId, extraRounds, options),
  abortRun: (threadId) => ipcRenderer.invoke("orchestrator:abort-run", threadId),
  cancelWorktreeWaiter: (waiterId) =>
    ipcRenderer.invoke("orchestrator:cancel-worktree-waiter", waiterId),
  confirmPendingRelay: (input) => ipcRenderer.invoke("orchestrator:confirm-pending-relay", input),
  cancelPendingRelay: (threadId) => ipcRenderer.invoke("orchestrator:cancel-pending-relay", threadId),
  prepareParallelAdoptionReview: (threadId, turnId) =>
    ipcRenderer.invoke("orchestrator:prepare-parallel-adoption-review", threadId, turnId),
  adoptParallelWorktree: (threadId, turnId, review) =>
    ipcRenderer.invoke("orchestrator:adopt-parallel-worktree", threadId, turnId, review),
  discardParallelWorktrees: (threadId, parallelGroupId, options) =>
    ipcRenderer.invoke("orchestrator:discard-parallel-worktrees", threadId, parallelGroupId, options),

  getGitStatus: (cwd) => ipcRenderer.invoke("orchestrator:git-status", cwd),
  getGitDiff: (cwd, filePath, staged) =>
    ipcRenderer.invoke("orchestrator:git-diff", cwd, filePath, staged),
  stageFile: (cwd, filePath) => ipcRenderer.invoke("orchestrator:git-stage-file", cwd, filePath),
  unstageFile: (cwd, filePath) => ipcRenderer.invoke("orchestrator:git-unstage-file", cwd, filePath),
  stageAll: (cwd) => ipcRenderer.invoke("orchestrator:git-stage-all", cwd),
  commitGit: (cwd, message, review) =>
    ipcRenderer.invoke("orchestrator:git-commit", cwd, message, review),
  listWorkspaceFiles: (cwd) => ipcRenderer.invoke("orchestrator:list-workspace-files", cwd),
  getCheckpointDiff: (cwd, beforeTree, afterTree) =>
    ipcRenderer.invoke("orchestrator:get-checkpoint-diff", cwd, beforeTree, afterTree),
  rollbackToCheckpoint: (threadId, turnId) =>
    ipcRenderer.invoke("orchestrator:rollback-checkpoint", threadId, turnId),

  terminalStart: (workspacePath) => ipcRenderer.invoke("orchestrator:terminal-start", workspacePath),
  terminalWrite: (workspacePath, data) =>
    ipcRenderer.invoke("orchestrator:terminal-write", workspacePath, data),
  terminalStop: (workspacePath) => ipcRenderer.invoke("orchestrator:terminal-stop", workspacePath),
  terminalClear: (workspacePath) => ipcRenderer.invoke("orchestrator:terminal-clear", workspacePath),

  updatePreferences: (patch) => ipcRenderer.invoke("orchestrator:update-preferences", patch),
  saveSlashCommands: (commands) => ipcRenderer.invoke("orchestrator:save-slash-commands", commands),
  updateWorkspaceRules: (workspaceId, rules, syncToAgentsMd) =>
    ipcRenderer.invoke("orchestrator:update-workspace-rules", workspaceId, rules, syncToAgentsMd),
  readWorkspaceRulesFile: (workspacePath) =>
    ipcRenderer.invoke("orchestrator:read-workspace-rules-file", workspacePath),

  openInFinder: (targetPath) => ipcRenderer.invoke("orchestrator:open-in-finder", targetPath),
  openInTerminal: (targetPath) => ipcRenderer.invoke("orchestrator:open-in-terminal", targetPath),
  openExternalUrl: (url) => ipcRenderer.invoke("orchestrator:open-external-url", url),
  readLocalPath: (input) => ipcRenderer.invoke("orchestrator:read-local-path", input),
  openLocalPath: (input) => ipcRenderer.invoke("orchestrator:open-local-path", input),
  writeLocalFile: (input) => ipcRenderer.invoke("orchestrator:write-local-file", input),
  searchWorkspaceContent: (input) =>
    ipcRenderer.invoke("orchestrator:search-workspace-content", input),

  getPreviewState: (workspacePath) =>
    ipcRenderer.invoke("orchestrator:preview-get-state", workspacePath),
  startPreviewServer: (input) => ipcRenderer.invoke("orchestrator:preview-start", input),
  stopPreviewServer: (workspacePath) => ipcRenderer.invoke("orchestrator:preview-stop", workspacePath),
  runPreviewBuild: (input) => ipcRenderer.invoke("orchestrator:preview-build", input),
  clearPreviewLogs: (workspacePath) =>
    ipcRenderer.invoke("orchestrator:preview-clear-logs", workspacePath),
  captureWebviewScreenshot: (webContentsId, name) =>
    ipcRenderer.invoke("orchestrator:capture-webview", webContentsId, name),

  pluginsGetSnapshot: (workspacePath) =>
    ipcRenderer.invoke("orchestrator:plugins-get-snapshot", workspacePath),
  pluginsRescan: (workspacePath) =>
    ipcRenderer.invoke("orchestrator:plugins-rescan", workspacePath),
  pluginsToggle: (input) => ipcRenderer.invoke("orchestrator:plugins-toggle", input),
  pluginsUpdateSettings: (input) =>
    ipcRenderer.invoke("orchestrator:plugins-update-settings", input),
  pluginsInstallMarketplace: (input) =>
    ipcRenderer.invoke("orchestrator:plugins-install-marketplace", input),
  pluginsPickAndImport: (input) =>
    ipcRenderer.invoke("orchestrator:plugins-pick-and-import", input),
  pluginsCreateLocal: (input) => ipcRenderer.invoke("orchestrator:plugins-create-local", input),
  pluginsUninstall: (input) => ipcRenderer.invoke("orchestrator:plugins-uninstall", input),
  pluginsExport: (input) => ipcRenderer.invoke("orchestrator:plugins-export", input),
  pluginsReadSource: (input) => ipcRenderer.invoke("orchestrator:plugins-read-source", input),
  pluginsProbeExternalAdapter: (input) =>
    ipcRenderer.invoke("orchestrator:plugins-probe-adapter", input),
  pluginsOpenDir: (input) => ipcRenderer.invoke("orchestrator:plugins-open-dir", input),
  pluginsAddRegistry: (input) => ipcRenderer.invoke("orchestrator:plugins-add-registry", input),
  pluginsRemoveRegistry: (input) =>
    ipcRenderer.invoke("orchestrator:plugins-remove-registry", input),
  pluginsRefreshRegistries: (workspacePath) =>
    ipcRenderer.invoke("orchestrator:plugins-refresh-registries", workspacePath),

  onStreamEvent: (listener) => {
    if (typeof listener !== "function") {
      return () => {};
    }
    let disposed = false;
    const wrapped = (_event: Electron.IpcRendererEvent, payload: StreamEvent) => {
      if (!disposed) {
        listener(payload);
      }
    };
    ipcRenderer.on("orchestrator:stream-event", wrapped);
    return () => {
      if (disposed) return;
      disposed = true;
      ipcRenderer.removeListener("orchestrator:stream-event", wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("orchestrator", api);
