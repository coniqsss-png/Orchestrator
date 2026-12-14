export const ASK_USER_FENCE_LANGUAGES: ReadonlySet<string> = new Set([
  "ask-user",
  "ask_user",
  "questions",
]);

export const MAX_ASK_USER_QUESTIONS = 8;
export const MAX_ASK_USER_OPTIONS = 8;
export const MAX_ASK_USER_RAW_CHARS = 32_768;
export const MAX_ASK_USER_TITLE_CHARS = 120;
export const MAX_ASK_USER_SUBTITLE_CHARS = 240;
export const MAX_ASK_USER_SUBMIT_LABEL_CHARS = 48;
export const MAX_ASK_USER_QUESTION_CHARS = 320;
export const MAX_ASK_USER_DESCRIPTION_CHARS = 280;
export const MAX_ASK_USER_OPTION_LABEL_CHARS = 120;
export const MAX_ASK_USER_PLACEHOLDER_CHARS = 120;
export const MAX_ASK_USER_CUSTOM_ANSWER_CHARS = 2_000;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface AskUserOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface AskUserQuestion {
  id: string;
  question: string;
  description?: string;
  multiSelect?: boolean;
  allowCustom?: boolean;
  customPlaceholder?: string;
  options: AskUserOption[];
}

export interface AskUserBlock {
  id: string;
  title?: string;
  subtitle?: string;
  submitLabel?: string;
  questions: AskUserQuestion[];
  closed: boolean;
  raw: string;
}

export interface AskUserAnswerEntry {
  selectedOptionIds: string[];
  customText?: string;
}

export type AskUserAnswerMap = Record<string, AskUserAnswerEntry>;

export type AskUserMarkdownSegment =
  | { type: "markdown"; content: string }
  | { type: "ask-user"; block: AskUserBlock };

export interface AskUserAnswerCompletion {
  answeredCount: number;
  totalCount: number;
  hasAnyAnswer: boolean;
  allAnswered: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function sanitizeText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\0/g, "").replace(/[\r\n]+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function sanitizeIdentifier(
  raw: unknown,
  fallback: string,
  seen: Set<string>,
): string {
  let base = fallback;
  if (typeof raw === "string") {
    const cleaned = raw
      .replace(/\0/g, "")
      .trim()
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .slice(0, 64);
    if (cleaned && !FORBIDDEN_KEYS.has(cleaned)) {
      base = cleaned;
    }
  }
  if (FORBIDDEN_KEYS.has(base)) {
    base = fallback;
  }
  let candidate = base;
  let suffix = 2;
  while (seen.has(candidate) || FORBIDDEN_KEYS.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  seen.add(candidate);
  return candidate;
}

function computeStableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function extractPartialStreamingTitle(raw: string): string | undefined {
  const match = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw.slice(0, 512));
  if (!match?.[1]) return undefined;
  try {
    const decoded = JSON.parse(`"${match[1]}"`);
    return sanitizeText(decoded, MAX_ASK_USER_TITLE_CHARS);
  } catch {
    return undefined;
  }
}

export function isAskUserFenceLanguage(lang?: string): boolean {
  if (!lang || typeof lang !== "string") return false;
  const token = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
  return ASK_USER_FENCE_LANGUAGES.has(token);
}

function normalizeOptions(rawOptions: unknown): AskUserOption[] {
  if (!Array.isArray(rawOptions)) return [];
  const options: AskUserOption[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rawOptions.length && options.length < MAX_ASK_USER_OPTIONS; i += 1) {
    const item = rawOptions[i];
    if (typeof item === "string") {
      const label = sanitizeText(item, MAX_ASK_USER_OPTION_LABEL_CHARS);
      if (!label) continue;
      options.push({
        id: sanitizeIdentifier(undefined, `opt_${options.length + 1}`, seenIds),
        label,
      });
      continue;
    }
    if (!isPlainRecord(item)) continue;
    const label = sanitizeText(item.label ?? item.title ?? item.text, MAX_ASK_USER_OPTION_LABEL_CHARS);
    if (!label) continue;
    const id = sanitizeIdentifier(item.id, `opt_${options.length + 1}`, seenIds);
    const description = sanitizeText(item.description, MAX_ASK_USER_DESCRIPTION_CHARS);
    const recommended = item.recommended === true ? true : undefined;
    options.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(recommended ? { recommended } : {}),
    });
  }

  return options;
}

