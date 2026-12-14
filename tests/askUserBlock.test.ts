import { describe, expect, it } from "vitest";
import {
  createInitialAskUserAnswers,
  extractAskUserBlocksFromMarkdown,
  formatAskUserAnswers,
  getAskUserAnswerCompletion,
  isAskUserFenceLanguage,
  MAX_ASK_USER_OPTIONS,
  MAX_ASK_USER_QUESTIONS,
  MAX_ASK_USER_RAW_CHARS,
  parseAskUserBlock,
  splitMarkdownWithAskUserBlocks,
  type AskUserAnswerMap,
} from "../shared/askUserBlock";

describe("shared/askUserBlock protocol parser & formatter", () => {
  it("recognizes ask-user fence language aliases case-insensitively", () => {
    expect(isAskUserFenceLanguage("ask-user")).toBe(true);
    expect(isAskUserFenceLanguage("ask_user")).toBe(true);
    expect(isAskUserFenceLanguage("questions")).toBe(true);
    expect(isAskUserFenceLanguage("ASK-USER title=demo")).toBe(true);
    expect(isAskUserFenceLanguage("json")).toBe(false);
    expect(isAskUserFenceLanguage("mindmap")).toBe(false);
    expect(isAskUserFenceLanguage("")).toBe(false);
  });

  it("parses valid ask-user JSON blocks, handles streaming unclosed JSON, and falls back safely on invalid closed JSON", () => {
    const validJson = JSON.stringify({
      id: "clarify-1",
      title: "确认项目细节",
      subtitle: "选择最贴近你的目标方向",
      submitLabel: "确认并开始",
      questions: [
        {
          id: "scope",
          question: "本次优先交付哪部分？",
          description: "帮助我们控制改动范围",
          multiSelect: false,
          allowCustom: true,
          customPlaceholder: "输入其他范围…",
          options: [
            { id: "mvp", label: "核心 MVP", description: "最快上线", recommended: true },
            { id: "full", label: "完整版" },
          ],
        },
        {
          id: "platforms",
          question: "需要支持哪些平台？",
          multiSelect: true,
          options: [
            { id: "mac", label: "macOS", recommended: true },
            { id: "win", label: "Windows" },
            { id: "web", label: "Web" },
          ],
        },
      ],
    });

    const parsed = parseAskUserBlock(validJson, true);
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe("clarify-1");
    expect(parsed?.title).toBe("确认项目细节");
    expect(parsed?.submitLabel).toBe("确认并开始");
    expect(parsed?.closed).toBe(true);
    expect(parsed?.questions).toHaveLength(2);
    expect(parsed?.questions[0].options[0].recommended).toBe(true);
    expect(parsed?.questions[1].multiSelect).toBe(true);

    // Streaming unclosed partial JSON yields a safe streaming placeholder (extracting partial title)
    const streaming = parseAskUserBlock('{\n  "title": "需求访谈",\n  "questions": [ { "id": "q1"', false);
    expect(streaming).not.toBeNull();
    expect(streaming?.closed).toBe(false);
    expect(streaming?.title).toBe("需求访谈");
    expect(streaming?.questions).toEqual([]);

    // Closed invalid JSON or empty questions returns null so Markdown falls back to a normal code block
    expect(parseAskUserBlock("{ broken json", true)).toBeNull();
    expect(parseAskUserBlock('{"title":"Empty","questions":[]}', true)).toBeNull();
    expect(parseAskUserBlock("   ", true)).toBeNull();
  });

  it("enforces bounds, sanitizes prototype-chain keys, and deduplicates question/option IDs", () => {
    const manyQuestions = Array.from({ length: 14 }, (_, qi) => ({
      id: qi === 0 ? "__proto__" : qi === 1 ? "constructor" : qi === 2 ? "dup" : qi === 3 ? "dup" : `q${qi}`,
      question: `Question ${qi + 1} ${"x".repeat(400)}`,
      options: Array.from({ length: 12 }, (__, oi) => ({
        id: oi === 0 ? "prototype" : oi === 1 ? "same" : oi === 2 ? "same" : `o${oi}`,
        label: `Option ${oi + 1}`,
      })),
    }));

    const parsed = parseAskUserBlock(
      JSON.stringify({ id: "__proto__", questions: manyQuestions }),
      true,
      "fallback_card",
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.id).toBe("fallback_card");
    expect(parsed?.questions).toHaveLength(MAX_ASK_USER_QUESTIONS);

    for (const q of parsed!.questions) {
      expect(["__proto__", "constructor", "prototype"]).not.toContain(q.id);
      expect(q.options).toHaveLength(MAX_ASK_USER_OPTIONS);
      expect(q.question.length).toBeLessThanOrEqual(320);
      const optIds = q.options.map((o) => o.id);
      expect(new Set(optIds).size).toBe(optIds.length);
      for (const oid of optIds) {
        expect(["__proto__", "constructor", "prototype"]).not.toContain(oid);
      }
    }
    const qIds = parsed!.questions.map((q) => q.id);
    expect(new Set(qIds).size).toBe(qIds.length);
    expect(qIds).toContain("dup");
    expect(qIds).toContain("dup_2");

    // Oversized raw block is rejected cleanly
    expect(parseAskUserBlock(" ".repeat(MAX_ASK_USER_RAW_CHARS + 10), true)).toBeNull();
    expect(parseAskUserBlock(" ".repeat(MAX_ASK_USER_RAW_CHARS + 10), false)).toBeNull();
  });

  it("splits Markdown with ask-user blocks while preserving surrounding text, nested outer fences, streaming cards, and invalid-JSON code fallback", () => {
    const markdown = [
      "在动代码前先确认两点：",
      "",
      "```ask_user",
      JSON.stringify({
        title: "架构确认",
        questions: [
          { id: "db", question: "首选存储？", options: [{ id: "sqlite", label: "SQLite" }] },
        ],
      }),
      "```",
      "",
      "下面是一个合法文档示例（用 4 反引号包裹，不应被解析为卡片）：",
      "",
      "````markdown",
      "```ask-user",
      '{"questions":[{"id":"ex","question":"示例","options":[{"id":"a","label":"A"}]}]}',
      "```",
      "````",
      "",
      "下面是一个坏 JSON 的 ask-user 块（应退化为普通代码块）：",
      "",
      "```questions",
      "{ not valid json",
      "```",
    ].join("\n");

    const segments = splitMarkdownWithAskUserBlocks(markdown);
    expect(segments.filter((s) => s.type === "ask-user")).toHaveLength(1);

    const blocks = extractAskUserBlocksFromMarkdown(markdown);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].title).toBe("架构确认");

    // Fallback invalid fence and outer 4-backtick example remain verbatim in markdown segments
    const joinedMd = segments
      .filter((s): s is Extract<typeof s, { type: "markdown" }> => s.type === "markdown")
      .map((s) => s.content)
      .join("\n");
    expect(joinedMd).toContain("在动代码前先确认两点：");
    expect(joinedMd).toContain("````markdown");
    expect(joinedMd).toContain("{ not valid json");

    // Trailing unclosed streaming fence yields a streaming ask-user segment
    const streamingSegments = splitMarkdownWithAskUserBlocks(
      '正在整理问题：\n\n```ask-user\n{"title":"正在生成"',
    );
    expect(streamingSegments).toHaveLength(2);
    expect(streamingSegments[1].type).toBe("ask-user");
    if (streamingSegments[1].type === "ask-user") {
      expect(streamingSegments[1].block.closed).toBe(false);
      expect(streamingSegments[1].block.title).toBe("正在生成");
    }
  });

  it("formats single-select, multi-select, custom answers, and group-chat @mentionHandle cleanly", () => {
    const block = parseAskUserBlock(
      JSON.stringify({
        title: "交互方案确认",
        questions: [
          {
            id: "style",
            question: "视觉风格偏好？",
            multiSelect: false,
            allowCustom: false,
            options: [
              { id: "min", label: "极简浅色", recommended: true },
              { id: "pro", label: "专业高密度" },
            ],
          },
          {
            id: "features",
            question: "需要哪些能力？",
            multiSelect: true,
            allowCustom: true,
            options: [
              { id: "kbd", label: "快捷键" },
              { id: "export", label: "导出 Markdown" },
            ],
          },
          {
            id: "extra",
            question: "还有其他想法吗？",
            allowCustom: true,
            options: [],
          },
        ],
      }),
      true,
    )!;

    const initial = createInitialAskUserAnswers(block);
    expect(getAskUserAnswerCompletion(block, initial)).toEqual({
      answeredCount: 0,
      totalCount: 3,
      hasAnyAnswer: false,
      allAnswered: false,
    });
    expect(formatAskUserAnswers(block, initial)).toBe("");

    const answers: AskUserAnswerMap = {
      // Single-select should clamp to first valid option and ignore customText when allowCustom: false
      style: { selectedOptionIds: ["min", "pro"], customText: "ignored custom" },
      features: { selectedOptionIds: ["kbd", "export", "nonexistent"], customText: "支持中文 IME" },
      extra: { selectedOptionIds: [], customText: "保持 60fps 流畅" },
    };

    expect(getAskUserAnswerCompletion(block, answers)).toEqual({
      answeredCount: 3,
      totalCount: 3,
      hasAnyAnswer: true,
      allAnswered: true,
    });

    const formatted = formatAskUserAnswers(block, answers, { mentionHandle: "@codex" });
    expect(formatted).toBe(
      [
        "@codex 以下是关于「交互方案确认」的补充确认：",
        "",
        "1. **视觉风格偏好？**：极简浅色",
        "2. **需要哪些能力？**：快捷键、导出 Markdown（补充：支持中文 IME）",
        "3. **还有其他想法吗？**：保持 60fps 流畅",
      ].join("\n"),
    );

    // Without mentionHandle or title
    const untitled = parseAskUserBlock(
      JSON.stringify({
        questions: [{ id: "q1", question: "继续吗？", options: [{ id: "yes", label: "继续" }] }],
      }),
      true,
    )!;
    expect(formatAskUserAnswers(untitled, { q1: { selectedOptionIds: ["yes"] } })).toBe(
      "以下是我的选择与补充说明：\n\n1. **继续吗？**：继续",
    );
  });

  it("strips leading UTF-8 BOM (\\uFEFF) cleanly before parsing ask-user JSON (F26)", () => {
    const bomJson = `\uFEFF${JSON.stringify({
      id: "bom_card",
      title: "BOM 测试",
      questions: [
        {
          id: "q1",
          question: "选择部署方式？",
          options: [
            { id: "docker", label: "Docker" },
            { id: "native", label: "原生进程" },
          ],
        },
      ],
    })}`;
    const parsed = parseAskUserBlock(bomJson, true);
    expect(parsed).not.toBeNull();
    expect(parsed!.id).toBe("bom_card");
    expect(parsed!.title).toBe("BOM 测试");
    expect(parsed!.questions).toHaveLength(1);

    // Partial streaming JSON with BOM still extracts partial title cleanly
    const streamingBom = parseAskUserBlock('\uFEFF{"title": "流式 BOM 标题"', false);
    expect(streamingBom).not.toBeNull();
    expect(streamingBom!.closed).toBe(false);
    expect(streamingBom!.title).toBe("流式 BOM 标题");
  });
});
