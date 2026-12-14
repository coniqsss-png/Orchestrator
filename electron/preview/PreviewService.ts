import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type {
  PreviewTarget,
  PreviewWorkspaceState,
} from "../../shared/types";
import { buildAugmentedPath } from "../agents/types";

const MAX_LOG_ENTRIES = 300;
const MAX_LOG_LINE_CHARS = 4_000;

const ANSI_ESCAPE_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

export function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  const noOsc = input.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
  return noOsc.replace(ANSI_ESCAPE_PATTERN, "");
}

function isPathInsideOrEqual(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
}

export function extractLocalPreviewUrl(rawLine: string): string | null {
  const clean = stripAnsi(rawLine);
  const matches = clean.match(
    /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d{2,5})(?:\/[^\s"'`<>)\]]*)?/gi,
  );
  if (!matches || matches.length === 0) return null;

  const normalize = (url: string): string =>
    url
      .replace(/[,.;:]+$/, "")
      .replace("://0.0.0.0:", "://localhost:")
      .replace("://[::1]:", "://localhost:");

  // Prefer loopback URLs over LAN IP addresses
  const loopback = matches.find((url) =>
    /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):/i.test(url),
  );
  return normalize(loopback ?? matches[0]);
}

function detectPackageManager(targetDir: string, workspaceRoot: string): "pnpm" | "yarn" | "bun" | "npm" {
  const dirs = [targetDir, workspaceRoot];
  for (const dir of dirs) {
    if (fs.existsSync(path.join(dir, "pnpm-lock.yaml"))) return "pnpm";
    if (fs.existsSync(path.join(dir, "yarn.lock"))) return "yarn";
    if (fs.existsSync(path.join(dir, "bun.lock")) || fs.existsSync(path.join(dir, "bun.lockb"))) {
      return "bun";
    }
  }
  return "npm";
}

function formatRunScript(pm: "pnpm" | "yarn" | "bun" | "npm", scriptName: string): string {
  if (pm === "yarn") return `yarn ${scriptName}`;
  if (pm === "pnpm") return `pnpm ${scriptName}`;
  if (pm === "bun") return `bun run ${scriptName}`;
  return `npm run ${scriptName}`;
}

function detectFramework(deps: Record<string, string>): { name: string; priority: number } {
  if ("next" in deps) return { name: "Next.js", priority: 100 };
  if ("nuxt" in deps) return { name: "Nuxt", priority: 100 };
  if ("vite" in deps && "vue" in deps) return { name: "Vue + Vite", priority: 95 };
  if ("vite" in deps && "react" in deps) return { name: "React + Vite", priority: 95 };
  if ("@sveltejs/kit" in deps || "svelte" in deps) return { name: "Svelte", priority: 90 };
  if ("astro" in deps) return { name: "Astro", priority: 90 };
  if ("vite" in deps && !("electron-vite" in deps)) return { name: "Vite", priority: 88 };
  if ("react-scripts" in deps) return { name: "React", priority: 85 };
  if ("@vue/cli-service" in deps) return { name: "Vue CLI", priority: 85 };
  if ("@angular/core" in deps) return { name: "Angular", priority: 85 };
  if ("electron-vite" in deps) return { name: "Electron Vite", priority: 40 };
  return { name: "Node", priority: 30 };
}

interface PackageJsonShape {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const MAX_PREVIEW_PACKAGE_JSON_BYTES = 256 * 1024;

function readContainedPackageJson(pkgPath: string, realWorkspaceRoot: string): string | null {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(pkgPath);
  } catch {
    return null;
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) return null;

  let realPkg: string;
  try {
    realPkg = fs.realpathSync(pkgPath);
  } catch {
    return null;
  }
  if (!isPathInsideOrEqual(realPkg, realWorkspaceRoot)) return null;

  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = fs.openSync(realPkg, openFlags);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_PREVIEW_PACKAGE_JSON_BYTES) {
      return null;
    }
    const buf = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    if (offset <= 0 || offset > MAX_PREVIEW_PACKAGE_JSON_BYTES) return null;
    return buf.subarray(0, offset).toString("utf8");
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

