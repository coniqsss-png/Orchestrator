import { describe, expect, it } from "vitest";
import { tokenizeCodeLine } from "../src/lib/syntaxHighlight";

describe("syntaxHighlight fast path and token classification", () => {
  it("short-circuits minified lines longer than 1,000 chars into a single plain token", () => {
    const minified = `const a=${"1+".repeat(600)}0;`;
    expect(minified.length).toBeGreaterThan(1_000);
    expect(tokenizeCodeLine(minified, "javascript")).toEqual([{ kind: "plain", text: minified }]);
  });

  it("keeps HTML, CSS, diff, and TypeScript highlighting accurate with charCode scanning", () => {
    const htmlTokens = tokenizeCodeLine('<div data-test="1">ok</div>', "html");
    expect(htmlTokens.some((t) => t.kind === "tag" && t.text === "div")).toBe(true);
    expect(htmlTokens.some((t) => t.kind === "string" && t.text === '"1"')).toBe(true);

    const cssTokens = tokenizeCodeLine("background-color: #fff;", "css");
    expect(cssTokens.some((t) => t.kind === "property" && t.text === "background-color")).toBe(true);

    const tsTokens = tokenizeCodeLine("const total: CountType = add(1, 2);", "typescript");
    expect(tsTokens.some((t) => t.kind === "keyword" && t.text === "const")).toBe(true);
    expect(tsTokens.some((t) => t.kind === "type" && t.text === "CountType")).toBe(true);
    expect(tsTokens.some((t) => t.kind === "function" && t.text === "add")).toBe(true);
    expect(tsTokens.some((t) => t.kind === "number" && t.text === "1")).toBe(true);

    expect(tokenizeCodeLine("+added line", "diff")).toEqual([
      { kind: "string", text: "+added line" },
    ]);
  });
});
