import type { WorktreeSafetySummary } from "../../shared/types";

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
