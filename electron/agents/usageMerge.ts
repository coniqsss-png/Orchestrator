import type { AgentId, SessionUsageSnapshot, UsageStats } from "../../shared/types";
import {
  computeStepPromptTokens,
  computeStepTotalTokens,
  usesUncachedInputSemantics,
} from "../../shared/usage";

export interface AuxiliaryUsageOverhead {
  totalTokens: number;
  billableTokens: number;
}

export type RawSessionSnapshot = NonNullable<UsageStats["sessionSnapshot"]>;

export interface MergeIncomingUsageParams {
  prev: UsageStats | undefined;
  incoming: UsageStats;
  agentId: AgentId;
  sawRequestScopeUsage: boolean;
  baselineSnapshot: SessionUsageSnapshot | undefined;
  currentSessionId: string | undefined;
  wasResumedSession: boolean;
}

export interface MergeIncomingUsageResult {
  next: UsageStats;
  sawRequestScopeUsage: boolean;
  sessionSnapshot?: RawSessionSnapshot;
}

export function computeSessionSnapshotDelta(
  current: RawSessionSnapshot,
  baseline: SessionUsageSnapshot | undefined,
  currentSessionId: string | undefined,
  wasResumedSession: boolean,
  agentId: AgentId,
): UsageStats {
  const uncached = usesUncachedInputSemantics(
    {
      inputTokens: current.inputTokens,
      outputTokens: current.outputTokens,
      cacheReadTokens: current.cacheReadTokens,
      cacheWriteTokens: current.cacheWriteTokens,
      totalTokens: current.totalTokens,
    },
    agentId,
    false,
  );

  // Case 1: Brand-new native session (not `--resume`), baseline is genuinely 0
  if (!wasResumedSession) {
    const cumIn = current.inputTokens;
    const cumOut = current.outputTokens;
    const cumCr = current.cacheReadTokens;
    const cumCw = current.cacheWriteTokens;
    const cumTotal =
      current.totalTokens ??
      (cumIn !== undefined || cumOut !== undefined
        ? (cumIn ?? 0) + (cumOut ?? 0) + (uncached ? (cumCr ?? 0) + (cumCw ?? 0) : 0)
        : undefined);
    return {
      scope: "turn-cumulative",
      ...(cumIn !== undefined ? { cumulativeInputTokens: cumIn } : {}),
      ...(cumOut !== undefined ? { cumulativeOutputTokens: cumOut } : {}),
      ...(cumCr !== undefined ? { cumulativeCacheReadTokens: cumCr } : {}),
      ...(cumCw !== undefined ? { cumulativeCacheWriteTokens: cumCw } : {}),
      ...(cumTotal !== undefined ? { cumulativeTotalTokens: cumTotal } : {}),
      sessionSnapshot: current,
    };
  }

  // Case 2: Resumed session with a reliable prior snapshot for the EXACT SAME native sessionId
  if (baseline && currentSessionId && baseline.sessionId === currentSessionId) {
    const isMonotonic =
      (current.inputTokens === undefined ||
        baseline.inputTokens === undefined ||
        current.inputTokens >= baseline.inputTokens) &&
      (current.outputTokens === undefined ||
        baseline.outputTokens === undefined ||
        current.outputTokens >= baseline.outputTokens) &&
      (current.cacheReadTokens === undefined ||
        baseline.cacheReadTokens === undefined ||
        current.cacheReadTokens >= baseline.cacheReadTokens) &&
      (current.cacheWriteTokens === undefined ||
        baseline.cacheWriteTokens === undefined ||
        current.cacheWriteTokens >= baseline.cacheWriteTokens) &&
      (current.totalTokens === undefined ||
        baseline.totalTokens === undefined ||
        current.totalTokens >= baseline.totalTokens);

    if (isMonotonic) {
      const dIn =
        current.inputTokens !== undefined && baseline.inputTokens !== undefined
          ? current.inputTokens - baseline.inputTokens
          : undefined;
      const dOut =
        current.outputTokens !== undefined && baseline.outputTokens !== undefined
          ? current.outputTokens - baseline.outputTokens
          : undefined;
      const dCr =
        current.cacheReadTokens !== undefined && baseline.cacheReadTokens !== undefined
          ? current.cacheReadTokens - baseline.cacheReadTokens
          : undefined;
      const dCw =
        current.cacheWriteTokens !== undefined && baseline.cacheWriteTokens !== undefined
          ? current.cacheWriteTokens - baseline.cacheWriteTokens
          : undefined;
      const dTotal =
        current.totalTokens !== undefined && baseline.totalTokens !== undefined
          ? current.totalTokens - baseline.totalTokens
          : dIn !== undefined || dOut !== undefined
            ? (dIn ?? 0) + (dOut ?? 0) + (uncached ? (dCr ?? 0) + (dCw ?? 0) : 0)
            : undefined;

      if (dTotal !== undefined || dIn !== undefined || dOut !== undefined) {
        return {
          scope: "turn-cumulative",
          ...(dIn !== undefined ? { cumulativeInputTokens: dIn } : {}),
          ...(dOut !== undefined ? { cumulativeOutputTokens: dOut } : {}),
          ...(dCr !== undefined ? { cumulativeCacheReadTokens: dCr } : {}),
          ...(dCw !== undefined ? { cumulativeCacheWriteTokens: dCw } : {}),
          ...(dTotal !== undefined ? { cumulativeTotalTokens: dTotal } : {}),
          sessionSnapshot: current,
        };
      }
    }
  }

  // Case 3: Resumed session with no reliable baseline -> mark turn consumption unknown, never double-count history
  return {
    scope: "session-cumulative",
    turnUsageUnknown: true,
    sessionSnapshot: current,
  };
}

