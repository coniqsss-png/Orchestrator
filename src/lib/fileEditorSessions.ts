import type { SetStateAction } from "react";
import type { LocalFilePreviewResult, Thread, Workspace } from "../../shared/types";
import { isImeComposing, type KeyboardEventLike } from "./keyboard";

export interface ViewerTab {
  id: string;
  resolvedPath: string;
  displayPath: string;
  name: string;
  kind: "file" | "directory";
  data: LocalFilePreviewResult;
  line?: number;
  endLine?: number;
}

export interface ViewerSaveError {
  message: string;
  conflict?: boolean;
  disk?: LocalFilePreviewResult;
}

export interface FileEditorState {
  tabs: ViewerTab[];
  activeTabId: string | null;
  viewModesByTabId: Record<string, "preview" | "source">;
  editingTabIds: Record<string, boolean>;
  draftsByTabId: Record<string, string>;
  savingTabIds: Record<string, boolean>;
  saveErrorsByTabId: Record<string, ViewerSaveError>;
}

export interface ApplyLoadedTabOptions {
  silent?: boolean;
  forceReplaceContent?: boolean;
  maxOpenTabs?: number;
}

const DEFAULT_MAX_OPEN_TABS = 12;

export const MAX_AUTO_REFRESH_EXPANDED_DIRS = 16;

function normalizeDirPathKey(dirPath: string): string {
  const trimmed = dirPath.trim();
  if (!trimmed) return "";
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

function isDirWithinRoot(dirPath: string, rootDir: string): boolean {
  const normDir = normalizeDirPathKey(dirPath);
  const normRoot = normalizeDirPathKey(rootDir);
  if (!normDir || !normRoot) return false;
  if (normRoot === "/") return normDir.startsWith("/");
  return normDir === normRoot || normDir.startsWith(`${normRoot}/`);
}

/**
 * Collects `rootDir` plus currently expanded subdirectories strictly bounded to
 * `rootDir`, deduplicated and ordered shallowest-first (root always first), capped
 * cleanly at `maxDirs` total entries (root + up to `maxDirs - 1` expanded subdirs).
 */
export function collectDirectoriesToRefresh(
  rootDir: string,
  expandedDirs: Readonly<Record<string, boolean>>,
  maxDirs = MAX_AUTO_REFRESH_EXPANDED_DIRS,
): string[] {
  const normRoot = normalizeDirPathKey(rootDir);
  if (!normRoot || maxDirs <= 0) return [];

  const subdirs: Array<{ raw: string; norm: string; depth: number }> = [];
  const seen = new Set<string>([normRoot]);
  for (const [dir, isExpanded] of Object.entries(expandedDirs)) {
    if (!isExpanded) continue;
    const normDir = normalizeDirPathKey(dir);
    if (!normDir || seen.has(normDir) || !isDirWithinRoot(normDir, normRoot)) continue;
    seen.add(normDir);
    subdirs.push({
      raw: dir,
      norm: normDir,
      depth: normDir.split("/").length,
    });
  }

  subdirs.sort((a, b) => a.depth - b.depth || a.norm.localeCompare(b.norm));
  const limit = Math.max(0, maxDirs - 1);
  return [rootDir, ...subdirs.slice(0, limit).map((item) => item.raw)];
}

export function isViewerTabEditable(tab: ViewerTab): boolean {
  return Boolean(
    tab.kind === "file" &&
      !tab.data.binary &&
      !tab.data.truncated &&
      tab.data.revision,
  );
}

export function isViewerTabDirty(
  draftsByTabId: Record<string, string>,
  tab: ViewerTab,
): boolean {
  return (
    Object.prototype.hasOwnProperty.call(draftsByTabId, tab.id) &&
    draftsByTabId[tab.id] !== undefined &&
    draftsByTabId[tab.id] !== (tab.data.content ?? "")
  );
}

export function shouldSilentRefreshTab(
  state: Pick<FileEditorState, "editingTabIds" | "savingTabIds" | "draftsByTabId">,
  tab: ViewerTab,
): boolean {
  return (
    !state.editingTabIds[tab.id] &&
    !state.savingTabIds[tab.id] &&
    !isViewerTabDirty(state.draftsByTabId, tab)
  );
}

/**
 * Returns false while an async disk write (`writeLocalFile`) is in flight for `tabId`,
 * blocking close, exit-edit, discard, and reload actions that would wipe an active save.
 */
export function canMutateViewerTab(
  savingTabIds: Readonly<Record<string, boolean>>,
  tabId: string,
): boolean {
  return !savingTabIds[tabId];
}

export interface FileViewerKeyEventLike extends KeyboardEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
}

