import {
  AGENT_DESCRIPTORS,
  parseReasoningEffortToken,
  type ReasoningEffort,
  type Turn,
} from "../../shared/types";
import type { MentionableModel } from "../../shared/catalog";

const EFFORT_SUFFIX_SOURCE = "(?:[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?";
// Match punctuation/whitespace boundary, but never split version numbers like `@SWE-2.1` or `@GLM-5.3`
const MENTION_END_BOUNDARY = "(?=$|[\\s，。！？、；：（）()\\[\\]「」“”\"',:;!?]|\\.(?![A-Za-z0-9]))";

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
      `(?:^|[\\s，。！？、；：（）()\\[\\]「」“”"'])(@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE})${MENTION_END_BOUNDARY}`,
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
 * Detects whether an assistant reply intentionally hands off to one or more available models.
 * Supports both single-target sequential handoff and multi-target parallel fan-out
 * (e.g. a coordinator ending its reply with `@ModelA task1\n@ModelB task2`).
 * Only inspects trailing lines outside code blocks to prevent false relays from passive mentions.
 */
export function extractAutoRelayTargets(
  replyText: string,
  catalog: MentionableModel[],
  currentParticipantKey: string,
): MentionableModel[] {
  const others = catalog.filter((item) => item.participantKey !== currentParticipantKey && item.ready);
  if (others.length === 0) return [];

  const cleaned = stripCodeBlocks(replyText);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return [];

  const lastLine = lines[lines.length - 1];
  if (/(?:^|\s)@(?:user|我)(?=$|[\s，。！？、：:])/i.test(lastLine)) {
    return [];
  }

  const candidates = buildMatchCandidates(others);
  const tailLines = lines.slice(-6);
  const seen = new Set<string>();
  const startLineTargets: MentionableModel[] = [];
  const cueTargets: MentionableModel[] = [];

  for (const line of tailLines) {
    const normalizedLine = line.replace(/^[-*•>\s*_0-9.)]+/, "").trim();
    if (!normalizedLine) continue;

    // Priority 1: line explicitly starts with @handle (with optional :effort suffix)
    let matchedLineStart = false;
    for (const { token, item } of candidates) {
      const startRegex = new RegExp(
        `^@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`,
        "i",
      );
      const match = startRegex.exec(normalizedLine);
      if (match) {
        matchedLineStart = true;
        if (!seen.has(item.participantKey)) {
          seen.add(item.participantKey);
          startLineTargets.push(applyMentionEffort(item, match[1]));
        }
        break;
      }
    }
    if (matchedLineStart) {
      // Also check if the same line delegates to additional models with explicit cues (e.g. "@A 做前端，请 @B 做后端")
      for (const { token, item } of candidates) {
        if (seen.has(item.participantKey)) continue;
        const escaped = escapeRegExp(token);
        const inlineExtra = new RegExp(
          `(?:请|交由|交给|转交|让|由|通知|烦请|麻烦|同时|并由|以及|和|、|，|,)\\s*@${escaped}${EFFORT_SUFFIX_SOURCE}\\s*(?:请|帮|帮忙|负责|处理|执行|实现|审查|复查|修复|修改|编写|排查|测试|优化|看下|看一下)`,
          "i",
        );
        const matchExtra = inlineExtra.exec(normalizedLine);
        if (matchExtra) {
          seen.add(item.participantKey);
          startLineTargets.push(applyMentionEffort(item, matchExtra[1]));
        }
      }
      continue;
    }

    // Priority 2: explicit handoff cue paired with @handle in the tail line
    for (const { token, item } of candidates) {
      if (seen.has(item.participantKey)) continue;
      const escaped = escapeRegExp(token);
      const cueBefore = new RegExp(
        `(?:请|交由|交给|转交|让|由|通知|烦请|麻烦|->|→|NEXT\\s*:?)\\s*@${escaped}${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`,
        "i",
      );
      const cueAfter = new RegExp(
        `@${escaped}${EFFORT_SUFFIX_SOURCE}\\s*(?:请|帮|帮忙|负责|审查|复查|review|check|修复|修改|返工|继续|接手|看下|看一下|处理|执行|实现|排查|fix)`,
        "i",
      );
      const matchBefore = cueBefore.exec(normalizedLine);
      if (matchBefore) {
        seen.add(item.participantKey);
        cueTargets.push(applyMentionEffort(item, matchBefore[1]));
        continue;
      }
      const matchAfter = cueAfter.exec(normalizedLine);
      if (matchAfter) {
        seen.add(item.participantKey);
        cueTargets.push(applyMentionEffort(item, matchAfter[1]));
      }
    }
  }

  return startLineTargets.length > 0 ? startLineTargets : cueTargets;
}

