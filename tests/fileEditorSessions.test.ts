import { describe, expect, it, vi } from "vitest";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
  tryBeginSingleFlight,
} from "../src/lib/asyncGuards";
import {
  MAX_AUTO_REFRESH_EXPANDED_DIRS,
  canMutateViewerTab,
  collectActiveWorkspacePaths,
  collectDirectoriesToRefresh,
  FileEditorSessions,
  resolveFileEditorKeyAction,
  resolveFileViewerPanelKeyAction,
  resolveFileViewerRefreshEvent,
  retainRecordKeys,
  shouldSilentRefreshTab,
  type ViewerTab,
} from "../src/lib/fileEditorSessions";

function tab(
  cwd: string,
  basename: string,
  overrides?: {
    content?: string;
    revision?: string;
    binary?: boolean;
    truncated?: boolean;
    line?: number;
    endLine?: number;
  },
): ViewerTab {
  const file = `${cwd}/${basename}`;
  return {
    id: file,
    resolvedPath: file,
    kind: "file",
    displayPath: basename,
    name: basename,
    line: overrides?.line,
    endLine: overrides?.endLine,
    data: {
      ok: true,
      resolvedPath: file,
      displayPath: basename,
      content: overrides && "content" in overrides ? overrides.content : "base",
      revision: overrides && "revision" in overrides ? overrides.revision : "original",
      binary: overrides?.binary,
      truncated: overrides?.truncated,
    },
  };
}

