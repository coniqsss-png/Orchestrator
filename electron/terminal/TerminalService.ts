import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildAugmentedPath } from "../agents/types";
import { stripAnsi } from "../preview/PreviewService";

const MAX_BUFFER_CHARS = 80_000;

export type TerminalEvent =
  | { type: "terminal-output"; workspacePath: string; data: string }
  | { type: "terminal-exit"; workspacePath: string; code: number | null };

interface TerminalSession {
  workspacePath: string;
  child: ChildProcess | null;
  buffer: string;
}

function cleanTerminalOutput(raw: string): string {
  // Strip ANSI CSI/OSC sequences and normalize CRLF / standalone CR
  const noOsc = raw.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
  const noAnsi = stripAnsi(noOsc);
  return noAnsi
    .replace(/\r\n/g, "\n")
    .replace(/\u0007/g, "")
    .replace(/\u0008/g, "")
    .replace(/\r/g, "\n");
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  const pid = child.pid;
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }, 1000);
  timer.unref();
}

export class TerminalService {
  private sessions = new Map<string, TerminalSession>();
  private listeners = new Set<(event: TerminalEvent) => void>();

  subscribe(listener: (event: TerminalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: TerminalEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private getOrCreate(workspacePath: string): TerminalSession {
    const key = path.resolve(workspacePath);
    const existing = this.sessions.get(key);
    if (existing) return existing;
    const created: TerminalSession = {
      workspacePath: key,
      child: null,
      buffer: "",
    };
    this.sessions.set(key, created);
    return created;
  }

  start(workspacePath: string): { running: boolean; buffer: string } {
    const session = this.getOrCreate(workspacePath);
    if (session.child && !session.child.killed) {
      return { running: true, buffer: session.buffer };
    }

    const cwd = fs.existsSync(session.workspacePath) ? session.workspacePath : process.cwd();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: buildAugmentedPath(),
      TERM: "dumb",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
      SHELL_SESSIONS_DISABLE: "1",
      PROMPT_EOL_MARK: "",
      PS1: "$ ",
    };

    let child: ChildProcess;
    if (process.platform === "darwin" && fs.existsSync("/usr/bin/script")) {
      child = spawn("/usr/bin/script", ["-q", "/dev/null", "/bin/zsh", "-f", "-i"], {
        cwd,
        env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } else {
      child = spawn("/bin/sh", ["-i"], {
        cwd,
        env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }

    session.child = child;
    const banner = `[终端已启动 · ${cwd}]\n`;
    session.buffer = `${session.buffer}${banner}`.slice(-MAX_BUFFER_CHARS);
    this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: banner });

    const onChunk = (buf: Buffer) => {
      if (session.child !== child) return;
      const cleaned = cleanTerminalOutput(buf.toString("utf8"));
      if (!cleaned) return;
      session.buffer = `${session.buffer}${cleaned}`.slice(-MAX_BUFFER_CHARS);
      this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: cleaned });
    };

    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);

    child.on("close", (code) => {
      if (session.child !== child) return;
      session.child = null;
      const exitMsg = `\n[终端会话已退出 (${code ?? 0})]\n`;
      session.buffer = `${session.buffer}${exitMsg}`.slice(-MAX_BUFFER_CHARS);
      this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: exitMsg });
      this.emit({ type: "terminal-exit", workspacePath: session.workspacePath, code });
    });

    child.on("error", (error) => {
      if (session.child !== child) return;
      session.child = null;
      const errMsg = `\n[终端启动失败: ${error.message}]\n`;
      session.buffer = `${session.buffer}${errMsg}`.slice(-MAX_BUFFER_CHARS);
      this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: errMsg });
      this.emit({ type: "terminal-exit", workspacePath: session.workspacePath, code: 1 });
    });

    return { running: true, buffer: session.buffer };
  }

  write(workspacePath: string, data: string): void {
    const session = this.getOrCreate(workspacePath);
    if (!session.child || session.child.killed) {
      this.start(workspacePath);
    }
    if (session.child?.stdin && !session.child.stdin.destroyed) {
      session.child.stdin.write(data);
    }
  }

  stop(workspacePath: string): void {
    const key = path.resolve(workspacePath);
    const session = this.sessions.get(key);
    if (!session?.child) return;
    const child = session.child;
    session.child = null;
    killProcessTree(child);
  }

  clear(workspacePath: string): void {
    const session = this.getOrCreate(workspacePath);
    session.buffer = "";
  }

  stopAll(): void {
    for (const session of this.sessions.values()) {
      if (session.child) {
        killProcessTree(session.child);
        session.child = null;
      }
    }
  }
}
