import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { splitMarkdownWithAskUserBlocks } from "../shared/askUserBlock";
import { MarkdownBlock, resolveMarkdownRenderPlan } from "../src/components/MarkdownBlock";
import { HIGHLIGHT_TOKEN_CLASSES } from "../src/lib/syntaxHighlight";

function extractCodeBlocks(html: string): string[] {
  const matches: string[] = [];
  const pattern = /<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    matches.push(match[1]);
  }
  return matches;
}

describe("MarkdownBlock streaming CodeFence highlighting (F15)", () => {
  it("renders unclosed streaming code fences as plain text without syntax token spans while keeping line count accurate", () => {
    const streamingMarkdown = [
      "正在生成代码：",
      "",
      "```ts",
      "const answer = 42;",
      "function greet(name: string) {",
      "  return `hello ${name}`;",
    ].join("\n");

    const html = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: streamingMarkdown,
        turnId: "turn-stream",
      }),
    );

    const codeBlocks = extractCodeBlocks(html);
    expect(codeBlocks).toHaveLength(1);
    expect(html).toContain(">ts<");
    expect(html).toContain("3 行");
    // Unclosed streaming fence skips tokenizeCodeLine -> zero syntax token <span> elements inside <code>
    expect(codeBlocks[0]).not.toContain("<span");
    expect(codeBlocks[0]).not.toContain(HIGHLIGHT_TOKEN_CLASSES.keyword);
    expect(codeBlocks[0]).toContain("const answer = 42;");
    expect(codeBlocks[0]).toContain("function greet(name: string)");
  });

  it("highlights closed code fences normally with syntax token spans and preserves plain text for text fences", () => {
    const completedMarkdown = [
      "```ts",
      "const answer = 42;",
      "function greet(name: string) {",
      "  return name;",
      "}",
      "```",
      "",
      "```text",
      "const plainLine = true;",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: completedMarkdown,
        turnId: "turn-done",
      }),
    );

    const codeBlocks = extractCodeBlocks(html);
    expect(codeBlocks).toHaveLength(2);
    // Closed TypeScript fence IS highlighted
    expect(codeBlocks[0]).toContain("<span");
    expect(codeBlocks[0]).toContain(HIGHLIGHT_TOKEN_CLASSES.keyword);
    expect(codeBlocks[0].replace(/<[^>]+>/g, "")).toContain("const answer = 42;");
    // Plain-text fence stays unhighlighted
    expect(codeBlocks[1]).not.toContain("<span");
    expect(codeBlocks[1]).toContain("const plainLine = true;");
  });

  it("highlights earlier closed fences while keeping a trailing unclosed streaming fence unhighlighted", () => {
    const mixedMarkdown = [
      "```ts",
      "export const ready = true;",
      "```",
      "",
      "接下来输出第二个文件：",
      "",
      "```ts",
      "export function compute(x: number) {",
      "  return x * 2;",
    ].join("\n");

    const html = renderToStaticMarkup(
      createElement(MarkdownBlock, {
        content: mixedMarkdown,
        turnId: "turn-mixed",
      }),
    );

    const codeBlocks = extractCodeBlocks(html);
    expect(codeBlocks).toHaveLength(2);
    expect(codeBlocks[0]).toContain(HIGHLIGHT_TOKEN_CLASSES.keyword);
    expect(codeBlocks[1]).not.toContain("<span");
    expect(codeBlocks[1]).toContain("export function compute(x: number)");
  });
});

describe("MarkdownBlock pure render-plan caching under StrictMode (F25)", () => {
  it("keeps prevVisualMap/prevAskMap unmutated across StrictMode double-invocations and preserves unchanged block identity across commits", () => {
    const mdV1 = [
      "```mindmap",
      "# 架构",
      "## 前端",
      "```",
      "",
      "```ask-user",
      JSON.stringify({
        id: "clarify_1",
        title: "确认方案",
        questions: [
          {
            id: "q1",
            question: "选择执行模式？",
            options: [
              { id: "a", label: "方案 A" },
              { id: "b", label: "方案 B" },
            ],
          },
        ],
      }),
      "```",
      "",
      "正在继续输出段落…",
    ].join("\n");

    const prevVisualMap = new Map();
    const prevAskMap = new Map();
    const segmentsV1 = splitMarkdownWithAskUserBlocks(mdV1);

    // Simulate React 19 StrictMode invoking useMemo twice before useEffect commits refs
    const strictRun1 = resolveMarkdownRenderPlan(segmentsV1, {
      threadId: "th-1",
      turnId: "turn-1",
      prevVisualMap,
      prevAskMap,
    });
    expect(prevVisualMap.size).toBe(0);
    expect(prevAskMap.size).toBe(0);

    const strictRun2 = resolveMarkdownRenderPlan(segmentsV1, {
      threadId: "th-1",
      turnId: "turn-1",
      prevVisualMap,
      prevAskMap,
    });
    expect(prevVisualMap.size).toBe(0);
    expect(prevAskMap.size).toBe(0);
    expect(strictRun2.blocks).toHaveLength(strictRun1.blocks.length);

    // Now simulate post-commit useEffect syncing refs, followed by a streaming text append
    const committedVisualMap = strictRun2.visualMap;
    const committedAskMap = strictRun2.askMap;
    const mdV2 = `${mdV1}\n追加更多说明文本。`;
    const planV2 = resolveMarkdownRenderPlan(splitMarkdownWithAskUserBlocks(mdV2), {
      threadId: "th-1",
      turnId: "turn-1",
      prevVisualMap: committedVisualMap,
      prevAskMap: committedAskMap,
    });

    const v1Visual = strictRun2.blocks.find((b) => b.type === "visual");
    const v2Visual = planV2.blocks.find((b) => b.type === "visual");
    const v1Ask = strictRun2.blocks.find((b) => b.type === "ask-user");
    const v2Ask = planV2.blocks.find((b) => b.type === "ask-user");

    expect(v1Visual?.type === "visual" && v2Visual?.type === "visual" && v2Visual.artifact === v1Visual.artifact).toBe(true);
    expect(v1Ask?.type === "ask-user" && v2Ask?.type === "ask-user" && v2Ask.block === v1Ask.block).toBe(true);
  });
});
