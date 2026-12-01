import type { AgentId, ToolCallItem, UsageStats } from "../../shared/types";
import type { NormalizedAgentEvent } from "./types";

export class LineBuffer {
  private remainder = "";
  private readonly onLine: (line: string) => void;

  constructor(onLine: (line: string) => void) {
    this.onLine = onLine;
  }

  push(chunk: string): void {
    this.remainder += chunk;
    const lines = this.remainder.split(/\r?\n/);
    this.remainder = lines.pop() ?? "";
    for (const line of lines) {
      if (line.length > 0) {
        this.onLine(line);
      }
    }
  }

  flush(): void {
    if (this.remainder.length > 0) {
      const last = this.remainder;
      this.remainder = "";
      this.onLine(last);
    }
  }
}

/**
 * Handles both single-line NDJSON (Codex, DeepSeek Harness) and multi-line pretty-printed
 * JSON objects (ZCode `--json`), falling back cleanly to plain text when stdout is not JSON.
 */
interface CodexStreamState {
  messages: Map<string, string>;
  toolSteps: number;
  seenClaudeMessageIds: Set<string>;
}

export class AgentStdoutParser {
  private readonly agentId: AgentId;
  private readonly onEvents: (events: NormalizedAgentEvent[], raw: string) => void;
  private readonly lineBuffer: LineBuffer;
  private jsonLines: string[] = [];
  private braceDepth = 0;
  private inString = false;
  private escaping = false;
  private readonly codexState: CodexStreamState = {
    messages: new Map<string, string>(),
    toolSteps: 0,
    seenClaudeMessageIds: new Set<string>(),
  };

  constructor(
    agentId: AgentId,
    onEvents: (events: NormalizedAgentEvent[], raw: string) => void,
  ) {
    this.agentId = agentId;
    this.onEvents = onEvents;
    this.lineBuffer = new LineBuffer((line) => this.handleLine(line));
  }

  push(chunk: string): void {
    this.lineBuffer.push(chunk);
  }

  flush(): void {
    this.lineBuffer.flush();
    if (this.jsonLines.length > 0) {
      const raw = this.jsonLines.join("\n");
      this.resetJsonBuffer();
      const events = normalizeAgentPayload(this.agentId, raw, this.codexState);
      this.onEvents(events, raw);
    }
  }

  private resetJsonBuffer(): void {
    this.jsonLines = [];
    this.braceDepth = 0;
    this.inString = false;
    this.escaping = false;
  }

  private advanceBraces(text: string): void {
    for (const ch of text) {
      if (this.escaping) {
        this.escaping = false;
        continue;
      }
      if (this.inString) {
        if (ch === "\\") {
          this.escaping = true;
        } else if (ch === '"') {
          this.inString = false;
        }
        continue;
      }
      if (ch === '"') {
        this.inString = true;
      } else if (ch === "{") {
        this.braceDepth += 1;
      } else if (ch === "}") {
        this.braceDepth -= 1;
      }
    }
  }

