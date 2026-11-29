import { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { ModelOption, Thread, UsageStats } from "../../shared/types";
import { formatCompactTokens } from "../lib/utils";

interface ContextWindowIndicatorProps {
  thread: Thread;
  activeModel: ModelOption;
  activeParticipantKey?: string;
  disabled?: boolean;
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

export function ContextWindowIndicator({
  thread,
  activeModel,
  activeParticipantKey,
  disabled,
  onClearSession,
}: ContextWindowIndicatorProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const boundSessionId =
    (activeParticipantKey ? thread.memberSessionIds?.[activeParticipantKey] : undefined) ??
    thread.providerSessionIds[thread.agentId];
  const contextWindow = activeModel.contextWindow ?? 200_000;

  const latestUsage = useMemo<UsageStats | undefined>(() => {
    for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
      const turn = thread.turns[i];
      if (turn.role !== "assistant") continue;
      const matchesParticipant = activeParticipantKey
        ? turn.memberId === activeParticipantKey ||
          (!turn.memberId && turn.agentId === thread.agentId)
        : turn.agentId === thread.agentId;
      if (!matchesParticipant) continue;
      if (turn.providerSessionId && boundSessionId !== turn.providerSessionId) {
        return undefined;
      }
      const usage = turn.usage ?? recoverLegacyUsage(turn.content);
      if (usage) return usage;
    }
    return undefined;
  }, [thread.turns, thread.agentId, activeParticipantKey, boundSessionId]);

  const usedTokens =
    latestUsage?.totalTokens ??
    ((latestUsage?.inputTokens ?? 0) + (latestUsage?.outputTokens ?? 0));
  const ratio = contextWindow > 0 ? Math.min(1, usedTokens / contextWindow) : 0;
  const percent = ratio * 100;
  const percentText =
    percent === 0 ? "0%" : percent < 1 ? "<1%" : `${Math.round(percent)}%`;
  const detailPercentText =
    percent === 0 ? "0%" : percent < 0.1 ? "<0.1%" : `${percent.toFixed(1)}%`;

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
    ratio >= 0.9 ? "rose" : ratio >= 0.75 ? "amber" : "brand";
  const usageStrokeClass =
    usageTone === "rose" ? "text-rose-500" : usageTone === "amber" ? "text-amber-500" : "text-brand-500";
  const usageBarClass =
    usageTone === "rose" ? "bg-rose-500" : usageTone === "amber" ? "bg-amber-500" : "bg-brand-500";

  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - ratio);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        title={`上下文窗口：${formatCompactTokens(usedTokens)} / ${formatCompactTokens(contextWindow)}`}
        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
      >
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
        <span className="tabular-nums">{percentText}</span>
      </button>

      {open && (
        <div className="absolute right-0 bottom-full z-40 mb-2 w-64 animate-pop-in rounded-xl border border-zinc-200/70 bg-white p-3.5 shadow-pop">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-zinc-900">上下文窗口</span>
            <span className="font-mono text-zinc-500 tabular-nums">{detailPercentText}</span>
          </div>

          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
            <div
              className={`h-full rounded-full ${usageBarClass} transition-[width] duration-300`}
              style={{ width: `${Math.max(usedTokens > 0 ? 2 : 0, Math.min(100, percent))}%` }}
            />
          </div>

          <div className="mt-3 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">当前模型</span>
              <span className="truncate font-mono text-zinc-700" title={activeModel.name}>
                {activeModel.name}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">已使用</span>
              <span className="font-mono text-zinc-800 tabular-nums">
                {formatCompactTokens(usedTokens)} / {formatCompactTokens(contextWindow)}
              </span>
            </div>

            {latestUsage && (
              <>
                {latestUsage.inputTokens !== undefined && (
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">输入 Tokens</span>
                    <span className="font-mono text-zinc-600 tabular-nums">
                      {latestUsage.inputTokens.toLocaleString()}
                    </span>
                  </div>
                )}
                {latestUsage.outputTokens !== undefined && (
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">输出 Tokens</span>
                    <span className="font-mono text-zinc-600 tabular-nums">
                      {latestUsage.outputTokens.toLocaleString()}
                    </span>
                  </div>
                )}
                {latestUsage.cacheReadTokens !== undefined && latestUsage.cacheReadTokens > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">缓存命中</span>
                    <span className="font-mono text-zinc-600 tabular-nums">
                      {latestUsage.cacheReadTokens.toLocaleString()}
                    </span>
                  </div>
                )}
                {latestUsage.cacheWriteTokens !== undefined && latestUsage.cacheWriteTokens > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">缓存写入</span>
                    <span className="font-mono text-zinc-600 tabular-nums">
                      {latestUsage.cacheWriteTokens.toLocaleString()}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>

          {boundSessionId && (
            <div className="mt-3 border-t border-zinc-100 pt-2.5">
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  void onClearSession();
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>重置当前上下文</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
