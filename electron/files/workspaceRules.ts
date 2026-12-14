import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPathInsideOrEqual } from "../security/workspaceAccess";

export const MAX_WORKSPACE_RULES_BYTES = 1024 * 1024;

const WORKSPACE_RULES_CANDIDATES = [
  { file: "AGENTS.md", segments: ["AGENTS.md"] },
  { file: ".orchestrator/rules.md", segments: [".orchestrator", "rules.md"] },
  { file: "CLAUDE.md", segments: ["CLAUDE.md"] },
] as const;

function isPathStrictlyInside(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  return normTarget !== normRoot && isPathInsideOrEqual(normTarget, normRoot);
}

/**
 * Safely reads a regular file strictly inside `workspacePath` (following symlinks ONLY when
 * the canonical realpath stays strictly inside the canonical workspace directory) with a
 * bounded TOCTOU-safe read.
 */
export function readContainedWorkspaceFile(
  workspacePath: string,
  relativeSegments: readonly string[],
  maxBytes = MAX_WORKSPACE_RULES_BYTES,
): string | null {
  if (typeof workspacePath !== "string" || !workspacePath.trim()) {
    return null;
  }
  let realRoot: string;
  try {
    const resolvedRoot = path.resolve(workspacePath);
    if (!fs.statSync(resolvedRoot).isDirectory()) {
      return null;
    }
    realRoot = fs.realpathSync(resolvedRoot);
  } catch {
    return null;
  }

  const candidatePath = path.join(realRoot, ...relativeSegments);
  let fd: number | undefined;
  try {
    if (!fs.existsSync(candidatePath)) return null;
    const realTarget = fs.realpathSync(candidatePath);
    if (!isPathStrictlyInside(realTarget, realRoot)) {
      return null;
    }
    const stat = fs.statSync(realTarget);
    if (!stat.isFile() || stat.size > maxBytes) {
      return null;
    }
    fd = fs.openSync(realTarget, "r");
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > maxBytes) {
      return null;
    }
    const buf = Buffer.alloc(fstat.size + 1);
    let totalRead = 0;
    while (totalRead < buf.length) {
      const n = fs.readSync(fd, buf, totalRead, buf.length - totalRead, totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    if (totalRead > maxBytes) {
      return null;
    }
    return buf.subarray(0, totalRead).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

export function readWorkspaceRulesFile(workspacePath: string): {
  content: string;
  source: string | null;
} {
  for (const item of WORKSPACE_RULES_CANDIDATES) {
    const content = readContainedWorkspaceFile(workspacePath, item.segments, MAX_WORKSPACE_RULES_BYTES);
    if (content !== null) {
      return { content, source: item.file };
    }
  }
  return { content: "", source: null };
}

export function writeWorkspaceAgentsMd(workspacePath: string, rules: string): void {
  if (typeof rules !== "string") {
    throw new Error("工作区规则内容必须是字符串。");
  }
  if (rules.includes("\0")) {
    throw new Error("工作区规则内容包含二进制空字节 (NUL)，已拒绝写入。");
  }
  const payload = `${rules.trim()}\n`;
  if (Buffer.byteLength(payload, "utf8") > MAX_WORKSPACE_RULES_BYTES) {
    throw new Error(
      `工作区规则内容超过大小上限（最大 ${Math.round(MAX_WORKSPACE_RULES_BYTES / 1024)} KB），已拒绝写入。`,
    );
  }

  const resolvedRoot = path.resolve(workspacePath);
  const realRoot = fs.realpathSync(resolvedRoot);
  if (!fs.statSync(realRoot).isDirectory()) return;

  const targetPath = path.join(realRoot, "AGENTS.md");
  let writeDest = targetPath;
  let lstat: fs.Stats | null = null;
  try {
    lstat = fs.lstatSync(targetPath);
  } catch {
    lstat = null;
  }
  if (lstat) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(targetPath);
    } catch {
      throw new Error("AGENTS.md 为失效软链接，已拒绝同步写入。");
    }
    if (!stat.isFile()) {
      throw new Error("AGENTS.md 不是普通文件，无法同步写入。");
    }
    const realTarget = fs.realpathSync(targetPath);
    if (!isPathStrictlyInside(realTarget, realRoot)) {
      throw new Error("AGENTS.md 指向工作区外部路径，已拒绝同步写入。");
    }
    writeDest = realTarget;
  }

  const tmpPath = `${writeDest}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, payload, "utf8");
    fs.renameSync(tmpPath, writeDest);
  } catch (error) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}
