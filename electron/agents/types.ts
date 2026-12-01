import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentConfig,
  AgentDetection,
  AgentId,
  ImageAttachment,
  PermissionMode,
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
}

export interface AgentRunResult {
  exitCode: number | null;
  aborted: boolean;
  commandPreview: string;
}

export interface AgentAdapter {
  readonly id: AgentId;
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

export function splitExtraArgs(raw: string): string[] {
  const input = raw.trim();
  if (!input) return [];
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (const ch of input) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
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
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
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

export function formatCommandPreview(command: string, args: string[]): string {
  const escapeArg = (value: string) => {
    const clipped = value.length > 96 ? `${value.slice(0, 93)}...` : value;
    return /[\s"'\\]/.test(clipped) ? JSON.stringify(clipped) : clipped;
  };
  return [escapeArg(command), ...args.map(escapeArg)].join(" ");
}

export async function spawnStreamingCli(
  agentId: AgentId,
  spec: AgentSpawnSpec,
  input: Pick<AgentRunInput, "cwd" | "signal" | "emit">,
): Promise<AgentRunResult> {
  return new Promise<AgentRunResult>((resolve) => {
    const hasStdin = spec.stdinText !== undefined;
    const child = spawn(spec.command, spec.args, {
      cwd: input.cwd,
      env: spec.env,
      shell: false,
      stdio: [hasStdin ? "pipe" : "ignore", "pipe", "pipe"],
    });

    let aborted = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const stderrLines: string[] = [];

    const stdoutParser = new AgentStdoutParser(agentId, (events, raw) => {
      input.emit({ type: "raw", stream: "stdout", raw });
      for (const event of events) {
        input.emit(event);
      }
    });

    const stderrBuffer = new LineBuffer((line) => {
      if (isHarmlessStderrLine(line)) return;
      stderrLines.push(line);
      input.emit({ type: "raw", stream: "stderr", raw: line });
    });

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      input.signal.removeEventListener("abort", onAbort);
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
        aborted,
        commandPreview: spec.preview,
      });
    };

    const onAbort = () => {
      aborted = true;
      if (child.killed || child.exitCode !== null) return;
      try {
        child.kill("SIGINT");
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }, 1500);
      forceKillTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 4000);
    };

    if (input.signal.aborted) {
      onAbort();
    } else {
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutParser.push(chunk.toString("utf8"));
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer.push(chunk.toString("utf8"));
    });

    child.on("error", (error) => {
      input.emit({
        type: "error",
        message: `启动进程失败 (${spec.command}): ${error.message}`,
      });
      finish(1);
    });

    child.on("close", (code) => {
      finish(code);
    });

    if (spec.stdinText !== undefined && child.stdin) {
      child.stdin.write(spec.stdinText);
      child.stdin.end();
    }
  });
}
