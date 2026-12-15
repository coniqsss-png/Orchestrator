import { describe, expect, it } from "vitest";
import {
  DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT,
  DOOM_LOOP_REPEATED_CALL_LIMIT,
  evaluateOverflowAutoRetryEligibility,
  formatTokensCompact,
  isContextOverflowError,
  isStrictlyReadOnlyToolCall,
  resolveAutoCompactCeiling,
  TurnCostGuard,
} from "../electron/agents/costGuard";
import { computeSessionSnapshotDelta, mergeIncomingUsage } from "../electron/agents/usageMerge";
import { createDefaultPreferences } from "../shared/types";

describe("usageMerge pure helpers (B39)", () => {
  it("computes session-cumulative deltas for fresh, monotonic resumed, non-monotonic, and missing-baseline sessions", () => {
    // 1. Fresh session (wasResumedSession: false) -> full snapshot is turn consumption
    const fresh = computeSessionSnapshotDelta(
      { inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 300, totalTokens: 1_500 },
      undefined,
      "sess_1",
      false,
      "antigravity",
    );
    expect(fresh).toMatchObject({
      scope: "turn-cumulative",
      cumulativeInputTokens: 1_000,
      cumulativeOutputTokens: 200,
      cumulativeCacheReadTokens: 300,
      cumulativeTotalTokens: 1_500,
    });

    // 2. Monotonic resumed session with matching baseline -> exact delta
    const resumed = computeSessionSnapshotDelta(
      { inputTokens: 2_400, outputTokens: 500, cacheReadTokens: 900, totalTokens: 3_800 },
      {
        sessionId: "sess_1",
        inputTokens: 1_000,
        outputTokens: 200,
        cacheReadTokens: 300,
        totalTokens: 1_500,
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      "sess_1",
      true,
      "antigravity",
    );
    expect(resumed).toMatchObject({
      scope: "turn-cumulative",
      cumulativeInputTokens: 1_400,
      cumulativeOutputTokens: 300,
      cumulativeCacheReadTokens: 600,
      cumulativeTotalTokens: 2_300,
    });

    // 3. Non-monotonic drop on resumed session -> fail-closed turnUsageUnknown
    const nonMonotonic = computeSessionSnapshotDelta(
      { inputTokens: 800, outputTokens: 100, totalTokens: 900 },
      {
        sessionId: "sess_1",
        inputTokens: 1_000,
        outputTokens: 200,
        totalTokens: 1_200,
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      "sess_1",
      true,
      "antigravity",
    );
    expect(nonMonotonic.turnUsageUnknown).toBe(true);
    expect(nonMonotonic.scope).toBe("session-cumulative");

    // 4. Mismatched or missing baseline on resumed session -> turnUsageUnknown (never double-count)
    const mismatched = computeSessionSnapshotDelta(
      { inputTokens: 2_000, outputTokens: 400, totalTokens: 2_400 },
      {
        sessionId: "other_sess",
        inputTokens: 1_000,
        outputTokens: 200,
        totalTokens: 1_200,
        updatedAt: "2026-12-14T00:00:00.000Z",
      },
      "sess_1",
      true,
      "antigravity",
    );
    expect(mismatched.turnUsageUnknown).toBe(true);
  });

  it("merges per-request steps without zero-filling missing cache fields and adopts authoritative turn summaries", () => {
    // Step 1: request without cache fields -> cumulativeCacheReadTokens remains undefined
    const step1 = mergeIncomingUsage({
      prev: undefined,
      incoming: { scope: "request", inputTokens: 500, outputTokens: 100 },
      agentId: "claude-code",
      sawRequestScopeUsage: false,
      baselineSnapshot: undefined,
      currentSessionId: undefined,
      wasResumedSession: false,
    });
    expect(step1.sawRequestScopeUsage).toBe(true);
    expect(step1.next.apiCalls).toBe(1);
    expect(step1.next.cumulativeCacheReadTokens).toBeUndefined();
    expect(step1.next.cacheReportedCalls).toBe(0);

    // Step 2: request WITH cache read -> tracks partial coverage (1 of 2 calls)
    const step2 = mergeIncomingUsage({
      prev: step1.next,
      incoming: { scope: "request", inputTokens: 200, cacheReadTokens: 800, outputTokens: 150 },
      agentId: "claude-code",
      sawRequestScopeUsage: step1.sawRequestScopeUsage,
      baselineSnapshot: undefined,
      currentSessionId: undefined,
      wasResumedSession: false,
    });
    expect(step2.next.apiCalls).toBe(2);
    expect(step2.next.cacheReportedCalls).toBe(1);
    expect(step2.next.cumulativeCacheReadTokens).toBe(800);
    expect(step2.next.contextTokens).toBe(1_150);

    // Step 3: authoritative turn-cumulative summary preserves last-step contextTokens & partial cache coverage
    const summary = mergeIncomingUsage({
      prev: step2.next,
      incoming: {
        scope: "turn-cumulative",
        cumulativeInputTokens: 700,
        cumulativeOutputTokens: 250,
        cumulativeCacheReadTokens: 800,
        cumulativeTotalTokens: 1_750,
        apiCalls: 2,
      },
      agentId: "claude-code",
      sawRequestScopeUsage: step2.sawRequestScopeUsage,
      baselineSnapshot: undefined,
      currentSessionId: undefined,
      wasResumedSession: false,
    });
    expect(summary.next.contextTokens).toBe(1_150);
    expect(summary.next.cacheReportedCalls).toBe(1);
    expect(summary.next.cumulativeTotalTokens).toBe(1_750);

    // Step 4: trailing session-cumulative snapshot after request steps forwards sessionSnapshot without overwriting totals
    const trailingSnap = mergeIncomingUsage({
      prev: summary.next,
      incoming: {
        scope: "session-cumulative",
        sessionSnapshot: { inputTokens: 5_000, outputTokens: 1_000, totalTokens: 6_000 },
      },
      agentId: "claude-code",
      sawRequestScopeUsage: summary.sawRequestScopeUsage,
      baselineSnapshot: undefined,
      currentSessionId: "s1",
      wasResumedSession: true,
    });
    expect(trailingSnap.sessionSnapshot?.totalTokens).toBe(6_000);
    expect(trailingSnap.next.cumulativeTotalTokens).toBe(1_750);
  });
});

describe("costGuard pure helpers & TurnCostGuard (B39)", () => {
  it("evaluates helper predicates accurately (read-only allowlist, overflow regex, compact ceiling, token formatting)", () => {
    expect(formatTokensCompact(850)).toBe("850");
    expect(formatTokensCompact(12_400)).toBe("12K");
    expect(formatTokensCompact(1_550_000)).toBe("1.6M");

    expect(
      isStrictlyReadOnlyToolCall({
        id: "1",
        name: "read_file",
        status: "done",
        origin: "builtin",
        readOnlyVerified: true,
      }),
    ).toBe(true);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "2",
        name: "grep_search",
        status: "done",
        origin: "builtin",
        readOnlyVerified: true,
      }),
    ).toBe(true);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "2b",
        name: "search",
        status: "done",
        origin: "builtin",
        readOnlyVerified: true,
      }),
    ).toBe(true);
    // Missing origin / MCP / unknown / unverified flags ALWAYS fail closed even for read-only-looking names (A2)
    expect(isStrictlyReadOnlyToolCall({ id: "m1", name: "read_file", status: "done" })).toBe(false);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "m2",
        name: "search",
        status: "done",
        origin: "mcp",
        readOnlyVerified: false,
      }),
    ).toBe(false);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "m3",
        name: "search",
        status: "done",
        origin: "mcp",
        readOnlyVerified: true,
      }),
    ).toBe(false);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "m4",
        name: "search",
        status: "done",
        origin: "unknown",
        readOnlyVerified: false,
      }),
    ).toBe(false);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "3",
        name: "bash",
        status: "done",
        origin: "shell",
        readOnlyVerified: false,
      }),
    ).toBe(false);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "4",
        name: "edit_file",
        status: "done",
        origin: "builtin",
        readOnlyVerified: false,
      }),
    ).toBe(false);
    expect(
      isStrictlyReadOnlyToolCall({
        id: "5",
        name: "  ",
        status: "done",
        origin: "builtin",
        readOnlyVerified: true,
      }),
    ).toBe(false);

    // Centralized overflow auto-retry eligibility gate (A2)
    const baseOrigin = {
      worktreeRoot: "/repo",
      gitDir: "/repo/.git",
      branch: "main",
      headSha: "a".repeat(40),
      scopePrefix: "app/",
    };
    const baseInput = {
      isNativeResume: true,
      aborted: false,
      isOverflowError: true,
      beforeTree: "b".repeat(40),
      origin: baseOrigin,
      midTree: "b".repeat(40),
      midOrigin: { ...baseOrigin },
      toolCalls: [
        {
          id: "ro1",
          name: "web_search",
          status: "done" as const,
          origin: "builtin" as const,
          readOnlyVerified: true,
        },
      ],
    };
    expect(evaluateOverflowAutoRetryEligibility(baseInput)).toEqual({
      allowed: true,
      blockingTools: [],
    });
    expect(
      evaluateOverflowAutoRetryEligibility({ ...baseInput, isNativeResume: false }).reason,
    ).toBe("not-native-resume");
    expect(evaluateOverflowAutoRetryEligibility({ ...baseInput, aborted: true }).reason).toBe(
      "aborted",
    );
    expect(
      evaluateOverflowAutoRetryEligibility({
        ...baseInput,
        origin: { ...baseOrigin, scopePrefix: undefined },
      }).reason,
    ).toBe("snapshot-uncertain");
    expect(
      evaluateOverflowAutoRetryEligibility({
        ...baseInput,
        midOrigin: { ...baseOrigin, branch: "feature" },
      }).reason,
    ).toBe("origin-changed");
    expect(
      evaluateOverflowAutoRetryEligibility({ ...baseInput, midTree: "c".repeat(40) }).reason,
    ).toBe("files-modified");
    expect(
      evaluateOverflowAutoRetryEligibility({
        ...baseInput,
        toolCalls: [
          {
            id: "mcp1",
            name: "search",
            status: "done",
            origin: "mcp",
            readOnlyVerified: false,
          },
        ],
      }),
    ).toEqual({
      allowed: false,
      reason: "unsafe-tool-call",
      blockingTools: ["search"],
    });
    expect(
      evaluateOverflowAutoRetryEligibility({
        ...baseInput,
        toolCalls: [
          {
            id: "inc1",
            name: "web_search",
            status: "running",
            origin: "builtin",
            readOnlyVerified: true,
          },
        ],
      }),
    ).toEqual({
      allowed: false,
      reason: "incomplete-tool-call",
      blockingTools: ["web_search"],
    });
    expect(
      evaluateOverflowAutoRetryEligibility({
        ...baseInput,
        toolCalls: [],
        toolRecordComplete: false,
      }),
    ).toEqual({
      allowed: false,
      reason: "incomplete-tool-record",
      blockingTools: [],
    });

    expect(isContextOverflowError("context_length_exceeded")).toBe(true);
    expect(isContextOverflowError("错误：上下文长度超限")).toBe(true);
    expect(isContextOverflowError("ordinary syntax error")).toBe(false);
    expect(isContextOverflowError(undefined)).toBe(false);

    const prefs = createDefaultPreferences();
    expect(resolveAutoCompactCeiling({ ...prefs, autoCompactThresholdTokens: 120_000 }, 200_000)).toBe(
      120_000,
    );
    expect(resolveAutoCompactCeiling({ ...prefs, autoCompactThresholdTokens: 0, autoCompactWindowPercent: 80 }, 200_000)).toBe(
      160_000,
    );
    expect(resolveAutoCompactCeiling({ ...prefs, autoCompactThresholdTokens: 0, autoCompactWindowPercent: 0 }, 200_000)).toBe(
      0,
    );
  });

  it("triggers all TurnCostGuard doom-loop and budget/step branches and resets cleanly", () => {
    const prefs = {
      ...createDefaultPreferences(),
      costGuardEnabled: true,
      maxCumulativeTokensPerTurn: 100_000,
      maxStepsPerTurn: 10,
    };

    // 1. Consecutive tool errors trigger at limit (and a done call resets the streak)
    const errGuard = new TurnCostGuard();
    for (let i = 0; i < DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT - 1; i += 1) {
      errGuard.observeToolCall({ id: `e${i}`, name: "bash", input: `cmd ${i}`, status: "error" });
    }
    expect(errGuard.evaluate({ prefs, usage: undefined, agentId: "codex", isFreeModel: false })).toBeNull();
    errGuard.observeToolCall({ id: "ok", name: "bash", input: "cmd ok", status: "done" });
    for (let i = 0; i < DOOM_LOOP_CONSECUTIVE_ERROR_LIMIT; i += 1) {
      errGuard.observeToolCall({ id: `e2_${i}`, name: "bash", input: `cmd2 ${i}`, status: "error" });
    }
    expect(
      errGuard.evaluate({ prefs, usage: undefined, agentId: "codex", isFreeModel: false }),
    ).toContain("工具连续失败");

    // 2. Identical repeated tool calls trigger at limit
    const dupGuard = new TurnCostGuard();
    for (let i = 0; i < DOOM_LOOP_REPEATED_CALL_LIMIT; i += 1) {
      dupGuard.observeToolCall({ id: `d${i}`, name: "read_file", input: "src/app.ts", status: "done" });
    }
    expect(
      dupGuard.evaluate({ prefs, usage: undefined, agentId: "codex", isFreeModel: false }),
    ).toContain("重复调用相同工具");

    // 3. Repeated plain-text lines trigger when no tools were seen, and reset clears state
    const textGuard = new TurnCostGuard();
    const repeatedLine = "Still waiting for the same build target to converge...\n";
    for (let i = 0; i < DOOM_LOOP_REPEATED_CALL_LIMIT; i += 1) {
      textGuard.observeTextDelta(repeatedLine);
    }
    expect(
      textGuard.evaluate({ prefs, usage: undefined, agentId: "devin", isFreeModel: false }),
    ).toContain("重复状态");
    textGuard.reset();
    expect(textGuard.evaluate({ prefs, usage: undefined, agentId: "devin", isFreeModel: false })).toBeNull();

    // 4. Billable token ceiling triggers on paid model, exempts free model and turnUsageUnknown
    const tokenGuard = new TurnCostGuard();
    const heavyUsage = {
      scope: "turn-cumulative" as const,
      cumulativeInputTokens: 120_000,
      cumulativeOutputTokens: 10_000,
      cumulativeTotalTokens: 130_000,
    };
    expect(
      tokenGuard.evaluate({ prefs, usage: heavyUsage, agentId: "claude-code", isFreeModel: true }),
    ).toBeNull();
    expect(
      tokenGuard.evaluate({
        prefs,
        usage: { ...heavyUsage, turnUsageUnknown: true },
        agentId: "claude-code",
        isFreeModel: false,
      }),
    ).toBeNull();
    expect(
      tokenGuard.evaluate({ prefs, usage: heavyUsage, agentId: "claude-code", isFreeModel: false }),
    ).toContain("估算加权用量");

    // 5. Step cap prefers apiCalls over seenToolIds and respects costGuardEnabled=false
    const stepGuard = new TurnCostGuard();
    for (let i = 0; i < 12; i += 1) {
      stepGuard.observeToolCall({ id: `t${i}`, name: "read_file", input: `file-${i}.ts`, status: "done" });
    }
    // With apiCalls: 2 (below 10), does NOT trigger despite 12 parallel read_file tool calls
    expect(
      stepGuard.evaluate({
        prefs,
        usage: { scope: "request", apiCalls: 2 },
        agentId: "claude-code",
        isFreeModel: false,
      }),
    ).toBeNull();
    // Without apiCalls, falls back to seenToolIds (12 >= 10) -> triggers
    expect(
      stepGuard.evaluate({ prefs, usage: undefined, agentId: "codex", isFreeModel: false }),
    ).toContain("已执行 12 步");
    // Disabled guard returns null
    expect(
      stepGuard.evaluate({
        prefs: { ...prefs, costGuardEnabled: false },
        usage: heavyUsage,
        agentId: "codex",
        isFreeModel: false,
      }),
    ).toBeNull();
  });
});
