import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  CheckpointOrigin,
  GitCommitResult,
  GitFileChange,
  GitStatusSnapshot,
  WorktreeSafetySummary,
} from "../../shared/types";

const execFileAsync = promisify(execFile);
const GIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/i;
const MAX_TRACKED_DIFF_CHARS = 200_000;

function isValidGitSha(sha: string): boolean {
  return typeof sha === "string" && GIT_SHA_PATTERN.test(sha);
}

function isPathStrictlyInside(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  if (normTarget === normRoot) return false;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

function resolveWorkspaceGitPath(cwd: string, filePath: string): string | null {
  if (typeof filePath !== "string") return null;
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes("\0") || path.isAbsolute(trimmed)) return null;
  const resolvedRoot = path.resolve(cwd);
  const resolvedTarget = path.resolve(resolvedRoot, trimmed);
  if (!isPathStrictlyInside(resolvedTarget, resolvedRoot)) return null;
  const rel = path.relative(resolvedRoot, resolvedTarget).split(path.sep).join("/");
  return rel || null;
}

function isMaxBufferError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /maxBuffer/i.test(message);
}

export function sameCheckpointOrigin(a: CheckpointOrigin, b: CheckpointOrigin): boolean {
  return a.worktreeRoot === b.worktreeRoot &&
    a.gitDir === b.gitDir &&
    a.branch === b.branch &&
    a.headSha === b.headSha;
}

async function runGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 12 * 1024 * 1024,
    timeout: 25_000,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      ...(extraEnv ?? {}),
    },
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

function parsePorcelainStatusZ(
  output: string,
  repoPrefix = "",
): {
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
} {
  const records = output.split("\0");
  let branch = "HEAD";
  let ahead = 0;
  let behind = 0;
  const files: GitFileChange[] = [];
  const normalizedPrefix = repoPrefix
    ? repoPrefix.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/?$/, "/")
    : "";

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!record) continue;
    if (record.startsWith("##")) {
      const parsed = parseBranchHeader(record);
      branch = parsed.branch;
      ahead = parsed.ahead;
      behind = parsed.behind;
      continue;
    }
    if (record.length < 4) continue;
    const indexStatus = record[0] ?? " ";
    const worktreeStatus = record[1] ?? " ";
    let filePath = record.slice(3);
    // In `--porcelain=v1 -z`, renamed/copied entries emit `XY newpath\0oldpath\0`
    if (
      indexStatus === "R" ||
      indexStatus === "C" ||
      worktreeStatus === "R" ||
      worktreeStatus === "C"
    ) {
      i += 1;
    }
    if (normalizedPrefix) {
      if (!filePath.startsWith(normalizedPrefix)) continue;
      filePath = filePath.slice(normalizedPrefix.length);
      if (!filePath) continue;
    }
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

async function resolveSafeManagedWorktreeRemovalTarget(
  resolvedWorktree: string,
  worktreeBaseDir: string,
): Promise<string | null> {
  try {
    const baseLstat = await fs.lstat(worktreeBaseDir);
    if (baseLstat.isSymbolicLink() || !baseLstat.isDirectory()) {
      return null;
    }
    const realBase = await fs.realpath(worktreeBaseDir);
    const targetLstat = await fs.lstat(resolvedWorktree);
    if (targetLstat.isSymbolicLink() || !targetLstat.isDirectory()) {
      return null;
    }
    const realParent = await fs.realpath(path.dirname(resolvedWorktree));
    if (realParent !== realBase && !isPathStrictlyInside(realParent, realBase)) {
      return null;
    }
    const realTarget = await fs.realpath(resolvedWorktree);
    if (!isPathStrictlyInside(realTarget, realBase)) {
      return null;
    }
    if (
      path.dirname(realTarget) !== realParent ||
      path.basename(realTarget) !== path.basename(resolvedWorktree)
    ) {
      return null;
    }
    return realTarget;
  } catch {
    return null;
  }
}

export class GitService {
  private readonly worktreeBaseDir: string;

  constructor(worktreeBaseDir?: string) {
    this.worktreeBaseDir = worktreeBaseDir
      ? path.resolve(worktreeBaseDir)
      : path.join(os.homedir(), ".orchestrator", "worktrees");
  }

