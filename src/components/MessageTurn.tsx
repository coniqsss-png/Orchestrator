import { useEffect, useState } from "react";
import {
  ArrowRight,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileDiff,
  FileText,
  Loader2,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import {
  AGENT_DESCRIPTORS,
  REASONING_EFFORT_LABELS,
  type ImageAttachment,
  type ToolCallItem,
  type Turn,
} from "../../shared/types";
import { computeCacheHitStats, computeEffectiveBillableTokens } from "../../shared/usage";
import {
  cn,
  copyToClipboard,
  formatCompactTokens,
  formatDuration,
} from "../lib/utils";
import { MarkdownBlock, renderTextWithMentions, type FileLinkClickPayload } from "./MarkdownBlock";
import { ModelLogoAvatar, ModelLogoIcon } from "./ModelLogo";

function extractCleanDisplayContent(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return raw;
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    for (const key of ["response", "finalMessage", "answer", "result", "text", "output"]) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  } catch {
    // Keep original text when not a JSON envelope
  }
  return raw;
}

function getToolIcon(name: string) {
  const lower = name.toLowerCase();
  if (
    lower.includes("bash") ||
    lower.includes("shell") ||
    lower.includes("exec") ||
    lower.includes("cmd") ||
    lower.includes("run")
  ) {
    return Terminal;
  }
  if (lower.includes("edit") || lower.includes("write") || lower.includes("patch") || lower.includes("create")) {
    return FileCode2;
  }
  if (lower.includes("grep") || lower.includes("search") || lower.includes("find") || lower.includes("glob")) {
    return Search;
  }
  if (lower.includes("read") || lower.includes("view") || lower.includes("cat") || lower.includes("file") || lower.includes("list")) {
    return FileText;
  }
  return Wrench;
}

function ToolCallRow({ item }: { item: ToolCallItem }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = getToolIcon(item.name);
  const hasOutput = Boolean(item.output && item.output.trim().length > 0);

  return (
    <div className="py-1.5 text-xs">
      <button
        type="button"
        disabled={!hasOutput}
        onClick={() => hasOutput && setExpanded((prev) => !prev)}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left transition",
          hasOutput ? "cursor-pointer hover:bg-zinc-100" : "cursor-default",
        )}
      >
        <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span className="shrink-0 font-mono text-[11.5px] font-medium text-zinc-800">
          {item.name}
        </span>
        {item.summary && (
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-500">
            {item.summary}
          </span>
        )}
        {hasOutput && (
          <span className="shrink-0 text-zinc-400">
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </span>
        )}
      </button>

      {expanded && item.output && (
        <pre className="mt-1.5 ml-6 max-h-44 overflow-auto rounded-lg border border-zinc-200/70 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-600">
          {item.output}
        </pre>
      )}
    </div>
  );
}

function useElapsedMs(startedAt: string, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);

  const startMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startMs)) return 0;
  return Math.max(0, now - startMs);
}

