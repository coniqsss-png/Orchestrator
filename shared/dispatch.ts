import type { MentionableModel } from "./catalog";
import type { DispatchMode, Turn } from "./types";

/**
 * Matches prompts describing staged handoffs, task delegation, division of labor,
 * or a designated coordinator/reporter (as opposed to competing proposal comparisons).
 */
const COORDINATED_WORKFLOW_RE =
  /(?:完成后|改完后|修改完|写完后|实现后|做完后|之后再|然后再|再由|再让|再请|交由|交给|转交|接力|审核|审查|复查|review|->|→|指挥|委派|安排|分给|分配|拆给|拆分给|派给|派发|指派|分工|统筹|牵头|主导|调度|最后由|最终由|统一由|由你.{0,12}(?:汇报|汇总|总结|整合|验收|收尾)|由.{0,24}(?:给我|向我|统一|最终)?(?:汇报|汇总|总结|验收|收尾)|给我汇报|汇报(?:所有|全部|最终)?结果|汇总(?:所有|全部|最终)?结果)/i;

const EXPLICIT_COMPARE_RE =
  /(?:方案对比|同题对比|各自独立|分别给出.{0,8}方案|对比.{0,8}方案|pk|compare)/i;

const REPORTER_MODIFIERS_SOURCE =
  "(?:(?:来|去|统一|最终|最后|直接|一并|一起|负责|做|做个|做一次|进行|给我|向我|帮我|跟我)\\s*){0,5}";

const REPORTER_VERBS_SOURCE = "(?:汇报|汇总|总结|整合|验收|收尾)";

const REPORTER_CUE_RE = new RegExp(
  `(?:(?:最后|最终|统一|完成后|做完后|全部完成后|结束后)\\s*(?:再\\s*)?(?:由|让|请)?|(?:由|归)\\s*)(?:你|他|它|@[^\\s，。！？、；：（）()[\\]]+)\\s*${REPORTER_MODIFIERS_SOURCE}${REPORTER_VERBS_SOURCE}`,
  "i",
);

const PRONOMINAL_REPORTER_RE = new RegExp(
  `(?:(?:最后|最终|完成后|做完后|全部完成后|结束后)\\s*(?:再\\s*)?(?:由|让|请)?\\s*你\\s*${REPORTER_MODIFIERS_SOURCE}${REPORTER_VERBS_SOURCE}|(?:由|归)\\s*你\\s*${REPORTER_MODIFIERS_SOURCE}${REPORTER_VERBS_SOURCE}|你\\s*(?:来|去)?\\s*(?:统一|最终|一并|向我|给我|跟我)\\s*${REPORTER_MODIFIERS_SOURCE}${REPORTER_VERBS_SOURCE})`,
  "i",
);

/**
 * Returns true when a prompt asks models to divide tasks, coordinate, hand off, or
 * funnel results to a final reporter (rather than producing competing proposals to pick one from).
 */
export function isCoordinatedOrDelegatedPrompt(promptText?: string): boolean {
  if (!promptText?.trim()) return false;
  if (EXPLICIT_COMPARE_RE.test(promptText) && !REPORTER_CUE_RE.test(promptText)) {
    return false;
  }
  return COORDINATED_WORKFLOW_RE.test(promptText);
}

/**
 * Infers the best default dispatch mode when 2+ models are @-mentioned in a prompt:
 * - "relay": staged handoff, coordinator delegation ("分给 @B 和 @C，最后由你汇报"), or review chain.
 *   Note: in "relay" mode, when the coordinator delegates 2+ subtasks, Orchestrator automatically
 *   runs those delegated workers in parallel and then fans results back to the coordinator!
 * - "parallel": independent same-prompt comparison or simultaneous open analysis.
 */