function normalizeQuestions(rawQuestions: unknown): AskUserQuestion[] {
  if (!Array.isArray(rawQuestions)) return [];
  const questions: AskUserQuestion[] = [];
  const seenQuestionIds = new Set<string>();

  for (let i = 0; i < rawQuestions.length && questions.length < MAX_ASK_USER_QUESTIONS; i += 1) {
    const item = rawQuestions[i];
    if (!isPlainRecord(item)) continue;
    const questionText = sanitizeText(
      item.question ?? item.prompt ?? item.title,
      MAX_ASK_USER_QUESTION_CHARS,
    );
    if (!questionText) continue;

    const options = normalizeOptions(item.options);
    const rawAllowCustom =
      typeof item.allowCustom === "boolean"
        ? item.allowCustom
        : typeof item.allow_custom === "boolean"
          ? item.allow_custom
          : undefined;
    // Require at least one valid option unless the question explicitly enables custom free-text input.
    if (options.length === 0 && rawAllowCustom !== true) {
      continue;
    }

    const id = sanitizeIdentifier(item.id, `q_${questions.length + 1}`, seenQuestionIds);
    const description = sanitizeText(item.description, MAX_ASK_USER_DESCRIPTION_CHARS);
    const rawMultiSelect =
      typeof item.multiSelect === "boolean"
        ? item.multiSelect
        : typeof item.multi_select === "boolean"
          ? item.multi_select
          : undefined;
    const customPlaceholder = sanitizeText(
      item.customPlaceholder ?? item.custom_placeholder,
      MAX_ASK_USER_PLACEHOLDER_CHARS,
    );

    questions.push({
      id,
      question: questionText,
      ...(description ? { description } : {}),
      ...(rawMultiSelect !== undefined ? { multiSelect: rawMultiSelect } : {}),
      ...(rawAllowCustom !== undefined ? { allowCustom: rawAllowCustom } : {}),
      ...(customPlaceholder ? { customPlaceholder } : {}),
      options,
    });
  }

  return questions;
}

/**
 * Parses a fenced `ask-user` JSON payload into a bounded, prototype-safe `AskUserBlock`.
 * - While streaming (`closed === false`), incomplete JSON yields a lightweight streaming card
 *   (`questions: [], closed: false`) instead of throwing or flashing raw JSON.
 * - After the fence closes (`closed === true`), malformed JSON or empty question sets return `null`
 *   so callers can safely fall back to rendering a normal code block.
 */
export function parseAskUserBlock(
  raw: string,
  closed: boolean,
  fallbackId?: string,
): AskUserBlock | null {
  if (typeof raw !== "string") return null;
  if (raw.length > MAX_ASK_USER_RAW_CHARS) {
    return null;
  }

  const defaultId = sanitizeIdentifier(
    fallbackId,
    `ask_${computeStableHash(raw)}`,
    new Set<string>(),
  );
  const trimmed = raw.replace(/^\uFEFF/, "").trim();

  if (!trimmed) {
    if (!closed) {
      return { id: defaultId, questions: [], closed: false, raw };
    }
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    if (!closed) {
      const partialTitle = extractPartialStreamingTitle(trimmed);
      return {
        id: defaultId,
        ...(partialTitle ? { title: partialTitle } : {}),
        questions: [],
        closed: false,
        raw,
      };
    }
    return null;
  }

  let envelope: Record<string, unknown>;
  if (Array.isArray(parsed)) {
    envelope = { questions: parsed };
  } else if (isPlainRecord(parsed)) {
    if (!Array.isArray(parsed.questions) && typeof parsed.question === "string") {
      envelope = { questions: [parsed] };
    } else {
      envelope = parsed;
    }
  } else {
    return null;
  }

  const questions = normalizeQuestions(envelope.questions);
  if (questions.length === 0) {
    if (!closed) {
      const title = sanitizeText(envelope.title, MAX_ASK_USER_TITLE_CHARS);
      const subtitle = sanitizeText(envelope.subtitle, MAX_ASK_USER_SUBTITLE_CHARS);
      return {
        id: defaultId,
        ...(title ? { title } : {}),
        ...(subtitle ? { subtitle } : {}),
        questions: [],
        closed: false,
        raw,
      };
    }
    return null;
  }

  const blockId = sanitizeIdentifier(envelope.id, defaultId, new Set<string>());
  const title = sanitizeText(envelope.title, MAX_ASK_USER_TITLE_CHARS);
  const subtitle = sanitizeText(envelope.subtitle, MAX_ASK_USER_SUBTITLE_CHARS);
  const submitLabel = sanitizeText(
    envelope.submitLabel ?? envelope.submit_label,
    MAX_ASK_USER_SUBMIT_LABEL_CHARS,
  );

  return {
    id: blockId,
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(submitLabel ? { submitLabel } : {}),
    questions,
    closed,
    raw,
  };
}

