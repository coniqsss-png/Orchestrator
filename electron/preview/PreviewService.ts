import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type {
  PreviewTarget,
  PreviewWorkspaceState,
} from "../../shared/types";
import { buildAugmentedPath } from "../agents/types";

const MAX_LOG_ENTRIES = 300;

const ANSI_ESCAPE_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_PATTERN, "");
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

function inspectPackageDir(
  dir: string,
  workspacePath: string,
): { target: PreviewTarget; priority: number } | null {
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) return null;

  try {
    const raw = fs.readFileSync(pkgPath, "utf8");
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
  if (!fs.existsSync(workspacePath)) return [];

  const seenDirs = new Set<string>();
  const candidateDirs: string[] = [];

  const addCandidate = (dir: string) => {
    const resolved = path.resolve(dir);
    if (seenDirs.has(resolved)) return;
    seenDirs.add(resolved);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      candidateDirs.push(resolved);
    }
  };

  addCandidate(workspacePath);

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
    addCandidate(path.join(workspacePath, sub));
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
    for (const entry of fs.readdirSync(workspacePath, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || ignoredNames.has(entry.name)) {
        continue;
      }
      addCandidate(path.join(workspacePath, entry.name));
    }
  } catch {
    // Ignore permission errors while scanning
  }

  const found: Array<{ target: PreviewTarget; priority: number }> = [];
  for (const dir of candidateDirs) {
    const inspected = inspectPackageDir(dir, workspacePath);
    if (inspected) found.push(inspected);
  }

  found.sort((a, b) => b.priority - a.priority);
  const targets = found.map((entry) => entry.target);

  // Static HTML fallback when no package.json dev target exists
  if (targets.length === 0) {
    const staticRoots = [
      workspacePath,
      path.join(workspacePath, "public"),
      path.join(workspacePath, "dist"),
      path.join(workspacePath, "frontend"),
    ];
    for (const root of staticRoots) {
      if (fs.existsSync(path.join(root, "index.html"))) {
        const rel = path.relative(workspacePath, root) || ".";
        targets.push({
          id: rel === "." ? "static-root" : `static-${rel}`,
          label: rel === "." ? `${path.basename(workspacePath)} (静态)` : `${rel} (静态)`,
          cwd: root,
          relativeCwd: rel,
          framework: "Static HTML",
          devCommand: "__builtin_static__",
        });
        break;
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
    const resolvedRoot = path.resolve(rootDir);
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
      const safeRel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      let filePath = path.resolve(resolvedRoot, safeRel);

      if (!filePath.startsWith(resolvedRoot)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }

      if (!fs.existsSync(filePath)) {
        const spaFallback = path.join(resolvedRoot, "index.html");
        if (fs.existsSync(spaFallback)) {
          filePath = spaFallback;
        } else {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": STATIC_MIME_TYPES[ext] ?? "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      const port = addr?.port ?? 8080;
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  }
  const pid = child.pid;
  const forceTimer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }
  }, 1500);
  forceTimer.unref();
}

interface ManagedPreview {
  state: PreviewWorkspaceState;
  devChild?: ChildProcess;
  staticServer?: http.Server;
  buildChild?: ChildProcess;
}

export class PreviewService {
  private entries = new Map<string, ManagedPreview>();
  private listeners = new Set<(state: PreviewWorkspaceState) => void>();

