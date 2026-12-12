import { describe, expect, it } from "vitest";
import {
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
});
