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
]);

/**
 * Providers where `inputTokens` already includes `cacheReadTokens`
 * (OpenAI / ZCode / Devin prompt_tokens semantics).
 */
const INCLUSIVE_INPUT_AGENTS = new Set<AgentId>(["zcode", "codex", "devin"]);

function usesUncachedInputSemantics(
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
 * Computes accurate total tokens for a single API step without double-counting
 * `cacheReadTokens` on inclusive-input providers (OpenAI / ZCode / Devin).
 */
export function computeStepTotalTokens(usage: UsageStats, agentId?: AgentId): number {
  if (typeof usage.totalTokens === "number" && usage.totalTokens > 0) {
    return usage.totalTokens;
  }
  const inp = usage.inputTokens ?? 0;
  const out = usage.outputTokens ?? 0;
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;

  if (usesUncachedInputSemantics(usage, agentId, false)) {
    return inp + cacheRead + cacheWrite + out;
  }
  return Math.max(inp, cacheRead) + out;
}

/**
 * Computes the last step's active context window footprint (not cumulative across steps).
 */
export function computeContextWindowTokens(usage?: UsageStats, agentId?: AgentId): number {
  if (!usage) return 0;
  return computeStepTotalTokens(usage, agentId);
}

export interface CacheHitStats {
  hitRate: number;
  cacheReadTokens: number;
  totalPromptTokens: number;
  isLowCache: boolean;
}

/**
 * Estimates billable-equivalent tokens by weighting KV-cache reads at 0.1x (standard ~90% discount),
 * uncached inputs at 1.0x, cache writes at 1.25x, and outputs at 3.0x.
 * Prevents healthy 95%+ cache-hit tasks from tripping billing alarms on inflated raw cached totals.
 */
export function computeEffectiveBillableTokens(
  usage?: UsageStats,
  agentId?: AgentId,
): number {
  if (!usage) return 0;
  const useCumulative =
    (usage.apiCalls ?? 0) > 1 && usage.cumulativeTotalTokens !== undefined;
  const inp = useCumulative
    ? (usage.cumulativeInputTokens ?? 0)
    : (usage.inputTokens ?? 0);
  const out = useCumulative
    ? (usage.cumulativeOutputTokens ?? 0)
    : (usage.outputTokens ?? 0);
  const cacheRead = useCumulative
    ? (usage.cumulativeCacheReadTokens ?? 0)
    : (usage.cacheReadTokens ?? 0);
  const cacheWrite = useCumulative
    ? (usage.cumulativeCacheWriteTokens ?? 0)
    : (usage.cacheWriteTokens ?? 0);

  const uncachedSemantics = usesUncachedInputSemantics(usage, agentId, useCumulative);
  const uncachedInput = uncachedSemantics ? inp : Math.max(0, inp - cacheRead);
  return Math.round(uncachedInput + cacheRead * 0.1 + cacheWrite * 1.25 + out * 3);
}

/**
 * Computes real KV-cache hit rate for a turn (preferring cumulative stats when multi-step).
 * Returns null if prompt tokens are unavailable or zero.
 */
export function computeCacheHitStats(
  usage?: UsageStats,
  agentId?: AgentId,
): CacheHitStats | null {
  if (!usage) return null;
  const useCumulative =
    (usage.apiCalls ?? 0) > 1 && usage.cumulativeTotalTokens !== undefined;
  const inp = useCumulative
    ? (usage.cumulativeInputTokens ?? 0)
    : (usage.inputTokens ?? 0);
  const cacheRead = useCumulative
    ? (usage.cumulativeCacheReadTokens ?? 0)
    : (usage.cacheReadTokens ?? 0);
  const cacheWrite = useCumulative
    ? (usage.cumulativeCacheWriteTokens ?? 0)
    : (usage.cacheWriteTokens ?? 0);

  const uncachedSemantics = usesUncachedInputSemantics(usage, agentId, useCumulative);
  const totalPromptTokens = uncachedSemantics
    ? inp + cacheRead + cacheWrite
    : Math.max(inp, cacheRead);

  if (totalPromptTokens <= 0) return null;
  const hitRate = Math.max(0, Math.min(1, cacheRead / totalPromptTokens));
  const multiStep = (usage.apiCalls ?? 1) >= 3;
  const isLowCache = multiStep && totalPromptTokens >= 15_000 && hitRate < 0.5;

  return {
    hitRate,
    cacheReadTokens: cacheRead,
    totalPromptTokens,
    isLowCache,
  };
}

export interface ThreadUsageSummary {
  totalCumulativeTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalPromptTokens: number;
  overallCacheHitRate: number | null;
  totalApiCalls: number;
}

/**
 * Aggregates real cumulative token burn and overall KV-cache hit rate across an entire thread.
 */
export function computeThreadUsageSummary(turns: Turn[]): ThreadUsageSummary {
  let totalCumulativeTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalPromptTokens = 0;
  let totalApiCalls = 0;

  for (const turn of turns) {
    if (turn.role !== "assistant" || !turn.usage) continue;
    const u = turn.usage;
    const stepTotal = computeStepTotalTokens(u, turn.agentId);
    totalCumulativeTokens += u.cumulativeTotalTokens ?? stepTotal;
    totalOutputTokens += u.cumulativeOutputTokens ?? u.outputTokens ?? 0;
    totalApiCalls += u.apiCalls ?? (stepTotal > 0 ? 1 : 0);

    const cacheStats = computeCacheHitStats(u, turn.agentId);
    if (cacheStats) {
      totalCacheReadTokens += cacheStats.cacheReadTokens;
      totalPromptTokens += cacheStats.totalPromptTokens;
    }
  }

  return {
    totalCumulativeTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalPromptTokens,
    overallCacheHitRate:
      totalPromptTokens > 0 ? Math.min(1, totalCacheReadTokens / totalPromptTokens) : null,
    totalApiCalls,
  };
}
