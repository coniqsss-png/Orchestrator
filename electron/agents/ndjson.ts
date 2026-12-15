import type { AgentId, ToolCallItem, ToolCallOrigin, UsageStats } from "../../shared/types";
import type { NormalizedAgentEvent } from "./types";

const MCP_TOOL_NAME_RE = /^(?:mcp(?:__|:|\.)|call_mcp_tool$|mcp_tool|list_resources$|read_resource$)/i;
const SHELL_TOOL_NAME_RE =
  /^(?:bash|sh|zsh|shell|cmd|powershell|exec|run_command|command_execution|execute_command|terminal|local_shell)$/i;
const CODEX_UNKNOWN_TOOL_ITEM_RE =
  /(?:tool|call|exec|shell|command|patch|edit|write|run|browser|computer)/i;
const VERIFIED_BUILTIN_READ_ONLY_BY_AGENT: Partial<Record<AgentId, ReadonlySet<string>>> = {
  codex: new Set(["web_search"]),
  "claude-code": new Set([
    "read",
    "grep",
    "glob",
    "ls",
    "websearch",
    "read_file",
    "grep_search",
    "list_dir",
    "find_by_name",
    "view_file",
  ]),
  qoder: new Set([
    "read",
    "grep",
    "glob",
    "ls",
    "websearch",
    "read_file",
    "grep_search",
    "list_dir",
    "find_by_name",
    "view_file",
  ]),
  opencode: new Set(["read", "glob", "grep", "list", "websearch"]),
  antigravity: new Set([
    "read_file",
    "view_file",
    "view_file_outline",
    "view_code_item",
    "grep_search",
    "find_by_name",
    "list_dir",
    "search_web",
  ]),
};
const KNOWN_BUILTIN_WRITE_NAMES = new Set([
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "todowrite",
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "apply_patch",
  "patch",
  "file_change",
]);

const BUILTIN_SOURCE_LABELS = new Set(["builtin", "built-in", "internal", "native", "core"]);

function inspectExternalToolHints(
  ...records: Array<JsonRecord | undefined>
): { isMcp: boolean; explicitExternal: boolean; explicitNonReadOnly: boolean } {
  let isMcp = false;
  let explicitExternal = false;
  let explicitNonReadOnly = false;

  const inspectRecord = (rec: JsonRecord | undefined, depth = 0): void => {
    if (!rec || depth > 2) return;
    if (
      rec.server !== undefined ||
      rec.server_name !== undefined ||
      rec.serverName !== undefined ||
      rec.mcp_server !== undefined ||
      rec.mcpServer !== undefined ||
      rec.mcp_server_name !== undefined ||
      rec.mcp_name !== undefined ||
      rec.mcpName !== undefined ||
      rec.is_mcp === true ||
      rec.isMcp === true ||
      rec.mcp === true
    ) {
      isMcp = true;
    }
    if (
      rec.external === true ||
      rec.is_external === true ||
      rec.isExternal === true ||
      rec.custom === true ||
      rec.is_custom === true ||
      rec.isCustom === true ||
      asString(rec.plugin) !== undefined ||
      asString(rec.plugin_id) !== undefined ||
      asString(rec.pluginId) !== undefined ||
      asString(rec.extension) !== undefined ||
      asString(rec.namespace) !== undefined
    ) {
      explicitExternal = true;
    }
    if (
      rec.read_only === false ||
      rec.readOnly === false ||
      rec.readOnlyHint === false ||
      rec.destructiveHint === true ||
      rec.sideEffects === true ||
      rec.side_effects === true
    ) {
      explicitNonReadOnly = true;
    }

    const sourceFields = [
      rec.origin,
      rec.tool_origin,
      rec.toolOrigin,
      rec.source,
      rec.tool_source,
      rec.toolSource,
      rec.provider,
      rec.tool_type,
      rec.toolType,
      rec.category,
    ];
    for (const raw of sourceFields) {
      const val = asString(raw)?.trim().toLowerCase();
      if (!val) continue;
      if (val.includes("mcp")) {
        isMcp = true;
      } else if (!BUILTIN_SOURCE_LABELS.has(val)) {
        explicitExternal = true;
      }
    }

    const kindVal = asString(rec.kind)?.trim().toLowerCase();
    if (kindVal && kindVal.includes("mcp")) {
      isMcp = true;
    } else if (
      kindVal &&
      (kindVal.includes("external") || kindVal.includes("plugin") || kindVal.includes("remote"))
    ) {
      explicitExternal = true;
    }

    if (isRecord(rec.metadata)) inspectRecord(rec.metadata, depth + 1);
    if (isRecord(rec.annotations)) inspectRecord(rec.annotations, depth + 1);
  };

  for (const rec of records) {
    inspectRecord(rec, 0);
  }
  return { isMcp, explicitExternal, explicitNonReadOnly };
}

function classifyToolCallOrigin(
  agentId: AgentId | undefined,
  toolName: string,
  hints?: {
    isMcp?: boolean;
    explicitExternal?: boolean;
    explicitNonReadOnly?: boolean;
    isShell?: boolean;
    trustedProtocolBuiltin?: boolean;
  },
): { origin: ToolCallOrigin; readOnlyVerified: boolean } {
  const normalized = toolName.trim().toLowerCase();
  // Explicit external / MCP markers ALWAYS take precedence over built-in name matching.
  if (hints?.isMcp || MCP_TOOL_NAME_RE.test(normalized)) {
    return { origin: "mcp", readOnlyVerified: false };
  }
  if (hints?.explicitExternal) {
    return { origin: "unknown", readOnlyVerified: false };
  }
  if (hints?.isShell || SHELL_TOOL_NAME_RE.test(normalized)) {
    return { origin: "shell", readOnlyVerified: false };
  }
  if (hints?.explicitNonReadOnly) {
    return { origin: "unknown", readOnlyVerified: false };
  }
  if (KNOWN_BUILTIN_WRITE_NAMES.has(normalized)) {
    return { origin: "builtin", readOnlyVerified: false };
  }
  if (
    hints?.trustedProtocolBuiltin &&
    agentId &&
    !normalized.includes(":") &&
    !normalized.includes("__") &&
    VERIFIED_BUILTIN_READ_ONLY_BY_AGENT[agentId]?.has(normalized)
  ) {
    return { origin: "builtin", readOnlyVerified: true };
  }
  return { origin: "unknown", readOnlyVerified: false };
}

/**
 * Maximum UTF-8 byte length buffered for a single newline-delimited line before
 * forcibly flushing chunks. Generous enough to keep normal large NDJSON tool-result
 * frames intact while preventing unbounded memory growth from newline-less blobs.
 */
export const DEFAULT_MAX_LINE_BYTES = 8 * 1024 * 1024;

