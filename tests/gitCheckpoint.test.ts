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
    const scopedGit = new GitService(repo);
    const candidate = await scopedGit.createWorktree(repo, "review-candidate");
    expect(candidate.ok).toBe(true);
    const cwd = candidate.worktreePath!;
    const branch = candidate.branch!;

    execFileSync("git", ["switch", "-qc", "candidate-notes"], { cwd });
    fs.writeFileSync(path.join(cwd, "review-note.txt"), "new content to review\n");
    const rejected = await scopedGit.mergeWorktree(repo, branch, cwd, { expectedBaseBranch: "main" });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain("候选工作树");
    expect(fs.existsSync(path.join(repo, "review-note.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(cwd, "review-note.txt"), "utf8")).toBe("new content to review\n");
    expect(execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8" })).toContain("?? review-note.txt");

    execFileSync("git", ["switch", "-q", branch], { cwd });
    const adopted = await scopedGit.mergeWorktree(repo, branch, cwd, { expectedBaseBranch: "main" });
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

      const merged = await git.mergeWorktree(repo, created.branch!, created.worktreePath!);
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
    const merged = await scopedGit.mergeWorktree(lifecycleRepo, wt.branch!, wt.worktreePath!);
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
    const mergeRes = await scopedGit.mergeWorktree(repo, wtMerged.branch!, wtMerged.worktreePath!, {
      expectedBaseHead: initialHead,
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
});
