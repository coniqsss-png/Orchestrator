import { describe, expect, it } from "vitest";
import type { Turn } from "../shared/types";
import {
  buildCodeChangesSignature,
  buildGroupReplyPreviewMapFromSignature,
  buildGroupReplyPreviewSignature,
  buildRunningMembersSignature,
  buildUserTurnOrderSignature,
  computeReplyExcerpt,
  computeRunningMemberKeysFromSignature,
  computeTurnsWithSubsequentCodeChangesFromSignature,
  computeTurnsWithSubsequentUserTurnFromSignature,
  getCachedTurnReplyExcerpt,
  resolveGlobalShortcutAction,
  type GlobalShortcutModalState,
} from "../src/lib/appStreamingMemo";

function makeTurn(overrides: Partial<Turn>): Turn {
  return {
    id: overrides.id ?? "t1",
    role: overrides.role ?? "assistant",
    status: overrides.status ?? "completed",
    agentId: overrides.agentId ?? "claude-code",
    content: overrides.content ?? "",
    startedAt: "2026-12-14T00:00:00Z",
    ...overrides,
  };
}

describe("App streaming memo & group reply preview cache (F23)", () => {
  it("computes O(N) group reply previews accurately and stays invariant across 60fps streaming deltas", () => {
    const turnA1 = makeTurn({
      id: "a1",
      role: "assistant",
      memberHandle: "claude/opus",
      content: "## 架构方案\n先做 `缓存` 与 **分层**\n```ts\nconst x = 1;\n```\n然后推进落地。",
    });
    const turnB1 = makeTurn({
      id: "b1",
      role: "assistant",
      memberHandle: "codex/gpt",
      triggeredByHandle: "claude/opus",
      content: "同意，建议补充并发单飞锁。",
    });
    const turnA2 = makeTurn({
      id: "a2",
      role: "assistant",
      memberHandle: "claude/opus",
      triggeredByHandle: "codex/gpt",
      content: "好的，已补充单飞锁和超时兜底。",
    });
    const streamingDelta1 = makeTurn({
      id: "b2",
      role: "assistant",
      status: "running",
      memberId: "codex::gpt-5.4",
      memberHandle: "codex/gpt",
      triggeredByHandle: "claude/opus",
      content: "正在检查",
    });
    const streamingDelta2 = {
      ...streamingDelta1,
      content: "正在检查更多细节，内容持续流式增长中……",
    };

    const sig1 = buildGroupReplyPreviewSignature(
      [turnA1, turnB1, turnA2, streamingDelta1],
      true,
    );
    const sig2 = buildGroupReplyPreviewSignature(
      [turnA1, turnB1, turnA2, streamingDelta2],
      true,
    );

    // Streaming deltas on the active turn MUST NOT invalidate the signature
    expect(sig1).toBe(sig2);

    const map = buildGroupReplyPreviewMapFromSignature(sig1);
    expect(map.get("b1")).toEqual({
      handle: "opus",
      excerpt: "架构方案 先做 缓存 与 分层 [代码] 然后推进落地。",
    });
    // b2 must match a2 (the latest prior turn from claude/opus), NOT a1
    expect(map.get("b2")).toEqual({
      handle: "opus",
      excerpt: "好的，已补充单飞锁和超时兜底。",
    });

    // Non-group threads return empty signature cleanly
    expect(buildGroupReplyPreviewSignature([turnA1, turnB1], false)).toBe("");
  });

  it("caches stripped reply excerpts per immutable Turn object via WeakMap and truncates >68 chars", () => {
    const longText = "这是一段非常长的回复内容，用于验证群聊引用摘要在超过六十八个字符时会自动截断并附加省略号，同时验证历史已完成消息的缓存命中不会重复触发正则处理。";
    expect(computeReplyExcerpt(longText)?.endsWith("…")).toBe(true);
    expect(computeReplyExcerpt("   \n  ")).toBeUndefined();

    let contentReads = 0;
    const rawContent = "**核心结论**：已修复竞态问题。";
    const instrumentedTurn = makeTurn({ id: "cached-turn", content: rawContent });
    Object.defineProperty(instrumentedTurn, "content", {
      enumerable: true,
      get() {
        contentReads += 1;
        return rawContent;
      },
    });

    const first = getCachedTurnReplyExcerpt(instrumentedTurn);
    expect(first).toBe("核心结论：已修复竞态问题。");
    const readsAfterFirst = contentReads;
    const second = getCachedTurnReplyExcerpt(instrumentedTurn);
    expect(second).toBe(first);
    // Second lookup only checks identity (`cached.content === turn.content`), never recomputes
    expect(contentReads - readsAfterFirst).toBe(1);
  });

  it("keeps codeChanges, userTurnOrder, and runningMembers signatures invariant during streaming deltas", () => {
    const u1 = makeTurn({ id: "u1", role: "user", content: "hi" });
    const a1 = makeTurn({
      id: "a1",
      role: "assistant",
      status: "completed",
      checkpoint: {
        origin: {
          worktreeRoot: "/repo",
          gitDir: "/repo/.git",
          branch: "main",
          headSha: "head1",
        },
        beforeTree: "aaa",
        afterTree: "bbb",
        changedFiles: 2,
        insertions: 10,
        deletions: 3,
      },
    });
    const u2 = makeTurn({ id: "u2", role: "user", content: "next" });
    const a2Frame1 = makeTurn({
      id: "a2",
      role: "assistant",
      status: "running",
      memberId: "codex::gpt-5.4",
      memberHandle: "codex",
      content: "chunk 1",
    });
    const a2Frame2 = {
      ...a2Frame1,
      content: "chunk 1 + chunk 2",
      thinking: "more thinking...",
    };

    const turns1 = [u1, a1, u2, a2Frame1];
    const turns2 = [u1, a1, u2, a2Frame2];

    expect(buildCodeChangesSignature(turns1)).toBe(buildCodeChangesSignature(turns2));
    expect(buildUserTurnOrderSignature(turns1)).toBe(buildUserTurnOrderSignature(turns2));
    expect(buildRunningMembersSignature(turns1)).toBe(buildRunningMembersSignature(turns2));

    expect([
      ...computeTurnsWithSubsequentCodeChangesFromSignature(buildCodeChangesSignature(turns1)),
    ]).toEqual(["u1", "a1"]);
    expect([
      ...computeTurnsWithSubsequentUserTurnFromSignature(buildUserTurnOrderSignature(turns1)),
    ]).toEqual(["a1", "u1"]);
    expect([
      ...computeRunningMemberKeysFromSignature(buildRunningMembersSignature(turns1)),
    ]).toEqual(["codex::gpt-5.4", "codex"]);

    // Once a2 finishes with a checkpoint, signatures update immediately
    const a2Done = makeTurn({
      ...a2Frame2,
      status: "completed",
      checkpoint: {
        origin: {
          worktreeRoot: "/repo",
          gitDir: "/repo/.git",
          branch: "main",
          headSha: "head2",
        },
        beforeTree: "bbb",
        afterTree: "ccc",
        changedFiles: 1,
        insertions: 4,
        deletions: 1,
      },
    });
    const doneTurns = [u1, a1, u2, a2Done];
    expect(buildRunningMembersSignature(doneTurns)).toBe("");
    expect([
      ...computeTurnsWithSubsequentCodeChangesFromSignature(buildCodeChangesSignature(doneTurns)),
    ]).toEqual(["u2", "a2", "u1", "a1"]);
  });
});

