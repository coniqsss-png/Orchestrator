import { describe, expect, it } from "vitest";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../src/lib/asyncGuards";
import { resolvePreviewAutoLoadTransition } from "../src/lib/previewAutoLoad";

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