  private handleLine(line: string): void {
    if (this.jsonLines.length > 0) {
      this.jsonLines.push(line);
      this.advanceBraces(line);
      if (this.braceDepth <= 0) {
        const combined = this.jsonLines.join("\n");
        this.resetJsonBuffer();
        const events = normalizeAgentPayload(this.agentId, combined, this.codexState);
        this.onEvents(events, combined);
      }
      return;
    }

    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          this.onEvents(normalizeParsedRecord(this.agentId, parsed, this.codexState), line);
          return;
        }
      } catch {
        // Multi-line pretty-printed JSON object (e.g. ZCode `--json`)
        this.jsonLines = [line];
        this.braceDepth = 0;
        this.inString = false;
        this.escaping = false;
        this.advanceBraces(line);
        if (this.braceDepth <= 0) {
          this.resetJsonBuffer();
          this.onEvents([{ type: "text_delta", text: `${line}\n` }], line);
        }
        return;
      }
    }

    this.onEvents([{ type: "text_delta", text: `${line}\n` }], line);
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function extractTextFromContent(content: unknown): { text: string; thinking: string } {
  if (typeof content === "string") {
    return { text: content, thinking: "" };
  }
  if (Array.isArray(content)) {
    const texts: string[] = [];
    const thinkings: string[] = [];
    for (const block of content) {
      if (typeof block === "string") {
        texts.push(block);
        continue;
      }
      if (!isRecord(block)) continue;
      const blockType = asString(block.type)?.toLowerCase() ?? "";
      if (blockType === "thinking" || blockType === "reasoning") {
        const thought = asString(block.thinking) ?? asString(block.reasoning) ?? asString(block.text);
        if (thought) thinkings.push(thought);
      } else {
        const text = asString(block.text) ?? asString(block.content);
        if (text) texts.push(text);
      }
    }
    return { text: texts.join(""), thinking: thinkings.join("\n") };
  }
  if (isRecord(content)) {
    return {
      text: asString(content.text) ?? asString(content.content) ?? "",
      thinking: asString(content.thinking) ?? asString(content.reasoning) ?? "",
    };
  }
  return { text: "", thinking: "" };
}

function extractSessionId(record: JsonRecord): string | undefined {
  const direct =
    asString(record.session_id) ??
    asString(record.sessionId) ??
    asString(record.sessionID) ??
    asString(record.thread_id) ??
    asString(record.threadId) ??
    asString(record.conversation_id) ??
    asString(record.conversationId);
  if (direct) return direct;

  if (isRecord(record.session)) {
    const nested = asString(record.session.id) ?? asString(record.session.sessionId);
    if (nested) return nested;
  }
  if (isRecord(record.thread)) {
    const nested = asString(record.thread.id);
    if (nested) return nested;
  }
  if (isRecord(record.data)) {
    const nested = extractSessionId(record.data);
    if (nested) return nested;
  }
  return undefined;
}

function extractUsage(record: JsonRecord): UsageStats | undefined {
  const container =
    (isRecord(record.usage) && record.usage) ||
    (isRecord(record.stats) && record.stats) ||
    (isRecord(record.data) && isRecord(record.data.usage) && record.data.usage) ||
    null;
  if (!container) return undefined;

  const inputTokens =
    asNumber(container.input_tokens) ??
    asNumber(container.inputTokens) ??
    asNumber(container.prompt_tokens);
  const outputTokens =
    asNumber(container.output_tokens) ??
    asNumber(container.outputTokens) ??
    asNumber(container.completion_tokens);
  const anthropicCacheRead = asNumber(container.cache_read_input_tokens);
  const anthropicCacheWrite = asNumber(container.cache_creation_input_tokens);
  const cacheReadTokens =
    asNumber(container.cacheReadTokens) ??
    asNumber(container.cached_input_tokens) ??
    anthropicCacheRead;
  const cacheWriteTokens =
    asNumber(container.cacheWriteTokens) ?? anthropicCacheWrite;
  // Anthropic-style `input_tokens` excludes cache_read_input_tokens & cache_creation_input_tokens,
  // whereas OpenAI-style `input_tokens` already includes `cached_input_tokens`.
  const isAnthropicCacheShape =
    anthropicCacheRead !== undefined || anthropicCacheWrite !== undefined;
  const totalTokens =
    asNumber(container.total_tokens) ??
    asNumber(container.totalTokens) ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens +
        outputTokens +
        (isAnthropicCacheShape ? (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) : 0)
      : undefined);

  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

