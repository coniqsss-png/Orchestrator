export interface KeyboardEventLike {
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
    key?: string;
  };
}

/**
 * Reliable cross-platform (macOS Electron / Chromium) IME composition check.
 * Handles React SyntheticKeyboardEvents and native DOM KeyboardEvents, catching
 * `isComposing`, legacy WebKit/Chromium `keyCode === 229` on Enter confirmation,
 * and standard `key === "Process"`.
 */
export function isImeComposing(event: KeyboardEventLike): boolean {
  return Boolean(
    event.isComposing ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.keyCode === 229 ||
      event.key === "Process" ||
      event.nativeEvent?.key === "Process",
  );
}

export interface ComposerPopoverKeyState {
  slashOpen: boolean;
  slashCount: number;
  fileOpen: boolean;
  fileCount: number;
  mentionOpen: boolean;
  mentionCount: number;
}

export type EmptyPopoverKeyAction =
  | { type: "dismiss"; popover: "slash" | "file" | "mention" }
  | { type: "suppress" }
  | null;

/**
 * Resolves Escape / Enter / Tab when a Composer autocomplete popover is visibly open
 * with zero matching candidates so Escape dismisses it cleanly and Enter never
 * prematurely submits an unfinished prompt.
 */
export function resolveEmptyPopoverKeyAction(
  state: ComposerPopoverKeyState,
  event: { key: string; shiftKey?: boolean },
): EmptyPopoverKeyAction {
  const emptyPopover: "slash" | "file" | "mention" | null =
    state.slashOpen && state.slashCount === 0
      ? "slash"
      : state.fileOpen && state.fileCount === 0
        ? "file"
        : state.mentionOpen && state.mentionCount === 0
          ? "mention"
          : null;

  if (!emptyPopover) return null;

  if (event.key === "Escape") {
    return { type: "dismiss", popover: emptyPopover };
  }
  if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
    return { type: "suppress" };
  }
  return null;
}

const NO_LEADING_SPACE_AFTER_RE = /[\s，。！？、；：]$/;

export interface TextInsertionResult {
  text: string;
  cursor: number;
}

/**
 * Purely inserts `token` into `text` at `[selectionStart, selectionEnd]` (clamped to
 * string bounds and defaulting to the end of `text` when omitted), adding a leading space
 * after non-separator characters and a trailing space after `token`.
 */
export function insertTokenAtCursor(
  text: string,
  token: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): TextInsertionResult {
  const start =
    selectionStart === undefined || selectionStart === null
      ? text.length
      : Math.max(0, Math.min(selectionStart, text.length));
  const end =
    selectionEnd === undefined || selectionEnd === null
      ? start
      : Math.max(start, Math.min(selectionEnd, text.length));

  const prefix = text.slice(0, start);
  const suffix = text.slice(end);
  const spacer = prefix.length > 0 && !NO_LEADING_SPACE_AFTER_RE.test(prefix) ? " " : "";
  const insertion = `${spacer}${token} `;
  return {
    text: `${prefix}${insertion}${suffix}`,
    cursor: prefix.length + insertion.length,
  };
}
