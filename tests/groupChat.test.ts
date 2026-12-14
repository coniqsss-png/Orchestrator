import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildMentionCatalog } from "../shared/catalog";
import { buildConversationRenderBlocks } from "../shared/dispatch";
import {
  buildGroupChatPrompt,
  extractGroupNextSpeakers,
  findMentionedModelsInOrder,
  hasBroadcastAllMention,
  isCasualGroupMessage,
  isGroupPauseCue,
  isMutualDiscussionPrompt,
  pickNextGroupSpeaker,
} from "../electron/agents/groupProtocol";
import { AgentOrchestrator } from "../electron/agents/registry";
import type { AgentAdapter, AgentRunInput, AgentRunResult } from "../electron/agents/types";
import { LocalStore } from "../electron/store/LocalStore";
import type { AgentDetection, AgentId, Turn } from "../shared/types";

const MOCK_DETECTIONS: Record<AgentId, AgentDetection> = {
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
        id: "deepseek-flash",
        name: "DeepSeek-V4.1-Flash",
        agentId: "deepseek-harness",
        supportedEfforts: ["off", "low", "high", "max"],
        defaultEffort: "high",
      },
    ],
  },
  zcode: {
    id: "zcode",
    status: "ready",
    binaryPath: "/zcode",
    runnerCommand: "/zcode",
    version: "0.18.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "glm-5.3",
        name: "glm-5.3",
        agentId: "zcode",
        supportedEfforts: [],
      },
    ],
  },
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
      },
    ],
  },
  "claude-code": {
    id: "claude-code",
    status: "ready",
    binaryPath: "/claude",
    runnerCommand: "/claude",
    version: "2.1.252",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "opus",
        name: "Claude Opus",
        agentId: "claude-code",
        supportedEfforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
      },
    ],
  },
  opencode: {
    id: "opencode",
    status: "missing",
    binaryPath: null,
    runnerCommand: null,
    version: null,
    detail: "missing",
    checkedAt: "",
    models: [],
  },
  qoder: {
    id: "qoder",
    status: "missing",
    binaryPath: null,
    runnerCommand: null,
    version: null,
    detail: "missing",
    checkedAt: "",
    models: [],
  },
  devin: {
    id: "devin",
    status: "missing",
    binaryPath: null,
    runnerCommand: null,
    version: null,
    detail: "missing",
    checkedAt: "",
    models: [],
  },
  antigravity: {
    id: "antigravity",
    status: "missing",
    binaryPath: null,
    runnerCommand: null,
    version: null,
    detail: "missing",
    checkedAt: "",
    models: [],
  },
};

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("AI group chat protocol & turn routing", () => {
  const catalog = buildMentionCatalog(MOCK_DETECTIONS);
  const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
  const gpt = catalog.find((c) => c.agentId === "codex")!;
  const claude = catalog.find((c) => c.agentId === "claude-code")!;
  const roster = [ds, gpt, claude];

  it("detects @all / @所有人 / @全员 broadcast mentions while ignoring code blocks", () => {
    expect(hasBroadcastAllMention("@all 请各自给出架构建议")).toBe(true);
    expect(hasBroadcastAllMention("各位，@所有人 先对这个方案表个态")).toBe(true);
    expect(hasBroadcastAllMention("@全员 看下这个性能瓶颈")).toBe(true);
    expect(hasBroadcastAllMention("@everyone thoughts?")).toBe(true);
    expect(hasBroadcastAllMention("联系 test@all.com 获取权限")).toBe(false);
    expect(hasBroadcastAllMention("```ts\n// @all ignore me\n```\n只让 @GPT-6.1-Sol 看一下")).toBe(
      false,
    );
  });

  it("detects explicit group pause cues at the end of a reply and ignores code blocks", () => {
    expect(isGroupPauseCue("我们已达成共识，请确认是否开始修改。\n@用户")).toBe(true);
    expect(isGroupPauseCue("方案收敛完毕，建议采用方案 B。[等待用户指令]")).toBe(true);
    expect(isGroupPauseCue("核心问题已全部对齐。[讨论结束]")).toBe(true);
    expect(isGroupPauseCue("```md\n[等待用户指令]\n```\n我继续分析一下接口层。")).toBe(false);
    expect(
      isGroupPauseCue(
        "开场提一句 @用户 需求。\n第一点分析\n第二点分析\n第三点分析\n第四点，@GPT-6.1-Sol 你怎么看？",
      ),
    ).toBe(false);
  });

  it("extracts conversational @peer addressing inside group discussions", () => {
    const addressed = extractGroupNextSpeakers(
      "前端状态可以直接挂在 Zustand，避免不必要的重渲染。@GPT-6.1-Sol 你从后端接口视角怎么看？",
      roster,
      ds.participantKey,
    );
    expect(addressed.map((m) => m.participantKey)).toEqual([gpt.participantKey]);

    // Self-mention must never route back to self
    const selfOnly = extractGroupNextSpeakers(
      "我是 @DeepSeek-V4.1-Flash，这部分没问题。",
      roster,
      ds.participantKey,
    );
    expect(selfOnly).toEqual([]);

    // Resolves short model-family alias (e.g. `@DeepSeek`) even when hosted under Devin/ZCode,
    // and prioritizes trailing `@peer` questions over opening mentions
    const devinHostedDeepSeek = {
      ...ds,
      agentId: "devin" as const,
      participantKey: "devin::deepseek-v4.1-flash",
      handle: "Devin/DeepSeek-V4.1-Flash",
      model: "deepseek-v4.1-flash",
      modelName: "DeepSeek-V4.1-Flash",
      aliases: ["Devin/DeepSeek-V4.1-Flash"],
    };
    const mixedRoster = [gpt, claude, devinHostedDeepSeek];
    const familyAddressed = extractGroupNextSpeakers(
      "@Claude Opus 刚说的有道理。\n但 @DeepSeek 你引用的榜单我觉得漏了工具链，你怎么看？",
      mixedRoster,
      gpt.participantKey,
    );
    expect(familyAddressed[0]?.participantKey).toBe(devinHostedDeepSeek.participantKey);
  });

  it("schedules speakers deterministically across free, round-robin, and broadcast modes", () => {
    // 1. Explicit @peer addressing takes priority in free mode
    const spoken = new Map<string, number>([[ds.participantKey, 1]]);
    const explicitPick = pickNextGroupSpeaker({
      roster,
      currentKey: ds.participantKey,
      spokenCounts: spoken,
      explicitNext: [claude],
      mode: "free",
      lastReplyText: "我建议先拆分状态层，@Claude-Opus 你觉得风险大吗？",
    });
    expect(explicitPick).toEqual({ next: claude, reason: "addressed" });

    // 2. Without explicit @, unspoken members automatically get a turn
    const unspokenPick = pickNextGroupSpeaker({
      roster,
      currentKey: ds.participantKey,
      spokenCounts: spoken,
      mode: "free",
      lastReplyText: "我这边先给出前端层的初步方案。",
    });
    expect(unspokenPick).toEqual({ next: gpt, reason: "unspoken" });

    // 3. Once every member has spoken once: closing statement stops cleanly
    const allSpoken = new Map<string, number>([
      [ds.participantKey, 1],
      [gpt.participantKey, 1],
      [claude.participantKey, 1],
    ]);
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: claude.participantKey,
        spokenCounts: allSpoken,
        mode: "free",
        lastReplyText: "同意前面两位同学的结论，方案已经非常清晰。",
      }),
    ).toBeNull();

    // 4. Once every member has spoken once: open question keeps natural debate going
    const questionPick = pickNextGroupSpeaker({
      roster,
      currentKey: claude.participantKey,
      spokenCounts: allSpoken,
      mode: "free",
      lastReplyText: "如果缓存失效同时发生并发写入，是不是还需要一层互斥锁？",
    });
    expect(questionPick).toEqual({ next: ds, reason: "open-question" });

    // 5. Pause cue halts immediately even if some members haven't spoken yet
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: ds.participantKey,
        spokenCounts: spoken,
        mode: "free",
        lastReplyText: "需要确认是否允许改动数据库 Schema，@用户 请拍板。",
      }),
    ).toBeNull();

    // 6. Round-robin advances sequentially
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: gpt.participantKey,
        spokenCounts: allSpoken,
        mode: "round-robin",
        lastReplyText: "后端接口视角补充完毕。",
      }),
    ).toEqual({ next: claude, reason: "round-robin" });

    // 7. Broadcast mode never auto-chains after parallel wave
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: ds.participantKey,
        spokenCounts: spoken,
        mode: "broadcast",
        lastReplyText: "观点如上。",
      }),
    ).toBeNull();
  });

  it("detects casual greetings/check-ins accurately without misclassifying real tasks", () => {
    expect(isCasualGroupMessage("你们好")).toBe(true);
    expect(isCasualGroupMessage("大家好！")).toBe(true);
    expect(isCasualGroupMessage("@all 你们好")).toBe(true);
    expect(isCasualGroupMessage("@GPT-6.1-Sol 你好")).toBe(true);
    expect(isCasualGroupMessage("hello everyone!")).toBe(true);
    expect(isCasualGroupMessage("在吗？")).toBe(true);
    expect(isCasualGroupMessage("测试一下")).toBe(true);

    expect(isCasualGroupMessage("你们好，帮我看一下这个项目的架构")).toBe(false);
    expect(isCasualGroupMessage("hello, please review src/App.tsx")).toBe(false);
    expect(isCasualGroupMessage("讨论一下缓存层该怎么设计")).toBe(false);

    expect(isMutualDiscussionPrompt("请大家讨论一下当前项目的架构，互相补充和质疑")).toBe(true);
    expect(isMutualDiscussionPrompt("一起头脑风暴一下性能优化方案")).toBe(true);
    expect(isMutualDiscussionPrompt("你们好")).toBe(false);
    expect(isMutualDiscussionPrompt("解释一下 Promise.all 的实现原理")).toBe(false);
  });

  it("handles casual greeting waves, explicit user @targets, and user-directed questions cleanly", () => {
    // Casual wave: every member greets once even if one writes @用户, then stops cleanly even on '?'
    const spokenOne = new Map<string, number>([[ds.participantKey, 1]]);
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: ds.participantKey,
        spokenCounts: spokenOne,
        mode: "free",
        lastReplyText: "你好！@用户 请下达任务",
        casualWave: true,
      }),
    ).toEqual({ next: gpt, reason: "unspoken" });

    const allSpoken = new Map<string, number>([
      [ds.participantKey, 1],
      [gpt.participantKey, 1],
      [claude.participantKey, 1],
    ]);
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: claude.participantKey,
        spokenCounts: allSpoken,
        mode: "free",
        lastReplyText: "你好！今天想聊什么？",
        casualWave: true,
      }),
    ).toBeNull();

    // When user explicitly @mentions one model, unmentioned models must NOT jump in uninvited
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: ds.participantKey,
        spokenCounts: spokenOne,
        mode: "free",
        lastReplyText: "你好！我在。",
        restrictAutoUnspoken: true,
      }),
    ).toBeNull();

    // Non-casual wave: question directed at the user must NOT wake another AI to answer for the user
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: claude.participantKey,
        spokenCounts: allSpoken,
        mode: "free",
        lastReplyText: "请问你想先看哪个模块，或者有什么具体需求？",
      }),
    ).toBeNull();

    // Non-casual wave: genuine technical question still continues AI-to-AI debate
    expect(
      pickNextGroupSpeaker({
        roster,
        currentKey: claude.participantKey,
        spokenCounts: allSpoken,
        mode: "free",
        lastReplyText: "并发写入和缓存淘汰之间是不是还需要一层单飞合并？",
      }),
    ).toEqual({ next: ds, reason: "open-question" });
  });

  it("builds full group chat protocol on first turn and KV-cache-friendly delta on resumed turns", () => {
    const delta: Turn[] = [
      {
        id: "u1",
        role: "user",
        content: "讨论一下缓存层设计",
        status: "completed",
        startedAt: "2026-12-02T10:00:00.000Z",
      },
      {
        id: "a1",
        role: "assistant",
        agentId: "deepseek-harness",
        memberHandle: ds.handle,
        memberRole: "架构师",
        content: "建议保留原生会话增量同步。",
        status: "completed",
        startedAt: "2026-12-02T10:00:05.000Z",
      },
    ];

    const firstPrompt = buildGroupChatPrompt({
      groupTitle: "架构评审群",
      groupMode: "free",
      groupTopic: "围绕 KV Cache 与费用优化展开讨论",
      target: gpt,
      targetRole: "代码审查",
      roster: [
        { participant: ds, role: "架构师" },
        { participant: gpt, role: "代码审查" },
        { participant: claude, role: "前端开发" },
      ],
      isFirstSessionTurn: true,
      deltaTurns: delta,
      projectRules: "保持纯本地运行，不引入额外服务。",
    });

    expect(firstPrompt).toContain("<project_rules>");
    expect(firstPrompt).toContain("<orchestrator_group_chat>");
    expect(firstPrompt).toContain("架构评审群");
    expect(firstPrompt).toContain("角色是「代码审查」");
    expect(firstPrompt).toContain("围绕 KV Cache 与费用优化展开讨论");
    expect(firstPrompt).toContain(`@${ds.handle}（架构师）`);

    const resumedPrompt = buildGroupChatPrompt({
      groupTitle: "架构评审群",
      groupMode: "free",
      target: gpt,
      targetRole: "代码审查",
      roster: [
        { participant: ds, role: "架构师" },
        { participant: gpt, role: "代码审查" },
      ],
      isFirstSessionTurn: false,
      deltaTurns: [delta[1]],
      triggeredByHandle: ds.handle,
      projectRules: "保持纯本地运行，不引入额外服务。",
    });

    expect(resumedPrompt).not.toContain("<orchestrator_group_chat>");
    expect(resumedPrompt).not.toContain("<project_rules>");
    expect(resumedPrompt).toContain("群聊新消息");
    expect(resumedPrompt).toContain("建议保留原生会话增量同步");
  });

  it("never collapses group chat AI turns into collab-process and keeps @all parallel cards open", () => {
    const turns: Turn[] = [
      {
        id: "u1",
        role: "user",
        content: "讨论架构",
        status: "completed",
        startedAt: "2026-12-02T10:00:00.000Z",
      },
      {
        id: "a1",
        role: "assistant",
        agentId: "deepseek-harness",
        memberHandle: ds.handle,
        content: "第一条观点",
        status: "completed",
        startedAt: "2026-12-02T10:00:05.000Z",
      },
      {
        id: "a2",
        role: "assistant",
        agentId: "codex",
        memberHandle: gpt.handle,
        triggeredByHandle: ds.handle,
        content: "第二条回应",
        status: "completed",
        startedAt: "2026-12-02T10:00:10.000Z",
      },
      {
        id: "a3",
        role: "assistant",
        agentId: "claude-code",
        memberHandle: claude.handle,
        triggeredByHandle: gpt.handle,
        content: "第三条总结",
        status: "completed",
        startedAt: "2026-12-02T10:00:15.000Z",
      },
    ];

    // Standard single-thread mode collapses intermediate turns into collab-process
    const normalBlocks = buildConversationRenderBlocks(turns);
    expect(normalBlocks.some((b) => b.kind === "collab-process")).toBe(true);

    // Group chat mode keeps every AI reply visible in chronological chat order
    const groupBlocks = buildConversationRenderBlocks(turns, { isGroupChat: true });
    expect(groupBlocks.some((b) => b.kind === "collab-process")).toBe(false);
    expect(groupBlocks.filter((b) => b.kind === "single")).toHaveLength(4);

    // Even concurrent parallel replies stay in the single IM vertical chat stream (no 3-column grid)
    const broadcastTurns: Turn[] = [
      {
        id: "u2",
        role: "user",
        content: "@all 各自发表意见",
        status: "completed",
        startedAt: "2026-12-02T10:01:00.000Z",
      },
      {
        id: "p1",
        role: "assistant",
        agentId: "deepseek-harness",
        memberHandle: ds.handle,
        parallelGroupId: "grp_1",
        content: "意见 A",
        status: "completed",
        startedAt: "2026-12-02T10:01:01.000Z",
      },
      {
        id: "p2",
        role: "assistant",
        agentId: "codex",
        memberHandle: gpt.handle,
        parallelGroupId: "grp_1",
        content: "意见 B",
        status: "completed",
        startedAt: "2026-12-02T10:01:01.000Z",
      },
    ];
    const broadcastBlocks = buildConversationRenderBlocks(broadcastTurns, { isGroupChat: true });
    expect(broadcastBlocks.some((b) => b.kind === "parallel-compare")).toBe(false);
    expect(broadcastBlocks.filter((b) => b.kind === "single")).toHaveLength(3);
  });

  it("persists group chat creation and member updates cleanly in LocalStore", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-group-test-"));
    tempDirs.push(tmpDir);
    const store = new LocalStore(path.join(tmpDir, "state.json"));
    const ws = store.addWorkspace(tmpDir);

    const created = store.createGroupThread({
      workspaceId: ws.id,
      title: "核心技术讨论群",
      groupMode: "free",
      groupTopic: "前后端联调与性能优化",
      groupMaxRounds: 8,
      permissionMode: "edit",
      members: [
        {
          id: ds.participantKey,
          handle: ds.handle,
          role: "架构师",
          agentId: ds.agentId,
          model: ds.model,
          reasoningEffort: "high",
        },
        {
          id: gpt.participantKey,
          handle: gpt.handle,
          role: "后端开发",
          agentId: gpt.agentId,
          model: gpt.model,
          reasoningEffort: "xhigh",
        },
      ],
    });

    expect(created.mode).toBe("group");
    expect(created.groupMode).toBe("free");
    expect(created.groupMaxRounds).toBe(8);
    expect(created.groupTopic).toBe("前后端联调与性能优化");
    expect(created.members).toHaveLength(2);
    expect(created.memberEfforts?.[gpt.participantKey]).toBe("xhigh");

    // Simulate sessions for both members, then remove gpt and add claude
    store.setProviderSessionId(created.id, ds.agentId, "sess-ds", ds.participantKey);
    store.setProviderSessionId(created.id, gpt.agentId, "sess-gpt", gpt.participantKey);
    store.setMemberCursor(created.id, gpt.participantKey, 1);

    store.updateThreadSettings(created.id, {
      groupMode: "round-robin",
      groupMaxRounds: 4,
      members: [
        {
          id: ds.participantKey,
          handle: ds.handle,
          role: "架构师",
          agentId: ds.agentId,
          model: ds.model,
          reasoningEffort: "max",
        },
        {
          id: claude.participantKey,
          handle: claude.handle,
          role: "代码审查",
          agentId: claude.agentId,
          model: claude.model,
          reasoningEffort: "high",
        },
      ],
    });
    const updated = store.getThread(created.id);

    expect(updated?.groupMode).toBe("round-robin");
    expect(updated?.groupMaxRounds).toBe(4);
    expect(updated?.memberSessionIds?.[ds.participantKey]).toBe("sess-ds");
    expect(updated?.memberSessionIds?.[gpt.participantKey]).toBeUndefined();
    expect(updated?.memberCursors?.[gpt.participantKey]).toBeUndefined();
    expect(updated?.memberEfforts?.[ds.participantKey]).toBe("max");
    expect(updated?.memberEfforts?.[claude.participantKey]).toBe("high");

    // Setting groupMaxRounds to 0 persists cleanly as unlimited (never clamped to 1)
    store.updateThreadSettings(created.id, { groupMaxRounds: 0 });
    expect(store.getThread(created.id)?.groupMaxRounds).toBe(0);

    // Switching workspace updates workspaceId and clears CLI sessions bound to the old cwd
    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-group-ws2-"));
    tempDirs.push(tmpDir2);
    const ws2 = store.addWorkspace(tmpDir2);
    store.updateThreadSettings(created.id, { workspaceId: ws2.id });
    const switched = store.getThread(created.id);
    expect(switched?.workspaceId).toBe(ws2.id);
    expect(switched?.memberSessionIds).toBeUndefined();
    expect(switched?.memberCursors).toBeUndefined();
  });

  it("matches group-aware family mentions, preserves inline addressing order, and honors pause cues", () => {
    const devinHostedDeepSeek = {
      ...ds,
      agentId: "devin" as const,
      participantKey: "devin::deepseek-v4.1-flash",
      handle: "Devin/DeepSeek-V4.1-Flash",
      model: "deepseek-v4.1-flash",
      modelName: "DeepSeek-V4.1-Flash",
      aliases: [],
    };
    const mixedRoster = [gpt, claude, devinHostedDeepSeek];

    // Group-aware user @mention resolves `@DeepSeek` to the group member hosted on Devin
    const resolvedUserMentions = findMentionedModelsInOrder(
      "@DeepSeek,@Claude-Opus 讨论一下缓存策略",
      mixedRoster,
      { groupAware: true },
    );
    expect(resolvedUserMentions.map((m) => m.participantKey)).toEqual([
      devinHostedDeepSeek.participantKey,
      claude.participantKey,
    ]);

    // Left-to-right order is preserved when a single line addresses two peers of different token lengths
    const orderedInline = extractGroupNextSpeakers(
      "@DeepSeek 和 @Claude-Opus 你们怎么看？",
      mixedRoster,
      gpt.participantKey,
    );
    expect(orderedInline.map((m) => m.participantKey)).toEqual([
      devinHostedDeepSeek.participantKey,
      claude.participantKey,
    ]);

    // Explicit pause cue `@用户` halts next speaker extraction
    expect(
      extractGroupNextSpeakers(
        "关于 @Claude-Opus 的建议我已经整理好，请拍板。\n@用户",
        mixedRoster,
        gpt.participantKey,
      ),
    ).toEqual([]);
  });

  it("skips unprotected adapters in a read-only group broadcast without blocking supported members", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "orch-group-readonly-"));
    tempDirs.push(cwd);
    const store = new LocalStore(path.join(cwd, "state.json"));
    const workspace = store.addWorkspace(cwd);
    const devin = { id: "devin::devin-swe", agentId: "devin" as const, model: "devin-swe",
      handle: "Devin", role: "审阅者" };
    const orchestrator = new AgentOrchestrator(store);
    const internals = orchestrator as unknown as {
      detections: Record<AgentId, AgentDetection>;
      adapters: Record<AgentId, AgentAdapter>;
    };
    internals.detections = structuredClone(MOCK_DETECTIONS);
    internals.detections.devin = {
      ...internals.detections.devin,
      status: "ready",
      models: [{ id: devin.model, name: "Devin", agentId: "devin", supportedEfforts: [] }],
    };
    const spawned: Array<{ id: AgentId; mode: string }> = [];
    for (const id of ["codex", "devin"] as const) {
      internals.adapters[id] = {
        id,
        readOnlyEnforcement: id === "devin" ? "none" : "sandbox",
        detect: async () => internals.detections[id],
        buildSpawnSpec: async () => ({ command: "fixture", args: [], env: {}, preview: "fixture" }),
        runTurn: async (input) => {
          spawned.push({ id, mode: input.permissionMode });
          input.emit({ type: "text_replace", text: "@Devin 你怎么看？" });
          return { exitCode: 0, aborted: false, commandPreview: "fixture" };
        },
      };
    }

    const runGroup = async (single: boolean, groupMode: "broadcast" | "free" = "broadcast") => {
      const thread = store.createGroupThread({
        workspaceId: workspace.id, title: "只读讨论", groupMode, groupMaxRounds: 2,
        members: single ? [devin] : [
          { id: gpt.participantKey, agentId: gpt.agentId, model: gpt.model, role: "分析", handle: gpt.handle },
          devin,
        ],
      });
      const done = new Promise<void>((resolve) => {
        const unsubscribe = orchestrator.subscribe((ev) => {
          if (ev.type === "turn-finished" && ev.threadId === thread.id) {
            unsubscribe();
            resolve();
          }
        });
      });
      expect((await orchestrator.sendMessage({
        threadId: thread.id, prompt: "请大家分析协作方案。", permissionMode: "edit",
      })).ok).toBe(true);
      await done;
      const turns = store.getThread(thread.id)!.turns;
      expect(turns.find((turn) => turn.agentId === "devin")).toMatchObject({
        permissionMode: "plan", status: "error", error: expect.stringContaining("没有可靠的只读模式"),
      });
      if (!single) expect(turns.find((turn) => turn.agentId === "codex")?.status).toBe("completed");
    };
    await runGroup(false);
    await runGroup(true);
    expect(spawned).toEqual([{ id: "codex", mode: "plan" }]);
    // A model's follow-up mention must not reschedule a member skipped earlier in this wave.
    await runGroup(false, "free");
    expect(spawned).not.toContainEqual(expect.objectContaining({ id: "devin" }));
  });

  it("keeps live group steer messages unread when an in-flight speaker finishes and skips errored members in cross-talk", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-group-orch-"));
    tempDirs.push(tmpDir);
    const store = new LocalStore(path.join(tmpDir, "state.json"));
    const ws = store.addWorkspace(tmpDir);
    const groupThread = store.createGroupThread({
      workspaceId: ws.id,
      title: "实时插话与容错群",
      groupMode: "round-robin",
      groupMaxRounds: 2,
      members: [
        {
          id: ds.participantKey,
          handle: ds.handle,
          role: "架构师",
          agentId: ds.agentId,
          model: ds.model,
        },
        {
          id: gpt.participantKey,
          handle: gpt.handle,
          role: "后端",
          agentId: gpt.agentId,
          model: gpt.model,
        },
      ],
    });

    const orchestrator = new AgentOrchestrator(store);
    const promptsByAgent: Record<string, string[]> = { "deepseek-harness": [], codex: [] };
    let resolveFirstTurn!: () => void;
    const firstTurnStarted = new Promise<void>((r) => {
      resolveFirstTurn = r;
    });
    let allowFirstTurnFinish!: () => void;
    const gateFirstTurn = new Promise<void>((r) => {
      allowFirstTurnFinish = r;
    });
    let dshCalls = 0;

    const makeMockAdapter = (id: AgentId): AgentAdapter => ({
      id,
      detect: async () => MOCK_DETECTIONS[id],
      buildSpawnSpec: async () => ({ command: "mock", args: [], env: {}, preview: `mock ${id}` }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        promptsByAgent[id]?.push(input.prompt);
        input.emit({ type: "session", sessionId: `sess_${id}` });
        if (id === "deepseek-harness") {
          dshCalls += 1;
          if (dshCalls === 1) {
            resolveFirstTurn();
            await gateFirstTurn;
            input.emit({ type: "text_delta", text: "第一轮先看状态层。" });
          } else {
            input.emit({ type: "text_delta", text: "收到安全焦点，已收敛。\n@用户" });
          }
        } else {
          input.emit({ type: "text_delta", text: "后端收到。\n@用户" });
        }
        return { exitCode: 0, aborted: false, commandPreview: `mock ${id}` };
      },
    });

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(MOCK_DETECTIONS);
    internals.adapters["deepseek-harness"] = makeMockAdapter("deepseek-harness");
    internals.adapters.codex = makeMockAdapter("codex");

    const finishedPromise = new Promise<void>((resolve) => {
      const unsub = orchestrator.subscribe((ev) => {
        if (ev.type === "turn-finished" && ev.threadId === groupThread.id) {
          unsub();
          resolve();
        }
      });
    });

    await orchestrator.sendMessage({
      threadId: groupThread.id,
      prompt: `@${ds.handle} 先分析状态层`,
    });
    await firstTurnStarted;

    // Live user steer arrives while DeepSeek is mid-turn (non-interrupting)
    await orchestrator.sendMessage({
      threadId: groupThread.id,
      prompt: `@${ds.handle} 重点补充安全边界`,
      interrupt: false,
    });
    allowFirstTurnFinish();
    await finishedPromise;

    // DeepSeek's cursor must NOT have jumped past the steer user turn appended while it ran!
    expect(promptsByAgent["deepseek-harness"]).toHaveLength(2);
    expect(promptsByAgent["deepseek-harness"][1]).toContain("重点补充安全边界");
  });

  it("gates visual canvas hints cleanly in group chat prompts (enabled on planning/topic, skipped on casual greetings and trivial edits)", () => {
    const now = "2026-12-03T12:00:00.000Z";
    const groupRoster = [
      { participant: ds, role: "架构师" },
      { participant: gpt, role: "后端" },
    ];

    const casualPrompt = buildGroupChatPrompt({
      groupTitle: "架构评审群",
      groupMode: "free",
      groupTopic: "缓存架构设计",
      target: ds,
      roster: groupRoster,
      isFirstSessionTurn: true,
      deltaTurns: [{ id: "u1", role: "user", content: "你们好", status: "completed", startedAt: now }],
      permissionMode: "plan",
    });
    expect(casualPrompt).not.toContain("<visual_canvas_hint>");

    const trivialPrompt = buildGroupChatPrompt({
      groupTitle: "日常修复群",
      groupMode: "free",
      target: ds,
      roster: groupRoster,
      isFirstSessionTurn: false,
      deltaTurns: [
        { id: "u2", role: "user", content: "修复登录按钮样式", status: "completed", startedAt: now },
      ],
      permissionMode: "edit",
    });
    expect(trivialPrompt).not.toContain("<visual_canvas_hint>");

    const topicDrivenPrompt = buildGroupChatPrompt({
      groupTitle: "架构评审群",
      groupMode: "free",
      groupTopic: "缓存架构设计",
      target: ds,
      roster: groupRoster,
      isFirstSessionTurn: false,
      deltaTurns: [
        { id: "u3", role: "user", content: "大家先说说核心看法", status: "completed", startedAt: now },
      ],
      permissionMode: "edit",
    });
    expect(topicDrivenPrompt).toContain("<visual_canvas_hint>");
  });

  it("rejects Group Chat messages cleanly during manual /compact instead of stranding them in pendingGroupSteers (B7)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-group-compact-"));
    tempDirs.push(tmpDir);
    const store = new LocalStore(path.join(tmpDir, "state.json"));
    const ws = store.addWorkspace(tmpDir);
    const groupThread = store.createGroupThread({
      workspaceId: ws.id,
      title: "压缩并发隔离测试群",
      groupMode: "free",
      groupMaxRounds: 2,
      members: [
        {
          id: ds.participantKey,
          handle: ds.handle,
          role: "架构师",
          agentId: ds.agentId,
          model: ds.model,
        },
        {
          id: gpt.participantKey,
          handle: gpt.handle,
          role: "后端",
          agentId: gpt.agentId,
          model: gpt.model,
        },
      ],
    });
    store.appendTurn(groupThread.id, {
      id: "turn_seed_u1",
      role: "user",
      content: "先讨论一下缓存和会话隔离策略",
      status: "completed",
      startedAt: "2026-12-14T10:00:00.000Z",
      finishedAt: "2026-12-14T10:00:00.000Z",
    });
    store.setProviderSessionId(groupThread.id, ds.agentId, "sess_ds_warm", ds.participantKey, tmpDir);

    const orchestrator = new AgentOrchestrator(store);
    const receivedPrompts: string[] = [];
    let compactStartedResolve!: () => void;
    const compactStarted = new Promise<void>((r) => {
      compactStartedResolve = r;
    });
    let releaseCompact!: () => void;
    const compactGate = new Promise<void>((r) => {
      releaseCompact = r;
    });
    let dshCalls = 0;

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
      pendingGroupSteers: Map<string, unknown>;
    };
    internals.detections = structuredClone(MOCK_DETECTIONS);
    internals.adapters["deepseek-harness"] = {
      id: "deepseek-harness",
      readOnlyEnforcement: "sandbox",
      detect: async () => MOCK_DETECTIONS["deepseek-harness"],
      buildSpawnSpec: async () => ({ command: "mock", args: [], env: {}, preview: "mock dsh" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        dshCalls += 1;
        if (dshCalls === 1) {
          compactStartedResolve();
          await compactGate;
          input.emit({
            type: "text_replace",
            text: "核心结论：已明确缓存隔离方案、接口契约、会话游标边界与关键风险点，后续按模块逐步验证并保持零回归；同时记录了关键文件路径、已完成的改动列表与下一步待验证清单，确保上下文窗口重置后能够无缝续接执行。",
          });
          return { exitCode: 0, aborted: false, commandPreview: "mock compact" };
        }
        receivedPrompts.push(input.prompt);
        input.emit({ type: "session", sessionId: "sess_ds_fresh" });
        input.emit({ type: "text_replace", text: "压缩后正常收到新消息。\n@用户" });
        return { exitCode: 0, aborted: false, commandPreview: "mock dsh" };
      },
    };

    const compactPromise = orchestrator.compactThreadParticipant(
      groupThread.id,
      ds.agentId,
      ds.participantKey,
    );
    await compactStarted;

    // 1. Both normal and interrupt group messages during compaction MUST be rejected without appending a turn or queuing a steer
    const rejectedNormal = await orchestrator.sendMessage({
      threadId: groupThread.id,
      prompt: "压缩期间误发的消息 A",
    });
    expect(rejectedNormal).toEqual({
      ok: false,
      error: "当前会话正在压缩上下文，请稍候再发送。",
    });

    const rejectedInterrupt = await orchestrator.sendMessage({
      threadId: groupThread.id,
      prompt: "压缩期间误发的插话 B",
      interrupt: true,
    });
    expect(rejectedInterrupt).toEqual({
      ok: false,
      error: "当前会话正在压缩上下文，请稍候再发送。",
    });

    const rejectedContinue = await orchestrator.continueGroupChat(groupThread.id);
    expect(rejectedContinue.ok).toBe(false);
    expect(rejectedContinue.error).toContain("正在压缩上下文");

    const rejectedDuplicateCompact = await orchestrator.compactThreadParticipant(
      groupThread.id,
      ds.agentId,
      ds.participantKey,
    );
    expect(rejectedDuplicateCompact.ok).toBe(false);
    expect(rejectedDuplicateCompact.compacted).toBe(false);

    // No stranded user turn and no leaked pendingGroupSteers entry
    expect(store.getThread(groupThread.id)?.turns).toHaveLength(1);
    expect(internals.pendingGroupSteers.has(groupThread.id)).toBe(false);

    releaseCompact();
    const compactRes = await compactPromise;
    expect(compactRes).toEqual({ ok: true, compacted: true });
    expect(orchestrator.isThreadActive(groupThread.id)).toBe(false);

    const afterCompact = store.getThread(groupThread.id)!;
    expect(afterCompact.memberSessionIds?.[ds.participantKey]).toBeUndefined();
    expect(afterCompact.memberPendingCompaction?.[ds.participantKey]).toBe(true);
    expect(afterCompact.memberCompactedSummaries?.[ds.participantKey]).toContain("缓存隔离方案");

    // 2. Subsequent group chat message runs cleanly with zero stale steer contamination
    const finished = new Promise<void>((resolve) => {
      const unsub = orchestrator.subscribe((ev) => {
        if (ev.type === "turn-finished" && ev.threadId === groupThread.id) {
          unsub();
          resolve();
        }
      });
    });
    const nextRes = await orchestrator.sendMessage({
      threadId: groupThread.id,
      prompt: `@${ds.handle} 压缩完成后的正式消息`,
    });
    expect(nextRes.ok).toBe(true);
    await finished;

    expect(receivedPrompts).toHaveLength(1);
    expect(receivedPrompts[0]).toContain("压缩完成后的正式消息");
    expect(receivedPrompts[0]).not.toContain("压缩期间误发的消息 A");
    expect(receivedPrompts[0]).not.toContain("压缩期间误发的插话 B");
  });

  it("returns structured non-compacted results on abort, missing thread, or thread deletion mid-compact (B7)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-compact-edge-"));
    tempDirs.push(tmpDir);
    const store = new LocalStore(path.join(tmpDir, "state.json"));
    const ws = store.addWorkspace(tmpDir);
    const orchestrator = new AgentOrchestrator(store);

    // 1. Non-existent thread
    const missingRes = await orchestrator.compactThreadParticipant("thread_missing", "codex");
    expect(missingRes.ok).toBe(false);
    expect(missingRes.compacted).toBe(false);
    expect(missingRes.error).toContain("不存在");

    // 2. Aborted compaction leaves session intact and reports compacted: false
    const abortThread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(abortThread.id, { model: gpt.model });
    store.setProviderSessionId(abortThread.id, "codex", "sess_keep_me", gpt.participantKey, tmpDir);

    let abortStartedResolve!: () => void;
    const abortStarted = new Promise<void>((r) => {
      abortStartedResolve = r;
    });
    let deleteStartedResolve!: () => void;
    const deleteStarted = new Promise<void>((r) => {
      deleteStartedResolve = r;
    });
    let releaseDeleteCompact!: () => void;
    const deleteCompactGate = new Promise<void>((r) => {
      releaseDeleteCompact = r;
    });
    let codexCalls = 0;

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(MOCK_DETECTIONS);
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => MOCK_DETECTIONS.codex,
      buildSpawnSpec: async () => ({ command: "mock", args: [], env: {}, preview: "mock codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        codexCalls += 1;
        if (codexCalls === 1) {
          abortStartedResolve();
          await new Promise<void>((resolve) => {
            if (input.signal.aborted) resolve();
            else input.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { exitCode: null, aborted: true, commandPreview: "mock codex" };
        }
        deleteStartedResolve();
        await deleteCompactGate;
        input.emit({
          type: "text_replace",
          text: "这段摘要在会话被删除后不应被落盘保存，也不应返回 compacted=true 的假成功状态，确保一致性。",
        });
        return { exitCode: 0, aborted: false, commandPreview: "mock codex" };
      },
    };

    const abortPromise = orchestrator.compactThreadParticipant(
      abortThread.id,
      "codex",
      gpt.participantKey,
    );
    await abortStarted;
    orchestrator.abortThread(abortThread.id);
    const abortRes = await abortPromise;
    expect(abortRes).toEqual({
      ok: false,
      compacted: false,
      error: "上下文压缩已取消。",
    });
    expect(store.getThread(abortThread.id)?.memberSessionIds?.[gpt.participantKey]).toBe("sess_keep_me");
    expect(orchestrator.isThreadActive(abortThread.id)).toBe(false);

    // 3. Thread deleted in store while model summarization is in flight -> re-check skips persistence
    const doomedThread = store.createThread(ws.id, "codex");
    store.updateThreadSettings(doomedThread.id, { model: gpt.model });
    store.setProviderSessionId(doomedThread.id, "codex", "sess_doomed", gpt.participantKey, tmpDir);

    const deletePromise = orchestrator.compactThreadParticipant(
      doomedThread.id,
      "codex",
      gpt.participantKey,
    );
    await deleteStarted;
    store.deleteThread(doomedThread.id);
    releaseDeleteCompact();

    const deleteRes = await deletePromise;
    expect(deleteRes.ok).toBe(false);
    expect(deleteRes.compacted).toBe(false);
    expect(deleteRes.error).toContain("已被删除");
    expect(store.getThread(doomedThread.id)).toBeUndefined();
    expect(orchestrator.isThreadActive(doomedThread.id)).toBe(false);
  });
});
