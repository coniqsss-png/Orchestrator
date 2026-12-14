import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildMentionCatalog } from "../shared/catalog";
import {
  AGENT_ORDER,
  type AgentDetection,
  type AgentId,
  type PendingRelay,
} from "../shared/types";
import { PendingRelayCard } from "../src/components/PendingRelayCard";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../src/lib/asyncGuards";
import {
  canConfirmPendingRelay,
  createInitialPendingRelayFormState,
  getPendingRelayIdentityKey,
  reconcilePendingRelayFormState,
  resolvePendingRelayTargetView,
} from "../src/lib/pendingRelay";

vi.mock("../src/components/ModelLogo", () => ({ ModelLogoIcon: () => null }));

function makeDetections(
  readyAgents: Partial<
    Record<
      AgentId,
      {
        status?: AgentDetection["status"];
        models?: AgentDetection["models"];
      }
    >
  >,
): Record<AgentId, AgentDetection> {
  const result = {} as Record<AgentId, AgentDetection>;
  for (const id of AGENT_ORDER) {
    const override = readyAgents[id];
    result[id] = {
      id,
      status: override?.status ?? "missing",
      binaryPath: override?.status === "ready" ? `/usr/local/bin/${id}` : null,
      runnerCommand: override?.status === "ready" ? id : null,
      version: override?.status === "ready" ? "1.0.0" : null,
      detail: "",
      checkedAt: "2026-01-01T00:00:00Z",
      models: override?.models ?? [],
    };
  }
  return result;
}