export function MessageTurn({
  turn,
  previousTurnRole,
  effectiveCwd,
  compactParallel = false,
  suppressRelayBanner = false,
  finalReportBadge = false,
  onMentionHandle,
  onRollbackCheckpoint,
  onQuoteText,
  onAdoptParallel,
  onOpenFile,
}: {
  turn: Turn;
  previousTurnRole?: Turn["role"];
  effectiveCwd?: string;
  compactParallel?: boolean;
  suppressRelayBanner?: boolean;
  finalReportBadge?: boolean;
  onMentionHandle?: (handle: string) => void;
  onRollbackCheckpoint?: (turnId: string, targetTree: string) => Promise<void>;
  onQuoteText?: (text: string) => void;
  onAdoptParallel?: (handle: string) => void;
  onOpenFile?: (payload: FileLinkClickPayload) => void;
}) {
  const [showThinking, setShowThinking] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [showCompactedSummary, setShowCompactedSummary] = useState(false);
  const [copied, setCopied] = useState(false);
  const [previewImage, setPreviewImage] = useState<ImageAttachment | null>(null);
  const [showCheckpointDiff, setShowCheckpointDiff] = useState(false);
  const [checkpointDiffText, setCheckpointDiffText] = useState<string | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [confirmingRollback, setConfirmingRollback] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const isRunning = turn.status === "running";
  const liveElapsedMs = useElapsedMs(turn.startedAt, isRunning);

  if (turn.role === "user") {
    const handleCopyUser = async () => {
      const ok = await copyToClipboard(turn.content);
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    };

    return (
      <div className="group animate-fade-in flex flex-col items-end space-y-2 pl-[12%]">
        {turn.attachments && turn.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {turn.attachments.map((img) => (
              <button
                key={img.id}
                type="button"
                onClick={() => img.previewDataUrl && setPreviewImage(img)}
                className="overflow-hidden rounded-xl border border-zinc-200/70 bg-zinc-50 shadow-card transition hover:opacity-90"
              >
                {img.previewDataUrl ? (
                  <img
                    src={img.previewDataUrl}
                    alt={img.name}
                    className="h-24 max-w-40 object-cover"
                  />
                ) : (
                  <div className="px-3 py-2 text-xs text-zinc-500">{img.name}</div>
                )}
              </button>
            ))}
          </div>
        )}

        {turn.content.trim().length > 0 && (
          <div className="flex max-w-full items-start gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyUser()}
              title="复制消息"
              className="mt-1.5 shrink-0 rounded-lg p-1 text-zinc-400 opacity-0 transition group-hover:opacity-100 hover:bg-zinc-100 hover:text-zinc-900"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-brand-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            <div className="min-w-0 rounded-[18px] rounded-br-md bg-zinc-100 px-4 py-2.5 text-[14px] leading-[1.68] text-zinc-900 whitespace-pre-wrap break-words">
              {renderTextWithMentions(turn.content, `user-${turn.id}`, "user", {
                cwd: effectiveCwd,
                onOpenFile,
              })}
            </div>
          </div>
        )}

        {previewImage?.previewDataUrl && (
          <div
            onClick={() => setPreviewImage(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 p-8 backdrop-blur-sm"
          >
            <div
              onClick={(event) => event.stopPropagation()}
              className="animate-pop-in relative max-h-[88vh] max-w-[88vw] overflow-hidden rounded-2xl bg-white p-2 shadow-modal"
            >
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="absolute top-3 right-3 flex h-7 w-7 items-center justify-center rounded-full bg-zinc-900/80 text-white hover:bg-zinc-900"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={previewImage.previewDataUrl}
                alt={previewImage.name}
                className="max-h-[82vh] max-w-[84vw] rounded-xl object-contain"
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  const descriptor = turn.agentId ? AGENT_DESCRIPTORS[turn.agentId] : null;
  const displayContent = extractCleanDisplayContent(turn.content);
  const cleanModel = turn.model?.includes("::")
    ? turn.model.split("::").slice(1).join("::")
    : turn.model;

  const mentionHandle = turn.memberHandle || cleanModel || descriptor?.shortName;
  const primaryBadge = turn.memberHandle
    ? `@${turn.memberHandle}`
    : cleanModel || descriptor?.name || "助手";

  const showSecondaryAgent =
    descriptor &&
    !primaryBadge.toLowerCase().includes(descriptor.shortName.toLowerCase());

  const isRelayTurn = Boolean(turn.triggeredByHandle);
  const isConsecutiveAssistant = previousTurnRole === "assistant";
  const useRelayCard =
    compactParallel || (!finalReportBadge && (isRelayTurn || isConsecutiveAssistant));

  const handleToggleCheckpointDiff = async () => {
    if (showCheckpointDiff) {
      setShowCheckpointDiff(false);
      return;
    }
    setShowCheckpointDiff(true);
    if (checkpointDiffText === null && effectiveCwd && turn.checkpoint && window.orchestrator) {
      setLoadingDiff(true);
      try {
        const diff = await window.orchestrator.getCheckpointDiff(
          effectiveCwd,
          turn.checkpoint.beforeTree,
          turn.checkpoint.afterTree,
        );
        setCheckpointDiffText(diff);
      } finally {
        setLoadingDiff(false);
      }
    }
  };

  const handleConfirmRollback = async () => {
    if (!onRollbackCheckpoint || !turn.checkpoint?.beforeTree || rollingBack) return;
    setRollingBack(true);
    try {
      await onRollbackCheckpoint(turn.id, turn.checkpoint.beforeTree);
      setConfirmingRollback(false);
    } finally {
      setRollingBack(false);
    }
  };

  const totalTokens =
    turn.usage?.totalTokens ??
    ((turn.usage?.inputTokens ?? 0) + (turn.usage?.outputTokens ?? 0) || undefined);
  const cumulativeTokens = turn.usage?.cumulativeTotalTokens;
  const apiCalls = turn.usage?.apiCalls;
  const hasMultiStepUsage = Boolean(
    apiCalls && apiCalls > 1 && cumulativeTokens && cumulativeTokens > 0,
  );
  const cacheStats = computeCacheHitStats(turn.usage, turn.agentId);
  const cachePct = cacheStats ? Math.round(cacheStats.hitRate * 100) : null;
  const effectiveBillable = computeEffectiveBillableTokens(turn.usage, turn.agentId);
  const usageTooltip = turn.usage
    ? [
        totalTokens ? `末步上下文: ${formatCompactTokens(totalTokens)} tok` : "",
        apiCalls ? `API 步数: ${apiCalls} 次` : "",
        cumulativeTokens ? `原始累计: ${formatCompactTokens(cumulativeTokens)} tok` : "",
        effectiveBillable > 0
          ? `折算有效计费: ${formatCompactTokens(effectiveBillable)} tok`
          : "",
        cacheStats && cachePct !== null
          ? `缓存命中率: ${cachePct}% (${formatCompactTokens(cacheStats.cacheReadTokens)} / ${formatCompactTokens(cacheStats.totalPromptTokens)}，输入约省费 ${Math.round(cacheStats.hitRate * 90)}%)`
          : "",
        turn.usage.cumulativeOutputTokens ?? turn.usage.outputTokens
          ? `输出: ${formatCompactTokens(
              turn.usage.cumulativeOutputTokens ?? turn.usage.outputTokens ?? 0,
            )} tok`
          : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  const durationText = isRunning
    ? formatDuration(liveElapsedMs)
    : formatDuration(turn.durationMs);

  const hasThinking = Boolean(turn.thinking && turn.thinking.trim().length > 0);
  const toolCount = turn.toolCalls?.length ?? 0;

  const handleCopyReply = async () => {
    if (!displayContent.trim()) return;
    const ok = await copyToClipboard(displayContent);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const speakerHeader = (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        <ModelLogoAvatar
          agentId={turn.agentId}
          model={cleanModel}
          handle={turn.memberHandle}
          size="md"
        />
        <span
          title={primaryBadge}
          className="min-w-0 truncate text-[13px] font-semibold tracking-tight text-zinc-900"
        >
          {primaryBadge}
        </span>
        {turn.reasoningEffort && (
          <span className="shrink-0 rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-500">
            {REASONING_EFFORT_LABELS[turn.reasoningEffort].shortLabel}
          </span>
        )}
        {!compactParallel && showSecondaryAgent && descriptor && (
          <span className="hidden shrink-0 text-[11.5px] font-medium text-zinc-400 @[600px]:inline">
            {descriptor.shortName}
          </span>
        )}
        {finalReportBadge ? (
          <span className="hidden shrink-0 rounded-full bg-brand-50 px-2 py-0 text-[10.5px] font-medium text-brand-700 @[600px]:inline">
            最终汇报
          </span>
        ) : (
          !compactParallel &&
          isRelayTurn && (
            <span className="hidden shrink-0 rounded-full bg-brand-50 px-2 py-0 text-[10.5px] font-medium text-brand-700 @[600px]:inline">
              接力回复
            </span>
          )
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {isRunning ? (
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-600">
            <Loader2 className="h-3 w-3 animate-spin text-brand-500" />
            <span className="shimmer-text">处理中</span>
            {durationText && (
              <span className="font-mono text-zinc-400 tabular-nums">{durationText}</span>
            )}
          </span>
        ) : turn.status === "aborted" ? (
          turn.guardTriggered ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset">
              <ShieldAlert className="h-3 w-3" />
              <span>保护暂停</span>
            </span>
          ) : (
            <span className="text-[11px] text-zinc-400">已停止</span>
          )
        ) : (
          <div
            className="flex items-center gap-1.5 text-[11px] whitespace-nowrap text-zinc-400 tabular-nums"
            title={usageTooltip}
          >
            {durationText && <span>{durationText}</span>}
            {hasMultiStepUsage ? (
              <span>
                {compactParallel
                  ? `${apiCalls}步 · ${formatCompactTokens(cumulativeTokens!)}`
                  : `${apiCalls}步 · 累计 ${formatCompactTokens(cumulativeTokens!)} tok`}
              </span>
            ) : (
              totalTokens !== undefined &&
              totalTokens > 0 && (
                <span>
                  {compactParallel
                    ? formatCompactTokens(totalTokens)
                    : `${formatCompactTokens(totalTokens)} tok`}
                </span>
              )
            )}
            {cacheStats && cachePct !== null && cacheStats.totalPromptTokens >= 5_000 && (
              <span
                className={cn(
                  cacheStats.isLowCache
                    ? "rounded-full bg-amber-50 px-1.5 py-0 font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset"
                    : "text-zinc-400",
                )}
              >
                {cacheStats.isLowCache
                  ? `低缓存 ${cachePct}%`
                  : compactParallel
                    ? `${cachePct}%`
                    : `缓存 ${cachePct}%`}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );

  const traceAndBody = (
    <>
      {turn.compactedNotice && (
        <div className="mb-3 overflow-hidden rounded-xl border border-brand-100 bg-brand-50/50 text-[11.5px] leading-relaxed text-brand-700">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-start gap-2">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-500" />
              <span>{turn.compactedNotice}</span>
            </div>
            {turn.compactedSummary && (
              <button
                type="button"
                onClick={() => setShowCompactedSummary((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-700 transition hover:bg-brand-100/60"
              >
                <span>{showCompactedSummary ? "收起摘要" : "查看摘要"}</span>
                {showCompactedSummary ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
              </button>
            )}
          </div>
          {showCompactedSummary && turn.compactedSummary && (
            <div className="max-h-72 overflow-y-auto border-t border-brand-100/80 bg-white/90 px-3.5 py-2.5 text-zinc-700">
              <MarkdownBlock
                content={turn.compactedSummary}
                cwd={effectiveCwd}
                onOpenFile={onOpenFile}
              />
            </div>
          )}
        </div>
      )}

      {(hasThinking || toolCount > 0) && (
        <div className="mb-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {hasThinking && (
              <button
                type="button"
                onClick={() => setShowThinking((prev) => !prev)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition ring-inset",
                  showThinking
                    ? "bg-brand-50/70 text-zinc-900 ring-brand-100"
                    : "bg-white text-zinc-500 ring-zinc-200/80 hover:bg-zinc-50 hover:text-zinc-900",
                )}
              >
                <Sparkles className="h-3 w-3 text-brand-500" />
                <span>思考过程</span>
                <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
                  {turn.thinking!.trim().length} 字
                </span>
                {showThinking ? (
                  <ChevronDown className="h-3 w-3 text-zinc-400" />
                ) : (
                  <ChevronRight className="h-3 w-3 text-zinc-400" />
                )}
              </button>
            )}

            {toolCount > 0 && (
              <button
                type="button"
                onClick={() => setShowTools((prev) => !prev)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition ring-inset",
                  showTools
                    ? "bg-zinc-100 text-zinc-900 ring-zinc-200"
                    : "bg-white text-zinc-500 ring-zinc-200/80 hover:bg-zinc-50 hover:text-zinc-900",
                )}
              >
                <Terminal className="h-3 w-3 text-zinc-400" />
                <span>执行了 {toolCount} 项操作</span>
                {showTools ? (
                  <ChevronDown className="h-3 w-3 text-zinc-400" />
                ) : (
                  <ChevronRight className="h-3 w-3 text-zinc-400" />
                )}
              </button>
            )}
          </div>

          {showThinking && turn.thinking && (
            <div className="max-h-60 overflow-y-auto rounded-r-lg border-l-2 border-brand-200 bg-zinc-50/70 py-2 pr-3 pl-3.5 text-[12.5px] leading-relaxed text-zinc-500 whitespace-pre-wrap">
              {turn.thinking.trim()}
            </div>
          )}

          {showTools && turn.toolCalls && turn.toolCalls.length > 0 && (
            <div className="max-h-72 overflow-y-auto border-l-2 border-zinc-200/80 pl-2">
              {turn.toolCalls.map((item) => (
                <ToolCallRow key={item.id} item={item} />
              ))}
            </div>
          )}
        </div>
      )}

      {displayContent.trim().length > 0 ? (
        <MarkdownBlock
          content={displayContent}
          cwd={effectiveCwd}
          onOpenFile={onOpenFile}
        />
      ) : isRunning ? (
        <div className="flex items-center gap-2.5 py-1 text-sm text-zinc-500">
          <div className="flex items-center gap-1">
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
          </div>
          <span>
            {isRelayTurn
              ? `正在等待 ${primaryBadge} 接力回复…`
              : `正在等待 ${primaryBadge} 生成回复…`}
          </span>
        </div>
      ) : null}

      {turn.error && (
        <div
          className={cn(
            "mt-3 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap",
            turn.guardTriggered
              ? "border-amber-200/80 bg-amber-50/70 text-amber-800"
              : "border-rose-200/70 bg-rose-50/70 font-mono text-rose-700",
          )}
        >
          {turn.guardTriggered ? (
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>{turn.error}</span>
            </div>
          ) : (
            turn.error
          )}
        </div>
      )}

      {/* Per-Turn Checkpoint Diff & One-Click Rollback */}
      {!isRunning && turn.checkpoint && turn.checkpoint.changedFiles > 0 && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/70 bg-zinc-50/70 px-3 py-2 text-xs">
            <button
              type="button"
              onClick={() => void handleToggleCheckpointDiff()}
              className="inline-flex items-center gap-1.5 font-medium text-zinc-700 transition hover:text-zinc-950"
            >
              <FileDiff className="h-3.5 w-3.5 text-brand-500" />
              <span>本轮改动 {turn.checkpoint.changedFiles} 个文件</span>
              <span className="font-mono text-[11px] tabular-nums">
                <span className="text-emerald-600">+{turn.checkpoint.insertions}</span>{" "}
                <span className="text-rose-500">-{turn.checkpoint.deletions}</span>
              </span>
              {showCheckpointDiff ? (
                <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
              )}
            </button>

            <div className="flex items-center gap-1.5">
              {turn.checkpoint.rolledBackAt ? (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-400">
                  已回滚
                </span>
              ) : onRollbackCheckpoint ? (
                confirmingRollback ? (
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] text-zinc-500">恢复到此轮前？</span>
                    <button
                      type="button"
                      disabled={rollingBack}
                      onClick={() => void handleConfirmRollback()}
                      className="rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {rollingBack ? "回滚中…" : "确认回滚"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingRollback(false)}
                      className="rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-zinc-200/70"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingRollback(true)}
                    title="一键将工作区恢复到本轮模型修改之前的状态"
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:text-zinc-950"
                  >
                    <Undo2 className="h-3 w-3" />
                    <span>回滚到此轮前</span>
                  </button>
                )
              ) : null}
            </div>
          </div>

          {showCheckpointDiff && (
            <div className="overflow-hidden rounded-xl border border-zinc-200/70 bg-white">
              <div className="flex items-center justify-between border-b border-zinc-100 bg-zinc-50/70 px-3 py-1.5 text-[11px] text-zinc-500">
                <span className="font-mono">Checkpoint Diff</span>
                {onQuoteText && checkpointDiffText && (
                  <button
                    type="button"
                    onClick={() =>
                      onQuoteText(
                        `关于本轮改动：\n\`\`\`diff\n${checkpointDiffText.slice(0, 3000)}\n\`\`\`\n请帮我调整：`,
                      )
                    }
                    className="rounded px-1.5 py-0.5 font-medium text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-950"
                  >
                    引用 Diff 提问
                  </button>
                )}
              </div>
              <div className="max-h-72 overflow-auto py-2 font-mono text-[11px] leading-[1.6]">
                {loadingDiff ? (
                  <div className="px-3 py-2 text-zinc-400">正在加载本轮改动…</div>
                ) : checkpointDiffText ? (
                  checkpointDiffText.split(/\r?\n/).map((line, idx) => {
                    let cls = "border-l-2 border-l-transparent text-zinc-600";
                    if (line.startsWith("+") && !line.startsWith("+++")) {
                      cls = "border-l-2 border-l-emerald-400 bg-emerald-50 text-emerald-800";
                    } else if (line.startsWith("-") && !line.startsWith("---")) {
                      cls = "border-l-2 border-l-rose-300 bg-rose-50 text-rose-700";
                    } else if (line.startsWith("@@") || line.startsWith("diff --git")) {
                      cls = "border-l-2 border-l-brand-300 bg-brand-50/60 font-medium text-brand-700";
                    }
                    return (
                      <div key={idx} className={cn("px-2.5 whitespace-pre", cls)}>
                        {line || " "}
                      </div>
                    );
                  })
                ) : (
                  <div className="px-3 py-2 text-zinc-400">无文本差异内容</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {!isRunning && (displayContent.trim().length > 0 || mentionHandle) && (
        <div className="mt-3 flex items-center justify-between opacity-75 transition group-hover/turn:opacity-100">
          <div className="flex flex-wrap items-center gap-1">
            {displayContent.trim().length > 0 && (
              <button
                type="button"
                onClick={() => void handleCopyReply()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-brand-600" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            )}

            {onMentionHandle && mentionHandle && (
              <button
                type="button"
                onClick={() => onMentionHandle(mentionHandle)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <AtSign className="h-3 w-3" />
                <span>继续追问</span>
              </button>
            )}

            {compactParallel && onAdoptParallel && mentionHandle && (
              <button
                type="button"
                onClick={() => onAdoptParallel(mentionHandle)}
                className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-card transition hover:bg-brand-700"
              >
                <Check className="h-3 w-3" />
                <span>采纳此方案</span>
              </button>
            )}
          </div>

          {turn.finishedAt && (
            <span className="font-mono text-[10.5px] text-zinc-300 tabular-nums">
              {new Date(turn.finishedAt).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          )}
        </div>
      )}
    </>
  );

  return (
    <div className="animate-fade-in">
      {!suppressRelayBanner && !finalReportBadge && isRelayTurn && turn.triggeredByHandle && (
        <div className="my-3 flex flex-col items-center">
          <div className="flex w-full items-center gap-3">
            <div className="h-px flex-1 bg-gradient-to-r from-transparent to-zinc-200" />
            <div className="inline-flex items-center gap-2 rounded-full border border-zinc-200/80 bg-white py-1 pr-1.5 pl-2.5 text-[11.5px] font-medium text-zinc-700 shadow-card">
              <span className="inline-flex items-center gap-1.5 text-zinc-500">
                <ModelLogoIcon handle={turn.triggeredByHandle} className="h-3.5 w-3.5" />
                <span>@{turn.triggeredByHandle}</span>
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-brand-500" />
              <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-900">
                <ModelLogoIcon
                  agentId={turn.agentId}
                  model={cleanModel}
                  handle={turn.memberHandle}
                  className="h-3.5 w-3.5"
                />
                <span>{primaryBadge}</span>
              </span>
              <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-medium text-brand-700">
                自动接力
              </span>
            </div>
            <div className="h-px flex-1 bg-gradient-to-l from-transparent to-zinc-200" />
          </div>
        </div>
      )}

      {useRelayCard ? (
        <article className="group/turn overflow-hidden rounded-2xl border border-zinc-200/70 bg-white shadow-card">
          <div className="border-b border-zinc-100 bg-zinc-50/60 px-4 py-2.5">
            {speakerHeader}
          </div>
          <div className="px-5 py-4">{traceAndBody}</div>
        </article>
      ) : (
        <article className="group/turn py-1">
          <div className="mb-3">{speakerHeader}</div>
          <div>{traceAndBody}</div>
        </article>
      )}
    </div>
  );
}
