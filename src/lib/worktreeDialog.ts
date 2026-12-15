import type { Turn, TurnCheckpoint, WorktreeSafetySummary } from "../../shared/types";

export interface WorktreeConfirmDialogState {
  kind: "remove-worktree" | "discard-parallel" | "delete-thread" | "remove-workspace";
  title: string;
  message: string;
  safetyItems: WorktreeSafetySummary[];
  threadId?: string;
  workspaceId?: string;
  parallelGroupId?: string;
  busy?: boolean;
}

export type WorktreeConfirmMode = "force" | "keepWorktrees";

export type ResolvedWorktreeConfirmAction =
  | { kind: "remove-worktree"; threadId: string; force: true }
  | { kind: "discard-parallel"; threadId: string; parallelGroupId: string; force: true }
  | {
      kind: "delete-thread";
      threadId: string;
      options: { force?: boolean; keepWorktrees?: boolean };
    }
  | {
      kind: "remove-workspace";
      workspaceId: string;
      options: { force?: boolean; keepWorktrees?: boolean };
    };

/**
 * Resolves the exact target and flags for a destructive Worktree confirmation dialog.
 * Strictly binds to the IDs captured on `dialog` when it opened — never falling back to
 * a potentially switched `activeThreadId`.
 */
export function resolveWorktreeConfirmAction(
  dialog: WorktreeConfirmDialogState,
  mode: WorktreeConfirmMode,
): ResolvedWorktreeConfirmAction | null {
  if (dialog.kind === "remove-worktree") {
    if (!dialog.threadId) return null;
    return { kind: "remove-worktree", threadId: dialog.threadId, force: true };
  }
  if (dialog.kind === "discard-parallel") {
    if (!dialog.threadId || !dialog.parallelGroupId) return null;
    return {
      kind: "discard-parallel",
      threadId: dialog.threadId,
      parallelGroupId: dialog.parallelGroupId,
      force: true,
    };
  }
  const options = mode === "keepWorktrees" ? { keepWorktrees: true } : { force: true };
  if (dialog.kind === "delete-thread") {
    if (!dialog.threadId) return null;
    return { kind: "delete-thread", threadId: dialog.threadId, options };
  }
  if (dialog.kind === "remove-workspace") {
    if (!dialog.workspaceId) return null;
    return { kind: "remove-workspace", workspaceId: dialog.workspaceId, options };
  }
  return null;
}

/**
 * Resolves the target thread ID for a worktree operation.
 * An explicit threadId (such as one captured by a confirmation dialog) always wins over
 * the currently active thread.
 */
export function resolveWorktreeTargetThreadId(
  explicitThreadId: string | undefined,
  activeThreadId: string | null | undefined,
): string | null {
  return explicitThreadId || activeThreadId || null;
}

/**
 * Stable per-thread busy key for parallel candidate worktree cleanup actions,
 * preventing duplicate same-frame `discardParallelWorktrees` IPCs from racing.
 */
export function makeParallelGroupBusyKey(threadId: string, parallelGroupId: string): string {
  return `${threadId}::${parallelGroupId}`;
}

/**
 * Selects the best working directory for inspecting a turn's checkpoint diff:
 * while a parallel candidate worktree is still active on disk, read from its
 * own directory; once adopted or discarded, fall back to `baseCwd` / `effectiveCwd`.
 */
export function resolveCheckpointCwd(
  turn: Pick<Turn, "parallelWorktree">,
  effectiveCwd?: string,
): string {
  if (turn.parallelWorktree) {
    if (turn.parallelWorktree.status === "active" && turn.parallelWorktree.path) {
      return turn.parallelWorktree.path;
    }
    return turn.parallelWorktree.baseCwd || effectiveCwd || "";
  }
  return effectiveCwd || "";
}

export type CheckpointRollbackView =
  | { kind: "rolled-back" }
  | { kind: "can-rollback" }
  | { kind: "readonly"; label: string; title: string }
  | { kind: "hidden" };

/**
 * Resolves the rollback affordance or explanatory read-only badge for a non-parallel
 * turn checkpoint, surfacing explicit reasons whenever `origin` or `afterTree` is absent.
 */
export function resolveCheckpointRollbackView(
  checkpoint: Pick<TurnCheckpoint, "origin" | "afterTree" | "rolledBackAt">,
  options: { hasRollbackHandler: boolean; disabledActions: boolean },
): CheckpointRollbackView {
  if (checkpoint.rolledBackAt) {
    return { kind: "rolled-back" };
  }
  if (!checkpoint.origin) {
    return {
      kind: "readonly",
      label: "仅查看",
      title: "未记录检查点的工作树与分支，只能查看差异",
    };
  }
  if (typeof checkpoint.origin.scopePrefix !== "string") {
    return {
      kind: "readonly",
      label: "仅查看（旧版无范围）",
      title: "旧检查点未记录目录范围，无法安全校验可恢复范围，仅支持查看差异",
    };
  }
  if (!checkpoint.afterTree) {
    return {
      kind: "readonly",
      label: "仅查看（未捕获结束快照）",
      title: "未捕获本轮结束时的工作树快照，无法安全校验后回滚，仅支持查看差异",
    };
  }
  if (options.hasRollbackHandler && !options.disabledActions) {
    return { kind: "can-rollback" };
  }
  return { kind: "hidden" };
}
