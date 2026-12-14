import type { AgentId, Turn, UsageStats } from "./types";

/**
 * Providers where `inputTokens` represents ONLY uncached input tokens
 * (so total prompt tokens = inputTokens + cacheReadTokens + cacheWriteTokens).
 */
const UNCACHED_INPUT_AGENTS = new Set<AgentId>([
  "deepseek-harness",
  "claude-code",
  "qoder",
  "opencode",
  "antigravity",
]);

/**
 * Providers where `inputTokens` already includes `cacheReadTokens`
 * (OpenAI / ZCode / Devin prompt_tokens semantics).
 */
const INCLUSIVE_INPUT_AGENTS = new Set<AgentId>(["zcode", "codex", "devin"]);

export function usesUncachedInputSemantics(
  usage: UsageStats,
  agentId?: AgentId,
  useCumulative = false,
): boolean {
  if (agentId && UNCACHED_INPUT_AGENTS.has(agentId)) return true;
  if (agentId && INCLUSIVE_INPUT_AGENTS.has(agentId)) return false;

  const inp = useCumulative
    ? (usage.cumulativeInputTokens ?? usage.inputTokens ?? 0)
    : (usage.inputTokens ?? 0);
  const cacheRead = useCumulative
    ? (usage.cumulativeCacheReadTokens ?? usage.cacheReadTokens ?? 0)
    : (usage.cacheReadTokens ?? 0);
  const out = useCumulative
    ? (usage.cumulativeOutputTokens ?? usage.outputTokens ?? 0)
    : (usage.outputTokens ?? 0);
  const total = useCumulative
    ? (usage.cumulativeTotalTokens ?? usage.totalTokens ?? 0)
    : (usage.totalTokens ?? 0);

  if (cacheRead > inp) return true;
  if (total > 0 && cacheRead > 0 && total >= inp + cacheRead + out * 0.8) return true;
  return false;
}

/**
 * Computes prompt tokens for a single API request without double-counting `cacheReadTokens`
 * on inclusive-input providers (OpenAI / ZCode / Devin).
 */
export function computeStepPromptTokens(usage: UsageStats, agentId?: AgentId): number {
  const inp = usage.inputTokens ?? 0;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  if (usesUncachedInputSemantics(usage, agentId, false)) {
    return inp + cacheRead + cacheWrite;
  }
  return Math.max(inp, cacheRead);
}

/**
 * Computes accurate total tokens for a single API step without double-counting
 * `cacheReadTokens` on inclusive-input providers (OpenAI / ZCode / Devin).
 */
export function computeStepTotalTokens(usage: UsageStats, agentId?: AgentId): number {
  if (typeof usage.totalTokens === "number" && usage.totalTokens > 0) {
    return usage.totalTokens;
  }
  const out = usage.outputTokens ?? 0;
  const prompt = computeStepPromptTokens(usage, agentId);
  return prompt + out;
}

function clampToWindow(tokens: number, maxContextWindow?: number): number {
  return maxContextWindow && maxContextWindow > 0 ? Math.min(tokens, maxContextWindow) : tokens;
}

/**
 * Returns the TRUSTED active context window occupancy for a turn, or `null` when unknown.
 *
 * Design invariant: NEVER guess active context occupancy from turn-cumulative or
 * session-cumulative sums (e.g. Codex `turn.completed`, ZCode summary, or Antigravity
 * `result.usage`). Better to report `null` ("未知") than to trigger premature compaction
 * and discard a healthy native CLI session.
 */
