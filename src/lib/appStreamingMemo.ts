import {
  buildConversationRenderBlocks,
  type ConversationRenderBlock,
} from "../../shared/dispatch";
import type { Thread, Turn } from "../../shared/types";
import {
  extractVisualArtifactsFromMarkdown,
  type VisualArtifact,
} from "../../shared/visualBlocks";
import { isImeComposing } from "./keyboard";
import { areTurnArraysEqual } from "./renderMemo";

export interface GroupReplyPreviewEntry {
  handle: string;
  excerpt?: string;
}

const EMPTY_STRING_SET = new Set<string>();
const EMPTY_REPLY_PREVIEW_MAP = new Map<string, GroupReplyPreviewEntry>();
const EMPTY_VISUAL_ARTIFACTS: readonly VisualArtifact[] = [];
const EMPTY_RENDER_BLOCKS: ConversationRenderBlock[] = [];

function areJsonValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areJsonValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  let definedA = 0;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    const valA = objA[key];
    if (valA === undefined) continue;
    definedA += 1;
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!areJsonValuesEqual(valA, objB[key])) return false;
  }
  let definedB = 0;
  for (let i = 0; i < keysB.length; i += 1) {
    if (objB[keysB[i]] !== undefined) definedB += 1;
  }
  return definedA === definedB;
}

export function areTurnsStructurallyEqual(prev: Turn, next: Turn): boolean {
  if (prev === next) return true;
  if (
    prev.id !== next.id ||
    prev.role !== next.role ||
    prev.status !== next.status ||
    prev.content.length !== next.content.length ||
    prev.finishedAt !== next.finishedAt ||
    prev.error !== next.error ||
    prev.content !== next.content
  ) {
    return false;
  }
  return areJsonValuesEqual(prev, next);
}

/**
 * Reconciles an incoming structured-cloned `Thread` snapshot (from `thread-updated`
 * or `turn-finished` IPC broadcasts) against the previous React state snapshot.
 * Reuses existing `Turn` object references for all unchanged historical turns (plus
 * unchanged thread sub-records) so `MessageTurn`, `MarkdownBlock`, `Composer`,
 * `WorkbenchPanel`, and `WeakMap` caches avoid full-thread invalidation on every turn end.
 */
