import { AlertTriangle, Check, GitMerge, Loader2, RefreshCw, X } from "lucide-react";
import type { WorktreeMergeReviewBundle, WorktreeMergeReviewToken } from "../../shared/types";

export interface WorktreeMergeReviewDialogProps {
  open: boolean;
  title: string;
  loading: boolean;
  submitting: boolean;
  bundle: WorktreeMergeReviewBundle | null;
  staleNotice?: string | null;
  conflictPaths?: string[] | null;
  error?: string | null;
  onRefresh: () => void;
  onConfirm: (review: WorktreeMergeReviewToken) => void;
  onClose: () => void;
}

function shortRef(ref: string | null): string {
  if (!ref) return "分离 HEAD";
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

export function WorktreeMergeReviewDialog({
  open,
  title,
  loading,
  submitting,
  bundle,
  staleNotice,
  conflictPaths,
  error,
  onRefresh,
  onConfirm,
  onClose,
}: WorktreeMergeReviewDialogProps) {
  if (!open) return null;

  const review = bundle?.review;
  const isReady = Boolean(
    !loading && !submitting && bundle?.ok && bundle.status === "ready" && review && !error,
  );
  const diffLines = (bundle?.diff ?? "").split(/\r?\n/);
  const visibleLines = diffLines.slice(0, 600);
  const truncated = diffLines.length > 600;
  const blockingMessage =
    error || (bundle && bundle.status !== "ready" ? bundle.error : null) || null;
  const showStaleNotice = Boolean(staleNotice && staleNotice !== blockingMessage);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/35 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-zinc-100 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <GitMerge className="h-4 w-4 shrink-0 text-brand-600" />
            <h2 className="truncate text-sm font-semibold text-zinc-900">{title}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={loading || submitting}
              onClick={onRefresh}
              title="重新加载审阅快照"
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              title="关闭"
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-45"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 text-xs text-zinc-700">
          {showStaleNotice && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-[11.5px] leading-relaxed text-amber-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>{staleNotice}</span>
            </div>
          )}

          {blockingMessage && (
            <div className="flex flex-col gap-1.5 rounded-xl border border-rose-200 bg-rose-50/90 px-3 py-2.5 text-[11.5px] leading-relaxed text-rose-800">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                <span>{blockingMessage}</span>
              </div>
              {conflictPaths && conflictPaths.length > 0 && (
                <div className="flex flex-wrap gap-1 pl-5">
                  {conflictPaths.slice(0, 12).map((p) => (
                    <span
                      key={p}
                      className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-rose-700 ring-1 ring-inset ring-rose-200"
                    >
                      {p}
                    </span>
                  ))}
                  {conflictPaths.length > 12 && (
                    <span className="text-[10px] text-rose-600">
                      +{conflictPaths.length - 12} 项
                    </span>
                  )}
                </div>
              )}
              {bundle?.targetDirtyPaths && bundle.targetDirtyPaths.length > 0 && (
                <div className="flex flex-wrap gap-1 pl-5">
                  {bundle.targetDirtyPaths.slice(0, 12).map((p) => (
                    <span
                      key={p}
                      className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-rose-700 ring-1 ring-inset ring-rose-200"
                    >
                      {p}
                    </span>
                  ))}
                  {bundle.targetDirtyPaths.length > 12 && (
                    <span className="text-[10px] text-rose-600">
                      +{bundle.targetDirtyPaths.length - 12} 项
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin text-brand-500" />
              <span>正在冻结候选快照并计算合并差异…</span>
            </div>
          ) : review ? (
            <>
              <div className="grid grid-cols-1 gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-[11px] sm:grid-cols-2">
                <div className="space-y-0.5">
                  <div className="text-[10px] font-medium text-zinc-400">候选快照（锁定合入版本）</div>
                  <div className="font-mono text-zinc-800">
                    {review.candidateBranch} @ {review.candidateHeadSha.slice(0, 8)}
                    {review.candidateDirty ? "（含未提交快照）" : ""}
                  </div>
                  <div className="font-mono text-[10px] text-zinc-500">
                    tree: {review.candidateTreeSha.slice(0, 12)}
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div className="text-[10px] font-medium text-zinc-400">目标基线</div>
                  <div className="font-mono text-zinc-800">
                    {shortRef(review.targetBranch)} @ {review.targetHeadSha.slice(0, 8)}
                    {review.targetAheadCount > 0 ? `（领先基线 ${review.targetAheadCount} 个提交）` : ""}
                  </div>
                  <div className="font-mono text-[10px] text-zinc-500">
                    base: {review.mergeBaseSha.slice(0, 8)} · 共 {review.changedPaths.length} 个变更文件
                  </div>
                </div>
              </div>

              {review.changedPaths.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {review.changedPaths.slice(0, 20).map((filePath) => (
                    <span
                      key={filePath}
                      className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[10.5px] text-zinc-700"
                    >
                      {filePath}
                    </span>
                  ))}
                  {review.changedPaths.length > 20 && (
                    <span className="px-1 py-0.5 text-[10.5px] text-zinc-400">
                      +{review.changedPaths.length - 20} 个文件
                    </span>
                  )}
                </div>
              )}

              <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-zinc-50/40">
                <div className="border-b border-zinc-100 bg-white px-3 py-1.5 text-[11px] font-medium text-zinc-600">
                  冻结 Diff 预览（确认后仅合入上方 tree 快照）
                </div>
                {bundle?.diff && bundle.diff.trim().length > 0 ? (
                  <pre className="max-h-80 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-800 whitespace-pre">
                    {visibleLines.join("\n")}
                    {truncated ? `\n\n...（Diff 共 ${diffLines.length} 行，仅展示前 600 行）` : ""}
                  </pre>
                ) : (
                  <div className="px-3 py-6 text-center text-[11px] text-zinc-400">
                    相对分叉基线暂无文本差异。
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-zinc-100 bg-zinc-50/60 px-5 py-3">
          <span className="text-[11px] text-zinc-500">
            合入前会同时锁定候选与目标工作树复查；若有新改动或目标前进，将刷新 Diff 要求重新确认。
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-45"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!isReady}
              onClick={() => {
                if (isReady && review) onConfirm(review);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>{submitting ? "正在复查并合入…" : "确认合入此版本"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
