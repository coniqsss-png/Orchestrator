import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { GitCommitResult, GitFileChange, GitStatusSnapshot } from "../../shared/types";

const execFileAsync = promisify(execFile);
const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

async function runGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 12 * 1024 * 1024,
    timeout: 25_000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...(extraEnv ?? {}) },
  });
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function parseBranchHeader(line: string): { branch: string; ahead: number; behind: number } {
  const cleaned = line.replace(/^##\s*/, "").trim();
  if (!cleaned) {
    return { branch: "HEAD", ahead: 0, behind: 0 };
  }
  const [branchPart, trackingPart] = cleaned.split("...");
  const branch = branchPart.replace(/^No commits yet on\s+/, "").trim() || "HEAD";
  let ahead = 0;
  let behind = 0;
  if (trackingPart) {
    const aheadMatch = /ahead\s+(\d+)/.exec(trackingPart);
    const behindMatch = /behind\s+(\d+)/.exec(trackingPart);
    if (aheadMatch) ahead = Number(aheadMatch[1]);
    if (behindMatch) behind = Number(behindMatch[1]);
  }
  return { branch, ahead, behind };
}

function parsePorcelainStatus(output: string): {
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
} {
  const lines = output.split(/\r?\n/).filter((line) => line.length > 0);
  let branch = "HEAD";
  let ahead = 0;
  let behind = 0;
  const files: GitFileChange[] = [];

  for (const line of lines) {
    if (line.startsWith("##")) {
      const parsed = parseBranchHeader(line);
      branch = parsed.branch;
      ahead = parsed.ahead;
      behind = parsed.behind;
      continue;
    }
    if (line.length < 4) continue;
    const indexStatus = line[0] ?? " ";
    const worktreeStatus = line[1] ?? " ";
    const rawPath = line.slice(3).trim();
    const renamed = rawPath.includes(" -> ") ? rawPath.split(" -> ").pop() ?? rawPath : rawPath;
    const filePath = renamed.replace(/^"|"$/g, "");
    const untracked = indexStatus === "?" && worktreeStatus === "?";
    files.push({
      path: filePath,
      indexStatus,
      worktreeStatus,
      staged: !untracked && indexStatus !== " ",
      unstaged: untracked || worktreeStatus !== " ",
      untracked,
    });
  }

  return { branch, ahead, behind, files };
}

async function walkWorkspaceFallback(rootDir: string, limit = 1500): Promise<string[]> {
  const ignored = new Set([
    ".git",
    "node_modules",
    "dist",
    "out",
    "build",
    ".next",
    ".nuxt",
    "coverage",
    "release",
    "vendor",
    "__pycache__",
  ]);
  const results: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    if (results.length >= limit) return;
    const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (ignored.has(entry.name) || entry.name === ".DS_Store") continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, fullPath).replace(/\\/g, "/"));
      }
    }
  }

  await walk(rootDir);
  return results.sort();
}

export class GitService {
  async isGitRepo(cwd: string): Promise<boolean> {
    try {
      const { stdout } = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
      return stdout.trim() === "true";
    } catch {
      return false;
    }
  }

  async getStatus(cwd: string): Promise<GitStatusSnapshot> {
    try {
      const { stdout } = await runGit(cwd, ["status", "--porcelain=v1", "-b", "--untracked-files=all"]);
      const parsed = parsePorcelainStatus(stdout);
      let headSummary = "";
      try {
        const log = await runGit(cwd, ["log", "-1", "--oneline"]);
        headSummary = log.stdout.trim();
      } catch {
        headSummary = "尚无提交记录";
      }
      return {
        isGitRepo: true,
        ...parsed,
        headSummary,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not a git repository/i.test(message)) {
        return {
          isGitRepo: false,
          branch: "",
          ahead: 0,
          behind: 0,
          files: [],
          headSummary: "",
        };
      }
      return {
        isGitRepo: false,
        branch: "",
        ahead: 0,
        behind: 0,
        files: [],
        headSummary: "",
        error: message,
      };
    }
  }