export function reconcileThreadSnapshot(
  prevThread: Thread | undefined,
  incomingThread: Thread,
): Thread {
  if (!prevThread || prevThread === incomingThread || prevThread.id !== incomingThread.id) {
    return incomingThread;
  }

  const prevTurns = prevThread.turns;
  const nextTurns = incomingThread.turns;
  let prevById: Map<string, Turn> | null = null;
  let reusedAnyTurn = false;
  let allTurnsIdenticalToPrevOrder = prevTurns.length === nextTurns.length;
  const reconciledTurns = new Array<Turn>(nextTurns.length);

  for (let i = 0; i < nextTurns.length; i += 1) {
    const incomingTurn = nextTurns[i];
    let candidate: Turn | undefined;
    if (i < prevTurns.length && prevTurns[i].id === incomingTurn.id) {
      candidate = prevTurns[i];
    } else {
      if (!prevById) {
        prevById = new Map<string, Turn>();
        for (let j = 0; j < prevTurns.length; j += 1) {
          prevById.set(prevTurns[j].id, prevTurns[j]);
        }
      }
      candidate = prevById.get(incomingTurn.id);
    }

    if (candidate && areTurnsStructurallyEqual(candidate, incomingTurn)) {
      reconciledTurns[i] = candidate;
      reusedAnyTurn = true;
      if (allTurnsIdenticalToPrevOrder && candidate !== prevTurns[i]) {
        allTurnsIdenticalToPrevOrder = false;
      }
    } else {
      reconciledTurns[i] = incomingTurn;
      allTurnsIdenticalToPrevOrder = false;
    }
  }

  const turns = allTurnsIdenticalToPrevOrder
    ? prevTurns
    : reusedAnyTurn
      ? reconciledTurns
      : nextTurns;

  const members = areJsonValuesEqual(prevThread.members, incomingThread.members)
    ? prevThread.members
    : incomingThread.members;
  const providerSessionIds = areJsonValuesEqual(
    prevThread.providerSessionIds,
    incomingThread.providerSessionIds,
  )
    ? prevThread.providerSessionIds
    : incomingThread.providerSessionIds;
  const memberSessionIds = areJsonValuesEqual(
    prevThread.memberSessionIds,
    incomingThread.memberSessionIds,
  )
    ? prevThread.memberSessionIds
    : incomingThread.memberSessionIds;
  const memberEfforts = areJsonValuesEqual(prevThread.memberEfforts, incomingThread.memberEfforts)
    ? prevThread.memberEfforts
    : incomingThread.memberEfforts;
  const memberPendingCompaction = areJsonValuesEqual(
    prevThread.memberPendingCompaction,
    incomingThread.memberPendingCompaction,
  )
    ? prevThread.memberPendingCompaction
    : incomingThread.memberPendingCompaction;

  if (
    turns === prevTurns &&
    members === prevThread.members &&
    providerSessionIds === prevThread.providerSessionIds &&
    memberSessionIds === prevThread.memberSessionIds &&
    memberEfforts === prevThread.memberEfforts &&
    memberPendingCompaction === prevThread.memberPendingCompaction &&
    areJsonValuesEqual(
      {
        ...prevThread,
        turns: incomingThread.turns,
        members: incomingThread.members,
        providerSessionIds: incomingThread.providerSessionIds,
        memberSessionIds: incomingThread.memberSessionIds,
        memberEfforts: incomingThread.memberEfforts,
        memberPendingCompaction: incomingThread.memberPendingCompaction,
      },
      incomingThread,
    )
  ) {
    return prevThread;
  }

  if (
    turns === incomingThread.turns &&
    members === incomingThread.members &&
    providerSessionIds === incomingThread.providerSessionIds &&
    memberSessionIds === incomingThread.memberSessionIds &&
    memberEfforts === incomingThread.memberEfforts &&
    memberPendingCompaction === incomingThread.memberPendingCompaction
  ) {
    return incomingThread;
  }

  return {
    ...incomingThread,
    turns,
    ...(members !== undefined ? { members } : {}),
    providerSessionIds,
    ...(memberSessionIds !== undefined ? { memberSessionIds } : {}),
    ...(memberEfforts !== undefined ? { memberEfforts } : {}),
    ...(memberPendingCompaction !== undefined ? { memberPendingCompaction } : {}),
  };
}

interface CachedTurnVisualArtifactsEntry {
  content: string;
  memberHandle?: string;
  closed: boolean;
  artifacts: readonly VisualArtifact[];
}

/**
 * Pure per-Turn WeakMap cache for extracted visual artifacts.
 * Verifies `(content, memberHandle)` alongside object identity and skips markdown
 * line scanning entirely when a turn contains no code fence delimiters.
 */
const turnVisualArtifactsCache = new WeakMap<Turn, CachedTurnVisualArtifactsEntry>();

export function getCachedTurnVisualArtifacts(turn: Turn): readonly VisualArtifact[] {
  if (turn.role !== "assistant") {
    return EMPTY_VISUAL_ARTIFACTS;
  }
  const content = turn.content;
  if (!content) {
    return EMPTY_VISUAL_ARTIFACTS;
  }
  const cached = turnVisualArtifactsCache.get(turn);
  if (cached && cached.content === content && cached.memberHandle === turn.memberHandle) {
    return cached.artifacts;
  }
  const hasFence = content.includes("```") || content.includes("~~~");
  const artifacts = hasFence
    ? extractVisualArtifactsFromMarkdown(content, {
        turnId: turn.id,
        memberHandle: turn.memberHandle,
      })
    : EMPTY_VISUAL_ARTIFACTS;
  const closed = artifacts.every((artifact) => artifact.closed);
  turnVisualArtifactsCache.set(turn, {
    content,
    memberHandle: turn.memberHandle,
    closed,
    artifacts,
  });
  return artifacts;
}