export type FileEditorKeyAction = "save" | "indent" | "exit-edit" | null;

export function resolveFileEditorKeyAction(
  event: FileViewerKeyEventLike,
  options: { isDirty: boolean; isSaving: boolean },
): FileEditorKeyAction {
  if (isImeComposing(event)) return null;
  const lowerKey = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && lowerKey === "s") {
    return "save";
  }
  if (event.key === "Tab") {
    return "indent";
  }
  if (event.key === "Escape" && !options.isDirty && !options.isSaving) {
    return "exit-edit";
  }
  return null;
}

export type FileViewerPanelKeyAction = "save" | "open-find" | "close-find" | null;

export function resolveFileViewerPanelKeyAction(
  event: FileViewerKeyEventLike,
  options: { isEditingActive: boolean; isSourceView: boolean; findOpen: boolean },
): FileViewerPanelKeyAction {
  if (isImeComposing(event)) return null;
  const lowerKey = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && lowerKey === "s") {
    return options.isEditingActive ? "save" : null;
  }
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && lowerKey === "f") {
    return options.isSourceView ? "open-find" : null;
  }
  if (event.key === "Escape" && options.findOpen) {
    return "close-find";
  }
  return null;
}

function omitRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return record;
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/**
 * Collects every workspace, thread worktree, and active parallel worktree path
 * still reachable in the current application state snapshot.
 */
export function collectActiveWorkspacePaths(
  workspaces: ReadonlyArray<Pick<Workspace, "path">>,
  threads: ReadonlyArray<Pick<Thread, "worktreePath" | "turns">>,
): Set<string> {
  const paths = new Set<string>();
  for (const workspace of workspaces) {
    if (workspace.path) paths.add(workspace.path);
  }
  for (const thread of threads) {
    if (thread.worktreePath) paths.add(thread.worktreePath);
    for (const turn of thread.turns) {
      if (turn.parallelWorktree?.status === "active" && turn.parallelWorktree.path) {
        paths.add(turn.parallelWorktree.path);
      }
    }
  }
  return paths;
}

/**
 * Returns a copy of `record` retaining only keys in `validKeys`, or returns
 * `record` itself untouched when no keys need to be removed.
 */
export function retainRecordKeys<T>(
  record: Record<string, T>,
  validKeys: ReadonlySet<string>,
): Record<string, T> {
  let hasOrphan = false;
  for (const key of Object.keys(record)) {
    if (!validKeys.has(key)) {
      hasOrphan = true;
      break;
    }
  }
  if (!hasOrphan) return record;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (validKeys.has(key)) {
      next[key] = value;
    }
  }
  return next;
}

const emptyState: FileEditorState = {
  tabs: [],
  activeTabId: null,
  viewModesByTabId: {},
  editingTabIds: {},
  draftsByTabId: {},
  savingTabIds: {},
  saveErrorsByTabId: {},
};

/**
 * In-memory, per-effective-worktree editor state for the life of the app window.
 * Closing/switching the panel does not write drafts to disk or discard them.
 */
export interface DeferredPanelRefreshState {
  needsWorkspaceLoad: boolean;
  needsSilentRefresh: boolean;
}

export type DeferredPanelRefreshEvent = "workspace-change" | "refresh-signal" | "activate";
export type DeferredPanelRefreshAction = "none" | "load-workspace" | "silent-refresh";

