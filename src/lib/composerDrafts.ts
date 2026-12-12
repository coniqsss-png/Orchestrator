import type { SetStateAction } from "react";
import type { ImageAttachment } from "../../shared/types";

export interface ComposerDraft {
  readonly text: string;
  readonly attachments: readonly ImageAttachment[];
}

const EMPTY_ATTACHMENTS: readonly ImageAttachment[] = Object.freeze([]);
const EMPTY_DRAFT: ComposerDraft = Object.freeze({
  text: "",
  attachments: EMPTY_ATTACHMENTS,
});

function attachmentsShallowEqual(
  a: readonly ImageAttachment[],
  b: readonly ImageAttachment[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * In-memory, per-thread Composer draft store (text + image attachments) owned by App.
 * Survives Composer unmounts/remounts across empty <-> non-empty and empty <-> empty
 * thread switches, and supports explicit pruning when threads or workspaces are removed.
 */
export class ComposerDraftStore {
  private readonly drafts = new Map<string, ComposerDraft>();
  private readonly listeners = new Map<string, Set<() => void>>();

  get size(): number {
    return this.drafts.size;
  }

  has(threadId: string): boolean {
    return this.drafts.has(threadId);
  }

  get(threadId: string): ComposerDraft {
    return this.drafts.get(threadId) ?? EMPTY_DRAFT;
  }

  subscribe(threadId: string, listener: () => void): () => void {
    const listeners = this.listeners.get(threadId) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(threadId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(threadId);
      }
    };
  }

  private notify(threadId: string): void {
    this.listeners.get(threadId)?.forEach((listener) => listener());
  }

  set(threadId: string, draft: { text: string; attachments: readonly ImageAttachment[] }): void {
    const existing = this.drafts.get(threadId);
    if (draft.text.length === 0 && draft.attachments.length === 0) {
      if (!existing) return;
      this.drafts.delete(threadId);
      this.notify(threadId);
      return;
    }

    const normalizedAttachments =
      draft.attachments.length === 0 ? EMPTY_ATTACHMENTS : draft.attachments;

    if (
      existing &&
      existing.text === draft.text &&
      attachmentsShallowEqual(existing.attachments, normalizedAttachments)
    ) {
      return;
    }

    const storedAttachments =
      normalizedAttachments.length === 0
        ? EMPTY_ATTACHMENTS
        : existing && normalizedAttachments === existing.attachments
          ? existing.attachments
          : Object.freeze([...normalizedAttachments]);

    this.drafts.set(
      threadId,
      Object.freeze({
        text: draft.text,
        attachments: storedAttachments,
      }),
    );
    this.notify(threadId);
  }

  setText(threadId: string, action: SetStateAction<string>): void {
    const current = this.get(threadId);
    const nextText = typeof action === "function" ? action(current.text) : action;
    if (nextText === current.text) return;
    this.set(threadId, { text: nextText, attachments: current.attachments });
  }

  setAttachments(threadId: string, action: SetStateAction<ImageAttachment[]>): void {
    const current = this.get(threadId);
    const prevList = current.attachments as ImageAttachment[];
    const nextAttachments = typeof action === "function" ? action(prevList) : action;
    if (nextAttachments === prevList) return;
    this.set(threadId, { text: current.text, attachments: nextAttachments });
  }

  appendAttachments(threadId: string, items: readonly ImageAttachment[]): void {
    if (items.length === 0) return;
    this.setAttachments(threadId, (prev) => [...prev, ...items]);
  }

  delete(threadId: string): boolean {
    if (!this.drafts.delete(threadId)) return false;
    this.notify(threadId);
    return true;
  }

  clear(threadId: string): boolean {
    return this.delete(threadId);
  }

  /**
   * Clears a thread's draft after an async send/compact completes only if the stored
   * draft still matches what was submitted, preventing clobbering of follow-up input
   * typed while the request was in flight.
   */
  clearIfMatching(
    threadId: string,
    expectedText: string,
    expectedAttachments: readonly ImageAttachment[],
  ): boolean {
    const current = this.drafts.get(threadId);
    if (!current) return false;
    if (current.text !== expectedText) return false;
    if (current.attachments.length !== expectedAttachments.length) return false;
    for (let i = 0; i < current.attachments.length; i += 1) {
      if (current.attachments[i].id !== expectedAttachments[i].id) {
        return false;
      }
    }
    this.drafts.delete(threadId);
    this.notify(threadId);
    return true;
  }

  /**
   * Prunes drafts for any thread ID not present in `validThreadIds` (e.g. after
   * removing a workspace and all of its threads).
   */
  retainOnly(validThreadIds: Iterable<string>): number {
    const valid = validThreadIds instanceof Set ? validThreadIds : new Set(validThreadIds);
    let removed = 0;
    for (const threadId of Array.from(this.drafts.keys())) {
      if (!valid.has(threadId)) {
        this.drafts.delete(threadId);
        this.notify(threadId);
        removed += 1;
      }
    }
    return removed;
  }
}
