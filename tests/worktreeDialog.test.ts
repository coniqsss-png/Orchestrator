import { describe, expect, it } from "vitest";
import { tryBeginSingleFlight } from "../src/lib/asyncGuards";
import {
  makeParallelGroupBusyKey,
  resolveCheckpointCwd,
  resolveCheckpointRollbackView,
  resolveWorktreeConfirmAction,
  resolveWorktreeTargetThreadId,
  type WorktreeConfirmDialogState,
} from "../src/lib/worktreeDialog";

function makeDialog(
  overrides: Partial<WorktreeConfirmDialogState> & Pick<WorktreeConfirmDialogState, "kind">,
): WorktreeConfirmDialogState {
  return {
    title: "Confirm",
    message: "Uncommitted worktree changes detected",
    safetyItems: [],
    ...overrides,
  };
}

describe("worktree confirm dialog target resolution", () => {
  it("always targets dialog.threadId over a switched activeThreadId for remove-worktree", () => {
    const dialog = makeDialog({ kind: "remove-worktree", threadId: "thread-original" });
    const switchedActiveThreadId = "thread-switched-by-notification";

    const action = resolveWorktreeConfirmAction(dialog, "force");
    expect(action).toEqual({
      kind: "remove-worktree",
      threadId: "thread-original",
      force: true,
    });

    const target = resolveWorktreeTargetThreadId(action?.kind === "remove-worktree" ? action.threadId : undefined, switchedActiveThreadId);
    expect(target).toBe("thread-original");
  });

  it("always targets dialog.threadId and dialog.parallelGroupId over a switched activeThreadId for discard-parallel", () => {
    const dialog = makeDialog({
      kind: "discard-parallel",
      threadId: "thread-a",
      parallelGroupId: "group-42",
    });
    const switchedActiveThreadId = "thread-b";

    const action = resolveWorktreeConfirmAction(dialog, "force");
    expect(action).toEqual({
      kind: "discard-parallel",
      threadId: "thread-a",
      parallelGroupId: "group-42",
      force: true,
    });

    const target = resolveWorktreeTargetThreadId(
      action?.kind === "discard-parallel" ? action.threadId : undefined,
      switchedActiveThreadId,
    );
    expect(target).toBe("thread-a");
  });

  it("returns null rather than falling back to activeThreadId when destructive dialog target IDs are missing", () => {
    expect(resolveWorktreeConfirmAction(makeDialog({ kind: "remove-worktree" }), "force")).toBeNull();
    expect(
      resolveWorktreeConfirmAction(
        makeDialog({ kind: "discard-parallel", parallelGroupId: "group-1" }),
        "force",
      ),
    ).toBeNull();
    expect(
      resolveWorktreeConfirmAction(
        makeDialog({ kind: "discard-parallel", threadId: "thread-1" }),
        "force",
      ),
    ).toBeNull();
    expect(resolveWorktreeConfirmAction(makeDialog({ kind: "delete-thread" }), "force")).toBeNull();
    expect(
      resolveWorktreeConfirmAction(makeDialog({ kind: "remove-workspace" }), "force"),
    ).toBeNull();
  });

  it("resolves force vs keepWorktrees options for delete-thread and remove-workspace", () => {
    const deleteDialog = makeDialog({ kind: "delete-thread", threadId: "thread-9" });
    expect(resolveWorktreeConfirmAction(deleteDialog, "force")).toEqual({
      kind: "delete-thread",
      threadId: "thread-9",
      options: { force: true },
    });
    expect(resolveWorktreeConfirmAction(deleteDialog, "keepWorktrees")).toEqual({
      kind: "delete-thread",
      threadId: "thread-9",
      options: { keepWorktrees: true },
    });

    const removeWsDialog = makeDialog({ kind: "remove-workspace", workspaceId: "ws-7" });
    expect(resolveWorktreeConfirmAction(removeWsDialog, "force")).toEqual({
      kind: "remove-workspace",
      workspaceId: "ws-7",
      options: { force: true },
    });
    expect(resolveWorktreeConfirmAction(removeWsDialog, "keepWorktrees")).toEqual({
      kind: "remove-workspace",
      workspaceId: "ws-7",
      options: { keepWorktrees: true },
    });
  });

  it("falls back to activeThreadId only when no explicit threadId is supplied", () => {
    expect(resolveWorktreeTargetThreadId("dialog-thread", "active-thread")).toBe("dialog-thread");
    expect(resolveWorktreeTargetThreadId(undefined, "active-thread")).toBe("active-thread");
    expect(resolveWorktreeTargetThreadId(undefined, null)).toBeNull();
    expect(resolveWorktreeTargetThreadId("", undefined)).toBeNull();
  });

  it("blocks same-frame confirm double-clicks synchronously and isolates parallel discard busy keys per thread/group (F33)", () => {
    const confirmBusyRef = { current: false };
    expect(tryBeginSingleFlight(confirmBusyRef)).toBe(true);
    // Same-frame second click is rejected synchronously before React re-renders
    expect(tryBeginSingleFlight(confirmBusyRef)).toBe(false);
    confirmBusyRef.current = false;
    expect(tryBeginSingleFlight(confirmBusyRef)).toBe(true);

    const keyA1 = makeParallelGroupBusyKey("thread-a", "group-1");
    const keyA2 = makeParallelGroupBusyKey("thread-a", "group-2");
    const keyB1 = makeParallelGroupBusyKey("thread-b", "group-1");
    expect(keyA1).not.toBe(keyA2);
    expect(keyA1).not.toBe(keyB1);
  });

  it("prefers active parallel worktree path for checkpoint diffs and falls back to baseCwd after adopt/discard (F33)", () => {
    expect(
      resolveCheckpointCwd(
        {
          parallelWorktree: {
            path: "/repo/.worktrees/cand-1",
            branch: "cand-1",
            baseCwd: "/repo",
            status: "active",
          },
        },
        "/repo/other",
      ),
    ).toBe("/repo/.worktrees/cand-1");

    expect(
      resolveCheckpointCwd(
        {
          parallelWorktree: {
            path: "/repo/.worktrees/cand-1",
            branch: "cand-1",
            baseCwd: "/repo",
            status: "adopted",
          },
        },
        "/repo/other",
      ),
    ).toBe("/repo");

    expect(
      resolveCheckpointCwd(
        {
          parallelWorktree: {
            path: "/repo/.worktrees/cand-1",
            branch: "cand-1",
            baseCwd: "/repo",
            status: "discarded",
          },
        },
        "/repo/other",
      ),
    ).toBe("/repo");

    expect(resolveCheckpointCwd({}, "/repo/main")).toBe("/repo/main");
  });

  it("shows explicit read-only explanation when checkpoint has origin but lacks afterTree (F33)", () => {
    const origin = {
      worktreeRoot: "/repo",
      gitDir: "/repo/.git",
      branch: "main",
      headSha: "abc123",
      scopePrefix: "",
    };

    // Legacy checkpoint with origin but missing scopePrefix is inspect-only (A1)
    expect(
      resolveCheckpointRollbackView(
        {
          origin: {
            worktreeRoot: "/repo",
            gitDir: "/repo/.git",
            branch: "main",
            headSha: "abc123",
          },
          afterTree: "tree-after",
        },
        { hasRollbackHandler: true, disabledActions: false },
      ),
    ).toMatchObject({ kind: "readonly", label: "仅查看（旧版无范围）" });

    expect(
      resolveCheckpointRollbackView(
        { origin, afterTree: undefined, rolledBackAt: undefined },
        { hasRollbackHandler: true, disabledActions: false },
      ),
    ).toEqual({
      kind: "readonly",
      label: "仅查看（未捕获结束快照）",
      title: "未捕获本轮结束时的工作树快照，无法安全校验后回滚，仅支持查看差异",
    });

    // Incomplete checkpoint stays explained even while actions are disabled
    expect(
      resolveCheckpointRollbackView(
        { origin, afterTree: undefined },
        { hasRollbackHandler: false, disabledActions: true },
      ),
    ).toMatchObject({ kind: "readonly", label: "仅查看（未捕获结束快照）" });

    // Missing origin shows legacy read-only notice
    expect(
      resolveCheckpointRollbackView(
        { origin: undefined, afterTree: "tree-after" },
        { hasRollbackHandler: true, disabledActions: false },
      ),
    ).toMatchObject({ kind: "readonly", label: "仅查看" });

    // Complete checkpoint allows rollback only when enabled and handler exists
    expect(
      resolveCheckpointRollbackView(
        { origin, afterTree: "tree-after" },
        { hasRollbackHandler: true, disabledActions: false },
      ),
    ).toEqual({ kind: "can-rollback" });
    expect(
      resolveCheckpointRollbackView(
        { origin, afterTree: "tree-after" },
        { hasRollbackHandler: true, disabledActions: true },
      ),
    ).toEqual({ kind: "hidden" });
    expect(
      resolveCheckpointRollbackView(
        { origin, afterTree: "tree-after", rolledBackAt: "2026-01-01T00:00:00Z" },
        { hasRollbackHandler: true, disabledActions: false },
      ),
    ).toEqual({ kind: "rolled-back" });
  });
});
