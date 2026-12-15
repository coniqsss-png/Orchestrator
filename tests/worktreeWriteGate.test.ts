import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentOrchestrator } from "../electron/agents/registry";
import {
  spawnStreamingCli,
  type AgentAdapter,
  type AgentRunInput,
  type AgentRunResult,
} from "../electron/agents/types";
import { GitService } from "../electron/git/GitService";
import { resolveWorktreeKey, WorktreeWriteGate } from "../electron/git/WorktreeWriteGate";
import { LocalStore } from "../electron/store/LocalStore";
import { AGENT_ORDER, type AgentDetection, type AgentId } from "../shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTempGitRepo(prefix = "orch-gate-repo-"): string {
  const repo = makeTempDir(prefix);
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "gate@orchestrator.local"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Gate Test"], { cwd: repo, stdio: "ignore" });
  fs.mkdirSync(path.join(repo, "app"), { recursive: true });
  fs.mkdirSync(path.join(repo, "web"), { recursive: true });
  fs.writeFileSync(path.join(repo, "shared.ts"), "export const v = 0;\n", "utf8");
  fs.writeFileSync(path.join(repo, "app", "a.ts"), "export const a = 1;\n", "utf8");
  fs.writeFileSync(path.join(repo, "web", "b.ts"), "export const b = 1;\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

function makeDetections(): Record<AgentId, AgentDetection> {
  const out = {} as Record<AgentId, AgentDetection>;
  for (const id of AGENT_ORDER) {
    out[id] = {
      id,
      status: "missing",
      binaryPath: null,
      runnerCommand: null,
      version: null,
      detail: "missing",
      checkedAt: "",
      models: [],
    };
  }
  out.codex = {
    id: "codex",
    status: "ready",
    binaryPath: "/codex",
    runnerCommand: "/codex",
    version: "1.0.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "gpt-5",
        name: "GPT-5",
        agentId: "codex",
        supportedEfforts: ["medium", "high"],
        defaultEffort: "medium",
        contextWindow: 200_000,
      },
    ],
  };
  out.devin = {
    id: "devin",
    status: "ready",
    binaryPath: "/devin",
    runnerCommand: "/devin",
    version: "1.0.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "devin-swe",
        name: "Devin SWE",
        agentId: "devin",
        supportedEfforts: ["medium"],
        defaultEffort: "medium",
        contextWindow: 200_000,
      },
    ],
  };
  return out;
}