export function computeContextWindowTokens(
  usage?: UsageStats,
  agentId?: AgentId,
  maxContextWindow?: number,
): number | null {
  if (!usage) return null;

  // 1. Explicit trusted active context occupancy (from single-request step or provider field)
  if (
    typeof usage.contextTokens === "number" &&
    Number.isFinite(usage.contextTokens) &&
    usage.contextTokens > 0
  ) {
    return clampToWindow(Math.round(usage.contextTokens), maxContextWindow);
  }

  // 2. Cumulative-only or unknown scopes without explicit `contextTokens` -> strictly unknown
  if (
    usage.turnUsageUnknown ||
    usage.scope === "turn-cumulative" ||
    usage.scope === "session-cumulative"
  ) {
    return null;
  }

  // 3. Explicit single-request scope -> step total is trusted active context occupancy
  if (usage.scope === "request") {
    const stepTotal = computeStepTotalTokens(usage, agentId);
    return stepTotal > 0 ? clampToWindow(stepTotal, maxContextWindow) : null;
  }

  // 4. Legacy persisted records (no `scope` field):
  // Codex & ZCode only emit turn-cumulative totals, so never treat them as active context occupancy.
  if (agentId === "codex" || agentId === "zcode") {
    return null;
  }
  const isLegacySummaryOnlyCumulative =
    (usage.apiCalls ?? 1) > 1 &&
    usage.cumulativeInputTokens !== undefined &&
    usage.inputTokens === usage.cumulativeInputTokens;
  if (isLegacySummaryOnlyCumulative) {
    return null;
  }

  const rawStepTotal = computeStepTotalTokens(usage, agentId);
  return rawStepTotal > 0 ? clampToWindow(rawStepTotal, maxContextWindow) : null;
}

export type TurnUsageCompleteness = "full" | "partial" | "unknown";

function computeTurnMainTokens(usage?: UsageStats, agentId?: AgentId): number | null {
  if (!usage) return null;
  if (usage.turnUsageUnknown) return null;
  if (usage.scope === "session-cumulative" && usage.cumulativeTotalTokens === undefined) {
    return null;
  }
  const base =
    usage.cumulativeTotalTokens ??
    (usage.cumulativeInputTokens !== undefined || usage.cumulativeOutputTokens !== undefined
      ? (usage.cumulativeInputTokens ?? 0) +
        (usage.cumulativeOutputTokens ?? 0) +
        (usesUncachedInputSemantics(usage, agentId, true)
          ? (usage.cumulativeCacheReadTokens ?? 0) + (usage.cumulativeCacheWriteTokens ?? 0)
          : 0)
      : computeStepTotalTokens(usage, agentId));
  return base > 0 ? base : null;
}

/**
 * Classifies how completely a turn's token usage was observed:
 * - "full": the main turn reported known token usage (plus any optional auxiliary overhead).
 * - "partial": only auxiliary overhead (compaction summary / failed retry attempt) is known,
 *   while the main turn's own usage is unknown/unreported.
 * - "unknown": neither main turn usage nor auxiliary overhead is known.
 */
export function getTurnUsageCompleteness(
  usage?: UsageStats,
  agentId?: AgentId,
): TurnUsageCompleteness {
  if (!usage) return "unknown";
  if (computeTurnMainTokens(usage, agentId) !== null) return "full";
  if ((usage.auxiliaryTotalTokens ?? 0) > 0) return "partial";
  return "unknown";
}

/**
 * Computes total tokens consumed during this turn (including auxiliary overhead from
 * auto-compaction summary or overflow retry attempts), or `null` when turn usage is unknown.
 */
export function computeTurnTotalTokens(usage?: UsageStats, agentId?: AgentId): number | null {
  if (!usage) return null;
  const aux = usage.auxiliaryTotalTokens ?? 0;
  const main = computeTurnMainTokens(usage, agentId);
  if (main === null) {
    return aux > 0 ? aux : null;
  }
  return main + aux;
}

export interface CacheHitStats {
  hitRate: number;
  cacheReadTokens: number;
  totalPromptTokens: number;
  isLowCache: boolean;
  /** Number of LLM requests in this turn that explicitly reported cache telemetry. */
  reportedCalls?: number;
  /** Total observed LLM requests in this turn (when reported). */
  totalCalls?: number;
  /** True when only a subset of requests in this turn reported cache telemetry. */
  isPartialCoverage?: boolean;
}

