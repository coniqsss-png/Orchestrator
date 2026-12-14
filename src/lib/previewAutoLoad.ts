import type { PreviewWorkspaceState } from "../../shared/types";

export interface PreviewAutoLoadTransition {
  nextLastAutoLoadedUrl: string | null;
  urlToLoad: string | null;
}

export interface StaticPreviewReloadInput {
  refreshSignal: number;
  webviewSrc: string;
  webviewReady: boolean;
  previewState: Pick<PreviewWorkspaceState, "workspacePath" | "devCommand"> | null | undefined;
  workspacePath: string | null | undefined;
}

export interface PreviewAsyncGuardInput {
  mounted: boolean;
  currentEpoch: number;
  requestEpoch: number;
  currentWorkspacePath: string | null | undefined;
  targetWorkspacePath: string | null | undefined;
  currentSeq?: number;
  requestSeq?: number;
}

export function normalizePreviewPathKey(p?: string | null): string {
  const trimmed = (p ?? "").trim();
  if (!trimmed) return "";
  const stripped = trimmed.replace(/[\\/]+$/, "");
  return stripped || "/";
}

export function isPreviewStateForWorkspace(
  previewState: Pick<PreviewWorkspaceState, "workspacePath"> | null | undefined,
  workspacePath: string | null | undefined,
): boolean {
  if (!previewState) return false;
  const statePath = normalizePreviewPathKey(previewState.workspacePath);
  const currentPath = normalizePreviewPathKey(workspacePath);
  if (!statePath || !currentPath) return false;
  return statePath === currentPath;
}

export function shouldAutoExpandPreviewLogs(
  previewState:
    | Pick<PreviewWorkspaceState, "workspacePath" | "buildStatus" | "devStatus">
    | null
    | undefined,
  workspacePath: string | null | undefined,
): boolean {
  if (!isPreviewStateForWorkspace(previewState, workspacePath)) {
    return false;
  }
  return previewState?.buildStatus === "error" || previewState?.devStatus === "error";
}

export function shouldAutoReloadStaticPreview(input: StaticPreviewReloadInput): boolean {
  if (input.refreshSignal <= 0) return false;
  if (!input.webviewSrc || !input.webviewReady) return false;
  if (!isPreviewStateForWorkspace(input.previewState, input.workspacePath)) return false;
  return input.previewState?.devCommand === "__builtin_static__";
}

export function shouldApplyPreviewAsyncOutcome(input: PreviewAsyncGuardInput): boolean {
  if (!input.mounted) return false;
  if (input.currentEpoch !== input.requestEpoch) return false;
  const currentPath = normalizePreviewPathKey(input.currentWorkspacePath);
  const targetPath = normalizePreviewPathKey(input.targetWorkspacePath);
  if (!currentPath || !targetPath || currentPath !== targetPath) {
    return false;
  }
  if (
    input.currentSeq !== undefined &&
    input.requestSeq !== undefined &&
    input.currentSeq !== input.requestSeq
  ) {
    return false;
  }
  return true;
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
