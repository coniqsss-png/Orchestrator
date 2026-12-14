import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_ASK_USER_CUSTOM_ANSWER_CHARS,
  createInitialAskUserAnswers,
  formatAskUserAnswers,
  getAskUserAnswerCompletion,
  type AskUserBlock,
  type AskUserQuestion,
} from "../shared/askUserBlock";
import type { Turn } from "../shared/types";
import {
  AskUserCard,
  isAskUserSubmitShortcut,
  reconcileAskUserAnswers,
  resolveAskUserMentionHandle,
  resolveRadiogroupArrowIndex,
  toggleAskUserOption,
  updateAskUserCustomText,
} from "../src/components/AskUserCard";
import { CollaborationProcessDrawer } from "../src/components/CollaborationProcessDrawer";
import { MarkdownBlock } from "../src/components/MarkdownBlock";
import { MessageTurn, areMessageTurnPropsEqual } from "../src/components/MessageTurn";
import {
  AskUserSessions,
  EMPTY_ASK_USER_SESSION_STATE,
  MAX_ASK_USER_SESSIONS,
  buildAskUserSessionKey,
  computeTurnsWithSubsequentUserTurn,
  extractThreadIdFromAskUserKey,
  extractTurnIdFromAskUserKey,
} from "../src/lib/askUserSessions";

function makeSampleBlock(overrides: Partial<AskUserBlock> = {}): AskUserBlock {
  return {
    id: "ask_design_1",
    title: "确认实现方向",
    subtitle: "选出你偏好的方案后我将直接动手实施",
    submitLabel: "确认并继续",
    closed: true,
    raw: "{}",
    questions: [
      {
        id: "arch",
        question: "状态管理方案偏好？",
        description: "决定前端表单与跨组件通信方式",
        multiSelect: false,
        allowCustom: true,
        customPlaceholder: "例如：结合 Zustand 或其他方案",
        options: [
          {
            id: "local_store",
            label: "轻量本地 Store",
            description: "零额外依赖，保持 60fps 稳定",
            recommended: true,
          },
          {
            id: "context_only",
            label: "纯 React Context",
            description: "结构简单但需注意重渲染",
          },
        ],
      },
      {
        id: "targets",
        question: "需要优先覆盖哪些交互场景？",
        multiSelect: true,
        allowCustom: false,
        options: [
          { id: "ime", label: "中文输入法兼容" },
          { id: "group", label: "群聊 @成员 定向回复" },
          { id: "streaming", label: "流式占位无闪烁" },
        ],
      },
    ],
    ...overrides,
  };
}

