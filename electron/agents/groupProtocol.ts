import {
  AGENT_DESCRIPTORS,
  parseReasoningEffortToken,
  type GroupChatMode,
  type PermissionMode,
  type ReasoningEffort,
  type Turn,
} from "../../shared/types";
import type { MentionableModel } from "../../shared/catalog";
import { shouldAutoPromptVisualHint } from "../../shared/visualBlocks";

const EFFORT_SUFFIX_SOURCE = "(?:[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?";
const MENTION_START_BOUNDARY = "(?:^|[\\s，。！？、；：（）()\\[\\]「」“”\"',;])";
// Match punctuation/whitespace boundary, but never split version numbers like `@SWE-2.1` or `@GLM-5.3`
const MENTION_END_BOUNDARY = "(?=$|[\\s，。！？、；：（）()\\[\\]「」“”\"',:;!?]|\\.(?![A-Za-z0-9]))";

const GROUP_FAMILY_TOKENS = [
  "deepseek",
  "claude",
  "gemini",
  "codex",
  "gpt",
  "kimi",
  "glm",
  "qwen",
  "grok",
  "swe",
  "minimax",
  "doubao",
] as const;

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
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]+`/g, " ");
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
interface CachedMentionRegexes {
  globalMention: RegExp;
  singleMention: RegExp;
  lineStart: RegExp;
  inlineExtra: RegExp;
  cueBefore: RegExp;
  cueAfter: RegExp;
}

const MAX_MENTION_REGEX_CACHE = 512;
const mentionRegexCache = new Map<string, CachedMentionRegexes>();

function getMentionRegexes(token: string): CachedMentionRegexes {
  const existing = mentionRegexCache.get(token);
  if (existing) return existing;
  if (mentionRegexCache.size >= MAX_MENTION_REGEX_CACHE) {
    mentionRegexCache.clear();
  }
  const escaped = escapeRegExp(token);
  const compiled: CachedMentionRegexes = {
    globalMention: new RegExp(
      `${MENTION_START_BOUNDARY}(@${escaped}${EFFORT_SUFFIX_SOURCE})${MENTION_END_BOUNDARY}`,
      "gi",
    ),
    singleMention: new RegExp(
      `${MENTION_START_BOUNDARY}@${escaped}${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`,
      "i",
    ),
    lineStart: new RegExp(`^@${escaped}${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`, "i"),
    inlineExtra: new RegExp(
      `(?:请|交由|交给|转交|让|由|通知|烦请|麻烦|同时|并由|以及|和|、|，|,)\\s*@${escaped}${EFFORT_SUFFIX_SOURCE}\\s*(?:请|帮|帮忙|负责|处理|执行|实现|审查|复查|修复|修改|编写|排查|测试|优化|看下|看一下)`,
      "i",
    ),
    cueBefore: new RegExp(
      `(?:请|交由|交给|转交|让|由|通知|烦请|麻烦|->|→|NEXT\\s*:?)\\s*@${escaped}${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`,
      "i",
    ),
    cueAfter: new RegExp(
      `${MENTION_START_BOUNDARY}@${escaped}${EFFORT_SUFFIX_SOURCE}(?:\\s+(?:review|check|fix)|\\s*(?:请|帮|帮忙|负责|审查|复查|修复|修改|返工|继续|接手|看下|看一下|处理|执行|实现|排查))`,
      "i",
    ),
  };
  mentionRegexCache.set(token, compiled);
  return compiled;
}

export function findMentionedModelsInOrder(
  prompt: string,
  catalog: MentionableModel[],
  options?: { groupAware?: boolean },
): MentionableModel[] {
  if (catalog.length === 0 || !prompt.includes("@")) return [];
  const cleaned = stripCodeBlocks(prompt);
  if (!cleaned.includes("@")) return [];
  const candidates = options?.groupAware
    ? buildGroupMatchCandidates(catalog)
    : buildMatchCandidates(catalog);

  const hits: Array<{ index: number; item: MentionableModel }> = [];
  for (const { token, item } of candidates) {
    const regex = getMentionRegexes(token).globalMention;
    regex.lastIndex = 0;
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

const PLATFORM_SHORT_ALIASES: Record<string, string[]> = {
  "deepseek-harness": ["deepseek", "dsh"],
  zcode: ["zcode"],
  codex: ["gpt", "codex"],
  "claude-code": ["claude"],
  opencode: ["opencode", "oc"],
  qoder: ["qoder"],
  devin: ["devin"],
  antigravity: ["antigravity", "agy"],
};

/**
 * When a thread has active participating `preferredPeers` (e.g. `DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API`),
 * bind platform-level short aliases (`@DeepSeek`, `@dsh`, `@DeepSeek-V4.1-Flash`) to that active peer
 * rather than `catalog`'s first profile (`indexInAgent === 0`, which might be an unused/unsigned-in profile).
 */
function prioritizeActivePeersInCatalog(
  catalog: MentionableModel[],
  preferredPeers?: MentionableModel[],
): MentionableModel[] {
  if (!preferredPeers || preferredPeers.length === 0) return catalog;

  const peersByAgent = new Map<string, MentionableModel[]>();
  for (const peer of preferredPeers) {
    const list = peersByAgent.get(peer.agentId) ?? [];
    if (!list.some((item) => item.participantKey === peer.participantKey)) {
      list.push(peer);
    }
    peersByAgent.set(peer.agentId, list);
  }

  return catalog.map((item) => {
    const agentPeers = peersByAgent.get(item.agentId);
    if (!agentPeers || agentPeers.length !== 1) return item;

    const activePeer = agentPeers[0];
    const shortAliases = [
      ...(PLATFORM_SHORT_ALIASES[item.agentId] ?? []),
      AGENT_DESCRIPTORS[item.agentId].shortName,
    ];
    const cleanModelAlias = activePeer.modelName.trim().replace(/\s+/g, "-");

    if (item.participantKey === activePeer.participantKey) {
      const merged = new Set<string>([...item.aliases, ...shortAliases]);
      if (cleanModelAlias) merged.add(cleanModelAlias);
      return { ...item, aliases: Array.from(merged) };
    }

    const blockedLower = new Set(
      [...shortAliases, cleanModelAlias].filter(Boolean).map((s) => s.toLowerCase()),
    );
    return {
      ...item,
      aliases: item.aliases.filter((alias) => !blockedLower.has(alias.toLowerCase())),
    };
  });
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
  preferredPeers?: MentionableModel[],
): MentionableModel[] {
  const contextualCatalog = prioritizeActivePeersInCatalog(catalog, preferredPeers);
  const others = contextualCatalog.filter(
    (item) => item.participantKey !== currentParticipantKey && item.ready,
  );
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
    if (!normalizedLine || !normalizedLine.includes("@")) continue;

    // Priority 1: line explicitly starts with @handle (with optional :effort suffix)
    let matchedLineStart = false;
    for (const { token, item } of candidates) {
      const match = getMentionRegexes(token).lineStart.exec(normalizedLine);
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
        const matchExtra = getMentionRegexes(token).inlineExtra.exec(normalizedLine);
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
      const compiled = getMentionRegexes(token);
      const matchBefore = compiled.cueBefore.exec(normalizedLine);
      if (matchBefore) {
        seen.add(item.participantKey);
        cueTargets.push(applyMentionEffort(item, matchBefore[1]));
        continue;
      }
      const matchAfter = compiled.cueAfter.exec(normalizedLine);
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
  preferredPeers?: MentionableModel[],
): MentionableModel | undefined {
  return extractAutoRelayTargets(replyText, catalog, currentParticipantKey, preferredPeers)[0];
}

function clipHeadTail(text: string, maxChars: number, headChars: number, tailChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = Math.max(0, text.length - headChars - tailChars);
  return `${text.slice(0, headChars).trimEnd()}\n...(已压缩中间 ${omitted} 字符以节省 Token)...\n${text.slice(-tailChars).trimStart()}`;
}

function getTurnSpeaker(turn: Turn): string {
  if (turn.role === "user") return "用户";
  const name = turn.memberHandle
    ? `@${turn.memberHandle}`
    : turn.agentId
      ? AGENT_DESCRIPTORS[turn.agentId].shortName
      : "助手";
  return turn.memberRole?.trim() ? `${name}（${turn.memberRole.trim()}）` : name;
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
 * Builds the in-session Harness Compaction Prompt (modeled after Claude Code / OpenCode `/compact`).
 * Runs inside the participant's warm KV-cached session in read-only plan mode before rolling over
 * to a fresh session, preserving exact paths, symbols, decisions, and pending tasks.
 */
export function buildModelCompactionPrompt(focusNote?: string): string {
  const focusBlock = focusNote?.trim()
    ? `\n\n【用户特别指定重点保留的内容】\n${focusNote.trim()}`
    : "";
  return [
    "【系统上下文压缩指令 · Context Compaction】",
    "当前会话上下文已接近窗口高水位。请**不要调用任何工具、不要执行命令、不要修改任何文件**，直接基于当前会话中你已掌握的全部记忆，输出一份高密度、结构化的工程状态交接摘要（Markdown 格式，控制在 600～1800 字以内），供新上下文窗口 100% 无缝续接：",
    "",
    "### 1. 用户目标与核心约束",
    "- 原始需求、历次追问意图、UI/架构偏好与明确禁止事项。",
    "### 2. 代码库关键认知",
    "- 已确认的目录结构、核心模块职责、关键文件路径、类名/函数签名与数据流（保留精确标识符）。",
    "### 3. 已完成改动与验证结论",
    "- 已新建或修改的文件清单、核心改动点、已执行过的构建/测试/接口验证结果。",
    "### 4. 关键决策与排坑记录",
    "- 选择当前方案的原因、已排除的错误方向、环境或权限限制（避免后续重复踩坑）。",
    "### 5. 当前进度与紧接下一步",
    "- 当前停留在哪一步、尚未完成的事项与紧接下一步行动。",
  ].join("\n") + focusBlock;
}

/**
 * Builds a structured engineering state digest from local conversation turns + Git checkpoints
 * (used as instant fallback when an old session already overflowed or cannot be queried).
 */
export function buildCompactContextDigest(
  turns: Turn[],
  maxChars = 10_000,
  focusNote?: string,
): string {
  const meaningful = turns.filter((t) => t.content.trim().length > 0 || (t.checkpoint?.changedFiles ?? 0) > 0);
  if (meaningful.length === 0) return "";

  const lines: string[] = [];
  if (focusNote?.trim()) {
    lines.push(`- [重点保留要求] ${focusNote.trim()}`);
  }

  const userTurns = meaningful.filter((t) => t.role === "user");
  if (userTurns.length > 0) {
    const firstGoal = clipHeadTail(userTurns[0].content.trim().replace(/\s+/g, " "), 520, 380, 120);
    lines.push(`- [原始目标] ${firstGoal}`);
    if (userTurns.length > 1) {
      const followUps = userTurns.slice(1).slice(-6);
      for (const u of followUps) {
        const clean = clipHeadTail(u.content.trim().replace(/\s+/g, " "), 360, 250, 90);
        lines.push(`- [后续指令] ${clean}`);
      }
    }
  }

  // Aggregate deduplicated modified file paths across the entire session
  const touchedFiles = new Map<string, string>();
  for (const turn of meaningful) {
    for (const rawPath of turn.checkpoint?.changedPaths ?? []) {
      const fileOnly = rawPath.split(" ")[0]?.trim();
      if (fileOnly) touchedFiles.set(fileOnly, rawPath);
    }
  }
  if (touchedFiles.size > 0) {
    const fileSummary = Array.from(touchedFiles.values()).slice(0, 24).join("、");
    lines.push(
      `- [累计改动文件（共 ${touchedFiles.size} 个）] ${fileSummary}${touchedFiles.size > 24 ? " 等" : ""}`,
    );
  }

  const assistantTurns = meaningful.filter((t) => t.role === "assistant").slice(-8);
  for (let idx = 0; idx < assistantTurns.length; idx += 1) {
    const turn = assistantTurns[idx];
    const isLatestTwo = idx >= assistantTurns.length - 2;
    const speaker = getTurnSpeaker(turn);
    const changeTag =
      turn.checkpoint && turn.checkpoint.changedFiles > 0
        ? `（改动 ${turn.checkpoint.changedFiles} 文件 +${turn.checkpoint.insertions}/-${turn.checkpoint.deletions}${
            turn.checkpoint.changedPaths && turn.checkpoint.changedPaths.length > 0
              ? `：${turn.checkpoint.changedPaths.slice(0, 5).map((p) => p.split(" ")[0]).join(", ")}`
              : ""
          }）`
        : "";
    const perTurnBudget = isLatestTwo ? 1100 : 560;
    const summary = clipHeadTail(
      turn.content.trim().replace(/\n{3,}/g, "\n\n"),
      perTurnBudget,
      Math.round(perTurnBudget * 0.65),
      Math.round(perTurnBudget * 0.3),
    );
    lines.push(`- [${speaker}]${changeTag} ${summary}`);
  }

  const joined = lines.join("\n");
  return joined.length > maxChars
    ? `${joined.slice(0, Math.max(0, maxChars - 24)).trimEnd()}\n...(历史摘要已精简)`
    : joined;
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
 * Concise prompt guidance (~150 tokens) injected ONLY when the user prompt or `plan` mode
 * asks for design plans, architecture breakdowns, workflows, comparisons, or diagrams,
 * so simple Q&A / bug-fix turns incur zero extra prompt tokens.
 */
export function buildVisualCanvasHint(): string {
  return [
    "<visual_canvas_hint>",
    "输出规划、架构、流程或方案对比时，请主动附带对应围栏代码块（宿主将自动弹出交互画布，支持点击节点深入展开或采纳方案）：",
    "- `mindmap`：`# 主题` / `## 分支` / 缩进 `- 节点 — 说明`，可选 `[done]`/`[wip]`/`[warn]`/`[highlight]`",
    "- `flowchart`：`flowchart LR` 或 `TD`，如 `A[步骤] --> B{判断} -->|是| C([完成])`",
    "- `compare`：`## 方案A [推荐]` + `+ 优点` / `- 缺点` + `复杂度: 低 | 风险: 中`",
    "保持结构精炼（8–25 节点，除非要求勿输出超大图谱）。",
    "</visual_canvas_hint>",
  ].join("\n");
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
  onDemandSkillRules?: string;
  parallelPeers?: MentionableModel[];
  parallelIsolatedWorktree?: boolean;
  extraRelayNote?: string;
  compactedSummary?: string;
  permissionMode?: PermissionMode;
  includeVisualHint?: boolean;
}): string {
  const {
    target,
    peers,
    isFirstSessionTurn,
    deltaTurns,
    triggeredByHandle,
    projectRules,
    onDemandSkillRules,
    parallelPeers,
    parallelIsolatedWorktree,
    extraRelayNote,
    compactedSummary,
    permissionMode,
    includeVisualHint,
  } = input;
  const meaningfulDelta = deltaTurns.filter(
    (t) =>
      t.role === "user" ||
      t.content.trim().length > 0 ||
      (t.checkpoint?.changedFiles ?? 0) > 0,
  );
  const deltaText = (meaningfulDelta.length > 0 ? meaningfulDelta : deltaTurns)
    .map(formatTurnForDelta)
    .join("\n\n");
  const rulesBlock =
    isFirstSessionTurn && projectRules?.trim()
      ? `<project_rules>\n${projectRules.trim()}\n</project_rules>\n\n`
      : "";
  const onDemandBlock =
    !isFirstSessionTurn && onDemandSkillRules?.trim()
      ? `<active_skills>\n${onDemandSkillRules.trim()}\n</active_skills>\n\n`
      : "";
  const compactedBlock =
    isFirstSessionTurn && compactedSummary?.trim()
      ? `<compacted_context>\n以下为历史会话精简摘要（旧会话已自动归档重置以节省 Token；工作区所有代码变更均保留在本地磁盘，按需读取即可）：\n${compactedSummary.trim()}\n</compacted_context>\n\n`
      : "";
  const extraNoteBlock = extraRelayNote?.trim()
    ? `\n\n[用户放行交接时的补充要求]\n${extraRelayNote.trim()}`
    : "";
  const latestUserText = [...deltaTurns].reverse().find((t) => t.role === "user")?.content ?? "";
  const shouldIncludeVisual =
    includeVisualHint ??
    (permissionMode !== undefined
      ? shouldAutoPromptVisualHint(latestUserText, permissionMode)
      : false);
  const visualHintBlock = shouldIncludeVisual ? `${buildVisualCanvasHint()}\n\n` : "";

  if (parallelPeers && parallelPeers.length > 1) {
    const others = parallelPeers
      .filter((p) => p.participantKey !== target.participantKey)
      .map((p) => `@${p.handle}`)
      .join("、");
    const isolationRule = parallelIsolatedWorktree
      ? "0. 工作区隔离：你当前运行在专属的 Git Worktree 隔离分支中（与其他并行模型完全隔离，不会互相覆盖文件）。请直接在本目录修改代码并做必要验证，完成后用户将分别审阅各模型的独立 Diff 并选择「采纳并合入」胜出方案。"
      : permissionMode === "plan"
        ? "0. 只读对比约束：当前并行对比以只读（仅规划）模式运行，严禁修改磁盘文件或执行写入类命令。请专注分析问题并给出清晰方案、关键改动点或补丁思路，待用户「采纳此方案」后再进入实施。"
        : "";
    const parallelHeader = [
      "<orchestrator_parallel>",
      `你当前处于「多模型并行执行」模式，你的代号是 @${target.handle}，正在与你同时并行执行的还有：${others}。`,
      "规则：",
      isolationRule,
      `1. 如果对话中已为不同模型拆分了各自职责或子任务，请【只专注完成分配给 @${target.handle} 的那部分工作】，不要重复执行其他模型负责的任务，并尽量避免改动对方正在负责的文件。`,
      "2. 如果是同题方案对比或开放分析，请独立给出你认为最清晰、最扎实的方案或结论。",
      "3. 同批并行模型已经在同时运行，【不要】等待或再次 @ 正在并行的模型；完成后直接清晰汇报你的结果即可。",
      "4. 成本与效率纪律：精准按需读取代码片段，避免反复全量读取同一文件、循环截图或重复重试被拒/失败的命令（若连续失败请直接记录受阻项）；改动后仅做一次必要验证即可收尾。",
      "</orchestrator_parallel>",
    ]
      .filter(Boolean)
      .join("\n");
    return `${rulesBlock}${onDemandBlock}${compactedBlock}${parallelHeader}\n\n${visualHintBlock}以下是最新对话：\n\n${deltaText}${extraNoteBlock}`;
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
      `2. 顺序交接：若需交给单个模型继续处理（如分派子模块、审查、测试、返工），请在回复【最后一行单独起一行】写 \`@目标代号 简明任务说明\`，系统会自动唤醒对方（若用户指定由你在末尾统一汇报，请在交接说明中提醒对方完成后 \`@${target.handle}\` 交回汇总；严禁调用 \`deepseek_task\` 等外部桥接 MCP 或在终端内手动执行 \`dsh\` / \`zcode\` / \`codex\` / \`devin\` 备用入口，必须统一通过末尾 \`@目标代号\` 由宿主原生调度）。`,
      "3. 并行分工：若你是统筹者并需要把多个独立子任务分派给多个模型并行执行，请【只完成分配给自己的那部分，切勿代替其他模型提前算出或编造它们的结果】，并在回复末尾连续多行分别写 `@模型A 子任务1`、`@模型B 子任务2`。系统会立即并行执行它们，并在全部完成后自动把真实结果交回给你做最终汇总汇报。",
      "4. 如果任务已完成或审查通过、需要向用户汇报最终结论，请直接向用户汇报，【不要】在回复末尾 @ 其他模型。",
      "5. 成本与效率纪律：严格对齐用户原始诉求的边界（例如用户只要求阅读/梳理代码结构时，切勿擅自加码要求下游模型跑全量构建、启停服务或跑集成测试）；精准按需读写，严禁反复全量读同一文件或死磕被拒命令（连续失败请直接说明）。",
      "</orchestrator_collab>",
    ]
      .filter(Boolean)
      .join("\n");

    return `${rulesBlock}${compactedBlock}${protocol}\n\n${visualHintBlock}以下是尚未处理的最新对话：\n\n${deltaText}${extraNoteBlock}`;
  }

  const header = triggeredByHandle
    ? `[增量同步 · @${triggeredByHandle} 刚 @了你，以下是自你上次发言后的新消息]`
    : "[增量同步 · 以下是自你上次发言后的新消息]";

  return `${onDemandBlock}${header}\n\n${visualHintBlock}${deltaText}${extraNoteBlock}`;
}

