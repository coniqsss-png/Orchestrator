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

interface FileEditorState {
  tabs: ViewerTab[];
  activeTabId: string | null;
  viewModesByTabId: Record<string, "preview" | "source">;
  editingTabIds: Record<string, boolean>;
  draftsByTabId: Record<string, string>;
  savingTabIds: Record<string, boolean>;
  saveErrorsByTabId: Record<string, ViewerSaveError>;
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

  pruneIfUnused(path: string): void {
    if (this.listeners.has(path)) return;
    const state = this.get(path);
    const tabs = state.tabs.filter((tab) => state.savingTabIds[tab.id] ||
      (state.draftsByTabId[tab.id] !== undefined &&
        state.draftsByTabId[tab.id] !== (tab.data.content ?? "")));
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
