import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitService } from "../electron/git/GitService";

const tempDirs: string[] = [];

function createTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-git-test-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@orchestrator.local"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Orchestrator Test"], {
    cwd: dir,
    stdio: "ignore",
  });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "# Demo\nInitial line\n", "utf8");
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const version = 1;\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("GitService checkpoints, file listing & worktrees", () => {
  const git = new GitService();

  it("captures checkpoints without mutating user index, computes stats/diff, and rolls back edits + untracked + deletions", async () => {
    const repo = createTempGitRepo();

    // Stage an unrelated user change beforehand to make sure captureCheckpointTree preserves index
    fs.writeFileSync(path.join(repo, "staged.txt"), "user staged content\n", "utf8");
    execFileSync("git", ["add", "staged.txt"], { cwd: repo, stdio: "ignore" });

    const beforeTree = await git.captureCheckpointTree(repo);
    expect(beforeTree).toBeTruthy();

    // Verify user's staged file is still staged after capture
    const stagedAfterCapture = execFileSync("git", ["diff", "--cached", "--name-only"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(stagedAfterCapture).toBe("staged.txt");

    // Simulate an agent turn: modify app.ts, delete README.md, add an untracked file
    fs.writeFileSync(
      path.join(repo, "src", "app.ts"),
      "export const version = 2;\nexport const extra = true;\n",
      "utf8",
    );
    fs.rmSync(path.join(repo, "README.md"));
    fs.writeFileSync(path.join(repo, "src", "generated.ts"), "export const created = 42;\n", "utf8");

    const afterTree = await git.captureCheckpointTree(repo);
    expect(afterTree).toBeTruthy();
    expect(afterTree).not.toBe(beforeTree);

    const stats = await git.computeCheckpointStats(repo, beforeTree!, afterTree!);
    expect(stats.changedFiles).toBe(3);
    expect(stats.insertions).toBeGreaterThanOrEqual(3);
    expect(stats.deletions).toBeGreaterThanOrEqual(2);

    const diffText = await git.getCheckpointDiff(repo, beforeTree!, afterTree!);
    expect(diffText).toContain("src/app.ts");
    expect(diffText).toContain("src/generated.ts");

    // Roll back to beforeTree
    const rollback = await git.rollbackToTree(repo, beforeTree!);
    expect(rollback.ok).toBe(true);

    expect(fs.readFileSync(path.join(repo, "src", "app.ts"), "utf8")).toBe(
      "export const version = 1;\n",
    );
    expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toBe("# Demo\nInitial line\n");
    expect(fs.existsSync(path.join(repo, "src", "generated.ts"))).toBe(false);
    expect(execFileSync("git", ["diff", "--cached", "--name-only"], {
      cwd: repo, encoding: "utf8",
    }).trim()).toBe("staged.txt");
  });

  it("matches the original worktree and refuses to overwrite later editor changes", async () => {
    const repo = createTempGitRepo();
    const source = await git.getCheckpointOrigin(repo);
    const before = await git.captureCheckpointTree(repo);
    const readme = path.join(repo, "README.md");
    fs.writeFileSync(readme, "agent revision\n");
    const after = await git.captureCheckpointTree(repo);

    fs.writeFileSync(readme, "later editor revision\n");
    const guard = { origin: source!, expectedCurrentTree: after! };
    expect((await git.rollbackToTree(repo, before!, guard)).ok).toBe(false);
    expect(fs.readFileSync(readme, "utf8")).toBe("later editor revision\n");

    fs.writeFileSync(readme, "agent revision\n");
    execFileSync("git", ["switch", "-qc", "another-branch"], { cwd: repo });
    expect((await git.rollbackToTree(repo, before!, guard)).ok).toBe(false);
    expect(fs.readFileSync(readme, "utf8")).toBe("agent revision\n");

    execFileSync("git", ["switch", "-q", "main"], { cwd: repo });
    expect((await git.rollbackToTree(repo, before!, guard)).ok).toBe(true);
    expect(fs.readFileSync(readme, "utf8")).toBe("# Demo\nInitial line\n");
  });

  it("only adopts the recorded candidate branch and keeps edits when that worktree switches", async () => {
    const repo = createTempGitRepo();
    const wtBase = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-switch-wt-"));
    tempDirs.push(wtBase);
    const scopedGit = new GitService(wtBase);
    const candidate = await scopedGit.createWorktree(repo, "review-candidate");
    expect(candidate.ok).toBe(true);
    const cwd = candidate.worktreePath!;
    const branch = candidate.branch!;

    const beforeSwitchReview = await scopedGit.prepareWorktreeMergeReview(repo, branch, cwd, {
      expectedBaseBranch: "main",
    });
    expect(beforeSwitchReview.ok).toBe(true);
    execFileSync("git", ["switch", "-qc", "candidate-notes"], { cwd });
    fs.writeFileSync(path.join(cwd, "review-note.txt"), "new content to review\n");
    const rejected = await scopedGit.mergeWorktree(repo, branch, cwd, {
      expectedBaseBranch: "main",
      review: beforeSwitchReview.review,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain("候选工作树");
    expect(fs.existsSync(path.join(repo, "review-note.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(cwd, "review-note.txt"), "utf8")).toBe("new content to review\n");
    expect(execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8" })).toContain("?? review-note.txt");

    execFileSync("git", ["switch", "-q", branch], { cwd });
    const adoptReview = await scopedGit.prepareWorktreeMergeReview(repo, branch, cwd, {
      expectedBaseBranch: "main",
    });
    expect(adoptReview.ok && adoptReview.status === "ready").toBe(true);
    const adopted = await scopedGit.mergeWorktree(repo, branch, cwd, {
      expectedBaseBranch: "main",
      review: adoptReview.review,
    });
    expect(adopted.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, "review-note.txt"), "utf8")).toBe("new content to review\n");
  });

  it("lists workspace files cleanly for #file mentions", async () => {
    const repo = createTempGitRepo();
    fs.writeFileSync(path.join(repo, "src", "new-untracked.ts"), "export {};\n", "utf8");
    const files = await git.listWorkspaceFiles(repo);
    expect(files).toContain("README.md");
    expect(files).toContain("src/app.ts");
    expect(files).toContain("src/new-untracked.ts");
    expect(files.some((f) => f.startsWith(".git/"))).toBe(false);
  });

  it("creates, merges, and cleans up an isolated Git worktree thread", async () => {
    const repo = createTempGitRepo();
    const created = await git.createWorktree(repo, "feature-test");
    expect(created.ok).toBe(true);
    expect(created.worktreePath).toBeTruthy();
    expect(created.branch).toBeTruthy();
    expect(fs.existsSync(created.worktreePath!)).toBe(true);

    try {
      // Edit inside isolated worktree without touching main workspace
      fs.writeFileSync(
        path.join(created.worktreePath!, "src", "isolated.ts"),
        "export const isolated = true;\n",
        "utf8",
      );
      expect(fs.existsSync(path.join(repo, "src", "isolated.ts"))).toBe(false);

      const review = await git.prepareWorktreeMergeReview(repo, created.branch!, created.worktreePath!);
      expect(review.ok && review.status === "ready").toBe(true);
      const merged = await git.mergeWorktree(repo, created.branch!, created.worktreePath!, {
        review: review.review,
      });
      expect(merged.ok).toBe(true);
      expect(fs.existsSync(path.join(repo, "src", "isolated.ts"))).toBe(true);
    } finally {
      const removed = await git.removeWorktree(repo, created.worktreePath!, created.branch!);
      expect(removed.ok).toBe(true);
      expect(fs.existsSync(created.worktreePath!)).toBe(false);
    }
  });

  it("handles CJK/spaced filenames, renames, unborn-HEAD unstage, argument guards, and file-to-dir rollback", async () => {
    // 1. Unborn-HEAD unstageFile falls back cleanly without throwing
    const freshRepo = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-git-unborn-"));
    tempDirs.push(freshRepo);
    execFileSync("git", ["init", "-b", "main"], { cwd: freshRepo, stdio: "ignore" });
    fs.writeFileSync(path.join(freshRepo, "中文 文档.txt"), "hello\n", "utf8");
    const staged = await git.stageFile(freshRepo, "中文 文档.txt");
    expect(staged.files.some((f) => f.path === "中文 文档.txt" && f.staged)).toBe(true);
    const unstaged = await git.unstageFile(freshRepo, "中文 文档.txt");
    expect(unstaged.files.some((f) => f.path === "中文 文档.txt" && f.untracked)).toBe(true);

    // 2. Rename & CJK filenames in getStatus (-z) and listWorkspaceFiles (-z)
    const repo = createTempGitRepo();
    fs.writeFileSync(path.join(repo, "说明 文档.md"), "内容\n", "utf8");
    execFileSync("git", ["mv", "README.md", "README-NEW.md"], { cwd: repo, stdio: "ignore" });
    const status = await git.getStatus(repo);
    expect(status.files.some((f) => f.path === "README-NEW.md" && f.indexStatus === "R")).toBe(true);
    expect(status.files.some((f) => f.path === "说明 文档.md" && f.untracked)).toBe(true);
    const wsFiles = await git.listWorkspaceFiles(repo);
    expect(wsFiles).toContain("说明 文档.md");
    expect(wsFiles).toContain("README-NEW.md");

    // 3. Leading-dash argument & invalid SHA guards
    expect(await git.getCheckpointDiff(repo, "--output=/tmp/should-not-write")).toContain("无效");
    const badRollback = await git.rollbackToTree(repo, "--all");
    expect(badRollback.ok).toBe(false);
    const missingShaRollback = await git.rollbackToTree(repo, "0".repeat(40));
    expect(missingShaRollback.ok).toBe(false);
    const badBranchMerge = await git.mergeWorktree(repo, "--strategy=ours");
    expect(badBranchMerge.ok).toBe(false);

    // 4. getDiff refuses sibling-directory prefix traversal, symlink escape, and binary untracked text dumps
    const siblingDir = `${repo}-secret`;
    fs.mkdirSync(siblingDir, { recursive: true });
    tempDirs.push(siblingDir);
    fs.writeFileSync(path.join(siblingDir, ".env"), "SECRET=1\n", "utf8");
    const traversalDiff = await git.getDiff(repo, `../${path.basename(siblingDir)}/.env`, false);
    expect(traversalDiff).not.toContain("SECRET=1");
    fs.symlinkSync(path.join(siblingDir, ".env"), path.join(repo, "escape.env"));
    const symlinkDiff = await git.getDiff(repo, "escape.env", false);
    expect(symlinkDiff).toBe("");
    fs.rmSync(path.join(repo, "escape.env"));

    fs.writeFileSync(path.join(repo, "bin.dat"), Buffer.from([0x00, 0x01, 0x02]));
    const binaryDiff = await git.getDiff(repo, "bin.dat", false);
    expect(binaryDiff).toContain("Binary files");

    // 5. Rollback cleanly recovers file -> directory type change
    const beforeTree = await git.captureCheckpointTree(repo);
    expect(beforeTree).toBeTruthy();
    fs.rmSync(path.join(repo, "src", "app.ts"));
    fs.mkdirSync(path.join(repo, "src", "app.ts"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "app.ts", "nested.ts"), "export {};\n", "utf8");
    const rb = await git.rollbackToTree(repo, beforeTree!);
    expect(rb.ok).toBe(true);
    expect(fs.statSync(path.join(repo, "src", "app.ts")).isFile()).toBe(true);
    expect(fs.readFileSync(path.join(repo, "src", "app.ts"), "utf8")).toBe(
      "export const version = 1;\n",
    );

    // 6. Managed worktree lifecycle + refusal to rm -rf unmanaged directories
    const customWorktreeBase = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-wt-base-"));
    tempDirs.push(customWorktreeBase);
    const scopedGit = new GitService(customWorktreeBase);

    const unmanagedDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-unmanaged-"));
    tempDirs.push(unmanagedDir);
    fs.writeFileSync(path.join(unmanagedDir, "keep.txt"), "safe", "utf8");
    const refuseRemove = await scopedGit.removeWorktree(repo, unmanagedDir);
    expect(refuseRemove.ok).toBe(false);
    expect(fs.existsSync(path.join(unmanagedDir, "keep.txt"))).toBe(true);

    // The previous restore preserves the user's staged rename; merge on a separate, clean repo.
    const lifecycleRepo = createTempGitRepo();
    const wt = await scopedGit.createWorktree(lifecycleRepo, "sandbox-wt");
    expect(wt.ok).toBe(true);
    fs.writeFileSync(path.join(wt.worktreePath!, "wt-file.ts"), "export const wt = 1;\n", "utf8");
    const wtReview = await scopedGit.prepareWorktreeMergeReview(
      lifecycleRepo,
      wt.branch!,
      wt.worktreePath!,
    );
    expect(wtReview.ok && wtReview.status === "ready").toBe(true);
    const merged = await scopedGit.mergeWorktree(lifecycleRepo, wt.branch!, wt.worktreePath!, {
      review: wtReview.review,
    });
    expect(merged.ok, merged.error).toBe(true);
    expect(fs.existsSync(path.join(lifecycleRepo, "wt-file.ts"))).toBe(true);
    const cleaned = await scopedGit.removeWorktree(lifecycleRepo, wt.worktreePath!, wt.branch!);
    expect(cleaned.ok).toBe(true);
    expect(fs.existsSync(wt.worktreePath!)).toBe(false);
  });

  it("returns explicit truncation diff notice for >256KB untracked text files, detects large untracked binaries, and resolves parallel getStatus cleanly (B13)", async () => {
    const repo = createTempGitRepo();

    // 1. >256KB untracked text file returns a clear truncation notice instead of silent ""
    const largeText = `${"export const line = 'hello-world';\n".repeat(9_000)}`;
    expect(Buffer.byteLength(largeText, "utf8")).toBeGreaterThan(256 * 1024);
    fs.writeFileSync(path.join(repo, "huge-untracked.ts"), largeText, "utf8");

    const largeTextDiff = await git.getDiff(repo, "huge-untracked.ts", false);
    expect(largeTextDiff).toContain("--- /dev/null");
    expect(largeTextDiff).toContain("+++ b/huge-untracked.ts");
    expect(largeTextDiff).toContain("超过 256 KB");
    expect(largeTextDiff).toContain("截断");

    // 2. >256KB untracked binary file reports binary diff without reading full file into memory
    const largeBin = Buffer.alloc(300 * 1024, 0x41);
    largeBin[128] = 0x00;
    fs.writeFileSync(path.join(repo, "huge-untracked.bin"), largeBin);
    const largeBinDiff = await git.getDiff(repo, "huge-untracked.bin", false);
    expect(largeBinDiff).toBe("Binary files /dev/null and b/huge-untracked.bin differ");

    // 3. Clean tracked file still returns empty diff ""
    expect(await git.getDiff(repo, "README.md", false)).toBe("");

    // 4. Parallel getStatus returns branch, files, and headSummary cleanly (and handles unborn HEAD)
    const status = await git.getStatus(repo);
    expect(status.isGitRepo).toBe(true);
    expect(status.branch).toBe("main");
    expect(status.headSummary).toContain("initial commit");
    expect(status.files.some((f) => f.path === "huge-untracked.ts" && f.untracked)).toBe(true);

    const unbornRepo = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-git-unborn-b13-"));
    tempDirs.push(unbornRepo);
    execFileSync("git", ["init", "-b", "main"], { cwd: unbornRepo, stdio: "ignore" });
    const unbornStatus = await git.getStatus(unbornRepo);
    expect(unbornStatus.isGitRepo).toBe(true);
    expect(unbornStatus.headSummary).toBe("尚无提交记录");
  });

  it("enforces realpath + lstat containment on removeWorktree force cleanup: blocks symlink escapes while allowing realpath-equivalent managed paths (B21)", async () => {
    const repo = createTempGitRepo();
    const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-wt-b21-"));
    tempDirs.push(sandboxRoot);

    const managedBase = path.join(sandboxRoot, "worktrees");
    fs.mkdirSync(managedBase, { recursive: true });
    const scopedGit = new GitService(managedBase);

    // 1. Direct symlink inside managedBase pointing outside must NEVER be force-deleted
    const outsideVictim = path.join(sandboxRoot, "outside-victim");
    fs.mkdirSync(outsideVictim, { recursive: true });
    const outsideSentinel = path.join(outsideVictim, "important.txt");
    fs.writeFileSync(outsideSentinel, "do-not-delete", "utf8");

    const directSymlink = path.join(managedBase, "evil-wt-link");
    fs.symlinkSync(outsideVictim, directSymlink);

    const directRes = await scopedGit.removeWorktree(repo, directSymlink, undefined, {
      force: true,
    });
    expect(directRes.ok).toBe(false);
    expect(fs.lstatSync(directSymlink).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(outsideSentinel)).toBe(true);

    // 2. Intermediate symlink parent escaping managedBase must NEVER allow deleting nested outside targets
    const outsideNested = path.join(outsideVictim, "nested-dir");
    fs.mkdirSync(outsideNested, { recursive: true });
    const nestedSentinel = path.join(outsideNested, "keep.txt");
    fs.writeFileSync(nestedSentinel, "keep-me", "utf8");

    const nestedViaSymlink = path.join(directSymlink, "nested-dir");
    const nestedRes = await scopedGit.removeWorktree(repo, nestedViaSymlink, undefined, {
      force: true,
    });
    expect(nestedRes.ok).toBe(false);
    expect(fs.existsSync(nestedSentinel)).toBe(true);

    // 3. Managed root directory itself can NEVER be deleted
    const selfRes = await scopedGit.removeWorktree(repo, managedBase, undefined, { force: true });
    expect(selfRes.ok).toBe(false);
    expect(fs.existsSync(managedBase)).toBe(true);

    // 4. Legitimate orphaned dir inside managedBase passed via realpath (e.g. /private/var vs /var on macOS) IS cleaned up
    const orphanDir = path.join(managedBase, "orphan-wt-dir");
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, "stale.txt"), "stale", "utf8");
    const realOrphanDir = fs.realpathSync(orphanDir);

    const forceCleanRes = await scopedGit.removeWorktree(repo, realOrphanDir, undefined, {
      force: true,
    });
    expect(forceCleanRes.ok, forceCleanRes.error).toBe(true);
    expect(fs.existsSync(orphanDir)).toBe(false);
    expect(fs.existsSync(outsideSentinel)).toBe(true);
    expect(fs.existsSync(nestedSentinel)).toBe(true);
  });

  it("never stages a tracked file deletion when unstageFile fails on a committed repo, supports unborn HEAD, bounds tracked diff, and scopes monorepo subdirs", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "orch-git-b25-"));
    tempDirs.push(repo);
    const git = new GitService(path.join(repo, ".worktrees-unused"));
    const pkgA = path.join(repo, "packages", "web");
    const pkgB = path.join(repo, "packages", "api");
    fs.mkdirSync(pkgA, { recursive: true });
    fs.mkdirSync(pkgB, { recursive: true });
    fs.writeFileSync(path.join(pkgA, "app.ts"), "export const v = 1;\n", "utf8");
    fs.writeFileSync(path.join(pkgB, "server.ts"), "export const port = 3000;\n", "utf8");

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repo });

    // 1. Unborn HEAD: stage & unstage works via `git rm --cached`
    await git.stageFile(pkgA, "app.ts");
    let unbornStatus = await git.getStatus(pkgA);
    expect(unbornStatus.files.find((f) => f.path === "app.ts")?.staged).toBe(true);
    await git.unstageFile(pkgA, "app.ts");
    unbornStatus = await git.getStatus(pkgA);
    expect(unbornStatus.files.find((f) => f.path === "app.ts")?.staged).toBe(false);

    // Commit baseline
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    // 2. Monorepo subdirectory scoping: edits in pkgB do not leak into pkgA status/stageAll
    fs.writeFileSync(path.join(pkgA, "app.ts"), "export const v = 2;\n", "utf8");
    fs.writeFileSync(path.join(pkgB, "server.ts"), "export const port = 4000;\n", "utf8");
    const subStatus = await git.getStatus(pkgA);
    expect(subStatus.files.map((f) => f.path)).toEqual(["app.ts"]);

    const subDiff = await git.getDiff(pkgA, "app.ts", false);
    expect(subDiff).toContain("+export const v = 2;");

    // Escape paths rejected
    expect(await git.getDiff(pkgA, "../api/server.ts", false)).toContain("安全限制");
    await expect(git.stageFile(pkgA, "../api/server.ts")).rejects.toThrow(/安全限制/);
    await expect(git.unstageFile(pkgA, "../api/server.ts")).rejects.toThrow(/安全限制/);

    // stageAll inside pkgA only stages pkgA, never pkgB
    await git.stageAll(pkgA);
    const fullPorcelain = execFileSync("git", ["status", "--porcelain"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(fullPorcelain).toContain("M  packages/web/app.ts");
    expect(fullPorcelain).toContain(" M packages/api/server.ts");

    // 3. Committed repo: simulated `.git/index.lock` contention during unstageFile MUST throw
    //    and NEVER fall back to `git rm --cached` staging a deletion (`D`).
    const indexLock = path.join(repo, ".git", "index.lock");
    fs.writeFileSync(indexLock, "locked\n", "utf8");
    try {
      await expect(git.unstageFile(pkgA, "app.ts")).rejects.toThrow();
    } finally {
      fs.rmSync(indexLock, { force: true });
    }
    const afterLockPorcelain = execFileSync("git", ["status", "--porcelain"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(afterLockPorcelain).toContain("M  packages/web/app.ts");
    expect(afterLockPorcelain).not.toContain("D  packages/web/app.ts");

    // Normal unstage succeeds once lock clears
    await git.unstageFile(pkgA, "app.ts");
    const unstagedStatus = await git.getStatus(pkgA);
    expect(unstagedStatus.files.find((f) => f.path === "app.ts")?.staged).toBe(false);

    // 4. Large tracked diff is bounded to 200,000 chars with a clear Chinese truncation notice
    fs.writeFileSync(path.join(pkgA, "app.ts"), `${"x".repeat(100)}\n`.repeat(2_600), "utf8");
    const bigDiff = await git.getDiff(pkgA, "app.ts", false);
    expect(bigDiff).toContain("Diff 输出过大，已截断至前 200,000 字符");
    expect(bigDiff.length).toBeLessThan(201_000);
  });

  it("cleans up adopted detached-HEAD worktrees without false unmerged warnings while still blocking unmerged ones (B32)", async () => {
    const repo = createTempGitRepo();
    const managedBase = fs.mkdtempSync(path.join(os.tmpdir(), "orch-detached-wt-"));
    tempDirs.push(managedBase);
    const scopedGit = new GitService(managedBase);

    const initialHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    // Put repo into detached HEAD state at initialHead
    execFileSync("git", ["checkout", "--detach", initialHead], { cwd: repo, stdio: "ignore" });

    // Create two candidate worktrees from the detached HEAD base
    const wtMerged = await scopedGit.createWorktree(repo, "detached-winner", {
      startPoint: initialHead,
    });
    const wtUnmerged = await scopedGit.createWorktree(repo, "detached-other", {
      startPoint: initialHead,
    });
    expect(wtMerged.ok).toBe(true);
    expect(wtUnmerged.ok).toBe(true);

    // Commit different changes in each candidate
    fs.writeFileSync(path.join(wtMerged.worktreePath!, "winner.txt"), "winner change\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: wtMerged.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "winner commit"], {
      cwd: wtMerged.worktreePath!,
      stdio: "ignore",
    });

    fs.writeFileSync(path.join(wtUnmerged.worktreePath!, "other.txt"), "other change\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: wtUnmerged.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "other commit"], {
      cwd: wtUnmerged.worktreePath!,
      stdio: "ignore",
    });

    // Before merging, inspectWorktreeSafety MUST block winner as unmerged
    const preMergeSafety = await scopedGit.inspectWorktreeSafety(
      repo,
      wtMerged.worktreePath!,
      wtMerged.branch!,
      { baseHead: initialHead },
    );
    expect(preMergeSafety.hasPotentialDataLoss).toBe(true);
    expect(preMergeSafety.unmergedCommitCount).toBe(1);

    // Merge winner into detached HEAD (advances HEAD past initialHead)
    const detachedReview = await scopedGit.prepareWorktreeMergeReview(
      repo,
      wtMerged.branch!,
      wtMerged.worktreePath!,
      { expectedBaseHead: initialHead },
    );
    expect(detachedReview.ok && detachedReview.status === "ready").toBe(true);
    const mergeRes = await scopedGit.mergeWorktree(repo, wtMerged.branch!, wtMerged.worktreePath!, {
      expectedBaseHead: initialHead,
      review: detachedReview.review,
    });
    expect(mergeRes.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, "winner.txt"), "utf8")).toBe("winner change\n");

    // Even when caller still passes the pre-merge baseHead, safety check sees HEAD descends from
    // baseHead and already contains winner's commit -> clean removal without force!
    const postMergeSafety = await scopedGit.inspectWorktreeSafety(
      repo,
      wtMerged.worktreePath!,
      wtMerged.branch!,
      { baseHead: initialHead },
    );
    expect(postMergeSafety.hasPotentialDataLoss).toBe(false);
    expect(postMergeSafety.unmergedCommitCount).toBe(0);

    const removeWinner = await scopedGit.removeWorktree(
      repo,
      wtMerged.worktreePath!,
      wtMerged.branch!,
      { baseHead: initialHead },
    );
    expect(removeWinner.ok).toBe(true);
    expect(fs.existsSync(wtMerged.worktreePath!)).toBe(false);

    // Meanwhile, the unmerged sibling MUST STILL be blocked even though detached HEAD advanced!
    const siblingSafety = await scopedGit.inspectWorktreeSafety(
      repo,
      wtUnmerged.worktreePath!,
      wtUnmerged.branch!,
      { baseHead: initialHead },
    );
    expect(siblingSafety.hasPotentialDataLoss).toBe(true);
    expect(siblingSafety.unmergedCommitCount).toBe(1);

    const forcedCleanup = await scopedGit.removeWorktree(
      repo,
      wtUnmerged.worktreePath!,
      wtUnmerged.branch!,
      { force: true, baseHead: initialHead },
    );
    expect(forcedCleanup.ok).toBe(true);
  });

  it("scopes subdir checkpoint capture, stats, diff, and rollback strictly to the authorized subdir without touching outside drafts or real index (A1)", async () => {
    const repo = createTempGitRepo();
    const appDir = path.join(repo, "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, "in.txt"), "inside-v1\n", "utf8");
    fs.writeFileSync(path.join(repo, "outside-tracked.txt"), "outside-v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add app subdir"], { cwd: repo, stdio: "ignore" });

    // Pre-stage an unrelated file in real .git/index to verify checkpoint capture & restore never mutate it
    fs.writeFileSync(path.join(repo, "pre-staged.txt"), "keep-staged\n", "utf8");
    execFileSync("git", ["add", "pre-staged.txt"], { cwd: repo, stdio: "ignore" });

    const origin = await git.getCheckpointOrigin(appDir);
    const beforeTree = await git.captureCheckpointTree(appDir);
    expect(origin).toBeTruthy();
    expect(beforeTree).toBeTruthy();

    // Agent edits inside app/, while another editor creates sibling-draft.txt & modifies outside-tracked.txt outside app/
    fs.writeFileSync(path.join(appDir, "in.txt"), "inside-v2\n", "utf8");
    fs.writeFileSync(path.join(appDir, "added.txt"), "added-in-app\n", "utf8");
    fs.writeFileSync(path.join(repo, "sibling-draft.txt"), "do-not-delete-outside-draft\n", "utf8");
    fs.writeFileSync(path.join(repo, "outside-tracked.txt"), "outside-v2\n", "utf8");

    const afterTree = await git.captureCheckpointTree(appDir);
    expect(afterTree).toBeTruthy();
    expect(afterTree).not.toBe(beforeTree);

    // Stats and diff MUST only reflect changes inside app/
    const stats = await git.computeCheckpointStats(appDir, beforeTree!, afterTree!);
    expect(stats.changedFiles).toBe(2);
    expect(stats.changedPaths.some((p) => p.includes("sibling-draft.txt"))).toBe(false);
    expect(stats.changedPaths.some((p) => p.includes("outside-tracked.txt"))).toBe(false);

    const diff = await git.getCheckpointDiff(appDir, beforeTree!, afterTree!);
    expect(diff).toContain("app/in.txt");
    expect(diff).toContain("app/added.txt");
    expect(diff).not.toContain("sibling-draft.txt");
    expect(diff).not.toContain("outside-tracked.txt");

    // Rollback inside app/ restores app/ only and preserves outside draft, outside tracked edit, and real index
    // First confirm guard refuses rollback when app/ has a later edit, branch changed, or legacy origin lacks scopePrefix
    fs.writeFileSync(path.join(appDir, "in.txt"), "inside-v3-manual\n", "utf8");
    expect(
      (await git.rollbackToTree(appDir, beforeTree!, { origin: origin!, expectedCurrentTree: afterTree! })).ok,
    ).toBe(false);
    expect(fs.readFileSync(path.join(appDir, "in.txt"), "utf8")).toBe("inside-v3-manual\n");
    expect(fs.existsSync(path.join(repo, "sibling-draft.txt"))).toBe(true);

    // Restore app/in.txt back to afterTree state, then test legacy missing scopePrefix & branch switch guards
    fs.writeFileSync(path.join(appDir, "in.txt"), "inside-v2\n", "utf8");
    const legacyOrigin = {
      worktreeRoot: origin!.worktreeRoot,
      gitDir: origin!.gitDir,
      branch: origin!.branch,
      headSha: origin!.headSha,
    };
    const legacyRejected = await git.rollbackToTree(appDir, beforeTree!, {
      origin: legacyOrigin,
      expectedCurrentTree: afterTree!,
    });
    expect(legacyRejected.ok).toBe(false);
    expect(legacyRejected.error).toContain("目录范围");

    execFileSync("git", ["switch", "-qc", "other-branch"], { cwd: repo });
    expect(
      (await git.rollbackToTree(appDir, beforeTree!, { origin: origin!, expectedCurrentTree: afterTree! })).ok,
    ).toBe(false);
    execFileSync("git", ["switch", "-q", "main"], { cwd: repo });

    const rb = await git.rollbackToTree(appDir, beforeTree!, {
      origin: origin!,
      expectedCurrentTree: afterTree!,
    });
    expect(rb.ok, rb.error).toBe(true);
    expect(fs.readFileSync(path.join(appDir, "in.txt"), "utf8")).toBe("inside-v1\n");
    expect(fs.existsSync(path.join(appDir, "added.txt"))).toBe(false);
    expect(fs.existsSync(path.join(repo, "sibling-draft.txt"))).toBe(true);
    expect(fs.readFileSync(path.join(repo, "sibling-draft.txt"), "utf8")).toBe(
      "do-not-delete-outside-draft\n",
    );
    expect(fs.readFileSync(path.join(repo, "outside-tracked.txt"), "utf8")).toBe("outside-v2\n");
    expect(
      execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" }).trim(),
    ).toBe("pre-staged.txt");
  });

  it("enforces commit review binding: blocks outside pre-staged, missing/stale review, preserves partial hunk staging, and warns on external concurrent mutation (A3)", async () => {
    const repo = createTempGitRepo();
    const appDir = path.join(repo, "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v1\n", "utf8");
    fs.writeFileSync(
      path.join(appDir, "multi.txt"),
      ["line-1", "line-2", "line-3", "line-4", "line-5", "line-6", "line-7", "line-8", ""].join("\n"),
      "utf8",
    );
    fs.writeFileSync(path.join(repo, "outside.txt"), "out-v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "base"], { cwd: repo, stdio: "ignore" });
    const headBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

    // 1. Pre-stage outside.txt at repo root, then edit & stage in.txt from app/
    fs.writeFileSync(path.join(repo, "outside.txt"), "out-staged-outside\n", "utf8");
    execFileSync("git", ["add", "outside.txt"], { cwd: repo, stdio: "ignore" });

    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v2\n", "utf8");
    const statusWithOutside = await git.stageFile(appDir, "in.txt");
    expect(statusWithOutside.commitReview?.outsideStagedPaths).toEqual(["outside.txt"]);
    expect(statusWithOutside.commitReview?.stagedPaths).toEqual(["app/in.txt"]);

    // Missing review token (legacy client) fails closed
    const missingReviewRes = await git.commit(appDir, "missing review token");
    expect(missingReviewRes.ok).toBe(false);
    expect(missingReviewRes.error).toContain("审阅快照");

    // Passing review token while outside.txt is staged MUST reject
    const outsideBlockedRes = await git.commit(
      appDir,
      "should not silently commit outside.txt",
      statusWithOutside.commitReview,
    );
    expect(outsideBlockedRes.ok).toBe(false);
    expect(outsideBlockedRes.error).toContain("outside.txt");

    // Verify HEAD, index, AND working tree are untouched
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      headBefore,
    );
    expect(
      execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" })
        .trim()
        .split(/\r?\n/)
        .sort(),
    ).toEqual(["app/in.txt", "outside.txt"]);
    expect(fs.readFileSync(path.join(repo, "outside.txt"), "utf8")).toBe("out-staged-outside\n");

    // 2. Unstage outside.txt (leave its working-tree edit intact!), then test stale review token after index drift
    execFileSync("git", ["reset", "HEAD", "--", "outside.txt"], { cwd: repo, stdio: "ignore" });
    const reviewedClean = await git.getStatus(appDir);
    expect(reviewedClean.commitReview?.outsideStagedPaths).toEqual([]);
    expect(reviewedClean.commitReview?.stagedPaths).toEqual(["app/in.txt"]);

    // Mutate index AFTER review -> stale token MUST reject
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v3-after-review\n", "utf8");
    execFileSync("git", ["add", "--", "app/in.txt"], { cwd: repo, stdio: "ignore" });
    const staleRes = await git.commit(appDir, "stale token", reviewedClean.commitReview);
    expect(staleRes.ok).toBe(false);
    expect(staleRes.error).toContain("发生变化");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      headBefore,
    );

    // 3. Normal clean reviewed commit inside app/ succeeds without committing unstaged outside.txt
    const freshReview = await git.getStatus(appDir);
    const cleanCommit = await git.commit(appDir, "feat(app): clean commit", freshReview.commitReview);
    expect(cleanCommit.ok, cleanCommit.error).toBe(true);
    expect(cleanCommit.warning).toBeUndefined();
    expect(
      execFileSync("git", ["show", "HEAD:app/in.txt"], { cwd: repo, encoding: "utf8" }),
    ).toBe("in-v3-after-review\n");
    expect(
      execFileSync("git", ["show", "HEAD:outside.txt"], { cwd: repo, encoding: "utf8" }),
    ).toBe("out-v1\n");
    expect(
      execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" }).trim(),
    ).toBe("");
    expect(fs.readFileSync(path.join(repo, "outside.txt"), "utf8")).toBe("out-staged-outside\n");

    // 4. Partial hunk staging on the SAME file commits ONLY the staged hunk and preserves unstaged hunk
    fs.writeFileSync(
      path.join(appDir, "multi.txt"),
      ["LINE-1-STAGED", "line-2", "line-3", "line-4", "line-5", "line-6", "line-7", "line-8", ""].join("\n"),
      "utf8",
    );
    execFileSync("git", ["add", "--", "app/multi.txt"], { cwd: repo, stdio: "ignore" });
    // Now add a second unstaged edit on line-8 in the working tree ONLY
    fs.writeFileSync(
      path.join(appDir, "multi.txt"),
      [
        "LINE-1-STAGED",
        "line-2",
        "line-3",
        "line-4",
        "line-5",
        "line-6",
        "line-7",
        "LINE-8-UNSTAGED",
        "",
      ].join("\n"),
      "utf8",
    );
    const partialStatus = await git.getStatus(appDir);
    const partialCommit = await git.commit(
      appDir,
      "feat(app): partial hunk commit",
      partialStatus.commitReview,
    );
    expect(partialCommit.ok, partialCommit.error).toBe(true);
    expect(partialCommit.warning).toBeUndefined();
    // HEAD has ONLY hunk 1
    const headMulti = execFileSync("git", ["show", "HEAD:app/multi.txt"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(headMulti).toContain("LINE-1-STAGED");
    expect(headMulti).not.toContain("LINE-8-UNSTAGED");
    // Index is completely clean
    expect(
      execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: repo, encoding: "utf8" }).trim(),
    ).toBe("");
    // Working tree STILL has hunk 2 unstaged
    const worktreeMulti = fs.readFileSync(path.join(appDir, "multi.txt"), "utf8");
    expect(worktreeMulti).toContain("LINE-1-STAGED");
    expect(worktreeMulti).toContain("LINE-8-UNSTAGED");

    // 5. External concurrent mutation during git commit (simulated via pre-commit hook) emits explicit warning without rewriting history
    const hookPath = path.join(repo, ".git", "hooks", "pre-commit");
    fs.writeFileSync(
      hookPath,
      [
        "#!/bin/sh",
        'printf "hook-extra\\n" > hook-injected.txt',
        "git add hook-injected.txt",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(appDir, "in.txt"), "in-v4\n", "utf8");
    const hookReviewStatus = await git.stageFile(appDir, "in.txt");
    const hookCommit = await git.commit(
      appDir,
      "commit with external hook drift",
      hookReviewStatus.commitReview,
    );
    expect(hookCommit.ok).toBe(true);
    expect(hookCommit.warning).toContain("并发修改");
    expect(hookCommit.warning).toContain("未自动重提");
  });

  it("preserves leading-space filenames and uses literal Git pathspecs so bracket names never glob other files (B1)", async () => {
    const repo = createTempGitRepo();
    fs.writeFileSync(path.join(repo, " note.txt"), "leading-space-v1\n", "utf8");
    fs.writeFileSync(path.join(repo, "note.txt"), "normal-note-v1\n", "utf8");
    fs.writeFileSync(path.join(repo, "[id].ts"), "bracket-v1\n", "utf8");
    fs.writeFileSync(path.join(repo, "d.ts"), "plain-d-v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add special filenames"], { cwd: repo, stdio: "ignore" });

    fs.writeFileSync(path.join(repo, " note.txt"), "leading-space-v2\n", "utf8");
    fs.writeFileSync(path.join(repo, "note.txt"), "normal-note-v2\n", "utf8");
    fs.writeFileSync(path.join(repo, "[id].ts"), "bracket-v2\n", "utf8");
    fs.writeFileSync(path.join(repo, "d.ts"), "plain-d-v2\n", "utf8");

    // 1. Leading space filename diff / stage / unstage must target ONLY " note.txt", never "note.txt"
    const statusBefore = await git.getStatus(repo);
    expect(statusBefore.files.some((f) => f.path === " note.txt")).toBe(true);
    expect(statusBefore.files.some((f) => f.path === "note.txt")).toBe(true);

    const spaceDiff = await git.getDiff(repo, " note.txt", false);
    expect(spaceDiff).toContain("leading-space-v2");
    expect(spaceDiff).not.toContain("normal-note-v2");

    await git.stageFile(repo, " note.txt");
    const stagedAfterSpace = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
      cwd: repo,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(stagedAfterSpace).toEqual([" note.txt"]);

    await git.unstageFile(repo, " note.txt");
    const stagedAfterSpaceUnstage = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
      cwd: repo,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(stagedAfterSpaceUnstage).toEqual([]);

    // 2. Bracket filename "[id].ts" diff / stage / unstage must target ONLY "[id].ts", never glob-match "d.ts"
    const bracketDiff = await git.getDiff(repo, "[id].ts", false);
    expect(bracketDiff).toContain("bracket-v2");
    expect(bracketDiff).not.toContain("plain-d-v2");

    await git.stageFile(repo, "[id].ts");
    const stagedAfterBracket = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
      cwd: repo,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(stagedAfterBracket).toEqual(["[id].ts"]);

    // Stage d.ts as well, then unstage "[id].ts" -> d.ts MUST remain staged!
    await git.stageFile(repo, "d.ts");
    await git.unstageFile(repo, "[id].ts");
    const stagedAfterBracketUnstage = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
      cwd: repo,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(stagedAfterBracketUnstage).toEqual(["d.ts"]);

    // 3. Subdirectory B1 verification (leading space, trailing space, leading dash/colon, brackets inside app/)
    const subDir = path.join(repo, "app");
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, " sub.txt"), "sub-space-1\n", "utf8");
    fs.writeFileSync(path.join(subDir, "sub.txt"), "sub-plain-1\n", "utf8");
    fs.writeFileSync(path.join(subDir, "[slug].ts"), "slug-1\n", "utf8");
    fs.writeFileSync(path.join(subDir, "s.ts"), "s-1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "subdir special files"], { cwd: repo, stdio: "ignore" });

    fs.writeFileSync(path.join(subDir, " sub.txt"), "sub-space-2\n", "utf8");
    fs.writeFileSync(path.join(subDir, "sub.txt"), "sub-plain-2\n", "utf8");
    fs.writeFileSync(path.join(subDir, "[slug].ts"), "slug-2\n", "utf8");
    fs.writeFileSync(path.join(subDir, "s.ts"), "s-2\n", "utf8");

    const subSpaceDiff = await git.getDiff(subDir, " sub.txt", false);
    expect(subSpaceDiff).toContain("sub-space-2");
    expect(subSpaceDiff).not.toContain("sub-plain-2");

    await git.stageFile(subDir, " sub.txt");
    await git.stageFile(subDir, "[slug].ts");
    expect(
      execFileSync("git", ["diff", "--cached", "--no-renames", "--name-only", "-z"], {
        cwd: repo,
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean)
        .sort(),
    ).toEqual(["app/ sub.txt", "app/[slug].ts"]);
  });

  it("preserves literal backslashes in POSIX directory names during scoped checkpoint rollback and commit review (P0-2a)", async () => {
    if (process.platform === "win32") return;

    const repo = createTempGitRepo();
    const backslashDir = path.join(repo, "pkg\\demo");
    const nestedDir = path.join(repo, "pkg", "demo");
    fs.mkdirSync(backslashDir, { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(backslashDir, "a.txt"), "bs-v1\n", "utf8");
    fs.writeFileSync(path.join(nestedDir, "keep.txt"), "nested-v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add backslash and nested dirs"], { cwd: repo, stdio: "ignore" });

    const origin = await git.getCheckpointOrigin(backslashDir);
    const beforeTree = await git.captureCheckpointTree(backslashDir);
    expect(origin?.scopePrefix).toBe("pkg\\demo/");
    expect(beforeTree).toBeTruthy();

    // Edit pkg\demo/a.txt AND create an untracked draft inside the unrelated pkg/demo directory
    fs.writeFileSync(path.join(backslashDir, "a.txt"), "bs-v2\n", "utf8");
    fs.writeFileSync(path.join(nestedDir, "draft.txt"), "preserve-nested-draft\n", "utf8");

    const afterTree = await git.captureCheckpointTree(backslashDir);
    expect(afterTree).toBeTruthy();
    expect(afterTree).not.toBe(beforeTree);

    const stats = await git.computeCheckpointStats(backslashDir, beforeTree!, afterTree!);
    expect(stats.changedFiles).toBe(1);
    expect(stats.changedPaths).toEqual(["pkg\\demo/a.txt (+1/-1)"]);

    const rollback = await git.rollbackToTree(backslashDir, beforeTree!, {
      origin: origin!,
      expectedCurrentTree: afterTree!,
    });
    expect(rollback.ok, rollback.error).toBe(true);
    expect(fs.readFileSync(path.join(backslashDir, "a.txt"), "utf8")).toBe("bs-v1\n");
    expect(fs.readFileSync(path.join(nestedDir, "draft.txt"), "utf8")).toBe("preserve-nested-draft\n");

    // Stage inside pkg\demo and pkg/demo -> pkg/demo/draft.txt MUST be flagged as outsideStagedPaths!
    fs.writeFileSync(path.join(backslashDir, "a.txt"), "bs-v3\n", "utf8");
    execFileSync("git", ["add", "--", "pkg/demo/draft.txt"], { cwd: repo, stdio: "ignore" });
    const statusBs = await git.stageFile(backslashDir, "a.txt");
    expect(statusBs.commitReview?.scopePrefix).toBe("pkg\\demo/");
    expect(statusBs.commitReview?.stagedPaths).toEqual(["pkg\\demo/a.txt"]);
    expect(statusBs.commitReview?.outsideStagedPaths).toEqual(["pkg/demo/draft.txt"]);
    expect((await git.commit(backslashDir, "must block", statusBs.commitReview)).ok).toBe(false);
  });

  it("refuses rollback and preserves a later manual edit on a draft newly added to .gitignore (P0-2b)", async () => {
    const repo = createTempGitRepo();
    const appDir = path.join(repo, "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, "tracked.txt"), "base\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init app"], { cwd: repo, stdio: "ignore" });

    // Pre-existing untracked draft exists before turn starts (captured in beforeTree)
    const draftPath = path.join(appDir, "draft.txt");
    fs.writeFileSync(draftPath, "draft-v1\n", "utf8");
    const origin = await git.getCheckpointOrigin(appDir);
    const beforeTree = await git.captureCheckpointTree(appDir);
    expect(origin).toBeTruthy();
    expect(beforeTree).toBeTruthy();

    // Turn adds draft.txt to .gitignore so afterTree no longer contains draft.txt
    fs.writeFileSync(path.join(appDir, ".gitignore"), "draft.txt\n", "utf8");
    const afterTree = await git.captureCheckpointTree(appDir);
    expect(afterTree).toBeTruthy();
    expect(afterTree).not.toBe(beforeTree);

    // User manually edits the now-ignored draft AFTER the turn finished
    fs.writeFileSync(draftPath, "draft-v2-newer-manual-edit\n", "utf8");

    // Rollback MUST refuse and preserve the newer manual edit!
    const ignoredRollback = await git.rollbackToTree(appDir, beforeTree!, {
      origin: origin!,
      expectedCurrentTree: afterTree!,
    });
    expect(ignoredRollback.ok).toBe(false);
    expect(ignoredRollback.error).toContain("draft.txt");
    expect(fs.readFileSync(draftPath, "utf8")).toBe("draft-v2-newer-manual-edit\n");

    // Control without .gitignore: manual edit ALSO blocks rollback via expectedCurrentTree
    const ctrlRepo = createTempGitRepo();
    const ctrlDraft = path.join(ctrlRepo, "draft.txt");
    fs.writeFileSync(ctrlDraft, "ctrl-v1\n", "utf8");
    const ctrlOrigin = await git.getCheckpointOrigin(ctrlRepo);
    const ctrlBefore = await git.captureCheckpointTree(ctrlRepo);
    fs.writeFileSync(ctrlDraft, "ctrl-v2\n", "utf8");
    const ctrlAfter = await git.captureCheckpointTree(ctrlRepo);
    fs.writeFileSync(ctrlDraft, "ctrl-v3-manual\n", "utf8");
    expect(
      (
        await git.rollbackToTree(ctrlRepo, ctrlBefore!, {
          origin: ctrlOrigin!,
          expectedCurrentTree: ctrlAfter!,
        })
      ).ok,
    ).toBe(false);
    expect(fs.readFileSync(ctrlDraft, "utf8")).toBe("ctrl-v3-manual\n");
  });

  it("blocks outside gitlink updates even under diff.ignoreSubmodules=all and rejects stale branch/detached tokens at identical HEAD SHA (P0-3)", async () => {
    const repo = createTempGitRepo();
    const appDir = path.join(repo, "app");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, "test.txt"), "v1\n", "utf8");

    // Create a local sub-repo to serve as a gitlink outside app/
    const subRepo = createTempGitRepo();
    fs.writeFileSync(path.join(subRepo, "sub.txt"), "sub-1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: subRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "sub c1"], { cwd: subRepo, stdio: "ignore" });
    const subSha1 = execFileSync("git", ["rev-parse", "HEAD"], { cwd: subRepo, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(subRepo, "sub.txt"), "sub-2\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: subRepo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "sub c2"], { cwd: subRepo, stdio: "ignore" });
    const subSha2 = execFileSync("git", ["rev-parse", "HEAD"], { cwd: subRepo, encoding: "utf8" }).trim();

    execFileSync("git", ["add", "app/test.txt"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `160000,${subSha1},other`], {
      cwd: repo,
      stdio: "ignore",
    });
    execFileSync("git", ["commit", "-m", "init with gitlink"], { cwd: repo, stdio: "ignore" });
    const baseHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

    // 1. Enable diff.ignoreSubmodules=all, stage both app/test.txt and outside gitlink `other`
    execFileSync("git", ["config", "diff.ignoreSubmodules", "all"], { cwd: repo, stdio: "ignore" });
    fs.writeFileSync(path.join(appDir, "test.txt"), "v2\n", "utf8");
    execFileSync("git", ["add", "app/test.txt"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["update-index", "--cacheinfo", `160000,${subSha2},other`], {
      cwd: repo,
      stdio: "ignore",
    });

    const gitlinkStatus = await git.getStatus(appDir);
    expect(gitlinkStatus.commitReview?.stagedPaths).toEqual(["app/test.txt"]);
    expect(gitlinkStatus.commitReview?.outsideStagedPaths).toEqual(["other"]);
    const blockedGitlink = await git.commit(appDir, "must block gitlink", gitlinkStatus.commitReview);
    expect(blockedGitlink.ok).toBe(false);
    expect(blockedGitlink.error).toContain("other");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(baseHead);

    // Revert outside gitlink update so only app/test.txt remains staged
    execFileSync("git", ["update-index", "--cacheinfo", `160000,${subSha1},other`], {
      cwd: repo,
      stdio: "ignore",
    });

    // 2. Branch switch at IDENTICAL commit SHA MUST reject old commitReview token
    const reviewedOnMain = await git.getStatus(appDir);
    expect(reviewedOnMain.commitReview?.branch).toBe("refs/heads/main");
    expect(reviewedOnMain.commitReview?.outsideStagedPaths).toEqual([]);

    execFileSync("git", ["switch", "-qc", "same-sha-branch"], { cwd: repo, stdio: "ignore" });
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(baseHead);
    const blockedBranch = await git.commit(appDir, "wrong branch", reviewedOnMain.commitReview);
    expect(blockedBranch.ok).toBe(false);
    expect(blockedBranch.error).toContain("分支");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(baseHead);

    // 3. Detaching HEAD at IDENTICAL commit SHA MUST also reject old branch token, then fresh token succeeds
    execFileSync("git", ["checkout", "--detach", "-q", "HEAD"], { cwd: repo, stdio: "ignore" });
    const blockedDetached = await git.commit(appDir, "detached stale", reviewedOnMain.commitReview);
    expect(blockedDetached.ok).toBe(false);
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(baseHead);

    const freshDetached = await git.getStatus(appDir);
    expect(freshDetached.commitReview?.branch).toBeNull();
    const okCommit = await git.commit(appDir, "clean detached commit", freshDetached.commitReview);
    expect(okCommit.ok, okCommit.error).toBe(true);
    const committedFiles = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(committedFiles).toEqual(["app/test.txt"]);
  });
});
