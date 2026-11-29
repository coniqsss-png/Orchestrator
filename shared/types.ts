export type AgentId = "codex" | "deepseek-harness" | "zcode";

export type PermissionMode = "default" | "edit" | "full-auto" | "plan";

export type ReasoningEffort = "off" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ReasoningEffortMeta {
  label: string;
  shortLabel: string;
  description: string;
}

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, ReasoningEffortMeta> = {
  off: { label: "Off", shortLabel: "Off", description: "关闭深度思考，响应最快" },
  low: { label: "Low", shortLabel: "Low", description: "轻量思考，适合简单问答" },
  medium: { label: "Medium", shortLabel: "Medium", description: "中等思考，速度与质量均衡" },
  high: { label: "High", shortLabel: "High", description: "深度思考，适合编码与排错" },
  xhigh: { label: "Extra High", shortLabel: "Extra High", description: "超高强度推理，适合复杂架构" },
  max: { label: "Max", shortLabel: "Max", description: "极限深度思考，质量优先" },
};

export function parseReasoningEffortToken(raw?: string): ReasoningEffort | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === "off" || lower === "none") return "off";
  if (lower === "low") return "low";
  if (lower === "medium" || lower === "med") return "medium";
  if (lower === "high") return "high";
  if (lower === "xhigh" || lower === "extra-high" || lower === "extra_high") return "xhigh";
  if (lower === "max") return "max";
  return undefined;
}

export interface ModelOption {
  id: string;
  name: string;
  agentId: AgentId;
  supportedEfforts: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  contextWindow?: number;
  supportsImage?: boolean;
  badge?: string;
}

export interface ImageAttachment {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  previewDataUrl?: string;
}

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  shortName: string;
  accentColor: string;
  tagline: string;
  supportedModes: PermissionMode[];
  installHint: string;
  defaultBinaryHint: string;
  supportsModelOverride: boolean;
}

export const AGENT_DESCRIPTORS: Record<AgentId, AgentDescriptor> = {
  codex: {
    id: "codex",
    name: "Codex",
    shortName: "Codex",
    accentColor: "#18181b",
    tagline: "OpenAI Codex CLI（exec --json + 原生会话恢复）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    installHint: "已安装 ChatGPT.app 时将自动检测内置 codex CLI，或运行 npm i -g @openai/codex",
    defaultBinaryHint: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    supportsModelOverride: true,
  },
  "deepseek-harness": {
    id: "deepseek-harness",
    name: "DeepSeek Harness",
    shortName: "DeepSeek",
    accentColor: "#18181b",
    tagline: "DeepSeek Harness CLI（dsh --profile headless --json）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    installHint: "已安装 DeepSeek Harness.app 时将自动检测内置 dsh CLI",
    defaultBinaryHint: "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
    supportsModelOverride: true,
  },
  zcode: {
    id: "zcode",
    name: "ZCode",
    shortName: "ZCode",
    accentColor: "#18181b",
    tagline: "ZCode CLI（zcode -p --json + 多权限模式与会话恢复）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    installHint: "已安装 ZCode.app 时将自动检测内置 zcode.cjs CLI",
    defaultBinaryHint: "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs",
    supportsModelOverride: false,
  },
};

export const AGENT_ORDER: AgentId[] = ["deepseek-harness", "zcode", "codex"];

export const PERMISSION_MODE_LABELS: Record<PermissionMode, { label: string; description: string }> = {
  default: { label: "标准模式", description: "遵循智能体默认安全策略" },
  edit: { label: "自动编辑", description: "允许在当前工作区直接修改文件" },
  "full-auto": { label: "全自动", description: "跳过交互审批，全权执行命令与修改" },
  plan: { label: "仅规划", description: "只读分析与方案规划，不直接改动文件" },
};

export interface AgentConfig {
  enabled: boolean;
  binaryPath: string;
  defaultMode: PermissionMode;
  model: string;
  defaultEffort?: ReasoningEffort;
  extraArgs: string;
  envVars: Record<string, string>;
}

export interface AgentDetection {
  id: AgentId;
  status: "ready" | "missing" | "error";
  binaryPath: string | null;
  runnerCommand: string | null;
  version: string | null;
  detail: string;
  checkedAt: string;
  models: ModelOption[];
}

export interface Workspace {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt: string;
}

export interface ToolCallItem {
  id: string;
  name: string;
  summary?: string;
  input?: string;
  output?: string;
  status: "running" | "done" | "error";
}

