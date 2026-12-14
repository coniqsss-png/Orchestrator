import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MentionableModel } from "../shared/catalog";
import {
  AGENT_ORDER,
  type AgentDetection,
  type AgentId,
  type Thread,
  type ThreadMember,
  type Workspace,
} from "../shared/types";
import {
  GroupChatModal,
  areGroupChatModalPropsEqual,
  toggleGroupChatMember,
  type GroupChatModalProps,
} from "../src/components/GroupChatModal";

function makeDetections(): Record<AgentId, AgentDetection> {
  const result = {} as Record<AgentId, AgentDetection>;
  for (const id of AGENT_ORDER) {
    result[id] = {
      id,
      status: id === "claude-code" ? "ready" : "missing",
      binaryPath: id === "claude-code" ? "/usr/local/bin/claude" : null,
      runnerCommand: id === "claude-code" ? "claude" : null,
      version: id === "claude-code" ? "1.0.0" : null,
      detail: id === "claude-code" ? "Ready" : "Not found",
      checkedAt: "2026-12-14T00:00:00Z",
      models:
        id === "claude-code"
          ? [{ id: "claude-opus-4-6", name: "Claude Opus", agentId: "claude-code", supportedEfforts: ["low", "high"] }]
          : [],
    };
  }
  return result;
}

function makeModalProps(overrides: Partial<GroupChatModalProps> = {}): GroupChatModalProps {
  const workspace: Workspace = {
    id: "ws-1",
    name: "Orchestrator",
    path: "/repo/orchestrator",
    createdAt: "2026-12-14T00:00:00Z",
    lastOpenedAt: "2026-12-14T00:00:00Z",
  };
  return {
    open: false,
    workspaceId: workspace.id,
    workspaces: [workspace],
    editingThread: null,
    detections: makeDetections(),
    onClose: vi.fn(),
    onAddWorkspace: vi.fn(async () => null),
    onCreate: vi.fn(async () => {}),
    onUpdate: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("GroupChatModal memo & pure member toggling (F25)", () => {
  it("wraps GroupChatModal in React.memo and skips closed re-renders even if editingThread streams", () => {
    expect((GroupChatModal as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));

    const threadV1 = { id: "grp-1", turns: [] } as unknown as Thread;
    const threadV2 = { id: "grp-1", turns: [{ id: "t1" }] } as unknown as Thread;

    const closedProps = makeModalProps({ open: false, editingThread: threadV1 });
    expect(
      areGroupChatModalPropsEqual(closedProps, {
        ...closedProps,
        editingThread: threadV2,
      }),
    ).toBe(true);

    // Opening must immediately trigger re-render
    expect(
      areGroupChatModalPropsEqual(closedProps, {
        ...closedProps,
        open: true,
        editingThread: threadV2,
      }),
    ).toBe(false);

    // While open, prop changes trigger re-render normally
    const openProps = makeModalProps({ open: true, editingThread: threadV1 });
    expect(
      areGroupChatModalPropsEqual(openProps, {
        ...openProps,
        editingThread: threadV2,
      }),
    ).toBe(false);
  });

  it("toggles group members purely without mutating inputs, enforces 6-member cap, and reports removedId", () => {
    const opus: MentionableModel = {
      participantKey: "claude-code::claude-opus-4-6",
      handle: "opus",
      aliases: ["claude"],
      agentId: "claude-code",
      model: "claude-opus-4-6",
      modelName: "Claude Opus",
      supportedEfforts: ["low", "high"],
      reasoningEffort: "high",
      ready: true,
    };

    const initial: ThreadMember[] = [];
    const added = toggleGroupChatMember(initial, opus);
    expect(initial).toEqual([]);
    expect(added.removedId).toBeNull();
    expect(added.next).toEqual([
      {
        id: "claude-code::claude-opus-4-6",
        handle: "opus",
        role: "",
        agentId: "claude-code",
        model: "claude-opus-4-6",
        reasoningEffort: "high",
      },
    ]);

    // Removing reports removedId so caller can clear editingRoleId outside setMembers updater
    const removed = toggleGroupChatMember(added.next, opus);
    expect(removed.removedId).toBe("claude-code::claude-opus-4-6");
    expect(removed.next).toEqual([]);

    // Enforces max member cap without mutating existing array reference
    const fullMembers: ThreadMember[] = Array.from({ length: 6 }, (_, idx) => ({
      id: `m-${idx}`,
      handle: `h-${idx}`,
      role: "",
      agentId: "codex",
      model: `m-${idx}`,
    }));
    const capped = toggleGroupChatMember(fullMembers, opus, 6);
    expect(capped.next).toBe(fullMembers);
    expect(capped.removedId).toBeNull();
  });

  it("renders cleanly via SSR when closed and open", () => {
    const closedHtml = renderToStaticMarkup(
      createElement(GroupChatModal, makeModalProps({ open: false })),
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      createElement(GroupChatModal, makeModalProps({ open: true })),
    );
    expect(openHtml).toContain("创建群聊");
    expect(openHtml).toContain("默认权限");
  });
});
