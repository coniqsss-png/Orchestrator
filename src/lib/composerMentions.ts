import type { MentionableModel } from "../../shared/catalog";
import { parseReasoningEffortToken, type ReasoningEffort } from "../../shared/types";

const EFFORT_SUFFIX_SOURCE = "(?:[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?";
const MENTION_END_BOUNDARY = "(?=$|[\\s，。！？、；：（）()\\[\\]「」“”\"',:;!?]|\\.(?![A-Za-z0-9]))";

export const MAX_IMAGE_BATCH_COUNT = 12;

export interface CompiledMentionMatcher {
  token: string;
  item: MentionableModel;
  regex: RegExp;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveItemEffort(
  item: MentionableModel,
  rawEffort?: string,
  memberEfforts?: Record<string, ReasoningEffort>,
): MentionableModel {
  const parsed = parseReasoningEffortToken(rawEffort);
  if (parsed && item.supportedEfforts.length > 0) {
    const resolved = item.supportedEfforts.includes(parsed)
      ? parsed
      : parsed === "max"
        ? item.supportedEfforts[item.supportedEfforts.length - 1]
        : item.reasoningEffort;
    return { ...item, reasoningEffort: resolved, explicitEffort: true };
  }
  const saved = memberEfforts?.[item.participantKey];
  if (saved && item.supportedEfforts.includes(saved)) {
    return { ...item, reasoningEffort: saved };
  }
  return item;
}

/**
 * Pre-compiles `@handle` / `@alias` matchers once per catalog change so typing in
 * Composer never recompiles 60–100 RegExp objects on every keystroke.
 */
export function compileMentionMatchers(
  catalog: readonly MentionableModel[],
): CompiledMentionMatcher[] {
  if (catalog.length === 0) return [];
  const candidates: Array<{ token: string; item: MentionableModel }> = [];
  for (const item of catalog) {
    const handle = item.handle.trim();
    if (handle) candidates.push({ token: handle, item });
    for (const alias of item.aliases) {
      const trimmedAlias = alias.trim();
      if (trimmedAlias) candidates.push({ token: trimmedAlias, item });
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length);

  return candidates.map(({ token, item }) => ({
    token,
    item,
    regex: new RegExp(
      `(?:^|[\\s，。！？、；：（）()\\[\\]「」“”"'])(@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE})${MENTION_END_BOUNDARY}`,
      "gi",
    ),
  }));
}

export function detectDraftMentionsFromMatchers(
  text: string,
  matchers: readonly CompiledMentionMatcher[],
  memberEfforts?: Record<string, ReasoningEffort>,
): MentionableModel[] {
  if (!text.includes("@") || matchers.length === 0) return [];
  const hits: Array<{ index: number; item: MentionableModel }> = [];
  for (const { regex, item } of matchers) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      hits.push({
        index: match.index + match[0].indexOf("@"),
        item: resolveItemEffort(item, match[2], memberEfforts),
      });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const seen = new Map<string, number>();
  const ordered: MentionableModel[] = [];
  for (const hit of hits) {
    const existingIdx = seen.get(hit.item.participantKey);
    if (existingIdx !== undefined) {
      if (hit.item.explicitEffort && !ordered[existingIdx].explicitEffort) {
        ordered[existingIdx] = hit.item;
      }
      continue;
    }
    seen.set(hit.item.participantKey, ordered.length);
    ordered.push(hit.item);
  }
  return ordered;
}

export function detectDraftMentions(
  text: string,
  catalog: readonly MentionableModel[],
  memberEfforts?: Record<string, ReasoningEffort>,
): MentionableModel[] {
  if (!text.includes("@") || catalog.length === 0) return [];
  return detectDraftMentionsFromMatchers(text, compileMentionMatchers(catalog), memberEfforts);
}

export function rewriteDraftMentionEffort(
  text: string,
  item: MentionableModel,
  effort: ReasoningEffort,
): string {
  const tokens = [item.handle, ...item.aliases]
    .map((t) => t.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return text;
  const pattern = tokens.map(escapeRegExp).join("|");
  const regex = new RegExp(
    `(^|[\\s，。！？、；：（）()\\[\\]「」“”"'])@(?:${pattern})${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`,
    "gi",
  );
  return text.replace(regex, `$1@${item.handle}:${effort}`);
}

export function sliceImageUploadBatch<T>(
  files: readonly T[],
  maxCount = MAX_IMAGE_BATCH_COUNT,
): { accepted: T[]; skippedCount: number; warning: string | null } {
  const safeCap = Math.max(1, maxCount);
  if (files.length <= safeCap) {
    return { accepted: [...files], skippedCount: 0, warning: null };
  }
  const skippedCount = files.length - safeCap;
  return {
    accepted: files.slice(0, safeCap),
    skippedCount,
    warning: `单次最多添加 ${safeCap} 张图片，已跳过其余 ${skippedCount} 张。`,
  };
}

export interface SlashTriggerDraftResult {
  nextText: string;
  cursorPos: number;
  query: string;
}

/**
 * Prepares the Composer text when triggering the `/` slash-command menu from the `+` menu,
 * preserving any existing non-empty user draft instead of wiping it.
 */
export function buildSlashTriggerDraft(currentText: string): SlashTriggerDraftResult {
  if (!currentText.trim()) {
    return { nextText: "/", cursorPos: 1, query: "" };
  }
  const leadingSlash = /^\/([^\s]*)/.exec(currentText);
  if (leadingSlash) {
    return {
      nextText: currentText,
      cursorPos: 1 + leadingSlash[1].length,
      query: leadingSlash[1],
    };
  }
  return {
    nextText: `/ ${currentText}`,
    cursorPos: 1,
    query: "",
  };
}

/**
 * Composes an expanded slash-command template with any preserved unsent draft text
 * that follows the leading `/query` token (or pre-existing text when applied via quick-try).
 */
export function composeSlashCommandDraft(
  currentText: string,
  expandedTemplate: string,
  options?: { isCompact?: boolean },
): string {
  const stripped = currentText.startsWith("/")
    ? currentText.replace(/^\/[^\s]*[ \t]*/, "")
    : currentText;
  const remainingDraft = stripped.trimStart();

  if (options?.isCompact) {
    return remainingDraft ? `/compact ${remainingDraft}` : "/compact ";
  }
  if (!remainingDraft) {
    return expandedTemplate;
  }
  const separator = /\s$/.test(expandedTemplate) ? "" : "\n";
  return `${expandedTemplate}${separator}${remainingDraft}`;
}

export function canSubmitGroupInterjection(options: {
  sending: boolean;
  compacting: boolean;
  targetReadyToSend: boolean;
}): boolean {
  return !options.sending && !options.compacting && options.targetReadyToSend;
}
