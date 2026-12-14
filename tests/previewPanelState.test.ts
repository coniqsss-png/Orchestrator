import { describe, expect, it } from "vitest";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../src/lib/asyncGuards";
import {
  isPreviewStateForWorkspace,
  normalizePreviewPathKey,
  resolvePreviewAutoLoadTransition,
  shouldApplyPreviewAsyncOutcome,
  shouldAutoExpandPreviewLogs,
  shouldAutoReloadStaticPreview,
} from "../src/lib/previewAutoLoad";

describe("resolvePreviewAutoLoadTransition (F13)", () => {
  it("loads a newly detected URL and avoids redundant reloads while running on the same URL", () => {
    const first = resolvePreviewAutoLoadTransition(null, "http://localhost:5173", "running");
    expect(first).toEqual({
      nextLastAutoLoadedUrl: "http://localhost:5173",
      urlToLoad: "http://localhost:5173",
    });

    const steady = resolvePreviewAutoLoadTransition(
      first.nextLastAutoLoadedUrl,
      "http://localhost:5173",
      "running",
    );
    expect(steady).toEqual({
      nextLastAutoLoadedUrl: "http://localhost:5173",
      urlToLoad: null,
    });
  });

  it("resets tracking on stopped/idle/cleared/error states so restarting on the same port reloads cleanly", () => {
    // Running on 5173 -> stopped (even if detectedUrl briefly lingers) -> reset to null
    const stoppedWithStaleUrl = resolvePreviewAutoLoadTransition(
      "http://localhost:5173",
      "http://localhost:5173",
      "stopped",
    );
    expect(stoppedWithStaleUrl).toEqual({
      nextLastAutoLoadedUrl: null,
      urlToLoad: null,
    });

    // Restarting on exact same port 5173 -> MUST trigger auto-load again
    const restarted = resolvePreviewAutoLoadTransition(
      stoppedWithStaleUrl.nextLastAutoLoadedUrl,
      "http://localhost:5173",
      "running",
    );
    expect(restarted).toEqual({
      nextLastAutoLoadedUrl: "http://localhost:5173",
      urlToLoad: "http://localhost:5173",
    });

    // Running on 5173 -> detectedUrl becomes null -> reset to null
    const cleared = resolvePreviewAutoLoadTransition("http://localhost:5173", null, "starting");
    expect(cleared).toEqual({
      nextLastAutoLoadedUrl: null,
      urlToLoad: null,
    });

    // Idle & error states also reset tracking and never auto-load
    expect(
      resolvePreviewAutoLoadTransition("http://localhost:5173", "http://localhost:5173", "idle"),
    ).toEqual({ nextLastAutoLoadedUrl: null, urlToLoad: null });
    expect(
      resolvePreviewAutoLoadTransition("http://localhost:5173", "http://localhost:5173", "error"),
    ).toEqual({ nextLastAutoLoadedUrl: null, urlToLoad: null });
  });

  it("loads immediately when switching to a different port", () => {
    expect(
      resolvePreviewAutoLoadTransition("http://localhost:5173", "http://localhost:5174", "running"),
    ).toEqual({
      nextLastAutoLoadedUrl: "http://localhost:5174",
      urlToLoad: "http://localhost:5174",
    });
  });

  it("gates build and screenshot capture single-flight locks across workspace switches (F27)", () => {
    const capturingRef = { current: false };
    const captureSeqRef = { current: 0 };

    const seq1 = beginSingleFlightSeq(capturingRef, captureSeqRef);
    expect(seq1).toBe(1);
    // Double-click blocked synchronously
    expect(beginSingleFlightSeq(capturingRef, captureSeqRef)).toBeNull();

    // Workspace switch invalidates in-flight screenshot and unlocks for the new workspace
    invalidateSingleFlightSeq(capturingRef, captureSeqRef);
    const seq2 = beginSingleFlightSeq(capturingRef, captureSeqRef);
    expect(seq2).toBe(3);

    // Late completion of seq1 cannot clobber seq2's busy state
    expect(finishSingleFlightSeq(capturingRef, captureSeqRef, seq1!)).toBe(false);
    expect(capturingRef.current).toBe(true);
    expect(finishSingleFlightSeq(capturingRef, captureSeqRef, seq2!)).toBe(true);
    expect(capturingRef.current).toBe(false);
  });
});

