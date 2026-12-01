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
  AGENT_ORDER,
  type AgentDetection,
  type AgentId,
  type AppPreferences,
  type ImageAttachment,
  type PendingRelay,
  type PermissionMode,
  type ReasoningEffort,
  type RelayMode,
  type SendMessageInput,
  type StreamEvent,
  type Thread,
  type Turn,
} from "../../shared/types";
import {
  computeContextWindowTokens,
  computeEffectiveBillableTokens,
  computeStepTotalTokens,
} from "../../shared/usage";
import type { GitService } from "../git/GitService";
import type { LocalStore } from "../store/LocalStore";
import { ClaudeCodeAdapter } from "./claudeCodeAdapter";
import { CodexAdapter } from "./codexAdapter";
import { DeepSeekHarnessAdapter } from "./deepseekHarnessAdapter";
import { DevinAdapter } from "./devinAdapter";
import {
  buildCollabPrompt,
  buildCompactContextDigest,
  buildModelCompactionPrompt,
  extractAutoRelayTargets,
  extractHandoffNote,
  findMentionedModelsInOrder,
} from "./groupProtocol";
import { OpenCodeAdapter } from "./openCodeAdapter";
import { QoderAdapter } from "./qoderAdapter";
import type { AgentAdapter, NormalizedAgentEvent } from "./types";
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

function getParticipantSessionId(thread: Thread, participant: MentionableModel): string | undefined {
  return (
    thread.memberSessionIds?.[participant.participantKey] ??
    (thread.agentId === participant.agentId && (!thread.model || thread.model === participant.model)
      ? thread.providerSessionIds[participant.agentId]
      : undefined)
  );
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
  const readTrimmed = (filePath: string): string => {
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        return fs.readFileSync(filePath, "utf8").trim();
      }
    } catch {
      // ignore read failure
    }
    return "";
  };

  if (workspaceRules && workspaceRules.trim().length > 0) {
    const trimmed = workspaceRules.trim();
    // If user synced Orchestrator rules verbatim into AGENTS.md and this CLI natively loads AGENTS.md,
    // skip injecting a second duplicate copy into the user prompt.
    if (agentId && AGENTS_NATIVE_AGENTS_MD.has(agentId)) {
      const nativeAgentsMd = readTrimmed(path.join(cwd, "AGENTS.md"));
      if (nativeAgentsMd && nativeAgentsMd === trimmed) {
        return "";
      }
    }
    return trimmed.slice(0, 6000);
  }

  const candidates: Array<{ file: string; nativeSkip: boolean }> = [
    {
      file: path.join(cwd, "AGENTS.md"),
      nativeSkip: Boolean(agentId && AGENTS_NATIVE_AGENTS_MD.has(agentId)),
    },
    {
      file: path.join(cwd, ".orchestrator", "rules.md"),
      nativeSkip: false,
    },
    {
      file: path.join(cwd, "CLAUDE.md"),
      nativeSkip: Boolean(agentId && AGENTS_NATIVE_CLAUDE_MD.has(agentId)),
    },
  ];
  for (const candidate of candidates) {
    const text = readTrimmed(candidate.file);
    if (!text) continue;
    if (candidate.nativeSkip) return "";
    return text.slice(0, 6000);
  }
  return "";
}

function resolveRelayMode(thread: Thread): RelayMode {
  if (thread.relayMode) return thread.relayMode;
  return thread.autoRelayEnabled === false ? "manual" : "auto";
}

