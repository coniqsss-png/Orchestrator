import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  AtSign,
  Check,
  ChevronRight,
  Copy,
  CornerUpLeft,
  FileCode2,
  FileDiff,
  FileText,
  GitBranch,
  GitFork,
  Loader2,
  Pencil,
  RotateCcw,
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
import {
  computeCacheHitStats,
  computeContextWindowTokens,
  computeEffectiveBillableTokens,
  computeTurnTotalTokens,
  getTurnUsageCompleteness,
} from "../../shared/usage";
import type { VisualArtifact } from "../../shared/visualBlocks";
import { useAnimatedPresence } from "../lib/motion";
import {
  cn,
  copyToClipboard,
  formatCompactTokens,
  formatDuration,
} from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";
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

const MAX_INITIAL_DIFF_LINES = 600;

const ToolCallRow = memo(function ToolCallRow({ item }: { item: ToolCallItem }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = getToolIcon(item.name);
  const hasOutput = Boolean(item.output && item.output.trim().length > 0);

  return (
    <div className="py-1 text-xs">
      <button
        type="button"
        disabled={!hasOutput}
        onClick={() => hasOutput && setExpanded((prev) => !prev)}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors duration-150",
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
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
              expanded && "rotate-90",
            )}
          />
        )}
      </button>

      {hasOutput && (
        <CollapsibleSection open={expanded} unmountOnExit>
          <pre className="mt-1.5 ml-6 max-h-44 overflow-auto rounded-lg border border-zinc-200/70 bg-zinc-50 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-600">
            {item.output}
          </pre>
        </CollapsibleSection>
      )}
    </div>
  );
});