/**
 * Estimates weighted usage tokens by weighting KV-cache reads at 0.1x,
 * uncached inputs at 1.0x, cache writes at 1.25x, and outputs at 3.0x.
 * Includes auxiliary overhead (compaction summary / pre-retry attempt) when present.
 * Returns 0 when turn consumption is unknown (e.g. session-cumulative without baseline).
 */
export function computeEffectiveBillableTokens(
  usage?: UsageStats,
  agentId?: AgentId,
): number {
  if (!usage) return 0;
  const auxBillable = usage.auxiliaryBillableTokens ?? 0;

  if (usage.turnUsageUnknown) {
    return auxBillable;
  }
  if (usage.scope === "session-cumulative" && usage.cumulativeTotalTokens === undefined) {
    return auxBillable;
  }

  const useCumulative =
    usage.scope === "turn-cumulative" ||
    usage.cumulativeTotalTokens !== undefined ||
    usage.cumulativeInputTokens !== undefined ||
    usage.cumulativeOutputTokens !== undefined;
  const inp = useCumulative
    ? (usage.cumulativeInputTokens ?? usage.inputTokens ?? 0)
    : (usage.inputTokens ?? 0);
  const out = useCumulative
    ? (usage.cumulativeOutputTokens ?? usage.outputTokens ?? 0)
    : (usage.outputTokens ?? 0);
  const cacheRead = useCumulative
    ? (usage.cumulativeCacheReadTokens ?? usage.cacheReadTokens ?? 0)
    : (usage.cacheReadTokens ?? 0);
  const cacheWrite = useCumulative
    ? (usage.cumulativeCacheWriteTokens ?? usage.cacheWriteTokens ?? 0)
    : (usage.cacheWriteTokens ?? 0);

  const uncachedSemantics = usesUncachedInputSemantics(usage, agentId, useCumulative);
  const uncachedInput = uncachedSemantics ? inp : Math.max(0, inp - cacheRead);
  return Math.round(uncachedInput + cacheRead * 0.1 + cacheWrite * 1.25 + out * 3) + auxBillable;
}

/**
 * Computes KV-cache hit rate for a turn while strictly distinguishing:
 * - Unreported / missing cache telemetry -> returns `null` ("未知")
 * - Explicitly reported `0` cached tokens -> returns `{ hitRate: 0, ... }` ("0%")
 * - Mixed multi-request turns -> aggregates ONLY the requests that explicitly reported cache telemetry
 *   and annotates `reportedCalls / totalCalls` coverage.
 */
