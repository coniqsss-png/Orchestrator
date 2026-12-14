import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MAX_ASK_USER_CUSTOM_ANSWER_CHARS,
  createInitialAskUserAnswers,
  formatAskUserAnswers,
  getAskUserAnswerCompletion,
  type AskUserBlock,
  type AskUserQuestion,
} from "../shared/askUserBlock";
import {
  AskUserCard,
  reconcileAskUserAnswers,
  resolveAskUserMentionHandle,
  toggleAskUserOption,
  updateAskUserCustomText,
} from "../src/components/AskUserCard";
import { MarkdownBlock } from "../src/components/MarkdownBlock";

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