/**
 * Splits a Markdown document into standard Markdown segments and parsed `ask-user` blocks.
 * Invalid closed `ask-user` fences gracefully remain inside normal Markdown code blocks.
 */
export function splitMarkdownWithAskUserBlocks(markdown: string): AskUserMarkdownSegment[] {
  if (!markdown) return [];
  const lines = markdown.split(/\r?\n/);
  const segments: AskUserMarkdownSegment[] = [];
  let mdLines: string[] = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceLang = "";
  let openFenceLine = "";
  let bodyLines: string[] = [];
  let askBlockCounter = 0;

  const flushMarkdown = () => {
    if (mdLines.length === 0) return;
    const joined = mdLines.join("\n");
    if (joined.length > 0) {
      segments.push({ type: "markdown", content: joined });
    }
    mdLines = [];
  };

  for (const line of lines) {
    if (!inFence) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2].trim();
        if (!(marker[0] === "`" && info.includes("`"))) {
          const langToken = info.split(/\s+/).filter(Boolean)[0] ?? "";
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          fenceLang = langToken;
          openFenceLine = line;
          bodyLines = [];
          continue;
        }
      }
      mdLines.push(line);
      continue;
    }

    const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
      const body = bodyLines.join("\n");
      if (isAskUserFenceLanguage(fenceLang)) {
        askBlockCounter += 1;
        const parsed = parseAskUserBlock(body, true, `ask_${askBlockCounter}`);
        if (parsed) {
          flushMarkdown();
          segments.push({ type: "ask-user", block: parsed });
        } else {
          // Graceful fallback: keep invalid closed fence as normal Markdown code block
          mdLines.push(openFenceLine, ...bodyLines, line);
        }
      } else {
        mdLines.push(openFenceLine, ...bodyLines, line);
      }

      inFence = false;
      fenceChar = "";
      fenceLen = 0;
      fenceLang = "";
      openFenceLine = "";
      bodyLines = [];
      continue;
    }

    bodyLines.push(line);
  }

  if (inFence) {
    const body = bodyLines.join("\n");
    if (isAskUserFenceLanguage(fenceLang)) {
      askBlockCounter += 1;
      const streamingBlock = parseAskUserBlock(body, false, `ask_${askBlockCounter}`);
      if (streamingBlock) {
        flushMarkdown();
        segments.push({ type: "ask-user", block: streamingBlock });
      } else {
        mdLines.push(openFenceLine, ...bodyLines);
        flushMarkdown();
      }
    } else {
      mdLines.push(openFenceLine, ...bodyLines);
      flushMarkdown();
    }
  } else {
    flushMarkdown();
  }

  return segments;
}

export function extractAskUserBlocksFromMarkdown(markdown: string): AskUserBlock[] {
  return splitMarkdownWithAskUserBlocks(markdown)
    .filter((seg): seg is Extract<AskUserMarkdownSegment, { type: "ask-user" }> => seg.type === "ask-user")
    .map((seg) => seg.block);
}

