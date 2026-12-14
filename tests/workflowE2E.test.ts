import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentOrchestrator } from "../electron/agents/registry";
import type { AgentAdapter, AgentRunInput, AgentRunResult } from "../electron/agents/types";
import { GitService } from "../electron/git/GitService";
import { LocalStore } from "../electron/store/LocalStore";
import { AGENT_DESCRIPTORS, type AgentDetection, type AgentId, type PermissionMode } from "../shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleBuggyRepo(): string {
  const repo = makeTempDir("orch-e2e-repo-");
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "e2e@orchestrator.local"], {
    cwd: repo,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Orchestrator E2E"], {
    cwd: repo,
    stdio: "ignore",
  });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  // Intentional bug: upper bound uses Math.max instead of Math.min
  fs.writeFileSync(
    path.join(repo, "src", "clamp.mjs"),
    [
      "export function clamp(value, min, max) {",
      "  if (value < min) return min;",
      "  return Math.max(value, max);",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(repo, "test.mjs"),
    [
      'import assert from "node:assert/strict";',
      'import { clamp } from "./src/clamp.mjs";',
      "assert.equal(clamp(5, 0, 10), 5);",
      "assert.equal(clamp(-3, 0, 10), 0);",
      "assert.equal(clamp(42, 0, 10), 10);",
      'console.log("ALL_TESTS_PASSED");',
      "",
    ].join("\n"),
    "utf8",
  );
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial buggy clamp"], { cwd: repo, stdio: "ignore" });
  return repo;
}

function makeReadyDetections(): Record<AgentId, AgentDetection> {
  const missing = (id: AgentId): AgentDetection => ({
    id,
    status: "missing",
    binaryPath: null,
    runnerCommand: null,
    version: null,
    detail: "missing",
    checkedAt: "",
    models: [],
  });
  return {
    codex: {
      id: "codex",
      status: "ready",
      binaryPath: "/codex",
      runnerCommand: "/codex",
      version: "0.171.0",
      detail: "ok",
      checkedAt: "",
      models: [
        {
          id: "gpt-6.1-sol",
          name: "GPT-6.1-Sol",
          agentId: "codex",
          supportedEfforts: ["low", "medium", "high", "xhigh"],
          defaultEffort: "high",
          contextWindow: 272_000,
        },
      ],
    },
    "deepseek-harness": {
      id: "deepseek-harness",
      status: "ready",
      binaryPath: "/dsh",
      runnerCommand: "/dsh",
      version: "0.2.3",
      detail: "ok",
      checkedAt: "",
      models: [
        {
          id: "deepseek-v4.1-flash",
          name: "DeepSeek-V4.1-Flash",
          agentId: "deepseek-harness",
          supportedEfforts: ["off", "low", "high", "max"],
          defaultEffort: "high",
          contextWindow: 128_000,
        },
      ],
    },
    "claude-code": {
      id: "claude-code",
      status: "ready",
      binaryPath: "/claude",
      runnerCommand: "/claude",
      version: "2.1.0",
      detail: "ok",
      checkedAt: "",
      models: [
        {
          id: "claude-opus",
          name: "Claude Opus",
          agentId: "claude-code",
          supportedEfforts: ["low", "medium", "high", "max"],
          defaultEffort: "high",
          contextWindow: 200_000,
        },
      ],
    },
    zcode: missing("zcode"),
    opencode: missing("opencode"),
    qoder: missing("qoder"),
    devin: missing("devin"),
    antigravity: missing("antigravity"),
  };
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function installStubAdapters(
  orchestrator: AgentOrchestrator,
  run: (agentId: AgentId, input: AgentRunInput) => void,
): void {
  const internals = orchestrator as unknown as {
    adapters: Record<AgentId, AgentAdapter>;
    detections: Record<AgentId, AgentDetection>;
  };
  const detections = makeReadyDetections();
  internals.detections = detections;
  for (const agentId of ["codex", "deepseek-harness"] as const) {
    internals.adapters[agentId] = {
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: "fixture", args: [], env: {}, preview: "fixture" }),
      runTurn: async (input) => {
        run(agentId, input);
        input.emit({ type: "text_replace", text: "Fixture reply." });
        return { exitCode: 0, aborted: false, commandPreview: "fixture" };
      },
    };
  }
}