/**
 * State transition helper for panels kept mounted while hidden (`active === false`).
 * Defers workspace tree/file-list loads and silent refresh signals until the tab
 * becomes visible again, coalescing multiple background refreshes into a single flush.
 */
export function resolveFileViewerRefreshEvent(
  state: DeferredPanelRefreshState,
  event: DeferredPanelRefreshEvent,
  active: boolean,
): { next: DeferredPanelRefreshState; action: DeferredPanelRefreshAction } {
  if (event === "workspace-change") {
    if (!active) {
      return {
        next: { needsWorkspaceLoad: true, needsSilentRefresh: false },
        action: "none",
      };
    }
    return {
      next: { needsWorkspaceLoad: false, needsSilentRefresh: false },
      action: "load-workspace",
    };
  }

  if (event === "refresh-signal") {
    if (!active) {
      return {
        next: { ...state, needsSilentRefresh: true },
        action: "none",
      };
    }
    return {
      next: { needsWorkspaceLoad: false, needsSilentRefresh: false },
      action: "silent-refresh",
    };
  }

  // event === "activate"
  if (!active) {
    return { next: state, action: "none" };
  }
  if (state.needsSilentRefresh) {
    return {
      next: { needsWorkspaceLoad: false, needsSilentRefresh: false },
      action: "silent-refresh",
    };
  }
  if (state.needsWorkspaceLoad) {
    return {
      next: { needsWorkspaceLoad: false, needsSilentRefresh: false },
      action: "load-workspace",
    };
  }
  return { next: state, action: "none" };
}

export class FileEditorSessions {
  private readonly states = new Map<string, FileEditorState>();
  private readonly listeners = new Map<string, Set<() => void>>();

  get(path: string): FileEditorState {
    return this.states.get(path) ?? emptyState;
  }

