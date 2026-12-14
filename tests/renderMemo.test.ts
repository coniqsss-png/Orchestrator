import { describe, expect, it } from "vitest";
import type { Thread, Turn, UsageStats } from "../shared/types";
import type { VisualArtifact } from "../shared/visualBlocks";
import {
  areCollaborationDrawerPropsEqual,
  areComposerPropsEqual,
  areComposerThreadsEqual,
  areGitPanelPropsEqual,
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
});