function inspectPackageDir(
  dir: string,
  workspacePath: string,
  realWorkspaceRoot: string,
): { target: PreviewTarget; priority: number } | null {
  const pkgPath = path.join(dir, "package.json");
  const raw = readContainedPackageJson(pkgPath, realWorkspaceRoot);
  if (raw === null) return null;

  try {
    const pkg = JSON.parse(raw) as PackageJsonShape;
    const scripts = pkg.scripts ?? {};
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };

    const devScriptName = ["dev", "serve", "start", "preview"].find(
      (name) => typeof scripts[name] === "string" && scripts[name].trim().length > 0,
    );
    const buildScriptName =
      typeof scripts.build === "string" && scripts.build.trim().length > 0 ? "build" : undefined;

    if (!devScriptName && !buildScriptName) return null;

    const pm = detectPackageManager(dir, workspacePath);
    const framework = detectFramework(deps);
    const relativeCwd = path.relative(workspacePath, dir) || ".";
    const folderLabel = relativeCwd === "." ? path.basename(workspacePath) : relativeCwd;

    // Slightly boost common frontend folder names when a repo contains both backend & frontend
    const lowerRel = relativeCwd.toLowerCase();
    const folderBonus =
      lowerRel === "frontend" || lowerRel === "web" || lowerRel === "client" || lowerRel === "ui"
        ? 12
        : lowerRel.includes("backend") || lowerRel.includes("server") || lowerRel.includes("api")
          ? -20
          : 0;

    const target: PreviewTarget = {
      id: relativeCwd === "." ? "root" : relativeCwd,
      label: folderLabel,
      cwd: dir,
      relativeCwd,
      framework: framework.name,
      devCommand: devScriptName ? formatRunScript(pm, devScriptName) : "",
      buildCommand: buildScriptName ? formatRunScript(pm, buildScriptName) : undefined,
    };

    return { target, priority: framework.priority + folderBonus };
  } catch {
    return null;
  }
}

