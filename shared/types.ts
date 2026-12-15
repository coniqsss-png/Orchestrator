import type {
  ActivatedSkillRecord,
  CreateLocalPluginInput,
  ExportPluginBundleInput,
  ExportPluginBundleResult,
  InstalledPluginRecord,
  PluginLibrarySnapshot,
  PluginRegistryConfig,
  PluginScope,
  PluginSettingsMap,
  ProbeExternalAdapterInput,
  ProbeExternalAdapterResult,
  ReadPluginEditableSourceInput,
  ReadPluginEditableSourceResult,
} from "./pluginSdk";

export * from "./askUserBlock";
export * from "./pluginSdk";

export type AgentId =
  | "codex"
  | "deepseek-harness"
  | "zcode"
  | "claude-code"
  | "opencode"
  | "qoder"
  | "devin"
  | "antigravity";

export type PermissionMode = "default" | "edit" | "full-auto" | "plan";

export const PERMISSION_MODES: readonly PermissionMode[] = [
  "default",
  "edit",
  "full-auto",
  "plan",
];

export function isValidPermissionMode(value: unknown): value is PermissionMode {
  return (
    typeof value === "string" &&
    (PERMISSION_MODES as readonly string[]).includes(value)
  );
}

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

/**
 * How reliably a CLI adapter enforces read-only execution in `plan` mode:
 * - "sandbox": OS/CLI sandbox enforces read-only filesystem access (e.g. Codex / DeepSeek `--sandbox read-only`).
 * - "cli-plan": CLI provides a dedicated non-writing `plan` permission mode/agent.
 * - "none": CLI has NO native read-only/plan mode (must NOT join shared-directory read-only parallel compares).
 */
export type ReadOnlyEnforcementLevel = "sandbox" | "cli-plan" | "none";

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  shortName: string;
  accentColor: string;
  tagline: string;
  supportedModes: PermissionMode[];
  readOnlyEnforcement: ReadOnlyEnforcementLevel;
  readOnlyDetail: string;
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
    readOnlyEnforcement: "sandbox",
    readOnlyDetail: "CLI 沙箱只读（--sandbox read-only）",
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
    readOnlyEnforcement: "sandbox",
    readOnlyDetail: "CLI 沙箱只读（--sandbox read-only）",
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
    readOnlyEnforcement: "cli-plan",
    readOnlyDetail: "CLI 规划权限模式（--mode plan）",
    installHint: "已安装 ZCode.app 时将自动检测内置 zcode.cjs CLI",
    defaultBinaryHint: "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs",
    supportsModelOverride: false,
  },
  "claude-code": {
    id: "claude-code",
    name: "Claude Code",
    shortName: "Claude",
    accentColor: "#18181b",
    tagline: "Anthropic Claude Code CLI（claude -p --output-format stream-json + 会话恢复）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    readOnlyEnforcement: "cli-plan",
    readOnlyDetail: "CLI 规划权限模式（--permission-mode plan）",
    installHint: "运行 npm i -g @anthropic-ai/claude-code 或 brew install claude-code",
    defaultBinaryHint: "/opt/homebrew/bin/claude",
    supportsModelOverride: true,
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    shortName: "OpenCode",
    accentColor: "#18181b",
    tagline: "OpenCode CLI（opencode run --format json + 多供应商模型自动发现）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    readOnlyEnforcement: "cli-plan",
    readOnlyDetail: "CLI 规划代理模式（--agent plan）",
    installHint: "运行 brew install anomalyco/tap/opencode 或 curl -fsSL https://opencode.ai/install | bash",
    defaultBinaryHint: "/opt/homebrew/bin/opencode",
    supportsModelOverride: true,
  },
  qoder: {
    id: "qoder",
    name: "Qoder",
    shortName: "Qoder",
    accentColor: "#18181b",
    tagline: "Qoder CLI（qodercli -p --output-format stream-json + 思考强度与会话恢复）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    readOnlyEnforcement: "cli-plan",
    readOnlyDetail: "CLI 规划权限模式（--permission-mode plan）",
    installHint: "运行 curl -fsSL https://qoder.com/install | bash 或 npm i -g @qoder-ai/qodercli",
    defaultBinaryHint: "~/.local/bin/qodercli",
    supportsModelOverride: true,
  },
  devin: {
    id: "devin",
    name: "Devin",
    shortName: "Devin",
    accentColor: "#18181b",
    tagline: "Cognition Devin CLI（devin --print + 多模型与权限模式）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    readOnlyEnforcement: "none",
    readOnlyDetail: "无原生只读 CLI 模式（plan 映射为 --permission-mode auto，不参与共享目录只读对比）",
    installHint: "运行 curl -fsSL https://cli.devin.ai/install.sh | bash 安装 Cognition Devin CLI",
    defaultBinaryHint: "~/.local/bin/devin",
    supportsModelOverride: true,
  },
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    shortName: "Antigravity",
    accentColor: "#18181b",
    tagline: "Google Antigravity 官方 CLI（agy -p --output-format stream-json + 沙箱与会话恢复）",
    supportedModes: ["default", "edit", "full-auto", "plan"],
    readOnlyEnforcement: "cli-plan",
    readOnlyDetail: "CLI 规划权限模式（--mode plan）",
    installHint: "安装官方 Google Antigravity CLI（agy）并完成本机登录后点击重新检测，详见 https://antigravity.google/docs/cli/reference.md",
    defaultBinaryHint: "~/.local/bin/agy",
    supportsModelOverride: true,
  },
};