export function inferSmartDispatchMode(promptText: string): DispatchMode {
  return isCoordinatedOrDelegatedPrompt(promptText) ? "relay" : "parallel";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MAX_REPORTER_REGEX_CACHE = 512;
const explicitReporterRegexCache = new Map<string, RegExp>();

function getExplicitReporterRegex(token: string): RegExp {
  const existing = explicitReporterRegexCache.get(token);
  if (existing) return existing;
  if (explicitReporterRegexCache.size >= MAX_REPORTER_REGEX_CACHE) {
    explicitReporterRegexCache.clear();
  }
  const escaped = escapeRegExp(token);
  const compiled = new RegExp(
    `(?:最后|最终|统一|完成后|做完后|全部完成后|结束后)?\\s*(?:再\\s*)?(?:由|让|请)\\s*@?${escaped}(?!\\.[0-9]|[A-Za-z0-9_-])(?:[:#][a-z_-]+)?\\s*${REPORTER_MODIFIERS_SOURCE}${REPORTER_VERBS_SOURCE}`,
    "i",
  );
  explicitReporterRegexCache.set(token, compiled);
  return compiled;
}

/**
 * When a prompt explicitly designates a final reporter/coordinator (e.g.
 * "@A ... 分给 @B 和 @C ... 最后由你给我汇报" or "... 最后由 @A 汇总汇报"),
 * returns the designated MentionableModel from `targets`.
 */
export function detectDesignatedReporter(
  promptText: string,
  targets: MentionableModel[],
): MentionableModel | undefined {
  if (!promptText.trim() || targets.length === 0) return undefined;

  const countByAgent = new Map<string, number>();
  for (const item of targets) {
    countByAgent.set(item.agentId, (countByAgent.get(item.agentId) ?? 0) + 1);
  }

  // Priority 1: Explicit "@Target ... 汇报/汇总/总结/验收/收尾"
  const candidates: Array<{ token: string; item: MentionableModel }> = [];
  for (const item of targets) {
    const tokenSet = new Set<string>();
    if (item.handle.trim()) tokenSet.add(item.handle.trim());
    for (const alias of item.aliases) {
      if (alias.trim()) tokenSet.add(alias.trim());
    }
    if ((countByAgent.get(item.agentId) ?? 0) === 1) {
      const slashPrefix = item.handle.includes("/") ? item.handle.split("/")[0]?.trim() : "";
      if (slashPrefix) tokenSet.add(slashPrefix);
      const cleanModel = item.modelName.trim().replace(/\s+/g, "-");
      if (cleanModel) tokenSet.add(cleanModel);
      if (item.agentId === "deepseek-harness") {
        tokenSet.add("deepseek");
        tokenSet.add("dsh");
      } else if (item.agentId === "codex") {
        tokenSet.add("codex");
        tokenSet.add("gpt");
      } else if (item.agentId === "claude-code") {
        tokenSet.add("claude");
      } else if (item.agentId === "opencode") {
        tokenSet.add("opencode");
        tokenSet.add("oc");
      } else if (item.agentId === "antigravity") {
        tokenSet.add("antigravity");
        tokenSet.add("agy");
      }
    }
    for (const token of tokenSet) {
      candidates.push({ token, item });
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length);

  for (const { token, item } of candidates) {
    if (getExplicitReporterRegex(token).test(promptText)) {
      return item;
    }
  }

  // Priority 2: Prompt starts by addressing the first mentioned model ("@A ... 最后由你统一汇报")
  if (PRONOMINAL_REPORTER_RE.test(promptText)) {
    return targets[0];
  }

  return undefined;
}

/**
 * Matches a designated reporter directly against rendered assistant turns
 * (used by the UI to promote the designated reporter's output and avoid promoting a worker turn by mistake).
 */
export function detectDesignatedReporterTurn(
  promptText: string | undefined,
  turns: Turn[],
): Turn | undefined {
  if (!promptText?.trim() || turns.length < 2) return undefined;

  const uniqueAgents = new Map<string, number>();
  for (const turn of turns) {
    if (turn.agentId) {
      uniqueAgents.set(turn.agentId, (uniqueAgents.get(turn.agentId) ?? 0) + 1);
    }
  }

  const turnTokens = turns
    .map((turn) => {
      const handle = (turn.memberHandle ?? "").trim();
      const slashPrefix = handle.includes("/") ? handle.split("/")[0]?.trim() ?? "" : "";
      const shortModel = (turn.model ?? "").split("::").pop()?.trim() ?? "";
      const extraAliases: string[] = [];
      if (turn.agentId && (uniqueAgents.get(turn.agentId) ?? 0) === 1) {
        if (slashPrefix) extraAliases.push(slashPrefix);
      }
      const tokens = Array.from(
        new Set([handle, shortModel, ...extraAliases].filter(Boolean)),
      ).sort((a, b) => b.length - a.length);
      return { turn, tokens };
    })
    .filter((entry) => entry.tokens.length > 0);

  // Priority 1: explicit "@handle ... 汇报/汇总/总结/验收/收尾"
  for (const { turn, tokens } of turnTokens) {
    for (const token of tokens) {
      if (getExplicitReporterRegex(token).test(promptText)) {
        return turn;
      }
    }
  }

  // Priority 2: pronominal "最后由你统一汇报" -> matches the first @-mentioned model in the prompt
  if (PRONOMINAL_REPORTER_RE.test(promptText)) {
    let earliestIdx = Number.POSITIVE_INFINITY;
    let earliestTurn: Turn | undefined;
    for (const { turn, tokens } of turnTokens) {
      for (const token of tokens) {
        const idx = promptText.toLowerCase().indexOf(`@${token.toLowerCase()}`);
        if (idx >= 0 && idx < earliestIdx) {
          earliestIdx = idx;
          earliestTurn = turn;
        }
      }
    }
    return earliestTurn ?? turns[0];
  }

  return undefined;
}

export type ConversationRenderBlock =
  | {
      kind: "single";
      turn: Turn;
      prevRole?: Turn["role"];
      isFinalReport?: boolean;
    }
  | {
      kind: "parallel-compare";
      groupId: string;
      turns: Turn[];
      prevRole?: Turn["role"];
      allowAdopt: boolean;
    }
  | {
      kind: "collab-process";
      key: string;
      turns: Turn[];
    };

/**
 * Organizes a thread's turns into user-centric render blocks:
 * - In group chat threads (`isGroupChat: true`), ALL turns render chronologically in a single
 *   IM-style vertical chat stream (even concurrent parallel replies appear as individual chat
 *   bubbles rather than narrow multi-column comparison grids, and nothing is hidden in drawers).
 * - In normal threads, single-model turns render directly, genuine parallel proposal comparisons render
 *   side-by-side, and coordinated relay exchanges fold intermediate turns into `collab-process`.
 */
export function buildConversationRenderBlocks(
  turns: Turn[],
  options?: { isGroupChat?: boolean },
): ConversationRenderBlock[] {
  const blocks: ConversationRenderBlock[] = [];
  if (options?.isGroupChat) {
    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i];
      const prevRole = i > 0 ? turns[i - 1]?.role : undefined;
      blocks.push({ kind: "single", turn, prevRole, isFinalReport: false });
    }
    return blocks;
  }

  let i = 0;

  while (i < turns.length) {
    const turn = turns[i];
    if (turn.role === "user") {
      const prevRole = i > 0 ? turns[i - 1]?.role : undefined;
      blocks.push({ kind: "single", turn, prevRole });
      i += 1;
      const assistantTurns: Turn[] = [];
      while (i < turns.length && turns[i].role === "assistant") {
        assistantTurns.push(turns[i]);
        i += 1;
      }
      appendExchangeAssistantBlocks(blocks, turn.content, assistantTurns);
      continue;
    }

    // Leading orphan assistant turns (before any user turn)
    const leadingAssistants: Turn[] = [];
    while (i < turns.length && turns[i].role === "assistant") {
      leadingAssistants.push(turns[i]);
      i += 1;
    }
    appendExchangeAssistantBlocks(blocks, undefined, leadingAssistants);
  }

  return blocks;
}

