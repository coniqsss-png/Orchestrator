export interface ParsedFileLinkTarget {
  raw: string;
  path: string;
  line?: number;
  endLine?: number;
  isDirectoryHint: boolean;
}

export type ParsedMarkdownLink =
  | { kind: "external"; url: string }
  | { kind: "file"; target: ParsedFileLinkTarget };

const KNOWN_FILE_EXTENSIONS = new Set([
  // Web / JS / TS
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "vue",
  "svelte",
  "astro",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "styl",
  // Backend / Systems
  "py",
  "pyi",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "scala",
  "swift",
  "m",
  "mm",
  "c",
  "cc",
  "cpp",
  "cxx",
  "h",
  "hpp",
  "cs",
  "rb",
  "php",
  "lua",
  "dart",
  "ex",
  "exs",
  "erl",
  "zig",
  "nim",
  "r",
  // Data / Config / Schema / Docs
  "json",
  "jsonc",
  "json5",
  "yml",
  "yaml",
  "toml",
  "xml",
  "plist",
  "ini",
  "conf",
  "cfg",
  "properties",
  "env",
  "sql",
  "prisma",
  "graphql",
  "gql",
  "proto",
  "gradle",
  "cmake",
  "tf",
  "tfvars",
  "hcl",
  "md",
  "mdx",
  "txt",
  "rst",
  "csv",
  "tsv",
  "lock",
  // Shell / Scripts
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "cmd",
  // Assets
  "svg",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "ico",
  "pdf",
]);

/** Extensions that commonly collide with JS member access (e.g. `console.log`, `process.env`) when bare. */
const PATH_REQUIRED_EXTENSIONS = new Set(["log", "out", "pid", "tmp", "bak", "map", "min"]);

const KNOWN_BARE_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "procfile",
  "gemfile",
  "rakefile",
  "podfile",
  "vagrantfile",
  "jenkinsfile",
  "brewfile",
  "justfile",
  "cmakelists.txt",
  "agents.md",
  "claude.md",
  "readme",
  "readme.md",
  "license",
  "license.md",
  "changelog.md",
  "package.json",
  "tsconfig.json",
  "vite.config.ts",
  "vite.config.js",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "nuxt.config.ts",
  "vue.config.js",
  "pom.xml",
  ".env",
  ".env.local",
  ".env.development",
  ".env.production",
  ".env.example",
  ".gitignore",
  ".gitattributes",
  ".npmrc",
  ".nvmrc",
  ".prettierrc",
  ".eslintrc",
  ".editorconfig",
  ".dockerignore",
]);

const KNOWN_DIR_ROOTS = new Set([
  "src",
  "app",
  "apps",
  "lib",
  "libs",
  "pkg",
  "pkgs",
  "packages",
  "electron",
  "shared",
  "server",
  "client",
  "web",
  "frontend",
  "backend",
  "api",
  "apis",
  "cmd",
  "internal",
  "config",
  "configs",
  "scripts",
  "test",
  "tests",
  "spec",
  "specs",
  "e2e",
  "docs",
  "doc",
  "public",
  "assets",
  "static",
  "styles",
  "style",
  "components",
  "views",
  "pages",
  "layouts",
  "store",
  "stores",
  "state",
  "utils",
  "util",
  "helpers",
  "hooks",
  "composables",
  "services",
  "service",
  "models",
  "model",
  "entities",
  "entity",
  "mapper",
  "mappers",
  "dao",
  "repository",
  "repositories",
  "controller",
  "controllers",
  "routes",
  "router",
  "modules",
  "plugins",
  "middleware",
  "middlewares",
  "migrations",
  "migration",
  "prisma",
  "supabase",
  "docker",
  "deploy",
  "infra",
  "k8s",
  "helm",
  "bin",
  "dist",
  "out",
  "build",
  "resources",
  "templates",
  "locales",
  "i18n",
  "types",
  "common",
  "core",
  ".github",
  ".vscode",
  ".orchestrator",
  ".claude",
  ".cursor",
]);

const ABSOLUTE_OS_ROOTS = [
  "/Users/",
  "/home/",
  "/Applications/",
  "/opt/",
  "/etc/",
  "/var/",
  "/tmp/",
  "/Volumes/",
  "/System/",
  "/Library/",
  "/usr/",
  "/private/",
];

