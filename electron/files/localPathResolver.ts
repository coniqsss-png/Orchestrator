import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  LocalFileEntry,
  LocalFilePreviewResult,
  LocalFileRequest,
} from "../../shared/types";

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

function collectSubRootsFromHints(hintPaths: string[] | undefined, cwd?: string): string[] {
  if (!hintPaths || hintPaths.length === 0) return [];
  const roots: string[] = [];
  const seen = new Set<string>();
  const normalizedCwd = cwd ? path.resolve(cwd) : null;

  for (const rawHint of hintPaths) {
    const expanded = expandHome(rawHint);
    if (!path.isAbsolute(expanded)) continue;

    let cursor = path.dirname(expanded);
    let depth = 0;
    while (cursor && cursor !== path.dirname(cursor) && depth < 8) {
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
  const queue: Array<{ dir: string; depth: number }> = [{ dir: baseDir, depth: 0 }];
  let visited = 0;

  while (queue.length > 0 && visited < maxDirsVisited) {
    const current = queue.shift()!;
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
      if (safeExists(candidate)) {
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
 * 2. Direct relative path under `cwd`.
 * 3. Relative path under monorepo sub-roots inferred from sibling `hintPaths` in the same message
 *    (so `src/main.js` next to `/repo/web-vue/src/permission.js` resolves to `/repo/web-vue/src/main.js`).
 * 4. Shallow subdirectory scan inside `cwd` (depth <= 2 for multi-segment, <= 3 for bare filenames).
 */
export function resolveLocalTargetPath(
  rawPath: string,
  cwd?: string,
  hintPaths?: string[],
): string | null {
  const cleaned = rawPath.trim().replace(/^file:\/\//i, "");
  if (!cleaned) return null;

  const expanded = expandHome(cleaned);
  if (path.isAbsolute(expanded)) {
    const normalized = path.normalize(expanded);
    if (safeExists(normalized)) return normalized;
    return null;
  }

  const normalizedRel = expanded.replace(/^\.\//, "");

  // 1. Direct relative to active workspace cwd
  if (cwd) {
    const direct = path.resolve(cwd, normalizedRel);
    if (safeExists(direct)) return direct;
  }

  // 2. Sibling monorepo sub-roots from explicit paths mentioned in the same turn
  const hintRoots = collectSubRootsFromHints(hintPaths, cwd);
  for (const root of hintRoots) {
    const candidate = path.resolve(root, normalizedRel);
    if (safeExists(candidate)) return candidate;
  }

  // 3. Shallow subdirectory scan inside workspace cwd (handles monorepos with frontend/backend folders)
  if (cwd && safeExists(cwd)) {
    const maxDepth = normalizedRel.includes("/") ? 2 : 3;
    const found = searchSubdirectories(path.resolve(cwd), normalizedRel, maxDepth);
    if (found) return found;
  }

  return null;
}

function toDisplayPath(resolvedPath: string, cwd?: string): string {
  if (cwd) {
    const normCwd = path.resolve(cwd);
    const normResolved = path.resolve(resolvedPath);
    if (normResolved === normCwd) return path.basename(normCwd);
    if (normResolved.startsWith(`${normCwd}${path.sep}`)) {
      return normResolved.slice(normCwd.length + 1).replace(/\\/g, "/");
    }
  }
  const home = os.homedir();
  if (resolvedPath.startsWith(`${home}${path.sep}`)) {
    return `~/${resolvedPath.slice(home.length + 1)}`;
  }
  return resolvedPath;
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

  const displayPath = toDisplayPath(resolved, input.cwd);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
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
      const dirents = fs.readdirSync(resolved, { withFileTypes: true });
      const entries: LocalFileEntry[] = [];
      for (const dirent of dirents) {
        if (dirent.name === ".DS_Store") continue;
        const fullPath = path.join(resolved, dirent.name);
        let sizeBytes: number | undefined;
        if (dirent.isFile()) {
          try {
            sizeBytes = fs.statSync(fullPath).size;
          } catch {
            // ignore stat error on broken symlink
          }
        }
        entries.push({
          name: dirent.name,
          path: fullPath,
          isDirectory: dirent.isDirectory(),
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

  // Regular file preview
  try {
    const sizeBytes = stat.size;
    const ext = path.extname(resolved).replace(/^\./, "").toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    const language = inferLanguage(resolved);

    // Raster image preview (up to 8 MB)
    if (mimeType && ext !== "svg") {
      if (sizeBytes <= MAX_IMAGE_BYTES) {
        const imgBuf = fs.readFileSync(resolved);
        return {
          ok: true,
          kind: "file",
          resolvedPath: resolved,
          displayPath,
          sizeBytes,
          mimeType,
          imageDataUrl: `data:${mimeType};base64,${imgBuf.toString("base64")}`,
          binary: true,
        };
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
    const fd = fs.openSync(resolved, "r");
    try {
      if (readLen > 0) {
        fs.readSync(fd, buffer, 0, readLen, 0);
      }
    } finally {
      fs.closeSync(fd);
    }

    // Detect binary files by inspecting first 8KB for NUL bytes
    const sampleLen = Math.min(readLen, 8192);
    let binary = false;
    for (let i = 0; i < sampleLen; i += 1) {
      if (buffer[i] === 0) {
        binary = true;
        break;
      }
    }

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

    const rawText = buffer.toString("utf8");
    const allLines = rawText.split(/\r?\n/);
    const truncatedByBytes = sizeBytes > MAX_READ_BYTES;
    const truncatedByLines = allLines.length > MAX_PREVIEW_LINES;
    const content = truncatedByLines
      ? allLines.slice(0, MAX_PREVIEW_LINES).join("\n")
      : rawText;

    const svgDataUrl =
      ext === "svg" && sizeBytes <= MAX_READ_BYTES
        ? `data:image/svg+xml;base64,${buffer.toString("base64")}`
        : undefined;

    return {
      ok: true,
      kind: "file",
      resolvedPath: resolved,
      displayPath,
      sizeBytes,
      lineCount: allLines.length,
      content,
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
