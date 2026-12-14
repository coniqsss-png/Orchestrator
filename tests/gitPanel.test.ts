import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Thread, Workspace } from "../shared/types";
import { GitPanel, consumeGitPanelRefreshDecision } from "../src/components/GitPanel";

function makeWorkspace(overrides?: Partial<Workspace>): Workspace {
  return {
    id: "ws-1",
    name: "Orchestrator",
    path: "/fixture/repo",
    createdAt: "2026-12-14T00:00:00Z",
    lastOpenedAt: "2026-12-14T00:00:00Z",
    ...overrides,
  };
}

function makeThread(overrides?: Partial<Thread>): Thread {
  return {
    id: "thread-1",
    workspaceId: "ws-1",
    title: "Git Panel Fixture",
    agentId: "codex",
    permissionMode: "default",
    model: "gpt-5",
    providerSessionIds: { codex: "sess-1" },
    memberSessionIds: { "codex::gpt-5": "sess-1" },
    turns: [],
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T00:00:00Z",
    ...overrides,
  };
}

describe("GitPanel parent sync & UI guards (F37)", () => {
  it("suppresses self-originated refreshSignal echoes without blocking external refreshes or cwd switches", () => {
    // Self-triggered commit/stage notifies parent -> echo tick skips duplicate loadStatus()
    expect(
      consumeGitPanelRefreshDecision({
        cwdChanged: false,
        signalChanged: true,
        pendingSelfSignals: 1,
      }),
    ).toEqual({
      shouldReload: false,
      nextPendingSelfSignals: 0,
    });

    // External refreshSignal (e.g. turn-finished or FileViewerPanel save) reloads normally
    expect(
      consumeGitPanelRefreshDecision({
        cwdChanged: false,
        signalChanged: true,
        pendingSelfSignals: 0,
      }),
    ).toEqual({
      shouldReload: true,
      nextPendingSelfSignals: 0,
    });

    // Switching workspace/worktree always reloads and clears any stale pending self-signal count
    expect(
      consumeGitPanelRefreshDecision({
        cwdChanged: true,
        signalChanged: true,
        pendingSelfSignals: 2,
      }),
    ).toEqual({
      shouldReload: true,
      nextPendingSelfSignals: 0,
    });

    // Consecutive self notifications decrement cleanly one by one
    const first = consumeGitPanelRefreshDecision({
      cwdChanged: false,
      signalChanged: true,
      pendingSelfSignals: 2,
    });
    expect(first).toEqual({ shouldReload: false, nextPendingSelfSignals: 1 });
    const second = consumeGitPanelRefreshDecision({
      cwdChanged: false,
      signalChanged: true,
      pendingSelfSignals: first.nextPendingSelfSignals,
    });
    expect(second).toEqual({ shouldReload: false, nextPendingSelfSignals: 0 });
  });

  it("renders standalone and embedded GitPanel cleanly with onGitChanged and session reset controls", () => {
    const workspace = makeWorkspace();
    const thread = makeThread({
      worktreePath: "/fixture/repo/.worktrees/feat",
      worktreeBranch: "feat/sync",
      worktreeBaseBranch: "main",
    });

    const standaloneHtml = renderToStaticMarkup(
      createElement(GitPanel, {
        workspace,
        thread,
        effectiveCwd: thread.worktreePath,
        refreshSignal: 0,
        embedded: false,
        onClearSession: async () => {},
        onGitChanged: () => {},
        onMergeWorktree: async () => {},
        onRemoveWorktree: async () => {},
      }),
    );
    expect(standaloneHtml).toContain("工作区与 Git");
    expect(standaloneHtml).toContain("独立会话上下文");
    expect(standaloneHtml).toContain("重置此模型上下文");
    expect(standaloneHtml).toContain("合并回 main");
    expect(standaloneHtml).toContain("清理 Worktree");

    const embeddedHtml = renderToStaticMarkup(
      createElement(GitPanel, {
        workspace,
        thread,
        effectiveCwd: thread.worktreePath,
        refreshSignal: 0,
        embedded: true,
        onClearSession: async () => {},
        onGitChanged: () => {},
      }),
    );
    expect(embeddedHtml).toContain("Worktree: feat/sync");
    expect(embeddedHtml).not.toContain("工作区与 Git");
  });
});