describe("AskUserCard pure state transition helpers", () => {
  const block = makeSampleBlock();
  const singleQ = block.questions[0];
  const multiQ = block.questions[1];

  it("handles single-select radio selection, switching, and deselection without mutating input", () => {
    const initial = createInitialAskUserAnswers(block);
    const snapshot = structuredClone(initial);

    const step1 = toggleAskUserOption(initial, singleQ, "local_store");
    expect(initial).toEqual(snapshot);
    expect(step1.arch.selectedOptionIds).toEqual(["local_store"]);

    const step2 = toggleAskUserOption(step1, singleQ, "context_only");
    expect(step2.arch.selectedOptionIds).toEqual(["context_only"]);

    const step3 = toggleAskUserOption(step2, singleQ, "context_only");
    expect(step3.arch.selectedOptionIds).toEqual([]);
  });

  it("handles multi-select toggling in canonical option order and guards invalid/forbidden IDs", () => {
    const initial = createInitialAskUserAnswers(block);

    const s1 = toggleAskUserOption(initial, multiQ, "streaming");
    const s2 = toggleAskUserOption(s1, multiQ, "ime");
    expect(s2.targets.selectedOptionIds).toEqual(["ime", "streaming"]);

    const s3 = toggleAskUserOption(s2, multiQ, "ime");
    expect(s3.targets.selectedOptionIds).toEqual(["streaming"]);

    // Unknown or prototype-polluting IDs are ignored safely
    expect(toggleAskUserOption(s3, multiQ, "nonexistent")).toBe(s3);
    expect(toggleAskUserOption(s3, multiQ, "__proto__")).toBe(s3);
    const badQuestion: AskUserQuestion = { ...singleQ, id: "constructor" };
    expect(toggleAskUserOption(s3, badQuestion, "local_store")).toBe(s3);
  });

  it("updates custom text when allowed, blocks it when allowCustom is false, and enforces length cap", () => {
    const initial = createInitialAskUserAnswers(block);
    const withSelection = toggleAskUserOption(initial, singleQ, "local_store");

    const updated = updateAskUserCustomText(withSelection, singleQ, "希望同时支持键盘快捷键");
    expect(updated.arch).toEqual({
      selectedOptionIds: ["local_store"],
      customText: "希望同时支持键盘快捷键",
    });

    // Multi-select question explicitly sets allowCustom: false -> unchanged
    expect(updateAskUserCustomText(updated, multiQ, "不应写入")).toBe(updated);

    // Length cap is enforced
    const oversized = "a".repeat(MAX_ASK_USER_CUSTOM_ANSWER_CHARS + 50);
    const capped = updateAskUserCustomText(updated, singleQ, oversized);
    expect(capped.arch.customText).toHaveLength(MAX_ASK_USER_CUSTOM_ANSWER_CHARS);
  });

  it("reconciles prior answers cleanly when block updates and formats group-chat @handle mentions", () => {
    const prevAnswers = updateAskUserCustomText(
      toggleAskUserOption(
        toggleAskUserOption(createInitialAskUserAnswers(block), singleQ, "local_store"),
        multiQ,
        "group",
      ),
      singleQ,
      "优先保证性能",
    );

    const updatedBlock = makeSampleBlock({
      questions: [
        singleQ,
        {
          ...multiQ,
          multiSelect: false,
          options: [
            { id: "group", label: "群聊 @成员 定向回复" },
            { id: "new_opt", label: "新增选项" },
          ],
        },
      ],
    });
    const reconciled = reconcileAskUserAnswers(updatedBlock, {
      ...prevAnswers,
      targets: { selectedOptionIds: ["ime", "group", "streaming"], customText: "ignored" },
    });
    expect(reconciled.arch).toEqual({
      selectedOptionIds: ["local_store"],
      customText: "优先保证性能",
    });
    expect(reconciled.targets).toEqual({
      selectedOptionIds: ["group"],
      customText: "",
    });

    expect(getAskUserAnswerCompletion(updatedBlock, reconciled)).toEqual({
      answeredCount: 2,
      totalCount: 2,
      hasAnyAnswer: true,
      allAnswered: true,
    });

    // Group chat formats with @handle; 1:1 chat omits @handle
    expect(resolveAskUserMentionHandle(true, "claude/opus-4.6")).toBe("claude/opus-4.6");
    expect(resolveAskUserMentionHandle(false, "claude/opus-4.6")).toBeUndefined();

    const groupFormatted = formatAskUserAnswers(updatedBlock, reconciled, {
      mentionHandle: resolveAskUserMentionHandle(true, "claude/opus-4.6"),
    });
    expect(groupFormatted).toContain("@claude/opus-4.6 以下是关于「确认实现方向」的补充确认：");
    expect(groupFormatted).toContain("轻量本地 Store（补充：优先保证性能）");
    expect(groupFormatted).toContain("群聊 @成员 定向回复");

    const directFormatted = formatAskUserAnswers(updatedBlock, reconciled, {
      mentionHandle: resolveAskUserMentionHandle(false, "claude/opus-4.6"),
    });
    expect(directFormatted.startsWith("以下是关于「确认实现方向」的补充确认：")).toBe(true);
  });
});