export const AGENT_ORDER: AgentId[] = [
  "deepseek-harness",
  "zcode",
  "codex",
  "claude-code",
  "antigravity",
  "opencode",
  "qoder",
  "devin",
];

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
  status: "ready" | "missing" | "error" | "disabled";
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
  rules?: string;
  createdAt: string;
  lastOpenedAt: string;
}

export interface CheckpointOrigin {
  worktreeRoot: string;
  gitDir: string;
  branch: string | null;
  headSha: string;
  /** Repo-relative scope prefix (`""` for repo root, `"app/"` for a subdir). Omitted only on legacy checkpoints, which are inspect-only. */
  scopePrefix?: string;
}

export interface TurnCheckpoint {
  /** Older checkpoints lack ownership metadata. They can be inspected but not restored. */
  origin?: CheckpointOrigin;
  beforeTree: string;
  afterTree?: string;
  changedFiles: number;
  insertions: number;
  deletions: number;
  changedPaths?: string[];
  rolledBackAt?: string;
}

export type RelayMode = "auto" | "confirm" | "manual";

export type DispatchMode = "relay" | "parallel";

export type ParallelWriteMode = "read-only" | "worktree";

export interface ParallelWorktreeState {
  path: string;
  branch: string;
  baseCwd: string;
  /** Branch that `baseCwd` was on when this candidate worktree was created (undefined on detached HEAD). */
  baseBranch?: string;
  /** Commit SHA of `HEAD` in `baseCwd` when this candidate worktree was created (fallback guard for detached HEAD). */
  baseHead?: string;
  status: "active" | "adopted" | "discarded";
  adoptedAt?: string;
  discardedAt?: string;
}

export type ThreadMode = "chat" | "group";

export type GroupChatMode = "free" | "round-robin" | "broadcast";

export const GROUP_CHAT_MODE_LABELS: Record<
  GroupChatMode,
  { label: string; shortLabel: string; description: string }
> = {
  free: {
    label: "自由讨论",
    shortLabel: "自由讨论",
    description: "全员并行响应后可在群内自由 @ 接力互聊，达成共识或达到上限后暂停",
  },
  "round-robin": {
    label: "轮流发言",
    shortLabel: "轮流发言",
    description: "按群成员顺序逐个轮流发言，后一位都能看到前面成员的观点",
  },
  broadcast: {
    label: "全员齐答",
    shortLabel: "全员齐答",
    description: "你的每条消息同时发给全体群成员并行独立回复，一轮即停",
  },
};

export interface PendingRelay {
  fromHandle: string;
  fromPermissionMode?: PermissionMode;
  toParticipantKey: string;
  toHandle: string;
  toAgentId: AgentId;
  toModel: string;
  toEffort?: ReasoningEffort;
  suggestedPermissionMode?: PermissionMode;
  supportedEfforts: ReasoningEffort[];
  note: string;
  createdAt: string;
}

export interface SlashCommand {
  id: string;
  trigger: string;
  label: string;
  description: string;
  template: string;
  builtin?: boolean;
}

