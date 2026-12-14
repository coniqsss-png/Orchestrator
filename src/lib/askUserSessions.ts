import type { AskUserAnswerEntry, AskUserAnswerMap } from "../../shared/askUserBlock";
import type { Turn } from "../../shared/types";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface AskUserSessionState {
  readonly answers: Readonly<AskUserAnswerMap>;
  readonly submitted: boolean;
  /**
   * Tracks whether the user explicitly expanded a historical answered card
   * (or clicked "修改并重答") so switching threads or collapsing/re-expanding
   * CollaborationProcessDrawer keeps their editing state intact.
   */
  readonly expanded: boolean;
}

export const EMPTY_ASK_USER_ANSWERS: Readonly<AskUserAnswerMap> = Object.freeze({});

export const EMPTY_ASK_USER_SESSION_STATE: AskUserSessionState = Object.freeze({
  answers: EMPTY_ASK_USER_ANSWERS,
  submitted: false,
  expanded: false,
});

/**
 * Builds the canonical session key `${threadId}:${turnId}:${blockId}` for an
 * `AskUserCard` instance.
 */
export function buildAskUserSessionKey(
  threadId: string,
  turnId: string,
  blockId: string,
): string {
  return `${threadId}:${turnId}:${blockId}`;
}

export function extractThreadIdFromAskUserKey(sessionKey: string): string {
  const firstSep = sessionKey.indexOf(":");
  return firstSep > 0 ? sessionKey.slice(0, firstSep) : sessionKey;
}

export function extractTurnIdFromAskUserKey(sessionKey: string): string | null {
  const firstSep = sessionKey.indexOf(":");
  if (firstSep <= 0) return null;
  const secondSep = sessionKey.indexOf(":", firstSep + 1);
  if (secondSep <= firstSep + 1) return null;
  return sessionKey.slice(firstSep + 1, secondSep);
}

/**
 * Computes the set of turn IDs that are followed by at least one subsequent
 * `user` turn in the conversation timeline. Used to render historical
 * `AskUserCard` prompts compactly ("已回复 · 展开修改") instead of active
 * unanswered cards after an app restart or thread reload.
 */
export function computeTurnsWithSubsequentUserTurn(
  turns: ReadonlyArray<Pick<Turn, "id" | "role">>,
): Set<string> {
  const result = new Set<string>();
  let seenUserAfter = false;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (seenUserAfter) {
      result.add(turn.id);
    }
    if (turn.role === "user") {
      seenUserAfter = true;
    }
  }
  return result;
}

function normalizeAnswersForStorage(
  answers: Readonly<AskUserAnswerMap> | null | undefined,
): Readonly<AskUserAnswerMap> {
  if (!answers || typeof answers !== "object") {
    return EMPTY_ASK_USER_ANSWERS;
  }

  const normalized: AskUserAnswerMap = {};
  let hasNonEmpty = false;

  for (const key of Object.keys(answers)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const entry = answers[key];
    if (!entry || typeof entry !== "object") continue;

    const selectedOptionIds = Array.isArray(entry.selectedOptionIds)
      ? entry.selectedOptionIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0 && !FORBIDDEN_KEYS.has(id),
        )
      : [];
    const customText = typeof entry.customText === "string" ? entry.customText : "";

    if (selectedOptionIds.length === 0 && customText.length === 0) {
      continue;
    }

    hasNonEmpty = true;
    normalized[key] = Object.freeze({
      selectedOptionIds: Object.freeze([...selectedOptionIds]) as string[],
      customText,
    }) as AskUserAnswerEntry;
  }

  return hasNonEmpty ? Object.freeze(normalized) : EMPTY_ASK_USER_ANSWERS;
}

function areNormalizedAnswersEqual(
  a: Readonly<AskUserAnswerMap>,
  b: Readonly<AskUserAnswerMap>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i];
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    const aEntry = a[key];
    const bEntry = b[key];
    if (!aEntry || !bEntry) return false;
    if ((aEntry.customText ?? "") !== (bEntry.customText ?? "")) return false;
    const aSel = aEntry.selectedOptionIds;
    const bSel = bEntry.selectedOptionIds;
    if (aSel.length !== bSel.length) return false;
    for (let j = 0; j < aSel.length; j += 1) {
      if (aSel[j] !== bSel[j]) return false;
    }
  }
  return true;
}

/**
 * In-memory, `useSyncExternalStore`-compatible session store for `AskUserCard`
 * draft answers, submitted summaries, and historical expand/collapse state.
 * Keyed by `${threadId}:${turnId}:${blockId}` so state survives thread switches,
 * `CollaborationProcessDrawer` collapse/expand, and component remounts, while
 * supporting deterministic pruning on thread delete, retry/edit, and workspace removal.
 */
export const MAX_ASK_USER_SESSIONS = 200;

export class AskUserSessions {
  private readonly sessions = new Map<string, AskUserSessionState>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly maxEntries: number;

