import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildAugmentedPath, findInPath, isExecutableFile } from "../agents/types";
import { stripAnsi } from "../preview/PreviewService";

const MAX_BUFFER_CHARS = 80_000;

/**
 * Lightweight kernel PTY bridge using Python stdlib `pty`.
 * Unlike macOS `/usr/bin/script`, this never calls `tcgetattr(0)` on parent stdin,
 * so it works reliably when spawned from Electron with piped stdio (Unix sockets).
 */
const PYTHON_PTY_BRIDGE = [
  "import errno, os, pty, select, signal, sys",
  "shell = sys.argv[1] if len(sys.argv) > 1 else '/bin/zsh'",
  "shell_args = sys.argv[2:] if len(sys.argv) > 2 else ['-f', '-i']",
  "pid, master_fd = pty.fork()",
  "if pid == 0:",
  "    os.execvp(shell, [shell, *shell_args])",
  "def _forward_term(signum, _frame):",
  "    try:",
  "        os.killpg(pid, signum)",
  "    except OSError:",
  "        try:",
  "            os.kill(pid, signum)",
  "        except OSError:",
  "            pass",
  "signal.signal(signal.SIGTERM, _forward_term)",
  "signal.signal(signal.SIGHUP, _forward_term)",
  "stdin_fd = sys.stdin.fileno()",
  "stdout_fd = sys.stdout.fileno()",
  "stdin_open = True",
  "while True:",
  "    read_fds = [master_fd] + ([stdin_fd] if stdin_open else [])",
  "    try:",
  "        ready, _, _ = select.select(read_fds, [], [], 0.25)",
  "    except InterruptedError:",
  "        continue",
  "    if master_fd in ready:",
  "        try:",
  "            data = os.read(master_fd, 4096)",
  "        except OSError as exc:",
  "            if exc.errno == errno.EIO:",
  "                break",
  "            raise",
  "        if not data:",
  "            break",
  "        os.write(stdout_fd, data)",
  "    if stdin_open and stdin_fd in ready:",
  "        data = os.read(stdin_fd, 4096)",
  "        if not data:",
  "            stdin_open = False",
  "            try:",
  "                os.write(master_fd, b'\\x04')",
  "            except OSError:",
  "                pass",
  "        else:",
  "            try:",
  "                os.write(master_fd, data)",
  "            except OSError:",
  "                break",
  "    try:",
  "        done_pid, status = os.waitpid(pid, os.WNOHANG)",
  "        if done_pid == pid:",
  "            sys.exit(os.waitstatus_to_exitcode(status))",
  "    except ChildProcessError:",
  "        break",
  "try:",
  "    _, status = os.waitpid(pid, 0)",
  "    sys.exit(os.waitstatus_to_exitcode(status))",
  "except ChildProcessError:",
  "    sys.exit(0)",
].join("\n");

export type TerminalEvent =
  | { type: "terminal-output"; workspacePath: string; data: string }
  | { type: "terminal-exit"; workspacePath: string; code: number | null };

interface TerminalSession {
  workspacePath: string;
  child: ChildProcess | null;
  buffer: string;
  usesPty: boolean;
}

function resolvePython3Binary(): string | null {
  const fromPath = findInPath("python3");
  const candidates = [
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/Library/Developer/CommandLineTools/usr/bin/python3",
    fromPath && fromPath !== "/usr/bin/python3" ? fromPath : null,
  ].filter((item): item is string => Boolean(item));

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  // Only fall back to /usr/bin/python3 if Xcode CLT is actually installed (avoids Apple stub prompt)
  if (
    isExecutableFile("/usr/bin/python3") &&
    (fs.existsSync("/Library/Developer/CommandLineTools/usr/bin/python3") ||
      fs.existsSync("/Applications/Xcode.app/Contents/Developer/usr/bin/python3"))
  ) {
    return "/usr/bin/python3";
  }
  return null;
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
      usesPty: false,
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
      PYTHONUNBUFFERED: "1",
    };

    const shellBin = fs.existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh";
    const shellArgs = shellBin.endsWith("zsh") ? ["-f", "-i"] : ["-i"];
    const python3Bin = process.platform !== "win32" ? resolvePython3Binary() : null;

    let child: ChildProcess;
    if (python3Bin) {
      session.usesPty = true;
      child = spawn(python3Bin, ["-u", "-c", PYTHON_PTY_BRIDGE, shellBin, ...shellArgs], {
        cwd,
        env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } else {
      session.usesPty = false;
      const pipeArgs = shellBin.endsWith("zsh") ? ["-f"] : [];
      child = spawn(shellBin, pipeArgs, {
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
    if (!session.child) return;

    // In pipe-fallback mode (no PTY), translate Ctrl+C into SIGINT and echo commands cleanly
    if (!session.usesPty) {
      if (data === "\x03") {
        if (session.child.pid) {
          try {
            process.kill(-session.child.pid, "SIGINT");
          } catch {
            // ignore
          }
        }
        const caret = "^C\n";
        session.buffer = `${session.buffer}${caret}`.slice(-MAX_BUFFER_CHARS);
        this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: caret });
        return;
      }
      const echo = `$ ${data}`;
      session.buffer = `${session.buffer}${echo}`.slice(-MAX_BUFFER_CHARS);
      this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: echo });
    }

    if (session.child.stdin && !session.child.stdin.destroyed) {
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
