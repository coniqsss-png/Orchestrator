import { describe, expect, it } from "vitest";
import { buildConversationRenderBlocks } from "../shared/dispatch";
import type { Thread, Turn } from "../shared/types";
import {
  buildCodeChangesSignature,
  buildGroupReplyPreviewMapFromSignature,
  buildGroupReplyPreviewSignature,
  buildRunningMembersSignature,
  buildStableConversationRenderBlocks,
  buildUserTurnOrderSignature,
  computeReplyExcerpt,
  computeRunningMemberKeysFromSignature,
  computeTurnsWithSubsequentCodeChangesFromSignature,
  computeTurnsWithSubsequentUserTurnFromSignature,
  getCachedTurnReplyExcerpt,
  getCachedTurnVisualArtifacts,
  getVisualArtifactsForTurns,
  reconcileConversationRenderBlocks,
  reconcileThreadSnapshot,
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
          scopePrefix: "",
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
          scopePrefix: "",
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

    // Legacy checkpoint without scopePrefix is NOT treated as rollbackable code change (A1)
    const legacyTurn = makeTurn({
      id: "a_legacy",
      role: "assistant",
      status: "completed",
      checkpoint: {
        origin: {
          worktreeRoot: "/repo",
          gitDir: "/repo/.git",
          branch: "main",
          headSha: "head0",
        },
        beforeTree: "000",
        afterTree: "111",
        changedFiles: 1,
        insertions: 1,
        deletions: 0,
      },
    });
    expect([
      ...computeTurnsWithSubsequentCodeChangesFromSignature(
        buildCodeChangesSignature([u1, legacyTurn]),
      ),
    ]).toEqual([]);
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

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: overrides.id ?? "thread-1",
    workspaceId: overrides.workspaceId ?? "ws-1",
    title: overrides.title ?? "Long Session",
    mode: overrides.mode ?? "chat",
    agentId: overrides.agentId ?? "claude-code",
    permissionMode: overrides.permissionMode ?? "default",
    model: overrides.model ?? "claude-opus-4",
    providerSessionIds: overrides.providerSessionIds ?? { "claude-code": "sess-1" },
    memberSessionIds: overrides.memberSessionIds ?? { "claude-code::claude-opus-4": "sess-1" },
    memberEfforts: overrides.memberEfforts ?? { "claude-code::claude-opus-4": "medium" },
    turns: overrides.turns ?? [],
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T00:00:00Z",
    ...overrides,
  };
}