  subscribe(path: string, listener: () => void): () => void {
    const listeners = this.listeners.get(path) ?? new Set();
    listeners.add(listener);
    this.listeners.set(path, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(path);
        this.pruneIfUnused(path);
      }
    };
  }

  update(path: string, update: (state: FileEditorState) => FileEditorState): void {
    const current = this.get(path);
    const next = update(current);
    if (next === current) return;
    this.states.set(path, next);
    this.listeners.get(path)?.forEach((listener) => listener());
  }

  setter<K extends keyof FileEditorState>(path: string, field: K) {
    return (action: SetStateAction<FileEditorState[K]>) => {
      this.update(path, (state) => {
        const next = typeof action === "function" ? action(state[field]) : action;
        return next === state[field] ? state : { ...state, [field]: next };
      });
    };
  }

  applyLoadedTab(
    path: string,
    nextTab: ViewerTab,
    options?: ApplyLoadedTabOptions,
  ): void {
    const tabId = nextTab.id;
    const maxOpenTabs = options?.maxOpenTabs ?? DEFAULT_MAX_OPEN_TABS;

    this.update(path, (state) => {
      const existing = state.tabs.find((tab) => tab.id === tabId);

      if (options?.silent) {
        // Silent background refresh: never hijack active tab, never resurrect closed tabs,
        // and never clobber a tab currently in edit mode, saving, or holding unsaved edits.
        if (!existing || !shouldSilentRefreshTab(state, existing)) {
          return state;
        }
        return {
          ...state,
          tabs: state.tabs.map((tab) => (tab.id === tabId ? nextTab : tab)),
        };
      }

      let viewModesByTabId = state.viewModesByTabId;
      let editingTabIds = state.editingTabIds;
      let draftsByTabId = state.draftsByTabId;
      let saveErrorsByTabId = state.saveErrorsByTabId;

      const isSavingTab = Boolean(state.savingTabIds[tabId]);
      if (options?.forceReplaceContent && !isSavingTab) {
        draftsByTabId = omitRecordKey(draftsByTabId, tabId);
        saveErrorsByTabId = omitRecordKey(saveErrorsByTabId, tabId);
        if (editingTabIds[tabId] && !isViewerTabEditable(nextTab)) {
          editingTabIds = omitRecordKey(editingTabIds, tabId);
        }
      }

      let tabs: ViewerTab[];
      if (existing) {
        const preserveEditor =
          isSavingTab ||
          (!options?.forceReplaceContent &&
            (Boolean(state.editingTabIds[tabId]) ||
              isViewerTabDirty(state.draftsByTabId, existing)));
        const mergedTab = preserveEditor
          ? { ...existing, line: nextTab.line, endLine: nextTab.endLine }
          : nextTab;
        tabs = state.tabs.map((tab) => (tab.id === tabId ? mergedTab : tab));
      } else if (state.tabs.length < maxOpenTabs) {
        tabs = [...state.tabs, nextTab];
      } else {
        // Evict oldest clean, non-saving tab so unsaved edits or in-flight saves are never lost.
        const cleanIdx = state.tabs.findIndex(
          (tab) => !state.savingTabIds[tab.id] && !isViewerTabDirty(state.draftsByTabId, tab),
        );
        if (cleanIdx === -1) {
          tabs = [...state.tabs, nextTab];
        } else {
          const evictedId = state.tabs[cleanIdx].id;
          tabs = [...state.tabs.slice(0, cleanIdx), ...state.tabs.slice(cleanIdx + 1), nextTab];
          viewModesByTabId = omitRecordKey(viewModesByTabId, evictedId);
          editingTabIds = omitRecordKey(editingTabIds, evictedId);
          draftsByTabId = omitRecordKey(draftsByTabId, evictedId);
          saveErrorsByTabId = omitRecordKey(saveErrorsByTabId, evictedId);
        }
      }

      return {
        ...state,
        tabs,
        activeTabId: tabId,
        viewModesByTabId,
        editingTabIds,
        draftsByTabId,
        saveErrorsByTabId,
      };
    });
  }

  hasDirtyDrafts(): boolean {
    for (const state of this.states.values()) {
      if (
        state.tabs.some(
          (tab) => Boolean(state.savingTabIds[tab.id]) || isViewerTabDirty(state.draftsByTabId, tab),
        )
      ) {
        return true;
      }
      if (Object.values(state.savingTabIds).some(Boolean)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Unconditionally removes a workspace/worktree session (including any dirty drafts
   * or in-flight markers) and notifies any subscribed listener for that path.
   */
  delete(path: string): boolean {
    if (!this.states.delete(path)) return false;
    this.listeners.get(path)?.forEach((listener) => listener());
    return true;
  }

  /**
   * Removes every tracked session whose path is not present in `validPaths`
   * (e.g. after deleting a thread, removing a workspace, or merging/removing a worktree).
   */
  retainOnly(validPaths: Iterable<string>): number {
    const valid = validPaths instanceof Set ? validPaths : new Set(validPaths);
    let removed = 0;
    for (const path of Array.from(this.states.keys())) {
      if (!valid.has(path)) {
        this.states.delete(path);
        this.listeners.get(path)?.forEach((listener) => listener());
        removed += 1;
      }
    }
    return removed;
  }

  pruneIfUnused(path: string): void {
    if (this.listeners.has(path)) return;
    const state = this.get(path);
    const tabs = state.tabs.filter(
      (tab) => Boolean(state.savingTabIds[tab.id]) || isViewerTabDirty(state.draftsByTabId, tab),
    );
    if (!tabs.length) {
      this.states.delete(path);
      return;
    }
    const keep = new Set(tabs.map((tab) => tab.id));
    const filterFields = <T>(fields: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(fields).filter(([id]) => keep.has(id)));
    this.states.set(path, {
      tabs,
      activeTabId: state.activeTabId && keep.has(state.activeTabId) ? state.activeTabId : tabs[0].id,
      viewModesByTabId: filterFields(state.viewModesByTabId),
      editingTabIds: filterFields(state.editingTabIds),
      draftsByTabId: filterFields(state.draftsByTabId),
      savingTabIds: filterFields(state.savingTabIds),
      saveErrorsByTabId: filterFields(state.saveErrorsByTabId),
    });
  }
}
