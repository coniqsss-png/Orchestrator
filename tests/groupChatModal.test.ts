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
  buildInitialSelectedMembers,
  moveGroupChatMember,
  removeGroupChatMember,
  shouldAutoSeedGroupMembers,
  toggleGroupChatMember,
  updateGroupChatMember,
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

describe("GroupChatModal synchronous member mutations & startup auto-seed (F40)", () => {
  function makeCatalogItem(
    agentId: AgentId,
    model: string,
    handle: string,
    ready = true,
  ): MentionableModel {
    return {
      participantKey: `${agentId}::${model}`,
      handle,
      aliases: [agentId],
      agentId,
      model,
      modelName: handle,
      supportedEfforts: ["low", "high"],
      reasoningEffort: "high",
      ready,
    };
  }

  it("keeps synchronized member mutations consistent across same-frame remove, update, move, and toggle", () => {
    const initialSix: ThreadMember[] = Array.from({ length: 6 }, (_, idx) => ({
      id: `codex::m-${idx}`,
      handle: `m-${idx}`,
      role: "",
      agentId: "codex",
      model: `m-${idx}`,
    }));
    const membersRef = { current: initialSix };

    // Inline remove X must immediately drop count to 5 so a same-frame toggle adds the 6th member
    // without falsely hitting the 6-member cap or resurrecting the removed member
    membersRef.current = removeGroupChatMember(membersRef.current, "codex::m-5");
    expect(membersRef.current).toHaveLength(5);
    expect(membersRef.current.some((m) => m.id === "codex::m-5")).toBe(false);

    const newItem = makeCatalogItem("claude-code", "claude-opus-4-6", "opus");
    const toggled = toggleGroupChatMember(membersRef.current, newItem, 6);
    expect(toggled.removedId).toBeNull();
    membersRef.current = toggled.next;
    expect(membersRef.current).toHaveLength(6);
    expect(membersRef.current.some((m) => m.id === "codex::m-5")).toBe(false);
    expect(membersRef.current.some((m) => m.id === newItem.participantKey)).toBe(true);

    // Role update and order move stay pure and remain preserved after a subsequent toggle
    const updated = updateGroupChatMember(membersRef.current, "codex::m-0", {
      role: "架构师",
      reasoningEffort: "low",
    });
    expect(updated).not.toBe(membersRef.current);
    expect(membersRef.current[0].role).toBe("");
    membersRef.current = updated;

    const moved = moveGroupChatMember(membersRef.current, 0, 1);
    expect(moved.map((m) => m.id).slice(0, 2)).toEqual(["codex::m-1", "codex::m-0"]);
    membersRef.current = moved;

    // Out-of-bounds move or unknown id update/remove are no-ops preserving identity
    expect(moveGroupChatMember(membersRef.current, 0, -1)).toBe(membersRef.current);
    expect(moveGroupChatMember(membersRef.current, 5, 1)).toBe(membersRef.current);
    expect(updateGroupChatMember(membersRef.current, "missing::id", { role: "x" })).toBe(
      membersRef.current,
    );
    expect(removeGroupChatMember(membersRef.current, "missing::id")).toBe(membersRef.current);

    // Subsequent toggle reads synchronized membersRef and keeps updated role & moved order
    const removed = toggleGroupChatMember(membersRef.current, newItem, 6);
    expect(removed.removedId).toBe(newItem.participantKey);
    expect(removed.next[1]).toMatchObject({
      id: "codex::m-0",
      role: "架构师",
      reasoningEffort: "low",
    });
  });

  it("auto-seeds default members when catalog first becomes ready in create mode, without overriding manual edits or edit mode", () => {
    // Modal opened before detectAll() finished -> catalog not ready yet
    expect(
      shouldAutoSeedGroupMembers({
        open: true,
        isCreateMode: true,
        userEditedMembers: false,
        currentMembersCount: 0,
        readyCatalogCount: 0,
      }),
    ).toBe(false);

    // detectAll() returns ready models while user has not touched members -> auto-seed!
    expect(
      shouldAutoSeedGroupMembers({
        open: true,
        isCreateMode: true,
        userEditedMembers: false,
        currentMembersCount: 0,
        readyCatalogCount: 2,
      }),
    ).toBe(true);

    const readyCatalog: MentionableModel[] = [
      makeCatalogItem("claude-code", "claude-opus-4-6", "opus", true),
      makeCatalogItem("codex", "gpt-5.3-codex", "codex", true),
      makeCatalogItem("antigravity", "gemini-2.5-pro", "antigravity", false),
    ];
    const seeded = buildInitialSelectedMembers(readyCatalog, null);
    expect(seeded.map((m) => m.id)).toEqual([
      "claude-code::claude-opus-4-6",
      "codex::gpt-5.3-codex",
    ]);

    // If user manually cleared all members, do NOT re-seed on subsequent catalog refreshes
    expect(
      shouldAutoSeedGroupMembers({
        open: true,
        isCreateMode: true,
        userEditedMembers: true,
        currentMembersCount: 0,
        readyCatalogCount: 2,
      }),
    ).toBe(false);

    // Never auto-seed when editing an existing thread, closed, or already populated
    expect(
      shouldAutoSeedGroupMembers({
        open: true,
        isCreateMode: false,
        userEditedMembers: false,
        currentMembersCount: 0,
        readyCatalogCount: 2,
      }),
    ).toBe(false);
    expect(
      shouldAutoSeedGroupMembers({
        open: false,
        isCreateMode: true,
        userEditedMembers: false,
        currentMembersCount: 0,
        readyCatalogCount: 2,
      }),
    ).toBe(false);
    expect(
      shouldAutoSeedGroupMembers({
        open: true,
        isCreateMode: true,
        userEditedMembers: false,
        currentMembersCount: 1,
        readyCatalogCount: 2,
      }),
    ).toBe(false);
  });
});