export function mergeIncomingUsage(params: MergeIncomingUsageParams): MergeIncomingUsageResult {
  const {
    prev,
    incoming,
    agentId,
    sawRequestScopeUsage,
    baselineSnapshot,
    currentSessionId,
    wasResumedSession,
  } = params;

  // 1. Conversation/session-cumulative snapshot (e.g. Antigravity `result.usage`, Devin `final_metrics`)
  if (incoming.scope === "session-cumulative" && incoming.sessionSnapshot) {
    const snap = incoming.sessionSnapshot;
    if (sawRequestScopeUsage && prev) {
      return {
        next: { ...prev, sessionSnapshot: snap },
        sawRequestScopeUsage: true,
        sessionSnapshot: snap,
      };
    }
    const resolved = computeSessionSnapshotDelta(
      snap,
      baselineSnapshot,
      currentSessionId,
      wasResumedSession,
      agentId,
    );
    return {
      next: resolved,
      sawRequestScopeUsage: false,
      sessionSnapshot: snap,
    };
  }

  // 2. Authoritative turn-cumulative summary (Codex `turn.completed`, ZCode, Claude/Qoder `result`, Devin ATIF steps)
  const isTurnCumulative =
    incoming.scope === "turn-cumulative" ||
    (incoming.scope === undefined &&
      (incoming.cumulativeTotalTokens !== undefined || incoming.apiCalls !== undefined));

  if (isTurnCumulative) {
    if (sawRequestScopeUsage && prev) {
      // Keep last individual request's trusted context occupancy & per-request cache coverage,
      // while adopting authoritative turn-cumulative totals without zero-filling missing cache fields.
      return {
        next: {
          ...prev,
          scope: prev.scope ?? "request",
          ...(prev.contextTokens !== undefined ? { contextTokens: prev.contextTokens } : {}),
          cumulativeInputTokens: incoming.cumulativeInputTokens ?? prev.cumulativeInputTokens,
          cumulativeOutputTokens: incoming.cumulativeOutputTokens ?? prev.cumulativeOutputTokens,
          ...(incoming.cumulativeCacheReadTokens !== undefined ||
          prev.cumulativeCacheReadTokens !== undefined
            ? {
                cumulativeCacheReadTokens:
                  incoming.cumulativeCacheReadTokens ?? prev.cumulativeCacheReadTokens,
              }
            : {}),
          ...(incoming.cumulativeCacheWriteTokens !== undefined ||
          prev.cumulativeCacheWriteTokens !== undefined
            ? {
                cumulativeCacheWriteTokens:
                  incoming.cumulativeCacheWriteTokens ?? prev.cumulativeCacheWriteTokens,
              }
            : {}),
          cumulativeTotalTokens: incoming.cumulativeTotalTokens ?? prev.cumulativeTotalTokens,
          ...(incoming.apiCalls !== undefined || prev.apiCalls !== undefined
            ? { apiCalls: Math.max(incoming.apiCalls ?? 0, prev.apiCalls ?? 0) }
            : {}),
          ...(incoming.completedToolCalls !== undefined || prev.completedToolCalls !== undefined
            ? { completedToolCalls: incoming.completedToolCalls ?? prev.completedToolCalls }
            : {}),
        },
        sawRequestScopeUsage: true,
      };
    }
    return {
      next: incoming,
      sawRequestScopeUsage: false,
    };
  }

  // 3. Single LLM request (`scope: "request"` or legacy per-step usage)
  const stepIn = incoming.inputTokens ?? 0;
  const stepOut = incoming.outputTokens ?? 0;
  const stepTotal = computeStepTotalTokens(incoming, agentId);
  const stepContextTokens = incoming.contextTokens ?? (stepTotal > 0 ? stepTotal : undefined);
  const stepPromptTokens = computeStepPromptTokens(incoming, agentId);
  const hasStepCache =
    incoming.cacheReadTokens !== undefined || incoming.cacheWriteTokens !== undefined;

  const prevCalls = prev?.apiCalls ?? (prev && sawRequestScopeUsage ? 1 : 0);
  const prevCumIn = prev?.cumulativeInputTokens ?? (sawRequestScopeUsage ? prev?.inputTokens ?? 0 : 0);
  const prevCumOut =
    prev?.cumulativeOutputTokens ?? (sawRequestScopeUsage ? prev?.outputTokens ?? 0 : 0);
  const prevCumTotal =
    prev?.cumulativeTotalTokens ??
    (prev && sawRequestScopeUsage ? computeStepTotalTokens(prev, agentId) : 0);

  // Never zero-fill unreported cache fields: keep undefined until explicitly reported by the CLI.
  const nextCumCacheRead =
    prev?.cumulativeCacheReadTokens !== undefined || incoming.cacheReadTokens !== undefined
      ? (prev?.cumulativeCacheReadTokens ?? 0) + (incoming.cacheReadTokens ?? 0)
      : undefined;
  const nextCumCacheWrite =
    prev?.cumulativeCacheWriteTokens !== undefined || incoming.cacheWriteTokens !== undefined
      ? (prev?.cumulativeCacheWriteTokens ?? 0) + (incoming.cacheWriteTokens ?? 0)
      : undefined;

  const prevCacheCalls = prev?.cacheReportedCalls ?? 0;
  const prevCachePrompt = prev?.cacheReportedPromptTokens ?? 0;
  const prevCacheRead = prev?.cacheReportedReadTokens ?? 0;
  const nextCacheCalls = hasStepCache ? prevCacheCalls + 1 : prevCacheCalls;
  const nextCachePrompt = hasStepCache ? prevCachePrompt + stepPromptTokens : prevCachePrompt;
  const nextCacheRead = hasStepCache
    ? prevCacheRead + (incoming.cacheReadTokens ?? 0)
    : prevCacheRead;

  return {
    next: {
      scope: "request",
      ...(stepContextTokens !== undefined ? { contextTokens: stepContextTokens } : {}),
      ...(incoming.inputTokens !== undefined ? { inputTokens: incoming.inputTokens } : {}),
      ...(incoming.outputTokens !== undefined ? { outputTokens: incoming.outputTokens } : {}),
      totalTokens: stepTotal,
      ...(incoming.cacheReadTokens !== undefined
        ? { cacheReadTokens: incoming.cacheReadTokens }
        : {}),
      ...(incoming.cacheWriteTokens !== undefined
        ? { cacheWriteTokens: incoming.cacheWriteTokens }
        : {}),
      cumulativeInputTokens: prevCumIn + stepIn,
      cumulativeOutputTokens: prevCumOut + stepOut,
      ...(nextCumCacheRead !== undefined ? { cumulativeCacheReadTokens: nextCumCacheRead } : {}),
      ...(nextCumCacheWrite !== undefined ? { cumulativeCacheWriteTokens: nextCumCacheWrite } : {}),
      cumulativeTotalTokens: prevCumTotal + stepTotal,
      apiCalls: prevCalls + 1,
      cacheReportedCalls: nextCacheCalls,
      ...(nextCacheCalls > 0
        ? {
            cacheReportedPromptTokens: nextCachePrompt,
            cacheReportedReadTokens: nextCacheRead,
          }
        : {}),
    },
    sawRequestScopeUsage: true,
  };
}
