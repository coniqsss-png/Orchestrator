import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalService } from "../electron/terminal/TerminalService";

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
});
