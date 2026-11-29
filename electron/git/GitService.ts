import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { GitCommitResult, GitFileChange, GitStatusSnapshot } from "../../shared/types";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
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

export class GitService {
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
}
