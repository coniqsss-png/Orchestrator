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
});