export function getVisualArtifactsForTurns(turns: readonly Turn[] | undefined): VisualArtifact[] {
  if (!turns || turns.length === 0) return [];
  const results: VisualArtifact[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const found = getCachedTurnVisualArtifacts(turns[i]);
    for (let j = 0; j < found.length; j += 1) {
      results.push(found[j]);
    }
  }
  return results;
}

interface CachedExchangeRenderBlocks {
  userContent: string;
  prevRole?: Turn["role"];
  assistantTurns: readonly Turn[];
  blocks: ConversationRenderBlock[];
}

const exchangeRenderBlocksCache = new WeakMap<Turn, CachedExchangeRenderBlocks>();

function getRenderBlockIdentityKey(block: ConversationRenderBlock): string {
  if (block.kind === "single") return `s::${block.turn.id}`;
  if (block.kind === "parallel-compare") return `p::${block.groupId}`;
  return `c::${block.key}`;
}

function areConversationRenderBlocksEqual(
  prev: ConversationRenderBlock,
  next: ConversationRenderBlock,
): boolean {
  if (prev === next) return true;
  if (prev.kind !== next.kind) return false;
  if (prev.kind === "single" && next.kind === "single") {
    return (
      prev.turn === next.turn &&
      prev.prevRole === next.prevRole &&
      prev.isFinalReport === next.isFinalReport
    );
  }
  if (prev.kind === "parallel-compare" && next.kind === "parallel-compare") {
    return (
      prev.groupId === next.groupId &&
      prev.prevRole === next.prevRole &&
      prev.allowAdopt === next.allowAdopt &&
      areTurnArraysEqual(prev.turns, next.turns)
    );
  }
  if (prev.kind === "collab-process" && next.kind === "collab-process") {
    return prev.key === next.key && areTurnArraysEqual(prev.turns, next.turns);
  }
  return false;
}

/**
 * Stabilizes `ConversationRenderBlock` objects and their `block.turns` arrays across
 * 60fps streaming updates by reusing previous block references wherever all contained
 * `Turn` references and metadata are unchanged.
 */
export function reconcileConversationRenderBlocks(
  prevBlocks: readonly ConversationRenderBlock[],
  nextBlocks: ConversationRenderBlock[],
): ConversationRenderBlock[] {
  if (nextBlocks.length === 0) {
    return prevBlocks.length === 0 ? (prevBlocks as ConversationRenderBlock[]) : EMPTY_RENDER_BLOCKS;
  }
  if (prevBlocks.length === 0) {
    return nextBlocks;
  }

  let prevByKey: Map<string, ConversationRenderBlock> | null = null;
  let allSameAsPrevOrder = prevBlocks.length === nextBlocks.length;
  let reusedAny = false;
  const reconciled = new Array<ConversationRenderBlock>(nextBlocks.length);

  for (let i = 0; i < nextBlocks.length; i += 1) {
    const nextBlock = nextBlocks[i];
    let candidate: ConversationRenderBlock | undefined;
    if (
      i < prevBlocks.length &&
      areConversationRenderBlocksEqual(prevBlocks[i], nextBlock)
    ) {
      candidate = prevBlocks[i];
    } else {
      if (!prevByKey) {
        prevByKey = new Map<string, ConversationRenderBlock>();
        for (let j = 0; j < prevBlocks.length; j += 1) {
          prevByKey.set(getRenderBlockIdentityKey(prevBlocks[j]), prevBlocks[j]);
        }
      }
      const mapped = prevByKey.get(getRenderBlockIdentityKey(nextBlock));
      if (mapped && areConversationRenderBlocksEqual(mapped, nextBlock)) {
        candidate = mapped;
      }
    }

    if (candidate) {
      reconciled[i] = candidate;
      reusedAny = true;
      if (allSameAsPrevOrder && candidate !== prevBlocks[i]) {
        allSameAsPrevOrder = false;
      }
    } else {
      reconciled[i] = nextBlock;
      allSameAsPrevOrder = false;
    }
  }

  if (allSameAsPrevOrder) {
    return prevBlocks as ConversationRenderBlock[];
  }
  return reusedAny ? reconciled : nextBlocks;
}

