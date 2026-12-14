import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../src/lib/asyncGuards";
import {
  TerminalPane,
  appendCommandHistoryEntry,
  areTerminalPanePropsEqual,
  buildTerminalOutputChunks,
  sanitizeDisplayOutput,
  updateWorkspaceCommandHistory,
  type TerminalPaneProps,
} from "../src/components/TerminalPane";

function makeTerminalProps(overrides: Partial<TerminalPaneProps> = {}): TerminalPaneProps {
  return {
    cwd: "/repo/app",
    output: "",
    running: true,
    active: true,
    onStart: vi.fn(async () => {}),
    onWrite: vi.fn(async () => {}),
    onStop: vi.fn(async () => {}),
    onClear: vi.fn(async () => {}),
    onSendOutputToComposer: vi.fn(),
    ...overrides,
  };
}

describe("TerminalPane output sanitization & chunk slicing (F19)", () => {
  it("sanitizes ANSI CSI/OSC sequences, CR/CRLF line endings, and stray control bytes", () => {
    expect(sanitizeDisplayOutput("")).toBe("");
    expect(sanitizeDisplayOutput("plain text\nline 2\tindented")).toBe("plain text\nline 2\tindented");

    const dirty =
      "\u001b]0;Terminal Title\u0007\u001b[32mPASS\u001b[0m tests/app.test.ts\r\n" +
      "\u001b]7;file://host/path\u001b\\progress\rdone\u0000\u0007!";
    expect(sanitizeDisplayOutput(dirty)).toBe("PASS tests/app.test.ts\nprogress\ndone!");
  });

  it("caps visible lines cleanly and groups output into deterministic chunks", () => {
    expect(buildTerminalOutputChunks("")).toEqual({ chunks: [], omittedLines: 0 });
    expect(buildTerminalOutputChunks("\u001b[31m\u001b[0m")).toEqual({ chunks: [], omittedLines: 0 });

    const lines = Array.from({ length: 2650 }, (_, idx) => `line-${idx + 1}`);
    const result = buildTerminalOutputChunks(lines.join("\n"), 2500, 100);
    expect(result.omittedLines).toBe(150);
    expect(result.chunks).toHaveLength(25);
    expect(result.chunks[0].startsWith("line-151\n")).toBe(true);
    expect(result.chunks[24].endsWith("line-2650")).toBe(true);

    const small = buildTerminalOutputChunks("a\nb\nc\nd\ne", 10, 2);
    expect(small).toEqual({
      omittedLines: 0,
      chunks: ["a\nb", "c\nd", "e"],
    });
  });
});

describe("TerminalPane pure command history helpers (F19)", () => {
  it("deduplicates entries, moves latest to front, and enforces per-cwd cap without mutating input", () => {
    const original = ["npm test", "git status", "ls -la"];
    const next = appendCommandHistoryEntry(original, "git status", 3);
    expect(next).toEqual(["git status", "npm test", "ls -la"]);
    expect(original).toEqual(["npm test", "git status", "ls -la"]);

    const capped = appendCommandHistoryEntry(next, "npm run build", 3);
    expect(capped).toEqual(["npm run build", "git status", "npm test"]);
  });

  it("updates per-workspace history map with deterministic LRU eviction", () => {
    const map = new Map<string, string[]>();
    updateWorkspaceCommandHistory(map, "/w1", "git status", 5, 3);
    updateWorkspaceCommandHistory(map, "/w2", "npm test", 5, 3);
    updateWorkspaceCommandHistory(map, "/w3", "npm run build", 5, 3);

    // Touch /w1 so /w2 becomes the oldest workspace
    const w1Next = updateWorkspaceCommandHistory(map, "/w1", "vitest", 5, 3);
    expect(w1Next).toEqual(["vitest", "git status"]);

    // Adding /w4 evicts /w2 (oldest), preserving /w3, /w1, /w4
    updateWorkspaceCommandHistory(map, "/w4", "ls", 5, 3);
    expect([...map.keys()]).toEqual(["/w3", "/w1", "/w4"]);
    expect(map.has("/w2")).toBe(false);
    expect(map.get("/w1")).toEqual(["vitest", "git status"]);
  });
});

describe("TerminalPane hidden-tab gating (F19)", () => {
  it("skips re-renders when hidden and only background output changes, but updates when active or cwd/running change", () => {
    const base = makeTerminalProps({ active: false, output: "chunk 1" });

    // Hidden + background output streaming -> memo skips re-render
    expect(
      areTerminalPanePropsEqual(base, {
        ...base,
        output: "chunk 1\nchunk 2\nchunk 3",
      }),
    ).toBe(true);

    // Tab switches to active -> must re-render immediately
    expect(
      areTerminalPanePropsEqual(base, {
        ...base,
        active: true,
        output: "chunk 1\nchunk 2",
      }),
    ).toBe(false);

    // Active + new output -> must re-render
    const visible = makeTerminalProps({ active: true, output: "chunk 1" });
    expect(
      areTerminalPanePropsEqual(visible, {
        ...visible,
        output: "chunk 1\nchunk 2",
      }),
    ).toBe(false);

    // Hidden + cwd or running change -> must re-render to sync workspace/status
    expect(areTerminalPanePropsEqual(base, { ...base, cwd: "/repo/other" })).toBe(false);
    expect(areTerminalPanePropsEqual(base, { ...base, running: false })).toBe(false);
  });

  it("defers hidden background output rendering while active=false and renders sanitized output when active=true", () => {
    const hiddenHtml = renderToStaticMarkup(
      createElement(
        TerminalPane,
        makeTerminalProps({
          active: false,
          output: "\u001b[31mhidden background stdout\u001b[0m",
        }),
      ),
    );
    expect(hiddenHtml).not.toContain("hidden background stdout");
    expect(hiddenHtml).not.toContain("发给模型");

    const activeHtml = renderToStaticMarkup(
      createElement(
        TerminalPane,
        makeTerminalProps({
          active: true,
          output: "\u001b[32mvisible stdout\u001b[0m",
        }),
      ),
    );
    expect(activeHtml).toContain("visible stdout");
    expect(activeHtml).not.toContain("\u001b[32m");
    expect(activeHtml).toContain("发给模型");
  });

  it("guards terminal start/stop/clear lifecycle actions across cwd switches (F27)", () => {
    const lifecycleBusyRef = { current: false };
    const lifecycleSeqRef = { current: 0 };

    const seq1 = beginSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
    expect(seq1).toBe(1);
    expect(beginSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef)).toBeNull();

    // Switching workspace cwd invalidates stale start/stop/clear flight
    invalidateSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
    expect(lifecycleBusyRef.current).toBe(false);
    expect(finishSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef, seq1!)).toBe(false);
  });
});