export interface UsageStats {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface RawEventEntry {
  timestamp: string;
  stream: "stdout" | "stderr";
  raw: string;
}

export interface ThreadMember {
  id: string;
  handle: string;
  role: string;
  agentId: AgentId;
  model: string;
  reasoningEffort?: ReasoningEffort;
}

export interface Turn {
  id: string;
  role: "user" | "assistant";
  agentId?: AgentId;
  memberId?: string;
  memberHandle?: string;
  triggeredByHandle?: string;
  autoRelayStep?: number;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  content: string;
  attachments?: ImageAttachment[];
  thinking?: string;
  toolCalls?: ToolCallItem[];
  rawEvents?: RawEventEntry[];
  status: "running" | "completed" | "aborted" | "error";
  error?: string;
  commandPreview?: string;
  providerSessionId?: string;
  handoffFrom?: AgentId;
  usage?: UsageStats;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface Thread {
  id: string;
  workspaceId: string;
  title: string;
  agentId: AgentId;
  permissionMode: PermissionMode;
  model: string;
  reasoningEffort?: ReasoningEffort;
  members?: ThreadMember[];
  autoRelayEnabled?: boolean;
  maxAutoRelays?: number;
  providerSessionIds: Partial<Record<AgentId, string>>;
  memberSessionIds?: Record<string, string>;
  memberCursors?: Record<string, number>;
  memberEfforts?: Record<string, ReasoningEffort>;
  turns: Turn[];
  createdAt: string;
  updatedAt: string;
}

export interface AppStateSnapshot {
  workspaces: Workspace[];
  threads: Thread[];
  agentConfigs: Record<AgentId, AgentConfig>;
  agentDetections: Record<AgentId, AgentDetection>;
  activeRunThreadIds: string[];
}

export interface GitFileChange {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitStatusSnapshot {
  isGitRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  headSummary: string;
  error?: string;
}

export interface GitCommitResult {
  ok: boolean;
  hash?: string;
  summary?: string;
  error?: string;
}

export type PreviewServerStatus = "idle" | "starting" | "running" | "stopped" | "error";

export type PreviewBuildStatus = "idle" | "building" | "success" | "error";

export interface PreviewTarget {
  id: string;
  label: string;
  cwd: string;
  relativeCwd: string;
  framework: string;
  devCommand: string;
  buildCommand?: string;
}

export interface PreviewLogEntry {
  id: string;
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  source: "dev" | "build";
  text: string;
}

export interface PreviewWorkspaceState {
  workspacePath: string;
  targets: PreviewTarget[];
  activeTargetId: string | null;
  devStatus: PreviewServerStatus;
  devCommand: string;
  devCwd: string;
  detectedUrl: string | null;
  devError?: string;
  buildStatus: PreviewBuildStatus;
  buildDurationMs?: number;
  buildExitCode?: number | null;
  logs: PreviewLogEntry[];
}

export type StreamEvent =
  | { type: "turn-started"; threadId: string; turn: Turn }
  | { type: "turn-updated"; threadId: string; turn: Turn }
  | { type: "turn-finished"; threadId: string; turn: Turn; thread: Thread }
  | { type: "detections-updated"; detections: Record<AgentId, AgentDetection> }
  | { type: "preview-updated"; state: PreviewWorkspaceState };

export interface SendMessageInput {
  threadId: string;
  prompt: string;
  attachments?: ImageAttachment[];
  agentId?: AgentId;
  targetMemberId?: string;
  permissionMode?: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface OrchestratorApi {
  getState(): Promise<AppStateSnapshot>;
  rescanAgents(): Promise<Record<AgentId, AgentDetection>>;
  updateAgentConfig(agentId: AgentId, patch: Partial<AgentConfig>): Promise<AppStateSnapshot>;

  pickWorkspaceFolder(): Promise<string | null>;
  addWorkspace(folderPath: string): Promise<AppStateSnapshot>;
  removeWorkspace(workspaceId: string): Promise<AppStateSnapshot>;

  pickImages(): Promise<ImageAttachment[]>;
  importImagePaths(filePaths: string[]): Promise<ImageAttachment[]>;
  saveClipboardImage(dataUrl: string, name?: string): Promise<ImageAttachment>;

  createThread(workspaceId: string, agentId?: AgentId): Promise<{ state: AppStateSnapshot; thread: Thread }>;
  renameThread(threadId: string, title: string): Promise<AppStateSnapshot>;
  updateThreadSettings(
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
  ): Promise<AppStateSnapshot>;
  deleteThread(threadId: string): Promise<AppStateSnapshot>;
  clearThreadSession(threadId: string, agentId: AgentId, memberId?: string): Promise<AppStateSnapshot>;

  sendMessage(input: SendMessageInput): Promise<{ ok: boolean; error?: string }>;
  abortRun(threadId: string): Promise<void>;

  getGitStatus(cwd: string): Promise<GitStatusSnapshot>;
  getGitDiff(cwd: string, filePath?: string, staged?: boolean): Promise<string>;
  stageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot>;
  unstageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot>;
  stageAll(cwd: string): Promise<GitStatusSnapshot>;
  commitGit(cwd: string, message: string): Promise<GitCommitResult>;

  openInFinder(targetPath: string): Promise<void>;
  openInTerminal(targetPath: string): Promise<void>;
  openExternalUrl(url: string): Promise<void>;

  getPreviewState(workspacePath: string): Promise<PreviewWorkspaceState>;
  startPreviewServer(input: {
    workspacePath: string;
    targetId?: string;
    cwd?: string;
    command?: string;
  }): Promise<PreviewWorkspaceState>;
  stopPreviewServer(workspacePath: string): Promise<PreviewWorkspaceState>;
  runPreviewBuild(input: {
    workspacePath: string;
    targetId?: string;
    cwd?: string;
    command?: string;
  }): Promise<PreviewWorkspaceState>;
  clearPreviewLogs(workspacePath: string): Promise<PreviewWorkspaceState>;
  captureWebviewScreenshot(webContentsId: number, name?: string): Promise<ImageAttachment>;

  onStreamEvent(listener: (event: StreamEvent) => void): () => void;
}

export function createDefaultAgentConfigs(): Record<AgentId, AgentConfig> {
  return {
    codex: {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: "high",
      extraArgs: "",
      envVars: {},
    },
    "deepseek-harness": {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: undefined,
      extraArgs: "",
      envVars: {},
    },
    zcode: {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      extraArgs: "",
      envVars: {},
    },
  };
}
