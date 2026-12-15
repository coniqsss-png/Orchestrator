import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  CheckpointOrigin,
  GitCommitResult,
  GitCommitReviewToken,
  GitFileChange,
  GitStatusSnapshot,
  WorktreeMergeReviewBundle,
  WorktreeMergeReviewToken,
  WorktreeMergeStaleReason,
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

function stripTrailingNewline(value: string): string {
  return value.replace(/\r?\n$/, "");
}

function normalizeScopePrefix(raw: string): string {
  const stripped = stripTrailingNewline(raw);
  // Preserve literal backslashes on POSIX (e.g. macOS directory literally named `pkg\demo`).
  const slashNormalized =
    process.platform === "win32" ? stripped.replace(/\\/g, "/") : stripped;
  const cleaned = slashNormalized.replace(/^\/+/, "");
  if (!cleaned) return "";
  return cleaned.endsWith("/") ? cleaned : `${cleaned}/`;
}

function toLiteralGitPathspec(relPath: string): string {
  return `:(literal)${relPath}`;
}

function isValidCommitReviewToken(review: unknown): review is GitCommitReviewToken {
  if (!review || typeof review !== "object") return false;
  const candidate = review as Partial<GitCommitReviewToken>;
  return (
    typeof candidate.worktreeRoot === "string" &&
    candidate.worktreeRoot.length > 0 &&
    (candidate.branch === null ||
      (typeof candidate.branch === "string" && candidate.branch.length > 0)) &&
    typeof candidate.headSha === "string" &&
    (candidate.headSha === "" || isValidGitSha(candidate.headSha)) &&
    typeof candidate.baseTreeSha === "string" &&
    isValidGitSha(candidate.baseTreeSha) &&
    typeof candidate.indexTreeSha === "string" &&
    isValidGitSha(candidate.indexTreeSha) &&
    typeof candidate.scopePrefix === "string" &&
    Array.isArray(candidate.stagedPaths) &&
    Array.isArray(candidate.outsideStagedPaths)
  );
}

function resolveWorkspaceGitPath(cwd: string, filePath: string): string | null {
  if (typeof filePath !== "string") return null;
  if (
    filePath.length === 0 ||
    filePath.includes("\0") ||
    /[\r\n]/.test(filePath) ||
    path.isAbsolute(filePath)
  ) {
    return null;
  }
  const resolvedRoot = path.resolve(cwd);
  const resolvedTarget = path.resolve(resolvedRoot, filePath);
  if (!isPathStrictlyInside(resolvedTarget, resolvedRoot)) return null;
  const rel = path.relative(resolvedRoot, resolvedTarget).split(path.sep).join("/");
  return rel.length > 0 ? rel : null;
}

function isMaxBufferError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /maxBuffer/i.test(message);
}