function formatTokensCompact(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)}K`;
  }
  return String(value);
}

const STALE_CACHE_MIN_CONTEXT_TOKENS = 40_000;
const DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT = 5;
const DOOM_LOOP_REPEATED_CALL_LIMIT = 6;

export class AgentOrchestrator {
  private readonly store: LocalStore;
  private readonly gitService?: GitService;
  private readonly adapters: Record<AgentId, AgentAdapter>;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly listeners = new Set<(event: StreamEvent) => void>();
  private readonly runEndListeners = new Set<(summary: RunNotificationSummary) => void>();
  private detections: Record<AgentId, AgentDetection>;

  constructor(store: LocalStore, gitService?: GitService) {
    this.store = store;
    this.gitService = gitService;
    this.adapters = {
      codex: new CodexAdapter(),
      "deepseek-harness": new DeepSeekHarnessAdapter(),
      zcode: new ZCodeAdapter(),
      "claude-code": new ClaudeCodeAdapter(),
      opencode: new OpenCodeAdapter(),
      qoder: new QoderAdapter(),
      devin: new DevinAdapter(),
    };
    const now = new Date().toISOString();
    const initialDetections = {} as Record<AgentId, AgentDetection>;
    for (const id of AGENT_ORDER) {
      initialDetections[id] = {
        id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "尚未检测",
        checkedAt: now,
        models: [],
      };
    }
    this.detections = initialDetections;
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

  private broadcast(event: StreamEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private notifyRunComplete(summary: RunNotificationSummary): void {
    for (const listener of this.runEndListeners) {
      listener(summary);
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

  async detectOne(id: AgentId): Promise<Record<AgentId, AgentDetection>> {
    const config = this.store.getAgentConfig(id);
    const result =
      config.enabled === false
        ? this.makeDisabledDetection(id)
        : await this.adapters[id].detect(config);
    this.detections = {
      ...this.detections,
      [id]: result,
    };
    this.broadcast({ type: "detections-updated", detections: this.getDetections() });
    return this.getDetections();
  }

  async detectAll(): Promise<Record<AgentId, AgentDetection>> {
    const entries = await Promise.all(
      AGENT_ORDER.map(async (id) => {
        const config = this.store.getAgentConfig(id);
        const result =
          config.enabled === false
            ? this.makeDisabledDetection(id)
            : await this.adapters[id].detect(config);
        return [id, result] as const;
      }),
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
    if (prefs.autoCompactThresholdTokens > 0) {
      return prefs.autoCompactThresholdTokens;
    }
    const pct = prefs.autoCompactWindowPercent ?? 85;
    if (pct <= 0) return 0;
    const modelWindow = participant.contextWindow ?? 200_000;
    return Math.round((modelWindow * Math.min(98, Math.max(50, pct))) / 100);
  }

  private isContextOverflowError(text?: string): boolean {
    if (!text) return false;
    return /(?:context_length_exceeded|maximum context length|prompt is too long|input.*too long|context window.*exceeded|exceeds the model's maximum context|token limit exceeded|请求过长|上下文长度超限)/i.test(
      text,
    );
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
    fallbackTurns: Turn[];
    focusNote?: string;
    signal?: AbortSignal;
  }): Promise<{ summary: string; byModel: boolean }> {
    const { cwd, participant, permissionMode, sessionId, fallbackTurns, focusNote, signal } = params;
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

    let collected = "";
    let toolCallAttempted = false;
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
          if (event.type === "text_delta") {
            collected += event.text;
          } else if (event.type === "text_replace") {
            collected = event.text;
          }
        },
      });
      const cleaned = collected
        .replace(/^<session_compaction_summary>\s*/i, "")
        .replace(/\s*<\/session_compaction_summary>$/i, "")
        .trim();
      if (
        !toolCallAttempted &&
        !result.aborted &&
        (result.exitCode === 0 || result.exitCode === null) &&
        cleaned.length >= 80
      ) {
        return { summary: cleaned, byModel: true };
      }
    } catch {
      // Fall back cleanly to local structured digest
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }

    return { summary: fallback, byModel: false };
  }

  /**
   * Mature-harness context compaction & optional idle rollover:
   * - If user manually requested `/compact` (with precomputed model summary), or
   * - Active context reached ~85% of the model's real contextWindow,
   * distill a structured engineering checkpoint via the warm session and roll over cleanly.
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
  }> {
    const existingSessionId = getParticipantSessionId(thread, participant);
    const prefs = this.store.getData().preferences;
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

    let lastCtx = thread.memberContextTokens?.[key] ?? 0;
    let lastActiveIso = thread.memberLastActiveAt?.[key];

    if (lastCtx <= 0 || !lastActiveIso) {
      for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
        const t = thread.turns[i];
        if (t.role !== "assistant") continue;
        const matches =
          t.memberId === key ||
          (t.agentId === participant.agentId && t.providerSessionId === existingSessionId);
        if (!matches) continue;
        if (lastCtx <= 0 && t.usage) {
          lastCtx = computeContextWindowTokens(t.usage, t.agentId, participant.contextWindow);
        }
        if (!lastActiveIso) {
          lastActiveIso = t.finishedAt ?? t.startedAt;
        }
        break;
      }
    }

    const idleMinutes = lastActiveIso
      ? Math.max(0, (Date.now() - new Date(lastActiveIso).getTime()) / 60_000)
      : 0;
    const autoCompactCeiling = this.resolveAutoCompactCeiling(prefs, participant);
    const modelWindow = participant.contextWindow ?? 200_000;

    if (autoCompactCeiling > 0 && lastCtx >= autoCompactCeiling) {
      const { summary, byModel } = await this.summarizeSessionViaModel({
        cwd,
        participant,
        permissionMode,
        sessionId: existingSessionId,
        fallbackTurns: earlierTurns,
        signal,
      });
      this.store.clearThreadSession(thread.id, participant.agentId, key);
      const pct = Math.min(100, Math.round((lastCtx / modelWindow) * 100));
      return {
        existingSessionId: undefined,
        compactedSummary: summary || undefined,
        compactedNotice: byModel
          ? `上下文已达窗口 ${pct}%（${formatTokensCompact(lastCtx)} / ${formatTokensCompact(modelWindow)}），已由模型在热缓存中自动提炼结构化工程摘要并无缝切换新窗口。`
          : `上下文已达窗口 ${pct}%（${formatTokensCompact(lastCtx)} / ${formatTokensCompact(modelWindow)}），已自动提炼结构化工程摘要并无缝切换新窗口。`,
      };
    }

    if (
      prefs.staleCacheMinutes > 0 &&
      idleMinutes >= prefs.staleCacheMinutes &&
      lastCtx >= STALE_CACHE_MIN_CONTEXT_TOKENS
    ) {
      const { summary } = await this.summarizeSessionViaModel({
        cwd,
        participant,
        permissionMode,
        sessionId: existingSessionId,
        fallbackTurns: earlierTurns,
        signal,
      });
      this.store.clearThreadSession(thread.id, participant.agentId, key);
      return {
        existingSessionId: undefined,
        compactedSummary: summary || undefined,
        compactedNotice: `距上次活跃已空闲 ${Math.round(idleMinutes)} 分钟且旧上下文达 ${formatTokensCompact(lastCtx)}，已自动提炼结构化摘要切换新窗口。`,
      };
    }

    return { existingSessionId };
  }

  private async runSingleTurn(params: {
    threadId: string;
    cwd: string;
    participant: MentionableModel;
    permissionMode: PermissionMode;
    effectivePrompt: string;
    attachments: ImageAttachment[];
    existingSessionId?: string;
    compactedNotice?: string;
    compactedSummary?: string;
    triggeredByHandle?: string;
    autoRelayStep?: number;
    parallelGroupId?: string;
    skipCheckpoint?: boolean;
    signal: AbortSignal;
  }): Promise<Turn | undefined> {
    const {
      threadId,
      cwd,
      participant,
      permissionMode,
      effectivePrompt,
      attachments,
      existingSessionId,
      compactedNotice,
      compactedSummary,
      triggeredByHandle,
      autoRelayStep,
      parallelGroupId,
      skipCheckpoint,
      signal,
    } = params;

    const beforeTree =
      !skipCheckpoint && this.gitService
        ? await this.gitService.captureCheckpointTree(cwd)
        : null;

    const now = new Date().toISOString();
    const assistantTurnId = `turn_${randomUUID().slice(0, 10)}`;
    const assistantTurn: Turn = {
      id: assistantTurnId,
      role: "assistant",
      agentId: participant.agentId,
      memberId: participant.participantKey,
      memberHandle: participant.handle,
      triggeredByHandle,
      autoRelayStep,
      parallelGroupId,
      model: participant.model || undefined,
      reasoningEffort: participant.reasoningEffort,
      permissionMode,
      content: "",
      thinking: "",
      toolCalls: [],
      rawEvents: [],
      status: "running",
      ...(compactedNotice ? { compactedNotice } : {}),
      ...(compactedSummary ? { compactedSummary } : {}),
      providerSessionId: existingSessionId,
      ...(beforeTree
        ? {
            checkpoint: {
              beforeTree,
              changedFiles: 0,
              insertions: 0,
              deletions: 0,
            },
          }
        : {}),
      startedAt: now,
    };
    this.store.appendTurn(threadId, assistantTurn);
    this.broadcast({ type: "turn-started", threadId, turn: assistantTurn });

    const adapter = this.adapters[participant.agentId];
    const config = this.store.getAgentConfig(participant.agentId);
    const prefs = this.store.getData().preferences;
    const isFreeModel = participant.badge?.toLowerCase() === "free";
    const startMs = Date.now();
    let lastBroadcastAt = 0;

    // Dedicated per-turn AbortController linked to thread AbortSignal so Cost Guard
    // can pause a single runaway turn (even inside a parallel batch) cleanly.
    const turnAbortController = new AbortController();
    const onParentAbort = () => turnAbortController.abort();
    if (signal.aborted) {
      turnAbortController.abort();
    } else {
      signal.addEventListener("abort", onParentAbort, { once: true });
    }

    let guardReason: string | null = null;
    let consecutiveToolErrors = 0;
    let lastToolSig = "";
    let repeatedToolCount = 0;
    let lastTextLineSig = "";
    let repeatedTextLineCount = 0;
    const seenToolIds = new Set<string>();
    const settledToolIds = new Set<string>();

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

    const applyEvent = (event: NormalizedAgentEvent) => {
      if (event.type === "text_delta" && seenToolIds.size === 0) {
        // Real-time doom-loop guard for plain-text streaming CLIs (e.g. Devin `--print`)
        // that do not emit structured per-step tool/usage events until exit.
        for (const rawLine of event.text.split(/\r?\n/)) {
          const norm = rawLine.trim().replace(/\s+/g, " ");
          if (norm.length < 24) continue;
          const sig = norm.slice(0, 140);
          if (sig === lastTextLineSig) {
            repeatedTextLineCount += 1;
          } else {
            lastTextLineSig = sig;
            repeatedTextLineCount = 1;
          }
        }
      }

      if (event.type === "tool_call") {
        const tc = event.toolCall;
        seenToolIds.add(tc.id);
        // Only evaluate identical-call doom loops once a tool call finishes and its arguments
        // are populated (avoids false positives on streaming start events with empty inputs).
        if ((tc.status === "done" || tc.status === "error") && !settledToolIds.has(tc.id)) {
          settledToolIds.add(tc.id);
          const rawArg = (tc.input ?? tc.summary ?? "").trim();
          if (rawArg.length > 0 && rawArg !== tc.name) {
            const sig = `${tc.name}:${rawArg.slice(0, 160)}`;
            if (sig === lastToolSig) {
              repeatedToolCount += 1;
            } else {
              lastToolSig = sig;
              repeatedToolCount = 1;
            }
          } else {
            lastToolSig = "";
            repeatedToolCount = 0;
          }
          if (tc.status === "error") {
            consecutiveToolErrors += 1;
          } else {
            consecutiveToolErrors = 0;
          }
        }
      }

      const updated = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          switch (event.type) {
            case "session":
              turn.providerSessionId = event.sessionId;
              this.store.setProviderSessionId(
                threadId,
                participant.agentId,
                event.sessionId,
                participant.participantKey,
              );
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
                list[idx] = {
                  ...list[idx],
                  ...event.toolCall,
                  name:
                    event.toolCall.name === "tool_result" && list[idx].name
                      ? list[idx].name
                      : event.toolCall.name,
                  input: event.toolCall.input ?? list[idx].input,
                  output: event.toolCall.output ?? list[idx].output,
                  summary: event.toolCall.summary ?? list[idx].summary,
                };
              } else {
                list.push(event.toolCall);
              }
              turn.toolCalls = list;
              break;
            }
            case "usage": {
              const incoming = event.usage;
              const prev = turn.usage;
              // If adapter emits authoritative cumulative summary (e.g. Devin ATIF or Claude `result`),
              // avoid double-counting while keeping last-step context window size when already tracked.
              if (incoming.cumulativeTotalTokens !== undefined || incoming.apiCalls !== undefined) {
                const isSummaryOnly =
                  Boolean(prev?.totalTokens && (prev.apiCalls ?? 0) >= 1) &&
                  (incoming.apiCalls ?? 1) > 1 &&
                  incoming.inputTokens === incoming.cumulativeInputTokens;
                turn.usage = isSummaryOnly && prev
                  ? {
                      inputTokens: prev.inputTokens,
                      outputTokens: prev.outputTokens,
                      totalTokens: prev.totalTokens,
                      cacheReadTokens: prev.cacheReadTokens,
                      cacheWriteTokens: prev.cacheWriteTokens,
                      cumulativeInputTokens: incoming.cumulativeInputTokens,
                      cumulativeOutputTokens: incoming.cumulativeOutputTokens,
                      cumulativeCacheReadTokens: incoming.cumulativeCacheReadTokens,
                      cumulativeCacheWriteTokens: incoming.cumulativeCacheWriteTokens,
                      cumulativeTotalTokens: incoming.cumulativeTotalTokens,
                      apiCalls: Math.max(incoming.apiCalls ?? 1, prev.apiCalls ?? 1),
                    }
                  : incoming;
              } else {
                const stepIn = incoming.inputTokens ?? 0;
                const stepOut = incoming.outputTokens ?? 0;
                const stepCacheRead = incoming.cacheReadTokens ?? 0;
                const stepCacheWrite = incoming.cacheWriteTokens ?? 0;
                const stepTotal = computeStepTotalTokens(incoming, participant.agentId);
                const prevCalls = prev?.apiCalls ?? (prev ? 1 : 0);
                const prevCumIn = prev?.cumulativeInputTokens ?? prev?.inputTokens ?? 0;
                const prevCumOut = prev?.cumulativeOutputTokens ?? prev?.outputTokens ?? 0;
                const prevCumCacheRead =
                  prev?.cumulativeCacheReadTokens ?? prev?.cacheReadTokens ?? 0;
                const prevCumCacheWrite =
                  prev?.cumulativeCacheWriteTokens ?? prev?.cacheWriteTokens ?? 0;
                const prevCumTotal =
                  prev?.cumulativeTotalTokens ??
                  (prev ? computeStepTotalTokens(prev, participant.agentId) : 0);

                turn.usage = {
                  ...incoming,
                  totalTokens: stepTotal,
                  cumulativeInputTokens: prevCumIn + stepIn,
                  cumulativeOutputTokens: prevCumOut + stepOut,
                  cumulativeCacheReadTokens: prevCumCacheRead + stepCacheRead,
                  ...(prevCumCacheWrite + stepCacheWrite > 0
                    ? { cumulativeCacheWriteTokens: prevCumCacheWrite + stepCacheWrite }
                    : {}),
                  cumulativeTotalTokens: prevCumTotal + stepTotal,
                  apiCalls: prevCalls + 1,
                };
              }
              break;
            }
            case "raw": {
              const rawList = turn.rawEvents ?? [];
              rawList.push({
                timestamp: new Date().toISOString(),
                stream: event.stream,
                raw: event.raw,
              });
              turn.rawEvents = rawList;
              break;
            }
            case "error":
              turn.error = turn.error ? `${turn.error}\n${event.message}` : event.message;
              break;
          }
        },
        false,
      );

      if (!updated) return;

      // Real-time Cost Guard safety net:
      // - Always blocks real doom loops (consecutive tool errors or identical repeated calls)
      // - Uses billable-weighted effective tokens (cache read = 0.1x) so healthy 90%+ cache-hit
      //   coding/review tasks are never killed prematurely, and exempts Free-tier models.
      if (prefs.costGuardEnabled && !guardReason && !signal.aborted) {
        const billableTokens = computeEffectiveBillableTokens(updated.usage, participant.agentId);
        const apiSteps = updated.usage?.apiCalls ?? 0;
        // Prefer exact LLM API step count when emitted; only fall back to tool count for CLIs
        // (e.g. Codex) that emit usage once at turn.completed so parallel read_file bursts don't multiply steps.
        const observedSteps = apiSteps > 0 ? apiSteps : seenToolIds.size;

        if (consecutiveToolErrors >= DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT) {
          triggerCostGuard(
            `检测到工具连续失败 ${consecutiveToolErrors} 次，已触发防重试死循环熔断并暂停以节省积分。请检查权限模式或错误信息后再继续。`,
          );
        } else if (repeatedToolCount >= DOOM_LOOP_REPEATED_CALL_LIMIT) {
          triggerCostGuard(
            `检测到模型连续 ${repeatedToolCount} 次重复调用相同工具操作，已触发防死循环熔断并暂停以节省积分。`,
          );
        } else if (repeatedTextLineCount >= DOOM_LOOP_REPEATED_CALL_LIMIT) {
          triggerCostGuard(
            `检测到模型连续 ${repeatedTextLineCount} 次输出完全相同的重复状态，已触发防死循环熔断并暂停以节省积分。`,
          );
        } else if (
          !isFreeModel &&
          prefs.maxCumulativeTokensPerTurn > 0 &&
          billableTokens >= prefs.maxCumulativeTokensPerTurn
        ) {
          triggerCostGuard(
            `单轮有效计费消耗已达 ${formatTokensCompact(billableTokens)} tokens（缓存已按 0.1x 折算，安全网上限 ${formatTokensCompact(prefs.maxCumulativeTokensPerTurn)}），已暂停以防异常扣费。工作区修改已保留，可在「设置 → 防护与常规」调高或关闭上限。`,
          );
        } else if (prefs.maxStepsPerTurn > 0 && observedSteps >= prefs.maxStepsPerTurn) {
          triggerCostGuard(
            `单轮已执行 ${observedSteps} 步（安全网上限 ${prefs.maxStepsPerTurn} 步），已暂停以防失控循环。工作区修改已保留，可继续追问或在「设置 → 防护与常规」调高上限。`,
          );
        }
      }

      const nowMs = Date.now();
      if (event.type !== "raw" || nowMs - lastBroadcastAt > 120) {
        lastBroadcastAt = nowMs;
        this.broadcast({ type: "turn-updated", threadId, turn: updated });
      }
    };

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

      let result = await adapter.runTurn({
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
      });

      // Reactive overflow auto-compaction & retry (like Claude Code's prompt-too-long recovery):
      // if resuming a heavy session hit the provider's hard context ceiling, automatically
      // synthesize a structured engineering digest and retry once on a clean session.
      if (existingSessionId && !result.aborted && !turnAbortController.signal.aborted) {
        const snapshotThread = this.store.getThread(threadId);
        const snapshotTurn = snapshotThread?.turns.find((t) => t.id === assistantTurnId);
        const combinedErr = `${snapshotTurn?.error ?? ""}\n${
          result.exitCode !== 0 ? snapshotTurn?.content ?? "" : ""
        }`;
        if (this.isContextOverflowError(combinedErr)) {
          this.store.clearThreadSession(threadId, participant.agentId, participant.participantKey);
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
          const resetTurn = this.store.updateTurn(
            threadId,
            assistantTurnId,
            (turn) => {
              turn.content = "";
              turn.thinking = "";
              turn.error = undefined;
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
          });
        }
      }

      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startMs;

      let checkpointPatch: Turn["checkpoint"];
      if (beforeTree && this.gitService) {
        const afterTree = await this.gitService.captureCheckpointTree(cwd);
        if (afterTree) {
          const stats = await this.gitService.computeCheckpointStats(cwd, beforeTree, afterTree);
          checkpointPatch = {
            beforeTree,
            afterTree,
            changedFiles: stats.changedFiles,
            insertions: stats.insertions,
            deletions: stats.deletions,
            changedPaths: stats.changedPaths,
          };
        }
      }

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
                ? { ...item, status: result.aborted ? "error" : "done" }
                : item,
            );
          }
          // Never retroactively abort a turn whose CLI process already exited cleanly (exitCode === 0, !aborted)
          // e.g. Devin emitting its ATIF export usage after process exit!
          if (guardReason && result.aborted) {
            turn.status = "aborted";
            turn.guardTriggered = true;
            turn.error = guardReason;
          } else if (result.aborted) {
            turn.status = "aborted";
            if (!turn.error) {
              turn.error = "已手动停止本次执行。";
            }
          } else if (result.exitCode !== 0 && result.exitCode !== null) {
            turn.status = "error";
            if (!turn.error) {
              turn.error = `进程异常退出（退出码 ${result.exitCode}）。`;
            }
          } else if (turn.error && !turn.content.trim()) {
            turn.status = "error";
          } else {
            turn.status = "completed";
          }
        },
        true,
      );

      if (finalTurn && (finalTurn.status === "completed" || finalTurn.guardTriggered)) {
        const ctxTokens = computeContextWindowTokens(
          finalTurn.usage,
          participant.agentId,
          participant.contextWindow,
        );
        this.store.recordMemberActivity(threadId, participant.participantKey, ctxTokens);
      }

      if (finalTurn?.status === "completed") {
        const latestThread = this.store.getThread(threadId);
        if (latestThread) {
          // Never advance a participant's cursor past a still-running sibling turn in a parallel batch!
          let safeCursorTarget = latestThread.turns.length;
          for (let i = 0; i < latestThread.turns.length; i += 1) {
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
      const message = error instanceof Error ? error.message : String(error);
      const finalTurn = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.status = "error";
          turn.error = message;
          turn.finishedAt = new Date().toISOString();
          turn.durationMs = Date.now() - startMs;
        },
        true,
      );
      if (finalTurn) {
        this.broadcast({ type: "turn-updated", threadId, turn: finalTurn });
      }
      return finalTurn;
    } finally {
      if (durationTimer) clearTimeout(durationTimer);
      signal.removeEventListener("abort", onParentAbort);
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

  private async runParallelBatch(params: {
    threadId: string;
    cwd: string;
    targets: MentionableModel[];
    peers: MentionableModel[];
    permissionMode: PermissionMode;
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
      attachments,
      workspaceRules,
      triggeredByHandle,
      autoRelayStep,
      signal,
    } = params;
    const latestThread = this.store.getThread(threadId);
    if (!latestThread || targets.length === 0) return undefined;

    const parallelGroupId = `pg_${randomUUID().slice(0, 8)}`;
    const beforeTree = this.gitService ? await this.gitService.captureCheckpointTree(cwd) : null;

    const results = await Promise.all(
      targets.map(async (target) => {
        const cursor = latestThread.memberCursors?.[target.participantKey] ?? 0;
        const safeCursor = Math.min(cursor, latestThread.turns.length);
        const deltaTurns = latestThread.turns.slice(safeCursor);
        const effectiveTurns = deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

        const { existingSessionId, compactedSummary, compactedNotice } =
          await this.prepareParticipantSession(
            latestThread,
            target,
            effectiveTurns,
            cwd,
            permissionMode,
            signal,
          );
        const resumedTurns = existingSessionId
          ? effectiveTurns.filter((t) => t.memberId !== target.participantKey)
          : effectiveTurns;
        const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
        const projectRules = resolveEffectiveProjectRules(cwd, workspaceRules, target.agentId);

        const effectivePrompt = buildCollabPrompt({
          target,
          peers,
          isFirstSessionTurn: !existingSessionId,
          deltaTurns: promptTurns,
          triggeredByHandle,
          projectRules,
          parallelPeers: targets,
          compactedSummary,
        });

        return this.runSingleTurn({
          threadId,
          cwd,
          participant: target,
          permissionMode,
          effectivePrompt,
          attachments,
          existingSessionId,
          compactedNotice,
          compactedSummary,
          triggeredByHandle,
          autoRelayStep,
          parallelGroupId,
          skipCheckpoint: true,
          signal,
        });
      }),
    );

    let lastTurn = results.filter((t): t is Turn => Boolean(t)).pop();

    // Capture combined workspace checkpoint across the parallel batch so diff/rollback still works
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
    } = params;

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

          const relayMode = resolveRelayMode(latestThread);
          const maxRelays = latestThread.maxAutoRelays ?? 5;
          const cursor = latestThread.memberCursors?.[current.participantKey] ?? 0;
          const safeCursor = Math.min(cursor, latestThread.turns.length);
          const deltaTurns = latestThread.turns.slice(safeCursor);
          const effectiveTurns =
            deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

          const { existingSessionId, compactedSummary, compactedNotice } =
            await this.prepareParticipantSession(
              latestThread,
              current,
              effectiveTurns,
              cwd,
              permissionMode,
              controller.signal,
            );
          const currentKey = current.participantKey;
          const resumedTurns = existingSessionId
            ? effectiveTurns.filter((t) => t.memberId !== currentKey)
            : effectiveTurns;
          const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
          const projectRules = resolveEffectiveProjectRules(cwd, workspaceRules, current.agentId);

          const needsCollabEnvelope =
            isCollaborative ||
            hop > 0 ||
            Boolean(extraRelayNote) ||
            (promptTurns.length > 1 && !existingSessionId);

          let effectivePrompt: string;
          if (needsCollabEnvelope) {
            const hadPriorCollab =
              Boolean(existingSessionId) &&
              this.hasSessionSeenCollabProtocol(
                latestThread.turns.slice(0, safeCursor),
                current.participantKey,
                catalog,
              );
            effectivePrompt = buildCollabPrompt({
              target: current,
              peers,
              isFirstSessionTurn: !existingSessionId || !hadPriorCollab,
              deltaTurns: promptTurns,
              triggeredByHandle,
              projectRules,
              extraRelayNote,
              compactedSummary,
            });
          } else {
            const base = rawPrompt ?? promptTurns[promptTurns.length - 1]?.content ?? "";
            const prefixBlocks: string[] = [];
            if (!existingSessionId && projectRules) {
              prefixBlocks.push(`<project_rules>\n${projectRules}\n</project_rules>`);
            }
            if (!existingSessionId && compactedSummary) {
              prefixBlocks.push(
                `<compacted_context>\n以下为历史会话精简摘要（旧会话已自动归档重置以节省 Token；工作区所有代码变更均保留在本地磁盘，按需读取即可）：\n${compactedSummary}\n</compacted_context>`,
              );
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
            triggeredByHandle,
            autoRelayStep: hop > 0 ? hop : undefined,
            signal: controller.signal,
          });

          extraRelayNote = undefined;
          lastFinishedTurn = finished;
          if (!finished || controller.signal.aborted) {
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

          // Multi-target parallel fan-out: when a coordinator delegates to 2+ models at once,
          // execute all delegated workers concurrently, then automatically fan back in to the
          // coordinator so it can review, verify builds, fix gaps, and deliver the final report!
          if (resolvedTargets.length >= 2 && relayMode === "auto") {
            const coordinator: MentionableModel = current;
            for (const target of resolvedTargets) {
              spokeHandles.push(`@${target.handle}`);
            }
            const batchLastTurn = await this.runParallelBatch({
              threadId,
              cwd,
              targets: resolvedTargets,
              peers,
              permissionMode,
              attachments: [],
              workspaceRules,
              triggeredByHandle: coordinator.handle,
              autoRelayStep: hop + 1,
              signal: controller.signal,
            });
            if (batchLastTurn) {
              lastFinishedTurn = batchLastTurn;
            }
            if (controller.signal.aborted) {
              break;
            }
            // Fan-in back to the coordinator for final review / integration / build verification
            const completedHandles = resolvedTargets.map((t) => `@${t.handle}`).join("、");
            triggeredByHandle = resolvedTargets.map((t) => t.handle).join(" / ");
            extraRelayNote = `你分派的并行子任务（${completedHandles}）已全部执行完成。请结合上方各模型的完成汇报与工作区当前代码，进行整体走查、补跑必要的构建/验证、修复不一致处，完成后直接向用户汇总最终结果（除非确需返工，否则不要再 @ 其他模型）。`;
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
              toParticipantKey: resolvedNext.participantKey,
              toHandle: resolvedNext.handle,
              toAgentId: resolvedNext.agentId,
              toModel: resolvedNext.model,
              toEffort: resolvedNext.reasoningEffort,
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
      } finally {
        this.activeControllers.delete(threadId);
        const updatedThread = this.store.getThread(threadId);
        if (lastFinishedTurn && updatedThread) {
          this.broadcast({
            type: "turn-finished",
            threadId,
            turn: lastFinishedTurn,
            thread: updatedThread,
          });

          if (!controller.signal.aborted) {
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

  async sendMessage(input: SendMessageInput): Promise<{ ok: boolean; error?: string }> {
    const attachments = input.attachments ?? [];
    const promptText =
      input.prompt.trim() || (attachments.length > 0 ? "请识别并分析附带的图片。" : "");
    if (!promptText) {
      return { ok: false, error: "消息不能为空。" };
    }
    if (this.activeControllers.has(input.threadId)) {
      return { ok: false, error: "当前会话已有正在运行的任务，请等待完成或点击停止。" };
    }

    const thread = this.store.getThread(input.threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    if (!workspace) {
      return { ok: false, error: "关联的工作区目录不存在。" };
    }

    // Clear any stale pending relay when user sends a new message
    if (thread.pendingRelay) {
      const cleared = this.store.setPendingRelay(thread.id, null);
      if (cleared) {
        this.broadcast({ type: "thread-updated", thread: cleared });
      }
    }

    const effectiveCwd =
      thread.worktreePath && fs.existsSync(thread.worktreePath)
        ? thread.worktreePath
        : workspace.path;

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

    this.store.updateThreadSettings(thread.id, {
      agentId: selectedAgentId,
      model: selectedModel,
      reasoningEffort: selectedEffort,
      permissionMode,
    });

    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      selectedAgentId,
      selectedModel,
      selectedEffort,
    );

    for (const mentioned of mentionedInPrompt) {
      if (mentioned.explicitEffort && mentioned.reasoningEffort) {
        this.store.setMemberEffort(thread.id, mentioned.participantKey, mentioned.reasoningEffort);
      }
    }

    const refreshedThread = this.store.getThread(thread.id) ?? thread;
    const peers = this.buildPeers(catalog, refreshedThread, mentionedInPrompt);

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
    this.store.appendTurn(thread.id, userTurn);
    this.broadcast({ type: "turn-started", threadId: thread.id, turn: userTurn });

    // Feature #5: Parallel multi-model execution / comparison dispatch
    if (input.dispatchMode === "parallel" && mentionedInPrompt.length >= 2) {
      const parallelTargets = mentionedInPrompt.map((item) =>
        this.resolveEffectiveParticipant(item, refreshedThread, defaultParticipant),
      );
      const designatedReporter =
        resolveRelayMode(refreshedThread) === "auto"
          ? detectDesignatedReporter(promptText, parallelTargets)
          : undefined;
      const controller = new AbortController();
      this.activeControllers.set(thread.id, controller);

      void (async () => {
        let lastTurn: Turn | undefined;
        try {
          lastTurn = await this.runParallelBatch({
            threadId: thread.id,
            cwd: effectiveCwd,
            targets: parallelTargets,
            peers,
            permissionMode,
            attachments,
            workspaceRules: workspace.rules,
            signal: controller.signal,
          });

          // If the user explicitly designated a reporter even in parallel mode,
          // automatically fan in all parallel outputs to that reporter for final consolidation.
          if (designatedReporter && !controller.signal.aborted) {
            const postBatchThread = this.store.getThread(thread.id);
            if (postBatchThread) {
              const cursor = postBatchThread.memberCursors?.[designatedReporter.participantKey] ?? 0;
              const safeCursor = Math.min(cursor, postBatchThread.turns.length);
              const deltaTurns = postBatchThread.turns.slice(safeCursor);
              const effectiveTurns =
                deltaTurns.length > 0 ? deltaTurns : postBatchThread.turns.slice(-parallelTargets.length);
              const { existingSessionId, compactedSummary, compactedNotice } =
                await this.prepareParticipantSession(
                  postBatchThread,
                  designatedReporter,
                  effectiveTurns,
                  effectiveCwd,
                  permissionMode,
                  controller.signal,
                );
              const resumedTurns = existingSessionId
                ? effectiveTurns.filter((t) => t.memberId !== designatedReporter.participantKey)
                : effectiveTurns;
              const promptTurns = resumedTurns.length > 0 ? resumedTurns : effectiveTurns;
              const reporterProjectRules = resolveEffectiveProjectRules(
                effectiveCwd,
                workspace.rules,
                designatedReporter.agentId,
              );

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
                compactedSummary,
                extraRelayNote:
                  "并行参与的各模型均已执行完毕，请结合上方各模型的实际产出做核对与整合，直接向用户汇报最终完整结果（不要再 @ 其他模型）。",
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
                triggeredByHandle: parallelTargets
                  .filter((t) => t.participantKey !== designatedReporter.participantKey)
                  .map((t) => t.handle)
                  .join(" / "),
                autoRelayStep: 1,
                signal: controller.signal,
              });
              if (summaryTurn) {
                lastTurn = summaryTurn;
              }
            }
          }
        } finally {
          this.activeControllers.delete(thread.id);
          const updatedThread = this.store.getThread(thread.id);
          if (lastTurn && updatedThread) {
            this.broadcast({
              type: "turn-finished",
              threadId: thread.id,
              turn: lastTurn,
              thread: updatedThread,
            });
            if (!controller.signal.aborted) {
              this.notifyRunComplete({
                threadId: thread.id,
                workspaceName: workspace.name,
                title: updatedThread.title,
                kind: "completed",
                detail: designatedReporter
                  ? `并行执行并由 @${designatedReporter.handle} 完成最终汇报`
                  : `并行执行已完成（${parallelTargets.map((t) => `@${t.handle}`).join(" · ")}）`,
              });
            }
          }
        }
      })();

      return { ok: true };
    }

    const initialParticipant = this.resolveEffectiveParticipant(
      mentionedInPrompt[0] ?? defaultParticipant,
      refreshedThread,
      defaultParticipant,
    );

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
    });

    return { ok: true };
  }

  async confirmPendingRelay(input: {
    threadId: string;
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
  }): Promise<{ ok: boolean; error?: string }> {
    if (this.activeControllers.has(input.threadId)) {
      return { ok: false, error: "当前会话正在执行中，请稍候。" };
    }
    const thread = this.store.getThread(input.threadId);
    if (!thread?.pendingRelay) {
      return { ok: false, error: "当前没有待确认的交接任务。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    if (!workspace) {
      return { ok: false, error: "关联的工作区不存在。" };
    }

    const pending = thread.pendingRelay;
    const cleared = this.store.setPendingRelay(thread.id, null);
    if (cleared) {
      this.broadcast({ type: "thread-updated", thread: cleared });
    }

    const catalog = buildMentionCatalog(this.detections);
    const targetKey = input.overrideParticipantKey || pending.toParticipantKey;
    const matched = catalog.find((item) => item.participantKey === targetKey);
    const baseParticipant: MentionableModel = matched ?? {
      participantKey: pending.toParticipantKey,
      handle: pending.toHandle,
      aliases: [],
      agentId: pending.toAgentId,
      model: pending.toModel,
      modelName: pending.toModel,
      reasoningEffort: pending.toEffort,
      supportedEfforts: pending.supportedEfforts,
      ready: true,
    };

    const chosenEffort = input.overrideEffort ?? pending.toEffort ?? baseParticipant.reasoningEffort;
    if (chosenEffort) {
      this.store.setMemberEffort(thread.id, baseParticipant.participantKey, chosenEffort);
    }

    const effectiveParticipant: MentionableModel = {
      ...baseParticipant,
      reasoningEffort: chosenEffort,
      explicitEffort: Boolean(chosenEffort),
    };

    const effectiveCwd =
      thread.worktreePath && fs.existsSync(thread.worktreePath)
        ? thread.worktreePath
        : workspace.path;
    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      thread.agentId,
      thread.model,
      thread.reasoningEffort,
    );
    const peers = this.buildPeers(catalog, thread, [effectiveParticipant]);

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
      permissionMode: thread.permissionMode,
      isCollaborative: true,
    });

    return { ok: true };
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
  ): Promise<void> {
    const thread = this.store.getThread(threadId);
    if (!thread) return;
    const workspace = this.store.getWorkspace(thread.workspaceId);
    const effectiveCwd =
      thread.worktreePath && fs.existsSync(thread.worktreePath)
        ? thread.worktreePath
        : workspace?.path;

    const catalog = buildMentionCatalog(this.detections);
    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      agentId,
      thread.model,
      thread.reasoningEffort,
    );
    const participant =
      (memberId ? catalog.find((item) => item.participantKey === memberId) : undefined) ??
      defaultParticipant;
    const key = memberId ?? participant.participantKey;
    const existingSessionId = getParticipantSessionId(thread, {
      ...participant,
      participantKey: key,
    });

    let summary = "";
    if (effectiveCwd && existingSessionId && !this.activeControllers.has(threadId)) {
      const res = await this.summarizeSessionViaModel({
        cwd: effectiveCwd,
        participant,
        permissionMode: thread.permissionMode,
        sessionId: existingSessionId,
        fallbackTurns: thread.turns,
        focusNote,
      });
      summary = res.summary;
    } else {
      summary = buildCompactContextDigest(thread.turns, 10_000, focusNote);
    }

    this.store.compactThreadSession(threadId, agentId, key, summary);
    const updated = this.store.getThread(threadId);
    if (updated) {
      this.broadcast({ type: "thread-updated", thread: updated });
    }
  }

  cancelPendingRelay(threadId: string): Thread | undefined {
    const updated = this.store.setPendingRelay(threadId, null);
    if (updated) {
      this.broadcast({ type: "thread-updated", thread: updated });
    }
    return updated;
  }

  abortThread(threadId: string): void {
    const controller = this.activeControllers.get(threadId);
    if (controller) {
      controller.abort();
    }
  }

  abortAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
  }
}
