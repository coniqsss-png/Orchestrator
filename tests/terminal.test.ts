import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  handleAuthorizedTerminalWrite,
  MAX_TERMINAL_WRITE_BYTES,
  TerminalService,
  type TerminalEvent,
} from "../electron/terminal/TerminalService";

let activeService: TerminalService | null = null;

afterEach(() => {
  activeService?.stopAll();
  activeService = null;
});

function waitForOutput(
  getOutput: () => string,
  predicate: (text: string) => boolean,
  timeoutMs = 5000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const current = getOutput();
      if (predicate(current)) {
        clearInterval(timer);
        resolve(current);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for terminal output. Got:\n${current}`));
      }
    }, 40);
  });
}

describe("TerminalService interactive shell", () => {
  it("runs interactive commands cleanly under piped stdio without tcgetattr errors", async () => {
    const service = new TerminalService();
    activeService = service;
    const cwd = os.tmpdir();
    let collected = "";

    service.subscribe((event) => {
      if (event.type === "terminal-output") {
        collected += event.data;
      }
    });

    const started = service.start(cwd);
    expect(started.running).toBe(true);

    service.write(cwd, "echo ORCHESTRATOR_PTY_OK\n");
    const output = await waitForOutput(
      () => collected,
      (text) => text.includes("ORCHESTRATOR_PTY_OK"),
    );

    expect(output).not.toContain("tcgetattr");
    expect(output).not.toContain("Operation not supported on socket");

    // Verify shell state persists across commands (export / pwd)
    service.write(cwd, "export ORCH_TEST_VAR=42\n");
    service.write(cwd, "echo VAL=$ORCH_TEST_VAR\n");
    const output2 = await waitForOutput(
      () => collected,
      (text) => text.includes("VAL=42"),
    );
    expect(output2).toContain("VAL=42");

    service.stop(cwd);
  });

  it("preserves UTF-8 output and terminates child shell processes cleanly on stop/dispose", async () => {
    const service = new TerminalService();
    activeService = service;
    const cwd = os.tmpdir();
    let collected = "";

    service.subscribe((event) => {
      if (event.type === "terminal-output") {
        collected += event.data;
      }
    });

    service.start(cwd);
    // Print the shell's own PID and multi-byte UTF-8 text
    service.write(cwd, "echo SHELL_PID=$$ 中文输出测试\n");
    const output = await waitForOutput(
      () => collected,
      (text) => /SHELL_PID=\d+/.test(text) && text.includes("中文输出测试"),
    );

    const pidMatch = /SHELL_PID=(\d+)/.exec(output);
    expect(pidMatch).not.toBeNull();
    const shellPid = Number(pidMatch![1]);

    // Dispose stops the PTY bridge and terminates the interactive shell cleanly (no orphan)
    service.dispose(cwd);

    // Wait briefly for the PTY bridge shutdown to reap the interactive shell
    let alive = true;
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      try {
        process.kill(shellPid, 0);
        await new Promise((r) => setTimeout(r, 50));
      } catch {
        alive = false;
        break;
      }
    }
    expect(alive).toBe(false);
  });

  it("refuses to spawn on a missing directory and reports accurate isRunning() state across lifecycle", async () => {
    const service = new TerminalService();
    activeService = service;

    const missingDir = path.join(os.tmpdir(), `orchestrator-missing-term-${Date.now()}`);
    expect(fs.existsSync(missingDir)).toBe(false);

    const missingRes = service.start(missingDir);
    expect(missingRes.running).toBe(false);
    expect(missingRes.buffer).toContain("工作目录不存在");
    expect(service.isRunning(missingDir)).toBe(false);

    // Calling write() on a missing directory must also remain non-running
    service.write(missingDir, "echo should-not-run\n");
    expect(service.isRunning(missingDir)).toBe(false);

    // Valid directory transitions cleanly through start -> isRunning -> stopAll(true)
    const validDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-term-valid-"));
    try {
      const started = service.start(validDir);
      expect(started.running).toBe(true);
      expect(service.isRunning(validDir)).toBe(true);

      service.stop(validDir);
      expect(service.isRunning(validDir)).toBe(false);

      // Force stopAll cleans up any pending kill timers cleanly
      service.stopAll(true);
      expect(service.isRunning(validDir)).toBe(false);
    } finally {
      fs.rmSync(validDir, { recursive: true, force: true });
    }
  });

  it("treats clear() and stop() on untracked paths as no-ops without inserting session Map entries", () => {
    const service = new TerminalService();
    activeService = service;

    const unknownDir = path.join(os.tmpdir(), `orchestrator-untracked-term-${Date.now()}`);
    expect(service.hasSession(unknownDir)).toBe(false);

    service.clear(unknownDir);
    service.stop(unknownDir);
    expect(service.hasSession(unknownDir)).toBe(false);
    expect(service.isRunning(unknownDir)).toBe(false);

    const validDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-term-clear-"));
    try {
      const started = service.start(validDir);
      expect(started.running).toBe(true);
      expect(started.buffer.length).toBeGreaterThan(0);
      expect(service.hasSession(validDir)).toBe(true);

      service.clear(validDir);
      // Calling start() on an already-running session returns the cleared buffer
      expect(service.start(validDir).buffer).toBe("");

      service.dispose(validDir);
      expect(service.hasSession(validDir)).toBe(false);
    } finally {
      fs.rmSync(validDir, { recursive: true, force: true });
    }
  });

  it("prevents session leaks on invalid paths, emits terminal-exit on explicit stop/dispose, and enforces write bounds & unconditional authorization (B18)", async () => {
    const service = new TerminalService();
    activeService = service;
    const events: TerminalEvent[] = [];
    service.subscribe((event) => {
      events.push(event);
    });

    // 1. start() and write() on missing paths or regular files must NOT insert dead sessions Map entries
    const missingDir = path.join(os.tmpdir(), `orchestrator-b18-missing-${Date.now()}`);
    const missingRes = service.start(missingDir);
    expect(missingRes.running).toBe(false);
    expect(service.hasSession(missingDir)).toBe(false);
    expect(service.write(missingDir, "echo nope\n")).toBe(false);
    expect(service.hasSession(missingDir)).toBe(false);

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-b18-term-"));
    const regularFile = path.join(tempRoot, "not-a-dir.txt");
    fs.writeFileSync(regularFile, "hello", "utf8");
    try {
      const fileStart = service.start(regularFile);
      expect(fileStart.running).toBe(false);
      expect(service.hasSession(regularFile)).toBe(false);

      // 2. Explicit stop() emits terminal-exit synchronously with code: null and does not double-emit on child close
      const started = service.start(tempRoot);
      expect(started.running).toBe(true);
      expect(service.hasSession(tempRoot)).toBe(true);

      // Oversized write (> MAX_TERMINAL_WRITE_BYTES) is rejected cleanly while keeping shell healthy
      const oversized = "x".repeat(MAX_TERMINAL_WRITE_BYTES + 64);
      expect(service.write(tempRoot, oversized)).toBe(false);
      expect(
        handleAuthorizedTerminalWrite(service, tempRoot, oversized, () => true),
      ).toBe(false);
      expect(service.isRunning(tempRoot)).toBe(true);

      // Normal authorized write still executes cleanly
      let outputAfterOversized = "";
      const unsub = service.subscribe((event) => {
        if (event.type === "terminal-output") {
          outputAfterOversized += event.data;
        }
      });
      expect(
        handleAuthorizedTerminalWrite(service, tempRoot, "echo B18_ALIVE_OK\n", () => true),
      ).toBe(true);
      await waitForOutput(
        () => outputAfterOversized,
        (text) => text.includes("B18_ALIVE_OK"),
      );
      unsub();

      events.length = 0;
      service.stop(tempRoot);
      expect(service.isRunning(tempRoot)).toBe(false);
      const exitEventsAfterStop = events.filter((e) => e.type === "terminal-exit");
      expect(exitEventsAfterStop).toEqual([
        { type: "terminal-exit", workspacePath: path.resolve(tempRoot), code: null },
      ]);

      // Wait briefly to ensure child close callback does not emit a duplicate terminal-exit
      await new Promise((r) => setTimeout(r, 150));
      expect(events.filter((e) => e.type === "terminal-exit")).toHaveLength(1);

      // 3. Unauthorized write against a stale running terminal unconditionally stops it and emits terminal-exit
      const restarted = service.start(tempRoot);
      expect(restarted.running).toBe(true);
      events.length = 0;
      const unauthorizedRes = handleAuthorizedTerminalWrite(
        service,
        tempRoot,
        "echo unauthorized\n",
        () => false,
      );
      expect(unauthorizedRes).toBe(false);
      expect(service.isRunning(tempRoot)).toBe(false);
      expect(events.filter((e) => e.type === "terminal-exit")).toEqual([
        { type: "terminal-exit", workspacePath: path.resolve(tempRoot), code: null },
      ]);
    } finally {
      service.dispose(tempRoot);
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("guards invalid workspace paths across all TerminalService methods and catches synchronous stdin.write throws (B36)", () => {
    const service = new TerminalService();
    activeService = service;

    // 1. Empty / NUL / non-string paths never throw in any method
    for (const badPath of ["", "   ", "/tmp/bad\0path", null as unknown as string, undefined as unknown as string]) {
      expect(service.isRunning(badPath)).toBe(false);
      expect(service.hasSession(badPath)).toBe(false);
      expect(service.start(badPath)).toEqual({ running: false, buffer: "" });
      expect(service.write(badPath, "ls\n")).toBe(false);
      expect(() => service.stop(badPath)).not.toThrow();
      expect(() => service.dispose(badPath)).not.toThrow();
      expect(() => service.clear(badPath)).not.toThrow();
    }

    // 2. Synchronous stdin.write throw (e.g. ERR_STREAM_WRITE_AFTER_END during teardown) returns false cleanly
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-b36-term-"));
    try {
      const started = service.start(tempRoot);
      expect(started.running).toBe(true);
      const internals = service as unknown as {
        sessions: Map<string, { child: { stdin: { write: () => boolean } } }>;
      };
      const session = internals.sessions.get(path.resolve(tempRoot))!;
      session.child.stdin.write = () => {
        const err = new Error("write after end") as NodeJS.ErrnoException;
        err.code = "ERR_STREAM_WRITE_AFTER_END";
        throw err;
      };
      expect(service.write(tempRoot, "echo hi\n")).toBe(false);
    } finally {
      service.dispose(tempRoot);
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
