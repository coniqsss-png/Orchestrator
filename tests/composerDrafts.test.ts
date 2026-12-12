import { describe, expect, it, vi } from "vitest";
import type { ImageAttachment } from "../shared/types";
import { ComposerDraftStore } from "../src/lib/composerDrafts";

function makeAttachment(id: string, name = `${id}.png`): ImageAttachment {
  return {
    id,
    name,
    path: `/tmp/attachments/${name}`,
    mimeType: "image/png",
    previewDataUrl: `data:image/png;base64,${id}`,
  };
}

describe("ComposerDraftStore", () => {
  it("returns a stable empty draft singleton for threads without stored drafts", () => {
    const store = new ComposerDraftStore();
    const first = store.get("thread-a");
    const second = store.get("thread-b");
    expect(first).toBe(second);
    expect(first).toEqual({ text: "", attachments: [] });
    expect(store.size).toBe(0);
    expect(store.has("thread-a")).toBe(false);
  });

  it("preserves text and image attachments across Composer unmounts (empty <-> non-empty and empty <-> empty switches)", () => {
    const store = new ComposerDraftStore();
    const img1 = makeAttachment("img-1", "mockup.png");
    const img2 = makeAttachment("img-2", "error.png");

    // Non-empty thread A mounts Composer, user types text & attaches image
    const unmountA = store.subscribe("thread-non-empty", () => {});
    store.setText("thread-non-empty", "Refactor auth middleware");
    store.appendAttachments("thread-non-empty", [img1]);
    // Switch to empty thread B -> Composer unmounts
    unmountA();

    // Empty thread B mounts centered Composer, user types text
    const unmountB = store.subscribe("thread-empty-1", () => {});
    store.setText("thread-empty-1", "Draft on empty thread 1");
    // Switch to another empty thread C -> key="empty-${id}" unmounts Composer
    unmountB();

    // Empty thread C mounts centered Composer, user attaches image with empty text
    const unmountC = store.subscribe("thread-empty-2", () => {});
    store.appendAttachments("thread-empty-2", [img2]);
    unmountC();

    // Re-mounting each thread restores its exact draft text & attachments
    expect(store.get("thread-non-empty")).toEqual({
      text: "Refactor auth middleware",
      attachments: [img1],
    });
    expect(store.get("thread-empty-1")).toEqual({
      text: "Draft on empty thread 1",
      attachments: [],
    });
    expect(store.get("thread-empty-2")).toEqual({
      text: "",
      attachments: [img2],
    });
    expect(store.size).toBe(3);
  });

  it("handles empty-string draft edge cases without resurrecting cleared text", () => {
    const store = new ComposerDraftStore();
    const img = makeAttachment("img-only");

    // Typing then backspacing to empty string deletes the entry cleanly
    store.setText("t1", "temporary text");
    expect(store.has("t1")).toBe(true);
    store.setText("t1", "");
    expect(store.has("t1")).toBe(false);
    expect(store.get("t1")).toEqual({ text: "", attachments: [] });

    // Empty text with an attachment stays stored until the last attachment is removed
    store.appendAttachments("t1", [img]);
    expect(store.has("t1")).toBe(true);
    expect(store.get("t1")).toEqual({ text: "", attachments: [img] });
    store.setAttachments("t1", (prev) => prev.filter((item) => item.id !== img.id));
    expect(store.has("t1")).toBe(false);
    expect(store.get("t1")).toEqual({ text: "", attachments: [] });

    // Whitespace-only input is kept as typed rather than silently dropped
    store.setText("t2", "   ");
    expect(store.has("t2")).toBe(true);
    expect(store.get("t2").text).toBe("   ");
  });

  it("preserves attachment array identity on text edits, shields against external mutation, and skips no-op notifications", () => {
    const store = new ComposerDraftStore();
    const listener = vi.fn();
    const unsub = store.subscribe("t1", listener);

    const externalList = [makeAttachment("a1")];
    store.setAttachments("t1", externalList);
    expect(listener).toHaveBeenCalledTimes(1);

    // Mutating the caller's array must not mutate the stored snapshot
    externalList.push(makeAttachment("mutated"));
    expect(store.get("t1").attachments).toHaveLength(1);

    const attachmentsBeforeTyping = store.get("t1").attachments;
    store.setText("t1", "hello");
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get("t1").attachments).toBe(attachmentsBeforeTyping);

    // Identical updates do not notify listeners
    store.setText("t1", "hello");
    store.setText("t1", (prev) => prev);
    store.set("t1", { text: "hello", attachments: [...attachmentsBeforeTyping] });
    store.appendAttachments("t1", []);
    expect(listener).toHaveBeenCalledTimes(2);

    // Clearing an already-empty thread is a no-op
    store.setText("empty", "");
    store.setAttachments("empty", []);
    expect(store.has("empty")).toBe(false);
    unsub();
  });

  it("appends async picked/pasted images to the original thread even after switching away", () => {
    const store = new ComposerDraftStore();
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const img = makeAttachment("async-img");

    store.setText("thread-a", "Check this screenshot");
    const unsubA = store.subscribe("thread-a", listenerA);
    unsubA(); // User switched to thread B while image picker/save was awaiting

    const unsubB = store.subscribe("thread-b", listenerB);
    store.appendAttachments("thread-a", [img]);

    expect(store.get("thread-a")).toEqual({
      text: "Check this screenshot",
      attachments: [img],
    });
    expect(store.get("thread-b")).toEqual({ text: "", attachments: [] });
    expect(listenerB).not.toHaveBeenCalled();
    unsubB();
  });

  it("clears drafts cleanly on send across remounts while preserving follow-up edits typed in flight", () => {
    const store = new ComposerDraftStore();
    const img = makeAttachment("sent-img");

    // Empty thread -> user submits -> turn-started remounts Composer -> onSend resolves
    store.setText("thread-1", "  initial prompt  ");
    store.appendAttachments("thread-1", [img]);
    const submittedText = store.get("thread-1").text;
    const submittedAttachments = [...store.get("thread-1").attachments];

    const remountedListener = vi.fn();
    const unsub = store.subscribe("thread-1", remountedListener);

    expect(store.clearIfMatching("thread-1", submittedText, submittedAttachments)).toBe(true);
    expect(store.has("thread-1")).toBe(false);
    expect(store.get("thread-1")).toEqual({ text: "", attachments: [] });
    expect(remountedListener).toHaveBeenCalledTimes(1);

    // Group-chat follow-up: user starts typing a new message before previous send resolves
    store.setText("thread-group", "first message");
    store.setText("thread-group", "second follow-up");
    expect(store.clearIfMatching("thread-group", "first message", [])).toBe(false);
    expect(store.get("thread-group").text).toBe("second follow-up");

    // Attachment mismatch while text matches also preserves the modified draft
    const extraImg = makeAttachment("extra-img");
    store.set("thread-img", { text: "look", attachments: [img, extraImg] });
    expect(store.clearIfMatching("thread-img", "look", [img])).toBe(false);
    expect(store.get("thread-img").attachments).toHaveLength(2);

    // Explicit clear removes unconditionally
    expect(store.clear("thread-img")).toBe(true);
    expect(store.clear("thread-img")).toBe(false);
    expect(store.has("thread-img")).toBe(false);
    unsub();
  });

  it("prunes drafts on thread deletion and workspace removal while preserving surviving threads", () => {
    const store = new ComposerDraftStore();
    const deletedListener = vi.fn();
    const survivingListener = vi.fn();

    store.setText("ws1-t1", "ws1 draft 1");
    store.set("ws1-t2", { text: "ws1 draft 2", attachments: [makeAttachment("ws1-img")] });
    store.setText("ws2-t1", "ws2 draft 1");

    const unsubDeleted = store.subscribe("ws1-t1", deletedListener);
    const unsubSurviving = store.subscribe("ws2-t1", survivingListener);

    // Single thread delete
    expect(store.delete("ws1-t1")).toBe(true);
    expect(store.delete("ws1-t1")).toBe(false);
    expect(store.has("ws1-t1")).toBe(false);
    expect(deletedListener).toHaveBeenCalledTimes(1);
    expect(store.has("ws1-t2")).toBe(true);
    expect(store.has("ws2-t1")).toBe(true);

    // Workspace removal retains only threads remaining in state
    const removedCount = store.retainOnly(["ws2-t1", "ws2-t2"]);
    expect(removedCount).toBe(1);
    expect(store.has("ws1-t2")).toBe(false);
    expect(store.get("ws2-t1")).toEqual({ text: "ws2 draft 1", attachments: [] });
    expect(survivingListener).not.toHaveBeenCalled();
    expect(store.size).toBe(1);

    unsubDeleted();
    unsubSurviving();
  });
});
