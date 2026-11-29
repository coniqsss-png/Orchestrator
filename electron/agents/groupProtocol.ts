import {
  AGENT_DESCRIPTORS,
  parseReasoningEffortToken,
  type ReasoningEffort,
  type Turn,
} from "../../shared/types";
import type { MentionableModel } from "../../shared/catalog";

const EFFORT_SUFFIX_SOURCE = "(?:[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?";

function applyMentionEffort(item: MentionableModel, rawEffort?: string): MentionableModel {
  const parsed = parseReasoningEffortToken(rawEffort);
  if (!parsed || item.supportedEfforts.length === 0) {
    return item;
  }
  let resolved: ReasoningEffort | undefined;
  if (item.supportedEfforts.includes(parsed)) {
    resolved = parsed;
  } else if (parsed === "max") {
    resolved = item.supportedEfforts[item.supportedEfforts.length - 1];
  } else if (parsed === "xhigh" && item.supportedEfforts.includes("max")) {
    resolved = "max";
  } else if (parsed === "xhigh" && item.supportedEfforts.includes("high")) {
    resolved = "high";
  }
  if (!resolved) return item;
  return {
    ...item,
    reasoningEffort: resolved,
    explicitEffort: true,
  };
}

export function stripCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]+`/g, " ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface MatchCandidate {
  token: string;
  item: MentionableModel;
}

function buildMatchCandidates(catalog: MentionableModel[]): MatchCandidate[] {
  const pairs: MatchCandidate[] = [];
  for (const item of catalog) {
    if (item.handle.trim()) {
      pairs.push({ token: item.handle.trim(), item });
    }
    for (const alias of item.aliases) {
      if (alias.trim()) {
        pairs.push({ token: alias.trim(), item });
      }
    }
  }
  return pairs.sort((a, b) => b.token.length - a.token.length);
}

/**
 * Extracts all @-mentioned models from a user prompt in the exact order they appear (deduplicated).
 * Example: "@DeepSeek-V4.1-Flash 修改代码，改完让 @GPT-6.1-Sol 审查"
 *   -> [DeepSeek-V4.1-Flash, GPT-6.1-Sol]
 */
export function findMentionedModelsInOrder(
  prompt: string,
  catalog: MentionableModel[],
): MentionableModel[] {
  if (catalog.length === 0) return [];
  const cleaned = stripCodeBlocks(prompt);
  const candidates = buildMatchCandidates(catalog);

  const hits: Array<{ index: number; item: MentionableModel }> = [];
  for (const { token, item } of candidates) {
    const regex = new RegExp(
      `(?:^|[\\s，。！？、；：（）()\\[\\]「」“”"'])(@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE})(?=$|[\\s，。！？、；：（）()\\[\\]「」“”"',.:;!?])`,
      "gi",
    );
    let match: RegExpExecArray | null;
    while ((match = regex.exec(cleaned)) !== null) {
      const atPos = match.index + match[0].indexOf("@");
      hits.push({ index: atPos, item: applyMentionEffort(item, match[2]) });
    }
  }

  hits.sort((a, b) => a.index - b.index);
  const ordered: MentionableModel[] = [];
  const seen = new Map<string, number>();
  for (const hit of hits) {
    const existingIdx = seen.get(hit.item.participantKey);
    if (existingIdx !== undefined) {
      // If a later mention specifies an explicit effort, preserve the explicit effort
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

/**
 * Detects whether an assistant reply intentionally hands off to another available model.
 * Only inspects the trailing lines outside code blocks to prevent false relays from passive
 * mentions (such as "我审查了 @DeepSeek-V4.1-Flash 的改动，全部通过").
 */
export function extractAutoRelayTarget(
  replyText: string,
  catalog: MentionableModel[],
  currentParticipantKey: string,
): MentionableModel | undefined {
  const others = catalog.filter((item) => item.participantKey !== currentParticipantKey && item.ready);
  if (others.length === 0) return undefined;

  const cleaned = stripCodeBlocks(replyText);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return undefined;

  const lastLine = lines[lines.length - 1];
  if (/(?:^|\s)@(?:user|我)(?=$|[\s，。！？、：:])/i.test(lastLine)) {
    return undefined;
  }

  const candidates = buildMatchCandidates(others);
  const tailLines = lines.slice(-4).reverse();

  for (const line of tailLines) {
    const normalizedLine = line.replace(/^[-*•>\s*_]+/, "");

    // Priority 1: line explicitly starts with @handle (with optional :effort suffix)
    for (const { token, item } of candidates) {
      const startRegex = new RegExp(
        `^@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE}(?=$|[\\s，。！？、；：:.,!?])`,
        "i",
      );
      const match = startRegex.exec(normalizedLine);
      if (match) {
        return applyMentionEffort(item, match[1]);
      }
    }

    // Priority 2: explicit handoff cue paired with @handle in the tail line
    for (const { token, item } of candidates) {
      const escaped = escapeRegExp(token);
      const cueBefore = new RegExp(
        `(?:请|交由|交给|转交|让|由|通知|烦请|麻烦|->|→|NEXT\\s*:?)\\s*@${escaped}${EFFORT_SUFFIX_SOURCE}(?=$|[\\s，。！？、；：:.,!?])`,
        "i",
      );
      const cueAfter = new RegExp(
        `@${escaped}${EFFORT_SUFFIX_SOURCE}\\s*(?:请|帮|帮忙|审查|复查|review|check|修复|修改|返工|继续|接手|看下|看一下|处理|fix)`,
        "i",
      );
      const matchBefore = cueBefore.exec(normalizedLine);
      if (matchBefore) {
        return applyMentionEffort(item, matchBefore[1]);
      }
      const matchAfter = cueAfter.exec(normalizedLine);
      if (matchAfter) {
        return applyMentionEffort(item, matchAfter[1]);
      }
    }
  }

  return undefined;
}

function formatTurnForDelta(turn: Turn): string {
  const speaker =
    turn.role === "user"
      ? "用户"
      : turn.memberHandle
        ? `@${turn.memberHandle}`
        : turn.agentId
          ? AGENT_DESCRIPTORS[turn.agentId].shortName
          : "助手";
  const body = turn.content.trim();
  const clipped = body.length > 3500 ? `${body.slice(0, 3500)}\n...(已截断过长历史)` : body;
  return `[${speaker}]\n${clipped}`;
}

export function extractHandoffNote(replyText: string): string {
  const cleaned = stripCodeBlocks(replyText);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tailLines = lines.slice(-4).reverse();
  for (const line of tailLines) {
    if (/@[A-Za-z0-9]/.test(line)) {
      return line.replace(/^[-*•>\s]+/, "").trim();
    }
  }
  return lines[lines.length - 1] ?? "";
}

/**
 * Builds the token-efficient prompt when multiple models collaborate in a conversation:
 * - First turn of this model's native session: concise collaboration rules + optional project rules + available @handles + unread turns.
 * - Subsequent turns (native session resumed): ONLY incremental delta turns since this model's cursor!
 */
export function buildCollabPrompt(input: {
  target: MentionableModel;
  peers: MentionableModel[];
  isFirstSessionTurn: boolean;
  deltaTurns: Turn[];
  triggeredByHandle?: string;
  projectRules?: string;
  parallelPeers?: MentionableModel[];
  extraRelayNote?: string;
}): string {
  const {
    target,
    peers,
    isFirstSessionTurn,
    deltaTurns,
    triggeredByHandle,
    projectRules,
    parallelPeers,
    extraRelayNote,
  } = input;
  const deltaText = deltaTurns.map(formatTurnForDelta).join("\n\n");
  const rulesBlock =
    isFirstSessionTurn && projectRules?.trim()
      ? `<project_rules>\n${projectRules.trim()}\n</project_rules>\n\n`
      : "";
  const extraNoteBlock = extraRelayNote?.trim()
    ? `\n\n[用户放行交接时的补充要求]\n${extraRelayNote.trim()}`
    : "";

  if (parallelPeers && parallelPeers.length > 1) {
    const others = parallelPeers
      .filter((p) => p.participantKey !== target.participantKey)
      .map((p) => `@${p.handle}`)
      .join("、");
    const parallelHeader = [
      "<orchestrator_parallel>",
      `你当前处于「多模型同题并行对比」模式，你的代号是 @${target.handle}，同时作答的模型还有：${others}。`,
      "规则：",
      "1. 请独立给出你认为最清晰、最扎实的分析或方案，不要等待或 @ 其他模型。",
      "2. 除非用户明确要求，否则在并行对比阶段优先以只读分析/方案输出为主，避免与并行模型互相覆盖同一文件。",
      "</orchestrator_parallel>",
    ].join("\n");
    return `${rulesBlock}${parallelHeader}\n\n以下是最新对话：\n\n${deltaText}`;
  }

  if (isFirstSessionTurn) {
    const peerList = peers
      .filter((p) => p.participantKey !== target.participantKey)
      .map((p) => `@${p.handle}（${AGENT_DESCRIPTORS[p.agentId].shortName}）`)
      .join("、");

    const protocol = [
      "<orchestrator_collab>",
      `你当前在多模型协作对话中，你的代号是 @${target.handle}。`,
      peerList ? `可随时 @ 接力的其他模型：${peerList}。` : "",
      "协作规则：",
      "1. 所有模型共享同一本地工作区，对方修改后的代码可直接读取或通过 git diff 查看。",
      "2. 如果用户要求你完成后交给另一个模型（例如审查、测试、返工），请在回复【最后一行单独起一行】写 `@目标代号 简明任务说明`，系统会自动唤醒对方。",
      "3. 如果任务已完成或审查通过、需要向用户汇报最终结论，请直接向用户汇报，【不要】在回复末尾 @ 其他模型。",
      "</orchestrator_collab>",
    ]
      .filter(Boolean)
      .join("\n");

    return `${rulesBlock}${protocol}\n\n以下是尚未处理的最新对话：\n\n${deltaText}${extraNoteBlock}`;
  }

  const header = triggeredByHandle
    ? `[增量同步 · @${triggeredByHandle} 刚 @了你，以下是自你上次发言后的新消息]`
    : "[增量同步 · 以下是自你上次发言后的新消息]";

  return `${header}\n\n${deltaText}${extraNoteBlock}`;
}