describe("workbench editor sessions", () => {
  it("preserves unsaved text and its original file revision through collapse and worktree switches", () => {
    const state = new FileEditorSessions();
    const main = "/fixture/main";
    const other = "/fixture/worktree";
    const source = tab(main, "example.txt");
    const alternative = tab(other, "example.txt");
    const clean = tab(main, "read-only-preview.txt");
    const hide = state.subscribe(main, () => {});
    state.setter(main, "tabs")([source, clean]);
    state.setter(main, "activeTabId")(source.id);
    state.setter(main, "editingTabIds")({ [source.id]: true });
    state.setter(main, "draftsByTabId")({ [source.id]: "" });
    hide();

    const switchAway = state.subscribe(other, () => {});
    state.setter(other, "tabs")([alternative]);
    state.setter(other, "editingTabIds")({ [alternative.id]: true });
    state.setter(other, "draftsByTabId")({ [alternative.id]: "different draft" });
    switchAway();

    const reopen = state.subscribe(main, () => {});
    expect(state.get(main).tabs).toEqual([source]);
    expect(state.get(main).activeTabId).toBe(source.id);
    expect(state.get(main).draftsByTabId[source.id]).toBe("");
    expect(state.get(main).tabs[0].data.revision).toBe("original");
    expect(state.get(other).draftsByTabId[alternative.id]).toBe("different draft");
    reopen();
  });

  it("retains an in-flight save across panel mounts without losing text typed afterwards", () => {
    const state = new FileEditorSessions();
    const workspace = "/fixture/editor";
    const file = tab(workspace, "a.txt");
    const hide = state.subscribe(workspace, () => {});
    state.setter(workspace, "tabs")([file]);
    state.setter(workspace, "draftsByTabId")({ [file.id]: "first draft" });
    state.setter(workspace, "savingTabIds")({ [file.id]: true });
    hide();

    const reopen = state.subscribe(workspace, () => {});
    state.setter(workspace, "draftsByTabId")({ [file.id]: "newer draft" });
    expect(state.get(workspace).savingTabIds[file.id]).toBe(true);
    state.update(workspace, (old) => ({
      ...old,
      tabs: [{ ...file, data: { ...file.data, content: "first draft", revision: "saved" } }],
      savingTabIds: {},
    }));
    reopen();

    expect(state.get(workspace).tabs[0].data.revision).toBe("saved");
    expect(state.get(workspace).draftsByTabId[file.id]).toBe("newer draft");
  });

  describe("hasDirtyDrafts", () => {
    it("returns false for empty sessions and clean tabs", () => {
      const sessions = new FileEditorSessions();
      expect(sessions.hasDirtyDrafts()).toBe(false);

      const ws = "/fixture/clean";
      const file = tab(ws, "clean.ts", { content: "const x = 1;" });
      const emptyContentFile = tab(ws, "empty.ts", { content: undefined });
      const unsub = sessions.subscribe(ws, () => {});
      sessions.setter(ws, "tabs")([file, emptyContentFile]);
      expect(sessions.hasDirtyDrafts()).toBe(false);

      // Entering edit mode without modifying content stays clean.
      sessions.setter(ws, "editingTabIds")({ [file.id]: true, [emptyContentFile.id]: true });
      sessions.setter(ws, "draftsByTabId")({
        [file.id]: "const x = 1;",
        [emptyContentFile.id]: "",
      });
      expect(sessions.hasDirtyDrafts()).toBe(false);
      unsub();
      expect(sessions.hasDirtyDrafts()).toBe(false);
    });

    it("detects modified drafts, empty-string drafts, and reverting back to clean", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/dirty";
      const file = tab(ws, "notes.md", { content: "hello" });
      const unsub = sessions.subscribe(ws, () => {});
      sessions.setter(ws, "tabs")([file]);

      // Regular non-empty edit
      sessions.setter(ws, "draftsByTabId")({ [file.id]: "hello world" });
      expect(sessions.hasDirtyDrafts()).toBe(true);

      // Clearing the entire file to an empty string must still be treated as dirty
      sessions.setter(ws, "draftsByTabId")({ [file.id]: "" });
      expect(sessions.hasDirtyDrafts()).toBe(true);

      // Reverting back to original disk content clears the dirty flag
      sessions.setter(ws, "draftsByTabId")({ [file.id]: "hello" });
      expect(sessions.hasDirtyDrafts()).toBe(false);
      unsub();
    });

    it("detects unsaved drafts across multiple tracked worktree sessions even when unsubscribed", () => {
      const sessions = new FileEditorSessions();
      const main = "/fixture/main";
      const wt = "/fixture/worktree-a";
      const mainFile = tab(main, "index.ts", { content: "main" });
      const wtFile = tab(wt, "feature.ts", { content: "feature" });

      const unsubWt = sessions.subscribe(wt, () => {});
      sessions.setter(wt, "tabs")([wtFile]);
      sessions.setter(wt, "editingTabIds")({ [wtFile.id]: true });
      sessions.setter(wt, "draftsByTabId")({ [wtFile.id]: "feature edited" });
      unsubWt(); // Switch away from worktree-a; dirty tab remains retained

      const unsubMain = sessions.subscribe(main, () => {});
      sessions.setter(main, "tabs")([mainFile]);
      // Active workspace is clean, but inactive worktree still has an unsaved draft
      expect(sessions.hasDirtyDrafts()).toBe(true);

      // Discard worktree draft and prune
      sessions.setter(wt, "draftsByTabId")({});
      sessions.pruneIfUnused(wt);
      expect(sessions.hasDirtyDrafts()).toBe(false);
      unsubMain();
    });

    it("returns true while a save is in flight even if the draft matches base content", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/saving";
      const file = tab(ws, "app.ts", { content: "v1" });
      const unsub = sessions.subscribe(ws, () => {});
      sessions.setter(ws, "tabs")([file]);
      sessions.setter(ws, "draftsByTabId")({ [file.id]: "v1" });
      sessions.setter(ws, "savingTabIds")({ [file.id]: true });

      expect(sessions.hasDirtyDrafts()).toBe(true);

      sessions.setter(ws, "savingTabIds")({});
      expect(sessions.hasDirtyDrafts()).toBe(false);
      unsub();
    });
  });

  describe("clean-edit-mode reload and silent background refresh", () => {
    it("replaces content, revision, and clears stale save errors on explicit clean-edit reload", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/reload";
      const initial = tab(ws, "config.json", { content: "{\"a\":1}", revision: "rev-1" });
      const unsub = sessions.subscribe(ws, () => {});

      sessions.applyLoadedTab(ws, initial);
      sessions.setter(ws, "editingTabIds")({ [initial.id]: true });
      sessions.setter(ws, "draftsByTabId")({ [initial.id]: "{\"a\":1}" });
      sessions.setter(ws, "saveErrorsByTabId")({
        [initial.id]: { message: "写入冲突，请重新加载" },
      });

      const reloaded = tab(ws, "config.json", { content: "{\"a\":2}", revision: "rev-2" });
      sessions.applyLoadedTab(ws, reloaded, { forceReplaceContent: true });

      const after = sessions.get(ws);
      expect(after.tabs[0].data.content).toBe("{\"a\":2}");
      expect(after.tabs[0].data.revision).toBe("rev-2");
      expect(after.draftsByTabId[initial.id]).toBeUndefined();
      expect(after.saveErrorsByTabId[initial.id]).toBeUndefined();
      // Still editable, so edit mode stays active showing the reloaded content
      expect(after.editingTabIds[initial.id]).toBe(true);
      expect(sessions.hasDirtyDrafts()).toBe(false);
      unsub();
    });

    it("exits edit mode when an explicit reload discovers the file is now truncated or binary", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/reload-non-editable";
      const initial = tab(ws, "bundle.txt", { content: "small", revision: "rev-1" });
      const unsub = sessions.subscribe(ws, () => {});

      sessions.applyLoadedTab(ws, initial);
      sessions.setter(ws, "editingTabIds")({ [initial.id]: true });
      sessions.setter(ws, "draftsByTabId")({ [initial.id]: "small" });

      const reloadedTruncated = tab(ws, "bundle.txt", {
        content: "huge...",
        revision: "rev-2",
        truncated: true,
      });
      sessions.applyLoadedTab(ws, reloadedTruncated, { forceReplaceContent: true });

      const after = sessions.get(ws);
      expect(after.tabs[0].data.truncated).toBe(true);
      expect(after.editingTabIds[initial.id]).toBeUndefined();
      expect(after.draftsByTabId[initial.id]).toBeUndefined();
      unsub();
    });

    it("preserves editor content on normal re-open without forceReplaceContent", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/nav";
      const initial = tab(ws, "main.ts", { content: "original", revision: "rev-1", line: 1 });
      const unsub = sessions.subscribe(ws, () => {});

      sessions.applyLoadedTab(ws, initial);
      sessions.setter(ws, "editingTabIds")({ [initial.id]: true });
      sessions.setter(ws, "draftsByTabId")({ [initial.id]: "original" });

      const jumped = tab(ws, "main.ts", { content: "from-disk", revision: "rev-2", line: 42, endLine: 45 });
      sessions.applyLoadedTab(ws, jumped);

      const after = sessions.get(ws);
      expect(after.tabs[0].data.content).toBe("original");
      expect(after.tabs[0].data.revision).toBe("rev-1");
      expect(after.tabs[0].line).toBe(42);
      expect(after.tabs[0].endLine).toBe(45);
      unsub();
    });

    it("skips silent refresh when a tab is in edit mode, saving, or dirty, and updates clean view-mode tabs", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/silent";
      const file = tab(ws, "readme.md", { content: "v1", revision: "rev-1" });
      const other = tab(ws, "other.md", { content: "other", revision: "rev-o1" });
      const unsub = sessions.subscribe(ws, () => {});

      sessions.applyLoadedTab(ws, file);
      sessions.applyLoadedTab(ws, other);
      expect(sessions.get(ws).activeTabId).toBe(other.id);

      // Clean view-mode tab is eligible for silent refresh without hijacking activeTabId
      expect(shouldSilentRefreshTab(sessions.get(ws), file)).toBe(true);
      sessions.applyLoadedTab(
        ws,
        tab(ws, "readme.md", { content: "v2", revision: "rev-2" }),
        { silent: true },
      );
      expect(sessions.get(ws).tabs[0].data.content).toBe("v2");
      expect(sessions.get(ws).activeTabId).toBe(other.id);

      // Clean tab in edit mode must skip silent refresh (avoids wasted IPC & clobbering)
      sessions.setter(ws, "editingTabIds")({ [file.id]: true });
      sessions.setter(ws, "draftsByTabId")({ [file.id]: "v2" });
      expect(shouldSilentRefreshTab(sessions.get(ws), sessions.get(ws).tabs[0])).toBe(false);
      sessions.applyLoadedTab(
        ws,
        tab(ws, "readme.md", { content: "v3", revision: "rev-3" }),
        { silent: true },
      );
      expect(sessions.get(ws).tabs[0].data.content).toBe("v2");

      // In-flight save also blocks silent refresh
      sessions.setter(ws, "editingTabIds")({});
      sessions.setter(ws, "savingTabIds")({ [file.id]: true });
      expect(shouldSilentRefreshTab(sessions.get(ws), sessions.get(ws).tabs[0])).toBe(false);

      // Dirty draft also blocks silent refresh
      sessions.setter(ws, "savingTabIds")({});
      sessions.setter(ws, "draftsByTabId")({ [file.id]: "dirty" });
      expect(shouldSilentRefreshTab(sessions.get(ws), sessions.get(ws).tabs[0])).toBe(false);
      unsub();
    });

    it("evicts the oldest clean non-saving tab at maxOpenTabs and cleans its transient maps", () => {
      const sessions = new FileEditorSessions();
      const ws = "/fixture/evict";
      const dirtyTab = tab(ws, "dirty.ts", { content: "a" });
      const savingTab = tab(ws, "saving.ts", { content: "b" });
      const cleanTab = tab(ws, "clean.ts", { content: "c" });
      const incoming = tab(ws, "new.ts", { content: "d" });
      const unsub = sessions.subscribe(ws, () => {});

      sessions.applyLoadedTab(ws, dirtyTab, { maxOpenTabs: 3 });
      sessions.setter(ws, "draftsByTabId")({ [dirtyTab.id]: "a-edited" });
      sessions.applyLoadedTab(ws, savingTab, { maxOpenTabs: 3 });
      sessions.setter(ws, "savingTabIds")({ [savingTab.id]: true });
      sessions.applyLoadedTab(ws, cleanTab, { maxOpenTabs: 3 });
      sessions.setter(ws, "editingTabIds")({ [cleanTab.id]: true });
      sessions.setter(ws, "viewModesByTabId")({ [cleanTab.id]: "source" });

      sessions.applyLoadedTab(ws, incoming, { maxOpenTabs: 3 });
      const after = sessions.get(ws);
      expect(after.tabs.map((t) => t.id)).toEqual([dirtyTab.id, savingTab.id, incoming.id]);
      expect(after.activeTabId).toBe(incoming.id);
      expect(after.editingTabIds[cleanTab.id]).toBeUndefined();
      expect(after.viewModesByTabId[cleanTab.id]).toBeUndefined();
      expect(after.draftsByTabId[dirtyTab.id]).toBe("a-edited");
      expect(after.savingTabIds[savingTab.id]).toBe(true);
      unsub();
    });
  });

  describe("delete, retainOnly, and active workspace path pruning", () => {
    it("delete removes dirty and saving sessions unconditionally, notifies active listeners, and clears hasDirtyDrafts", () => {
      const sessions = new FileEditorSessions();
      const deletedWt = "/fixture/wt-deleted";
      const survivingWs = "/fixture/ws-surviving";
      const deletedFile = tab(deletedWt, "draft.ts", { content: "base" });
      const survivingFile = tab(survivingWs, "keep.ts", { content: "keep" });

      const deletedListener = vi.fn();
      const survivingListener = vi.fn();
      const unsubDeleted = sessions.subscribe(deletedWt, deletedListener);
      const unsubSurviving = sessions.subscribe(survivingWs, survivingListener);

      sessions.applyLoadedTab(deletedWt, deletedFile);
      sessions.setter(deletedWt, "editingTabIds")({ [deletedFile.id]: true });
      sessions.setter(deletedWt, "draftsByTabId")({ [deletedFile.id]: "unsaved" });
      sessions.setter(deletedWt, "savingTabIds")({ [deletedFile.id]: true });
      sessions.applyLoadedTab(survivingWs, survivingFile);
      deletedListener.mockClear();
      survivingListener.mockClear();

      expect(sessions.hasDirtyDrafts()).toBe(true);
      expect(sessions.delete(deletedWt)).toBe(true);
      expect(sessions.delete(deletedWt)).toBe(false);

      expect(deletedListener).toHaveBeenCalledTimes(1);
      expect(survivingListener).not.toHaveBeenCalled();
      expect(sessions.get(deletedWt).tabs).toEqual([]);
      expect(sessions.hasDirtyDrafts()).toBe(false);
      expect(sessions.get(survivingWs).tabs).toEqual([survivingFile]);

      unsubDeleted();
      unsubSurviving();
    });

    it("retainOnly purges orphaned deleted worktree drafts while preserving shared active paths", () => {
      const sessions = new FileEditorSessions();
      const sharedMain = "/fixture/main";
      const removedWt = "/fixture/wt-merged";
      const removedWs = "/fixture/removed-ws";

      const mainFile = tab(sharedMain, "app.ts", { content: "main" });
      const wtFile = tab(removedWt, "feat.ts", { content: "feat" });
      const wsFile = tab(removedWs, "gone.ts", { content: "gone" });

      const mainListener = vi.fn();
      const wtListener = vi.fn();
      const unsubMain = sessions.subscribe(sharedMain, mainListener);
      const unsubWt = sessions.subscribe(removedWt, wtListener);

      sessions.applyLoadedTab(sharedMain, mainFile);
      sessions.setter(sharedMain, "draftsByTabId")({ [mainFile.id]: "main dirty" });

      sessions.applyLoadedTab(removedWt, wtFile);
      sessions.setter(removedWt, "draftsByTabId")({ [wtFile.id]: "wt dirty" });

      const unsubGone = sessions.subscribe(removedWs, () => {});
      sessions.applyLoadedTab(removedWs, wsFile);
      sessions.setter(removedWs, "draftsByTabId")({ [wsFile.id]: "gone dirty" });
      unsubGone(); // unsubscribed dirty session remains tracked until retainOnly

      mainListener.mockClear();
      wtListener.mockClear();

      // sharedMain is still referenced by another workspace/thread; removedWt & removedWs are gone
      const pruned = sessions.retainOnly([sharedMain]);
      expect(pruned).toBe(2);
      expect(wtListener).toHaveBeenCalledTimes(1);
      expect(mainListener).not.toHaveBeenCalled();
      expect(sessions.get(removedWt).tabs).toEqual([]);
      expect(sessions.get(removedWs).tabs).toEqual([]);
      expect(sessions.get(sharedMain).draftsByTabId[mainFile.id]).toBe("main dirty");
      expect(sessions.hasDirtyDrafts()).toBe(true);

      // Once sharedMain is clean (or removed), hasDirtyDrafts clears cleanly (no phantom beforeunload block)
      sessions.setter(sharedMain, "draftsByTabId")({});
      expect(sessions.hasDirtyDrafts()).toBe(false);

      unsubMain();
      unsubWt();
    });

    it("collectActiveWorkspacePaths collects workspaces, thread worktrees, and only active parallel worktrees", () => {
      const paths = collectActiveWorkspacePaths(
        [{ path: "/repo/main" }, { path: "/repo/other" }, { path: "" }],
        [
          {
            worktreePath: "/repo/.wt/thread-1",
            turns: [
              {
                id: "t1",
                role: "assistant",
                content: "",
                status: "completed",
                startedAt: "2026-01-01T00:00:00Z",
                parallelWorktree: {
                  path: "/repo/.wt/parallel-active",
                  branch: "p-active",
                  baseCwd: "/repo/main",
                  status: "active",
                },
              },
              {
                id: "t2",
                role: "assistant",
                content: "",
                status: "completed",
                startedAt: "2026-01-01T00:00:00Z",
                parallelWorktree: {
                  path: "/repo/.wt/parallel-adopted",
                  branch: "p-adopted",
                  baseCwd: "/repo/main",
                  status: "adopted",
                },
              },
              {
                id: "t3",
                role: "assistant",
                content: "",
                status: "completed",
                startedAt: "2026-01-01T00:00:00Z",
                parallelWorktree: {
                  path: "/repo/.wt/parallel-discarded",
                  branch: "p-discarded",
                  baseCwd: "/repo/main",
                  status: "discarded",
                },
              },
            ],
          },
          { worktreePath: undefined, turns: [] },
        ],
      );

      expect(Array.from(paths).sort()).toEqual([
        "/repo/.wt/parallel-active",
        "/repo/.wt/thread-1",
        "/repo/main",
        "/repo/other",
      ]);

      // End-to-end check: discarding/adopting parallel worktree allows retainOnly to clear its dirty draft
      const sessions = new FileEditorSessions();
      const adoptedPath = "/repo/.wt/parallel-adopted";
      const f = tab(adoptedPath, "cand.ts", { content: "x" });
      sessions.applyLoadedTab(adoptedPath, f);
      sessions.setter(adoptedPath, "draftsByTabId")({ [f.id]: "edited" });
      expect(sessions.hasDirtyDrafts()).toBe(true);
      expect(sessions.retainOnly(paths)).toBe(1);
      expect(sessions.hasDirtyDrafts()).toBe(false);
    });

    it("retainRecordKeys preserves record identity when unchanged and strips orphaned keys otherwise", () => {
      const valid = new Set(["/a", "/b"]);
      const cleanRecord = { "/a": "buf-a", "/b": "buf-b" };
      expect(retainRecordKeys(cleanRecord, valid)).toBe(cleanRecord);

      const dirtyRecord = { "/a": "buf-a", "/orphan": "buf-gone", "/b": "buf-b" };
      const filtered = retainRecordKeys(dirtyRecord, valid);
      expect(filtered).not.toBe(dirtyRecord);
      expect(filtered).toEqual({ "/a": "buf-a", "/b": "buf-b" });
    });
  });

  describe("collectDirectoriesToRefresh (F14)", () => {
    it("includes root plus expanded subdirectories bounded strictly to rootDir and ignores collapsed or outside dirs", () => {
      const dirs = collectDirectoriesToRefresh("/repo/app", {
        "/repo/app": true,
        "/repo/app/": true,
        "/repo/app/src": true,
        "/repo/app/src/components": true,
        "/repo/app/dist": false,
        "/repo/app-other/src": true, // prefix trap outside rootDir
        "/other/dir": true,
      });

      expect(dirs).toEqual([
        "/repo/app",
        "/repo/app/src",
        "/repo/app/src/components",
      ]);
    });

    it("orders shallowest subdirectories first and caps total refreshes at MAX_AUTO_REFRESH_EXPANDED_DIRS", () => {
      const expanded: Record<string, boolean> = {
        "/repo": true,
        "/repo/a/b/c/deep-1": true,
        "/repo/a/b/c/deep-2": true,
      };
      for (let i = 1; i <= 20; i += 1) {
        expanded[`/repo/dir-${String(i).padStart(2, "0")}`] = true;
      }

      const dirs = collectDirectoriesToRefresh("/repo", expanded);
      expect(dirs).toHaveLength(MAX_AUTO_REFRESH_EXPANDED_DIRS);
      expect(dirs[0]).toBe("/repo");
      // Shallow top-level dirs take priority over deeply nested dirs when capped
      expect(dirs.slice(1)).toEqual(
        Array.from({ length: MAX_AUTO_REFRESH_EXPANDED_DIRS - 1 }, (_, idx) =>
          `/repo/dir-${String(idx + 1).padStart(2, "0")}`,
        ),
      );
      expect(dirs).not.toContain("/repo/a/b/c/deep-1");
    });

    it("handles empty rootDir or zero cap safely", () => {
      expect(collectDirectoriesToRefresh("", { "/repo/src": true })).toEqual([]);
      expect(collectDirectoriesToRefresh("/repo", { "/repo/src": true }, 0)).toEqual([]);
      expect(collectDirectoriesToRefresh("/repo", { "/repo/src": true }, 1)).toEqual(["/repo"]);
    });
  });

  describe("resolveFileViewerRefreshEvent (F20 hidden-tab deferral)", () => {
    it("defers workspace loads and multiple refresh signals while hidden and coalesces them on activate", () => {
      let state = { needsWorkspaceLoad: false, needsSilentRefresh: false };

      // Workspace switch while hidden -> defer load
      let step = resolveFileViewerRefreshEvent(state, "workspace-change", false);
      expect(step.action).toBe("none");
      expect(step.next).toEqual({ needsWorkspaceLoad: true, needsSilentRefresh: false });
      state = step.next;

      // Repeated refresh signals while hidden -> coalesce into silent-refresh
      step = resolveFileViewerRefreshEvent(state, "refresh-signal", false);
      expect(step.action).toBe("none");
      state = step.next;
      step = resolveFileViewerRefreshEvent(state, "refresh-signal", false);
      expect(step.action).toBe("none");
      expect(step.next).toEqual({ needsWorkspaceLoad: true, needsSilentRefresh: true });
      state = step.next;

      // Tab becomes active -> single silent-refresh flush (covers files + root + expanded dirs)
      step = resolveFileViewerRefreshEvent(state, "activate", true);
      expect(step.action).toBe("silent-refresh");
      expect(step.next).toEqual({ needsWorkspaceLoad: false, needsSilentRefresh: false });
      state = step.next;

      // Subsequent activate with no pending work -> no-op
      step = resolveFileViewerRefreshEvent(state, "activate", true);
      expect(step.action).toBe("none");
    });

    it("flushes workspace load when only a workspace switch occurred while hidden, and runs immediately when active", () => {
      const hiddenSwitch = resolveFileViewerRefreshEvent(
        { needsWorkspaceLoad: false, needsSilentRefresh: false },
        "workspace-change",
        false,
      );
      expect(hiddenSwitch.action).toBe("none");

      const flushed = resolveFileViewerRefreshEvent(hiddenSwitch.next, "activate", true);
      expect(flushed.action).toBe("load-workspace");
      expect(flushed.next).toEqual({ needsWorkspaceLoad: false, needsSilentRefresh: false });

      // Active workspace switch and refresh signal execute immediately
      expect(
        resolveFileViewerRefreshEvent(flushed.next, "workspace-change", true).action,
      ).toBe("load-workspace");
      expect(
        resolveFileViewerRefreshEvent(flushed.next, "refresh-signal", true).action,
      ).toBe("silent-refresh");
    });
  });

  describe("asyncGuards single-flight & stale-sequence suppression (F20/F21)", () => {
    it("blocks synchronous re-entrancy via tryBeginSingleFlight until released", () => {
      const busyRef = { current: false };
      expect(tryBeginSingleFlight(busyRef)).toBe(true);
      expect(tryBeginSingleFlight(busyRef)).toBe(false);
      busyRef.current = false;
      expect(tryBeginSingleFlight(busyRef)).toBe(true);
    });

    it("suppresses stale diff/worktree completions across cwd/checkpoint switches without breaking newer flights", () => {
      const busyRef = { current: false };
      const seqRef = { current: 0 };

      // Start request #1 (e.g. checkpoint diff or worktree merge)
      const seq1 = beginSingleFlightSeq(busyRef, seqRef);
      expect(seq1).toBe(1);
      // Duplicate click while #1 is in flight is blocked synchronously
      expect(beginSingleFlightSeq(busyRef, seqRef)).toBeNull();

      // Workspace or checkpoint switches mid-flight -> invalidate #1 and unlock for new target
      invalidateSingleFlightSeq(busyRef, seqRef);
      expect(busyRef.current).toBe(false);

      // Start request #2 on the new target
      const seq2 = beginSingleFlightSeq(busyRef, seqRef);
      expect(seq2).toBe(3);

      // Late completion of request #1 must NOT clear request #2's busy state or write stale results
      expect(finishSingleFlightSeq(busyRef, seqRef, seq1!)).toBe(false);
      expect(busyRef.current).toBe(true);
      expect(seqRef.current).toBe(seq2);

      // Request #2 completes cleanly and releases lock
      expect(finishSingleFlightSeq(busyRef, seqRef, seq2!)).toBe(true);
      expect(busyRef.current).toBe(false);
    });
  });

  describe("F35 saving lock, applyLoadedTab draft preservation, and IME keydown guards", () => {
    it("preserves existing tab content and drafts in applyLoadedTab when saving or holding dirty drafts", () => {
      const sessions = new FileEditorSessions();
      const cwd = "/fixture/save-protect";
      const fileTab = tab(cwd, "app.ts", { content: "const v = 1;", revision: "rev-1" });
      sessions.applyLoadedTab(cwd, fileTab);

      // Mark tab as dirty even if editingTabIds is false -> non-forced reload must NOT clobber existing data
      sessions.update(cwd, (s) => ({
        ...s,
        draftsByTabId: { ...s.draftsByTabId, [fileTab.id]: "const v = 2; // unsaved" },
      }));
      const diskUpdated = tab(cwd, "app.ts", {
        content: "const v = 99;",
        revision: "rev-2",
        line: 12,
        endLine: 15,
      });
      sessions.applyLoadedTab(cwd, diskUpdated);
      let cur = sessions.get(cwd);
      expect(cur.tabs[0].data.content).toBe("const v = 1;");
      expect(cur.tabs[0].data.revision).toBe("rev-1");
      expect(cur.tabs[0].line).toBe(12);
      expect(cur.tabs[0].endLine).toBe(15);
      expect(cur.draftsByTabId[fileTab.id]).toBe("const v = 2; // unsaved");

      // Mark tab as actively saving -> EVEN forceReplaceContent must NOT overwrite tab or wipe draft
      sessions.update(cwd, (s) => ({
        ...s,
        savingTabIds: { ...s.savingTabIds, [fileTab.id]: true },
      }));
      expect(canMutateViewerTab(sessions.get(cwd).savingTabIds, fileTab.id)).toBe(false);

      sessions.applyLoadedTab(cwd, diskUpdated, { forceReplaceContent: true });
      cur = sessions.get(cwd);
      expect(cur.tabs[0].data.content).toBe("const v = 1;");
      expect(cur.draftsByTabId[fileTab.id]).toBe("const v = 2; // unsaved");

      // Once saving completes, canMutateViewerTab unlocks and explicit forceReplaceContent replaces cleanly
      sessions.update(cwd, (s) => ({ ...s, savingTabIds: {} }));
      expect(canMutateViewerTab(sessions.get(cwd).savingTabIds, fileTab.id)).toBe(true);
      sessions.applyLoadedTab(cwd, diskUpdated, { forceReplaceContent: true });
      cur = sessions.get(cwd);
      expect(cur.tabs[0].data.content).toBe("const v = 99;");
      expect(cur.draftsByTabId[fileTab.id]).toBeUndefined();
    });

    it("guards panel and editor keydown actions against IME composition and in-flight saves", () => {
      // IME composition must suppress Tab, Escape, Cmd+S, and Cmd+F
      expect(
        resolveFileEditorKeyAction({ key: "Tab", isComposing: true }, { isDirty: false, isSaving: false }),
      ).toBeNull();
      expect(
        resolveFileEditorKeyAction({ key: "Escape", keyCode: 229 }, { isDirty: false, isSaving: false }),
      ).toBeNull();
      expect(
        resolveFileEditorKeyAction({ key: "Process", metaKey: true }, { isDirty: true, isSaving: false }),
      ).toBeNull();
      expect(
        resolveFileViewerPanelKeyAction(
          { key: "Escape", isComposing: true },
          { isEditingActive: false, isSourceView: true, findOpen: true },
        ),
      ).toBeNull();
      expect(
        resolveFileViewerPanelKeyAction(
          { key: "Escape", nativeEvent: { keyCode: 229 } },
          { isEditingActive: false, isSourceView: true, findOpen: true },
        ),
      ).toBeNull();

      // Non-IME editor actions respect dirty & saving guards
      expect(
        resolveFileEditorKeyAction({ key: "Tab" }, { isDirty: true, isSaving: false }),
      ).toBe("indent");
      expect(
        resolveFileEditorKeyAction({ key: "s", metaKey: true }, { isDirty: true, isSaving: false }),
      ).toBe("save");
      expect(
        resolveFileEditorKeyAction({ key: "Escape" }, { isDirty: false, isSaving: false }),
      ).toBe("exit-edit");
      expect(
        resolveFileEditorKeyAction({ key: "Escape" }, { isDirty: true, isSaving: false }),
      ).toBeNull();
      expect(
        resolveFileEditorKeyAction({ key: "Escape" }, { isDirty: false, isSaving: true }),
      ).toBeNull();

      // Non-IME panel actions
      expect(
        resolveFileViewerPanelKeyAction(
          { key: "f", metaKey: true },
          { isEditingActive: false, isSourceView: true, findOpen: false },
        ),
      ).toBe("open-find");
      expect(
        resolveFileViewerPanelKeyAction(
          { key: "Escape" },
          { isEditingActive: false, isSourceView: true, findOpen: true },
        ),
      ).toBe("close-find");
      expect(
        resolveFileViewerPanelKeyAction(
          { key: "s", ctrlKey: true },
          { isEditingActive: true, isSourceView: true, findOpen: false },
        ),
      ).toBe("save");
    });
  });
});
