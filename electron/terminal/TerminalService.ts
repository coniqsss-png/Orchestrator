import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { buildAugmentedPath, findInPath, isExecutableFile } from "../agents/types";
import { stripAnsi } from "../preview/PreviewService";

const MAX_BUFFER_CHARS = 80_000;

/**
 * Lightweight kernel PTY bridge using Python stdlib `pty`.
 * Unlike macOS `/usr/bin/script`, this never calls `tcgetattr(0)` on parent stdin,
 * so it works reliably when spawned from Electron with piped stdio (Unix sockets).
 * Also ensures the spawned interactive shell & its entire process group are cleanly
 * terminated (SIGHUP -> SIGTERM -> SIGKILL) when the bridge receives SIGTERM or stdin EOF.
 */
const PYTHON_PTY_BRIDGE = [
  "import errno, os, pty, select, signal, sys, time",
  "shell = sys.argv[1] if len(sys.argv) > 1 else '/bin/zsh'",
  "shell_args = sys.argv[2:] if len(sys.argv) > 2 else ['-f', '-i']",
  "pid, master_fd = pty.fork()",
  "if pid == 0:",
  "    try:",
  "        os.execvp(shell, [shell, *shell_args])",
  "    except BaseException:",
  "        os._exit(127)",
  "def _kill_child(sig):",
  "    try:",
  "        os.killpg(pid, sig)",
  "    except OSError:",
  "        try:",
  "            os.kill(pid, sig)",
  "        except OSError:",
  "            pass",
  "def _write_all(fd, data):",
  "    view = memoryview(data)",
  "    total = 0",
  "    while total < len(view):",
  "        n = os.write(fd, view[total:])",
  "        if n <= 0:",
  "            break",
  "        total += n",
  "shutting_down = False",
  "def _forward_term(_signum, _frame):",
  "    global shutting_down",
  "    shutting_down = True",
  "    _kill_child(signal.SIGHUP)",
  "    _kill_child(signal.SIGTERM)",
  "signal.signal(signal.SIGTERM, _forward_term)",
  "signal.signal(signal.SIGHUP, _forward_term)",
  "signal.signal(signal.SIGPIPE, signal.SIG_DFL)",
  "stdin_fd = sys.stdin.fileno()",
  "stdout_fd = sys.stdout.fileno()",
  "stdin_open = True",
  "exit_code = 0",
  "try:",
  "    while not shutting_down:",
  "        read_fds = [master_fd] + ([stdin_fd] if stdin_open else [])",
  "        try:",
  "            ready, _, _ = select.select(read_fds, [], [], 0.25)",
  "        except InterruptedError:",
  "            continue",
  "        except OSError:",
  "            break",
  "        if master_fd in ready:",
  "            try:",
  "                data = os.read(master_fd, 4096)",
  "            except OSError as exc:",
  "                if exc.errno == errno.EIO:",
  "                    break",
  "                raise",
  "            if not data:",
  "                break",
  "            try:",
  "                _write_all(stdout_fd, data)",
  "            except OSError:",
  "                shutting_down = True",
  "                break",
  "        if stdin_open and stdin_fd in ready:",
  "            try:",
  "                data = os.read(stdin_fd, 4096)",
  "            except OSError:",
  "                data = b''",
  "            if not data:",
  "                stdin_open = False",
  "                shutting_down = True",
  "                _kill_child(signal.SIGHUP)",
  "                _kill_child(signal.SIGTERM)",
  "                break",
  "            try:",
  "                _write_all(master_fd, data)",
  "            except OSError:",
  "                break",
  "        try:",
  "            done_pid, status = os.waitpid(pid, os.WNOHANG)",
  "            if done_pid == pid:",
  "                exit_code = os.waitstatus_to_exitcode(status)",
  "                sys.exit(exit_code)",
  "        except ChildProcessError:",
  "            sys.exit(0)",
  "    if shutting_down:",
  "        _kill_child(signal.SIGHUP)",
  "        _kill_child(signal.SIGTERM)",
  "        deadline = time.monotonic() + 0.4",
  "        while time.monotonic() < deadline:",
  "            try:",
  "                done_pid, status = os.waitpid(pid, os.WNOHANG)",
  "                if done_pid == pid:",
  "                    exit_code = os.waitstatus_to_exitcode(status)",
  "                    break",
  "            except ChildProcessError:",
  "                break",
  "            time.sleep(0.03)",
  "        else:",
  "            _kill_child(signal.SIGKILL)",
  "            try:",
  "                _, status = os.waitpid(pid, 0)",
  "                exit_code = os.waitstatus_to_exitcode(status)",
  "            except ChildProcessError:",
  "                pass",
  "    else:",
  "        try:",
  "            _, status = os.waitpid(pid, 0)",
  "            exit_code = os.waitstatus_to_exitcode(status)",
  "        except ChildProcessError:",
  "            pass",
  "finally:",
  "    try:",
  "        os.close(master_fd)",
  "    except OSError:",
  "        pass",
  "    _kill_child(signal.SIGHUP)",
  "sys.exit(exit_code)",
].join("\n");