  private async isValidBranchName(cwd: string, branch: string): Promise<boolean> {
    if (
      typeof branch !== "string" ||
      !branch.trim() ||
      branch.startsWith("-") ||
      /[\0\r\n]/.test(branch)
    ) {
      return false;
    }
    try {
      await runGit(cwd, ["check-ref-format", "--branch", branch]);
      return true;
    } catch {
      return false;
    }
  }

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
      const [statusRes, headSummary, repoPrefix] = await Promise.all([
        runGit(cwd, [
          "-c",
          "core.quotepath=false",
          "status",
          "--porcelain=v1",
          "-b",
          "-z",
          "--untracked-files=all",
          "--",
          ".",
        ]),
        runGit(cwd, ["log", "-1", "--oneline"])
          .then((log) => log.stdout.trim())
          .catch(() => "尚无提交记录"),
        runGit(cwd, ["rev-parse", "--show-prefix"])
          .then((res) => res.stdout.trim())
          .catch(() => ""),
      ]);
      const parsed = parsePorcelainStatusZ(statusRes.stdout, repoPrefix);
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
      const args = ["-c", "core.quotepath=false", "diff"];
      if (staged) args.push("--cached");
      let safeRelPath: string | undefined;
      if (filePath !== undefined && filePath !== "") {
        const resolved = resolveWorkspaceGitPath(cwd, filePath);
        if (!resolved) {
          return "安全限制：文件路径无效或超出当前工作区范围。";
        }
        safeRelPath = resolved;
        args.push("--", safeRelPath);
      } else {
        args.push("--", ".");
      }
      const { stdout } = await runGit(cwd, args);
      if (stdout.trim().length > 0) {
        if (stdout.length > MAX_TRACKED_DIFF_CHARS) {
          return `${stdout.slice(0, MAX_TRACKED_DIFF_CHARS)}\n\n... [Diff 输出过大，已截断至前 ${MAX_TRACKED_DIFF_CHARS.toLocaleString()} 字符]`;
        }
        return stdout;
      }

      if (safeRelPath && !staged) {
        const isTracked = await runGit(cwd, ["ls-files", "--error-unmatch", "--", safeRelPath])
          .then(() => true)
          .catch(() => false);
        if (!isTracked) {
          const resolvedRoot = path.resolve(cwd);
          const absolute = path.resolve(resolvedRoot, safeRelPath);
          if (isPathStrictlyInside(absolute, resolvedRoot)) {
            const [realRoot, realTarget] = await Promise.all([
              fs.realpath(resolvedRoot).catch(() => null),
              fs.realpath(absolute).catch(() => null),
            ]);
            if (realRoot && realTarget && isPathStrictlyInside(realTarget, realRoot)) {
              const stat = await fs.stat(realTarget).catch(() => null);
              if (stat?.isFile()) {
                const MAX_UNTRACKED_DIFF_BYTES = 256 * 1024;
                if (stat.size > MAX_UNTRACKED_DIFF_BYTES) {
                  let isBinary = false;
                  let fh: fs.FileHandle | null = null;
                  try {
                    fh = await fs.open(realTarget, "r");
                    const sampleBuf = Buffer.alloc(Math.min(stat.size, 8192));
                    const { bytesRead } = await fh.read(sampleBuf, 0, sampleBuf.length, 0);
                    for (let i = 0; i < bytesRead; i += 1) {
                      if (sampleBuf[i] === 0) {
                        isBinary = true;
                        break;
                      }
                    }
                  } finally {
                    await fh?.close().catch(() => undefined);
                  }
                  if (isBinary) {
                    return `Binary files /dev/null and b/${safeRelPath} differ`;
                  }
                  const sizeKb = Math.ceil(stat.size / 1024);
                  return [
                    `--- /dev/null`,
                    `+++ b/${safeRelPath}`,
                    `@@ -0,0 +1,1 @@`,
                    `+[未跟踪文件体积 ${sizeKb} KB，超过 256 KB 预览上限，已截断省略全文 Diff]`,
                  ].join("\n");
                }
                const rawBuf = await fs.readFile(realTarget);
                const sampleLen = Math.min(rawBuf.length, 8192);
                let isBinary = false;
                for (let i = 0; i < sampleLen; i += 1) {
                  if (rawBuf[i] === 0) {
                    isBinary = true;
                    break;
                  }
                }
                if (isBinary) {
                  return `Binary files /dev/null and b/${safeRelPath} differ`;
                }
                const content = rawBuf.toString("utf8");
                const previewLines = content.split(/\r?\n/).slice(0, 200);
                return [
                  `--- /dev/null`,
                  `+++ b/${safeRelPath}`,
                  `@@ -0,0 +1,${previewLines.length} @@`,
                  ...previewLines.map((line) => `+${line}`),
                ].join("\n");
              }
            }
          }
        }
      }

