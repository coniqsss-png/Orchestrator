import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { GitService } from "../electron/git/GitService";
import type { GitStatusSnapshot, Thread, Workspace } from "../shared/types";
import {
  GitPanel,
  buildCommitReviewKey,
  consumeGitPanelRefreshDecision,
  executeGitPanelCommit,
  resolveGitCommitGuard,
} from "../src/components/GitPanel";

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-gitpanel-test-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "panel@orchestrator.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Panel Test"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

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

  it("blocks commit when outside-scope staged files exist or review token is absent, and allows clean reviewed commits (A3)", () => {
    const baseSnapshot: GitStatusSnapshot = {
      isGitRepo: true,
      branch: "main",
      ahead: 0,
      behind: 0,
      headSummary: "abc1234 init",
      files: [
        {
          path: "in.txt",
          indexStatus: "M",
          worktreeStatus: " ",
          staged: true,
          unstaged: false,
          untracked: false,
        },
      ],
      commitReview: {
        worktreeRoot: "/fixture/repo",
        branch: "refs/heads/main",
        headSha: "a".repeat(40),
        baseTreeSha: "c".repeat(40),
        indexTreeSha: "b".repeat(40),
        scopePrefix: "app/",
        stagedPaths: ["app/in.txt"],
        outsideStagedPaths: [],
      },
    };

    // 1. Clean reviewed subdir snapshot allows commit
    expect(resolveGitCommitGuard(baseSnapshot)).toEqual({
      stagedCount: 1,
      stagedPaths: ["app/in.txt"],
      outsideStagedPaths: [],
      canCommit: true,
      blockReason: null,
    });

    // 2. Pre-staged outside files block commit with clear warning naming the outside paths
    const withOutside = resolveGitCommitGuard({
      ...baseSnapshot,
      commitReview: {
        ...baseSnapshot.commitReview!,
        outsideStagedPaths: ["outside.txt", "packages/api/index.ts"],
      },
    });
    expect(withOutside.canCommit).toBe(false);
    expect(withOutside.outsideStagedPaths).toEqual(["outside.txt", "packages/api/index.ts"]);
    expect(withOutside.blockReason).toContain("outside.txt");
    expect(withOutside.blockReason).toContain("目录外");

    // 3. Missing commitReview token (legacy/unmerged conflict) fails closed when staged files exist
    const missingReview = resolveGitCommitGuard({
      ...baseSnapshot,
      commitReview: undefined,
    });
    expect(missingReview.canCommit).toBe(false);
    expect(missingReview.blockReason).toContain("审阅快照");

    // 4. No staged files -> cannot commit and no spurious warning
    const emptyStaged = resolveGitCommitGuard({
      ...baseSnapshot,
      files: [],
      commitReview: {
        ...baseSnapshot.commitReview!,
        stagedPaths: [],
        outsideStagedPaths: [],
      },
    });
    expect(emptyStaged.canCommit).toBe(false);
    expect(emptyStaged.blockReason).toBeNull();

    // 5. Non-git / null status -> cannot commit
    expect(resolveGitCommitGuard(null).canCommit).toBe(false);
    expect(resolveGitCommitGuard({ ...baseSnapshot, isGitRepo: false }).canCommit).toBe(false);

    // 6. GitPanel SSR displays staged commit diff preview, staged file list, and outside-staged warning banner
    const workspace = makeWorkspace();
    const thread = makeThread();
    const reviewedHtml = renderToStaticMarkup(
      createElement(GitPanel, {
        workspace,
        thread,
        refreshSignal: 0,
        embedded: true,
        initialStatus: baseSnapshot,
        initialStagedCommitDiff: "diff --git a/app/in.txt b/app/in.txt\n+staged-line-preview",
        onClearSession: async () => {},
      }),
    );
    expect(reviewedHtml).toContain("即将提交的暂存改动（1 个文件）");
    expect(reviewedHtml).toContain("app/in.txt");
    expect(reviewedHtml).toContain("+staged-line-preview");

    const blockedHtml = renderToStaticMarkup(
      createElement(GitPanel, {
        workspace,
        thread,
        refreshSignal: 0,
        embedded: true,
        initialStatus: {
          ...baseSnapshot,
          commitReview: {
            ...baseSnapshot.commitReview!,
            outsideStagedPaths: ["outside.txt"],
          },
        },
        onClearSession: async () => {},
      }),
    );
    expect(blockedHtml).toContain("outside.txt");
    expect(blockedHtml).toContain("目录外已有已暂存文件");
  });

  it("verifies GitPanel commit workflow against a real temp repo for outside pre-staged, cross-scope rename, partial hunk, stale review, and normal commit (A3)", async () => {
    const repo = createTempRepo();
    const appDir = path.join(repo, "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(repo, "outside.txt"), "out-v1\n", "utf8");
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v1\n", "utf8");
    fs.writeFileSync(
      path.join(appDir, "part.txt"),
      ["a1", "a2", "a3", "a4", "a5", "a6", ""].join("\n"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });
    const headInit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

    const git = new GitService(path.join(repo, ".wt-unused"));
    const commitGit = git.commit.bind(git);

    // 1. Outside pre-staged blocks panel commit; HEAD, index, and worktree remain untouched
    fs.writeFileSync(path.join(repo, "outside.txt"), "out-staged\n", "utf8");
    execFileSync("git", ["add", "outside.txt"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v2\n", "utf8");
    const statusOutside = await git.stageFile(appDir, "in.txt");
    const outBlocked = await executeGitPanelCommit({
      cwd: appDir,
      message: "blocked outside",
      status: statusOutside,
      commitGit,
    });
    expect(outBlocked.ok).toBe(false);
    expect(outBlocked.feedback.text).toContain("outside.txt");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(headInit);
    expect(
      execFileSync("git", ["diff", "--cached", "--no-renames", "--name-only"], { cwd: repo, encoding: "utf8" })
        .trim()
        .split(/\r?\n/)
        .sort(),
    ).toEqual(["app/in.txt", "outside.txt"]);
    expect(fs.readFileSync(path.join(repo, "outside.txt"), "utf8")).toBe("out-staged\n");

    // 2. Cross-scope rename (`git mv outside.txt app/moved.txt`) is ALSO detected as outside staged & blocked
    execFileSync("git", ["reset", "HEAD", "--", "outside.txt", "app/in.txt"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(path.join(repo, "outside.txt"), "out-v1\n", "utf8");
    execFileSync("git", ["mv", "outside.txt", "app/moved.txt"], { cwd: repo, stdio: "ignore" });
    const renameStatus = await git.getStatus(appDir);
    expect(renameStatus.commitReview?.outsideStagedPaths).toContain("outside.txt");
    const renameBlocked = await executeGitPanelCommit({
      cwd: appDir,
      message: "blocked cross-scope move",
      status: renameStatus,
      commitGit,
    });
    expect(renameBlocked.ok).toBe(false);
    expect(renameBlocked.feedback.text).toContain("outside.txt");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(headInit);
    // Revert rename cleanly
    execFileSync("git", ["reset", "--hard", "HEAD"], { cwd: repo, stdio: "ignore" });

    // 3. Stale review token after index drift is rejected and triggers status reload
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v2\n", "utf8");
    const reviewedSnap = await git.stageFile(appDir, "in.txt");
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v3-drift\n", "utf8");
    execFileSync("git", ["add", "--", "app/in.txt"], { cwd: repo, stdio: "ignore" });
    const staleOutcome = await executeGitPanelCommit({
      cwd: appDir,
      message: "stale",
      status: reviewedSnap,
      commitGit,
    });
    expect(staleOutcome.ok).toBe(false);
    expect(staleOutcome.shouldReloadStatus).toBe(true);
    expect(staleOutcome.feedback.text).toContain("发生变化");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(headInit);

    // 4. Normal clean commit commits reviewed app/in.txt and leaves HEAD/index/worktree consistent
    const freshSnap = await git.getStatus(appDir);
    const normalOutcome = await executeGitPanelCommit({
      cwd: appDir,
      message: "feat(app): clean commit",
      status: freshSnap,
      commitGit,
    });
    expect(normalOutcome.ok).toBe(true);
    expect(normalOutcome.feedback.kind).toBe("success");
    expect(execFileSync("git", ["show", "HEAD:app/in.txt"], { cwd: repo, encoding: "utf8" })).toBe("in-v3-drift\n");
    expect(execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" }).trim()).toBe("");
    expect(fs.readFileSync(path.join(appDir, "in.txt"), "utf8")).toBe("in-v3-drift\n");

    // 5. Partial hunk staging on the same file: HEAD gets hunk 1 only, index clean, worktree keeps hunk 2
    fs.writeFileSync(
      path.join(appDir, "part.txt"),
      ["A1-STAGED", "a2", "a3", "a4", "a5", "a6", ""].join("\n"),
      "utf8",
    );
    execFileSync("git", ["add", "--", "app/part.txt"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(
      path.join(appDir, "part.txt"),
      ["A1-STAGED", "a2", "a3", "a4", "a5", "A6-UNSTAGED", ""].join("\n"),
      "utf8",
    );
    const partialSnap = await git.getStatus(appDir);
    const stagedDiff = await git.getDiff(appDir, undefined, true);
    expect(stagedDiff).toContain("+A1-STAGED");
    expect(stagedDiff).not.toContain("A6-UNSTAGED");

    const partialOutcome = await executeGitPanelCommit({
      cwd: appDir,
      message: "feat(app): partial hunk",
      status: partialSnap,
      commitGit,
    });
    expect(partialOutcome.ok).toBe(true);
    expect(execFileSync("git", ["show", "HEAD:app/part.txt"], { cwd: repo, encoding: "utf8" })).toBe(
      ["A1-STAGED", "a2", "a3", "a4", "a5", "a6", ""].join("\n"),
    );
    expect(execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" }).trim()).toBe("");
    expect(fs.readFileSync(path.join(appDir, "part.txt"), "utf8")).toContain("A6-UNSTAGED");
  });

  it("invalidates preview on soft reset (same indexTreeSha, changed HEAD) and rejects commits while loading, errored, or mismatched (P0-1)", async () => {
    const repo = createTempRepo();
    fs.writeFileSync(path.join(repo, "test.txt"), "v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "c1"], { cwd: repo, stdio: "ignore" });

    fs.writeFileSync(path.join(repo, "test.txt"), "v2\n", "utf8");
    fs.writeFileSync(path.join(repo, "other.txt"), "extra\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "c2"], { cwd: repo, stdio: "ignore" });

    const git = new GitService(path.join(repo, ".wt-unused"));
    const commitGit = git.commit.bind(git);

    // Stage deleting other.txt -> index has { test.txt: v2 }; diff vs c2 is deleting other.txt only
    execFileSync("git", ["rm", "-q", "other.txt"], { cwd: repo, stdio: "ignore" });
    const status1 = await git.getStatus(repo);
    expect(status1.commitReview?.stagedPaths).toEqual(["other.txt"]);
    expect(status1.commitStagedDiff).toContain("other.txt");
    expect(status1.commitStagedDiff).not.toContain("test.txt");

    // External soft reset keeps the EXACT same indexTreeSha and stagedCount (1) while switching HEAD to c1!
    execFileSync("git", ["reset", "--soft", "HEAD~1"], { cwd: repo, stdio: "ignore" });
    const statusAfterSoftSameIndex = await git.getStatus(repo);
    expect(statusAfterSoftSameIndex.commitReview?.indexTreeSha).toBe(status1.commitReview?.indexTreeSha);
    expect(statusAfterSoftSameIndex.commitReview?.stagedPaths).toEqual(["test.txt"]);
    expect(statusAfterSoftSameIndex.commitReview?.headSha).not.toBe(status1.commitReview?.headSha);
    expect(statusAfterSoftSameIndex.commitReview?.baseTreeSha).not.toBe(status1.commitReview?.baseTreeSha);
    expect(buildCommitReviewKey(statusAfterSoftSameIndex.commitReview)).not.toBe(
      buildCommitReviewKey(status1.commitReview),
    );
    expect(statusAfterSoftSameIndex.commitStagedDiff).toContain("test.txt");
    expect(statusAfterSoftSameIndex.commitStagedDiff).not.toContain("other.txt");

    // Submitting while displayed preview still holds status1 (stale) against statusAfterSoftSameIndex MUST reject
    const mismatchBlocked = await executeGitPanelCommit({
      cwd: repo,
      message: "stale displayed preview",
      status: statusAfterSoftSameIndex,
      displayedReview: {
        key: buildCommitReviewKey(status1.commitReview),
        token: status1.commitReview!,
        diff: status1.commitStagedDiff ?? "",
      },
      commitGit,
    });
    expect(mismatchBlocked.ok).toBe(false);
    expect(mismatchBlocked.feedback.text).toContain("不一致");

    // Submitting while preview is loading or failed MUST reject without calling commitGit
    let commitCalled = false;
    const loadingBlocked = await executeGitPanelCommit({
      cwd: repo,
      message: "while loading",
      status: statusAfterSoftSameIndex,
      displayedReview: {
        key: buildCommitReviewKey(statusAfterSoftSameIndex.commitReview),
        token: statusAfterSoftSameIndex.commitReview!,
        diff: statusAfterSoftSameIndex.commitStagedDiff ?? "",
      },
      isReviewLoading: true,
      commitGit: async (...args) => {
        commitCalled = true;
        return commitGit(...args);
      },
    });
    expect(loadingBlocked.ok).toBe(false);
    expect(loadingBlocked.feedback.text).toContain("加载中");
    expect(commitCalled).toBe(false);

    const errorBlocked = await executeGitPanelCommit({
      cwd: repo,
      message: "after error",
      status: statusAfterSoftSameIndex,
      displayedReview: null,
      reviewError: "diff read failed",
      commitGit: async (...args) => {
        commitCalled = true;
        return commitGit(...args);
      },
    });
    expect(errorBlocked.ok).toBe(false);
    expect(errorBlocked.feedback.text).toContain("加载失败");
    expect(commitCalled).toBe(false);
  });
});