  subscribe(listener: (state: PreviewWorkspaceState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(state: PreviewWorkspaceState): void {
    const snapshot: PreviewWorkspaceState = {
      ...state,
      targets: [...state.targets],
      logs: [...state.logs],
    };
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
    };
    this.entries.set(key, managed);
    return managed;
  }

  private appendLogs(
    managed: ManagedPreview,
    source: "dev" | "build",
    stream: "stdout" | "stderr" | "system",
    chunk: string,
  ): void {
    const cleaned = stripAnsi(chunk).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const lines = cleaned.split("\n");
    const now = new Date().toISOString();

    for (const line of lines) {
      if (!line.trim()) continue;
      managed.state.logs.push({
        id: `log_${randomUUID().slice(0, 8)}`,
        timestamp: now,
        stream,
        source,
        text: line,
      });

      if (source === "dev") {
        const url = extractLocalPreviewUrl(line);
        if (url && (!managed.state.detectedUrl || /localhost|127\.0\.0\.1/.test(url))) {
          managed.state.detectedUrl = url;
          if (managed.state.devStatus === "starting") {
            managed.state.devStatus = "running";
          }
        }
      }
    }

    if (managed.state.logs.length > MAX_LOG_ENTRIES) {
      managed.state.logs = managed.state.logs.slice(-MAX_LOG_ENTRIES);
    }
    this.emit(managed.state);
  }

  getState(workspacePath: string): PreviewWorkspaceState {
    const managed = this.ensureEntry(workspacePath);
    return {
      ...managed.state,
      targets: [...managed.state.targets],
      logs: [...managed.state.logs],
    };
  }

  async startDevServer(input: {
    workspacePath: string;
    targetId?: string;
    cwd?: string;
    command?: string;
  }): Promise<PreviewWorkspaceState> {
    const managed = this.ensureEntry(input.workspacePath);
    await this.stopDevServer(input.workspacePath, false);

    const targets = detectPreviewTargets(managed.state.workspacePath);
    managed.state.targets = targets;

    const chosenTarget =
      (input.targetId ? targets.find((t) => t.id === input.targetId) : undefined) ??
      (managed.state.activeTargetId
        ? targets.find((t) => t.id === managed.state.activeTargetId)
        : undefined) ??
      targets[0];

    const cwd = input.cwd?.trim() || chosenTarget?.cwd || managed.state.workspacePath;
    const command = input.command?.trim() || chosenTarget?.devCommand || "";

    managed.state.activeTargetId = chosenTarget?.id ?? null;
    managed.state.devCwd = cwd;
    managed.state.devCommand = command;
    managed.state.detectedUrl = null;
    managed.state.devError = undefined;

    if (!command) {
      managed.state.devStatus = "error";
      managed.state.devError = "未检测到可运行的启动脚本，请手动输入启动命令或直接填写预览网址。";
      this.emit(managed.state);
      return this.getState(input.workspacePath);
    }

    // Built-in static HTML server mode
    if (command === "__builtin_static__") {
      try {
        managed.state.devStatus = "starting";
        this.appendLogs(managed, "dev", "system", `正在启动内置静态文件服务 (${cwd})…`);
        const { server, url } = await startStaticHttpServer(cwd);
        managed.staticServer = server;
        managed.state.detectedUrl = url;
        managed.state.devStatus = "running";
        this.appendLogs(managed, "dev", "system", `静态预览已就绪：${url}`);
        return this.getState(input.workspacePath);
      } catch (error) {
        managed.state.devStatus = "error";
        managed.state.devError = error instanceof Error ? error.message : String(error);
        this.appendLogs(managed, "dev", "stderr", `启动静态服务失败：${managed.state.devError}`);
        return this.getState(input.workspacePath);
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
      cwd,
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

    child.stdout?.on("data", (buf: Buffer) => {
      if (managed.devChild !== child) return;
      this.appendLogs(managed, "dev", "stdout", buf.toString("utf8"));
    });

    child.stderr?.on("data", (buf: Buffer) => {
      if (managed.devChild !== child) return;
      this.appendLogs(managed, "dev", "stderr", buf.toString("utf8"));
    });

    child.on("error", (error) => {
      if (managed.devChild !== child) return;
      managed.devChild = undefined;
      managed.state.devStatus = "error";
      managed.state.devError = error.message;
      this.appendLogs(managed, "dev", "stderr", `进程启动失败：${error.message}`);
    });

    child.on("close", (code, signal) => {
      if (managed.devChild !== child) return;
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

    return this.getState(input.workspacePath);
  }

  async stopDevServer(workspacePath: string, emitUpdate = true): Promise<PreviewWorkspaceState> {
    const managed = this.ensureEntry(workspacePath);
    if (managed.devChild) {
      const child = managed.devChild;
      managed.devChild = undefined;
      managed.state.devStatus = "stopped";
      killProcessTree(child);
    }
    if (managed.staticServer) {
      const srv = managed.staticServer;
      managed.staticServer = undefined;
      managed.state.devStatus = "stopped";
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    if (emitUpdate) {
      this.appendLogs(managed, "dev", "system", "已手动停止预览服务。");
    }
    return this.getState(workspacePath);
  }

  async runBuild(input: {
    workspacePath: string;
    targetId?: string;
    cwd?: string;
    command?: string;
  }): Promise<PreviewWorkspaceState> {
    const managed = this.ensureEntry(input.workspacePath);
    if (managed.buildChild) {
      killProcessTree(managed.buildChild);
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

    const cwd = input.cwd?.trim() || chosenTarget?.cwd || managed.state.workspacePath;
    const command = input.command?.trim() || chosenTarget?.buildCommand || "";

    if (!command) {
      managed.state.buildStatus = "error";
      this.appendLogs(managed, "build", "stderr", "未检测到 build 编译脚本。");
      return this.getState(input.workspacePath);
    }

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
      cwd,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        FORCE_COLOR: "0",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    managed.buildChild = child;

    child.stdout?.on("data", (buf: Buffer) => {
      if (managed.buildChild !== child) return;
      this.appendLogs(managed, "build", "stdout", buf.toString("utf8"));
    });

    child.stderr?.on("data", (buf: Buffer) => {
      if (managed.buildChild !== child) return;
      this.appendLogs(managed, "build", "stderr", buf.toString("utf8"));
    });

    child.on("error", (error) => {
      if (managed.buildChild !== child) return;
      managed.buildChild = undefined;
      managed.state.buildStatus = "error";
      managed.state.buildDurationMs = Date.now() - startedAt;
      this.appendLogs(managed, "build", "stderr", `编译进程启动失败：${error.message}`);
    });

    child.on("close", (code) => {
      if (managed.buildChild !== child) return;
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

    return this.getState(input.workspacePath);
  }

  clearLogs(workspacePath: string): PreviewWorkspaceState {
    const managed = this.ensureEntry(workspacePath);
    managed.state.logs = [];
    this.emit(managed.state);
    return this.getState(workspacePath);
  }

  stopAll(): void {
    for (const managed of this.entries.values()) {
      if (managed.devChild) {
        killProcessTree(managed.devChild);
        managed.devChild = undefined;
      }
      if (managed.buildChild) {
        killProcessTree(managed.buildChild);
        managed.buildChild = undefined;
      }
      if (managed.staticServer) {
        try {
          managed.staticServer.close();
        } catch {
          // ignore
        }
        managed.staticServer = undefined;
      }
    }
  }
}
