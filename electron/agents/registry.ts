import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildMentionCatalog,
  makeParticipantKey,
  type MentionableModel,
} from "../../shared/catalog";
import { detectDesignatedReporter } from "../../shared/dispatch";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  isValidPermissionMode,
  REASONING_EFFORT_LABELS,
  type ActivatedSkillRecord,
  type AgentDetection,
  type AgentId,
  type AppPreferences,
  type CheckpointOrigin,
  type CompactThreadSessionResult,
  type DeclaredExternalAdapterRecord,
  type DispatchMode,
  type ExternalPluginAdapterBridge,
  type ExternalPluginAdapterFactory,
  type GroupChatMode,
  type ImageAttachment,
  type ParallelWorktreeState,
  type ParallelWriteMode,
  type PendingRelay,
  type PermissionMode,
  type ReadOnlyEnforcementLevel,
  type ReasoningEffort,
  type RelayMode,
  type SendMessageInput,
  type SessionUsageSnapshot,
  type StreamEvent,
  type Thread,
  type ToolCallItem,
  type Turn,
  type TurnCheckpoint,
  type UsageStats,
  type WorktreeBusyPolicy,
  type WorktreeLockHolder,
  type WorktreeMergeReviewBundle,
  type WorktreeMergeReviewToken,
  type WorktreeMergeStaleReason,
  type WorktreeSafetySummary,
} from "../../shared/types";
import {
  computeContextWindowTokens,
  computeEffectiveBillableTokens,
  computeTurnTotalTokens,
} from "../../shared/usage";
import { shouldAutoPromptVisualHint } from "../../shared/visualBlocks";
import { readContainedWorkspaceFile } from "../files/workspaceRules";
import { sameCheckpointOrigin, type GitService } from "../git/GitService";
import {
  WorktreeWriteGate,
  type WorktreeAcquireResult,
  type WorktreeLeaseMetadata,
  type WorktreeWriteLease,
} from "../git/WorktreeWriteGate";
import type { PluginService } from "../plugins/PluginService";
import type { LocalStore, UserMessageSettings } from "../store/LocalStore";
import { AntigravityAdapter } from "./antigravityAdapter";
import { ClaudeCodeAdapter } from "./claudeCodeAdapter";
import { CodexAdapter } from "./codexAdapter";
import {
  evaluateOverflowAutoRetryEligibility,
  formatTokensCompact,
  isContextOverflowError,
  resolveAutoCompactCeiling,
  STALE_CACHE_MIN_CONTEXT_TOKENS,
  TurnCostGuard,
} from "./costGuard";
import { DeepSeekHarnessAdapter } from "./deepseekHarnessAdapter";
import { DevinAdapter } from "./devinAdapter";
import { agentSupportsStructuredToolStream } from "./ndjson";
import {
  mergeIncomingUsage,
  type AuxiliaryUsageOverhead,
  type RawSessionSnapshot,
} from "./usageMerge";
import {
  buildCollabPrompt,
  buildCompactContextDigest,
  buildGroupChatPrompt,
  buildModelCompactionPrompt,
  buildVisualCanvasHint,
  extractAutoRelayTargets,
  extractGroupNextSpeakers,
  extractHandoffNote,
  findMentionedModelsInOrder,
  hasBroadcastAllMention,
  isCasualGroupMessage,
  isGroupPauseCue,
  pickNextGroupSpeaker,
} from "./groupProtocol";
import { OpenCodeAdapter } from "./openCodeAdapter";
import { QoderAdapter } from "./qoderAdapter";
import {
  cleanupSpawnSpecFiles,
  terminateActiveStreamingClis,
  type AgentAdapter,
  type AgentSpawnSpec,
  type NormalizedAgentEvent,
} from "./types";
import { ZCodeAdapter } from "./zcodeAdapter";

export interface RunNotificationSummary {
  threadId: string;
  workspaceName: string;
  title: string;
  kind: "completed" | "error" | "confirm";
  detail: string;
}

function resolveDefaultParticipant(
  catalog: MentionableModel[],
  agentId: AgentId,
  model: string,
  reasoningEffort?: ReasoningEffort,
): MentionableModel {
  const key = makeParticipantKey(agentId, model);
  const exact = catalog.find((item) => item.participantKey === key);
  if (exact) {
    return {
      ...exact,
      reasoningEffort: reasoningEffort ?? exact.reasoningEffort,
    };
  }
  const byAgent = catalog.find((item) => item.agentId === agentId);
  if (byAgent) {
    return {
      ...byAgent,
      model: model || byAgent.model,
      reasoningEffort: reasoningEffort ?? byAgent.reasoningEffort,
    };
  }
  return {
    participantKey: key,
    handle: model || agentId,
    aliases: [],
    agentId,
    model,
    modelName: model || agentId,
    reasoningEffort,
    supportedEfforts: [],
    ready: true,
  };
}

function getParticipantSessionId(
  thread: Thread,
  participant: MentionableModel,
  effectiveCwd?: string,
): string | undefined {
  const normalizedCwd = effectiveCwd?.trim() ? path.resolve(effectiveCwd.trim()) : undefined;
  const memberSessionId = thread.memberSessionIds?.[participant.participantKey];
  if (memberSessionId) {
    const recordedCwd = thread.memberSessionCwds?.[participant.participantKey];
    if (normalizedCwd && recordedCwd && path.resolve(recordedCwd) !== normalizedCwd) {
      return undefined;
    }
    return memberSessionId;
  }
  if (thread.agentId === participant.agentId && (!thread.model || thread.model === participant.model)) {
    const providerSessionId = thread.providerSessionIds[participant.agentId];
    if (providerSessionId) {
      const recordedCwd = thread.providerSessionCwds?.[participant.agentId];
      if (normalizedCwd && recordedCwd && path.resolve(recordedCwd) !== normalizedCwd) {
        return undefined;
      }
      return providerSessionId;
    }
  }
  return undefined;
}

function getParticipantHistoryCursor(
  thread: Thread,
  participant: MentionableModel,
  cwd: string,
): number {
  const key = participant.participantKey;
  const cursor = Math.max(0, Math.min(thread.memberCursors?.[key] ?? 0, thread.turns.length));
  if (!cursor || thread.memberPendingCompaction?.[key]) return cursor;
  const session = getParticipantSessionId(thread, participant, cwd);
  if (!session) return 0;

  // Repair old persisted cursors potentially advanced by a candidate on a different worktree.
  let sawCandidate = false;
  for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
    const turn = thread.turns[i];
    if (turn.role !== "assistant" || turn.memberId !== key) continue;
    if (turn.parallelWorktree) {
      sawCandidate = true;
      continue;
    }
    if (turn.status === "completed" && turn.providerSessionId === session) {
      return sawCandidate ? Math.min(cursor, i + 1) : cursor;
    }
  }
  return sawCandidate ? 0 : cursor;
}

const AGENTS_NATIVE_AGENTS_MD = new Set<AgentId>([
  "codex",
  "deepseek-harness",
  "opencode",
  "devin",
  "zcode",
]);

const AGENTS_NATIVE_CLAUDE_MD = new Set<AgentId>([
  "claude-code",
  "qoder",
  "devin",
  "opencode",
]);

/**
 * Resolves workspace rules to inject into `<project_rules>` WITHOUT duplicating files that
 * the target CLI already auto-loads natively into its own system prompt (`AGENTS.md` / `CLAUDE.md`),
 * saving 2K–3.5K redundant input tokens on every step of every new session.
 */
export function resolveEffectiveProjectRules(
  cwd: string,
  workspaceRules?: string,
  agentId?: AgentId,
): string {
  const readTrimmed = (segments: readonly string[]): string =>
    readContainedWorkspaceFile(cwd, segments)?.trim() ?? "";

  if (workspaceRules && workspaceRules.trim().length > 0) {
    const trimmed = workspaceRules.trim();
    // If user synced Orchestrator rules verbatim into AGENTS.md and this CLI natively loads AGENTS.md,
    // skip injecting a second duplicate copy into the user prompt.
    if (agentId && AGENTS_NATIVE_AGENTS_MD.has(agentId)) {
      const nativeAgentsMd = readTrimmed(["AGENTS.md"]);
      if (nativeAgentsMd && nativeAgentsMd === trimmed) {
        return "";
      }
    }
    return trimmed.slice(0, 6000);
  }

  const candidates: Array<{ segments: readonly string[]; nativeSkip: boolean }> = [
    {
      segments: ["AGENTS.md"],
      nativeSkip: Boolean(agentId && AGENTS_NATIVE_AGENTS_MD.has(agentId)),
    },
    {
      segments: [".orchestrator", "rules.md"],
      nativeSkip: false,
    },
    {
      segments: ["CLAUDE.md"],
      nativeSkip: Boolean(agentId && AGENTS_NATIVE_CLAUDE_MD.has(agentId)),
    },
  ];
  for (const candidate of candidates) {
    const text = readTrimmed(candidate.segments);
    if (!text) continue;
    if (candidate.nativeSkip) return "";
    return text.slice(0, 6000);
  }
  return "";
}

function getLatestUserPrompt(turns: Turn[]): string {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i].role === "user") {
      return turns[i].content;
    }
  }
  return "";
}

function resolveRelayMode(thread: Thread): RelayMode {
  if (thread.relayMode) return thread.relayMode;
  return thread.autoRelayEnabled === false ? "manual" : "auto";
}