/**
 * Incrementally builds and stabilizes `ConversationRenderBlock[]` for a thread.
 * Historical completed user-assistant exchanges hit a per-`Turn` `WeakMap` cache
 * (skipping repeated reporter-regex scans during 60fps streaming), and unchanged
 * blocks (including `collab-process` / `parallel-compare` `block.turns` arrays)
 * retain referential identity across frames.
 */
export function buildStableConversationRenderBlocks(
  turns: readonly Turn[] | undefined,
  isGroupChat: boolean,
  prevBlocks: readonly ConversationRenderBlock[] = EMPTY_RENDER_BLOCKS,
): ConversationRenderBlock[] {
  if (!turns || turns.length === 0) {
    return EMPTY_RENDER_BLOCKS;
  }
  if (isGroupChat) {
    const next = buildConversationRenderBlocks(turns as Turn[], { isGroupChat: true });
    return reconcileConversationRenderBlocks(prevBlocks, next);
  }

  const built: ConversationRenderBlock[] = [];
  let i = 0;
  while (i < turns.length) {
    const turn = turns[i];
    if (turn.role === "user") {
      const prevRole = i > 0 ? turns[i - 1]?.role : undefined;
      i += 1;
      const assistantStart = i;
      while (i < turns.length && turns[i].role === "assistant") {
        i += 1;
      }
      const assistantCount = i - assistantStart;
      const cached = exchangeRenderBlocksCache.get(turn);
      if (
        cached &&
        cached.userContent === turn.content &&
        cached.prevRole === prevRole &&
        cached.assistantTurns.length === assistantCount
      ) {
        let sameAssistants = true;
        for (let k = 0; k < assistantCount; k += 1) {
          if (cached.assistantTurns[k] !== turns[assistantStart + k]) {
            sameAssistants = false;
            break;
          }
        }
        if (sameAssistants) {
          for (let k = 0; k < cached.blocks.length; k += 1) {
            built.push(cached.blocks[k]);
          }
          continue;
        }
      }

      const assistantTurns =
        assistantCount > 0 ? turns.slice(assistantStart, i) : [];
      const exchangeSlice = assistantCount > 0 ? [turn, ...assistantTurns] : [turn];
      const exchangeBlocks = buildConversationRenderBlocks(exchangeSlice, {
        isGroupChat: false,
      });
      if (prevRole !== undefined && exchangeBlocks[0]?.kind === "single") {
        exchangeBlocks[0] = { ...exchangeBlocks[0], prevRole };
      }
      exchangeRenderBlocksCache.set(turn, {
        userContent: turn.content,
        prevRole,
        assistantTurns,
        blocks: exchangeBlocks,
      });
      for (let k = 0; k < exchangeBlocks.length; k += 1) {
        built.push(exchangeBlocks[k]);
      }
      continue;
    }

    const leadingStart = i;
    while (i < turns.length && turns[i].role === "assistant") {
      i += 1;
    }
    const leadingBlocks = buildConversationRenderBlocks(turns.slice(leadingStart, i), {
      isGroupChat: false,
    });
    for (let k = 0; k < leadingBlocks.length; k += 1) {
      built.push(leadingBlocks[k]);
    }
  }

  return reconcileConversationRenderBlocks(prevBlocks, built);
}

/**
 * Pure per-Turn WeakMap cache for stripped reply excerpts.
 * Historical completed turns retain object identity across 60fps streaming updates,
 * so regex markdown stripping runs at most once per turn content snapshot and is GC'd
 * automatically when turns are replaced or threads are removed.
 */
const turnExcerptCache = new WeakMap<Turn, { content: string; excerpt: string | undefined }>();

