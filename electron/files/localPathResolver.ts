import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  LocalFileEntry,
  LocalFilePreviewResult,
  LocalFileRequest,
  LocalFileWriteRequest,
  LocalFileWriteResult,
  WorkspaceSearchMatch,
  WorkspaceSearchRequest,
  WorkspaceSearchResult,
} from "../../shared/types";
import {
  hasEscapingSymlinkAncestor,
  isAuthorizedLocalTarget,
  isAuthorizedWorkspaceDirectory,
  isLexicallyUnderAuthorizedRoots,
  isUnderAuthorizedRoots,
  tryRealpath,
  type UserAuthorizedPathSet,
} from "../security/workspaceAccess";

const MAX_READ_BYTES = 256 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEW_LINES = 3000;
const MAX_DIR_ENTRIES = 250;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  vue: "vue",
  svelte: "html",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  json: "json",
  jsonc: "json",
  json5: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  md: "markdown",
  mdx: "markdown",
  py: "python",
  pyi: "python",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  dockerfile: "dockerfile",
  env: "env",
  ini: "ini",
  properties: "ini",
  conf: "ini",
  diff: "diff",
  patch: "diff",
};

function inferLanguage(filePath: string): string | undefined {
  const base = path.basename(filePath).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile") return "bash";
  if (base.startsWith(".env")) return "env";
  const ext = path.extname(base).replace(/^\./, "");
  return ext ? LANGUAGE_BY_EXT[ext] : undefined;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  "coverage",
  "vendor",
  ".venv",
  "__pycache__",
  ".idea",
]);