export interface AppPreferences {
  desktopNotifications: boolean;
  /** Default-collapse intermediate multi-agent turns so users see only the final report (expandable anytime). */
  collapseIntermediateTurns: boolean;
  /** Internal schema revision for Cost Guard preference defaults. */
  costGuardVersion?: number;
  /** Enable mature-harness cost & runaway protection (auto-compaction + doom-loop & runaway safety net). */
  costGuardEnabled: boolean;
  /** Extreme runaway safety ceiling for API steps / tool calls in a single turn (0 = unlimited). */
  maxStepsPerTurn: number;
  /** Extreme runaway ceiling for billable-equivalent tokens (cache read = 0.1x; 0 = unlimited; Free models exempt). */
  maxCumulativeTokensPerTurn: number;
  /** Max single-turn duration in minutes (0 = unlimited; protects buffered CLIs). */
  maxTurnDurationMinutes: number;
  /** Auto-compact when active context reaches this % of the model's real contextWindow (default 85; 0 = off). */
  autoCompactWindowPercent: number;
  /** Optional explicit token ceiling override for between-turn auto-compaction (0 = use autoCompactWindowPercent). */
  autoCompactThresholdTokens: number;
  /** Roll over heavy (>= 40K) sessions between turns if idle longer than provider KV-cache TTL (minutes, 0 = off). */
  staleCacheMinutes: number;
}

export type ToolCallOrigin = "builtin" | "mcp" | "shell" | "unknown";

export interface ToolCallItem {
  id: string;
  name: string;
  summary?: string;
  input?: string;
  output?: string;
  status: "running" | "done" | "error";
  /** Verified origin category populated by stream parsers (`builtin`, `mcp`, `shell`, `unknown`). */
  origin?: ToolCallOrigin;
  /** Positively verified side-effect-free built-in tool flag; missing or false fails closed for auto-retry. */
  readOnlyVerified?: boolean;
}

export type UsageScope = "request" | "turn-cumulative" | "session-cumulative";

export interface SessionUsageSnapshot {
  sessionId: string;
  cwd?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  updatedAt?: string;
}

