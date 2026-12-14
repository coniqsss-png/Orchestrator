import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ModelOption, Thread, Turn, UsageStats } from "../shared/types";
import {
  ContextWindowIndicator,
  resolveBoundSessionId,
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
});
