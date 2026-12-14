import { describe, expect, it } from "vitest";
import type { Thread, Turn, UsageStats, Workspace } from "../shared/types";
import type { VisualArtifact } from "../shared/visualBlocks";
import {
  buildStableConversationRenderBlocks,
  reconcileThreadSnapshot,
} from "../src/lib/appStreamingMemo";
import {
  areCollaborationDrawerPropsEqual,
  areComposerPropsEqual,
  areComposerThreadsEqual,
  areGitPanelPropsEqual,
  areModelPickerPropsEqual,
  areModelPickerThreadsEqual,
  areSidebarPropsEqual,
  areSidebarThreadEqual,
  areSidebarThreadsEqual,
  areUsageStatsEqual,
  areWorkbenchPanelPropsEqual,
  areWorkbenchThreadsEqual,
} from "../src/lib/renderMemo";

function makeTurn(overrides?: Partial<Turn>): Turn {
  return {
    id: "turn-1",
    role: "assistant",
    agentId: "codex",
    model: "gpt-5",
    memberId: "codex::gpt-5",
    memberHandle: "Codex/GPT-5",
    providerSessionId: "sess-1",
    content: "Hello",
    status: "running",
    startedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeThread(overrides?: Partial<Thread>): Thread {
  return {
    id: "thread-1",
    workspaceId: "ws-1",
    title: "Test thread",
    mode: "chat",
    agentId: "codex",
    permissionMode: "default",
    model: "gpt-5",
    reasoningEffort: "medium",
    providerSessionIds: { codex: "sess-1" },
    memberSessionIds: { "codex::gpt-5": "sess-1" },
    memberEfforts: { "codex::gpt-5": "medium" },
    turns: [makeTurn()],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("renderMemo comparators", () => {
  describe("areCollaborationDrawerPropsEqual", () => {
    it("skips re-render for unchanged historical drawers wrapped in a fresh turns array", () => {
      const t1 = makeTurn({ id: "t1", status: "completed", content: "step 1" });
      const t2 = makeTurn({ id: "t2", status: "completed", content: "step 2" });
      const onMention = () => {};

      const prev = {
        turns: [t1, t2],
        threadId: "thread-1",
        defaultExpanded: false,
        effectiveCwd: "/repo",
        disabledActions: true,
        hasSubsequentUserTurn: false,
        onMentionHandle: onMention,
      };
      const next = {
        ...prev,
        turns: [t1, t2], // newly allocated array from buildConversationRenderBlocks
      };
      expect(areCollaborationDrawerPropsEqual(prev, next)).toBe(true);
      expect(
        areCollaborationDrawerPropsEqual(prev, {
          ...next,
          hasSubsequentUserTurn: true,
        }),
      ).toBe(false);
      expect(
        areCollaborationDrawerPropsEqual(prev, {
          ...next,
          threadId: "thread-2",
        }),
      ).toBe(false);
    });

    it("re-renders when any turn object, turn count, or scalar/callback prop changes", () => {
      const t1 = makeTurn({ id: "t1", status: "running", content: "step 1" });
      const onMention = () => {};
      const base = {
        turns: [t1],
        defaultExpanded: false,
        effectiveCwd: "/repo",
        disabledActions: true,
        onMentionHandle: onMention,
      };

      expect(
        areCollaborationDrawerPropsEqual(base, {
          ...base,
          turns: [{ ...t1, content: "step 1 updated" }],
        }),
      ).toBe(false);
      expect(
        areCollaborationDrawerPropsEqual(base, {
          ...base,
          turns: [t1, makeTurn({ id: "t2" })],
        }),
      ).toBe(false);
      expect(
        areCollaborationDrawerPropsEqual(base, {
          ...base,
          disabledActions: false,
        }),
      ).toBe(false);
      expect(
        areCollaborationDrawerPropsEqual(base, {
          ...base,
          onMentionHandle: () => {},
        }),
      ).toBe(false);
    });
  });

  describe("areComposerThreadsEqual & areComposerPropsEqual", () => {
    it("skips re-render when streaming turn updates only content, thinking, toolCalls, or structurally identical cloned usage", () => {
      const usage: UsageStats = {
        scope: "request",
        contextTokens: 12_000,
        inputTokens: 12_000,
        outputTokens: 300,
        apiCalls: 2,
        sessionSnapshot: { inputTokens: 12_000, outputTokens: 300 },
      };
      const historical = makeTurn({ id: "t0", status: "completed", content: "done" });
      const streaming = makeTurn({
        id: "t1",
        status: "running",
        content: "Generating...",
        thinking: "step 1",
        toolCalls: [{ id: "c1", name: "read_file", status: "running" }],
        usage,
      });
      const prevThread = makeThread({ turns: [historical, streaming] });
      const nextThread: Thread = {
        ...prevThread,
        turns: [
          historical,
          {
            ...streaming,
            content: "Generating more streaming tokens...",
            thinking: "step 1 -> step 2",
            toolCalls: [{ id: "c1", name: "read_file", status: "done" }],
            usage: structuredClone(usage),
          },
        ],
      };

      expect(areUsageStatsEqual(usage, structuredClone(usage))).toBe(true);
      expect(areComposerThreadsEqual(prevThread, nextThread)).toBe(true);

      const onSend = async () => true;
      expect(
        areComposerPropsEqual(
          { thread: prevThread, isRunning: true, gitChangeCount: 2, onSend },
          { thread: nextThread, isRunning: true, gitChangeCount: 2, onSend },
        ),
      ).toBe(true);
    });

    it("re-renders whenever any Composer or ContextWindowIndicator metadata, usage, or running-turn badge field changes", () => {
      const baseTurn = makeTurn({
        id: "t1",
        status: "running",
        usage: { contextTokens: 10_000, outputTokens: 100 },
      });
      const base = makeThread({ turns: [baseTurn] });

      // Thread-level settings & session fields
      expect(areComposerThreadsEqual(base, { ...base, permissionMode: "edit" })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, model: "gpt-5-mini" })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, reasoningEffort: "high" })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, workspaceId: "ws-2" })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, groupMode: "broadcast" })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, groupMaxRounds: 10 })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, memberEfforts: { "codex::gpt-5": "high" } })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, providerSessionIds: { codex: "sess-2" } })).toBe(false);
      expect(areComposerThreadsEqual(base, { ...base, memberSessionIds: { "codex::gpt-5": "sess-2" } })).toBe(false);
      expect(
        areComposerThreadsEqual(base, { ...base, memberPendingCompaction: { "codex::gpt-5": true } }),
      ).toBe(false);

      // Turn list length & running-turn status / badge / usage fields
      expect(
        areComposerThreadsEqual(base, {
          ...base,
          turns: [baseTurn, makeTurn({ id: "t2" })],
        }),
      ).toBe(false);
      expect(
        areComposerThreadsEqual(base, {
          ...base,
          turns: [{ ...baseTurn, status: "completed" }],
        }),
      ).toBe(false);
      expect(
        areComposerThreadsEqual(base, {
          ...base,
          turns: [{ ...baseTurn, memberHandle: "Claude/Sonnet" }],
        }),
      ).toBe(false);
      expect(
        areComposerThreadsEqual(base, {
          ...base,
          turns: [{ ...baseTurn, usage: { contextTokens: 15_000, outputTokens: 100 } }],
        }),
      ).toBe(false);
      expect(
        areComposerThreadsEqual(base, {
          ...base,
          turns: [
            {
              ...baseTurn,
              parallelWorktree: {
                path: "/wt/a",
                branch: "cand-a",
                baseCwd: "/repo",
                status: "active",
              },
            },
          ],
        }),
      ).toBe(false);

      // Legacy JSON usage recovery when turn.usage is absent
      const legacyPrev = makeThread({
        turns: [makeTurn({ usage: undefined, content: "{\"usage\":{\"totalTokens\":100}}" })],
      });
      const legacyNext = makeThread({
        turns: [makeTurn({ usage: undefined, content: "{\"usage\":{\"totalTokens\":200}}" })],
      });
      expect(areComposerThreadsEqual(legacyPrev, legacyNext)).toBe(false);

      // Non-thread Composer props
      expect(
        areComposerPropsEqual(
          { thread: base, isRunning: true, gitChangeCount: 0 },
          { thread: base, isRunning: false, gitChangeCount: 0 },
        ),
      ).toBe(false);
    });
  });

  describe("areWorkbenchThreadsEqual, areWorkbenchPanelPropsEqual & areGitPanelPropsEqual", () => {
    it("skips re-render during streaming ticks when worktree/session metadata and visual artifacts are unchanged", () => {
      const runningTurn = makeTurn({ id: "t1", status: "running", content: "part 1" });
      const prevThread = makeThread({
        worktreePath: "/wt/feat",
        worktreeBranch: "feat/demo",
        worktreeBaseBranch: "main",
        turns: [runningTurn],
      });
      const nextThread: Thread = {
        ...prevThread,
        turns: [{ ...runningTurn, content: "part 1 + part 2", thinking: "more..." }],
      };
      const artifact = {
        id: "vis-1",
        turnId: "t0",
        kind: "flowchart",
        title: "Arch",
        closed: true,
        autoOpen: false,
        data: { nodes: [], edges: [] },
      } as unknown as VisualArtifact;

      expect(areWorkbenchThreadsEqual(prevThread, nextThread)).toBe(true);
      expect(
        areWorkbenchPanelPropsEqual(
          {
            thread: prevThread,
            activeTab: "files",
            visualArtifacts: [artifact],
            gitChangeCount: 1,
          },
          {
            thread: nextThread,
            activeTab: "files",
            visualArtifacts: [artifact], // fresh wrapper array, same artifact reference
            gitChangeCount: 1,
          },
        ),
      ).toBe(true);
      expect(
        areGitPanelPropsEqual(
          { thread: prevThread, refreshSignal: 3 },
          { thread: nextThread, refreshSignal: 3 },
        ),
      ).toBe(true);
    });

    it("re-renders when latest assistant status changes on a worktree thread, session metadata changes, or visual artifacts update", () => {
      const runningTurn = makeTurn({ id: "t1", status: "running" });
      const wtThread = makeThread({
        worktreePath: "/wt/feat",
        worktreeBranch: "feat/demo",
        worktreeBaseBranch: "main",
        turns: [runningTurn],
      });

      // Turn completion unlocks one-click worktree merge in GitPanel -> MUST re-render
      expect(
        areWorkbenchThreadsEqual(wtThread, {
          ...wtThread,
          turns: [{ ...runningTurn, status: "completed" }],
        }),
      ).toBe(false);

      // Session bindings / efforts / worktree branch changes -> MUST re-render
      expect(
        areWorkbenchThreadsEqual(wtThread, {
          ...wtThread,
          memberSessionIds: { "codex::gpt-5": "sess-new" },
        }),
      ).toBe(false);
      expect(
        areWorkbenchThreadsEqual(wtThread, {
          ...wtThread,
          memberEfforts: { "codex::gpt-5": "high" },
        }),
      ).toBe(false);
      expect(
        areWorkbenchThreadsEqual(wtThread, {
          ...wtThread,
          worktreeBranch: undefined,
        }),
      ).toBe(false);

      // New or updated streaming visual artifact -> MUST re-render WorkbenchPanel
      const a1 = { id: "vis-1", closed: false } as unknown as VisualArtifact;
      const a2 = { id: "vis-1", closed: true } as unknown as VisualArtifact;
      expect(
        areWorkbenchPanelPropsEqual(
          { thread: wtThread, visualArtifacts: [a1] },
          { thread: wtThread, visualArtifacts: [a2] },
        ),
      ).toBe(false);
    });
  });

  describe("areSidebarThreadEqual, areSidebarThreadsEqual & areSidebarPropsEqual (F12)", () => {
    function makeWorkspace(overrides?: Partial<Workspace>): Workspace {
      return {
        id: "ws-1",
        name: "Orchestrator",
        path: "/repo/orchestrator",
        createdAt: "2026-01-01T00:00:00Z",
        lastOpenedAt: "2026-01-01T00:00:00Z",
        ...overrides,
      };
    }

    it("skips Sidebar re-render during 60fps streaming turn-updated ticks when displayed thread metadata is unchanged", () => {
      const ws = makeWorkspace();
      const runningTurn = makeTurn({ id: "t1", status: "running", content: "streaming..." });
      const prevThread = makeThread({
        id: "thread-stream",
        mode: "group",
        groupTopic: "架构优化",
        members: [
          { id: "codex::gpt-5", handle: "codex/gpt-5", role: "前端", agentId: "codex", model: "gpt-5" },
          { id: "claude::opus", handle: "claude/opus", role: "架构", agentId: "claude-code", model: "opus" },
        ],
        turns: [runningTurn],
      });
      const nextThread: Thread = {
        ...prevThread,
        turns: [
          {
            ...runningTurn,
            content: "streaming... more 60fps tokens",
            thinking: "deep thoughts...",
            toolCalls: [{ id: "tc-1", name: "read_file", status: "done" }],
            usage: { contextTokens: 20_000, outputTokens: 500 },
          },
        ],
      };

      expect(areSidebarThreadEqual(prevThread, nextThread)).toBe(true);
      expect(areSidebarThreadsEqual([prevThread], [nextThread])).toBe(true);

      const onSelect = () => {};
      const detections = {} as Record<string, unknown>;
      const prevProps = {
        workspaces: [ws],
        threads: [prevThread],
        activeThreadId: "thread-stream",
        activeRunThreadIds: ["thread-stream"],
        detections,
        scanning: false,
        enabledPluginCount: 3,
        pluginNeedsAttention: false,
        onSelectThread: onSelect,
      };
      const nextProps = {
        ...prevProps,
        workspaces: [{ ...ws }],
        threads: [nextThread],
        activeRunThreadIds: ["thread-stream"],
      };
      expect(areSidebarPropsEqual(prevProps, nextProps)).toBe(true);
    });

    it("re-renders Sidebar whenever title, updatedAt, worktree, group members/topic, turn count, running state, or workspace changes", () => {
      const ws = makeWorkspace();
      const baseMember = {
        id: "codex::gpt-5",
        handle: "codex/gpt-5",
        role: "架构",
        agentId: "codex" as const,
        model: "gpt-5",
      };
      const baseThread = makeThread({
        id: "thread-1",
        mode: "group",
        groupTopic: "初始议题",
        worktreeBranch: "feat/a",
        members: [baseMember],
      });

      expect(areSidebarThreadEqual(baseThread, { ...baseThread, title: "重命名后" })).toBe(false);
      expect(
        areSidebarThreadEqual(baseThread, { ...baseThread, updatedAt: "2026-01-02T00:00:00Z" }),
      ).toBe(false);
      expect(areSidebarThreadEqual(baseThread, { ...baseThread, workspaceId: "ws-2" })).toBe(false);
      expect(areSidebarThreadEqual(baseThread, { ...baseThread, mode: "chat" })).toBe(false);
      expect(areSidebarThreadEqual(baseThread, { ...baseThread, worktreeBranch: "feat/b" })).toBe(
        false,
      );
      expect(areSidebarThreadEqual(baseThread, { ...baseThread, groupTopic: "新议题" })).toBe(false);
      expect(
        areSidebarThreadEqual(baseThread, {
          ...baseThread,
          turns: [...baseThread.turns, makeTurn({ id: "t2" })],
        }),
      ).toBe(false);
      expect(
        areSidebarThreadEqual(baseThread, {
          ...baseThread,
          members: [{ ...baseMember, handle: "codex/gpt-5-mini" }],
        }),
      ).toBe(false);
      expect(areSidebarThreadEqual(baseThread, { ...baseThread, members: [] })).toBe(false);

      const baseProps = {
        workspaces: [ws],
        threads: [baseThread],
        activeThreadId: "thread-1",
        activeRunThreadIds: ["thread-1"],
        scanning: false,
        enabledPluginCount: 2,
        pluginNeedsAttention: false,
      };
      expect(
        areSidebarPropsEqual(baseProps, { ...baseProps, activeThreadId: "thread-2" }),
      ).toBe(false);
      expect(areSidebarPropsEqual(baseProps, { ...baseProps, activeRunThreadIds: [] })).toBe(false);
      expect(
        areSidebarPropsEqual(baseProps, {
          ...baseProps,
          workspaces: [{ ...ws, name: "Renamed Repo" }],
        }),
      ).toBe(false);
      expect(
        areSidebarPropsEqual(baseProps, { ...baseProps, enabledPluginCount: 3 }),
      ).toBe(false);
      expect(
        areSidebarPropsEqual(baseProps, { ...baseProps, pluginNeedsAttention: true }),
      ).toBe(false);
      expect(areSidebarPropsEqual(baseProps, { ...baseProps, scanning: true })).toBe(false);
    });
  });

  describe("areModelPickerThreadsEqual & areModelPickerPropsEqual (F16)", () => {
    it("skips ModelPicker re-render on unrelated thread streaming, usage, title, or permission updates", () => {
      const prevThread = makeThread({
        agentId: "codex",
        model: "gpt-5",
        reasoningEffort: "medium",
        turns: [makeTurn({ id: "t1", status: "running", content: "part 1" })],
      });
      const nextThread: Thread = {
        ...prevThread,
        title: "Updated title",
        updatedAt: "2026-02-01T00:00:00Z",
        permissionMode: "edit",
        worktreeBranch: "feat/demo",
        providerSessionIds: { codex: "sess-new" },
        turns: [
          makeTurn({
            id: "t1",
            status: "completed",
            content: "part 1 + part 2",
            usage: { contextTokens: 50_000, outputTokens: 1_200 },
          }),
        ],
      };

      expect(areModelPickerThreadsEqual(prevThread, nextThread)).toBe(true);

      const detections = {} as Record<string, unknown>;
      const onSelect = async () => {};
      const onOpenSettings = () => {};
      expect(
        areModelPickerPropsEqual(
          {
            thread: prevThread,
            detections,
            disabled: false,
            align: "right",
            direction: "up",
            onSelect,
            onOpenSettings,
          },
          {
            thread: nextThread,
            detections,
            disabled: false,
            align: "right",
            direction: "up",
            onSelect,
            onOpenSettings,
          },
        ),
      ).toBe(true);
    });

    it("re-renders ModelPicker whenever agentId, model, reasoningEffort, detections, disabled, or layout props change", () => {
      const baseThread = makeThread({
        agentId: "codex",
        model: "gpt-5",
        reasoningEffort: "medium",
      });
      const detections = {} as Record<string, unknown>;
      const onSelect = async () => {};
      const onOpenSettings = () => {};
      const baseProps = {
        thread: baseThread,
        detections,
        disabled: false,
        align: "right" as "left" | "right",
        direction: "up" as "up" | "down",
        onSelect,
        onOpenSettings,
      };

      expect(
        areModelPickerThreadsEqual(baseThread, { ...baseThread, agentId: "claude-code" }),
      ).toBe(false);
      expect(areModelPickerThreadsEqual(baseThread, { ...baseThread, model: "gpt-5-mini" })).toBe(
        false,
      );
      expect(
        areModelPickerThreadsEqual(baseThread, { ...baseThread, reasoningEffort: "high" }),
      ).toBe(false);

      expect(
        areModelPickerPropsEqual(baseProps, { ...baseProps, disabled: true }),
      ).toBe(false);
      expect(
        areModelPickerPropsEqual(baseProps, { ...baseProps, direction: "down" as const }),
      ).toBe(false);
      expect(
        areModelPickerPropsEqual(baseProps, { ...baseProps, detections: {} }),
      ).toBe(false);
      expect(
        areModelPickerPropsEqual(baseProps, { ...baseProps, onSelect: async () => {} }),
      ).toBe(false);
    });
  });

  describe("structuredClone thread reconciliation with memoized drawers & panels (F33/F34)", () => {
    it("preserves CollaborationProcessDrawer, Composer, and WorkbenchPanel memoization across structured-cloned turn-finished snapshots", () => {
      const user1 = makeTurn({ id: "u1", role: "user", status: "completed", content: "先分析再实现" });
      const worker1 = makeTurn({
        id: "w1",
        role: "assistant",
        status: "completed",
        memberId: "codex::gpt-5",
        memberHandle: "codex/gpt-5",
        content: "已完成分析",
      });
      const final1 = makeTurn({
        id: "f1",
        role: "assistant",
        status: "completed",
        memberId: "claude-code::opus",
        memberHandle: "claude/opus",
        content: "最终结论",
      });
      const user2 = makeTurn({ id: "u2", role: "user", status: "completed", content: "继续补充测试" });
      const running2 = makeTurn({
        id: "a2",
        role: "assistant",
        status: "running",
        content: "正在编写测试",
      });

      const prevThread = makeThread({
        id: "thread-memo",
        turns: [user1, worker1, final1, user2, running2],
      });
      const prevBlocks = buildStableConversationRenderBlocks(prevThread.turns, false);

      // Simulate main-process structuredClone broadcast on turn-finished
      const incomingCloned = structuredClone(prevThread);
      incomingCloned.turns[4] = {
        ...incomingCloned.turns[4],
        status: "completed",
        content: "测试已补充完成",
        finishedAt: "2026-01-01T00:02:00Z",
      };

      const reconciled = reconcileThreadSnapshot(prevThread, incomingCloned);
      const nextBlocks = buildStableConversationRenderBlocks(reconciled.turns, false, prevBlocks);

      // Historical turns keep exact references so MessageTurn & CollaborationProcessDrawer skip re-renders
      expect(reconciled.turns[0]).toBe(user1);
      expect(reconciled.turns[1]).toBe(worker1);
      expect(reconciled.turns[2]).toBe(final1);
      expect(reconciled.turns[3]).toBe(user2);
      expect(reconciled.turns[4]).not.toBe(running2);

      // Historical collab-process drawer keeps the exact same block & turns array reference
      const prevDrawer = prevBlocks.find((b) => b.kind === "collab-process");
      const nextDrawer = nextBlocks.find((b) => b.kind === "collab-process");
      expect(prevDrawer && nextDrawer).toBeTruthy();
      expect(nextDrawer).toBe(prevDrawer);
      if (prevDrawer?.kind === "collab-process" && nextDrawer?.kind === "collab-process") {
        expect(nextDrawer.turns).toBe(prevDrawer.turns);
        expect(
          areCollaborationDrawerPropsEqual(
            { turns: prevDrawer.turns, threadId: "thread-memo", disabledActions: false },
            { turns: nextDrawer.turns, threadId: "thread-memo", disabledActions: false },
          ),
        ).toBe(true);
      }

      // Unchanged session/worktree sub-records preserve identity for WorkbenchPanel
      expect(reconciled.memberSessionIds).toBe(prevThread.memberSessionIds);
      expect(reconciled.memberEfforts).toBe(prevThread.memberEfforts);
      expect(areWorkbenchThreadsEqual(prevThread, reconciled)).toBe(true);
    });
  });
});