export function extractAutoRelayTarget(
  replyText: string,
  catalog: MentionableModel[],
  currentParticipantKey: string,
): MentionableModel | undefined {
  return extractAutoRelayTargets(replyText, catalog, currentParticipantKey)[0];
}

function clipHeadTail(text: string, maxChars: number, headChars: number, tailChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = Math.max(0, text.length - headChars - tailChars);
  return `${text.slice(0, headChars).trimEnd()}\n...(已压缩中间 ${omitted} 字符以节省 Token)...\n${text.slice(-tailChars).trimStart()}`;
}

function getTurnSpeaker(turn: Turn): string {
  return turn.role === "user"
    ? "用户"
    : turn.memberHandle
      ? `@${turn.memberHandle}`
      : turn.agentId
        ? AGENT_DESCRIPTORS[turn.agentId].shortName
        : "助手";
}

function formatTurnForDelta(turn: Turn): string {
  const speaker = getTurnSpeaker(turn);
  const body = turn.content.trim();
  const clipped = clipHeadTail(body, 2200, 1400, 700);
  const changedPaths = turn.checkpoint?.changedPaths;
  const filesNote =
    changedPaths && changedPaths.length > 0
      ? `\n[本轮改动文件清单（直接按路径精准读取，无需全仓搜索）：${changedPaths.slice(0, 18).join("、")}${
          (turn.checkpoint?.changedFiles ?? changedPaths.length) > 18
            ? ` 等共 ${turn.checkpoint?.changedFiles} 个文件`
            : ""
        }]`
      : "";
  return `[${speaker}]\n${clipped}${filesNote}`;
}

/**
 * Builds a compact, low-token digest of prior conversation turns when rolling over
 * a high-water (>= 100K) or stale-KV-cache session into a clean native CLI session.
 */