function normalizeCodexEvent(
  record: JsonRecord,
  codexState?: CodexStreamState,
): NormalizedAgentEvent[] {
  const events: NormalizedAgentEvent[] = [];
  const type = asString(record.type) ?? "";

  if (type === "thread.started") {
    const sessionId = asString(record.thread_id);
    if (sessionId) events.push({ type: "session", sessionId });
    return events;
  }

  if (type === "turn.started") {
    if (codexState) {
      codexState.toolSteps = 0;
    }
    return events;
  }

  if ((type === "item.started" || type === "item.updated" || type === "item.completed") && isRecord(record.item)) {
    const item = record.item;
    const itemType = asString(item.type) ?? "";
    const itemId = asString(item.id) ?? `codex_${itemType}_${Date.now()}`;

    if (
      type === "item.completed" &&
      codexState &&
      (itemType === "command_execution" ||
        itemType === "file_change" ||
        itemType === "mcp_tool_call" ||
        itemType === "web_search")
    ) {
      codexState.toolSteps += 1;
    }

    if (itemType === "agent_message") {
      const text = asString(item.text) ?? extractTextFromContent(item.content).text;
      if (text) {
        if (codexState) {
          codexState.messages.set(itemId, text);
          const combined = Array.from(codexState.messages.values())
            .filter((part) => part.trim().length > 0)
            .join("\n\n");
          if (combined) {
            events.push({ type: "text_replace", text: combined });
          }
        } else {
          events.push({ type: "text_replace", text });
        }
      }
      return events;
    }

    if (itemType === "reasoning") {
      const text = asString(item.text) ?? asString(item.summary);
      if (text && type === "item.completed") {
        events.push({ type: "thinking_delta", text: `${text}\n` });
      }
      return events;
    }

    if (itemType === "command_execution") {
      const command = asString(item.command) ?? "Shell 命令";
      const output = asString(item.aggregated_output) ?? asString(item.output);
      const exitCode = asNumber(item.exit_code);
      const status: ToolCallItem["status"] =
        type !== "item.completed"
          ? "running"
          : exitCode !== undefined && exitCode !== 0
            ? "error"
            : "done";
      events.push({
        type: "tool_call",
        toolCall: {
          id: itemId,
          name: "command_execution",
          summary: command,
          input: command,
          output,
          status,
        },
      });
      return events;
    }

    if (itemType === "file_change") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes
        .map((change) => (isRecord(change) ? asString(change.path) : undefined))
        .filter((p): p is string => Boolean(p));
      events.push({
        type: "tool_call",
        toolCall: {
          id: itemId,
          name: "file_change",
          summary: paths.length > 0 ? paths.join(", ") : "文件变更",
          output: JSON.stringify(changes, null, 2),
          status: type === "item.completed" ? "done" : "running",
        },
      });
      return events;
    }

    if (itemType === "mcp_tool_call" || itemType === "web_search") {
      const toolName = asString(item.tool) ?? asString(item.name) ?? itemType;
      events.push({
        type: "tool_call",
        toolCall: {
          id: itemId,
          name: toolName,
          summary: asString(item.query) ?? asString(item.server) ?? toolName,
          input: item.arguments !== undefined ? JSON.stringify(item.arguments, null, 2) : undefined,
          output:
            item.result !== undefined
              ? typeof item.result === "string"
                ? item.result
                : JSON.stringify(item.result, null, 2)
              : undefined,
          status: type === "item.completed" ? "done" : "running",
        },
      });
      return events;
    }
  }

  if (type === "turn.completed") {
    const usage = extractUsage(record);
    if (usage) {
      const observedCalls = (codexState?.toolSteps ?? 0) + 1;
      if (observedCalls > 1) {
        const cumIn = usage.inputTokens ?? 0;
        const cumOut = usage.outputTokens ?? 0;
        const cumCacheRead = usage.cacheReadTokens ?? 0;
        const cumCacheWrite = usage.cacheWriteTokens ?? 0;
        const cumTotal = usage.totalTokens ?? cumIn + cumOut;
        events.push({
          type: "usage",
          usage: {
            ...usage,
            cumulativeInputTokens: cumIn,
            cumulativeOutputTokens: cumOut,
            cumulativeCacheReadTokens: cumCacheRead,
            ...(cumCacheWrite > 0 ? { cumulativeCacheWriteTokens: cumCacheWrite } : {}),
            cumulativeTotalTokens: cumTotal,
            apiCalls: observedCalls,
          },
        });
      } else {
        events.push({ type: "usage", usage });
      }
    }
    return events;
  }

  if (type === "turn.failed" || type === "error") {
    const errorObj = isRecord(record.error) ? record.error : undefined;
    const message =
      asString(errorObj?.message) ?? asString(record.message) ?? asString(record.error) ?? "Codex 执行失败";
    events.push({ type: "error", message });
    return events;
  }

  return events;
}