export function computeCacheHitStats(
  usage?: UsageStats,
  agentId?: AgentId,
): CacheHitStats | null {
  if (!usage || usage.turnUsageUnknown) return null;
  if (usage.scope === "session-cumulative" && usage.cumulativeTotalTokens === undefined) {
    return null;
  }

  // Some CLIs only report cache telemetry in the final, authoritative turn summary
  // (including cold cache-creation turns that report only cumulativeCacheWriteTokens).
  // Use that summary only when no step reported cache data. Preserve partial coverage otherwise.
  const summaryOnly =
    usage.cacheReportedCalls === 0 &&
    usage.cumulativeInputTokens !== undefined &&
    (usage.cumulativeCacheReadTokens !== undefined ||
      usage.cumulativeCacheWriteTokens !== undefined);
  if (usage.cacheReportedCalls !== undefined && !summaryOnly) {
    if (
      usage.cacheReportedCalls <= 0 ||
      usage.cacheReportedPromptTokens === undefined ||
      usage.cacheReportedPromptTokens <= 0
    ) {
      return null;
    }
    const cacheRead = usage.cacheReportedReadTokens ?? 0;
    const totalPrompt = usage.cacheReportedPromptTokens;
    const hitRate = Math.max(0, Math.min(1, cacheRead / totalPrompt));
    const reportedCalls = usage.cacheReportedCalls;
    const totalCalls = Math.max(reportedCalls, usage.apiCalls ?? reportedCalls);
    const isPartialCoverage = totalCalls > reportedCalls;
    // Never trigger a whole-turn "low cache" conclusion when only a subset of requests reported cache telemetry
    const isLowCache =
      !isPartialCoverage && reportedCalls >= 3 && totalPrompt >= 15_000 && hitRate < 0.5;
    return {
      hitRate,
      cacheReadTokens: cacheRead,
      totalPromptTokens: totalPrompt,
      isLowCache,
      reportedCalls,
      totalCalls,
      isPartialCoverage,
    };
  }

  const useCumulative =
    summaryOnly ||
    usage.scope === "turn-cumulative" ||
    ((usage.apiCalls ?? 0) > 1 && usage.cumulativeTotalTokens !== undefined);
  const rawCacheRead = useCumulative
    ? (usage.cumulativeCacheReadTokens ?? usage.cacheReadTokens)
    : usage.cacheReadTokens;
  const rawCacheWrite = useCumulative
    ? (usage.cumulativeCacheWriteTokens ?? usage.cacheWriteTokens)
    : usage.cacheWriteTokens;

  // Missing cache fields -> strictly unknown (never zero-fill!)
  if (rawCacheRead === undefined && rawCacheWrite === undefined) {
    return null;
  }

  const inp = useCumulative
    ? (usage.cumulativeInputTokens ?? usage.inputTokens ?? 0)
    : (usage.inputTokens ?? 0);
  const cacheRead = rawCacheRead ?? 0;
  const cacheWrite = rawCacheWrite ?? 0;

  const uncachedSemantics = usesUncachedInputSemantics(usage, agentId, useCumulative);
  const totalPromptTokens = uncachedSemantics
    ? inp + cacheRead + cacheWrite
    : Math.max(inp, cacheRead);

  if (totalPromptTokens <= 0) return null;
  const hitRate = Math.max(0, Math.min(1, cacheRead / totalPromptTokens));
  const observedCalls = summaryOnly ? undefined : usage.apiCalls;
  const isLowCache =
    observedCalls !== undefined && observedCalls >= 3 && totalPromptTokens >= 15_000 && hitRate < 0.5;

  return {
    hitRate,
    cacheReadTokens: cacheRead,
    totalPromptTokens,
    isLowCache,
    ...(observedCalls !== undefined ? { reportedCalls: observedCalls, totalCalls: observedCalls } : {}),
    isPartialCoverage: false,
  };
}

export interface ThreadUsageSummary {
  totalCumulativeTokens: number;
  totalEffectiveBillableTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalPromptTokens: number;
  overallCacheHitRate: number | null;
  /** Estimated percentage of input-token load reduced via upstream KV prefix caching (0..90). */
  cacheSavingsPercent: number | null;
  totalApiCalls: number;
  totalCompletedToolCalls: number;
  /** Number of assistant turns that reported full main-turn token totals. */
  usageReportedTurns: number;
  /** Number of assistant turns where only auxiliary overhead (summary/retry) is known while main turn usage is unknown. */
  usagePartialTurns: number;
  /** Total assistant turns in the thread. */
  totalAssistantTurns: number;
  /** Number of assistant turns that explicitly reported cache telemetry. */
  cacheReportedTurns: number;
  /** Number of observed LLM requests with explicit cache telemetry (for mixed coverage). */
  cacheReportedRequests: number;
  /** Total observed LLM requests across turns that report request count. */
  totalKnownRequests: number;
  /** True when only part of the thread's assistant turns reported token consumption. */
  hasPartialUsageCoverage: boolean;
  /** True when cache hit rate only covers a subset of turns or requests. */
  hasPartialCacheCoverage: boolean;
}

/**
 * Aggregates cumulative token burn, weighted estimated usage (cache read = 0.1x),
 * and overall KV-cache hit rate & coverage across an entire thread.
 * Mixed statistics only aggregate turns/requests that explicitly reported telemetry.
 */