export function detectPreviewTargets(workspacePath: string): PreviewTarget[] {
  const workspaceRoot = path.resolve(workspacePath);
  let realWorkspaceRoot: string;
  try {
    if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) {
      return [];
    }
    realWorkspaceRoot = fs.realpathSync(workspaceRoot);
  } catch {
    return [];
  }

  const seenDirs = new Set<string>();
  const candidateDirs: string[] = [];

  const addCandidate = (dir: string) => {
    const resolved = path.resolve(dir);
    if (seenDirs.has(resolved)) return;
    seenDirs.add(resolved);
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        const realDir = fs.realpathSync(resolved);
        if (isPathInsideOrEqual(realDir, realWorkspaceRoot)) {
          candidateDirs.push(resolved);
        }
      }
    } catch {
      // Ignore broken symlink or permission error
    }
  };

  addCandidate(workspaceRoot);

  const commonSubdirs = [
    "frontend",
    "web",
    "client",
    "app",
    "ui",
    "site",
    "portal",
    "admin",
    "apps/web",
    "packages/web",
    "packages/frontend",
  ];
  for (const sub of commonSubdirs) {
    addCandidate(path.join(workspaceRoot, sub));
  }

  // Also check other depth-1 directories for package.json
  const ignoredNames = new Set([
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".output",
    "coverage",
    "vendor",
    "__pycache__",
  ]);
  try {
    for (const entry of fs.readdirSync(workspaceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || ignoredNames.has(entry.name)) {
        continue;
      }
      addCandidate(path.join(workspaceRoot, entry.name));
    }
  } catch {
    // Ignore permission errors while scanning
  }

  const found: Array<{ target: PreviewTarget; priority: number }> = [];
  for (const dir of candidateDirs) {
    const inspected = inspectPackageDir(dir, workspaceRoot, realWorkspaceRoot);
    if (inspected) found.push(inspected);
  }

  found.sort((a, b) => b.priority - a.priority);
  const targets = found.map((entry) => entry.target);

  // Static HTML fallback when no package.json dev target exists
  if (targets.length === 0) {
    const staticRoots = [
      workspaceRoot,
      path.join(workspaceRoot, "public"),
      path.join(workspaceRoot, "dist"),
      path.join(workspaceRoot, "frontend"),
    ];
    for (const root of staticRoots) {
      const indexPath = path.join(root, "index.html");
      try {
        if (!fs.existsSync(indexPath)) continue;
        const realRoot = fs.realpathSync(root);
        const realIndex = fs.realpathSync(indexPath);
        if (
          !isPathInsideOrEqual(realRoot, realWorkspaceRoot) ||
          !isPathInsideOrEqual(realIndex, realWorkspaceRoot) ||
          !fs.statSync(realIndex).isFile()
        ) {
          continue;
        }
        const rel = path.relative(workspaceRoot, root) || ".";
        targets.push({
          id: rel === "." ? "static-root" : `static-${rel}`,
          label: rel === "." ? `${path.basename(workspaceRoot)} (静态)` : `${rel} (静态)`,
          cwd: root,
          relativeCwd: rel,
          framework: "Static HTML",
          devCommand: "__builtin_static__",
        });
        break;
      } catch {
        // Ignore broken symlink or permission error
      }
    }
  }

  return targets;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function startStaticHttpServer(rootDir: string): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve, reject) => {
    let realRoot: string;
    try {
      const resolvedRoot = path.resolve(rootDir);
      if (!fs.statSync(resolvedRoot).isDirectory()) {
        reject(new Error(`静态预览目录无效：${rootDir}`));
        return;
      }
      realRoot = fs.realpathSync(resolvedRoot);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    const STATIC_SECURITY_HEADERS = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };

    const isAllowedLoopbackHost = (rawHost: string | undefined): boolean => {
      if (!rawHost) return true;
      const trimmed = rawHost.trim().toLowerCase();
      if (!trimmed) return false;
      return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(trimmed);
    };

    const hasDotPathSegment = (relPath: string): boolean => {
      const segments = relPath.split(/[\\/]+/);
      return segments.some((seg) => seg.length > 0 && seg.startsWith("."));
    };

    const server = http.createServer((req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, {
          ...STATIC_SECURITY_HEADERS,
          Allow: "GET, HEAD",
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Method Not Allowed");
        return;
      }

      if (!isAllowedLoopbackHost(req.headers.host)) {
        res.writeHead(403, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Forbidden");
        return;
      }

      let urlPath: string;
      try {
        urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      } catch {
        res.writeHead(400, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Bad Request");
        return;
      }

      if (urlPath.includes("\0")) {
        res.writeHead(400, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Bad Request");
        return;
      }

      const safeRel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      if (hasDotPathSegment(safeRel)) {
        res.writeHead(403, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Forbidden");
        return;
      }

      let filePath = path.resolve(realRoot, safeRel);

      if (!isPathInsideOrEqual(filePath, realRoot)) {
        res.writeHead(403, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Forbidden");
        return;
      }

      try {
        if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
          filePath = path.join(filePath, "index.html");
        }
      } catch {
        res.writeHead(404, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Not Found");
        return;
      }

      if (!fs.existsSync(filePath)) {
        const spaFallback = path.join(realRoot, "index.html");
        if (fs.existsSync(spaFallback)) {
          filePath = spaFallback;
        } else {
          res.writeHead(404, {
            ...STATIC_SECURITY_HEADERS,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Not Found");
          return;
        }
      }

      let realFile: string;
      try {
        realFile = fs.realpathSync(filePath);
        if (!isPathInsideOrEqual(realFile, realRoot)) {
          res.writeHead(403, {
            ...STATIC_SECURITY_HEADERS,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Forbidden");
          return;
        }
        const resolvedRel = path.relative(realRoot, realFile);
        if (hasDotPathSegment(resolvedRel)) {
          res.writeHead(403, {
            ...STATIC_SECURITY_HEADERS,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Forbidden");
          return;
        }
        if (!fs.statSync(realFile).isFile()) {
          res.writeHead(404, {
            ...STATIC_SECURITY_HEADERS,
            "Content-Type": "text/plain; charset=utf-8",
          });
          res.end("Not Found");
          return;
        }
      } catch {
        res.writeHead(404, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Not Found");
        return;
      }

      const ext = path.extname(realFile).toLowerCase();
      const stream = fs.createReadStream(realFile);
      stream.once("open", () => {
        if (res.writableEnded || res.destroyed) {
          stream.destroy();
          return;
        }
        res.writeHead(200, {
          ...STATIC_SECURITY_HEADERS,
          "Content-Type": STATIC_MIME_TYPES[ext] ?? "application/octet-stream",
        });
        if (req.method === "HEAD") {
          stream.destroy();
          res.end();
          return;
        }
        stream.pipe(res);
      });
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, {
            ...STATIC_SECURITY_HEADERS,
            "Content-Type": "text/plain; charset=utf-8",
          });
        }
        res.end();
      });
      res.on("close", () => {
        stream.destroy();
      });
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      const port = addr?.port ?? 8080;
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

function resolvePreviewCwd(
  workspacePath: string,
  requestedCwd?: string,
  fallbackCwd?: string,
  label = "预览",
): { ok: true; cwd: string; realCwd: string } | { ok: false; error: string } {
  if (
    typeof workspacePath !== "string" ||
    !workspacePath.trim() ||
    workspacePath.includes("\0") ||
    (requestedCwd !== undefined && (typeof requestedCwd !== "string" || requestedCwd.includes("\0"))) ||
    (fallbackCwd !== undefined && (typeof fallbackCwd !== "string" || fallbackCwd.includes("\0")))
  ) {
    return { ok: false, error: `安全限制：${label}工作目录路径无效。` };
  }

  const workspaceRoot = path.resolve(workspacePath);
  let realWorkspaceRoot: string;
  try {
    if (!fs.existsSync(workspaceRoot) || !fs.statSync(workspaceRoot).isDirectory()) {
      return { ok: false, error: `${label}工作区目录不存在：${workspaceRoot}` };
    }
    realWorkspaceRoot = fs.realpathSync(workspaceRoot);
  } catch {
    return { ok: false, error: `无法访问${label}工作区目录：${workspaceRoot}` };
  }

  const trimmedRequested = requestedCwd?.trim();
  const candidateCwd = trimmedRequested
    ? path.resolve(workspaceRoot, trimmedRequested)
    : path.resolve(fallbackCwd || workspaceRoot);

  // Enforce lexical containment BEFORE probing disk to prevent out-of-workspace existence oracles.
  if (
    !isPathInsideOrEqual(candidateCwd, workspaceRoot) &&
    !isPathInsideOrEqual(candidateCwd, realWorkspaceRoot)
  ) {
    return {
      ok: false,
      error: `安全限制：${label}工作目录必须位于当前工作区内（${candidateCwd}）。`,
    };
  }

  let realCandidate: string;
  try {
    if (!fs.existsSync(candidateCwd) || !fs.statSync(candidateCwd).isDirectory()) {
      return { ok: false, error: `${label}工作目录不存在：${candidateCwd}` };
    }
    realCandidate = fs.realpathSync(candidateCwd);
  } catch {
    return { ok: false, error: `无法访问${label}工作目录：${candidateCwd}` };
  }

  if (!isPathInsideOrEqual(realCandidate, realWorkspaceRoot)) {
    return {
      ok: false,
      error: `安全限制：${label}工作目录必须位于当前工作区内（${candidateCwd}）。`,
    };
  }

  return { ok: true, cwd: candidateCwd, realCwd: realCandidate };
}

function forceKillPid(pid: number, child?: ChildProcess): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      try {
        child?.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }
}

function killProcessTree(
  child: ChildProcess,
  pendingKillTimers: Map<number, ReturnType<typeof setTimeout>>,
  immediateForce = false,
): void {
  const pid = child.pid;
  if (!pid) return;
  const existingTimer = pendingKillTimers.get(pid);
  if (existingTimer) {
    clearTimeout(existingTimer);
    pendingKillTimers.delete(pid);
  }
  if (immediateForce) {
    forceKillPid(pid, child);
    return;
  }
  if ((child.exitCode !== null || child.signalCode !== null) && !isProcessGroupAlive(pid)) {
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }

  const forceTimer = setTimeout(() => {
    if (pendingKillTimers.get(pid) === forceTimer) {
      pendingKillTimers.delete(pid);
    }
    if (isProcessGroupAlive(pid)) {
      forceKillPid(pid, child);
    }
  }, 1500);
  forceTimer.unref();
  pendingKillTimers.set(pid, forceTimer);

  const clearIfDead = () => {
    if (!isProcessGroupAlive(pid)) {
      if (pendingKillTimers.get(pid) === forceTimer) {
        clearTimeout(forceTimer);
        pendingKillTimers.delete(pid);
      }
    }
  };
  if (child.exitCode !== null || child.signalCode !== null) {
    clearIfDead();
  } else {
    child.once("exit", clearIfDead);
  }
}

function closeHttpServerFast(server: http.Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
  });
}

function attachLineStream(
  stream: Readable | null | undefined,
  isActive: () => boolean,
  onLines: (lines: string[]) => void,
  onPartial?: (partial: string) => void,
): void {
  if (!stream) return;
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let partialTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPartialTimer = () => {
    if (partialTimer !== null) {
      clearTimeout(partialTimer);
      partialTimer = null;
    }
  };

  const flushLines = (raw: string, flushRemaining: boolean) => {
    clearPartialTimer();
    const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    pending += normalized;

    const completeLines: string[] = [];
    let nlIdx = pending.indexOf("\n");
    while (nlIdx !== -1) {
      const line = pending.slice(0, nlIdx);
      pending = pending.slice(nlIdx + 1);
      completeLines.push(line);
      nlIdx = pending.indexOf("\n");
    }

    // Prevent unbounded carry buffer if child prints megabytes without newlines
    while (pending.length > MAX_LOG_LINE_CHARS) {
      completeLines.push(pending.slice(0, MAX_LOG_LINE_CHARS));
      pending = pending.slice(MAX_LOG_LINE_CHARS);
    }

    if (flushRemaining && pending.length > 0) {
      completeLines.push(pending);
      pending = "";
    }

    if (completeLines.length > 0) {
      onLines(completeLines);
    }
    // Debounce unterminated partial-line inspection so chunks split mid-port/path
    // (e.g. "http://localhost:51" + "73/app\n") never trigger a premature URL match.
    if (!flushRemaining && pending.length > 0 && onPartial) {
      partialTimer = setTimeout(() => {
        partialTimer = null;
        if (isActive() && pending.length > 0) {
          onPartial(pending);
        }
      }, 70);
      partialTimer.unref();
    }
  };

  stream.on("data", (buf: Buffer) => {
    if (!isActive()) {
      clearPartialTimer();
      return;
    }
    flushLines(decoder.write(buf), false);
  });

  stream.on("end", () => {
    clearPartialTimer();
    if (!isActive()) return;
    flushLines(decoder.end(), true);
  });

  stream.on("close", clearPartialTimer);
}

interface ManagedPreview {
  state: PreviewWorkspaceState;
  devChild?: ChildProcess;
  staticServer?: http.Server;
  buildChild?: ChildProcess;
  devEpoch: number;
  disposed: boolean;
}

export class PreviewService {
  private entries = new Map<string, ManagedPreview>();
  private listeners = new Set<(state: PreviewWorkspaceState) => void>();
  private pendingKillTimers = new Map<number, ReturnType<typeof setTimeout>>();

  subscribe(listener: (state: PreviewWorkspaceState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  hasEntry(workspacePath: string): boolean {
    return this.entries.has(path.resolve(workspacePath));
  }

  private createEmptyState(key: string): PreviewWorkspaceState {
    return {
      workspacePath: key,
      targets: [],
      activeTargetId: null,
      devStatus: "idle",
      devCommand: "",
      devCwd: key,
      detectedUrl: null,
      buildStatus: "idle",
      logs: [],
    };
  }

  private snapshotState(state: PreviewWorkspaceState): PreviewWorkspaceState {
    return {
      ...state,
      targets: [...state.targets],
      logs: [...state.logs],
    };
  }

  private getSnapshotOrDetached(key: string, fallback: ManagedPreview): PreviewWorkspaceState {
    const current = this.entries.get(key);
    return this.snapshotState((current ?? fallback).state);
  }

  private isCurrentDevAttempt(key: string, managed: ManagedPreview, epoch: number): boolean {
    return !managed.disposed && this.entries.get(key) === managed && managed.devEpoch === epoch;
  }

  private detachDevHandles(managed: ManagedPreview): Promise<void> {
    if (managed.devChild) {
      const child = managed.devChild;
      managed.devChild = undefined;
      managed.state.devStatus = "stopped";
      killProcessTree(child, this.pendingKillTimers);
    }
    if (managed.staticServer) {
      const srv = managed.staticServer;
      managed.staticServer = undefined;
      managed.state.devStatus = "stopped";
      return closeHttpServerFast(srv);
    }
    return Promise.resolve();
  }

  private emit(state: PreviewWorkspaceState): void {
    const snapshot = this.snapshotState(state);
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private ensureEntry(workspacePath: string): ManagedPreview {
    const key = path.resolve(workspacePath);
    const existing = this.entries.get(key);
    if (existing) {
      // Refresh targets if idle so newly added frontend folders are detected automatically
      if (existing.state.devStatus === "idle" || existing.state.devStatus === "stopped") {
        const targets = detectPreviewTargets(key);
        existing.state.targets = targets;
        if (
          targets.length > 0 &&
          (!existing.state.activeTargetId ||
            !targets.some((t) => t.id === existing.state.activeTargetId))
        ) {
          existing.state.activeTargetId = targets[0].id;
          existing.state.devCommand = targets[0].devCommand;
          existing.state.devCwd = targets[0].cwd;
        }
      }
      return existing;
    }

    const targets = detectPreviewTargets(key);
    const primary = targets[0];
    const managed: ManagedPreview = {
      state: {
        workspacePath: key,
        targets,
        activeTargetId: primary?.id ?? null,
        devStatus: "idle",
        devCommand: primary?.devCommand ?? "",
        devCwd: primary?.cwd ?? key,
        detectedUrl: null,
        buildStatus: "idle",
        logs: [],
      },
      devEpoch: 0,
      disposed: false,
    };
    this.entries.set(key, managed);
    return managed;
  }

  private maybeDetectUrl(managed: ManagedPreview, rawLine: string): boolean {
    const url = extractLocalPreviewUrl(rawLine);
    if (!url) return false;
    const prev = managed.state.detectedUrl;
    const isLoopback = (candidate: string): boolean => {
      try {
        const host = new URL(candidate).hostname.toLowerCase();
        return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
      } catch {
        return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(candidate);
      }
    };
    const prevIsLoopback = Boolean(prev && isLoopback(prev));
    const nextIsLoopback = isLoopback(url);
    const isPrefixRefinement = Boolean(prev && url.startsWith(prev) && url.length > prev.length);
    const shouldUpdate =
      !prev ||
      isPrefixRefinement ||
      (!prevIsLoopback && nextIsLoopback);
    if (shouldUpdate) {
      const changed = prev !== url || managed.state.devStatus === "starting";
      managed.state.detectedUrl = url;
      if (managed.state.devStatus === "starting") {
        managed.state.devStatus = "running";
      }
      return changed;
    }
    return false;
  }

  private appendLogLines(
    managed: ManagedPreview,
    source: "dev" | "build",
    stream: "stdout" | "stderr" | "system",
    rawLines: string[],
  ): void {
    const now = new Date().toISOString();
    let changed = false;

    for (const rawLine of rawLines) {
      const cleaned = stripAnsi(rawLine);
      if (!cleaned.trim()) continue;
      const bounded =
        cleaned.length > MAX_LOG_LINE_CHARS
          ? `${cleaned.slice(0, MAX_LOG_LINE_CHARS)}…`
          : cleaned;
      managed.state.logs.push({
        id: `log_${randomUUID().slice(0, 8)}`,
        timestamp: now,
        stream,
        source,
        text: bounded,
      });
      changed = true;

      if (source === "dev" && stream !== "system") {
        this.maybeDetectUrl(managed, cleaned);
      }
    }

    if (managed.state.logs.length > MAX_LOG_ENTRIES) {
      managed.state.logs = managed.state.logs.slice(-MAX_LOG_ENTRIES);
    }
    if (changed) {
      this.emit(managed.state);
    }
  }

  private appendLogs(
    managed: ManagedPreview,
    source: "dev" | "build",
    stream: "stdout" | "stderr" | "system",
    chunk: string,
  ): void {
    const lines = chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    this.appendLogLines(managed, source, stream, lines);
  }

  getState(workspacePath: string): PreviewWorkspaceState {
    const managed = this.ensureEntry(workspacePath);
    return this.snapshotState(managed.state);
  }

  async startDevServer(input: {
    workspacePath: string;
    targetId?: string;
    cwd?: string;
    command?: string;
  }): Promise<PreviewWorkspaceState> {
    const key = path.resolve(input.workspacePath);
    const managed = this.ensureEntry(key);
    // Claim a new epoch synchronously BEFORE awaiting previous server teardown so concurrent
    // startDevServer / stopDevServer / stopWorkspace calls never spawn onto a stale or deleted entry.
    const epoch = ++managed.devEpoch;
    await this.detachDevHandles(managed);
    if (!this.isCurrentDevAttempt(key, managed, epoch)) {
      return this.getSnapshotOrDetached(key, managed);
    }

    const targets = detectPreviewTargets(managed.state.workspacePath);
    managed.state.targets = targets;

    const chosenTarget =
      (input.targetId ? targets.find((t) => t.id === input.targetId) : undefined) ??
      (managed.state.activeTargetId
        ? targets.find((t) => t.id === managed.state.activeTargetId)
        : undefined) ??
      targets[0];

    const command = input.command?.trim() || chosenTarget?.devCommand || "";

    managed.state.activeTargetId = chosenTarget?.id ?? null;
    managed.state.devCommand = command;
    managed.state.detectedUrl = null;
    managed.state.devError = undefined;

    if (!command) {
      managed.state.devCwd = chosenTarget?.cwd || managed.state.workspacePath;
      managed.state.devStatus = "error";
      managed.state.devError = "未检测到可运行的启动脚本，请手动输入启动命令或直接填写预览网址。";
      this.emit(managed.state);
      return this.snapshotState(managed.state);
    }

    const resolvedCwd = resolvePreviewCwd(
      managed.state.workspacePath,
      input.cwd,
      chosenTarget?.cwd,
      "预览",
    );
    if (!resolvedCwd.ok) {
      managed.state.devStatus = "error";
      managed.state.devError = resolvedCwd.error;
      this.emit(managed.state);
      return this.snapshotState(managed.state);
    }
    const { cwd, realCwd } = resolvedCwd;
    managed.state.devCwd = cwd;

    // Built-in static HTML server mode
    if (command === "__builtin_static__") {
      try {
        managed.state.devStatus = "starting";
        this.appendLogs(managed, "dev", "system", `正在启动内置静态文件服务 (${cwd})…`);
        const { server, url } = await startStaticHttpServer(realCwd);
        // Guard against concurrent stop/start/dispose while server was binding
        if (!this.isCurrentDevAttempt(key, managed, epoch)) {
          await closeHttpServerFast(server);
          return this.getSnapshotOrDetached(key, managed);
        }
        managed.staticServer = server;
        managed.state.detectedUrl = url;
        managed.state.devStatus = "running";
        this.appendLogs(managed, "dev", "system", `静态预览已就绪：${url}`);
        return this.snapshotState(managed.state);
      } catch (error) {
        if (this.isCurrentDevAttempt(key, managed, epoch)) {
          managed.state.devStatus = "error";
          managed.state.devError = error instanceof Error ? error.message : String(error);
          this.appendLogs(managed, "dev", "stderr", `启动静态服务失败：${managed.state.devError}`);
        }
        return this.getSnapshotOrDetached(key, managed);
      }
    }

    managed.state.devStatus = "starting";
    this.appendLogs(
      managed,
      "dev",
      "system",
      `$ ${command}  (${path.relative(managed.state.workspacePath, cwd) || "."})`,
    );

    const shellPath = process.platform === "darwin" ? "/bin/zsh" : "/bin/sh";
    const child = spawn(shellPath, ["-lc", command], {
      cwd: realCwd,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        FORCE_COLOR: "0",
        BROWSER: "none",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    managed.devChild = child;

    const isCurrentDevChild = () =>
      this.isCurrentDevAttempt(key, managed, epoch) && managed.devChild === child;
    const handlePartialUrl = (partial: string) => {
      if (this.maybeDetectUrl(managed, partial)) {
        this.emit(managed.state);
      }
    };

    attachLineStream(
      child.stdout,
      isCurrentDevChild,
      (lines) => this.appendLogLines(managed, "dev", "stdout", lines),
      handlePartialUrl,
    );
    attachLineStream(
      child.stderr,
      isCurrentDevChild,
      (lines) => this.appendLogLines(managed, "dev", "stderr", lines),
      handlePartialUrl,
    );

    child.on("error", (error) => {
      if (!isCurrentDevChild()) return;
      managed.devChild = undefined;
      managed.state.devStatus = "error";
      managed.state.devError = error.message;
      this.appendLogs(managed, "dev", "stderr", `进程启动失败：${error.message}`);
    });

    child.on("close", (code, signal) => {
      if (!isCurrentDevChild()) return;
      managed.devChild = undefined;
      if (managed.state.devStatus === "stopped") {
        this.emit(managed.state);
        return;
      }
      if (code === 0 || signal === "SIGTERM" || signal === "SIGINT") {
        managed.state.devStatus = "stopped";
        this.appendLogs(managed, "dev", "system", "开发服务已停止。");
      } else {
        managed.state.devStatus = "error";
        managed.state.devError = `开发服务异常退出（exit ${code ?? signal ?? "unknown"}）`;
        this.appendLogs(managed, "dev", "stderr", managed.state.devError);
      }
    });

    return this.snapshotState(managed.state);
  }

  async stopDevServer(workspacePath: string, emitUpdate = true): Promise<PreviewWorkspaceState> {
    const key = path.resolve(workspacePath);
    const managed = this.entries.get(key);
    if (!managed) {
      return this.createEmptyState(key);
    }
    const epoch = ++managed.devEpoch;
    managed.state.detectedUrl = null;
    await this.detachDevHandles(managed);
    if (this.isCurrentDevAttempt(key, managed, epoch)) {
      managed.state.detectedUrl = null;
      if (managed.state.devStatus === "running" || managed.state.devStatus === "starting") {
        managed.state.devStatus = "stopped";
      }
      if (emitUpdate) {
        this.appendLogs(managed, "dev", "system", "已手动停止预览服务。");
      }
    }
    return this.getSnapshotOrDetached(key, managed);
  }

  async runBuild(input: {
    workspacePath: string;
    targetId?: string;
    cwd?: string;
    command?: string;
  }): Promise<PreviewWorkspaceState> {
    const key = path.resolve(input.workspacePath);
    const managed = this.ensureEntry(key);
    if (managed.buildChild) {
      killProcessTree(managed.buildChild, this.pendingKillTimers);
      managed.buildChild = undefined;
    }

    const targets = detectPreviewTargets(managed.state.workspacePath);
    managed.state.targets = targets;
    const chosenTarget =
      (input.targetId ? targets.find((t) => t.id === input.targetId) : undefined) ??
      (managed.state.activeTargetId
        ? targets.find((t) => t.id === managed.state.activeTargetId)
        : undefined) ??
      targets[0];

    const command = input.command?.trim() || chosenTarget?.buildCommand || "";

    if (!command) {
      managed.state.buildStatus = "error";
      this.appendLogs(managed, "build", "stderr", "未检测到 build 编译脚本。");
      return this.snapshotState(managed.state);
    }

    const resolvedCwd = resolvePreviewCwd(
      managed.state.workspacePath,
      input.cwd,
      chosenTarget?.cwd,
      "编译",
    );
    if (!resolvedCwd.ok) {
      managed.state.buildStatus = "error";
      this.appendLogs(managed, "build", "stderr", resolvedCwd.error);
      return this.snapshotState(managed.state);
    }
    const { cwd, realCwd } = resolvedCwd;

    managed.state.activeTargetId = chosenTarget?.id ?? managed.state.activeTargetId;
    managed.state.buildStatus = "building";
    managed.state.buildDurationMs = undefined;
    managed.state.buildExitCode = undefined;
    const startedAt = Date.now();

    this.appendLogs(
      managed,
      "build",
      "system",
      `开始编译检查：$ ${command}  (${path.relative(managed.state.workspacePath, cwd) || "."})`,
    );

    const shellPath = process.platform === "darwin" ? "/bin/zsh" : "/bin/sh";
    const child = spawn(shellPath, ["-lc", command], {
      cwd: realCwd,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        FORCE_COLOR: "0",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    managed.buildChild = child;

    const isCurrentBuildChild = () =>
      !managed.disposed && this.entries.get(key) === managed && managed.buildChild === child;
    attachLineStream(child.stdout, isCurrentBuildChild, (lines) =>
      this.appendLogLines(managed, "build", "stdout", lines),
    );
    attachLineStream(child.stderr, isCurrentBuildChild, (lines) =>
      this.appendLogLines(managed, "build", "stderr", lines),
    );

    child.on("error", (error) => {
      if (!isCurrentBuildChild()) return;
      managed.buildChild = undefined;
      managed.state.buildStatus = "error";
      managed.state.buildDurationMs = Date.now() - startedAt;
      this.appendLogs(managed, "build", "stderr", `编译进程启动失败：${error.message}`);
    });

    child.on("close", (code) => {
      if (!isCurrentBuildChild()) return;
      managed.buildChild = undefined;
      const durationMs = Date.now() - startedAt;
      managed.state.buildDurationMs = durationMs;
      managed.state.buildExitCode = code;
      if (code === 0) {
        managed.state.buildStatus = "success";
        this.appendLogs(
          managed,
          "build",
          "system",
          `✓ 编译通过（耗时 ${(durationMs / 1000).toFixed(2)}s）`,
        );
      } else {
        managed.state.buildStatus = "error";
        this.appendLogs(
          managed,
          "build",
          "stderr",
          `✗ 编译失败（exit ${code ?? "unknown"}，耗时 ${(durationMs / 1000).toFixed(2)}s）`,
        );
      }
    });

    return this.snapshotState(managed.state);
  }

  clearLogs(workspacePath: string): PreviewWorkspaceState {
    const key = path.resolve(workspacePath);
    const managed = this.entries.get(key);
    if (!managed) {
      return this.createEmptyState(key);
    }
    managed.state.logs = [];
    this.emit(managed.state);
    return this.snapshotState(managed.state);
  }

  async stopWorkspace(workspacePath: string): Promise<void> {
    const key = path.resolve(workspacePath);
    const managed = this.entries.get(key);
    if (!managed) return;
    managed.disposed = true;
    managed.devEpoch += 1;
    managed.state.devStatus = "stopped";
    managed.state.detectedUrl = null;
    this.entries.delete(key);
    if (managed.buildChild) {
      killProcessTree(managed.buildChild, this.pendingKillTimers);
      managed.buildChild = undefined;
    }
    await this.detachDevHandles(managed);
  }

  stopAll(force = false): void {
    for (const managed of this.entries.values()) {
      managed.disposed = true;
      managed.devEpoch += 1;
      if (managed.devChild) {
        killProcessTree(managed.devChild, this.pendingKillTimers, force);
        managed.devChild = undefined;
        managed.state.devStatus = "stopped";
      }
      if (managed.buildChild) {
        killProcessTree(managed.buildChild, this.pendingKillTimers, force);
        managed.buildChild = undefined;
        if (managed.state.buildStatus === "building") {
          managed.state.buildStatus = "idle";
        }
      }
      if (managed.staticServer) {
        try {
          managed.staticServer.close();
          if (typeof managed.staticServer.closeAllConnections === "function") {
            managed.staticServer.closeAllConnections();
          }
        } catch {
          // ignore
        }
        managed.staticServer = undefined;
        managed.state.devStatus = "stopped";
      }
    }
    this.entries.clear();
    if (force) {
      for (const [pid, timer] of Array.from(this.pendingKillTimers.entries())) {
        clearTimeout(timer);
        this.pendingKillTimers.delete(pid);
        if (isProcessGroupAlive(pid)) {
          forceKillPid(pid);
        }
      }
    }
  }
}