function appendExchangeAssistantBlocks(
  blocks: ConversationRenderBlock[],
  userPrompt: string | undefined,
  assistantTurns: Turn[],
): void {
  if (assistantTurns.length === 0) return;

  if (assistantTurns.length === 1) {
    blocks.push({ kind: "single", turn: assistantTurns[0], prevRole: "user" });
    return;
  }

  const firstGroupId = assistantTurns[0].parallelGroupId;
  const allOneParallelGroup = Boolean(
    firstGroupId && assistantTurns.every((t) => t.parallelGroupId === firstGroupId),
  );

  if (allOneParallelGroup && firstGroupId) {
    const reporterTurn = detectDesignatedReporterTurn(userPrompt, assistantTurns);
    if (reporterTurn) {
      const workerTurns = assistantTurns.filter((t) => t.id !== reporterTurn.id);
      if (workerTurns.length > 0) {
        blocks.push({
          kind: "collab-process",
          key: `proc_${reporterTurn.id}`,
          turns: workerTurns,
        });
      }
      blocks.push({
        kind: "single",
        turn: reporterTurn,
        prevRole: "user",
        isFinalReport: reporterTurn.status === "completed" && !reporterTurn.error,
      });
      return;
    }

    const hasDelegator = assistantTurns.some((t) => Boolean(t.triggeredByHandle));
    const allowAdopt = !hasDelegator && !isCoordinatedOrDelegatedPrompt(userPrompt);
    blocks.push({
      kind: "parallel-compare",
      groupId: firstGroupId,
      turns: assistantTurns,
      prevRole: "user",
      allowAdopt,
    });
    return;
  }

  // Multi-step coordinated / relay exchange (e.g. coordinator -> parallel workers -> final report)
  const lastTurn = assistantTurns[assistantTurns.length - 1];
  const tailGroupId = lastTurn.parallelGroupId;

  if (tailGroupId) {
    let tailStart = assistantTurns.length - 1;
    while (tailStart > 0 && assistantTurns[tailStart - 1].parallelGroupId === tailGroupId) {
      tailStart -= 1;
    }
    const tailGroup = assistantTurns.slice(tailStart);
    if (tailGroup.length >= 2) {
      const tailStillRunning = tailGroup.some((t) => t.status === "running");
      if (tailStillRunning) {
        // Workers are running right now before fan-in: show ONE compact live collaboration bar
        blocks.push({
          kind: "collab-process",
          key: `proc_live_${tailGroupId}`,
          turns: assistantTurns,
        });
        return;
      }
      // Tail parallel batch stopped without a subsequent fan-in turn (e.g., manual mode / aborted):
      // fold earlier turns and show the parallel outputs cleanly without "Adopt" buttons
      const earlier = assistantTurns.slice(0, tailStart);
      if (earlier.length > 0) {
        blocks.push({
          kind: "collab-process",
          key: `proc_pre_${tailGroupId}`,
          turns: earlier,
        });
      }
      blocks.push({
        kind: "parallel-compare",
        groupId: tailGroupId,
        turns: tailGroup,
        prevRole: earlier.length > 0 ? "assistant" : "user",
        allowAdopt: false,
      });
      return;
    }
  }

  // Do NOT fold earlier completed turns into "intermediate process" if the workflow stopped early
  // (e.g. aborted/error/Cost Guard pause, or stopped on a worker when user designated another reporter).
  if (lastTurn.status !== "running") {
    const expectedReporter = detectDesignatedReporterTurn(userPrompt, assistantTurns);
    const matchesExpectedReporter = expectedReporter
      ? expectedReporter.memberId && lastTurn.memberId
        ? lastTurn.memberId === expectedReporter.memberId
        : lastTurn.memberHandle === expectedReporter.memberHandle
      : true;

    if (lastTurn.status === "aborted" || lastTurn.status === "error" || !matchesExpectedReporter) {
      assistantTurns.forEach((turn, idx) => {
        blocks.push({
          kind: "single",
          turn,
          prevRole: idx === 0 ? "user" : "assistant",
          isFinalReport: false,
        });
      });
      return;
    }
  }

  // Normal completed or in-progress final turn after intermediate steps
  const processTurns = assistantTurns.slice(0, -1);
  blocks.push({
    kind: "collab-process",
    key: `proc_${lastTurn.id}`,
    turns: processTurns,
  });
  blocks.push({
    kind: "single",
    turn: lastTurn,
    prevRole: "user",
    isFinalReport: lastTurn.status === "completed" && !lastTurn.error,
  });
}