describe("End-to-end Orchestrator workflows", () => {
  it("keeps the original conversation and native session if retry or edit cannot start", async () => {
    const cwd = makeTempDir("orch-rerun");
    const filePath = path.join(cwd, "state.json");
    const store = new LocalStore(filePath);
    const workspace = store.addWorkspace(cwd);
    const thread = store.createThread(workspace.id, "codex");
    store.updateThreadSettings(thread.id, { model: "gpt-6.1-sol" });
    const orchestrator = new AgentOrchestrator(store);
    let runCount = 0;
    let lastSession: string | undefined;
    installStubAdapters(orchestrator, (_id, input) => {
      lastSession = input.sessionId;
      input.emit({ type: "session", sessionId: `native-session-${++runCount}` });
    });
    for (const prompt of ["Keep this requirement", "Second original request"]) {
      const done = waitForTurnFinished(orchestrator, thread.id);
      expect((await orchestrator.sendMessage({ threadId: thread.id, prompt })).ok).toBe(true);
      await done;
    }

    store.updateAgentConfig("codex", { enabled: false });
    const before = store.getThread(thread.id)!;
    expect(before.turns).toHaveLength(4);
    expect((await orchestrator.retryTurn(thread.id, before.turns[3].id)).ok).toBe(false);
    expect((await orchestrator.editAndResendTurn(thread.id, before.turns[2].id, "An edit")).ok).toBe(false);
    expect(runCount).toBe(2);
    expect(store.getThread(thread.id)).toEqual(before);
    expect(new LocalStore(filePath).getThread(thread.id)).toEqual(before);

    store.updateAgentConfig("codex", { enabled: true });
    const detected = (orchestrator as unknown as {
      detections: Record<AgentId, AgentDetection>;
    }).detections;
    const previousDetection = detected.codex;
    detected.codex = { ...previousDetection, status: "missing", checkedAt: new Date().toISOString() };
    const unavailable = await orchestrator.retryTurn(thread.id, before.turns[3].id);
    expect(unavailable.ok).toBe(false);
    expect(unavailable.error).toContain("未检测到");
    expect(store.getThread(thread.id)).toEqual(before);
    detected.codex = previousDetection;

    const done = waitForTurnFinished(orchestrator, thread.id);
    const replacement = await orchestrator.editAndResendTurn(thread.id, before.turns[2].id, "An edit");
    expect(replacement.ok).toBe(true);
    await done;
    const after = store.getThread(thread.id)!;
    expect(after.turns.slice(0, 2)).toEqual(before.turns.slice(0, 2));
    expect(after.turns[2].content).toBe("An edit");
    expect(after.turns[3].providerSessionId).toBe("native-session-3");
    expect(lastSession).toBeUndefined();
  });

  it.each(["available", "unavailable"])("guards rollback when an adapter throws after writing (final Git snapshot %s)", async (snapshot) => {
    const repo = createSampleBuggyRepo();
    const filePath = path.join(makeTempDir("orch-crash-checkpoint-"), "state.json");
    const store = new LocalStore(filePath);
    const git = new GitService(makeTempDir("orch-crash-wt-"));
    const captures = vi.spyOn(git, "captureCheckpointTree");
    const orchestrator = new AgentOrchestrator(store, git);
    const thread = store.createThread(store.addWorkspace(repo).id, "codex");
    const file = path.join(repo, "src", "clamp.mjs");
    const original = fs.readFileSync(file, "utf8");
    installStubAdapters(orchestrator, (_agentId, input) => {
      expect(input.cwd).toBe(repo);
      fs.writeFileSync(file, original.replace("Math.max", "Math.min"));
      if (snapshot === "unavailable") captures.mockRejectedValueOnce(new Error("fixture Git failure"));
      throw new Error("fixture adapter failed after writing");
    });
    const done = waitForTurnFinished(orchestrator, thread.id);
    expect((await orchestrator.sendMessage({
      threadId: thread.id, prompt: "Fix clamp.", permissionMode: "edit",
    })).ok).toBe(true);
    await done;

    const reloaded = new LocalStore(filePath);
    const failed = reloaded.getThread(thread.id)!.turns.at(-1)!;
    expect(failed.status).toBe("error");
    expect(failed.error).toBe("fixture adapter failed after writing");
    expect(fs.readFileSync(file, "utf8")).toContain("Math.min");
    expect(captures).toHaveBeenCalledTimes(2);
    const resumed = new AgentOrchestrator(reloaded, git);
    if (snapshot === "unavailable") {
      expect(failed.checkpoint?.afterTree).toBeUndefined();
      expect((await resumed.rollbackToCheckpoint(thread.id, failed.id)).ok).toBe(false);
      expect(fs.readFileSync(file, "utf8")).toContain("Math.min");
      return;
    }
    expect(failed.checkpoint).toMatchObject({
      afterTree: expect.any(String), changedFiles: 1, insertions: 1, deletions: 1,
      changedPaths: ["src/clamp.mjs (+1/-1)"],
    });
    const { beforeTree, afterTree } = failed.checkpoint!;
    expect(await git.getCheckpointDiff(repo, beforeTree, afterTree)).toContain("+  return Math.min");
    expect((await resumed.rollbackToCheckpoint(thread.id, failed.id)).ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  });

  it("keeps isolated worktree checkpoint actions in their original thread", async () => {
    const repo = createSampleBuggyRepo();
    const store = new LocalStore(path.join(makeTempDir("orch-checkpoint-owner-"), "state.json"));
    const git = new GitService(makeTempDir("orch-checkpoint-wt-"));
    const orchestrator = new AgentOrchestrator(store, git);
    const workspace = store.addWorkspace(repo);
    const candidate = await git.createWorktree(repo, "isolated-conversation");
    expect(candidate.ok).toBe(true);
    const thread = store.createThread(workspace.id, "codex", {
      path: candidate.worktreePath!,
      branch: candidate.branch!,
    });
    const note = "session-note.md";
    installStubAdapters(orchestrator, (_agentId, input) => {
      expect(input.cwd).toBe(candidate.worktreePath);
      fs.writeFileSync(path.join(input.cwd, note), "new draft in working tree\n");
    });
    const done = waitForTurnFinished(orchestrator, thread.id);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "Write a short fixture note." })).ok).toBe(true);
    await done;

    const originalTurn = store.getThread(thread.id)!.turns.at(-1)!;
    expect(originalTurn.checkpoint?.origin?.gitDir).toBeTruthy();
    const fork = store.forkThread(thread.id, originalTurn.id)!;
    expect(fork.worktreePath).toBeUndefined();
    const forkedTurn = fork.turns.at(-1)!;
    expect(forkedTurn.checkpoint).toBeUndefined();
    expect((await orchestrator.rollbackToCheckpoint(fork.id, forkedTurn.id)).ok).toBe(false);
    expect(fs.existsSync(path.join(repo, note))).toBe(false);
    expect(fs.existsSync(path.join(candidate.worktreePath!, note))).toBe(true);

    expect((await orchestrator.rollbackToCheckpoint(thread.id, originalTurn.id)).ok).toBe(true);
    expect(store.getThread(thread.id)!.turns.at(-1)!.checkpoint?.rolledBackAt).toBeTruthy();
    expect(fs.existsSync(path.join(candidate.worktreePath!, note))).toBe(false);
  });

  it("keeps temporary candidate sessions and cursors separate, and retains the old batch if a retry can't allocate", async () => {
    const repo = createSampleBuggyRepo();
    const store = new LocalStore(path.join(makeTempDir("orch-candidate-session-"), "state.json"));
    const git = new GitService(makeTempDir("orch-candidate-worktrees-"));
    const orchestrator = new AgentOrchestrator(store, git);
    const workspace = store.addWorkspace(repo);
    const thread = store.createThread(workspace.id, "codex");
    store.updateThreadSettings(thread.id, { model: "gpt-6.1-sol", permissionMode: "edit" });
    const received: Array<{ cwd: string; prompt: string; sessionId?: string }> = [];
    installStubAdapters(orchestrator, (_agentId, input) => {
      received.push(input);
      if (input.cwd !== repo) input.emit({ type: "session", sessionId: "candidate-only-session" });
    });
    store.appendTurn(thread.id, {
      id: "earlier-rule", role: "user", status: "completed",
      content: "Always retain the ORIGINAL_CONSTRAINT requirement.",
      startedAt: new Date().toISOString(),
    });
    const done = waitForTurnFinished(orchestrator, thread.id);
    const comparison = await orchestrator.sendMessage({
      threadId: thread.id, prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash Compare ideas.",
      dispatchMode: "parallel", parallelWriteMode: "worktree", permissionMode: "edit",
    });
    expect(comparison.ok).toBe(true);
    await done;

    const after = store.getThread(thread.id)!;
    expect(after.memberCursors?.["codex::gpt-6.1-sol"]).toBeUndefined();
    expect(after.memberSessionIds?.["codex::gpt-6.1-sol"]).toBeUndefined();
    const candidates = after.turns.filter((turn) => turn.parallelWorktree);
    expect(candidates).toHaveLength(2);
    expect(candidates.every((candidate) => candidate.providerSessionId === "candidate-only-session")).toBe(true);
    const untracked = path.join(repo, "another-editor-note.txt");
    fs.writeFileSync(untracked, "preserve this\n");
    const retry = await orchestrator.retryTurn(thread.id, candidates[0].id);
    expect(retry.ok).toBe(false);
    expect(retry.error).toContain("未提交");
    expect(store.getThread(thread.id)).toEqual(after);
    expect(candidates.every((candidate) => fs.existsSync(candidate.parallelWorktree!.path))).toBe(true);
    fs.rmSync(untracked);

    // Simulate a cursor that an earlier installed version already persisted without a real binding.
    store.setMemberCursor(thread.id, "codex::gpt-6.1-sol", 2);
    const continued = waitForTurnFinished(orchestrator, thread.id);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "Continue on main." })).ok).toBe(true);
    await continued;
    expect(received.at(-1)?.cwd).toBe(repo);
    expect(received.at(-1)?.sessionId).toBeUndefined();
    expect(received.at(-1)?.prompt).toContain("ORIGINAL_CONSTRAINT");
  });

  it("runs flagship flow: Codex plans (read-only) -> confirm handoff -> DeepSeek fixes & tests in isolated worktree -> inspect diff -> accept & merge to main", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-wt-");
    const storeDir = makeTempDir("orch-e2e-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    // 0. Create workspace + isolated worktree thread with human-in-the-loop confirm mode & initial read-only `plan` mode
    const ws = store.addWorkspace(repo);
    const createdWt = await gitService.createWorktree(repo, "fix-clamp");
    expect(createdWt.ok).toBe(true);
    expect(createdWt.worktreePath).toBeTruthy();
    expect(createdWt.branch).toBeTruthy();

    const thread = store.createThread(ws.id, "codex", {
      path: createdWt.worktreePath!,
      branch: createdWt.branch!,
    });
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "plan",
      relayMode: "confirm",
    });

    const codexCalls: Array<{ cwd: string; permissionMode: PermissionMode; prompt: string }> = [];
    const deepseekCalls: Array<{ cwd: string; permissionMode: PermissionMode; prompt: string }> = [];

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    internals.adapters.codex = {
      id: "codex",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        codexCalls.push({
          cwd: input.cwd,
          permissionMode: input.permissionMode,
          prompt: input.prompt,
        });
        input.emit({ type: "session", sessionId: "codex_plan_sess_1" });
        // Read-only planner inspects code without editing any file and hands off to DeepSeek
        const source = fs.readFileSync(path.join(input.cwd, "src", "clamp.mjs"), "utf8");
        expect(source).toContain("Math.max(value, max)");
        input.emit({
          type: "text_replace",
          text: [
            "已定位根因：`src/clamp.mjs` 第 3 行误用 `Math.max(value, max)`，应改为 `Math.min(value, max)`。",
            "修复计划：1. 修正 `src/clamp.mjs`；2. 运行 `node test.mjs` 验证边界。",
            "@DeepSeek-V4.1-Flash 按上述计划修复 src/clamp.mjs 并运行 node test.mjs 验证",
          ].join("\n"),
        });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      detect: async () => detections["deepseek-harness"],
      buildSpawnSpec: async () => ({ command: "dsh", args: [], env: {}, preview: "dsh" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        deepseekCalls.push({
          cwd: input.cwd,
          permissionMode: input.permissionMode,
          prompt: input.prompt,
        });
        input.emit({ type: "session", sessionId: "dsh_impl_sess_1" });
        // Implement fix strictly inside the isolated worktree cwd
        fs.writeFileSync(
          path.join(input.cwd, "src", "clamp.mjs"),
          [
            "export function clamp(value, min, max) {",
            "  if (value < min) return min;",
            "  return Math.min(value, max);",
            "}",
            "",
          ].join("\n"),
          "utf8",
        );
        const testOut = execFileSync(process.execPath, ["test.mjs"], {
          cwd: input.cwd,
          encoding: "utf8",
        }).trim();
        input.emit({
          type: "tool_call",
          toolCall: {
            id: "tc_test_1",
            name: "bash",
            summary: "node test.mjs",
            output: testOut,
            status: "done",
          },
        });
        input.emit({
          type: "text_replace",
          text: `已完成修复并跑通测试（${testOut}），请审阅 Diff 后决定是否合并。`,
        });
        return { exitCode: 0, aborted: false, commandPreview: "dsh" };
      },
    };

    // 1. User triggers Codex in read-only `plan` mode; relayMode = "confirm" pauses before DeepSeek runs
    const planDone = waitForTurnFinished(orchestrator, thread.id);
    const sendRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol 先分析 src/clamp.mjs 的 bug 出修复计划，再交由 @DeepSeek-V4.1-Flash 实现并测试",
      permissionMode: "plan",
      dispatchMode: "relay",
    });
    expect(sendRes.ok).toBe(true);
    await planDone;

    expect(codexCalls).toHaveLength(1);
    expect(codexCalls[0].cwd).toBe(createdWt.worktreePath);
    expect(codexCalls[0].permissionMode).toBe("plan");
    expect(deepseekCalls).toHaveLength(0);

    const afterPlan = store.getThread(thread.id)!;
    expect(afterPlan.pendingRelay).toBeTruthy();
    expect(afterPlan.pendingRelay?.fromHandle).toBe("GPT-6.1-Sol");
    expect(afterPlan.pendingRelay?.toAgentId).toBe("deepseek-harness");
    expect(afterPlan.pendingRelay?.fromPermissionMode).toBe("plan");
    expect(afterPlan.pendingRelay?.suggestedPermissionMode).toBe("edit");

    const codexTurn = afterPlan.turns.find((t) => t.agentId === "codex")!;
    expect(codexTurn.checkpoint?.changedFiles).toBe(0);

    // 2. Human confirms handoff and switches permission from `plan` -> `edit` with an extra note
    const implDone = waitForTurnFinished(orchestrator, thread.id);
    const confirmRes = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
      extraNote: "保持函数签名不变",
    });
    expect(confirmRes.ok).toBe(true);
    await implDone;

    expect(deepseekCalls).toHaveLength(1);
    expect(deepseekCalls[0].cwd).toBe(createdWt.worktreePath);
    expect(deepseekCalls[0].permissionMode).toBe("edit");
    expect(deepseekCalls[0].prompt).toContain("Math.min(value, max)");
    expect(deepseekCalls[0].prompt).toContain("保持函数签名不变");

    // 3. Verify main repo is STILL untouched (isolated branch safety) while worktree checkpoint diff is exact
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );

    const afterImpl = store.getThread(thread.id)!;
    expect(afterImpl.pendingRelay).toBeNull();
    expect(afterImpl.permissionMode).toBe("edit");
    expect(afterImpl.memberSessionIds?.["codex::gpt-6.1-sol"]).toBe("codex_plan_sess_1");
    expect(afterImpl.memberSessionIds?.["deepseek-harness::deepseek-v4.1-flash"]).toBe(
      "dsh_impl_sess_1",
    );

    const deepseekTurn = afterImpl.turns.find((t) => t.agentId === "deepseek-harness")!;
    expect(deepseekTurn.status).toBe("completed");
    expect(deepseekTurn.content).toContain("ALL_TESTS_PASSED");
    expect(deepseekTurn.checkpoint?.changedFiles).toBe(1);
    expect(deepseekTurn.checkpoint?.beforeTree).toBeTruthy();
    expect(deepseekTurn.checkpoint?.afterTree).toBeTruthy();

    const diffText = await gitService.getCheckpointDiff(
      createdWt.worktreePath!,
      deepseekTurn.checkpoint!.beforeTree,
      deepseekTurn.checkpoint!.afterTree,
    );
    expect(diffText).toContain("-  return Math.max(value, max);");
    expect(diffText).toContain("+  return Math.min(value, max);");

    // 4. Human reviews diff and accepts/merges the isolated branch into main, then cleans up worktree
    const merged = await gitService.mergeWorktree(repo, createdWt.branch!, createdWt.worktreePath!);
    expect(merged.ok).toBe(true);
    const removed = await gitService.removeWorktree(repo, createdWt.worktreePath!, createdWt.branch!);
    expect(removed.ok).toBe(true);
    expect(fs.existsSync(createdWt.worktreePath!)).toBe(false);

    // Main repo now has the accepted fix and passes real tests!
    const mainTestOut = execFileSync(process.execPath, ["test.mjs"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(mainTestOut).toBe("ALL_TESTS_PASSED");
  });

  it("enforces read-only default on parallel compare and isolates per-model worktrees with clean winner adoption & discard", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-par-wt-");
    const storeDir = makeTempDir("orch-e2e-par-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const recordedRuns: Array<{
      agentId: AgentId;
      cwd: string;
      permissionMode: PermissionMode;
      prompt: string;
    }> = [];

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    let mockSessionSeq = 0;
    const makeMockAdapter = (agentId: AgentId, patchComment: string, fixCorrectly: boolean): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        mockSessionSeq += 1;
        const sessId = `${agentId}_sess_${mockSessionSeq}`;
        recordedRuns.push({
          agentId,
          cwd: input.cwd,
          permissionMode: input.permissionMode,
          prompt: input.prompt,
        });
        input.emit({ type: "session", sessionId: sessId });
        if (input.permissionMode !== "plan") {
          fs.writeFileSync(
            path.join(input.cwd, "src", "clamp.mjs"),
            [
              `// ${patchComment}`,
              "export function clamp(value, min, max) {",
              fixCorrectly
                ? "  return Math.min(Math.max(value, min), max);"
                : "  return value < min ? min : value > max ? max : value; // alt",
              "}",
              "",
            ].join("\n"),
            "utf8",
          );
        }
        input.emit({ type: "text_replace", text: `${agentId}: ${patchComment}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });

    internals.adapters.codex = makeMockAdapter("codex", "Codex candidate", false);
    internals.adapters["deepseek-harness"] = makeMockAdapter(
      "deepseek-harness",
      "DeepSeek winner",
      true,
    );

    // 2a. Default parallel compare (even when thread permissionMode is "edit") MUST force read-only `plan`
    const roDone = waitForTurnFinished(orchestrator, thread.id);
    const roRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 对比给出修复 src/clamp.mjs 的方案",
      permissionMode: "edit",
      dispatchMode: "parallel",
    });
    expect(roRes.ok).toBe(true);
    await roDone;

    expect(recordedRuns).toHaveLength(2);
    expect(recordedRuns.every((r) => r.permissionMode === "plan")).toBe(true);
    expect(recordedRuns.every((r) => r.cwd === repo)).toBe(true);
    expect(recordedRuns.every((r) => r.prompt.includes("只读对比约束"))).toBe(true);
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );
    const savedMainCodexSession =
      store.getThread(thread.id)!.memberSessionIds?.["codex::gpt-6.1-sol"];
    expect(savedMainCodexSession).toBeTruthy();

    // 2b. Opt-in parallel worktree write mode gives each model its own worktree, independent diff, and clean winner merge
    recordedRuns.length = 0;
    const wtDone = waitForTurnFinished(orchestrator, thread.id);
    const wtRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 分别直接改代码实现 clamp 修复",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(wtRes.ok).toBe(true);
    await wtDone;

    expect(recordedRuns).toHaveLength(2);
    const codexRun = recordedRuns.find((r) => r.agentId === "codex")!;
    const dsRun = recordedRuns.find((r) => r.agentId === "deepseek-harness")!;
    expect(codexRun.permissionMode).toBe("edit");
    expect(dsRun.permissionMode).toBe("edit");
    expect(codexRun.cwd).not.toBe(repo);
    expect(dsRun.cwd).not.toBe(repo);
    expect(codexRun.cwd).not.toBe(dsRun.cwd);
    expect(codexRun.prompt).toContain("专属的 Git Worktree 隔离分支");

    // Main working tree is completely untouched before adoption
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );

    const afterWt = store.getThread(thread.id)!;
    const wtTurns = afterWt.turns.filter((t) => Boolean(t.parallelWorktree));
    expect(wtTurns).toHaveLength(2);
    const codexWtTurn = wtTurns.find((t) => t.agentId === "codex")!;
    const dsWtTurn = wtTurns.find((t) => t.agentId === "deepseek-harness")!;
    expect(codexWtTurn.parallelWorktree?.status).toBe("active");
    expect(dsWtTurn.parallelWorktree?.status).toBe("active");
    expect(codexWtTurn.checkpoint?.changedFiles).toBe(1);
    expect(dsWtTurn.checkpoint?.changedFiles).toBe(1);

    // Ephemeral worktree sessions must NOT overwrite main thread session bindings
    expect(codexWtTurn.providerSessionId).toBeTruthy();
    expect(codexWtTurn.providerSessionId).not.toBe(savedMainCodexSession);
    expect(afterWt.memberSessionIds?.["codex::gpt-6.1-sol"]).toBe(savedMainCodexSession);

    // Independent diffs do NOT mix edits between models
    const codexDiff = await gitService.getCheckpointDiff(
      repo,
      codexWtTurn.checkpoint!.beforeTree,
      codexWtTurn.checkpoint!.afterTree,
    );
    const dsDiff = await gitService.getCheckpointDiff(
      repo,
      dsWtTurn.checkpoint!.beforeTree,
      dsWtTurn.checkpoint!.afterTree,
    );
    expect(codexDiff).toContain("Codex candidate");
    expect(codexDiff).not.toContain("DeepSeek winner");
    expect(dsDiff).toContain("DeepSeek winner");
    expect(dsDiff).not.toContain("Codex candidate");

    // Adopt DeepSeek's winning worktree -> merges & cleans ONLY winner while preserving sibling candidate for safety
    const adoptRes = await orchestrator.adoptParallelWorktree(thread.id, dsWtTurn.id);
    expect(adoptRes.ok).toBe(true);
    expect(adoptRes.remainingCandidates).toBe(1);

    const mainContent = fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8");
    expect(mainContent).toContain("DeepSeek winner");
    expect(mainContent).not.toContain("Codex candidate");
    expect(fs.existsSync(dsWtTurn.parallelWorktree!.path)).toBe(false);
    // Sibling candidate is preserved until explicitly discarded so unmerged code is never silently wiped
    expect(fs.existsSync(codexWtTurn.parallelWorktree!.path)).toBe(true);

    const afterAdopt = store.getThread(thread.id)!;
    expect(
      afterAdopt.turns.find((t) => t.id === dsWtTurn.id)?.parallelWorktree?.status,
    ).toBe("adopted");
    expect(
      afterAdopt.turns.find((t) => t.id === codexWtTurn.id)?.parallelWorktree?.status,
    ).toBe("active");

    // Default discard of remaining dirty sibling requires explicit force confirmation
    const safeDiscardSibling = await orchestrator.discardParallelWorktrees(
      thread.id,
      codexWtTurn.parallelGroupId!,
    );
    expect(safeDiscardSibling.ok).toBe(false);
    expect(safeDiscardSibling.requiresForce).toBe(true);
    expect(fs.existsSync(codexWtTurn.parallelWorktree!.path)).toBe(true);

    // Explicit force discard removes the remaining sibling cleanly
    const forceDiscardSibling = await orchestrator.discardParallelWorktrees(
      thread.id,
      codexWtTurn.parallelGroupId!,
      { force: true },
    );
    expect(forceDiscardSibling.ok).toBe(true);
    expect(fs.existsSync(codexWtTurn.parallelWorktree!.path)).toBe(false);
    expect(
      store.getThread(thread.id)!.turns.find((t) => t.id === codexWtTurn.id)?.parallelWorktree
        ?.status,
    ).toBe("discarded");

    // Passing tests on main repo after adopting winner
    const mainTestOut = execFileSync(process.execPath, ["test.mjs"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(mainTestOut).toBe("ALL_TESTS_PASSED");

    // 2c. Discard all active worktrees without touching main repo (safe guard -> explicit force)
    const wtDone2 = waitForTurnFinished(orchestrator, thread.id);
    const wtRes2 = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 再试一版对比",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(wtRes2.ok).toBe(true);
    await wtDone2;

    const beforeDiscard = store.getThread(thread.id)!;
    const activeBatchTurns = beforeDiscard.turns.filter(
      (t) => t.parallelWorktree?.status === "active",
    );
    expect(activeBatchTurns).toHaveLength(2);
    const groupId = activeBatchTurns[0].parallelGroupId!;
    const blockedDiscardRes = await orchestrator.discardParallelWorktrees(thread.id, groupId);
    expect(blockedDiscardRes.ok).toBe(false);
    expect(blockedDiscardRes.requiresForce).toBe(true);
    const discardRes = await orchestrator.discardParallelWorktrees(thread.id, groupId, {
      force: true,
    });
    expect(discardRes.ok).toBe(true);
    for (const t of activeBatchTurns) {
      expect(fs.existsSync(t.parallelWorktree!.path)).toBe(false);
    }

    // 2d. Non-Git directory rejects `parallelWriteMode: "worktree"` cleanly without mutating history
    const nonGitDir = makeTempDir("orch-e2e-nongit-");
    const nonGitWs = store.addWorkspace(nonGitDir);
    const nonGitThread = store.createThread(nonGitWs.id, "codex");
    const nonGitRes = await orchestrator.sendMessage({
      threadId: nonGitThread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 并行改代码",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(nonGitRes.ok).toBe(false);
    expect(nonGitRes.error).toContain("只读对比");
    expect(store.getThread(nonGitThread.id)?.turns).toHaveLength(0);
  });

  it("serializes write-mode coordinator multi-target delegation so workers never collide and each gets its own checkpoint", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-e2e-fanout-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(makeTempDir("orch-e2e-fanout-wt-"));
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
      relayMode: "auto",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    let activeWorkers = 0;
    let maxConcurrentWorkers = 0;
    let codexTurns = 0;

    internals.adapters.codex = {
      id: "codex",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        codexTurns += 1;
        if (codexTurns === 1) {
          input.emit({
            type: "text_replace",
            text: "拆分任务：\n@DeepSeek-V4.1-Flash 新增 a.txt\n@Claude Opus 新增 b.txt",
          });
        } else {
          input.emit({ type: "text_replace", text: "汇总完成：a.txt 与 b.txt 均已就绪。" });
        }
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const makeWorkerAdapter = (agentId: AgentId, fileName: string): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        activeWorkers += 1;
        maxConcurrentWorkers = Math.max(maxConcurrentWorkers, activeWorkers);
        await new Promise((r) => setTimeout(r, 25));
        fs.writeFileSync(path.join(input.cwd, fileName), `written by ${agentId}\n`, "utf8");
        activeWorkers -= 1;
        input.emit({ type: "text_replace", text: `已创建 ${fileName}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });

    internals.adapters["deepseek-harness"] = makeWorkerAdapter("deepseek-harness", "a.txt");
    internals.adapters["claude-code"] = makeWorkerAdapter("claude-code", "b.txt");

    const done = waitForTurnFinished(orchestrator, thread.id);
    const res = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol 统筹拆分子任务给 @DeepSeek-V4.1-Flash 和 @Claude Opus，最后由你汇总汇报",
      permissionMode: "edit",
      dispatchMode: "relay",
    });
    expect(res.ok).toBe(true);
    await done;

    expect(maxConcurrentWorkers).toBe(1);
    expect(codexTurns).toBe(2);

    const updated = store.getThread(thread.id)!;
    const dsTurn = updated.turns.find((t) => t.agentId === "deepseek-harness")!;
    const claudeTurn = updated.turns.find((t) => t.agentId === "claude-code")!;
    expect(dsTurn.checkpoint?.changedFiles).toBe(1);
    expect(dsTurn.checkpoint?.changedPaths?.[0]).toContain("a.txt");
    expect(claudeTurn.checkpoint?.changedFiles).toBe(1);
    expect(claudeTurn.checkpoint?.changedPaths?.[0]).toContain("b.txt");
  });

  it("blocks parallel worktree adoption after switching to a different branch without mutating the new branch or losing candidates", async () => {
    const repo = createSampleBuggyRepo();
    const initialHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    const worktreeRoot = makeTempDir("orch-e2e-branch-guard-wt-");
    const storeDir = makeTempDir("orch-e2e-branch-guard-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    const makeCandidateAdapter = (agentId: AgentId, label: string): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        fs.writeFileSync(
          path.join(input.cwd, "src", "clamp.mjs"),
          [
            `// ${label}`,
            "export function clamp(value, min, max) {",
            "  return Math.min(Math.max(value, min), max);",
            "}",
            "",
          ].join("\n"),
          "utf8",
        );
        input.emit({ type: "text_replace", text: `完成 ${label}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });

    internals.adapters.codex = makeCandidateAdapter("codex", "Codex candidate");
    internals.adapters["deepseek-harness"] = makeCandidateAdapter(
      "deepseek-harness",
      "DeepSeek winner",
    );

    const wtDone = waitForTurnFinished(orchestrator, thread.id);
    const wtRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 分别在独立分支修复 src/clamp.mjs",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(wtRes.ok).toBe(true);
    await wtDone;

    const afterGen = store.getThread(thread.id)!;
    const wtTurns = afterGen.turns.filter((t) => Boolean(t.parallelWorktree));
    expect(wtTurns).toHaveLength(2);
    const codexWtTurn = wtTurns.find((t) => t.agentId === "codex")!;
    const dsWtTurn = wtTurns.find((t) => t.agentId === "deepseek-harness")!;

    // Both candidate worktrees MUST bind the original base branch ("main") and base HEAD
    expect(codexWtTurn.parallelWorktree?.baseBranch).toBe("main");
    expect(dsWtTurn.parallelWorktree?.baseBranch).toBe("main");
    expect(dsWtTurn.parallelWorktree?.baseHead).toBe(initialHead);

    // User switches the main workspace to another branch before clicking Adopt
    execFileSync("git", ["checkout", "-b", "feature/other-branch"], {
      cwd: repo,
      stdio: "ignore",
    });

    const blockedRes = await orchestrator.adoptParallelWorktree(thread.id, dsWtTurn.id);
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toContain("feature/other-branch");
    expect(blockedRes.error).toContain("main");
    expect(blockedRes.error).toContain("拦截");

    // The newly checked-out branch MUST remain untouched, and both candidate worktrees MUST stay active
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );
    expect(fs.existsSync(codexWtTurn.parallelWorktree!.path)).toBe(true);
    expect(fs.existsSync(dsWtTurn.parallelWorktree!.path)).toBe(true);
    const afterBlocked = store.getThread(thread.id)!;
    expect(
      afterBlocked.turns.find((t) => t.id === dsWtTurn.id)?.parallelWorktree?.status,
    ).toBe("active");
    expect(
      afterBlocked.turns.find((t) => t.id === codexWtTurn.id)?.parallelWorktree?.status,
    ).toBe("active");

    // Switching back to the original base branch ("main") allows clean adoption
    execFileSync("git", ["checkout", "main"], { cwd: repo, stdio: "ignore" });
    const adoptedRes = await orchestrator.adoptParallelWorktree(thread.id, dsWtTurn.id);
    expect(adoptedRes.ok).toBe(true);

    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "DeepSeek winner",
    );
    const mainTestOut = execFileSync(process.execPath, ["test.mjs"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(mainTestOut).toBe("ALL_TESTS_PASSED");
    expect(fs.existsSync(dsWtTurn.parallelWorktree!.path)).toBe(false);
    // Sibling candidate remains preserved until explicitly discarded
    expect(fs.existsSync(codexWtTurn.parallelWorktree!.path)).toBe(true);

    // Verify feature/other-branch was never polluted by the adoption
    execFileSync("git", ["checkout", "feature/other-branch"], { cwd: repo, stdio: "ignore" });
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );
  });

  it("forbids one-click merge on legacy pre-upgrade schemes without base branch while preserving Diff viewing, and guards thread-level worktree merges too", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-legacy-wt-");
    const storeDir = makeTempDir("orch-e2e-legacy-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    const makeAdapter = (agentId: AgentId, tag: string): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        fs.writeFileSync(
          path.join(input.cwd, "src", "clamp.mjs"),
          `// ${tag}\nexport function clamp(v, min, max) { return Math.min(Math.max(v, min), max); }\n`,
          "utf8",
        );
        input.emit({ type: "text_replace", text: `完成 ${tag}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });
    internals.adapters.codex = makeAdapter("codex", "Legacy Codex");
    internals.adapters["deepseek-harness"] = makeAdapter("deepseek-harness", "Legacy DeepSeek");

    const done = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 并行修复 clamp",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    await done;

    // Simulate a pre-upgrade persisted state where baseBranch and baseHead were never saved
    const wtTurn = store
      .getThread(thread.id)!
      .turns.find((t) => t.agentId === "deepseek-harness" && t.parallelWorktree)!;
    store.updateTurn(
      thread.id,
      wtTurn.id,
      (t) => {
        if (t.parallelWorktree) {
          delete t.parallelWorktree.baseBranch;
          delete t.parallelWorktree.baseHead;
        }
      },
      true,
    );

    // Switch to another branch and attempt one-click adoption -> MUST be rejected!
    execFileSync("git", ["checkout", "-b", "feature/wrong-target"], { cwd: repo, stdio: "ignore" });
    const legacyAdoptRes = await orchestrator.adoptParallelWorktree(thread.id, wtTurn.id);
    expect(legacyAdoptRes.ok).toBe(false);
    expect(legacyAdoptRes.error).toContain("旧版本");
    expect(legacyAdoptRes.error).toContain("禁用一键合入");

    // Switching back to main STILL forbids blind one-click merge on legacy schemes lacking origin metadata
    execFileSync("git", ["checkout", "main"], { cwd: repo, stdio: "ignore" });
    const legacyOnMainRes = await orchestrator.adoptParallelWorktree(thread.id, wtTurn.id);
    expect(legacyOnMainRes.ok).toBe(false);
    expect(legacyOnMainRes.error).toContain("旧版本");

    // Main and other branch are untouched, candidate worktree stays active, and Diff viewing still works!
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );
    const diffText = await gitService.getCheckpointDiff(
      repo,
      wtTurn.checkpoint!.beforeTree,
      wtTurn.checkpoint!.afterTree,
    );
    expect(diffText).toContain("Legacy DeepSeek");

    // Thread-level worktree merge guard:
    // 1) Legacy thread-level worktree without worktreeBaseBranch/worktreeBaseHead is rejected
    const createdLegacyWt = await gitService.createWorktree(repo, "legacy-thread");
    expect(createdLegacyWt.ok).toBe(true);
    const legacyWtThread = store.createThread(ws.id, "codex", {
      path: createdLegacyWt.worktreePath!,
      branch: createdLegacyWt.branch!,
    });
    const legacyThreadMergeRes = await orchestrator.mergeWorktreeThread(legacyWtThread.id);
    expect(legacyThreadMergeRes.ok).toBe(false);
    expect(legacyThreadMergeRes.error).toContain("旧版本");

    // 2) Modern thread-level worktree with baseBranch blocks merge after branch switch and merges on main
    const headRef = await gitService.getHeadRef(repo);
    const createdModernWt = await gitService.createWorktree(repo, "modern-thread");
    expect(createdModernWt.ok).toBe(true);
    fs.writeFileSync(
      path.join(createdModernWt.worktreePath!, "src", "clamp.mjs"),
      "// Modern WT Fix\nexport function clamp(v, min, max) { return Math.min(Math.max(v, min), max); }\n",
      "utf8",
    );
    const modernWtThread = store.createThread(ws.id, "codex", {
      path: createdModernWt.worktreePath!,
      branch: createdModernWt.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });

    execFileSync("git", ["checkout", "feature/wrong-target"], { cwd: repo, stdio: "ignore" });
    const blockedModernRes = await orchestrator.mergeWorktreeThread(modernWtThread.id);
    expect(blockedModernRes.ok).toBe(false);
    expect(blockedModernRes.error).toContain("feature/wrong-target");
    expect(blockedModernRes.error).toContain("main");

    execFileSync("git", ["checkout", "main"], { cwd: repo, stdio: "ignore" });
    const okModernRes = await orchestrator.mergeWorktreeThread(modernWtThread.id);
    expect(okModernRes.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain("Modern WT Fix");
  });

  it("blocks one-click merge on aborted or failed parallel and thread-level worktrees while keeping Diff viewing and completed candidate adoption working", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-aborted-wt-");
    const storeDir = makeTempDir("orch-e2e-aborted-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    // Codex writes partial code and aborts; Claude writes broken code and errors; DeepSeek completes cleanly
    internals.adapters.codex = {
      id: "codex",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        fs.writeFileSync(
          path.join(input.cwd, "src", "clamp.mjs"),
          "// Partial aborted edit\nexport function clamp(v, min, max) { return v; }\n",
          "utf8",
        );
        input.emit({ type: "text_replace", text: "执行中途被中止。" });
        return { exitCode: null, aborted: true, commandPreview: "codex" };
      },
    };
    internals.adapters["claude-code"] = {
      id: "claude-code",
      detect: async () => detections["claude-code"],
      buildSpawnSpec: async () => ({ command: "claude", args: [], env: {}, preview: "claude" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        fs.writeFileSync(
          path.join(input.cwd, "src", "clamp.mjs"),
          "// Failed edit\nexport function clamp() { throw new Error('broken'); }\n",
          "utf8",
        );
        return { exitCode: null, exitSignal: "SIGTERM", aborted: false, commandPreview: "claude" };
      },
    };
    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      detect: async () => detections["deepseek-harness"],
      buildSpawnSpec: async () => ({ command: "dsh", args: [], env: {}, preview: "dsh" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        fs.writeFileSync(
          path.join(input.cwd, "src", "clamp.mjs"),
          "// Completed DeepSeek Fix\nexport function clamp(v, min, max) { return Math.min(Math.max(v, min), max); }\n",
          "utf8",
        );
        input.emit({ type: "text_replace", text: "完整修复完成。" });
        return { exitCode: 0, aborted: false, commandPreview: "dsh" };
      },
    };

    const done = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @Claude Opus @DeepSeek-V4.1-Flash 并行修复 clamp",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    await done;

    const afterRun = store.getThread(thread.id)!;
    const abortedTurn = afterRun.turns.find((t) => t.agentId === "codex")!;
    const failedTurn = afterRun.turns.find((t) => t.agentId === "claude-code")!;
    const completedTurn = afterRun.turns.find((t) => t.agentId === "deepseek-harness")!;

    expect(abortedTurn.status).toBe("aborted");
    expect(abortedTurn.parallelWorktree?.status).toBe("active");
    expect(failedTurn.status).toBe("error");
    expect(failedTurn.error).toContain("SIGTERM");
    expect(failedTurn.parallelWorktree?.status).toBe("active");
    expect(completedTurn.status).toBe("completed");
    expect(completedTurn.parallelWorktree?.status).toBe("active");

    // 1. Aborted candidate MUST be rejected from one-click merge, while Diff stays inspectable
    const adoptAbortedRes = await orchestrator.adoptParallelWorktree(thread.id, abortedTurn.id);
    expect(adoptAbortedRes.ok).toBe(false);
    expect(adoptAbortedRes.error).toContain("已中止");
    expect(adoptAbortedRes.error).toContain("不支持一键合入");
    const abortedDiff = await gitService.getCheckpointDiff(
      repo,
      abortedTurn.checkpoint!.beforeTree,
      abortedTurn.checkpoint!.afterTree,
    );
    expect(abortedDiff).toContain("Partial aborted edit");

    // 2. Failed candidate MUST also be rejected from one-click merge
    const adoptFailedRes = await orchestrator.adoptParallelWorktree(thread.id, failedTurn.id);
    expect(adoptFailedRes.ok).toBe(false);
    expect(adoptFailedRes.error).toContain("执行失败");

    // Main workspace is still untouched
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Math.max(value, max)",
    );

    // 3. Completed candidate STILL adopts cleanly while preserving sibling candidates until explicit discard
    const adoptCompletedRes = await orchestrator.adoptParallelWorktree(thread.id, completedTurn.id);
    expect(adoptCompletedRes.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, "src", "clamp.mjs"), "utf8")).toContain(
      "Completed DeepSeek Fix",
    );
    expect(fs.existsSync(completedTurn.parallelWorktree!.path)).toBe(false);
    expect(fs.existsSync(abortedTurn.parallelWorktree!.path)).toBe(true);
    expect(fs.existsSync(failedTurn.parallelWorktree!.path)).toBe(true);

    // 4. Thread-level worktree whose latest assistant turn was aborted MUST also refuse one-click merge
    const headRef = await gitService.getHeadRef(repo);
    const createdWt = await gitService.createWorktree(repo, "aborted-thread");
    expect(createdWt.ok).toBe(true);
    const abortedWtThread = store.createThread(ws.id, "codex", {
      path: createdWt.worktreePath!,
      branch: createdWt.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });
    const pAbortWt = waitForTurnFinished(orchestrator, abortedWtThread.id);
    await orchestrator.sendMessage({
      threadId: abortedWtThread.id,
      prompt: "开始改代码但中途停止",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await pAbortWt;

    const mergeAbortedThreadRes = await orchestrator.mergeWorktreeThread(abortedWtThread.id);
    expect(mergeAbortedThreadRes.ok).toBe(false);
    expect(mergeAbortedThreadRes.error).toContain("已中止");
  });

  it("refuses to execute or silently fall back to the main workspace when a thread's bound worktree directory is removed", async () => {
    const repo = createSampleBuggyRepo();
    const headRef = await new GitService(makeTempDir("orch-e2e-deadwt-head-")).getHeadRef(repo);
    const worktreeRoot = makeTempDir("orch-e2e-deadwt-wt-");
    const storeDir = makeTempDir("orch-e2e-deadwt-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const createdWt = await gitService.createWorktree(repo, "isolated-task");
    expect(createdWt.ok).toBe(true);
    expect(createdWt.worktreePath).toBeTruthy();

    const thread = store.createThread(ws.id, "codex", {
      path: createdWt.worktreePath!,
      branch: createdWt.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    let adapterRuns = 0;
    internals.adapters.codex = {
      id: "codex",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        adapterRuns += 1;
        fs.writeFileSync(path.join(input.cwd, "leaked-to-main.txt"), "SHOULD_NEVER_EXIST\n", "utf8");
        input.emit({ type: "text_replace", text: "wrote leaked file" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    // Externally remove the bound worktree directory
    execFileSync("git", ["worktree", "remove", "--force", createdWt.worktreePath!], {
      cwd: repo,
      stdio: "ignore",
    });
    expect(fs.existsSync(createdWt.worktreePath!)).toBe(false);

    // 1. sendMessage MUST fail closed without running the adapter or writing to the main repo!
    const sendRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "创建一个新测试文件",
      permissionMode: "edit",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    expect(sendRes.ok).toBe(false);
    expect(sendRes.error).toContain("已不存在或已失效");
    expect(sendRes.error).toContain("主工作区");
    expect(adapterRuns).toBe(0);
    expect(fs.existsSync(path.join(repo, "leaked-to-main.txt"))).toBe(false);
    expect(store.getThread(thread.id)?.turns).toHaveLength(0);

    // 2. confirmPendingRelay MUST also fail closed if the bound worktree disappeared
    store.setPendingRelay(thread.id, {
      fromHandle: "GPT-6.1-Sol",
      fromPermissionMode: "plan",
      toParticipantKey: "codex::gpt-6.1-sol",
      toHandle: "GPT-6.1-Sol",
      toAgentId: "codex",
      toModel: "gpt-6.1-sol",
      suggestedPermissionMode: "edit",
      supportedEfforts: ["high"],
      note: "write file",
      createdAt: new Date().toISOString(),
    });
    const confirmRes = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    expect(confirmRes.ok).toBe(false);
    expect(confirmRes.error).toContain("已不存在或已失效");
    expect(adapterRuns).toBe(0);
    expect(fs.existsSync(path.join(repo, "leaked-to-main.txt"))).toBe(false);
    // Pending relay should still be intact rather than silently dropped on rejected execution
    expect(store.getThread(thread.id)?.pendingRelay).toBeTruthy();

    // 3. mergeWorktreeThread MUST also fail closed for a removed worktree
    const mergeRes = await orchestrator.mergeWorktreeThread(thread.id);
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.error).toContain("已不存在或已失效");

    // 4. Cleaning up an already-removed worktree succeeds cleanly so the user can explicitly unbind it
    const cleanupRes = await gitService.removeWorktree(
      repo,
      createdWt.worktreePath!,
      createdWt.branch!,
    );
    expect(cleanupRes.ok).toBe(true);
  });

  it("blocks parallel worktree write mode when the workspace has uncommitted/untracked files and unblocks after committing them", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-dirtypar-wt-");
    const storeDir = makeTempDir("orch-e2e-dirtypar-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    const observedDraftPresence: Array<{ agentId: AgentId; cwd: string; hasDraft: boolean }> = [];
    const makeSpyAdapter = (agentId: AgentId): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        const hasDraft = fs.existsSync(path.join(input.cwd, "src", "draft-untracked.mjs"));
        observedDraftPresence.push({ agentId, cwd: input.cwd, hasDraft });
        input.emit({ type: "text_replace", text: `${agentId}: hasDraft=${hasDraft}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });
    internals.adapters.codex = makeSpyAdapter("codex");
    internals.adapters["deepseek-harness"] = makeSpyAdapter("deepseek-harness");

    // Add a new UNTRACKED file in the main workspace
    fs.writeFileSync(
      path.join(repo, "src", "draft-untracked.mjs"),
      "export const draft = 1;\n",
      "utf8",
    );

    // 1. Parallel worktree write mode MUST refuse to start on a dirty working tree!
    const dirtyRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 并行重构 src/draft-untracked.mjs",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(dirtyRes.ok).toBe(false);
    expect(dirtyRes.error).toContain("未提交");
    expect(dirtyRes.error).toContain("src/draft-untracked.mjs");
    expect(dirtyRes.error).toContain("只读对比");
    expect(observedDraftPresence).toHaveLength(0);
    expect(store.getThread(thread.id)?.turns).toHaveLength(0);
    expect(fs.readdirSync(worktreeRoot)).toHaveLength(0);

    // 2. Default read-only parallel compare STILL works on a dirty working tree and sees the untracked file directly
    const roDone = waitForTurnFinished(orchestrator, thread.id);
    const roRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 只读评审 src/draft-untracked.mjs",
      permissionMode: "edit",
      dispatchMode: "parallel",
    });
    expect(roRes.ok).toBe(true);
    await roDone;
    expect(observedDraftPresence).toHaveLength(2);
    expect(observedDraftPresence.every((item) => item.cwd === repo && item.hasDraft)).toBe(true);

    // 3. After committing the new file, parallel worktree write mode starts cleanly and BOTH candidates see the file!
    observedDraftPresence.length = 0;
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add draft file"], { cwd: repo, stdio: "ignore" });

    const wtDone = waitForTurnFinished(orchestrator, thread.id);
    const wtRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 并行修改 src/draft-untracked.mjs",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(wtRes.ok).toBe(true);
    await wtDone;
    expect(observedDraftPresence).toHaveLength(2);
    expect(observedDraftPresence.every((item) => item.cwd !== repo && item.hasDraft)).toBe(true);
  });

  it("pins all parallel candidate worktrees in a batch to the exact same locked base commit SHA even if a new commit lands on main mid-allocation", async () => {
    const repo = createSampleBuggyRepo();
    const initialHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    const worktreeRoot = makeTempDir("orch-e2e-pinsha-wt-");
    const storeDir = makeTempDir("orch-e2e-pinsha-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);

    // Intercept createWorktree to simulate a concurrent commit landing on main
    // strictly BETWEEN creating candidate 1's worktree and candidate 2's worktree!
    const origCreateWorktree = gitService.createWorktree.bind(gitService);
    let createdCount = 0;
    let concurrentMainHead = "";
    gitService.createWorktree = async (repoCwd, branchHint, options) => {
      const res = await origCreateWorktree(repoCwd, branchHint, options);
      createdCount += 1;
      if (createdCount === 1) {
        fs.writeFileSync(
          path.join(repo, "src", "concurrent-commit.mjs"),
          "export const concurrent = true;\n",
          "utf8",
        );
        execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
        execFileSync("git", ["commit", "-m", "concurrent commit mid-batch"], {
          cwd: repo,
          stdio: "ignore",
        });
        concurrentMainHead = execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: repo,
          encoding: "utf8",
        }).trim();
      }
      return res;
    };

    const orchestrator = new AgentOrchestrator(store, gitService);
    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "edit",
    });

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    const observedCandidateHeads: Array<{ agentId: AgentId; headSha: string; hasConcurrentFile: boolean }> = [];
    const makeHeadSpyAdapter = (agentId: AgentId): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: input.cwd,
          encoding: "utf8",
        }).trim();
        const hasConcurrentFile = fs.existsSync(
          path.join(input.cwd, "src", "concurrent-commit.mjs"),
        );
        observedCandidateHeads.push({ agentId, headSha, hasConcurrentFile });
        input.emit({ type: "text_replace", text: `${agentId} head=${headSha}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });
    internals.adapters.codex = makeHeadSpyAdapter("codex");
    internals.adapters["deepseek-harness"] = makeHeadSpyAdapter("deepseek-harness");

    const done = waitForTurnFinished(orchestrator, thread.id);
    const res = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 并行修改 clamp",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(res.ok).toBe(true);
    await done;

    // Confirm the concurrent commit actually advanced main HEAD between the 2 worktree creations
    expect(concurrentMainHead).toBeTruthy();
    expect(concurrentMainHead).not.toBe(initialHead);

    // BOTH parallel candidates MUST have started from the exact same locked initialHead SHA
    // and NEITHER may contain the concurrent commit's file!
    expect(observedCandidateHeads).toHaveLength(2);
    for (const obs of observedCandidateHeads) {
      expect(obs.headSha).toBe(initialHead);
      expect(obs.hasConcurrentFile).toBe(false);
    }

    const wtTurns = store
      .getThread(thread.id)!
      .turns.filter((t) => Boolean(t.parallelWorktree));
    expect(wtTurns).toHaveLength(2);
    expect(wtTurns.every((t) => t.parallelWorktree?.baseHead === initialHead)).toBe(true);
  });

  it("refuses deleting worktrees with uncommitted/untracked/unmerged changes by default and never marks failed removals as discarded", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-safe-rm-wt-");
    const storeDir = makeTempDir("orch-e2e-safe-rm-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);

    // 1. Worktree with uncommitted edit + untracked file MUST be refused without `force: true`
    const created = await gitService.createWorktree(repo, "unsaved-work");
    expect(created.ok).toBe(true);
    const wtPath = created.worktreePath!;
    const wtBranch = created.branch!;
    fs.writeFileSync(path.join(wtPath, "src", "clamp.mjs"), "// uncommitted edit\n", "utf8");
    fs.writeFileSync(path.join(wtPath, "untracked-notes.md"), "important draft\n", "utf8");

    const blockedDirty = await gitService.removeWorktree(repo, wtPath, wtBranch, {
      baseBranch: "main",
    });
    expect(blockedDirty.ok).toBe(false);
    expect(blockedDirty.requiresForce).toBe(true);
    expect(blockedDirty.safety?.uncommittedCount).toBe(1);
    expect(blockedDirty.safety?.untrackedCount).toBe(1);
    expect(blockedDirty.safety?.samplePaths).toContain("untracked-notes.md");
    // Files and directory MUST remain completely intact
    expect(fs.existsSync(path.join(wtPath, "untracked-notes.md"))).toBe(true);

    // 2. Even after committing inside the worktree, unmerged commits MUST STILL be refused by default
    execFileSync("git", ["add", "-A"], { cwd: wtPath, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "unmerged feature commit"], {
      cwd: wtPath,
      stdio: "ignore",
    });
    const blockedUnmerged = await gitService.removeWorktree(repo, wtPath, wtBranch, {
      baseBranch: "main",
    });
    expect(blockedUnmerged.ok).toBe(false);
    expect(blockedUnmerged.requiresForce).toBe(true);
    expect(blockedUnmerged.safety?.unmergedCommitCount).toBe(1);
    expect(blockedUnmerged.safety?.unmergedCommitSubjects[0]).toBe("unmerged feature commit");
    expect(fs.existsSync(wtPath)).toBe(true);

    // 3. Explicit force: true succeeds cleanly
    const forced = await gitService.removeWorktree(repo, wtPath, wtBranch, {
      force: true,
      baseBranch: "main",
    });
    expect(forced.ok).toBe(true);
    expect(fs.existsSync(wtPath)).toBe(false);

    // 4. If removeWorktree fails during discardParallelWorktrees, candidate MUST stay "active" (never marked "discarded")
    const orchestrator = new AgentOrchestrator(store, gitService);
    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;
    const makeNoopAdapter = (agentId: AgentId): AgentAdapter => ({
      id: agentId,
      detect: async () => detections[agentId],
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        input.emit({ type: "text_replace", text: "ok" });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });
    internals.adapters.codex = makeNoopAdapter("codex");
    internals.adapters["deepseek-harness"] = makeNoopAdapter("deepseek-harness");

    const done = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @DeepSeek-V4.1-Flash 并行测试清理失败",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    await done;

    const wtTurns = store.getThread(thread.id)!.turns.filter((t) => Boolean(t.parallelWorktree));
    const groupId = wtTurns[0].parallelGroupId!;
    const origRemove = gitService.removeWorktree.bind(gitService);
    gitService.removeWorktree = async () => ({ ok: false, error: "simulated EACCES" });

    const failDiscard = await orchestrator.discardParallelWorktrees(thread.id, groupId, {
      force: true,
    });
    expect(failDiscard.ok).toBe(false);
    expect(failDiscard.error).toContain("simulated EACCES");
    const afterFailedDiscard = store
      .getThread(thread.id)!
      .turns.filter((t) => t.parallelGroupId === groupId);
    expect(afterFailedDiscard.every((t) => t.parallelWorktree?.status === "active")).toBe(true);

    // Restore removeWorktree so afterEach cleanup is tidy
    gitService.removeWorktree = origRemove;
    const realDiscard = await orchestrator.discardParallelWorktrees(thread.id, groupId, {
      force: true,
    });
    expect(realDiscard.ok).toBe(true);
  });

  it("blocks Devin (no native read-only CLI mode) from shared-directory read-only parallel compare while allowing isolated worktree mode", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-devin-ro-wt-");
    const storeDir = makeTempDir("orch-e2e-devin-ro-store-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    expect(AGENT_DESCRIPTORS.codex.readOnlyEnforcement).toBe("sandbox");
    expect(AGENT_DESCRIPTORS["deepseek-harness"].readOnlyEnforcement).toBe("sandbox");
    expect(AGENT_DESCRIPTORS["claude-code"].readOnlyEnforcement).toBe("cli-plan");
    expect(AGENT_DESCRIPTORS.devin.readOnlyEnforcement).toBe("none");

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");

    const detections = makeReadyDetections();
    detections.devin = {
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
          supportedEfforts: ["high"],
          defaultEffort: "high",
          contextWindow: 200_000,
        },
      ],
    };

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;

    let devinRuns = 0;
    const devinCwds: string[] = [];
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        input.emit({ type: "text_replace", text: "codex ok" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    internals.adapters.devin = {
      id: "devin",
      readOnlyEnforcement: "none",
      detect: async () => detections.devin,
      buildSpawnSpec: async () => ({ command: "devin", args: [], env: {}, preview: "devin" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        devinRuns += 1;
        devinCwds.push(input.cwd);
        input.emit({ type: "text_replace", text: "devin isolated ok" });
        return { exitCode: 0, aborted: false, commandPreview: "devin" };
      },
    };

    // 1. Default shared-directory read-only parallel compare MUST reject Devin
    const blockedRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @Devin SWE 对比分析 src/clamp.mjs",
      permissionMode: "plan",
      dispatchMode: "parallel",
    });
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toContain("原生只读");
    expect(blockedRes.error).toContain("Worktree");
    expect(devinRuns).toBe(0);
    expect(store.getThread(thread.id)?.turns).toHaveLength(0);

    // 2. Explicit isolated worktree mode IS allowed because Devin gets its own isolated worktree copy
    const wtDone = waitForTurnFinished(orchestrator, thread.id);
    const wtRes = await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol @Devin SWE 隔离实现 clamp 修复",
      permissionMode: "edit",
      dispatchMode: "parallel",
      parallelWriteMode: "worktree",
    });
    expect(wtRes.ok).toBe(true);
    await wtDone;
    expect(devinRuns).toBe(1);
    expect(devinCwds[0]).not.toBe(repo);
  });

  it("never reuses old worktree CLI sessions after worktree unbind or across mismatched working directories", async () => {
    const repo = createSampleBuggyRepo();
    const worktreeRoot = makeTempDir("orch-e2e-unbind-sess-wt-");
    const storeDir = makeTempDir("orch-e2e-unbind-sess-store-");
    const stateFile = path.join(storeDir, "state.json");
    const store = new LocalStore(stateFile);
    const gitService = new GitService(worktreeRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const headRef = await gitService.getHeadRef(repo);
    const createdWt = await gitService.createWorktree(repo, "sess-bind");
    expect(createdWt.ok).toBe(true);
    const wtPath = createdWt.worktreePath!;

    const thread = store.createThread(ws.id, "codex", {
      path: wtPath,
      branch: createdWt.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });
    store.updateThreadSettings(thread.id, { model: "gpt-6.1-sol", permissionMode: "edit" });

    const detections = makeReadyDetections();
    const seenCalls: Array<{ cwd: string; sessionId?: string }> = [];
    const wireCodex = (orch: AgentOrchestrator, sessToEmit: string) => {
      const internals = orch as unknown as {
        adapters: Record<AgentId, AgentAdapter>;
        detections: Record<AgentId, AgentDetection>;
      };
      internals.detections = detections;
      internals.adapters.codex = {
        id: "codex",
        readOnlyEnforcement: "sandbox",
        detect: async () => detections.codex,
        buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
        runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
          seenCalls.push({ cwd: input.cwd, sessionId: input.sessionId });
          input.emit({ type: "session", sessionId: sessToEmit });
          input.emit({ type: "text_replace", text: `reply in ${path.basename(input.cwd)}` });
          return { exitCode: 0, aborted: false, commandPreview: "codex" };
        },
      };
    };

    wireCodex(orchestrator, "sess_bound_to_wt");

    // Turn 1 inside worktree establishes session bound to wtPath
    const p1 = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "第一轮在 worktree",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await p1;

    expect(seenCalls[0]).toEqual({ cwd: wtPath, sessionId: undefined });
    const afterT1 = store.getThread(thread.id)!;
    expect(afterT1.memberSessionIds?.["codex::gpt-6.1-sol"]).toBe("sess_bound_to_wt");
    expect(afterT1.memberSessionCwds?.["codex::gpt-6.1-sol"]).toBe(path.resolve(wtPath));

    // Unbind worktree (clean worktree removed & cleared), then reload state from disk
    const rmRes = await gitService.removeWorktree(repo, wtPath, createdWt.branch!, {
      baseBranch: "main",
    });
    expect(rmRes.ok).toBe(true);
    store.clearThreadWorktree(thread.id);

    const reloadedStore = new LocalStore(stateFile);
    const reloadedOrch = new AgentOrchestrator(reloadedStore, gitService);
    wireCodex(reloadedOrch, "sess_fresh_in_main");

    // Turn 2 runs in main workspace -> MUST start a fresh session (sessionId === undefined), NEVER resume sess_bound_to_wt!
    const p2 = waitForTurnFinished(reloadedOrch, thread.id);
    await reloadedOrch.sendMessage({
      threadId: thread.id,
      prompt: "解绑后在主工作区继续",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await p2;

    expect(seenCalls[1]).toEqual({ cwd: repo, sessionId: undefined });
    const afterT2 = reloadedStore.getThread(thread.id)!;
    expect(afterT2.turns.filter((t) => t.role === "assistant")).toHaveLength(2);
    expect(afterT2.memberSessionIds?.["codex::gpt-6.1-sol"]).toBe("sess_fresh_in_main");
    expect(afterT2.memberSessionCwds?.["codex::gpt-6.1-sol"]).toBe(path.resolve(repo));

    // Defense in depth: even if a stale session bound to another cwd somehow remained in state,
    // getParticipantSessionId refuses to resume it when effectiveCwd differs!
    reloadedStore.setProviderSessionId(
      thread.id,
      "codex",
      "sess_stale_other_dir",
      "codex::gpt-6.1-sol",
      "/tmp/other-worktree-dir",
    );
    const p3 = waitForTurnFinished(reloadedOrch, thread.id);
    await reloadedOrch.sendMessage({
      threadId: thread.id,
      prompt: "跨目录防误续接检查",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await p3;
    expect(seenCalls[2]).toEqual({ cwd: repo, sessionId: undefined });
  });

  it("blocks workspaceId switches via AgentOrchestrator while running, mutating, or holding worktrees", async () => {
    const repo1 = createSampleBuggyRepo();
    const repo2 = createSampleBuggyRepo();
    const wtRoot = makeTempDir("orch-e2e-ws-switch-wt-");

    const store = new LocalStore(path.join(wtRoot, "state.json"));
    const gitService = new GitService(wtRoot);
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws1 = store.addWorkspace(repo1);
    const ws2 = store.addWorkspace(repo2);

    // 1. Live running turn blocks workspaceId switch, allows non-workspace edits, unblocks once done
    const liveThread = store.createThread(ws1.id, "codex");
    const detections = makeReadyDetections();
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    let enteredRun!: () => void;
    const runStarted = new Promise<void>((resolve) => {
      enteredRun = resolve;
    });
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        enteredRun();
        await runGate;
        input.emit({ type: "text_replace", text: "done" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const finished = waitForTurnFinished(orchestrator, liveThread.id);
    await orchestrator.sendMessage({
      threadId: liveThread.id,
      prompt: "慢速执行",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await runStarted;

    expect(orchestrator.isThreadActive(liveThread.id)).toBe(true);
    expect(() =>
      orchestrator.updateThreadSettings(liveThread.id, { workspaceId: ws2.id }),
    ).toThrow(/正在执行|整理状态/);
    expect(store.getThread(liveThread.id)?.workspaceId).toBe(ws1.id);

    // Same-workspace edit still succeeds while running
    orchestrator.updateThreadSettings(liveThread.id, {
      workspaceId: ws1.id,
      title: "运行中改名",
    });
    expect(store.getThread(liveThread.id)?.title).toBe("运行中改名");

    releaseRun();
    await finished;

    // 2. Pending thread mutation lock also blocks workspaceId switch
    expect(orchestrator.tryBeginThreadMutation(liveThread.id)).toBe(true);
    expect(() =>
      orchestrator.updateThreadSettings(liveThread.id, { workspaceId: ws2.id }),
    ).toThrow(/正在执行|整理状态/);
    orchestrator.endThreadMutation(liveThread.id);

    // After execution and mutation lock clear, switching workspaceId succeeds
    orchestrator.updateThreadSettings(liveThread.id, { workspaceId: ws2.id });
    expect(store.getThread(liveThread.id)?.workspaceId).toBe(ws2.id);

    // 3. Worktree-bound thread refuses workspaceId switch until worktree is removed and cleared
    const headRef = await gitService.getHeadRef(repo1);
    const createdWt = await gitService.createWorktree(repo1, "guard-switch", {
      startPoint: headRef.headSha!,
    });
    expect(createdWt.ok).toBe(true);
    const wtThread = store.createThread(ws1.id, "codex", {
      path: createdWt.worktreePath!,
      branch: createdWt.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });

    expect(() =>
      orchestrator.updateThreadSettings(wtThread.id, { workspaceId: ws2.id }),
    ).toThrow(/Worktree/);
    expect(store.getThread(wtThread.id)?.worktreePath).toBe(createdWt.worktreePath);
    expect(fs.existsSync(createdWt.worktreePath!)).toBe(true);

    const rmRes = await gitService.removeWorktree(repo1, createdWt.worktreePath!, createdWt.branch!, {
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });
    expect(rmRes.ok).toBe(true);
    store.clearThreadWorktree(wtThread.id);

    orchestrator.updateThreadSettings(wtThread.id, { workspaceId: ws2.id });
    expect(store.getThread(wtThread.id)?.workspaceId).toBe(ws2.id);
  });

  it("validates permissionMode, enabled config, and catalog readiness in confirmPendingRelay without clearing pendingRelay on error (B8)", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-e2e-relay-guard-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const orchestrator = new AgentOrchestrator(store);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "plan",
      relayMode: "confirm",
    });
    store.appendTurn(thread.id, {
      id: "turn_user_1",
      role: "user",
      content: "请分析问题并交接实现",
      status: "completed",
      startedAt: "2026-12-14T10:00:00.000Z",
      finishedAt: "2026-12-14T10:00:00.000Z",
    });

    const pendingRelay = {
      fromHandle: "GPT-6.1-Sol",
      fromPermissionMode: "plan" as const,
      toParticipantKey: "deepseek-harness::deepseek-v4.1-flash",
      toHandle: "DeepSeek-V4.1-Flash",
      toAgentId: "deepseek-harness" as const,
      toModel: "deepseek-v4.1-flash",
      toEffort: "high" as const,
      suggestedPermissionMode: "edit" as const,
      supportedEfforts: ["off", "low", "high", "max"] as Array<"off" | "low" | "high" | "max">,
      note: "请按计划实现修复",
      createdAt: "2026-12-14T10:00:05.000Z",
    };
    store.setPendingRelay(thread.id, pendingRelay);

    const detections = makeReadyDetections();
    const codexCalls: Array<{ permissionMode: PermissionMode; prompt: string }> = [];
    const deepseekCalls: Array<{ permissionMode: PermissionMode; prompt: string }> = [];

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(detections);
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        codexCalls.push({ permissionMode: input.permissionMode, prompt: input.prompt });
        input.emit({ type: "text_replace", text: "Codex 已接棒并完成处理。" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections["deepseek-harness"],
      buildSpawnSpec: async () => ({ command: "dsh", args: [], env: {}, preview: "dsh" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        deepseekCalls.push({ permissionMode: input.permissionMode, prompt: input.prompt });
        input.emit({ type: "text_replace", text: "DeepSeek should not have run" });
        return { exitCode: 0, aborted: false, commandPreview: "dsh" };
      },
    };

    // 1. Invalid overridePermissionMode is rejected BEFORE clearing pendingRelay
    const badPerm = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "yolo" as PermissionMode,
    });
    expect(badPerm.ok).toBe(false);
    expect(badPerm.error).toContain("无效的权限模式");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(store.getThread(thread.id)?.permissionMode).toBe("plan");
    expect(deepseekCalls).toHaveLength(0);
    expect(codexCalls).toHaveLength(0);

    // 2. Disabled agent in store config (even before detection rescan) is rejected & preserves pendingRelay
    store.updateAgentConfig("deepseek-harness", { enabled: false });
    const disabledBeforeRescan = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    expect(disabledBeforeRescan.ok).toBe(false);
    expect(disabledBeforeRescan.error).toContain("停用");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(store.getThread(thread.id)?.permissionMode).toBe("plan");
    expect(deepseekCalls).toHaveLength(0);

    // 3. Disabled agent after detections rescan (removed from catalog) is still rejected & preserves pendingRelay
    internals.detections["deepseek-harness"] = {
      ...internals.detections["deepseek-harness"],
      status: "disabled",
      models: [],
    };
    const disabledAfterRescan = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    expect(disabledAfterRescan.ok).toBe(false);
    expect(disabledAfterRescan.error).toContain("停用");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(deepseekCalls).toHaveLength(0);

    // 4. Missing/unready CLI (enabled in config, missing in detections) is rejected without synthesizing ready: true
    store.updateAgentConfig("deepseek-harness", { enabled: true });
    internals.detections["deepseek-harness"] = {
      ...internals.detections["deepseek-harness"],
      status: "missing",
      binaryPath: null,
      runnerCommand: null,
      models: [],
    };
    const missingTarget = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    expect(missingTarget.ok).toBe(false);
    expect(missingTarget.error).toContain("未就绪");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(deepseekCalls).toHaveLength(0);

    // 5. Overriding to an unknown/missing participant key is rejected & preserves pendingRelay
    const unknownOverride = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overrideParticipantKey: "claude-code::missing-model",
      overridePermissionMode: "edit",
    });
    expect(unknownOverride.ok).toBe(false);
    expect(unknownOverride.error).toContain("未就绪");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);

    // 6. Overriding to another disabled agent is rejected & preserves pendingRelay
    store.updateAgentConfig("codex", { enabled: false });
    const disabledOverride = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overrideParticipantKey: "codex::gpt-6.1-sol",
      overridePermissionMode: "edit",
    });
    expect(disabledOverride.ok).toBe(false);
    expect(disabledOverride.error).toContain("停用");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(codexCalls).toHaveLength(0);

    // 7. Switching to a ready, enabled override participant succeeds cleanly and clears pendingRelay
    store.updateAgentConfig("codex", { enabled: true });
    const done = waitForTurnFinished(orchestrator, thread.id);
    const recovered = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overrideParticipantKey: "codex::gpt-6.1-sol",
      overridePermissionMode: "edit",
      extraNote: "原目标已不可用，改由 Codex 接棒",
    });
    expect(recovered.ok).toBe(true);
    await done;

    expect(store.getThread(thread.id)?.pendingRelay).toBeNull();
    expect(store.getThread(thread.id)?.permissionMode).toBe("edit");
    expect(deepseekCalls).toHaveLength(0);
    expect(codexCalls).toHaveLength(1);
    expect(codexCalls[0].permissionMode).toBe("edit");
    expect(codexCalls[0].prompt).toContain("改由 Codex 接棒");
  });

  it("pauses context-overflow auto-rerun when Git origin (HEAD/branch) changes even if working tree hash is identical or when origin is missing (B31)", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-b31-origin-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(makeTempDir("orch-b31-wt-"));
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.setProviderSessionId(thread.id, "codex", "sess_overflow_origin", "codex::gpt-6.1-sol");

    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(detections);

    let runCount = 0;
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        runCount += 1;
        // Create an empty commit: working tree SHA stays identical, ONLY HEAD SHA changes!
        execFileSync("git", ["commit", "--allow-empty", "-m", "cli empty commit"], {
          cwd: repo,
          stdio: "ignore",
        });
        input.emit({ type: "error", message: "context_length_exceeded: maximum context length" });
        return { exitCode: 1, aborted: false, commandPreview: "codex" };
      },
    };

    const done1 = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "检查仓库状态",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await done1;

    // MUST pause (1 attempt, never auto-rerun) because HEAD origin changed even though tree hash matched
    expect(runCount).toBe(1);
    const paused1 = store.getThread(thread.id)!.turns.find((t) => t.role === "assistant")!;
    expect(paused1.status).toBe("aborted");
    expect(paused1.guardTriggered).toBe(true);
    expect(paused1.error).toContain("未自动重跑");

    // Case 2: missing pre-run origin (e.g. unborn HEAD / transient getCheckpointOrigin failure) also fails closed
    const missingOriginGit = new GitService(makeTempDir("orch-b31-noorig-wt-"));
    missingOriginGit.getCheckpointOrigin = async () => undefined;
    const orchNoOrigin = new AgentOrchestrator(store, missingOriginGit);
    const internals2 = orchNoOrigin as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals2.detections = structuredClone(detections);
    let runCount2 = 0;
    internals2.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals2.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        runCount2 += 1;
        input.emit({ type: "error", message: "context_length_exceeded" });
        return { exitCode: 1, aborted: false, commandPreview: "codex" };
      },
    };

    const thread2 = store.createThread(ws.id, "codex");
    store.setProviderSessionId(thread2.id, "codex", "sess_no_origin", "codex::gpt-6.1-sol");
    const done2 = waitForTurnFinished(orchNoOrigin, thread2.id);
    await orchNoOrigin.sendMessage({
      threadId: thread2.id,
      prompt: "检查仓库状态",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await done2;

    expect(runCount2).toBe(1);
    const paused2 = store.getThread(thread2.id)!.turns.find((t) => t.role === "assistant")!;
    expect(paused2.status).toBe("aborted");
    expect(paused2.guardTriggered).toBe(true);
    expect(paused2.error).toContain("未自动重跑");
  });

  it("preserves completed turn status, cursor, activity, and session usage baseline when finishCheckpoint throws transiently (B31)", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-b31-cp-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const flakyGit = new GitService(makeTempDir("orch-b31-cp-wt-"));
    let captureCount = 0;
    const origCapture = flakyGit.captureCheckpointTree.bind(flakyGit);
    flakyGit.captureCheckpointTree = async (cwd: string) => {
      captureCount += 1;
      if (captureCount === 2) {
        throw new Error("fatal: Unable to create '.git/index.lock': File exists.");
      }
      return origCapture(cwd);
    };

    const orchestrator = new AgentOrchestrator(store, flakyGit);
    const detections = makeReadyDetections();
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(detections);
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        input.emit({ type: "session", sessionId: "codex_sess_ok" });
        input.emit({
          type: "usage",
          usage: {
            scope: "session-cumulative",
            sessionSnapshot: { inputTokens: 1_500, outputTokens: 300, totalTokens: 1_800 },
          },
        });
        input.emit({ type: "text_replace", text: "任务已完成且所有单测通过。" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    const done = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "执行修复",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await done;

    const updated = store.getThread(thread.id)!;
    const assistantTurn = updated.turns.find((t) => t.role === "assistant")!;
    expect(assistantTurn.status).toBe("completed");
    expect(assistantTurn.content).toContain("任务已完成");
    expect(assistantTurn.checkpoint?.beforeTree).toBeTruthy();
    expect(assistantTurn.checkpoint?.afterTree).toBeUndefined();
    expect(updated.memberCursors?.["codex::gpt-6.1-sol"]).toBe(updated.turns.length);
    expect(updated.memberLastActiveAt?.["codex::gpt-6.1-sol"]).toBeTruthy();
    expect(updated.memberSessionUsageSnapshots?.["codex::gpt-6.1-sol"]?.totalTokens).toBe(1_800);
  });

  it("serializes confirmPendingRelay, preflights buildSpawnSpec with temp cleanup, and preserves pendingRelay on config or persistence failure (B31)", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-b31-relay-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const orchestrator = new AgentOrchestrator(store);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "plan",
      relayMode: "confirm",
    });
    store.appendTurn(thread.id, {
      id: "turn_u1",
      role: "user",
      content: "交接实现",
      status: "completed",
      startedAt: "2026-12-14T10:00:00.000Z",
      finishedAt: "2026-12-14T10:00:00.000Z",
    });
    const pendingRelay = {
      fromHandle: "GPT-6.1-Sol",
      fromPermissionMode: "plan" as const,
      toParticipantKey: "deepseek-harness::deepseek-v4.1-flash",
      toHandle: "DeepSeek-V4.1-Flash",
      toAgentId: "deepseek-harness" as const,
      toModel: "deepseek-v4.1-flash",
      toEffort: "high" as const,
      suggestedPermissionMode: "edit" as const,
      supportedEfforts: ["off", "low", "high", "max"] as Array<"off" | "low" | "high" | "max">,
      note: "请按计划实现",
      createdAt: "2026-12-14T10:00:05.000Z",
    };
    store.setPendingRelay(thread.id, pendingRelay);

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(makeReadyDetections());

    // 1. Preflight buildSpawnSpec throws (broken binaryPath while detection cache is stale ready)
    //    -> MUST fail closed & keep pendingRelay intact!
    let dshRunCalls = 0;
    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections["deepseek-harness"],
      buildSpawnSpec: async () => {
        throw new Error("未找到可执行文件：/broken/dsh");
      },
      runTurn: async () => {
        dshRunCalls += 1;
        return { exitCode: 0, aborted: false, commandPreview: "dsh" };
      },
    };

    const brokenRes = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    expect(brokenRes.ok).toBe(false);
    expect(brokenRes.error).toContain("未找到可执行文件");
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(store.getThread(thread.id)?.permissionMode).toBe("plan");
    expect(dshRunCalls).toBe(0);

    // 2. Concurrent confirmPendingRelay while preflight buildSpawnSpec is awaiting MUST be rejected,
    //    and preflight temp files MUST be cleaned up, AND storage failure MUST preserve pendingRelay!
    const preflightTempFile = path.join(storeDir, "preflight-prompt.txt");
    let releasePreflight!: () => void;
    const preflightGate = new Promise<void>((resolve) => {
      releasePreflight = resolve;
    });
    let preflightStarted!: () => void;
    const preflightReady = new Promise<void>((resolve) => {
      preflightStarted = resolve;
    });

    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections["deepseek-harness"],
      buildSpawnSpec: async () => {
        preflightStarted();
        await preflightGate;
        fs.writeFileSync(preflightTempFile, "temp prompt", "utf8");
        return {
          command: "dsh",
          args: [],
          env: {},
          preview: "dsh",
          cleanupFiles: [preflightTempFile],
        };
      },
      runTurn: async () => {
        dshRunCalls += 1;
        return { exitCode: 0, aborted: false, commandPreview: "dsh" };
      },
    };

    const origUpdateSettings = store.updateThreadSettings.bind(store);
    store.updateThreadSettings = () => {
      throw new Error("simulated disk ENOSPC");
    };

    const firstCall = orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    await preflightReady;

    // Concurrent second call hits pendingMutatingThreads lock immediately
    const concurrentCall = await orchestrator.confirmPendingRelay({
      threadId: thread.id,
      overridePermissionMode: "edit",
    });
    expect(concurrentCall.ok).toBe(false);
    expect(concurrentCall.error).toContain("正在执行中");

    releasePreflight();
    const firstRes = await firstCall;
    store.updateThreadSettings = origUpdateSettings;

    expect(firstRes.ok).toBe(false);
    expect(firstRes.error).toContain("ENOSPC");
    expect(fs.existsSync(preflightTempFile)).toBe(false);
    expect(store.getThread(thread.id)?.pendingRelay).toEqual(pendingRelay);
    expect(store.getThread(thread.id)?.permissionMode).toBe("plan");
    expect(dshRunCalls).toBe(0);
  });

  it("rejects retryTurn and editAndResendTurn without truncating history when target CLI detection status is error (B31)", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-b31-retry-err-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const orchestrator = new AgentOrchestrator(store);

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    const u1 = store.appendTurn(thread.id, {
      id: "turn_u_orig",
      role: "user",
      content: "原始问题",
      status: "completed",
      startedAt: "2026-12-14T10:00:00.000Z",
      finishedAt: "2026-12-14T10:00:00.000Z",
    });
    const a1 = store.appendTurn(thread.id, {
      id: "turn_a_orig",
      role: "assistant",
      agentId: "codex",
      content: "重要历史答复",
      status: "completed",
      startedAt: "2026-12-14T10:00:01.000Z",
      finishedAt: "2026-12-14T10:00:02.000Z",
    });

    const internals = orchestrator as unknown as {
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(makeReadyDetections());
    internals.detections.codex = {
      ...internals.detections.codex,
      status: "error",
      detail: "binary exited with EACCES",
      checkedAt: "2026-12-14T10:01:00.000Z",
    };

    const retryRes = await orchestrator.retryTurn(thread.id, a1.id);
    expect(retryRes.ok).toBe(false);
    expect(retryRes.error).toContain("检测异常");
    expect(store.getThread(thread.id)?.turns.map((t) => t.id)).toEqual([u1.id, a1.id]);

    const editRes = await orchestrator.editAndResendTurn(thread.id, u1.id, "修改后的问题");
    expect(editRes.ok).toBe(false);
    expect(editRes.error).toContain("检测异常");
    expect(store.getThread(thread.id)?.turns.map((t) => t.id)).toEqual([u1.id, a1.id]);
    expect(store.getThread(thread.id)?.turns[0].content).toBe("原始问题");
  });

  it("adopts a detached-HEAD parallel worktree candidate cleanly without false cleanup warnings (B32)", async () => {
    const repo = createSampleBuggyRepo();
    const initialHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["checkout", "--detach", initialHead], { cwd: repo, stdio: "ignore" });

    const storeDir = makeTempDir("orch-b32-detached-adopt-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(makeTempDir("orch-b32-detached-wt-"));
    const orchestrator = new AgentOrchestrator(store, gitService);

    const wt = await gitService.createWorktree(repo, "cand-detached", { startPoint: initialHead });
    expect(wt.ok).toBe(true);
    fs.writeFileSync(path.join(wt.worktreePath!, "detached-fix.txt"), "fixed!\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: wt.worktreePath!, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "detached fix"], { cwd: wt.worktreePath!, stdio: "ignore" });

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    const winnerTurn = store.appendTurn(thread.id, {
      id: "turn_detached_win",
      role: "assistant",
      agentId: "codex",
      memberId: "codex::gpt-6.1-sol",
      memberHandle: "GPT-6.1-Sol",
      parallelGroupId: "pgrp_detached",
      parallelWorktree: {
        path: wt.worktreePath!,
        branch: wt.branch!,
        baseCwd: repo,
        baseHead: initialHead,
        status: "active",
      },
      status: "completed",
      content: "done",
      startedAt: "2026-12-14T10:00:00.000Z",
      finishedAt: "2026-12-14T10:00:02.000Z",
    });

    const adoptRes = await orchestrator.adoptParallelWorktree(thread.id, winnerTurn.id);
    expect(adoptRes.ok).toBe(true);
    expect(adoptRes.cleanupWarning).toBeUndefined();
    expect(fs.readFileSync(path.join(repo, "detached-fix.txt"), "utf8")).toBe("fixed!\n");
    expect(fs.existsSync(wt.worktreePath!)).toBe(false);
    expect(
      store.getThread(thread.id)?.turns.find((t) => t.id === winnerTurn.id)?.parallelWorktree
        ?.status,
    ).toBe("adopted");
  });

  it("refuses readOnlyEnforcement=none targets during plan-mode multi-target relay and keeps read-only instructions for safe targets (B32)", async () => {
    const repo = createSampleBuggyRepo();
    const storeDir = makeTempDir("orch-b32-plan-relay-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const orchestrator = new AgentOrchestrator(store, new GitService(makeTempDir("orch-b32-wt-")));

    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(thread.id, {
      model: "gpt-6.1-sol",
      permissionMode: "plan",
      relayMode: "auto",
    });

    const detections = makeReadyDetections();
    detections.devin = {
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
          name: "Devin-SWE",
          agentId: "devin",
          supportedEfforts: ["medium"],
          defaultEffort: "medium",
        },
      ],
    };

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(detections);

    const codexPrompts: string[] = [];
    const deepseekPrompts: string[] = [];
    let devinRunCount = 0;

    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        codexPrompts.push(input.prompt);
        if (codexPrompts.length === 1) {
          input.emit({
            type: "text_replace",
            text: "拆分两项只读分析：\n@DeepSeek-V4.1-Flash 分析模块 A\n@Devin-SWE 分析模块 B",
          });
        } else {
          input.emit({ type: "text_replace", text: "已汇总只读分析结论。" });
        }
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections["deepseek-harness"],
      buildSpawnSpec: async () => ({ command: "dsh", args: [], env: {}, preview: "dsh" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        deepseekPrompts.push(input.prompt);
        input.emit({ type: "text_replace", text: "模块 A 只读排查完毕。" });
        return { exitCode: 0, aborted: false, commandPreview: "dsh" };
      },
    };
    internals.adapters.devin = {
      id: "devin",
      readOnlyEnforcement: "none",
      detect: async () => internals.detections.devin,
      buildSpawnSpec: async () => ({ command: "devin", args: [], env: {}, preview: "devin" }),
      runTurn: async () => {
        devinRunCount += 1;
        return { exitCode: 0, aborted: false, commandPreview: "devin" };
      },
    };

    const done = waitForTurnFinished(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "@GPT-6.1-Sol 统筹拆分只读分析任务给 @DeepSeek-V4.1-Flash 和 @Devin-SWE，最后由你汇总汇报",
      permissionMode: "plan",
      dispatchMode: "relay",
    });
    await done;

    // Devin (readOnlyEnforcement="none") MUST NEVER be spawned in plan mode!
    expect(devinRunCount).toBe(0);
    const turns = store.getThread(thread.id)!.turns;
    const devinRefusedTurn = turns.find((t) => t.agentId === "devin");
    expect(devinRefusedTurn?.status).toBe("error");
    expect(devinRefusedTurn?.error).toContain("只读模式");

    // DeepSeek (safe read-only) received read-only instructions, NEVER "代码改动与验证"
    expect(deepseekPrompts).toHaveLength(1);
    expect(deepseekPrompts[0]).toContain("只读");
    expect(deepseekPrompts[0]).not.toContain("代码改动与验证");

    // Coordinator fan-in also received read-only wording, NEVER "修复不一致处"
    expect(codexPrompts).toHaveLength(2);
    expect(codexPrompts[1]).toContain("只读");
    expect(codexPrompts[1]).not.toContain("修复不一致处");
  });
});