export const MAX_TERMINAL_WRITE_BYTES = 256 * 1024;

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

function isChildRunning(child: ChildProcess | null): child is ChildProcess {
  return Boolean(child && !child.killed && child.exitCode === null && child.signalCode === null);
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
        // ignore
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
    child.stdin?.end();
  } catch {
    // ignore
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  const timer = setTimeout(() => {
    if (pendingKillTimers.get(pid) === timer) {
      pendingKillTimers.delete(pid);
    }
    if (isProcessGroupAlive(pid)) {
      forceKillPid(pid, child);
    }
  }, 1000);
  timer.unref();
  pendingKillTimers.set(pid, timer);

  const clearIfDead = () => {
    if (!isProcessGroupAlive(pid)) {
      if (pendingKillTimers.get(pid) === timer) {
        clearTimeout(timer);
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

function normalizeWorkspacePathKey(workspacePath: unknown): string | null {
  if (typeof workspacePath !== "string" || !workspacePath.trim() || workspacePath.includes("\0")) {
    return null;
  }
  return path.resolve(workspacePath);
}

export class TerminalService {
  private sessions = new Map<string, TerminalSession>();
  private listeners = new Set<(event: TerminalEvent) => void>();
  private pendingKillTimers = new Map<number, ReturnType<typeof setTimeout>>();

  subscribe(listener: (event: TerminalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isRunning(workspacePath: string): boolean {
    const key = normalizeWorkspacePathKey(workspacePath);
    if (!key) return false;
    const session = this.sessions.get(key);
    return Boolean(session && isChildRunning(session.child));
  }

  hasSession(workspacePath: string): boolean {
    const key = normalizeWorkspacePathKey(workspacePath);
    if (!key) return false;
    return this.sessions.has(key);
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
    if (typeof workspacePath !== "string" || !workspacePath.trim() || workspacePath.includes("\0")) {
      return { running: false, buffer: "" };
    }
    const key = path.resolve(workspacePath);
    const existing = this.sessions.get(key);
    if (existing && isChildRunning(existing.child)) {
      return { running: true, buffer: existing.buffer };
    }

    let cwd: string;
    try {
      if (!fs.existsSync(key) || !fs.statSync(key).isDirectory()) {
        const errMsg = `[终端启动失败: 工作目录不存在 (${key})]\n`;
        if (existing) {
          existing.buffer = `${existing.buffer}${errMsg}`.slice(-MAX_BUFFER_CHARS);
          this.emit({ type: "terminal-output", workspacePath: existing.workspacePath, data: errMsg });
          return { running: false, buffer: existing.buffer };
        }
        this.emit({ type: "terminal-output", workspacePath: key, data: errMsg });
        return { running: false, buffer: errMsg };
      }
      cwd = key;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const errMsg = `[终端启动失败: 无法访问工作目录 (${detail})]\n`;
      if (existing) {
        existing.buffer = `${existing.buffer}${errMsg}`.slice(-MAX_BUFFER_CHARS);
        this.emit({ type: "terminal-output", workspacePath: existing.workspacePath, data: errMsg });
        return { running: false, buffer: existing.buffer };
      }
      this.emit({ type: "terminal-output", workspacePath: key, data: errMsg });
      return { running: false, buffer: errMsg };
    }

    const session = existing ?? this.getOrCreate(key);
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
    child.stdin?.on("error", () => {
      // Swallow EPIPE if child exits concurrently while writing
    });

    const banner = `[终端已启动 · ${cwd}]\n`;
    session.buffer = `${session.buffer}${banner}`.slice(-MAX_BUFFER_CHARS);
    this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: banner });

    const emitDecoded = (text: string) => {
      if (session.child !== child || !text) return;
      const cleaned = cleanTerminalOutput(text);
      if (!cleaned) return;
      session.buffer = `${session.buffer}${cleaned}`.slice(-MAX_BUFFER_CHARS);
      this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: cleaned });
    };

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    child.stdout?.on("data", (buf: Buffer) => emitDecoded(stdoutDecoder.write(buf)));
    child.stdout?.on("end", () => emitDecoded(stdoutDecoder.end()));
    child.stderr?.on("data", (buf: Buffer) => emitDecoded(stderrDecoder.write(buf)));
    child.stderr?.on("end", () => emitDecoded(stderrDecoder.end()));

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

  write(workspacePath: string, data: string): boolean {
    if (typeof workspacePath !== "string" || !workspacePath.trim() || workspacePath.includes("\0")) {
      return false;
    }
    if (typeof data !== "string" || data.length === 0) return false;
    const key = path.resolve(workspacePath);
    if (Buffer.byteLength(data, "utf8") > MAX_TERMINAL_WRITE_BYTES) {
      const existing = this.sessions.get(key);
      if (existing) {
        const errMsg = `\n[终端输入已拒绝: 单次写入超过上限（最大 ${Math.floor(MAX_TERMINAL_WRITE_BYTES / 1024)} KiB）]\n`;
        existing.buffer = `${existing.buffer}${errMsg}`.slice(-MAX_BUFFER_CHARS);
        this.emit({ type: "terminal-output", workspacePath: existing.workspacePath, data: errMsg });
      }
      return false;
    }

    let session = this.sessions.get(key);
    if (!session || !isChildRunning(session.child)) {
      const started = this.start(key);
      if (!started.running) return false;
      session = this.sessions.get(key);
    }
    if (!session || !isChildRunning(session.child)) return false;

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
        return true;
      }
      const echo = `$ ${data}`;
      session.buffer = `${session.buffer}${echo}`.slice(-MAX_BUFFER_CHARS);
      this.emit({ type: "terminal-output", workspacePath: session.workspacePath, data: echo });
    }

    if (session.child.stdin && !session.child.stdin.destroyed && session.child.stdin.writable) {
      try {
        session.child.stdin.write(data);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  stop(workspacePath: string): void {
    const key = normalizeWorkspacePathKey(workspacePath);
    if (!key) return;
    const session = this.sessions.get(key);
    if (!session?.child) return;
    const child = session.child;
    session.child = null;
    killProcessTree(child, this.pendingKillTimers);
    this.emit({ type: "terminal-exit", workspacePath: session.workspacePath, code: null });
  }

  dispose(workspacePath: string): void {
    const key = normalizeWorkspacePathKey(workspacePath);
    if (!key) return;
    const session = this.sessions.get(key);
    if (!session) return;
    const hadChild = Boolean(session.child);
    if (session.child) {
      const child = session.child;
      session.child = null;
      killProcessTree(child, this.pendingKillTimers);
    }
    this.sessions.delete(key);
    if (hadChild) {
      this.emit({ type: "terminal-exit", workspacePath: session.workspacePath, code: null });
    }
  }

  clear(workspacePath: string): void {
    const key = normalizeWorkspacePathKey(workspacePath);
    if (!key) return;
    const session = this.sessions.get(key);
    if (!session) return;
    session.buffer = "";
  }

  stopAll(force = false): void {
    for (const session of this.sessions.values()) {
      if (session.child) {
        killProcessTree(session.child, this.pendingKillTimers, force);
        session.child = null;
      }
    }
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

/**
 * Enforces unconditional workspace authorization and payload bounds for terminal IPC writes.
 * If a workspace/worktree is no longer authorized while a stale terminal process is still running,
 * stops the stale terminal immediately and rejects the write.
 */
export function handleAuthorizedTerminalWrite(
  service: TerminalService,
  workspacePath: string,
  data: string,
  isAuthorizedDir: (dirPath: string) => boolean,
): boolean {
  if (typeof workspacePath !== "string" || !workspacePath.trim() || workspacePath.includes("\0")) {
    return false;
  }
  if (typeof data !== "string" || data.length === 0) {
    return false;
  }
  if (!isAuthorizedDir(workspacePath)) {
    if (service.isRunning(workspacePath)) {
      service.stop(workspacePath);
    }
    return false;
  }
  if (Buffer.byteLength(data, "utf8") > MAX_TERMINAL_WRITE_BYTES) {
    return false;
  }
  return service.write(workspacePath, data);
}
