import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ContextWindowIndicator } from "../src/components/ContextWindowIndicator";

vi.mock("../src/components/ModelLogo", () => ({ ModelLogoIcon: () => null }));

function indicator(usage, isolatedUsage) {
  const mainTurn = {
    id: "main", role: "assistant", status: "completed", agentId: "codex",
    memberId: "codex::test", providerSessionId: "test-session", content: "",
    startedAt: "2026-01-01T00:00:00Z", usage,
  };
  const turns = isolatedUsage ? [
    mainTurn,
    { ...mainTurn, id: "isolated", usage: isolatedUsage, providerSessionId: "candidate",
      parallelWorktree: { status: "active", path: "/fixture/other", branch: "candidate" } },
  ] : [mainTurn];
  return renderToStaticMarkup(createElement(ContextWindowIndicator, {
    thread: { agentId: "codex", providerSessionIds: { codex: "test-session" }, turns },
    activeModel: { id: "test", name: "Fixture", contextWindow: 100_000 },
    activeParticipantKey: "codex::test",
    onClearSession: async () => {},
  }));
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