  async getDiff(cwd: string, filePath?: string, staged = false): Promise<string> {
    try {
      const args = ["diff"];
      if (staged) args.push("--cached");
      if (filePath) {
        args.push("--", filePath);
      }
      const { stdout } = await runGit(cwd, args);
      if (stdout.trim().length > 0) {
        return stdout;
      }

      if (filePath && !staged) {
        const absolute = path.resolve(cwd, filePath);
        if (absolute.startsWith(path.resolve(cwd))) {
          const stat = await fs.stat(absolute).catch(() => null);
          if (stat?.isFile() && stat.size <= 256 * 1024) {
            const content = await fs.readFile(absolute, "utf8");
            const previewLines = content.split(/\r?\n/).slice(0, 200);
            return [
              `--- /dev/null`,
              `+++ b/${filePath}`,
              `@@ -0,0 +1,${previewLines.length} @@`,
              ...previewLines.map((line) => `+${line}`),
            ].join("\n");
          }
        }
      }

      return "";
    } catch (error) {
      return `无法获取 Diff: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async stageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot> {
    await runGit(cwd, ["add", "--", filePath]);
    return this.getStatus(cwd);
  }

  async unstageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot> {
    await runGit(cwd, ["reset", "HEAD", "--", filePath]);
    return this.getStatus(cwd);
  }

  async stageAll(cwd: string): Promise<GitStatusSnapshot> {
    await runGit(cwd, ["add", "-A"]);
    return this.getStatus(cwd);
  }

  async commit(cwd: string, message: string): Promise<GitCommitResult> {
    const trimmed = message.trim();
    if (!trimmed) {
      return { ok: false, error: "提交信息不能为空。" };
    }
    try {
      const { stdout } = await runGit(cwd, ["commit", "-m", trimmed]);
      const hashResult = await runGit(cwd, ["rev-parse", "--short", "HEAD"]);
      return {
        ok: true,
        hash: hashResult.stdout.trim(),
        summary: stdout.trim().split(/\r?\n/)[0] ?? "已提交",
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Captures the entire working tree (tracked edits + untracked non-ignored files) as a Git tree SHA
   * using a temporary GIT_INDEX_FILE so the repository's real staging area is never mutated.
   */
  async captureCheckpointTree(cwd: string): Promise<string | null> {
    if (!(await this.isGitRepo(cwd))) return null;
    const tempIndex = path.join(os.tmpdir(), `orchestrator-idx-${randomUUID()}`);
    try {
      const { stdout: gitIndexRel } = await runGit(cwd, ["rev-parse", "--git-path", "index"]);
      const realIndex = path.resolve(cwd, gitIndexRel.trim());
      await fs.copyFile(realIndex, tempIndex).catch(() => undefined);

      const env = { GIT_INDEX_FILE: tempIndex };
      await runGit(cwd, ["add", "-A"], env);
      const { stdout } = await runGit(cwd, ["write-tree"], env);
      const treeSha = stdout.trim();
      return treeSha || null;
    } catch {
      return null;
    } finally {
      await fs.rm(tempIndex, { force: true }).catch(() => undefined);
    }
  }

  async computeCheckpointStats(
    cwd: string,
    beforeTree: string,
    afterTree: string,
  ): Promise<{ changedFiles: number; insertions: number; deletions: number; changedPaths: string[] }> {
    if (beforeTree === afterTree) {
      return { changedFiles: 0, insertions: 0, deletions: 0, changedPaths: [] };
    }
    try {
      const { stdout } = await runGit(cwd, ["diff", "--numstat", beforeTree, afterTree]);
      let changedFiles = 0;
      let insertions = 0;
      let deletions = 0;
      const changedPaths: string[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split("\t");
        if (parts.length < 3) continue;
        changedFiles += 1;
        const add = Number(parts[0]);
        const del = Number(parts[1]);
        const filePath = parts.slice(2).join("\t").trim();
        if (Number.isFinite(add)) insertions += add;
        if (Number.isFinite(del)) deletions += del;
        if (filePath && changedPaths.length < 25) {
          const stat =
            Number.isFinite(add) && Number.isFinite(del) ? ` (+${add}/-${del})` : "";
          changedPaths.push(`${filePath}${stat}`);
        }
      }
      return { changedFiles, insertions, deletions, changedPaths };
    } catch {
      return { changedFiles: 0, insertions: 0, deletions: 0, changedPaths: [] };
    }
  }

  async getCheckpointDiff(cwd: string, beforeTree: string, afterTree?: string): Promise<string> {
    try {
      const targetAfter = afterTree ?? (await this.captureCheckpointTree(cwd));
      if (!targetAfter || targetAfter === beforeTree) return "";
      const { stdout } = await runGit(cwd, ["diff", beforeTree, targetAfter]);
      return stdout.length > 200_000
        ? `${stdout.slice(0, 200_000)}\n\n... (Diff 过长已截断)`
        : stdout;
    } catch (error) {
      return `无法读取检查点 Diff: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async rollbackToTree(cwd: string, targetTree: string): Promise<{ ok: boolean; error?: string }> {
    if (!(await this.isGitRepo(cwd))) {
      return { ok: false, error: "当前目录不是 Git 仓库，无法回滚检查点。" };
    }
    try {
      const currentTree = await this.captureCheckpointTree(cwd);
      if (currentTree && currentTree !== targetTree) {
        // Delete files that were added after targetTree
        const { stdout } = await runGit(cwd, [
          "diff",
          "--name-only",
          "--diff-filter=A",
          "-z",
          targetTree,
          currentTree,
        ]);
        const addedPaths = stdout.split("\0").filter(Boolean);
        const resolvedRoot = path.resolve(cwd);
        for (const relPath of addedPaths) {
          const abs = path.resolve(cwd, relPath);
          if (abs.startsWith(resolvedRoot + path.sep)) {
            await fs.rm(abs, { force: true, recursive: true }).catch(() => undefined);
          }
        }
      }

      if (targetTree !== EMPTY_TREE_SHA) {
        await runGit(cwd, ["checkout", targetTree, "--", "."]);
      }

      // Restore index back to HEAD without modifying the restored working tree files
      try {
        await runGit(cwd, ["reset", "--mixed", "HEAD"]);
      } catch {
        // Unborn HEAD: remove index entries only
        await runGit(cwd, ["rm", "-r", "--cached", "--ignore-unmatch", "."]).catch(() => undefined);
      }

      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async listWorkspaceFiles(cwd: string): Promise<string[]> {
    try {
      if (await this.isGitRepo(cwd)) {
        const { stdout } = await runGit(cwd, [
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
        ]);
        const files = stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        return Array.from(new Set(files)).slice(0, 2000);
      }
    } catch {
      // fall through to filesystem walk
    }
    return walkWorkspaceFallback(cwd);
  }

  async createWorktree(
    repoCwd: string,
    branchHint?: string,
  ): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
    if (!(await this.isGitRepo(repoCwd))) {
      return { ok: false, error: "当前目录不是 Git 仓库，无法创建 Worktree 隔离分支。" };
    }
    try {
      // Ensure repo has at least one commit so worktree add succeeds
      try {
        await runGit(repoCwd, ["rev-parse", "--verify", "HEAD"]);
      } catch {
        return { ok: false, error: "当前仓库尚无任何提交记录，请先完成首次提交后再创建 Worktree。" };
      }

      const rawSlug = (branchHint ?? "task")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 28) || "task";
      const suffix = randomUUID().slice(0, 4);
      const branch = `orch/${rawSlug}-${suffix}`;
      const repoName = path.basename(repoCwd).replace(/[^a-zA-Z0-9._-]+/g, "_");
      const baseDir = path.join(os.homedir(), ".orchestrator", "worktrees");
      await fs.mkdir(baseDir, { recursive: true });
      const worktreePath = path.join(baseDir, `${repoName}-${rawSlug}-${suffix}`);

      await runGit(repoCwd, ["worktree", "add", "-b", branch, worktreePath]);
      return { ok: true, worktreePath, branch };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async mergeWorktree(
    repoCwd: string,
    branch: string,
    worktreePath?: string,
  ): Promise<{ ok: boolean; summary?: string; error?: string }> {
    try {
      // Auto-commit any uncommitted edits inside the isolated worktree so one-click merge works seamlessly
      if (worktreePath) {
        const status = await runGit(worktreePath, ["status", "--porcelain"]);
        if (status.stdout.trim().length > 0) {
          await runGit(worktreePath, ["add", "-A"]);
          await runGit(worktreePath, [
            "commit",
            "-m",
            `chore(worktree): checkpoint changes on ${branch}`,
          ]);
        }
      }
      const { stdout } = await runGit(repoCwd, [
        "merge",
        "--no-ff",
        branch,
        "-m",
        `Merge worktree ${branch}`,
      ]);
      return {
        ok: true,
        summary: stdout.trim().split(/\r?\n/)[0] || `已合并分支 ${branch}`,
      };
    } catch (error) {
      await runGit(repoCwd, ["merge", "--abort"]).catch(() => undefined);
      return {
        ok: false,
        error: `合并冲突，已自动中止保护主工作区：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async removeWorktree(
    repoCwd: string,
    worktreePath: string,
    branch?: string,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      await runGit(repoCwd, ["worktree", "remove", "--force", worktreePath]).catch(async () => {
        await fs.rm(worktreePath, { recursive: true, force: true });
        await runGit(repoCwd, ["worktree", "prune"]).catch(() => undefined);
      });
      if (branch) {
        await runGit(repoCwd, ["branch", "-D", branch]).catch(() => undefined);
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
