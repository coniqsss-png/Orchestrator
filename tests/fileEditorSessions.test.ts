import { describe, expect, it } from "vitest";
import { FileEditorSessions, type ViewerTab } from "../src/lib/fileEditorSessions";

function tab(cwd: string, basename: string): ViewerTab {
  const file = `${cwd}/${basename}`;
  return { id: file, resolvedPath: file, kind: "file", displayPath: basename, name: basename,
    data: { ok: true, resolvedPath: file, displayPath: basename, content: "base", revision: "original" } };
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
});
