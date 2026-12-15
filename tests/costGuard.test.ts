import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildModelCompactionPrompt } from "../electron/agents/groupProtocol";
import { AgentStdoutParser } from "../electron/agents/ndjson";
import { AgentOrchestrator, resolveEffectiveProjectRules } from "../electron/agents/registry";
import type {
  AgentAdapter,
  AgentRunInput,
  AgentRunResult,
  NormalizedAgentEvent,
} from "../electron/agents/types";
import { GitService } from "../electron/git/GitService";
import { LocalStore } from "../electron/store/LocalStore";
import type { AgentDetection, AgentId, Turn } from "../shared/types";
import {
  computeCacheHitStats,
  computeContextWindowTokens,
  computeEffectiveBillableTokens,
  computeStepTotalTokens,
  computeThreadUsageSummary,
} from "../shared/usage";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Cost Guard usage telemetry & context compaction", () => {
  it("computes accurate cache hit rates across uncached-input (dsh/claude) and inclusive-input (zcode/devin) providers", () => {
    // DeepSeek Harness: inputTokens is uncached-only, cacheReadTokens is cached prompt tokens
    const dshUsage = {
      inputTokens: 160,
      outputTokens: 616,
      cacheReadTokens: 73_600,
      totalTokens: 74_376,
      cumulativeInputTokens: 4_500,
      cumulativeOutputTokens: 12_000,
      cumulativeCacheReadTokens: 1_550_000,
      cumulativeTotalTokens: 1_566_500,
      apiCalls: 27,
    };
    const dshCache = computeCacheHitStats(dshUsage, "deepseek-harness");
    expect(dshCache).not.toBeNull();
    expect(dshCache!.hitRate).toBeGreaterThan(0.99);
    expect(dshCache!.isLowCache).toBe(false);
    expect(computeContextWindowTokens(dshUsage, "deepseek-harness")).toBe(74_376);
    // 1.55M cache read * 0.1 + 4.5K uncached + 12K output * 3 = 195.5K effective billable
    expect(computeEffectiveBillableTokens(dshUsage, "deepseek-harness")).toBe(195_500);

    // Real 44-step Devin backend verification turn (2.23M raw, 85.5% cache) -> ~573K effective billable
    const devinHealthyTurn = {
      inputTokens: 71_917,
      outputTokens: 2_598,
      totalTokens: 74_515,
      cacheReadTokens: 69_632,
      cumulativeInputTokens: 2_207_357,
      cumulativeOutputTokens: 21_431,
      cumulativeCacheReadTokens: 1_886_976,
      cumulativeTotalTokens: 2_228_788,
      apiCalls: 44,
    };
    expect(computeEffectiveBillableTokens(devinHealthyTurn, "devin")).toBeLessThan(600_000);

    // ZCode / OpenAI / Devin: inputTokens already includes cacheReadTokens
    const zcodeUsage = {
      inputTokens: 5_653_196,
      outputTokens: 20_794,
      cacheReadTokens: 5_594_752,
      totalTokens: 5_673_990,
      apiCalls: 1,
    };
    const zcodeCache = computeCacheHitStats(zcodeUsage, "zcode");
    expect(zcodeCache).not.toBeNull();
    expect(zcodeCache!.totalPromptTokens).toBe(5_653_196);
    expect(zcodeCache!.hitRate).toBeCloseTo(0.9896, 3);
    // ZCode & Codex emit turn-cumulative totals only: active context window occupancy is unknown (`null`)
    // rather than fabricating a guess that could prematurely compact a healthy session.
    expect(computeContextWindowTokens(zcodeUsage, "zcode", 200_000)).toBeNull();

    // Real Codex turn (682K cumulative across internal rounds on a 272K window model) -> unknown active context
    const codexCumulativeTurn = {
      scope: "turn-cumulative" as const,
      cumulativeInputTokens: 678_485,
      cumulativeOutputTokens: 3_544,
      cumulativeTotalTokens: 682_029,
      cumulativeCacheReadTokens: 549_248,
    };
    expect(computeContextWindowTokens(codexCumulativeTurn, "codex", 272_000)).toBeNull();

    // Legacy Codex turn without explicit contextTokens also stays unknown (`null`)
    expect(
      computeContextWindowTokens(
        { inputTokens: 20_004, outputTokens: 629, totalTokens: 20_633, cacheReadTokens: 7_808 },
        "codex",
        272_000,
      ),
    ).toBeNull();
    // Explicit trusted `contextTokens` IS honored when reported
    expect(
      computeContextWindowTokens(
        { scope: "turn-cumulative", contextTokens: 20_633, cumulativeTotalTokens: 45_000 },
        "codex",
        272_000,
      ),
    ).toBe(20_633);
    expect(computeStepTotalTokens({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 800 }, "zcode")).toBe(
      1200,
    );
    expect(
      computeStepTotalTokens({ inputTokens: 200, outputTokens: 100, cacheReadTokens: 800 }, "deepseek-harness"),
    ).toBe(1100);

    // Low cache hit rate alert on a multi-step turn with < 50% cache hit
    const coldTurn = computeCacheHitStats(
      {
        inputTokens: 20_000,
        outputTokens: 500,
        cacheReadTokens: 2_000,
        cumulativeInputTokens: 80_000,
        cumulativeOutputTokens: 2_000,
        cumulativeCacheReadTokens: 10_000,
        cumulativeTotalTokens: 92_000,
        apiCalls: 4,
      },
      "devin",
    );
    expect(coldTurn?.isLowCache).toBe(true);
    expect(coldTurn?.hitRate).toBeCloseTo(0.125, 3);

    // When a backend omits cached-token telemetry altogether (e.g. Devin SWE-2.1),
    // computeCacheHitStats returns null instead of fabricating a misleading 0% / low-cache alert
    expect(
      computeCacheHitStats(
        {
          inputTokens: 13_012,
          outputTokens: 14,
          totalTokens: 13_026,
          cumulativeInputTokens: 25_923,
          cumulativeOutputTokens: 62,
          cumulativeTotalTokens: 25_985,
          apiCalls: 3,
        },
        "devin",
      ),
    ).toBeNull();

    // Thread-level aggregation
    const turns: Turn[] = [
      {
        id: "t1",
        role: "assistant",
        agentId: "deepseek-harness",
        content: "done",
        status: "completed",
        usage: dshUsage,
        startedAt: new Date().toISOString(),
      },
      {
        id: "t2",
        role: "assistant",
        agentId: "zcode",
        content: "reviewed",
        status: "completed",
        usage: zcodeUsage,
        startedAt: new Date().toISOString(),
      },
    ];
    const summary = computeThreadUsageSummary(turns);
    expect(summary.totalCumulativeTokens).toBe(1_566_500 + 5_673_990);
    expect(summary.totalApiCalls).toBe(28);
    expect(summary.overallCacheHitRate).toBeGreaterThan(0.98);
    expect(summary.totalEffectiveBillableTokens).toBeLessThan(1_000_000);
    expect(summary.cacheSavingsPercent).toBeGreaterThanOrEqual(85);
  });

  it("avoids duplicating native AGENTS.md / CLAUDE.md files into <project_rules>", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-rules-"));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Team Rules\nAlways test.", "utf8");

    // Codex & DeepSeek natively load AGENTS.md -> skip duplicate injection
    expect(resolveEffectiveProjectRules(dir, undefined, "codex")).toBe("");
    expect(resolveEffectiveProjectRules(dir, undefined, "deepseek-harness")).toBe("");
    // Claude Code doesn't natively read AGENTS.md -> still receives it
    expect(resolveEffectiveProjectRules(dir, undefined, "claude-code")).toContain("Team Rules");
    // Explicit custom Orchestrator rules not matching AGENTS.md are injected for all agents
    expect(resolveEffectiveProjectRules(dir, "Custom UI spec", "codex")).toBe("Custom UI spec");
    // Synced identical copy of AGENTS.md in workspaceRules is deduplicated for native agents
    expect(resolveEffectiveProjectRules(dir, "# Team Rules\nAlways test.", "codex")).toBe("");
  });

  it("emits authoritative cumulative usage on Claude Code result events without losing num_turns", () => {
    const events: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("claude-code", (batch) => events.push(...batch));
    parser.push(
      `${JSON.stringify({
        type: "result",
        subtype: "success",
        num_turns: 4,
        result: "All checks passed.",
        usage: {
          input_tokens: 1200,
          output_tokens: 800,
          cache_read_input_tokens: 45_000,
          cache_creation_input_tokens: 3_000,
        },
      })}\n`,
    );
    parser.flush();

    const usageEv = events.find((e) => e.type === "usage");
    expect(usageEv?.type).toBe("usage");
    if (usageEv?.type === "usage") {
      expect(usageEv.usage.apiCalls).toBe(4);
      expect(usageEv.usage.cumulativeTotalTokens).toBe(50_000);
      expect(usageEv.usage.cumulativeCacheReadTokens).toBe(45_000);
      expect(usageEv.usage.cumulativeCacheWriteTokens).toBe(3_000);
    }
  });

  it("persists Cost Guard preferences, member activity, and manual session compaction state", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-costguard-"));
    tempDirs.push(dir);
    const storePath = path.join(dir, "state.json");

    const store = new LocalStore(storePath);
    const initialPrefs = store.getData().preferences;
    expect(initialPrefs.costGuardEnabled).toBe(true);
    expect(initialPrefs.costGuardVersion).toBe(4);
    expect(initialPrefs.maxStepsPerTurn).toBe(100);
    expect(initialPrefs.maxCumulativeTokensPerTurn).toBe(3_000_000);
    expect(initialPrefs.maxTurnDurationMinutes).toBe(20);
    expect(initialPrefs.autoCompactWindowPercent).toBe(85);
    expect(initialPrefs.autoCompactThresholdTokens).toBe(0);
    expect(initialPrefs.staleCacheMinutes).toBe(0);

    // Verify automatic v1/v2 -> v4 migration of overly aggressive defaults
    const legacyPath = path.join(dir, "legacy-v1.json");
    fs.writeFileSync(
      legacyPath,
      JSON.stringify({
        version: 1,
        workspaces: [],
        threads: [],
        preferences: {
          desktopNotifications: true,
          costGuardEnabled: true,
          maxStepsPerTurn: 35,
          maxCumulativeTokensPerTurn: 1_500_000,
          maxTurnDurationMinutes: 8,
          autoCompactThresholdTokens: 100_000,
          staleCacheMinutes: 8,
        },
      }),
      "utf8",
    );
    const migrated = new LocalStore(legacyPath).getData().preferences;
    expect(migrated.costGuardVersion).toBe(4);
    expect(migrated.maxStepsPerTurn).toBe(100);
    expect(migrated.maxCumulativeTokensPerTurn).toBe(3_000_000);
    expect(migrated.maxTurnDurationMinutes).toBe(20);
    expect(migrated.autoCompactWindowPercent).toBe(85);
    expect(migrated.autoCompactThresholdTokens).toBe(0);
    expect(migrated.staleCacheMinutes).toBe(0);

    const compactionPrompt = buildModelCompactionPrompt("重点保留支付回调签名校验逻辑");
    expect(compactionPrompt).toContain("不要调用任何工具");
    expect(compactionPrompt).toContain("重点保留支付回调签名校验逻辑");

    store.updatePreferences({ maxStepsPerTurn: 20, autoCompactWindowPercent: 92 });
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "deepseek-harness");
    const key = "deepseek-harness::workbuddy::deepseek-v4.1-flash";

    store.setProviderSessionId(thread.id, "deepseek-harness", "sess_heavy", key);
    store.recordMemberActivity(thread.id, key, 145_000);

    let loaded = store.getThread(thread.id)!;
    expect(loaded.memberSessionIds?.[key]).toBe("sess_heavy");
    expect(loaded.memberContextTokens?.[key]).toBe(145_000);
    expect(loaded.memberLastActiveAt?.[key]).toBeTruthy();

    // Compact session clears native session ID and stores precomputed model summary
    store.compactThreadSession(
      thread.id,
      "deepseek-harness",
      key,
      "### 1. 用户目标\n已完成支付回调签名校验重构。",
    );
    loaded = store.getThread(thread.id)!;
    expect(loaded.memberSessionIds?.[key]).toBeUndefined();
    expect(loaded.memberContextTokens?.[key]).toBeUndefined();
    expect(loaded.memberPendingCompaction?.[key]).toBe(true);
    expect(loaded.memberCompactedSummaries?.[key]).toContain("支付回调签名校验重构");

    // Reload from disk to confirm full persistence
    const reloaded = new LocalStore(storePath);
    expect(reloaded.getData().preferences.maxStepsPerTurn).toBe(20);
    expect(reloaded.getData().preferences.autoCompactWindowPercent).toBe(92);
    expect(reloaded.getThread(thread.id)?.memberPendingCompaction?.[key]).toBe(true);
    expect(reloaded.getThread(thread.id)?.memberCompactedSummaries?.[key]).toContain(
      "支付回调签名校验重构",
    );
  });

  it("triggers identical-call doom loop on Claude tool_use + tool_result pairs and preserves context footprint across summary-only result frames", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-doomloop-"));
    tempDirs.push(dir);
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
          supportedEfforts: ["low", "medium", "high"],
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

    // 1. Six identical Claude tool_use (running) + tool_result (done, name: "tool_result", no input) calls must trip doom loop
    internals.adapters["claude-code"] = {
      id: "claude-code",
      detect: async () => claudeDet,
      buildSpawnSpec: async () => ({ command: "claude", args: [], env: {}, preview: "claude" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        for (let i = 1; i <= 7; i += 1) {
          if (input.signal.aborted) {
            return { exitCode: null, aborted: true, commandPreview: "claude" };
          }
          input.emit({
            type: "tool_call",
            toolCall: {
              id: `tu_${i}`,
              name: "Bash",
              summary: "npm test",
              input: '{"command":"npm test"}',
              status: "running",
            },
          });
          input.emit({
            type: "tool_call",
            toolCall: {
              id: `tu_${i}`,
              name: "tool_result",
              output: "failed",
              status: "done",
            },
          });
        }
        return { exitCode: 0, aborted: input.signal.aborted, commandPreview: "claude" };
      },
    };

    const waitFinish = () =>
      new Promise<void>((resolve) => {
        const unsub = orchestrator.subscribe((ev) => {
          if (ev.type === "turn-finished" && ev.threadId === thread.id) {
            unsub();
            resolve();
          }
        });
      });

    const p1 = waitFinish();
    await orchestrator.sendMessage({ threadId: thread.id, prompt: "run tests", agentId: "claude-code", model: "opus" });
    await p1;

    const afterDoom = store.getThread(thread.id)!;
    const doomTurn = afterDoom.turns[afterDoom.turns.length - 1]!;
    expect(doomTurn.status).toBe("aborted");
    expect(doomTurn.guardTriggered).toBe(true);
    expect(doomTurn.error).toContain("重复调用相同工具操作");

    // 2. Multi-step usage followed by summary-only `result` with missing `num_turns` (apiCalls: 1) preserves last-step totalTokens & apiCalls
    internals.adapters["claude-code"] = {
      id: "claude-code",
      detect: async () => claudeDet,
      buildSpawnSpec: async () => ({ command: "claude", args: [], env: {}, preview: "claude" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        input.emit({ type: "usage", usage: { inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 20_000 } });
        input.emit({ type: "usage", usage: { inputTokens: 1_200, outputTokens: 300, cacheReadTokens: 25_000 } });
        input.emit({
          type: "usage",
          usage: {
            inputTokens: 2_200,
            outputTokens: 500,
            cacheReadTokens: 45_000,
            totalTokens: 47_700,
            cumulativeInputTokens: 2_200,
            cumulativeOutputTokens: 500,
            cumulativeCacheReadTokens: 45_000,
            cumulativeTotalTokens: 47_700,
            apiCalls: 1,
          },
        });
        input.emit({ type: "text_replace", text: "Done." });
        return { exitCode: 0, aborted: false, commandPreview: "claude" };
      },
    };

    const p2 = waitFinish();
    await orchestrator.sendMessage({ threadId: thread.id, prompt: "summarize", agentId: "claude-code", model: "opus" });
    await p2;

    const afterSummary = store.getThread(thread.id)!;
    const summaryTurn = afterSummary.turns[afterSummary.turns.length - 1]!;
    expect(summaryTurn.status).toBe("completed");
    expect(summaryTurn.usage?.totalTokens).toBe(26_500);
    expect(summaryTurn.usage?.cumulativeTotalTokens).toBe(47_700);
    expect(summaryTurn.usage?.apiCalls).toBe(2);
  });

  it("resets toolCalls/usage on context-overflow retry and isolates failing adapters in detectAll()", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-overflow-"));
    const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-overflow-store-"));
    const wtDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-overflow-wt-"));
    tempDirs.push(dir, storeDir, wtDir);
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@orchestrator.local"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Orchestrator Test"], { cwd: dir, stdio: "ignore" });
    fs.writeFileSync(path.join(dir, "README.md"), "# demo\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });

    const store = new LocalStore(path.join(storeDir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "codex");
    store.setProviderSessionId(thread.id, "codex", "stale_big_session", "codex::gpt-6.1-sol");

    const orchestrator = new AgentOrchestrator(store, new GitService(wtDir));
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
          contextWindow: 272_000,
        },
      ],
    };

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections.codex = codexDet;

    let attempts = 0;
    internals.adapters.codex = {
      id: "codex",
      detect: async () => codexDet,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        attempts += 1;
        if (attempts === 1) {
          input.emit({
            type: "tool_call",
            toolCall: {
              id: "old_tc",
              name: "read_file",
              summary: "README.md",
              status: "done",
              origin: "builtin",
              readOnlyVerified: true,
            },
          });
          input.emit({ type: "usage", usage: { inputTokens: 280_000, outputTokens: 10, totalTokens: 280_010 } });
          input.emit({ type: "error", message: "context_length_exceeded" });
          return { exitCode: 1, aborted: false, commandPreview: "codex" };
        }
        input.emit({ type: "session", sessionId: "fresh_sess" });
        input.emit({ type: "usage", usage: { inputTokens: 4_000, outputTokens: 100, totalTokens: 4_100 } });
        input.emit({ type: "text_replace", text: "Recovered cleanly." });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const finished = new Promise<void>((resolve) => {
      const unsub = orchestrator.subscribe((ev) => {
        if (ev.type === "turn-finished" && ev.threadId === thread.id) {
          unsub();
          resolve();
        }
      });
    });

    await orchestrator.sendMessage({ threadId: thread.id, prompt: "continue", agentId: "codex", model: "gpt-6.1-sol" });
    await finished;

    expect(attempts).toBe(2);
    const updated = store.getThread(thread.id)!;
    const lastTurn = updated.turns[updated.turns.length - 1]!;
    expect(lastTurn.status).toBe("completed");
    expect(lastTurn.content).toBe("Recovered cleanly.");
    expect(lastTurn.toolCalls).toEqual([]);
    expect(lastTurn.usage?.cumulativeTotalTokens).toBe(4_100);
    expect(lastTurn.usage?.auxiliaryTotalTokens).toBe(280_010);
    expect(computeContextWindowTokens(lastTurn.usage, "codex", 272_000)).toBe(4_100);
    expect(lastTurn.providerSessionId).toBe("fresh_sess");

    // Isolates a throwing adapter during detectAll() so other adapters still report cleanly
    internals.adapters.zcode = {
      ...internals.adapters.zcode,
      detect: async () => {
        throw new Error("simulated fs failure");
      },
    };
    for (const id of Object.keys(internals.adapters) as AgentId[]) {
      if (id !== "zcode" && id !== "codex") {
        internals.adapters[id] = {
          ...internals.adapters[id],
          detect: async () => ({
            id,
            status: "missing",
            binaryPath: null,
            runnerCommand: null,
            version: null,
            detail: "missing",
            checkedAt: "",
            models: [],
          }),
        };
      }
    }
    const allDet = await orchestrator.detectAll();
    expect(allDet.codex.status).toBe("ready");
    expect(allDet.zcode.status).toBe("error");
    expect(allDet.zcode.detail).toContain("simulated fs failure");
  });
});
