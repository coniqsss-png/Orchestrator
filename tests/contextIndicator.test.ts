import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ModelOption, Thread, Turn, UsageStats } from "../shared/types";
import { ContextWindowIndicator } from "../src/components/ContextWindowIndicator";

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
});