export function computeReplyExcerpt(text: string): string | undefined {
  const compact = text
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/[#*_>`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) return undefined;
  return compact.length > 68 ? `${compact.slice(0, 68)}…` : compact;
}

export function getCachedTurnReplyExcerpt(turn: Turn): string | undefined {
  const cached = turnExcerptCache.get(turn);
  if (cached && cached.content === turn.content) {
    return cached.excerpt;
  }
  const excerpt = computeReplyExcerpt(turn.content);
  turnExcerptCache.set(turn, { content: turn.content, excerpt });
  return excerpt;
}

function shortGroupHandle(handle: string): string {
  return handle.includes("/") ? handle.split("/").slice(1).join("/") : handle;
}

/**
 * Compact structural signature for turns-with-subsequent-code-changes.
 * Invariant across streaming content/thinking/toolCall updates so `useMemo` keeps
 * returning the exact same `Set` reference on every 60fps streaming frame.
 */
export function buildCodeChangesSignature(turns: readonly Turn[] | undefined): string {
  if (!turns || turns.length === 0) return "";
  const encoded: Array<[string, 0 | 1, 0 | 1]> = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const cp = turn.checkpoint;
    const hasChange: 0 | 1 =
      !turn.parallelWorktree &&
      Boolean(cp?.origin) &&
      typeof cp?.origin?.scopePrefix === "string" &&
      Boolean(cp?.afterTree) &&
      (cp?.changedFiles ?? 0) > 0 &&
      !cp?.rolledBackAt
        ? 1
        : 0;
    encoded.push([turn.id, turn.role === "user" ? 1 : 0, hasChange]);
  }
  return JSON.stringify(encoded);
}

export function computeTurnsWithSubsequentCodeChangesFromSignature(signature: string): Set<string> {
  if (!signature) return EMPTY_STRING_SET;
  const rows = JSON.parse(signature) as Array<[string, 0 | 1, 0 | 1]>;
  const set = new Set<string>();
  let hasChangeAtOrAfter = false;
  let exchangeEnd = rows.length - 1;
  while (exchangeEnd >= 0) {
    let exchangeStart = exchangeEnd;
    while (exchangeStart > 0 && rows[exchangeStart][1] !== 1) {
      exchangeStart -= 1;
    }
    let exchangeHasChange = false;
    for (let i = exchangeStart; i <= exchangeEnd; i += 1) {
      if (rows[i][2] === 1) {
        exchangeHasChange = true;
        break;
      }
    }
    if (exchangeHasChange) {
      hasChangeAtOrAfter = true;
    }
    if (hasChangeAtOrAfter) {
      for (let i = exchangeStart; i <= exchangeEnd; i += 1) {
        set.add(rows[i][0]);
      }
    }
    exchangeEnd = exchangeStart - 1;
  }
  return set;
}

export function buildUserTurnOrderSignature(turns: readonly Turn[] | undefined): string {
  if (!turns || turns.length === 0) return "";
  const encoded: Array<[string, 0 | 1]> = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    encoded.push([turn.id, turn.role === "user" ? 1 : 0]);
  }
  return JSON.stringify(encoded);
}

export function computeTurnsWithSubsequentUserTurnFromSignature(signature: string): Set<string> {
  if (!signature) return EMPTY_STRING_SET;
  const rows = JSON.parse(signature) as Array<[string, 0 | 1]>;
  const set = new Set<string>();
  let seenLaterUser = false;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (seenLaterUser) {
      set.add(rows[i][0]);
    }
    if (rows[i][1] === 1) {
      seenLaterUser = true;
    }
  }
  return set;
}

export function buildRunningMembersSignature(turns: readonly Turn[] | undefined): string {
  if (!turns || turns.length === 0) return "";
  const keys: string[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (turn.role === "assistant" && turn.status === "running") {
      if (turn.memberId) keys.push(turn.memberId);
      if (turn.memberHandle) keys.push(turn.memberHandle);
    }
  }
  return keys.length > 0 ? JSON.stringify(keys) : "";
}