export interface UsageStats {
  /** Scope of the emitted usage payload: single LLM request, turn cumulative, or conversation/session cumulative. */
  scope?: UsageScope;
  /** Trusted active context window occupancy from a single LLM request (undefined when unknown). */
  contextTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cumulativeInputTokens?: number;
  cumulativeOutputTokens?: number;
  cumulativeCacheReadTokens?: number;
  cumulativeCacheWriteTokens?: number;
  cumulativeTotalTokens?: number;
  /** Number of LLM API requests in this turn (never inferred from tool calls). */
  apiCalls?: number;
  /** Number of completed tool executions observed in this turn (tracked separately from apiCalls). */
  completedToolCalls?: number;
  /** Count of requests in this turn that explicitly reported cache telemetry (including explicit 0). */
  cacheReportedCalls?: number;
  /** Sum of prompt tokens across ONLY the requests that explicitly reported cache telemetry. */
  cacheReportedPromptTokens?: number;
  /** Sum of cache-read tokens across ONLY the requests that explicitly reported cache telemetry. */
  cacheReportedReadTokens?: number;
  /** True when per-turn consumption could not be determined reliably (e.g. session-cumulative without baseline). */
  turnUsageUnknown?: boolean;
  /** Raw conversation-cumulative snapshot from session-cumulative CLIs (e.g. Antigravity result.usage). */
  sessionSnapshot?: Omit<SessionUsageSnapshot, "sessionId" | "updatedAt">;
  /** Extra tokens spent on auto-compaction summary or pre-retry overflow attempts (counted in consumption, never contextTokens). */
  auxiliaryTotalTokens?: number;
  auxiliaryBillableTokens?: number;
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
  memberRole?: string;
  triggeredByHandle?: string;
  autoRelayStep?: number;
  parallelGroupId?: string;
  parallelWorktree?: ParallelWorktreeState;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode?: PermissionMode;
  content: string;
  attachments?: ImageAttachment[];
  thinking?: string;
  toolCalls?: ToolCallItem[];
  checkpoint?: TurnCheckpoint;
  /** True when a non-exempt turn failed to capture its pre-run checkpoint snapshot (distinct from exempt turns). */
  checkpointCaptureFailed?: boolean;
  rawEvents?: RawEventEntry[];
  status: "running" | "completed" | "aborted" | "error";
  error?: string;
  compactedNotice?: string;
  compactedSummary?: string;
  guardTriggered?: boolean;
  commandPreview?: string;
  providerSessionId?: string;
  handoffFrom?: AgentId;
  activatedSkills?: ActivatedSkillRecord[];
  usage?: UsageStats;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface Thread {
  id: string;
  workspaceId: string;
  title: string;
  mode?: ThreadMode;
  agentId: AgentId;
  permissionMode: PermissionMode;
  model: string;
  reasoningEffort?: ReasoningEffort;
  members?: ThreadMember[];
  groupMode?: GroupChatMode;
  groupTopic?: string;
  groupMaxRounds?: number;
  autoRelayEnabled?: boolean;
  relayMode?: RelayMode;
  maxAutoRelays?: number;
  pendingRelay?: PendingRelay | null;
  worktreePath?: string;
  worktreeBranch?: string;
  /** Original branch checked out in the parent workspace when this worktree thread was created. */
  worktreeBaseBranch?: string;
  /** Original HEAD commit SHA when this worktree thread was created (used for detached HEAD guard). */
  worktreeBaseHead?: string;
  providerSessionIds: Partial<Record<AgentId, string>>;
  providerSessionCwds?: Partial<Record<AgentId, string>>;
  memberSessionIds?: Record<string, string>;
  memberSessionCwds?: Record<string, string>;
  memberCursors?: Record<string, number>;
  memberEfforts?: Record<string, ReasoningEffort>;
  memberLastActiveAt?: Record<string, string>;
  memberContextTokens?: Record<string, number>;
  memberSessionUsageSnapshots?: Record<string, SessionUsageSnapshot>;
  memberPendingCompaction?: Record<string, boolean>;
  memberCompactedSummaries?: Record<string, string>;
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
  slashCommands: SlashCommand[];
  preferences: AppPreferences;
}

export interface CompactThreadSessionResult {
  ok: boolean;
  compacted: boolean;
  error?: string;
  state?: AppStateSnapshot;
}

export interface GitFileChange {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitCommitReviewToken {
  worktreeRoot: string;
  /** Symbolic HEAD branch ref (e.g. `"refs/heads/main"`), or `null` when HEAD is detached. */
  branch: string | null;
  headSha: string;
  /** Immutable tree SHA of `HEAD` (or Git empty tree on unborn HEAD) paired with `indexTreeSha`. */
  baseTreeSha: string;
  indexTreeSha: string;
  scopePrefix: string;
  stagedPaths: string[];
  outsideStagedPaths: string[];
}

export interface GitStatusSnapshot {
  isGitRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
  headSummary: string;
  commitReview?: GitCommitReviewToken;
  /** Staged diff scoped to this directory generated from the exact immutable `(baseTreeSha, indexTreeSha)` pair in `commitReview`. */
  commitStagedDiff?: string;
  error?: string;
}

export type WorktreeWriteOperationKind =
  | "agent-run"
  | "file-save"
  | "rules-sync"
  | "git-stage"
  | "git-commit"
  | "rollback"
  | "merge"
  | "worktree-alloc"
  | "worktree-remove";

export type WorktreeLockState = "running" | "stopping" | "stuck";

export type WorktreeBusyPolicy = "reject" | "wait";

export interface WorktreeLockHolder {
  leaseId: string;
  worktreeKey: string;
  kind: WorktreeWriteOperationKind;
  state: WorktreeLockState;
  label: string;
  threadId?: string;
  threadTitle?: string;
  memberHandle?: string;
  startedAt: string;
  survivingPgid?: number;
}

export interface GitCommitResult {
  ok: boolean;
  hash?: string;
  summary?: string;
  warning?: string;
  code?: "worktree_busy";
  lockHolder?: WorktreeLockHolder;
  error?: string;
}

export type WorktreeMergeReviewStatus =
  | "ready"
  | "target_dirty"
  | "target_branch_mismatch"
  | "target_merge_in_progress"
  | "error";

export type WorktreeMergeStaleReason =
  | "candidate_changed"
  | "target_advanced"
  | "target_branch_changed"
  | "target_dirty"
  | "target_merge_in_progress"
  | "merge_conflict";

export interface WorktreeMergeReviewToken {
  candidateWorktreeKey: string;
  candidateBranch: string;
  candidateHeadSha: string;
  candidateTreeSha: string;
  candidateDirty: boolean;
  targetWorktreeKey: string;
  /** Canonical symbolic branch ref (e.g. `refs/heads/main`), or `null` when detached HEAD. */
  targetBranch: string | null;
  targetHeadSha: string;
  targetTreeSha: string;
  mergeBaseSha: string;
  targetAheadCount: number;
  changedPaths: string[];
  reviewedAt: string;
}

export interface WorktreeMergeReviewBundle {
  ok: boolean;
  status: WorktreeMergeReviewStatus;
  review?: WorktreeMergeReviewToken;
  diff?: string;
  targetDirtyPaths?: string[];
  error?: string;
}

export interface WorktreeSafetySummary {
  worktreePath: string;
  branch?: string;
  exists: boolean;
  uncommittedCount: number;
  untrackedCount: number;
  unmergedCommitCount: number;
  samplePaths: string[];
  unmergedCommitSubjects: string[];
  hasPotentialDataLoss: boolean;
  warning?: string;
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
  | { type: "thread-updated"; thread: Thread }
  | { type: "detections-updated"; detections: Record<AgentId, AgentDetection> }
  | { type: "preview-updated"; state: PreviewWorkspaceState }
  | { type: "terminal-output"; workspacePath: string; data: string }
  | { type: "terminal-exit"; workspacePath: string; code: number | null }
  | { type: "plugins-updated"; workspacePath: string | null }
  | { type: "focus-thread"; threadId: string }
  | {
      type: "worktree-waiter-updated";
      waiterId: string;
      threadId: string;
      status: "queued" | "started" | "canceled" | "failed";
      lockHolder?: WorktreeLockHolder;
      error?: string;
    };

export interface SendMessageInput {
  threadId: string;
  prompt: string;
  attachments?: ImageAttachment[];
  agentId?: AgentId;
  targetMemberId?: string;
  permissionMode?: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  dispatchMode?: DispatchMode;
  /** Parallel execution safety mode: default "read-only" (plan), or "worktree" (per-model isolated branch). */
  parallelWriteMode?: ParallelWriteMode;
  /** In a running group chat, immediately abort the current speaker and execute this user command next. */
  interrupt?: boolean;
  /** Behavior when the target Git worktree write lock is held by another operation (default "reject"). */
  onBusy?: WorktreeBusyPolicy;
}

export interface CreateGroupThreadInput {
  workspaceId: string;
  title: string;
  members: ThreadMember[];
  groupMode?: GroupChatMode;
  groupTopic?: string;
  groupMaxRounds?: number;
  permissionMode?: PermissionMode;
}

export interface LocalFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes?: number;
}

export interface LocalFileRequest {
  targetPath: string;
  cwd?: string;
  hintPaths?: string[];
  line?: number;
  endLine?: number;
}

export interface LocalFileOpenRequest extends LocalFileRequest {
  revealInFinder?: boolean;
}

export interface LocalFilePreviewResult {
  ok: boolean;
  kind?: "file" | "directory";
  resolvedPath: string;
  displayPath: string;
  sizeBytes?: number;
  lineCount?: number;
  /** Digest of complete editable UTF-8 bytes, not a truncated preview. */
  revision?: string;
  content?: string;
  imageDataUrl?: string;
  mimeType?: string;
  language?: string;
  entries?: LocalFileEntry[];
  truncated?: boolean;
  binary?: boolean;
  line?: number;
  endLine?: number;
  error?: string;
}

export interface LocalFileOpenResult {
  ok: boolean;
  resolvedPath?: string;
  openedWith?: string;
  error?: string;
}

export interface LocalFileWriteRequest {
  targetPath: string;
  cwd?: string;
  content: string;
  expectedRevision: string;
}

export interface LocalFileWriteResult {
  ok: boolean;
  resolvedPath?: string;
  sizeBytes?: number;
  lineCount?: number;
  revision?: string;
  conflict?: boolean;
  code?: "worktree_busy";
  lockHolder?: WorktreeLockHolder;
  error?: string;
}

export interface WorkspaceSearchRequest {
  cwd: string;
  query: string;
  caseSensitive?: boolean;
  maxResults?: number;
}

export interface WorkspaceSearchMatch {
  filePath: string;
  relativePath: string;
  line: number;
  column: number;
  preview: string;
}

export interface WorkspaceSearchResult {
  ok: boolean;
  matches: WorkspaceSearchMatch[];
  truncated?: boolean;
  engine?: "rg" | "node";
  error?: string;
}

export interface OrchestratorApi {
  getState(): Promise<AppStateSnapshot>;
  rescanAgents(): Promise<Record<AgentId, AgentDetection>>;
  updateAgentConfig(agentId: AgentId, patch: Partial<AgentConfig>): Promise<AppStateSnapshot>;

