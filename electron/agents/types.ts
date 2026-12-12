import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import type {
  AgentConfig,
  AgentDetection,
  AgentId,
  ImageAttachment,
  PermissionMode,
  ReadOnlyEnforcementLevel,
  ReasoningEffort,
  ToolCallItem,
  UsageStats,
} from "../../shared/types";
import { AgentStdoutParser, LineBuffer } from "./ndjson";

const execFileAsync = promisify(execFile);

export type NormalizedAgentEvent =
  | { type: "session"; sessionId: string }
  | { type: "text_delta"; text: string }
  | { type: "text_replace"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call"; toolCall: ToolCallItem }
  | { type: "usage"; usage: UsageStats }
  | { type: "raw"; stream: "stdout" | "stderr"; raw: string }
  | { type: "error"; message: string };

export interface AgentRunInput {
  cwd: string;
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  sessionId?: string;
  config: AgentConfig;
  signal: AbortSignal;
  emit: (event: NormalizedAgentEvent) => void;
}

export interface AgentSpawnSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  preview: string;
  stdinText?: string;
  /** Per-run temporary files allocated by `buildSpawnSpec` that must be removed after execution. */
  cleanupFiles?: string[];
}

export interface AgentRunResult {
  exitCode: number | null;
  exitSignal?: NodeJS.Signals;
  aborted: boolean;
  commandPreview: string;
}

export interface AgentAdapter {
  readonly id: AgentId;
  /** How reliably this CLI enforces read-only behavior when `permissionMode === "plan"`. */
  readonly readOnlyEnforcement?: ReadOnlyEnforcementLevel;
  detect(config: AgentConfig): Promise<AgentDetection>;
  buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec>;
  runTurn(input: AgentRunInput): Promise<AgentRunResult>;
}

const HARMLESS_STDERR_PATTERNS = [
  /electron\/shell\/common\/mac\/codesign_util\.cc/i,
  /SecCodeCheckValidity: Error Domain=NSOSStatusErrorDomain/i,
  /task_name_for_pid: \(os\/kern\) failure/i,
  /ExperimentalWarning/i,
];

export function isHarmlessStderrLine(line: string): boolean {
  return HARMLESS_STDERR_PATTERNS.some((pattern) => pattern.test(line));
}

export function buildAugmentedPath(basePath = process.env.PATH ?? ""): string {
  const home = os.homedir();
  const extraDirs = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    path.join(home, ".local", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".bun", "bin"),
  ];
  const segments = [...basePath.split(path.delimiter).filter(Boolean), ...extraDirs];
  return Array.from(new Set(segments)).join(path.delimiter);
}

export function expandHomePath(filePath: string): string {
  const trimmed = filePath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function splitExtraArgs(raw: string): string[] {
  const input = raw.trim();
  if (!input) return [];
  const args: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (const ch of input) {
    if (escaping) {
      current += ch;
      hasToken = true;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      hasToken = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (escaping) {
    current += "\\";
    hasToken = true;
  }
  if (hasToken) {
    args.push(current);
  }
  return args;
}

export function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function isReadableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export function findInPath(binaryName: string, searchPath = buildAugmentedPath()): string | null {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binaryName);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveNodeExecutable(): { command: string; envOverrides: Record<string, string> } {
  const candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node", findInPath("node")].filter(
    (item): item is string => Boolean(item),
  );
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return { command: candidate, envOverrides: {} };
    }
  }
  return {
    command: process.execPath,
    envOverrides: { ELECTRON_RUN_AS_NODE: "1" },
  };
}

