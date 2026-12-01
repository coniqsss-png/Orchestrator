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

  it("accumulates multiple distinct Codex agent_message items across tool calls without overwriting earlier blocks", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("codex", (events) => received.push(...events));
    parser.push('{"type":"item.updated","item":{"id":"msg_1","type":"agent_message","text":"先扫描目录"}}\n');
    parser.push('{"type":"item.completed","item":{"id":"msg_1","type":"agent_message","text":"先扫描目录结构。"}}\n');
    parser.push('{"type":"item.completed","item":{"id":"cmd_1","type":"command_execution","command":"ls","aggregated_output":"pay.ts","exit_code":0}}\n');
    parser.push('{"type":"item.completed","item":{"id":"msg_2","type":"agent_message","text":"支付模块核心逻辑位于 pay.ts。"}}\n');
    parser.flush();

    const textReplaces = received.filter((e) => e.type === "text_replace");
    expect(textReplaces).toEqual([
      { type: "text_replace", text: "先扫描目录" },
      { type: "text_replace", text: "先扫描目录结构。" },
      { type: "text_replace", text: "先扫描目录结构。\n\n支付模块核心逻辑位于 pay.ts。" },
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

  it("parses Claude Code / Qoder stream-json events (partial deltas, tool_use, tool_result, result)", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("claude-code", (events) => received.push(...events));
    parser.push('{"type":"system","subtype":"init","session_id":"cc_sess_9"}\n');
    parser.push(
      '{"type":"stream_event","session_id":"cc_sess_9","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi "}}}\n',
    );
    parser.push(
      '{"type":"assistant","session_id":"cc_sess_9","message":{"content":[{"type":"tool_use","id":"tu_1","name":"Bash","input":{"command":"git status"}}]}}\n',
    );
    parser.push(
      '{"type":"user","session_id":"cc_sess_9","message":{"content":[{"type":"tool_result","tool_use_id":"tu_1","content":"clean"}]}}\n',
    );
    parser.push(
      '{"type":"result","subtype":"success","session_id":"cc_sess_9","result":"Hi done","usage":{"input_tokens":50,"output_tokens":10}}\n',
    );
    parser.flush();

    expect(received).toContainEqual({ type: "session", sessionId: "cc_sess_9" });
    expect(received).toContainEqual({ type: "text_delta", text: "Hi " });
    expect(received).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "tu_1",
        name: "Bash",
        summary: "git status",
        input: '{\n  "command": "git status"\n}',
        status: "running",
      },
    });
    expect(received).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "tu_1",
        name: "tool_result",
        output: "clean",
        status: "done",
      },
    });
    expect(received).toContainEqual({ type: "text_replace", text: "Hi done" });
  });

  it("deduplicates Claude Code assistant message.usage across multi-block frames sharing the same message.id", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("claude-code", (events) => received.push(...events));
    parser.push(
      '{"type":"assistant","message":{"id":"msg_same_1","usage":{"input_tokens":50,"cache_read_input_tokens":40000,"output_tokens":120},"content":[{"type":"thinking","thinking":"plan"}]}}\n',
    );
    parser.push(
      '{"type":"assistant","message":{"id":"msg_same_1","usage":{"input_tokens":50,"cache_read_input_tokens":40000,"output_tokens":120},"content":[{"type":"tool_use","id":"tu_9","name":"Read","input":{"file_path":"a.ts"}}]}}\n',
    );
    parser.push(
      '{"type":"assistant","message":{"id":"msg_next_2","usage":{"input_tokens":30,"cache_read_input_tokens":41000,"output_tokens":80},"content":[{"type":"text","text":"done"}]}}\n',
    );
    parser.flush();

    const usages = received.filter((e) => e.type === "usage");
    expect(usages).toHaveLength(2);
  });

  it("parses OpenCode JSONLines text, reasoning, tool_use, and step_finish token usage", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("opencode", (events) => received.push(...events));
    parser.push(
      '{"type":"reasoning","sessionID":"ses_oc_7","part":{"type":"reasoning","text":"checking files"}}\n',
    );
    parser.push(
      '{"type":"tool_use","sessionID":"ses_oc_7","part":{"callID":"call_1","type":"tool","tool":"bash","state":{"status":"completed","title":"Run tests","input":{"command":"npm test"},"output":"25 passed"}}}\n',
    );
    parser.push(
      '{"type":"text","sessionID":"ses_oc_7","part":{"type":"text","text":"All green."}}\n',
    );
    parser.push(
      '{"type":"step_finish","sessionID":"ses_oc_7","part":{"type":"step-finish","tokens":{"input":300,"output":80,"reasoning":20,"cache":{"read":100}}}}\n',
    );
    parser.flush();

    expect(received).toContainEqual({ type: "session", sessionId: "ses_oc_7" });
    expect(received).toContainEqual({ type: "thinking_delta", text: "checking files" });
    expect(received).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "call_1",
        name: "bash",
        summary: "Run tests",
        input: '{\n  "command": "npm test"\n}',
        output: "25 passed",
        status: "done",
      },
    });
    expect(received).toContainEqual({ type: "text_delta", text: "All green." });
    expect(received).toContainEqual({
      type: "usage",
      usage: { inputTokens: 300, outputTokens: 80, totalTokens: 500, cacheReadTokens: 100 },
    });
  });
});