const BROADCAST_ALL_RE =
  /(?:^|[\s，。！？、；：（）()[\]「」“”"'])@(?:all|everyone|所有人|全员|全体|大家)(?=$|[\s，。！？、；：（）()[\]「」“”"',:;!?])/i;

const GROUP_PAUSE_CUE_RE =
  /(?:(?:^|[\s，。！？、；：（）()[\]])@(?:user|用户|我|群主)(?=$|[\s，。！？、；：（）()[\],:;!?])|[\[【]\s*(?:等待用户(?:指令|确认)?|讨论结束|共识达成|暂停讨论)\s*[\]】])/i;

const CASUAL_GROUP_MESSAGE_RE =
  /^(?:你好[呀啊呢吗嘛哈~]*|你们好[呀啊呢吗嘛哈~]*|您好[呀啊呢吗嘛哈~]*|大家好[呀啊呢吗嘛哈~]*|各位好[呀啊呢吗嘛哈~]*|哈喽[呀啊呢哈~]*|嗨[呀啊呢哈~]*|早[安上好呀啊~]*|午好|下午好|晚上好|晚安|在吗|都在吗|有人吗|在不在|测试(?:一下)?|打个招呼|谢谢(?:大家|各位|你们)?|感谢(?:大家|各位)?|辛苦了?|好的|收到|明白|了解|哈哈+|hello(?:\s+(?:all|everyone|team|there|guys))?|hi(?:\s+(?:all|everyone|team|there|guys))?|hey(?:\s+(?:all|everyone|team|there|guys))?|good\s+(?:morning|afternoon|evening)|yo|ping|test(?:ing)?|ok(?:ay)?|thanks?(?:\s+(?:all|everyone))?|thx)$/i;

const USER_DIRECTED_QUESTION_RE =
  /(?:(?:你|您)(?:这边|需要|想|打算|希望|要|方便|打算|现在|这次|今天|有没|是否|先给|直接给|更倾向)|请问|告诉我们|给我[们]?一个|要处理哪个|有什么(?:需求|问题|任务|目标|想法|可以帮)|帮[你您]|想聊什么|从哪[里儿]?开始)/;

const MUTUAL_DISCUSSION_PROMPT_RE =
  /(?:互相|彼此|一起|共同|大家|各位|你们)?(?:讨论|辩论|商量|头脑风暴|评审|切磋|碰撞|质疑|补充观点|收敛方案|达成共识|聊一聊|聊聊|pk|debate|brainstorm|discuss)/i;

/**
 * Returns true when a user message explicitly asks group members to discuss, debate,
 * or brainstorm together (warranting a cross-response round after the parallel opening burst).
 */
export function isMutualDiscussionPrompt(text: string): boolean {
  const cleaned = stripCodeBlocks(text).trim();
  if (!cleaned || isCasualGroupMessage(cleaned)) return false;
  return MUTUAL_DISCUSSION_PROMPT_RE.test(cleaned);
}

/**
 * Returns true when a user message is purely a casual greeting / check-in
 * (e.g. "你们好", "大家好", "hi", "在吗") with no concrete task or question.
 */
export function isCasualGroupMessage(text: string): boolean {
  const stripped = text
    .replace(/@[^\s，,。！!？?、；;：]+/g, " ")
    .replace(/^[\s，,。\.！!？?、；;：:~～…]+|[\s，,。\.！!？?、；;：:~～…]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || stripped.length > 32) return false;
  return CASUAL_GROUP_MESSAGE_RE.test(stripped);
}

/**
 * Returns true when a user message addresses the entire group (`@all`, `@所有人`, `@全员`, `@everyone`).
 */
export function hasBroadcastAllMention(text: string): boolean {
  if (!text.includes("@")) return false;
  return BROADCAST_ALL_RE.test(stripCodeBlocks(text));
}

/**
 * Returns true when an AI group member explicitly hands control back to the user or concludes the discussion.
 */
export function isGroupPauseCue(replyText: string): boolean {
  const cleaned = stripCodeBlocks(replyText);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  const tail = lines.slice(-3).join("\n");
  return GROUP_PAUSE_CUE_RE.test(tail);
}

function buildGroupMatchCandidates(others: MentionableModel[]): MatchCandidate[] {
  const base = buildMatchCandidates(others);
  const seenPairs = new Set(base.map((p) => `${p.item.participantKey}::${p.token.toLowerCase()}`));

  // Add unambiguous bare model name after `/` (e.g. `DeepSeek-V4.1-Flash` from `Devin/DeepSeek-V4.1-Flash`)
  const bareCounts = new Map<string, number>();
  for (const item of others) {
    const bare = item.handle.includes("/") ? item.handle.split("/").slice(1).join("/").trim() : "";
    if (bare) {
      bareCounts.set(bare.toLowerCase(), (bareCounts.get(bare.toLowerCase()) ?? 0) + 1);
    }
  }
  for (const item of others) {
    const bare = item.handle.includes("/") ? item.handle.split("/").slice(1).join("/").trim() : "";
    if (bare && bareCounts.get(bare.toLowerCase()) === 1) {
      const key = `${item.participantKey}::${bare.toLowerCase()}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        base.push({ token: bare, item });
      }
    }
  }

  // Add unambiguous model-family short names inside this group (e.g. `@DeepSeek` matching `Devin/DeepSeek-V4.1-Flash`)
  for (const family of GROUP_FAMILY_TOKENS) {
    const matches = others.filter((item) => {
      const haystack = `${item.handle} ${item.modelName} ${item.model}`.toLowerCase();
      return haystack.includes(family);
    });
    if (matches.length === 1) {
      const target = matches[0];
      const key = `${target.participantKey}::${family}`;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        base.push({ token: family, item: target });
      }
    }
  }

  return base.sort((a, b) => b.token.length - a.token.length);
}

const PASSIVE_PEER_REF_RE =
  /(?:刚说的有道理|说得(?:很)?对|说得有道理|很有道理|的观点(?:很)?(?:对|清晰|准确|有道理)|的判断(?:很)?(?:对|准|准确)|我(?:完全)?同意|同意\s*@)/;

/**
 * Extracts explicit next speaker(s) addressed by an AI inside a group chat.
 * Scans bottom-up using group-aware short aliases (e.g. `@DeepSeek` even when hosted on Devin/ZCode),
 * prioritizing trailing questions/challenges/handoffs over opening acknowledgements.
 */
export function extractGroupNextSpeakers(
  replyText: string,
  groupRoster: MentionableModel[],
  currentParticipantKey: string,
): MentionableModel[] {
  if (isGroupPauseCue(replyText)) return [];
  const readyRoster = groupRoster.filter((item) => item.ready);
  if (readyRoster.length <= 1) return [];

  const others = prioritizeActivePeersInCatalog(readyRoster, readyRoster).filter(
    (item) => item.participantKey !== currentParticipantKey,
  );
  if (others.length === 0) return [];

  const cleaned = stripCodeBlocks(replyText);
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const candidates = buildGroupMatchCandidates(others);
  const scanLines = lines.slice(-10);
  const seen = new Set<string>();
  const addressed: MentionableModel[] = [];

  // Scan bottom-up so trailing `@peer` questions/challenges/handoffs take priority over opening acknowledgements
  for (let idx = scanLines.length - 1; idx >= 0; idx -= 1) {
    const line = scanLines[idx];
    const isLastLine = idx === scanLines.length - 1;
    const isNearEnd = idx >= scanLines.length - 2;
    const looksInteractive =
      /[?？]/.test(line) ||
      /(?:怎么看|觉得|反对|反驳|不同意|质疑|补充|回应|看下|看一下|认为|意见|建议|评估|接一下|聊聊|讨论|确认|你怎么|你觉得|如何|漏了|忽略|展开|举例|验证|对比|问一下|请问|请|负责|帮我|帮忙|审查|复查|修复|排查|看看)/.test(
        line,
      );
    const isPassiveOnly = !looksInteractive && PASSIVE_PEER_REF_RE.test(line);
    if (isPassiveOnly) continue;
    if (!looksInteractive && !(isLastLine || (isNearEnd && /^@/.test(line)))) continue;

    if (!line.includes("@")) continue;
    const lineHits: Array<{ index: number; item: MentionableModel }> = [];
    for (const { token, item } of candidates) {
      if (seen.has(item.participantKey)) continue;
      const match = getMentionRegexes(token).singleMention.exec(line);
      if (match) {
        const atPos = match.index + match[0].indexOf("@");
        lineHits.push({ index: atPos, item: applyMentionEffort(item, match[1]) });
      }
    }
    lineHits.sort((a, b) => a.index - b.index);
    for (const hit of lineHits) {
      if (seen.has(hit.item.participantKey)) continue;
      seen.add(hit.item.participantKey);
      addressed.push(hit.item);
    }
  }

  if (addressed.length > 0) {
    return addressed;
  }

  return extractAutoRelayTargets(replyText, readyRoster, currentParticipantKey, readyRoster);
}

/**
 * Deterministic group-chat turn scheduler:
 * - Honors explicit pause cues (`@用户` / `[等待用户指令]` / `[讨论结束]`).
 * - In `round-robin`, advances sequentially through the roster (unless an explicit `@peer` is addressed).
 * - In `free` mode:
 *   1. Follows explicit `@peer` addressing so AIs debate directly with each other.
 *   2. Ensures every group member weighs in at least once per user prompt.
 *   3. After everyone has spoken once, continues only when an AI asks an open question or addresses a peer
 *      (preventing pointless token-burning chatter while keeping natural debate alive).
 */
export function pickNextGroupSpeaker(params: {
  roster: MentionableModel[];
  currentKey: string;
  spokenCounts: Map<string, number>;
  explicitNext?: MentionableModel[];
  mode: GroupChatMode;
  lastReplyText: string;
  /** True when the user only sent a casual greeting/check-in (let each member greet briefly once, never chain into debate). */
  casualWave?: boolean;
  /** True when the user explicitly @mentioned specific member(s), so unmentioned members shouldn't jump in unless addressed. */
  restrictAutoUnspoken?: boolean;
}): { next: MentionableModel; reason: "addressed" | "round-robin" | "unspoken" | "open-question" } | null {
  const {
    roster,
    currentKey,
    spokenCounts,
    explicitNext,
    mode,
    lastReplyText,
    casualWave = false,
    restrictAutoUnspoken = false,
  } = params;
  const readyRoster = roster.filter((item) => item.ready);
  if (readyRoster.length <= 1) return null;

  if (mode === "broadcast") return null;

  const currentIdx = readyRoster.findIndex((item) => item.participantKey === currentKey);

  // Casual greeting wave: let each unmentioned member greet briefly once, then stop cleanly.
  if (casualWave) {
    if (restrictAutoUnspoken) return null;
    for (let offset = 1; offset <= readyRoster.length; offset += 1) {
      const candidate = readyRoster[(Math.max(0, currentIdx) + offset) % readyRoster.length];
      if (candidate.participantKey === currentKey) continue;
      if ((spokenCounts.get(candidate.participantKey) ?? 0) === 0) {
        return { next: candidate, reason: "unspoken" };
      }
    }
    return null;
  }

  if (isGroupPauseCue(lastReplyText)) return null;

  const validAddressed = (explicitNext ?? []).filter(
    (item) =>
      item.participantKey !== currentKey &&
      readyRoster.some((r) => r.participantKey === item.participantKey),
  );
  if (validAddressed.length > 0) {
    return { next: validAddressed[0], reason: "addressed" };
  }

  if (restrictAutoUnspoken) {
    return null;
  }

  if (mode === "round-robin") {
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % readyRoster.length : 0;
    return { next: readyRoster[nextIdx], reason: "round-robin" };
  }

  // Free discussion mode: first let every member in the group weigh in at least once
  for (let offset = 1; offset <= readyRoster.length; offset += 1) {
    const candidate = readyRoster[(Math.max(0, currentIdx) + offset) % readyRoster.length];
    if (candidate.participantKey === currentKey) continue;
    if ((spokenCounts.get(candidate.participantKey) ?? 0) === 0) {
      return { next: candidate, reason: "unspoken" };
    }
  }

  // Everyone has spoken at least once — continue organically if the last speaker posed an open technical question
  // (but NOT when the question is clearly asking the user for input/requirements).
  const tailLines = stripCodeBlocks(lastReplyText)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join(" ");
  if (/[?？]/.test(tailLines) && !USER_DIRECTED_QUESTION_RE.test(tailLines)) {
    const nextIdx = currentIdx >= 0 ? (currentIdx + 1) % readyRoster.length : 0;
    const candidate = readyRoster[nextIdx];
    if (candidate && candidate.participantKey !== currentKey) {
      return { next: candidate, reason: "open-question" };
    }
  }

  return null;
}

/**
 * Builds the token-efficient Group Chat prompt:
 * - First session turn: concise `<orchestrator_group_chat>` roster, roles, topic, and dialogue norms.
 * - Resumed turns: ONLY incremental unread group messages since this member's cursor (preserving KV cache!).
 */
export function buildGroupChatPrompt(input: {
  groupTitle: string;
  groupMode: GroupChatMode;
  groupTopic?: string;
  target: MentionableModel;
  targetRole?: string;
  roster: Array<{ participant: MentionableModel; role?: string }>;
  isFirstSessionTurn: boolean;
  deltaTurns: Turn[];
  triggeredByHandle?: string;
  projectRules?: string;
  onDemandSkillRules?: string;
  compactedSummary?: string;
  floorNote?: string;
  parallelPeers?: MentionableModel[];
  permissionMode?: PermissionMode;
  includeVisualHint?: boolean;
}): string {
  const {
    groupTitle,
    groupMode,
    groupTopic,
    target,
    targetRole,
    roster,
    isFirstSessionTurn,
    deltaTurns,
    triggeredByHandle,
    projectRules,
    onDemandSkillRules,
    compactedSummary,
    floorNote,
    parallelPeers,
    permissionMode,
    includeVisualHint,
  } = input;

  const meaningfulDelta = deltaTurns.filter(
    (t) =>
      t.role === "user" ||
      t.content.trim().length > 0 ||
      (t.checkpoint?.changedFiles ?? 0) > 0,
  );
  const deltaText = (meaningfulDelta.length > 0 ? meaningfulDelta : deltaTurns)
    .map(formatTurnForDelta)
    .join("\n\n");

  const rulesBlock =
    isFirstSessionTurn && projectRules?.trim()
      ? `<project_rules>\n${projectRules.trim()}\n</project_rules>\n\n`
      : "";
  const onDemandBlock =
    !isFirstSessionTurn && onDemandSkillRules?.trim()
      ? `<active_skills>\n${onDemandSkillRules.trim()}\n</active_skills>\n\n`
      : "";
  const compactedBlock =
    isFirstSessionTurn && compactedSummary?.trim()
      ? `<compacted_context>\n以下为本群历史会话精简摘要（旧会话已自动归档重置以节省 Token；本地磁盘代码变更均保留）：\n${compactedSummary.trim()}\n</compacted_context>\n\n`
      : "";
  const floorNoteBlock = floorNote?.trim() ? `\n\n[群聊主持提示：${floorNote.trim()}]` : "";
  const latestUserText = [...deltaTurns].reverse().find((t) => t.role === "user")?.content ?? "";
  const shouldIncludeVisual =
    includeVisualHint ??
    (permissionMode !== undefined && !isCasualGroupMessage(latestUserText)
      ? shouldAutoPromptVisualHint(
          [latestUserText, groupTopic ?? ""].filter(Boolean).join("\n"),
          permissionMode,
        )
      : false);
  const visualHintBlock = shouldIncludeVisual ? `${buildVisualCanvasHint()}\n\n` : "";

  if (isFirstSessionTurn) {
    const rosterLines = roster
      .map(({ participant, role }) => {
        const selfTag = participant.participantKey === target.participantKey ? "（你）" : "";
        const roleTag = role?.trim() ? ` · 角色：${role.trim()}` : "";
        return `- @${participant.handle}${selfTag}${roleTag}（${AGENT_DESCRIPTORS[participant.agentId].shortName}）`;
      })
      .join("\n");

    const modeHint =
      groupMode === "broadcast"
        ? "当前为「全员齐答」模式，群成员会同时独立回复用户的问题。"
        : groupMode === "round-robin"
          ? "当前为「轮流发言」模式，成员按顺序依次发表观点并互相补充。"
          : "当前为「自由讨论」模式，群成员并行响应后可在群内自然展开后续对话。";

    const parallelNote =
      parallelPeers && parallelPeers.length > 1
        ? "（本轮多位成员同时并行发表首轮看法：请简明直接亮出你的核心立场或关键判断，方便随后围绕彼此的观点展开互动；若尚未明确分工请勿并发修改同一代码文件。）"
        : "";

    const protocol = [
      "<orchestrator_group_chat>",
      `你正在参与多 AI 群聊「${groupTitle}」，你的群内代号是 @${target.handle}${
        targetRole?.trim() ? `，你的角色是「${targetRole.trim()}」` : ""
      }。`,
      groupTopic?.trim() ? `群聊议题：${groupTopic.trim()}` : "",
      `群成员名单：\n${rosterLines}`,
      `${modeHint}${parallelNote}`,
      "群聊风格与原则：",
      "1. 像真实聊天软件（微信/Slack 群）一样自然、精炼、有观点地发言：常规聊天和讨论每条尽量控制在 2–6 句或紧凑要点，避免冗长公文；若用户只是打招呼/寒暄，自然简短回应 1–2 句即可，【严禁】自行翻看仓库、跑命令、分析项目结构或催促布置任务。",
      "2. 重视群内真实互动：看到其他成员的观点后，主动用 `@对方代号` 直接点名回应他们的具体论点——赞同亮点、指出分歧或盲区、补充反例或抛出追问，不要无视别人的话自说自话。",
      "3. 如需点名某位群成员回应、协作或复查，直接在回复中使用 `@目标代号`（宿主会自动唤醒对方；严禁调用外部桥接 MCP 或在终端手动启动其他 CLI）。",
      "4. 当群内已把核心观点聊透、达成共识，或需要用户拍板做决定时，才在末尾写 `@用户`（或 `[等待用户指令]`）收尾；正在互动讨论或简单寒暄时不要强行 `@用户`。",
      "5. 仅在任务明确涉及本地代码或项目时按需只读查看相关文件；未获用户明确指令前不要擅自改文件或跑耗时构建，也不要向用户复述这些内部规则。",
      "</orchestrator_group_chat>",
    ]
      .filter(Boolean)
      .join("\n");

    return `${rulesBlock}${compactedBlock}${protocol}\n\n${visualHintBlock}以下是群聊最新消息：\n\n${deltaText}${floorNoteBlock}`;
  }

  const header =
    parallelPeers && parallelPeers.length > 1
      ? "[群聊全员同步 · 以下是群内最新消息，请直接回应]"
      : triggeredByHandle
        ? `[群聊新消息 · @${triggeredByHandle} 刚发言并点名了你]`
        : "[群聊新消息 · 以下是自你上次发言后的群内对话]";

  return `${onDemandBlock}${header}\n\n${visualHintBlock}${deltaText}${floorNoteBlock}`;
}