export async function probeVersion(
  command: string,
  args: string[],
  envOverrides: Record<string, string> = {},
): Promise<{ version: string | null; error?: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      timeout: 12_000,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...envOverrides,
      },
    });
    const combined = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !isHarmlessStderrLine(line));
    return { version: combined[0] ?? null };
  } catch (error) {
    return {
      version: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function ensurePrivateTempDir(dirPrefix: string): string {
  const safePrefix = dirPrefix.replace(/[^a-zA-Z0-9._-]/g, "_") || "orchestrator-tmp";
  const uidSuffix = typeof process.getuid === "function" ? `-${process.getuid()}` : "";
  const dir = path.join(os.tmpdir(), `${safePrefix}${uidSuffix}`);

  let preStat: fs.Stats | null = null;
  try {
    preStat = fs.lstatSync(dir);
  } catch {
    preStat = null;
  }
  if (preStat && (preStat.isSymbolicLink() || !preStat.isDirectory())) {
    throw new Error(`Unsafe temporary directory path: ${dir}`);
  }
  if (!preStat) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const lstat = fs.lstatSync(dir);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new Error(`Unsafe temporary directory path: ${dir}`);
  }
  if (process.platform !== "win32") {
    if (typeof process.getuid === "function" && lstat.uid !== process.getuid()) {
      throw new Error(`Temporary directory is not owned by current user: ${dir}`);
    }
    fs.chmodSync(dir, 0o700);
  }
  return dir;
}

export function writePrivateTempFile(
  dirPrefix: string,
  filePrefix: string,
  ext: string,
  content: string,
): string {
  const dir = ensurePrivateTempDir(dirPrefix);
  const safeName =
    filePrefix
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/^[._-]+/, "")
      .slice(0, 64) || "run";
  const safeExt = ext.startsWith(".") ? ext : ext ? `.${ext}` : "";
  const filePath = path.join(dir, `${safeName}-${process.pid}-${randomUUID().slice(0, 12)}${safeExt}`);
  const payload = Buffer.from(content, "utf8");
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "wx", 0o600);
    if (process.platform !== "win32") {
      try {
        fs.fchmodSync(fd, 0o600);
      } catch {
        // ignore if filesystem does not support fchmod
      }
    }
    let written = 0;
    while (written < payload.length) {
      written += fs.writeSync(fd, payload, written, payload.length - written);
    }
    return filePath;
  } catch (error) {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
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

export function cleanupSpawnSpecFiles(
  spec?: Pick<AgentSpawnSpec, "cleanupFiles"> | null,
): void {
  if (!spec?.cleanupFiles || spec.cleanupFiles.length === 0) return;
  for (const filePath of spec.cleanupFiles) {
    if (!filePath) continue;
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export function formatCommandPreview(command: string, args: string[]): string {
  const escapeArg = (value: string) => {
    const clipped = value.length > 96 ? `${value.slice(0, 93)}...` : value;
    return /[\s"'\\]/.test(clipped) ? JSON.stringify(clipped) : clipped;
  };
  return [escapeArg(command), ...args.map(escapeArg)].join(" ");
}

const MAX_CAPTURED_STDERR_LINES = 20;

export async function spawnStreamingCli(
  agentId: AgentId,
  spec: AgentSpawnSpec,
  input: Pick<AgentRunInput, "cwd" | "signal" | "emit">,
): Promise<AgentRunResult> {
  if (input.signal.aborted) {
    return {
      exitCode: null,
      aborted: true,
      commandPreview: spec.preview,
    };
  }

  return new Promise<AgentRunResult>((resolve) => {
    const hasStdin = spec.stdinText !== undefined;
    const useProcessGroup = process.platform !== "win32";
    const child = spawn(spec.command, spec.args, {
      cwd: input.cwd,
      env: spec.env,
      shell: false,
      detached: useProcessGroup,
      stdio: [hasStdin ? "pipe" : "ignore", "pipe", "pipe"],
    });

    let aborted = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let closeFallbackTimer: NodeJS.Timeout | undefined;
    const stderrLines: string[] = [];
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    const stdoutParser = new AgentStdoutParser(agentId, (events, raw) => {
      input.emit({ type: "raw", stream: "stdout", raw });
      for (const event of events) {
        input.emit(event);
      }
    });

    const stderrBuffer = new LineBuffer((line) => {
      if (isHarmlessStderrLine(line)) return;
      stderrLines.push(line);
      if (stderrLines.length > MAX_CAPTURED_STDERR_LINES) {
        stderrLines.shift();
      }
      input.emit({ type: "raw", stream: "stderr", raw: line });
    });

    const killProcessTree = (sig: NodeJS.Signals) => {
      if (settled) return;
      if (useProcessGroup && typeof child.pid === "number") {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // Fall back to signaling the direct child if process-group signaling fails
        }
      }
      if (child.exitCode === null) {
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      }
    };

    const finish = (exitCode: number | null, exitSignal: NodeJS.Signals | null = null) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
      input.signal.removeEventListener("abort", onAbort);

      const stdoutTail = stdoutDecoder.end();
      if (stdoutTail) stdoutParser.push(stdoutTail);
      const stderrTail = stderrDecoder.end();
      if (stderrTail) stderrBuffer.push(stderrTail);

      stdoutParser.flush();
      stderrBuffer.flush();

      if (!aborted && exitCode !== null && exitCode !== 0 && stderrLines.length > 0) {
        input.emit({
          type: "error",
          message: stderrLines.slice(-6).join("\n"),
        });
      }

      resolve({
        exitCode,
        ...(exitSignal ? { exitSignal } : {}),
        aborted,
        commandPreview: spec.preview,
      });
    };

    const onAbort = () => {
      if (aborted || settled || child.exitCode !== null || child.signalCode !== null) return;
      aborted = true;
      killProcessTree("SIGINT");
      killTimer = setTimeout(() => {
        killProcessTree("SIGTERM");
      }, 1500);
      killTimer.unref?.();
      forceKillTimer = setTimeout(() => {
        killProcessTree("SIGKILL");
        closeFallbackTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(child.exitCode, child.signalCode);
        }, 1000);
        closeFallbackTimer.unref?.();
      }, 4000);
      forceKillTimer.unref?.();
    };

    if (input.signal.aborted) {
      onAbort();
    } else {
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      const decoded = stdoutDecoder.write(chunk);
      if (decoded) {
        stdoutParser.push(decoded);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const decoded = stderrDecoder.write(chunk);
      if (decoded) {
        stderrBuffer.push(decoded);
      }
    });

    child.on("error", (error) => {
      input.emit({
        type: "error",
        message: `启动进程失败 (${spec.command}): ${error.message}`,
      });
      finish(1);
    });

    child.on("close", (code, signal) => {
      finish(code, signal);
    });

    if (spec.stdinText !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE if child closes stdin or exits early
      });
      child.stdin.write(spec.stdinText);
      child.stdin.end();
    }
  });
}