  pickWorkspaceFolder(): Promise<string | null>;
  addWorkspace(folderPath: string): Promise<AppStateSnapshot>;
  removeWorkspace(
    workspaceId: string,
    options?: { force?: boolean; keepWorktrees?: boolean },
  ): Promise<{
    ok: boolean;
    requiresForce?: boolean;
    safetyItems?: WorktreeSafetySummary[];
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    error?: string;
    state: AppStateSnapshot;
  }>;

  pickImages(): Promise<ImageAttachment[]>;
  importImagePaths(filePaths: string[]): Promise<ImageAttachment[]>;
  saveClipboardImage(dataUrl: string, name?: string): Promise<ImageAttachment>;

  createThread(workspaceId: string, agentId?: AgentId): Promise<{ state: AppStateSnapshot; thread: Thread }>;
  createGroupThread(input: CreateGroupThreadInput): Promise<{ state: AppStateSnapshot; thread: Thread }>;
  createWorktreeThread(
    workspaceId: string,
    branchHint?: string,
  ): Promise<{ ok: boolean; state?: AppStateSnapshot; thread?: Thread; error?: string }>;
  prepareWorktreeMergeReview(threadId: string): Promise<WorktreeMergeReviewBundle>;
  mergeWorktreeThread(
    threadId: string,
    review?: WorktreeMergeReviewToken,
  ): Promise<{
    ok: boolean;
    summary?: string;
    warning?: string;
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    staleReason?: WorktreeMergeStaleReason;
    conflictPaths?: string[];
    targetDirtyPaths?: string[];
    refreshedReview?: WorktreeMergeReviewBundle;
    error?: string;
    state: AppStateSnapshot;
  }>;
  removeWorktreeThread(
    threadId: string,
    options?: { force?: boolean },
  ): Promise<{
    ok: boolean;
    requiresForce?: boolean;
    safety?: WorktreeSafetySummary;
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    error?: string;
    state: AppStateSnapshot;
  }>;
  renameThread(threadId: string, title: string): Promise<AppStateSnapshot>;
  updateThreadSettings(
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
  ): Promise<AppStateSnapshot>;
  deleteThread(
    threadId: string,
    options?: { force?: boolean; keepWorktrees?: boolean },
  ): Promise<{
    ok: boolean;
    requiresForce?: boolean;
    safetyItems?: WorktreeSafetySummary[];
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    error?: string;
    state: AppStateSnapshot;
  }>;
  clearThreadSession(threadId: string, agentId: AgentId, memberId?: string): Promise<AppStateSnapshot>;
  compactThreadSession(
    threadId: string,
    agentId: AgentId,
    memberId?: string,
    focusNote?: string,
  ): Promise<AppStateSnapshot>;