function waitForTurnFinished(orchestrator: AgentOrchestrator, threadId: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const unsub = orchestrator.subscribe((ev) => {
      if (ev.type === "turn-finished" && ev.threadId === threadId) {
        unsub();
        resolve();
      }
    });
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("WorktreeWriteGate & cross-session single-writer coordination (PR 1)", () => {
  it("resolves canonical Git worktree identity across subdirs/symlinks while separating linked worktrees", async () => {
    const repo = createTempGitRepo();
    const symlinkPath = path.join(makeTempDir("orch-gate-link-"), "repo-link");
    if (process.platform !== "win32") {
      fs.symlinkSync(repo, symlinkPath);
    }

    const wt1 = path.join(makeTempDir("orch-gate-wt1-"), "wt1");
    const wt2 = path.join(makeTempDir("orch-gate-wt2-"), "wt2");
    execFileSync("git", ["worktree", "add", "-b", "feat/wt1", wt1], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "feat/wt2", wt2], { cwd: repo, stdio: "ignore" });

    const rootKey = await resolveWorktreeKey(repo);
    const appKey = await resolveWorktreeKey(path.join(repo, "app"));
    const webKey = await resolveWorktreeKey(path.join(repo, "web"));
    const nestedNewFileKey = await resolveWorktreeKey(path.join(repo, "web", "new", "file.ts"));
    const wt1Key = await resolveWorktreeKey(wt1);
    const wt2Key = await resolveWorktreeKey(wt2);

    expect(rootKey.startsWith("git:")).toBe(true);
    expect(appKey).toBe(rootKey);
    expect(webKey).toBe(rootKey);
    expect(nestedNewFileKey).toBe(rootKey);
    if (process.platform !== "win32") {
      expect(await resolveWorktreeKey(path.join(symlinkPath, "app"))).toBe(rootKey);
    }
    expect(wt1Key).not.toBe(rootKey);
    expect(wt2Key).not.toBe(rootKey);
    expect(wt1Key).not.toBe(wt2Key);

    // Non-Git directory resolves to canonical `dir:` key
    const plain = makeTempDir("orch-gate-plain-");
    const plainKey = await resolveWorktreeKey(plain);
    expect(plainKey.startsWith("dir:")).toBe(true);
  });

  it("acquires multi-key leases atomically in sorted order and honors FIFO wait/cancel & stuck-process polling", async () => {
    let alive = true;
    const gate = new WorktreeWriteGate({
      isProcessGroupAlive: () => alive,
      stuckPollIntervalMs: 20,
    });

    const first = gate.tryAcquire(["git:/repo/b"], { kind: "agent-run", label: "A" });
    expect(first.ok).toBe(true);

    // Attempting atomic acquire of [b, a] must fail and MUST NOT leave `a` locked
    const partial = gate.tryAcquire(["git:/repo/b", "git:/repo/a"], { kind: "merge", label: "M" });
    expect(partial.ok).toBe(false);
    expect(gate.getHolder("git:/repo/a")).toBeUndefined();

    // FIFO waiters with cancellation of the middle waiter
    const order: string[] = [];
    gate.enqueueWaiter("git:/repo/b", { threadId: "t1", onReady: () => { order.push("t1"); } });
    const w2 = gate.enqueueWaiter("git:/repo/b", { threadId: "t2", onReady: () => { order.push("t2"); } });
    gate.enqueueWaiter("git:/repo/b", { threadId: "t3", onReady: () => { order.push("t3"); } });
    expect(gate.cancelWaiter(w2.waiterId)).toBe(true);

    // Unconfirmed exit with live process group MUST hold the lock in `stuck` state
    if (first.ok) {
      expect(gate.releaseWithProcessCheck(first.lease, 424242, false)).toBe(false);
      expect(gate.getHolder("git:/repo/b")?.state).toBe("stuck");
      expect(gate.tryAcquire(["git:/repo/b"], { kind: "file-save", label: "S" }).ok).toBe(false);

      // Once OS confirms exit, poll releases lock automatically and wakes t1 -> t3
      alive = false;
      await waitUntil(() => order.length === 2);
      expect(order).toEqual(["t1", "t3"]);
      expect(gate.getHolder("git:/repo/b")).toBeUndefined();
    }
    gate.dispose();
  });

  it("Scenario 1: allows only one writable session per Git worktree (across subdirs), queues on wait, blocks rollback/save, and exempts sandboxed plan-only runs", async () => {
    const repo = createTempGitRepo();
    const storeDir = makeTempDir("orch-gate-s1-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const git = new GitService(makeTempDir("orch-gate-s1-wt-"));
    const gate = new WorktreeWriteGate();
    const orchestrator = new AgentOrchestrator(store, git, undefined, gate);

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();

    const wsApp = store.addWorkspace(path.join(repo, "app"));
    const wsWeb = store.addWorkspace(path.join(repo, "web"));
    const threadA = store.createThread(wsApp.id, "codex");
    const threadB = store.createThread(wsWeb.id, "codex");
    const threadReadOnly = store.createThread(wsWeb.id, "codex");
    const threadDevin = store.createThread(wsWeb.id, "devin");

    let releaseA!: () => void;
    const aStarted = new Promise<void>((resolve) => {
      internals.adapters.codex = {
        id: "codex",
        readOnlyEnforcement: "sandbox",
        detect: async () => internals.detections.codex,
        buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
        runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
          if (input.prompt.includes("task-A")) {
            resolve();
            await new Promise<void>((r) => { releaseA = r; });
          }
          input.emit({ type: "text_replace", text: `done:${input.cwd}` });
          return { exitCode: 0, aborted: false, commandPreview: "codex" };
        },
      };
    });
    let devinRuns = 0;
    internals.adapters.devin = {
      id: "devin",
      readOnlyEnforcement: "none",
      detect: async () => internals.detections.devin,
      buildSpawnSpec: async () => ({ command: "devin", args: [], env: {}, preview: "devin" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        devinRuns += 1;
        input.emit({ type: "text_replace", text: "devin" });
        return { exitCode: 0, aborted: false, commandPreview: "devin" };
      },
    };

    // Start writable task A in repo/app
    const doneA = waitForTurnFinished(orchestrator, threadA.id);
    const resA = await orchestrator.sendMessage({
      threadId: threadA.id,
      prompt: "task-A",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
    });
    expect(resA.ok).toBe(true);
    await aStarted;

    // Writable task B in repo/web (same worktree!) MUST be rejected with worktree_busy & no history appended
    const resB = await orchestrator.sendMessage({
      threadId: threadB.id,
      prompt: "task-B",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
    });
    expect(resB.ok).toBe(false);
    expect(resB.code).toBe("worktree_busy");
    expect(resB.lockHolder?.threadId).toBe(threadA.id);
    expect(store.getThread(threadB.id)!.turns).toHaveLength(0);

    // Built-in save lock on the same worktree MUST also be rejected while A holds it
    const saveAcq = await gate.tryAcquireForPaths([path.join(repo, "web", "b.ts")], {
      kind: "file-save",
      label: "保存文件",
    });
    expect(saveAcq.ok).toBe(false);

    // Non-enforced read-only adapter (Devin, readOnlyEnforcement="none") MUST NOT bypass write lock even in plan mode
    const resDevin = await orchestrator.sendMessage({
      threadId: threadDevin.id,
      prompt: "devin-plan",
      agentId: "devin",
      model: "devin-swe",
      permissionMode: "plan",
    });
    expect(resDevin.ok).toBe(false);
    expect(resDevin.code).toBe("worktree_busy");
    expect(devinRuns).toBe(0);

    // Sandboxed read-only task (`plan` + `sandbox`) IS allowed to run concurrently while A holds write lock!
    const doneRO = waitForTurnFinished(orchestrator, threadReadOnly.id);
    const resRO = await orchestrator.sendMessage({
      threadId: threadReadOnly.id,
      prompt: "read-only-inspect",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "plan",
    });
    expect(resRO.ok).toBe(true);
    await doneRO;

    // Enqueue task B with onBusy: "wait" -> stays queued until A finishes, then runs automatically
    const doneB = waitForTurnFinished(orchestrator, threadB.id);
    const resBQueued = await orchestrator.sendMessage({
      threadId: threadB.id,
      prompt: "task-B-queued",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
      onBusy: "wait",
    });
    expect(resBQueued.ok).toBe(true);
    expect(resBQueued.queued).toBe(true);
    expect(resBQueued.waiterId).toBeTruthy();
    expect(store.getThread(threadB.id)!.turns).toHaveLength(0);

    releaseA();
    await doneA;
    await doneB;
    expect(store.getThread(threadB.id)!.turns.some((t) => t.role === "assistant")).toBe(true);
    gate.dispose();
  });

  it("Scenario 2: allows two independent worktrees to modify the same file concurrently without blocking", async () => {
    const repo = createTempGitRepo();
    const wt1 = path.join(makeTempDir("orch-gate-s2-wt1-"), "wt1");
    const wt2 = path.join(makeTempDir("orch-gate-s2-wt2-"), "wt2");
    execFileSync("git", ["worktree", "add", "-b", "feat/a", wt1], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["worktree", "add", "-b", "feat/b", wt2], { cwd: repo, stdio: "ignore" });

    const store = new LocalStore(path.join(makeTempDir("orch-gate-s2-"), "state.json"));
    const git = new GitService(makeTempDir("orch-gate-s2-wtbase-"));
    const orchestrator = new AgentOrchestrator(store, git);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();

    const ws1 = store.addWorkspace(wt1);
    const ws2 = store.addWorkspace(wt2);
    const t1 = store.createThread(ws1.id, "codex");
    const t2 = store.createThread(ws2.id, "codex");

    let running = 0;
    let peakRunning = 0;
    let bothStartedResolve!: () => void;
    const bothStarted = new Promise<void>((r) => { bothStartedResolve = r; });

    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        running += 1;
        peakRunning = Math.max(peakRunning, running);
        if (running === 2) bothStartedResolve();
        await bothStarted;
        const label = input.cwd === wt1 ? "wt1-value" : "wt2-value";
        fs.writeFileSync(path.join(input.cwd, "shared.ts"), `export const v = "${label}";\n`, "utf8");
        running -= 1;
        input.emit({ type: "text_replace", text: label });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const done1 = waitForTurnFinished(orchestrator, t1.id);
    const done2 = waitForTurnFinished(orchestrator, t2.id);
    const [r1, r2] = await Promise.all([
      orchestrator.sendMessage({ threadId: t1.id, prompt: "edit 1", agentId: "codex", model: "gpt-5", permissionMode: "edit" }),
      orchestrator.sendMessage({ threadId: t2.id, prompt: "edit 2", agentId: "codex", model: "gpt-5", permissionMode: "edit" }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    await Promise.all([done1, done2]);

    expect(peakRunning).toBe(2);
    expect(fs.readFileSync(path.join(wt1, "shared.ts"), "utf8")).toContain("wt1-value");
    expect(fs.readFileSync(path.join(wt2, "shared.ts"), "utf8")).toContain("wt2-value");
  });

  it("Scenario 3: keeps the worktree write lock held after abort until the real managed subprocess actually exits", async () => {
    const repo = createTempGitRepo();
    const store = new LocalStore(path.join(makeTempDir("orch-gate-s3-"), "state.json"));
    const git = new GitService(makeTempDir("orch-gate-s3-wt-"));
    const gate = new WorktreeWriteGate();
    const orchestrator = new AgentOrchestrator(store, git, undefined, gate);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();

    const ws = store.addWorkspace(repo);
    const threadA = store.createThread(ws.id, "codex");
    const threadB = store.createThread(ws.id, "codex");
    const readyFile = path.join(makeTempDir("orch-gate-s3-sig-"), "ready");
    const scriptPath = path.join(makeTempDir("orch-gate-s3-bin-"), "slow-exit.mjs");
    fs.writeFileSync(
      scriptPath,
      [
        'import fs from "node:fs";',
        `const ready = ${JSON.stringify(readyFile)};`,
        "let exiting = false;",
        "const onSig = () => { if (exiting) return; exiting = true; setTimeout(() => process.exit(0), 220); };",
        'process.on("SIGINT", onSig);',
        'process.on("SIGTERM", onSig);',
        'fs.writeFileSync(ready, String(process.pid), "utf8");',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8",
    );

    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async (input) => ({
        command: process.execPath,
        args: input.prompt.includes("slow-A") ? [scriptPath] : ["-e", 'console.log("ok")'],
        env: process.env,
        preview: "node",
      }),
      runTurn: async (input) => {
        const spec = input.precomputedSpec!;
        if (input.prompt.includes("slow-A")) {
          return spawnStreamingCli("codex", spec, input, {
            abortTermDelayMs: 60,
            abortKillDelayMs: 1_500,
            closeFallbackDelayMs: 1_000,
          });
        }
        input.emit({ type: "text_replace", text: "b-ok" });
        return { exitCode: 0, aborted: false, commandPreview: "node" };
      },
    };

    const doneA = waitForTurnFinished(orchestrator, threadA.id);
    const resA = await orchestrator.sendMessage({
      threadId: threadA.id,
      prompt: "slow-A",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
    });
    expect(resA.ok).toBe(true);
    await waitUntil(() => fs.existsSync(readyFile));

    // Abort A: subprocess traps SIGINT/SIGTERM and lingers ~220ms -> lock MUST stay held in `stopping` state!
    orchestrator.abortThread(threadA.id);
    const resBDuringStop = await orchestrator.sendMessage({
      threadId: threadB.id,
      prompt: "fast-B",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
    });
    expect(resBDuringStop.ok).toBe(false);
    expect(resBDuringStop.code).toBe("worktree_busy");
    expect(resBDuringStop.lockHolder?.state).toBe("stopping");

    // Once subprocess actually exits and A finishes, B acquires the lock and succeeds cleanly
    await doneA;
    const doneB = waitForTurnFinished(orchestrator, threadB.id);
    const resBAfterExit = await orchestrator.sendMessage({
      threadId: threadB.id,
      prompt: "fast-B",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
    });
    expect(resBAfterExit.ok, resBAfterExit.error).toBe(true);
    await doneB;
    gate.dispose();
  });
});
