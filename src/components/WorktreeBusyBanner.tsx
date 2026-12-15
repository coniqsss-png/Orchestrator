import { Clock, GitBranch, Loader2, Lock, X } from "lucide-react";
import type { WorktreeLockHolder } from "../../shared/types";

export interface WorktreeBusyBannerProps {
  mode: "conflict" | "queued";
  message: string;
  holder?: WorktreeLockHolder;
  busyAction?: "waiting" | "creating-worktree" | "canceling" | null;
  canCreateWorktree?: boolean;
  onWait?: () => void;
  onCreateWorktree?: () => void;
  onCancelWait?: () => void;
  onDismiss?: () => void;
}

export function describeLockHolder(holder?: WorktreeLockHolder): string {
  if (!holder) return "当前工作树正忙";
  const actor = holder.memberHandle ? `@${holder.memberHandle}` : holder.label || "写入任务";
  const where = holder.threadTitle ? ` · 会话「${holder.threadTitle}」` : "";
  if (holder.state === "stopping") return `${actor}${where} 正在停止并等待子进程退出`;
  if (holder.state === "stuck") return `${actor}${where} 子进程尚未完全退出，写锁暂未释放`;
  return `${actor}${where} 正在写入当前工作树`;
}

export function WorktreeBusyBanner({
  mode,
  message,
  holder,
  busyAction = null,
  canCreateWorktree = true,
  onWait,
  onCreateWorktree,
  onCancelWait,
  onDismiss,
}: WorktreeBusyBannerProps) {
  const isActionBusy = busyAction !== null;
  return (
    <div className="pointer-events-none absolute top-14 right-0 left-0 z-30 flex justify-center px-5">
      <div className="pointer-events-auto flex w-full max-w-[680px] flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-amber-200/90 bg-white/95 px-3.5 py-2.5 text-xs text-zinc-700 shadow-pop backdrop-blur-md">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {mode === "queued" ? (
            <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-amber-600" />
          ) : (
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          )}
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium text-zinc-900">
              {mode === "queued" ? "已加入当前工作树等待队列" : "当前工作树已有写入任务"}
            </div>
            <div className="break-words text-[11px] leading-relaxed text-zinc-600">
              {holder ? describeLockHolder(holder) : message}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {mode === "conflict" ? (
            <>
              {onWait && (
                <button
                  type="button"
                  disabled={isActionBusy}
                  onClick={onWait}
                  className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50"
                >
                  {busyAction === "waiting" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Clock className="h-3 w-3" />
                  )}
                  <span>等待当前任务结束</span>
                </button>
              )}
              {canCreateWorktree && onCreateWorktree && (
                <button
                  type="button"
                  disabled={isActionBusy}
                  onClick={onCreateWorktree}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 hover:text-zinc-950 disabled:opacity-50"
                >
                  {busyAction === "creating-worktree" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <GitBranch className="h-3 w-3" />
                  )}
                  <span>新建隔离工作树</span>
                </button>
              )}
              {onDismiss && (
                <button
                  type="button"
                  disabled={isActionBusy}
                  onClick={onDismiss}
                  title="关闭"
                  className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          ) : (
            onCancelWait && (
              <button
                type="button"
                disabled={isActionBusy}
                onClick={onCancelWait}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 hover:text-zinc-950 disabled:opacity-50"
              >
                {busyAction === "canceling" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <X className="h-3 w-3" />
                )}
                <span>取消等待</span>
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
