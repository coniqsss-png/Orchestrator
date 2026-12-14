import type { Turn } from "../../shared/types";
import { isImeComposing } from "./keyboard";

export interface GroupReplyPreviewEntry {
  handle: string;
  excerpt?: string;
}

const EMPTY_STRING_SET = new Set<string>();
const EMPTY_REPLY_PREVIEW_MAP = new Map<string, GroupReplyPreviewEntry>();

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
