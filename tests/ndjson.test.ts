import { describe, expect, it } from "vitest";
import { AgentStdoutParser, LineBuffer, normalizeAgentLine } from "../electron/agents/ndjson";
import type { NormalizedAgentEvent } from "../electron/agents/types";

describe("LineBuffer", () => {
  it("splits multi-chunk lines without dropping trailing content", () => {
    const lines: string[] = [];
    const buf = new LineBuffer((line) => lines.push(line));
    buf.push('{"a":1}\n{"b":');
    buf.push('2}\nplain');
    buf.flush();
    expect(lines).toEqual(['{"a":1}', '{"b":2}', "plain"]);
  });
});

describe("AgentStdoutParser", () => {
  it("parses ZCode multi-line pretty-printed JSON and extracts only the clean response text", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("zcode", (events) => received.push(...events));
    parser.push(`{\n  "sessionId": "sess_f994bd6a",\n  "turnId": "turn_1",\n`);
    parser.push(`  "response": "你好。有什么需要做的？ ",\n  "usage": {\n    "inputTokens": 100,\n    "outputTokens": 14,\n    "totalTokens": 114,\n    "cacheWriteTokens": 80\n  }\n}\n`);
    parser.flush();

    expect(received).toEqual([
      { type: "session", sessionId: "sess_f994bd6a" },
      {
        type: "usage",
        usage: { inputTokens: 100, outputTokens: 14, totalTokens: 114, cacheWriteTokens: 80 },
      },
      { type: "text_replace", text: "你好。有什么需要做的？" },
    ]);
  });

  it("parses DeepSeek Harness NDJSON session, text, and final events without duplication", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("deepseek-harness", (events) => received.push(...events));
    parser.push('{"type":"session","sessionId":"dsh_42"}\n');
    parser.push('{"type":"text","text":"你好！"}\n');
    parser.push('{"type":"final","sessionId":"dsh_42","reason":"stop","text":"你好！"}\n');
    parser.flush();

    expect(received).toEqual([
      { type: "session", sessionId: "dsh_42" },
      { type: "text_replace", text: "你好！" },
      { type: "session", sessionId: "dsh_42" },
      { type: "text_replace", text: "你好！" },
    ]);
  });
});

describe("normalizeAgentLine", () => {
  it("parses Codex exec --json thread, tool, message, and usage events", () => {
    expect(
      normalizeAgentLine("codex", JSON.stringify({ type: "thread.started", thread_id: "thr_123" })),
    ).toEqual([{ type: "session", sessionId: "thr_123" }]);

    expect(
      normalizeAgentLine(
        "codex",
        JSON.stringify({
          type: "item.completed",
          item: {
            id: "cmd_1",
            type: "command_execution",
            command: "git status",
            aggregated_output: "On branch main",
            exit_code: 0,
          },
        }),
      ),
    ).toEqual([
      {
        type: "tool_call",
        toolCall: {
          id: "cmd_1",
          name: "command_execution",
          summary: "git status",
          input: "git status",
          output: "On branch main",
          status: "done",
        },
      },
    ]);

    expect(
      normalizeAgentLine(
        "codex",
        JSON.stringify({
          type: "item.completed",
          item: { id: "msg_1", type: "agent_message", text: "All checks passed." },
        }),
      ),
    ).toEqual([{ type: "text_replace", text: "All checks passed." }]);

    expect(
      normalizeAgentLine(
        "codex",
        JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 120, output_tokens: 45 },
        }),
      ),
    ).toEqual([{ type: "usage", usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 } }]);
  });

  it("falls back cleanly for plain text output", () => {
    expect(normalizeAgentLine("zcode", "hello plain output")).toEqual([
      { type: "text_delta", text: "hello plain output\n" },
    ]);
  });
});