export function expandHome(inputPath: string): string {
  if (inputPath === "~") return os.homedir();
  if (inputPath.startsWith("~/")) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function safeExists(targetPath: string): boolean {
  try {
    fs.accessSync(targetPath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function isPathInsideOrEqual(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

function isPathStrictlyInside(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  if (normTarget === normRoot) return false;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

function hasBinaryNullByte(buf: Buffer, maxInspectBytes = 8192): boolean {
  const sampleLen = Math.min(buf.length, maxInspectBytes);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  // Walk back at most 3 trailing UTF-8 continuation bytes (10xxxxxx) to check if lead byte is truncated
  let idx = buf.length - 1;
  let continuations = 0;
  while (idx >= 0 && continuations < 3 && (buf[idx] & 0xc0) === 0x80) {
    idx -= 1;
    continuations += 1;
  }
  if (idx < 0) return buf;
  const lead = buf[idx];
  let expectedLen = 1;
  if ((lead & 0x80) === 0) expectedLen = 1;
  else if ((lead & 0xe0) === 0xc0) expectedLen = 2;
  else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
  else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
  else return buf;

  const actualLen = buf.length - idx;
  return actualLen < expectedLen ? buf.subarray(0, idx) : buf;
}

function collectSubRootsFromHints(
  hintPaths: string[] | undefined,
  cwd?: string,
  allowedRoots?: string[],
): string[] {
  if (!hintPaths || hintPaths.length === 0) return [];
  const roots: string[] = [];
  const seen = new Set<string>();
  const normalizedCwd = cwd ? path.resolve(cwd) : null;
  const normalizedAllowed =
    allowedRoots && allowedRoots.length > 0 ? allowedRoots.map((root) => path.resolve(root)) : null;

  for (const rawHint of hintPaths) {
    const expanded = expandHome(rawHint);
    if (!path.isAbsolute(expanded)) continue;

    let cursor = path.dirname(expanded);
    let depth = 0;
    while (cursor && cursor !== path.dirname(cursor) && depth < 8) {
      // When a workspace cwd is known, never treat outside ancestors as resolve roots.
      if (normalizedCwd && !isPathInsideOrEqual(cursor, normalizedCwd)) {
        break;
      }
      if (
        normalizedAllowed &&
        !normalizedAllowed.some((allowed) => isPathInsideOrEqual(cursor, allowed))
      ) {
        break;
      }
      if (!seen.has(cursor)) {
        seen.add(cursor);
        roots.push(cursor);
      }
      if (normalizedCwd && cursor === normalizedCwd) break;
      cursor = path.dirname(cursor);
      depth += 1;
    }
  }
  return roots;
}

function searchSubdirectories(
  baseDir: string,
  relPath: string,
  maxDepth: number,
  maxDirsVisited = 180,
): string | null {
  const resolvedBase = path.resolve(baseDir);
  // Reject relative paths containing parent traversal segments during subdirectory scan
  const segments = relPath.split(/[\\/]+/);
  if (segments.includes("..")) {
    return null;
  }

  const queue: Array<{ dir: string; depth: number }> = [{ dir: resolvedBase, depth: 0 }];
  let queueIdx = 0;
  let visited = 0;

  while (queueIdx < queue.length && visited < maxDirsVisited) {
    const current = queue[queueIdx++]!;
    visited += 1;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (IGNORED_DIRS.has(entry.name)) continue;

      const childDir = path.join(current.dir, entry.name);
      const candidate = path.resolve(childDir, relPath);
      if (isPathInsideOrEqual(candidate, resolvedBase) && safeExists(candidate)) {
        return candidate;
      }

      if (current.depth + 1 < maxDepth) {
        queue.push({ dir: childDir, depth: current.depth + 1 });
      }
    }
  }

  return null;
}

/**
 * Resolves a local file/directory reference intelligently:
 * 1. Direct absolute or `~/` path.
 * 2. Direct relative path under `cwd` (contained within `cwd`).
 * 3. Relative path under monorepo sub-roots inferred from sibling `hintPaths` in the same message
 *    (so `src/main.js` next to `/repo/web-vue/src/permission.js` resolves to `/repo/web-vue/src/main.js`).
 * 4. Shallow subdirectory scan inside `cwd` (depth <= 2 for multi-segment, <= 3 for bare filenames).
 */
function resolveLocalTargetPathInternal(
  rawPath: string,
  cwd?: string,
  hintPaths?: string[],
  allowedHintRoots?: string[],
): string | null {
  if (typeof rawPath !== "string") return null;
  const cleaned = rawPath.trim().replace(/^file:\/\//i, "");
  if (!cleaned) return null;

  const expanded = expandHome(cleaned);
  if (path.isAbsolute(expanded)) {
    const normalized = path.normalize(expanded);
    if (safeExists(normalized)) return normalized;
    return null;
  }

  const normalizedRel = expanded.replace(/^\.\//, "");

  // 1. Direct relative to active workspace cwd (block escaping outside cwd via `..`)
  if (cwd) {
    const resolvedCwd = path.resolve(cwd);
    const direct = path.resolve(resolvedCwd, normalizedRel);
    if (isPathInsideOrEqual(direct, resolvedCwd) && safeExists(direct)) return direct;
  }

  // 2. Sibling monorepo sub-roots from explicit paths mentioned in the same turn
  const hintRoots = collectSubRootsFromHints(hintPaths, cwd, allowedHintRoots);
  for (const root of hintRoots) {
    const candidate = path.resolve(root, normalizedRel);
    if (isPathInsideOrEqual(candidate, root) && safeExists(candidate)) return candidate;
  }

  // 3. Shallow subdirectory scan inside workspace cwd (handles monorepos with frontend/backend folders)
  if (cwd && safeExists(cwd)) {
    const maxDepth = normalizedRel.includes("/") ? 2 : 3;
    const found = searchSubdirectories(path.resolve(cwd), normalizedRel, maxDepth);
    if (found) return found;
  }

  return null;
}

export function resolveLocalTargetPath(
  rawPath: string,
  cwd?: string,
  hintPaths?: string[],
): string | null {
  return resolveLocalTargetPathInternal(rawPath, cwd, hintPaths);
}

const UNAUTHORIZED_TARGET_ERROR =
  "安全限制：目标路径不在已添加的工作区内。工作区外文件请通过系统对话框选择后打开。";

export interface LocalTargetAuthPolicy {
  authorizedRoots: Iterable<string>;
  userAuthorizedPaths: UserAuthorizedPathSet;
}

export type AuthorizedLocalResolution =
  | {
      ok: true;
      resolvedPath: string;
      realPath: string;
    }
  | {
      ok: false;
      reason: "invalid" | "unauthorized" | "not_found";
      error: string;
    };

function expandLexicalRoots(rootsList: string[]): string[] {
  const expanded = new Set<string>();
  for (const root of rootsList) {
    const resolvedRoot = path.resolve(root);
    expanded.add(resolvedRoot);
    const realRoot = tryRealpath(resolvedRoot);
    if (realRoot) {
      expanded.add(realRoot);
      if (process.platform === "darwin") {
        if (realRoot.startsWith("/private/var/") || realRoot.startsWith("/private/tmp/")) {
          expanded.add(realRoot.slice("/private".length));
        }
      }
    }
  }
  return Array.from(expanded);
}

/**
 * Resolves and authorizes a local target BEFORE reading any file bytes or probing
 * unauthorized filesystem paths. Never discloses unauthorized path existence or paths.
 */
export function resolveAuthorizedLocalTarget(
  input: LocalFileRequest | null | undefined,
  policy: LocalTargetAuthPolicy,
  action: "read" | "open" = "read",
): AuthorizedLocalResolution {
  if (!input || typeof input.targetPath !== "string" || !input.targetPath.trim()) {
    return { ok: false, reason: "invalid", error: "文件路径无效。" };
  }

  const rootsList = Array.from(policy.authorizedRoots).filter(
    (root): root is string => typeof root === "string" && root.trim().length > 0,
  );

  if (input.cwd !== undefined && input.cwd !== "") {
    if (
      typeof input.cwd !== "string" ||
      (!isAuthorizedWorkspaceDirectory(input.cwd, rootsList) &&
        !policy.userAuthorizedPaths.has(input.cwd))
    ) {
      return {
        ok: false,
        reason: "unauthorized",
        error:
          action === "open"
            ? "安全限制：仅允许打开已添加的工作区目录内的文件。"
            : "安全限制：仅允许读取已添加的工作区目录内的文件。",
      };
    }
  }

  const cleaned = input.targetPath.trim().replace(/^file:\/\//i, "");
  if (!cleaned) {
    return { ok: false, reason: "invalid", error: "文件路径无效。" };
  }
  const expanded = expandHome(cleaned);

  if (path.isAbsolute(expanded)) {
    const normalized = path.normalize(expanded);
    const isUserPicked = policy.userAuthorizedPaths.has(normalized);
    if (!isUserPicked && !isLexicallyUnderAuthorizedRoots(normalized, rootsList)) {
      return { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR };
    }
    if (!isUserPicked && hasEscapingSymlinkAncestor(normalized, rootsList)) {
      return { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR };
    }

    const resolved = resolveLocalTargetPathInternal(input.targetPath);
    if (!resolved) {
      return {
        ok: false,
        reason: "not_found",
        error: `未在本地找到路径：${input.targetPath}`,
      };
    }
    if (!isAuthorizedLocalTarget(resolved, rootsList, policy.userAuthorizedPaths)) {
      return { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR };
    }
    const realPath = tryRealpath(resolved);
    if (!realPath) {
      return {
        ok: false,
        reason: "not_found",
        error: `未在本地找到路径：${input.targetPath}`,
      };
    }
    return { ok: true, resolvedPath: resolved, realPath };
  }

  const effectiveRoots = input.cwd ? [...rootsList, input.cwd] : rootsList;
  const lexicalHintRoots = expandLexicalRoots(effectiveRoots);
  const rawHints = Array.isArray(input.hintPaths) ? input.hintPaths : [];
  const authorizedHints = rawHints.filter((rawHint) => {
    if (typeof rawHint !== "string" || !rawHint.trim()) return false;
    const expandedHint = expandHome(rawHint.trim());
    return (
      path.isAbsolute(expandedHint) &&
      isLexicallyUnderAuthorizedRoots(expandedHint, effectiveRoots)
    );
  });

  if (!input.cwd && authorizedHints.length === 0) {
    return rawHints.length > 0
      ? { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR }
      : { ok: false, reason: "not_found", error: `未在本地找到路径：${input.targetPath}` };
  }

  const normalizedRel = expanded.replace(/^\.\//, "");
  if (input.cwd) {
    const resolvedCwd = path.resolve(input.cwd);
    const direct = path.resolve(resolvedCwd, normalizedRel);
    if (!isPathInsideOrEqual(direct, resolvedCwd)) {
      return { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR };
    }
    if (hasEscapingSymlinkAncestor(direct, rootsList)) {
      return { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR };
    }
  }

  const resolved = resolveLocalTargetPathInternal(
    input.targetPath,
    input.cwd,
    authorizedHints,
    lexicalHintRoots,
  );
  if (!resolved) {
    return {
      ok: false,
      reason: "not_found",
      error: `未在本地找到路径：${input.targetPath}`,
    };
  }
  if (!isAuthorizedLocalTarget(resolved, rootsList, policy.userAuthorizedPaths)) {
    return { ok: false, reason: "unauthorized", error: UNAUTHORIZED_TARGET_ERROR };
  }
  const realPath = tryRealpath(resolved);
  if (!realPath) {
    return {
      ok: false,
      reason: "not_found",
      error: `未在本地找到路径：${input.targetPath}`,
    };
  }
  return { ok: true, resolvedPath: resolved, realPath };
}

function toDisplayPath(resolvedPath: string, cwd?: string): string {
  if (cwd) {
    const normCwd = path.resolve(cwd);
    const normResolved = path.resolve(resolvedPath);
    if (normResolved === normCwd) return path.basename(normCwd) || normCwd;
    const prefix = normCwd.endsWith(path.sep) ? normCwd : `${normCwd}${path.sep}`;
    if (normResolved.startsWith(prefix)) {
      return normResolved.slice(prefix.length).replace(/\\/g, "/");
    }
  }
  const home = os.homedir();
  const homePrefix = home.endsWith(path.sep) ? home : `${home}${path.sep}`;
  if (resolvedPath.startsWith(homePrefix)) {
    return `~/${resolvedPath.slice(homePrefix.length)}`;
  }
  return resolvedPath;
}

function readResolvedLocalTarget(
  resolved: string,
  realPath: string,
  input: LocalFileRequest,
  allowedRoots?: Iterable<string>,
): LocalFilePreviewResult {
  const displayPath = toDisplayPath(resolved, input.cwd);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "无法读取该路径信息",
      resolvedPath: resolved,
      displayPath,
    };
  }

  if (stat.isDirectory()) {
    try {
      const dirents = fs.readdirSync(realPath, { withFileTypes: true });
      const entries: LocalFileEntry[] = [];
      const containmentRoots = allowedRoots ? Array.from(allowedRoots) : null;
      for (const dirent of dirents) {
        if (dirent.name === ".DS_Store") continue;
        const fullPath = path.join(resolved, dirent.name);
        const realEntryPath = path.join(realPath, dirent.name);
        let isDirectory = dirent.isDirectory();
        let sizeBytes: number | undefined;
        if (dirent.isFile()) {
          try {
            sizeBytes = fs.statSync(realEntryPath).size;
          } catch {
            // ignore stat error on race
          }
        } else if (dirent.isSymbolicLink()) {
          try {
            const realTarget = tryRealpath(realEntryPath);
            const targetContained =
              realTarget !== null &&
              (containmentRoots
                ? isUnderAuthorizedRoots(realTarget, containmentRoots)
                : isPathInsideOrEqual(realTarget, realPath));
            if (targetContained && realTarget) {
              const targetStat = fs.statSync(realTarget);
              isDirectory = targetStat.isDirectory();
              if (targetStat.isFile()) {
                sizeBytes = targetStat.size;
              }
            }
          } catch {
            // ignore broken symlink
          }
        }
        entries.push({
          name: dirent.name,
          path: fullPath,
          isDirectory,
          sizeBytes,
        });
      }
      entries.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      });

      const truncated = entries.length > MAX_DIR_ENTRIES;
      return {
        ok: true,
        kind: "directory",
        resolvedPath: resolved,
        displayPath,
        entries: truncated ? entries.slice(0, MAX_DIR_ENTRIES) : entries,
        truncated,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "读取目录失败",
        resolvedPath: resolved,
        displayPath,
      };
    }
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      error: "不支持预览特殊文件类型（管道、套接字或设备文件）。",
      resolvedPath: resolved,
      displayPath,
    };
  }

  // Regular file preview
  try {
    const sizeBytes = stat.size;
    const ext = path.extname(resolved).replace(/^\./, "").toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    const language = inferLanguage(resolved);

    // Raster image preview (up to 8 MB, bounded fd read to prevent TOCTOU memory spikes)
    if (mimeType && ext !== "svg") {
      if (sizeBytes <= MAX_IMAGE_BYTES) {
        let fd: number | undefined;
        try {
          fd = fs.openSync(realPath, "r");
          const fstat = fs.fstatSync(fd);
          if (fstat.isFile() && fstat.size <= MAX_IMAGE_BYTES) {
            const limit = MAX_IMAGE_BYTES + 1;
            const chunks: Buffer[] = [];
            let totalBytes = 0;
            const chunkSize = 64 * 1024;
            while (totalBytes < limit) {
              const toRead = Math.min(chunkSize, limit - totalBytes);
              const buf = Buffer.allocUnsafe(toRead);
              const bytesRead = fs.readSync(fd, buf, 0, toRead, totalBytes);
              if (bytesRead <= 0) break;
              chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
              totalBytes += bytesRead;
            }
            if (totalBytes <= MAX_IMAGE_BYTES) {
              const imgBuf = Buffer.concat(chunks, totalBytes);
              return {
                ok: true,
                kind: "file",
                resolvedPath: resolved,
                displayPath,
                sizeBytes: imgBuf.length,
                mimeType,
                imageDataUrl: `data:${mimeType};base64,${imgBuf.toString("base64")}`,
                binary: true,
              };
            }
          }
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
        }
      }
      return {
        ok: true,
        kind: "file",
        resolvedPath: resolved,
        displayPath,
        sizeBytes,
        mimeType,
        binary: true,
      };
    }

    const readLen = Math.min(sizeBytes, MAX_READ_BYTES);
    const buffer = Buffer.alloc(readLen);
    let totalRead = 0;
    const fd = fs.openSync(realPath, "r");
    try {
      while (totalRead < readLen) {
        const bytesRead = fs.readSync(fd, buffer, totalRead, readLen - totalRead, totalRead);
        if (bytesRead <= 0) break;
        totalRead += bytesRead;
      }
    } finally {
      fs.closeSync(fd);
    }

    const rawSlice = buffer.subarray(0, totalRead);
    const binary = hasBinaryNullByte(rawSlice, 8192);

    if (binary) {
      return {
        ok: true,
        kind: "file",
        resolvedPath: resolved,
        displayPath,
        sizeBytes,
        binary: true,
        line: input.line,
        endLine: input.endLine,
      };
    }

    const truncatedByBytes = sizeBytes > MAX_READ_BYTES;
    const textSlice = truncatedByBytes ? trimIncompleteUtf8Tail(rawSlice) : rawSlice;
    const rawText = textSlice.toString("utf8");
    const allLines = rawText.split(/\r?\n/);
    const truncatedByLines = allLines.length > MAX_PREVIEW_LINES;
    const content = truncatedByLines
      ? allLines.slice(0, MAX_PREVIEW_LINES).join("\n")
      : rawText;

    const svgDataUrl =
      ext === "svg" && sizeBytes <= MAX_READ_BYTES
        ? `data:image/svg+xml;base64,${rawSlice.toString("base64")}`
        : undefined;

    return {
      ok: true,
      kind: "file",
      resolvedPath: resolved,
      displayPath,
      sizeBytes,
      lineCount: allLines.length,
      content,
      ...(!truncatedByBytes && !truncatedByLines &&
      Buffer.from(rawText, "utf8").equals(rawSlice) ? { revision: contentRevision(rawSlice) } : {}),
      imageDataUrl: svgDataUrl,
      mimeType,
      language,
      truncated: truncatedByBytes || truncatedByLines,
      binary: false,
      line: input.line,
      endLine: input.endLine,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "读取文件内容失败",
      resolvedPath: resolved,
      displayPath,
    };
  }
}

export function readLocalTarget(input: LocalFileRequest): LocalFilePreviewResult {
  const resolved = resolveLocalTargetPath(input.targetPath, input.cwd, input.hintPaths);
  if (!resolved) {
    return {
      ok: false,
      error: `未在本地找到路径：${input.targetPath}`,
      resolvedPath: input.targetPath,
      displayPath: input.targetPath,
    };
  }
  const realPath = tryRealpath(resolved) ?? resolved;
  return readResolvedLocalTarget(resolved, realPath, input);
}

export function readAuthorizedLocalTarget(
  input: LocalFileRequest,
  policy: LocalTargetAuthPolicy,
): LocalFilePreviewResult {
  const resolution = resolveAuthorizedLocalTarget(input, policy, "read");
  if (!resolution.ok) {
    return {
      ok: false,
      error: resolution.error,
      resolvedPath: "",
      displayPath: "",
    };
  }
  return readResolvedLocalTarget(
    resolution.resolvedPath,
    resolution.realPath,
    input,
    policy.authorizedRoots,
  );
}

const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_SEARCH_RESULTS = 160;
const RG_CANDIDATES = ["rg", "/opt/homebrew/bin/rg", "/usr/local/bin/rg"];

function contentRevision(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Reads a bounded, stable version immediately before replacing a regular file. */
function readRevision(filePath: string): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.size > MAX_WRITE_BYTES) return null;
    const bytes = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    const after = fs.statSync(filePath);
    if (offset !== before.size || after.size !== before.size || after.dev !== before.dev ||
        after.ino !== before.ino || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      return null;
    }
    return contentRevision(bytes.subarray(0, offset));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function writeLocalFile(input: LocalFileWriteRequest): LocalFileWriteResult {
  if (typeof input.content !== "string") {
    return {
      ok: false,
      error: "文件内容必须是文本字符串。",
    };
  }
  if (!input.cwd || typeof input.cwd !== "string" || !input.cwd.trim()) {
    return {
      ok: false,
      error: "保存文件需要指定有效的工作区目录。",
    };
  }

  const resolvedCwd = path.resolve(input.cwd);
  let realCwd: string;
  try {
    const cwdStat = fs.statSync(resolvedCwd);
    if (!cwdStat.isDirectory()) {
      return {
        ok: false,
        error: "指定的工作区路径不是有效目录。",
      };
    }
    realCwd = fs.realpathSync(resolvedCwd);
  } catch {
    return {
      ok: false,
      error: `工作区目录不存在：${input.cwd}`,
    };
  }

  if (typeof input.targetPath !== "string" || !input.targetPath.trim() || input.targetPath.includes("\0")) {
    return {
      ok: false,
      error: "安全限制：目标文件路径无效。",
    };
  }

  // Strictly resolve against cwd BEFORE probing the filesystem to avoid existence
  // oracles outside cwd and prevent fuzzy subdirectory searches from overwriting a
  // different file of the same name.
  const cleanedTarget = expandHome(input.targetPath.trim().replace(/^file:\/\//i, ""));
  const directCandidate = path.isAbsolute(cleanedTarget)
    ? path.resolve(cleanedTarget)
    : path.resolve(resolvedCwd, cleanedTarget.replace(/^\.\//, ""));
  const lexicallyContained =
    isPathStrictlyInside(directCandidate, resolvedCwd) ||
    isPathStrictlyInside(directCandidate, realCwd);
  if (!lexicallyContained) {
    return {
      ok: false,
      error: "安全限制：仅允许在当前工作区目录内保存文件，工作区外文件请使用外部编辑器修改。",
    };
  }

  const resolved = directCandidate;
  if (!safeExists(resolved)) {
    return {
      ok: false,
      error: `未找到目标文件：${input.targetPath}`,
    };
  }

  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      return {
        ok: false,
        resolvedPath: resolved,
        error: "仅支持保存普通文本文件，无法覆盖目录。",
      };
    }

    const realTarget = fs.realpathSync(resolved);
    if (!isPathStrictlyInside(realTarget, realCwd)) {
      return {
        ok: false,
        resolvedPath: resolved,
        error: "安全限制：仅允许在当前工作区目录内保存文件，工作区外文件请使用外部编辑器修改。",
      };
    }

    // Refuse to overwrite binary or raster image files via the text editor
    const ext = path.extname(realTarget).replace(/^\./, "").toLowerCase();
    if (IMAGE_MIME_BY_EXT[ext] && ext !== "svg") {
      return {
        ok: false,
        resolvedPath: resolved,
        error: "目标文件为二进制图片，禁止通过文本编辑器覆写。",
      };
    }

    if (input.content.includes("\0")) {
      return {
        ok: false,
        resolvedPath: resolved,
        error: "待保存内容包含二进制空字节 (NUL)，已阻止写入。",
      };
    }

    const inspectLen = Math.min(stat.size, 8192);
    if (inspectLen > 0) {
      const sample = Buffer.alloc(inspectLen);
      let readTotal = 0;
      const checkFd = fs.openSync(realTarget, "r");
      try {
        while (readTotal < inspectLen) {
          const n = fs.readSync(checkFd, sample, readTotal, inspectLen - readTotal, readTotal);
          if (n <= 0) break;
          readTotal += n;
        }
      } finally {
        fs.closeSync(checkFd);
      }
      if (hasBinaryNullByte(sample.subarray(0, readTotal), 8192)) {
        return {
          ok: false,
          resolvedPath: resolved,
          error: "检测到目标文件为二进制文件，禁止通过文本编辑器覆写。",
        };
      }
    }

    const buf = Buffer.from(input.content, "utf8");
    if (buf.byteLength > MAX_WRITE_BYTES) {
      return {
        ok: false,
        resolvedPath: resolved,
        error: "文件内容超过 2MB 上限，请使用外部编辑器修改。",
      };
    }

    if (typeof input.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedRevision)) {
      return { ok: false, resolvedPath: resolved, error: "缺少可验证的文件版本，请重开文件后保存。" };
    }

    // Check the revision immediately before atomic replacement, not just before writing the temp file.
    const tmpPath = `${realTarget}.${process.pid}.${randomUUID().slice(0, 8)}.orch.tmp`;
    const fileMode = stat.mode & 0o777;
    let writeFd: number | null = null;
    try {
      writeFd = fs.openSync(tmpPath, "w", fileMode || 0o644);
      let written = 0;
      while (written < buf.length) {
        written += fs.writeSync(writeFd, buf, written, buf.length - written);
      }
      try {
        fs.fsyncSync(writeFd);
      } catch {
        // ignore fsync unsupported
      }
      fs.closeSync(writeFd);
      writeFd = null;
      if (
        fs.realpathSync(resolved) !== realTarget ||
        readRevision(realTarget) !== input.expectedRevision
      ) {
        fs.rmSync(tmpPath, { force: true });
        return {
          ok: false,
          conflict: true,
          resolvedPath: resolved,
          error: "磁盘文件已变化，未覆盖。草稿已保留，请先核对磁盘版本。",
        };
      }
      // open(mode) is still masked by umask; restore the original mode before replace.
      fs.chmodSync(tmpPath, fileMode || 0o644);
      fs.renameSync(tmpPath, realTarget);
    } catch (writeErr) {
      if (writeFd !== null) {
        try {
          fs.closeSync(writeFd);
        } catch {
          // ignore
        }
      }
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      throw writeErr;
    }

    return {
      ok: true,
      resolvedPath: resolved,
      sizeBytes: buf.byteLength,
      lineCount: input.content.split(/\r?\n/).length,
      revision: contentRevision(buf),
    };
  } catch (error) {
    return {
      ok: false,
      resolvedPath: resolved,
      error: error instanceof Error ? error.message : "保存文件失败",
    };
  }
}

function byteOffsetToUtf16Column(lineText: string, byteOffset: number): number {
  if (byteOffset <= 0) return 1;
  const lineBuf = Buffer.from(lineText, "utf8");
  if (byteOffset >= lineBuf.length) return lineText.length + 1;
  return lineBuf.subarray(0, byteOffset).toString("utf8").length + 1;
}

export interface RipgrepSearchOptions {
  candidates?: string[];
  timeoutMs?: number;
  killGraceMs?: number;
}

export async function searchWithRipgrep(
  cwd: string,
  query: string,
  caseSensitive: boolean,
  maxResults: number,
  options?: RipgrepSearchOptions,
): Promise<WorkspaceSearchResult | null> {
  const resolvedCwd = path.resolve(cwd);
  const candidates =
    options?.candidates ?? RG_CANDIDATES.filter((bin) => bin === "rg" || safeExists(bin));
  const args = [
    "--json",
    "--fixed-strings",
    "--line-number",
    "--column",
    "--max-count",
    "20",
    "--max-filesize",
    "512K",
    "--no-heading",
  ];
  if (!caseSensitive) {
    args.push("--ignore-case");
  }
  for (const dir of IGNORED_DIRS) {
    args.push("--glob", `!${dir}/**`);
  }
  args.push("--", query, ".");

  const MAX_RG_STDOUT_BYTES = 12 * 1024 * 1024;
  const RG_TIMEOUT_MS = options?.timeoutMs ?? 8_000;
  const RG_KILL_GRACE_MS = options?.killGraceMs ?? 250;

  for (const bin of candidates) {
    const result = await new Promise<{
      available: boolean;
      matches: WorkspaceSearchMatch[];
      truncated: boolean;
    }>((resolve) => {
      const matches: WorkspaceSearchMatch[] = [];
      let truncated = false;
      let earlyStopped = false;
      let timedOut = false;
      let spawnFailedEnoent = false;
      let receivedBytes = 0;
      let settled = false;
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;

      const clearAllTimers = () => {
        clearTimeout(timer);
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = null;
        }
        if (settleTimer) {
          clearTimeout(settleTimer);
          settleTimer = null;
        }
      };

      const finish = (available: boolean) => {
        if (settled) return;
        settled = true;
        clearAllTimers();
        resolve({ available, matches, truncated });
      };

      const child = spawn(bin, args, {
        cwd: resolvedCwd,
        stdio: ["ignore", "pipe", "ignore"],
      });

      const stopChild = () => {
        if (earlyStopped) return;
        earlyStopped = true;
        try {
          child.stdout?.destroy();
        } catch {
          // ignore
        }
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        killTimer = setTimeout(() => {
          killTimer = null;
          if (settled) return;
          try {
            if (child.exitCode === null && child.signalCode === null) {
              child.kill("SIGKILL");
            }
          } catch {
            // ignore
          }
          settleTimer = setTimeout(() => {
            settleTimer = null;
            if (!settled) {
              finish(true);
            }
          }, RG_KILL_GRACE_MS);
          settleTimer.unref();
        }, RG_KILL_GRACE_MS);
        killTimer.unref();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        truncated = true;
        stopChild();
      }, RG_TIMEOUT_MS);
      timer.unref();

      const decoder = new StringDecoder("utf8");
      let pendingLine = "";

      const processLine = (rawLine: string) => {
        if (!rawLine.trim()) return;
        try {
          const parsed = JSON.parse(rawLine) as {
            type?: string;
            data?: {
              path?: { text?: string };
              lines?: { text?: string };
              line_number?: number;
              submatches?: Array<{ start?: number }>;
            };
          };
          if (parsed.type !== "match" || !parsed.data?.path?.text) return;
          if (matches.length >= maxResults) {
            truncated = true;
            stopChild();
            return;
          }
          const rel = parsed.data.path.text.replace(/^\.\//, "");
          const fullPath = path.resolve(resolvedCwd, rel);
          if (!isPathInsideOrEqual(fullPath, resolvedCwd)) return;
          const rawLineText = (parsed.data.lines?.text ?? "").replace(/\r?\n$/, "");
          const byteStart = parsed.data.submatches?.[0]?.start ?? 0;
          const col = byteOffsetToUtf16Column(rawLineText, byteStart);
          matches.push({
            filePath: fullPath,
            relativePath: rel.replace(/\\/g, "/"),
            line: parsed.data.line_number ?? 1,
            column: col,
            preview: rawLineText.slice(0, 240),
          });
        } catch {
          // Ignore malformed JSON line
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        if (earlyStopped) return;
        receivedBytes += chunk.length;
        const text = decoder.write(chunk);
        pendingLine += text;
        let nlIdx = pendingLine.indexOf("\n");
        while (nlIdx !== -1) {
          const line = pendingLine.slice(0, nlIdx);
          pendingLine = pendingLine.slice(nlIdx + 1);
          processLine(line);
          if (earlyStopped) return;
          nlIdx = pendingLine.indexOf("\n");
        }
        if (receivedBytes >= MAX_RG_STDOUT_BYTES) {
          truncated = true;
          stopChild();
        }
      });

      child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") {
          spawnFailedEnoent = true;
        }
        finish(false);
      });

      child.on("close", (code) => {
        if (spawnFailedEnoent) {
          finish(false);
          return;
        }
        if (!earlyStopped) {
          pendingLine += decoder.end();
          if (pendingLine.trim()) {
            processLine(pendingLine);
          }
        }
        // Exit code 0 = matches found; 1 = no matches; 2 = partial matches (e.g. permission denied on some dir)
        if (earlyStopped || timedOut || code === 0 || code === 1 || matches.length > 0) {
          finish(true);
        } else {
          finish(false);
        }
      });
    });

    if (!result.available) continue;

    return {
      ok: true,
      matches: result.matches,
      truncated: result.truncated,
      engine: "rg",
    };
  }

  return null;
}

export async function searchWithNodeFallback(
  cwd: string,
  query: string,
  caseSensitive: boolean,
  maxResults: number,
): Promise<WorkspaceSearchResult> {
  const root = path.resolve(cwd);
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: WorkspaceSearchMatch[] = [];
  let reachedMaxResults = false;
  let perFileTruncated = false;
  const queue: string[] = [root];
  let queueIdx = 0;
  let visitedFiles = 0;
  const MAX_VISITED_FILES = 4000;
  const MAX_MATCHES_PER_FILE = 20;

  while (queueIdx < queue.length && !reachedMaxResults && visitedFiles < MAX_VISITED_FILES) {
    const dir = queue[queueIdx++]!;
    let dirents: fs.Dirent[];
    try {
      dirents = (await fsp.readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (reachedMaxResults || visitedFiles >= MAX_VISITED_FILES) break;
      const fullPath = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (!IGNORED_DIRS.has(dirent.name) && dirent.name !== ".DS_Store") {
          queue.push(fullPath);
        }
        continue;
      }
      if (!dirent.isFile()) continue;
      visitedFiles += 1;

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(fullPath);
      } catch {
        continue;
      }
      if (stat.size === 0 || stat.size > MAX_SEARCH_FILE_BYTES) continue;

      let buf: Buffer;
      try {
        buf = await fsp.readFile(fullPath);
      } catch {
        continue;
      }

      if (hasBinaryNullByte(buf, 4096)) continue;

      const text = buf.toString("utf8");
      const lines = text.split(/\r?\n/);
      const relPath = path.relative(root, fullPath).replace(/\\/g, "/");
      let fileMatches = 0;

      for (let idx = 0; idx < lines.length; idx += 1) {
        const lineText = lines[idx];
        const haystack = caseSensitive ? lineText : lineText.toLowerCase();
        const colIdx = haystack.indexOf(needle);
        if (colIdx >= 0) {
          if (fileMatches >= MAX_MATCHES_PER_FILE) {
            perFileTruncated = true;
            break;
          }
          if (matches.length >= maxResults) {
            reachedMaxResults = true;
            break;
          }
          matches.push({
            filePath: fullPath,
            relativePath: relPath,
            line: idx + 1,
            column: colIdx + 1,
            preview: lineText.slice(0, 240),
          });
          fileMatches += 1;
        }
      }
    }
  }

  return {
    ok: true,
    matches,
    truncated: reachedMaxResults || perFileTruncated || visitedFiles >= MAX_VISITED_FILES,
    engine: "node",
  };
}

export async function searchWorkspaceContent(
  input: WorkspaceSearchRequest,
): Promise<WorkspaceSearchResult> {
  if (typeof input.query !== "string" || typeof input.cwd !== "string") {
    return { ok: false, matches: [], error: "无效的搜索参数。" };
  }
  const query = input.query.trim();
  if (!query) {
    return { ok: true, matches: [] };
  }
  const cwd = path.resolve(input.cwd);
  try {
    if (!fs.statSync(cwd).isDirectory()) {
      return { ok: false, matches: [], error: `工作区路径不是有效目录：${input.cwd}` };
    }
  } catch {
    return { ok: false, matches: [], error: `工作区目录不存在：${input.cwd}` };
  }

  const rawMax =
    typeof input.maxResults === "number" && Number.isFinite(input.maxResults)
      ? Math.floor(input.maxResults)
      : DEFAULT_MAX_SEARCH_RESULTS;
  const maxResults = Math.min(Math.max(rawMax, 1), 500);
  const caseSensitive = Boolean(input.caseSensitive);

  const rgResult = await searchWithRipgrep(cwd, query, caseSensitive, maxResults);
  if (rgResult) return rgResult;

  return searchWithNodeFallback(cwd, query, caseSensitive, maxResults);
}