describe("resolveGlobalShortcutAction (F23 IME & modal gating)", () => {
  const noModals: GlobalShortcutModalState = {
    showSettings: false,
    showPluginLibrary: false,
    groupModalOpen: false,
    worktreeDialogOpen: false,
  };

  const cmd = (key: string, shiftKey = false, extra: Record<string, unknown> = {}) => ({
    key,
    metaKey: true,
    altKey: false,
    ctrlKey: false,
    shiftKey,
    ...extra,
  });

  it("resolves all global shortcuts when no modals are open and ignores IME composition", () => {
    expect(resolveGlobalShortcutAction(cmd(","), noModals)).toBe("toggle-settings");
    expect(resolveGlobalShortcutAction(cmd("X", true), noModals)).toBe("toggle-plugins");
    expect(resolveGlobalShortcutAction(cmd("b"), noModals)).toBe("toggle-sidebar");
    expect(resolveGlobalShortcutAction(cmd("\\"), noModals)).toBe("toggle-workbench");
    expect(resolveGlobalShortcutAction(cmd("e", true), noModals)).toBe("workbench-files");
    expect(resolveGlobalShortcutAction(cmd("f", true), noModals)).toBe("workbench-repo-search");
    expect(resolveGlobalShortcutAction(cmd("m", true), noModals)).toBe("workbench-canvas");
    expect(resolveGlobalShortcutAction(cmd("g", true), noModals)).toBe("workbench-changes");
    expect(resolveGlobalShortcutAction(cmd("p", true), noModals)).toBe("workbench-preview");
    expect(resolveGlobalShortcutAction(cmd("t", true), noModals)).toBe("workbench-terminal");
    expect(resolveGlobalShortcutAction(cmd("n"), noModals)).toBe("new-thread");

    // IME composition must suppress every shortcut
    expect(resolveGlobalShortcutAction(cmd("n", false, { isComposing: true }), noModals)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("b", false, { keyCode: 229 }), noModals)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("Process"), noModals)).toBeNull();
  });

  it("blocks background workbench and new-thread shortcuts behind open modals and confirmation dialogs", () => {
    const withSettings = { ...noModals, showSettings: true };
    expect(resolveGlobalShortcutAction(cmd(","), withSettings)).toBe("toggle-settings");
    expect(resolveGlobalShortcutAction(cmd("x", true), withSettings)).toBe("toggle-plugins");
    expect(resolveGlobalShortcutAction(cmd("b"), withSettings)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("\\"), withSettings)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("e", true), withSettings)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("f", true), withSettings)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("n"), withSettings)).toBeNull();

    const withPlugins = { ...noModals, showPluginLibrary: true };
    expect(resolveGlobalShortcutAction(cmd("x", true), withPlugins)).toBe("toggle-plugins");
    expect(resolveGlobalShortcutAction(cmd("t", true), withPlugins)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("n"), withPlugins)).toBeNull();

    // Blocking dialogs (group modal / worktree confirm dialog) suppress ALL shortcuts
    const withWorktreeDialog = { ...noModals, worktreeDialogOpen: true };
    expect(resolveGlobalShortcutAction(cmd("n"), withWorktreeDialog)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd(","), withWorktreeDialog)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("b"), withWorktreeDialog)).toBeNull();

    const withGroupModal = { ...noModals, groupModalOpen: true };
    expect(resolveGlobalShortcutAction(cmd("n"), withGroupModal)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("x", true), withGroupModal)).toBeNull();
    expect(resolveGlobalShortcutAction(cmd("g", true), withGroupModal)).toBeNull();
  });
});
