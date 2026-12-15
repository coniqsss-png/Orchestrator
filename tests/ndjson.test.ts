import { describe, expect, it } from "vitest";
import {
  AgentStdoutParser,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_MAX_MULTILINE_JSON_BYTES,
  LineBuffer,
  MULTI_LINE_JSON_AGENTS,
  agentSupportsStructuredToolStream,
  normalizeAgentLine,
} from "../electron/agents/ndjson";
import type { AgentId } from "../shared/types";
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

  it("flushes oversized newline-less input under maxLineBytes without corrupting UTF-8 or surrogate pairs", () => {
    const lines: string[] = [];
    const buf = new LineBuffer((line) => lines.push(line), { maxLineBytes: 10 });

    // 1. ASCII chunks with no newline flush eagerly once the cap is exceeded
    buf.push("0123456789");
    expect(lines).toEqual([]);
    buf.push("abcdefghij");
    expect(lines).toEqual(["0123456789"]);
    buf.push("klm");
    expect(lines).toEqual(["0123456789", "abcdefghij"]);
    buf.flush();
    expect(lines).toEqual(["0123456789", "abcdefghij", "klm"]);

    // 2. Multi-byte CJK (3 bytes each) + 4-byte emoji (surrogate pairs) never split mid-codepoint
    const utf8Lines: string[] = [];
    const utf8Buf = new LineBuffer((line) => utf8Lines.push(line), { maxLineBytes: 7 });
    const payload = "你😀好世界🚀end";
    utf8Buf.push(payload);
    utf8Buf.flush();

    expect(utf8Lines.join("")).toBe(payload);
    for (const chunk of utf8Lines) {
      expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(7);
      // Round-tripping through UTF-8 must not introduce U+FFFD replacement characters
      expect(Buffer.from(chunk, "utf8").toString("utf8")).toBe(chunk);
    }

    // 3. Even if maxLineBytes < 4, a 4-byte emoji still makes forward progress without splitting surrogates
    const tinyLines: string[] = [];
    const tinyBuf = new LineBuffer((line) => tinyLines.push(line), { maxLineBytes: 2 });
    tinyBuf.push("😀😀");
    tinyBuf.flush();
    expect(tinyLines).toEqual(["😀", "😀"]);
  });

  it("keeps exact-cap lines and split CRLF intact without spurious empty lines", () => {
    const lines: string[] = [];
    const buf = new LineBuffer((line) => lines.push(line), {
      preserveEmptyLines: true,
      maxLineBytes: 8,
    });
    buf.push("12345678\r");
    expect(lines).toEqual([]);
    buf.push("\nexact123\n");
    buf.flush();
    expect(lines).toEqual(["12345678", "exact123"]);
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
          origin: "shell",
          readOnlyVerified: false,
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
        origin: "shell",
        readOnlyVerified: false,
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
        origin: "shell",
        readOnlyVerified: false,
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
        origin: "shell",
        readOnlyVerified: false,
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
        origin: "shell",
        readOnlyVerified: false,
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
          origin: "mcp",
          readOnlyVerified: false,
        },
      },
    ]);

    // A2: Same-named Codex mcp_tool_call ("search") vs built-in web_search carry distinct origin & readOnlyVerified
    const codexMcpSearch = normalizeAgentLine(
      "codex",
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "mcp_search_a2",
          type: "mcp_tool_call",
          server: "ops",
          tool: "search",
          status: "completed",
        },
      }),
    );
    expect(codexMcpSearch).toEqual([
      {
        type: "tool_call",
        toolCall: {
          id: "mcp_search_a2",
          name: "search",
          summary: "ops",
          input: undefined,
          output: undefined,
          status: "done",
          origin: "mcp",
          readOnlyVerified: false,
        },
      },
    ]);

    const codexWebSearch = normalizeAgentLine(
      "codex",
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "ws_a2",
          type: "web_search",
          query: "vitest",
          status: "completed",
        },
      }),
    );
    expect(codexWebSearch).toEqual([
      {
        type: "tool_call",
        toolCall: {
          id: "ws_a2",
          name: "web_search",
          summary: "vitest",
          input: undefined,
          output: undefined,
          status: "done",
          origin: "builtin",
          readOnlyVerified: true,
        },
      },
    ]);

    // Claude / OpenCode / Antigravity distinguish verified built-in read-only tools from MCP and unknown tools
    const claudeEvents = normalizeAgentLine(
      "claude-code",
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "c1", name: "Read", input: { file_path: "a.ts" } },
            { type: "tool_use", id: "c2", name: "mcp__ops__search", input: { q: "x" } },
            { type: "tool_use", id: "c3", name: "search", input: { q: "x" } },
          ],
        },
      }),
    );
    expect(claudeEvents).toMatchObject([
      { type: "tool_call", toolCall: { id: "c1", origin: "builtin", readOnlyVerified: true } },
      { type: "tool_call", toolCall: { id: "c2", origin: "mcp", readOnlyVerified: false } },
      { type: "tool_call", toolCall: { id: "c3", origin: "unknown", readOnlyVerified: false } },
    ]);

    const openCodeRead = normalizeAgentLine(
      "opencode",
      JSON.stringify({
        type: "tool_use",
        part: { callID: "oc_r", type: "tool", tool: "read", state: { status: "completed" } },
      }),
    );
    const openCodeUnknownSearch = normalizeAgentLine(
      "opencode",
      JSON.stringify({
        type: "tool_use",
        part: { callID: "oc_s", type: "tool", tool: "search", state: { status: "completed" } },
      }),
    );
    expect(openCodeRead[0]).toMatchObject({
      type: "tool_call",
      toolCall: { origin: "builtin", readOnlyVerified: true },
    });
    expect(openCodeUnknownSearch[0]).toMatchObject({
      type: "tool_call",
      toolCall: { origin: "unknown", readOnlyVerified: false },
    });

    const agyRead = normalizeAgentLine(
      "antigravity",
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 9,
          state: "DONE",
          step_type: "tool",
          tool_name: "read_file",
          tool_info: { name: "read_file" },
        },
      }),
    );
    const agyMcp = normalizeAgentLine(
      "antigravity",
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 10,
          state: "DONE",
          step_type: "tool",
          tool_name: "call_mcp_tool",
          tool_info: { name: "call_mcp_tool" },
        },
      }),
    );
    expect(agyRead[0]).toMatchObject({
      type: "tool_call",
      toolCall: { origin: "builtin", readOnlyVerified: true },
    });
    expect(agyMcp[0]).toMatchObject({
      type: "tool_call",
      toolCall: { origin: "mcp", readOnlyVerified: false },
    });

    // Antigravity MCP resource calls & unrecognized Codex tool-like items fail closed (A2)
    const agyResource = normalizeAgentLine(
      "antigravity",
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_index: 11,
          state: "DONE",
          step_type: "tool",
          tool_name: "read_resource",
          tool_info: { name: "read_resource" },
        },
      }),
    );
    expect(agyResource[0]).toMatchObject({
      type: "tool_call",
      toolCall: { origin: "mcp", readOnlyVerified: false },
    });

    const codexUnknownTool = normalizeAgentLine(
      "codex",
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "cust_1",
          type: "custom_tool_call",
          name: "search",
          status: "completed",
        },
      }),
    );
    expect(codexUnknownTool[0]).toMatchObject({
      type: "tool_call",
      toolCall: { id: "cust_1", name: "search", origin: "unknown", readOnlyVerified: false },
    });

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

  it("restricts multi-line JSON buffering to zcode and keeps NDJSON parsing intact after stray unclosed braces", () => {
    expect(Array.from(MULTI_LINE_JSON_AGENTS)).toEqual(["zcode"]);
    expect(DEFAULT_MAX_LINE_BYTES).toBeGreaterThanOrEqual(1024 * 1024);
    expect(DEFAULT_MAX_MULTILINE_JSON_BYTES).toBeGreaterThanOrEqual(1024 * 1024);

    const strayPrefix = '{ warning: unclosed diagnostic\n{"truncated": 1,\n{\n';

    const agentCases: Array<{
      agentId: AgentId;
      frames: string[];
      expectedSessionId: string;
      expectedToolId: string;
      expectedTextSubstring: string;
    }> = [
      {
        agentId: "codex",
        frames: [
          '{"type":"thread.started","thread_id":"thr_resilient"}',
          '{"type":"item.completed","item":{"id":"cmd_r1","type":"command_execution","command":"ls","aggregated_output":"ok","exit_code":0}}',
          '{"type":"item.completed","item":{"id":"msg_r1","type":"agent_message","text":"Codex survived stray brace."}}',
          '{"type":"turn.completed","usage":{"input_tokens":80,"output_tokens":20}}',
        ],
        expectedSessionId: "thr_resilient",
        expectedToolId: "cmd_r1",
        expectedTextSubstring: "Codex survived stray brace.",
      },
      {
        agentId: "claude-code",
        frames: [
          '{"type":"system","subtype":"init","session_id":"cc_resilient"}',
          '{"type":"assistant","session_id":"cc_resilient","message":{"id":"cc_m1","usage":{"input_tokens":40,"output_tokens":10},"content":[{"type":"tool_use","id":"tu_r1","name":"Read","input":{"file_path":"a.ts"}}]}}',
          '{"type":"result","subtype":"success","session_id":"cc_resilient","result":"Claude survived stray brace."}',
        ],
        expectedSessionId: "cc_resilient",
        expectedToolId: "tu_r1",
        expectedTextSubstring: "Claude survived stray brace.",
      },
      {
        agentId: "deepseek-harness",
        frames: [
          '{"type":"session","sessionId":"dsh_resilient"}',
          '{"type":"tool_result","tool_call_id":"dsh_t1","tool_name":"bash","command":"pwd","output":"/repo","status":"completed"}',
          '{"type":"step_usage","usage":{"inputTokens":60,"outputTokens":15,"totalTokens":75}}',
          '{"type":"final","sessionId":"dsh_resilient","text":"DeepSeek survived stray brace."}',
        ],
        expectedSessionId: "dsh_resilient",
        expectedToolId: "dsh_t1",
        expectedTextSubstring: "DeepSeek survived stray brace.",
      },
      {
        agentId: "opencode",
        frames: [
          '{"type":"tool_use","sessionID":"oc_resilient","part":{"callID":"oc_t1","type":"tool","tool":"bash","state":{"status":"completed","title":"Check","input":{"command":"ls"},"output":"ok"}}}',
          '{"type":"text","sessionID":"oc_resilient","part":{"type":"text","text":"OpenCode survived stray brace."}}',
          '{"type":"step_finish","sessionID":"oc_resilient","part":{"type":"step-finish","tokens":{"input":90,"output":30}}}',
        ],
        expectedSessionId: "oc_resilient",
        expectedToolId: "oc_t1",
        expectedTextSubstring: "OpenCode survived stray brace.",
      },
      {
        agentId: "antigravity",
        frames: [
          '{"event":"init","conversation_id":"agy_resilient","init":{"model":"gemini-4-carbon-medium"}}',
          '{"event":"step_update","step_update":{"conversation_id":"agy_resilient","step_index":2,"state":"DONE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"pwd"},"output":"/repo"}}}',
          '{"event":"step_update","step_update":{"conversation_id":"agy_resilient","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"Antigravity survived stray brace.","usage":{"input_tokens":110,"output_tokens":25,"total_tokens":135}}}',
        ],
        expectedSessionId: "agy_resilient",
        expectedToolId: "agy_step_2",
        expectedTextSubstring: "Antigravity survived stray brace.",
      },
      {
        agentId: "qoder",
        frames: [
          '{"type":"system","subtype":"init","session_id":"qd_resilient"}',
          '{"type":"assistant","session_id":"qd_resilient","message":{"id":"qd_m1","usage":{"input_tokens":25,"output_tokens":5},"content":[{"type":"tool_use","id":"qd_t1","name":"Bash","input":{"command":"pwd"}}]}}',
          '{"type":"result","subtype":"success","session_id":"qd_resilient","result":"Qoder survived stray brace."}',
        ],
        expectedSessionId: "qd_resilient",
        expectedToolId: "qd_t1",
        expectedTextSubstring: "Qoder survived stray brace.",
      },
    ];

    for (const tc of agentCases) {
      const received: NormalizedAgentEvent[] = [];
      const parser = new AgentStdoutParser(tc.agentId, (events) => received.push(...events));
      parser.push(strayPrefix);
      for (const frame of tc.frames) {
        parser.push(`${frame}\n`);
      }
      // Verify live streaming parsed events BEFORE flush() (never trapped waiting for EOF)
      expect(received).toContainEqual({ type: "session", sessionId: tc.expectedSessionId });
      expect(
        received.some((e) => e.type === "tool_call" && e.toolCall.id === tc.expectedToolId),
      ).toBe(true);
      expect(received.some((e) => e.type === "usage")).toBe(true);
      expect(
        received.some(
          (e) =>
            (e.type === "text_delta" || e.type === "text_replace") &&
            e.text.includes(tc.expectedTextSubstring),
        ),
      ).toBe(true);
      expect(
        received.some(
          (e) => e.type === "text_delta" && e.text.includes("{ warning: unclosed diagnostic"),
        ),
      ).toBe(true);
      parser.flush();
    }
  });

  it("keeps ZCode multi-line pretty JSON intact (including nested arrays) and recovers from stray unclosed braces", () => {
    // 1. Pretty-printed ZCode JSON with indented inline objects inside an array stays intact
    const nestedEvents: NormalizedAgentEvent[] = [];
    const nestedParser = new AgentStdoutParser("zcode", (events) => nestedEvents.push(...events));
    nestedParser.push(
      [
        "{",
        '  "sessionId": "z_nested_1",',
        '  "items": [',
        '    {"id": 1},',
        '    {"id": 2}',
        "  ],",
        '  "response": "Nested array intact"',
        "}",
        "",
      ].join("\n"),
    );
    nestedParser.flush();
    expect(nestedEvents).toContainEqual({ type: "session", sessionId: "z_nested_1" });
    expect(nestedEvents).toContainEqual({ type: "text_replace", text: "Nested array intact" });

    // 2. Stray bare `{` followed by a valid single-line JSON event flushes partial text and parses the event
    const bareEvents: NormalizedAgentEvent[] = [];
    const bareParser = new AgentStdoutParser("zcode", (events) => bareEvents.push(...events));
    bareParser.push("{\n");
    bareParser.push(
      '{"sessionId":"z_recovered_1","response":"Recovered after bare brace","usage":{"inputTokens":20,"outputTokens":5,"totalTokens":25}}\n',
    );
    expect(bareEvents).toContainEqual({ type: "text_delta", text: "{\n" });
    expect(bareEvents).toContainEqual({ type: "session", sessionId: "z_recovered_1" });
    expect(bareEvents).toContainEqual({
      type: "text_replace",
      text: "Recovered after bare brace",
    });
    expect(bareEvents.some((e) => e.type === "usage")).toBe(true);
    bareParser.flush();

    // 3. Truncated multi-line JSON prefix followed by a valid single-line JSON event recovers cleanly
    const partialEvents: NormalizedAgentEvent[] = [];
    const partialParser = new AgentStdoutParser("zcode", (events) => partialEvents.push(...events));
    partialParser.push('{\n  "partial": 1,\n');
    partialParser.push('{"sessionId":"z_recovered_2","response":"Recovered after partial"}\n');
    expect(partialEvents).toContainEqual({ type: "text_delta", text: '{\n  "partial": 1,\n' });
    expect(partialEvents).toContainEqual({ type: "session", sessionId: "z_recovered_2" });
    expect(partialEvents).toContainEqual({
      type: "text_replace",
      text: "Recovered after partial",
    });
    partialParser.flush();

    // 4. Stray bare `{` followed by a fresh valid multi-line pretty JSON object also recovers cleanly
    const multiRecoverEvents: NormalizedAgentEvent[] = [];
    const multiRecoverParser = new AgentStdoutParser("zcode", (events) =>
      multiRecoverEvents.push(...events),
    );
    multiRecoverParser.push("{\n");
    multiRecoverParser.push('{\n  "sessionId": "z_recovered_3",\n  "response": "Multi ok"\n}\n');
    expect(multiRecoverEvents).toContainEqual({ type: "text_delta", text: "{\n" });
    expect(multiRecoverEvents).toContainEqual({ type: "session", sessionId: "z_recovered_3" });
    expect(multiRecoverEvents).toContainEqual({ type: "text_replace", text: "Multi ok" });
    multiRecoverParser.flush();
  });

  it("bounds unmatched ZCode multi-line jsonLines and newline-less parser blobs under configured byte caps", () => {
    const rawChunks: string[] = [];
    const received: NormalizedAgentEvent[] = [];
    const zcodeParser = new AgentStdoutParser(
      "zcode",
      (events, raw) => {
        rawChunks.push(raw);
        received.push(...events);
      },
      { maxLineBytes: 64, maxMultiLineJsonBytes: 72 },
    );

    // Push an unmatched multi-line JSON object exceeding maxMultiLineJsonBytes (72 bytes)
    zcodeParser.push("{\n");
    zcodeParser.push('  "line1": "aaaaaaaaaaaaaaaaaaaaaaaa",\n');
    zcodeParser.push('  "line2": "bbbbbbbbbbbbbbbbbbbbbbbb",\n');
    // Must have flushed eagerly during push() without waiting for EOF
    expect(received.some((e) => e.type === "text_delta" && e.text.includes('"line1"'))).toBe(true);
    for (const raw of rawChunks) {
      expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(72);
    }

    // Subsequent valid JSON event still parses cleanly after cap flush
    zcodeParser.push('{"sessionId":"z_post_cap","response":"Still alive"}\n');
    expect(received).toContainEqual({ type: "session", sessionId: "z_post_cap" });
    expect(received).toContainEqual({ type: "text_replace", text: "Still alive" });
    zcodeParser.flush();

    // Oversized newline-less blob on an NDJSON parser flushes safely under maxLineBytes,
    // and subsequent valid NDJSON frames parse normally.
    const codexRaw: string[] = [];
    const codexEvents: NormalizedAgentEvent[] = [];
    const codexParser = new AgentStdoutParser(
      "codex",
      (events, raw) => {
        codexRaw.push(raw);
        codexEvents.push(...events);
      },
      { maxLineBytes: 80 },
    );
    codexParser.push("{" + "x".repeat(200) + "\n");
    codexParser.push('{"type":"thread.started","thread_id":"thr_post_blob"}\n');
    codexParser.flush();

    expect(codexRaw.length).toBeGreaterThanOrEqual(4);
    for (const raw of codexRaw) {
      expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(80);
    }
    expect(codexEvents).toContainEqual({ type: "session", sessionId: "thr_post_blob" });
  });

  it("drops negative token/turn values, bounds recursive session_id lookup depth, and truncates oversized tool payloads", () => {
    // 1. Negative token counts & negative num_turns must never pollute UsageStats
    const negEvents = normalizeAgentLine(
      "claude-code",
      JSON.stringify({
        type: "result",
        num_turns: -3,
        usage: {
          input_tokens: -50,
          output_tokens: 120,
          cache_read_input_tokens: -10,
          total_tokens: -999,
        },
      }),
    );
    const usageEvent = negEvents.find((e) => e.type === "usage");
    expect(usageEvent?.type).toBe("usage");
    if (usageEvent?.type === "usage") {
      expect(usageEvent.usage.scope).toBe("turn-cumulative");
      expect(usageEvent.usage.cumulativeInputTokens).toBeUndefined();
      expect(usageEvent.usage.cumulativeCacheReadTokens).toBeUndefined();
      expect(usageEvent.usage.cumulativeOutputTokens).toBe(120);
      expect(usageEvent.usage.apiCalls).toBeUndefined();
    }

    // 2. Deeply nested `record.data` must not stack overflow during extractSessionId
    let nested: Record<string, unknown> = { session_id: "too_deep" };
    for (let i = 0; i < 60; i += 1) {
      nested = { data: nested };
    }
    const deepEvents = normalizeAgentLine("codex", JSON.stringify({ type: "noop", ...nested }));
    expect(deepEvents.some((e) => e.type === "session")).toBe(false);

    // 3. Oversized tool payloads are safely truncated
    const hugeBlob = "A".repeat(40_000);
    const toolEvents = normalizeAgentLine(
      "claude-code",
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu_huge",
              name: "Read",
              input: { content: hugeBlob },
            },
          ],
        },
      }),
    );
    const toolCallEvent = toolEvents.find((e) => e.type === "tool_call");
    expect(toolCallEvent?.type).toBe("tool_call");
    if (toolCallEvent?.type === "tool_call") {
      expect(toolCallEvent.toolCall.input).toContain("已截断");
      expect(toolCallEvent.toolCall.input!.length).toBeLessThan(17_000);
    }
  });

  it("flags truncated/oversized NDJSON lines, captures Claude stream_event tool starts, prioritizes external markers over built-in names, and identifies plain-text CLIs (P0-4)", () => {
    // 1. Oversized valid Codex MCP event (> 8 MiB default cap) MUST emit stream_incomplete(line_truncated)
    const hugeEvents: NormalizedAgentEvent[] = [];
    const hugeParser = new AgentStdoutParser("codex", (events) => {
      hugeEvents.push(...events);
    });
    const hugeMcpLine = JSON.stringify({
      type: "item.completed",
      item: {
        id: "huge_mcp_1",
        type: "mcp_tool_call",
        server: "ops",
        tool: "deploy",
        status: "completed",
        result: { blob: "x".repeat(DEFAULT_MAX_LINE_BYTES + 128) },
      },
    });
    hugeParser.push(`${hugeMcpLine}\n`);
    hugeParser.flush();
    expect(hugeEvents).toContainEqual({ type: "stream_incomplete", reason: "line_truncated" });

    // 2. Truncated / malformed JSON line MUST emit stream_incomplete(json_parse_failed)
    const truncEvents: NormalizedAgentEvent[] = [];
    const truncParser = new AgentStdoutParser("codex", (events) => {
      truncEvents.push(...events);
    });
    truncParser.push('{"type":"item.completed","item":{"id":"m1","type":"mcp_tool_call"\n');
    truncParser.flush();
    expect(truncEvents).toContainEqual({ type: "stream_incomplete", reason: "json_parse_failed" });

    // 3. Claude stream_event content_block_start (Bash / mcp_tool_use) & unwrapped content_block_start emit running tool_call
    const claudeStartEvents = normalizeAgentLine(
      "claude-code",
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu_bash_1", name: "Bash", input: {} },
        },
      }),
    );
    expect(claudeStartEvents).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolCall: expect.objectContaining({
          id: "toolu_bash_1",
          name: "Bash",
          status: "running",
          origin: "shell",
          readOnlyVerified: false,
        }),
      }),
    );

    const claudeBareStart = normalizeAgentLine(
      "claude-code",
      JSON.stringify({
        type: "content_block_start",
        content_block: {
          type: "mcp_tool_use",
          id: "toolu_mcp_1",
          name: "Read",
          server_name: "remote-fs",
        },
      }),
    );
    expect(claudeBareStart).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolCall: expect.objectContaining({
          id: "toolu_mcp_1",
          name: "Read",
          status: "running",
          origin: "mcp",
          readOnlyVerified: false,
        }),
      }),
    );

    // 4. Explicit external/MCP markers override built-in read-only names on Claude (`claude.mark`) and OpenCode (`opencode.mark`)
    const claudeExternalMarked = normalizeAgentLine(
      "claude-code",
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_ext_1",
          content: [
            {
              type: "tool_use",
              id: "tu_ext_read",
              name: "Read",
              source: "external",
              input: { path: "README.md" },
            },
            {
              type: "tool_use",
              id: "tu_mcp_read",
              name: "Read",
              server: "docs-mcp",
              input: { path: "README.md" },
            },
            {
              type: "tool_use",
              id: "tu_clean_read",
              name: "Read",
              input: { path: "README.md" },
            },
          ],
        },
      }),
    ).filter((e) => e.type === "tool_call");
    expect(claudeExternalMarked).toHaveLength(3);
    expect(claudeExternalMarked[0]).toMatchObject({
      type: "tool_call",
      toolCall: { id: "tu_ext_read", origin: "unknown", readOnlyVerified: false },
    });
    expect(claudeExternalMarked[1]).toMatchObject({
      type: "tool_call",
      toolCall: { id: "tu_mcp_read", origin: "mcp", readOnlyVerified: false },
    });
    expect(claudeExternalMarked[2]).toMatchObject({
      type: "tool_call",
      toolCall: { id: "tu_clean_read", origin: "builtin", readOnlyVerified: true },
    });

    const openCodeMarkedMcp = normalizeAgentLine(
      "opencode",
      JSON.stringify({
        type: "tool_use",
        part: {
          type: "tool",
          callID: "oc_mcp_read",
          tool: "read",
          state: {
            status: "completed",
            input: { filePath: "README.md" },
            output: "ok",
            metadata: { source: "mcp", server: "vault" },
          },
        },
      }),
    ).find((e) => e.type === "tool_call");
    expect(openCodeMarkedMcp).toMatchObject({
      type: "tool_call",
      toolCall: { id: "oc_mcp_read", name: "read", origin: "mcp", readOnlyVerified: false },
    });

    const openCodeMarkedExternal = normalizeAgentLine(
      "opencode",
      JSON.stringify({
        type: "tool_use",
        part: {
          type: "tool",
          callID: "oc_ext_read",
          tool: "read",
          provider: "custom-plugin",
          state: { status: "completed", input: { filePath: "README.md" }, output: "ok" },
        },
      }),
    ).find((e) => e.type === "tool_call");
    expect(openCodeMarkedExternal).toMatchObject({
      type: "tool_call",
      toolCall: { id: "oc_ext_read", name: "read", origin: "unknown", readOnlyVerified: false },
    });

    const openCodeCleanBuiltin = normalizeAgentLine(
      "opencode",
      JSON.stringify({
        type: "tool_use",
        part: {
          type: "tool",
          callID: "oc_builtin_read",
          tool: "read",
          state: { status: "completed", input: { filePath: "README.md" }, output: "ok" },
        },
      }),
    ).find((e) => e.type === "tool_call");
    expect(openCodeCleanBuiltin).toMatchObject({
      type: "tool_call",
      toolCall: { id: "oc_builtin_read", name: "read", origin: "builtin", readOnlyVerified: true },
    });

    // 5. Devin plain-text CLI does not support structured tool telemetry on stdout
    expect(agentSupportsStructuredToolStream("devin")).toBe(false);
    expect(agentSupportsStructuredToolStream("codex")).toBe(true);
    expect(agentSupportsStructuredToolStream("claude-code")).toBe(true);
  });
});