describe("AskUserCard SSR rendering", () => {
  it("renders quiet streaming placeholder without raw partial JSON when block is unclosed", () => {
    const streamingBlock: AskUserBlock = {
      id: "ask_stream",
      title: "需求澄清",
      questions: [],
      closed: false,
      raw: '{"title":"需求澄清","questions":[{"id":"q1"',
    };

    const html = renderToStaticMarkup(
      createElement(AskUserCard, {
        block: streamingBlock,
        onSubmitReply: async () => true,
        onFillReply: () => {},
      }),
    );

    expect(html).toContain("AI 正在整理提问卡片…");
    expect(html).toContain("需求澄清");
    expect(html).not.toContain('"questions"');
    expect(html).not.toContain("发送回答");
  });

  it("renders single/multi-select options, recommended badge, conditional custom input, and group mention hint", () => {
    const html = renderToStaticMarkup(
      createElement(AskUserCard, {
        block: makeSampleBlock(),
        isGroupChat: true,
        memberHandle: "codex/gpt-5.4",
        disabledActions: false,
        onSubmitReply: async () => true,
        onFillReply: () => {},
      }),
    );

    expect(html).toContain("确认实现方向");
    expect(html).toContain("选出你偏好的方案后我将直接动手实施");
    expect(html).toContain("已答 0 / 2");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('role="radio"');
    expect(html).toContain('role="group"');
    expect(html).toContain('role="checkbox"');
    expect(html).toContain("多选");
    expect(html).toContain("推荐");
    expect(html).toContain("轻量本地 Store");
    expect(html).toContain("零额外依赖，保持 60fps 稳定");
    expect(html).toContain('placeholder="例如：结合 Zustand 或其他方案"');
    // Only 1 custom input rendered (second question has allowCustom: false)
    expect(html.match(/<input /g)?.length).toBe(1);
    expect(html).toContain("回答将自动 @codex/gpt-5.4");
    expect(html).toContain("填入输入框");
    expect(html).toContain("确认并继续");
  });
});

describe("MarkdownBlock ask-user integration", () => {
  it("renders valid ask-user cards alongside regular markdown, code blocks, and visual blocks", () => {
    const markdown = [
      "在动手实现前，先确认以下细节：",
      "",
      "```ask-user",
      JSON.stringify({
        title: "快速确认",
        questions: [
          {
            id: "mode",
            question: "目标平台是？",
            options: [
              { id: "mac", label: "macOS 桌面端", recommended: true },
              { id: "web", label: "Web 浏览器" },
            ],
          },
        ],
      }),
      "```",
      "",
      "```mindmap",
      "# 架构总览",
      "## 前端",
      "- AskUserCard",
      "```",
      "",
      "```ts",
      "const ready = true;",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: markdown,
        turnId: "turn_1",
        memberHandle: "claude/opus-4.6",
        isGroupChat: true,
        onSubmitAskUserReply: async () => true,
        onFillAskUserReply: () => {},
      }),
    );

    expect(html).toContain("在动手实现前，先确认以下细节：");
    expect(html).toContain("快速确认");
    expect(html).toContain("macOS 桌面端");
    expect(html).toContain("推荐");
    expect(html).toContain("回答将自动 @claude/opus-4.6");
    expect(html).toContain("架构总览");
    expect(html).toContain("const");
    expect(html).toContain("ready");
  });

  it("renders streaming placeholder for unclosed ask-user fence and falls back to code block for invalid closed JSON", () => {
    const streamingMd = '准备提问：\n\n```ask-user\n{"title":"范围确认","questions":[{"id":';
    const streamingHtml = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: streamingMd,
        turnId: "turn_stream",
      }),
    );
    expect(streamingHtml).toContain("AI 正在整理提问卡片…");
    expect(streamingHtml).toContain("范围确认");
    expect(streamingHtml).not.toContain('{"title"');

    const invalidClosedMd = "示例：\n\n```ask-user\n{not-valid-json}\n```\n\n继续说明。";
    const fallbackHtml = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: invalidClosedMd,
        turnId: "turn_invalid",
      }),
    );
    expect(fallbackHtml).toContain("ask-user");
    expect(fallbackHtml.replace(/<[^>]+>/g, "")).toContain("{not-valid-json}");
    expect(fallbackHtml).toContain("<pre");
    expect(fallbackHtml).toContain("继续说明。");
    expect(fallbackHtml).not.toContain("需要确认几个细节");
    expect(fallbackHtml).not.toContain("发送回答");
  });
});

function makeTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: "turn_1",
    role: "assistant",
    agentId: "claude-code",
    model: "claude-opus-4-6",
    memberHandle: "claude/opus-4.6",
    content: "",
    status: "completed",
    startedAt: "2026-01-01T00:00:00Z",
    finishedAt: "2026-01-01T00:00:02Z",
    ...overrides,
  };
}