describe("PreviewPanel cross-workspace guards & clear-logs single-flight (F38)", () => {
  it("normalizes workspace paths and rejects mismatched or empty previewState owners", () => {
    expect(normalizePreviewPathKey("/repo/app///")).toBe("/repo/app");
    expect(normalizePreviewPathKey("/")).toBe("/");
    expect(normalizePreviewPathKey("   ")).toBe("");

    expect(isPreviewStateForWorkspace({ workspacePath: "/repo/app/" }, "/repo/app")).toBe(true);
    expect(isPreviewStateForWorkspace({ workspacePath: "/repo/a" }, "/repo/b")).toBe(false);
    expect(isPreviewStateForWorkspace({ workspacePath: "" }, "/repo/a")).toBe(false);
    expect(isPreviewStateForWorkspace(null, "/repo/a")).toBe(false);
  });

  it("auto-expands server logs only when error status belongs to the active workspace", () => {
    expect(
      shouldAutoExpandPreviewLogs(
        { workspacePath: "/repo/a", buildStatus: "error", devStatus: "idle" },
        "/repo/a/",
      ),
    ).toBe(true);
    expect(
      shouldAutoExpandPreviewLogs(
        { workspacePath: "/repo/a", buildStatus: "idle", devStatus: "error" },
        "/repo/a",
      ),
    ).toBe(true);
    expect(
      shouldAutoExpandPreviewLogs(
        { workspacePath: "/repo/a", buildStatus: "success", devStatus: "running" },
        "/repo/a",
      ),
    ).toBe(false);
    // Stale error state from workspace A must NEVER open logs drawer in workspace B
    expect(
      shouldAutoExpandPreviewLogs(
        { workspacePath: "/repo/a", buildStatus: "error", devStatus: "error" },
        "/repo/b",
      ),
    ).toBe(false);
    expect(shouldAutoExpandPreviewLogs(null, "/repo/b")).toBe(false);
  });

  it("auto-reloads static previews only for the matching workspace with a ready webview", () => {
    const base = {
      refreshSignal: 2,
      webviewSrc: "http://127.0.0.1:4173",
      webviewReady: true,
      previewState: {
        workspacePath: "/repo/static-site",
        devCommand: "__builtin_static__",
      },
      workspacePath: "/repo/static-site",
    };

    expect(shouldAutoReloadStaticPreview(base)).toBe(true);
    // Trailing slash still matches
    expect(
      shouldAutoReloadStaticPreview({ ...base, workspacePath: "/repo/static-site/" }),
    ).toBe(true);
    // Cross-workspace mismatch must NOT reload another workspace's webview
    expect(
      shouldAutoReloadStaticPreview({ ...base, workspacePath: "/repo/other-app" }),
    ).toBe(false);
    // Non-static dev server relies on HMR rather than full reload
    expect(
      shouldAutoReloadStaticPreview({
        ...base,
        previewState: { workspacePath: "/repo/static-site", devCommand: "npm run dev" },
      }),
    ).toBe(false);
    // Guard against unready webview, empty src, or zero refreshSignal
    expect(shouldAutoReloadStaticPreview({ ...base, refreshSignal: 0 })).toBe(false);
    expect(shouldAutoReloadStaticPreview({ ...base, webviewSrc: "" })).toBe(false);
    expect(shouldAutoReloadStaticPreview({ ...base, webviewReady: false })).toBe(false);
  });

  it("blocks stale loadURL and clearPreviewLogs errors across unmount, workspace switch, A->B->A epoch bump, and superseded seq", () => {
    const base = {
      mounted: true,
      currentEpoch: 3,
      requestEpoch: 3,
      currentWorkspacePath: "/repo/a",
      targetWorkspacePath: "/repo/a/",
      currentSeq: 5,
      requestSeq: 5,
    };

    expect(shouldApplyPreviewAsyncOutcome(base)).toBe(true);
    expect(shouldApplyPreviewAsyncOutcome({ ...base, mounted: false })).toBe(false);
    // Workspace switched A -> B
    expect(
      shouldApplyPreviewAsyncOutcome({ ...base, currentWorkspacePath: "/repo/b" }),
    ).toBe(false);
    // Workspace switched A -> B -> A (same path, newer epoch)
    expect(shouldApplyPreviewAsyncOutcome({ ...base, currentEpoch: 5 })).toBe(false);
    // Superseded navigation or clear-logs sequence within the same workspace
    expect(shouldApplyPreviewAsyncOutcome({ ...base, currentSeq: 6 })).toBe(false);
  });

  it("enforces single-flight locking on clear server logs across double-clicks and workspace switches", () => {
    const clearingLogsRef = { current: false };
    const clearLogsSeqRef = { current: 0 };

    const seq1 = beginSingleFlightSeq(clearingLogsRef, clearLogsSeqRef);
    expect(seq1).toBe(1);
    expect(beginSingleFlightSeq(clearingLogsRef, clearLogsSeqRef)).toBeNull();

    // Workspace switch invalidates stale clear-logs flight so new workspace can clear immediately
    invalidateSingleFlightSeq(clearingLogsRef, clearLogsSeqRef);
    const seq2 = beginSingleFlightSeq(clearingLogsRef, clearLogsSeqRef);
    expect(seq2).toBe(3);

    expect(finishSingleFlightSeq(clearingLogsRef, clearLogsSeqRef, seq1!)).toBe(false);
    expect(clearingLogsRef.current).toBe(true);
    expect(finishSingleFlightSeq(clearingLogsRef, clearLogsSeqRef, seq2!)).toBe(true);
    expect(clearingLogsRef.current).toBe(false);
  });
});
