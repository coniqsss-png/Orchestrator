import type {
  AgentId,
  AppPreferences,
  CheckpointOrigin,
  ToolCallItem,
  UsageStats,
} from "../../shared/types";
import { computeEffectiveBillableTokens } from "../../shared/usage";

export const STALE_CACHE_MIN_CONTEXT_TOKENS = 40_000;
export const DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT = 5;
export const DOOM_LOOP_REPEATED_CALL_LIMIT = 6;

/**
 * Strict allowlist of pure read-only inspection tools.
 * Even when a tool name matches this allowlist, it MUST ALSO carry
 * `origin: "builtin"` and `readOnlyVerified: true` from the stream parser;
 * MCP tools, shell tools, unknown-origin tools, and incomplete tool calls
 * ALWAYS fail closed and block automatic full-turn retries.
 */
const STRICT_READ_ONLY_TOOL_NAME_RE =
  /^(?:read|read_file|view|view_file|view_file_outline|view_code_item|cat|ls|list|list_dir|list_files|find|find_files|find_by_name|glob|grep|grep_search|search|search_files|search_web|ripgrep|rg|web_search|websearch|get_file|get_diagnostics|diagnostics|todo_read|todoread)$/i;

const CONTEXT_OVERFLOW_ERROR_RE =
  /(?:context_length_exceeded|maximum context length|prompt is too long|input.*too long|context window.*exceeded|exceeds the model's maximum context|token limit exceeded|请求过长|上下文长度超限)/i;

export function formatTokensCompact(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)}K`;
  }
  return String(value);
}

export function isStrictlyReadOnlyToolCall(toolCall: ToolCallItem): boolean {
  if (toolCall.origin !== "builtin" || toolCall.readOnlyVerified !== true) {
    return false;
  }
  const normalized = toolCall.name.trim().toLowerCase();
  if (!normalized) return false;
  return STRICT_READ_ONLY_TOOL_NAME_RE.test(normalized);
}

export type OverflowAutoRetryDenyReason =
  | "not-native-resume"
  | "aborted"
  | "not-overflow"
  | "snapshot-uncertain"
  | "origin-changed"
  | "files-modified"
  | "incomplete-tool-record"
  | "incomplete-tool-call"
  | "unsafe-tool-call";

export interface OverflowAutoRetryInput {
  isNativeResume: boolean;
  aborted: boolean;
  isOverflowError: boolean;
  /** False when the CLI stream cannot guarantee complete tool records (e.g. truncated/unparseable JSON lines or plain-text CLIs like Devin). */
  toolRecordComplete?: boolean;
  beforeTree: string | null | undefined;
  origin: CheckpointOrigin | undefined;
  midTree: string | null | undefined;
  midOrigin: CheckpointOrigin | undefined;
  toolCalls: readonly ToolCallItem[] | undefined;
}

export interface OverflowAutoRetryDecision {
  allowed: boolean;
  reason?: OverflowAutoRetryDenyReason;
  blockingTools: string[];
}

function hasMatchingScopedOrigin(
  before: CheckpointOrigin | undefined,
  after: CheckpointOrigin | undefined,
): boolean {
  if (!before || !after) return false;
  if (typeof before.scopePrefix !== "string" || typeof after.scopePrefix !== "string") {
    return false;
  }
  return (
    before.worktreeRoot === after.worktreeRoot &&
    before.gitDir === after.gitDir &&
    before.branch === after.branch &&
    before.headSha === after.headSha &&
    before.scopePrefix === after.scopePrefix
  );
}

/**
 * Centralized fail-closed gate deciding whether a native-resumed turn that hit a
 * context-overflow error may automatically retry once in a fresh compacted window.
 */
export function evaluateOverflowAutoRetryEligibility(
  input: OverflowAutoRetryInput,
): OverflowAutoRetryDecision {
  if (!input.isNativeResume) {
    return { allowed: false, reason: "not-native-resume", blockingTools: [] };
  }
  if (input.aborted) {
    return { allowed: false, reason: "aborted", blockingTools: [] };
  }
  if (!input.isOverflowError) {
    return { allowed: false, reason: "not-overflow", blockingTools: [] };
  }
  if (
    !input.beforeTree ||
    !input.midTree ||
    !input.origin ||
    !input.midOrigin ||
    typeof input.origin.scopePrefix !== "string" ||
    typeof input.midOrigin.scopePrefix !== "string"
  ) {
    return { allowed: false, reason: "snapshot-uncertain", blockingTools: [] };
  }
  if (!hasMatchingScopedOrigin(input.origin, input.midOrigin)) {
    return { allowed: false, reason: "origin-changed", blockingTools: [] };
  }
  if (input.beforeTree !== input.midTree) {
    return { allowed: false, reason: "files-modified", blockingTools: [] };
  }
  if (input.toolRecordComplete === false) {
    return { allowed: false, reason: "incomplete-tool-record", blockingTools: [] };
  }

  const calls = input.toolCalls ?? [];
  const unsafeTools = calls.filter((tc) => !isStrictlyReadOnlyToolCall(tc));
  if (unsafeTools.length > 0) {
    return {
      allowed: false,
      reason: "unsafe-tool-call",
      blockingTools: Array.from(new Set(unsafeTools.map((tc) => tc.name).filter(Boolean))),
    };
  }
  const incompleteTools = calls.filter((tc) => tc.status !== "done");
  if (incompleteTools.length > 0) {
    return {
      allowed: false,
      reason: "incomplete-tool-call",
      blockingTools: Array.from(new Set(incompleteTools.map((tc) => tc.name).filter(Boolean))),
    };
  }

  return { allowed: true, blockingTools: [] };
}

export function isContextOverflowError(text?: string): boolean {
  if (!text) return false;
  return CONTEXT_OVERFLOW_ERROR_RE.test(text);
}

export function resolveAutoCompactCeiling(
  prefs: AppPreferences,
  contextWindow?: number,
): number {
  if (prefs.autoCompactThresholdTokens > 0) {
    return prefs.autoCompactThresholdTokens;
  }
  const pct = prefs.autoCompactWindowPercent ?? 85;
  if (pct <= 0) return 0;
  const modelWindow = contextWindow ?? 200_000;
  return Math.round((modelWindow * Math.min(98, Math.max(50, pct))) / 100);
}

export interface TurnCostGuardEvalInput {
  prefs: AppPreferences;
  usage: UsageStats | undefined;
  agentId: AgentId;
  isFreeModel: boolean;
}

/**
 * Pure per-turn real-time Cost Guard and Doom-Loop state tracker:
 * - Tracks consecutive tool failures, identical repeated tool calls, and repeated plain-text lines.
 * - Evaluates billable-weighted effective token ceilings (exempting Free-tier models) and step caps.
 */
export class TurnCostGuard {
  private consecutiveToolErrors = 0;
  private lastToolSig = "";
  private repeatedToolCount = 0;
  private lastTextLineSig = "";
  private repeatedTextLineCount = 0;
  private readonly seenToolIds = new Set<string>();
  private readonly settledToolIds = new Set<string>();

  reset(): void {
    this.consecutiveToolErrors = 0;
    this.lastToolSig = "";
    this.repeatedToolCount = 0;
    this.lastTextLineSig = "";
    this.repeatedTextLineCount = 0;
    this.seenToolIds.clear();
    this.settledToolIds.clear();
  }

  observeTextDelta(text: string): void {
    if (this.seenToolIds.size > 0) return;
    // Real-time doom-loop guard for plain-text streaming CLIs (e.g. Devin `--print`)
    // that do not emit structured per-step tool/usage events until exit.
    for (const rawLine of text.split(/\r?\n/)) {
      const norm = rawLine.trim().replace(/\s+/g, " ");
      if (norm.length < 24 || !/[A-Za-z0-9\u4e00-\u9fff]/.test(norm)) continue;
      const sig = norm.slice(0, 140);
      if (sig === this.lastTextLineSig) {
        this.repeatedTextLineCount += 1;
        if (this.repeatedTextLineCount >= DOOM_LOOP_REPEATED_CALL_LIMIT) {
          break;
        }
      } else {
        this.lastTextLineSig = sig;
        this.repeatedTextLineCount = 1;
      }
    }
  }

  observeToolCall(toolCall: ToolCallItem): void {
    this.seenToolIds.add(toolCall.id);
    // Evaluate identical-call doom loops using the merged tool call (after name/input/summary
    // from earlier `running` frames are preserved on `tool_result` updates such as Claude/Qoder).
    if (
      (toolCall.status === "done" || toolCall.status === "error") &&
      !this.settledToolIds.has(toolCall.id)
    ) {
      this.settledToolIds.add(toolCall.id);
      const rawArg = (toolCall.input ?? toolCall.summary ?? "").trim();
      if (rawArg.length > 0 && rawArg !== toolCall.name) {
        const sig = `${toolCall.name}:${rawArg.slice(0, 160)}`;
        if (sig === this.lastToolSig) {
          this.repeatedToolCount += 1;
        } else {
          this.lastToolSig = sig;
          this.repeatedToolCount = 1;
        }
      } else {
        this.lastToolSig = "";
        this.repeatedToolCount = 0;
      }
      if (toolCall.status === "error") {
        this.consecutiveToolErrors += 1;
      } else {
        this.consecutiveToolErrors = 0;
      }
    }
  }

  evaluate(input: TurnCostGuardEvalInput): string | null {
    const { prefs, usage, agentId, isFreeModel } = input;
    if (!prefs.costGuardEnabled) return null;

    const billableTokens = computeEffectiveBillableTokens(usage, agentId);
    const apiSteps = usage?.apiCalls ?? 0;
    // Prefer exact LLM API step count when emitted; only fall back to tool count for CLIs
    // (e.g. Codex) that emit usage once at turn.completed so parallel read_file bursts don't multiply steps.
    const observedSteps = apiSteps > 0 ? apiSteps : this.seenToolIds.size;

    if (this.consecutiveToolErrors >= DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT) {
      return `检测到工具连续失败 ${this.consecutiveToolErrors} 次，已触发防重试死循环熔断并暂停以防空转消耗。请检查权限模式或错误信息后再继续。`;
    }
    if (this.repeatedToolCount >= DOOM_LOOP_REPEATED_CALL_LIMIT) {
      return `检测到模型连续 ${this.repeatedToolCount} 次重复调用相同工具操作，已触发防死循环熔断并暂停以防空转消耗。`;
    }
    if (this.repeatedTextLineCount >= DOOM_LOOP_REPEATED_CALL_LIMIT) {
      return `检测到模型连续 ${this.repeatedTextLineCount} 次输出完全相同的重复状态，已触发防死循环熔断并暂停以防空转消耗。`;
    }
    if (
      !isFreeModel &&
      !usage?.turnUsageUnknown &&
      prefs.maxCumulativeTokensPerTurn > 0 &&
      billableTokens >= prefs.maxCumulativeTokensPerTurn
    ) {
      return `单轮估算加权用量已达 ~${formatTokensCompact(billableTokens)} tokens（按缓存读 0.1x 本地固定权重折算，预警上限 ${formatTokensCompact(prefs.maxCumulativeTokensPerTurn)}，非官方订阅剩余额度），已暂停长任务。工作区修改已保留，可在「设置 → 防护与常规」调高或关闭上限。`;
    }
    if (prefs.maxStepsPerTurn > 0 && observedSteps >= prefs.maxStepsPerTurn) {
      return `单轮已执行 ${observedSteps} 步（安全网上限 ${prefs.maxStepsPerTurn} 步），已暂停以防失控循环。工作区修改已保留，可继续追问或在「设置 → 防护与常规」调高上限。`;
    }
    return null;
  }
}