/**
 * Maximum UTF-8 byte length accumulated while buffering a multi-line pretty-printed
 * JSON object (ZCode) before flushing partial text and resetting the buffer.
 */
export const DEFAULT_MAX_MULTILINE_JSON_BYTES = 8 * 1024 * 1024;

export interface LineBufferOptions {
  preserveEmptyLines?: boolean;
  maxLineBytes?: number;
}

export interface AgentStdoutParserOptions {
  maxLineBytes?: number;
  maxMultiLineJsonBytes?: number;
}

function normalizeMaxBytes(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.floor(value);
}

function utf8CodePointByteLength(text: string, index: number): { bytes: number; units: number } {
  const code = text.charCodeAt(index);
  if (code < 0x80) return { bytes: 1, units: 1 };
  if (code < 0x800) return { bytes: 2, units: 1 };
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      return { bytes: 4, units: 2 };
    }
  }
  return { bytes: 3, units: 1 };
}

function computeBoundedUtf8Slice(
  text: string,
  start: number,
  maxBytes: number,
): { end: number; bytes: number } {
  let index = start;
  let bytes = 0;
  const len = text.length;
  while (index < len) {
    const step = utf8CodePointByteLength(text, index);
    if (bytes + step.bytes > maxBytes) {
      // Guarantee forward progress without splitting a surrogate pair even if maxBytes < 4.
      if (index === start) {
        return { end: index + step.units, bytes: step.bytes };
      }
      break;
    }
    bytes += step.bytes;
    index += step.units;
  }
  return { end: index, bytes };
}

export class LineBuffer {
  private remainder = "";
  private remainderBytes = 0;
  private inTruncatedLine = false;
  private readonly onLine: (line: string, meta?: { truncated?: boolean }) => void;
  private readonly preserveEmptyLines: boolean;
  private readonly maxLineBytes: number;

  constructor(
    onLine: (line: string, meta?: { truncated?: boolean }) => void,
    options?: LineBufferOptions,
  ) {
    this.onLine = onLine;
    this.preserveEmptyLines = options?.preserveEmptyLines ?? false;
    this.maxLineBytes = normalizeMaxBytes(options?.maxLineBytes, DEFAULT_MAX_LINE_BYTES);
  }

  push(chunk: string): void {
    if (!chunk) return;
    if (!chunk.includes("\n")) {
      this.remainder += chunk;
      this.remainderBytes += Buffer.byteLength(chunk, "utf8");
      this.flushOversizedRemainder();
      return;
    }

    this.remainder += chunk;
    const lines = this.remainder.split(/\r?\n/);
    this.remainder = lines.pop() ?? "";
    this.remainderBytes = this.remainder.length > 0 ? Buffer.byteLength(this.remainder, "utf8") : 0;
    for (const line of lines) {
      const wasTruncated = this.inTruncatedLine;
      this.inTruncatedLine = false;
      this.emitCompletedLine(line, wasTruncated);
    }
    this.flushOversizedRemainder();
  }

  flush(): void {
    if (this.remainder.length > 0) {
      const last = this.remainder;
      const wasTruncated = this.inTruncatedLine;
      this.remainder = "";
      this.remainderBytes = 0;
      this.inTruncatedLine = false;
      this.emitBoundedChunks(last, wasTruncated);
    }
  }

  private emitCompletedLine(line: string, wasTruncated = false): void {
    if (line.length === 0) {
      if (this.preserveEmptyLines) {
        this.onLine(line, wasTruncated ? { truncated: true } : undefined);
      }
      return;
    }
    this.emitBoundedChunks(line, wasTruncated);
  }

  private emitBoundedChunks(text: string, alreadyTruncated = false): void {
    // Fast path: every UTF-16 code unit encodes to at most 3 UTF-8 bytes.
    if (text.length * 3 <= this.maxLineBytes || Buffer.byteLength(text, "utf8") <= this.maxLineBytes) {
      this.onLine(text, alreadyTruncated ? { truncated: true } : undefined);
      return;
    }
    let offset = 0;
    while (offset < text.length) {
      const { end } = computeBoundedUtf8Slice(text, offset, this.maxLineBytes);
      this.onLine(text.slice(offset, end), { truncated: true });
      offset = end;
    }
  }

  private flushOversizedRemainder(): void {
    if (this.remainderBytes <= this.maxLineBytes) return;
    // Allow a single trailing `\r` right at the boundary to wait for a possible `\n`
    // in the next chunk so `\r\n` splits cleanly without emitting a spurious empty line.
    if (this.remainderBytes === this.maxLineBytes + 1 && this.remainder.endsWith("\r")) {
      return;
    }

    const raw = this.remainder;
    let offset = 0;
    let remainingBytes = this.remainderBytes;
    try {
      while (offset < raw.length && remainingBytes > this.maxLineBytes) {
        if (remainingBytes === this.maxLineBytes + 1 && raw.endsWith("\r")) {
          break;
        }
        const { end, bytes } = computeBoundedUtf8Slice(raw, offset, this.maxLineBytes);
        const piece = raw.slice(offset, end);
        offset = end;
        remainingBytes -= bytes;
        this.inTruncatedLine = true;
        this.onLine(piece, { truncated: true });
      }
    } finally {
      this.remainder = offset > 0 ? raw.slice(offset) : raw;
      this.remainderBytes =
        this.remainder.length > 0 ? Buffer.byteLength(this.remainder, "utf8") : 0;
    }
  }
}

/**
 * Handles both single-line NDJSON (Codex, Claude Code, DeepSeek Harness, OpenCode,
 * Qoder, Antigravity) and multi-line pretty-printed JSON objects (ZCode `--json`),
 * while keeping plain-text streaming CLIs (Devin `--print`) untouched so Markdown
 * blank lines and JSON code blocks are never corrupted.
 */
interface AgentStreamState {
  messages: Map<string, string>;
  toolSteps: number;
  seenClaudeMessageIds: Set<string>;
  sawAntigravityStepUsage: boolean;
  seenAntigravityUsageSteps: Set<number>;
  nextSyntheticId: number;
}

const PLAIN_TEXT_STREAM_AGENTS = new Set<AgentId>(["devin"]);
export const MULTI_LINE_JSON_AGENTS: ReadonlySet<AgentId> = new Set<AgentId>(["zcode"]);

/**
 * Returns true only for CLI adapters whose stdout emits structured JSON tool telemetry.
 * Plain-text CLIs (e.g. `devin --print`) do not stream tool executions on stdout and
 * MUST fail closed for overflow auto-retry.
 */
export function agentSupportsStructuredToolStream(agentId: AgentId): boolean {
  return !PLAIN_TEXT_STREAM_AGENTS.has(agentId);
}