  constructor(maxEntries = MAX_ASK_USER_SESSIONS) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.sessions.size;
  }

  has(key: string): boolean {
    return Boolean(key) && this.sessions.has(key);
  }

  get(key: string): AskUserSessionState {
    if (!key) return EMPTY_ASK_USER_SESSION_STATE;
    return this.sessions.get(key) ?? EMPTY_ASK_USER_SESSION_STATE;
  }

  subscribe(key: string, listener: () => void): () => void {
    if (!key) return () => {};
    const listeners = this.listeners.get(key) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(key);
        this.evictOverflowIfNeeded(null);
      }
    };
  }

  private notify(key: string): void {
    this.listeners.get(key)?.forEach((listener) => listener());
  }

  /**
   * Evicts oldest unsubscribed entries in LRU order when cache size exceeds `maxEntries`.
   * Actively subscribed keys (mounted cards) and the just-written key are never evicted.
   */
  private evictOverflowIfNeeded(protectedKey: string | null): void {
    if (this.sessions.size <= this.maxEntries) return;
    for (const candidateKey of this.sessions.keys()) {
      if (this.sessions.size <= this.maxEntries) break;
      if (candidateKey === protectedKey) continue;
      if (this.listeners.has(candidateKey)) continue;
      this.sessions.delete(candidateKey);
    }
  }

  set(
    key: string,
    next: {
      answers: Readonly<AskUserAnswerMap>;
      submitted: boolean;
      expanded?: boolean;
    },
  ): void {
    if (!key) return;
    const existing = this.sessions.get(key);
    const normalizedAnswers = normalizeAnswersForStorage(next.answers);
    const submitted = Boolean(next.submitted);
    const expanded = Boolean(next.expanded);

    if (!submitted && !expanded && normalizedAnswers === EMPTY_ASK_USER_ANSWERS) {
      if (!existing) return;
      this.sessions.delete(key);
      this.notify(key);
      return;
    }

    if (
      existing &&
      existing.submitted === submitted &&
      existing.expanded === expanded &&
      areNormalizedAnswersEqual(existing.answers, normalizedAnswers)
    ) {
      // Refresh LRU recency without notifying listeners when value is unchanged
      this.sessions.delete(key);
      this.sessions.set(key, existing);
      return;
    }

    const storedAnswers =
      existing && areNormalizedAnswersEqual(existing.answers, normalizedAnswers)
        ? existing.answers
        : normalizedAnswers;

    // Delete before set to refresh Map LRU recency order
    this.sessions.delete(key);
    this.sessions.set(
      key,
      Object.freeze({
        answers: storedAnswers,
        submitted,
        expanded,
      }),
    );
    this.evictOverflowIfNeeded(key);
    this.notify(key);
  }

  setAnswers(
    key: string,
    action: AskUserAnswerMap | ((prev: Readonly<AskUserAnswerMap>) => AskUserAnswerMap),
  ): void {
    if (!key) return;
    const current = this.get(key);
    const nextAnswers = typeof action === "function" ? action(current.answers) : action;
    this.set(key, {
      answers: nextAnswers,
      submitted: current.submitted,
      expanded: current.expanded,
    });
  }

  markSubmitted(key: string, answers?: Readonly<AskUserAnswerMap>): void {
    if (!key) return;
    const current = this.get(key);
    this.set(key, {
      answers: answers ?? current.answers,
      submitted: true,
      expanded: false,
    });
  }

  reopenForEdit(key: string): void {
    if (!key) return;
    const current = this.get(key);
    this.set(key, {
      answers: current.answers,
      submitted: false,
      expanded: true,
    });
  }

  setExpanded(key: string, expanded: boolean): void {
    if (!key) return;
    const current = this.get(key);
    this.set(key, {
      answers: current.answers,
      submitted: current.submitted,
      expanded,
    });
  }

  delete(key: string): boolean {
    if (!key || !this.sessions.delete(key)) return false;
    this.notify(key);
    return true;
  }

  /**
   * Removes all stored `AskUserCard` sessions belonging to `threadId`.
   */
  deleteThread(threadId: string): number {
    if (!threadId) return 0;
    let removed = 0;
    for (const key of Array.from(this.sessions.keys())) {
      if (extractThreadIdFromAskUserKey(key) === threadId) {
        this.sessions.delete(key);
        this.notify(key);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Prunes sessions for any thread ID not present in `validThreadIds`
   * (e.g. after removing a workspace and all of its threads).
   */
  retainOnlyThreads(validThreadIds: Iterable<string>): number {
    const valid = validThreadIds instanceof Set ? validThreadIds : new Set(validThreadIds);
    let removed = 0;
    for (const key of Array.from(this.sessions.keys())) {
      if (!valid.has(extractThreadIdFromAskUserKey(key))) {
        this.sessions.delete(key);
        this.notify(key);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Prunes sessions within `threadId` whose turn ID no longer exists
   * (e.g. after retryTurn or editAndResendTurn truncates subsequent turns).
   */
  retainOnlyThreadTurns(threadId: string, validTurnIds: Iterable<string>): number {
    if (!threadId) return 0;
    const valid = validTurnIds instanceof Set ? validTurnIds : new Set(validTurnIds);
    let removed = 0;
    for (const key of Array.from(this.sessions.keys())) {
      if (extractThreadIdFromAskUserKey(key) !== threadId) continue;
      const turnId = extractTurnIdFromAskUserKey(key);
      if (turnId && !valid.has(turnId)) {
        this.sessions.delete(key);
        this.notify(key);
        removed += 1;
      }
    }
    return removed;
  }
}