  sendMessage(input: SendMessageInput): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    queued?: boolean;
    waiterId?: string;
    lockHolder?: WorktreeLockHolder;
    warning?: string;
    error?: string;
  }>;
  retryTurn(
    threadId: string,
    turnId: string,
    options?: { rollbackCode?: boolean; onBusy?: WorktreeBusyPolicy },
  ): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    queued?: boolean;
    waiterId?: string;
    lockHolder?: WorktreeLockHolder;
    error?: string;
    warning?: string;
    state?: AppStateSnapshot;
  }>;
  editAndResendTurn(
    threadId: string,
    userTurnId: string,
    newPrompt: string,
    options?: { rollbackCode?: boolean; onBusy?: WorktreeBusyPolicy },
  ): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    queued?: boolean;
    waiterId?: string;
    lockHolder?: WorktreeLockHolder;
    error?: string;
    warning?: string;
    state?: AppStateSnapshot;
  }>;
  forkThread(
    threadId: string,
    upToTurnId: string,
  ): Promise<{ ok: boolean; error?: string; state?: AppStateSnapshot; thread?: Thread }>;
  exportThreadMarkdown(
    threadId: string,
  ): Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }>;
  continueGroupChat(
    threadId: string,
    extraRounds?: number,
    options?: { onBusy?: WorktreeBusyPolicy },
  ): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    queued?: boolean;
    waiterId?: string;
    lockHolder?: WorktreeLockHolder;
    error?: string;
  }>;
  abortRun(threadId: string): Promise<void>;
  cancelWorktreeWaiter(waiterId: string): Promise<{ ok: boolean; canceled: boolean }>;
  confirmPendingRelay(input: {
    threadId: string;
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
    overridePermissionMode?: PermissionMode;
    onBusy?: WorktreeBusyPolicy;
  }): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    queued?: boolean;
    waiterId?: string;
    lockHolder?: WorktreeLockHolder;
    error?: string;
  }>;
  cancelPendingRelay(threadId: string): Promise<AppStateSnapshot>;
  prepareParallelAdoptionReview(
    threadId: string,
    turnId: string,
  ): Promise<WorktreeMergeReviewBundle>;
  adoptParallelWorktree(
    threadId: string,
    turnId: string,
    review?: WorktreeMergeReviewToken,
  ): Promise<{
    ok: boolean;
    summary?: string;
    warning?: string;
    remainingCandidates?: number;
    cleanupWarning?: string;
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    staleReason?: WorktreeMergeStaleReason;
    conflictPaths?: string[];
    targetDirtyPaths?: string[];
    refreshedReview?: WorktreeMergeReviewBundle;
    error?: string;
    state?: AppStateSnapshot;
  }>;
  discardParallelWorktrees(
    threadId: string,
    parallelGroupId: string,
    options?: { force?: boolean },
  ): Promise<{
    ok: boolean;
    requiresForce?: boolean;
    safetyItems?: WorktreeSafetySummary[];
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    error?: string;
    state?: AppStateSnapshot;
  }>;

  getGitStatus(cwd: string): Promise<GitStatusSnapshot>;
  getGitDiff(cwd: string, filePath?: string, staged?: boolean): Promise<string>;
  stageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot>;
  unstageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot>;
  stageAll(cwd: string): Promise<GitStatusSnapshot>;
  commitGit(cwd: string, message: string, review?: GitCommitReviewToken): Promise<GitCommitResult>;
  listWorkspaceFiles(cwd: string): Promise<string[]>;
  getCheckpointDiff(cwd: string, beforeTree: string, afterTree?: string): Promise<string>;
  rollbackToCheckpoint(
    threadId: string,
    turnId: string,
  ): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    error?: string;
    state?: AppStateSnapshot;
  }>;

  terminalStart(workspacePath: string): Promise<{ running: boolean; buffer: string }>;
  terminalWrite(workspacePath: string, data: string): Promise<void>;
  terminalStop(workspacePath: string): Promise<void>;
  terminalClear(workspacePath: string): Promise<void>;

  updatePreferences(patch: Partial<AppPreferences>): Promise<AppStateSnapshot>;
  saveSlashCommands(commands: SlashCommand[]): Promise<AppStateSnapshot>;
  updateWorkspaceRules(
    workspaceId: string,
    rules: string,
    syncToAgentsMd?: boolean,
  ): Promise<AppStateSnapshot>;
  readWorkspaceRulesFile(workspacePath: string): Promise<{ content: string; source: string | null }>;

  openInFinder(targetPath: string): Promise<void>;
  openInTerminal(targetPath: string): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  readLocalPath(input: LocalFileRequest): Promise<LocalFilePreviewResult>;
  openLocalPath(input: LocalFileOpenRequest): Promise<LocalFileOpenResult>;
  writeLocalFile(input: LocalFileWriteRequest): Promise<LocalFileWriteResult>;
  searchWorkspaceContent(input: WorkspaceSearchRequest): Promise<WorkspaceSearchResult>;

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

  pluginsGetSnapshot(workspacePath?: string): Promise<PluginLibrarySnapshot>;
  pluginsRescan(workspacePath?: string): Promise<PluginLibrarySnapshot>;
  pluginsToggle(input: {
    pluginId: string;
    enabled: boolean;
    workspacePath?: string;
  }): Promise<{ ok: boolean; error?: string; snapshot: PluginLibrarySnapshot }>;
  pluginsUpdateSettings(input: {
    pluginId: string;
    settings: PluginSettingsMap;
    workspacePath?: string;
  }): Promise<{ ok: boolean; error?: string; snapshot: PluginLibrarySnapshot }>;
  pluginsInstallMarketplace(input: {
    pluginId: string;
    scope: PluginScope;
    workspacePath?: string;
    registryId?: string;
  }): Promise<{
    ok: boolean;
    error?: string;
    plugin?: InstalledPluginRecord;
    snapshot: PluginLibrarySnapshot;
  }>;
  pluginsPickAndImport(input: {
    scope: PluginScope;
    workspacePath?: string;
  }): Promise<{
    ok: boolean;
    canceled?: boolean;
    error?: string;
    plugin?: InstalledPluginRecord;
    snapshot: PluginLibrarySnapshot;
  }>;
  pluginsCreateLocal(input: CreateLocalPluginInput): Promise<{
    ok: boolean;
    error?: string;
    plugin?: InstalledPluginRecord;
    snapshot: PluginLibrarySnapshot;
  }>;
  pluginsUninstall(input: {
    pluginId: string;
    scope: PluginScope;
    workspacePath?: string;
  }): Promise<{ ok: boolean; error?: string; snapshot: PluginLibrarySnapshot }>;
  pluginsExport(input: ExportPluginBundleInput): Promise<ExportPluginBundleResult>;
  pluginsReadSource(input: ReadPluginEditableSourceInput): Promise<ReadPluginEditableSourceResult>;
  pluginsProbeExternalAdapter(input: ProbeExternalAdapterInput): Promise<ProbeExternalAdapterResult>;
  pluginsOpenDir(input: {
    pluginId?: string;
    scope: PluginScope;
    workspacePath?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  pluginsAddRegistry(input: {
    name?: string;
    url: string;
    workspacePath?: string;
  }): Promise<{
    ok: boolean;
    error?: string;
    fetchError?: string;
    registry?: PluginRegistryConfig;
    snapshot: PluginLibrarySnapshot;
  }>;
  pluginsRemoveRegistry(input: {
    registryId: string;
    workspacePath?: string;
  }): Promise<{ ok: boolean; error?: string; snapshot: PluginLibrarySnapshot }>;
  pluginsRefreshRegistries(workspacePath?: string): Promise<{
    ok: boolean;
    errors: Array<{ registryId: string; error: string }>;
    snapshot: PluginLibrarySnapshot;
  }>;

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
    "claude-code": {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: "high",
      extraArgs: "",
      envVars: {},
    },
    opencode: {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: "high",
      extraArgs: "",
      envVars: {},
    },
    qoder: {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: "high",
      extraArgs: "",
      envVars: {},
    },
    devin: {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: "high",
      extraArgs: "",
      envVars: {},
    },
    antigravity: {
      enabled: true,
      binaryPath: "",
      defaultMode: "edit",
      model: "",
      defaultEffort: "high",
      extraArgs: "",
      envVars: {},
    },
  };
}

