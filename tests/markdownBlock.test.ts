import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownBlock } from "../src/components/MarkdownBlock";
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
