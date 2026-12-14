import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ModelOption, Thread, Turn, UsageStats } from "../shared/types";
import {
  canClearContextSession,
  ContextWindowIndicator,
  resolveBoundSessionId,
  resolveLatestUsageDisplayRows,
} from "../src/components/ContextWindowIndicator";

vi.mock("../src/components/ModelLogo", () => ({ ModelLogoIcon: () => null }));

function indicator(usage: UsageStats, isolatedUsage?: UsageStats): string {
  const mainTurn: Turn = {
    id: "main",
    role: "assistant",
    status: "completed",
    agentId: "codex",
    memberId: "codex::test",
    providerSessionId: "test-session",
    content: "",
    startedAt: "2026-01-01T00:00:00Z",
    usage,
  };
  const turns: Turn[] = isolatedUsage
    ? [
        mainTurn,
        {
          ...mainTurn,
          id: "isolated",
          usage: isolatedUsage,
          providerSessionId: "candidate",
          parallelWorktree: {
            status: "active",
            path: "/fixture/other",
            branch: "candidate",
            baseCwd: "/fixture/main",
          },
        },
      ]
    : [mainTurn];
  const thread: Thread = {
    id: "thread-1",
    workspaceId: "ws-1",
    title: "Fixture Thread",
    agentId: "codex",
    permissionMode: "default",
    model: "test",
    providerSessionIds: { codex: "test-session" },
    turns,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const activeModel: ModelOption = {
    id: "test",
    name: "Fixture",
    agentId: "codex",
    supportedEfforts: [],
    contextWindow: 100_000,
  };
  return renderToStaticMarkup(
    createElement(ContextWindowIndicator, {
      thread,
      activeModel,
      activeParticipantKey: "codex::test",
      onClearSession: async () => {},
    }),
  );
}

describe("context indicator rendering", () => {
  it("shows an explicit unknown label for cumulative usage without a trusted active context", () => {
    const html = indicator({ scope: "turn-cumulative", totalTokens: 99_000 });
    expect(html).toMatch(/>未知<\/span>/);
    expect(html).not.toMatch(/>0%<\/span>/);
  });

  it("uses the main session's actual context instead of a newer isolated candidate", () => {
    const html = indicator({ contextTokens: 60_000 }, { contextTokens: 99_000 });
    expect(html).toMatch(/>60%<\/span>/);
    expect(html).not.toMatch(/>99%<\/span>/);
  });

  it("does not leak a sibling model's provider session when switching to a fresh model on the same agent (F22)", () => {
    const devinTurn: Turn = {
      id: "turn-swe",
      role: "assistant",
      status: "completed",
      agentId: "devin",
      memberId: "devin::swe-2.1",
      providerSessionId: "sess-swe-21",
      content: "done",
      startedAt: "2026-01-01T00:00:00Z",
      usage: { scope: "turn-cumulative", totalTokens: 12_000 },
    };
    const thread: Thread = {
      id: "thread-multi-model",
      workspaceId: "ws-1",
      title: "Same-agent fresh model switch",
      agentId: "devin",
      permissionMode: "default",
      model: "claude-sonnet-5.5",
      providerSessionIds: { devin: "sess-swe-21" },
      memberSessionIds: { "devin::swe-2.1": "sess-swe-21" },
      turns: [devinTurn],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };

    // Active sibling model still resolves its own session ID
    expect(resolveBoundSessionId(thread, "devin::swe-2.1")).toBe("sess-swe-21");
    // Fresh model under the same agent MUST NOT inherit providerSessionIds.devin
    expect(resolveBoundSessionId(thread, "devin::claude-sonnet-5.5")).toBeUndefined();

    const freshModel: ModelOption = {
      id: "claude-sonnet-5.5",
      name: "Claude Sonnet 5.5",
      agentId: "devin",
      supportedEfforts: [],
      contextWindow: 200_000,
    };
    const html = renderToStaticMarkup(
      createElement(ContextWindowIndicator, {
        thread,
        activeModel: freshModel,
        activeParticipantKey: "devin::claude-sonnet-5.5",
        onClearSession: async () => {},
      }),
    );
    // Fresh model has zero turns and no bound session -> indicator hides cleanly instead of showing "未知"
    expect(html).toBe("");
  });

  it("still falls back to legacy providerSessionIds when memberSessionIds has no entry for the active agent (F22)", () => {
    const legacyWithOtherAgent: Pick<
      Thread,
      "agentId" | "memberSessionIds" | "providerSessionIds"
    > = {
      agentId: "codex",
      providerSessionIds: { codex: "legacy-codex-sess" },
      memberSessionIds: { "claude-code::opus": "other-agent-sess" },
    };
    expect(resolveBoundSessionId(legacyWithOtherAgent, "codex::gpt-5.4")).toBe("legacy-codex-sess");
    expect(
      resolveBoundSessionId(
        { agentId: "codex", providerSessionIds: { codex: "legacy-only" } },
        "codex::gpt-5.4",
      ),
    ).toBe("legacy-only");
    expect(
      resolveBoundSessionId(
        { agentId: "codex", providerSessionIds: { codex: "no-key-fallback" } },
        undefined,
      ),
    ).toBe("no-key-fallback");
  });

  it("stays visible with '摘要就绪' after /compact clears boundSessionId and sets pendingCompaction (F32)", () => {
    const previousTurn: Turn = {
      id: "turn-pre-compact",
      role: "assistant",
      status: "completed",
      agentId: "claude-code",
      memberId: "claude-code::claude-opus-4",
      providerSessionId: "old-session-id",
      content: "implemented feature",
      startedAt: "2026-01-01T00:00:00Z",
      usage: {
        scope: "request",
        contextTokens: 170_000,
        inputTokens: 120_000,
        cacheReadTokens: 45_000,
        outputTokens: 5_000,
      },
    };
    const compactedThread: Thread = {
      id: "thread-compacted",
      workspaceId: "ws-1",
      title: "Compacted Thread",
      agentId: "claude-code",
      permissionMode: "default",
      model: "claude-opus-4",
      providerSessionIds: {},
      memberSessionIds: {},
      memberPendingCompaction: { "claude-code::claude-opus-4": true },
      turns: [previousTurn],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:05:00Z",
    };
    const model: ModelOption = {
      id: "claude-opus-4",
      name: "Claude Opus 4",
      agentId: "claude-code",
      supportedEfforts: [],
      contextWindow: 200_000,
    };

    const html = renderToStaticMarkup(
      createElement(ContextWindowIndicator, {
        thread: compactedThread,
        activeModel: model,
        activeParticipantKey: "claude-code::claude-opus-4",
        onClearSession: async () => {},
      }),
    );

    expect(html).not.toBe("");
    expect(html).toContain(">摘要就绪</span>");
    expect(html).toContain('aria-label="上下文摘要已就绪"');
    expect(html).toContain("智能工程摘要已就绪");
  });

  it("remains visible after clearing session when active participant already has historical usage (F32)", () => {
    const clearedThread: Thread = {
      id: "thread-cleared",
      workspaceId: "ws-1",
      title: "Cleared Thread",
      agentId: "codex",
      permissionMode: "default",
      model: "gpt-5",
      providerSessionIds: {},
      memberSessionIds: {},
      turns: [
        {
          id: "t1",
          role: "assistant",
          status: "completed",
          agentId: "codex",
          memberId: "codex::gpt-5",
          providerSessionId: "cleared-sess",
          content: "done",
          startedAt: "2026-01-01T00:00:00Z",
          usage: {
            scope: "turn-cumulative",
            cumulativeInputTokens: 30_000,
            cumulativeOutputTokens: 2_000,
            cumulativeTotalTokens: 32_000,
          },
        },
      ],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:05:00Z",
    };
    const model: ModelOption = {
      id: "gpt-5",
      name: "GPT-5",
      agentId: "codex",
      supportedEfforts: [],
      contextWindow: 200_000,
    };

    const html = renderToStaticMarkup(
      createElement(ContextWindowIndicator, {
        thread: clearedThread,
        activeModel: model,
        activeParticipantKey: "codex::gpt-5",
        onClearSession: async () => {},
      }),
    );
    expect(html).not.toBe("");
    expect(html).toContain('aria-label="上下文占用：0%"');
    expect(html).not.toContain(">未知</span>");
  });

  it("resolves step vs turn-cumulative output and cache-read detail rows without mixing scopes or zero-filling (F32)", () => {
    // Single-request step telemetry
    expect(
      resolveLatestUsageDisplayRows({
        scope: "request",
        outputTokens: 640,
        cacheReadTokens: 18_500,
        cumulativeOutputTokens: 1_900,
        cumulativeCacheReadTokens: 42_000,
      }),
    ).toEqual({
      output: { label: "末步输出 Tokens", tokens: 640 },
      cacheRead: { label: "末步缓存读取", tokens: 18_500 },
    });

    // Turn-cumulative CLI telemetry (Codex / ZCode / Devin)
    expect(
      resolveLatestUsageDisplayRows({
        scope: "turn-cumulative",
        cumulativeInputTokens: 40_000,
        cumulativeOutputTokens: 2_400,
        cumulativeCacheReadTokens: 28_000,
        cumulativeTotalTokens: 42_400,
      }),
    ).toEqual({
      output: { label: "本轮累计输出", tokens: 2_400 },
      cacheRead: { label: "本轮累计缓存读", tokens: 28_000 },
    });

    // Partial cache coverage annotates request coverage ratio
    expect(
      resolveLatestUsageDisplayRows({
        scope: "turn-cumulative",
        cumulativeOutputTokens: 1_200,
        cumulativeCacheReadTokens: 9_000,
        apiCalls: 3,
        cacheReportedCalls: 1,
      }),
    ).toEqual({
      output: { label: "本轮累计输出", tokens: 1_200 },
      cacheRead: { label: "本轮累计缓存读 (仅覆盖 1/3)", tokens: 9_000 },
    });

    // Unknown or baseline-less session-cumulative usage never leaks or zero-fills
    expect(
      resolveLatestUsageDisplayRows({
        scope: "session-cumulative",
        cumulativeOutputTokens: 5_000,
        cumulativeCacheReadTokens: 10_000,
      }),
    ).toEqual({});
    expect(
      resolveLatestUsageDisplayRows({
        turnUsageUnknown: true,
        outputTokens: 500,
        cacheReadTokens: 1_000,
      }),
    ).toEqual({});
    expect(resolveLatestUsageDisplayRows({ scope: "turn-cumulative" })).toEqual({});
  });

  it("disables clearing context while compacting, running, or already clearing (F32)", () => {
    expect(canClearContextSession({})).toBe(true);
    expect(canClearContextSession({ disabled: false, compacting: false, clearing: false })).toBe(
      true,
    );
    expect(canClearContextSession({ disabled: true })).toBe(false);
    expect(canClearContextSession({ compacting: true })).toBe(false);
    expect(canClearContextSession({ clearing: true })).toBe(false);
  });
});
