import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RotateCcw, Sparkles } from "lucide-react";
import type { AgentId, ModelOption, Thread, UsageStats } from "../../shared/types";
import {
  computeCacheHitStats,
  computeContextWindowTokens,
  computeThreadUsageSummary,
} from "../../shared/usage";
import { tryBeginSingleFlight } from "../lib/asyncGuards";
import { useAnimatedPresence } from "../lib/motion";
import { cn, formatCompactTokens } from "../lib/utils";
import { ModelLogoIcon } from "./ModelLogo";

interface ContextWindowIndicatorProps {
  thread: Thread;
  activeModel: ModelOption;
  activeParticipantKey?: string;
  autoCompactWindowPercent?: number;
  autoCompactThresholdTokens?: number;
  compacting?: boolean;
  disabled?: boolean;
  onCompactSession?: () => Promise<void>;
  onClearSession: () => Promise<void>;
}

function recoverLegacyUsage(content: string): UsageStats | undefined {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as { usage?: Record<string, unknown> };
    const u = parsed.usage;
    if (!u || typeof u !== "object") return undefined;
    const inputTokens = typeof u.inputTokens === "number" ? u.inputTokens : undefined;
    const outputTokens = typeof u.outputTokens === "number" ? u.outputTokens : undefined;
    const totalTokens =
      typeof u.totalTokens === "number"
        ? u.totalTokens
        : inputTokens !== undefined && outputTokens !== undefined
          ? inputTokens + outputTokens
          : undefined;
    if (totalTokens === undefined && inputTokens === undefined) return undefined;
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      cacheReadTokens: typeof u.cacheReadTokens === "number" ? u.cacheReadTokens : undefined,
      cacheWriteTokens: typeof u.cacheWriteTokens === "number" ? u.cacheWriteTokens : undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * Resolves the active session ID for the currently selected model/participant.
 * Falls back to legacy `providerSessionIds[agentId]` ONLY when `memberSessionIds`
 * does not already track any per-model session under the same agent — preventing a
 * fresh model under the same CLI (e.g. `devin::claude-sonnet-5.5`) from inheriting
 * a sibling model's session (`devin::swe-2.1`).
 */
export function resolveBoundSessionId(
  thread: Pick<Thread, "agentId" | "memberSessionIds" | "providerSessionIds">,
  activeParticipantKey?: string,
): string | undefined {
  if (activeParticipantKey) {
    const direct = thread.memberSessionIds?.[activeParticipantKey];
    if (direct) return direct;
    const memberMap = thread.memberSessionIds;
    if (memberMap) {
      const prefix = `${thread.agentId}::`;
      for (const [key, value] of Object.entries(memberMap)) {
        if (value && (key === thread.agentId || key.startsWith(prefix))) {
          return undefined;
        }
      }
    }
  }
  return thread.providerSessionIds[thread.agentId];
}

export interface LatestUsageDisplayRows {
  output?: { label: string; tokens: number };
  cacheRead?: { label: string; tokens: number };
}

/**
 * Resolves output and cache-read detail rows for the latest turn in the popover,
 * supporting both single-request fields (`outputTokens`/`cacheReadTokens`) and
 * turn-cumulative CLI fields (`cumulativeOutputTokens`/`cumulativeCacheReadTokens`)
 * with explicit scope labels. Never zero-fills missing telemetry or exposes raw
 * session-cumulative snapshots without a per-turn baseline.
 */
export function resolveLatestUsageDisplayRows(usage?: UsageStats): LatestUsageDisplayRows {
  if (!usage || usage.turnUsageUnknown) return {};
  if (usage.scope === "session-cumulative" && usage.cumulativeTotalTokens === undefined) {
    return {};
  }

  const rows: LatestUsageDisplayRows = {};

  if (typeof usage.outputTokens === "number") {
    rows.output = { label: "末步输出 Tokens", tokens: usage.outputTokens };
  } else if (typeof usage.cumulativeOutputTokens === "number") {
    rows.output = { label: "本轮累计输出", tokens: usage.cumulativeOutputTokens };
  }

  if (typeof usage.cacheReadTokens === "number") {
    if (usage.cacheReadTokens > 0) {
      rows.cacheRead = { label: "末步缓存读取", tokens: usage.cacheReadTokens };
    }
  } else if (
    typeof usage.cumulativeCacheReadTokens === "number" &&
    usage.cumulativeCacheReadTokens > 0
  ) {
    const partialSuffix =
      typeof usage.cacheReportedCalls === "number" &&
      typeof usage.apiCalls === "number" &&
      usage.apiCalls > usage.cacheReportedCalls
        ? ` (仅覆盖 ${usage.cacheReportedCalls}/${usage.apiCalls})`
        : "";
    rows.cacheRead = {
      label: `本轮累计缓存读${partialSuffix}`,
      tokens: usage.cumulativeCacheReadTokens,
    };
  }

  return rows;
}

export function canClearContextSession(options: {
  disabled?: boolean;
  compacting?: boolean;
  clearing?: boolean;
}): boolean {
  return !options.disabled && !options.compacting && !options.clearing;
}

export const ContextWindowIndicator = memo(function ContextWindowIndicator({
  thread,
  activeModel,
  activeParticipantKey,
  autoCompactWindowPercent = 85,
  autoCompactThresholdTokens = 0,
  compacting = false,
  disabled,
  onCompactSession,
  onClearSession,
}: ContextWindowIndicatorProps) {
  const [open, setOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const presence = useAnimatedPresence(open, 130);
  const containerRef = useRef<HTMLDivElement>(null);
  const clearingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const boundSessionId = resolveBoundSessionId(thread, activeParticipantKey);
  const pendingCompaction = Boolean(
    activeParticipantKey
      ? thread.memberPendingCompaction?.[activeParticipantKey]
      : thread.memberPendingCompaction?.[thread.agentId],
  );
  const contextWindow = activeModel.contextWindow ?? 200_000;

  const { latestTurnInfo, hasParticipantHistoricalUsage } = useMemo<{
    latestTurnInfo: { usage: UsageStats; agentId?: AgentId } | undefined;
    hasParticipantHistoricalUsage: boolean;
  }>(() => {
    let latest: { usage: UsageStats; agentId?: AgentId } | undefined;
    let sessionBroken = false;
    let hasHistorical = false;
    for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
      const turn = thread.turns[i];
      if (turn.role !== "assistant" || turn.parallelWorktree) continue;
      const matchesParticipant = activeParticipantKey
        ? turn.memberId === activeParticipantKey ||
          (!turn.memberId && turn.agentId === thread.agentId)
        : turn.agentId === thread.agentId;
      if (!matchesParticipant) continue;
      const usage = turn.usage ?? recoverLegacyUsage(turn.content);
      if (usage) {
        hasHistorical = true;
      }
      if (!sessionBroken && !latest) {
        if (turn.providerSessionId && boundSessionId !== turn.providerSessionId) {
          sessionBroken = true;
        } else if (usage) {
          latest = { usage, agentId: turn.agentId };
        }
      }
      if (hasHistorical && (latest || sessionBroken)) {
        break;
      }
    }
    return { latestTurnInfo: latest, hasParticipantHistoricalUsage: hasHistorical };
  }, [thread.turns, thread.agentId, activeParticipantKey, boundSessionId]);

  const latestUsage = latestTurnInfo?.usage;
  const latestUsageRows = useMemo(
    () => resolveLatestUsageDisplayRows(latestUsage),
    [latestUsage],
  );
  const trustedUsedTokens = computeContextWindowTokens(
    latestUsage,
    latestTurnInfo?.agentId ?? thread.agentId,
    contextWindow,
  );
  const isContextUnknown = trustedUsedTokens === null && Boolean(latestUsage || boundSessionId);
  const usedTokens = trustedUsedTokens ?? 0;
  const latestCacheStats = useMemo(
    () => computeCacheHitStats(latestUsage, latestTurnInfo?.agentId ?? thread.agentId),
    [latestUsage, latestTurnInfo?.agentId, thread.agentId],
  );
  const threadSummary = useMemo(
    () => (presence.mounted ? computeThreadUsageSummary(thread.turns) : null),
    [presence.mounted, thread.turns],
  );

  const ratio =
    trustedUsedTokens !== null && contextWindow > 0
      ? Math.min(1, trustedUsedTokens / contextWindow)
      : 0;
  const percent = ratio * 100;
  const percentText = isContextUnknown
    ? "未知"
    : percent === 0
      ? "0%"
      : percent < 1
        ? "<1%"
        : `${Math.round(percent)}%`;
  const detailPercentText =
    pendingCompaction && !boundSessionId && !latestUsage
      ? "摘要就绪"
      : isContextUnknown
        ? "未知"
        : percent === 0
          ? "0%"
          : percent < 0.1
            ? "<0.1%"
            : `${percent.toFixed(1)}%`;

  const autoCompactCeiling =
    autoCompactThresholdTokens > 0
      ? autoCompactThresholdTokens
      : autoCompactWindowPercent > 0
        ? Math.round((contextWindow * autoCompactWindowPercent) / 100)
        : 0;
  const highWaterTokens =
    autoCompactCeiling > 0 ? autoCompactCeiling * 0.9 : contextWindow * 0.85;
  const isHighWater = trustedUsedTokens !== null && trustedUsedTokens >= highWaterTokens;

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const usageTone =
    ratio >= 0.9 ? "rose" : ratio >= 0.75 || isHighWater ? "amber" : "brand";
  const usageStrokeClass =
    usageTone === "rose"
      ? "text-rose-500"
      : usageTone === "amber"
        ? "text-amber-500"
        : "text-brand-500";
  const usageBarClass =
    usageTone === "rose"
      ? "bg-rose-500"
      : usageTone === "amber"
        ? "bg-amber-500"
        : "bg-brand-500";

  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - ratio);

  const allowClearSession = canClearContextSession({ disabled, compacting, clearing });

  const handleClearSession = async () => {
    if (!allowClearSession || !tryBeginSingleFlight(clearingRef)) return;
    setClearing(true);
    setOpen(false);
    try {
      await onClearSession();
    } catch {
      // Error surfaced by parent banner
    } finally {
      clearingRef.current = false;
      if (mountedRef.current) {
        setClearing(false);
      }
    }
  };

  if (
    !compacting &&
    !pendingCompaction &&
    !boundSessionId &&
    !hasParticipantHistoricalUsage &&
    usedTokens === 0 &&
    !isContextUnknown
  ) {
    return null;
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={
          compacting
            ? "正在压缩上下文"
            : pendingCompaction
              ? "上下文摘要已就绪"
              : `上下文占用：${percentText}`
        }
        title={
          compacting
            ? "正在由模型提炼高密度工程状态摘要…"
            : pendingCompaction
              ? "智能工程摘要已就绪：下条消息将在全新低消耗窗口无缝续接（点击查看本会话累计用量）"
              : isContextUnknown
                ? `上下文占用：未知（该 CLI 仅上报累计用量，将继续复用原会话）${
                    latestCacheStats
                      ? ` · 缓存命中 ${Math.round(latestCacheStats.hitRate * 100)}%`
                      : ""
                  }`
                : `上下文窗口：${formatCompactTokens(usedTokens)} / ${formatCompactTokens(contextWindow)}${
                    latestCacheStats
                      ? ` · 缓存命中 ${Math.round(latestCacheStats.hitRate * 100)}%`
                      : ""
                  }`
        }
        className={cn(
          "inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11.5px] transition-colors hover:bg-zinc-100 hover:text-zinc-900",
          compacting
            ? "font-medium text-brand-600"
            : pendingCompaction
              ? "font-medium text-emerald-600"
              : isHighWater
                ? "font-medium text-amber-600"
                : "text-zinc-400",
        )}
      >
        {compacting ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500" />
        ) : pendingCompaction ? (
          <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
        ) : (
          <svg className="h-3.5 w-3.5 -rotate-90" viewBox="0 0 16 16" aria-hidden="true">
            <circle
              cx="8"
              cy="8"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              className="text-zinc-200"
            />
            <circle
              cx="8"
              cy="8"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
              className={`${usageStrokeClass} transition-[stroke-dashoffset] duration-300`}
            />
          </svg>
        )}
        {(compacting || pendingCompaction || isContextUnknown || isHighWater || percent >= 40) && (
          <span className="tabular-nums">
            {compacting ? "压缩中" : pendingCompaction ? "摘要就绪" : percentText}
          </span>
        )}
      </button>

      {presence.mounted && (
        <div
          className={cn(
            "gpu-layer absolute right-0 bottom-full z-40 mb-2 w-72 origin-bottom-right rounded-xl border border-zinc-200/70 bg-white p-3.5 shadow-pop",
            presence.stage === "enter" ? "animate-pop-in" : "pointer-events-none animate-pop-out",
          )}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-zinc-900">上下文与缓存监控</span>
            <span className="text-zinc-500 tabular-nums">{detailPercentText}</span>
          </div>

          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
            <div
              className={`h-full rounded-full ${usageBarClass} transition-[width] duration-300`}
              style={{ width: `${Math.max(usedTokens > 0 ? 2 : 0, Math.min(100, percent))}%` }}
            />
          </div>

          {isHighWater && (
            <div className="mt-2.5 rounded-lg border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800">
              当前上下文已接近窗口上限（{formatCompactTokens(usedTokens)}），达水位时将自动由模型提炼摘要无缝切换新窗口。
            </div>
          )}

          {isContextUnknown && !pendingCompaction && (
            <div className="mt-2.5 rounded-lg border border-zinc-200/80 bg-zinc-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-600">
              当前 CLI 未上报单次请求上下文占用（仅提供累计用量），将保持原会话续接，不会按估算值误压缩。
            </div>
          )}

          {pendingCompaction && (
            <div className="mt-2.5 rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-emerald-700">
              智能工程摘要已就绪：下条消息将在全新低消耗窗口无缝续接。
            </div>
          )}

          <div className="mt-3 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">当前模型</span>
              <span
                className="inline-flex min-w-0 items-center gap-1.5 font-medium text-zinc-800"
                title={activeModel.name}
              >
                <ModelLogoIcon
                  agentId={activeModel.agentId}
                  model={activeModel.id}
                  handle={activeModel.name}
                  badge={activeModel.badge}
                  className="h-3.5 w-3.5"
                />
                <span className="truncate">{activeModel.name}</span>
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">当前上下文</span>
              <span className="text-zinc-800 tabular-nums">
                {isContextUnknown
                  ? `未知 / ${formatCompactTokens(contextWindow)}`
                  : `${formatCompactTokens(usedTokens)} / ${formatCompactTokens(contextWindow)}`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">自动压缩水位</span>
              <span className="text-zinc-600 tabular-nums">
                {autoCompactCeiling > 0
                  ? `${formatCompactTokens(autoCompactCeiling)}${
                      autoCompactThresholdTokens === 0 ? ` (${autoCompactWindowPercent}%)` : ""
                    }`
                  : "已关闭"}
              </span>
            </div>

            {latestCacheStats ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">最近缓存命中率</span>
                <span
                  className={cn(
                    "font-medium tabular-nums",
                    latestCacheStats.isPartialCoverage
                      ? "text-zinc-500"
                      : latestCacheStats.hitRate >= 0.7
                        ? "text-emerald-600"
                        : latestCacheStats.hitRate < 0.5
                          ? "text-amber-600"
                          : "text-zinc-700",
                  )}
                >
                  {Math.round(latestCacheStats.hitRate * 100)}%
                  {latestCacheStats.isPartialCoverage &&
                  latestCacheStats.reportedCalls !== undefined &&
                  latestCacheStats.totalCalls !== undefined
                    ? ` (仅覆盖 ${latestCacheStats.reportedCalls}/${latestCacheStats.totalCalls})`
                    : ""}
                </span>
              </div>
            ) : (
              latestUsage && (
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">最近缓存命中率</span>
                  <span className="text-zinc-400">未知（未上报）</span>
                </div>
              )
            )}

            {latestUsage && (
              <>
                {latestUsageRows.output && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400">{latestUsageRows.output.label}</span>
                    <span className="text-zinc-600 tabular-nums">
                      {latestUsageRows.output.tokens.toLocaleString()}
                    </span>
                  </div>
                )}
                {latestUsageRows.cacheRead && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400">{latestUsageRows.cacheRead.label}</span>
                    <span className="text-zinc-600 tabular-nums">
                      {latestUsageRows.cacheRead.tokens.toLocaleString()}
                    </span>
                  </div>
                )}
              </>
            )}

            {threadSummary && threadSummary.totalCumulativeTokens > 0 && (
              <div className="mt-2 space-y-1.5 border-t border-zinc-100 pt-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">
                    {threadSummary.usagePartialTurns > 0 && threadSummary.usageReportedTurns === 0
                      ? "本会话已知开销 (部分已知)"
                      : threadSummary.hasPartialUsageCoverage
                        ? `本会话原始累计 (完整 ${threadSummary.usageReportedTurns}/${threadSummary.totalAssistantTurns}轮${
                            threadSummary.usagePartialTurns > 0 ? "·含部分已知" : ""
                          })`
                        : "本会话原始累计"}
                  </span>
                  <span className="text-zinc-600 tabular-nums">
                    {formatCompactTokens(threadSummary.totalCumulativeTokens)} tok
                  </span>
                </div>
                {threadSummary.totalEffectiveBillableTokens > 0 && (
                  <div
                    className="flex items-center justify-between gap-2"
                    title="按本地固定权重折算的估算用量（未缓存输入 1x / 缓存读 0.1x / 缓存写 1.25x / 输出 3x），仅作参考，不代表官方订阅剩余额度或实际账单"
                  >
                    <span className="text-zinc-400">估算加权用量</span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-zinc-800 tabular-nums">
                      <span>~{formatCompactTokens(threadSummary.totalEffectiveBillableTokens)} tok</span>
                      {threadSummary.cacheSavingsPercent !== null &&
                        threadSummary.cacheSavingsPercent >= 15 &&
                        !threadSummary.hasPartialCacheCoverage && (
                          <span className="rounded bg-emerald-50 px-1 py-0 text-[10px] font-medium text-emerald-700">
                            缓存约减 {threadSummary.cacheSavingsPercent}%
                          </span>
                        )}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">
                    {threadSummary.totalApiCalls > 0 ? "累计请求 / 缓存" : "缓存命中统计"}
                  </span>
                  <span className="text-zinc-600 tabular-nums">
                    {threadSummary.totalApiCalls > 0 ? `${threadSummary.totalApiCalls} 次 · ` : ""}
                    {threadSummary.overallCacheHitRate !== null
                      ? `${Math.round(threadSummary.overallCacheHitRate * 100)}%${
                          threadSummary.hasPartialCacheCoverage
                            ? threadSummary.cacheReportedTurns < threadSummary.totalAssistantTurns
                              ? ` (仅覆盖 ${threadSummary.cacheReportedTurns}/${threadSummary.totalAssistantTurns}轮)`
                              : threadSummary.totalKnownRequests > 0 &&
                                  threadSummary.cacheReportedRequests < threadSummary.totalKnownRequests
                                ? ` (仅覆盖 ${threadSummary.cacheReportedRequests}/${threadSummary.totalKnownRequests}次)`
                                : " (部分覆盖)"
                            : ""
                        }`
                      : "缓存未知"}
                  </span>
                </div>
                <div className="pt-0.5 text-[10px] leading-snug text-zinc-400">
                  以上为本地权重估算用量（参考值），非官方订阅剩余额度
                </div>
              </div>
            )}
          </div>

          {(boundSessionId || pendingCompaction) && (
            <div className="mt-3 space-y-1.5 border-t border-zinc-100 pt-2.5">
              {boundSessionId && onCompactSession && (
                <button
                  type="button"
                  disabled={disabled || compacting || clearing}
                  onClick={() => {
                    setOpen(false);
                    void onCompactSession().catch(() => {});
                  }}
                  className={cn(
                    "flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium shadow-card transition disabled:opacity-50",
                    isHighWater
                      ? "bg-brand-600 text-white hover:bg-brand-700"
                      : "border border-brand-200 bg-brand-50/70 text-brand-700 hover:bg-brand-50",
                  )}
                >
                  {compacting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>{compacting ? "正在提炼工程摘要…" : "智能压缩上下文（/compact）"}</span>
                </button>
              )}

              <button
                type="button"
                disabled={!allowClearSession}
                aria-busy={clearing || undefined}
                onClick={() => void handleClearSession()}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
              >
                {clearing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>{clearing ? "正在清空上下文…" : "彻底清空上下文"}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