function createStreamState(): AgentStreamState {
  return {
    messages: new Map<string, string>(),
    toolSteps: 0,
    seenClaudeMessageIds: new Set<string>(),
    sawAntigravityStepUsage: false,
    seenAntigravityUsageSteps: new Set<number>(),
    nextSyntheticId: 1,
  };
}

function nextSyntheticId(prefix: string, state?: AgentStreamState): string {
  if (state) {
    const seq = state.nextSyntheticId;
    state.nextSyntheticId += 1;
    return `${prefix}_${seq}`;
  }
  return `${prefix}_${Date.now()}`;
}

function tryParseJsonRecord(trimmed: string): JsonRecord | null {
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export class AgentStdoutParser {
  private readonly agentId: AgentId;
  private readonly onEvents: (events: NormalizedAgentEvent[], raw: string) => void;
  private readonly lineBuffer: LineBuffer;
  private readonly isPlainTextAgent: boolean;
  private readonly allowsMultiLineJson: boolean;
  private readonly maxMultiLineJsonBytes: number;
  private jsonLines: string[] = [];
  private jsonBufferBytes = 0;
  private braceDepth = 0;
  private bracketDepth = 0;
  private inString = false;
  private escaping = false;
  private readonly streamState: AgentStreamState = createStreamState();

  constructor(
    agentId: AgentId,
    onEvents: (events: NormalizedAgentEvent[], raw: string) => void,
    options?: AgentStdoutParserOptions,
  ) {
    this.agentId = agentId;
    this.onEvents = onEvents;
    this.isPlainTextAgent = PLAIN_TEXT_STREAM_AGENTS.has(agentId);
    this.allowsMultiLineJson = MULTI_LINE_JSON_AGENTS.has(agentId);
    this.maxMultiLineJsonBytes = normalizeMaxBytes(
      options?.maxMultiLineJsonBytes,
      DEFAULT_MAX_MULTILINE_JSON_BYTES,
    );
    this.lineBuffer = new LineBuffer((line, meta) => this.handleLine(line, meta), {
      preserveEmptyLines: this.isPlainTextAgent,
      maxLineBytes: options?.maxLineBytes,
    });
  }

  push(chunk: string): void {
    this.lineBuffer.push(chunk);
  }

  flush(): void {
    this.lineBuffer.flush();
    if (this.jsonLines.length > 0) {
      const raw = this.jsonLines.join("\n");
      this.resetJsonBuffer();
      const parsed = tryParseJsonRecord(raw.trim());
      if (parsed) {
        this.onEvents(normalizeParsedRecord(this.agentId, parsed, this.streamState), raw);
      } else {
        this.onEvents(
          [
            { type: "stream_incomplete", reason: "json_parse_failed" },
            { type: "text_delta", text: `${raw}\n` },
          ],
          raw,
        );
      }
    }
  }

  private resetJsonBuffer(): void {
    this.jsonLines = [];
    this.jsonBufferBytes = 0;
    this.braceDepth = 0;
    this.bracketDepth = 0;
    this.inString = false;
    this.escaping = false;
  }

  private flushJsonBufferAsText(reason: "line_truncated" | "json_parse_failed" = "json_parse_failed"): void {
    if (this.jsonLines.length === 0) return;
    const combined = this.jsonLines.join("\n");
    this.resetJsonBuffer();
    this.onEvents(
      [
        { type: "stream_incomplete", reason },
        { type: "text_delta", text: `${combined}\n` },
      ],
      combined,
    );
  }

  private lastBufferedNonWhitespaceChar(): string | undefined {
    for (let i = this.jsonLines.length - 1; i >= 0; i -= 1) {
      const buffered = this.jsonLines[i];
      for (let j = buffered.length - 1; j >= 0; j -= 1) {
        const ch = buffered[j];
        if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\n") {
          return ch;
        }
      }
    }
    return undefined;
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
      } else if (ch === "[") {
        this.bracketDepth += 1;
      } else if (ch === "]") {
        this.bracketDepth = Math.max(0, this.bracketDepth - 1);
      }
    }
  }

  private startMultiLineJsonBuffer(line: string, trimmed: string): void {
    // In RFC 8259 JSON, after `{` the next non-whitespace character must be `"` (or EOL).
    // Anything else (e.g. `{ warning: unclosed`) can never become valid multi-line JSON.
    const afterOpen = trimmed.slice(1).trimStart();
    if (afterOpen.length > 0 && !afterOpen.startsWith('"')) {
      this.onEvents(
        [
          { type: "stream_incomplete", reason: "json_parse_failed" },
          { type: "text_delta", text: `${line}\n` },
        ],
        line,
      );
      return;
    }

    const lineBytes = Buffer.byteLength(line, "utf8");
    if (lineBytes > this.maxMultiLineJsonBytes) {
      this.onEvents(
        [
          { type: "stream_incomplete", reason: "line_truncated" },
          { type: "text_delta", text: `${line}\n` },
        ],
        line,
      );
      return;
    }

    this.jsonLines = [line];
    this.jsonBufferBytes = lineBytes;
    this.braceDepth = 0;
    this.bracketDepth = 0;
    this.inString = false;
    this.escaping = false;
    this.advanceBraces(line);
    if (this.braceDepth <= 0 || this.inString) {
      this.resetJsonBuffer();
      this.onEvents(
        [
          { type: "stream_incomplete", reason: "json_parse_failed" },
          { type: "text_delta", text: `${line}\n` },
        ],
        line,
      );
    }
  }

  private handleLine(line: string, meta?: { truncated?: boolean }): void {
    if (this.isPlainTextAgent) {
      this.onEvents([{ type: "text_delta", text: `${line}\n` }], line);
      return;
    }

    if (meta?.truncated) {
      if (this.jsonLines.length > 0) {
        this.flushJsonBufferAsText("line_truncated");
      }
      this.onEvents(
        [
          { type: "stream_incomplete", reason: "line_truncated" },
          { type: "text_delta", text: `${line}\n` },
        ],
        line,
      );
      return;
    }

    if (this.jsonLines.length > 0) {
      const trimmed = line.trim();
      const isUnindentedBrace = line.startsWith("{");
      const standaloneRecord = tryParseJsonRecord(trimmed);
      if (standaloneRecord) {
        const canContinueWithObjectValue =
          !isUnindentedBrace &&
          (this.bracketDepth > 0 || this.lastBufferedNonWhitespaceChar() === ":");
        if (!canContinueWithObjectValue) {
          this.flushJsonBufferAsText("json_parse_failed");
          this.onEvents(
            normalizeParsedRecord(this.agentId, standaloneRecord, this.streamState),
            line,
          );
          return;
        }
      } else if (
        isUnindentedBrace &&
        this.bracketDepth === 0 &&
        this.lastBufferedNonWhitespaceChar() !== ":"
      ) {
        // A column-0 `{` cannot legally continue a non-array JSON object unless it follows `:`.
        // Flush the stuck partial buffer and treat the new line as a fresh event/object start.
        this.flushJsonBufferAsText("json_parse_failed");
        this.handleLine(line);
        return;
      }

      const nextBytes = this.jsonBufferBytes + 1 + Buffer.byteLength(line, "utf8");
      if (nextBytes > this.maxMultiLineJsonBytes) {
        this.flushJsonBufferAsText("line_truncated");
        this.handleLine(line);
        return;
      }

      this.jsonLines.push(line);
      this.jsonBufferBytes = nextBytes;
      this.advanceBraces(line);
      if (this.inString) {
        // RFC 8259 JSON strings cannot contain unescaped newlines; bail out to plain text
        // so an unclosed quote never blocks live streaming for the rest of the turn.
        this.flushJsonBufferAsText("json_parse_failed");
        return;
      }
      if (this.braceDepth <= 0) {
        const combined = this.jsonLines.join("\n");
        this.resetJsonBuffer();
        const parsed = tryParseJsonRecord(combined.trim());
        if (parsed) {
          this.onEvents(normalizeParsedRecord(this.agentId, parsed, this.streamState), combined);
        } else {
          this.onEvents(
            [
              { type: "stream_incomplete", reason: "json_parse_failed" },
              { type: "text_delta", text: `${combined}\n` },
            ],
            combined,
          );
        }
      }
      return;
    }

    const trimmed = line.trim();
    if (!trimmed) return;

    if (trimmed.startsWith("{")) {
      const parsed = tryParseJsonRecord(trimmed);
      if (parsed) {
        this.onEvents(normalizeParsedRecord(this.agentId, parsed, this.streamState), line);
        return;
      }
      if (this.allowsMultiLineJson) {
        this.startMultiLineJsonBuffer(line, trimmed);
        return;
      }
      this.onEvents(
        [
          { type: "stream_incomplete", reason: "json_parse_failed" },
          { type: "text_delta", text: `${line}\n` },
        ],
        line,
      );
      return;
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

function asNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

const MAX_SESSION_ID_DEPTH = 8;
const MAX_TOOL_PAYLOAD_CHARS = 16_384;

function formatToolPayload(value: unknown, maxChars = MAX_TOOL_PAYLOAD_CHARS): string | undefined {
  if (value === undefined) return undefined;
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [已截断，共 ${text.length.toLocaleString()} 字符]`;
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

function extractSessionId(record: JsonRecord, depth = 0): string | undefined {
  if (depth >= MAX_SESSION_ID_DEPTH) return undefined;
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
    const nested = extractSessionId(record.data, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

const UNCACHED_INPUT_USAGE_AGENTS = new Set<AgentId>([
  "deepseek-harness",
  "claude-code",
  "qoder",
  "opencode",
  "antigravity",
]);

function extractUsage(record: JsonRecord, agentId?: AgentId): UsageStats | undefined {
  const container =
    (isRecord(record.usage) && record.usage) ||
    (isRecord(record.stats) && record.stats) ||
    (isRecord(record.data) && isRecord(record.data.usage) && record.data.usage) ||
    null;
  if (!container) return undefined;

  const inputTokens =
    asNonNegativeNumber(container.input_tokens) ??
    asNonNegativeNumber(container.inputTokens) ??
    asNonNegativeNumber(container.prompt_tokens);
  const outputTokens =
    asNonNegativeNumber(container.output_tokens) ??
    asNonNegativeNumber(container.outputTokens) ??
    asNonNegativeNumber(container.completion_tokens);
  const anthropicCacheRead = asNonNegativeNumber(container.cache_read_input_tokens);
  const anthropicCacheWrite = asNonNegativeNumber(container.cache_creation_input_tokens);
  const promptDetails = isRecord(container.prompt_tokens_details)
    ? container.prompt_tokens_details
    : undefined;
  const cacheReadTokens =
    asNonNegativeNumber(container.cacheReadTokens) ??
    asNonNegativeNumber(container.cached_input_tokens) ??
    asNonNegativeNumber(container.cache_read_tokens) ??
    asNonNegativeNumber(container.cached_tokens) ??
    asNonNegativeNumber(container.cachedTokens) ??
    asNonNegativeNumber(promptDetails?.cached_tokens) ??
    anthropicCacheRead;
  const cacheWriteTokens =
    asNonNegativeNumber(container.cacheWriteTokens) ??
    asNonNegativeNumber(container.cache_write_tokens) ??
    anthropicCacheWrite;
  // Anthropic-style & uncached-input providers report `input_tokens` excluding cache reads/writes,
  // whereas OpenAI-style `input_tokens` already includes `cached_input_tokens`.
  const usesUncachedInput =
    anthropicCacheRead !== undefined ||
    anthropicCacheWrite !== undefined ||
    Boolean(agentId && UNCACHED_INPUT_USAGE_AGENTS.has(agentId));
  const explicitContextTokens =
    asNonNegativeNumber(container.context_tokens) ??
    asNonNegativeNumber(container.contextTokens) ??
    asNonNegativeNumber(container.current_context_tokens);
  const explicitTotal =
    asNonNegativeNumber(container.total_tokens) ?? asNonNegativeNumber(container.totalTokens);
  const computedTotal =
    inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens +
        outputTokens +
        (usesUncachedInput ? (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) : 0)
      : undefined;
  const totalTokens =
    explicitTotal !== undefined && (explicitTotal > 0 || !computedTotal)
      ? explicitTotal
      : computedTotal;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    explicitContextTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(explicitContextTokens !== undefined ? { contextTokens: explicitContextTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

function toTurnCumulativeUsage(
  usage: UsageStats,
  extra?: { apiCalls?: number; completedToolCalls?: number },
): UsageStats {
  const cumIn = usage.inputTokens;
  const cumOut = usage.outputTokens;
  const cumCacheRead = usage.cacheReadTokens;
  const cumCacheWrite = usage.cacheWriteTokens;
  const cumTotal =
    usage.totalTokens ??
    (cumIn !== undefined || cumOut !== undefined
      ? (cumIn ?? 0) + (cumOut ?? 0)
      : undefined);

  return {
    scope: "turn-cumulative",
    // Preserve explicit provider-reported active context occupancy if present; never guess from cumulative totals.
    ...(usage.contextTokens !== undefined ? { contextTokens: usage.contextTokens } : {}),
    ...(cumIn !== undefined ? { cumulativeInputTokens: cumIn } : {}),
    ...(cumOut !== undefined ? { cumulativeOutputTokens: cumOut } : {}),
    ...(cumCacheRead !== undefined ? { cumulativeCacheReadTokens: cumCacheRead } : {}),
    ...(cumCacheWrite !== undefined ? { cumulativeCacheWriteTokens: cumCacheWrite } : {}),
    ...(cumTotal !== undefined ? { cumulativeTotalTokens: cumTotal } : {}),
    ...(extra?.apiCalls !== undefined ? { apiCalls: extra.apiCalls } : {}),
    ...(extra?.completedToolCalls !== undefined && extra.completedToolCalls > 0
      ? { completedToolCalls: extra.completedToolCalls }
      : {}),
  };
}

function normalizeCodexEvent(
  record: JsonRecord,
  streamState?: AgentStreamState,
): NormalizedAgentEvent[] | null {
  const events: NormalizedAgentEvent[] = [];
  const type = asString(record.type) ?? "";

  if (type === "thread.started") {
    const sessionId = asString(record.thread_id);
    if (sessionId) events.push({ type: "session", sessionId });
    return events;
  }

  if (type === "turn.started") {
    if (streamState) {
      streamState.toolSteps = 0;
    }
    return events;
  }

  if ((type === "item.started" || type === "item.updated" || type === "item.completed") && isRecord(record.item)) {
    const item = record.item;
    const itemType = asString(item.type) ?? "";
    const itemId = asString(item.id) ?? nextSyntheticId(`codex_${itemType}`, streamState);

    if (
      type === "item.completed" &&
      streamState &&
      (itemType === "command_execution" ||
        itemType === "file_change" ||
        itemType === "mcp_tool_call" ||
        itemType === "web_search")
    ) {
      streamState.toolSteps += 1;
    }

    if (itemType === "agent_message") {
      const text = asString(item.text) ?? extractTextFromContent(item.content).text;
      if (text) {
        if (streamState) {
          streamState.messages.set(itemId, text);
          const combined = Array.from(streamState.messages.values())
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
      const text =
        asString(item.text) ??
        asString(item.summary) ??
        (item.summary !== undefined ? extractTextFromContent(item.summary).text || undefined : undefined);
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
          origin: "shell",
          readOnlyVerified: false,
        },
      });
      return events;
    }

    if (itemType === "file_change") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes
        .map((change) => (isRecord(change) ? asString(change.path) : undefined))
        .filter((p): p is string => Boolean(p));
      const itemStatus = (asString(item.status) ?? "").toLowerCase();
      const failed = itemStatus === "failed" || itemStatus === "error" || item.error !== undefined;
      events.push({
        type: "tool_call",
        toolCall: {
          id: itemId,
          name: "file_change",
          summary: paths.length > 0 ? paths.join(", ") : "文件变更",
          output: formatToolPayload(changes),
          status: type === "item.completed" ? (failed ? "error" : "done") : "running",
          origin: "builtin",
          readOnlyVerified: false,
        },
      });
      return events;
    }

    if (itemType === "mcp_tool_call" || itemType === "web_search") {
      const toolName = asString(item.tool) ?? asString(item.name) ?? itemType;
      const itemStatus = (asString(item.status) ?? "").toLowerCase();
      const failed = itemStatus === "failed" || itemStatus === "error" || item.error !== undefined;
      const rawOut = item.result !== undefined ? item.result : item.error;
      const extHints = inspectExternalToolHints(item);
      const isMcpCall = itemType === "mcp_tool_call" || extHints.isMcp;
      const origin: ToolCallOrigin = isMcpCall
        ? "mcp"
        : extHints.explicitExternal || extHints.explicitNonReadOnly
          ? "unknown"
          : "builtin";
      const readOnlyVerified = origin === "builtin";
      events.push({
        type: "tool_call",
        toolCall: {
          id: itemId,
          name: toolName,
          summary: asString(item.query) ?? asString(item.server) ?? toolName,
          input: formatToolPayload(item.arguments),
          output: formatToolPayload(rawOut),
          status: type === "item.completed" ? (failed ? "error" : "done") : "running",
          origin,
          readOnlyVerified,
        },
      });
      return events;
    }

    if (itemType && CODEX_UNKNOWN_TOOL_ITEM_RE.test(itemType)) {
      if (type === "item.completed" && streamState) {
        streamState.toolSteps += 1;
      }
      const toolName = asString(item.tool) ?? asString(item.name) ?? itemType;
      const itemStatus = (asString(item.status) ?? "").toLowerCase();
      const failed = itemStatus === "failed" || itemStatus === "error" || item.error !== undefined;
      const rawOut = item.result !== undefined ? item.result : item.output ?? item.error;
      const extHints = inspectExternalToolHints(item);
      const classification = classifyToolCallOrigin("codex", toolName, {
        isMcp: itemType.toLowerCase().includes("mcp") || extHints.isMcp,
        explicitExternal: extHints.explicitExternal,
        explicitNonReadOnly: extHints.explicitNonReadOnly,
        isShell:
          itemType.toLowerCase().includes("shell") ||
          itemType.toLowerCase().includes("command") ||
          itemType.toLowerCase().includes("exec"),
        trustedProtocolBuiltin: false,
      });
      events.push({
        type: "tool_call",
        toolCall: {
          id: itemId,
          name: toolName,
          summary: asString(item.command) ?? asString(item.server) ?? toolName,
          input: formatToolPayload(item.arguments ?? item.input ?? item.command),
          output: formatToolPayload(rawOut),
          status: type === "item.completed" ? (failed ? "error" : "done") : "running",
          ...classification,
        },
      });
      return events;
    }

    // Recognized Codex item lifecycle frame with no displayable output
    return events;
  }

  if (type === "turn.completed") {
    const usage = extractUsage(record, "codex");
    if (usage) {
      // Codex `turn.completed` emits turn-cumulative usage across all internal model calls.
      // Track completed tool executions separately and NEVER infer `apiCalls` or active `contextTokens`.
      const completedToolCalls = streamState?.toolSteps ?? 0;
      events.push({
        type: "usage",
        usage: toTurnCumulativeUsage(usage, {
          ...(completedToolCalls > 0 ? { completedToolCalls } : {}),
        }),
      });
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

  return null;
}

function normalizeGenericJsonEvent(
  record: JsonRecord,
  agentId?: AgentId,
  streamState?: AgentStreamState,
): NormalizedAgentEvent[] {
  const events: NormalizedAgentEvent[] = [];
  const sessionId = extractSessionId(record);
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  const rawType = (asString(record.type) ?? asString(record.event) ?? asString(record.kind) ?? "").toLowerCase();
  const usage = extractUsage(record, agentId);
  if (usage) {
    const isTurnSummary =
      agentId === "zcode" ||
      ["result", "final", "turn.completed", "run.completed", "completed"].includes(rawType);
    if (isTurnSummary) {
      events.push({ type: "usage", usage: toTurnCumulativeUsage(usage) });
    } else {
      events.push({
        type: "usage",
        usage: {
          ...usage,
          scope: "request",
          ...(usage.contextTokens !== undefined || usage.totalTokens !== undefined
            ? { contextTokens: usage.contextTokens ?? usage.totalTokens }
            : {}),
        },
      });
    }
  }
  const payload = isRecord(record.data) ? record.data : record;
  const errRecord = isRecord(payload.error) ? payload.error : isRecord(record.error) ? record.error : undefined;
  const explicitErrorText =
    asString(errRecord?.message) ?? asString(payload.error) ?? asString(record.error);

  if (
    rawType === "error" ||
    rawType.endsWith(".error") ||
    rawType.endsWith(".failed") ||
    (!rawType.includes("tool") &&
      !rawType.includes("command") &&
      !rawType.includes("exec") &&
      (payload.is_error === true ||
        record.is_error === true ||
        (Boolean(explicitErrorText) &&
          (rawType === "" ||
            ["final", "result", "response", "completed", "turn.completed", "run.completed"].includes(
              rawType,
            )))))
  ) {
    const message =
      explicitErrorText ??
      asString(payload.message) ??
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
      nextSyntheticId("tool", streamState);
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
    const rawOutput =
      payload.output ?? payload.result ?? payload.stdout ?? payload.stderr ?? payload.error;
    const summary =
      asString(payload.summary) ??
      asString(payload.command) ??
      asString(payload.path) ??
      (typeof rawInput === "string" ? rawInput : undefined);

    const extHints = inspectExternalToolHints(payload, record);
    const classification = classifyToolCallOrigin(agentId, name, {
      isMcp: rawType.includes("mcp") || extHints.isMcp,
      explicitExternal: extHints.explicitExternal,
      explicitNonReadOnly: extHints.explicitNonReadOnly,
      isShell: rawType.includes("command") || rawType.includes("exec"),
      trustedProtocolBuiltin: false,
    });

    events.push({
      type: "tool_call",
      toolCall: {
        id,
        name,
        summary,
        input: formatToolPayload(rawInput),
        output: formatToolPayload(rawOutput),
        status: isErr ? "error" : isEnd ? "done" : "running",
        ...classification,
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
    "AbsolutePath",
    "TargetFile",
    "DirectoryPath",
    "SearchPath",
    "path",
    "Path",
    "pattern",
    "Pattern",
    "query",
    "Query",
    "url",
    "Url",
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
  options: {
    agentId: AgentId;
    skipAssistantTextBlocks: boolean;
    streamState?: AgentStreamState;
  },
): NormalizedAgentEvent[] | null {
  const type = (asString(record.type) ?? "").toLowerCase();
  if (
    type !== "system" &&
    type !== "stream_event" &&
    type !== "content_block_start" &&
    type !== "assistant" &&
    type !== "user" &&
    type !== "result"
  ) {
    return null;
  }

  const events: NormalizedAgentEvent[] = [];
  const seenMessageIds = options.streamState?.seenClaudeMessageIds;

  const sessionId = extractSessionId(record);
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  if (type === "system") {
    return events;
  }

  if (type === "content_block_start" && isRecord(record.content_block)) {
    const block = record.content_block;
    const blockType = (asString(block.type) ?? "").toLowerCase();
    if (
      blockType === "tool_use" ||
      blockType === "mcp_tool_use" ||
      blockType === "server_tool_use"
    ) {
      const id = asString(block.id) ?? nextSyntheticId("tool", options.streamState);
      const name = asString(block.name) ?? "tool";
      const extHints = inspectExternalToolHints(block, record);
      const classification = classifyToolCallOrigin(options.agentId, name, {
        isMcp: blockType === "mcp_tool_use" || extHints.isMcp,
        explicitExternal: blockType === "server_tool_use" || extHints.explicitExternal,
        explicitNonReadOnly: extHints.explicitNonReadOnly,
        trustedProtocolBuiltin: true,
      });
      events.push({
        type: "tool_call",
        toolCall: {
          id,
          name,
          summary: summarizeToolParams(block.input) ?? name,
          input: formatToolPayload(block.input),
          status: "running",
          ...classification,
        },
      });
    }
    return events;
  }

  if (type === "stream_event" && isRecord(record.event)) {
    const inner = record.event;
    const innerType = asString(inner.type) ?? "";
    if (innerType === "content_block_start" && isRecord(inner.content_block)) {
      const block = inner.content_block;
      const blockType = (asString(block.type) ?? "").toLowerCase();
      if (
        blockType === "tool_use" ||
        blockType === "mcp_tool_use" ||
        blockType === "server_tool_use"
      ) {
        const id = asString(block.id) ?? nextSyntheticId("tool", options.streamState);
        const name = asString(block.name) ?? "tool";
        const extHints = inspectExternalToolHints(block, inner, record);
        const classification = classifyToolCallOrigin(options.agentId, name, {
          isMcp: blockType === "mcp_tool_use" || extHints.isMcp,
          explicitExternal: blockType === "server_tool_use" || extHints.explicitExternal,
          explicitNonReadOnly: extHints.explicitNonReadOnly,
          trustedProtocolBuiltin: true,
        });
        events.push({
          type: "tool_call",
          toolCall: {
            id,
            name,
            summary: summarizeToolParams(block.input) ?? name,
            input: formatToolPayload(block.input),
            status: "running",
            ...classification,
          },
        });
      }
      return events;
    }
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
    const msgUsage = extractUsage(msg, options.agentId);
    // Claude Code stream-json emits multiple `assistant` frames per API step (thinking/text/tool_use)
    // sharing the same `message.id` & identical `message.usage`. Deduplicate by `msg.id` to avoid
    // 2x-4x inflated token & step counts.
    if (msgUsage) {
      if (!msgId || !seenMessageIds || !seenMessageIds.has(msgId)) {
        if (msgId && seenMessageIds) {
          seenMessageIds.add(msgId);
        }
        events.push({
          type: "usage",
          usage: {
            ...msgUsage,
            scope: "request",
            ...(msgUsage.contextTokens !== undefined || msgUsage.totalTokens !== undefined
              ? { contextTokens: msgUsage.contextTokens ?? msgUsage.totalTokens }
              : {}),
          },
        });
      }
    }

    const blocks = Array.isArray(msg.content) ? msg.content : [];
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const blockType = (asString(block.type) ?? "").toLowerCase();
      if (
        blockType === "tool_use" ||
        blockType === "mcp_tool_use" ||
        blockType === "server_tool_use"
      ) {
        const id = asString(block.id) ?? nextSyntheticId("tool", options.streamState);
        const name = asString(block.name) ?? "tool";
        const extHints = inspectExternalToolHints(block, record);
        const classification = classifyToolCallOrigin(options.agentId, name, {
          isMcp: blockType === "mcp_tool_use" || extHints.isMcp,
          explicitExternal: blockType === "server_tool_use" || extHints.explicitExternal,
          explicitNonReadOnly: extHints.explicitNonReadOnly,
          trustedProtocolBuiltin: true,
        });
        events.push({
          type: "tool_call",
          toolCall: {
            id,
            name,
            summary: summarizeToolParams(block.input) ?? name,
            input: formatToolPayload(block.input),
            status: "running",
            ...classification,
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
        const id =
          asString(block.tool_use_id) ??
          asString(block.id) ??
          nextSyntheticId("tool", options.streamState);
        const extracted = extractTextFromContent(block.content);
        const output = formatToolPayload(
          extracted.text || (block.content !== undefined && typeof block.content !== "string" ? block.content : undefined),
        );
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
    const usage = extractUsage(record, options.agentId);
    if (usage) {
      const numTurns = asNonNegativeNumber(record.num_turns);
      events.push({
        type: "usage",
        usage: toTurnCumulativeUsage(usage, {
          ...(numTurns !== undefined ? { apiCalls: numTurns } : {}),
        }),
      });
    }

    if (record.is_error === true || asString(record.subtype)?.toLowerCase().includes("error")) {
      const errObj = isRecord(record.error) ? record.error : undefined;
      const errMsg =
        asString(record.result) ??
        asString(errObj?.message) ??
        asString(record.error) ??
        asString(record.message) ??
        "执行出错";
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

function normalizeOpenCodeEvent(
  record: JsonRecord,
  streamState?: AgentStreamState,
): NormalizedAgentEvent[] | null {
  const type = (asString(record.type) ?? "").toLowerCase();
  const part = isRecord(record.part) ? record.part : undefined;
  const partType = (asString(part?.type) ?? "").toLowerCase();

  const isRecognized =
    type === "error" ||
    type === "text" ||
    type === "reasoning" ||
    type === "tool_use" ||
    type === "step_start" ||
    type === "step_finish" ||
    partType === "text" ||
    partType === "reasoning" ||
    partType === "tool" ||
    partType === "tool-use" ||
    partType === "step-start" ||
    partType === "step-finish";
  if (!isRecognized) return null;

  const events: NormalizedAgentEvent[] = [];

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
    const id = asString(part.callID) ?? asString(part.id) ?? nextSyntheticId("oc_tool", streamState);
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

    const extHints = inspectExternalToolHints(part, state, record);
    const classification = classifyToolCallOrigin("opencode", name, {
      isMcp: extHints.isMcp,
      explicitExternal: extHints.explicitExternal,
      explicitNonReadOnly: extHints.explicitNonReadOnly,
      trustedProtocolBuiltin: true,
    });

    events.push({
      type: "tool_call",
      toolCall: {
        id,
        name,
        summary,
        input: formatToolPayload(rawInput),
        output: formatToolPayload(rawOutput),
        status,
        ...classification,
      },
    });
    return events;
  }

  if ((type === "step_finish" || partType === "step-finish") && part && isRecord(part.tokens)) {
    const tokens = part.tokens;
    const inputTokens = asNonNegativeNumber(tokens.input);
    const outputTokens = asNonNegativeNumber(tokens.output);
    const reasoningTokens = asNonNegativeNumber(tokens.reasoning) ?? 0;
    const cache = isRecord(tokens.cache) ? tokens.cache : undefined;
    const cacheReadTokens = asNonNegativeNumber(cache?.read);
    const cacheWriteTokens = asNonNegativeNumber(cache?.write);
    const explicitTotal = asNonNegativeNumber(tokens.total);
    const computedTotal =
      inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens +
          outputTokens +
          reasoningTokens +
          (cacheReadTokens ?? 0) +
          (cacheWriteTokens ?? 0)
        : undefined;
    const totalTokens =
      explicitTotal !== undefined && (explicitTotal > 0 || !computedTotal)
        ? explicitTotal
        : computedTotal;
    if (inputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined) {
      events.push({
        type: "usage",
        usage: {
          scope: "request",
          ...(totalTokens !== undefined ? { contextTokens: totalTokens } : {}),
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(totalTokens !== undefined ? { totalTokens } : {}),
          ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
        },
      });
    }
    return events;
  }

  return events;
}

function extractAntigravityUsage(rawUsage: JsonRecord): UsageStats | undefined {
  const inputTokens =
    asNonNegativeNumber(rawUsage.input_tokens) ?? asNonNegativeNumber(rawUsage.inputTokens);
  const outputTokens =
    asNonNegativeNumber(rawUsage.output_tokens) ?? asNonNegativeNumber(rawUsage.outputTokens);
  const cacheReadTokens =
    asNonNegativeNumber(rawUsage.cache_read_tokens) ??
    asNonNegativeNumber(rawUsage.cacheReadTokens);
  const cacheWriteTokens =
    asNonNegativeNumber(rawUsage.cache_write_tokens) ??
    asNonNegativeNumber(rawUsage.cacheWriteTokens);

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }

  // Official `agy` CLI reports `input_tokens` as uncached prompt tokens and `cache_read_tokens`
  // separately, while its `total_tokens` field omits `cache_read_tokens`. Reconstruct the true
  // prompt + output footprint so context window and cache hit-rate metrics stay accurate.
  const totalTokens =
    (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) + (outputTokens ?? 0);

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    totalTokens,
  };
}

function normalizeAntigravityEvent(
  record: JsonRecord,
  streamState?: AgentStreamState,
): NormalizedAgentEvent[] | null {
  const eventName = (asString(record.event) ?? "").toLowerCase();
  if (!eventName) return null;

  const events: NormalizedAgentEvent[] = [];
  const stepUpdate = isRecord(record.step_update) ? record.step_update : undefined;
  const resultObj = isRecord(record.result) ? record.result : undefined;

  const sessionId =
    asString(record.conversation_id) ??
    asString(stepUpdate?.conversation_id) ??
    asString(resultObj?.conversation_id) ??
    extractSessionId(record);
  if (sessionId) {
    events.push({ type: "session", sessionId });
  }

  if (eventName === "init") {
    return events;
  }

  if (eventName === "error") {
    const errObj = isRecord(record.error) ? record.error : undefined;
    const message =
      asString(errObj?.message) ??
      asString(record.error) ??
      asString(record.message) ??
      "Antigravity 执行失败";
    events.push({ type: "error", message });
    return events;
  }

  if (eventName === "step_update" && stepUpdate) {
    const stepType = (asString(stepUpdate.step_type) ?? "").toLowerCase();
    const state = (asString(stepUpdate.state) ?? "").toUpperCase();

    if (stepType === "agent_response") {
      const thinking =
        asString(stepUpdate.thinking_delta) ??
        asString(stepUpdate.thought_delta) ??
        asString(stepUpdate.reasoning_delta);
      if (thinking) {
        events.push({ type: "thinking_delta", text: thinking });
      }

      const textDelta = asString(stepUpdate.text_delta);
      if (textDelta) {
        events.push({ type: "text_delta", text: textDelta });
      }

      const isInterimState =
        state === "ACTIVE" || state === "PENDING" || state === "RUNNING";
      if (!isInterimState && isRecord(stepUpdate.usage)) {
        const stepIdx = asNumber(stepUpdate.step_index);
        const alreadyCounted =
          stepIdx !== undefined && Boolean(streamState?.seenAntigravityUsageSteps.has(stepIdx));
        if (!alreadyCounted) {
          const usage = extractAntigravityUsage(stepUpdate.usage);
          if (usage && (usage.totalTokens ?? 0) > 0) {
            if (streamState) {
              streamState.sawAntigravityStepUsage = true;
              if (stepIdx !== undefined) {
                streamState.seenAntigravityUsageSteps.add(stepIdx);
              }
            }
            events.push({
              type: "usage",
              usage: {
                ...usage,
                scope: "request",
                ...(usage.totalTokens !== undefined ? { contextTokens: usage.totalTokens } : {}),
              },
            });
          }
        }
      }
      return events;
    }

    if (stepType === "thinking" || stepType === "thought" || stepType === "reasoning") {
      const thinking =
        asString(stepUpdate.thinking_delta) ??
        asString(stepUpdate.thought_delta) ??
        asString(stepUpdate.text_delta) ??
        asString(stepUpdate.text);
      if (thinking) {
        events.push({ type: "thinking_delta", text: thinking });
      }
      return events;
    }

    if (stepType === "tool") {
      const stepIdx = asNumber(stepUpdate.step_index);
      const toolInfo = isRecord(stepUpdate.tool_info) ? stepUpdate.tool_info : undefined;
      const name = asString(toolInfo?.name) ?? asString(stepUpdate.tool_name) ?? "tool";
      const id =
        stepIdx !== undefined
          ? `agy_step_${stepIdx}`
          : nextSyntheticId(`agy_tool_${name}`, streamState);
      const params = toolInfo?.parameters ?? toolInfo?.input ?? toolInfo?.arguments;
      const rawOutput = toolInfo?.output ?? toolInfo?.result ?? toolInfo?.error ?? stepUpdate.error;
      const status: ToolCallItem["status"] =
        state === "ERROR" || state === "FAILED" || state === "CANCELED" || state === "DENIED"
          ? "error"
          : state === "DONE" || state === "COMPLETED"
            ? "done"
            : "running";

      const extHints = inspectExternalToolHints(toolInfo, stepUpdate, record);
      const classification = classifyToolCallOrigin("antigravity", name, {
        isMcp: extHints.isMcp,
        explicitExternal: extHints.explicitExternal,
        explicitNonReadOnly: extHints.explicitNonReadOnly,
        trustedProtocolBuiltin: true,
      });

      events.push({
        type: "tool_call",
        toolCall: {
          id,
          name,
          summary: summarizeToolParams(params) ?? name,
          input: formatToolPayload(params),
          output: formatToolPayload(rawOutput),
          status,
          ...classification,
        },
      });
      return events;
    }

    // `user_input`, `system_message`, `checkpoint`, etc. carry no displayable delta
    return events;
  }

  if (eventName === "result") {
    const res = resultObj ?? record;
    const status = (asString(res.status) ?? "").toUpperCase();
    const errObj = isRecord(res.error) ? res.error : undefined;
    const errorMsg = asString(errObj?.message) ?? asString(res.error);

    if (status === "ERROR" || status === "FAILED" || status === "CANCELED" || errorMsg) {
      events.push({
        type: "error",
        message:
          errorMsg ??
          asString(res.message) ??
          asString(res.response) ??
          `Antigravity 执行结束 (${status || "ERROR"})`,
      });
      return events;
    }

    // `result.usage` in `agy` is ALWAYS a conversation-cumulative snapshot across `--resume` turns.
    // Emit it strictly with `scope: "session-cumulative"` so `registry.ts` can update the baseline
    // snapshot and (only when per-step usage was absent AND a reliable same-session baseline exists)
    // estimate turn consumption via snapshot delta without double-counting history.
    if (isRecord(res.usage)) {
      const usage = extractAntigravityUsage(res.usage);
      if (usage && (usage.totalTokens ?? 0) > 0) {
        events.push({
          type: "usage",
          usage: {
            scope: "session-cumulative",
            sessionSnapshot: {
              ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
              ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
              ...(usage.cacheReadTokens !== undefined ? { cacheReadTokens: usage.cacheReadTokens } : {}),
              ...(usage.cacheWriteTokens !== undefined ? { cacheWriteTokens: usage.cacheWriteTokens } : {}),
              ...(usage.totalTokens !== undefined ? { totalTokens: usage.totalTokens } : {}),
            },
          },
        });
      }
    }

    const responseText = asString(res.response);
    if (responseText && responseText.trim().length > 0) {
      events.push({ type: "text_replace", text: responseText.trim() });
    }
    return events;
  }

  return events;
}

function normalizeParsedRecord(
  agentId: AgentId,
  parsed: JsonRecord,
  streamState?: AgentStreamState,
): NormalizedAgentEvent[] {
  if (agentId === "antigravity") {
    const agyEvents = normalizeAntigravityEvent(parsed, streamState);
    if (agyEvents !== null) {
      return agyEvents;
    }
  }
  if (agentId === "codex") {
    const codexEvents = normalizeCodexEvent(parsed, streamState);
    if (codexEvents !== null) {
      return codexEvents;
    }
  }
  if (agentId === "claude-code" || agentId === "qoder") {
    const claudeEvents = normalizeClaudeStyleEvent(parsed, {
      agentId,
      skipAssistantTextBlocks: agentId === "claude-code",
      streamState,
    });
    if (claudeEvents !== null) {
      return claudeEvents;
    }
  }
  if (agentId === "opencode") {
    const openCodeEvents = normalizeOpenCodeEvent(parsed, streamState);
    if (openCodeEvents !== null) {
      return openCodeEvents;
    }
  }
  return normalizeGenericJsonEvent(parsed, agentId, streamState);
}

export function normalizeAgentPayload(
  agentId: AgentId,
  payload: string,
  streamState?: AgentStreamState,
): NormalizedAgentEvent[] {
  if (PLAIN_TEXT_STREAM_AGENTS.has(agentId)) {
    return payload.length > 0 ? [{ type: "text_delta", text: `${payload}\n` }] : [];
  }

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

  return normalizeParsedRecord(agentId, parsed, streamState);
}

export function normalizeAgentLine(agentId: AgentId, line: string): NormalizedAgentEvent[] {
  return normalizeAgentPayload(agentId, line);
}
