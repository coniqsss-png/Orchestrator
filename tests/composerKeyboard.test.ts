import { describe, expect, it } from "vitest";
import type { MentionableModel } from "../shared/catalog";
import {
  MAX_IMAGE_BATCH_COUNT,
  buildSlashTriggerDraft,
  canSubmitGroupInterjection,
  compileMentionMatchers,
  composeSlashCommandDraft,
  detectDraftMentions,
  detectDraftMentionsFromMatchers,
  sliceImageUploadBatch,
} from "../src/lib/composerMentions";
import {
  insertTokenAtCursor,
  isImeComposing,
  resolveEmptyPopoverKeyAction,
} from "../src/lib/keyboard";

describe("keyboard helpers", () => {
  describe("isImeComposing", () => {
    it("detects native and synthetic isComposing flags", () => {
      expect(isImeComposing({ key: "Enter", isComposing: true })).toBe(true);
      expect(isImeComposing({ key: "Enter", nativeEvent: { isComposing: true } })).toBe(true);
    });

    it("detects macOS Electron CJK IME Enter confirmation via keyCode 229 and Process key", () => {
      expect(
        isImeComposing({ key: "Enter", isComposing: false, keyCode: 229 }),
      ).toBe(true);
      expect(
        isImeComposing({
          key: "Enter",
          nativeEvent: { isComposing: false, keyCode: 229 },
        }),
      ).toBe(true);
      expect(isImeComposing({ key: "Process", isComposing: false })).toBe(true);
      expect(isImeComposing({ key: "Enter", nativeEvent: { key: "Process" } })).toBe(true);
    });

    it("returns false for normal non-IME keystrokes", () => {
      expect(isImeComposing({ key: "Enter", keyCode: 13, isComposing: false })).toBe(false);
      expect(
        isImeComposing({
          key: "Escape",
          nativeEvent: { isComposing: false, keyCode: 27 },
        }),
      ).toBe(false);
    });
  });

  describe("resolveEmptyPopoverKeyAction", () => {
    it("dismisses an open empty #file popover on Escape and suppresses Enter/Tab submission", () => {
      const emptyFileState = {
        slashOpen: false,
        slashCount: 0,
        fileOpen: true,
        fileCount: 0,
        mentionOpen: false,
        mentionCount: 0,
      };

      expect(resolveEmptyPopoverKeyAction(emptyFileState, { key: "Escape" })).toEqual({
        type: "dismiss",
        popover: "file",
      });
      expect(resolveEmptyPopoverKeyAction(emptyFileState, { key: "Enter", shiftKey: false })).toEqual({
        type: "suppress",
      });
      expect(resolveEmptyPopoverKeyAction(emptyFileState, { key: "Tab" })).toEqual({
        type: "suppress",
      });
      // Shift+Enter still allows inserting a newline
      expect(resolveEmptyPopoverKeyAction(emptyFileState, { key: "Enter", shiftKey: true })).toBeNull();
      // Typing characters still flows normally
      expect(resolveEmptyPopoverKeyAction(emptyFileState, { key: "a" })).toBeNull();
    });

    it("returns null when popover has candidates or when no popover is visibly open", () => {
      const populatedFileState = {
        slashOpen: false,
        slashCount: 0,
        fileOpen: true,
        fileCount: 4,
        mentionOpen: false,
        mentionCount: 0,
      };
      expect(resolveEmptyPopoverKeyAction(populatedFileState, { key: "Enter" })).toBeNull();
      expect(resolveEmptyPopoverKeyAction(populatedFileState, { key: "Escape" })).toBeNull();

      // Hidden slash/mention with 0 candidates must NOT block sending normal prompts like /usr/bin or @override
      const hiddenPopovers = {
        slashOpen: false,
        slashCount: 0,
        fileOpen: false,
        fileCount: 0,
        mentionOpen: false,
        mentionCount: 0,
      };
      expect(resolveEmptyPopoverKeyAction(hiddenPopovers, { key: "Enter" })).toBeNull();
    });

    it("also guards open empty slash or mention popovers symmetrically", () => {
      expect(
        resolveEmptyPopoverKeyAction(
          {
            slashOpen: true,
            slashCount: 0,
            fileOpen: false,
            fileCount: 0,
            mentionOpen: false,
            mentionCount: 0,
          },
          { key: "Escape" },
        ),
      ).toEqual({ type: "dismiss", popover: "slash" });

      expect(
        resolveEmptyPopoverKeyAction(
          {
            slashOpen: false,
            slashCount: 0,
            fileOpen: false,
            fileCount: 0,
            mentionOpen: true,
            mentionCount: 0,
          },
          { key: "Enter" },
        ),
      ).toEqual({ type: "suppress" });
    });
  });

  describe("insertTokenAtCursor", () => {
    it("inserts at empty text and appends with leading spacer after non-separator text", () => {
      expect(insertTokenAtCursor("", "#src/App.tsx")).toEqual({
        text: "#src/App.tsx ",
        cursor: 13,
      });
      expect(insertTokenAtCursor("check", "#src/App.tsx", 5)).toEqual({
        text: "check #src/App.tsx ",
        cursor: 19,
      });
      expect(insertTokenAtCursor("check ", "#src/App.tsx", 6)).toEqual({
        text: "check #src/App.tsx ",
        cursor: 19,
      });
    });

    it("omits extra leading space after Chinese punctuation and handles mid-string & selection replacement", () => {
      expect(insertTokenAtCursor("请检查：", "@Codex", 4)).toEqual({
        text: "请检查：@Codex ",
        cursor: 11,
      });
      expect(insertTokenAtCursor("foo bar", "@Codex", 3, 3)).toEqual({
        text: "foo @Codex  bar",
        cursor: 11,
      });
      // Replacing a selected word
      expect(insertTokenAtCursor("ask oldModel please", "@Codex", 4, 12)).toEqual({
        text: "ask @Codex  please",
        cursor: 11,
      });
    });

    it("clamps out-of-bounds or null selection offsets cleanly and stays pure across repeated calls", () => {
      expect(insertTokenAtCursor("abc", "@Codex", -10, -5)).toEqual({
        text: "@Codex abc",
        cursor: 7,
      });
      expect(insertTokenAtCursor("abc", "@Codex", 999, 1000)).toEqual({
        text: "abc @Codex ",
        cursor: 11,
      });
      const first = insertTokenAtCursor("abc", "#a.ts", null, undefined);
      const second = insertTokenAtCursor("abc", "#a.ts", null, undefined);
      expect(first).toEqual(second);
      expect(first).toEqual({ text: "abc #a.ts ", cursor: 10 });
    });
  });

  describe("pre-compiled mention matchers & image batch cap (F22)", () => {
    const sampleCatalog: MentionableModel[] = [
      {
        participantKey: "claude-code::claude-opus-4-6",
        agentId: "claude-code",
        model: "claude-opus-4-6",
        handle: "opus",
        modelName: "Claude Opus",
        aliases: ["claude-opus", "claude"],
        supportedEfforts: ["low", "medium", "high", "max"],
        reasoningEffort: "medium",
        ready: true,
      },
      {
        participantKey: "codex::gpt-5.4",
        agentId: "codex",
        model: "gpt-5.4",
        handle: "codex",
        modelName: "GPT-5.4",
        aliases: ["gpt"],
        supportedEfforts: ["low", "medium", "high"],
        reasoningEffort: "medium",
        ready: true,
      },
    ];

    it("reuses pre-compiled regex matchers across repeated scans without lastIndex drift", () => {
      const matchers = compileMentionMatchers(sampleCatalog);
      expect(matchers.length).toBeGreaterThanOrEqual(4);

      const first = detectDraftMentionsFromMatchers(
        "请 @opus:high 先设计方案，再请 @codex 复核，最后让 @opus 补充总结",
        matchers,
        { "codex::gpt-5.4": "low" },
      );
      const second = detectDraftMentionsFromMatchers(
        "请 @opus:high 先设计方案，再请 @codex 复核，最后让 @opus 补充总结",
        matchers,
        { "codex::gpt-5.4": "low" },
      );

      expect(first.map((m) => [m.participantKey, m.reasoningEffort, Boolean(m.explicitEffort)])).toEqual([
        ["claude-code::claude-opus-4-6", "high", true],
        ["codex::gpt-5.4", "low", false],
      ]);
      expect(second).toEqual(first);

      // Works identically via convenience wrapper and handles non-mention drafts fast
      expect(detectDraftMentions("no mentions here", sampleCatalog)).toEqual([]);
      expect(
        detectDraftMentions("@gpt#max review please", sampleCatalog).map((m) => [
          m.participantKey,
          m.reasoningEffort,
          Boolean(m.explicitEffort),
        ]),
      ).toEqual([["codex::gpt-5.4", "high", true]]);
    });

    it("caps image upload batches at 12 and emits clear Chinese overflow feedback", () => {
      const withinLimit = Array.from({ length: MAX_IMAGE_BATCH_COUNT }, (_, i) => `img-${i}`);
      expect(sliceImageUploadBatch(withinLimit)).toEqual({
        accepted: withinLimit,
        skippedCount: 0,
        warning: null,
      });

      const overflow = Array.from({ length: 15 }, (_, i) => `img-${i}`);
      const sliced = sliceImageUploadBatch(overflow);
      expect(sliced.accepted).toHaveLength(12);
      expect(sliced.accepted[0]).toBe("img-0");
      expect(sliced.accepted[11]).toBe("img-11");
      expect(sliced.skippedCount).toBe(3);
      expect(sliced.warning).toBe("单次最多添加 12 张图片，已跳过其余 3 张。");
    });
  });

  describe("F37 Composer slash draft preservation & group interjection guard", () => {
    it("preserves existing non-empty Composer draft when triggering / from the + menu", () => {
      expect(buildSlashTriggerDraft("")).toEqual({ nextText: "/", cursorPos: 1, query: "" });
      expect(buildSlashTriggerDraft("   ")).toEqual({ nextText: "/", cursorPos: 1, query: "" });

      // Existing user draft MUST be preserved rather than overwritten with "/"
      expect(buildSlashTriggerDraft("帮我检查 src/App.tsx 的内存泄漏")).toEqual({
        nextText: "/ 帮我检查 src/App.tsx 的内存泄漏",
        cursorPos: 1,
        query: "",
      });

      // Existing leading slash command keeps text intact and targets the slash query
      expect(buildSlashTriggerDraft("/fix 帮我检查并发竞态")).toEqual({
        nextText: "/fix 帮我检查并发竞态",
        cursorPos: 4,
        query: "fix",
      });
    });

    it("composes selected slash command templates with preserved unsent drafts cleanly", () => {
      const fixTemplate = "请先定位以下问题的根因并修复：\n";
      const diffTemplate = "请检查当前工作区的 git diff 并列出高风险问题。";

      // Empty or slash-only text expands to raw template
      expect(composeSlashCommandDraft("/", fixTemplate)).toBe(fixTemplate);
      expect(composeSlashCommandDraft("/fix", fixTemplate)).toBe(fixTemplate);
      expect(composeSlashCommandDraft("/comp", "/compact ", { isCompact: true })).toBe("/compact ");

      // Preserved draft after "/ " or "/fix " is appended cleanly after template
      expect(composeSlashCommandDraft("/ 排查日志脱敏问题", fixTemplate)).toBe(
        "请先定位以下问题的根因并修复：\n排查日志脱敏问题",
      );
      expect(composeSlashCommandDraft("/diff 重点核查回滚路径", diffTemplate)).toBe(
        "请检查当前工作区的 git diff 并列出高风险问题。\n重点核查回滚路径",
      );
      expect(
        composeSlashCommandDraft("/comp 保留数据库迁移上下文", "/compact ", { isCompact: true }),
      ).toBe("/compact 保留数据库迁移上下文");

      // Quick-try applied when user already typed non-slash text preserves the draft too
      expect(composeSlashCommandDraft("已写好的需求描述", diffTemplate)).toBe(
        "请检查当前工作区的 git diff 并列出高风险问题。\n已写好的需求描述",
      );
    });

    it("blocks group interjection submission while sending, compacting, or target unready", () => {
      expect(
        canSubmitGroupInterjection({
          sending: false,
          compacting: false,
          targetReadyToSend: true,
        }),
      ).toBe(true);
      expect(
        canSubmitGroupInterjection({
          sending: true,
          compacting: false,
          targetReadyToSend: true,
        }),
      ).toBe(false);
      expect(
        canSubmitGroupInterjection({
          sending: false,
          compacting: true,
          targetReadyToSend: true,
        }),
      ).toBe(false);
      expect(
        canSubmitGroupInterjection({
          sending: false,
          compacting: false,
          targetReadyToSend: false,
        }),
      ).toBe(false);
    });
  });
});