function normalizeGenericJsonEvent(record: JsonRecord): NormalizedAgentEvent[] {
  const events: NormalizedAgentEvent[] = [];
  const sessionId = extractSessionId(record);
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  const usage = extractUsage(record);
  if (usage) {
    events.push({ type: "usage", usage });
  }

  const rawType = (asString(record.type) ?? asString(record.event) ?? asString(record.kind) ?? "").toLowerCase();
  const payload = isRecord(record.data) ? record.data : record;

  if (rawType === "error" || rawType.endsWith(".error") || rawType.endsWith(".failed")) {
    const errRecord = isRecord(payload.error) ? payload.error : undefined;
    const message =
      asString(errRecord?.message) ??
      asString(payload.message) ??
      asString(payload.error) ??
      asString(record.message) ??
      "智能体返回错误";
    events.push({ type: "error", message });
    return events;
  }

  if (
    rawType.includes("thinking") ||
    rawType.includes("reasoning") ||
    rawType.includes("thought")
  ) {
    const delta =
      asString(payload.delta) ??
      asString(payload.thinking) ??
      asString(payload.reasoning) ??
      asString(payload.text) ??
      asString(payload.content);
    if (delta) {
      events.push({ type: "thinking_delta", text: delta });
    }
    return events;
  }

  if (
    rawType.includes("tool") ||
    rawType.includes("command") ||
    rawType.includes("exec")
  ) {
    const id =
      asString(payload.tool_call_id) ??
      asString(payload.toolCallId) ??
      asString(payload.callId) ??
      asString(payload.id) ??
      `tool_${Date.now()}`;
    const name =
      asString(payload.tool_name) ??
      asString(payload.toolName) ??
      asString(payload.name) ??
      asString(payload.tool) ??
      rawType;
    const isEnd =
      rawType.includes("result") ||
      rawType.includes("end") ||
      rawType.includes("complete") ||
      rawType.includes("done") ||
      payload.status === "completed" ||
      payload.status === "done";
    const isErr = payload.is_error === true || payload.status === "error" || payload.status === "failed";
    const rawInput = payload.input ?? payload.args ?? payload.arguments ?? payload.command;
    const rawOutput = payload.output ?? payload.result ?? payload.stdout;
    const summary =
      asString(payload.summary) ??
      asString(payload.command) ??
      asString(payload.path) ??
      (typeof rawInput === "string" ? rawInput : undefined);

    events.push({
      type: "tool_call",
      toolCall: {
        id,
        name,
        summary,
        input:
          rawInput !== undefined
            ? typeof rawInput === "string"
              ? rawInput
              : JSON.stringify(rawInput, null, 2)
            : undefined,
        output:
          rawOutput !== undefined
            ? typeof rawOutput === "string"
              ? rawOutput
              : JSON.stringify(rawOutput, null, 2)
            : undefined,
        status: isErr ? "error" : isEnd ? "done" : "running",
      },
    });
    return events;
  }

  if (rawType.includes("delta") || rawType.includes("chunk")) {
    const deltaText =
      asString(payload.delta) ??
      asString(payload.text) ??
      asString(payload.content) ??
      (isRecord(payload.delta) ? asString(payload.delta.text) : undefined);
    if (deltaText) {
      events.push({ type: "text_delta", text: deltaText });
    }
    return events;
  }

  if (rawType === "text") {
    const fullText = asString(payload.text) ?? asString(payload.content);
    if (fullText) {
      events.push({ type: "text_replace", text: fullText });
    }
    return events;
  }

  const assistantLike =
    record.role === "assistant" ||
    payload.role === "assistant" ||
    ["assistant", "message", "final", "result", "response", "completed", "turn.completed", "run.completed"].includes(
      rawType,
    ) ||
    (rawType === "" &&
      (payload.response !== undefined ||
        payload.result !== undefined ||
        payload.finalMessage !== undefined ||
        payload.answer !== undefined ||
        payload.output !== undefined ||
        payload.message !== undefined));

  if (assistantLike) {
    const candidate =
      payload.finalMessage ??
      payload.response ??
      payload.answer ??
      payload.result ??
      payload.output ??
      payload.content ??
      payload.text ??
      (isRecord(payload.message) ? payload.message.content ?? payload.message.text : payload.message);
    const extracted = extractTextFromContent(candidate);
    if (extracted.thinking) {
      events.push({ type: "thinking_delta", text: extracted.thinking });
    }
    if (extracted.text) {
      events.push({ type: "text_replace", text: extracted.text.trim() });
    }
    return events;
  }

  return events;
}