function makePending(overrides?: Partial<PendingRelay>): PendingRelay {
  return {
    fromHandle: "DeepSeek/R1",
    fromPermissionMode: "plan",
    toParticipantKey: "codex::gpt-5",
    toHandle: "Codex/GPT-5",
    toAgentId: "codex",
    toModel: "gpt-5",
    toEffort: "medium",
    suggestedPermissionMode: "edit",
    supportedEfforts: ["low", "medium", "high"],
    note: "请基于规划实现代码改动",
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("PendingRelayCard state & target validation", () => {
  it("preserves user edits when currentPermissionMode changes externally and resets only on a new relay identity", () => {
    const pending = makePending({ suggestedPermissionMode: undefined });
    const initialKey = getPendingRelayIdentityKey(pending);
    const initial = createInitialPendingRelayFormState(pending, "default");
    expect(initial).toEqual({
      targetKey: "codex::gpt-5",
      effort: "medium",
      permissionMode: "default",
      extraNote: "",
    });

    const userEdited = {
      targetKey: "claude-code::claude-sonnet-4",
      effort: "high" as const,
      permissionMode: "edit" as const,
      extraNote: "顺便补充单元测试",
    };

    // Changing external currentPermissionMode must NOT wipe user edits
    const kept = reconcilePendingRelayFormState(initialKey, userEdited, pending, "plan");
    expect(kept.reset).toBe(false);
    expect(kept.state).toBe(userEdited);
    expect(kept.relayKey).toBe(initialKey);

    // A genuinely new pending relay (new createdAt / target / sender) resets cleanly
    const nextPending = makePending({
      createdAt: "2026-01-01T00:05:00Z",
      toParticipantKey: "claude-code::claude-opus-4",
      toHandle: "Claude/Opus-4",
      toAgentId: "claude-code",
      toModel: "claude-opus-4",
      toEffort: "low",
      suggestedPermissionMode: undefined,
    });
    const resetResult = reconcilePendingRelayFormState(
      kept.relayKey,
      kept.state,
      nextPending,
      "full-auto",
    );
    expect(resetResult.reset).toBe(true);
    expect(resetResult.state).toEqual({
      targetKey: "claude-code::claude-opus-4",
      effort: "low",
      permissionMode: "full-auto",
      extraNote: "",
    });
  });

  it("blocks confirmation and renders a disabled fallback option bound to targetKey when initial or overridden target becomes unready on rescan", () => {
    const pending = makePending();
    const detectionsAfterRescan = makeDetections({
      codex: {
        status: "ready",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            agentId: "codex",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
          },
        ],
      },
      "claude-code": {
        status: "disabled",
        models: [
          {
            id: "claude-sonnet-4",
            name: "Claude Sonnet 4",
            agentId: "claude-code",
            supportedEfforts: ["medium", "high"],
            defaultEffort: "medium",
          },
        ],
      },
    });
    const allCatalog = buildMentionCatalog(detectionsAfterRescan);
    const readyCatalog = allCatalog.filter((item) => item.ready);

    // Ready target can confirm with no fallback option
    const readyView = resolvePendingRelayTargetView(
      pending,
      "codex::gpt-5",
      allCatalog,
      readyCatalog,
    );
    expect(readyView.canConfirmTarget).toBe(true);
    expect(readyView.fallbackOption).toBeNull();
    expect(readyView.unavailableReason).toBeNull();
    expect(canConfirmPendingRelay(false, readyView)).toBe(true);
    expect(canConfirmPendingRelay(true, readyView)).toBe(false);

    // Manually overridden target that becomes disabled/unready on rescan must bind fallback option to targetKey (NOT pending.toParticipantKey)
    const overriddenUnreadyView = resolvePendingRelayTargetView(
      pending,
      "claude-code::claude-sonnet-4",
      allCatalog,
      readyCatalog,
      "Claude/Sonnet-4",
    );
    expect(overriddenUnreadyView.canConfirmTarget).toBe(false);
    expect(canConfirmPendingRelay(false, overriddenUnreadyView)).toBe(false);
    expect(overriddenUnreadyView.fallbackOption).toEqual({
      value: "claude-code::claude-sonnet-4",
      label: "@Claude/Sonnet-4（未就绪）",
      disabled: true,
    });
    expect(overriddenUnreadyView.headerTarget.agentId).toBe("claude-code");
    expect(overriddenUnreadyView.unavailableReason).toContain("切换为其他已就绪模型");

    // Overridden model completely removed from catalog still preserves lastKnownHandle on disabled fallback option
    const vanishedView = resolvePendingRelayTargetView(
      pending,
      "opencode::custom-removed-model",
      allCatalog,
      readyCatalog,
      "OpenCode/Custom",
    );
    expect(vanishedView.canConfirmTarget).toBe(false);
    expect(vanishedView.fallbackOption).toEqual({
      value: "opencode::custom-removed-model",
      label: "@OpenCode/Custom（未就绪）",
      disabled: true,
    });

    // When zero models are ready, shows setup guidance
    const emptyCatalogView = resolvePendingRelayTargetView(pending, pending.toParticipantKey, [], []);
    expect(emptyCatalogView.canConfirmTarget).toBe(false);
    expect(emptyCatalogView.unavailableReason).toContain("暂无已就绪的可用模型");
  });

  it("renders disabled confirm button, inline hint, and disabled fallback option when target is unready, and enables confirm when ready", () => {
    const pending = makePending();
    const unreadyDetections = makeDetections({
      "deepseek-harness": {
        status: "ready",
        models: [
          {
            id: "deepseek-r1",
            name: "DeepSeek R1",
            agentId: "deepseek-harness",
            supportedEfforts: ["high"],
            defaultEffort: "high",
          },
        ],
      },
    });

    const unreadyHtml = renderToStaticMarkup(
      createElement(PendingRelayCard, {
        threadId: "thread-1",
        pending,
        currentPermissionMode: "default",
        detections: unreadyDetections,
        onConfirm: async () => {},
        onCancel: async () => {},
      }),
    );
    expect(unreadyHtml).toContain('role="status"');
    expect(unreadyHtml).toContain("未就绪");
    expect(unreadyHtml).toMatch(/<option value="codex::gpt-5" disabled=""[^>]*>@Codex\/GPT-5（未就绪）<\/option>/);
    expect(unreadyHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*确认放行[\s\S]*<\/button>/);

    const readyDetections = makeDetections({
      codex: {
        status: "ready",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            agentId: "codex",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
          },
        ],
      },
    });

    const readyHtml = renderToStaticMarkup(
      createElement(PendingRelayCard, {
        threadId: "thread-1",
        pending,
        currentPermissionMode: "default",
        detections: readyDetections,
        onConfirm: async () => {},
        onCancel: async () => {},
      }),
    );
    expect(readyHtml).not.toContain('role="status"');
    expect(readyHtml).not.toContain("（未就绪）");
    expect(readyHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*确认放行[\s\S]*<\/button>/);
  });

  it("scopes relay identity by threadId and disables all controls when disabled (running/compacting) (F32)", () => {
    const pending = makePending();
    const keyThreadA = getPendingRelayIdentityKey(pending, "thread-a");
    const keyThreadB = getPendingRelayIdentityKey(pending, "thread-b");
    expect(keyThreadA).not.toBe(keyThreadB);

    const editedOnA = {
      targetKey: "claude-code::claude-sonnet-4",
      effort: "high" as const,
      permissionMode: "edit" as const,
      extraNote: "仅适用于会话 A",
    };
    const switchedToB = reconcilePendingRelayFormState(
      keyThreadA,
      editedOnA,
      pending,
      "default",
      "thread-b",
    );
    expect(switchedToB.reset).toBe(true);
    expect(switchedToB.state.extraNote).toBe("");
    expect(switchedToB.state.targetKey).toBe(pending.toParticipantKey);

    expect(canConfirmPendingRelay(false, { canConfirmTarget: true }, false)).toBe(true);
    expect(canConfirmPendingRelay(false, { canConfirmTarget: true }, true)).toBe(false);

    const readyDetections = makeDetections({
      codex: {
        status: "ready",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            agentId: "codex",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
          },
        ],
      },
    });

    const disabledHtml = renderToStaticMarkup(
      createElement(PendingRelayCard, {
        threadId: "thread-a",
        pending,
        currentPermissionMode: "default",
        detections: readyDetections,
        disabled: true,
        onConfirm: async () => {},
        onCancel: async () => {},
      }),
    );
    expect(disabledHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*取消交接[\s\S]*<\/button>/);
    expect(disabledHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*确认放行[\s\S]*<\/button>/);
    expect(disabledHtml).toMatch(/<input[^>]*disabled=""[^>]*>/);
  });

  it("blocks duplicate confirm/cancel submits synchronously and invalidates cleanly on relay identity change (F27)", () => {
    const submittingRef = { current: false };
    const submitSeqRef = { current: 0 };

    const seq1 = beginSingleFlightSeq(submittingRef, submitSeqRef);
    expect(seq1).toBe(1);
    // Rapid double-Enter or double-click is blocked synchronously
    expect(beginSingleFlightSeq(submittingRef, submitSeqRef)).toBeNull();

    // New pending relay arrives -> invalidates seq1 and allows confirming the new relay
    invalidateSingleFlightSeq(submittingRef, submitSeqRef);
    expect(submittingRef.current).toBe(false);
    const seq2 = beginSingleFlightSeq(submittingRef, submitSeqRef);
    expect(seq2).toBe(3);
    expect(finishSingleFlightSeq(submittingRef, submitSeqRef, seq1!)).toBe(false);
    expect(finishSingleFlightSeq(submittingRef, submitSeqRef, seq2!)).toBe(true);
    expect(submittingRef.current).toBe(false);
  });
});