describe("AskUserSessions store & historical turn detection (F10)", () => {
  it("returns a stable frozen empty singleton for unknown/empty keys and builds/parses canonical keys", () => {
    const store = new AskUserSessions();
    const key = buildAskUserSessionKey("thread-1", "turn-2", "ask_design_1");
    expect(key).toBe("thread-1:turn-2:ask_design_1");
    expect(extractThreadIdFromAskUserKey(key)).toBe("thread-1");
    expect(extractTurnIdFromAskUserKey(key)).toBe("turn-2");

    expect(store.get(key)).toBe(EMPTY_ASK_USER_SESSION_STATE);
    expect(store.get("")).toBe(EMPTY_ASK_USER_SESSION_STATE);
    expect(store.get("thread-2:turn-1:ask_1")).toBe(store.get(key));
    expect(store.size).toBe(0);
    expect(store.has(key)).toBe(false);
  });

  it("persists draft answers, submitted state, and expand/collapse across unmounts while skipping no-op notifications", () => {
    const store = new AskUserSessions();
    const key = buildAskUserSessionKey("thread-a", "turn-a1", "ask_design_1");
    const listener = vi.fn();

    const unsub1 = store.subscribe(key, listener);
    const mutableInput = {
      arch: { selectedOptionIds: ["local_store"], customText: "优先 60fps" },
      __proto__: { selectedOptionIds: ["evil"], customText: "bad" },
    };
    store.setAnswers(key, mutableInput);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.size).toBe(1);

    // Mutating caller's input after writing must not corrupt stored snapshot
    mutableInput.arch.selectedOptionIds.push("mutated");
    expect(store.get(key).answers.arch.selectedOptionIds).toEqual(["local_store"]);
    expect(Object.prototype.hasOwnProperty.call(store.get(key).answers, "__proto__")).toBe(false);

    // Structurally identical write is a no-op (keeps referential stability for useSyncExternalStore)
    const snapBefore = store.get(key);
    store.setAnswers(key, {
      arch: { selectedOptionIds: ["local_store"], customText: "优先 60fps" },
      targets: { selectedOptionIds: [], customText: "" },
    });
    expect(store.get(key)).toBe(snapBefore);
    expect(listener).toHaveBeenCalledTimes(1);

    // Simulate thread switch / CollaborationProcessDrawer collapse (unmount)
    unsub1();
    expect(store.get(key)).toEqual({
      answers: {
        arch: { selectedOptionIds: ["local_store"], customText: "优先 60fps" },
      },
      submitted: false,
      expanded: false,
    });

    // Simulate remount -> submit -> unmount -> reopen for edit -> collapse
    const listener2 = vi.fn();
    const unsub2 = store.subscribe(key, listener2);
    store.markSubmitted(key);
    expect(listener2).toHaveBeenCalledTimes(1);
    expect(store.get(key).submitted).toBe(true);
    expect(store.get(key).expanded).toBe(false);
    unsub2();

    // Still submitted after unmount
    expect(store.get(key).submitted).toBe(true);
    expect(store.get(key).answers.arch.selectedOptionIds).toEqual(["local_store"]);

    // Reopen for edit keeps answers, clears submitted, sets expanded: true
    store.reopenForEdit(key);
    expect(store.get(key)).toEqual({
      answers: {
        arch: { selectedOptionIds: ["local_store"], customText: "优先 60fps" },
      },
      submitted: false,
      expanded: true,
    });

    // Collapsing back preserves non-empty draft answers
    store.setExpanded(key, false);
    expect(store.get(key).expanded).toBe(false);
    expect(store.get(key).answers.arch.customText).toBe("优先 60fps");

    // Clearing all answers when not submitted & not expanded prunes the entry cleanly
    store.setAnswers(key, { arch: { selectedOptionIds: [], customText: "" } });
    expect(store.has(key)).toBe(false);
    expect(store.size).toBe(0);
    expect(store.get(key)).toBe(EMPTY_ASK_USER_SESSION_STATE);
  });

  it("prunes sessions on thread deletion, workspace removal, and turn truncation without disturbing surviving entries", () => {
    const store = new AskUserSessions();
    const kWs1T1A = buildAskUserSessionKey("ws1-t1", "turn-1", "ask_1");
    const kWs1T1B = buildAskUserSessionKey("ws1-t1", "turn-2", "ask_1");
    const kWs1T2 = buildAskUserSessionKey("ws1-t2", "turn-1", "ask_1");
    const kWs2T1Old = buildAskUserSessionKey("ws2-t1", "turn-1", "ask_1");
    const kWs2T1Trunc = buildAskUserSessionKey("ws2-t1", "turn-3", "ask_1");

    const deletedListener = vi.fn();
    const survivingListener = vi.fn();
    const unsubDeleted = store.subscribe(kWs1T1A, deletedListener);
    const unsubSurviving = store.subscribe(kWs2T1Old, survivingListener);

    store.setAnswers(kWs1T1A, { q1: { selectedOptionIds: ["a"], customText: "" } });
    store.markSubmitted(kWs1T1B, { q1: { selectedOptionIds: ["b"], customText: "" } });
    store.setExpanded(kWs1T2, true);
    store.setAnswers(kWs2T1Old, { q1: { selectedOptionIds: ["c"], customText: "" } });
    store.setAnswers(kWs2T1Trunc, { q1: { selectedOptionIds: ["d"], customText: "" } });
    expect(store.size).toBe(5);

    // 1. Delete single thread
    expect(store.deleteThread("ws1-t1")).toBe(2);
    expect(store.deleteThread("ws1-t1")).toBe(0);
    expect(store.has(kWs1T1A)).toBe(false);
    expect(store.has(kWs1T1B)).toBe(false);
    expect(deletedListener).toHaveBeenCalledTimes(2); // setAnswers + deleteThread
    expect(store.has(kWs1T2)).toBe(true);

    // 2. Remove workspace -> retainOnlyThreads keeps only surviving threads
    expect(store.retainOnlyThreads(["ws2-t1", "ws2-t2"])).toBe(1);
    expect(store.has(kWs1T2)).toBe(false);
    expect(store.has(kWs2T1Old)).toBe(true);
    expect(store.has(kWs2T1Trunc)).toBe(true);

    // 3. Retry / edit-and-resend truncates turn-3 in ws2-t1 while keeping turn-1
    expect(store.retainOnlyThreadTurns("ws2-t1", ["turn-1", "turn-2"])).toBe(1);
    expect(store.has(kWs2T1Trunc)).toBe(false);
    expect(store.has(kWs2T1Old)).toBe(true);
    expect(survivingListener).toHaveBeenCalledTimes(1); // only its own setAnswers

    unsubDeleted();
    unsubSurviving();
  });

  it("detects turns followed by a subsequent user turn accurately", () => {
    expect(computeTurnsWithSubsequentUserTurn([]).size).toBe(0);

    const activeExchange = [
      makeTurn({ id: "u1", role: "user" }),
      makeTurn({ id: "a1", role: "assistant" }),
      makeTurn({ id: "a2", role: "assistant" }),
    ];
    expect(computeTurnsWithSubsequentUserTurn(activeExchange).size).toBe(0);

    const multiExchange = [
      ...activeExchange,
      makeTurn({ id: "u2", role: "user" }),
      makeTurn({ id: "a3", role: "assistant" }),
    ];
    const historicalSet = computeTurnsWithSubsequentUserTurn(multiExchange);
    expect(historicalSet.has("u1")).toBe(true);
    expect(historicalSet.has("a1")).toBe(true);
    expect(historicalSet.has("a2")).toBe(true);
    expect(historicalSet.has("u2")).toBe(false);
    expect(historicalSet.has("a3")).toBe(false);
  });
});

