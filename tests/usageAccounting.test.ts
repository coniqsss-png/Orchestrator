import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStdoutParser } from "../electron/agents/ndjson";
import { AgentOrchestrator } from "../electron/agents/registry";
import type { AgentAdapter, AgentRunInput, AgentRunResult } from "../electron/agents/types";
import { GitService } from "../electron/git/GitService";
import { LocalStore } from "../electron/store/LocalStore";
import type { AgentDetection, AgentId, Turn } from "../shared/types";
import {
  computeCacheHitStats,
  computeContextWindowTokens,
  computeEffectiveBillableTokens,
  computeThreadUsageSummary,
  computeTurnTotalTokens,
} from "../shared/usage";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTempGitRepo(): string {
  const repo = makeTempDir("orch-usage-repo-");
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@orchestrator.local"], {
    cwd: repo,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Orchestrator Test"], {
    cwd: repo,
    stdio: "ignore",
  });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "app.ts"), "export const version = 1;\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repo, stdio: "ignore" });
  return repo;
}

function waitForFinish(orchestrator: AgentOrchestrator, threadId: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const unsub = orchestrator.subscribe((ev) => {
      if (ev.type === "turn-finished" && ev.threadId === threadId) {
        unsub();
        resolve();
      }
    });
  });
}

function pipeSimulatedCliLines(
  agentId: AgentId,
  lines: string[],
  emit: AgentRunInput["emit"],
): void {
  const parser = new AgentStdoutParser(agentId, (events) => {
    for (const ev of events) {
      emit(ev);
    }
  });
  for (const line of lines) {
    parser.push(`${line}\n`);
  }
  parser.flush();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Scoped usage accounting, safe compaction & cache coverage regressions", () => {
  it("never mistakes Codex two 96K calls (192K turn cumulative) for 192K context occupancy or treats completed tools as API calls, and keeps resuming the original sessionId", async () => {
    const dir = makeTempDir("orch-codex-usage-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "codex");
    const orchestrator = new AgentOrchestrator(store);

    const codexDet: AgentDetection = {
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
          supportedEfforts: ["high"],
          defaultEffort: "high",
          // 85% auto-compact threshold = 170K; 192K cumulative MUST NOT trigger compaction!
          contextWindow: 200_000,
        },
      ],
    };

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections.codex = codexDet;

    const seenSessionIds: Array<string | undefined> = [];
    let callCount = 0;

    internals.adapters.codex = {
      id: "codex",
      detect: async () => codexDet,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        callCount += 1;
        seenSessionIds.push(input.sessionId);
        if (callCount === 1) {
          // Simulate two internal 96K requests (= 192K cumulative) + 2 completed tools
          pipeSimulatedCliLines(
            "codex",
            [
              JSON.stringify({ type: "thread.started", thread_id: "codex_thr_keep_me" }),
              JSON.stringify({ type: "turn.started" }),
              JSON.stringify({
                type: "item.completed",
                item: {
                  id: "cmd_1",
                  type: "command_execution",
                  command: "ls",
                  aggregated_output: "src",
                  exit_code: 0,
                },
              }),
              JSON.stringify({
                type: "item.completed",
                item: {
                  id: "cmd_2",
                  type: "command_execution",
                  command: "cat src/app.ts",
                  aggregated_output: "ok",
                  exit_code: 0,
                },
              }),
              JSON.stringify({
                type: "item.completed",
                item: { id: "msg_1", type: "agent_message", text: "第一轮分析完成。" },
              }),
              JSON.stringify({
                type: "turn.completed",
                usage: {
                  input_tokens: 192_000,
                  cached_input_tokens: 90_000,
                  output_tokens: 2_000,
                },
              }),
            ],
            input.emit,
          );
        } else {
          pipeSimulatedCliLines(
            "codex",
            [
              JSON.stringify({ type: "thread.started", thread_id: "codex_thr_keep_me" }),
              JSON.stringify({ type: "turn.started" }),
              JSON.stringify({
                type: "item.completed",
                item: { id: "msg_2", type: "agent_message", text: "第二轮无缝续接。" },
              }),
              JSON.stringify({
                type: "turn.completed",
                usage: {
                  input_tokens: 98_000,
                  cached_input_tokens: 92_000,
                  output_tokens: 800,
                },
              }),
            ],
            input.emit,
          );
        }
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const p1 = waitForFinish(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "检查项目",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await p1;

    const afterTurn1 = store.getThread(thread.id)!;
    const t1 = afterTurn1.turns.find((t) => t.role === "assistant")!;
    expect(t1.usage?.scope).toBe("turn-cumulative");
    expect(t1.usage?.contextTokens).toBeUndefined();
    expect(computeContextWindowTokens(t1.usage, "codex", 200_000)).toBeNull();
    expect(t1.usage?.completedToolCalls).toBe(2);
    expect(t1.usage?.apiCalls).toBeUndefined();
    expect(computeTurnTotalTokens(t1.usage, "codex")).toBe(194_000);
    // Must NOT persist a guessed context occupancy on the thread
    expect(afterTurn1.memberContextTokens?.["codex::gpt-6.1-sol"]).toBeUndefined();

    // Turn 2 MUST reuse the original sessionId (NO premature compaction despite 192K > 85% of 200K!)
    const p2 = waitForFinish(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "继续下一步",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await p2;

    expect(seenSessionIds).toEqual([undefined, "codex_thr_keep_me"]);
    const afterTurn2 = store.getThread(thread.id)!;
    const assistantTurns = afterTurn2.turns.filter((t) => t.role === "assistant");
    expect(assistantTurns).toHaveLength(2);
    expect(assistantTurns[1].compactedNotice).toBeUndefined();
  });

  it("avoids Antigravity double-counting on --resume: diffs same-session snapshots and marks unknown when baseline is missing", async () => {
    const dir = makeTempDir("orch-agy-snap-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "antigravity");
    const orchestrator = new AgentOrchestrator(store);

    const agyDet: AgentDetection = {
      id: "antigravity",
      status: "ready",
      binaryPath: "/agy",
      runnerCommand: "/agy",
      version: "1.0.0",
      detail: "ok",
      checkedAt: "",
      models: [
        {
          id: "gemini-4",
          name: "Gemini 4",
          agentId: "antigravity",
          supportedEfforts: ["high"],
          defaultEffort: "high",
          contextWindow: 1_000_000,
        },
      ],
    };
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections.antigravity = agyDet;

    let turnNum = 0;
    internals.adapters.antigravity = {
      id: "antigravity",
      detect: async () => agyDet,
      buildSpawnSpec: async () => ({ command: "agy", args: [], env: {}, preview: "agy" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        turnNum += 1;
        if (turnNum === 1) {
          // Turn 1 (fresh session): ONLY result.usage (conversation cumulative = 14,500)
          pipeSimulatedCliLines(
            "antigravity",
            [
              JSON.stringify({ event: "init", conversation_id: "conv_agy_res" }),
              JSON.stringify({
                event: "result",
                result: {
                  conversation_id: "conv_agy_res",
                  status: "SUCCESS",
                  response: "Turn 1 done",
                  usage: { input_tokens: 10_000, output_tokens: 500, cache_read_tokens: 4_000 },
                },
              }),
            ],
            input.emit,
          );
        } else {
          // Turn 2 (--resume conv_agy_res): conversation cumulative = 25,800 -> delta MUST be 11,300
          pipeSimulatedCliLines(
            "antigravity",
            [
              JSON.stringify({ event: "init", conversation_id: "conv_agy_res" }),
              JSON.stringify({
                event: "result",
                result: {
                  conversation_id: "conv_agy_res",
                  status: "SUCCESS",
                  response: "Turn 2 done",
                  usage: { input_tokens: 13_000, output_tokens: 800, cache_read_tokens: 12_000 },
                },
              }),
            ],
            input.emit,
          );
        }
        return { exitCode: 0, aborted: false, commandPreview: "agy" };
      },
    };

    const p1 = waitForFinish(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "first",
      agentId: "antigravity",
      model: "gemini-4",
    });
    await p1;

    const p2 = waitForFinish(orchestrator, thread.id);
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "second",
      agentId: "antigravity",
      model: "gemini-4",
    });
    await p2;

    const updated = store.getThread(thread.id)!;
    const assistants = updated.turns.filter((t) => t.role === "assistant");
    expect(assistants).toHaveLength(2);
    // Turn 1: 10000 + 500 + 4000 = 14500, active context unknown
    expect(computeTurnTotalTokens(assistants[0].usage, "antigravity")).toBe(14_500);
    expect(computeContextWindowTokens(assistants[0].usage, "antigravity")).toBeNull();
    // Turn 2: delta ONLY (3000 + 300 + 8000 = 11300), NEVER 25800!
    expect(assistants[1].usage?.cumulativeInputTokens).toBe(3_000);
    expect(assistants[1].usage?.cumulativeOutputTokens).toBe(300);
    expect(assistants[1].usage?.cumulativeCacheReadTokens).toBe(8_000);
    expect(computeTurnTotalTokens(assistants[1].usage, "antigravity")).toBe(11_300);
    expect(computeContextWindowTokens(assistants[1].usage, "antigravity")).toBeNull();

    // Thread total MUST equal 25,800 (NOT 14,500 + 25,800 = 40,300!)
    const summary = computeThreadUsageSummary(updated.turns);
    expect(summary.totalCumulativeTokens).toBe(25_800);

    // Scenario B: Resumed session WITHOUT any prior snapshot baseline -> marks unknown, never re-counts history,
    // and establishes baseline for the following turn!
    const threadNoBaseline = store.createThread(ws.id, "antigravity");
    store.setProviderSessionId(
      threadNoBaseline.id,
      "antigravity",
      "conv_legacy_no_snap",
      "antigravity::gemini-4",
    );

    let legacyStep = 0;
    internals.adapters.antigravity = {
      id: "antigravity",
      detect: async () => agyDet,
      buildSpawnSpec: async () => ({ command: "agy", args: [], env: {}, preview: "agy" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        legacyStep += 1;
        pipeSimulatedCliLines(
          "antigravity",
          [
            JSON.stringify({ event: "init", conversation_id: "conv_legacy_no_snap" }),
            JSON.stringify({
              event: "result",
              result: {
                conversation_id: "conv_legacy_no_snap",
                status: "SUCCESS",
                response: `Legacy ${legacyStep}`,
                usage:
                  legacyStep === 1
                    ? { input_tokens: 50_000, output_tokens: 2_000, cache_read_tokens: 30_000 }
                    : { input_tokens: 52_000, output_tokens: 2_300, cache_read_tokens: 35_000 },
              },
            }),
          ],
          input.emit,
        );
        return { exitCode: 0, aborted: false, commandPreview: "agy" };
      },
    };

    const pl1 = waitForFinish(orchestrator, threadNoBaseline.id);
    await orchestrator.sendMessage({
      threadId: threadNoBaseline.id,
      prompt: "resume without baseline",
      agentId: "antigravity",
      model: "gemini-4",
    });
    await pl1;

    const afterLegacy1 = store.getThread(threadNoBaseline.id)!;
    const legacyT1 = afterLegacy1.turns.find((t) => t.role === "assistant")!;
    expect(legacyT1.usage?.turnUsageUnknown).toBe(true);
    expect(computeTurnTotalTokens(legacyT1.usage, "antigravity")).toBeNull();
    expect(computeEffectiveBillableTokens(legacyT1.usage, "antigravity")).toBe(0);
    expect(computeCacheHitStats(legacyT1.usage, "antigravity")).toBeNull();
    // Baseline snapshot IS now stored for the next turn
    expect(
      afterLegacy1.memberSessionUsageSnapshots?.["antigravity::gemini-4"]?.sessionId,
    ).toBe("conv_legacy_no_snap");

    const pl2 = waitForFinish(orchestrator, threadNoBaseline.id);
    await orchestrator.sendMessage({
      threadId: threadNoBaseline.id,
      prompt: "next turn now has baseline",
      agentId: "antigravity",
      model: "gemini-4",
    });
    await pl2;

    const afterLegacy2 = store.getThread(threadNoBaseline.id)!;
    const legacyAssistants = afterLegacy2.turns.filter((t) => t.role === "assistant");
    expect(computeTurnTotalTokens(legacyAssistants[1].usage, "antigravity")).toBe(7_300);
    const legacySummary = computeThreadUsageSummary(afterLegacy2.turns);
    // Only Turn 2's 7,300 delta is counted (NOT Turn 1's 82,000 historical snapshot!), and coverage is annotated
    expect(legacySummary.totalCumulativeTokens).toBe(7_300);
    expect(legacySummary.usageReportedTurns).toBe(1);
    expect(legacySummary.totalAssistantTurns).toBe(2);
    expect(legacySummary.hasPartialUsageCoverage).toBe(true);
  });

  it("distinguishes missing cache telemetry (unknown) from explicit 0%, aggregates mixed requests with coverage, and never fires false low-cache warnings on missing fields", async () => {
    const dir = makeTempDir("orch-cache-unknown-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "claude-code");
    const orchestrator = new AgentOrchestrator(store);

    const claudeDet: AgentDetection = {
      id: "claude-code",
      status: "ready",
      binaryPath: "/claude",
      runnerCommand: "/claude",
      version: "2.1.0",
      detail: "ok",
      checkedAt: "",
      models: [
        {
          id: "opus",
          name: "Claude Opus",
          agentId: "claude-code",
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
    internals.detections["claude-code"] = claudeDet;

    let scenario = 0;
    internals.adapters["claude-code"] = {
      id: "claude-code",
      detect: async () => claudeDet,
      buildSpawnSpec: async () => ({ command: "claude", args: [], env: {}, preview: "claude" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        scenario += 1;
        if (scenario === 1) {
          // 4 requests with NO cache fields reported at all -> MUST stay unknown (`null`), NEVER 0%!
          pipeSimulatedCliLines(
            "claude-code",
            [
              JSON.stringify({ type: "assistant", message: { id: "m1", usage: { input_tokens: 10_000, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "m2", usage: { input_tokens: 10_000, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "m3", usage: { input_tokens: 10_000, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "m4", usage: { input_tokens: 10_000, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "result", subtype: "success", num_turns: 4, result: "Missing cache fields", usage: { input_tokens: 40_000, output_tokens: 400 } }),
            ],
            input.emit,
          );
        } else if (scenario === 2) {
          // 4 requests with EXPLICIT cache_read_input_tokens: 0 -> MUST show 0% and isLowCache: true!
          pipeSimulatedCliLines(
            "claude-code",
            [
              JSON.stringify({ type: "assistant", message: { id: "z1", usage: { input_tokens: 10_000, cache_read_input_tokens: 0, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "z2", usage: { input_tokens: 10_000, cache_read_input_tokens: 0, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "z3", usage: { input_tokens: 10_000, cache_read_input_tokens: 0, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "z4", usage: { input_tokens: 10_000, cache_read_input_tokens: 0, output_tokens: 100 }, content: [] } }),
              JSON.stringify({ type: "result", subtype: "success", num_turns: 4, result: "Explicit zero cache", usage: { input_tokens: 40_000, cache_read_input_tokens: 0, output_tokens: 400 } }),
            ],
            input.emit,
          );
        } else {
          // Mixed turn: 2 requests omit cache, 1 request reports 80% cache hit -> hitRate MUST be 80% (1/3 coverage)
          pipeSimulatedCliLines(
            "claude-code",
            [
              JSON.stringify({ type: "assistant", message: { id: "x1", usage: { input_tokens: 10_000, output_tokens: 50 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "x2", usage: { input_tokens: 2_000, cache_read_input_tokens: 8_000, output_tokens: 50 }, content: [] } }),
              JSON.stringify({ type: "assistant", message: { id: "x3", usage: { input_tokens: 10_000, output_tokens: 50 }, content: [] } }),
              JSON.stringify({ type: "result", subtype: "success", num_turns: 3, result: "Mixed cache", usage: { input_tokens: 22_000, cache_read_input_tokens: 8_000, output_tokens: 150 } }),
            ],
            input.emit,
          );
        }
        return { exitCode: 0, aborted: false, commandPreview: "claude" };
      },
    };

    for (const prompt of ["missing", "explicit-zero", "mixed"]) {
      const done = waitForFinish(orchestrator, thread.id);
      await orchestrator.sendMessage({
        threadId: thread.id,
        prompt,
        agentId: "claude-code",
        model: "opus",
      });
      await done;
    }

    const assistants = store.getThread(thread.id)!.turns.filter((t) => t.role === "assistant");
    expect(assistants).toHaveLength(3);

    // 1. Missing cache fields -> strictly null ("未知"), never zero-filled!
    expect(assistants[0].usage?.cumulativeCacheReadTokens).toBeUndefined();
    expect(computeCacheHitStats(assistants[0].usage, "claude-code")).toBeNull();

    // 2. Explicit 0 -> 0% with low-cache flag
    const explicitZeroStats = computeCacheHitStats(assistants[1].usage, "claude-code");
    expect(explicitZeroStats).not.toBeNull();
    expect(explicitZeroStats!.hitRate).toBe(0);
    expect(explicitZeroStats!.isLowCache).toBe(true);
    expect(explicitZeroStats!.reportedCalls).toBe(4);
    expect(explicitZeroStats!.isPartialCoverage).toBe(false);

    // 3. Mixed turn -> aggregates ONLY the 1 reported request (8000 / 10000 = 80%) and marks 1/3 partial coverage
    const mixedStats = computeCacheHitStats(assistants[2].usage, "claude-code");
    expect(mixedStats).not.toBeNull();
    expect(mixedStats!.hitRate).toBeCloseTo(0.8, 3);
    expect(mixedStats!.reportedCalls).toBe(1);
    expect(mixedStats!.totalCalls).toBe(3);
    expect(mixedStats!.isPartialCoverage).toBe(true);
    expect(mixedStats!.isLowCache).toBe(false);

    // Thread-level summary across a missing-cache turn + a 90%-cache turn annotates partial cache coverage
    const mixedThreadTurns: Turn[] = [
      assistants[0],
      {
        id: "t_cached",
        role: "assistant",
        agentId: "claude-code",
        content: "cached",
        status: "completed",
        usage: {
          scope: "request",
          contextTokens: 20_100,
          inputTokens: 2_000,
          cacheReadTokens: 18_000,
          outputTokens: 100,
          totalTokens: 20_100,
          cumulativeInputTokens: 2_000,
          cumulativeCacheReadTokens: 18_000,
          cumulativeOutputTokens: 100,
          cumulativeTotalTokens: 20_100,
          apiCalls: 1,
          cacheReportedCalls: 1,
          cacheReportedPromptTokens: 20_000,
          cacheReportedReadTokens: 18_000,
        },
        startedAt: new Date().toISOString(),
      },
    ];
    const threadSummary = computeThreadUsageSummary(mixedThreadTurns);
    expect(threadSummary.overallCacheHitRate).toBeCloseTo(0.9, 3);
    expect(threadSummary.cacheReportedTurns).toBe(1);
    expect(threadSummary.totalAssistantTurns).toBe(2);
    expect(threadSummary.hasPartialCacheCoverage).toBe(true);
  });

  it("recovers cleanly on real context overflow without re-running file edits, and counts summary/retry usage in consumption without polluting contextTokens", async () => {
    const repo = createTempGitRepo();
    const storeDir = makeTempDir("orch-overflow-safe-");
    const store = new LocalStore(path.join(storeDir, "state.json"));
    const gitService = new GitService(makeTempDir("orch-overflow-wt-"));
    const orchestrator = new AgentOrchestrator(store, gitService);

    const ws = store.addWorkspace(repo);

    const claudeDet: AgentDetection = {
      id: "claude-code",
      status: "ready",
      binaryPath: "/claude",
      runnerCommand: "/claude",
      version: "2.1.0",
      detail: "ok",
      checkedAt: "",
      models: [
        {
          id: "opus",
          name: "Claude Opus",
          agentId: "claude-code",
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
    internals.detections["claude-code"] = claudeDet;

    // Part A: Context overflow AFTER modifying `src/app.ts` -> MUST NOT auto-rerun whole turn!
    const editThread = store.createThread(ws.id, "claude-code");
    store.setProviderSessionId(editThread.id, "claude-code", "sess_heavy_edit", "claude-code::opus");

    let editTurnCalls = 0;
    let resumeAfterPausePrompt = "";
    internals.adapters["claude-code"] = {
      id: "claude-code",
      detect: async () => claudeDet,
      buildSpawnSpec: async () => ({ command: "claude", args: [], env: {}, preview: "claude" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        editTurnCalls += 1;
        if (editTurnCalls === 1) {
          fs.writeFileSync(path.join(input.cwd, "src", "app.ts"), "export const version = 2;\n", "utf8");
          input.emit({
            type: "tool_call",
            toolCall: { id: "tc_edit", name: "edit_file", summary: "src/app.ts", status: "done" },
          });
          input.emit({
            type: "usage",
            usage: { scope: "request", contextTokens: 199_000, inputTokens: 198_500, outputTokens: 500, totalTokens: 199_000 },
          });
          input.emit({ type: "error", message: "prompt is too long: context_length_exceeded" });
          return { exitCode: 1, aborted: false, commandPreview: "claude" };
        }
        // User later sends "继续" -> runs cleanly on fresh session seeded with compacted summary
        resumeAfterPausePrompt = input.prompt;
        expect(input.sessionId).toBeUndefined();
        input.emit({ type: "session", sessionId: "sess_fresh_after_edit_pause" });
        input.emit({
          type: "usage",
          usage: { scope: "request", contextTokens: 6_200, inputTokens: 6_000, outputTokens: 200, totalTokens: 6_200 },
        });
        input.emit({ type: "text_replace", text: "已在干净窗口接续完成。" });
        return { exitCode: 0, aborted: false, commandPreview: "claude" };
      },
    };

    const pEditOverflow = waitForFinish(orchestrator, editThread.id);
    await orchestrator.sendMessage({
      threadId: editThread.id,
      prompt: "升级版本号",
      agentId: "claude-code",
      model: "opus",
    });
    await pEditOverflow;

    // Must NOT have auto-re-run after modifying src/app.ts!
    expect(editTurnCalls).toBe(1);
    expect(fs.readFileSync(path.join(repo, "src", "app.ts"), "utf8")).toBe("export const version = 2;\n");

    const afterPause = store.getThread(editThread.id)!;
    const pausedTurn = afterPause.turns.find((t) => t.role === "assistant")!;
    expect(pausedTurn.status).toBe("aborted");
    expect(pausedTurn.guardTriggered).toBe(true);
    expect(pausedTurn.error).toContain("未自动重跑");
    expect(pausedTurn.checkpoint?.changedFiles).toBe(1);
    expect(afterPause.memberSessionIds?.["claude-code::opus"]).toBeUndefined();
    expect(afterPause.memberPendingCompaction?.["claude-code::opus"]).toBe(true);

    // User replies "继续" -> resumes cleanly in a fresh window with compacted context
    const pResume = waitForFinish(orchestrator, editThread.id);
    await orchestrator.sendMessage({
      threadId: editThread.id,
      prompt: "继续",
      agentId: "claude-code",
      model: "opus",
    });
    await pResume;

    expect(editTurnCalls).toBe(2);
    expect(resumeAfterPausePrompt).toContain("<compacted_context>");

    // Part B: Proactive compaction summarizer usage + read-only overflow retry usage are counted
    // in cumulative consumption (`auxiliaryTotalTokens`) WITHOUT polluting active `contextTokens`!
    const compactThread = store.createThread(ws.id, "claude-code");
    store.setProviderSessionId(compactThread.id, "claude-code", "sess_near_limit", "claude-code::opus");
    store.recordMemberActivity(compactThread.id, "claude-code::opus", 180_000); // 90% of 200K -> triggers proactive compaction

    let compactCalls = 0;
    internals.adapters["claude-code"] = {
      id: "claude-code",
      detect: async () => claudeDet,
      buildSpawnSpec: async () => ({ command: "claude", args: [], env: {}, preview: "claude" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        compactCalls += 1;
        if (compactCalls === 1) {
          // Compaction summarizer request (warm cache)
          input.emit({
            type: "usage",
            usage: {
              scope: "request",
              contextTokens: 181_000,
              inputTokens: 500,
              cacheReadTokens: 180_000,
              outputTokens: 500,
              totalTokens: 181_000,
            },
          });
          input.emit({
            type: "text_replace",
            text: "### 1. 用户目标\n保留完整架构上下文、关键文件 src/app.ts 与下一步验证步骤，确保新窗口无缝续接当前任务进度。",
          });
          return { exitCode: 0, aborted: false, commandPreview: "claude" };
        }
        // Clean new-window turn after compaction
        expect(input.sessionId).toBeUndefined();
        input.emit({ type: "session", sessionId: "sess_compacted_new" });
        input.emit({
          type: "usage",
          usage: {
            scope: "request",
            contextTokens: 5_200,
            inputTokens: 5_000,
            outputTokens: 200,
            totalTokens: 5_200,
          },
        });
        input.emit({ type: "text_replace", text: "新窗口回复完成。" });
        return { exitCode: 0, aborted: false, commandPreview: "claude" };
      },
    };

    const pCompact = waitForFinish(orchestrator, compactThread.id);
    await orchestrator.sendMessage({
      threadId: compactThread.id,
      prompt: "下一步计划",
      agentId: "claude-code",
      model: "opus",
    });
    await pCompact;

    expect(compactCalls).toBe(2);
    const compactedTurn = store.getThread(compactThread.id)!.turns.find((t) => t.role === "assistant")!;
    // Active context occupancy MUST reflect ONLY the clean new window (5,200), NOT 181,000!
    expect(computeContextWindowTokens(compactedTurn.usage, "claude-code", 200_000)).toBe(5_200);
    // Summarizer's 181,000 tokens MUST be accounted for in total consumption via auxiliaryTotalTokens!
    expect(compactedTurn.usage?.auxiliaryTotalTokens).toBe(181_000);
    expect(computeTurnTotalTokens(compactedTurn.usage, "claude-code")).toBe(186_200);
    const compactSummary = computeThreadUsageSummary(store.getThread(compactThread.id)!.turns);
    expect(compactSummary.totalCumulativeTokens).toBe(186_200);
  });
});