export function computeRunningMemberKeysFromSignature(signature: string): Set<string> {
  if (!signature) return EMPTY_STRING_SET;
  return new Set(JSON.parse(signature) as string[]);
}

/**
 * O(N) forward pass building a compact signature of group reply-to previews using
 * WeakMap-cached turn excerpts (eliminating O(N^2) backward scans and per-frame regex work).
 */
export function buildGroupReplyPreviewSignature(
  turns: readonly Turn[] | undefined,
  isGroupChat: boolean,
): string {
  if (!isGroupChat || !turns || turns.length === 0) return "";
  const lastTurnByHandleLower = new Map<string, Turn>();
  const entries: Array<[string, string, string | undefined]> = [];

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (turn.role !== "assistant") continue;
    if (turn.triggeredByHandle) {
      const matchedTurn = lastTurnByHandleLower.get(turn.triggeredByHandle.toLowerCase());
      entries.push([
        turn.id,
        shortGroupHandle(turn.triggeredByHandle),
        matchedTurn ? getCachedTurnReplyExcerpt(matchedTurn) : undefined,
      ]);
    }
    if (turn.memberHandle) {
      lastTurnByHandleLower.set(turn.memberHandle.toLowerCase(), turn);
    }
  }

  return entries.length > 0 ? JSON.stringify(entries) : "";
}

export function buildGroupReplyPreviewMapFromSignature(
  signature: string,
): Map<string, GroupReplyPreviewEntry> {
  if (!signature) return EMPTY_REPLY_PREVIEW_MAP;
  const rows = JSON.parse(signature) as Array<[string, string, string | undefined]>;
  const map = new Map<string, GroupReplyPreviewEntry>();
  for (const [turnId, handle, excerpt] of rows) {
    map.set(turnId, { handle, excerpt });
  }
  return map;
}

export interface GlobalShortcutModalState {
  showSettings: boolean;
  showPluginLibrary: boolean;
  groupModalOpen: boolean;
  worktreeDialogOpen: boolean;
}

export type GlobalShortcutAction =
  | "toggle-settings"
  | "toggle-plugins"
  | "toggle-sidebar"
  | "toggle-workbench"
  | "workbench-files"
  | "workbench-repo-search"
  | "workbench-canvas"
  | "workbench-changes"
  | "workbench-preview"
  | "workbench-terminal"
  | "new-thread"
  | null;

export interface ShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number; key?: string };
}

/**
 * Pure global macOS shortcut resolver guarding IME composition and open modal/dialog states.
 */
export function resolveGlobalShortcutAction(
  event: ShortcutKeyboardEventLike,
  modals: GlobalShortcutModalState,
): GlobalShortcutAction {
  if (isImeComposing(event)) return null;
  if (!event.metaKey || event.altKey || event.ctrlKey) return null;

  // Blocking modal dialogs suppress all background shortcuts
  if (modals.groupModalOpen || modals.worktreeDialogOpen) return null;

  const key = event.key.toLowerCase();
  if (event.key === "," && !event.shiftKey) return "toggle-settings";
  if (key === "x" && event.shiftKey) return "toggle-plugins";

  // Top-level modals suppress sidebar, workbench, and new-thread shortcuts
  if (modals.showSettings || modals.showPluginLibrary) return null;

  if (key === "b" && !event.shiftKey) return "toggle-sidebar";
  if (event.key === "\\" && !event.shiftKey) return "toggle-workbench";
  if (key === "e" && event.shiftKey) return "workbench-files";
  if (key === "f" && event.shiftKey) return "workbench-repo-search";
  if (key === "m" && event.shiftKey) return "workbench-canvas";
  if (key === "g" && event.shiftKey) return "workbench-changes";
  if (key === "p" && event.shiftKey) return "workbench-preview";
  if (key === "t" && event.shiftKey) return "workbench-terminal";
  if (key === "n" && !event.shiftKey) return "new-thread";
  return null;
}