export function computeThreadUsageSummary(turns: Turn[]): ThreadUsageSummary {
  let totalCumulativeTokens = 0;
  let totalEffectiveBillableTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalPromptTokens = 0;
  let totalApiCalls = 0;
  let totalCompletedToolCalls = 0;
  let usageReportedTurns = 0;
  let usagePartialTurns = 0;
  let totalAssistantTurns = 0;
  let cacheReportedTurns = 0;
  let cacheReportedRequests = 0;
  let totalKnownRequests = 0;
  let anyTurnPartialCache = false;

  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    totalAssistantTurns += 1;
    const u = turn.usage;
    if (!u) continue;

    totalCompletedToolCalls += u.completedToolCalls ?? 0;

    const completeness = getTurnUsageCompleteness(u, turn.agentId);
    const turnTotal = computeTurnTotalTokens(u, turn.agentId);
    if (turnTotal !== null && turnTotal > 0) {
      if (completeness === "full") {
        usageReportedTurns += 1;
        totalOutputTokens += u.cumulativeOutputTokens ?? u.outputTokens ?? 0;
      } else if (completeness === "partial") {
        usagePartialTurns += 1;
      }
      totalCumulativeTokens += turnTotal;
      totalEffectiveBillableTokens += computeEffectiveBillableTokens(u, turn.agentId);
    }

    let turnKnownRequests = 0;
    if (typeof u.apiCalls === "number" && u.apiCalls > 0) {
      turnKnownRequests = u.apiCalls;
      totalApiCalls += u.apiCalls;
      totalKnownRequests += u.apiCalls;
    } else if (
      u.scope === "request" ||
      (u.scope === undefined &&
        !u.turnUsageUnknown &&
        turn.agentId !== "codex" &&
        turn.agentId !== "zcode" &&
        computeStepTotalTokens(u, turn.agentId) > 0)
    ) {
      turnKnownRequests = 1;
      totalApiCalls += 1;
      totalKnownRequests += 1;
    }

    const cacheStats = computeCacheHitStats(u, turn.agentId);
    if (cacheStats) {
      cacheReportedTurns += 1;
      totalCacheReadTokens += cacheStats.cacheReadTokens;
      totalPromptTokens += cacheStats.totalPromptTokens;
      if (cacheStats.reportedCalls !== undefined) {
        cacheReportedRequests += cacheStats.reportedCalls;
      } else if (turnKnownRequests > 0) {
        cacheReportedRequests += turnKnownRequests;
      }
      if (cacheStats.isPartialCoverage) {
        anyTurnPartialCache = true;
      }
    }
  }

  const overallCacheHitRate =
    cacheReportedTurns > 0 && totalPromptTokens > 0
      ? Math.min(1, totalCacheReadTokens / totalPromptTokens)
      : null;
  const cacheSavingsPercent =
    overallCacheHitRate !== null && totalCacheReadTokens > 0
      ? Math.round(overallCacheHitRate * 90)
      : null;

  const hasPartialUsageCoverage =
    totalAssistantTurns > 0 &&
    (usagePartialTurns > 0 || (usageReportedTurns > 0 && usageReportedTurns < totalAssistantTurns));
  const hasPartialCacheCoverage =
    cacheReportedTurns > 0 &&
    (anyTurnPartialCache ||
      cacheReportedTurns < Math.max(usageReportedTurns, totalAssistantTurns) ||
      (totalKnownRequests > 0 && cacheReportedRequests < totalKnownRequests));

  return {
    totalCumulativeTokens,
    totalEffectiveBillableTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalPromptTokens,
    overallCacheHitRate,
    cacheSavingsPercent,
    totalApiCalls,
    totalCompletedToolCalls,
    usageReportedTurns,
    usagePartialTurns,
    totalAssistantTurns,
    cacheReportedTurns,
    cacheReportedRequests,
    totalKnownRequests,
    hasPartialUsageCoverage,
    hasPartialCacheCoverage,
  };
}