function summarizeToolParams(params: unknown): string | undefined {
  if (typeof params === "string") {
    const trimmed = params.trim();
    return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed || undefined;
  }
  if (!isRecord(params)) return undefined;
  const preferredKeys = [
    "command",
    "CommandLine",
    "file_path",
    "filePath",
    "path",
    "Path",
    "pattern",
    "query",
    "url",
    "description",
  ];
  for (const key of preferredKeys) {
    const val = asString(params[key]);
    if (val) {
      return val.length > 140 ? `${val.slice(0, 137)}...` : val;
    }
  }
  for (const val of Object.values(params)) {
    if (typeof val === "string" && val.trim().length > 0) {
      const clean = val.trim();
      return clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
    }
  }
  return undefined;
}

function normalizeClaudeStyleEvent(
  record: JsonRecord,
  options: { skipAssistantTextBlocks: boolean; seenMessageIds?: Set<string> },
): NormalizedAgentEvent[] {
  const events: NormalizedAgentEvent[] = [];
  const type = (asString(record.type) ?? "").toLowerCase();

  const sessionId = extractSessionId(record);
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  if (type === "system") {
    return events;
  }

  if (type === "stream_event" && isRecord(record.event)) {
    const inner = record.event;
    const innerType = asString(inner.type) ?? "";
    if (innerType === "content_block_delta" && isRecord(inner.delta)) {
      const deltaType = asString(inner.delta.type) ?? "";
      if (deltaType === "text_delta") {
        const text = asString(inner.delta.text);
        if (text) events.push({ type: "text_delta", text });
      } else if (deltaType === "thinking_delta") {
        const thinking = asString(inner.delta.thinking) ?? asString(inner.delta.text);
        if (thinking) events.push({ type: "thinking_delta", text: thinking });
      }
    }
    return events;
  }

  if (type === "assistant" && isRecord(record.message)) {
    const msg = record.message;
    const msgId = asString(msg.id);
    const msgUsage = extractUsage(msg);
    // Claude Code stream-json emits multiple `assistant` frames per API step (thinking/text/tool_use)
    // sharing the same `message.id` & identical `message.usage`. Deduplicate by `msg.id` to avoid
    // 2x-4x inflated token & step counts.
    if (msgUsage) {
      if (!msgId || !options.seenMessageIds || !options.seenMessageIds.has(msgId)) {
        if (msgId && options.seenMessageIds) {
          options.seenMessageIds.add(msgId);
        }
        events.push({ type: "usage", usage: msgUsage });
      }
    }

    const blocks = Array.isArray(msg.content) ? msg.content : [];
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const blockType = (asString(block.type) ?? "").toLowerCase();
      if (blockType === "tool_use") {
        const id = asString(block.id) ?? `tool_${Date.now()}`;
        const name = asString(block.name) ?? "tool";
        events.push({
          type: "tool_call",
          toolCall: {
            id,
            name,
            summary: summarizeToolParams(block.input) ?? name,
            input:
              block.input !== undefined
                ? typeof block.input === "string"
                  ? block.input
                  : JSON.stringify(block.input, null, 2)
                : undefined,
            status: "running",
          },
        });
      } else if (!options.skipAssistantTextBlocks && blockType === "thinking") {
        const thinking = asString(block.thinking) ?? asString(block.text);
        if (thinking) events.push({ type: "thinking_delta", text: `${thinking}\n` });
      } else if (!options.skipAssistantTextBlocks && blockType === "text") {
        const text = asString(block.text);
        if (text) events.push({ type: "text_delta", text });
      }
    }
    return events;
  }

  if (type === "user" && isRecord(record.message)) {
    const blocks = Array.isArray(record.message.content) ? record.message.content : [];
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const blockType = (asString(block.type) ?? "").toLowerCase();
      if (blockType === "tool_result") {
        const id = asString(block.tool_use_id) ?? asString(block.id) ?? `tool_${Date.now()}`;
        const extracted = extractTextFromContent(block.content);
        const output =
          extracted.text ||
          (block.content !== undefined && typeof block.content !== "string"
            ? JSON.stringify(block.content, null, 2)
            : undefined);
        events.push({
          type: "tool_call",
          toolCall: {
            id,
            name: asString(block.name) ?? "tool_result",
            output,
            status: block.is_error === true ? "error" : "done",
          },
        });
      }
    }
    return events;
  }

  if (type === "result") {
    const usage = extractUsage(record);
    if (usage) {
      const numTurns = asNumber(record.num_turns);
      const cumIn = usage.inputTokens ?? 0;
      const cumOut = usage.outputTokens ?? 0;
      const cumCacheRead = usage.cacheReadTokens ?? 0;
      const cumCacheWrite = usage.cacheWriteTokens ?? 0;
      const cumTotal =
        usage.totalTokens ?? cumIn + cumOut + cumCacheRead + cumCacheWrite;
      events.push({
        type: "usage",
        usage: {
          ...usage,
          cumulativeInputTokens: cumIn,
          cumulativeOutputTokens: cumOut,
          cumulativeCacheReadTokens: cumCacheRead,
          ...(cumCacheWrite > 0 ? { cumulativeCacheWriteTokens: cumCacheWrite } : {}),
          cumulativeTotalTokens: cumTotal,
          apiCalls: numTurns ?? 1,
        },
      });
    }

    if (record.is_error === true || asString(record.subtype)?.toLowerCase().includes("error")) {
      const errMsg =
        asString(record.result) ?? asString(record.error) ?? asString(record.message) ?? "执行出错";
      events.push({ type: "error", message: errMsg });
      return events;
    }

    const resultText = asString(record.result);
    if (resultText && resultText.trim().length > 0) {
      events.push({ type: "text_replace", text: resultText.trim() });
    }
    return events;
  }

  return events;
}

