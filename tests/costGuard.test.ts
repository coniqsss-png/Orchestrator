import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStdoutParser } from "../electron/agents/ndjson";
import type { NormalizedAgentEvent } from "../electron/agents/types";
import { LocalStore } from "../electron/store/LocalStore";
import type { Turn } from "../shared/types";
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
    expect(initialPrefs.costGuardVersion).toBe(2);
    expect(initialPrefs.maxStepsPerTurn).toBe(100);
    expect(initialPrefs.maxCumulativeTokensPerTurn).toBe(3_000_000);
    expect(initialPrefs.maxTurnDurationMinutes).toBe(20);
    expect(initialPrefs.autoCompactThresholdTokens).toBe(100_000);
    expect(initialPrefs.staleCacheMinutes).toBe(8);

    // Verify automatic v1 -> v2 migration of overly aggressive defaults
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
    expect(migrated.costGuardVersion).toBe(2);
    expect(migrated.maxStepsPerTurn).toBe(100);
    expect(migrated.maxCumulativeTokensPerTurn).toBe(3_000_000);
    expect(migrated.maxTurnDurationMinutes).toBe(20);

    store.updatePreferences({ maxStepsPerTurn: 20, autoCompactThresholdTokens: 80_000 });
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "deepseek-harness");
    const key = "deepseek-harness::workbuddy::deepseek-v4.1-flash";

    store.setProviderSessionId(thread.id, "deepseek-harness", "sess_heavy", key);
    store.recordMemberActivity(thread.id, key, 145_000);

    let loaded = store.getThread(thread.id)!;
    expect(loaded.memberSessionIds?.[key]).toBe("sess_heavy");
    expect(loaded.memberContextTokens?.[key]).toBe(145_000);
    expect(loaded.memberLastActiveAt?.[key]).toBeTruthy();

    // Compact session clears native session ID and marks pending compaction digest
    store.compactThreadSession(thread.id, "deepseek-harness", key);
    loaded = store.getThread(thread.id)!;
    expect(loaded.memberSessionIds?.[key]).toBeUndefined();
    expect(loaded.memberContextTokens?.[key]).toBeUndefined();
    expect(loaded.memberPendingCompaction?.[key]).toBe(true);

    // Reload from disk to confirm full persistence
    const reloaded = new LocalStore(storePath);
    expect(reloaded.getData().preferences.maxStepsPerTurn).toBe(20);
    expect(reloaded.getData().preferences.autoCompactThresholdTokens).toBe(80_000);
    expect(reloaded.getThread(thread.id)?.memberPendingCompaction?.[key]).toBe(true);
  });
});