export function sameCheckpointOrigin(a: CheckpointOrigin, b: CheckpointOrigin): boolean {
  if (typeof a.scopePrefix !== "string" || typeof b.scopePrefix !== "string") {
    return false;
  }
  return a.worktreeRoot === b.worktreeRoot &&
    a.gitDir === b.gitDir &&
    a.branch === b.branch &&
    a.headSha === b.headSha &&
    a.scopePrefix === b.scopePrefix;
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

async function runGitWithStdin(
  cwd: string,
  args: string[],
  stdinText: string,
  extraEnv?: Record<string, string>,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        ...(extraEnv ?? {}),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error("git 命令执行超时"));
    }, 25_000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr.trim() || `git exited with code ${code ?? "null"}`));
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdinText, "utf8");
  });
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
  const normalizedPrefix = normalizeScopePrefix(repoPrefix);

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
  private readonly worktreeLocks = new Map<string, Promise<void>>();

  constructor(worktreeBaseDir?: string) {
    this.worktreeBaseDir = worktreeBaseDir
      ? path.resolve(worktreeBaseDir)
      : path.join(os.homedir(), ".orchestrator", "worktrees");
  }

  /** Serializes in-app index/worktree mutations targeting the same Git worktree. */
  private async withWorktreeIndexLock<T>(cwd: string, task: () => Promise<T>): Promise<T> {
    const lockKey = await this.gitLocation(cwd, "--show-toplevel").catch(() => path.resolve(cwd));
    const prev = this.worktreeLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.catch(() => undefined).then(() => current);
    this.worktreeLocks.set(lockKey, tail);

    await prev.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.worktreeLocks.get(lockKey) === tail) {
        this.worktreeLocks.delete(lockKey);
      }
    }
  }

  private async resolveVerifiedScopedDirectory(
    cwd: string,
  ): Promise<{ repoRoot: string; realCwd: string; scopePrefix: string } | null> {
    try {
      const [repoRoot, realCwd, prefixRes] = await Promise.all([
        this.gitLocation(cwd, "--show-toplevel"),
        fs.realpath(cwd),
        runGit(cwd, ["rev-parse", "--show-prefix"]),
      ]);
      const scopePrefix = normalizeScopePrefix(prefixRes.stdout);
      if (!scopePrefix) {
        return realCwd === repoRoot ? { repoRoot, realCwd, scopePrefix: "" } : null;
      }
      const relDir = scopePrefix.slice(0, -1);
      const candidateDir = path.join(repoRoot, relDir);
      const realCandidate = await fs.realpath(candidateDir).catch(() => null);
      if (!realCandidate || realCandidate !== realCwd) {
        return null;
      }
      if (process.platform !== "win32") {
        const actualRel = path.relative(repoRoot, realCwd);
        if (actualRel !== relDir) {
          return null;
        }
      }
      return { repoRoot, realCwd, scopePrefix };
    } catch {
      return null;
    }
  }

  private async getSymbolicBranchRef(cwd: string): Promise<string | null> {
    try {
      const { stdout } = await runGit(cwd, ["symbolic-ref", "-q", "HEAD"]);
      const ref = stripTrailingNewline(stdout).trim();
      return ref || null;
    } catch {
      return null;
    }
  }

  private async getEmptyTreeSha(repoRoot: string): Promise<string> {
    const { stdout } = await runGit(repoRoot, ["hash-object", "-t", "tree", "/dev/null"]);
    return stdout.trim();
  }

  private async computeCommitReview(
    cwd: string,
  ): Promise<{ review: GitCommitReviewToken; stagedDiff: string } | undefined> {
    try {
      const verified = await this.resolveVerifiedScopedDirectory(cwd);
      if (!verified) return undefined;

      const [branch, headSha, indexTreeRes] = await Promise.all([
        this.getSymbolicBranchRef(cwd),
        runGit(cwd, ["rev-parse", "--verify", "-q", "HEAD"])
          .then((res) => res.stdout.trim())
          .catch(() => ""),
        runGit(verified.repoRoot, ["write-tree"]),
      ]);
      const indexTreeSha = indexTreeRes.stdout.trim();
      if (!isValidGitSha(indexTreeSha)) return undefined;

      const baseTreeSha = headSha
        ? (await runGit(verified.repoRoot, ["rev-parse", `${headSha}^{tree}`])).stdout.trim()
        : await this.getEmptyTreeSha(verified.repoRoot);
      if (!isValidGitSha(baseTreeSha)) return undefined;

      // Derive staged paths and staged diff from the EXACT SAME immutable (baseTreeSha, indexTreeSha)
      // pair, ignoring `diff.ignoreSubmodules=all` and rename detection so cross-scope renames and
      // outside gitlink updates are never hidden.
      const stagedNamesRes = await runGit(verified.repoRoot, [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.ignoreSubmodules=none",
        "diff",
        "--no-renames",
        "--ignore-submodules=none",
        "--name-only",
        "-z",
        baseTreeSha,
        indexTreeSha,
      ]);

      const allStaged = Array.from(new Set(stagedNamesRes.stdout.split("\0").filter(Boolean)));
      const stagedPaths: string[] = [];
      const outsideStagedPaths: string[] = [];
      for (const repoPath of allStaged) {
        if (!verified.scopePrefix || repoPath.startsWith(verified.scopePrefix)) {
          stagedPaths.push(repoPath);
        } else {
          outsideStagedPaths.push(repoPath);
        }
      }

      let stagedDiff = "";
      if (stagedPaths.length > 0) {
        const diffArgs = [
          "-c",
          "core.quotepath=false",
          "-c",
          "diff.ignoreSubmodules=none",
          "diff",
          "--no-renames",
          "--ignore-submodules=none",
          baseTreeSha,
          indexTreeSha,
          ...(verified.scopePrefix ? ["--", toLiteralGitPathspec(verified.scopePrefix)] : []),
        ];
        const diffRes = await runGit(verified.repoRoot, diffArgs);
        stagedDiff =
          diffRes.stdout.length > MAX_TRACKED_DIFF_CHARS
            ? `${diffRes.stdout.slice(0, MAX_TRACKED_DIFF_CHARS)}\n\n... [Diff 输出过大，已截断至前 ${MAX_TRACKED_DIFF_CHARS.toLocaleString()} 字符]`
            : diffRes.stdout;
      }

      return {
        review: {
          worktreeRoot: verified.repoRoot,
          branch,
          headSha,
          baseTreeSha,
          indexTreeSha,
          scopePrefix: verified.scopePrefix,
          stagedPaths,
          outsideStagedPaths,
        },
        stagedDiff,
      };
    } catch {
      return undefined;
    }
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

  private async getStatusUnlocked(cwd: string): Promise<GitStatusSnapshot> {
    try {
      const [statusRes, headSummary, repoPrefix, commitBundle] = await Promise.all([
        runGit(cwd, [
          "-c",
          "core.quotepath=false",
          "-c",
          "diff.ignoreSubmodules=none",
          "status",
          "--ignore-submodules=none",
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
          .then((res) => normalizeScopePrefix(res.stdout))
          .catch(() => ""),
        this.computeCommitReview(cwd),
      ]);
      const parsed = parsePorcelainStatusZ(statusRes.stdout, repoPrefix);
      return {
        isGitRepo: true,
        ...parsed,
        headSummary,
        ...(commitBundle
          ? {
              commitReview: commitBundle.review,
              commitStagedDiff: commitBundle.stagedDiff,
            }
          : {}),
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

  async getStatus(cwd: string): Promise<GitStatusSnapshot> {
    return this.withWorktreeIndexLock(cwd, () => this.getStatusUnlocked(cwd));
  }

  async getDiff(cwd: string, filePath?: string, staged = false): Promise<string> {
    try {
      const args = ["-c", "core.quotepath=false", "-c", "diff.ignoreSubmodules=none", "diff", "--ignore-submodules=none"];
      if (staged) args.push("--cached", "--no-renames");
      let safeRelPath: string | undefined;
      if (filePath !== undefined && filePath !== "") {
        const resolved = resolveWorkspaceGitPath(cwd, filePath);
        if (!resolved) {
          return "安全限制：文件路径无效或超出当前工作区范围。";
        }
        safeRelPath = resolved;
        args.push("--", toLiteralGitPathspec(safeRelPath));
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
        const isTracked = await runGit(cwd, [
          "ls-files",
          "--error-unmatch",
          "--",
          toLiteralGitPathspec(safeRelPath),
        ])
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
    if (typeof filePath !== "string" || filePath.length === 0) {
      return this.getStatus(cwd);
    }
    const safeRelPath = resolveWorkspaceGitPath(cwd, filePath);
    if (!safeRelPath) {
      throw new Error("安全限制：文件路径无效或超出当前工作区范围。");
    }
    return this.withWorktreeIndexLock(cwd, async () => {
      await runGit(cwd, ["add", "--", toLiteralGitPathspec(safeRelPath)]);
      return this.getStatusUnlocked(cwd);
    });
  }

  async unstageFile(cwd: string, filePath: string): Promise<GitStatusSnapshot> {
    if (typeof filePath !== "string" || filePath.length === 0) {
      return this.getStatus(cwd);
    }
    const safeRelPath = resolveWorkspaceGitPath(cwd, filePath);
    if (!safeRelPath) {
      throw new Error("安全限制：文件路径无效或超出当前工作区范围。");
    }
    const literalPath = toLiteralGitPathspec(safeRelPath);
    return this.withWorktreeIndexLock(cwd, async () => {
      try {
        await runGit(cwd, ["reset", "HEAD", "--", literalPath]);
      } catch (resetError) {
        // Only fall back to `git rm --cached` when HEAD is genuinely unborn (no commits yet).
        // On a repository with commits, transient errors like `.git/index.lock` must NEVER
        // stage a tracked file deletion (`D`).
        const hasHead = await runGit(cwd, ["rev-parse", "--verify", "-q", "HEAD"])
          .then(() => true)
          .catch(() => false);
        if (!hasHead) {
          await runGit(cwd, ["rm", "--cached", "--ignore-unmatch", "--", literalPath]);
        } else {
          throw resetError;
        }
      }
      return this.getStatusUnlocked(cwd);
    });
  }

  async stageAll(cwd: string): Promise<GitStatusSnapshot> {
    return this.withWorktreeIndexLock(cwd, async () => {
      await runGit(cwd, ["add", "-A", "--", "."]);
      return this.getStatusUnlocked(cwd);
    });
  }

  async commit(
    cwd: string,
    message: string,
    review?: GitCommitReviewToken,
  ): Promise<GitCommitResult> {
    const trimmed = typeof message === "string" ? message.trim() : "";
    if (!trimmed) {
      return { ok: false, error: "提交信息不能为空。" };
    }
    if (!isValidCommitReviewToken(review)) {
      return {
        ok: false,
        error:
          "缺少暂存审阅快照信息，为避免提交内容与审阅范围不一致已阻止提交；请刷新 Git 面板重新审阅后再提交。",
      };
    }
    return this.withWorktreeIndexLock(cwd, async () => {
      try {
        const currentBundle = await this.computeCommitReview(cwd);
        if (!currentBundle) {
          return {
            ok: false,
            error: "无法读取当前仓库的暂存区快照（可能存在未解决冲突、目录前缀异常或非 Git 仓库），已阻止提交。",
          };
        }
        const current = currentBundle.review;
        if (review.outsideStagedPaths.length > 0 || current.outsideStagedPaths.length > 0) {
          const outsideList =
            current.outsideStagedPaths.length > 0
              ? current.outsideStagedPaths
              : review.outsideStagedPaths;
          const sample = outsideList.slice(0, 5).join("、");
          const suffix =
            outsideList.length > 5
              ? ` 等共 ${outsideList.length} 项`
              : "";
          return {
            ok: false,
            error: `检测到当前目录范围外存在已暂存文件（${sample}${suffix}），直接提交会将其一并提交。请先在仓库根目录取消暂存或处理目录外文件，再刷新重新审阅提交。`,
          };
        }
        if (
          review.worktreeRoot !== current.worktreeRoot ||
          review.branch !== current.branch ||
          review.headSha !== current.headSha ||
          review.baseTreeSha !== current.baseTreeSha ||
          review.indexTreeSha !== current.indexTreeSha ||
          review.scopePrefix !== current.scopePrefix
        ) {
          return {
            ok: false,
            error:
              "暂存区、分支引用、HEAD 或目录范围在审阅后已发生变化，已阻止提交；请刷新 Git 面板重新审阅即将提交的暂存差异后再提交。",
          };
        }
        if (current.stagedPaths.length === 0) {
          return { ok: false, error: "当前目录没有已暂存的改动可提交。" };
        }

        const { stdout } = await runGit(current.worktreeRoot, ["commit", "-m", trimmed]);
        const [hashResult, committedTreeResult] = await Promise.all([
          runGit(current.worktreeRoot, ["rev-parse", "--short", "HEAD"]),
          runGit(current.worktreeRoot, ["rev-parse", "HEAD^{tree}"]),
        ]);
        const committedTree = committedTreeResult.stdout.trim();
        const warning =
          !isValidGitSha(committedTree) || committedTree !== review.indexTreeSha
            ? "警告：检测到外部 Git 并发修改，实际提交树与审阅时的暂存快照不一致，请立即核对最新提交 Diff（已保留本次提交，未自动重提或改写历史）。"
            : undefined;
        return {
          ok: true,
          hash: hashResult.stdout.trim(),
          summary: stdout.trim().split(/\r?\n/)[0] ?? "已提交",
          ...(warning ? { warning } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  /**
   * Captures the authorized directory's working tree (tracked edits + untracked non-ignored files)
   * as a scoped Git tree SHA using temporary GIT_INDEX_FILE files so the repository's real staging
   * area is never mutated and files outside a subdirectory workspace are never captured or restored.
   */
  async captureCheckpointTree(cwd: string, explicitScopePrefix?: string): Promise<string | null> {
    if (!(await this.isGitRepo(cwd))) return null;
    const workIndex = path.join(os.tmpdir(), `orchestrator-idx-${randomUUID()}`);
    const scopedIndex = path.join(os.tmpdir(), `orchestrator-scoped-idx-${randomUUID()}`);
    try {
      const [verified, gitIndexRelRes] = await Promise.all([
        this.resolveVerifiedScopedDirectory(cwd),
        runGit(cwd, ["rev-parse", "--git-path", "index"]),
      ]);
      if (!verified) return null;
      const { repoRoot, scopePrefix } = verified;
      if (
        explicitScopePrefix !== undefined &&
        normalizeScopePrefix(explicitScopePrefix) !== scopePrefix
      ) {
        return null;
      }
      const realIndex = path.resolve(cwd, stripTrailingNewline(gitIndexRelRes.stdout));
      const realStat = await fs.stat(realIndex).catch(() => null);
      if (realStat) {
        await fs.copyFile(realIndex, workIndex).catch(() => undefined);
        // Preserve the original index mtime so Git's racy-git check still catches same-second,
        // same-size in-place edits instead of trusting a freshly-timestamped copy of the index.
        await fs.utimes(workIndex, realStat.atime, realStat.mtime).catch(() => undefined);
      }

      const workEnv = { GIT_INDEX_FILE: workIndex };
      if (!scopePrefix) {
        await runGit(repoRoot, ["add", "-A", "--", "."], workEnv);
        const { stdout } = await runGit(repoRoot, ["write-tree"], workEnv);
        const treeSha = stdout.trim();
        return isValidGitSha(treeSha) ? treeSha : null;
      }

      const scopePathspec = toLiteralGitPathspec(scopePrefix);
      await runGit(repoRoot, ["add", "-A", "--", scopePathspec], workEnv);
      const { stdout: stageEntries } = await runGit(
        repoRoot,
        ["ls-files", "--stage", "-z", "--", scopePathspec],
        workEnv,
      );
      const scopedEnv = { GIT_INDEX_FILE: scopedIndex };
      if (stageEntries.length > 0) {
        await runGitWithStdin(repoRoot, ["update-index", "-z", "--index-info"], stageEntries, scopedEnv);
      }
      const { stdout } = await runGit(repoRoot, ["write-tree"], scopedEnv);
      const treeSha = stdout.trim();
      return isValidGitSha(treeSha) ? treeSha : null;
    } catch {
      return null;
    } finally {
      await Promise.all([
        fs.rm(workIndex, { force: true }).catch(() => undefined),
        fs.rm(scopedIndex, { force: true }).catch(() => undefined),
      ]);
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
      const verified = await this.resolveVerifiedScopedDirectory(cwd);
      if (!verified) {
        return { changedFiles: 0, insertions: 0, deletions: 0, changedPaths: [] };
      }
      const { repoRoot, scopePrefix } = verified;
      const diffArgs = [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.ignoreSubmodules=none",
        "diff",
        "--numstat",
        "--no-renames",
        "--ignore-submodules=none",
        "-z",
        beforeTree,
        afterTree,
        "--",
        ...(scopePrefix ? [toLiteralGitPathspec(scopePrefix)] : []),
      ];
      const { stdout } = await runGit(repoRoot, diffArgs);
      let changedFiles = 0;
      let insertions = 0;
      let deletions = 0;
      const changedPaths: string[] = [];
      for (const record of stdout.split("\0")) {
        if (!record) continue;
        const parts = record.split("\t");
        if (parts.length < 3) continue;
        changedFiles += 1;
        const add = Number(parts[0]);
        const del = Number(parts[1]);
        const filePath = parts.slice(2).join("\t");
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
      const verified = await this.resolveVerifiedScopedDirectory(cwd);
      if (!verified) {
        return "无法读取检查点 Diff: 无法确认所选目录与 Git 前缀一一对应。";
      }
      const { repoRoot, scopePrefix } = verified;
      const targetAfter = afterTree ?? (await this.captureCheckpointTree(cwd, scopePrefix));
      if (!targetAfter || targetAfter === beforeTree) return "";
      const diffArgs = [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.ignoreSubmodules=none",
        "diff",
        "--ignore-submodules=none",
        beforeTree,
        targetAfter,
        ...(scopePrefix ? ["--", toLiteralGitPathspec(scopePrefix)] : []),
      ];
      const { stdout } = await runGit(repoRoot, diffArgs);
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
    return fs.realpath(path.resolve(cwd, stripTrailingNewline(stdout)));
  }

  async getCheckpointOrigin(cwd: string): Promise<CheckpointOrigin | undefined> {
    try {
      const [verified, gitDir, head] = await Promise.all([
        this.resolveVerifiedScopedDirectory(cwd),
        this.gitLocation(cwd, "--absolute-git-dir"),
        this.getHeadRef(cwd),
      ]);
      if (!verified || !head.headSha || !isValidGitSha(head.headSha)) return undefined;
      return {
        worktreeRoot: verified.repoRoot,
        gitDir,
        branch: head.branch,
        headSha: head.headSha,
        scopePrefix: verified.scopePrefix,
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Detects real disk files/symlinks that are NOT captured in `currentTree` (e.g. drafts newly added
   * to `.gitignore`) at any path that restoring `targetTree` would overwrite, while still allowing
   * clean tracked `file -> directory` replacements where every file inside the directory is captured.
   */
  private async findUncapturedRestoreConflicts(
    repoRoot: string,
    currentTree: string,
    targetTree: string,
    restorePathspec: string,
  ): Promise<string[]> {
    const [capturedRes, addedRes] = await Promise.all([
      runGit(repoRoot, [
        "-c",
        "core.quotepath=false",
        "ls-tree",
        "-r",
        "--name-only",
        "-z",
        currentTree,
        "--",
        restorePathspec,
      ]),
      runGit(repoRoot, [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.ignoreSubmodules=none",
        "diff",
        "--no-renames",
        "--ignore-submodules=none",
        "--diff-filter=A",
        "--name-only",
        "-z",
        currentTree,
        targetTree,
        "--",
        restorePathspec,
      ]),
    ]);
    const capturedSet = new Set(capturedRes.stdout.split("\0").filter(Boolean));
    const addedPaths = addedRes.stdout.split("\0").filter(Boolean);
    const conflicts: string[] = [];

    const hasUncapturedDescendant = async (dirRel: string): Promise<string | null> => {
      const absDir = path.join(repoRoot, dirRel);
      const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.name === ".git") continue;
        const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          const nested = await hasUncapturedDescendant(childRel);
          if (nested) return nested;
        } else if (!capturedSet.has(childRel)) {
          return childRel;
        }
      }
      return null;
    };

    for (const relPath of addedPaths) {
      // Check non-directory ancestor blocking creation of relPath
      const segments = relPath.split("/");
      let ancestorConflict = false;
      for (let i = 1; i < segments.length; i += 1) {
        const ancestorRel = segments.slice(0, i).join("/");
        const ancestorStat = await fs.lstat(path.join(repoRoot, ancestorRel)).catch(() => null);
        if (ancestorStat && !ancestorStat.isDirectory() && !capturedSet.has(ancestorRel)) {
          conflicts.push(ancestorRel);
          ancestorConflict = true;
          break;
        }
      }
      if (ancestorConflict) continue;

      const absTarget = path.join(repoRoot, relPath);
      const targetStat = await fs.lstat(absTarget).catch(() => null);
      if (!targetStat) continue;

      if (targetStat.isDirectory()) {
        const uncapturedInside = await hasUncapturedDescendant(relPath);
        if (uncapturedInside) {
          conflicts.push(uncapturedInside);
        }
      } else {
        // File or symlink exists on disk and is absent from `currentTree` (e.g. newly gitignored draft)
        conflicts.push(relPath);
      }
      if (conflicts.length >= 5) break;
    }

    return conflicts;
  }

  async rollbackToTree(
    cwd: string,
    targetTree: string,
    guard?: { origin: CheckpointOrigin; expectedCurrentTree: string },
  ): Promise<{ ok: boolean; error?: string }> {
    if (!isValidGitSha(targetTree)) {
      return { ok: false, error: "无效的检查点 Tree SHA，已拒绝回滚。" };
    }
    if (guard && typeof guard.origin.scopePrefix !== "string") {
      return {
        ok: false,
        error: "旧检查点缺少目录范围信息，无法确认可安全恢复的范围，已拒绝回滚。",
      };
    }
    return this.withWorktreeIndexLock(cwd, async () => {
      const tempIndex = path.join(os.tmpdir(), `orchestrator-restore-${randomUUID()}`);
      const env = { GIT_INDEX_FILE: tempIndex };
      try {
        const verified = await this.resolveVerifiedScopedDirectory(cwd);
        if (!verified) {
          return {
            ok: false,
            error: "无法核验所选目录与 Git 前缀一一对应，已拒绝回滚。",
          };
        }
        const { repoRoot, scopePrefix: liveScopePrefix } = verified;
        const type = await runGit(repoRoot, ["cat-file", "-t", targetTree]).catch(() => null);
        if (type?.stdout.trim() !== "tree") {
          return { ok: false, error: "目标检查点快照无效或已被 Git 回收，无法回滚。" };
        }
        if (guard) {
          const origin = await this.getCheckpointOrigin(cwd);
          if (!origin || !sameCheckpointOrigin(origin, guard.origin)) {
            return { ok: false, error: "当前工作树、分支、HEAD 或目录范围与检查点来源不同，已拒绝回滚。" };
          }
        }
        const effectiveScopePrefix = guard ? guard.origin.scopePrefix! : liveScopePrefix;
        const currentTree = await this.captureCheckpointTree(cwd, effectiveScopePrefix);
        if (!currentTree || (guard && currentTree !== guard.expectedCurrentTree)) {
          return {
            ok: false,
            error: "当前文件与检查点记录不一致，可能还有新的或未纳入本轮的改动。未回滚，请先查看 Diff。",
          };
        }
        if (currentTree === targetTree) return { ok: true };

        const restorePathspec = effectiveScopePrefix
          ? toLiteralGitPathspec(effectiveScopePrefix)
          : ".";

        // Guard against overwriting disk files absent from `currentTree` (e.g. a draft that became
        // gitignored during the turn and was later edited on disk).
        const uncapturedConflicts = await this.findUncapturedRestoreConflicts(
          repoRoot,
          currentTree,
          targetTree,
          restorePathspec,
        );
        if (uncapturedConflicts.length > 0) {
          const sample = uncapturedConflicts.slice(0, 3).join("、");
          return {
            ok: false,
            error: `检测到工作区存在未被当前 Git 快照收录的实际磁盘文件（${sample}），回滚将会覆盖该文件；已拒绝回滚并保留现场，请手工核对后再处理。`,
          };
        }

        // A scratch index tracks the scoped current snapshot, including files added by the turn.
        // Unlike reset, restore with this index + scoped literal pathspec never touches files
        // outside the authorized directory and preserves the user's real staging area.
        await runGit(repoRoot, ["read-tree", currentTree], env);
        await runGit(
          repoRoot,
          ["restore", `--source=${targetTree}`, "--worktree", "--", restorePathspec],
          env,
        );
        if (effectiveScopePrefix) {
          // Ensure a subdirectory workspace root remains present if all files inside were deleted.
          await fs.mkdir(cwd, { recursive: true }).catch(() => undefined);
        }
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        await fs.rm(tempIndex, { force: true }).catch(() => undefined);
      }
    });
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

  private async getTargetWorktreeState(repoCwd: string): Promise<{
    targetRoot: string;
    targetGitDir: string;
    targetCommon: string;
    targetWorktreeKey: string;
    targetBranch: string | null;
    targetShortBranch: string | null;
    targetHeadSha: string;
    targetTreeSha: string;
    inProgressOp: boolean;
    dirtyPaths: string[];
  }> {
    const [targetRoot, targetGitDir, targetCommon, headRes] = await Promise.all([
      this.gitLocation(repoCwd, "--show-toplevel"),
      this.gitLocation(repoCwd, "--absolute-git-dir"),
      this.gitLocation(repoCwd, "--git-common-dir"),
      runGit(repoCwd, ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"]).catch(() => null),
    ]);
    const headLines = headRes
      ? headRes.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    const headSha = headLines[0] ?? "";
    const rawSymbolic = headLines[1] ?? "";
    if (!headSha || !isValidGitSha(headSha)) {
      throw new Error("目标工作区尚无有效提交（HEAD 无效）。");
    }
    const symbolicBranch = rawSymbolic.startsWith("refs/heads/") ? rawSymbolic : null;
    const shortBranch = symbolicBranch ? symbolicBranch.slice("refs/heads/".length) : null;
    const [treeRes, inProgressChecks, statusRes] = await Promise.all([
      runGit(targetRoot, ["rev-parse", `${headSha}^{tree}`]),
      Promise.all(
        ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].map((ref) =>
          runGit(targetRoot, ["rev-parse", "--verify", "-q", ref])
            .then(() => true)
            .catch(() => false),
        ),
      ),
      runGit(targetRoot, [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.ignoreSubmodules=none",
        "status",
        "--ignore-submodules=none",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
      ]),
    ]);
    const targetTreeSha = treeRes.stdout.trim();
    if (!isValidGitSha(targetTreeSha)) {
      throw new Error("无法解析目标工作区当前 HEAD 对应的树快照。");
    }
    const parsedDirty = parsePorcelainStatusZ(statusRes.stdout, "");
    const dirtyPaths = parsedDirty.files.map((f) => f.path);
    return {
      targetRoot,
      targetGitDir,
      targetCommon,
      targetWorktreeKey: `git:${targetGitDir}`,
      targetBranch: symbolicBranch,
      targetShortBranch: shortBranch,
      targetHeadSha: headSha,
      targetTreeSha,
      inProgressOp: inProgressChecks.some(Boolean),
      dirtyPaths,
    };
  }

  private async getCandidateWorktreeState(
    repoCwd: string,
    branch: string,
    worktreePath: string | undefined,
    targetCommon: string,
    targetGitDir: string,
  ): Promise<{
    candidateRoot: string;
    candidateWorktreeKey: string;
    candidateHeadSha: string;
    candidateHeadTreeSha: string;
    candidateTreeSha: string;
    candidateDirty: boolean;
  }> {
    const { stdout } = await runGit(repoCwd, [
      "rev-parse",
      "--verify",
      `refs/heads/${branch}^{commit}`,
    ]);
    const headSha = stdout.trim();
    if (!isValidGitSha(headSha)) {
      throw new Error("无法锁定候选分支提交。");
    }
    const headTreeRes = await runGit(repoCwd, ["rev-parse", `${headSha}^{tree}`]);
    const headTreeSha = headTreeRes.stdout.trim();
    if (!isValidGitSha(headTreeSha)) {
      throw new Error("无法解析候选分支当前提交树。");
    }
    if (!worktreePath) {
      return {
        candidateRoot: await this.gitLocation(repoCwd, "--show-toplevel"),
        candidateWorktreeKey: `branch:${targetCommon}:refs/heads/${branch}`,
        candidateHeadSha: headSha,
        candidateHeadTreeSha: headTreeSha,
        candidateTreeSha: headTreeSha,
        candidateDirty: false,
      };
    }

    const [expectedRoot, sourceRoot, sourceCommon, sourceGitDir, source] = await Promise.all([
      fs.realpath(worktreePath),
      this.gitLocation(worktreePath, "--show-toplevel"),
      this.gitLocation(worktreePath, "--git-common-dir"),
      this.gitLocation(worktreePath, "--absolute-git-dir"),
      this.getHeadRef(worktreePath),
    ]);
    if (
      sourceRoot !== expectedRoot ||
      sourceCommon !== targetCommon ||
      sourceGitDir === targetGitDir ||
      source.branch !== branch ||
      source.headSha !== headSha
    ) {
      throw new Error(
        `候选工作树未检出原分支「${branch}」，或已不属于原仓库。已停止采纳，请先确认工作树与分支。`,
      );
    }
    const candidateTreeSha = await this.captureCheckpointTree(sourceRoot, "");
    if (!candidateTreeSha || !isValidGitSha(candidateTreeSha)) {
      throw new Error("无法采集候选工作树的完整不可变快照。");
    }
    return {
      candidateRoot: sourceRoot,
      candidateWorktreeKey: `git:${sourceGitDir}`,
      candidateHeadSha: headSha,
      candidateHeadTreeSha: headTreeSha,
      candidateTreeSha,
      candidateDirty: candidateTreeSha !== headTreeSha,
    };
  }

  private isValidMergeReviewToken(review: unknown): review is WorktreeMergeReviewToken {
    if (!review || typeof review !== "object") return false;
    const r = review as Partial<WorktreeMergeReviewToken>;
    return (
      typeof r.candidateWorktreeKey === "string" &&
      r.candidateWorktreeKey.length > 0 &&
      typeof r.candidateBranch === "string" &&
      r.candidateBranch.length > 0 &&
      typeof r.candidateHeadSha === "string" &&
      isValidGitSha(r.candidateHeadSha) &&
      typeof r.candidateTreeSha === "string" &&
      isValidGitSha(r.candidateTreeSha) &&
      typeof r.candidateDirty === "boolean" &&
      typeof r.targetWorktreeKey === "string" &&
      r.targetWorktreeKey.length > 0 &&
      (r.targetBranch === null || typeof r.targetBranch === "string") &&
      typeof r.targetHeadSha === "string" &&
      isValidGitSha(r.targetHeadSha) &&
      typeof r.targetTreeSha === "string" &&
      isValidGitSha(r.targetTreeSha) &&
      typeof r.mergeBaseSha === "string" &&
      isValidGitSha(r.mergeBaseSha) &&
      typeof r.targetAheadCount === "number" &&
      Number.isFinite(r.targetAheadCount) &&
      Array.isArray(r.changedPaths) &&
      r.changedPaths.every((item) => typeof item === "string") &&
      typeof r.reviewedAt === "string"
    );
  }

  private checkExpectedTargetBase(
    target: { targetShortBranch: string | null; targetHeadSha: string },
    options?: { expectedBaseBranch?: string; expectedBaseHead?: string },
  ): string | undefined {
    if (!options?.expectedBaseBranch && !options?.expectedBaseHead) return undefined;
    if (options.expectedBaseBranch) {
      if (target.targetShortBranch !== options.expectedBaseBranch) {
        return `目标工作区当前分支已切换为「${target.targetShortBranch ?? "分离 HEAD"}」，与生成方案时的原目标分支「${options.expectedBaseBranch}」不一致，已拦截合入。请先切回「${options.expectedBaseBranch}」后再采纳。`;
      }
      return undefined;
    }
    if (target.targetShortBranch !== null || target.targetHeadSha !== options.expectedBaseHead) {
      const currentDesc = target.targetShortBranch ?? target.targetHeadSha.slice(0, 8) ?? "未知";
      return `目标工作区当前 HEAD（${currentDesc}）与生成方案时的原提交（${options.expectedBaseHead?.slice(0, 8)}）不一致，已拦截合入。`;
    }
    return undefined;
  }

  /**
   * Captures a frozen, zero-mutation merge review bundle binding the candidate worktree's exact
   * immutable tree snapshot (including uncommitted & untracked files via scratch index) to the
   * target worktree's exact branch ref and HEAD SHA.
   */
  async prepareWorktreeMergeReview(
    repoCwd: string,
    branch: string,
    worktreePath?: string,
    options?: { expectedBaseBranch?: string; expectedBaseHead?: string },
  ): Promise<WorktreeMergeReviewBundle> {
    if (!(await this.isValidBranchName(repoCwd, branch))) {
      return { ok: false, status: "error", error: `无效的 Worktree 分支名称：${branch}` };
    }
    try {
      const target = await this.getTargetWorktreeState(repoCwd);
      const baseError = this.checkExpectedTargetBase(target, options);
      const candidate = await this.getCandidateWorktreeState(
        target.targetRoot,
        branch,
        worktreePath,
        target.targetCommon,
        target.targetGitDir,
      );

      const mergeBaseSha = await runGit(target.targetRoot, [
        "merge-base",
        target.targetHeadSha,
        candidate.candidateHeadSha,
      ])
        .then((res) => res.stdout.trim())
        .catch(() => target.targetHeadSha);
      const safeMergeBase = isValidGitSha(mergeBaseSha) ? mergeBaseSha : target.targetHeadSha;
      const baseTreeSha = (
        await runGit(target.targetRoot, ["rev-parse", `${safeMergeBase}^{tree}`])
      ).stdout.trim();
      const aheadCountRaw = await runGit(target.targetRoot, [
        "rev-list",
        "--count",
        `${safeMergeBase}..${target.targetHeadSha}`,
      ])
        .then((res) => Number(res.stdout.trim()))
        .catch(() => 0);
      const targetAheadCount = Number.isFinite(aheadCountRaw) ? Math.max(0, aheadCountRaw) : 0;

      // Derive changed paths and diff from the EXACT immutable (baseTreeSha, candidateTreeSha) pair,
      // disabling submodule suppression and rename collapsing so nothing is hidden during review.
      const [namesRes, diffRes] = await Promise.all([
        runGit(target.targetRoot, [
          "-c",
          "core.quotepath=false",
          "-c",
          "diff.ignoreSubmodules=none",
          "diff",
          "--no-renames",
          "--ignore-submodules=none",
          "--name-only",
          "-z",
          baseTreeSha,
          candidate.candidateTreeSha,
        ]),
        runGit(target.targetRoot, [
          "-c",
          "core.quotepath=false",
          "-c",
          "diff.ignoreSubmodules=none",
          "diff",
          "--no-renames",
          "--ignore-submodules=none",
          baseTreeSha,
          candidate.candidateTreeSha,
        ]),
      ]);
      const changedPaths = Array.from(new Set(namesRes.stdout.split("\0").filter(Boolean)));
      const diff =
        diffRes.stdout.length > MAX_TRACKED_DIFF_CHARS
          ? `${diffRes.stdout.slice(0, MAX_TRACKED_DIFF_CHARS)}\n\n... [Diff 输出过大，已截断至前 ${MAX_TRACKED_DIFF_CHARS.toLocaleString()} 字符]`
          : diffRes.stdout;

      const review: WorktreeMergeReviewToken = {
        candidateWorktreeKey: candidate.candidateWorktreeKey,
        candidateBranch: branch,
        candidateHeadSha: candidate.candidateHeadSha,
        candidateTreeSha: candidate.candidateTreeSha,
        candidateDirty: candidate.candidateDirty,
        targetWorktreeKey: target.targetWorktreeKey,
        targetBranch: target.targetBranch,
        targetHeadSha: target.targetHeadSha,
        targetTreeSha: target.targetTreeSha,
        mergeBaseSha: safeMergeBase,
        targetAheadCount,
        changedPaths,
        reviewedAt: new Date().toISOString(),
      };

      if (baseError) {
        return { ok: true, status: "target_branch_mismatch", review, diff, error: baseError };
      }
      if (target.inProgressOp) {
        return {
          ok: true,
          status: "target_merge_in_progress",
          review,
          diff,
          error: "目标工作区已有未完成的 Git 合并/变基/拣选操作，请先处理后再采纳。",
        };
      }
      if (target.dirtyPaths.length > 0) {
        const sample = target.dirtyPaths.slice(0, 5).join("、");
        const extra = target.dirtyPaths.length > 5 ? ` 等共 ${target.dirtyPaths.length} 项` : "";
        return {
          ok: true,
          status: "target_dirty",
          review,
          diff,
          targetDirtyPaths: target.dirtyPaths,
          error: `目标工作区存在未提交或未跟踪改动（${sample}${extra}）。请先提交、暂存清理或整理后再合入（系统不会自动 stash 或覆盖）。`,
        };
      }
      return { ok: true, status: "ready", review, diff };
    } catch (error) {
      return {
        ok: false,
        status: "error",
        error: `无法生成采纳审阅快照：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  private async precheckMergeConflicts(
    targetRoot: string,
    targetHeadSha: string,
    sourceCommit: string,
  ): Promise<{ supported: boolean; conflicted: boolean; conflictPaths: string[] }> {
    return new Promise((resolve) => {
      execFile(
        "git",
        [
          "-c",
          "core.quotepath=false",
          "merge-tree",
          "--write-tree",
          "--no-messages",
          "--name-only",
          "-z",
          targetHeadSha,
          sourceCommit,
        ],
        {
          cwd: targetRoot,
          maxBuffer: 4 * 1024 * 1024,
          timeout: 20_000,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ supported: true, conflicted: false, conflictPaths: [] });
            return;
          }
          const errText = `${stderr ?? ""} ${error.message ?? ""}`;
          const code = (error as { code?: number | string }).code;
          if (/unknown option|usage: git merge-tree/i.test(errText) || code !== 1) {
            resolve({ supported: false, conflicted: false, conflictPaths: [] });
            return;
          }
          const entries = (stdout ?? "").split("\0").filter((entry) => entry.length > 0);
          const conflictPaths = Array.from(new Set(entries.slice(1)));
          resolve({ supported: true, conflicted: true, conflictPaths });
        },
      );
    });
  }

  async mergeWorktree(
    repoCwd: string,
    branch: string,
    worktreePath?: string,
    options?: {
      expectedBaseBranch?: string;
      expectedBaseHead?: string;
      review?: WorktreeMergeReviewToken;
    },
  ): Promise<{
    ok: boolean;
    summary?: string;
    warning?: string;
    staleReason?: WorktreeMergeStaleReason;
    conflictPaths?: string[];
    targetDirtyPaths?: string[];
    refreshedReview?: WorktreeMergeReviewBundle;
    error?: string;
  }> {
    if (!(await this.isValidBranchName(repoCwd, branch))) {
      return { ok: false, error: `无效的 Worktree 分支名称：${branch}` };
    }
    const review = options?.review;
    if (!this.isValidMergeReviewToken(review)) {
      return {
        ok: false,
        error: "缺少已冻结的采纳审阅快照令牌，为防止静默合入未审阅改动已拒绝；请先预览 Diff 并确认后再合入。",
      };
    }

    let target: Awaited<ReturnType<GitService["getTargetWorktreeState"]>>;
    let candidate: Awaited<ReturnType<GitService["getCandidateWorktreeState"]>>;
    try {
      target = await this.getTargetWorktreeState(repoCwd);
      const baseError = this.checkExpectedTargetBase(target, options);
      if (baseError) {
        const refreshedReview = await this.prepareWorktreeMergeReview(
          repoCwd,
          branch,
          worktreePath,
          options,
        );
        return {
          ok: false,
          staleReason: "target_branch_changed",
          refreshedReview,
          error: baseError,
        };
      }
      if (target.inProgressOp) {
        return {
          ok: false,
          staleReason: "target_merge_in_progress",
          error: "目标工作区已有未完成的 Git 合并/变基/拣选操作，请先处理后再合并 Worktree 分支。",
        };
      }
      candidate = await this.getCandidateWorktreeState(
        target.targetRoot,
        branch,
        worktreePath,
        target.targetCommon,
        target.targetGitDir,
      );
    } catch (error) {
      return {
        ok: false,
        error: `无法校验候选与目标工作树：${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (
      review.candidateBranch !== branch ||
      review.candidateWorktreeKey !== candidate.candidateWorktreeKey ||
      review.candidateHeadSha !== candidate.candidateHeadSha ||
      review.candidateTreeSha !== candidate.candidateTreeSha
    ) {
      const refreshedReview = await this.prepareWorktreeMergeReview(
        repoCwd,
        branch,
        worktreePath,
        options,
      );
      return {
        ok: false,
        staleReason: "candidate_changed",
        refreshedReview,
        error: "候选分支在审阅后有新的改动，已阻止静默合入。请查看刷新后的 Diff 并重新确认。",
      };
    }

    if (
      review.targetWorktreeKey !== target.targetWorktreeKey ||
      review.targetBranch !== target.targetBranch
    ) {
      const refreshedReview = await this.prepareWorktreeMergeReview(
        repoCwd,
        branch,
        worktreePath,
        options,
      );
      return {
        ok: false,
        staleReason: "target_branch_changed",
        refreshedReview,
        error: "目标工作区分支在审阅后发生变化，已阻止合入。请基于最新分支重新审阅确认。",
      };
    }
    if (review.targetHeadSha !== target.targetHeadSha) {
      const refreshedReview = await this.prepareWorktreeMergeReview(
        repoCwd,
        branch,
        worktreePath,
        options,
      );
      return {
        ok: false,
        staleReason: "target_advanced",
        refreshedReview,
        error: "目标分支在审阅后已前进到新提交，已阻止基于旧基线合入。请查看最新 Diff 并重新确认。",
      };
    }

    if (target.dirtyPaths.length > 0) {
      const sample = target.dirtyPaths.slice(0, 5).join("、");
      const extra = target.dirtyPaths.length > 5 ? ` 等共 ${target.dirtyPaths.length} 项` : "";
      const refreshedReview = await this.prepareWorktreeMergeReview(
        repoCwd,
        branch,
        worktreePath,
        options,
      );
      return {
        ok: false,
        staleReason: "target_dirty",
        targetDirtyPaths: target.dirtyPaths,
        refreshedReview,
        error: `目标工作区存在未提交改动（${sample}${extra}），请先整理后再合入（系统不会自动 stash 或覆盖）。`,
      };
    }

    let sourceCommit = review.candidateHeadSha;
    const synthesizedFromTree = review.candidateTreeSha !== candidate.candidateHeadTreeSha;
    if (synthesizedFromTree) {
      try {
        const { stdout } = await runGit(candidate.candidateRoot, [
          "commit-tree",
          review.candidateTreeSha,
          "-p",
          review.candidateHeadSha,
          "-m",
          `chore(worktree): checkpoint reviewed changes on ${branch}`,
        ]);
        const createdSha = stdout.trim();
        if (!isValidGitSha(createdSha)) {
          throw new Error("Git commit-tree 返回了无效的提交哈希。");
        }
        sourceCommit = createdSha;
      } catch (error) {
        return {
          ok: false,
          error: `无法封装已审阅的候选快照：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }

    const precheck = await this.precheckMergeConflicts(
      target.targetRoot,
      review.targetHeadSha,
      sourceCommit,
    );
    if (precheck.supported && precheck.conflicted) {
      const sample = precheck.conflictPaths.slice(0, 5).join("、");
      const extra =
        precheck.conflictPaths.length > 5 ? ` 等共 ${precheck.conflictPaths.length} 个文件` : "";
      return {
        ok: false,
        staleReason: "merge_conflict",
        conflictPaths: precheck.conflictPaths,
        error: `合并存在冲突${sample ? `（${sample}${extra}）` : ""}，已保留候选分支与目标工作区原样；请在隔离工作树中解决冲突后再重新审阅合入。`,
      };
    }

    // Narrow the external-Git TOCTOU window by re-verifying target branch/HEAD/cleanliness
    // immediately before running `git merge --no-ff`.
    try {
      const latestTarget = await this.getTargetWorktreeState(repoCwd);
      if (latestTarget.inProgressOp) {
        return {
          ok: false,
          staleReason: "target_merge_in_progress",
          error: "目标工作区已有未完成的 Git 合并/变基/拣选操作，请先处理后再合并 Worktree 分支。",
        };
      }
      if (
        review.targetWorktreeKey !== latestTarget.targetWorktreeKey ||
        review.targetBranch !== latestTarget.targetBranch
      ) {
        const refreshedReview = await this.prepareWorktreeMergeReview(
          repoCwd,
          branch,
          worktreePath,
          options,
        );
        return {
          ok: false,
          staleReason: "target_branch_changed",
          refreshedReview,
          error: "目标工作区分支在合入前发生变化，已阻止合入。请基于最新分支重新审阅确认。",
        };
      }
      if (review.targetHeadSha !== latestTarget.targetHeadSha) {
        const refreshedReview = await this.prepareWorktreeMergeReview(
          repoCwd,
          branch,
          worktreePath,
          options,
        );
        return {
          ok: false,
          staleReason: "target_advanced",
          refreshedReview,
          error: "目标分支在合入前已前进到新提交，已阻止基于旧基线合入。请查看最新 Diff 并重新确认。",
        };
      }
      if (latestTarget.dirtyPaths.length > 0) {
        const sample = latestTarget.dirtyPaths.slice(0, 5).join("、");
        const extra =
          latestTarget.dirtyPaths.length > 5 ? ` 等共 ${latestTarget.dirtyPaths.length} 项` : "";
        const refreshedReview = await this.prepareWorktreeMergeReview(
          repoCwd,
          branch,
          worktreePath,
          options,
        );
        return {
          ok: false,
          staleReason: "target_dirty",
          targetDirtyPaths: latestTarget.dirtyPaths,
          refreshedReview,
          error: `目标工作区存在未提交改动（${sample}${extra}），请先整理后再合入（系统不会自动 stash 或覆盖）。`,
        };
      }
    } catch (error) {
      return {
        ok: false,
        error: `合入前复核目标工作树失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const hasMergeInProgress = () =>
      runGit(target.targetRoot, ["rev-parse", "--verify", "-q", "MERGE_HEAD"])
        .then(() => true)
        .catch(() => false);

    try {
      const { stdout } = await runGit(target.targetRoot, [
        "merge",
        "--no-ff",
        "-m",
        `Merge worktree ${branch}`,
        sourceCommit,
      ]);
      await runGit(target.targetRoot, ["merge-base", "--is-ancestor", sourceCommit, "HEAD"]);

      let warning: string | undefined;
      const [postHead, postFirstParent, postBranch] = await Promise.all([
        runGit(target.targetRoot, ["rev-parse", "--verify", "HEAD"])
          .then((r) => r.stdout.trim())
          .catch(() => ""),
        runGit(target.targetRoot, ["rev-parse", "--verify", "HEAD^1"])
          .then((r) => r.stdout.trim())
          .catch(() => ""),
        this.getSymbolicBranchRef(target.targetRoot),
      ]);
      if (
        (postHead !== review.targetHeadSha && postFirstParent !== review.targetHeadSha) ||
        postBranch !== review.targetBranch
      ) {
        warning =
          "检测到外部 Git 进程在合入瞬间变更了目标分支或 HEAD，请通过 git log / git status 核对合入结果。";
      }

      if (synthesizedFromTree) {
        try {
          await runGit(target.targetRoot, [
            "update-ref",
            `refs/heads/${branch}`,
            sourceCommit,
            review.candidateHeadSha,
          ]);
          if (worktreePath) {
            const currentCandBranch = await this.getSymbolicBranchRef(candidate.candidateRoot);
            if (currentCandBranch === `refs/heads/${branch}`) {
              await runGit(candidate.candidateRoot, ["read-tree", sourceCommit]);
            }
          }
        } catch {
          // Merge already succeeded in target; leave candidate ref/worktree untouched if CAS raced.
        }
      }

      return {
        ok: true,
        summary: stdout.trim().split(/\r?\n/)[0] || `已合并分支 ${branch}`,
        ...(warning ? { warning } : {}),
      };
    } catch (error) {
      if (await hasMergeInProgress()) {
        await runGit(target.targetRoot, ["merge", "--abort"]).catch(() => undefined);
        return {
          ok: false,
          staleReason: "merge_conflict",
          error: `合并冲突，已自动中止并保留主工作区与候选分支原样：${error instanceof Error ? error.message : String(error)}`,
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