function isValidGitWorktreeDir(dirPath: string): boolean {
  const trimmed = dirPath.trim();
  if (!trimmed) return false;
  try {
    if (!fs.statSync(trimmed).isDirectory()) return false;
    const gitMarkerPath = path.join(trimmed, ".git");
    const markerStat = fs.statSync(gitMarkerPath);
    if (markerStat.isDirectory()) return true;
    if (markerStat.isFile()) {
      const content = fs.readFileSync(gitMarkerPath, "utf8");
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (match?.[1]) {
        const gitDirTarget = path.resolve(trimmed, match[1].trim());
        return fs.existsSync(gitDirTarget);
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Resolves the execution working directory for a thread.
 * Fail-closed invariant: if the thread is bound to an isolated Git worktree and that worktree
 * directory has been removed or invalidated, NEVER silently fall back to the main workspace!
 */
function resolveThreadExecutionCwd(
  thread: Thread,
  workspacePath: string,
): { ok: true; cwd: string } | { ok: false; error: string } {
  if (!thread.worktreePath && !thread.worktreeBranch) {
    return { ok: true, cwd: workspacePath };
  }
  const wtPath = thread.worktreePath?.trim();
  if (!wtPath) {
    return {
      ok: false,
      error:
        "当前会话绑定了隔离 Worktree 分支，但隔离目录路径缺失；为防止改动意外写入主工作区已停止执行。请先清理 Worktree 解除绑定，或新建隔离 Worktree 会话。",
    };
  }
  if (!isValidGitWorktreeDir(wtPath)) {
    return {
      ok: false,
      error: `当前会话绑定的隔离 Worktree 目录已不存在或已失效（${wtPath}），为防止改动意外写入主工作区已停止执行。请点击右侧 Git 面板「清理 Worktree」解除绑定后再在主工作区运行，或新建隔离 Worktree 会话。`,
    };
  }
  return { ok: true, cwd: wtPath };
}

interface AllocatedParallelWorktree {
  worktreePath: string;
  branch: string;
  baseBranch?: string;
  baseHead?: string;
}

interface PendingGroupSteer {
  prompt: string;
  attachments: ImageAttachment[];
  permissionMode: PermissionMode;
  dispatchMode?: DispatchMode;
}

interface ResolvedGroupMember {
  participant: MentionableModel;
  role?: string;
}

interface RerunMessage {
  fromUserTurnId: string;
  rollbackCode?: boolean;
}

type MessageDispatchResult = {
  ok: boolean;
  code?: "worktree_busy";
  queued?: boolean;
  waiterId?: string;
  lockHolder?: WorktreeLockHolder;
  error?: string;
  warning?: string;
};
type UserMessageCommitResult =
  | { ok: true; warning?: string }
  | { ok: false; error: string };
type CommitUserMessage = (turn: Turn, settings: UserMessageSettings) => Promise<UserMessageCommitResult>;

export class AgentOrchestrator {
  private readonly store: LocalStore;
  private readonly gitService?: GitService;
  private readonly pluginService?: PluginService;
  private readonly writeGate: WorktreeWriteGate;
  private readonly adapters: Record<AgentId, AgentAdapter>;
  private readonly fallbackExternalAdapterFactories = new Map<
    string,
    ExternalPluginAdapterFactory
  >();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activeStepControllers = new Map<string, AbortController>();
  private readonly activeGroupLoopThreads = new Set<string>();
  private readonly compactingThreads = new Set<string>();
  private readonly pendingGroupSteers = new Map<string, PendingGroupSteer>();
  private readonly pendingGroupSteerLocks = new Map<string, Promise<WorktreeAcquireResult>>();
  private readonly pendingMutatingThreads = new Set<string>();
  private readonly threadWriteLeases = new Map<string, Set<WorktreeWriteLease>>();
  private readonly threadSurvivingPgidsByCwd = new Map<string, Map<string, Set<number>>>();
  private readonly listeners = new Set<(event: StreamEvent) => void>();
  private readonly runEndListeners = new Set<(summary: RunNotificationSummary) => void>();
  private detections: Record<AgentId, AgentDetection>;

  constructor(
    store: LocalStore,
    gitService?: GitService,
    pluginService?: PluginService,
    writeGate?: WorktreeWriteGate,
  ) {
    this.store = store;
    this.gitService = gitService;
    this.pluginService = pluginService;
    this.writeGate = writeGate ?? new WorktreeWriteGate();
    this.adapters = {
      codex: new CodexAdapter(),
      "deepseek-harness": new DeepSeekHarnessAdapter(),
      zcode: new ZCodeAdapter(),
      "claude-code": new ClaudeCodeAdapter(),
      opencode: new OpenCodeAdapter(),
      qoder: new QoderAdapter(),
      devin: new DevinAdapter(),
      antigravity: new AntigravityAdapter(),
    };
    const initialDetections = {} as Record<AgentId, AgentDetection>;
    for (const id of AGENT_ORDER) {
      initialDetections[id] = {
        id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "尚未检测",
        checkedAt: "",
        models: [],
      };
    }
    this.detections = initialDetections;
  }

  getWriteGate(): WorktreeWriteGate {
    return this.writeGate;
  }

  cancelWorktreeWaiter(waiterId: string): boolean {
    return this.writeGate.cancelWaiter(waiterId);
  }

  private registerThreadLease(threadId: string, lease: WorktreeWriteLease): void {
    let set = this.threadWriteLeases.get(threadId);
    if (!set) {
      set = new Set();
      this.threadWriteLeases.set(threadId, set);
    }
    set.add(lease);
  }

  private recordSurvivingPgid(threadId: string, cwd: string, pgid: number): void {
    if (!Number.isInteger(pgid) || pgid <= 0) return;
    let byCwd = this.threadSurvivingPgidsByCwd.get(threadId);
    if (!byCwd) {
      byCwd = new Map();
      this.threadSurvivingPgidsByCwd.set(threadId, byCwd);
    }
    const resolved = path.resolve(cwd);
    let pgids = byCwd.get(resolved);
    if (!pgids) {
      pgids = new Set();
      byCwd.set(resolved, pgids);
    }
    pgids.add(pgid);
  }

  private hasLiveSurvivingPgid(threadId: string, cwd: string): boolean {
    const byCwd = this.threadSurvivingPgidsByCwd.get(threadId);
    if (!byCwd) return false;
    const resolved = path.resolve(cwd);
    const pgids = byCwd.get(resolved);
    if (!pgids || pgids.size === 0) return false;
    for (const pgid of Array.from(pgids)) {
      if (!this.writeGate.isProcessGroupAlive(pgid)) {
        pgids.delete(pgid);
      }
    }
    if (pgids.size === 0) {
      byCwd.delete(resolved);
      if (byCwd.size === 0) {
        this.threadSurvivingPgidsByCwd.delete(threadId);
      }
      return false;
    }
    return true;
  }

  private releaseThreadLease(threadId: string, lease: WorktreeWriteLease | undefined, cwd?: string): void {
    // Always consume & clear recorded surviving PGIDs (even when `lease` is undefined, e.g. `plan`
    // mode) so stale PGIDs never linger and poison subsequent writable runs on the same thread.
    const survivingPgids: number[] = [];
    const byCwd = this.threadSurvivingPgidsByCwd.get(threadId);
    if (byCwd) {
      if (cwd) {
        const resolved = path.resolve(cwd);
        const pgids = byCwd.get(resolved);
        if (pgids) {
          survivingPgids.push(...pgids);
          byCwd.delete(resolved);
        }
      } else if (byCwd.size > 0) {
        for (const pgids of byCwd.values()) {
          survivingPgids.push(...pgids);
        }
        byCwd.clear();
      }
      if (byCwd.size === 0) {
        this.threadSurvivingPgidsByCwd.delete(threadId);
      }
    }
    if (!lease) return;
    if (survivingPgids.length > 0) {
      this.writeGate.releaseWithProcessCheck(lease, survivingPgids, false);
    } else {
      lease.release();
    }
    const set = this.threadWriteLeases.get(threadId);
    if (set) {
      set.delete(lease);
      if (set.size === 0) {
        this.threadWriteLeases.delete(threadId);
      }
    }
  }

  private async shrinkCommitLeaseToMain(
    commitLease: WorktreeWriteLease | undefined,
    effectiveCwd: string,
    hasExtraKeys: boolean,
    keepMain: boolean,
    mainMeta: WorktreeLeaseMetadata,
  ): Promise<{ ok: true; lease?: WorktreeWriteLease } | { ok: false; error: string }> {
    if (!commitLease) {
      return { ok: true, lease: undefined };
    }
    if (!keepMain) {
      commitLease.release();
      return { ok: true, lease: undefined };
    }
    if (!hasExtraKeys) {
      return { ok: true, lease: commitLease };
    }
    const mainKey = await this.writeGate.resolveKey(effectiveCwd);
    // Release and re-acquire synchronously with no `await` in between so no caller can interleave.
    commitLease.release();
    const reAcq = this.writeGate.tryAcquire([mainKey], mainMeta);
    if (!reAcq.ok) {
      return { ok: false, error: reAcq.error };
    }
    return { ok: true, lease: reAcq.lease };
  }

  private canBypassWriteLock(permissionMode: PermissionMode, targets: MentionableModel[]): boolean {
    return (
      permissionMode === "plan" &&
      targets.length > 0 &&
      this.findUnsafeSharedReadOnlyTargets(targets).length === 0
    );
  }

  private async acquireOrQueueWriteLock(params: {
    threadId: string;
    paths: readonly string[];
    meta: WorktreeLeaseMetadata;
    onBusy?: WorktreeBusyPolicy;
    retryDispatch: () => Promise<MessageDispatchResult>;
  }): Promise<
    | { ok: true; lease: WorktreeWriteLease }
    | { ok: false; result: MessageDispatchResult }
  > {
    const acquired = await this.writeGate.tryAcquireForPaths(params.paths, params.meta);
    if (acquired.ok) {
      return { ok: true, lease: acquired.lease };
    }
    if (params.onBusy === "wait" && !this.writeGate.isShuttingDown()) {
      // Cancel any prior queued waiter for the same thread before adding the new one.
      this.writeGate.cancelWaitersForThread(params.threadId);
      let assignedWaiterId = "";
      const { waiterId } = this.writeGate.enqueueWaiter(acquired.conflictKey, {
        threadId: params.threadId,
        onReady: async () => {
          // Yield to a macrotask when the caller's own `finally { pendingMutatingThreads.delete }`
          // has not yet flushed (e.g. lock freed inside the microtask gap before `enqueueWaiter`).
          let yields = 0;
          while (this.pendingMutatingThreads.has(params.threadId) && yields < 50) {
            yields += 1;
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          if (this.writeGate.isShuttingDown()) {
            return;
          }
          const outcome = await params.retryDispatch().catch(
            (err: unknown): MessageDispatchResult => ({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
          if (outcome.queued) {
            return;
          }
          if (outcome.ok) {
            this.broadcast({
              type: "worktree-waiter-updated",
              waiterId: assignedWaiterId,
              threadId: params.threadId,
              status: "started",
            });
          } else {
            this.broadcast({
              type: "worktree-waiter-updated",
              waiterId: assignedWaiterId,
              threadId: params.threadId,
              status: "failed",
              ...(outcome.lockHolder ? { lockHolder: outcome.lockHolder } : {}),
              error: outcome.error,
            });
          }
        },
      });
      if (!waiterId) {
        return {
          ok: false,
          result: {
            ok: false,
            code: "worktree_busy",
            lockHolder: acquired.holder,
            error: acquired.error,
          },
        };
      }
      assignedWaiterId = waiterId;
      this.broadcast({
        type: "worktree-waiter-updated",
        waiterId,
        threadId: params.threadId,
        status: "queued",
        lockHolder: acquired.holder,
      });
      return {
        ok: false,
        result: {
          ok: true,
          queued: true,
          waiterId,
          lockHolder: acquired.holder,
          warning: "已加入当前工作树等待队列，前一个写入任务退出后将自动开始。",
        },
      };
    }
    return {
      ok: false,
      result: {
        ok: false,
        code: "worktree_busy",
        lockHolder: acquired.holder,
        error: acquired.error,
      },
    };
  }

  subscribe(listener: (event: StreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onRunComplete(listener: (summary: RunNotificationSummary) => void): () => void {
    this.runEndListeners.add(listener);
    return () => {
      this.runEndListeners.delete(listener);
    };
  }

  /**
   * Registers an external plugin adapter factory (`"<pluginId>:<adapterId>"` or protocol name)
   * without modifying core built-in adapter dispatch.
   */
  registerExternalAdapterFactory(
    protocolOrKey: string,
    factory: ExternalPluginAdapterFactory,
  ): () => void {
    if (this.pluginService) {
      return this.pluginService.registerExternalAdapterFactory(protocolOrKey, factory);
    }
    const key = protocolOrKey.trim();
    if (!key) {
      throw new Error("External adapter factory key must not be empty");
    }
    this.fallbackExternalAdapterFactories.set(key, factory);
    return () => {
      if (this.fallbackExternalAdapterFactories.get(key) === factory) {
        this.fallbackExternalAdapterFactories.delete(key);
      }
    };
  }

  getDeclaredExternalAdapters(workspacePath?: string | null): DeclaredExternalAdapterRecord[] {
    return this.pluginService ? this.pluginService.getDeclaredExternalAdapters(workspacePath) : [];
  }

  resolveExternalAdapterBridge(
    pluginId: string,
    adapterId: string,
    workspacePath?: string | null,
  ): ExternalPluginAdapterBridge | null {
    return this.pluginService
      ? this.pluginService.createExternalAdapterBridge(pluginId, adapterId, workspacePath)
      : null;
  }

  private resolveWorkspaceRootForThread(thread: Thread | undefined, fallbackCwd: string): string {
    if (thread) {
      const ws = this.store.getWorkspace(thread.workspaceId);
      if (ws?.path) return ws.path;
    }
    return fallbackCwd;
  }

  private resolveRulesAndSkillsForRun(
    cwd: string,
    workspaceRules: string | undefined,
    agentId: AgentId,
    workspaceRoot?: string,
    promptText?: string,
    onDemandOnly = false,
  ): { text: string; activatedSkills: ActivatedSkillRecord[] } {
    if (onDemandOnly) {
      if (!this.pluginService || !promptText?.trim()) {
        return { text: "", activatedSkills: [] };
      }
      const resolved = this.pluginService.resolveActiveRules({
        workspacePath: workspaceRoot ?? cwd,
        agentId,
        promptText,
        onDemandOnly: true,
      });
      return { text: resolved.text, activatedSkills: resolved.activatedSkills };
    }
    const baseRules = resolveEffectiveProjectRules(cwd, workspaceRules, agentId);
    const resolved = this.pluginService
      ? this.pluginService.resolveActiveRules({
          workspacePath: workspaceRoot ?? cwd,
          agentId,
          promptText,
        })
      : { text: "", activatedSkills: [], truncatedPluginIds: [] };
    const text = !baseRules
      ? resolved.text
      : !resolved.text
        ? baseRules
        : `${baseRules}\n\n${resolved.text}`;
    return { text, activatedSkills: resolved.activatedSkills };
  }

  resolveEffectiveRulesForRun(
    cwd: string,
    workspaceRules: string | undefined,
    agentId: AgentId,
    workspaceRoot?: string,
    promptText?: string,
  ): string {
    return this.resolveRulesAndSkillsForRun(
      cwd,
      workspaceRules,
      agentId,
      workspaceRoot,
      promptText,
      false,
    ).text;
  }

  private broadcast(event: StreamEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so state cleanup never aborts
      }
    }
  }

  private notifyRunComplete(summary: RunNotificationSummary): void {
    for (const listener of this.runEndListeners) {
      try {
        listener(summary);
      } catch {
        // Isolate notification subscriber errors
      }
    }
  }

  getDetections(): Record<AgentId, AgentDetection> {
    return structuredClone(this.detections);
  }

  getActiveThreadIds(): string[] {
    return Array.from(this.activeControllers.keys());
  }

  private makeDisabledDetection(id: AgentId): AgentDetection {
    return {
      id,
      status: "disabled",
      binaryPath: null,
      runnerCommand: null,
      version: null,
      detail: "已在工作台设置中停用该智能体，不参与自动检测、模型选择与 @ 协作。",
      checkedAt: new Date().toISOString(),
      models: [],
    };
  }

  private async detectAgentSafe(id: AgentId): Promise<AgentDetection> {
    const config = this.store.getAgentConfig(id);
    if (config.enabled === false) {
      return this.makeDisabledDetection(id);
    }
    try {
      return await this.adapters[id].detect(config);
    } catch (error) {
      return {
        id,
        status: "error",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: `检测异常：${error instanceof Error ? error.message : String(error)}`,
        checkedAt: new Date().toISOString(),
        models: [],
      };
    }
  }

  async detectOne(id: AgentId): Promise<Record<AgentId, AgentDetection>> {
    const result = await this.detectAgentSafe(id);
    this.detections = {
      ...this.detections,
      [id]: result,
    };
    this.broadcast({ type: "detections-updated", detections: this.getDetections() });
    return this.getDetections();
  }

  async detectAll(): Promise<Record<AgentId, AgentDetection>> {
    const entries = await Promise.all(
      AGENT_ORDER.map(async (id) => [id, await this.detectAgentSafe(id)] as const),
    );
    const next = { ...this.detections };
    for (const [id, detection] of entries) {
      next[id] = detection;
    }
    this.detections = next;
    this.broadcast({ type: "detections-updated", detections: this.getDetections() });
    return this.getDetections();
  }

  private resolveEffectiveParticipant(
    candidate: MentionableModel,
    currentThread: Thread,
    defaultParticipant: MentionableModel,
  ): MentionableModel {
    if (candidate.explicitEffort && candidate.reasoningEffort) {
      return candidate;
    }
    const saved = currentThread.memberEfforts?.[candidate.participantKey];
    if (saved && candidate.supportedEfforts.includes(saved)) {
      return { ...candidate, reasoningEffort: saved };
    }
    if (
      candidate.participantKey === defaultParticipant.participantKey &&
      defaultParticipant.reasoningEffort
    ) {
      return { ...candidate, reasoningEffort: defaultParticipant.reasoningEffort };
    }
    return candidate;
  }

  private resolveAutoCompactCeiling(
    prefs: AppPreferences,
    participant: MentionableModel,
  ): number {
    return resolveAutoCompactCeiling(prefs, participant.contextWindow);
  }

  private isContextOverflowError(text?: string): boolean {
    return isContextOverflowError(text);
  }

  /**
   * Two-tier harness compaction summarizer:
   * 1. Queries the live warm KV-cached native CLI session using the EXACT SAME `permissionMode`
   *    and `reasoningEffort` (so token 0..N-1 stay byte-for-byte identical -> 95-99% KV-cache hit,
   *    ~10x cheaper than switching to `plan`/`low`!), with a real-time kill-switch aborting if
   *    any tool call is attempted.
   * 2. Falls back to the 10K-char structured local engineering digest if the session already
   *    overflowed or timed out.
   */
  private async summarizeSessionViaModel(params: {
    cwd: string;
    participant: MentionableModel;
    permissionMode: PermissionMode;
    sessionId?: string;
    baselineSnapshot?: SessionUsageSnapshot;
    fallbackTurns: Turn[];
    focusNote?: string;
    signal?: AbortSignal;
    onSurvivingPgid?: (pgid: number) => void;
  }): Promise<{ summary: string; byModel: boolean; overhead?: AuxiliaryUsageOverhead }> {
    const {
      cwd,
      participant,
      permissionMode,
      sessionId,
      baselineSnapshot,
      fallbackTurns,
      focusNote,
      signal,
    } = params;
    const fallback = buildCompactContextDigest(fallbackTurns, 10_000, focusNote);
    if (!sessionId || signal?.aborted) {
      return { summary: fallback, byModel: false };
    }

    const adapter = this.adapters[participant.agentId];
    const config = this.store.getAgentConfig(participant.agentId);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), 35_000);
    timer.unref?.();

    let collected = "";
    let toolCallAttempted = false;
    let summaryUsage: UsageStats | undefined;
    let sawRequestUsage = false;
    try {
      const result = await adapter.runTurn({
        cwd,
        prompt: buildModelCompactionPrompt(focusNote),
        attachments: [],
        permissionMode,
        model: participant.model,
        reasoningEffort: participant.reasoningEffort,
        sessionId,
        config,
        signal: controller.signal,
        emit: (event) => {
          if (event.type === "tool_call") {
            toolCallAttempted = true;
            controller.abort();
            return;
          }
          if (event.type === "usage") {
            const merged = mergeIncomingUsage({
              prev: summaryUsage,
              incoming: event.usage,
              agentId: participant.agentId,
              sawRequestScopeUsage: sawRequestUsage,
              baselineSnapshot,
              currentSessionId: sessionId,
              wasResumedSession: true,
            });
            summaryUsage = merged.next;
            sawRequestUsage = merged.sawRequestScopeUsage;
            return;
          }
          if (event.type === "text_delta") {
            collected += event.text;
          } else if (event.type === "text_replace") {
            collected = event.text;
          }
        },
      });
      if (result.processExitedConfirmed === false && result.survivingPgid) {
        params.onSurvivingPgid?.(result.survivingPgid);
      }
      const auxTotal = computeTurnTotalTokens(summaryUsage, participant.agentId) ?? 0;
      const auxBillable = computeEffectiveBillableTokens(summaryUsage, participant.agentId);
      const overhead: AuxiliaryUsageOverhead | undefined =
        auxTotal > 0 || auxBillable > 0
          ? { totalTokens: auxTotal, billableTokens: auxBillable }
          : undefined;
      const cleaned = collected
        .replace(/^<session_compaction_summary>\s*/i, "")
        .replace(/\s*<\/session_compaction_summary>$/i, "")
        .trim();
      if (
        !toolCallAttempted &&
        !result.aborted &&
        result.exitCode === 0 &&
        cleaned.length >= 80
      ) {
        return { summary: cleaned, byModel: true, overhead };
      }
      return { summary: fallback, byModel: false, overhead };
    } catch {
      // Fall back cleanly to local structured digest
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }

    const auxTotal = computeTurnTotalTokens(summaryUsage, participant.agentId) ?? 0;
    const auxBillable = computeEffectiveBillableTokens(summaryUsage, participant.agentId);
    const overhead: AuxiliaryUsageOverhead | undefined =
      auxTotal > 0 || auxBillable > 0
        ? { totalTokens: auxTotal, billableTokens: auxBillable }
        : undefined;
    return { summary: fallback, byModel: false, overhead };
  }

  /**
   * Mature-harness context compaction & optional idle rollover:
   * - If user manually requested `/compact` (with precomputed model summary), or
   * - TRUSTED active context occupancy reached ~85% of the model's real contextWindow,
   * distill a structured engineering checkpoint via the warm session and roll over cleanly.
   *
   * Safety invariant: when active context occupancy is UNKNOWN (e.g. Codex/ZCode turn-cumulative
   * or Antigravity session-cumulative only), NEVER guess or discard a healthy native sessionId;
   * reuse the session until the CLI explicitly reports context overflow.
   */
  private async prepareParticipantSession(
    thread: Thread,
    participant: MentionableModel,
    deltaTurns: Turn[],
    cwd: string,
    permissionMode: PermissionMode,
    signal?: AbortSignal,
  ): Promise<{
    existingSessionId?: string;
    compactedSummary?: string;
    compactedNotice?: string;
    compactionOverhead?: AuxiliaryUsageOverhead;
  }> {
    const existingSessionId = getParticipantSessionId(thread, participant, cwd);
    const prefs = this.store.getData({ includeAttachmentPreviews: false }).preferences;
    const key = participant.participantKey;
    const deltaIds = new Set(deltaTurns.map((t) => t.id));
    const earlierTurns = thread.turns.filter((t) => !deltaIds.has(t.id));

    if (!existingSessionId && thread.memberPendingCompaction?.[key]) {
      const precomputed = thread.memberCompactedSummaries?.[key];
      const digest = precomputed || buildCompactContextDigest(earlierTurns, 10_000);
      return {
        existingSessionId: undefined,
        compactedSummary: digest || undefined,
        compactedNotice: precomputed
          ? "已载入模型提炼的结构化工程摘要，在全新低消耗上下文窗口无缝续接。"
          : "已载入结构化工程摘要，在全新低消耗上下文窗口无缝续接。",
      };
    }

    if (!existingSessionId || !prefs.costGuardEnabled) {
      return { existingSessionId };
    }

    const storedCtx = thread.memberContextTokens?.[key];
    let lastCtx: number | null =
      typeof storedCtx === "number" && Number.isFinite(storedCtx) && storedCtx > 0
        ? storedCtx
        : null;
    let lastActiveIso = thread.memberLastActiveAt?.[key];

    if (lastCtx === null || !lastActiveIso) {
      for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
        const t = thread.turns[i];
        if (t.role !== "assistant" || t.parallelWorktree) continue;
        const matches =
          t.memberId === key ||
          (t.agentId === participant.agentId && t.providerSessionId === existingSessionId);
        if (!matches) continue;
        if (lastCtx === null && t.usage) {
          lastCtx = computeContextWindowTokens(t.usage, t.agentId, participant.contextWindow);
        }
        if (!lastActiveIso) {
          lastActiveIso = t.finishedAt ?? t.startedAt;
        }
        break;
      }
    }

    // No trusted active context occupancy (cumulative-only CLI or unreported): keep original sessionId!
    if (lastCtx === null || lastCtx <= 0) {
      return { existingSessionId };
    }

    const idleMinutes = lastActiveIso
      ? Math.max(0, (Date.now() - new Date(lastActiveIso).getTime()) / 60_000)
      : 0;
    const autoCompactCeiling = this.resolveAutoCompactCeiling(prefs, participant);
    const modelWindow = participant.contextWindow ?? 200_000;
    const baselineSnapshot = thread.memberSessionUsageSnapshots?.[key];

    if (autoCompactCeiling > 0 && lastCtx >= autoCompactCeiling) {
      const { summary, byModel, overhead } = await this.summarizeSessionViaModel({
        cwd,
        participant,
        permissionMode,
        sessionId: existingSessionId,
        baselineSnapshot,
        fallbackTurns: earlierTurns,
        signal,
        onSurvivingPgid: (pgid) => this.recordSurvivingPgid(thread.id, cwd, pgid),
      });
      if (signal?.aborted) {
        return { existingSessionId };
      }
      this.store.compactThreadSession(thread.id, participant.agentId, key, summary);
      this.store.setMemberCursor(
        thread.id,
        key,
        Math.max(0, thread.turns.length - deltaTurns.length),
      );
      const pct = Math.min(100, Math.round((lastCtx / modelWindow) * 100));
      return {
        existingSessionId: undefined,
        compactedSummary: summary || undefined,
        compactedNotice: byModel
          ? `上下文已达窗口 ${pct}%（${formatTokensCompact(lastCtx)} / ${formatTokensCompact(modelWindow)}），已由模型在热缓存中自动提炼结构化工程摘要并无缝切换新窗口。`
          : `上下文已达窗口 ${pct}%（${formatTokensCompact(lastCtx)} / ${formatTokensCompact(modelWindow)}），已自动提炼结构化工程摘要并无缝切换新窗口。`,
        compactionOverhead: overhead,
      };
    }

    if (
      prefs.staleCacheMinutes > 0 &&
      idleMinutes >= prefs.staleCacheMinutes &&
      lastCtx >= STALE_CACHE_MIN_CONTEXT_TOKENS
    ) {
      const { summary, overhead } = await this.summarizeSessionViaModel({
        cwd,
        participant,
        permissionMode,
        sessionId: existingSessionId,
        baselineSnapshot,
        fallbackTurns: earlierTurns,
        signal,
        onSurvivingPgid: (pgid) => this.recordSurvivingPgid(thread.id, cwd, pgid),
      });
      if (signal?.aborted) {
        return { existingSessionId };
      }
      this.store.compactThreadSession(thread.id, participant.agentId, key, summary);
      this.store.setMemberCursor(
        thread.id,
        key,
        Math.max(0, thread.turns.length - deltaTurns.length),
      );
      return {
        existingSessionId: undefined,
        compactedSummary: summary || undefined,
        compactedNotice: `距上次活跃已空闲 ${Math.round(idleMinutes)} 分钟且旧上下文达 ${formatTokensCompact(lastCtx)}，已自动提炼结构化摘要切换新窗口。`,
        compactionOverhead: overhead,
      };
    }

    return { existingSessionId };
  }

  private async captureTurnCheckpoint(cwd: string): Promise<{
    beforeTree: string | null;
    origin?: CheckpointOrigin;
  }> {
    if (!this.gitService) return { beforeTree: null };
    const [beforeTree, origin] = await Promise.all([
      this.gitService.captureCheckpointTree(cwd),
      this.gitService.getCheckpointOrigin(cwd),
    ]);
    return { beforeTree, origin };
  }

  private async runSingleTurn(params: {
    threadId: string;
    cwd: string;
    participant: MentionableModel;
    memberRole?: string;
    permissionMode: PermissionMode;
    effectivePrompt: string;
    attachments: ImageAttachment[];
    existingSessionId?: string;
    compactedNotice?: string;
    compactedSummary?: string;
    compactionOverhead?: AuxiliaryUsageOverhead;
    triggeredByHandle?: string;
    autoRelayStep?: number;
    parallelGroupId?: string;
    parallelWorktree?: ParallelWorktreeState;
    ephemeralSession?: boolean;
    skipCheckpoint?: boolean;
    activatedSkills?: ActivatedSkillRecord[];
    signal: AbortSignal;
  }): Promise<Turn | undefined> {
    const {
      threadId,
      cwd,
      participant,
      memberRole,
      permissionMode,
      effectivePrompt,
      attachments,
      existingSessionId,
      compactedNotice,
      compactedSummary,
      compactionOverhead,
      triggeredByHandle,
      autoRelayStep,
      parallelGroupId,
      parallelWorktree,
      ephemeralSession,
      skipCheckpoint,
      activatedSkills,
      signal,
    } = params;

    if (signal.aborted) {
      return undefined;
    }

    const isCheckpointExempt = Boolean(skipCheckpoint || parallelWorktree);
    const { beforeTree, origin } = skipCheckpoint
      ? { beforeTree: null, origin: undefined }
      : await this.captureTurnCheckpoint(cwd);
    const checkpointCaptureFailed =
      !isCheckpointExempt && Boolean(this.gitService) && (!beforeTree || !origin);

    if (signal.aborted) {
      return undefined;
    }

    const dedupedActivatedSkills: ActivatedSkillRecord[] = [];
    if (activatedSkills && activatedSkills.length > 0) {
      const seenSkillKeys = new Set<string>();
      for (const item of activatedSkills) {
        const key = `${item.pluginId}:${item.skillId}`;
        if (seenSkillKeys.has(key)) continue;
        seenSkillKeys.add(key);
        dedupedActivatedSkills.push(item);
      }
    }

    const now = new Date().toISOString();
    const assistantTurnId = `turn_${randomUUID().slice(0, 10)}`;
    const assistantTurn: Turn = {
      id: assistantTurnId,
      role: "assistant",
      agentId: participant.agentId,
      memberId: participant.participantKey,
      memberHandle: participant.handle,
      ...(memberRole?.trim() ? { memberRole: memberRole.trim() } : {}),
      triggeredByHandle,
      autoRelayStep,
      parallelGroupId,
      ...(parallelWorktree ? { parallelWorktree } : {}),
      model: participant.model || undefined,
      reasoningEffort: participant.reasoningEffort,
      permissionMode,
      content: "",
      thinking: "",
      toolCalls: [],
      status: "running",
      ...(compactedNotice ? { compactedNotice } : {}),
      ...(compactedSummary ? { compactedSummary } : {}),
      providerSessionId: existingSessionId,
      ...(dedupedActivatedSkills.length > 0 ? { activatedSkills: dedupedActivatedSkills } : {}),
      ...(beforeTree
        ? {
            checkpoint: {
              beforeTree,
              origin,
              changedFiles: 0,
              insertions: 0,
              deletions: 0,
            },
          }
        : {}),
      ...(checkpointCaptureFailed ? { checkpointCaptureFailed: true } : {}),
      startedAt: now,
    };
    this.store.appendTurn(threadId, assistantTurn);
    this.broadcast({ type: "turn-started", threadId, turn: assistantTurn });

    const adapter = this.adapters[participant.agentId];
    const config = this.store.getAgentConfig(participant.agentId);
    const prefs = this.store.getData({ includeAttachmentPreviews: false }).preferences;
    const isFreeModel = participant.badge?.toLowerCase() === "free";
    const startMs = Date.now();

    // Dedicated per-turn AbortController linked to thread AbortSignal so Cost Guard
    // can pause a single runaway turn (even inside a parallel batch) cleanly.
    const turnAbortController = new AbortController();
    const onParentAbort = () => turnAbortController.abort();
    if (signal.aborted) {
      turnAbortController.abort();
    } else {
      signal.addEventListener("abort", onParentAbort, { once: true });
    }

    const initialThreadForBaseline = this.store.getThread(threadId);
    const rawBaselineSnapshot = !ephemeralSession
      ? initialThreadForBaseline?.memberSessionUsageSnapshots?.[participant.participantKey]
      : undefined;
    const normalizedRunCwd = path.resolve(cwd);
    const baselineSnapshot =
      rawBaselineSnapshot &&
      (!rawBaselineSnapshot.cwd || path.resolve(rawBaselineSnapshot.cwd) === normalizedRunCwd)
        ? rawBaselineSnapshot
        : undefined;
    let activeResumedSession = Boolean(existingSessionId);
    let sawRequestScopeUsage = false;
    let latestSessionSnapshot: RawSessionSnapshot | undefined;
    let overflowPausedAfterEdits = false;
    let overflowPauseMessage: string | undefined;
    let overflowPauseDigest: string | undefined;
    const auxiliaryOverhead: AuxiliaryUsageOverhead = {
      totalTokens: compactionOverhead?.totalTokens ?? 0,
      billableTokens: compactionOverhead?.billableTokens ?? 0,
    };

    let guardReason: string | null = null;
    let toolStreamIncompleteReason: string | undefined;
    const turnCostGuard = new TurnCostGuard();
    let hasPendingDeltaBroadcast = false;
    let deltaBroadcastTimer: NodeJS.Timeout | undefined;

    const resetTurnTracking = () => {
      guardReason = null;
      toolStreamIncompleteReason = undefined;
      turnCostGuard.reset();
      sawRequestScopeUsage = false;
      latestSessionSnapshot = undefined;
    };

    const clearDeltaBroadcastTimer = () => {
      if (deltaBroadcastTimer) {
        clearTimeout(deltaBroadcastTimer);
        deltaBroadcastTimer = undefined;
      }
    };

    const flushDeltaBroadcast = () => {
      clearDeltaBroadcastTimer();
      if (hasPendingDeltaBroadcast) {
        hasPendingDeltaBroadcast = false;
        const turnToSend = this.store.getTurn(threadId, assistantTurnId);
        if (turnToSend) {
          this.broadcast({ type: "turn-updated", threadId, turn: turnToSend });
        }
      }
    };

    const scheduleDeltaBroadcast = () => {
      hasPendingDeltaBroadcast = true;
      if (deltaBroadcastTimer) return;
      deltaBroadcastTimer = setTimeout(() => {
        deltaBroadcastTimer = undefined;
        if (hasPendingDeltaBroadcast) {
          hasPendingDeltaBroadcast = false;
          const turnToSend = this.store.getTurn(threadId, assistantTurnId);
          if (turnToSend) {
            this.broadcast({ type: "turn-updated", threadId, turn: turnToSend });
          }
        }
      }, 32);
      deltaBroadcastTimer.unref?.();
    };

    const triggerCostGuard = (reason: string) => {
      if (guardReason) return;
      guardReason = reason;
      turnAbortController.abort();
    };

    const durationTimer =
      prefs.costGuardEnabled && prefs.maxTurnDurationMinutes > 0
        ? setTimeout(() => {
            triggerCostGuard(
              `单轮执行已超过 ${prefs.maxTurnDurationMinutes} 分钟上限，已触发防异常消耗保护并暂停（已完成的代码改动均保留）。可在「设置 → 防护与常规」调整上限。`,
            );
          }, prefs.maxTurnDurationMinutes * 60_000)
        : undefined;
    durationTimer?.unref?.();

    const applyEvent = (event: NormalizedAgentEvent) => {
      if (event.type === "raw") {
        // Raw stdout/stderr chunks are never rendered in the UI; skipping storage & IPC
        // eliminates megabytes of dead state.json bloat and avoids structuredClone churn.
        return;
      }
      if (event.type === "stream_incomplete") {
        toolStreamIncompleteReason = event.reason;
        return;
      }
      if (event.type === "text_delta") {
        turnCostGuard.observeTextDelta(event.text);
      }

      let mergedToolCall: ToolCallItem | undefined;
      let latestUsage: UsageStats | undefined;
      const mutated = this.store.mutateTurnLive(
        threadId,
        assistantTurnId,
        (turn) => {
          switch (event.type) {
            case "session":
              turn.providerSessionId = event.sessionId;
              if (!ephemeralSession) {
                this.store.setProviderSessionId(
                  threadId,
                  participant.agentId,
                  event.sessionId,
                  participant.participantKey,
                  cwd,
                );
              }
              break;
            case "text_delta":
              turn.content += event.text;
              break;
            case "text_replace":
              turn.content = event.text;
              break;
            case "thinking_delta":
              turn.thinking = `${turn.thinking ?? ""}${event.text}`;
              break;
            case "tool_call": {
              const list = turn.toolCalls ?? [];
              const idx = list.findIndex((item) => item.id === event.toolCall.id);
              if (idx >= 0) {
                const prev = list[idx];
                const incoming = event.toolCall;
                // Strictly monotonic fail-closed origin/read-only merge:
                // - A pure `tool_result` frame omitting `origin` preserves a prior verified `builtin` tool_use.
                // - Once a call was recorded without verified `builtin` origin, a later frame for the same ID
                //   can NEVER upgrade it to `builtin / readOnlyVerified: true`.
                const prevVerifiedBuiltin =
                  prev.origin === "builtin" && prev.readOnlyVerified === true;
                const incomingIsPureResult =
                  incoming.origin === undefined && incoming.readOnlyVerified === undefined;
                const mergedOrigin =
                  incomingIsPureResult
                    ? prev.origin
                    : prev.origin && prev.origin !== "builtin"
                      ? prev.origin
                      : incoming.origin ?? prev.origin;
                const mergedReadOnly =
                  incomingIsPureResult
                    ? prev.readOnlyVerified
                    : prevVerifiedBuiltin &&
                        mergedOrigin === "builtin" &&
                        incoming.readOnlyVerified !== false
                      ? true
                      : false;
                const merged: ToolCallItem = {
                  ...prev,
                  ...incoming,
                  name:
                    incoming.name === "tool_result" && prev.name
                      ? prev.name
                      : incoming.name,
                  ...(mergedOrigin !== undefined ? { origin: mergedOrigin } : {}),
                  ...(mergedReadOnly !== undefined ? { readOnlyVerified: mergedReadOnly } : {}),
                  input: incoming.input ?? prev.input,
                  output: incoming.output ?? prev.output,
                  summary: incoming.summary ?? prev.summary,
                };
                list[idx] = merged;
                mergedToolCall = merged;
              } else {
                list.push(event.toolCall);
                mergedToolCall = event.toolCall;
              }
              turn.toolCalls = list;
              break;
            }
            case "usage": {
              const merged = mergeIncomingUsage({
                prev: turn.usage,
                incoming: event.usage,
                agentId: participant.agentId,
                sawRequestScopeUsage,
                baselineSnapshot: activeResumedSession ? baselineSnapshot : undefined,
                currentSessionId: turn.providerSessionId ?? existingSessionId,
                wasResumedSession: activeResumedSession,
              });
              sawRequestScopeUsage = merged.sawRequestScopeUsage;
              if (merged.sessionSnapshot) {
                latestSessionSnapshot = merged.sessionSnapshot;
              }
              turn.usage =
                auxiliaryOverhead.totalTokens > 0 || auxiliaryOverhead.billableTokens > 0
                  ? {
                      ...merged.next,
                      ...(auxiliaryOverhead.totalTokens > 0
                        ? { auxiliaryTotalTokens: auxiliaryOverhead.totalTokens }
                        : {}),
                      ...(auxiliaryOverhead.billableTokens > 0
                        ? { auxiliaryBillableTokens: auxiliaryOverhead.billableTokens }
                        : {}),
                    }
                  : merged.next;
              break;
            }
            case "error":
              turn.error = turn.error ? `${turn.error}\n${event.message}` : event.message;
              break;
          }
          latestUsage = turn.usage;
        },
      );

      if (mergedToolCall) {
        turnCostGuard.observeToolCall(mergedToolCall);
      }

      if (!mutated) return;

      // Real-time Cost Guard safety net:
      // - Always blocks real doom loops (consecutive tool errors or identical repeated calls)
      // - Uses billable-weighted effective tokens (cache read = 0.1x) so healthy 90%+ cache-hit
      //   coding/review tasks are never killed prematurely, and exempts Free-tier models.
      if (prefs.costGuardEnabled && !guardReason && !signal.aborted) {
        const nextGuardReason = turnCostGuard.evaluate({
          prefs,
          usage: latestUsage,
          agentId: participant.agentId,
          isFreeModel,
        });
        if (nextGuardReason) {
          triggerCostGuard(nextGuardReason);
        }
      }

      if (event.type === "text_delta" || event.type === "thinking_delta") {
        scheduleDeltaBroadcast();
      } else {
        clearDeltaBroadcastTimer();
        hasPendingDeltaBroadcast = false;
        const snapshot = this.store.getTurn(threadId, assistantTurnId);
        if (snapshot) {
          this.broadcast({ type: "turn-updated", threadId, turn: snapshot });
        }
      }
    };

    // An adapter can write files before throwing. Collect the final tree once,
    // after its temporary files have been removed, even on that error path.
    let checkpointPending = false;
    const finishCheckpoint = async (): Promise<TurnCheckpoint | undefined> => {
      checkpointPending = false;
      if (!beforeTree || !this.gitService) return;
      const afterTree = await this.gitService.captureCheckpointTree(cwd);
      if (!afterTree) return;
      const stats = await this.gitService.computeCheckpointStats(cwd, beforeTree, afterTree);
      return { beforeTree, afterTree, origin, ...stats };
    };

    let pendingSpec: AgentSpawnSpec | null = null;
    try {
      const spec = await adapter.buildSpawnSpec({
        cwd,
        prompt: effectivePrompt,
        attachments,
        permissionMode,
        model: participant.model,
        reasoningEffort: participant.reasoningEffort,
        sessionId: existingSessionId,
        config,
      });
      pendingSpec = spec;

      const withPreview = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.commandPreview = spec.preview;
        },
        true,
      );
      if (withPreview) {
        this.broadcast({ type: "turn-updated", threadId, turn: withPreview });
      }

      let result;
      if (turnAbortController.signal.aborted) {
        cleanupSpawnSpecFiles(spec);
        pendingSpec = null;
        result = { exitCode: null, aborted: true, commandPreview: spec.preview };
      } else {
        try {
          checkpointPending = true;
          result = await adapter.runTurn({
            cwd,
            prompt: effectivePrompt,
            attachments,
            permissionMode,
            model: participant.model,
            reasoningEffort: participant.reasoningEffort,
            sessionId: existingSessionId,
            config,
            signal: turnAbortController.signal,
            emit: applyEvent,
            precomputedSpec: spec,
          });
          if (result.processExitedConfirmed === false && result.survivingPgid) {
            this.recordSurvivingPgid(threadId, cwd, result.survivingPgid);
          }
        } finally {
          cleanupSpawnSpecFiles(spec);
          if (pendingSpec === spec) pendingSpec = null;
        }
      }

      // Reactive overflow auto-compaction & safe recovery:
      // - Auto-retry ONLY when we can positively confirm ZERO side effects:
      //   1) Git working tree is unchanged (`beforeTree === midTree`), AND
      //   2) No non-read-only tool (shell/command/write/MCP/unknown) ran during this turn.
      // - Otherwise (files changed OR any potentially side-effecting tool/command ran):
      //   DO NOT auto-rerun the whole turn; preserve state, archive the overflowed session
      //   with a prepared digest, and ask the user to confirm before sending "继续".
      if (
        existingSessionId &&
        !result.aborted &&
        !turnAbortController.signal.aborted &&
        result.processExitedConfirmed !== false
      ) {
        const snapshotThread = this.store.getThread(threadId);
        const snapshotTurn = snapshotThread?.turns.find((t) => t.id === assistantTurnId);
        const isTerminalFailure =
          result.exitCode !== 0 ||
          (Boolean(snapshotTurn?.error) && !(snapshotTurn?.content ?? "").trim());
        const combinedErr = `${snapshotTurn?.error ?? ""}\n${
          result.exitCode !== 0 ? snapshotTurn?.content ?? "" : ""
        }`;
        if (isTerminalFailure && this.isContextOverflowError(combinedErr)) {
          flushDeltaBroadcast();

          let midTree: string | null = null;
          let midOrigin: CheckpointOrigin | undefined;
          if (beforeTree && origin && this.gitService) {
            [midTree, midOrigin] = await Promise.all([
              this.gitService.captureCheckpointTree(cwd).catch(() => null),
              this.gitService.getCheckpointOrigin(cwd).catch(() => undefined),
            ]);
          }

          const retryDecision = evaluateOverflowAutoRetryEligibility({
            isNativeResume: Boolean(existingSessionId),
            aborted: Boolean(result.aborted || turnAbortController.signal.aborted),
            isOverflowError: true,
            beforeTree,
            origin,
            midTree,
            midOrigin,
            toolCalls: snapshotTurn?.toolCalls,
            toolRecordComplete:
              agentSupportsStructuredToolStream(participant.agentId) &&
              !toolStreamIncompleteReason,
          });

          if (!retryDecision.allowed) {
            let modifiedFileCount = 0;
            if (retryDecision.reason === "files-modified" && beforeTree && midTree && this.gitService) {
              const midStats = await this.gitService.computeCheckpointStats(cwd, beforeTree, midTree);
              modifiedFileCount = midStats.changedFiles;
            }

            const digest = buildCompactContextDigest(snapshotThread?.turns ?? [], 10_000);
            if (!ephemeralSession) {
              this.store.compactThreadSession(
                threadId,
                participant.agentId,
                participant.participantKey,
                digest,
              );
            }
            overflowPausedAfterEdits = true;
            overflowPauseDigest = digest || undefined;
            const toolSummary = retryDecision.blockingTools.slice(0, 3).join(" / ");
            overflowPauseMessage =
              retryDecision.reason === "files-modified" && modifiedFileCount > 0
                ? `原会话已触达模型上下文上限；本轮已修改 ${modifiedFileCount} 个工作区文件（所有改动均已保留），为避免重复执行未自动重跑。已归档旧会话并准备好工程摘要，请确认当前改动后直接发送「继续」即可在干净窗口续接。`
                : retryDecision.reason === "files-modified" || retryDecision.reason === "origin-changed"
                  ? "原会话已触达模型上下文上限；检测到工作区或分支状态已发生变化（所有改动均已保留），为避免重复执行未自动重跑。已归档旧会话并准备好工程摘要，请确认当前改动后直接发送「继续」即可在干净窗口续接。"
                  : retryDecision.reason === "snapshot-uncertain"
                    ? "原会话已触达模型上下文上限；未能获取完整的工作区 Git 快照与范围信息以确认无改动，为避免重复执行副作用操作未自动重跑。已归档旧会话并准备好工程摘要，请确认当前状态后直接发送「继续」即可在干净窗口续接。"
                    : retryDecision.reason === "incomplete-tool-record"
                      ? "原会话已触达模型上下文上限；本轮工具调用记录不完整（输出截断、解析失败或当前 CLI 不提供结构化工具流），无法确认是否产生副作用，已暂停且未自动重跑。已归档旧会话并准备好工程摘要，请确认当前状态后直接发送「继续」即可在干净窗口续接。"
                      : retryDecision.reason === "incomplete-tool-call"
                        ? `原会话已触达模型上下文上限；存在未完成或缺少结束结果的工具调用（${toolSummary || "未完成调用"}），无法确认是否产生副作用，已暂停且未自动重跑。已归档旧会话并准备好工程摘要，请确认当前状态后直接发送「继续」即可在干净窗口续接。`
                        : `原会话已触达模型上下文上限；本轮已执行非内置只读或来源未验证的命令/工具（${toolSummary || "非只读工具"}），为避免重复执行未自动重跑。已归档旧会话并准备好工程摘要，请确认当前状态后直接发送「继续」即可在干净窗口续接。`;
          } else {
            // Preserve failed attempt's consumption in auxiliary overhead WITHOUT mixing it into active contextTokens
            if (snapshotTurn?.usage) {
              const attemptTotal = computeTurnTotalTokens(snapshotTurn.usage, participant.agentId);
              const attemptBillable = computeEffectiveBillableTokens(
                snapshotTurn.usage,
                participant.agentId,
              );
              const priorAuxTotal = snapshotTurn.usage.auxiliaryTotalTokens ?? 0;
              const priorAuxBillable = snapshotTurn.usage.auxiliaryBillableTokens ?? 0;
              if (attemptTotal !== null && attemptTotal > priorAuxTotal) {
                auxiliaryOverhead.totalTokens += attemptTotal - priorAuxTotal;
              }
              if (attemptBillable > priorAuxBillable) {
                auxiliaryOverhead.billableTokens += attemptBillable - priorAuxBillable;
              }
            }

            resetTurnTracking();
            activeResumedSession = false;
            if (!ephemeralSession) {
              this.store.clearThreadSession(threadId, participant.agentId, participant.participantKey);
            }
            const earlierTurns = (snapshotThread?.turns ?? []).filter(
              (t) => t.id !== assistantTurnId,
            );
            const overflowDigest = buildCompactContextDigest(earlierTurns, 10_000);
            const retryPrompt = overflowDigest
              ? `<compacted_context>\n以下为历史会话结构化工程摘要（原会话触达最大上下文上限已自动归档重置；本地磁盘代码改动均保留）：\n${overflowDigest}\n</compacted_context>\n\n${effectivePrompt}`
              : effectivePrompt;
            const retrySpec = await adapter.buildSpawnSpec({
              cwd,
              prompt: retryPrompt,
              attachments,
              permissionMode,
              model: participant.model,
              reasoningEffort: participant.reasoningEffort,
              sessionId: undefined,
              config,
            });
            pendingSpec = retrySpec;
            const resetTurn = this.store.updateTurn(
              threadId,
              assistantTurnId,
              (turn) => {
                turn.content = "";
                turn.thinking = "";
                turn.toolCalls = [];
                turn.usage = undefined;
                turn.error = undefined;
                turn.guardTriggered = undefined;
                turn.providerSessionId = undefined;
                turn.commandPreview = retrySpec.preview;
                turn.compactedNotice =
                  "原会话已触达模型最大上下文上限，已自动提炼结构化工程摘要并无缝切换新窗口重试。";
                if (overflowDigest) {
                  turn.compactedSummary = overflowDigest;
                }
              },
              true,
            );
            if (resetTurn) {
              this.broadcast({ type: "turn-updated", threadId, turn: resetTurn });
            }
            if (turnAbortController.signal.aborted) {
              cleanupSpawnSpecFiles(retrySpec);
              pendingSpec = null;
              result = { exitCode: null, aborted: true, commandPreview: retrySpec.preview };
            } else {
              try {
                result = await adapter.runTurn({
                  cwd,
                  prompt: retryPrompt,
                  attachments,
                  permissionMode,
                  model: participant.model,
                  reasoningEffort: participant.reasoningEffort,
                  sessionId: undefined,
                  config,
                  signal: turnAbortController.signal,
                  emit: applyEvent,
                  precomputedSpec: retrySpec,
                });
                if (result.processExitedConfirmed === false && result.survivingPgid) {
                  this.recordSurvivingPgid(threadId, cwd, result.survivingPgid);
                }
              } finally {
                cleanupSpawnSpecFiles(retrySpec);
                if (pendingSpec === retrySpec) pendingSpec = null;
              }
            }
          }
        }
      }

      flushDeltaBroadcast();
      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startMs;

      const checkpointPatch = await finishCheckpoint().catch(() => undefined);

      const finalTurn = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.finishedAt = finishedAt;
          turn.durationMs = durationMs;
          turn.commandPreview = result.commandPreview;
          if (checkpointPatch) {
            turn.checkpoint = checkpointPatch;
          }
          if (turn.toolCalls) {
            turn.toolCalls = turn.toolCalls.map((item) =>
              item.status === "running"
                ? { ...item, status: result.aborted || result.exitCode !== 0 ? "error" : "done" }
                : item,
            );
          }
          if (auxiliaryOverhead.totalTokens > 0 || auxiliaryOverhead.billableTokens > 0) {
            turn.usage = {
              ...(turn.usage ?? {}),
              ...(auxiliaryOverhead.totalTokens > 0
                ? { auxiliaryTotalTokens: auxiliaryOverhead.totalTokens }
                : {}),
              ...(auxiliaryOverhead.billableTokens > 0
                ? { auxiliaryBillableTokens: auxiliaryOverhead.billableTokens }
                : {}),
            };
          }
          // Never retroactively abort a turn whose CLI process already exited cleanly (exitCode === 0, !aborted)
          // e.g. Devin emitting its ATIF export usage after process exit!
          if (overflowPausedAfterEdits && overflowPauseMessage) {
            turn.status = "aborted";
            turn.guardTriggered = true;
            turn.error = overflowPauseMessage;
            turn.compactedNotice =
              "原会话已触达上下文上限；为避免重复执行未自动重跑并已归档会话，回复「继续」即可在新窗口续接。";
            if (overflowPauseDigest) {
              turn.compactedSummary = overflowPauseDigest;
            }
          } else if (guardReason && result.aborted) {
            turn.status = "aborted";
            turn.guardTriggered = true;
            turn.error = guardReason;
          } else if (result.aborted) {
            turn.status = "aborted";
            if (!turn.error) {
              turn.error = "已手动停止本次执行。";
            }
          } else if (result.exitCode !== 0) {
            turn.status = "error";
            if (!turn.error) {
              turn.error = result.exitSignal
                ? `进程被信号 ${result.exitSignal} 终止。`
                : result.exitCode === null
                  ? "进程未正常退出（未收到退出码）。"
                  : `进程异常退出（退出码 ${result.exitCode}）。`;
            }
          } else if (turn.error && !turn.content.trim()) {
            turn.status = "error";
          } else {
            turn.status = "completed";
          }
        },
        true,
      );

      if (
        !ephemeralSession &&
        !overflowPausedAfterEdits &&
        finalTurn &&
        (finalTurn.status === "completed" || finalTurn.guardTriggered)
      ) {
        const ctxTokens = computeContextWindowTokens(
          finalTurn.usage,
          participant.agentId,
          participant.contextWindow,
        );
        this.store.recordMemberActivity(threadId, participant.participantKey, ctxTokens);
      }

      // Advance session-cumulative baseline on ANY persisted turn (completed, guard, aborted, or error)
      // that already booked its delta usage, so a subsequent resumed turn never double-counts this turn.
      if (!ephemeralSession && !overflowPausedAfterEdits && finalTurn && latestSessionSnapshot) {
        const activeSessId =
          finalTurn.providerSessionId ?? (activeResumedSession ? existingSessionId : undefined);
        if (activeSessId) {
          this.store.setMemberSessionUsageSnapshot(threadId, participant.participantKey, {
            sessionId: activeSessId,
            cwd,
            ...latestSessionSnapshot,
          });
        }
      }

      if (!ephemeralSession && finalTurn?.status === "completed") {
        const latestThread = this.store.getThread(threadId);
        if (latestThread) {
          // Never advance a participant's cursor past:
          // 1) its own turn index + 1 (so live user steers appended while this turn ran are NEVER skipped),
          // 2) its parallel batch start (siblings ran concurrently and haven't read each other's outputs yet),
          // 3) any earlier still-running turn.
          const myTurnIdx = latestThread.turns.findIndex((item) => item.id === assistantTurnId);
          let safeCursorTarget =
            myTurnIdx >= 0 ? myTurnIdx + 1 : latestThread.turns.length;
          if (parallelGroupId) {
            const batchStartIdx = latestThread.turns.findIndex(
              (item) => item.parallelGroupId === parallelGroupId,
            );
            if (batchStartIdx >= 0) {
              safeCursorTarget = Math.min(safeCursorTarget, batchStartIdx);
            }
          }
          for (let i = 0; i < safeCursorTarget; i += 1) {
            if (latestThread.turns[i].status === "running") {
              safeCursorTarget = i;
              break;
            }
          }
          const prevCursor = latestThread.memberCursors?.[participant.participantKey] ?? 0;
          if (safeCursorTarget > prevCursor) {
            this.store.setMemberCursor(threadId, participant.participantKey, safeCursorTarget);
          }
        }
      }

      if (finalTurn) {
        this.broadcast({ type: "turn-updated", threadId, turn: finalTurn });
      }
      return finalTurn;
    } catch (error) {
      flushDeltaBroadcast();
      const message = error instanceof Error ? error.message : String(error);
      // A secondary Git failure must not hide the adapter's original error.
      const checkpointPatch = checkpointPending ? await finishCheckpoint().catch(() => undefined) : undefined;
      const finalTurn = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.status = "error";
          turn.error = message;
          if (checkpointPatch) turn.checkpoint = checkpointPatch;
          turn.finishedAt = new Date().toISOString();
          turn.durationMs = Date.now() - startMs;
          if (turn.toolCalls) {
            turn.toolCalls = turn.toolCalls.map((item) =>
              item.status === "running" ? { ...item, status: "error" } : item,
            );
          }
          if (auxiliaryOverhead.totalTokens > 0 || auxiliaryOverhead.billableTokens > 0) {
            turn.usage = {
              ...(turn.usage ?? {}),
              ...(auxiliaryOverhead.totalTokens > 0
                ? { auxiliaryTotalTokens: auxiliaryOverhead.totalTokens }
                : {}),
              ...(auxiliaryOverhead.billableTokens > 0
                ? { auxiliaryBillableTokens: auxiliaryOverhead.billableTokens }
                : {}),
            };
          }
        },
        true,
      );
      if (!ephemeralSession && !overflowPausedAfterEdits && finalTurn && latestSessionSnapshot) {
        const activeSessId =
          finalTurn.providerSessionId ?? (activeResumedSession ? existingSessionId : undefined);
        if (activeSessId) {
          try {
            this.store.setMemberSessionUsageSnapshot(threadId, participant.participantKey, {
              sessionId: activeSessId,
              cwd,
              ...latestSessionSnapshot,
            });
          } catch {
            // Do not mask the adapter error if persisting the baseline snapshot also fails.
          }
        }
      }
      if (finalTurn) {
        this.broadcast({ type: "turn-updated", threadId, turn: finalTurn });
      }
      return finalTurn;
    } finally {
      if (pendingSpec) {
        cleanupSpawnSpecFiles(pendingSpec);
        pendingSpec = null;
      }
      clearDeltaBroadcastTimer();
      hasPendingDeltaBroadcast = false;
      if (durationTimer) clearTimeout(durationTimer);
      signal.removeEventListener("abort", onParentAbort);
    }
  }

  async rollbackToCheckpoint(
    threadId: string,
    turnId: string,
  ): Promise<{
    ok: boolean;
    code?: "worktree_busy";
    lockHolder?: WorktreeLockHolder;
    error?: string;
  }> {
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      return { ok: false, error: "当前会话正在执行或整理状态，无法回滚。" };
    }
    const thread = this.store.getThread(threadId);
    const workspace = thread && this.store.getWorkspace(thread.workspaceId);
    const turn = thread?.turns.find((item) => item.id === turnId);
    const checkpoint = turn?.checkpoint;
    if (
      !this.gitService || !thread || !workspace ||
      !turn || turn.role !== "assistant" || turn.status === "running" || turn.parallelWorktree ||
      !checkpoint?.origin || !checkpoint.afterTree ||
      checkpoint.rolledBackAt || checkpoint.changedFiles <= 0
    ) {
      return { ok: false, error: "该轮没有可安全回滚的检查点；可以查看 Diff 或在原工作树手动处理。" };
    }
    if (typeof checkpoint.origin.scopePrefix !== "string") {
      return {
        ok: false,
        error: "旧检查点未记录目录范围，无法确认可安全恢复的范围；可以查看 Diff 或在原工作树手动处理。",
      };
    }
    const resolved = resolveThreadExecutionCwd(thread, workspace.path);
    if (!resolved.ok) return { ok: false, error: resolved.error };

    this.pendingMutatingThreads.add(threadId);
    let writeLease: WorktreeWriteLease | undefined;
    try {
      const acquired = await this.writeGate.tryAcquireForPaths([resolved.cwd], {
        kind: "rollback",
        label: "回滚检查点",
        threadId,
        threadTitle: thread.title,
      });
      if (!acquired.ok) {
        return {
          ok: false,
          code: "worktree_busy",
          lockHolder: acquired.holder,
          error: acquired.error,
        };
      }
      writeLease = acquired.lease;
      const result = await this.gitService.rollbackToTree(resolved.cwd, checkpoint.beforeTree, {
        origin: checkpoint.origin,
        expectedCurrentTree: checkpoint.afterTree,
      });
      if (!result.ok) return result;
      try {
        const updated = this.store.updateTurn(threadId, turnId, (current) => {
          if (current.checkpoint) current.checkpoint.rolledBackAt = new Date().toISOString();
        });
        if (!updated) {
          throw new Error("回滚目标轮次已不存在，无法写入回滚标记。");
        }
        this.broadcast({ type: "turn-updated", threadId, turn: updated });
        return { ok: true };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const reverted = await this.gitService
          .rollbackToTree(resolved.cwd, checkpoint.afterTree, {
            origin: checkpoint.origin,
            expectedCurrentTree: checkpoint.beforeTree,
          })
          .catch((compError: unknown) => ({
            ok: false,
            error: compError instanceof Error ? compError.message : String(compError),
          }));
        if (!reverted.ok) {
          return {
            ok: false,
            error: `保存回滚标记失败，且检测到工作区已有新的改动或状态变化，为避免覆盖较新编辑已保留当前文件，请检查工作区：${reason}${reverted.error ? `（补偿校验：${reverted.error}）` : ""}`,
          };
        }
        return {
          ok: false,
          error: `保存回滚标记失败，已安全恢复回滚前的文件状态：${reason}`,
        };
      }
    } finally {
      writeLease?.release();
      this.pendingMutatingThreads.delete(threadId);
    }
  }

  private buildPeers(
    catalog: MentionableModel[],
    thread: Thread,
    mentioned: MentionableModel[],
  ): MentionableModel[] {
    const priorKeys = new Set<string>(
      thread.turns
        .filter((t) => t.role === "assistant" && t.memberId)
        .map((t) => t.memberId as string),
    );
    const peerMap = new Map<string, MentionableModel>();
    for (const item of mentioned) peerMap.set(item.participantKey, item);
    for (const key of priorKeys) {
      const found = catalog.find((item) => item.participantKey === key);
      if (found) peerMap.set(found.participantKey, found);
    }
    // Keep `<orchestrator_collab>` lean: include at most 1 representative ready model per platform
    // (instead of dumping all 50+ Devin / 24+ OpenCode models into every prompt!).
    const representedAgents = new Set<AgentId>(
      Array.from(peerMap.values()).map((item) => item.agentId),
    );
    for (const item of catalog) {
      if (peerMap.size >= 8) break;
      if (item.ready && !representedAgents.has(item.agentId) && !peerMap.has(item.participantKey)) {
        peerMap.set(item.participantKey, item);
        representedAgents.add(item.agentId);
      }
    }
    return Array.from(peerMap.values());
  }

  private getAdapterReadOnlyEnforcement(agentId: AgentId): ReadOnlyEnforcementLevel {
    return (
      this.adapters[agentId]?.readOnlyEnforcement ??
      AGENT_DESCRIPTORS[agentId]?.readOnlyEnforcement ??
      "none"
    );
  }

  private findUnsafeSharedReadOnlyTargets(targets: MentionableModel[]): MentionableModel[] {
    return targets.filter(
      (target) => this.getAdapterReadOnlyEnforcement(target.agentId) === "none",
    );
  }

  private async allocateParallelWorktrees(
    baseCwd: string,
    targets: MentionableModel[],
  ): Promise<
    | { ok: true; worktrees: Map<string, AllocatedParallelWorktree> }
    | { ok: false; error: string }
  > {
    if (!this.gitService) {
      return { ok: false, error: "当前环境未启用 Git 服务，无法为并行模型创建独立 Worktree。" };
    }
    const check = await this.gitService.canCreateWorktree(baseCwd);
    if (!check.ok) {
      return {
        ok: false,
        error: `${check.error ?? "当前目录无法创建 Worktree。"} 并行改代码需要为每个模型创建独立 Worktree；请切换为「只读对比」或先初始化 Git 提交。`,
      };
    }

    const dirtySummary = await this.gitService.getDirtyWorkingTreeSummary(baseCwd);
    if (dirtySummary.dirty) {
      if (dirtySummary.error) {
        return {
          ok: false,
          error: `无法检查当前工作区是否存在未提交改动（${dirtySummary.error}）；为避免并行候选遗漏未提交文件，已拦截开启「分 Worktree 改代码」。请确认 Git 状态后重试，或切换为「只读对比」。`,
        };
      }
      const sampleText =
        dirtySummary.samples.length > 0 ? `（如 ${dirtySummary.samples.join("、")}）` : "";
      return {
        ok: false,
        error: `当前工作区存在 ${dirtySummary.count} 处未提交改动或未跟踪文件${sampleText}。Git Worktree 仅基于已提交的 HEAD 创建，并行候选目录将看不到这些文件，且后续采纳合入也可能产生冲突。请先提交或清理改动后再开启「分 Worktree 改代码」，或切换为「只读对比」。`,
      };
    }

    const headRef = await this.gitService.getHeadRef(baseCwd);
    if (!headRef.headSha) {
      return {
        ok: false,
        error: "无法锁定当前基准提交 SHA，已取消创建并行 Worktree。",
      };
    }
    const lockedBaseSha = headRef.headSha;
    const worktrees = new Map<string, AllocatedParallelWorktree>();
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      const hintSlug =
        target.handle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 18) || `m${idx + 1}`;
      const created = await this.gitService.createWorktree(baseCwd, `cmp-${hintSlug}`, {
        startPoint: lockedBaseSha,
      });
      if (!created.ok || !created.worktreePath || !created.branch) {
        // Clean up any already-created worktrees in this batch so nothing leaks
        for (const allocated of worktrees.values()) {
          await this.gitService
            .removeWorktree(baseCwd, allocated.worktreePath, allocated.branch)
            .catch(() => undefined);
        }
        return {
          ok: false,
          error: created.error ?? `无法为 @${target.handle} 创建独立 Worktree。`,
        };
      }
      worktrees.set(target.participantKey, {
        worktreePath: created.worktreePath,
        branch: created.branch,
        ...(headRef.branch ? { baseBranch: headRef.branch } : {}),
        baseHead: lockedBaseSha,
      });
    }

    return { ok: true, worktrees };
  }

  async inspectParallelWorktreesSafety(
    turns: Turn[],
    fallbackBaseCwd?: string,
  ): Promise<WorktreeSafetySummary[]> {
    if (!this.gitService) return [];
    const risky: WorktreeSafetySummary[] = [];
    for (const turn of turns) {
      const wt = turn.parallelWorktree;
      if (!wt || wt.status !== "active") continue;
      const baseCwd = wt.baseCwd || fallbackBaseCwd;
      if (!baseCwd) continue;
      const safety = await this.gitService.inspectWorktreeSafety(baseCwd, wt.path, wt.branch, {
        baseBranch: wt.baseBranch,
        baseHead: wt.baseHead,
      });
      if (safety.hasPotentialDataLoss) {
        risky.push(safety);
      }
    }
    return risky;
  }

  async cleanupParallelWorktreesForTurns(
    turns: Turn[],
    fallbackBaseCwd?: string,
    options?: { force?: boolean },
  ): Promise<{
    ok: boolean;
    requiresForce?: boolean;
    safetyItems?: WorktreeSafetySummary[];
    error?: string;
  }> {
    if (!this.gitService) return { ok: true };
    const force = Boolean(options?.force);
    if (!force) {
      const risky = await this.inspectParallelWorktreesSafety(turns, fallbackBaseCwd);
      if (risky.length > 0) {
        return {
          ok: false,
          requiresForce: true,
          safetyItems: risky,
          error:
            risky[0]?.warning ??
            `有 ${risky.length} 个并行候选 Worktree 含有未提交或未合入改动，已拦截清理。`,
        };
      }
    }

    const errors: string[] = [];
    for (const turn of turns) {
      const wt = turn.parallelWorktree;
      if (!wt || wt.status !== "active") continue;
      const baseCwd = wt.baseCwd || fallbackBaseCwd;
      if (!baseCwd) continue;
      const res = await this.gitService.removeWorktree(baseCwd, wt.path, wt.branch, {
        force,
        baseBranch: wt.baseBranch,
        baseHead: wt.baseHead,
      });
      if (!res.ok) {
        errors.push(res.error ?? `清理候选分支 ${wt.branch} 失败`);
      }
    }
    if (errors.length > 0) {
      return { ok: false, error: errors.join("；") };
    }
    return { ok: true };
  }

  private resolveParallelAdoptionTarget(
    threadId: string,
    turnId: string,
  ):
    | {
        ok: true;
        thread: Thread;
        winnerTurn: Turn;
        winnerWt: ParallelWorktreeState;
        baseCwd: string;
      }
    | { ok: false; error: string } {
    if (!this.gitService) {
      return { ok: false, error: "当前环境未启用 Git 服务，无法合入 Worktree 分支。" };
    }
    const thread = this.store.getThread(threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const winnerTurn = thread.turns.find((t) => t.id === turnId);
    const winnerWt = winnerTurn?.parallelWorktree;
    if (!winnerTurn || !winnerWt) {
      return { ok: false, error: "该回复未绑定独立对比 Worktree。" };
    }
    if (winnerWt.status !== "active") {
      return {
        ok: false,
        error: winnerWt.status === "adopted" ? "该方案已采纳并合入。" : "该对比分支已被丢弃。",
      };
    }
    if (winnerTurn.status !== "completed") {
      const statusLabel =
        winnerTurn.status === "aborted"
          ? "已中止"
          : winnerTurn.status === "error"
            ? "执行失败"
            : "尚未完成";
      return {
        ok: false,
        error: `该并行方案${statusLabel}，不支持一键合入。你仍可展开查看 Diff 改动，或清理该批候选分支。`,
      };
    }
    if (!winnerWt.baseBranch && !winnerWt.baseHead) {
      return {
        ok: false,
        error:
          "该并行方案生成于旧版本，未记录原目标分支信息；为防止误合到错误分支，已禁用一键合入。你仍可展开查看 Diff，或按需手工合入。",
      };
    }

    const workspace = this.store.getWorkspace(thread.workspaceId);
    let baseCwd: string | undefined;
    if (winnerWt.baseCwd) {
      if (!isValidGitWorktreeDir(winnerWt.baseCwd)) {
        return {
          ok: false,
          error: `原目标工作区目录已不存在或已失效（${winnerWt.baseCwd}），为防止误合已停止操作。`,
        };
      }
      baseCwd = winnerWt.baseCwd;
    } else if (workspace?.path) {
      const resolved = resolveThreadExecutionCwd(thread, workspace.path);
      if (!resolved.ok) {
        return { ok: false, error: resolved.error };
      }
      baseCwd = resolved.cwd;
    }
    if (!baseCwd) {
      return { ok: false, error: "无法定位目标工作区目录。" };
    }
    return { ok: true, thread, winnerTurn, winnerWt, baseCwd };
  }

  private resolveWorktreeThreadMergeTarget(
    threadId: string,
  ):
    | { ok: true; thread: Thread; workspacePath: string; branch: string; candidateCwd: string }
    | { ok: false; error: string } {
    if (!this.gitService) {
      return { ok: false, error: "当前环境未启用 Git 服务，无法合并 Worktree 分支。" };
    }
    const thread = this.store.getThread(threadId);
    const workspace = thread ? this.store.getWorkspace(thread.workspaceId) : undefined;
    if (!thread || !workspace || !thread.worktreeBranch) {
      return { ok: false, error: "当前会话未绑定 Worktree 分支。" };
    }
    const assistantTurns = thread.turns.filter((t) => t.role === "assistant");
    const latestAssistant = assistantTurns[assistantTurns.length - 1];
    if (latestAssistant && latestAssistant.status !== "completed") {
      const statusLabel =
        latestAssistant.status === "aborted"
          ? "已中止"
          : latestAssistant.status === "error"
            ? "执行失败"
            : "尚未完成";
      return {
        ok: false,
        error: `当前 Worktree 会话最近一轮执行${statusLabel}，不支持一键合入。你仍可在右侧 Git 面板查看 Diff，或确认并完成一轮执行后再合入。`,
      };
    }
    if (!thread.worktreeBaseBranch && !thread.worktreeBaseHead) {
      return {
        ok: false,
        error:
          "该 Worktree 会话创建于旧版本，未记录原目标分支信息；为防止误合到错误分支，已禁用一键合入。你仍可在右侧 Git 面板查看 Diff 后按需手工合入。",
      };
    }
    const resolvedWt = resolveThreadExecutionCwd(thread, workspace.path);
    if (!resolvedWt.ok) {
      return { ok: false, error: resolvedWt.error };
    }
    return {
      ok: true,
      thread,
      workspacePath: workspace.path,
      branch: thread.worktreeBranch,
      candidateCwd: resolvedWt.cwd,
    };
  }

  async prepareParallelAdoptionReview(
    threadId: string,
    turnId: string,
  ): Promise<WorktreeMergeReviewBundle> {
    if (this.activeControllers.has(threadId)) {
      return { ok: false, status: "error", error: "当前会话正在执行中，请等待结束后再预览采纳。" };
    }
    const target = this.resolveParallelAdoptionTarget(threadId, turnId);
    if (!target.ok) {
      return { ok: false, status: "error", error: target.error };
    }
    return this.gitService!.prepareWorktreeMergeReview(
      target.baseCwd,
      target.winnerWt.branch,
      target.winnerWt.path,
      {
        expectedBaseBranch: target.winnerWt.baseBranch,
        expectedBaseHead: target.winnerWt.baseBranch ? undefined : target.winnerWt.baseHead,
      },
    );
  }

  async prepareWorktreeMergeReview(threadId: string): Promise<WorktreeMergeReviewBundle> {
    if (this.activeControllers.has(threadId)) {
      return {
        ok: false,
        status: "error",
        error: "当前 Worktree 会话正在执行中，请等待结束后再预览合并。",
      };
    }
    const target = this.resolveWorktreeThreadMergeTarget(threadId);
    if (!target.ok) {
      return { ok: false, status: "error", error: target.error };
    }
    return this.gitService!.prepareWorktreeMergeReview(
      target.workspacePath,
      target.branch,
      target.thread.worktreePath,
      {
        expectedBaseBranch: target.thread.worktreeBaseBranch,
        expectedBaseHead: target.thread.worktreeBaseBranch
          ? undefined
          : target.thread.worktreeBaseHead,
      },
    );
  }

  async adoptParallelWorktree(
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
  }> {
    if (this.activeControllers.has(threadId)) {
      return { ok: false, error: "当前会话正在执行或整理状态，请稍候再采纳。" };
    }
    const preTarget = this.resolveParallelAdoptionTarget(threadId, turnId);
    if (!preTarget.ok) {
      return { ok: false, error: preTarget.error };
    }

    // Acquire sorted dual-locks atomically; briefly serialize against another concurrent `merge`
    // so the second click always re-checks against the updated target HEAD (`target_advanced`).
    const acquired = await this.writeGate.acquireWhenFreeForPaths(
      [preTarget.winnerWt.path, preTarget.baseCwd],
      {
        kind: "merge",
        label: "采纳候选分支",
        threadId,
        threadTitle: preTarget.thread.title,
      },
      { timeoutMs: 10_000, waitOnlyIfHolderKind: ["merge"] },
    );
    if (!acquired.ok) {
      return {
        ok: false,
        code: "worktree_busy",
        lockHolder: acquired.holder,
        error: acquired.error,
      };
    }

    const writeLease = acquired.lease;
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      writeLease.release();
      return { ok: false, error: "当前会话正在执行或整理状态，请稍候再采纳。" };
    }
    this.pendingMutatingThreads.add(threadId);
    try {
      const target = this.resolveParallelAdoptionTarget(threadId, turnId);
      if (!target.ok) {
        return { ok: false, error: target.error };
      }
      const { winnerTurn, winnerWt, baseCwd } = target;
      const mergeRes = await this.gitService!.mergeWorktree(
        baseCwd,
        winnerWt.branch,
        winnerWt.path,
        {
          expectedBaseBranch: winnerWt.baseBranch,
          expectedBaseHead: winnerWt.baseBranch ? undefined : winnerWt.baseHead,
          review,
        },
      );
      if (!mergeRes.ok) {
        return {
          ok: false,
          ...(mergeRes.staleReason ? { staleReason: mergeRes.staleReason } : {}),
          ...(mergeRes.conflictPaths ? { conflictPaths: mergeRes.conflictPaths } : {}),
          ...(mergeRes.targetDirtyPaths ? { targetDirtyPaths: mergeRes.targetDirtyPaths } : {}),
          ...(mergeRes.refreshedReview ? { refreshedReview: mergeRes.refreshedReview } : {}),
          error: mergeRes.error ?? "合入胜出方案分支失败。",
        };
      }

      // Persist `adopted` status BEFORE deleting the merged winner worktree so a store save failure
      // never strands a merged turn without its worktree directory.
      const now = new Date().toISOString();
      try {
        this.store.updateTurn(
          threadId,
          winnerTurn.id,
          (turn) => {
            if (!turn.parallelWorktree) return;
            turn.parallelWorktree.status = "adopted";
            turn.parallelWorktree.adoptedAt = now;
          },
          true,
        );
      } catch (error) {
        return {
          ok: false,
          error: `胜出改动已成功合入目标工作区，但保存采纳状态失败（临时目录暂保留）：${error instanceof Error ? error.message : String(error)}`,
        };
      }

      const removeWinnerRes = await this.gitService!.removeWorktree(
        winnerWt.baseCwd || baseCwd,
        winnerWt.path,
        winnerWt.branch,
        {
          baseBranch: winnerWt.baseBranch,
          ...(winnerWt.baseBranch ? { baseHead: winnerWt.baseHead } : {}),
        },
      );

      const updatedThread = this.store.getThread(threadId);
      if (updatedThread) {
        this.broadcast({ type: "thread-updated", thread: updatedThread });
      }
      const remainingCandidates = (updatedThread?.turns ?? []).filter(
        (t) =>
          t.id !== winnerTurn.id &&
          t.parallelGroupId &&
          t.parallelGroupId === winnerTurn.parallelGroupId &&
          t.parallelWorktree?.status === "active",
      ).length;

      const baseSummary =
        mergeRes.summary ?? `已采纳并合入 @${winnerTurn.memberHandle ?? "模型"} 的独立分支改动`;
      const siblingHint =
        remainingCandidates > 0
          ? `（其余 ${remainingCandidates} 个候选分支仍已保留，确认无需参考后可点击「清理剩余候选分支」）`
          : "";
      const cleanupWarning = !removeWinnerRes.ok
        ? `胜出改动已成功合入，但自动清理胜出临时目录失败：${removeWinnerRes.error ?? "未知错误"}`
        : undefined;

      return {
        ok: true,
        summary: `${baseSummary}${siblingHint}`,
        ...(mergeRes.warning ? { warning: mergeRes.warning } : {}),
        remainingCandidates,
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    } finally {
      writeLease.release();
      this.pendingMutatingThreads.delete(threadId);
    }
  }

  async mergeWorktreeThread(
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
  }> {
    if (this.activeControllers.has(threadId)) {
      return { ok: false, error: "当前 Worktree 会话正在执行或整理状态，请稍候再合并。" };
    }
    const preTarget = this.resolveWorktreeThreadMergeTarget(threadId);
    if (!preTarget.ok) {
      return { ok: false, error: preTarget.error };
    }

    const acquired = await this.writeGate.acquireWhenFreeForPaths(
      [preTarget.candidateCwd, preTarget.workspacePath],
      {
        kind: "merge",
        label: "合并 Worktree 分支",
        threadId,
        threadTitle: preTarget.thread.title,
      },
      { timeoutMs: 10_000, waitOnlyIfHolderKind: ["merge"] },
    );
    if (!acquired.ok) {
      return {
        ok: false,
        code: "worktree_busy",
        lockHolder: acquired.holder,
        error: acquired.error,
      };
    }

    const writeLease = acquired.lease;
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      writeLease.release();
      return { ok: false, error: "当前 Worktree 会话正在执行或整理状态，请稍候再合并。" };
    }
    this.pendingMutatingThreads.add(threadId);
    try {
      const target = this.resolveWorktreeThreadMergeTarget(threadId);
      if (!target.ok) {
        return { ok: false, error: target.error };
      }
      return await this.gitService!.mergeWorktree(
        target.workspacePath,
        target.branch,
        target.thread.worktreePath,
        {
          expectedBaseBranch: target.thread.worktreeBaseBranch,
          expectedBaseHead: target.thread.worktreeBaseBranch
            ? undefined
            : target.thread.worktreeBaseHead,
          review,
        },
      );
    } finally {
      writeLease.release();
      this.pendingMutatingThreads.delete(threadId);
    }
  }

  async discardParallelWorktrees(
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
  }> {
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      return { ok: false, error: "当前会话正在执行或整理状态，请稍候再操作。" };
    }
    if (!this.gitService) {
      return { ok: false, error: "当前环境未启用 Git 服务。" };
    }
    const thread = this.store.getThread(threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    const fallbackCwd =
      thread.worktreePath && fs.existsSync(thread.worktreePath)
        ? thread.worktreePath
        : workspace?.path;
    const force = Boolean(options?.force);

    this.pendingMutatingThreads.add(threadId);
    let writeLease: WorktreeWriteLease | undefined;
    try {
      const now = new Date().toISOString();
      const targets = thread.turns.filter(
        (t) =>
          t.parallelGroupId === parallelGroupId && t.parallelWorktree?.status === "active",
      );
      const lockPaths = Array.from(
        new Set(
          targets.flatMap((t) => {
            const wt = t.parallelWorktree;
            if (!wt) return [];
            const base = wt.baseCwd || fallbackCwd;
            return base ? [wt.path, base] : [wt.path];
          }),
        ),
      );
      if (lockPaths.length > 0) {
        const acquired = await this.writeGate.tryAcquireForPaths(lockPaths, {
          kind: "worktree-remove",
          label: "清理候选分支",
          threadId,
          threadTitle: thread.title,
        });
        if (!acquired.ok) {
          return {
            ok: false,
            code: "worktree_busy",
            lockHolder: acquired.holder,
            error: acquired.error,
          };
        }
        writeLease = acquired.lease;
      }
      if (!force) {
        const risky = await this.inspectParallelWorktreesSafety(targets, fallbackCwd);
        if (risky.length > 0) {
          return {
            ok: false,
            requiresForce: true,
            safetyItems: risky,
            error:
              risky.length === 1
                ? (risky[0]?.warning ?? "候选 Worktree 包含未保存改动，已拦截清理。")
                : `当前批次有 ${risky.length} 个候选 Worktree 包含未提交改动或未合入提交，默认已拦截清理。确认丢弃这些改动后再强制清理。`,
          };
        }
      }

      const failedErrors: string[] = [];
      for (const turn of targets) {
        const wt = turn.parallelWorktree;
        if (!wt) continue;
        const baseCwd = wt.baseCwd || fallbackCwd;
        if (!baseCwd) {
          failedErrors.push(`无法定位候选分支 ${wt.branch} 所属仓库，未清理。`);
          continue;
        }
        const removeRes = await this.gitService.removeWorktree(baseCwd, wt.path, wt.branch, {
          force,
          baseBranch: wt.baseBranch,
          baseHead: wt.baseHead,
        });
        // Never mark a candidate as discarded when removal failed!
        if (!removeRes.ok) {
          failedErrors.push(removeRes.error ?? `清理候选分支 ${wt.branch} 失败`);
          continue;
        }
        this.store.updateTurn(
          threadId,
          turn.id,
          (item) => {
            if (!item.parallelWorktree) return;
            item.parallelWorktree.status = "discarded";
            item.parallelWorktree.discardedAt = now;
          },
          true,
        );
      }
      const updatedThread = this.store.getThread(threadId);
      if (updatedThread) {
        this.broadcast({ type: "thread-updated", thread: updatedThread });
      }
      if (failedErrors.length > 0) {
        return {
          ok: false,
          error: `部分候选分支清理失败（失败项仍保留为活跃状态）：${failedErrors.join("；")}`,
        };
      }
      return { ok: true };
    } finally {
      writeLease?.release();
      this.pendingMutatingThreads.delete(threadId);
    }
  }

  private async runParallelBatch(params: {
    threadId: string;
    cwd: string;
    targets: MentionableModel[];
    peers: MentionableModel[];
    permissionMode: PermissionMode;
    parallelWriteMode?: ParallelWriteMode;
    preallocatedWorktrees?: Map<string, AllocatedParallelWorktree>;
    attachments: ImageAttachment[];
    workspaceRules?: string;
    triggeredByHandle?: string;
    autoRelayStep?: number;
    signal: AbortSignal;
  }): Promise<Turn | undefined> {
    const {
      threadId,
      cwd,
      targets,
      peers,
      permissionMode,
      parallelWriteMode = "read-only",
      preallocatedWorktrees,
      attachments,
      workspaceRules,
      triggeredByHandle,
      autoRelayStep,
      signal,
    } = params;
    const latestThread = this.store.getThread(threadId);
    if (!latestThread || targets.length === 0) return undefined;

    const parallelGroupId = `pg_${randomUUID().slice(0, 8)}`;

    // Enforce parallel safety invariant:
    // - "read-only" (default): every parallel candidate runs in `plan` mode so concurrent models never clobber the same working tree.
    // - "worktree": each parallel candidate gets its own isolated Git worktree & independent per-turn Checkpoint Diff.
    let worktreeMap: Map<string, AllocatedParallelWorktree> | undefined =
      preallocatedWorktrees;
    if (parallelWriteMode === "worktree" && !worktreeMap) {
      const allocated = await this.allocateParallelWorktrees(cwd, targets);
      if (allocated.ok) {
        worktreeMap = allocated.worktrees;
      }
    }
    const isIsolatedWorktreeMode =
      parallelWriteMode === "worktree" &&
      Boolean(worktreeMap && worktreeMap.size === targets.length);
    const effectivePermissionMode: PermissionMode = isIsolatedWorktreeMode
      ? permissionMode === "plan"
        ? "edit"
        : permissionMode
      : "plan";

    const { beforeTree, origin } = isIsolatedWorktreeMode
      ? { beforeTree: null, origin: undefined }
      : await this.captureTurnCheckpoint(cwd);

    let results: Array<Turn | undefined>;
    try {
      results = await Promise.all(
        targets.map(async (target) => {
          const safeCursor = getParticipantHistoryCursor(latestThread, target, cwd);
          const deltaTurns = latestThread.turns.slice(safeCursor);
          const effectiveTurns = deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

          const allocatedWt = isIsolatedWorktreeMode
            ? worktreeMap?.get(target.participantKey)
            : undefined;
          const targetCwd = allocatedWt?.worktreePath ?? cwd;

          let existingSessionId: string | undefined;
          let compactedSummary: string | undefined;
          let compactedNotice: string | undefined;
          let compactionOverhead: AuxiliaryUsageOverhead | undefined;
          let promptTurns: Turn[];

          if (allocatedWt) {
            // Run isolated worktree candidates with a fresh ephemeral session scoped strictly to their
            // dedicated worktree directory so they never reuse main-cwd paths or overwrite thread sessions.
            const recentTurns = latestThread.turns.slice(-10);
            const olderTurns = latestThread.turns.slice(0, Math.max(0, latestThread.turns.length - 10));
            compactedSummary =
              olderTurns.length > 0 ? buildCompactContextDigest(olderTurns, 8_000) || undefined : undefined;
            promptTurns = recentTurns.length > 0 ? recentTurns : effectiveTurns;
          } else {
            const prepared = await this.prepareParticipantSession(
              latestThread,
              target,
              effectiveTurns,
              targetCwd,
              effectivePermissionMode,
              signal,
            );
            existingSessionId = prepared.existingSessionId;
            compactedSummary = prepared.compactedSummary;
            compactedNotice = prepared.compactedNotice;
            compactionOverhead = prepared.compactionOverhead;
            const resumedTurns = existingSessionId
              ? effectiveTurns.filter((t) => t.memberId !== target.participantKey)
              : effectiveTurns;
            promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
          }

          const latestUserPrompt = getLatestUserPrompt(latestThread.turns);
          const workspaceRoot = this.resolveWorkspaceRootForThread(latestThread, cwd);
          const resolvedRules = this.resolveRulesAndSkillsForRun(
            targetCwd,
            existingSessionId ? undefined : workspaceRules,
            target.agentId,
            workspaceRoot,
            latestUserPrompt,
            Boolean(existingSessionId),
          );
          const projectRules = !existingSessionId ? resolvedRules.text : "";
          const onDemandSkillRules = existingSessionId ? resolvedRules.text : "";
          const includeVisualHint = shouldAutoPromptVisualHint(
            latestUserPrompt,
            effectivePermissionMode,
          );

          const effectivePrompt = buildCollabPrompt({
            target,
            peers,
            isFirstSessionTurn: !existingSessionId,
            deltaTurns: promptTurns,
            triggeredByHandle,
            projectRules,
            onDemandSkillRules,
            parallelPeers: targets,
            parallelIsolatedWorktree: Boolean(allocatedWt),
            compactedSummary,
            permissionMode: effectivePermissionMode,
            includeVisualHint,
          });

          const parallelWorktree: ParallelWorktreeState | undefined = allocatedWt
            ? {
                path: allocatedWt.worktreePath,
                branch: allocatedWt.branch,
                baseCwd: cwd,
                ...(allocatedWt.baseBranch ? { baseBranch: allocatedWt.baseBranch } : {}),
                ...(allocatedWt.baseHead ? { baseHead: allocatedWt.baseHead } : {}),
                status: "active",
              }
            : undefined;

          return this.runSingleTurn({
            threadId,
            cwd: targetCwd,
            participant: target,
            permissionMode: effectivePermissionMode,
            effectivePrompt,
            attachments,
            existingSessionId,
            compactedNotice,
            compactedSummary,
            compactionOverhead,
            triggeredByHandle,
            autoRelayStep,
            parallelGroupId,
            parallelWorktree,
            ephemeralSession: Boolean(allocatedWt),
            skipCheckpoint: !allocatedWt,
            activatedSkills: resolvedRules.activatedSkills,
            signal,
          });
        }),
      );
    } finally {
      // Remove any preallocated worktree that was never attached to a persisted turn (e.g. immediate abort)
      if (isIsolatedWorktreeMode && worktreeMap && this.gitService) {
        const afterThread = this.store.getThread(threadId);
        const persistedPaths = new Set(
          (afterThread?.turns ?? [])
            .map((t) => t.parallelWorktree?.path)
            .filter((p): p is string => Boolean(p)),
        );
        for (const wt of worktreeMap.values()) {
          if (!persistedPaths.has(wt.worktreePath)) {
            await this.gitService
              .removeWorktree(cwd, wt.worktreePath, wt.branch)
              .catch(() => undefined);
          }
        }
      }
    }

    let lastTurn = results.filter((t): t is Turn => Boolean(t)).pop();

    // Safety net for read-only parallel batches: if any CLI wrote despite `plan` mode, capture a rollback checkpoint.
    if (!isIsolatedWorktreeMode && beforeTree && this.gitService && lastTurn) {
      const afterTree = await this.gitService.captureCheckpointTree(cwd);
      if (afterTree && afterTree !== beforeTree) {
        const stats = await this.gitService.computeCheckpointStats(cwd, beforeTree, afterTree);
        if (stats.changedFiles > 0) {
          const patched = this.store.updateTurn(
            threadId,
            lastTurn.id,
            (turn) => {
              turn.checkpoint = {
                beforeTree,
                afterTree,
                origin,
                changedFiles: stats.changedFiles,
                insertions: stats.insertions,
                deletions: stats.deletions,
                changedPaths: stats.changedPaths,
              };
            },
            true,
          );
          if (patched) {
            lastTurn = patched;
            this.broadcast({ type: "turn-updated", threadId, turn: patched });
          }
        }
      }
    }

    return lastTurn;
  }

  private hasSessionSeenCollabProtocol(
    priorTurns: Turn[],
    participantKey: string,
    catalog: MentionableModel[],
  ): boolean {
    for (let i = 0; i < priorTurns.length; i += 1) {
      const turn = priorTurns[i];
      if (turn.role !== "assistant" || turn.memberId !== participantKey) continue;
      if (turn.triggeredByHandle || turn.parallelGroupId || (turn.autoRelayStep ?? 0) > 0) {
        return true;
      }
      for (let j = i - 1; j >= 0; j -= 1) {
        if (priorTurns[j].role === "user") {
          if (findMentionedModelsInOrder(priorTurns[j].content, catalog).length >= 2) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }

  private executeRelayLoop(params: {
    threadId: string;
    cwd: string;
    workspaceName: string;
    workspaceRules?: string;
    catalog: MentionableModel[];
    peers: MentionableModel[];
    defaultParticipant: MentionableModel;
    initialParticipant: MentionableModel;
    initialTriggeredByHandle?: string;
    initialExtraRelayNote?: string;
    initialHop?: number;
    rawPrompt?: string;
    attachments: ImageAttachment[];
    permissionMode: PermissionMode;
    isCollaborative: boolean;
    writeLease?: WorktreeWriteLease;
  }): void {
    const {
      threadId,
      cwd,
      workspaceName,
      workspaceRules,
      catalog,
      peers,
      defaultParticipant,
      initialParticipant,
      initialTriggeredByHandle,
      initialExtraRelayNote,
      initialHop = 0,
      rawPrompt,
      attachments,
      permissionMode,
      isCollaborative,
      writeLease: initialWriteLease,
    } = params;

    let activeWriteLease = initialWriteLease;
    if (activeWriteLease) {
      this.registerThreadLease(threadId, activeWriteLease);
    }
    const controller = new AbortController();
    this.activeControllers.set(threadId, controller);

    void (async () => {
      let current: MentionableModel | undefined = initialParticipant;
      let triggeredByHandle: string | undefined = initialTriggeredByHandle;
      let extraRelayNote: string | undefined = initialExtraRelayNote;
      let hop = initialHop;
      let lastFinishedTurn: Turn | undefined;
      let pausedForConfirmation: PendingRelay | null = null;
      let fanInDelivered = false;
      const spokeHandles: string[] = [];

      const initialThread = this.store.getThread(threadId);
      const rawMentioned = rawPrompt ? findMentionedModelsInOrder(rawPrompt, catalog) : [];
      const rawReporter =
        rawPrompt && initialThread
          ? detectDesignatedReporter(rawPrompt, rawMentioned.length > 0 ? rawMentioned : catalog)
          : undefined;
      const designatedReporter =
        rawReporter && initialThread
          ? this.resolveEffectiveParticipant(rawReporter, initialThread, defaultParticipant)
          : undefined;

      try {
        while (current && !controller.signal.aborted) {
          const latestThread = this.store.getThread(threadId);
          if (!latestThread) break;

          if (!activeWriteLease && !this.canBypassWriteLock(permissionMode, [current])) {
            const acquiredHop = await this.writeGate.tryAcquireForPaths([cwd], {
              kind: "agent-run",
              label: "写入型接力",
              threadId,
              threadTitle: latestThread.title,
              memberHandle: current.handle,
            });
            if (!acquiredHop.ok) {
              const pending: PendingRelay = {
                fromHandle: triggeredByHandle ?? current.handle,
                toParticipantKey: current.participantKey,
                toHandle: current.handle,
                toAgentId: current.agentId,
                toModel: current.model,
                toEffort: current.reasoningEffort,
                suggestedPermissionMode: permissionMode,
                supportedEfforts: current.supportedEfforts,
                note: acquiredHop.error,
                createdAt: new Date().toISOString(),
              };
              pausedForConfirmation = pending;
              const threadWithPending = this.store.setPendingRelay(threadId, pending);
              if (threadWithPending) {
                this.broadcast({ type: "thread-updated", thread: threadWithPending });
              }
              break;
            }
            activeWriteLease = acquiredHop.lease;
            this.registerThreadLease(threadId, activeWriteLease);
          }

          const relayMode = resolveRelayMode(latestThread);
          const maxRelays = latestThread.maxAutoRelays ?? 5;
          const safeCursor = getParticipantHistoryCursor(latestThread, current, cwd);
          const deltaTurns = latestThread.turns.slice(safeCursor);
          const effectiveTurns =
            deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

          const { existingSessionId, compactedSummary, compactedNotice, compactionOverhead } =
            await this.prepareParticipantSession(
              latestThread,
              current,
              effectiveTurns,
              cwd,
              permissionMode,
              controller.signal,
            );
          if (controller.signal.aborted || this.hasLiveSurvivingPgid(threadId, cwd)) {
            break;
          }
          const currentKey = current.participantKey;
          const resumedTurns = existingSessionId
            ? effectiveTurns.filter((t) => t.memberId !== currentKey)
            : effectiveTurns;
          const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
          const needsCollabEnvelope =
            isCollaborative ||
            hop > 0 ||
            Boolean(extraRelayNote) ||
            (promptTurns.length > 1 && !existingSessionId);

          const visualPromptSource = rawPrompt ?? getLatestUserPrompt(latestThread.turns);
          const skillPromptSource = [visualPromptSource, extraRelayNote]
            .filter((part): part is string => Boolean(part && part.trim()))
            .join("\n");
          const workspaceRoot = this.resolveWorkspaceRootForThread(latestThread, cwd);
          const includeVisualHint = shouldAutoPromptVisualHint(
            visualPromptSource,
            permissionMode,
          );

          let effectivePrompt: string;
          let turnActivatedSkills: ActivatedSkillRecord[] = [];
          if (needsCollabEnvelope) {
            const hadPriorCollab =
              Boolean(existingSessionId) &&
              this.hasSessionSeenCollabProtocol(
                latestThread.turns.slice(0, safeCursor),
                current.participantKey,
                catalog,
              );
            const isFirstCollabTurn = !existingSessionId || !hadPriorCollab;
            const resolvedRules = this.resolveRulesAndSkillsForRun(
              cwd,
              isFirstCollabTurn ? workspaceRules : undefined,
              current.agentId,
              workspaceRoot,
              skillPromptSource,
              !isFirstCollabTurn,
            );
            const projectRules = isFirstCollabTurn ? resolvedRules.text : "";
            const onDemandSkillRules = !isFirstCollabTurn ? resolvedRules.text : "";
            turnActivatedSkills = resolvedRules.activatedSkills;
            effectivePrompt = buildCollabPrompt({
              target: current,
              peers,
              isFirstSessionTurn: isFirstCollabTurn,
              deltaTurns: promptTurns,
              triggeredByHandle,
              projectRules,
              onDemandSkillRules,
              extraRelayNote,
              compactedSummary,
              includeVisualHint,
            });
          } else {
            const base = rawPrompt ?? promptTurns[promptTurns.length - 1]?.content ?? "";
            const singleTurnPromptSource = base || skillPromptSource;
            const prefixBlocks: string[] = [];
            const resolvedRules = this.resolveRulesAndSkillsForRun(
              cwd,
              existingSessionId ? undefined : workspaceRules,
              current.agentId,
              workspaceRoot,
              singleTurnPromptSource,
              Boolean(existingSessionId),
            );
            turnActivatedSkills = resolvedRules.activatedSkills;
            if (!existingSessionId) {
              if (resolvedRules.text) {
                prefixBlocks.push(`<project_rules>\n${resolvedRules.text}\n</project_rules>`);
              }
            } else if (resolvedRules.text) {
              prefixBlocks.push(`<active_skills>\n${resolvedRules.text}\n</active_skills>`);
            }
            if (!existingSessionId && compactedSummary) {
              prefixBlocks.push(
                `<compacted_context>\n以下为历史会话精简摘要（旧会话已自动归档重置以节省 Token；工作区所有代码变更均保留在本地磁盘，按需读取即可）：\n${compactedSummary}\n</compacted_context>`,
              );
            }
            if (shouldAutoPromptVisualHint(base, permissionMode)) {
              prefixBlocks.push(buildVisualCanvasHint());
            }
            effectivePrompt =
              prefixBlocks.length > 0 ? `${prefixBlocks.join("\n\n")}\n\n${base}` : base;
          }

          const turnAttachments = hop === 0 && !initialTriggeredByHandle ? attachments : [];
          spokeHandles.push(`@${current.handle}`);

          const finished = await this.runSingleTurn({
            threadId,
            cwd,
            participant: current,
            permissionMode,
            effectivePrompt,
            attachments: turnAttachments,
            existingSessionId,
            compactedNotice,
            compactedSummary,
            compactionOverhead,
            triggeredByHandle,
            autoRelayStep: hop > 0 ? hop : undefined,
            activatedSkills: turnActivatedSkills,
            signal: controller.signal,
          });

          extraRelayNote = undefined;
          lastFinishedTurn = finished;
          if (!finished || controller.signal.aborted || this.hasLiveSurvivingPgid(threadId, cwd)) {
            break;
          }

          if (finished.status !== "completed") {
            if (
              finished.guardTriggered &&
              finished.content.trim().length > 0 &&
              relayMode === "auto" &&
              hop > 0 &&
              designatedReporter &&
              !fanInDelivered &&
              current.participantKey !== designatedReporter.participantKey
            ) {
              triggeredByHandle = current.handle;
              extraRelayNote = `子任务执行模型（@${current.handle}）在产出阶段性结果后触发了防异常消耗保护暂停。请结合上方它已产出的结果与你自己的分析，向用户做最终统一汇报（如仍有未尽项请一并客观说明，不要再 @ 其他模型）。`;
              current = designatedReporter;
              fanInDelivered = true;
              hop += 1;
              continue;
            }
            break;
          }

          if (relayMode === "manual") {
            break;
          }

          if (hop >= maxRelays) {
            if (
              relayMode === "auto" &&
              hop > 0 &&
              designatedReporter &&
              !fanInDelivered &&
              current.participantKey !== designatedReporter.participantKey &&
              !controller.signal.aborted
            ) {
              triggeredByHandle = current.handle;
              extraRelayNote = `前序模型（@${current.handle}）已完成分配的子任务。请结合上方各模型的实际产出与工作区当前代码做核对与整合，直接向用户汇报最终完整结果（不要再 @ 其他模型）。`;
              current = designatedReporter;
              fanInDelivered = true;
              hop += 1;
              continue;
            }
            break;
          }

          const nextTargets = extractAutoRelayTargets(
            finished.content,
            catalog,
            current.participantKey,
            peers,
          );
          if (nextTargets.length === 0) {
            if (
              relayMode === "auto" &&
              hop > 0 &&
              designatedReporter &&
              !fanInDelivered &&
              current.participantKey !== designatedReporter.participantKey &&
              !controller.signal.aborted
            ) {
              triggeredByHandle = current.handle;
              extraRelayNote = `前序模型（@${current.handle}）已完成分配的子任务。请结合上方各模型的实际产出与工作区当前代码做核对与整合，直接向用户汇报最终完整结果（不要再 @ 其他模型）。`;
              current = designatedReporter;
              fanInDelivered = true;
              hop += 1;
              continue;
            }
            break;
          }

          for (const target of nextTargets) {
            if (target.explicitEffort && target.reasoningEffort) {
              this.store.setMemberEffort(
                threadId,
                target.participantKey,
                target.reasoningEffort,
              );
            }
          }

          const latestForRelay = this.store.getThread(threadId) ?? latestThread;
          const resolvedTargets = nextTargets.map((target) =>
            this.resolveEffectiveParticipant(target, latestForRelay, defaultParticipant),
          );

          // Multi-target fan-out when a coordinator delegates to 2+ models at once:
          // - Read-only (`plan`) subtasks run concurrently via `runParallelBatch` (safe, zero write conflicts).
          // - Write-enabled subtasks run sequentially so each worker gets its own clean Checkpoint Diff
          //   without clobbering sibling edits in the shared working directory.
          // Both fan back in to the coordinator for final verification and unified reporting.
          if (resolvedTargets.length >= 2 && relayMode === "auto") {
            const coordinator: MentionableModel = current;
            for (const target of resolvedTargets) {
              spokeHandles.push(`@${target.handle}`);
            }
            if (
              permissionMode === "plan" &&
              this.findUnsafeSharedReadOnlyTargets(resolvedTargets).length === 0
            ) {
              const batchLastTurn = await this.runParallelBatch({
                threadId,
                cwd,
                targets: resolvedTargets,
                peers,
                permissionMode: "plan",
                parallelWriteMode: "read-only",
                attachments: [],
                workspaceRules,
                triggeredByHandle: coordinator.handle,
                autoRelayStep: hop + 1,
                signal: controller.signal,
              });
              if (batchLastTurn) {
                lastFinishedTurn = batchLastTurn;
              }
            } else {
              const unsafeReadOnlySet =
                permissionMode === "plan"
                  ? new Set(
                      this.findUnsafeSharedReadOnlyTargets(resolvedTargets).map(
                        (item) => item.participantKey,
                      ),
                    )
                  : null;
              for (const worker of resolvedTargets) {
                if (controller.signal.aborted) break;
                if (unsafeReadOnlySet?.has(worker.participantKey)) {
                  lastFinishedTurn = this.recordRelayReadOnlyUnavailable(
                    threadId,
                    worker,
                    coordinator.handle,
                    hop + 1,
                  );
                  continue;
                }
                const workerThread = this.store.getThread(threadId);
                if (!workerThread) break;
                const safeCursor = getParticipantHistoryCursor(workerThread, worker, cwd);
                const deltaTurns = workerThread.turns.slice(safeCursor);
                const effectiveTurns =
                  deltaTurns.length > 0 ? deltaTurns : workerThread.turns.slice(-1);
                const { existingSessionId, compactedSummary, compactedNotice, compactionOverhead } =
                  await this.prepareParticipantSession(
                    workerThread,
                    worker,
                    effectiveTurns,
                    cwd,
                    permissionMode,
                    controller.signal,
                  );
                if (controller.signal.aborted || this.hasLiveSurvivingPgid(threadId, cwd)) {
                  break;
                }
                const resumedTurns = existingSessionId
                  ? effectiveTurns.filter((t) => t.memberId !== worker.participantKey)
                  : effectiveTurns;
                const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
                const workerLatestPrompt = getLatestUserPrompt(workerThread.turns);
                const workerWorkspaceRoot = this.resolveWorkspaceRootForThread(workerThread, cwd);
                const workerResolvedRules = this.resolveRulesAndSkillsForRun(
                  cwd,
                  existingSessionId ? undefined : workspaceRules,
                  worker.agentId,
                  workerWorkspaceRoot,
                  workerLatestPrompt,
                  Boolean(existingSessionId),
                );
                const workerProjectRules = !existingSessionId ? workerResolvedRules.text : "";
                const workerOnDemandRules = existingSessionId ? workerResolvedRules.text : "";
                const workerExtraRelayNote =
                  permissionMode === "plan"
                    ? `你正在执行 @${coordinator.handle} 拆分的多项只读分析子任务之一。请只专注完成分配给 @${worker.handle} 的只读排查、分析与方案建议（当前为只读模式，禁止修改文件），完成后直接汇报结果，不要再 @ 其他模型。`
                    : `你正在执行 @${coordinator.handle} 拆分的多项子任务之一。请只专注完成分配给 @${worker.handle} 的那部分代码改动与验证，完成后直接汇报结果，不要再 @ 其他模型。`;
                const workerPrompt = buildCollabPrompt({
                  target: worker,
                  peers,
                  isFirstSessionTurn: !existingSessionId,
                  deltaTurns: promptTurns,
                  triggeredByHandle: coordinator.handle,
                  projectRules: workerProjectRules,
                  onDemandSkillRules: workerOnDemandRules,
                  compactedSummary,
                  extraRelayNote: workerExtraRelayNote,
                  permissionMode,
                  includeVisualHint: shouldAutoPromptVisualHint(
                    workerLatestPrompt,
                    permissionMode,
                  ),
                });
                const workerTurn = await this.runSingleTurn({
                  threadId,
                  cwd,
                  participant: worker,
                  permissionMode,
                  effectivePrompt: workerPrompt,
                  attachments: [],
                  existingSessionId,
                  compactedNotice,
                  compactedSummary,
                  compactionOverhead,
                  triggeredByHandle: coordinator.handle,
                  autoRelayStep: hop + 1,
                  activatedSkills: workerResolvedRules.activatedSkills,
                  signal: controller.signal,
                });
                if (workerTurn) {
                  lastFinishedTurn = workerTurn;
                }
                if (this.hasLiveSurvivingPgid(threadId, cwd)) {
                  break;
                }
              }
            }
            if (controller.signal.aborted || this.hasLiveSurvivingPgid(threadId, cwd)) {
              break;
            }
            // Fan-in back to the coordinator for final review / integration / build verification
            const completedHandles = resolvedTargets.map((t) => `@${t.handle}`).join("、");
            triggeredByHandle = resolvedTargets.map((t) => t.handle).join(" / ");
            extraRelayNote =
              permissionMode === "plan"
                ? `你分派的只读分析子任务（${completedHandles}）已全部返回。请结合上方各模型的只读分析汇报（注意其中未支持原生只读而被跳过的成员），汇总统一方案与结论给用户（当前为只读模式，不要修改任何文件，也不要再 @ 其他模型）。`
                : `你分派的子任务（${completedHandles}）已全部执行完成。请结合上方各模型的完成汇报与工作区当前代码，进行整体走查、补跑必要的构建/验证、修复不一致处，完成后直接向用户汇总最终结果（除非确需返工，否则不要再 @ 其他模型）。`;
            if (
              designatedReporter &&
              coordinator.participantKey === designatedReporter.participantKey
            ) {
              fanInDelivered = true;
            }
            current = coordinator;
            hop += 2;
            continue;
          }

          const resolvedNext = resolvedTargets[0];

          // Feature #7: Human-in-the-loop confirmation gate
          if (relayMode === "confirm") {
            const pending: PendingRelay = {
              fromHandle: current.handle,
              fromPermissionMode: permissionMode,
              toParticipantKey: resolvedNext.participantKey,
              toHandle: resolvedNext.handle,
              toAgentId: resolvedNext.agentId,
              toModel: resolvedNext.model,
              toEffort: resolvedNext.reasoningEffort,
              suggestedPermissionMode: permissionMode === "plan" ? "edit" : permissionMode,
              supportedEfforts: resolvedNext.supportedEfforts,
              note: extractHandoffNote(finished.content),
              createdAt: new Date().toISOString(),
            };
            pausedForConfirmation = pending;
            const threadWithPending = this.store.setPendingRelay(threadId, pending);
            if (threadWithPending) {
              this.broadcast({ type: "thread-updated", thread: threadWithPending });
            }
            break;
          }

          triggeredByHandle = current.handle;
          current = resolvedNext;
          hop += 1;
        }
      } catch (error) {
        console.error("[AgentOrchestrator] executeRelayLoop error:", error);
      } finally {
        if (this.activeControllers.get(threadId) === controller) {
          this.releaseThreadLease(threadId, activeWriteLease, cwd);
          this.activeControllers.delete(threadId);
        } else if (activeWriteLease) {
          this.releaseThreadLease(threadId, activeWriteLease, cwd);
        }
        const updatedThread = this.store.getThread(threadId);
        const finishTurn =
          lastFinishedTurn ?? updatedThread?.turns[updatedThread.turns.length - 1];
        if (finishTurn && updatedThread) {
          this.broadcast({
            type: "turn-finished",
            threadId,
            turn: finishTurn,
            thread: updatedThread,
          });

          if (!controller.signal.aborted && lastFinishedTurn) {
            if (pausedForConfirmation) {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "confirm",
                detail: `@${pausedForConfirmation.fromHandle} 请求交接给 @${pausedForConfirmation.toHandle}，等待确认放行`,
              });
            } else if (lastFinishedTurn.guardTriggered) {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "confirm",
                detail: `${spokeHandles[spokeHandles.length - 1] ?? "模型"} 已触发防异常消耗保护并暂停，已完成修改均保留`,
              });
            } else if (lastFinishedTurn.status === "error") {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "error",
                detail: `${spokeHandles[spokeHandles.length - 1] ?? "模型"} 执行出错`,
              });
            } else {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "completed",
                detail: `${spokeHandles.join(" → ")} 已完成回复`,
              });
            }
          }
        }
      }
    })();
  }

  async sendMessage(input: SendMessageInput): Promise<MessageDispatchResult> {
    return this.dispatchMessage(input);
  }

  private async dispatchMessage(
    input: SendMessageInput,
    rerun?: RerunMessage,
  ): Promise<MessageDispatchResult> {
    const attachments = input.attachments ?? [];
    const promptText =
      input.prompt.trim() || (attachments.length > 0 ? "请识别并分析附带的图片。" : "");
    if (!promptText) {
      return { ok: false, error: "消息不能为空。" };
    }
    if (this.pendingMutatingThreads.has(input.threadId)) {
      return { ok: false, error: "当前会话正在回滚或整理状态，请稍候再试。" };
    }
    if (this.compactingThreads.has(input.threadId)) {
      return { ok: false, error: "当前会话正在压缩上下文，请稍候再发送。" };
    }
    if (this.activeControllers.has(input.threadId)) {
      const activeThread = this.store.getThread(input.threadId);
      if (
        !rerun &&
        activeThread?.mode === "group" &&
        this.activeGroupLoopThreads.has(input.threadId)
      ) {
        // Live user steering inside an active Group Chat: append immediately to timeline
        // and queue (or immediately interrupt current speaker) so AIs react to the user right away!
        const expectedController = this.activeControllers.get(input.threadId);
        const steerPermissionMode = input.permissionMode ?? activeThread.permissionMode;
        if (
          steerPermissionMode !== "plan" &&
          (this.threadWriteLeases.get(activeThread.id)?.size ?? 0) === 0
        ) {
          const steerWorkspace = this.store.getWorkspace(activeThread.workspaceId);
          if (steerWorkspace) {
            const steerCwd = resolveThreadExecutionCwd(activeThread, steerWorkspace.path);
            if (steerCwd.ok) {
              let lockPromise = this.pendingGroupSteerLocks.get(activeThread.id);
              const isOwner = !lockPromise;
              if (!lockPromise) {
                lockPromise = this.writeGate.tryAcquireForPaths([steerCwd.cwd], {
                  kind: "agent-run",
                  label: "群聊写入插话",
                  threadId: activeThread.id,
                  threadTitle: activeThread.title,
                });
                this.pendingGroupSteerLocks.set(activeThread.id, lockPromise);
              }
              let acquiredSteer: WorktreeAcquireResult;
              try {
                acquiredSteer = await lockPromise;
              } finally {
                if (isOwner && this.pendingGroupSteerLocks.get(activeThread.id) === lockPromise) {
                  this.pendingGroupSteerLocks.delete(activeThread.id);
                }
              }
              if (!acquiredSteer.ok) {
                const alreadyHeldBySelf =
                  acquiredSteer.holder.threadId === activeThread.id &&
                  (this.threadWriteLeases.get(activeThread.id)?.size ?? 0) > 0;
                if (!alreadyHeldBySelf) {
                  return {
                    ok: false,
                    code: "worktree_busy",
                    lockHolder: acquiredSteer.holder,
                    error: acquiredSteer.error,
                  };
                }
              } else {
                const loopStillActive =
                  this.activeControllers.get(activeThread.id) === expectedController &&
                  this.activeGroupLoopThreads.has(activeThread.id) &&
                  Boolean(this.store.getThread(activeThread.id));
                if (!loopStillActive) {
                  acquiredSteer.lease.release();
                  return { ok: false, error: "群聊已结束，请重新发送消息。" };
                }
                this.registerThreadLease(activeThread.id, acquiredSteer.lease);
              }
            }
          }
        }
        const now = new Date().toISOString();
        const userTurn: Turn = {
          id: `turn_${randomUUID().slice(0, 10)}`,
          role: "user",
          content: promptText,
          ...(attachments.length > 0 ? { attachments } : {}),
          status: "completed",
          startedAt: now,
          finishedAt: now,
        };
        this.store.appendTurn(activeThread.id, userTurn);
        this.broadcast({ type: "turn-started", threadId: activeThread.id, turn: userTurn });

        const existingSteer = this.pendingGroupSteers.get(activeThread.id);
        this.pendingGroupSteers.set(activeThread.id, {
          prompt: existingSteer ? `${existingSteer.prompt}\n${promptText}` : promptText,
          attachments: existingSteer
            ? [...existingSteer.attachments, ...attachments]
            : attachments,
          permissionMode: steerPermissionMode,
          dispatchMode: input.dispatchMode ?? existingSteer?.dispatchMode,
        });

        if (input.interrupt) {
          this.activeStepControllers.get(activeThread.id)?.abort();
        }
        return { ok: true };
      }
      return { ok: false, error: "当前会话已有正在运行的任务，请等待完成或点击停止。" };
    }

    this.pendingMutatingThreads.add(input.threadId);
    try {
      return await this.dispatchIdleMessage(input, promptText, attachments, rerun);
    } finally {
      this.pendingMutatingThreads.delete(input.threadId);
    }
  }

  private async dispatchIdleMessage(
    input: SendMessageInput,
    promptText: string,
    attachments: ImageAttachment[],
    rerun?: RerunMessage,
  ): Promise<MessageDispatchResult> {
    const original = this.store.getThread(input.threadId);
    if (!original) return { ok: false, error: "会话不存在。" };
    const workspace = this.store.getWorkspace(original.workspaceId);
    if (!workspace) return { ok: false, error: "关联的工作区目录不存在。" };
    const resolvedCwd = resolveThreadExecutionCwd(original, workspace.path);
    if (!resolvedCwd.ok) return { ok: false, error: resolvedCwd.error };
    const effectiveCwd = resolvedCwd.cwd;

    const replacementIndex = rerun
      ? original.turns.findIndex((turn) => turn.id === rerun.fromUserTurnId && turn.role === "user")
      : original.turns.length;
    if (replacementIndex < 0) return { ok: false, error: "未找到要替换的用户消息。" };
    const thread = { ...original, turns: original.turns.slice(0, replacementIndex) };
    const discardedTurns = original.turns.slice(replacementIndex);
    const discardedCandidatePaths = Array.from(
      new Set(
        discardedTurns
          .filter((t) => t.parallelWorktree?.status === "active" && t.parallelWorktree.path)
          .map((t) => t.parallelWorktree!.path),
      ),
    );
    const commitUserMessage: CommitUserMessage = (turn, settings) =>
      this.commitDispatchedUserMessage(
        original, turn, settings, effectiveCwd, discardedTurns, rerun,
      );

    // Group Chat Thread dedicated dispatch path
    if (thread.mode === "group") {
      return this.sendGroupMessage({
        thread,
        workspaceName: workspace.name,
        workspacePath: workspace.path,
        workspaceRules: workspace.rules,
        promptText,
        attachments,
        permissionMode: input.permissionMode ?? thread.permissionMode,
        dispatchMode: input.dispatchMode,
        onBusy: input.onBusy,
        requiresRollbackLock: Boolean(rerun?.rollbackCode),
        discardedCandidatePaths,
        retryDispatch: () => this.dispatchMessage({ ...input, onBusy: "wait" }, rerun),
        commitUserMessage,
      });
    }

    const catalog = buildMentionCatalog(this.detections);
    const selectedAgentId = input.agentId ?? thread.agentId;
    const selectedModel = input.model !== undefined ? input.model : thread.model;
    const selectedEffort =
      input.reasoningEffort !== undefined ? input.reasoningEffort : thread.reasoningEffort;
    const permissionMode = input.permissionMode ?? thread.permissionMode;

    const mentionedInPrompt = findMentionedModelsInOrder(promptText, catalog);
    if (
      mentionedInPrompt.length === 0 &&
      this.store.getAgentConfig(selectedAgentId).enabled === false
    ) {
      return {
        ok: false,
        error: "当前会话默认智能体已在设置中停用，请在左下角切换其他模型或前往设置重新启用。",
      };
    }

    const disabledMentions = mentionedInPrompt.filter(
      (item) => this.store.getAgentConfig(item.agentId).enabled === false,
    );
    if (disabledMentions.length) {
      return {
        ok: false,
        error: `${disabledMentions.map((item) => `@${item.handle}`).join("、")} 已停用，消息未发送。`,
      };
    }
    if (rerun) {
      const targetAgents = mentionedInPrompt.length
        ? mentionedInPrompt.map((item) => item.agentId)
        : [selectedAgentId];
      const knownUnavailable = targetAgents.find((agentId) => {
        const detection = this.detections[agentId];
        return (
          (detection?.status === "missing" || detection?.status === "error") &&
          Boolean(detection.checkedAt)
        );
      });
      if (knownUnavailable) {
        const detection = this.detections[knownUnavailable];
        const shortName = AGENT_DESCRIPTORS[knownUnavailable].shortName;
        return {
          ok: false,
          error:
            detection?.status === "error"
              ? `${shortName} CLI 当前检测异常${detection.detail ? `（${detection.detail}）` : ""}，原有历史未被替换。请修复环境或重新检测后重试。`
              : `未检测到 ${shortName} CLI，原有历史未被替换。请检查安装路径并重新检测后重试。`,
        };
      }
    }
    const memberEfforts = { ...(thread.memberEfforts ?? {}) };
    for (const mentioned of mentionedInPrompt) {
      if (mentioned.explicitEffort && mentioned.reasoningEffort) {
        memberEfforts[mentioned.participantKey] = mentioned.reasoningEffort;
      }
    }
    const settings: UserMessageSettings = {
      agentId: selectedAgentId,
      model: selectedModel ?? this.store.getAgentConfig(selectedAgentId).model,
      reasoningEffort: selectedEffort,
      permissionMode,
      memberEfforts,
    };

    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      selectedAgentId,
      selectedModel,
      selectedEffort,
    );

    const refreshedThread = { ...thread, ...settings };
    const peers = this.buildPeers(catalog, refreshedThread, mentionedInPrompt);

    // Feature #5: Parallel multi-model execution / comparison dispatch
    if (input.dispatchMode === "parallel" && mentionedInPrompt.length >= 2) {
      const parallelTargets = mentionedInPrompt.map((item) =>
        this.resolveEffectiveParticipant(item, refreshedThread, defaultParticipant),
      );
      const parallelWriteMode: ParallelWriteMode =
        input.parallelWriteMode === "worktree" ? "worktree" : "read-only";

      // Enforce honest read-only contract: adapters with NO native read-only/plan CLI mode
      // (e.g. Devin, whose `plan` maps to `--permission-mode auto`) MUST NOT join shared-directory
      // read-only parallel comparisons — require a read-only-capable CLI or isolated Git worktrees.
      if (parallelWriteMode === "read-only") {
        const unsafeReadOnly = this.findUnsafeSharedReadOnlyTargets(parallelTargets);
        if (unsafeReadOnly.length > 0) {
          const names = unsafeReadOnly
            .map((t) => `@${t.handle}（${AGENT_DESCRIPTORS[t.agentId].shortName}）`)
            .join("、");
          return {
            ok: false,
            error: `${names} 对应的 CLI 没有可靠的原生只读/规划模式（无法在共享目录保证不写文件），已禁止进入共享目录「只读对比」。请改用支持只读/规划模式的模型，或在干净的 Git 仓库中切换为「分 Worktree 改代码」以隔离副本运行。`,
          };
        }
      }

      // Validate and pre-allocate per-model Git worktrees BEFORE appending the user turn
      // so non-Git directories or unborn HEAD repos fail cleanly without polluting chat history.
      const needsBriefMainLock =
        parallelWriteMode === "worktree" ||
        Boolean(rerun?.rollbackCode) ||
        discardedCandidatePaths.length > 0;
      let mainPrepLease: WorktreeWriteLease | undefined;
      if (needsBriefMainLock) {
        const mainGate = await this.acquireOrQueueWriteLock({
          threadId: thread.id,
          paths:
            discardedCandidatePaths.length > 0
              ? [effectiveCwd, ...discardedCandidatePaths]
              : [effectiveCwd],
          meta: {
            kind: parallelWriteMode === "worktree" ? "worktree-alloc" : "rollback",
            label: parallelWriteMode === "worktree" ? "准备并行隔离工作树" : "回滚并重发",
            threadId: thread.id,
            threadTitle: original.title,
          },
          onBusy: input.onBusy,
          retryDispatch: () => this.dispatchMessage({ ...input, onBusy: "wait" }, rerun),
        });
        if (!mainGate.ok) {
          return mainGate.result;
        }
        mainPrepLease = mainGate.lease;
      }

      let preallocatedWorktrees:
        | Map<string, AllocatedParallelWorktree>
        | undefined;
      const candidateLeaseByPath = new Map<string, WorktreeWriteLease>();
      let candidateLeasesTransferred = false;
      let committed: UserMessageCommitResult;
      try {
      try {
        if (parallelWriteMode === "worktree") {
          const allocated = await this.allocateParallelWorktrees(effectiveCwd, parallelTargets);
          if (!allocated.ok) {
            return { ok: false, error: allocated.error };
          }
          preallocatedWorktrees = allocated.worktrees;
          for (const candidate of preallocatedWorktrees.values()) {
            const candAcq = await this.writeGate.tryAcquireForPaths([candidate.worktreePath], {
              kind: "agent-run",
              label: "并行隔离工作树写入",
              threadId: thread.id,
              threadTitle: original.title,
            });
            if (!candAcq.ok) {
              for (const wt of preallocatedWorktrees.values()) {
                if (!candidateLeaseByPath.has(wt.worktreePath)) continue;
                await this.gitService
                  ?.removeWorktree(effectiveCwd, wt.worktreePath, wt.branch)
                  .catch(() => undefined);
              }
              return {
                ok: false,
                code: "worktree_busy",
                lockHolder: candAcq.holder,
                error: candAcq.error,
              };
            }
            candidateLeaseByPath.set(candidate.worktreePath, candAcq.lease);
          }
        }

        const now = new Date().toISOString();
        const userTurn: Turn = {
          id: `turn_${randomUUID().slice(0, 10)}`,
          role: "user",
          content: promptText,
          ...(attachments.length > 0 ? { attachments } : {}),
          status: "completed",
          startedAt: now,
          finishedAt: now,
        };
        committed = await commitUserMessage(userTurn, settings);
        if (!committed.ok) {
          if (preallocatedWorktrees && this.gitService) {
            for (const candidate of preallocatedWorktrees.values()) {
              await this.gitService
                .removeWorktree(effectiveCwd, candidate.worktreePath, candidate.branch)
                .catch(() => undefined);
            }
          }
          return committed;
        }
      } finally {
        // Release main worktree (and any discarded candidate cleanup locks) immediately after
        // allocation & user-turn commit so independent worktrees and main run concurrently.
        mainPrepLease?.release();
      }

      for (const lease of candidateLeaseByPath.values()) {
        this.registerThreadLease(thread.id, lease);
      }
      const designatedReporter =
        resolveRelayMode(refreshedThread) === "auto"
          ? detectDesignatedReporter(promptText, parallelTargets)
          : undefined;
      const controller = new AbortController();
      this.activeControllers.set(thread.id, controller);
      candidateLeasesTransferred = true;

      void (async () => {
        let lastTurn: Turn | undefined;
        try {
          lastTurn = await this.runParallelBatch({
            threadId: thread.id,
            cwd: effectiveCwd,
            targets: parallelTargets,
            peers,
            permissionMode,
            parallelWriteMode,
            preallocatedWorktrees,
            attachments,
            workspaceRules: workspace.rules,
            signal: controller.signal,
          });

          // If the user explicitly designated a reporter even in parallel mode,
          // automatically fan in all parallel outputs to that reporter for final consolidation.
          if (designatedReporter && !controller.signal.aborted) {
            const postBatchThread = this.store.getThread(thread.id);
            if (postBatchThread) {
              let reporterLease: WorktreeWriteLease | undefined;
              if (!this.canBypassWriteLock(permissionMode, [designatedReporter])) {
                const repAcq = await this.writeGate.tryAcquireForPaths([effectiveCwd], {
                  kind: "agent-run",
                  label: "并行结果汇总",
                  threadId: thread.id,
                  threadTitle: original.title,
                  memberHandle: designatedReporter.handle,
                });
                if (!repAcq.ok) {
                  throw new Error(repAcq.error);
                }
                reporterLease = repAcq.lease;
                this.registerThreadLease(thread.id, reporterLease);
              }
              try {
                const safeCursor = getParticipantHistoryCursor(postBatchThread, designatedReporter, effectiveCwd);
                const deltaTurns = postBatchThread.turns.slice(safeCursor);
                const effectiveTurns =
                  deltaTurns.length > 0 ? deltaTurns : postBatchThread.turns.slice(-parallelTargets.length);
                const { existingSessionId, compactedSummary, compactedNotice, compactionOverhead } =
                  await this.prepareParticipantSession(
                    postBatchThread,
                    designatedReporter,
                    effectiveTurns,
                    effectiveCwd,
                    permissionMode,
                    controller.signal,
                  );
                if (controller.signal.aborted || this.hasLiveSurvivingPgid(thread.id, effectiveCwd)) {
                  throw new Error("并行结果汇总前的上下文压缩进程尚未完全退出或已取消。");
                }
                const resumedTurns = existingSessionId
                  ? effectiveTurns.filter((t) => t.memberId !== designatedReporter.participantKey)
                  : effectiveTurns;
                const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
                const reporterResolvedRules = this.resolveRulesAndSkillsForRun(
                  effectiveCwd,
                  existingSessionId ? undefined : workspace.rules,
                  designatedReporter.agentId,
                  workspace.path,
                  promptText,
                  Boolean(existingSessionId),
                );
                const reporterProjectRules = !existingSessionId ? reporterResolvedRules.text : "";
                const reporterOnDemandRules = existingSessionId ? reporterResolvedRules.text : "";

                const peerHandles = parallelTargets
                  .filter((t) => t.participantKey !== designatedReporter.participantKey)
                  .map((t) => `@${t.handle}`)
                  .join("、");
                const reportPrompt = buildCollabPrompt({
                  target: designatedReporter,
                  peers,
                  isFirstSessionTurn: !existingSessionId,
                  deltaTurns: promptTurns,
                  triggeredByHandle: peerHandles.replace(/@/g, "") || undefined,
                  projectRules: reporterProjectRules,
                  onDemandSkillRules: reporterOnDemandRules,
                  compactedSummary,
                  extraRelayNote:
                    "并行参与的各模型均已执行完毕，请结合上方各模型的实际产出做核对与整合，直接向用户汇报最终完整结果（不要再 @ 其他模型）。",
                  includeVisualHint: shouldAutoPromptVisualHint(promptText, permissionMode),
                });

                const summaryTurn = await this.runSingleTurn({
                  threadId: thread.id,
                  cwd: effectiveCwd,
                  participant: designatedReporter,
                  permissionMode,
                  effectivePrompt: reportPrompt,
                  attachments: [],
                  existingSessionId,
                  compactedNotice,
                  compactedSummary,
                  compactionOverhead,
                  triggeredByHandle: parallelTargets
                    .filter((t) => t.participantKey !== designatedReporter.participantKey)
                    .map((t) => t.handle)
                    .join(" / "),
                  autoRelayStep: 1,
                  activatedSkills: reporterResolvedRules.activatedSkills,
                  signal: controller.signal,
                });
                if (summaryTurn) {
                  lastTurn = summaryTurn;
                }
              } finally {
                this.releaseThreadLease(thread.id, reporterLease, effectiveCwd);
              }
            }
          }
        } catch (error) {
          console.error("[AgentOrchestrator] parallel batch error:", error);
        } finally {
          for (const [wtPath, lease] of candidateLeaseByPath.entries()) {
            this.releaseThreadLease(thread.id, lease, wtPath);
          }
          if (candidateLeaseByPath.size === 0) {
            this.releaseThreadLease(thread.id, undefined, effectiveCwd);
          }
          if (this.activeControllers.get(thread.id) === controller) {
            this.activeControllers.delete(thread.id);
          }
          const updatedThread = this.store.getThread(thread.id);
          const finishTurn = lastTurn ?? updatedThread?.turns[updatedThread.turns.length - 1];
          if (finishTurn && updatedThread) {
            this.broadcast({
              type: "turn-finished",
              threadId: thread.id,
              turn: finishTurn,
              thread: updatedThread,
            });
            if (!controller.signal.aborted && lastTurn) {
              const kind = lastTurn.guardTriggered
                ? "confirm"
                : lastTurn.status === "error"
                  ? "error"
                  : "completed";
              this.notifyRunComplete({
                threadId: thread.id,
                workspaceName: workspace.name,
                title: updatedThread.title,
                kind,
                detail:
                  kind === "error"
                    ? "并行执行出现错误"
                    : kind === "confirm"
                      ? "并行执行已触发防异常消耗保护并暂停"
                      : designatedReporter
                        ? `并行执行并由 @${designatedReporter.handle} 完成最终汇报`
                        : `并行执行已完成（${parallelTargets.map((t) => `@${t.handle}`).join(" · ")}）`,
              });
            }
          }
        }
      })();

      return committed;
      } finally {
        if (!candidateLeasesTransferred) {
          for (const [wtPath, lease] of candidateLeaseByPath.entries()) {
            this.releaseThreadLease(thread.id, lease, wtPath);
          }
        }
      }
    }

    const initialParticipant = this.resolveEffectiveParticipant(
      mentionedInPrompt[0] ?? defaultParticipant,
      refreshedThread,
      defaultParticipant,
    );
    const needsExecutionLock = !this.canBypassWriteLock(permissionMode, [initialParticipant]);
    const hasDiscardedCandidates = discardedCandidatePaths.length > 0;
    const needsCommitLock = needsExecutionLock || Boolean(rerun?.rollbackCode) || hasDiscardedCandidates;
    const seqMeta: WorktreeLeaseMetadata = {
      kind: needsExecutionLock ? "agent-run" : "rollback",
      label: needsExecutionLock ? "AI 写入执行" : "回滚并重发",
      threadId: thread.id,
      threadTitle: original.title,
      memberHandle: initialParticipant.handle,
    };
    let seqWriteLease: WorktreeWriteLease | undefined;
    if (needsCommitLock) {
      const seqGate = await this.acquireOrQueueWriteLock({
        threadId: thread.id,
        paths: hasDiscardedCandidates
          ? [effectiveCwd, ...discardedCandidatePaths]
          : [effectiveCwd],
        meta: seqMeta,
        onBusy: input.onBusy,
        retryDispatch: () => this.dispatchMessage({ ...input, onBusy: "wait" }, rerun),
      });
      if (!seqGate.ok) return seqGate.result;
      seqWriteLease = seqGate.lease;
    }

    let seqLeaseTransferred = false;
    try {
      const now = new Date().toISOString();
      const userTurn: Turn = {
        id: `turn_${randomUUID().slice(0, 10)}`,
        role: "user",
        content: promptText,
        ...(attachments.length > 0 ? { attachments } : {}),
        status: "completed",
        startedAt: now,
        finishedAt: now,
      };
      const committed = await commitUserMessage(userTurn, settings);
      if (!committed.ok) {
        return committed;
      }
      const shrunk = await this.shrinkCommitLeaseToMain(
        seqWriteLease,
        effectiveCwd,
        hasDiscardedCandidates,
        needsExecutionLock,
        seqMeta,
      );
      if (!shrunk.ok) {
        seqWriteLease = undefined;
        return { ok: false, error: shrunk.error };
      }
      seqWriteLease = shrunk.lease;

      const priorKeys = new Set<string>(
        refreshedThread.turns
          .filter((t) => t.role === "assistant" && t.memberId)
          .map((t) => t.memberId as string),
      );
      const involvedKeys = new Set<string>([
        ...priorKeys,
        initialParticipant.participantKey,
        ...mentionedInPrompt.map((m) => m.participantKey),
      ]);
      const isCollaborative = involvedKeys.size > 1 || mentionedInPrompt.length > 0;

      this.executeRelayLoop({
        threadId: thread.id,
        cwd: effectiveCwd,
        workspaceName: workspace.name,
        workspaceRules: workspace.rules,
        catalog,
        peers,
        defaultParticipant,
        initialParticipant,
        rawPrompt: promptText,
        attachments,
        permissionMode,
        isCollaborative,
        writeLease: seqWriteLease,
      });
      seqLeaseTransferred = true;

      return committed;
    } finally {
      if (!seqLeaseTransferred) {
        seqWriteLease?.release();
      }
    }
  }

  async confirmPendingRelay(input: {
    threadId: string;
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
    overridePermissionMode?: PermissionMode;
    onBusy?: WorktreeBusyPolicy;
  }): Promise<MessageDispatchResult> {
    if (this.compactingThreads.has(input.threadId)) {
      return { ok: false, error: "当前会话正在压缩上下文，请稍候。" };
    }
    if (this.activeControllers.has(input.threadId) || this.pendingMutatingThreads.has(input.threadId)) {
      return { ok: false, error: "当前会话正在执行中，请稍候。" };
    }
    this.pendingMutatingThreads.add(input.threadId);
    let relayWriteLease: WorktreeWriteLease | undefined;
    let relayLeaseTransferred = false;
    try {
    const thread = this.store.getThread(input.threadId);
    if (!thread?.pendingRelay) {
      return { ok: false, error: "当前没有待确认的交接任务。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    if (!workspace) {
      return { ok: false, error: "关联的工作区不存在。" };
    }
    const resolvedCwd = resolveThreadExecutionCwd(thread, workspace.path);
    if (!resolvedCwd.ok) {
      return { ok: false, error: resolvedCwd.error };
    }
    const effectiveCwd = resolvedCwd.cwd;

    if (
      input.overridePermissionMode !== undefined &&
      !isValidPermissionMode(input.overridePermissionMode)
    ) {
      return { ok: false, error: "无效的权限模式，请重新选择后再放行。" };
    }

    const pending = thread.pendingRelay;
    const catalog = buildMentionCatalog(this.detections);
    const trimmedOverrideKey = input.overrideParticipantKey?.trim() || undefined;
    const targetKey = trimmedOverrideKey || pending.toParticipantKey;
    const isOverriddenParticipant =
      Boolean(trimmedOverrideKey) && trimmedOverrideKey !== pending.toParticipantKey;
    const matched = catalog.find((item) => item.participantKey === targetKey);

    const parsedOverrideAgentId = trimmedOverrideKey
      ? (trimmedOverrideKey.split("::", 1)[0] as AgentId)
      : undefined;
    const candidateAgentId: AgentId | undefined =
      matched?.agentId ??
      (isOverriddenParticipant
        ? AGENT_ORDER.includes(parsedOverrideAgentId as AgentId)
          ? parsedOverrideAgentId
          : undefined
        : pending.toAgentId);
    const targetDisplayLabel = matched
      ? `@${matched.handle}`
      : isOverriddenParticipant
        ? targetKey
        : `@${pending.toHandle}`;

    if (candidateAgentId && this.store.getAgentConfig(candidateAgentId).enabled === false) {
      return {
        ok: false,
        error: `${targetDisplayLabel} 所属智能体已在设置中停用，请在交接卡片中切换为其他已就绪模型或前往设置重新启用。`,
      };
    }

    if (!matched || !matched.ready) {
      return {
        ok: false,
        error: `${targetDisplayLabel} 当前未就绪或不可用，请在交接卡片中切换为其他已就绪模型，或检查 CLI 安装后重新检测。`,
      };
    }

    const baseParticipant: MentionableModel = matched;

    const rawEffort =
      input.overrideEffort ??
      (isOverriddenParticipant
        ? baseParticipant.reasoningEffort
        : (pending.toEffort ?? baseParticipant.reasoningEffort));
    const chosenEffort =
      rawEffort &&
      rawEffort in REASONING_EFFORT_LABELS &&
      (baseParticipant.supportedEfforts.length === 0 ||
        baseParticipant.supportedEfforts.includes(rawEffort))
        ? rawEffort
        : baseParticipant.reasoningEffort;

    const nextPermissionMode: PermissionMode =
      input.overridePermissionMode ??
      (isValidPermissionMode(pending.suggestedPermissionMode)
        ? pending.suggestedPermissionMode
        : thread.permissionMode);

    // Preflight target adapter executability BEFORE clearing pendingRelay so broken binaryPath /
    // invalid config fails closed while keeping the confirmation card intact.
    const targetAdapter = this.adapters[baseParticipant.agentId];
    if (!targetAdapter) {
      return {
        ok: false,
        error: `${targetDisplayLabel} 对应的适配器不可用，交接卡已保留。`,
      };
    }
    const targetConfig = this.store.getAgentConfig(baseParticipant.agentId);
    let preflightSpec: AgentSpawnSpec | null = null;
    try {
      preflightSpec = await targetAdapter.buildSpawnSpec({
        cwd: effectiveCwd,
        prompt: "confirm-relay-preflight",
        attachments: [],
        permissionMode: nextPermissionMode,
        model: baseParticipant.model,
        reasoningEffort: chosenEffort,
        sessionId: undefined,
        config: targetConfig,
      });
    } catch (error) {
      return {
        ok: false,
        error: `${targetDisplayLabel} 当前配置无法启动（${error instanceof Error ? error.message : String(error)}），交接卡已保留。请检查 CLI 安装路径或切换其他就绪模型。`,
      };
    } finally {
      if (preflightSpec) {
        cleanupSpawnSpecFiles(preflightSpec);
      }
    }

    const effectiveParticipantForGate: MentionableModel = {
      ...baseParticipant,
      reasoningEffort: chosenEffort,
      explicitEffort: Boolean(chosenEffort),
    };
    if (!this.canBypassWriteLock(nextPermissionMode, [effectiveParticipantForGate])) {
      const relayGate = await this.acquireOrQueueWriteLock({
        threadId: thread.id,
        paths: [effectiveCwd],
        meta: {
          kind: "agent-run",
          label: "执行确认交接",
          threadId: thread.id,
          threadTitle: thread.title,
          memberHandle: baseParticipant.handle,
        },
        onBusy: input.onBusy,
        retryDispatch: () => this.confirmPendingRelay({ ...input, onBusy: "wait" }),
      });
      if (!relayGate.ok) {
        return relayGate.result;
      }
      relayWriteLease = relayGate.lease;
    }

    const prevMemberEffort = thread.memberEfforts?.[baseParticipant.participantKey];
    const prevPermissionMode = thread.permissionMode;
    let effortUpdated = false;
    let permissionUpdated = false;
    let cleared: Thread | undefined;
    try {
      // Persist effort and permissionMode first, and clear pendingRelay LAST so any storage error
      // before clearing preserves the relay card. On failure, roll back any prior mutation.
      if (chosenEffort && chosenEffort !== prevMemberEffort) {
        this.store.setMemberEffort(thread.id, baseParticipant.participantKey, chosenEffort);
        effortUpdated = true;
      }
      if (nextPermissionMode !== prevPermissionMode) {
        this.store.updateThreadSettings(thread.id, { permissionMode: nextPermissionMode });
        permissionUpdated = true;
      }
      cleared = this.store.setPendingRelay(thread.id, null);
    } catch (error) {
      if (permissionUpdated) {
        try {
          this.store.updateThreadSettings(thread.id, { permissionMode: prevPermissionMode });
        } catch {
          // ignore secondary rollback failure
        }
      }
      if (effortUpdated && prevMemberEffort) {
        try {
          this.store.setMemberEffort(thread.id, baseParticipant.participantKey, prevMemberEffort);
        } catch {
          // ignore secondary rollback failure
        }
      }
      try {
        const afterErr = this.store.getThread(thread.id);
        if (afterErr && !afterErr.pendingRelay) {
          this.store.setPendingRelay(thread.id, pending);
        }
      } catch {
        // ignore secondary rollback failure
      }
      const restored = this.store.getThread(thread.id);
      if (restored) {
        this.broadcast({ type: "thread-updated", thread: restored });
      }
      return {
        ok: false,
        error: `保存交接状态失败（${error instanceof Error ? error.message : String(error)}），原交接卡已保留，请重试。`,
      };
    }

    const updatedAfterConfirm = this.store.getThread(thread.id) ?? cleared;
    if (updatedAfterConfirm) {
      this.broadcast({ type: "thread-updated", thread: updatedAfterConfirm });
    }

    const effectiveParticipant: MentionableModel = {
      ...baseParticipant,
      reasoningEffort: chosenEffort,
      explicitEffort: Boolean(chosenEffort),
    };

    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      thread.agentId,
      thread.model,
      thread.reasoningEffort,
    );
    const peers = this.buildPeers(catalog, updatedAfterConfirm ?? thread, [effectiveParticipant]);

    this.executeRelayLoop({
      threadId: thread.id,
      cwd: effectiveCwd,
      workspaceName: workspace.name,
      workspaceRules: workspace.rules,
      catalog,
      peers,
      defaultParticipant,
      initialParticipant: effectiveParticipant,
      initialTriggeredByHandle: pending.fromHandle,
      initialExtraRelayNote: input.extraNote?.trim() || undefined,
      initialHop: 1,
      attachments: [],
      permissionMode: nextPermissionMode,
      isCollaborative: true,
      writeLease: relayWriteLease,
    });
    relayLeaseTransferred = true;

    return { ok: true };
    } finally {
      if (!relayLeaseTransferred) {
        relayWriteLease?.release();
      }
      this.pendingMutatingThreads.delete(input.threadId);
    }
  }

  /**
   * Manual / `/compact` Harness Compaction:
   * Invokes the active model on its warm native session in read-only mode to distill a
   * high-fidelity structured engineering summary, saves it on the thread, and resets the session
   * so the next turn starts cleanly with full architectural & code continuity.
   */
  async compactThreadParticipant(
    threadId: string,
    agentId: AgentId,
    memberId?: string,
    focusNote?: string,
  ): Promise<CompactThreadSessionResult> {
    if (this.compactingThreads.has(threadId)) {
      return { ok: false, compacted: false, error: "当前会话正在压缩上下文，请稍候。" };
    }
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      return {
        ok: false,
        compacted: false,
        error: "当前会话正在执行或整理状态，请等待完成或停止后再压缩上下文。",
      };
    }
    const thread = this.store.getThread(threadId);
    if (!thread) {
      return { ok: false, compacted: false, error: "会话不存在。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    let effectiveCwd: string | undefined;
    if (workspace?.path) {
      const resolvedCwd = resolveThreadExecutionCwd(thread, workspace.path);
      if (!resolvedCwd.ok) {
        return { ok: false, compacted: false, error: resolvedCwd.error };
      }
      effectiveCwd = resolvedCwd.cwd;
    } else if (thread.worktreePath || thread.worktreeBranch) {
      return {
        ok: false,
        compacted: false,
        error: "当前 Worktree 会话关联的工作区不存在，无法压缩上下文。",
      };
    }

    const catalog = buildMentionCatalog(this.detections);
    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      agentId,
      thread.agentId === agentId ? thread.model : "",
      thread.agentId === agentId ? thread.reasoningEffort : undefined,
    );
    const matchedParticipant =
      (memberId ? catalog.find((item) => item.participantKey === memberId) : undefined) ??
      defaultParticipant;
    const key = memberId ?? matchedParticipant.participantKey;
    const savedEffort = thread.memberEfforts?.[key];
    const participant: MentionableModel =
      savedEffort &&
      (matchedParticipant.supportedEfforts.length === 0 ||
        matchedParticipant.supportedEfforts.includes(savedEffort))
        ? { ...matchedParticipant, reasoningEffort: savedEffort }
        : matchedParticipant;
    const existingSessionId = getParticipantSessionId(
      thread,
      {
        ...participant,
        participantKey: key,
      },
      effectiveCwd,
    );

    const controller = new AbortController();
    this.activeControllers.set(threadId, controller);
    this.compactingThreads.add(threadId);
    try {
      let summary = "";
      const canUseModelSummary =
        Boolean(effectiveCwd && existingSessionId) &&
        this.store.getAgentConfig(participant.agentId).enabled !== false;
      if (canUseModelSummary && effectiveCwd && existingSessionId) {
        let compactLease: WorktreeWriteLease | undefined;
        if (!this.canBypassWriteLock(thread.permissionMode, [participant])) {
          const compactAcq = await this.writeGate.tryAcquireForPaths([effectiveCwd], {
            kind: "agent-run",
            label: "压缩上下文",
            threadId,
            threadTitle: thread.title,
            memberHandle: participant.handle,
          });
          if (!compactAcq.ok) {
            return { ok: false, compacted: false, error: compactAcq.error };
          }
          compactLease = compactAcq.lease;
          this.registerThreadLease(threadId, compactLease);
        }
        try {
          const res = await this.summarizeSessionViaModel({
            cwd: effectiveCwd,
            participant,
            permissionMode: thread.permissionMode,
            sessionId: existingSessionId,
            baselineSnapshot: thread.memberSessionUsageSnapshots?.[key],
            fallbackTurns: thread.turns,
            focusNote,
            signal: controller.signal,
            onSurvivingPgid: (pgid) => this.recordSurvivingPgid(threadId, effectiveCwd, pgid),
          });
          if (controller.signal.aborted) {
            return { ok: false, compacted: false, error: "上下文压缩已取消。" };
          }
          summary = res.summary;
        } finally {
          this.releaseThreadLease(threadId, compactLease, effectiveCwd);
        }
      } else {
        summary = buildCompactContextDigest(thread.turns, 10_000, focusNote);
      }

      if (controller.signal.aborted) {
        return { ok: false, compacted: false, error: "上下文压缩已取消。" };
      }
      if (!this.store.getThread(threadId)) {
        return { ok: false, compacted: false, error: "会话已被删除，未保存上下文压缩结果。" };
      }

      this.store.compactThreadSession(threadId, agentId, key, summary);
      const updated = this.store.getThread(threadId);
      if (updated) {
        this.broadcast({ type: "thread-updated", thread: updated });
      }
      return { ok: true, compacted: true };
    } finally {
      if (this.activeControllers.get(threadId) === controller) {
        this.activeControllers.delete(threadId);
        this.compactingThreads.delete(threadId);
      }
    }
  }

  cancelPendingRelay(threadId: string): Thread | undefined {
    const updated = this.store.setPendingRelay(threadId, null);
    if (updated) {
      this.broadcast({ type: "thread-updated", thread: updated });
    }
    return updated;
  }

  private resolveGroupRoster(thread: Thread, catalog: MentionableModel[]): ResolvedGroupMember[] {
    const members = thread.members ?? [];
    const resolved: ResolvedGroupMember[] = [];
    const seen = new Set<string>();

    for (const member of members) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);

      const matched =
        catalog.find((item) => item.participantKey === member.id) ??
        catalog.find(
          (item) => item.agentId === member.agentId && item.model === member.model,
        );
      const savedEffort = thread.memberEfforts?.[member.id] ?? member.reasoningEffort;

      if (matched) {
        const eff =
          savedEffort && matched.supportedEfforts.includes(savedEffort)
            ? savedEffort
            : matched.reasoningEffort;
        resolved.push({
          participant: {
            ...matched,
            handle: member.handle.trim() || matched.handle,
            reasoningEffort: eff,
          },
          role: member.role.trim() || undefined,
        });
      } else {
        const det = this.detections[member.agentId];
        resolved.push({
          participant: {
            participantKey: member.id,
            handle: member.handle.trim() || member.model || member.agentId,
            aliases: [],
            agentId: member.agentId,
            model: member.model,
            modelName: member.model || member.agentId,
            reasoningEffort: savedEffort,
            supportedEfforts: [],
            ready: det?.status === "ready",
          },
          role: member.role.trim() || undefined,
        });
      }
    }

    return resolved;
  }

  private recordRelayReadOnlyUnavailable(
    threadId: string,
    participant: MentionableModel,
    triggeredByHandle: string,
    autoRelayStep: number,
  ): Turn {
    const now = new Date().toISOString();
    const skippedTurn = this.store.appendTurn(threadId, {
      id: `turn_${randomUUID().slice(0, 10)}`,
      role: "assistant",
      agentId: participant.agentId,
      memberId: participant.participantKey,
      memberHandle: participant.handle,
      model: participant.model || undefined,
      permissionMode: "plan",
      triggeredByHandle,
      autoRelayStep,
      status: "error",
      content: "",
      error:
        "该成员的 CLI 没有可靠的只读模式，本轮未在只读/计划模式下运行。请改用支持只读的成员，或切换编辑模式/独立 Worktree 运行。",
      startedAt: now,
      finishedAt: now,
    });
    this.broadcast({ type: "turn-started", threadId, turn: skippedTurn });
    return skippedTurn;
  }

  private recordGroupReadOnlyUnavailable(
    threadId: string,
    { participant, role }: ResolvedGroupMember,
    parallelGroupId?: string,
  ): Turn {
    const now = new Date().toISOString();
    const skippedTurn = this.store.appendTurn(threadId, {
      id: `turn_${randomUUID().slice(0, 10)}`,
      role: "assistant",
      agentId: participant.agentId,
      memberId: participant.participantKey,
      memberHandle: participant.handle,
      memberRole: role,
      model: participant.model || undefined,
      permissionMode: "plan",
      parallelGroupId,
      status: "error",
      content: "",
      error: "该成员的 CLI 没有可靠的只读模式，本轮未在共享目录运行。请改用支持只读的成员，或另在独立 Worktree 运行。",
      startedAt: now,
      finishedAt: now,
    });
    this.broadcast({ type: "turn-started", threadId, turn: skippedTurn });
    return skippedTurn;
  }

  private async runGroupParallelBatch(params: {
    threadId: string;
    cwd: string;
    targets: ResolvedGroupMember[];
    roster: ResolvedGroupMember[];
    groupTitle: string;
    groupMode: GroupChatMode;
    groupTopic?: string;
    permissionMode: PermissionMode;
    attachments: ImageAttachment[];
    workspaceRules?: string;
    triggeredByHandle?: string;
    floorNote?: string;
    includeVisualHint?: boolean;
    signal: AbortSignal;
  }): Promise<Turn[]> {
    const {
      threadId,
      cwd,
      targets,
      roster,
      groupTitle,
      groupMode,
      groupTopic,
      attachments,
      workspaceRules,
      triggeredByHandle,
      floorNote,
      includeVisualHint,
      signal,
    } = params;
    const latestThread = this.store.getThread(threadId);
    if (!latestThread || targets.length === 0) return [];

    const parallelGroupId = `pg_${randomUUID().slice(0, 8)}`;
    // Concurrent group-chat waves always run read-only (`plan`) so multiple AIs cannot clobber the same cwd
    const effectivePermissionMode: PermissionMode = "plan";
    const blockedParticipants = new Set(
      this.findUnsafeSharedReadOnlyTargets(targets.map((t) => t.participant))
        .map((participant) => participant.participantKey),
    );
    const parallelParticipants = targets.map((t) => t.participant)
      .filter((participant) => !blockedParticipants.has(participant.participantKey));
    const { beforeTree, origin } = parallelParticipants.length
      ? await this.captureTurnCheckpoint(cwd)
      : { beforeTree: null, origin: undefined };
    const latestUserPrompt = getLatestUserPrompt(latestThread.turns);
    const effectiveVisualHint =
      includeVisualHint ??
      (!isCasualGroupMessage(latestUserPrompt) &&
        shouldAutoPromptVisualHint(
          [latestUserPrompt, groupTopic ?? ""].filter(Boolean).join("\n"),
          effectivePermissionMode,
        ));

    const runSingleGroupTarget = async (member: ResolvedGroupMember) => {
      if (signal.aborted) return;
      const { participant, role } = member;
      if (blockedParticipants.has(participant.participantKey)) {
        return this.recordGroupReadOnlyUnavailable(threadId, member, parallelGroupId);
      }
      const safeCursor = getParticipantHistoryCursor(latestThread, participant, cwd);
      const deltaTurns = latestThread.turns.slice(safeCursor);
      const effectiveTurns = deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

      const { existingSessionId, compactedSummary, compactedNotice, compactionOverhead } =
        await this.prepareParticipantSession(
          latestThread,
          participant,
          effectiveTurns,
          cwd,
          effectivePermissionMode,
          signal,
        );
      const resumedTurns = existingSessionId
        ? effectiveTurns.filter((t) => t.memberId !== participant.participantKey)
        : effectiveTurns;
      const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
      const groupWorkspaceRoot = this.resolveWorkspaceRootForThread(latestThread, cwd);
      const groupResolvedRules = this.resolveRulesAndSkillsForRun(
        cwd,
        existingSessionId ? undefined : workspaceRules,
        participant.agentId,
        groupWorkspaceRoot,
        latestUserPrompt,
        Boolean(existingSessionId),
      );
      const projectRules = !existingSessionId ? groupResolvedRules.text : "";
      const onDemandSkillRules = existingSessionId ? groupResolvedRules.text : "";

      const effectivePrompt = buildGroupChatPrompt({
        groupTitle,
        groupMode,
        groupTopic,
        target: participant,
        targetRole: role,
        roster,
        isFirstSessionTurn: !existingSessionId,
        deltaTurns: promptTurns,
        triggeredByHandle,
        projectRules,
        onDemandSkillRules,
        compactedSummary,
        floorNote,
        parallelPeers: parallelParticipants,
        permissionMode: effectivePermissionMode,
        includeVisualHint: effectiveVisualHint,
      });

      return this.runSingleTurn({
        threadId,
        cwd,
        participant,
        memberRole: role,
        permissionMode: effectivePermissionMode,
        effectivePrompt,
        attachments,
        existingSessionId,
        compactedNotice,
        compactedSummary,
        compactionOverhead,
        triggeredByHandle,
        parallelGroupId,
        skipCheckpoint: true,
        activatedSkills: groupResolvedRules.activatedSkills,
        signal,
      });
    };

    const results = await Promise.all(targets.map(runSingleGroupTarget));
    const finishedTurns = results.filter((t): t is Turn => Boolean(t));
    const lastTurn = finishedTurns[finishedTurns.length - 1];
    if (beforeTree && this.gitService && lastTurn) {
      const afterTree = await this.gitService.captureCheckpointTree(cwd);
      if (afterTree && afterTree !== beforeTree) {
        const stats = await this.gitService.computeCheckpointStats(cwd, beforeTree, afterTree);
        if (stats.changedFiles > 0) {
          const patched = this.store.updateTurn(
            threadId,
            lastTurn.id,
            (turn) => {
              turn.checkpoint = {
                beforeTree,
                afterTree,
                origin,
                changedFiles: stats.changedFiles,
                insertions: stats.insertions,
                deletions: stats.deletions,
                changedPaths: stats.changedPaths,
              };
            },
            true,
          );
          if (patched) {
            finishedTurns[finishedTurns.length - 1] = patched;
            this.broadcast({ type: "turn-updated", threadId, turn: patched });
          }
        }
      }
    }
    return finishedTurns;
  }

  private async sendGroupMessage(params: {
    thread: Thread;
    workspaceName: string;
    workspacePath: string;
    workspaceRules?: string;
    promptText: string;
    attachments: ImageAttachment[];
    permissionMode: PermissionMode;
    dispatchMode?: DispatchMode;
    onBusy?: WorktreeBusyPolicy;
    requiresRollbackLock?: boolean;
    discardedCandidatePaths?: readonly string[];
    retryDispatch: () => Promise<MessageDispatchResult>;
    commitUserMessage: CommitUserMessage;
  }): Promise<MessageDispatchResult> {
    const {
      thread,
      workspaceName,
      workspacePath,
      workspaceRules,
      promptText,
      attachments,
      permissionMode,
      dispatchMode,
      onBusy,
      requiresRollbackLock,
      discardedCandidatePaths = [],
      retryDispatch,
      commitUserMessage,
    } = params;

    const resolvedCwd = resolveThreadExecutionCwd(thread, workspacePath);
    if (!resolvedCwd.ok) {
      return { ok: false, error: resolvedCwd.error };
    }
    const effectiveCwd = resolvedCwd.cwd;

    const catalog = buildMentionCatalog(this.detections);
    const fullRoster = this.resolveGroupRoster(thread, catalog);
    const readyRoster = fullRoster.filter((item) => item.participant.ready);
    if (readyRoster.length === 0) {
      return {
        ok: false,
        error: "当前群聊没有已就绪的 AI 成员，请点击顶部「管理群聊」添加已就绪的模型。",
      };
    }

    const needsGroupExecLock = !this.canBypassWriteLock(
      permissionMode,
      readyRoster.map((item) => item.participant),
    );
    const hasDiscardedCandidates = discardedCandidatePaths.length > 0;
    const groupMeta: WorktreeLeaseMetadata = {
      kind: needsGroupExecLock ? "agent-run" : "rollback",
      label: needsGroupExecLock ? "群聊写入执行" : "群聊回滚重发",
      threadId: thread.id,
      threadTitle: thread.title,
    };
    let groupWriteLease: WorktreeWriteLease | undefined;
    if (needsGroupExecLock || requiresRollbackLock || hasDiscardedCandidates) {
      const groupGate = await this.acquireOrQueueWriteLock({
        threadId: thread.id,
        paths: hasDiscardedCandidates
          ? [effectiveCwd, ...discardedCandidatePaths]
          : [effectiveCwd],
        meta: groupMeta,
        onBusy,
        retryDispatch,
      });
      if (!groupGate.ok) return groupGate.result;
      groupWriteLease = groupGate.lease;
    }

    let groupLeaseTransferred = false;
    try {
      const now = new Date().toISOString();
      const userTurn: Turn = {
        id: `turn_${randomUUID().slice(0, 10)}`,
        role: "user",
        content: promptText,
        ...(attachments.length > 0 ? { attachments } : {}),
        status: "completed",
        startedAt: now,
        finishedAt: now,
      };
      const committed = await commitUserMessage(userTurn, { permissionMode });
      if (!committed.ok) {
        return committed;
      }
      const shrunk = await this.shrinkCommitLeaseToMain(
        groupWriteLease,
        effectiveCwd,
        hasDiscardedCandidates,
        needsGroupExecLock,
        groupMeta,
      );
      if (!shrunk.ok) {
        groupWriteLease = undefined;
        return { ok: false, error: shrunk.error };
      }
      groupWriteLease = shrunk.lease;

      this.executeGroupChatLoop({
        threadId: thread.id,
        cwd: effectiveCwd,
        workspaceName,
        workspaceRules,
        initialPrompt: promptText,
        initialAttachments: attachments,
        initialPermissionMode: permissionMode,
        initialDispatchMode: dispatchMode,
        writeLease: groupWriteLease,
      });
      groupLeaseTransferred = true;

      return committed;
    } finally {
      if (!groupLeaseTransferred) {
        groupWriteLease?.release();
      }
    }
  }

  async continueGroupChat(
    threadId: string,
    extraRounds?: number,
    options?: { onBusy?: WorktreeBusyPolicy },
  ): Promise<MessageDispatchResult> {
    if (this.compactingThreads.has(threadId)) {
      return { ok: false, error: "当前会话正在压缩上下文，请稍候再继续群聊。" };
    }
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      return { ok: false, error: "群聊正在对话中。" };
    }
    this.pendingMutatingThreads.add(threadId);
    let continueWriteLease: WorktreeWriteLease | undefined;
    let leaseTransferred = false;
    try {
      const thread = this.store.getThread(threadId);
      if (!thread || thread.mode !== "group") {
        return { ok: false, error: "当前会话不是群聊。" };
      }
      const workspace = this.store.getWorkspace(thread.workspaceId);
      if (!workspace) {
        return { ok: false, error: "关联的工作区不存在。" };
      }
      const catalog = buildMentionCatalog(this.detections);
      const readyRoster = this.resolveGroupRoster(thread, catalog).filter((m) => m.participant.ready);
      if (readyRoster.length === 0) {
        return { ok: false, error: "当前群聊没有已就绪的 AI 成员。" };
      }

      // Prefer an explicitly addressed peer from the last assistant turn; otherwise pick the next member in roster order
      const lastAssistant = [...thread.turns].reverse().find((t) => t.role === "assistant");
      const addressedFromLast =
        lastAssistant?.memberId && lastAssistant.content.trim()
          ? extractGroupNextSpeakers(
              lastAssistant.content,
              readyRoster.map((m) => m.participant),
              lastAssistant.memberId,
            )[0]
          : undefined;
      const lastIdx = lastAssistant?.memberId
        ? readyRoster.findIndex((m) => m.participant.participantKey === lastAssistant.memberId)
        : -1;
      const nextStart =
        (addressedFromLast
          ? readyRoster.find(
              (m) => m.participant.participantKey === addressedFromLast.participantKey,
            )
          : undefined) ?? readyRoster[(lastIdx + 1) % readyRoster.length];

      const resolvedCwd = resolveThreadExecutionCwd(thread, workspace.path);
      if (!resolvedCwd.ok) {
        return { ok: false, error: resolvedCwd.error };
      }
      const effectiveCwd = resolvedCwd.cwd;
      if (
        !this.canBypassWriteLock(
          thread.permissionMode,
          readyRoster.map((item) => item.participant),
        )
      ) {
        const contGate = await this.acquireOrQueueWriteLock({
          threadId: thread.id,
          paths: [effectiveCwd],
          meta: {
            kind: "agent-run",
            label: "继续群聊写入",
            threadId: thread.id,
            threadTitle: thread.title,
          },
          onBusy: options?.onBusy,
          retryDispatch: () => this.continueGroupChat(threadId, extraRounds, { onBusy: "wait" }),
        });
        if (!contGate.ok) return contGate.result;
        continueWriteLease = contGate.lease;
      }

      const latestThread = this.store.getThread(threadId);
      if (
        !latestThread ||
        latestThread.mode !== "group" ||
        this.activeControllers.has(threadId) ||
        this.compactingThreads.has(threadId)
      ) {
        return { ok: false, error: latestThread ? "群聊正在对话或压缩中。" : "会话已被删除。" };
      }

      this.executeGroupChatLoop({
        threadId: thread.id,
        cwd: effectiveCwd,
        workspaceName: workspace.name,
        workspaceRules: workspace.rules,
        initialPermissionMode: thread.permissionMode,
        continueFromMemberKey: nextStart.participant.participantKey,
        overrideMaxRounds:
          extraRounds !== undefined
            ? extraRounds
            : thread.groupMaxRounds === 0
              ? 0
              : Math.max(2, Math.min(readyRoster.length, thread.groupMaxRounds ?? 6)),
        writeLease: continueWriteLease,
      });
      leaseTransferred = true;

      return { ok: true };
    } finally {
      if (!leaseTransferred) {
        continueWriteLease?.release();
      }
      this.pendingMutatingThreads.delete(threadId);
    }
  }

  private executeGroupChatLoop(params: {
    threadId: string;
    cwd: string;
    workspaceName: string;
    workspaceRules?: string;
    initialPrompt?: string;
    initialAttachments?: ImageAttachment[];
    initialPermissionMode: PermissionMode;
    initialDispatchMode?: DispatchMode;
    continueFromMemberKey?: string;
    overrideMaxRounds?: number;
    writeLease?: WorktreeWriteLease;
  }): void {
    const {
      threadId,
      cwd,
      workspaceName,
      workspaceRules,
      initialPrompt,
      initialAttachments = [],
      initialPermissionMode,
      initialDispatchMode,
      continueFromMemberKey,
      overrideMaxRounds,
      writeLease: initialGroupLease,
    } = params;

    if (initialGroupLease) {
      this.registerThreadLease(threadId, initialGroupLease);
    }
    const controller = new AbortController();
    this.activeControllers.set(threadId, controller);
    this.activeGroupLoopThreads.add(threadId);

    const makeStepController = (): { stepController: AbortController; dispose: () => void } => {
      const stepController = new AbortController();
      const onParentAbort = () => stepController.abort();
      if (controller.signal.aborted) {
        stepController.abort();
      } else {
        controller.signal.addEventListener("abort", onParentAbort, { once: true });
      }
      this.activeStepControllers.set(threadId, stepController);
      return {
        stepController,
        dispose: () => {
          controller.signal.removeEventListener("abort", onParentAbort);
          if (this.activeStepControllers.get(threadId) === stepController) {
            this.activeStepControllers.delete(threadId);
          }
        },
      };
    };

    void (async () => {
      let lastFinishedTurn: Turn | undefined;
      const spokeHandles: string[] = [];

      let activePrompt: string | undefined = initialPrompt;
      let activeAttachments: ImageAttachment[] = initialAttachments;
      let activePermissionMode: PermissionMode = initialPermissionMode;
      let activeDispatchMode: DispatchMode | undefined = initialDispatchMode;
      let activeContinueKey: string | undefined = continueFromMemberKey;
      let activeMaxRoundsOverride: number | undefined = overrideMaxRounds;

      try {
        // Outer wave loop: each wave handles either the initial prompt/continue OR a live user interjection
        waveLoop: while (!controller.signal.aborted) {
          const waveThread = this.store.getThread(threadId);
          if (!waveThread) break;

          const catalog = buildMentionCatalog(this.detections);
          const fullRoster = this.resolveGroupRoster(waveThread, catalog);
          const readyRoster = fullRoster.filter((m) => m.participant.ready);
          if (readyRoster.length === 0) break;

          const readyParticipants = readyRoster.map((m) => m.participant);
          const rosterByKey = new Map<string, ResolvedGroupMember>(
            readyRoster.map((m) => [m.participant.participantKey, m]),
          );
          const groupMode: GroupChatMode = waveThread.groupMode ?? "free";
          const waveOverrideMaxRounds = activeMaxRoundsOverride;
          const rawWaveMaxRounds = waveOverrideMaxRounds ?? waveThread.groupMaxRounds ?? 6;
          const maxRounds =
            rawWaveMaxRounds <= 0 ? Number.POSITIVE_INFINITY : Math.min(50, Math.floor(rawWaveMaxRounds));
          activeMaxRoundsOverride = undefined;

          // Match user @mentions against group members first (including group-aware bare/family aliases
          // such as `@DeepSeek` -> `Devin/DeepSeek-V4.1-Flash`), then any ready catalog model
          const mentionedInRoster = activePrompt
            ? findMentionedModelsInOrder(activePrompt, readyParticipants, { groupAware: true })
            : [];
          const mentionedAnywhere =
            activePrompt && mentionedInRoster.length === 0
              ? findMentionedModelsInOrder(activePrompt, catalog).filter((item) => item.ready)
              : [];
          const mentioned = mentionedInRoster.length > 0 ? mentionedInRoster : mentionedAnywhere;

          for (const item of mentioned) {
            if (item.explicitEffort && item.reasoningEffort) {
              this.store.setMemberEffort(threadId, item.participantKey, item.reasoningEffort);
            }
          }

          const isBroadcastAll = Boolean(activePrompt && hasBroadcastAllMention(activePrompt));
          const isCasualWave = Boolean(
            !activeContinueKey &&
              activePrompt &&
              activeAttachments.length === 0 &&
              isCasualGroupMessage(activePrompt),
          );
          const hasExplicitUserTargets = mentioned.length > 0 && !isBroadcastAll;
          const isReadOnlyBroadcast =
            !activeContinueKey &&
            (isBroadcastAll || (groupMode === "broadcast" && !hasExplicitUserTargets));
          const allowPostParallelCrossTalk = Boolean(
            !activeContinueKey && !isCasualWave && groupMode === "free",
          );
          const postParallelReactedKeys = new Set<string>();
          const casualFloorNote =
            "用户只是简短打招呼或寒暄，请自然简短回应 1–2 句话即可；严禁调用工具、扫描本地仓库、分析项目结构、预设分工或在末尾强行 @用户 催促布置任务。";
          const crossTalkFloorNote =
            "群里其他成员刚才也发了各自观点（见上方最新群聊记录）。请像真实群聊一样直接用 @对方代号 点名互动：针对他们刚提到的具体观点回应、指出分歧、补充反例或向某位成员追问（简短自然 3–5 句即可，别重复你刚才说过的话）；如觉得已经聊透或需要用户拍板则在末尾 @用户。";

          // Unified group-chat turn loop supporting both concurrent batches (`currentBatch.length > 1`)
          // and sequential conversational turns (`currentBatch.length === 1`).
          const spokenCounts = new Map<string, number>();
          const failedInWave = new Set<string>();
          let spokenInWave = 0;
          let pendingQueue: ResolvedGroupMember[] = [];
          let currentBatch: ResolvedGroupMember[] = [];
          let triggeredByHandle: string | undefined;
          let floorNote: string | undefined;
          let attachForFirstStep = activeAttachments;

          if (activeContinueKey) {
            currentBatch = [rosterByKey.get(activeContinueKey) ?? readyRoster[0]];
            floorNote =
              "用户点击了「继续讨论」，请承接上面的对话自然往下聊或补充新视角；如前面只是寒暄或暂无具体任务，简短自然回应即可，不要强行翻看代码库。";
            activeContinueKey = undefined;
          } else if (
            isBroadcastAll ||
            (groupMode === "broadcast" && mentioned.length === 0) ||
            (groupMode === "free" && mentioned.length === 0 && readyRoster.length > 1)
          ) {
            // Launch all ready group members concurrently for immediate parallel response
            currentBatch = readyRoster;
            if (isCasualWave) {
              floorNote = casualFloorNote;
            }
          } else if (mentioned.length >= 2 && activeDispatchMode !== "relay") {
            currentBatch = mentioned.map(
              (m) => rosterByKey.get(m.participantKey) ?? { participant: m, role: undefined },
            );
            if (isCasualWave) {
              floorNote = casualFloorNote;
            }
          } else if (mentioned.length > 0) {
            const resolvedMentioned = mentioned.map(
              (m) => rosterByKey.get(m.participantKey) ?? { participant: m, role: undefined },
            );
            currentBatch = [resolvedMentioned[0]];
            pendingQueue = resolvedMentioned.slice(1);
            if (isCasualWave) {
              floorNote = casualFloorNote;
            }
          } else {
            currentBatch = [readyRoster[0]];
            if (isCasualWave) {
              floorNote = casualFloorNote;
            }
          }

          while (currentBatch.length > 0 && !controller.signal.aborted) {
            const latestThread = this.store.getThread(threadId);
            if (!latestThread) break waveLoop;

            const latestCatalog = buildMentionCatalog(this.detections);
            const latestRoster = this.resolveGroupRoster(latestThread, latestCatalog).filter(
              (m) => m.participant.ready,
            );
            const latestReadyParticipants = latestRoster.map((m) => m.participant);
            const latestRosterByKey = new Map<string, ResolvedGroupMember>(
              latestRoster.map((m) => [m.participant.participantKey, m]),
            );
            const liveGroupMode: GroupChatMode = latestThread.groupMode ?? groupMode;
            const rawLiveMaxRounds = waveOverrideMaxRounds ?? latestThread.groupMaxRounds;
            const liveMaxRounds =
              rawLiveMaxRounds === undefined
                ? maxRounds
                : rawLiveMaxRounds <= 0
                  ? Number.POSITIVE_INFINITY
                  : Math.min(50, Math.floor(rawLiveMaxRounds));

            // Refresh effort/role in case user updated member settings mid-chat,
            // while preserving per-turn explicit `@peer:effort` overrides.
            const freshBatch = currentBatch.map((m) => {
              const fresh = latestRosterByKey.get(m.participant.participantKey);
              if (!fresh) return m;
              if (m.participant.explicitEffort && m.participant.reasoningEffort) {
                return {
                  ...fresh,
                  participant: {
                    ...fresh.participant,
                    reasoningEffort: m.participant.reasoningEffort,
                    explicitEffort: true,
                  },
                };
              }
              return fresh;
            });
            const stepAttachments = attachForFirstStep;
            attachForFirstStep = [];

            for (const member of freshBatch) {
              spokeHandles.push(`@${member.participant.handle}`);
            }

            const groupVisualPrompt = activePrompt ?? getLatestUserPrompt(latestThread.turns);
            const includeGroupVisualHint =
              !isCasualWave &&
              shouldAutoPromptVisualHint(
                [groupVisualPrompt, latestThread.groupTopic ?? ""].filter(Boolean).join("\n"),
                activePermissionMode,
              );

            const { stepController, dispose } = makeStepController();
            let finishedTurns: Turn[] = [];
            try {
              if (freshBatch.length > 1 || isReadOnlyBroadcast) {
                finishedTurns = await this.runGroupParallelBatch({
                  threadId,
                  cwd,
                  targets: freshBatch,
                  roster: latestRoster.length > 0 ? latestRoster : readyRoster,
                  groupTitle: latestThread.title,
                  groupMode: liveGroupMode,
                  groupTopic: latestThread.groupTopic,
                  permissionMode: activePermissionMode,
                  attachments: stepAttachments,
                  workspaceRules,
                  triggeredByHandle,
                  floorNote,
                  includeVisualHint: includeGroupVisualHint,
                  signal: stepController.signal,
                });
              } else if (
                activePermissionMode === "plan" &&
                this.getAdapterReadOnlyEnforcement(freshBatch[0].participant.agentId) === "none"
              ) {
                finishedTurns = [this.recordGroupReadOnlyUnavailable(threadId, freshBatch[0])];
              } else {
                const freshCurrent = freshBatch[0];
                const participant = freshCurrent.participant;
                const safeCursor = getParticipantHistoryCursor(latestThread, participant, cwd);
                const deltaTurns = latestThread.turns.slice(safeCursor);
                const effectiveTurns =
                  deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

                const { existingSessionId, compactedSummary, compactedNotice, compactionOverhead } =
                  await this.prepareParticipantSession(
                    latestThread,
                    participant,
                    effectiveTurns,
                    cwd,
                    activePermissionMode,
                    stepController.signal,
                  );
                if (controller.signal.aborted || this.hasLiveSurvivingPgid(threadId, cwd)) {
                  break waveLoop;
                }
                const resumedTurns = existingSessionId
                  ? effectiveTurns.filter((t) => t.memberId !== participant.participantKey)
                  : effectiveTurns;
                const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
                const seqWorkspaceRoot = this.resolveWorkspaceRootForThread(latestThread, cwd);
                const seqResolvedRules = this.resolveRulesAndSkillsForRun(
                  cwd,
                  existingSessionId ? undefined : workspaceRules,
                  participant.agentId,
                  seqWorkspaceRoot,
                  groupVisualPrompt,
                  Boolean(existingSessionId),
                );
                const projectRules = !existingSessionId ? seqResolvedRules.text : "";
                const onDemandSkillRules = existingSessionId ? seqResolvedRules.text : "";

                const effectivePrompt = buildGroupChatPrompt({
                  groupTitle: latestThread.title,
                  groupMode: liveGroupMode,
                  groupTopic: latestThread.groupTopic,
                  target: participant,
                  targetRole: freshCurrent.role,
                  roster: latestRoster.length > 0 ? latestRoster : readyRoster,
                  isFirstSessionTurn: !existingSessionId,
                  deltaTurns: promptTurns,
                  triggeredByHandle,
                  projectRules,
                  onDemandSkillRules,
                  compactedSummary,
                  floorNote,
                  includeVisualHint: includeGroupVisualHint,
                });

                const finished = await this.runSingleTurn({
                  threadId,
                  cwd,
                  participant,
                  memberRole: freshCurrent.role,
                  permissionMode: activePermissionMode,
                  effectivePrompt,
                  attachments: stepAttachments,
                  existingSessionId,
                  compactedNotice,
                  compactedSummary,
                  compactionOverhead,
                  triggeredByHandle,
                  autoRelayStep: spokenInWave > 0 ? spokenInWave : undefined,
                  activatedSkills: seqResolvedRules.activatedSkills,
                  signal: stepController.signal,
                });
                if (finished) finishedTurns = [finished];
              }
            } finally {
              dispose();
            }

            floorNote = undefined;
            if (finishedTurns.length > 0) {
              lastFinishedTurn = finishedTurns[finishedTurns.length - 1];
            }
            if (controller.signal.aborted || this.hasLiveSurvivingPgid(threadId, cwd)) break waveLoop;

            // Priority 1: Live user interjection (either queued or interrupted current speaker/batch)
            const queuedSteer = this.pendingGroupSteers.get(threadId);
            if (queuedSteer) {
              this.pendingGroupSteers.delete(threadId);
              activePrompt = queuedSteer.prompt;
              activeAttachments = queuedSteer.attachments;
              activePermissionMode = queuedSteer.permissionMode;
              activeDispatchMode = queuedSteer.dispatchMode;
              activeContinueKey = undefined;
              continue waveLoop;
            }

            for (const turn of finishedTurns) {
              if (turn.status === "error" && turn.memberId) {
                failedInWave.add(turn.memberId);
              }
            }

            const completedTurns = finishedTurns.filter((t) => t.status === "completed");
            if (completedTurns.length === 0) {
              break waveLoop;
            }

            for (const turn of completedTurns) {
              spokenInWave += 1;
              if (turn.memberId) {
                spokenCounts.set(turn.memberId, (spokenCounts.get(turn.memberId) ?? 0) + 1);
              }
            }

            const remainingBudget = liveMaxRounds - spokenInWave;
            if (remainingBudget <= 0) {
              break waveLoop;
            }

            // Broadcast mode always pauses cleanly after one parallel wave
            if (liveGroupMode === "broadcast") {
              break waveLoop;
            }

            // Casual greeting wave that already ran all members in parallel finishes immediately
            if (isCasualWave && freshBatch.length > 1) {
              break waveLoop;
            }

            // Priority 2: Remaining explicitly @mentioned members from a sequential user prompt
            if (pendingQueue.length > 0) {
              const nextExplicit = pendingQueue.shift()!;
              const lastCompleted = completedTurns[completedTurns.length - 1];
              triggeredByHandle = isCasualWave ? undefined : lastCompleted.memberHandle;
              floorNote = isCasualWave ? casualFloorNote : undefined;
              currentBatch = [nextExplicit];
              continue;
            }

            // Priority 3: Check explicit @peer addressing across completed turn(s)
            // When 2+ distinct peers are addressed, execute them in parallel!
            if (!isCasualWave) {
              const addressedPeers: ResolvedGroupMember[] = [];
              const seenAddressed = new Set<string>();
              let addressingHandle: string | undefined;

              for (const turn of completedTurns) {
                if (!turn.memberId || isGroupPauseCue(turn.content)) continue;
                const targets = extractGroupNextSpeakers(
                  turn.content,
                  latestReadyParticipants,
                  turn.memberId,
                );
                for (const target of targets) {
                  if (target.participantKey === turn.memberId ||
                      failedInWave.has(target.participantKey) ||
                      seenAddressed.has(target.participantKey)) continue;
                  seenAddressed.add(target.participantKey);
                  const baseMember = latestRosterByKey.get(target.participantKey) ?? {
                    participant: target,
                    role: undefined,
                  };
                  addressedPeers.push(
                    target.explicitEffort && target.reasoningEffort
                      ? {
                          ...baseMember,
                          participant: {
                            ...baseMember.participant,
                            reasoningEffort: target.reasoningEffort,
                            explicitEffort: true,
                          },
                        }
                      : baseMember,
                  );
                  if (!addressingHandle) addressingHandle = turn.memberHandle;
                }
              }

              if (addressedPeers.length > 0) {
                const cappedPeers = addressedPeers.slice(0, remainingBudget);
                triggeredByHandle = addressingHandle;
                currentBatch = cappedPeers;
                for (const t of completedTurns) {
                  if (t.memberId) postParallelReactedKeys.add(t.memberId);
                }
                continue;
              }
            }

            // Priority 4: Post-parallel-batch automatic AI-to-AI interaction in `free` mode
            if (freshBatch.length > 1) {
              const anyPauseCue = completedTurns.some((t) => isGroupPauseCue(t.content));
              if (anyPauseCue || isCasualWave || hasExplicitUserTargets) {
                break waveLoop;
              }

              // Check if any parallel reply asked a non-user-directed open technical question
              let openQuestionNext: ResolvedGroupMember | undefined;
              let questionFromHandle: string | undefined;
              for (const turn of completedTurns) {
                if (!turn.memberId) continue;
                const picked = pickNextGroupSpeaker({
                  roster: latestReadyParticipants,
                  currentKey: turn.memberId,
                  spokenCounts,
                  mode: liveGroupMode,
                  lastReplyText: turn.content,
                  casualWave: false,
                  restrictAutoUnspoken: false,
                });
                if (picked?.reason === "open-question") {
                  openQuestionNext =
                    latestRosterByKey.get(picked.next.participantKey) ?? {
                      participant: picked.next,
                      role: undefined,
                    };
                  questionFromHandle = turn.memberHandle;
                  break;
                }
              }

              if (openQuestionNext) {
                triggeredByHandle = questionFromHandle;
                currentBatch = [openQuestionNext];
                postParallelReactedKeys.add(openQuestionNext.participant.participantKey);
                continue;
              }

              // In `free` mode, after the parallel opening burst, automatically launch an interactive
              // cross-talk turn so members read and directly respond to each other's viewpoints!
              if (allowPostParallelCrossTalk && postParallelReactedKeys.size === 0 && latestRoster.length > 1) {
                const completedIds = new Set(
                  completedTurns
                    .map((t) => t.memberId)
                    .filter((id): id is string => Boolean(id)),
                );
                const firstReactor =
                  latestRoster.find(
                    (m) =>
                      completedIds.has(m.participant.participantKey) &&
                      !failedInWave.has(m.participant.participantKey),
                  ) ??
                  latestRoster.find((m) => !failedInWave.has(m.participant.participantKey)) ??
                  latestRoster[0];
                postParallelReactedKeys.add(firstReactor.participant.participantKey);
                triggeredByHandle = undefined;
                floorNote = crossTalkFloorNote;
                currentBatch = [firstReactor];
                continue;
              }

              break waveLoop;
            }

            // Priority 5: Standard sequential turn routing (round-robin or ongoing free debate)
            const finished = completedTurns[0];
            const currentKey = finished.memberId ?? freshBatch[0].participant.participantKey;
            const picked = pickNextGroupSpeaker({
              roster: latestReadyParticipants,
              currentKey,
              spokenCounts,
              mode: liveGroupMode,
              lastReplyText: finished.content,
              casualWave: isCasualWave,
              restrictAutoUnspoken: hasExplicitUserTargets,
            });

            if (!picked) {
              // If the first post-parallel reactor responded without a pause cue or explicit @peer,
              // give one more peer a chance to chime back in so the discussion has real back-and-forth!
              if (
                allowPostParallelCrossTalk &&
                !isCasualWave &&
                !hasExplicitUserTargets &&
                liveGroupMode === "free" &&
                postParallelReactedKeys.size === 1 &&
                !isGroupPauseCue(finished.content) &&
                latestRoster.length > 1
              ) {
                const nextReactor = latestRoster.find(
                  (m) =>
                    m.participant.participantKey !== currentKey &&
                    !postParallelReactedKeys.has(m.participant.participantKey) &&
                    !failedInWave.has(m.participant.participantKey),
                );
                if (nextReactor) {
                  postParallelReactedKeys.add(nextReactor.participant.participantKey);
                  triggeredByHandle = finished.memberHandle;
                  floorNote = crossTalkFloorNote;
                  currentBatch = [nextReactor];
                  continue;
                }
              }
              break waveLoop;
            }

            triggeredByHandle = isCasualWave ? undefined : finished.memberHandle;
            if (isCasualWave) {
              floorNote = casualFloorNote;
            } else if (picked.reason === "unspoken") {
              floorNote =
                "轮到你发言。请贴合用户实际说的内容和前面的群聊自然接话；如无需额外展开，简短回应即可。";
            } else if (picked.reason === "round-robin") {
              floorNote = "轮到你顺次发言，请结合前面的群聊自然回应。";
            }
            currentBatch = [
              latestRosterByKey.get(picked.next.participantKey) ?? {
                participant: picked.next,
                role: undefined,
              },
            ];
          }

          break;
        }
      } catch (error) {
        console.error("[AgentOrchestrator] executeGroupChatLoop error:", error);
      } finally {
        if (this.activeControllers.get(threadId) === controller) {
          const groupLeases = Array.from(this.threadWriteLeases.get(threadId) ?? []);
          if (initialGroupLease && !groupLeases.includes(initialGroupLease)) {
            groupLeases.push(initialGroupLease);
          }
          if (groupLeases.length > 0) {
            for (const lease of groupLeases) {
              this.releaseThreadLease(threadId, lease, cwd);
            }
          } else {
            this.releaseThreadLease(threadId, undefined, cwd);
          }
          this.activeControllers.delete(threadId);
          this.activeGroupLoopThreads.delete(threadId);
          this.activeStepControllers.delete(threadId);
          this.pendingGroupSteers.delete(threadId);
        } else if (initialGroupLease) {
          this.releaseThreadLease(threadId, initialGroupLease, cwd);
        }
        const updatedThread = this.store.getThread(threadId);
        const finishTurn =
          lastFinishedTurn ?? updatedThread?.turns[updatedThread.turns.length - 1];
        if (finishTurn && updatedThread) {
          this.broadcast({
            type: "turn-finished",
            threadId,
            turn: finishTurn,
            thread: updatedThread,
          });
          if (!controller.signal.aborted && lastFinishedTurn) {
            this.notifyRunComplete({
              threadId,
              workspaceName,
              title: updatedThread.title,
              kind: lastFinishedTurn.status === "error" ? "error" : "completed",
              detail:
                spokeHandles.length > 0
                  ? `群聊本轮已完成（${Array.from(new Set(spokeHandles)).join(" · ")}）`
                  : "群聊已暂停，等待你的下一步指令",
            });
          }
        }
      }
    })();
  }

  async retryTurn(
    threadId: string,
    turnId: string,
    options?: { rollbackCode?: boolean; onBusy?: WorktreeBusyPolicy },
  ): Promise<MessageDispatchResult> {
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      return { ok: false, error: "当前会话正在运行中，请先停止后再重试。" };
    }
    const thread = this.store.getThread(threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const targetIdx = thread.turns.findIndex((item) => item.id === turnId);
    if (targetIdx < 0) {
      return { ok: false, error: "未找到指定的消息轮次。" };
    }
    let userIdx = -1;
    for (let i = targetIdx; i >= 0; i -= 1) {
      if (thread.turns[i].role === "user") {
        userIdx = i;
        break;
      }
    }
    if (userIdx < 0) {
      return { ok: false, error: "未找到触发该回复的用户消息，无法重试。" };
    }
    const sourceUserTurn = thread.turns[userIdx];
    return this.rerunFromUserTurn(thread, userIdx, sourceUserTurn.content, options);
  }

  async editAndResendTurn(
    threadId: string,
    userTurnId: string,
    newPrompt: string,
    options?: { rollbackCode?: boolean; onBusy?: WorktreeBusyPolicy },
  ): Promise<MessageDispatchResult> {
    if (this.activeControllers.has(threadId) || this.pendingMutatingThreads.has(threadId)) {
      return { ok: false, error: "当前会话正在运行中，请先停止后再编辑重发。" };
    }
    const thread = this.store.getThread(threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const userIdx = thread.turns.findIndex((item) => item.id === userTurnId);
    if (userIdx < 0 || thread.turns[userIdx].role !== "user") {
      return { ok: false, error: "未找到要编辑的用户消息。" };
    }
    const sourceUserTurn = thread.turns[userIdx];
    const trimmed = newPrompt.trim();
    if (!trimmed && (!sourceUserTurn.attachments || sourceUserTurn.attachments.length === 0)) {
      return { ok: false, error: "消息内容不能为空。" };
    }
    return this.rerunFromUserTurn(thread, userIdx, trimmed, options);
  }

  private async commitDispatchedUserMessage(
    original: Thread,
    userTurn: Turn,
    settings: UserMessageSettings,
    cwd: string,
    discardedTurns: Turn[],
    rerun?: RerunMessage,
  ): Promise<UserMessageCommitResult> {
    const candidates = discardedTurns.filter((turn) => turn.parallelWorktree?.status === "active");
    let restore: { origin: CheckpointOrigin; beforeTree: string; afterTree: string } | undefined;
    let restoredCode = false;
    try {
      if (candidates.length > 0) {
        const unsafe = await this.inspectParallelWorktreesSafety(candidates, cwd);
        if (unsafe.length > 0) {
          return {
            ok: false,
            error: unsafe[0]?.warning ?? "待替换的历史中仍有未合入的候选改动，已保留历史，请先处理候选。",
          };
        }
      }

      if (rerun?.rollbackCode) {
        const nonParallelAssistantTurns = discardedTurns.filter(
          (turn) => turn.role === "assistant" && !turn.parallelWorktree,
        );
        const hasMissingStartCheckpoint = nonParallelAssistantTurns.some(
          (turn) =>
            turn.checkpointCaptureFailed === true ||
            (!turn.checkpoint &&
              !turn.parallelGroupId &&
              turn.permissionMode !== "plan"),
        );
        if (hasMissingStartCheckpoint) {
          return {
            ok: false,
            error:
              "待替换的历史中存在缺少开始检查点快照的可写轮次，无法安全回滚到目标轮次前，未回滚或替换历史。可取消勾选回滚，仅重发消息。",
          };
        }
        const unrolledNonParallelCheckpoints = discardedTurns.flatMap((turn): TurnCheckpoint[] => {
          const cp = turn.checkpoint;
          return !turn.parallelWorktree && cp && !cp.rolledBackAt ? [cp] : [];
        });
        const hasIncompleteCheckpoint = unrolledNonParallelCheckpoints.some(
          (cp) => !cp.afterTree || !cp.origin || typeof cp.origin.scopePrefix !== "string",
        );
        const changedCheckpoints = unrolledNonParallelCheckpoints.filter(
          (cp) => cp.changedFiles > 0 || (cp.afterTree && cp.beforeTree !== cp.afterTree),
        );
        if (hasIncompleteCheckpoint) {
          return {
            ok: false,
            error:
              "后续检查点缺少结束快照或目录范围信息，无法确认可安全回滚的范围，未回滚或替换历史。可取消勾选回滚，仅重发消息。",
          };
        }
        if (changedCheckpoints.length > 0) {
          const first = unrolledNonParallelCheckpoints[0];
          const last = unrolledNonParallelCheckpoints[unrolledNonParallelCheckpoints.length - 1];
          if (
            !this.gitService ||
            !first?.origin ||
            !last?.afterTree ||
            unrolledNonParallelCheckpoints.some(
              (cp, index) =>
                !cp.origin ||
                !cp.afterTree ||
                !sameCheckpointOrigin(first.origin!, cp.origin) ||
                (index > 0 && unrolledNonParallelCheckpoints[index - 1].afterTree !== cp.beforeTree),
            )
          ) {
            return {
              ok: false,
              error:
                "后续检查点来源不明、不连续或目录范围/分支已变化，未回滚或替换历史。可取消勾选回滚，仅重发消息。",
            };
          }
          restore = { origin: first.origin, beforeTree: first.beforeTree, afterTree: last.afterTree };
        }
      }

      const current = this.store.getThread(original.id);
      if (!current || current.updatedAt !== original.updatedAt ||
          current.workspaceId !== original.workspaceId || current.worktreePath !== original.worktreePath) {
        return { ok: false, error: "准备发送时会话状态已变化，未替换历史，请重试。" };
      }
      if (restore && this.gitService) {
        const rolledBack = await this.gitService.rollbackToTree(cwd, restore.beforeTree, {
          origin: restore.origin,
          expectedCurrentTree: restore.afterTree,
        });
        if (!rolledBack.ok) {
          return { ok: false, error: rolledBack.error ?? "代码回滚失败，未替换会话历史。" };
        }
        restoredCode = true;
      }

      // The first persisted change to the transcript is one atomic state write, after launch
      // validation (including worktree allocation) and optional guarded rollback both succeeded.
      const updated = this.store.commitUserMessage(original.id, userTurn, {
        expectedUpdatedAt: original.updatedAt,
        replaceFromUserTurnId: rerun?.fromUserTurnId,
        settings,
      });
      if (!updated) throw new Error("准备发送时会话状态已变化，请重试。");
      this.broadcast({ type: "thread-updated", thread: updated });
      this.broadcast({ type: "turn-started", threadId: original.id, turn: userTurn });
    } catch (error) {
      // If state persistence failed after an explicit file rollback, put the exact previous
      // snapshot back, but never overwrite further edits made in the meantime.
      const reason = error instanceof Error ? error.message : String(error);
      if (restoredCode && restore && this.gitService) {
        const reverted = await this.gitService.rollbackToTree(cwd, restore.afterTree, {
          origin: restore.origin,
          expectedCurrentTree: restore.beforeTree,
        });
        if (!reverted.ok) {
          return { ok: false, error: `历史未替换。自动恢复回滚前的代码失败，请检查工作区：${reason}` };
        }
      }
      return { ok: false, error: `未发送消息，历史已保留：${reason}` };
    }

    if (candidates.length > 0) {
      // Only remove obsolete, safe candidate directories after the replacement is durable.
      const cleanup = await this.cleanupParallelWorktreesForTurns(candidates, cwd).catch(
        (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
      if (!cleanup.ok) {
        return { ok: true, warning: `旧候选工作树未全部清理，文件仍保留：${cleanup.error ?? "请查看 Git 工作树列表。"}` };
      }
    }
    return { ok: true };
  }

  private async rerunFromUserTurn(
    thread: Thread,
    userIdx: number,
    promptToRun: string,
    options?: { rollbackCode?: boolean; onBusy?: WorktreeBusyPolicy },
  ): Promise<MessageDispatchResult> {
    const sourceUserTurn = thread.turns[userIdx];
    const firstDiscardedAssistant = thread.turns.slice(userIdx).find((turn) => turn.role === "assistant");
    const wasParallelCompare = thread.mode !== "group" && Boolean(firstDiscardedAssistant?.parallelGroupId);
    const wasParallelWorktree = Boolean(firstDiscardedAssistant?.parallelWorktree);
    return this.dispatchMessage({
      threadId: thread.id,
      prompt: promptToRun,
      attachments: sourceUserTurn.attachments,
      permissionMode: thread.permissionMode,
      ...(wasParallelCompare ? { dispatchMode: "parallel" } : {}),
      ...(wasParallelWorktree ? { parallelWriteMode: "worktree" } : {}),
      ...(options?.onBusy ? { onBusy: options.onBusy } : {}),
    }, {
      fromUserTurnId: sourceUserTurn.id,
      rollbackCode: options?.rollbackCode,
    });
  }

  /** True when a thread currently has an active run, step, or compaction controller. */
  isThreadActive(threadId: string): boolean {
    return (
      this.activeControllers.has(threadId) ||
      this.activeStepControllers.has(threadId) ||
      this.compactingThreads.has(threadId)
    );
  }

  /**
   * Updates thread settings while refusing workspaceId switches on threads that are currently
   * running/mutating or have active Git Worktrees / parallel candidate Worktrees.
   */
  updateThreadSettings(
    threadId: string,
    patch: Parameters<LocalStore["updateThreadSettings"]>[1],
  ): void {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return;
    const existing = this.store.getThread(threadId);
    if (
      existing &&
      typeof patch.workspaceId === "string" &&
      patch.workspaceId !== existing.workspaceId
    ) {
      if (this.isThreadActive(threadId) || this.isThreadMutationPending(threadId)) {
        throw new Error("当前会话正在执行或整理状态，无法切换工作区。请先等待完成或中止后再切换。");
      }
    }
    this.store.updateThreadSettings(threadId, patch);
  }

  /** True when a merge/rollback/adopt/cleanup mutation lock is held for this thread. */
  isThreadMutationPending(threadId: string): boolean {
    return this.pendingMutatingThreads.has(threadId);
  }

  /**
   * Acquire the per-thread mutation lock used by merge/rollback/adopt and cleanup paths.
   * Returns false if the lock is already held or the thread is actively executing/compacting.
   */
  tryBeginThreadMutation(threadId: string): boolean {
    if (this.pendingMutatingThreads.has(threadId) || this.isThreadActive(threadId)) {
      return false;
    }
    this.pendingMutatingThreads.add(threadId);
    return true;
  }

  /**
   * Atomically verify and lock one or more threads for destructive lifecycle operations
   * (delete-thread / remove-worktree-thread / remove-workspace), rejecting any active run
   * or concurrent mutation so worktrees are never inspected or deleted mid-write.
   */
  tryAcquireThreadsForRemoval(
    threadIds: readonly string[],
    scope: "thread" | "worktree" | "workspace",
  ): { ok: true; lockedThreadIds: string[] } | { ok: false; error: string } {
    const activeError =
      scope === "workspace"
        ? "该工作区下有会话正在执行或压缩中，请先停止运行后再移除工作区。"
        : scope === "worktree"
          ? "当前会话正在执行或压缩中，请先停止运行后再清理 Worktree。"
          : "当前会话正在执行或压缩中，请先停止运行后再删除。";
    const mutatingError =
      scope === "workspace"
        ? "该工作区下有会话正在合并或整理状态，请稍候再移除工作区。"
        : scope === "worktree"
          ? "当前会话正在合并或整理状态，请稍候再清理 Worktree。"
          : "当前会话正在合并或整理状态，请稍候再删除。";

    const uniqueIds = Array.from(new Set(threadIds));
    for (const id of uniqueIds) {
      if (this.isThreadActive(id)) {
        return { ok: false, error: activeError };
      }
      if (this.isThreadMutationPending(id)) {
        return { ok: false, error: mutatingError };
      }
    }

    const lockedThreadIds: string[] = [];
    for (const id of uniqueIds) {
      if (!this.tryBeginThreadMutation(id)) {
        for (const lockedId of lockedThreadIds) {
          this.endThreadMutation(lockedId);
        }
        return {
          ok: false,
          error: this.isThreadActive(id) ? activeError : mutatingError,
        };
      }
      lockedThreadIds.push(id);
    }
    return { ok: true, lockedThreadIds };
  }

  endThreadMutation(threadId: string): void {
    this.pendingMutatingThreads.delete(threadId);
  }

  abortThread(threadId: string): void {
    this.writeGate.cancelWaitersForThread(threadId);
    for (const lease of this.threadWriteLeases.get(threadId) ?? []) {
      lease.markStopping();
    }
    this.pendingGroupSteers.delete(threadId);
    this.activeStepControllers.get(threadId)?.abort();
    const controller = this.activeControllers.get(threadId);
    if (controller) {
      controller.abort();
    }
  }

  abortAll(force = false): void {
    if (force) {
      this.writeGate.beginShutdown();
    }
    for (const leases of this.threadWriteLeases.values()) {
      for (const lease of leases) {
        lease.markStopping();
      }
    }
    this.pendingGroupSteers.clear();
    this.activeGroupLoopThreads.clear();
    this.compactingThreads.clear();
    for (const stepCtrl of this.activeStepControllers.values()) {
      stepCtrl.abort();
    }
    this.activeStepControllers.clear();
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    // Keep `activeControllers` and write leases until each running loop's `finally` confirms exit,
    // except during forced app shutdown where we explicitly terminate active streaming CLIs.
    if (force) {
      terminateActiveStreamingClis(true);
      this.writeGate.dispose();
    }
  }
}
