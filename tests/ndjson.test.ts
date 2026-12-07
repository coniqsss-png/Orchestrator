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
        usage: {
          scope: "turn-cumulative",
          cumulativeInputTokens: 100,
          cumulativeOutputTokens: 14,
          cumulativeTotalTokens: 114,
          cumulativeCacheWriteTokens: 80,
        },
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
    ).toEqual([
      {
        type: "usage",
        usage: {
          scope: "turn-cumulative",
          cumulativeInputTokens: 120,
          cumulativeOutputTokens: 45,
          cumulativeTotalTokens: 165,
        },
      },
    ]);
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
      usage: {
        scope: "request",
        contextTokens: 500,
        inputTokens: 300,
        outputTokens: 80,
        totalTokens: 500,
        cacheReadTokens: 100,
      },
    });
  });

  it("parses official Antigravity CLI stream-json events, tool calls, and per-step uncached/cached usage without double-counting resumed result totals", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("antigravity", (events) => received.push(...events));
    parser.push(
      '{"event":"init","conversation_id":"conv_agy_1","init":{"model":"gemini-4-carbon-medium","cwd":"/tmp"}}\n',
    );
    parser.push(
      '{"event":"step_update","step_update":{"conversation_id":"conv_agy_1","step_index":2,"state":"DONE","step_type":"user_input"}}\n',
    );
    parser.push(
      '{"event":"step_update","step_update":{"conversation_id":"conv_agy_1","step_index":4,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":10827,"output_tokens":244,"thinking_tokens":186,"cache_read_tokens":0,"total_tokens":11071}}}\n',
    );
    parser.push(
      '{"event":"step_update","step_update":{"conversation_id":"conv_agy_1","step_index":5,"state":"ACTIVE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"ls -la"}}}}\n',
    );
    parser.push(
      '{"event":"step_update","step_update":{"conversation_id":"conv_agy_1","step_index":5,"state":"DONE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"ls -la"},"output":"package.json"}}}\n',
    );
    parser.push(
      '{"event":"step_update","step_update":{"conversation_id":"conv_agy_1","step_index":6,"state":"ACTIVE","step_type":"agent_response","text_delta":"10"}}\n',
    );
    parser.push(
      '{"event":"step_update","step_update":{"conversation_id":"conv_agy_1","step_index":6,"state":"DONE","step_type":"agent_response","text_delta":"\\n","usage":{"input_tokens":3107,"output_tokens":636,"thinking_tokens":630,"cache_read_tokens":8778,"total_tokens":3743}}}\n',
    );
    // Conversation-cumulative `result.usage` from `--resume` must NOT duplicate per-step usage
    parser.push(
      '{"event":"result","result":{"conversation_id":"conv_agy_1","status":"SUCCESS","response":"10\\n","num_turns":2,"usage":{"input_tokens":23726,"output_tokens":885,"cache_read_tokens":8778,"total_tokens":24611}}}\n',
    );
    parser.flush();

    expect(received).toContainEqual({ type: "session", sessionId: "conv_agy_1" });
    expect(received).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "agy_step_5",
        name: "run_command",
        summary: "ls -la",
        input: '{\n  "CommandLine": "ls -la"\n}',
        output: undefined,
        status: "running",
      },
    });
    expect(received).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "agy_step_5",
        name: "run_command",
        summary: "ls -la",
        input: '{\n  "CommandLine": "ls -la"\n}',
        output: "package.json",
        status: "done",
      },
    });
    expect(received).toContainEqual({ type: "text_delta", text: "10" });
    expect(received).toContainEqual({ type: "text_replace", text: "10" });

    const usages = received.filter((e) => e.type === "usage");
    expect(usages).toEqual([
      {
        type: "usage",
        usage: {
          scope: "request",
          contextTokens: 11071,
          inputTokens: 10827,
          outputTokens: 244,
          cacheReadTokens: 0,
          totalTokens: 11071,
        },
      },
      {
        type: "usage",
        usage: {
          scope: "request",
          contextTokens: 12521,
          inputTokens: 3107,
          outputTokens: 636,
          cacheReadTokens: 8778,
          totalTokens: 12521,
        },
      },
      {
        type: "usage",
        usage: {
          scope: "session-cumulative",
          sessionSnapshot: {
            inputTokens: 23726,
            outputTokens: 885,
            cacheReadTokens: 8778,
            totalTokens: 33389,
          },
        },
      },
    ]);
  });

  it("preserves Markdown blank lines and JSON code blocks for plain-text Devin streams without swallowing or misparsing them", () => {
    const received: NormalizedAgentEvent[] = [];
    const parser = new AgentStdoutParser("devin", (events) => received.push(...events));
    parser.push('First paragraph.\n\n```json\n{\n  "response": "fake overwrite",\n  "type": "error",\n  "message": "fake err"\n}\n```\n\nSecond paragraph.');
    parser.flush();

    expect(received.some((e) => e.type === "error")).toBe(false);
    expect(received.some((e) => e.type === "text_replace")).toBe(false);
    const combined = received
      .filter((e): e is Extract<NormalizedAgentEvent, { type: "text_delta" }> => e.type === "text_delta")
      .map((e) => e.text)
      .join("");
    expect(combined).toContain("First paragraph.\n\n```json\n");
    expect(combined).toContain('"response": "fake overwrite"');
    expect(combined).toContain("```\n\nSecond paragraph.");
  });

  it("does not fall through to generic JSON parsing on skipped Claude assistant frames and bails on unclosed JSON quotes", () => {
    // 1. Claude Code assistant frame with only text (skipAssistantTextBlocks=true) and seen msg.id must NOT emit text_replace/thinking
    const claudeEvents: NormalizedAgentEvent[] = [];
    const claudeParser = new AgentStdoutParser("claude-code", (events) => claudeEvents.push(...events));
    claudeParser.push(
      '{"type":"assistant","message":{"id":"msg_1","usage":{"input_tokens":10,"output_tokens":5},"content":[{"type":"tool_use","id":"tu_1","name":"Read","input":{"file_path":"a.ts"}}]}}\n',
    );
    claudeParser.push(
      '{"type":"assistant","message":{"id":"msg_1","usage":{"input_tokens":10,"output_tokens":5},"content":[{"type":"thinking","thinking":"secret"},{"type":"text","text":"streamed already"}]}}\n',
    );
    claudeParser.flush();
    expect(claudeEvents.filter((e) => e.type === "text_replace")).toEqual([]);
    expect(claudeEvents.filter((e) => e.type === "thinking_delta")).toEqual([]);
    expect(claudeEvents.filter((e) => e.type === "usage")).toHaveLength(1);

    // 2. Unclosed quote on a `{` line bails out to plain text immediately instead of buffering forever
    const zcodeEvents: NormalizedAgentEvent[] = [];
    const zcodeParser = new AgentStdoutParser("zcode", (events) => zcodeEvents.push(...events));
    zcodeParser.push('{"unclosed string\nnext plain line\n');
    expect(zcodeEvents.filter((e) => e.type === "text_delta")).toHaveLength(2);
  });

  it("handles uncached-input usage totals, Antigravity interim/duplicate step usage, Codex failed MCP calls, and generic error payloads", () => {
    // DeepSeek Harness camelCase usage without totalTokens includes cacheReadTokens
    const dshUsageEvents = normalizeAgentLine(
      "deepseek-harness",
      JSON.stringify({
        type: "step_usage",
        usage: { inputTokens: 160, outputTokens: 616, cacheReadTokens: 73_600 },
      }),
    );
    expect(dshUsageEvents).toContainEqual({
      type: "usage",
      usage: {
        scope: "request",
        contextTokens: 74_376,
        inputTokens: 160,
        outputTokens: 616,
        cacheReadTokens: 73_600,
        totalTokens: 74_376,
      },
    });

    // Generic top-level error object without `type: "error"` is surfaced cleanly
    const errEvents = normalizeAgentLine(
      "zcode",
      JSON.stringify({ error: { message: "Quota exceeded" } }),
    );
    expect(errEvents).toContainEqual({ type: "error", message: "Quota exceeded" });

    // Codex failed MCP tool call emits status: "error" and preserves error output
    const codexFailed = normalizeAgentLine(
      "codex",
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "mcp_1",
          type: "mcp_tool_call",
          tool: "fetch_docs",
          status: "failed",
          error: "connection refused",
        },
      }),
    );
    expect(codexFailed).toEqual([
      {
        type: "tool_call",
        toolCall: {
          id: "mcp_1",
          name: "fetch_docs",
          summary: "fetch_docs",
          input: undefined,
          output: "connection refused",
          status: "error",
        },
      },
    ]);

    // Antigravity skips ACTIVE interim usage and deduplicates duplicate DONE step_index usage
    const agyEvents: NormalizedAgentEvent[] = [];
    const agyParser = new AgentStdoutParser("antigravity", (evs) => agyEvents.push(...evs));
    agyParser.push(
      '{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"hi","usage":{"input_tokens":100,"output_tokens":10}}}\n',
    );
    agyParser.push(
      '{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":100,"output_tokens":50,"cache_read_tokens":200}}}\n',
    );
    agyParser.push(
      '{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":100,"output_tokens":50,"cache_read_tokens":200}}}\n',
    );
    agyParser.push(
      '{"event":"result","result":{"status":"ERROR","error":{"message":"rate limit"}}}\n',
    );
    agyParser.flush();

    expect(agyEvents.filter((e) => e.type === "usage")).toEqual([
      {
        type: "usage",
        usage: {
          scope: "request",
          contextTokens: 350,
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 200,
          totalTokens: 350,
        },
      },
    ]);
    expect(agyEvents).toContainEqual({ type: "error", message: "rate limit" });
  });
});