describe("F34 thread reconciliation, WeakMap visual artifact cache, and stable renderBlocks", () => {
  it("reconcileThreadSnapshot preserves unchanged Turn references and replaces only mutated turns", () => {
    const t1 = makeTurn({
      id: "u1",
      role: "user",
      content: "实现缓存优化",
    });
    const t2 = makeTurn({
      id: "a1",
      role: "assistant",
      status: "completed",
      content: "已完成初版",
      checkpoint: {
        origin: {
          worktreeRoot: "/repo",
          gitDir: "/repo/.git",
          branch: "main",
          headSha: "sha1",
        },
        beforeTree: "tree1",
        afterTree: "tree2",
        changedFiles: 1,
        insertions: 12,
        deletions: 2,
      },
      usage: { scope: "request", contextTokens: 12_000, outputTokens: 400 },
    });
    const t3 = makeTurn({
      id: "a2",
      role: "assistant",
      status: "running",
      content: "正在收尾",
    });

    const prevThread = makeThread({ turns: [t1, t2, t3] });

    // Identical structuredClone returns the exact previous thread reference
    expect(reconcileThreadSnapshot(prevThread, structuredClone(prevThread))).toBe(prevThread);

    // turn-finished structuredClone where only t3 changed -> t1 & t2 reuse exact references
    const finishedClone = structuredClone(prevThread);
    finishedClone.updatedAt = "2026-12-14T00:01:00Z";
    finishedClone.turns[2] = {
      ...finishedClone.turns[2],
      status: "completed",
      content: "全部完成",
      finishedAt: "2026-12-14T00:01:00Z",
    };

    const reconciled1 = reconcileThreadSnapshot(prevThread, finishedClone);
    expect(reconciled1).not.toBe(prevThread);
    expect(reconciled1.turns[0]).toBe(t1);
    expect(reconciled1.turns[1]).toBe(t2);
    expect(reconciled1.turns[2]).not.toBe(t3);
    expect(reconciled1.turns[2].status).toBe("completed");
    expect(reconciled1.providerSessionIds).toBe(prevThread.providerSessionIds);
    expect(reconciled1.memberSessionIds).toBe(prevThread.memberSessionIds);

    // Mutating a nested field on historical turn t2 (checkpoint.rolledBackAt) MUST replace t2
    const rollbackClone = structuredClone(reconciled1);
    rollbackClone.turns[1].checkpoint!.rolledBackAt = "2026-12-14T00:02:00Z";
    const reconciled2 = reconcileThreadSnapshot(reconciled1, rollbackClone);
    expect(reconciled2.turns[0]).toBe(t1);
    expect(reconciled2.turns[1]).not.toBe(t2);
    expect(reconciled2.turns[1].checkpoint?.rolledBackAt).toBe("2026-12-14T00:02:00Z");
    expect(reconciled2.turns[2]).toBe(reconciled1.turns[2]);

    // Metadata-only thread-updated (e.g. title rename) keeps prevThread.turns array reference itself
    const renameClone = structuredClone(reconciled2);
    renameClone.title = "Renamed Session";
    const reconciled3 = reconcileThreadSnapshot(reconciled2, renameClone);
    expect(reconciled3.title).toBe("Renamed Session");
    expect(reconciled3.turns).toBe(reconciled2.turns);
  });

  it("caches per-Turn visual artifacts in a WeakMap across streaming ticks and reconciled snapshots", () => {
    const visualTurn = makeTurn({
      id: "vis-1",
      role: "assistant",
      status: "completed",
      memberHandle: "claude/opus",
      content: [
        "架构如下：",
        "```flowchart",
        "A[Client] --> B[Orchestrator]",
        "B --> C[CLI Worker]",
        "```",
      ].join("\n"),
    });
    const plainTurn = makeTurn({
      id: "plain-1",
      role: "assistant",
      status: "completed",
      content: "普通回复，没有任何代码块或图谱。",
    });
    const streamingTurnFrame1 = makeTurn({
      id: "stream-1",
      role: "assistant",
      status: "running",
      content: "流式输出第 1 帧",
    });
    const streamingTurnFrame2 = {
      ...streamingTurnFrame1,
      content: "流式输出第 2 帧，继续增长……",
    };

    const first = getVisualArtifactsForTurns([visualTurn, plainTurn, streamingTurnFrame1]);
    const second = getVisualArtifactsForTurns([visualTurn, plainTurn, streamingTurnFrame2]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    // Exact VisualArtifact object identity proves WeakMap hit without re-parsing historical turn
    expect(second[0]).toBe(first[0]);

    // After structuredClone + reconcileThreadSnapshot, visualTurn preserves identity & WeakMap hit
    const prevThread = makeThread({ turns: [visualTurn, plainTurn, streamingTurnFrame2] });
    const incoming = structuredClone(prevThread);
    incoming.turns[2].status = "completed";
    const reconciled = reconcileThreadSnapshot(prevThread, incoming);
    const afterReconcile = getVisualArtifactsForTurns(reconciled.turns);
    expect(afterReconcile).toHaveLength(1);
    expect(afterReconcile[0]).toBe(first[0]);

    // If a turn's content changes in place, cache detects content mismatch and recomputes
    const mutableTurn = makeTurn({
      id: "mut-1",
      role: "assistant",
      content: "```flowchart\nA[Start] --> B[End]\n```",
    });
    const beforeMut = getCachedTurnVisualArtifacts(mutableTurn);
    expect(beforeMut).toHaveLength(1);
    mutableTurn.content = "```flowchart\nA[Start] --> B[Middle] --> C[End]\n```";
    const afterMut = getCachedTurnVisualArtifacts(mutableTurn);
    expect(afterMut).toHaveLength(1);
    expect(afterMut[0]).not.toBe(beforeMut[0]);
  });

  it("stabilizes historical renderBlocks and collab-process turns array references during 60fps streaming", () => {
    const u1 = makeTurn({ id: "u1", role: "user", content: "@claude 分工给 @codex 最后由你汇报" });
    const c1 = makeTurn({
      id: "c1",
      role: "assistant",
      status: "completed",
      memberId: "claude::opus",
      memberHandle: "claude/opus",
      content: "拆分子任务",
    });
    const w1 = makeTurn({
      id: "w1",
      role: "assistant",
      status: "completed",
      memberId: "codex::gpt-5",
      memberHandle: "codex/gpt-5",
      triggeredByHandle: "claude/opus",
      content: "子任务完成",
    });
    const r1 = makeTurn({
      id: "r1",
      role: "assistant",
      status: "completed",
      memberId: "claude::opus",
      memberHandle: "claude/opus",
      content: "历史最终汇报",
    });

    const u2 = makeTurn({ id: "u2", role: "user", content: "对比两个方案" });
    const p1 = makeTurn({
      id: "p1",
      role: "assistant",
      status: "completed",
      parallelGroupId: "pg-1",
      content: "方案 A",
    });
    const p2 = makeTurn({
      id: "p2",
      role: "assistant",
      status: "completed",
      parallelGroupId: "pg-1",
      content: "方案 B",
    });

    const u3 = makeTurn({ id: "u3", role: "user", content: "第二轮协作后总结" });
    const step3 = makeTurn({
      id: "s3",
      role: "assistant",
      status: "completed",
      memberHandle: "codex/gpt-5",
      content: "已完成检查",
    });
    const tailFrame1 = makeTurn({
      id: "tail",
      role: "assistant",
      status: "running",
      memberHandle: "claude/opus",
      content: "正在汇总第 1 帧",
    });
    const tailFrame2 = {
      ...tailFrame1,
      content: "正在汇总第 2 帧……",
    };

    const turnsFrame1 = [u1, c1, w1, r1, u2, p1, p2, u3, step3, tailFrame1];
    const turnsFrame2 = [u1, c1, w1, r1, u2, p1, p2, u3, step3, tailFrame2];

    const blocks1 = buildStableConversationRenderBlocks(turnsFrame1, false);
    const blocks2 = buildStableConversationRenderBlocks(turnsFrame2, false, blocks1);

    // Output must be 100% deeply equivalent to canonical buildConversationRenderBlocks
    expect(blocks1).toEqual(buildConversationRenderBlocks(turnsFrame1, { isGroupChat: false }));
    expect(blocks2).toEqual(buildConversationRenderBlocks(turnsFrame2, { isGroupChat: false }));

    // Every block before the actively streaming final single turn keeps exact object & turns array identity
    expect(blocks2.length).toBe(blocks1.length);
    for (let i = 0; i < blocks1.length - 1; i += 1) {
      expect(blocks2[i]).toBe(blocks1[i]);
      const b1 = blocks1[i];
      const b2 = blocks2[i];
      if (b1.kind !== "single" && b2.kind !== "single") {
        expect(b2.turns).toBe(b1.turns);
      }
    }
    // Only the streaming tail block itself updates
    expect(blocks2[blocks2.length - 1]).not.toBe(blocks1[blocks1.length - 1]);

    // Group chat mode and leading-orphan/consecutive-user edge cases stay 100% equivalent too
    const groupTurns = [u1, c1, w1];
    const groupBlocks1 = buildStableConversationRenderBlocks(groupTurns, true);
    const groupBlocks2 = buildStableConversationRenderBlocks(groupTurns, true, groupBlocks1);
    expect(groupBlocks1).toEqual(buildConversationRenderBlocks(groupTurns, { isGroupChat: true }));
    expect(groupBlocks2).toBe(groupBlocks1);

    const edgeTurns = [c1, u1, u2, p1];
    expect(buildStableConversationRenderBlocks(edgeTurns, false)).toEqual(
      buildConversationRenderBlocks(edgeTurns, { isGroupChat: false }),
    );
    expect(reconcileConversationRenderBlocks(blocks1, [...blocks1])).toBe(blocks1);
  });
});