describe("AskUserCard persistence & historical answered-card SSR rendering (F10)", () => {
  it("restores persisted draft answers and submitted summaries across remounts", () => {
    const store = new AskUserSessions();
    const block = makeSampleBlock();
    const sessionKey = buildAskUserSessionKey("thread-1", "turn-1", block.id);

    store.setAnswers(sessionKey, {
      arch: { selectedOptionIds: ["local_store"], customText: "希望保留热更新" },
      targets: { selectedOptionIds: ["ime", "group"], customText: "" },
    });

    // Mount 1 & Mount 2 (simulating thread switch or drawer collapse/expand remount)
    const draftHtml1 = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey,
        sessionStore: store,
        onSubmitReply: async () => true,
        onFillReply: () => {},
      }),
    );
    const draftHtml2 = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey,
        sessionStore: store,
        onSubmitReply: async () => true,
        onFillReply: () => {},
      }),
    );

    expect(draftHtml1).toBe(draftHtml2);
    expect(draftHtml1).toContain("已答 2 / 2");
    expect(draftHtml1).toContain('aria-checked="true"');
    expect(draftHtml1).toContain('value="希望保留热更新"');

    // Submitted summary persists across remounts even when hasSubsequentUserTurn is true
    store.markSubmitted(sessionKey);
    const submittedHtml = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey,
        sessionStore: store,
        hasSubsequentUserTurn: true,
        onSubmitReply: async () => true,
      }),
    );

    expect(submittedHtml).toContain("已发送 · 2/2");
    expect(submittedHtml).toContain("修改并重答");
    expect(submittedHtml).toContain("轻量本地 Store（补充：希望保留热更新）");
    expect(submittedHtml).toContain("中文输入法兼容、群聊 @成员 定向回复");
    expect(submittedHtml).not.toContain("已回复 · 展开修改");
  });

  it("renders historical answered cards compactly as '已回复 · 展开修改' and supports expand/collapse with draft preservation", () => {
    const store = new AskUserSessions();
    const block = makeSampleBlock();
    const sessionKey = buildAskUserSessionKey("thread-hist", "turn-old", block.id);

    // 1. Fresh store (e.g. after app restart) + hasSubsequentUserTurn=true -> compact collapsed banner
    const collapsedHtml = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey,
        sessionStore: store,
        hasSubsequentUserTurn: true,
        onSubmitReply: async () => true,
        onFillReply: () => {},
      }),
    );
    expect(collapsedHtml).toContain("确认实现方向");
    expect(collapsedHtml).toContain("2 个问题");
    expect(collapsedHtml).toContain("已回复 · 展开修改");
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('role="radiogroup"');
    expect(collapsedHtml).not.toContain("确认并继续");
    expect(collapsedHtml).not.toContain("填入输入框");

    // 2. Expand historical card -> full interactive form + "收起" button
    store.setExpanded(sessionKey, true);
    store.setAnswers(sessionKey, {
      arch: { selectedOptionIds: ["context_only"], customText: "" },
    });
    const expandedHtml = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey,
        sessionStore: store,
        hasSubsequentUserTurn: true,
        onSubmitReply: async () => true,
        onFillReply: () => {},
      }),
    );
    expect(expandedHtml).toContain('role="radiogroup"');
    expect(expandedHtml).toContain("已答 1 / 2");
    expect(expandedHtml).toContain("收起");
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("确认并继续");

    // 3. Collapse again while holding unsent draft -> shows compact banner + draft pill
    store.setExpanded(sessionKey, false);
    const reCollapsedHtml = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey,
        sessionStore: store,
        hasSubsequentUserTurn: true,
        onSubmitReply: async () => true,
      }),
    );
    expect(reCollapsedHtml).toContain("已回复 · 展开修改");
    expect(reCollapsedHtml).toContain("草稿 1/2");
    expect(reCollapsedHtml).not.toContain('role="radiogroup"');
  });

  it("wires AskUserSessions & hasSubsequentUserTurn through MarkdownBlock, MessageTurn, and CollaborationProcessDrawer while keeping memo equality intact", () => {
    const store = new AskUserSessions();
    const askMarkdown = [
      "请先确认：",
      "",
      "```ask-user",
      JSON.stringify({
        id: "dup_block",
        title: "第一组确认",
        questions: [
          {
            id: "q1",
            question: "方案 A/B？",
            options: [
              { id: "a", label: "方案 A" },
              { id: "b", label: "方案 B" },
            ],
          },
        ],
      }),
      "```",
      "",
      "```ask-user",
      JSON.stringify({
        id: "dup_block",
        title: "第二组确认",
        questions: [
          {
            id: "q2",
            question: "是否同步更新文档？",
            options: [
              { id: "yes", label: "同步更新" },
              { id: "no", label: "暂不更新" },
            ],
          },
        ],
      }),
      "```",
    ].join("\n");

    // Pre-populate distinct session keys for both blocks in the same turn (duplicate IDs disambiguated cleanly)
    const key1 = buildAskUserSessionKey("thread-m", "turn-m1", "dup_block");
    const key2 = buildAskUserSessionKey("thread-m", "turn-m1", "dup_block_2");
    store.markSubmitted(key1, { q1: { selectedOptionIds: ["a"], customText: "" } });
    store.setAnswers(key2, { q2: { selectedOptionIds: ["yes"], customText: "" } });

    const mdHtml = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: askMarkdown,
        threadId: "thread-m",
        turnId: "turn-m1",
        askUserSessions: store,
        hasSubsequentUserTurn: false,
        onSubmitAskUserReply: async () => true,
      }),
    );
    expect(mdHtml).toContain("已发送 · 1/1");
    expect(mdHtml).toContain("方案 A");
    expect(mdHtml).toContain("第二组确认");
    expect(mdHtml).toContain("已答 1 / 1");

    // CollaborationProcessDrawer -> MessageTurn -> MarkdownBlock -> AskUserCard (historical collapsed)
    const drawerTurn = makeTurn({
      id: "turn-drawer-1",
      content: [
        "```ask-user",
        JSON.stringify({
          id: "drawer_ask",
          title: "协作中确认",
          questions: [
            {
              id: "scope",
              question: "范围？",
              options: [{ id: "small", label: "小步快跑" }],
            },
          ],
        }),
        "```",
      ].join("\n"),
    });
    const drawerHtml = renderToStaticMarkup(
      createElement(CollaborationProcessDrawer, {
        turns: [drawerTurn],
        threadId: "thread-m",
        defaultExpanded: true,
        hasSubsequentUserTurn: true,
        askUserSessions: store,
        onSubmitAskUserReply: async () => true,
      }),
    );
    expect(drawerHtml).toContain("协作中确认");
    expect(drawerHtml).toContain("已回复 · 展开修改");
    expect(drawerHtml).not.toContain('role="radiogroup"');

    // MessageTurn memo comparator preserves 60fps stability and detects F10 prop changes
    const baseProps = {
      turn: drawerTurn,
      threadId: "thread-m",
      hasSubsequentUserTurn: false,
      askUserSessions: store,
    };
    expect(areMessageTurnPropsEqual(baseProps, { ...baseProps })).toBe(true);
    expect(
      areMessageTurnPropsEqual(baseProps, { ...baseProps, hasSubsequentUserTurn: true }),
    ).toBe(false);
    expect(areMessageTurnPropsEqual(baseProps, { ...baseProps, threadId: "thread-other" })).toBe(
      false,
    );
    expect(
      areMessageTurnPropsEqual(baseProps, {
        ...baseProps,
        askUserSessions: new AskUserSessions(),
      }),
    ).toBe(false);

    // Standalone MessageTurn with active draft restores selection cleanly
    const standaloneKey = buildAskUserSessionKey("thread-m", "turn-drawer-1", "drawer_ask");
    store.setAnswers(standaloneKey, { scope: { selectedOptionIds: ["small"], customText: "" } });
    const turnHtml = renderToStaticMarkup(
      createElement(MessageTurn, {
        turn: drawerTurn,
        threadId: "thread-m",
        hasSubsequentUserTurn: false,
        askUserSessions: store,
        onSubmitAskUserReply: async () => true,
      }),
    );
    expect(turnHtml).toContain("已答 1 / 1");
    expect(turnHtml).toContain('aria-checked="true"');
  });

  it("supports card-level Cmd/Ctrl+Enter submission (IME-safe), WAI-ARIA radiogroup arrow keys, and roving tabIndex (F26)", () => {
    expect(isAskUserSubmitShortcut({ key: "Enter", metaKey: true })).toBe(true);
    expect(isAskUserSubmitShortcut({ key: "Enter", ctrlKey: true })).toBe(true);
    expect(isAskUserSubmitShortcut({ key: "Enter" })).toBe(false);
    expect(isAskUserSubmitShortcut({ key: "Enter", metaKey: true, isComposing: true })).toBe(false);
    expect(isAskUserSubmitShortcut({ key: "Enter", metaKey: true, keyCode: 229 })).toBe(false);

    // Radiogroup arrow-key wrap-around + Home/End
    expect(resolveRadiogroupArrowIndex(0, 3, "ArrowDown")).toBe(1);
    expect(resolveRadiogroupArrowIndex(2, 3, "ArrowRight")).toBe(0);
    expect(resolveRadiogroupArrowIndex(0, 3, "ArrowUp")).toBe(2);
    expect(resolveRadiogroupArrowIndex(1, 3, "ArrowLeft")).toBe(0);
    expect(resolveRadiogroupArrowIndex(2, 3, "Home")).toBe(0);
    expect(resolveRadiogroupArrowIndex(0, 3, "End")).toBe(2);
    expect(resolveRadiogroupArrowIndex(0, 3, "Tab")).toBeNull();
    expect(resolveRadiogroupArrowIndex(0, 0, "ArrowDown")).toBeNull();

    // Roving tabIndex in SSR: checked radio has tabIndex=0, unchecked sibling has tabIndex=-1
    const block = makeSampleBlock({
      questions: [
        {
          id: "q1",
          question: "选择引擎",
          allowCustom: false,
          options: [
            { id: "opt1", label: "选项一" },
            { id: "opt2", label: "选项二" },
          ],
        },
      ],
    });
    const store = new AskUserSessions();
    const key = buildAskUserSessionKey("th-kbd", "t-1", block.id);
    store.setAnswers(key, { q1: { selectedOptionIds: ["opt2"], customText: "" } });
    const html = renderToStaticMarkup(
      createElement(AskUserCard, {
        block,
        sessionKey: key,
        sessionStore: store,
        onSubmitReply: async () => true,
      }),
    );
    expect(html).toContain('role="radio" aria-checked="false" tabindex="-1"');
    expect(html).toContain('role="radio" aria-checked="true" tabindex="0"');
  });

  it("enforces bounded LRU eviction in AskUserSessions while protecting actively subscribed keys (F26)", () => {
    expect(MAX_ASK_USER_SESSIONS).toBe(200);
    const store = new AskUserSessions(3);
    const k1 = buildAskUserSessionKey("th-1", "t-1", "a1");
    const k2 = buildAskUserSessionKey("th-2", "t-1", "a2");
    const k3 = buildAskUserSessionKey("th-3", "t-1", "a3");
    const k4 = buildAskUserSessionKey("th-4", "t-1", "a4");
    const k5 = buildAskUserSessionKey("th-5", "t-1", "a5");

    // Subscribe to k1 so it stays protected as a mounted card
    const unsubK1 = store.subscribe(k1, () => {});
    store.setAnswers(k1, { q: { selectedOptionIds: ["a"], customText: "" } });
    store.setAnswers(k2, { q: { selectedOptionIds: ["b"], customText: "" } });
    store.setAnswers(k3, { q: { selectedOptionIds: ["c"], customText: "" } });
    expect(store.size).toBe(3);

    // Touch k2 so k3 becomes oldest unsubscribed entry
    store.setAnswers(k2, { q: { selectedOptionIds: ["b"], customText: "" } });

    // Adding k4 must keep mounted k1 and recently-touched k2, evicting k3
    store.setAnswers(k4, { q: { selectedOptionIds: ["d"], customText: "" } });
    expect(store.size).toBe(3);
    expect(store.has(k1)).toBe(true);
    expect(store.has(k2)).toBe(true);
    expect(store.has(k3)).toBe(false);
    expect(store.has(k4)).toBe(true);

    // Adding k5 evicts k2 (next oldest unsubscribed) while keeping mounted k1
    store.setAnswers(k5, { q: { selectedOptionIds: ["e"], customText: "" } });
    expect(store.size).toBe(3);
    expect(store.has(k1)).toBe(true);
    expect(store.has(k2)).toBe(false);
    expect(store.has(k4)).toBe(true);
    expect(store.has(k5)).toBe(true);

    unsubK1();
  });
});