const MIME_TOP_TYPES = new Set([
  "application",
  "text",
  "image",
  "audio",
  "video",
  "font",
  "multipart",
  "message",
]);

const JS_OBJECT_PREFIXES = new Set([
  "console",
  "process",
  "window",
  "document",
  "global",
  "globalThis",
  "this",
  "self",
  "object",
  "array",
  "math",
  "json",
  "date",
  "number",
  "string",
  "promise",
  "symbol",
  "reflect",
  "proxy",
  "error",
  "req",
  "res",
  "ctx",
  "err",
  "vue",
  "react",
  "router",
  "store",
  "axios",
  "fs",
  "path",
  "os",
]);

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Strips trailing line/column locators (`#L10`, `#L10-L25`, `:10`, `:10:4`, `:10-25`)
 * from a file path and returns clean path + optional line range.
 */
export function splitPathAndLine(rawInput: string): {
  cleanPath: string;
  line?: number;
  endLine?: number;
} {
  let text = rawInput.trim();
  let line: number | undefined;
  let endLine: number | undefined;

  // Fragment style: #L10, #L10-L25, #L10C2-L25C8, #10-25
  const hashMatch = /#L?(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(text);
  if (hashMatch) {
    const start = Number.parseInt(hashMatch[1], 10);
    const end = hashMatch[2] ? Number.parseInt(hashMatch[2], 10) : undefined;
    if (Number.isFinite(start) && start > 0) {
      line = start;
      if (end !== undefined && Number.isFinite(end) && end >= start) {
        endLine = end;
      }
      text = text.slice(0, hashMatch.index);
    }
  } else {
    // Colon style: :10, :10:4, :10-25 (avoid Windows drive letter C:\)
    const colonMatch = /:(\d+)(?::(\d+)|-(\d+))?$/.exec(text);
    if (colonMatch && colonMatch.index > 1) {
      const start = Number.parseInt(colonMatch[1], 10);
      const end = colonMatch[3] ? Number.parseInt(colonMatch[3], 10) : undefined;
      if (Number.isFinite(start) && start > 0) {
        line = start;
        if (end !== undefined && Number.isFinite(end) && end >= start) {
          endLine = end;
        }
        text = text.slice(0, colonMatch.index);
      }
    }
  }

  return { cleanPath: text, line, endLine };
}

function getFileExtension(filePath: string): string | null {
  const base = filePath.split("/").pop() ?? "";
  if (!base || base === "." || base === "..") return null;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return null;
  return base.slice(dotIdx + 1).toLowerCase();
}

function looksLikeDirectoryPath(cleanPath: string): boolean {
  if (cleanPath.endsWith("/")) return true;
  const base = cleanPath.split("/").pop() ?? "";
  if (!base) return true;
  if (KNOWN_BARE_FILENAMES.has(base.toLowerCase())) return false;
  const ext = getFileExtension(cleanPath);
  return !ext || !KNOWN_FILE_EXTENSIONS.has(ext);
}

/**
 * Parses a markdown `[label](href)` destination into either an external web link
 * or a clickable local file/folder target. Rejects unsafe schemes (`javascript:`, `data:`).
 */
export function parseMarkdownLinkTarget(rawHref: string): ParsedMarkdownLink | null {
  let href = rawHref.trim();
  if (!href) return null;

  // Strip optional angle brackets `[label](<path with spaces>)`
  if (href.startsWith("<") && href.endsWith(">") && href.length > 2) {
    href = href.slice(1, -1).trim();
  }

  // Strip optional markdown link title `[label](url "title")`
  const titleMatch = /^(\S+)\s+["'][^"']*["']$/.exec(href);
  if (titleMatch) {
    href = titleMatch[1];
  }

  if (/^(?:https?:|mailto:)/i.test(href)) {
    return { kind: "external", url: href };
  }

  // Reject unsafe or non-file URI schemes (javascript:, data:, blob:, tel:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) && !/^file:\/\//i.test(href)) {
    return null;
  }

  // Anchor-only link within page
  if (href.startsWith("#")) return null;

  let normalized = href;
  if (/^file:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^file:\/\/(?:localhost)?/i, "");
    const { cleanPath, line, endLine } = splitPathAndLine(normalized);
    const decoded = safeDecodeUriComponent(cleanPath);
    if (!decoded) return null;
    return {
      kind: "file",
      target: {
        raw: rawHref,
        path: decoded,
        line,
        endLine,
        isDirectoryHint: looksLikeDirectoryPath(decoded),
      },
    };
  }

  const { cleanPath, line, endLine } = splitPathAndLine(normalized);
  const decoded = safeDecodeUriComponent(cleanPath);
  if (!decoded) return null;

  // Explicit absolute/home/relative paths in markdown links are always treated as local file links
  if (
    decoded.startsWith("/") ||
    decoded.startsWith("~/") ||
    decoded.startsWith("./") ||
    decoded.startsWith("../") ||
    decoded.includes("/") ||
    Boolean(getFileExtension(decoded)) ||
    KNOWN_BARE_FILENAMES.has(decoded.toLowerCase())
  ) {
    return {
      kind: "file",
      target: {
        raw: rawHref,
        path: decoded,
        line,
        endLine,
        isDirectoryHint: looksLikeDirectoryPath(decoded),
      },
    };
  }

  return null;
}