export function buildCompactContextDigest(turns: Turn[], maxChars = 2400): string {
  const meaningful = turns.filter((t) => t.content.trim().length > 0);
  if (meaningful.length === 0) return "";

  const lines: string[] = [];
  const firstUser = meaningful.find((t) => t.role === "user");
  if (firstUser) {
    const goal = clipHeadTail(firstUser.content.trim().replace(/\s+/g, " "), 420, 300, 100);
    lines.push(`- [原始目标] ${goal}`);
  }

  const recent = meaningful
    .filter((t) => t.id !== firstUser?.id)
    .slice(-6);

  for (const turn of recent) {
    const speaker = getTurnSpeaker(turn);
    const changeTag =
      turn.checkpoint && turn.checkpoint.changedFiles > 0
        ? `（改动 ${turn.checkpoint.changedFiles} 文件 +${turn.checkpoint.insertions}/-${turn.checkpoint.deletions}${
            turn.checkpoint.changedPaths && turn.checkpoint.changedPaths.length > 0
              ? `：${turn.checkpoint.changedPaths.slice(0, 5).map((p) => p.split(" ")[0]).join(", ")}`
              : ""
          }）`
        : "";
    const summary = clipHeadTail(turn.content.trim().replace(/\n{3,}/g, "\n\n"), 320, 200, 100);
    lines.push(`- [${speaker}]${changeTag} ${summary}`);
  }

  const joined = lines.join("\n");
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 24).trimEnd()}\n...(历史摘要已精简)` : joined;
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
  compactedSummary?: string;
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
    compactedSummary,
  } = input;
  const deltaText = deltaTurns.map(formatTurnForDelta).join("\n\n");
  const rulesBlock =
    isFirstSessionTurn && projectRules?.trim()
      ? `<project_rules>\n${projectRules.trim()}\n</project_rules>\n\n`
      : "";
  const compactedBlock =
    isFirstSessionTurn && compactedSummary?.trim()
      ? `<compacted_context>\n以下为历史会话精简摘要（旧会话已自动归档重置以节省 Token；工作区所有代码变更均保留在本地磁盘，按需读取即可）：\n${compactedSummary.trim()}\n</compacted_context>\n\n`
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
      `你当前处于「多模型并行执行」模式，你的代号是 @${target.handle}，正在与你同时并行执行的还有：${others}。`,
      "规则：",
      `1. 如果对话中已为不同模型拆分了各自职责或子任务，请【只专注完成分配给 @${target.handle} 的那部分工作】，不要重复执行其他模型负责的任务，并尽量避免改动对方正在负责的文件。`,
      "2. 如果是同题方案对比或开放分析，请独立给出你认为最清晰、最扎实的方案或结论。",
      "3. 同批并行模型已经在同时运行，【不要】等待或再次 @ 正在并行的模型；完成后直接清晰汇报你的结果即可。",
      "4. 成本与效率纪律：精准按需读取代码片段，避免反复全量读取同一文件、循环截图或重复重试被拒/失败的命令（若连续失败请直接记录受阻项）；改动后仅做一次必要验证即可收尾。",
      "</orchestrator_parallel>",
    ].join("\n");
    return `${rulesBlock}${compactedBlock}${parallelHeader}\n\n以下是最新对话：\n\n${deltaText}`;
  }

  if (isFirstSessionTurn) {
    const peerList = peers
      .filter((p) => p.participantKey !== target.participantKey)
      .map((p) => `@${p.handle}（${AGENT_DESCRIPTORS[p.agentId].shortName}）`)
      .join("、");

    const protocol = [
      "<orchestrator_collab>",
      `你当前在多模型协作对话中，你的代号是 @${target.handle}。`,
      peerList ? `可随时 @ 接力或并行分派的其他模型：${peerList}。` : "",
      "协作规则：",
      "1. 所有模型共享同一本地工作区，对方修改后的代码可直接读取或通过 git diff 查看。",
      "2. 顺序交接：若需交给单个模型继续处理（如审查、测试、返工），请在回复【最后一行单独起一行】写 `@目标代号 简明任务说明`，系统会自动唤醒对方。",
      "3. 并行分工：若你是统筹者并需要把多个独立子任务分派给多个模型并行执行，请【只完成分配给自己的那部分，切勿代替其他模型提前算出或编造它们的结果】，并在回复末尾连续多行分别写 `@模型A 子任务1`、`@模型B 子任务2`。系统会立即并行执行它们，并在全部完成后自动把真实结果交回给你做最终汇总汇报。",
      "4. 如果任务已完成或审查通过、需要向用户汇报最终结论，请直接向用户汇报，【不要】在回复末尾 @ 其他模型。",
      "5. 成本与效率纪律：精准按需读写，严禁反复全量读同一文件、循环截图或死磕被拒命令（连续失败请直接说明）；改动后最多做一次最终构建/校验即可汇报。",
      "</orchestrator_collab>",
    ]
      .filter(Boolean)
      .join("\n");

    return `${rulesBlock}${compactedBlock}${protocol}\n\n以下是尚未处理的最新对话：\n\n${deltaText}${extraNoteBlock}`;
  }

  const header = triggeredByHandle
    ? `[增量同步 · @${triggeredByHandle} 刚 @了你，以下是自你上次发言后的新消息]`
    : "[增量同步 · 以下是自你上次发言后的新消息]";

  return `${header}\n\n${deltaText}${extraNoteBlock}`;
}