function normalizeOpenCodeEvent(record: JsonRecord): NormalizedAgentEvent[] {
  const events: NormalizedAgentEvent[] = [];
  const type = (asString(record.type) ?? "").toLowerCase();
  const part = isRecord(record.part) ? record.part : undefined;
  const partType = (asString(part?.type) ?? "").toLowerCase();

  const sessionId = extractSessionId(record) ?? (part ? extractSessionId(part) : undefined);
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  if (type === "error") {
    const errObj = isRecord(record.error) ? record.error : undefined;
    const message =
      asString(errObj?.message) ??
      (isRecord(errObj?.data) ? asString(errObj.data.message) : undefined) ??
      asString(record.message) ??
      asString(record.error) ??
      "OpenCode 执行失败";
    events.push({ type: "error", message });
    return events;
  }

  if ((type === "text" || partType === "text") && part) {
    const text = asString(part.text);
    if (text) {
      events.push({ type: "text_delta", text });
    }
    return events;
  }

  if ((type === "reasoning" || partType === "reasoning") && part) {
    const text = asString(part.text);
    if (text) {
      events.push({ type: "thinking_delta", text });
    }
    return events;
  }

  if ((type === "tool_use" || partType === "tool" || partType === "tool-use") && part) {
    const id = asString(part.callID) ?? asString(part.id) ?? `oc_tool_${Date.now()}`;
    const name = asString(part.tool) ?? asString(part.name) ?? "tool";
    const state = isRecord(part.state) ? part.state : undefined;
    const rawStatus = (asString(state?.status) ?? "").toLowerCase();
    const status: ToolCallItem["status"] =
      rawStatus === "error" || rawStatus === "failed"
        ? "error"
        : rawStatus === "completed" || rawStatus === "done"
          ? "done"
          : "running";
    const rawInput = state?.input;
    const rawOutput = state?.output ?? state?.error;
    const summary = asString(state?.title) ?? summarizeToolParams(rawInput) ?? name;

    events.push({
      type: "tool_call",
      toolCall: {
        id,
        name,
        summary,
        input:
          rawInput !== undefined
            ? typeof rawInput === "string"
              ? rawInput
              : JSON.stringify(rawInput, null, 2)
            : undefined,
        output:
          rawOutput !== undefined
            ? typeof rawOutput === "string"
              ? rawOutput
              : JSON.stringify(rawOutput, null, 2)
            : undefined,
        status,
      },
    });
    return events;
  }

  if ((type === "step_finish" || partType === "step-finish") && part && isRecord(part.tokens)) {
    const tokens = part.tokens;
    const inputTokens = asNumber(tokens.input);
    const outputTokens = asNumber(tokens.output);
    const reasoningTokens = asNumber(tokens.reasoning) ?? 0;
    const cache = isRecord(tokens.cache) ? tokens.cache : undefined;
    const cacheReadTokens = asNumber(cache?.read);
    const cacheWriteTokens = asNumber(cache?.write);
    const totalTokens =
      asNumber(tokens.total) ??
      (inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens +
          outputTokens +
          reasoningTokens +
          (cacheReadTokens ?? 0) +
          (cacheWriteTokens ?? 0)
        : undefined);
    if (inputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined) {
      events.push({
        type: "usage",
        usage: {
          inputTokens,
          outputTokens,
          totalTokens,
          ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
        },
      });
    }
    return events;
  }

  return events;
}

