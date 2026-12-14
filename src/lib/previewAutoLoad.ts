import type { PreviewWorkspaceState } from "../../shared/types";

export interface PreviewAutoLoadTransition {
  nextLastAutoLoadedUrl: string | null;
  urlToLoad: string | null;
}

/**
 * Computes the next auto-load tracking state for `PreviewPanel`.
 * Resets `lastAutoLoadedUrl` whenever `detectedUrl` is absent or `devStatus` is
 * inactive (`"stopped"`, `"idle"`, or `"error"`), so restarting a dev server on
 * the exact same port (e.g. `5173 -> stopped -> 5173`) auto-reloads cleanly.
 */
export function resolvePreviewAutoLoadTransition(
  lastAutoLoadedUrl: string | null,
  detectedUrl: string | null | undefined,
  devStatus: PreviewWorkspaceState["devStatus"] | undefined,
): PreviewAutoLoadTransition {
  const isInactive =
    devStatus === "stopped" || devStatus === "idle" || devStatus === "error";
  if (!detectedUrl || isInactive) {
    return { nextLastAutoLoadedUrl: null, urlToLoad: null };
  }
  if (lastAutoLoadedUrl === detectedUrl) {
    return { nextLastAutoLoadedUrl: lastAutoLoadedUrl, urlToLoad: null };
  }
  return { nextLastAutoLoadedUrl: detectedUrl, urlToLoad: detectedUrl };
}