export function createDefaultPreferences(): AppPreferences {
  return {
    desktopNotifications: true,
    collapseIntermediateTurns: true,
    costGuardVersion: 4,
    costGuardEnabled: true,
    maxStepsPerTurn: 100,
    maxCumulativeTokensPerTurn: 3_000_000,
    maxTurnDurationMinutes: 20,
    autoCompactWindowPercent: 85,
    autoCompactThresholdTokens: 0,
    staleCacheMinutes: 0,
  };
}

export function createDefaultSlashCommands(): SlashCommand[] {
  return [
    {
      id: "cmd_review",
      trigger: "review",
      label: "修改并自动审查",
      description: "指派第一模型改动代码，完成后自动交由第二模型逐项审查",
      template:
        "{{first}} 帮我完成以下改动：\n\n完成后请 {{second}} 逐项审核代码质量、边界情况与潜在回归，通过后由对方汇报最终结论。",
      builtin: true,
    },
    {
      id: "cmd_parallel",
      trigger: "compare",
      label: "多模型同题方案对比",
      description: "同时让多个模型独立给出架构/实现方案（建议切至「并行对比」）",
      template:
        "{{first}} {{second}} 请各自独立分析以下需求并给出具体实现方案、改动文件清单与利弊对比（先只分析方案，不要直接修改代码）：\n",
      builtin: true,
    },
    {
      id: "cmd_fix",
      trigger: "fix",
      label: "定位 Bug 并验证修复",
      description: "排查根因、实施最小修复并跑通构建或测试验证",
      template:
        "请先定位以下问题的根因，实施最小、干净的修复，并运行相关类型检查/构建/测试验证修复有效：\n",
      builtin: true,
    },
    {
      id: "cmd_diff",
      trigger: "diff",
      label: "审查当前未提交改动",
      description: "基于当前工作区 git diff 做全面 Code Review",
      template:
        "请检查当前工作区的 git diff，按严重程度列出潜在 Bug、类型问题、遗漏边界或代码风格建议；如无问题请给出简要提交说明。",
      builtin: true,
    },
    {
      id: "cmd_mindmap",
      trigger: "mindmap",
      label: "生成交互式思维导图",
      description: "将需求拆解、代码架构或实现计划输出为交互式思维导图",
      template:
        "请用 `mindmap` 代码块（使用 `# 主题`、`## 分支` 和缩进 `- 子节点 — 简短说明 [重点/进行中/风险]` 层级结构）为以下内容生成清晰的交互式思维导图，并附上简明要点说明：\n",
      builtin: true,
    },
    {
      id: "cmd_flow",
      trigger: "flow",
      label: "生成架构 / 流程图",
      description: "将系统架构、调用链路或状态流转可视化为交互式流程图",
      template:
        "请用 `flowchart` 代码块（使用 `flowchart LR` 或 `TD`，可配合 `subgraph` 分层、`[矩形]`/`{判断}`/`[(数据库)]`/`([起止])` 节点与 `-->|说明|` 连线）为以下内容绘制交互式架构/流程图：\n",
      builtin: true,
    },
    {
      id: "cmd_plan_map",
      trigger: "plan-map",
      label: "可视化方案对比与落地导图",
      description: "先输出多方案对比卡片权衡利弊，再用思维导图拆解推荐方案的实施路径",
      template:
        "请先用 `compare` 代码块对比 2–3 个可行方案（每个方案以 `## 方案名 [推荐]` 开头，列出 `复杂度: ... | 风险: ...` 指标、优点/缺点与结论），再用 `mindmap` 代码块给出推荐方案的分阶段落地思维导图：\n",
      builtin: true,
    },
  ];
}
