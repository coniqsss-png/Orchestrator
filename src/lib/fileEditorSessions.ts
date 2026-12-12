import type { SetStateAction } from "react";
import type { LocalFilePreviewResult } from "../../shared/types";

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

function omitRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return record;
  const copy = { ...record };
  delete copy[key];
  return copy;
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

      if (options?.forceReplaceContent) {
        draftsByTabId = omitRecordKey(draftsByTabId, tabId);
        saveErrorsByTabId = omitRecordKey(saveErrorsByTabId, tabId);
        if (editingTabIds[tabId] && !isViewerTabEditable(nextTab)) {
          editingTabIds = omitRecordKey(editingTabIds, tabId);
        }
      }

      let tabs: ViewerTab[];
      if (existing) {
        const preserveEditor =
          !options?.forceReplaceContent && Boolean(state.editingTabIds[tabId]);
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