export function createInitialAskUserAnswers(block: AskUserBlock): AskUserAnswerMap {
  const map: AskUserAnswerMap = {};
  for (const question of block.questions) {
    if (FORBIDDEN_KEYS.has(question.id)) continue;
    map[question.id] = { selectedOptionIds: [], customText: "" };
  }
  return map;
}

function resolveQuestionSelection(
  question: AskUserQuestion,
  answers: AskUserAnswerMap | null | undefined,
): { selectedLabels: string[]; customText: string } {
  if (!answers || FORBIDDEN_KEYS.has(question.id) || !hasOwn(answers, question.id)) {
    return { selectedLabels: [], customText: "" };
  }
  const entry = answers[question.id];
  if (!entry || typeof entry !== "object") {
    return { selectedLabels: [], customText: "" };
  }

  const rawSelected = Array.isArray(entry.selectedOptionIds) ? entry.selectedOptionIds : [];
  const selectedSet = new Set(
    rawSelected.filter((id): id is string => typeof id === "string" && !FORBIDDEN_KEYS.has(id)),
  );
  const matchedOptions = question.options.filter((opt) => selectedSet.has(opt.id));
  const boundedOptions = question.multiSelect ? matchedOptions : matchedOptions.slice(0, 1);
  const selectedLabels = boundedOptions.map((opt) => opt.label);

  const allowCustom = question.allowCustom !== false;
  const customText =
    allowCustom && typeof entry.customText === "string"
      ? entry.customText
          .replace(/\0/g, "")
          .replace(/[\r\n]+/g, " ")
          .trim()
          .slice(0, MAX_ASK_USER_CUSTOM_ANSWER_CHARS)
      : "";

  return { selectedLabels, customText };
}

export function getAskUserAnswerCompletion(
  block: AskUserBlock,
  answers: AskUserAnswerMap | null | undefined,
): AskUserAnswerCompletion {
  const totalCount = block.questions.length;
  let answeredCount = 0;
  for (const question of block.questions) {
    const { selectedLabels, customText } = resolveQuestionSelection(question, answers);
    if (selectedLabels.length > 0 || customText.length > 0) {
      answeredCount += 1;
    }
  }
  return {
    answeredCount,
    totalCount,
    hasAnyAnswer: answeredCount > 0,
    allAnswered: totalCount > 0 && answeredCount === totalCount,
  };
}

/**
 * Formats user selections & custom answers from an `AskUserBlock` into crisp structured Chinese
 * Markdown ready to send back to the AI (prefixing `@mentionHandle` cleanly in group chat).
 * Returns `""` when no question has any selection or custom text.
 */
export function formatAskUserAnswers(
  block: AskUserBlock,
  answers: AskUserAnswerMap,
  options?: { mentionHandle?: string },
): string {
  const lines: string[] = [];

  for (let i = 0; i < block.questions.length; i += 1) {
    const question = block.questions[i];
    const { selectedLabels, customText } = resolveQuestionSelection(question, answers);
    if (selectedLabels.length === 0 && !customText) continue;

    let answerText: string;
    if (selectedLabels.length > 0 && customText) {
      answerText = `${selectedLabels.join("、")}（补充：${customText}）`;
    } else if (selectedLabels.length > 0) {
      answerText = selectedLabels.join("、");
    } else {
      answerText = customText;
    }

    lines.push(`${i + 1}. **${question.question}**：${answerText}`);
  }

  if (lines.length === 0) {
    return "";
  }

  const rawMention =
    typeof options?.mentionHandle === "string"
      ? options.mentionHandle.replace(/^@+/, "").replace(/[\s\r\n]+/g, "").trim()
      : "";
  const mentionPrefix = rawMention ? `@${rawMention} ` : "";
  const heading = block.title
    ? `${mentionPrefix}以下是关于「${block.title}」的补充确认：`
    : `${mentionPrefix}以下是我的选择与补充说明：`;

  return `${heading}\n\n${lines.join("\n")}`;
}