      return "";
    } catch (error) {
      if (isMaxBufferError(error)) {
        return "[Diff 输出超过单次预览缓冲区上限，请按单个文件查看差异或使用外部 Git 客户端查看。]";
      }
      return `无法获取 Diff: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async stageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot> {
    if (typeof filePath !== "string" || !filePath.trim()) {
      return this.getStatus(cwd);
    }
    const safeRelPath = resolveWorkspaceGitPath(cwd, filePath);
    if (!safeRelPath) {
      throw new Error("安全限制：文件路径无效或超出当前工作区范围。");
    }
    await runGit(cwd, ["add", "--", safeRelPath]);
    return this.getStatus(cwd);
  }

  async unstageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot> {
    if (typeof filePath !== "string" || !filePath.trim()) {
      return this.getStatus(cwd);
    }
    const safeRelPath = resolveWorkspaceGitPath(cwd, filePath);
    if (!safeRelPath) {
      throw new Error("安全限制：文件路径无效或超出当前工作区范围。");
    }
    try {
      await runGit(cwd, ["reset", "HEAD", "--", safeRelPath]);
    } catch (resetError) {
      // Only fall back to `git rm --cached` when HEAD is genuinely unborn (no commits yet).
      // On a repository with commits, transient errors like `.git/index.lock` must NEVER
      // stage a tracked file deletion (`D`).
      const hasHead = await runGit(cwd, ["rev-parse", "--verify", "-q", "HEAD"])
        .then(() => true)
        .catch(() => false);
      if (!hasHead) {
        await runGit(cwd, ["rm", "--cached", "--ignore-unmatch", "--", safeRelPath]);
      } else {
        throw resetError;
      }
    }
    return this.getStatus(cwd);
  }

  async stageAll(cwd: string): Promise<GitStatusSnapshot> {
    await runGit(cwd, ["add", "-A", "--", "."]);
    return this.getStatus(cwd);
  }

  async commit(cwd: string, message: string): Promise<GitCommitResult> {
    const trimmed = typeof message === "string" ? message.trim() : "";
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
      const realStat = await fs.stat(realIndex).catch(() => null);
      if (realStat) {
        await fs.copyFile(realIndex, tempIndex).catch(() => undefined);
        // Preserve the original index mtime so Git's racy-git check still catches same-second,
        // same-size in-place edits instead of trusting a freshly-timestamped copy of the index.
        await fs.utimes(tempIndex, realStat.atime, realStat.mtime).catch(() => undefined);
      }

      const env = { GIT_INDEX_FILE: tempIndex };
      await runGit(cwd, ["add", "-A"], env);
      const { stdout } = await runGit(cwd, ["write-tree"], env);
      const treeSha = stdout.trim();
      return isValidGitSha(treeSha) ? treeSha : null;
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
    if (!isValidGitSha(beforeTree) || !isValidGitSha(afterTree) || beforeTree === afterTree) {
      return { changedFiles: 0, insertions: 0, deletions: 0, changedPaths: [] };
    }
    try {
      const { stdout } = await runGit(cwd, [
        "-c",
        "core.quotepath=false",
        "diff",
        "--numstat",
        beforeTree,
        afterTree,
        "--",
      ]);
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
    if (!isValidGitSha(beforeTree)) {
      return "无法读取检查点 Diff: 无效的检查点 Tree SHA。";
    }
    if (afterTree !== undefined && !isValidGitSha(afterTree)) {
      return "无法读取检查点 Diff: 无效的目标 Tree SHA。";
    }
    try {
      const targetAfter = afterTree ?? (await this.captureCheckpointTree(cwd));
      if (!targetAfter || targetAfter === beforeTree) return "";
      const { stdout } = await runGit(cwd, [
        "-c",
        "core.quotepath=false",
        "diff",
        beforeTree,
        targetAfter,
        "--",
      ]);
      return stdout.length > 200_000
        ? `${stdout.slice(0, 200_000)}\n\n... (Diff 过长已截断)`
        : stdout;
    } catch (error) {
      return `无法读取检查点 Diff: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private async gitLocation(
    cwd: string,
    kind: "--show-toplevel" | "--absolute-git-dir" | "--git-common-dir",
  ): Promise<string> {
    const { stdout } = await runGit(cwd, ["rev-parse", kind]);
    return fs.realpath(path.resolve(cwd, stdout.replace(/\r?\n$/, "")));
  }

  async getCheckpointOrigin(cwd: string): Promise<CheckpointOrigin | undefined> {
    try {
      const [worktreeRoot, gitDir, head] = await Promise.all([
        this.gitLocation(cwd, "--show-toplevel"),
        this.gitLocation(cwd, "--absolute-git-dir"),
        this.getHeadRef(cwd),
      ]);
      if (!head.headSha || !isValidGitSha(head.headSha)) return undefined;
      return { worktreeRoot, gitDir, branch: head.branch, headSha: head.headSha };
    } catch {
      return undefined;
    }
  }

  async rollbackToTree(
    cwd: string,
    targetTree: string,
    guard?: { origin: CheckpointOrigin; expectedCurrentTree: string },
  ): Promise<{ ok: boolean; error?: string }> {
    if (!isValidGitSha(targetTree)) {
      return { ok: false, error: "无效的检查点 Tree SHA，已拒绝回滚。" };
    }
    const tempIndex = path.join(os.tmpdir(), `orchestrator-restore-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: tempIndex };
    try {
      const repoRoot = await this.gitLocation(cwd, "--show-toplevel");
      const type = await runGit(repoRoot, ["cat-file", "-t", targetTree]).catch(() => null);
      if (type?.stdout.trim() !== "tree") {
        return { ok: false, error: "目标检查点快照无效或已被 Git 回收，无法回滚。" };
      }
      const currentTree = await this.captureCheckpointTree(repoRoot);
      if (!currentTree || (guard && currentTree !== guard.expectedCurrentTree)) {
        return {
          ok: false,
          error: "当前文件与检查点记录不一致，可能还有新的或未纳入本轮的改动。未回滚，请先查看 Diff。",
        };
      }
      if (guard) {
        const origin = await this.getCheckpointOrigin(repoRoot);
        if (!origin || !sameCheckpointOrigin(origin, guard.origin)) {
          return { ok: false, error: "当前工作树、分支或 HEAD 与检查点来源不同，已拒绝回滚。" };
        }
      }
      if (currentTree === targetTree) return { ok: true };

      // A scratch index tracks the current snapshot, including files added by the turn.
      // Unlike reset, restore with this index does not clear the user's actual staging area.
      await runGit(repoRoot, ["read-tree", currentTree], env);
      await runGit(repoRoot, ["restore", `--source=${targetTree}`, "--worktree", "--", "."], env);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await fs.rm(tempIndex, { force: true }).catch(() => undefined);
    }
  }

  async listWorkspaceFiles(cwd: string): Promise<string[]> {
    try {
      if (await this.isGitRepo(cwd)) {
        const { stdout } = await runGit(cwd, [
          "-c",
          "core.quotepath=false",
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
        ]);
        const files = stdout.split("\0").filter(Boolean);
        return Array.from(new Set(files)).slice(0, 2000);
      }
    } catch {
      // fall through to filesystem walk
    }
    return walkWorkspaceFallback(cwd);
  }

  async getHeadRef(cwd: string): Promise<{ branch: string | null; headSha: string | null }> {
    let branch: string | null = null;
    let headSha: string | null = null;
    try {
      const { stdout } = await runGit(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
      const trimmed = stdout.trim();
      if (trimmed) branch = trimmed;
    } catch {
      branch = null;
    }
    try {
      const { stdout } = await runGit(cwd, ["rev-parse", "--verify", "HEAD"]);
      const trimmed = stdout.trim();
      if (trimmed) headSha = trimmed;
    } catch {
      headSha = null;
    }
    return { branch, headSha };
  }

  async canCreateWorktree(repoCwd: string): Promise<{ ok: boolean; error?: string }> {
    if (!(await this.isGitRepo(repoCwd))) {
      return { ok: false, error: "当前目录不是 Git 仓库，无法创建 Worktree 隔离分支。" };
    }
    try {
      await runGit(repoCwd, ["rev-parse", "--verify", "HEAD"]);
      return { ok: true };
    } catch {
      return { ok: false, error: "当前仓库尚无任何提交记录，请先完成首次提交后再创建 Worktree。" };
    }
  }

  async getDirtyWorkingTreeSummary(
    repoCwd: string,
  ): Promise<{ dirty: boolean; count: number; samples: string[]; error?: string }> {
    try {
      const { stdout } = await runGit(repoCwd, [
        "-c",
        "core.quotepath=false",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
      ]);
      const parsed = parsePorcelainStatusZ(stdout);
      return {
        dirty: parsed.files.length > 0,
        count: parsed.files.length,
        samples: parsed.files.slice(0, 3).map((item) => item.path),
      };
    } catch (error) {
      return {
        dirty: true,
        count: 0,
        samples: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async createWorktree(
    repoCwd: string,
    branchHint?: string,
    options?: { startPoint?: string },
  ): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
    const check = await this.canCreateWorktree(repoCwd);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
    const startPoint = options?.startPoint?.trim();
    if (startPoint && !isValidGitSha(startPoint)) {
      return { ok: false, error: `无效的基准提交 SHA：${startPoint}` };
    }
    try {
      const rawSlug =
        (branchHint ?? "task")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-_]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 28) || "task";
      const suffix = randomUUID().slice(0, 8);
      const branch = `orch/${rawSlug}-${suffix}`;
      const repoName =
        path
          .basename(path.resolve(repoCwd))
          .replace(/[^a-zA-Z0-9._-]+/g, "_")
          .replace(/^[._-]+/, "") || "repo";
      await fs.mkdir(this.worktreeBaseDir, { recursive: true });
      const worktreePath = path.join(this.worktreeBaseDir, `${repoName}-${rawSlug}-${suffix}`);

      const addArgs = ["worktree", "add", "-b", branch, "--", worktreePath];
      if (startPoint) {
        addArgs.push(startPoint);
      }
      await runGit(repoCwd, addArgs);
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
    options?: { expectedBaseBranch?: string; expectedBaseHead?: string },
  ): Promise<{ ok: boolean; summary?: string; error?: string }> {
    if (!(await this.isValidBranchName(repoCwd, branch))) {
      return { ok: false, error: `无效的 Worktree 分支名称：${branch}` };
    }
    const readBaseError = async (): Promise<string | undefined> => {
      if (!options?.expectedBaseBranch && !options?.expectedBaseHead) return;
      const current = await this.getHeadRef(repoCwd);
      if (options.expectedBaseBranch) {
        if (current.branch !== options.expectedBaseBranch) {
          return `目标工作区当前分支已切换为「${current.branch ?? "分离 HEAD"}」，与生成方案时的原目标分支「${options.expectedBaseBranch}」不一致，已拦截合入。请先切回「${options.expectedBaseBranch}」后再采纳。`;
        }
      } else if (current.branch !== null || current.headSha !== options.expectedBaseHead) {
        const currentDesc = current.branch ?? current.headSha?.slice(0, 8) ?? "未知";
        return `目标工作区当前 HEAD（${currentDesc}）与生成方案时的原提交（${options.expectedBaseHead?.slice(0, 8)}）不一致，已拦截合入。`;
      }
    };

    const initialBaseError = await readBaseError();
    if (initialBaseError) return { ok: false, error: initialBaseError };
    const hasMergeInProgress = () =>
      runGit(repoCwd, ["rev-parse", "--verify", "-q", "MERGE_HEAD"])
        .then(() => true)
        .catch(() => false);
    if (await hasMergeInProgress()) {
      return { ok: false, error: "主工作区已有未完成的 Git 合并，请先处理后再合并 Worktree 分支。" };
    }

    const readSourceCommit = async (): Promise<string> => {
      const { stdout } = await runGit(repoCwd, [
        "rev-parse", "--verify", `refs/heads/${branch}^{commit}`,
      ]);
      const headSha = stdout.trim();
      if (!isValidGitSha(headSha)) throw new Error("无法锁定候选分支提交。");
      if (!worktreePath) return headSha;

      const [expectedRoot, sourceRoot, sourceCommon, targetCommon, sourceGitDir, targetGitDir, source] =
        await Promise.all([
          fs.realpath(worktreePath),
          this.gitLocation(worktreePath, "--show-toplevel"),
          this.gitLocation(worktreePath, "--git-common-dir"),
          this.gitLocation(repoCwd, "--git-common-dir"),
          this.gitLocation(worktreePath, "--absolute-git-dir"),
          this.gitLocation(repoCwd, "--absolute-git-dir"),
          this.getHeadRef(worktreePath),
        ]);
      if (
        sourceRoot !== expectedRoot ||
        sourceCommon !== targetCommon ||
        sourceGitDir === targetGitDir ||
        source.branch !== branch ||
        source.headSha !== headSha
      ) {
        throw new Error(`候选工作树未检出原分支「${branch}」，或已不属于原仓库。已停止采纳，请先确认工作树与分支。`);
      }
      return headSha;
    };

    let sourceCommit: string;
    try {
      sourceCommit = await readSourceCommit();
      if (worktreePath) {
        const status = await runGit(worktreePath, ["status", "--porcelain"]);
        if (status.stdout.trim().length > 0) {
          if (await readSourceCommit() !== sourceCommit) {
            return { ok: false, error: "候选分支提交在采纳前发生变化，请重新检查 Diff 后再试。" };
          }
          await runGit(worktreePath, ["add", "-A"]);
          await runGit(worktreePath, [
            "commit",
            "-m",
            `chore(worktree): checkpoint changes on ${branch}`,
          ]);
          sourceCommit = await readSourceCommit();
        }
      }
    } catch (error) {
      return {
        ok: false,
        error: `无法准备候选分支：${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const finalBaseError = await readBaseError();
    if (finalBaseError) return { ok: false, error: finalBaseError };
    if (await hasMergeInProgress()) {
      return { ok: false, error: "主工作区已有未完成的 Git 合并，未采纳候选方案。" };
    }

    try {
      // Merge a verified immutable commit rather than resolving a possibly moving branch again.
      const { stdout } = await runGit(repoCwd, [
        "merge",
        "--no-ff",
        "-m",
        `Merge worktree ${branch}`,
        sourceCommit,
      ]);
      await runGit(repoCwd, ["merge-base", "--is-ancestor", sourceCommit, "HEAD"]);
      return {
        ok: true,
        summary: stdout.trim().split(/\r?\n/)[0] || `已合并分支 ${branch}`,
      };
    } catch (error) {
      if (await hasMergeInProgress()) {
        await runGit(repoCwd, ["merge", "--abort"]).catch(() => undefined);
        return {
          ok: false,
          error: `合并冲突，已自动中止保护主工作区：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      return {
        ok: false,
        error: `合并 Worktree 分支失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async inspectWorktreeSafety(
    repoCwd: string,
    worktreePath: string,
    branch?: string,
    options?: { baseBranch?: string; baseHead?: string },
  ): Promise<WorktreeSafetySummary> {
    const resolvedWorktree = path.resolve(worktreePath);
    const exists = await fs.access(resolvedWorktree).then(
      () => true,
      () => false,
    );

    let uncommittedCount = 0;
    let untrackedCount = 0;
    let statusFailed = false;
    const samplePaths: string[] = [];

    if (exists) {
      try {
        const { stdout } = await runGit(resolvedWorktree, [
          "-c",
          "core.quotepath=false",
          "status",
          "--porcelain=v1",
          "-z",
          "--untracked-files=all",
        ]);
        const parsed = parsePorcelainStatusZ(stdout);
        for (const file of parsed.files) {
          if (file.untracked) {
            untrackedCount += 1;
          } else {
            uncommittedCount += 1;
          }
          if (samplePaths.length < 5) {
            samplePaths.push(file.path);
          }
        }
      } catch {
        // Fail-closed: if the directory still exists on disk and git status failed, treat as unsafe
        statusFailed = true;
      }
    }

    let unmergedCommitCount = 0;
    const unmergedCommitSubjects: string[] = [];
    if (branch && !branch.startsWith("-") && !/[\0\r\n]/.test(branch)) {
      const branchRef = `refs/heads/${branch}`;
      const branchExists = await runGit(repoCwd, ["show-ref", "--verify", "--quiet", branchRef])
        .then(() => true)
        .catch(() => false);
      if (branchExists) {
        let baseRef: string | null = null;
        if (options?.baseBranch && !options.baseBranch.startsWith("-")) {
          const candidateRef = `refs/heads/${options.baseBranch}`;
          const baseExists = await runGit(repoCwd, ["show-ref", "--verify", "--quiet", candidateRef])
            .then(() => true)
            .catch(() => false);
          if (baseExists) baseRef = candidateRef;
        }
        if (!baseRef && options?.baseHead && isValidGitSha(options.baseHead)) {
          // On detached HEAD, adopting/merging a worktree advances HEAD past the pre-merge baseHead.
          // If current HEAD descends from baseHead, check against HEAD so freshly merged commits
          // are not misreported as unmerged.
          const headDescendsFromBase = await runGit(repoCwd, [
            "merge-base",
            "--is-ancestor",
            options.baseHead,
            "HEAD",
          ])
            .then(() => true)
            .catch(() => false);
          baseRef = headDescendsFromBase ? "HEAD" : options.baseHead;
        }
        if (!baseRef) {
          baseRef = "HEAD";
        }
        try {
          const { stdout } = await runGit(repoCwd, [
            "log",
            "--format=%s",
            `${baseRef}..${branchRef}`,
          ]);
          const subjects = stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          unmergedCommitCount = subjects.length;
          unmergedCommitSubjects.push(...subjects.slice(0, 5));
        } catch {
          // If comparison base cannot be resolved, check if the branch is not an ancestor of HEAD
          const mergedIntoHead = await runGit(repoCwd, [
            "merge-base",
            "--is-ancestor",
            branchRef,
            "HEAD",
          ])
            .then(() => true)
            .catch(() => false);
          if (!mergedIntoHead) {
            unmergedCommitCount = 1;
            unmergedCommitSubjects.push("(存在未确认合入的分支提交)");
          }
        }
      }
    }

    const hasPotentialDataLoss =
      statusFailed || uncommittedCount > 0 || untrackedCount > 0 || unmergedCommitCount > 0;
    const parts: string[] = [];
    if (uncommittedCount > 0) parts.push(`${uncommittedCount} 处未提交改动`);
    if (untrackedCount > 0) parts.push(`${untrackedCount} 个未跟踪文件`);
    if (unmergedCommitCount > 0) parts.push(`${unmergedCommitCount} 个未合入提交`);
    if (statusFailed) parts.push("无法读取隔离目录 Git 状态（可能存在未保存文件）");

    const sampleDesc = samplePaths.length > 0 ? `（如 ${samplePaths.slice(0, 3).join("、")}）` : "";
    const branchDesc = branch ? `「${branch}」` : "";
    const warning = hasPotentialDataLoss
      ? `Worktree ${branchDesc}包含 ${parts.join("、")}${sampleDesc}，默认已拦截清理以防永久丢失代码。请先提交/合入或导出备份，确认无需保留后再选择强制丢弃。`
      : undefined;

    return {
      worktreePath: resolvedWorktree,
      ...(branch ? { branch } : {}),
      exists,
      uncommittedCount,
      untrackedCount,
      unmergedCommitCount,
      samplePaths,
      unmergedCommitSubjects,
      hasPotentialDataLoss,
      ...(warning ? { warning } : {}),
    };
  }

  async removeWorktree(
    repoCwd: string,
    worktreePath: string,
    branch?: string,
    options?: { force?: boolean; baseBranch?: string; baseHead?: string },
  ): Promise<{
    ok: boolean;
    requiresForce?: boolean;
    safety?: WorktreeSafetySummary;
    error?: string;
  }> {
    if (typeof worktreePath !== "string" || !worktreePath.trim()) {
      return { ok: false, error: "无效的 Worktree 路径。" };
    }
    const resolvedWorktree = path.resolve(worktreePath);
    const force = Boolean(options?.force);

    // P0 safety invariant: refuse deleting any worktree that holds uncommitted edits,
    // untracked files, or unmerged commits unless the caller explicitly sets `force: true`.
    if (!force) {
      const safety = await this.inspectWorktreeSafety(repoCwd, resolvedWorktree, branch, {
        baseBranch: options?.baseBranch,
        baseHead: options?.baseHead,
      });
      if (safety.hasPotentialDataLoss) {
        return {
          ok: false,
          requiresForce: true,
          safety,
          error:
            safety.warning ??
            "该 Worktree 包含未提交改动、未跟踪文件或未合入提交，已拦截清理。请确认保留或显式选择强制丢弃。",
        };
      }
    }

    try {
      const existedBefore = await fs.access(resolvedWorktree).then(
        () => true,
        () => false,
      );

      if (existedBefore) {
        const removeArgs = force
          ? ["worktree", "remove", "--force", "--", resolvedWorktree]
          : ["worktree", "remove", "--", resolvedWorktree];
        await runGit(repoCwd, removeArgs).catch(async (removeError) => {
          if (!force) {
            throw removeError;
          }
          // Only force-delete directory directly after verifying realpath + lstat containment
          // inside the managed worktrees root (blocks symlink escapes while handling macOS /var -> /private/var).
          const safeRealTarget = await resolveSafeManagedWorktreeRemovalTarget(
            resolvedWorktree,
            this.worktreeBaseDir,
          );
          if (!safeRealTarget) {
            throw removeError;
          }
          await fs.rm(safeRealTarget, { recursive: true, force: true });
          await runGit(repoCwd, ["worktree", "prune"]).catch(() => undefined);
        });
      } else {
        await runGit(repoCwd, ["worktree", "prune"]).catch(() => undefined);
      }

      const stillExists = await fs.access(resolvedWorktree).then(
        () => true,
        () => false,
      );
      if (stillExists) {
        return {
          ok: false,
          error: `清理 Worktree 目录失败，目录仍存在于磁盘：${resolvedWorktree}`,
        };
      }

      if (branch && !branch.startsWith("-") && !/[\0\r\n]/.test(branch)) {
        const branchRef = `refs/heads/${branch}`;
        const branchExists = await runGit(repoCwd, ["show-ref", "--verify", "--quiet", branchRef])
          .then(() => true)
          .catch(() => false);
        if (branchExists) {
          const deleteFlag = force ? "-D" : "-d";
          try {
            await runGit(repoCwd, ["branch", deleteFlag, "--", branch]);
          } catch (branchError) {
            if (!force) {
              // If merged into baseBranch (checked by inspectWorktreeSafety above) while HEAD is elsewhere,
              // check ancestor against baseBranch before failing
              const mergedIntoBase =
                options?.baseBranch && !options.baseBranch.startsWith("-")
                  ? await runGit(repoCwd, [
                      "merge-base",
                      "--is-ancestor",
                      branchRef,
                      `refs/heads/${options.baseBranch}`,
                    ])
                      .then(() => true)
                      .catch(() => false)
                  : false;
              if (mergedIntoBase) {
                await runGit(repoCwd, ["branch", "-D", "--", branch]);
              } else {
                return {
                  ok: false,
                  requiresForce: true,
                  error: `Worktree 分支「${branch}」尚有未合入提交，已保留分支防止丢失：${
                    branchError instanceof Error ? branchError.message : String(branchError)
                  }`,
                };
              }
            } else {
              return {
                ok: false,
                error: `删除 Worktree 分支「${branch}」失败：${
                  branchError instanceof Error ? branchError.message : String(branchError)
                }`,
              };
            }
          }
        }
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        ...(!force ? { requiresForce: true } : {}),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