const LiveElapsedTimer = memo(function LiveElapsedTimer({
  startedAt,
  className,
}: {
  startedAt: string;
  className?: string;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const startMs = new Date(startedAt).getTime();
  const elapsedMs = Number.isFinite(startMs) ? Math.max(0, now - startMs) : 0;
  const text = formatDuration(elapsedMs);
  if (!text) return null;
  return <span className={cn("font-mono text-zinc-400 tabular-nums", className)}>{text}</span>;
});

export interface ReplyToPreview {
  handle: string;
  excerpt?: string;
}

interface MessageTurnProps {
  turn: Turn;
  previousTurnRole?: Turn["role"];
  effectiveCwd?: string;
  compactParallel?: boolean;
  suppressRelayBanner?: boolean;
  finalReportBadge?: boolean;
  isGroupChat?: boolean;
  replyToPreview?: ReplyToPreview;
  disabledActions?: boolean;
  hasSubsequentCodeChanges?: boolean;
  onMentionHandle?: (handle: string) => void;
  onRollbackCheckpoint?: (turnId: string, targetTree: string) => Promise<void>;
  onQuoteText?: (text: string) => void;
  onAdoptParallel?: (handle: string) => void;
  onAdoptParallelWorktree?: (turnId: string) => Promise<void>;
  onOpenFile?: (payload: FileLinkClickPayload) => void;
  onOpenVisualArtifact?: (artifact: VisualArtifact) => void;
  onVisualPromptAction?: (prompt: string) => void;
  onRetryTurn?: (turnId: string, options?: { rollbackCode?: boolean }) => Promise<void>;
  onEditAndResend?: (
    userTurnId: string,
    newPrompt: string,
    options?: { rollbackCode?: boolean },
  ) => Promise<void>;
  onForkThread?: (turnId: string) => Promise<void>;
}

function areMessageTurnPropsEqual(prev: MessageTurnProps, next: MessageTurnProps): boolean {
  return (
    prev.turn === next.turn &&
    prev.previousTurnRole === next.previousTurnRole &&
    prev.effectiveCwd === next.effectiveCwd &&
    prev.compactParallel === next.compactParallel &&
    prev.suppressRelayBanner === next.suppressRelayBanner &&
    prev.finalReportBadge === next.finalReportBadge &&
    prev.isGroupChat === next.isGroupChat &&
    prev.disabledActions === next.disabledActions &&
    prev.hasSubsequentCodeChanges === next.hasSubsequentCodeChanges &&
    prev.replyToPreview?.handle === next.replyToPreview?.handle &&
    prev.replyToPreview?.excerpt === next.replyToPreview?.excerpt &&
    prev.onMentionHandle === next.onMentionHandle &&
    prev.onRollbackCheckpoint === next.onRollbackCheckpoint &&
    prev.onQuoteText === next.onQuoteText &&
    prev.onAdoptParallel === next.onAdoptParallel &&
    prev.onAdoptParallelWorktree === next.onAdoptParallelWorktree &&
    prev.onOpenFile === next.onOpenFile &&
    prev.onOpenVisualArtifact === next.onOpenVisualArtifact &&
    prev.onVisualPromptAction === next.onVisualPromptAction &&
    prev.onRetryTurn === next.onRetryTurn &&
    prev.onEditAndResend === next.onEditAndResend &&
    prev.onForkThread === next.onForkThread
  );
}

export const MessageTurn = memo(function MessageTurn({
  turn,
  previousTurnRole,
  effectiveCwd,
  compactParallel = false,
  suppressRelayBanner = false,
  finalReportBadge = false,
  isGroupChat = false,
  replyToPreview,
  disabledActions = false,
  hasSubsequentCodeChanges = false,
  onMentionHandle,
  onRollbackCheckpoint,
  onQuoteText,
  onAdoptParallel,
  onAdoptParallelWorktree,
  onOpenFile,
  onOpenVisualArtifact,
  onVisualPromptAction,
  onRetryTurn,
  onEditAndResend,
  onForkThread,
}: MessageTurnProps) {
  const [isFreshTurn] = useState(
    () =>
      turn.status === "running" ||
      (Boolean(turn.startedAt) && Date.now() - Date.parse(turn.startedAt) < 2500),
  );
  const [showThinking, setShowThinking] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [showCompactedSummary, setShowCompactedSummary] = useState(false);
  const [copied, setCopied] = useState(false);
  const [previewImage, setPreviewImage] = useState<ImageAttachment | null>(null);
  const lastPreviewImageRef = useRef<ImageAttachment | null>(null);
  if (previewImage?.previewDataUrl) {
    lastPreviewImageRef.current = previewImage;
  }
  const lightboxPresence = useAnimatedPresence(Boolean(previewImage?.previewDataUrl), 150);
  const renderedPreviewImage = previewImage?.previewDataUrl
    ? previewImage
    : lastPreviewImageRef.current;
  const [showCheckpointDiff, setShowCheckpointDiff] = useState(false);
  const [checkpointDiffText, setCheckpointDiffText] = useState<string | null>(null);
  const [checkpointDiffError, setCheckpointDiffError] = useState<string | null>(null);
  const [showFullDiff, setShowFullDiff] = useState(false);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [confirmingRollback, setConfirmingRollback] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [editingUser, setEditingUser] = useState(false);
  const [editDraft, setEditDraft] = useState(turn.content);
  const [editRollbackCode, setEditRollbackCode] = useState(false);
  const [submittingEdit, setSubmittingEdit] = useState(false);
  const [confirmingRetry, setConfirmingRetry] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [forking, setForking] = useState(false);
  const [adoptingWorktree, setAdoptingWorktree] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!previewImage) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreviewImage(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewImage]);

  useEffect(() => {
    setCheckpointDiffText(null);
    setCheckpointDiffError(null);
    setShowFullDiff(false);
  }, [effectiveCwd, turn.checkpoint?.beforeTree, turn.checkpoint?.afterTree]);

  const markCopied = () => {
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current) setCopied(false);
    }, 1500);
  };

  const isRunning = turn.status === "running";
  const displayContent = useMemo(
    () => (turn.role === "assistant" ? extractCleanDisplayContent(turn.content) : turn.content),
    [turn.role, turn.content],
  );
  const checkpointDiffLines = useMemo(
    () => (checkpointDiffText ? checkpointDiffText.split(/\r?\n/) : []),
    [checkpointDiffText],
  );

  if (turn.role === "user") {
    const handleCopyUser = async () => {
      const ok = await copyToClipboard(turn.content);
      if (ok) markCopied();
    };

    const submitUserEdit = () => {
      if (
        submittingEdit ||
        disabledActions ||
        !onEditAndResend ||
        (!editDraft.trim() && (turn.attachments?.length ?? 0) === 0)
      ) {
        return;
      }
      setSubmittingEdit(true);
      void onEditAndResend(turn.id, editDraft, {
        rollbackCode: editRollbackCode,
      })
        .catch(() => {})
        .finally(() => {
          if (mountedRef.current) {
            setSubmittingEdit(false);
            setEditingUser(false);
          }
        });
    };

    const userTimeText = turn.startedAt
      ? new Date(turn.startedAt).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        })
      : undefined;

    return (
      <div
        className={cn(
          "group flex flex-col items-end space-y-1.5 pl-[14%]",
          isFreshTurn && "animate-msg-user",
        )}
      >
        {isGroupChat && (
          <div className="flex items-center gap-1.5 pr-1 text-[11px] text-zinc-400">
            {userTimeText && <span className="font-mono tabular-nums">{userTimeText}</span>}
            <span className="font-medium text-zinc-500">我</span>
          </div>
        )}

        {turn.attachments && turn.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {turn.attachments.map((img) => (
              <button
                key={img.id}
                type="button"
                onClick={() => img.previewDataUrl && setPreviewImage(img)}
                className="overflow-hidden rounded-xl border border-zinc-200/70 bg-zinc-50 shadow-card transition-[transform,opacity] duration-150 hover:scale-[1.015] hover:opacity-95"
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

        {editingUser ? (
          <div className="animate-pop-in w-full max-w-[640px] origin-top-right rounded-2xl border border-zinc-200/90 bg-white p-3 shadow-card">
            <textarea
              autoFocus
              rows={Math.min(8, Math.max(2, editDraft.split("\n").length + 1))}
              value={editDraft}
              onChange={(event) => setEditDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  if (!submittingEdit) setEditingUser(false);
                } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  submitUserEdit();
                }
              }}
              placeholder="修改消息内容，保存后将从此轮重新生成…"
              className="w-full resize-y rounded-xl border border-zinc-200/80 bg-zinc-50/50 px-3 py-2 text-[13.5px] leading-relaxed text-zinc-900 outline-none focus:border-zinc-300 focus:bg-white"
            />
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11.5px] text-zinc-500">
                {hasSubsequentCodeChanges ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                    <input
                      type="checkbox"
                      checked={editRollbackCode}
                      onChange={(event) => setEditRollbackCode(event.target.checked)}
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
                    />
                    <span>同时回滚后续代码改动</span>
                  </label>
                ) : (
                  <span className="text-[11px] text-zinc-400">⌘↵ 快速重发 · 将替换此轮及后续回复</span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={submittingEdit}
                  onClick={() => setEditingUser(false)}
                  className="rounded-lg px-2.5 py-1 text-xs font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    submittingEdit ||
                    disabledActions ||
                    (!editDraft.trim() && (turn.attachments?.length ?? 0) === 0)
                  }
                  onClick={submitUserEdit}
                  className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1 text-xs font-medium text-white shadow-card transition hover:bg-zinc-800 disabled:opacity-45"
                >
                  {submittingEdit ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3 w-3" />
                  )}
                  <span>{submittingEdit ? "重发中…" : "保存并重发"}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          turn.content.trim().length > 0 && (
            <div className="flex max-w-full items-start gap-1">
              <div className="mt-1.5 flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                {!disabledActions && onEditAndResend && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditDraft(turn.content);
                      setEditRollbackCode(false);
                      setEditingUser(true);
                    }}
                    title="编辑并重发"
                    className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyUser()}
                  title="复制消息"
                  className="rounded-lg p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                >
                  {copied ? (
                    <Check className="animate-badge-pop h-3.5 w-3.5 text-brand-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <div
                className={cn(
                  "min-w-0 px-4 py-2.5 text-[14px] leading-[1.68] text-zinc-900 whitespace-pre-wrap break-words",
                  isGroupChat
                    ? "rounded-[20px] rounded-tr-[6px] border border-[#e8dfd5] bg-[#f4eee8] shadow-card"
                    : "rounded-[18px] rounded-br-md bg-zinc-100",
                )}
              >
                {renderTextWithMentions(turn.content, `user-${turn.id}`, "user", {
                  cwd: effectiveCwd,
                  onOpenFile,
                })}
              </div>
            </div>
          )
        )}

        {lightboxPresence.mounted && renderedPreviewImage?.previewDataUrl && (
          <div
            onClick={() => setPreviewImage(null)}
            className={cn(
              "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/40 p-8 backdrop-blur-sm",
              lightboxPresence.stage === "enter"
                ? "animate-backdrop-in"
                : "pointer-events-none animate-backdrop-out",
            )}
          >
            <div
              onClick={(event) => event.stopPropagation()}
              className={cn(
                "gpu-layer relative max-h-[88vh] max-w-[88vw] overflow-hidden rounded-2xl bg-white p-2 shadow-modal",
                lightboxPresence.stage === "enter" ? "animate-modal-in" : "animate-modal-out",
              )}
            >
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="absolute top-3 right-3 flex h-7 w-7 items-center justify-center rounded-full bg-zinc-900/80 text-white transition-colors hover:bg-zinc-900"
              >
                <X className="h-4 w-4" />
              </button>
              <img
                src={renderedPreviewImage.previewDataUrl}
                alt={renderedPreviewImage.name}
                className="max-h-[82vh] max-w-[84vw] rounded-xl object-contain"
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  const descriptor = turn.agentId ? AGENT_DESCRIPTORS[turn.agentId] : null;
  const cleanModel = turn.model?.includes("::")
    ? turn.model.split("::").slice(1).join("::")
    : turn.model;

  const mentionHandle = turn.memberHandle || cleanModel || descriptor?.shortName;
  const primaryBadge = turn.memberHandle
    ? `@${turn.memberHandle}`
    : cleanModel || descriptor?.name || "助手";
  const groupNickname = turn.memberHandle
    ? turn.memberHandle.includes("/")
      ? turn.memberHandle.split("/").slice(1).join("/")
      : turn.memberHandle
    : cleanModel || descriptor?.name || "助手";
  const effectiveReplyPreview: ReplyToPreview | undefined =
    replyToPreview ??
    (turn.triggeredByHandle
      ? {
          handle: turn.triggeredByHandle.includes("/")
            ? turn.triggeredByHandle.split("/").slice(1).join("/")
            : turn.triggeredByHandle,
        }
      : undefined);

  const showSecondaryAgent =
    descriptor &&
    !primaryBadge.toLowerCase().includes(descriptor.shortName.toLowerCase());

  const isRelayTurn = Boolean(turn.triggeredByHandle);
  const isConsecutiveAssistant = previousTurnRole === "assistant";
  const useRelayCard =
    isGroupChat || compactParallel || (!finalReportBadge && (isRelayTurn || isConsecutiveAssistant));

  const checkpointCwd = turn.parallelWorktree?.baseCwd || effectiveCwd;

  const handleToggleCheckpointDiff = async () => {
    if (showCheckpointDiff) {
      setShowCheckpointDiff(false);
      return;
    }
    setShowCheckpointDiff(true);
    if (
      checkpointDiffText === null &&
      !loadingDiff &&
      checkpointCwd &&
      turn.checkpoint &&
      window.orchestrator
    ) {
      setLoadingDiff(true);
      setCheckpointDiffError(null);
      try {
        const diff = await window.orchestrator.getCheckpointDiff(
          checkpointCwd,
          turn.checkpoint.beforeTree,
          turn.checkpoint.afterTree,
        );
        if (mountedRef.current) {
          setCheckpointDiffText(diff);
        }
      } catch (error) {
        if (mountedRef.current) {
          setCheckpointDiffError(
            error instanceof Error ? error.message : "加载本轮代码差异失败。",
          );
        }
      } finally {
        if (mountedRef.current) {
          setLoadingDiff(false);
        }
      }
    }
  };

  const handleConfirmRollback = async () => {
    if (!onRollbackCheckpoint || !turn.checkpoint?.beforeTree || rollingBack) return;
    setRollingBack(true);
    try {
      await onRollbackCheckpoint(turn.id, turn.checkpoint.beforeTree);
      if (mountedRef.current) setConfirmingRollback(false);
    } catch {
      // Error surfaced by parent banner
    } finally {
      if (mountedRef.current) setRollingBack(false);
    }
  };

  const contextTokens = computeContextWindowTokens(turn.usage, turn.agentId);
  const turnTotalTokens = computeTurnTotalTokens(turn.usage, turn.agentId);
  const usageCompleteness = getTurnUsageCompleteness(turn.usage, turn.agentId);
  const apiCalls = turn.usage?.apiCalls;
  const completedToolCalls = turn.usage?.completedToolCalls;
  const isTurnUsageUnknown = usageCompleteness === "unknown" && Boolean(turn.usage?.turnUsageUnknown);
  const isTurnUsagePartial = usageCompleteness === "partial";
  const hasMultiStepUsage = Boolean(
    usageCompleteness === "full" &&
      apiCalls &&
      apiCalls > 1 &&
      turnTotalTokens !== null &&
      turnTotalTokens > 0,
  );
  const cacheStats = computeCacheHitStats(turn.usage, turn.agentId);
  const cachePct = cacheStats ? Math.round(cacheStats.hitRate * 100) : null;
  const effectiveBillable = computeEffectiveBillableTokens(turn.usage, turn.agentId);
  const usageTooltip = turn.usage
    ? [
        contextTokens !== null
          ? `当前上下文占用: ${formatCompactTokens(contextTokens)} tok`
          : "当前上下文占用: 未知（仅累计口径）",
        apiCalls ? `模型请求: ${apiCalls} 次` : "",
        completedToolCalls ? `工具完成: ${completedToolCalls} 次` : "",
        isTurnUsageUnknown
          ? "本轮消耗: 未知（缺少同会话上次快照基线，未重复计入历史）"
          : isTurnUsagePartial && turnTotalTokens !== null
            ? `本轮消耗: 部分已知（主请求用量未知，仅含摘要/重试开销 ${formatCompactTokens(turnTotalTokens)} tok，实际消耗可能更高）`
            : turnTotalTokens !== null && turnTotalTokens > 0
              ? `本轮累计: ${formatCompactTokens(turnTotalTokens)} tok`
              : "",
        !isTurnUsagePartial && turn.usage.auxiliaryTotalTokens
          ? `含摘要/重试消耗: ${formatCompactTokens(turn.usage.auxiliaryTotalTokens)} tok（不计入上下文占用）`
          : "",
        effectiveBillable > 0
          ? `估算加权用量: ~${formatCompactTokens(effectiveBillable)} tok（本地权重参考，非订阅额度）`
          : "",
        cacheStats && cachePct !== null
          ? `缓存命中率: ${cachePct}%${
              cacheStats.isPartialCoverage &&
              cacheStats.reportedCalls !== undefined &&
              cacheStats.totalCalls !== undefined
                ? `（仅覆盖 ${cacheStats.reportedCalls}/${cacheStats.totalCalls} 次请求，不对整轮下结论）`
                : ""
            } (${formatCompactTokens(cacheStats.cacheReadTokens)} / ${formatCompactTokens(cacheStats.totalPromptTokens)}，输入估算减负约 ${Math.round(cacheStats.hitRate * 90)}%)`
          : "缓存命中率: 未知（未上报）",
        turn.usage.cumulativeOutputTokens ?? turn.usage.outputTokens
          ? `输出: ${formatCompactTokens(
              turn.usage.cumulativeOutputTokens ?? turn.usage.outputTokens ?? 0,
            )} tok`
          : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  const durationText = isRunning ? "" : formatDuration(turn.durationMs);

  const hasThinking = Boolean(turn.thinking && turn.thinking.trim().length > 0);
  const toolCount = turn.toolCalls?.length ?? 0;

  const handleCopyReply = async () => {
    if (!displayContent.trim()) return;
    const ok = await copyToClipboard(displayContent);
    if (ok) markCopied();
  };

  const handleRunRetry = async (rollbackCode: boolean) => {
    if (!onRetryTurn || retrying || disabledActions) return;
    setRetrying(true);
    try {
      await onRetryTurn(turn.id, { rollbackCode });
      if (mountedRef.current) setConfirmingRetry(false);
    } catch {
      // Error surfaced by parent banner
    } finally {
      if (mountedRef.current) setRetrying(false);
    }
  };

  const handleTriggerRetryClick = () => {
    if (!onRetryTurn || retrying || disabledActions) return;
    if (hasSubsequentCodeChanges) {
      setConfirmingRetry((prev) => !prev);
      return;
    }
    void handleRunRetry(false);
  };

  const handleRunFork = async () => {
    if (!onForkThread || forking) return;
    setForking(true);
    try {
      await onForkThread(turn.id);
    } catch {
      // Error surfaced by parent banner
    } finally {
      if (mountedRef.current) setForking(false);
    }
  };

  const hasActionBarContent =
    displayContent.trim().length > 0 ||
    Boolean(mentionHandle) ||
    turn.status === "error" ||
    turn.status === "aborted";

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
        {turn.memberRole && (
          <span className="shrink-0 rounded-md bg-brand-50 px-1.5 py-0.5 text-[10.5px] font-medium text-brand-700 ring-1 ring-brand-200/60 ring-inset">
            {turn.memberRole}
          </span>
        )}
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
        {isGroupChat ? (
          !compactParallel &&
          turn.triggeredByHandle && (
            <span className="hidden shrink-0 truncate rounded-full bg-zinc-100 px-2 py-0 text-[10.5px] font-medium text-zinc-500 @[560px]:inline">
              回应 @{turn.triggeredByHandle}
            </span>
          )
        ) : finalReportBadge ? (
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
            <LiveElapsedTimer startedAt={turn.startedAt} />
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
            {isTurnUsageUnknown ? (
              <span>用量未知</span>
            ) : isTurnUsagePartial && turnTotalTokens !== null ? (
              <span>
                {compactParallel
                  ? `部分 ${formatCompactTokens(turnTotalTokens)}`
                  : `部分已知 · ${formatCompactTokens(turnTotalTokens)} tok`}
              </span>
            ) : hasMultiStepUsage ? (
              <span>
                {compactParallel
                  ? `${apiCalls}步 · ${formatCompactTokens(turnTotalTokens!)}`
                  : `${apiCalls}步 · 累计 ${formatCompactTokens(turnTotalTokens!)} tok`}
              </span>
            ) : (
              turnTotalTokens !== null &&
              turnTotalTokens > 0 && (
                <span>
                  {compactParallel
                    ? formatCompactTokens(turnTotalTokens)
                    : contextTokens === null
                      ? `累计 ${formatCompactTokens(turnTotalTokens)} tok`
                      : `${formatCompactTokens(turnTotalTokens)} tok`}
                </span>
              )
            )}
            {cacheStats && cachePct !== null && cacheStats.totalPromptTokens >= 5_000 && (
              <span
                className={cn(
                  cacheStats.isLowCache && !cacheStats.isPartialCoverage
                    ? "rounded-full bg-amber-50 px-1.5 py-0 font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset"
                    : "text-zinc-400",
                )}
              >
                {cacheStats.isPartialCoverage &&
                cacheStats.reportedCalls !== undefined &&
                cacheStats.totalCalls !== undefined
                  ? compactParallel
                    ? `${cachePct}% (${cacheStats.reportedCalls}/${cacheStats.totalCalls})`
                    : `缓存 ${cachePct}%（仅覆盖 ${cacheStats.reportedCalls}/${cacheStats.totalCalls}）`
                  : cacheStats.isLowCache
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
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-700 transition-colors hover:bg-brand-100/60"
              >
                <span>{showCompactedSummary ? "收起摘要" : "查看摘要"}</span>
                <ChevronRight
                  className={cn(
                    "h-3 w-3 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    showCompactedSummary && "rotate-90",
                  )}
                />
              </button>
            )}
          </div>
          {turn.compactedSummary && (
            <CollapsibleSection open={showCompactedSummary} unmountOnExit>
              <div className="max-h-72 overflow-y-auto border-t border-brand-100/80 bg-white/90 px-3.5 py-2.5 text-zinc-700">
                <MarkdownBlock
                  content={turn.compactedSummary}
                  cwd={effectiveCwd}
                  onOpenFile={onOpenFile}
                />
              </div>
            </CollapsibleSection>
          )}
        </div>
      )}

      {(hasThinking || toolCount > 0) && (
        <div className="mb-3">
          <div className="flex flex-wrap items-center gap-2">
            {hasThinking && (
              <button
                type="button"
                onClick={() => setShowThinking((prev) => !prev)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition-colors ring-inset",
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
                <ChevronRight
                  className={cn(
                    "h-3 w-3 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    showThinking && "rotate-90",
                  )}
                />
              </button>
            )}

            {toolCount > 0 && (
              <button
                type="button"
                onClick={() => setShowTools((prev) => !prev)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition-colors ring-inset",
                  showTools
                    ? "bg-zinc-100 text-zinc-900 ring-zinc-200"
                    : "bg-white text-zinc-500 ring-zinc-200/80 hover:bg-zinc-50 hover:text-zinc-900",
                )}
              >
                <Terminal className="h-3 w-3 text-zinc-400" />
                <span>执行了 {toolCount} 项操作</span>
                <ChevronRight
                  className={cn(
                    "h-3 w-3 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    showTools && "rotate-90",
                  )}
                />
              </button>
            )}
          </div>

          {hasThinking && turn.thinking && (
            <CollapsibleSection open={showThinking}>
              <div className="mt-2 max-h-60 overflow-y-auto rounded-r-lg border-l-2 border-brand-200 bg-zinc-50/70 py-2 pr-3 pl-3.5 text-[12.5px] leading-relaxed text-zinc-500 whitespace-pre-wrap">
                {turn.thinking.trim()}
              </div>
            </CollapsibleSection>
          )}

          {toolCount > 0 && turn.toolCalls && (
            <CollapsibleSection open={showTools} unmountOnExit>
              <div className="mt-2 max-h-72 overflow-y-auto border-l-2 border-zinc-200/80 pl-2">
                {turn.toolCalls.map((item) => (
                  <ToolCallRow key={item.id} item={item} />
                ))}
              </div>
            </CollapsibleSection>
          )}
        </div>
      )}

      {displayContent.trim().length > 0 ? (
        <MarkdownBlock
          content={displayContent}
          cwd={effectiveCwd}
          turnId={turn.id}
          memberHandle={turn.memberHandle}
          onOpenFile={onOpenFile}
          onOpenVisualArtifact={onOpenVisualArtifact}
          onVisualPromptAction={onVisualPromptAction}
        />
      ) : isRunning ? (
        <div className="flex items-center gap-2.5 py-1 text-sm text-zinc-500">
          <div className="flex items-center gap-1">
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
            <span className="typing-dot h-1.5 w-1.5 rounded-full bg-brand-500" />
          </div>
          <span>
            {isGroupChat
              ? "正在输入…"
              : isRelayTurn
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
        <div className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200/70 bg-zinc-50/70 px-3 py-2 text-xs">
            <button
              type="button"
              onClick={() => void handleToggleCheckpointDiff()}
              className="inline-flex items-center gap-1.5 font-medium text-zinc-700 transition-colors hover:text-zinc-950"
            >
              <FileDiff className="h-3.5 w-3.5 text-brand-500" />
              <span>本轮改动 {turn.checkpoint.changedFiles} 个文件</span>
              <span className="font-mono text-[11px] tabular-nums">
                <span className="text-emerald-600">+{turn.checkpoint.insertions}</span>{" "}
                <span className="text-rose-500">-{turn.checkpoint.deletions}</span>
              </span>
              <ChevronRight
                className={cn(
                  "h-3.5 w-3.5 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  showCheckpointDiff && "rotate-90",
                )}
              />
            </button>

            <div className="flex items-center gap-1.5">
              {turn.parallelWorktree ? (
                <span
                  title={turn.parallelWorktree.branch}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[10.5px] font-medium",
                    turn.parallelWorktree.status === "adopted"
                      ? "bg-emerald-50 text-emerald-700"
                      : turn.parallelWorktree.status === "discarded"
                        ? "bg-zinc-100 text-zinc-400"
                        : "bg-brand-50 text-brand-700",
                  )}
                >
                  <GitBranch className="h-3 w-3" />
                  <span>
                    {turn.parallelWorktree.status === "adopted"
                      ? "已合入主工作区"
                      : turn.parallelWorktree.status === "discarded"
                        ? "已丢弃分支"
                        : "独立 Worktree"}
                  </span>
                </span>
              ) : turn.checkpoint.rolledBackAt ? (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-400">
                  已回滚
                </span>
              ) : onRollbackCheckpoint ? (
                confirmingRollback ? (
                  <div className="animate-pop-in flex items-center gap-1">
                    <span className="text-[11px] text-zinc-500">恢复到此轮前？</span>
                    <button
                      type="button"
                      disabled={rollingBack}
                      onClick={() => void handleConfirmRollback()}
                      className="rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {rollingBack ? "回滚中…" : "确认回滚"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingRollback(false)}
                      className="rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 transition-colors hover:bg-zinc-200/70"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingRollback(true)}
                    title="一键将工作区恢复到本轮模型修改之前的状态"
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-600 shadow-card transition-colors hover:border-zinc-300 hover:text-zinc-950"
                  >
                    <Undo2 className="h-3 w-3" />
                    <span>回滚到此轮前</span>
                  </button>
                )
              ) : null}
            </div>
          </div>

          <CollapsibleSection open={showCheckpointDiff} unmountOnExit>
            <div className="mt-2 overflow-hidden rounded-xl border border-zinc-200/70 bg-white">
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
                    className="rounded px-1.5 py-0.5 font-medium text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-950"
                  >
                    引用 Diff 提问
                  </button>
                )}
              </div>
              <div className="max-h-72 overflow-auto py-2 font-mono text-[11px] leading-[1.6]">
                {loadingDiff ? (
                  <div className="px-3 py-2 text-zinc-400">正在加载本轮改动…</div>
                ) : checkpointDiffError ? (
                  <div className="px-3 py-2 text-rose-600">{checkpointDiffError}</div>
                ) : checkpointDiffLines.length > 0 ? (
                  <>
                    {(showFullDiff
                      ? checkpointDiffLines
                      : checkpointDiffLines.slice(0, MAX_INITIAL_DIFF_LINES)
                    ).map((line, idx) => {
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
                    })}
                    {!showFullDiff && checkpointDiffLines.length > MAX_INITIAL_DIFF_LINES && (
                      <div className="mt-1 border-t border-zinc-100 px-3 pt-2 text-center">
                        <button
                          type="button"
                          onClick={() => setShowFullDiff(true)}
                          className="rounded-md bg-zinc-100 px-2.5 py-1 font-sans text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-200/80 hover:text-zinc-900"
                        >
                          展开剩余 {checkpointDiffLines.length - MAX_INITIAL_DIFF_LINES} 行差异
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="px-3 py-2 text-zinc-400">无文本差异内容</div>
                )}
              </div>
            </div>
          </CollapsibleSection>
        </div>
      )}

      {!isGroupChat && !isRunning && hasActionBarContent && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 opacity-75 transition-opacity duration-150 group-hover/turn:opacity-100">
          <div className="flex flex-wrap items-center gap-1">
            {displayContent.trim().length > 0 && (
              <button
                type="button"
                onClick={() => void handleCopyReply()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
              >
                {copied ? (
                  <Check className="animate-badge-pop h-3 w-3 text-brand-600" />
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
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
              >
                <AtSign className="h-3 w-3" />
                <span>继续追问</span>
              </button>
            )}

            {!disabledActions && onRetryTurn && (
              confirmingRetry ? (
                <div className="animate-pop-in inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-zinc-50 px-1.5 py-0.5 text-[11px]">
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={() => void handleRunRetry(false)}
                    className="rounded px-1.5 py-0.5 font-medium text-zinc-700 hover:bg-white hover:text-zinc-950 disabled:opacity-50"
                  >
                    仅重试
                  </button>
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={() => void handleRunRetry(true)}
                    className="rounded bg-zinc-900 px-1.5 py-0.5 font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                  >
                    回滚代码并重试
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingRetry(false)}
                    className="rounded px-1 py-0.5 text-zinc-400 hover:text-zinc-700"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={retrying}
                  onClick={handleTriggerRetryClick}
                  title="从此轮对应的用户消息重新生成"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
                >
                  <RotateCcw className={cn("h-3 w-3", retrying && "animate-spin")} />
                  <span>重试</span>
                </button>
              )
            )}

            {onForkThread && (
              <button
                type="button"
                disabled={forking}
                onClick={() => void handleRunFork()}
                title="从此处分叉出一个独立新会话"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
              >
                <GitFork className="h-3 w-3" />
                <span>{forking ? "分叉中…" : "分叉"}</span>
              </button>
            )}

            {compactParallel && turn.parallelWorktree ? (
              turn.parallelWorktree.status === "adopted" ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2.5 py-1 text-[11.5px] font-medium text-emerald-700 ring-1 ring-emerald-200/70 ring-inset">
                  <Check className="h-3 w-3" />
                  <span>已采纳并合入</span>
                </span>
              ) : turn.parallelWorktree.status === "discarded" ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11.5px] text-zinc-400">
                  <span>已丢弃分支</span>
                </span>
              ) : turn.status !== "completed" ? (
                <span
                  title="仅成功完成的方案支持一键合入；未完成或已中止方案仅保留查看 Diff 与清理入口"
                  className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11.5px] text-zinc-500"
                >
                  <span>
                    {turn.status === "aborted"
                      ? "已中止 · 仅看 Diff"
                      : turn.status === "error"
                        ? "执行失败 · 仅看 Diff"
                        : "未完成 · 仅看 Diff"}
                  </span>
                </span>
              ) : !turn.parallelWorktree.baseBranch && !turn.parallelWorktree.baseHead ? (
                <span
                  title="升级前生成的旧版方案未记录原目标分支，为防误合已禁用一键合入；可查看上方 Diff 后按需手工合入"
                  className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11.5px] text-zinc-500"
                >
                  <span>旧版方案 · 仅看 Diff</span>
                </span>
              ) : (
                onAdoptParallelWorktree && (
                  <button
                    type="button"
                    disabled={disabledActions || adoptingWorktree}
                    onClick={() => {
                      if (adoptingWorktree) return;
                      setAdoptingWorktree(true);
                      void onAdoptParallelWorktree(turn.id).finally(() => {
                        if (mountedRef.current) setAdoptingWorktree(false);
                      });
                    }}
                    title={
                      turn.parallelWorktree.baseBranch
                        ? `将此模型独立 Worktree 分支的改动合入原分支 ${turn.parallelWorktree.baseBranch}（其余候选分支会先保留供参考，确认后可手动清理）`
                        : "将此模型独立 Worktree 分支的改动合入原工作区（其余候选分支会先保留供参考，确认后可手动清理）"
                    }
                    className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-card transition hover:bg-brand-700 disabled:opacity-50"
                  >
                    {adoptingWorktree ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <GitBranch className="h-3 w-3" />
                    )}
                    <span>
                      {adoptingWorktree
                        ? "正在合入…"
                        : (turn.checkpoint?.changedFiles ?? 0) > 0
                          ? "采纳并合入代码"
                          : "采纳此方案"}
                    </span>
                  </button>
                )
              )
            ) : (
              compactParallel &&
              onAdoptParallel &&
              mentionHandle && (
                <button
                  type="button"
                  onClick={() => onAdoptParallel(mentionHandle)}
                  className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-card transition hover:bg-brand-700"
                >
                  <Check className="h-3 w-3" />
                  <span>采纳此方案</span>
                </button>
              )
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

  if (isGroupChat) {
    const timeStamp = (turn.finishedAt ?? turn.startedAt)
      ? new Date(turn.finishedAt ?? turn.startedAt).toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        })
      : undefined;

    return (
      <article
        className={cn(
          "group/turn flex items-start gap-3 pr-[6%]",
          isFreshTurn && "animate-msg-assistant",
        )}
      >
        {/* Clickable IM Member Avatar (click to @mention like WeChat/Slack) */}
        <button
          type="button"
          onClick={() => mentionHandle && onMentionHandle?.(mentionHandle)}
          title={mentionHandle ? `点击 @${mentionHandle}` : groupNickname}
          className={cn(
            "mt-0.5 shrink-0 rounded-full transition-transform duration-150 hover:scale-[1.04]",
            isRunning
              ? "ring-2 ring-brand-400/75 ring-offset-2 ring-offset-[#f7f6f3]"
              : "ring-1 ring-zinc-200/80",
          )}
        >
          <ModelLogoAvatar
            agentId={turn.agentId}
            model={cleanModel}
            handle={turn.memberHandle}
            size="lg"
            shape="circle"
          />
        </button>

        <div className="min-w-0 flex-1">
          {/* Chat Sender Line */}
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => mentionHandle && onMentionHandle?.(mentionHandle)}
                title={mentionHandle ? `点击 @${mentionHandle}` : groupNickname}
                className="truncate text-[13px] font-semibold tracking-tight text-zinc-900 transition hover:text-brand-700"
              >
                {groupNickname}
              </button>
              {turn.memberRole && (
                <span className="shrink-0 rounded-md bg-brand-50 px-1.5 py-0 text-[10.5px] font-medium text-brand-700 ring-1 ring-brand-200/60 ring-inset">
                  {turn.memberRole}
                </span>
              )}
              {descriptor && (
                <span className="shrink-0 text-[11px] text-zinc-400">
                  {descriptor.shortName}
                  {turn.reasoningEffort
                    ? ` · ${REASONING_EFFORT_LABELS[turn.reasoningEffort].shortLabel}`
                    : ""}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-400 tabular-nums">
              {isRunning ? (
                <span className="inline-flex items-center gap-1 font-medium text-brand-600">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>正在输入</span>
                  <LiveElapsedTimer startedAt={turn.startedAt} />
                </span>
              ) : turn.status === "aborted" ? (
                turn.guardTriggered ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset">
                    <ShieldAlert className="h-3 w-3" />
                    <span>保护暂停</span>
                  </span>
                ) : (
                  <span className="text-[11px] text-zinc-400">已打断</span>
                )
              ) : (
                <div className="flex items-center gap-1.5" title={usageTooltip}>
                  {durationText && <span>{durationText}</span>}
                  {isTurnUsageUnknown ? (
                    <span>用量未知</span>
                  ) : isTurnUsagePartial && turnTotalTokens !== null ? (
                    <span>部分 {formatCompactTokens(turnTotalTokens)}</span>
                  ) : hasMultiStepUsage ? (
                    <span>
                      {apiCalls}步 · {formatCompactTokens(turnTotalTokens!)}
                    </span>
                  ) : (
                    turnTotalTokens !== null &&
                    turnTotalTokens > 0 && <span>{formatCompactTokens(turnTotalTokens)}</span>
                  )}
                  {cacheStats && cachePct !== null && cacheStats.totalPromptTokens >= 5_000 && (
                    <span
                      className={cn(
                        cacheStats.isLowCache && !cacheStats.isPartialCoverage
                          ? "rounded-full bg-amber-50 px-1.5 py-0 font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset"
                          : "text-zinc-400",
                      )}
                    >
                      {cacheStats.isPartialCoverage &&
                      cacheStats.reportedCalls !== undefined &&
                      cacheStats.totalCalls !== undefined
                        ? `${cachePct}% (${cacheStats.reportedCalls}/${cacheStats.totalCalls})`
                        : cacheStats.isLowCache
                          ? `低缓存 ${cachePct}%`
                          : `${cachePct}%`}
                    </span>
                  )}
                  {timeStamp && <span className="font-mono text-[10.5px] text-zinc-300">{timeStamp}</span>}
                </div>
              )}
            </div>
          </div>

          {/* IM Chat Bubble */}
          <div className="rounded-[20px] rounded-tl-[6px] border border-zinc-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgb(20_18_16/0.04)]">
            {effectiveReplyPreview && (
              <div className="mb-2.5 flex items-start gap-1.5 rounded-xl border-l-2 border-l-brand-400 bg-zinc-50/90 px-2.5 py-1.5 text-[12px] leading-snug text-zinc-500">
                <CornerUpLeft className="mt-0.5 h-3 w-3 shrink-0 text-brand-500" />
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-zinc-700">
                    回复 @{effectiveReplyPreview.handle}
                  </span>
                  {effectiveReplyPreview.excerpt && (
                    <span className="ml-1.5 text-zinc-500">{effectiveReplyPreview.excerpt}</span>
                  )}
                </div>
              </div>
            )}

            {traceAndBody}
          </div>

          {/* Subtle Hover Action Strip Below Bubble */}
          {!isRunning && hasActionBarContent && (
            <div
              className={cn(
                "mt-1 flex flex-wrap items-center gap-1 px-1 transition",
                confirmingRetry ? "opacity-100" : "opacity-0 group-hover/turn:opacity-100",
              )}
            >
              {onMentionHandle && mentionHandle && (
                <button
                  type="button"
                  onClick={() => onMentionHandle(mentionHandle)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 transition hover:bg-white hover:text-zinc-900"
                >
                  <CornerUpLeft className="h-3 w-3" />
                  <span>回复 @{groupNickname}</span>
                </button>
              )}
              {displayContent.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleCopyReply()}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-white hover:text-zinc-900"
                >
                  {copied ? (
                    <Check className="animate-badge-pop h-3 w-3 text-brand-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
              )}
              {!disabledActions && onRetryTurn && (
                confirmingRetry ? (
                  <div className="animate-pop-in inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-1.5 py-0.5 text-[11px] shadow-card">
                    <button
                      type="button"
                      disabled={retrying}
                      onClick={() => void handleRunRetry(false)}
                      className="rounded px-1.5 py-0.5 font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                    >
                      仅重试
                    </button>
                    <button
                      type="button"
                      disabled={retrying}
                      onClick={() => void handleRunRetry(true)}
                      className="rounded bg-zinc-900 px-1.5 py-0.5 font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                    >
                      回滚代码并重试
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingRetry(false)}
                      className="rounded px-1 py-0.5 text-zinc-400 hover:text-zinc-700"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={handleTriggerRetryClick}
                    title="从此轮对应的用户消息重新发起讨论"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 transition hover:bg-white hover:text-zinc-900 disabled:opacity-50"
                  >
                    <RotateCcw className={cn("h-3 w-3", retrying && "animate-spin")} />
                    <span>重试</span>
                  </button>
                )
              )}
              {onForkThread && (
                <button
                  type="button"
                  disabled={forking}
                  onClick={() => void handleRunFork()}
                  title="从此处分叉出一个独立新群聊"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 transition hover:bg-white hover:text-zinc-900 disabled:opacity-50"
                >
                  <GitFork className="h-3 w-3" />
                  <span>{forking ? "分叉中…" : "分叉"}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </article>
    );
  }

  return (
    <div className={cn(isFreshTurn && "animate-msg-assistant")}>
      {!isGroupChat && !suppressRelayBanner && !finalReportBadge && isRelayTurn && turn.triggeredByHandle && (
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
}, areMessageTurnPropsEqual);
