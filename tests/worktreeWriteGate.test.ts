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

  it("blocks overlapping non-Git ancestor/descendant dir keys, keeps siblings separate, and wakes waiters on shutdown", async () => {
    const base = fs.realpathSync(makeTempDir("orch-gate-dir-"));
    const proj = path.join(base, "proj");
    const proj2 = path.join(base, "proj2");
    fs.mkdirSync(path.join(proj, "src"), { recursive: true });
    fs.mkdirSync(proj2, { recursive: true });

    const gate = new WorktreeWriteGate();
    const rootLease = await gate.tryAcquireForPaths([proj], { kind: "agent-run", label: "root" });
    expect(rootLease.ok).toBe(true);

    // Descendant must collide; sibling with shared prefix must NOT collide
    const childAttempt = await gate.tryAcquireForPaths([path.join(proj, "src", "a.ts")], {
      kind: "file-save",
      label: "child",
    });
    expect(childAttempt.ok).toBe(false);
    const siblingAttempt = await gate.tryAcquireForPaths([proj2], {
      kind: "file-save",
      label: "sibling",
    });
    expect(siblingAttempt.ok).toBe(true);
    if (siblingAttempt.ok) siblingAttempt.lease.release();

    // acquireWhenFreeForPaths must return promptly when beginShutdown() fires
    const startedAt = Date.now();
    const waitPromise = gate.acquireWhenFreeForPaths(
      [proj],
      { kind: "merge", label: "m" },
      { timeoutMs: 5_000, waitOnlyIfHolderKind: ["agent-run"] },
    );
    setTimeout(() => gate.beginShutdown(), 20);
    const waitRes = await waitPromise;
    expect(waitRes.ok).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(gate.enqueueWaiter(`dir:${proj}`, { threadId: "t", onReady: () => {} }).waiterId).toBe("");
    gate.dispose();
  });

  it("tracks multiple surviving PGIDs until all exit and clears plan-mode surviving PGIDs so they never poison edit runs", async () => {
    const alivePgids = new Set<number>([101, 202, 303]);
    const gate = new WorktreeWriteGate({
      isProcessGroupAlive: (pgid) => alivePgids.has(pgid),
      stuckPollIntervalMs: 15,
    });
    const leaseRes = gate.tryAcquire(["git:/repo/multi"], { kind: "agent-run", label: "multi" });
    expect(leaseRes.ok).toBe(true);
    if (leaseRes.ok) {
      expect(gate.releaseWithProcessCheck(leaseRes.lease, [101, 202], false)).toBe(false);
      expect(gate.getHolder("git:/repo/multi")?.state).toBe("stuck");
      // First exits, second still alive -> MUST remain stuck
      alivePgids.delete(101);
      await new Promise((r) => setTimeout(r, 45));
      expect(gate.getHolder("git:/repo/multi")?.state).toBe("stuck");
      // Second exits -> releases automatically
      alivePgids.delete(202);
      await waitUntil(() => gate.getHolder("git:/repo/multi") === undefined);
    }

    // Plan-mode surviving PGID (303, still alive) must NOT poison a later clean edit-mode run
    const repo = createTempGitRepo();
    const store = new LocalStore(path.join(makeTempDir("orch-gate-pgid-"), "state.json"));
    const orchestrator = new AgentOrchestrator(store, new GitService(makeTempDir("orch-gate-pgid-wt-")), undefined, gate);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input) => {
        input.emit({ type: "text_replace", text: "ok" });
        if (input.permissionMode === "plan") {
          return { exitCode: 0, aborted: false, commandPreview: "codex", processExitedConfirmed: false, survivingPgid: 303 };
        }
        return { exitCode: 0, aborted: false, commandPreview: "codex", processExitedConfirmed: true };
      },
    };
    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");

    const donePlan = waitForTurnFinished(orchestrator, thread.id);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "p", agentId: "codex", model: "gpt-5", permissionMode: "plan" })).ok).toBe(true);
    await donePlan;

    const doneEdit = waitForTurnFinished(orchestrator, thread.id);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "e", agentId: "codex", model: "gpt-5", permissionMode: "edit" })).ok).toBe(true);
    await doneEdit;
    expect(gate.listHolders()).toHaveLength(0);
    gate.dispose();
  });

  it("releases group edit steer lease when loop exits mid-acquire and deduplicates concurrent edit steers", async () => {
    const repo = createTempGitRepo();
    const gate = new WorktreeWriteGate();
    const store = new LocalStore(path.join(makeTempDir("orch-gate-steer-"), "state.json"));
    const orchestrator = new AgentOrchestrator(store, new GitService(makeTempDir("orch-gate-steer-wt-")), undefined, gate);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();
    let blocked1 = false;
    let releasePlanTurn!: () => void;
    let planTurnStarted!: () => void;
    const planStartedPromise = new Promise<void>((r) => { planTurnStarted = r; });
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input) => {
        if (input.permissionMode === "plan" && !blocked1) {
          blocked1 = true;
          planTurnStarted();
          await new Promise<void>((r) => { releasePlanTurn = r; });
        }
        input.emit({ type: "text_replace", text: "好的，收到。" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    const ws = store.addWorkspace(repo);
    const group = store.createGroupThread({
      workspaceId: ws.id,
      title: "G",
      permissionMode: "plan",
      groupMode: "round-robin",
      groupMaxRounds: 1,
      members: [{ id: "m1", handle: "Codex/GPT-5", role: "engineer", agentId: "codex", model: "gpt-5" }],
    });

    const done1 = waitForTurnFinished(orchestrator, group.id);
    expect((await orchestrator.sendMessage({ threadId: group.id, prompt: "hello", permissionMode: "plan" })).ok).toBe(true);
    await planStartedPromise;

    // Stall steer's resolveKey, finish the plan loop first, then release resolveKey
    let releaseResolve!: () => void;
    const resolveBarrier = new Promise<void>((r) => { releaseResolve = r; });
    const steerGate = new WorktreeWriteGate({
      resolveKey: async (cwd) => {
        await resolveBarrier;
        return resolveWorktreeKey(cwd);
      },
    });
    (orchestrator as unknown as { writeGate: WorktreeWriteGate }).writeGate = steerGate;

    const steerPromise = orchestrator.sendMessage({
      threadId: group.id,
      prompt: "switch to edit",
      permissionMode: "edit",
    });
    releasePlanTurn();
    await done1;
    releaseResolve();
    const steerRes = await steerPromise;
    expect(steerRes.ok).toBe(false);
    expect(steerGate.listHolders()).toHaveLength(0);

    // Concurrent edit steers while a new plan loop stays active MUST both succeed without self-conflict
    let blocked2 = false;
    let sawEditWave = false;
    let releasePlan2!: () => void;
    let plan2Started!: () => void;
    const plan2Promise = new Promise<void>((r) => { plan2Started = r; });
    internals.adapters.codex.runTurn = async (input) => {
      if (input.permissionMode === "plan" && !blocked2) {
        blocked2 = true;
        plan2Started();
        await new Promise<void>((r) => { releasePlan2 = r; });
      }
      if (input.permissionMode === "edit") {
        sawEditWave = true;
      }
      input.emit({ type: "text_replace", text: "done" });
      return { exitCode: 0, aborted: false, commandPreview: "codex" };
    };
    const done2 = waitForTurnFinished(orchestrator, group.id);
    expect((await orchestrator.sendMessage({ threadId: group.id, prompt: "hi2", permissionMode: "plan" })).ok).toBe(true);
    await plan2Promise;

    let releaseResolve2!: () => void;
    const barrier2 = new Promise<void>((r) => { releaseResolve2 = r; });
    const steerGate2 = new WorktreeWriteGate({
      resolveKey: async (cwd) => {
        await barrier2;
        return resolveWorktreeKey(cwd);
      },
    });
    (orchestrator as unknown as { writeGate: WorktreeWriteGate }).writeGate = steerGate2;
    const s1 = orchestrator.sendMessage({ threadId: group.id, prompt: "edit1", permissionMode: "edit" });
    const s2 = orchestrator.sendMessage({ threadId: group.id, prompt: "edit2", permissionMode: "edit" });
    releaseResolve2();
    const [sr1, sr2] = await Promise.all([s1, s2]);
    expect(sr1.ok, sr1.error).toBe(true);
    expect(sr2.ok, sr2.error).toBe(true);
    releasePlan2();
    await done2;
    expect(sawEditWave).toBe(true);
    expect(steerGate2.listHolders()).toHaveLength(0);
    gate.dispose();
    steerGate.dispose();
    steerGate2.dispose();
  });

  it("guards continueGroupChat with pendingMutatingThreads so concurrent send/continue cannot spawn two loops", async () => {
    const repo = createTempGitRepo();
    let releaseResolve!: () => void;
    const barrier = new Promise<void>((r) => { releaseResolve = r; });
    const gate = new WorktreeWriteGate({
      resolveKey: async (cwd) => {
        await barrier;
        return resolveWorktreeKey(cwd);
      },
    });
    const store = new LocalStore(path.join(makeTempDir("orch-gate-cont-"), "state.json"));
    const orchestrator = new AgentOrchestrator(store, new GitService(makeTempDir("orch-gate-cont-wt-")), undefined, gate);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();
    let runCount = 0;
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input) => {
        runCount += 1;
        input.emit({ type: "text_replace", text: "reply" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    const ws = store.addWorkspace(repo);
    const group = store.createGroupThread({
      workspaceId: ws.id,
      title: "G2",
      permissionMode: "edit",
      groupMode: "broadcast",
      groupMaxRounds: 1,
      members: [{ id: "m1", handle: "Codex/GPT-5", role: "engineer", agentId: "codex", model: "gpt-5" }],
    });

    const done = waitForTurnFinished(orchestrator, group.id);
    const p1 = orchestrator.continueGroupChat(group.id, 1);
    const p2 = orchestrator.continueGroupChat(group.id, 1);
    const p3 = orchestrator.sendMessage({ threadId: group.id, prompt: "race", permissionMode: "edit" });
    releaseResolve();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.ok, r1.error).toBe(true);
    expect(r2.ok).toBe(false);
    expect(r3.ok).toBe(false);
    await done;
    expect(runCount).toBe(1);
    expect(gate.listHolders()).toHaveLength(0);
    gate.dispose();
  });

  it("handles onBusy='wait' when the conflicting holder frees right before enqueueWaiter without failing pendingMutatingThreads", async () => {
    const repo = createTempGitRepo();
    const gate = new WorktreeWriteGate();
    const store = new LocalStore(path.join(makeTempDir("orch-gate-gap-"), "state.json"));
    const orchestrator = new AgentOrchestrator(store, new GitService(makeTempDir("orch-gate-gap-wt-")), undefined, gate);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input) => {
        input.emit({ type: "text_replace", text: "ran-after-gap" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");

    const holder = await gate.tryAcquireForPaths([repo], { kind: "agent-run", label: "holder" });
    expect(holder.ok).toBe(true);
    const origEnqueue = gate.enqueueWaiter.bind(gate);
    gate.enqueueWaiter = (key, params) => {
      // Simulate holder releasing in the exact microtask gap between tryAcquire() and enqueueWaiter()
      if (holder.ok) holder.lease.release();
      return origEnqueue(key, params);
    };

    const done = waitForTurnFinished(orchestrator, thread.id);
    const res = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "wait-gap",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
      onBusy: "wait",
    });
    expect(res.ok).toBe(true);
    expect(res.queued).toBe(true);
    await done;
    expect(store.getThread(thread.id)!.turns.some((t) => t.content === "ran-after-gap")).toBe(true);
    gate.dispose();
  });

  it("gates writable compactThreadParticipant and plan-mode retryTurn discarded candidate cleanup", async () => {
    const repo = createTempGitRepo();
    const wtBase = makeTempDir("orch-gate-comp-wt-");
    const git = new GitService(wtBase);
    const gate = new WorktreeWriteGate();
    const store = new LocalStore(path.join(makeTempDir("orch-gate-comp-"), "state.json"));
    const orchestrator = new AgentOrchestrator(store, git, undefined, gate);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();
    let compactCalls = 0;
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input) => {
        if (input.sessionId) {
          compactCalls += 1;
        }
        input.emit({ type: "session", sessionId: "sess-1" });
        input.emit({ type: "text_replace", text: "ok" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    const done1 = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "seed session",
      agentId: "codex",
      model: "gpt-5",
      permissionMode: "edit",
    });
    await done1;

    // Hold write lock on repo -> compactThreadParticipant in edit mode MUST be blocked without calling adapter
    const repoLock = await gate.tryAcquireForPaths([repo], { kind: "agent-run", label: "busy" });
    expect(repoLock.ok).toBe(true);
    const compactRes = await orchestrator.compactThreadParticipant(thread.id, "codex");
    expect(compactRes.ok).toBe(false);
    expect(compactCalls).toBe(0);
    if (repoLock.ok) repoLock.lease.release();

    // Plan-mode retryTurn with an active discarded parallel worktree MUST lock the candidate worktree
    const cand = await git.createWorktree(repo, "cand-retry");
    expect(cand.ok).toBe(true);
    const planThread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(planThread.id, { permissionMode: "plan" });
    store.appendTurn(planThread.id, {
      id: "u_retry",
      role: "user",
      content: "compare",
      status: "completed",
      startedAt: "2026-12-15T00:00:00Z",
      finishedAt: "2026-12-15T00:00:00Z",
    });
    store.appendTurn(planThread.id, {
      id: "a_retry",
      role: "assistant",
      agentId: "codex",
      parallelWorktree: {
        path: cand.worktreePath!,
        branch: cand.branch!,
        baseCwd: repo,
        baseBranch: "main",
        status: "active",
      },
      content: "draft",
      status: "completed",
      startedAt: "2026-12-15T00:00:01Z",
      finishedAt: "2026-12-15T00:00:02Z",
    });
    const candLock = await gate.tryAcquireForPaths([cand.worktreePath!], { kind: "agent-run", label: "cand-busy" });
    expect(candLock.ok).toBe(true);
    const retryRes = await orchestrator.retryTurn(planThread.id, "u_retry", { rollbackCode: false });
    expect(retryRes.ok).toBe(false);
    expect(retryRes.code).toBe("worktree_busy");
    expect(fs.existsSync(cand.worktreePath!)).toBe(true);
    if (candLock.ok) candLock.lease.release();
    gate.dispose();
  });
});