/**
 * Determines whether an inline-code span (e.g. `` `src/main.js` ``, `` `src/views` ``,
 * `` `~/.dsh/profiles/headless/cordis.yml` ``) represents a clickable local file or directory path.
 * Carefully filters out URLs, CLI commands, MIME types, JS member expressions, and slash-pairs.
 */
export function parseInlineCodeFilePath(rawCode: string): ParsedFileLinkTarget | null {
  const trimmed = rawCode.trim();
  if (!trimmed || trimmed.length > 260) return null;

  // Reject whitespace (shell commands like `npm run build`), brackets, quotes, wildcards
  if (/[\s"'`<>|*?;$(){}[\]\\=]/.test(trimmed)) return null;

  // Reject URLs, emails, scoped npm packages without file extensions, CLI flags
  if (/^(?:https?:|mailto:|file:|ws:|wss:|ssh:|git@|--?)/i.test(trimmed)) return null;
  if (trimmed.startsWith("@")) return null;

  const { cleanPath, line, endLine } = splitPathAndLine(trimmed);
  if (!cleanPath || cleanPath === "/" || cleanPath === "." || cleanPath === "..") return null;

  // Strip trailing slash for segment analysis (while preserving directory hint)
  const hadTrailingSlash = cleanPath.endsWith("/");
  const noTrailing = hadTrailingSlash ? cleanPath.replace(/\/+$/, "") : cleanPath;
  if (!noTrailing) return null;

  // 1. Home path: ~/...
  if (cleanPath.startsWith("~/")) {
    return {
      raw: rawCode,
      path: cleanPath,
      line,
      endLine,
      isDirectoryHint: looksLikeDirectoryPath(cleanPath),
    };
  }

  // 2. Explicit relative path: ./... or ../...
  if (cleanPath.startsWith("./") || cleanPath.startsWith("../")) {
    return {
      raw: rawCode,
      path: cleanPath,
      line,
      endLine,
      isDirectoryHint: looksLikeDirectoryPath(cleanPath),
    };
  }

  // 3. Absolute Unix path: must start with known OS root (avoid HTTP routes like `/api/orders` or `/login`)
  if (cleanPath.startsWith("/")) {
    const isOsRoot = ABSOLUTE_OS_ROOTS.some((root) => cleanPath.startsWith(root));
    if (!isOsRoot) return null;
    return {
      raw: rawCode,
      path: cleanPath,
      line,
      endLine,
      isDirectoryHint: looksLikeDirectoryPath(cleanPath),
    };
  }

  // 4. Multi-segment relative path: e.g. `src/main.js`, `src/views`, `src/router/index.js`
  if (noTrailing.includes("/")) {
    const segments = noTrailing.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    // Reject paths with non-path characters or double slashes
    if (noTrailing.includes("//")) return null;
    if (!segments.every((seg) => /^[A-Za-z0-9._+-]+$/.test(seg))) return null;

    // Reject pure numeric dates/ratios like `2026/12/01` or `3/4`
    if (segments.every((seg) => /^\d+$/.test(seg))) return null;

    // Reject MIME types like `application/json`, `text/plain`, `image/png`
    if (segments.length === 2 && MIME_TOP_TYPES.has(segments[0].toLowerCase())) {
      return null;
    }

    const lastSeg = segments[segments.length - 1];
    const ext = getFileExtension(lastSeg);
    const hasKnownFileExt = Boolean(
      ext && (KNOWN_FILE_EXTENSIONS.has(ext) || PATH_REQUIRED_EXTENSIONS.has(ext)),
    );
    const isKnownFileName = KNOWN_BARE_FILENAMES.has(lastSeg.toLowerCase());

    if (hasKnownFileExt || isKnownFileName || hadTrailingSlash || line !== undefined) {
      return {
        raw: rawCode,
        path: cleanPath,
        line,
        endLine,
        isDirectoryHint: hadTrailingSlash || (!hasKnownFileExt && !isKnownFileName),
      };
    }

    // Multi-segment directory path without extension (e.g. `src/views`, `src/api`, `src/store/modules`)
    const firstLower = segments[0].toLowerCase();
    // Reject ALL-CAPS slash pairs like `CI/CD`, `UI/UX`, `GET/POST`, `CPU/GPU`, `I/O`
    if (segments.every((seg) => /^[A-Z0-9_-]{1,8}$/.test(seg))) return null;

    if (
      segments.length >= 3 ||
      KNOWN_DIR_ROOTS.has(firstLower) ||
      KNOWN_DIR_ROOTS.has(segments[1].toLowerCase()) ||
      segments[0].includes("-") ||
      segments[0].includes("_")
    ) {
      return {
        raw: rawCode,
        path: cleanPath,
        line,
        endLine: endLine,
        isDirectoryHint: true,
      };
    }

    return null;
  }

  // 5. Bare single-segment filename: e.g. `package.json`, `Dockerfile`, `permission.js`, `AGENTS.md`
  const lower = noTrailing.toLowerCase();
  if (KNOWN_BARE_FILENAMES.has(lower)) {
    return {
      raw: rawCode,
      path: noTrailing,
      line,
      endLine,
      isDirectoryHint: false,
    };
  }

  const ext = getFileExtension(noTrailing);
  if (ext && KNOWN_FILE_EXTENSIONS.has(ext)) {
    const stem = noTrailing.slice(0, -(ext.length + 1));
    if (!stem) return null;
    // Reject common JS member access patterns like `process.env`, `res.json`, `ctx.state`, `Vue.use`
    const firstPart = stem.split(".")[0]?.toLowerCase() ?? "";
    if (JS_OBJECT_PREFIXES.has(firstPart)) {
      return null;
    }
    // Reject version strings like `v1.2` or `3.14`
    if (/^v?\d+(?:\.\d+)*$/i.test(noTrailing)) return null;

    return {
      raw: rawCode,
      path: noTrailing,
      line,
      endLine,
      isDirectoryHint: false,
    };
  }

  return null;
}

/**
 * Extracts explicit absolute file paths referenced anywhere in a markdown message
 * so relative inline paths (like `src/main.js` inside a monorepo subpackage) can
 * resolve against the same subproject root automatically.
 */
export function extractHintPathsFromMarkdown(markdown: string): string[] {
  const hints = new Set<string>();
  const linkRegex = /\[[^\]\n]+\]\(([^)\n]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(markdown)) !== null) {
    const parsed = parseMarkdownLinkTarget(match[1]);
    if (parsed?.kind === "file" && parsed.target.path.startsWith("/")) {
      hints.add(parsed.target.path);
      if (hints.size >= 16) break;
    }
  }
  return Array.from(hints);
}

/**
 * Cleans and shortens a file link display label for crisp inline reading while
 * preserving the full resolved path in the hover tooltip.
 */
export function formatFileLinkLabel(rawLabel: string, targetPath: string, cwd?: string): string {
  let label = rawLabel.trim();
  // Unwrap backticks or bold markers inside link text like [`src/main.js`](...)
  if (label.startsWith("**") && label.endsWith("**") && label.length > 4) {
    label = label.slice(2, -2).trim();
  }
  if (label.startsWith("`") && label.endsWith("`") && label.length > 2) {
    label = label.slice(1, -1).trim();
  }

  // If the author wrote the full absolute path as the label, shorten relative to cwd
  if (cwd && label.startsWith(cwd)) {
    const rel = label.slice(cwd.length).replace(/^\/+/, "");
    if (rel) return rel;
  }

  if (!label) {
    if (cwd && targetPath.startsWith(cwd)) {
      const rel = targetPath.slice(cwd.length).replace(/^\/+/, "");
      if (rel) return rel;
    }
    return targetPath.split("/").pop() || targetPath;
  }

  return label;
}