function normalizeParsedRecord(
  agentId: AgentId,
  parsed: JsonRecord,
  codexState?: CodexStreamState,
): NormalizedAgentEvent[] {
  if (agentId === "codex") {
    const codexEvents = normalizeCodexEvent(parsed, codexState);
    if (codexEvents.length > 0) {
      return codexEvents;
    }
  }
  if (agentId === "claude-code" || agentId === "qoder") {
    const claudeEvents = normalizeClaudeStyleEvent(parsed, {
      skipAssistantTextBlocks: agentId === "claude-code",
      seenMessageIds: codexState?.seenClaudeMessageIds,
    });
    if (claudeEvents.length > 0) {
      return claudeEvents;
    }
  }
  if (agentId === "opencode") {
    const openCodeEvents = normalizeOpenCodeEvent(parsed);
    if (openCodeEvents.length > 0) {
      return openCodeEvents;
    }
  }
  return normalizeGenericJsonEvent(parsed);
}

export function normalizeAgentPayload(
  agentId: AgentId,
  payload: string,
  codexState?: CodexStreamState,
): NormalizedAgentEvent[] {
  const trimmed = payload.trim();
  if (!trimmed) return [];

  if (!trimmed.startsWith("{")) {
    return [{ type: "text_delta", text: `${payload}\n` }];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [{ type: "text_delta", text: `${payload}\n` }];
  }

  if (!isRecord(parsed)) {
    return [];
  }

  return normalizeParsedRecord(agentId, parsed, codexState);
}

export function normalizeAgentLine(agentId: AgentId, line: string): NormalizedAgentEvent[] {
  return normalizeAgentPayload(agentId, line);
}
