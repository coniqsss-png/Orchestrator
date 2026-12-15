import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  FileCode2,
  FolderOpen,
  GitBranch,
  GitMerge,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  type AgentId,
  type GitCommitResult,
  type GitCommitReviewToken,
  type GitFileChange,
  type GitStatusSnapshot,
  type Thread,
  type Workspace,
} from "../../shared/types";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../lib/asyncGuards";
import { isImeComposing } from "../lib/keyboard";
import { areGitPanelPropsEqual } from "../lib/renderMemo";
import { cn } from "../lib/utils";

const MAX_DIFF_RENDER_LINES = 2000;

/** Small semantic tint for a git status code (presentation only). */
function statusCodeClass(code: string): string {
  if (code.includes("D")) return "bg-rose-50 text-rose-600";
  if (code.includes("U") || code.includes("A") || code.includes("?")) return "bg-emerald-50 text-emerald-600";
  if (code.includes("M") || code.includes("R")) return "bg-amber-50 text-amber-600";
  return "bg-zinc-100 text-zinc-600";
}

function formatGitError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
  return cleaned || fallback;
}

/**
 * Decides whether a `refreshSignal` bump originated from `GitPanel`'s own `onGitChanged`
 * notification (so the panel skips a redundant duplicate `loadStatus()` round-trip while
 * still honoring workspace switches and external refresh ticks).
 */
export function consumeGitPanelRefreshDecision(options: {
  cwdChanged: boolean;
  signalChanged: boolean;
  pendingSelfSignals: number;
}): { shouldReload: boolean; nextPendingSelfSignals: number } {
  if (options.cwdChanged) {
    return { shouldReload: true, nextPendingSelfSignals: 0 };
  }
  if (options.signalChanged && options.pendingSelfSignals > 0) {
    return {
      shouldReload: false,
      nextPendingSelfSignals: options.pendingSelfSignals - 1,
    };
  }
  return { shouldReload: true, nextPendingSelfSignals: options.pendingSelfSignals };
}

export interface GitCommitGuardState {
  stagedCount: number;
  stagedPaths: string[];
  outsideStagedPaths: string[];
  canCommit: boolean;
  blockReason: string | null;
}

/**
 * Evaluates whether the current Git status snapshot can safely be committed from
 * this workspace scope, surfacing explicit warnings whenever outside-scope staged
 * files exist or the review token is absent.
 */
export function resolveGitCommitGuard(status: GitStatusSnapshot | null): GitCommitGuardState {
  if (!status || !status.isGitRepo) {
    return {
      stagedCount: 0,
      stagedPaths: [],
      outsideStagedPaths: [],
      canCommit: false,
      blockReason: null,
    };
  }
  const inScopeStagedFiles = status.files.filter((file) => file.staged).map((file) => file.path);
  const review = status.commitReview;
  const outsideStagedPaths = review?.outsideStagedPaths ?? [];
  const stagedPaths = review?.stagedPaths ?? inScopeStagedFiles;
  const stagedCount = review ? review.stagedPaths.length : inScopeStagedFiles.length;

  if (outsideStagedPaths.length > 0) {
    const preview = outsideStagedPaths.slice(0, 3).join("、");
    const extra = outsideStagedPaths.length > 3 ? ` 等共 ${outsideStagedPaths.length} 项` : "";
    return {
      stagedCount,
      stagedPaths,
      outsideStagedPaths,
      canCommit: false,
      blockReason: `目录外已有已暂存文件（${preview}${extra}），直接提交会一并纳入提交。请先在仓库根目录取消暂存或处理后刷新。`,
    };
  }
  if (!review) {
    return {
      stagedCount,
      stagedPaths,
      outsideStagedPaths: [],
      canCommit: false,
      blockReason:
        stagedCount > 0
          ? "缺少暂存审阅快照（可能存在未解决冲突或旧版状态），请点击刷新并重新审阅后再提交。"
          : null,
    };
  }
  return {
    stagedCount,
    stagedPaths,
    outsideStagedPaths: [],
    canCommit: stagedCount > 0,
    blockReason: null,
  };
}

export interface DisplayedCommitReview {
  key: string;
  token: GitCommitReviewToken;
  diff: string;
}

export function buildCommitReviewKey(review: GitCommitReviewToken | undefined): string {
  if (!review) return "";
  return JSON.stringify([
    review.worktreeRoot,
    review.branch,
    review.headSha,
    review.baseTreeSha,
    review.indexTreeSha,
    review.scopePrefix,
    review.stagedPaths,
    review.outsideStagedPaths,
  ]);
}

function buildInitialDisplayedCommitReview(
  initialStatus: GitStatusSnapshot | null | undefined,
  initialStagedCommitDiff: string,
): DisplayedCommitReview | null {
  if (!initialStatus?.isGitRepo || !initialStatus.commitReview) return null;
  const guard = resolveGitCommitGuard(initialStatus);
  if (!guard.canCommit) return null;
  const diff =
    typeof initialStatus.commitStagedDiff === "string"
      ? initialStatus.commitStagedDiff
      : initialStagedCommitDiff;
  if (typeof initialStatus.commitStagedDiff !== "string" && !initialStagedCommitDiff) {
    return null;
  }
  return {
    key: buildCommitReviewKey(initialStatus.commitReview),
    token: initialStatus.commitReview,
    diff,
  };
}

export async function executeGitPanelCommit(params: {
  cwd: string;
  message: string;
  status: GitStatusSnapshot | null;
  displayedReview?: DisplayedCommitReview | null;
  isReviewLoading?: boolean;
  reviewError?: string | null;
  commitGit: (
    cwd: string,
    message: string,
    review?: GitCommitReviewToken,
  ) => Promise<GitCommitResult>;
}): Promise<{
  ok: boolean;
  shouldReloadStatus: boolean;
  feedback: { kind: "success" | "warning" | "error"; text: string };
}> {
  const trimmed = params.message.trim();
  if (!trimmed) {
    return {
      ok: false,
      shouldReloadStatus: false,
      feedback: { kind: "error", text: "提交信息不能为空。" },
    };
  }
  if (params.isReviewLoading) {
    return {
      ok: false,
      shouldReloadStatus: false,
      feedback: { kind: "error", text: "暂存差异仍在加载中，请等待预览同步完成后再提交。" },
    };
  }
  if (params.reviewError) {
    return {
      ok: false,
      shouldReloadStatus: false,
      feedback: {
        kind: "error",
        text: `暂存差异加载失败，已拒绝提交，请刷新重审：${params.reviewError}`,
      },
    };
  }
  const guard = resolveGitCommitGuard(params.status);
  if (!guard.canCommit || !params.status?.commitReview) {
    return {
      ok: false,
      shouldReloadStatus: false,
      feedback: {
        kind: "error",
        text: guard.blockReason ?? "请先暂存当前目录改动并刷新审阅后再提交。",
      },
    };
  }
  const currentKey = buildCommitReviewKey(params.status.commitReview);
  const resolvedDisplayed: DisplayedCommitReview | null =
    params.displayedReview !== undefined
      ? params.displayedReview
      : typeof params.status.commitStagedDiff === "string"
        ? {
            key: currentKey,
            token: params.status.commitReview,
            diff: params.status.commitStagedDiff,
          }
        : null;
  if (!resolvedDisplayed || !currentKey || resolvedDisplayed.key !== currentKey) {
    return {
      ok: false,
      shouldReloadStatus: false,
      feedback: {
        kind: "error",
        text: "当前展示的暂存差异预览与最新仓库状态不一致，已拒绝提交，请等待刷新或重新审阅。",
      },
    };
  }
  const result = await params.commitGit(params.cwd, trimmed, resolvedDisplayed.token);
  if (result.ok) {
    return {
      ok: true,
      shouldReloadStatus: true,
      feedback: result.warning
        ? {
            kind: "warning",
            text: `${result.hash ? `已提交 ${result.hash}：` : ""}${result.warning}`,
          }
        : {
            kind: "success",
            text: `已提交 ${result.hash ?? ""}`.trim(),
          },
    };
  }
  return {
    ok: false,
    shouldReloadStatus: true,
    feedback: {
      kind: "error",
      text: formatGitError(result.error, "提交失败"),
    },
  };
}

export interface GitPanelProps {
  workspace: Workspace;
  thread: Thread;
  effectiveCwd?: string;
  refreshSignal: number;
  embedded?: boolean;
  active?: boolean;
  /** Optional initial status snapshot (primarily for deterministic SSR/panel tests). */
  initialStatus?: GitStatusSnapshot | null;
  /** Optional initial staged commit diff preview paired with `initialStatus`. */
  initialStagedCommitDiff?: string;
  onClearSession: (agentId: AgentId, memberId?: string) => Promise<void>;
  onQuoteDiff?: (prompt: string) => void;
  onOpenFile?: (filePath: string) => void;
  onGitChanged?: () => void;
  onMergeWorktree?: (threadId?: string) => Promise<void>;
  onRemoveWorktree?: (options?: { force?: boolean; threadId?: string }) => Promise<void>;
}

export const GitPanel = memo(function GitPanel({
  workspace,
  thread,
  effectiveCwd,
  refreshSignal,
  embedded = false,
  active = true,
  initialStatus = null,
  initialStagedCommitDiff = "",
  onClearSession,
  onQuoteDiff,
  onOpenFile,
  onGitChanged,
  onMergeWorktree,
  onRemoveWorktree,
}: GitPanelProps) {
  const [status, setStatus] = useState<GitStatusSnapshot | null>(initialStatus);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{ path: string; staged: boolean } | null>(null);
  const [reviewingStagedCommit, setReviewingStagedCommit] = useState(false);
  const [displayedCommitReview, setDisplayedCommitReview] = useState<DisplayedCommitReview | null>(() =>
    buildInitialDisplayedCommitReview(initialStatus, initialStagedCommitDiff),
  );
  const [loadingStagedCommitDiff, setLoadingStagedCommitDiff] = useState(false);
  const [stagedCommitDiffError, setStagedCommitDiffError] = useState<string | null>(null);
  const [diffText, setDiffText] = useState("");
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [commitFeedback, setCommitFeedback] = useState<{
    kind: "success" | "warning" | "error";
    text: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stagingBusy, setStagingBusy] = useState(false);
  const [worktreeBusy, setWorktreeBusy] = useState(false);
  const [clearingSessionKeys, setClearingSessionKeys] = useState<Record<string, boolean>>({});

  const api = typeof window !== "undefined" ? window.orchestrator : undefined;
  const cwd = effectiveCwd || thread.worktreePath || workspace.path;

  const cwdRef = useRef(cwd);
  const threadIdRef = useRef(thread.id);
  const activeRef = useRef(active);
  const selectedFileRef = useRef(selectedFile);
  const reviewingStagedCommitRef = useRef(reviewingStagedCommit);
  const statusSeqRef = useRef(0);
  const diffSeqRef = useRef(0);
  const stagedDiffSeqRef = useRef(0);
  const stagingSeqRef = useRef(0);
  const commitSeqRef = useRef(0);
  const worktreeSeqRef = useRef(0);
  const loadingRef = useRef(false);
  const loadingDiffRef = useRef(false);
  const loadingStagedCommitDiffRef = useRef(false);
  const stagingBusyRef = useRef(false);
  const committingRef = useRef(false);
  const worktreeBusyRef = useRef(false);
  const displayedCommitReviewRef = useRef<DisplayedCommitReview | null>(displayedCommitReview);
  const stagedCommitDiffErrorRef = useRef<string | null>(stagedCommitDiffError);
  const clearingSessionKeysRef = useRef<Set<string>>(new Set());
  const clearSessionEpochRef = useRef(0);
  const needsRefreshRef = useRef(false);
  const prevCwdRef = useRef<string | null>(null);
  const prevRefreshSignalRef = useRef(refreshSignal);
  const skipSelfRefreshCountRef = useRef(0);
  const selfRefreshResetTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  cwdRef.current = cwd;
  threadIdRef.current = thread.id;
  activeRef.current = active;
  selectedFileRef.current = selectedFile;
  reviewingStagedCommitRef.current = reviewingStagedCommit;
  loadingRef.current = loading;
  loadingDiffRef.current = loadingDiff;
  loadingStagedCommitDiffRef.current = loadingStagedCommitDiff;
  displayedCommitReviewRef.current = displayedCommitReview;
  stagedCommitDiffErrorRef.current = stagedCommitDiffError;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      statusSeqRef.current += 1;
      diffSeqRef.current += 1;
      stagedDiffSeqRef.current += 1;
      stagingSeqRef.current += 1;
      commitSeqRef.current += 1;
      clearSessionEpochRef.current += 1;
      clearingSessionKeysRef.current.clear();
      if (selfRefreshResetTimerRef.current !== null) {
        window.clearTimeout(selfRefreshResetTimerRef.current);
        selfRefreshResetTimerRef.current = null;
      }
      invalidateSingleFlightSeq(worktreeBusyRef, worktreeSeqRef);
    };
  }, []);

  useEffect(() => {
    clearSessionEpochRef.current += 1;
    clearingSessionKeysRef.current.clear();
    setClearingSessionKeys({});
  }, [cwd, thread.id]);

  const notifyParentGitChanged = useCallback(() => {
    if (!onGitChanged) return;
    skipSelfRefreshCountRef.current += 1;
    if (selfRefreshResetTimerRef.current !== null) {
      window.clearTimeout(selfRefreshResetTimerRef.current);
    }
    selfRefreshResetTimerRef.current = window.setTimeout(() => {
      selfRefreshResetTimerRef.current = null;
      skipSelfRefreshCountRef.current = 0;
    }, 250);
    onGitChanged();
  }, [onGitChanged]);

  const handleClearSessionClick = useCallback(
    async (sessionKey: string, agentId: AgentId, memberId?: string) => {
      if (clearingSessionKeysRef.current.has(sessionKey)) return;
      clearingSessionKeysRef.current.add(sessionKey);
      const epoch = clearSessionEpochRef.current;
      const targetCwd = cwdRef.current;
      const targetThreadId = threadIdRef.current;
      setClearingSessionKeys((prev) => ({ ...prev, [sessionKey]: true }));
      try {
        await onClearSession(agentId, memberId);
      } catch (error) {
        if (
          mountedRef.current &&
          clearSessionEpochRef.current === epoch &&
          cwdRef.current === targetCwd &&
          threadIdRef.current === targetThreadId
        ) {
          setActionError(formatGitError(error, "重置上下文失败"));
        }
      } finally {
        if (clearSessionEpochRef.current === epoch) {
          clearingSessionKeysRef.current.delete(sessionKey);
          if (mountedRef.current) {
            setClearingSessionKeys((prev) => {
              if (!prev[sessionKey]) return prev;
              const next = { ...prev };
              delete next[sessionKey];
              return next;
            });
          }
        }
      }
    },
    [onClearSession],
  );

  const fetchDiff = useCallback(
    async (
      targetCwd: string,
      filePath: string | undefined,
      staged: boolean,
      clearExisting: boolean,
    ) => {
      if (!api) return;
      const seq = ++diffSeqRef.current;
      if (clearExisting) {
        setDiffText("");
        setSelectedRange(null);
      }
      loadingDiffRef.current = true;
      setLoadingDiff(true);
      try {
        const nextDiff = await api.getGitDiff(targetCwd, filePath, staged);
        if (!mountedRef.current || diffSeqRef.current !== seq || cwdRef.current !== targetCwd) {
          return;
        }
        setDiffText(nextDiff);
      } catch (error) {
        if (!mountedRef.current || diffSeqRef.current !== seq || cwdRef.current !== targetCwd) {
          return;
        }
        setDiffText("");
        setActionError(formatGitError(error, "读取 Diff 失败"));
      } finally {
        if (mountedRef.current && diffSeqRef.current === seq) {
          loadingDiffRef.current = false;
          setLoadingDiff(false);
        }
      }
    },
    [api],
  );

  const reconcileSelectionWithStatus = useCallback(
    (next: GitStatusSnapshot, targetCwd: string) => {
      if (reviewingStagedCommitRef.current) {
        const guard = resolveGitCommitGuard(next);
        if (!next.isGitRepo || guard.stagedCount === 0) {
          diffSeqRef.current += 1;
          reviewingStagedCommitRef.current = false;
          loadingDiffRef.current = false;
          setReviewingStagedCommit(false);
          setDiffText("");
          setSelectedRange(null);
          setLoadingDiff(false);
          return;
        }
        if (typeof next.commitStagedDiff === "string") {
          diffSeqRef.current += 1;
          loadingDiffRef.current = false;
          setDiffText(next.commitStagedDiff);
          setSelectedRange(null);
          setLoadingDiff(false);
          return;
        }
        void fetchDiff(targetCwd, undefined, true, true);
        return;
      }

      const current = selectedFileRef.current;
      if (!current) return;

      if (!next.isGitRepo) {
        diffSeqRef.current += 1;
        selectedFileRef.current = null;
        loadingDiffRef.current = false;
        setSelectedFile(null);
        setDiffText("");
        setSelectedRange(null);
        setLoadingDiff(false);
        return;
      }

      const match = next.files.find((item) => item.path === current.path);
      if (!match) {
        diffSeqRef.current += 1;
        selectedFileRef.current = null;
        loadingDiffRef.current = false;
        setSelectedFile(null);
        setDiffText("");
        setSelectedRange(null);
        setLoadingDiff(false);
        return;
      }

      // Resolve effective staged/unstaged side if the file transitioned between index & worktree
      let nextStaged = current.staged;
      if (nextStaged && !match.staged) {
        nextStaged = false;
      } else if (!nextStaged && !match.unstaged && match.staged) {
        nextStaged = true;
      }

      const sideChanged = nextStaged !== current.staged;
      if (sideChanged) {
        const updated = { path: match.path, staged: nextStaged };
        selectedFileRef.current = updated;
        setSelectedFile(updated);
      }
      void fetchDiff(targetCwd, match.path, nextStaged, sideChanged);
    },
    [fetchDiff],
  );

  const loadStatus = useCallback(async () => {
    if (!api || !cwd) return;
    const targetCwd = cwd;
    const seq = ++statusSeqRef.current;
    loadingRef.current = true;
    setLoading(true);
    try {
      const next = await api.getGitStatus(targetCwd);
      if (!mountedRef.current || statusSeqRef.current !== seq || cwdRef.current !== targetCwd) {
        return;
      }
      setStatus(next);
      setActionError(null);
      reconcileSelectionWithStatus(next, targetCwd);
    } catch (error) {
      if (!mountedRef.current || statusSeqRef.current !== seq || cwdRef.current !== targetCwd) {
        return;
      }
      const errMsg = formatGitError(error, "获取 Git 状态失败");
      displayedCommitReviewRef.current = null;
      stagedCommitDiffErrorRef.current = errMsg;
      setDisplayedCommitReview(null);
      setStagedCommitDiffError(errMsg);
      setActionError(errMsg);
    } finally {
      if (mountedRef.current && statusSeqRef.current === seq) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, [api, cwd, reconcileSelectionWithStatus]);

  // Reset state cleanly on workspace / worktree switch; preserve selection on refreshSignal
  useEffect(() => {
    const cwdChanged = prevCwdRef.current !== cwd;
    const signalChanged = prevRefreshSignalRef.current !== refreshSignal;
    prevCwdRef.current = cwd;
    prevRefreshSignalRef.current = refreshSignal;

    const decision = consumeGitPanelRefreshDecision({
      cwdChanged,
      signalChanged,
      pendingSelfSignals: skipSelfRefreshCountRef.current,
    });
    skipSelfRefreshCountRef.current = decision.nextPendingSelfSignals;
    if (decision.nextPendingSelfSignals === 0 && selfRefreshResetTimerRef.current !== null) {
      window.clearTimeout(selfRefreshResetTimerRef.current);
      selfRefreshResetTimerRef.current = null;
    }

    if (cwdChanged) {
      statusSeqRef.current += 1;
      diffSeqRef.current += 1;
      stagedDiffSeqRef.current += 1;
      stagingSeqRef.current += 1;
      commitSeqRef.current += 1;
      selectedFileRef.current = null;
      reviewingStagedCommitRef.current = false;
      displayedCommitReviewRef.current = null;
      stagedCommitDiffErrorRef.current = null;
      loadingStagedCommitDiffRef.current = false;
      setStatus(null);
      setSelectedFile(null);
      setReviewingStagedCommit(false);
      setDisplayedCommitReview(null);
      setStagedCommitDiffError(null);
      setLoadingStagedCommitDiff(false);
      setDiffText("");
      loadingDiffRef.current = false;
      setLoadingDiff(false);
      setSelectedRange(null);
      setCommitMessage("");
      setCommitFeedback(null);
      setActionError(null);
      setStagingBusy(false);
      stagingBusyRef.current = false;
      setCommitting(false);
      committingRef.current = false;
      invalidateSingleFlightSeq(worktreeBusyRef, worktreeSeqRef);
      setWorktreeBusy(false);
    } else if (!decision.shouldReload) {
      return;
    }

    if (!activeRef.current) {
      needsRefreshRef.current = true;
      return;
    }

    needsRefreshRef.current = false;
    void loadStatus();
  }, [cwd, refreshSignal, loadStatus]);

  const runWorktreeAction = useCallback(
    async (action: () => Promise<void>, fallbackError: string) => {
      const seq = beginSingleFlightSeq(worktreeBusyRef, worktreeSeqRef);
      if (seq === null) return;
      const targetCwd = cwd;
      setWorktreeBusy(true);
      setActionError(null);
      try {
        await action();
      } catch (error) {
        if (
          mountedRef.current &&
          worktreeSeqRef.current === seq &&
          cwdRef.current === targetCwd
        ) {
          setActionError(formatGitError(error, fallbackError));
        }
      } finally {
        if (finishSingleFlightSeq(worktreeBusyRef, worktreeSeqRef, seq) && mountedRef.current) {
          setWorktreeBusy(false);
        }
      }
    },
    [cwd],
  );

  // Refresh when tab becomes visible after a deferred refreshSignal or workspace switch
  useEffect(() => {
    if (active && needsRefreshRef.current) {
      needsRefreshRef.current = false;
      void loadStatus();
    }
  }, [active, loadStatus]);

  const handleSelectFile = (file: GitFileChange) => {
    if (!api) return;
    setActionError(null);
    reviewingStagedCommitRef.current = false;
    setReviewingStagedCommit(false);
    const useStaged = file.staged && !file.unstaged;
    const isSameSelection =
      selectedFileRef.current?.path === file.path && selectedFileRef.current?.staged === useStaged;
    const nextSel = { path: file.path, staged: useStaged };
    selectedFileRef.current = nextSel;
    setSelectedFile(nextSel);
    setSelectedRange(null);
    void fetchDiff(cwd, file.path, useStaged, !isSameSelection);
  };

  const handleReviewStagedCommitDiff = () => {
    if (!api) return;
    setActionError(null);
    selectedFileRef.current = null;
    setSelectedFile(null);
    reviewingStagedCommitRef.current = true;
    setReviewingStagedCommit(true);
    setSelectedRange(null);
    const activeReview = status?.commitReview;
    if (
      displayedCommitReview &&
      activeReview &&
      displayedCommitReview.key === buildCommitReviewKey(activeReview)
    ) {
      diffSeqRef.current += 1;
      loadingDiffRef.current = false;
      setLoadingDiff(false);
      setDiffText(displayedCommitReview.diff);
      return;
    }
    if (typeof status?.commitStagedDiff === "string") {
      diffSeqRef.current += 1;
      loadingDiffRef.current = false;
      setLoadingDiff(false);
      setDiffText(status.commitStagedDiff);
      return;
    }
    void fetchDiff(cwd, undefined, true, true);
  };

  const handleSwitchSelectedSide = (nextStaged: boolean) => {
    if (!selectedFile || selectedFile.staged === nextStaged) return;
    const updated = { path: selectedFile.path, staged: nextStaged };
    selectedFileRef.current = updated;
    setSelectedFile(updated);
    setSelectedRange(null);
    void fetchDiff(cwd, selectedFile.path, nextStaged, true);
  };

  const handleToggleStage = async (file: GitFileChange) => {
    if (!api || stagingBusyRef.current) return;
    const targetCwd = cwd;
    const seq = ++statusSeqRef.current;
    const stageSeq = ++stagingSeqRef.current;
    stagingBusyRef.current = true;
    setStagingBusy(true);
    setActionError(null);
    try {
      const next =
        file.staged && !file.unstaged
          ? await api.unstageFile(targetCwd, file.path)
          : await api.stageFile(targetCwd, file.path);
      if (!mountedRef.current || cwdRef.current !== targetCwd || statusSeqRef.current !== seq) {
        return;
      }
      setStatus(next);
      reconcileSelectionWithStatus(next, targetCwd);
      notifyParentGitChanged();
    } catch (error) {
      if (mountedRef.current && cwdRef.current === targetCwd && stagingSeqRef.current === stageSeq) {
        setActionError(
          formatGitError(
            error,
            file.staged && !file.unstaged ? `取消暂存 ${file.path} 失败` : `暂存 ${file.path} 失败`,
          ),
        );
      }
    } finally {
      if (cwdRef.current === targetCwd && stagingSeqRef.current === stageSeq) {
        stagingBusyRef.current = false;
        if (mountedRef.current) {
          setStagingBusy(false);
        }
      }
    }
  };

  const handleStageAll = async () => {
    if (!api || stagingBusyRef.current) return;
    const targetCwd = cwd;
    const seq = ++statusSeqRef.current;
    const stageSeq = ++stagingSeqRef.current;
    stagingBusyRef.current = true;
    setStagingBusy(true);
    setActionError(null);
    try {
      const next = await api.stageAll(targetCwd);
      if (!mountedRef.current || cwdRef.current !== targetCwd || statusSeqRef.current !== seq) {
        return;
      }
      setStatus(next);
      reconcileSelectionWithStatus(next, targetCwd);
      notifyParentGitChanged();
    } catch (error) {
      if (mountedRef.current && cwdRef.current === targetCwd && stagingSeqRef.current === stageSeq) {
        setActionError(formatGitError(error, "全部暂存失败"));
      }
    } finally {
      if (cwdRef.current === targetCwd && stagingSeqRef.current === stageSeq) {
        stagingBusyRef.current = false;
        if (mountedRef.current) {
          setStagingBusy(false);
        }
      }
    }
  };

  const commitGuard = useMemo(() => resolveGitCommitGuard(status), [status]);
  const currentReviewKey = useMemo(
    () => buildCommitReviewKey(status?.commitReview),
    [status?.commitReview],
  );

  // Bind the displayed staged commit preview strictly to the full immutable review key
  // (worktreeRoot, branch, headSha, baseTreeSha, indexTreeSha, scopePrefix, stagedPaths).
  // Any HEAD/branch/index/scope change immediately invalidates stale previews.
  useEffect(() => {
    if (
      !status?.isGitRepo ||
      !status.commitReview ||
      commitGuard.stagedCount === 0 ||
      commitGuard.outsideStagedPaths.length > 0
    ) {
      stagedDiffSeqRef.current += 1;
      displayedCommitReviewRef.current = null;
      stagedCommitDiffErrorRef.current = null;
      loadingStagedCommitDiffRef.current = false;
      setDisplayedCommitReview(null);
      setStagedCommitDiffError(null);
      setLoadingStagedCommitDiff(false);
      return;
    }

    const targetReview = status.commitReview;
    const targetKey = currentReviewKey;

    if (typeof status.commitStagedDiff === "string") {
      stagedDiffSeqRef.current += 1;
      const nextDisplayed: DisplayedCommitReview = {
        key: targetKey,
        token: targetReview,
        diff: status.commitStagedDiff,
      };
      displayedCommitReviewRef.current = nextDisplayed;
      stagedCommitDiffErrorRef.current = null;
      loadingStagedCommitDiffRef.current = false;
      setDisplayedCommitReview(nextDisplayed);
      setStagedCommitDiffError(null);
      setLoadingStagedCommitDiff(false);
      return;
    }

    if (!api || !cwd) return;

    // Invalidate any stale preview immediately before fetching the new snapshot diff
    const targetCwd = cwd;
    const seq = ++stagedDiffSeqRef.current;
    displayedCommitReviewRef.current = null;
    stagedCommitDiffErrorRef.current = null;
    loadingStagedCommitDiffRef.current = true;
    setDisplayedCommitReview(null);
    setStagedCommitDiffError(null);
    setLoadingStagedCommitDiff(true);

    const diffPromise =
      targetReview.baseTreeSha && targetReview.indexTreeSha && typeof api.getCheckpointDiff === "function"
        ? api.getCheckpointDiff(targetCwd, targetReview.baseTreeSha, targetReview.indexTreeSha)
        : api.getGitDiff(targetCwd, undefined, true);

    void diffPromise
      .then((nextDiff) => {
        if (!mountedRef.current || stagedDiffSeqRef.current !== seq || cwdRef.current !== targetCwd) {
          return;
        }
        const nextDisplayed: DisplayedCommitReview = {
          key: targetKey,
          token: targetReview,
          diff: nextDiff,
        };
        displayedCommitReviewRef.current = nextDisplayed;
        stagedCommitDiffErrorRef.current = null;
        setDisplayedCommitReview(nextDisplayed);
        setStagedCommitDiffError(null);
      })
      .catch((error) => {
        if (!mountedRef.current || stagedDiffSeqRef.current !== seq || cwdRef.current !== targetCwd) {
          return;
        }
        const errMsg = formatGitError(error, "加载即将提交的暂存差异失败");
        displayedCommitReviewRef.current = null;
        stagedCommitDiffErrorRef.current = errMsg;
        setDisplayedCommitReview(null);
        setStagedCommitDiffError(errMsg);
      })
      .finally(() => {
        if (mountedRef.current && stagedDiffSeqRef.current === seq) {
          loadingStagedCommitDiffRef.current = false;
          setLoadingStagedCommitDiff(false);
        }
      });
  }, [
    api,
    cwd,
    status?.isGitRepo,
    status?.commitReview,
    status?.commitStagedDiff,
    commitGuard.stagedCount,
    commitGuard.outsideStagedPaths.length,
    currentReviewKey,
  ]);

  const displayedReviewMatches = Boolean(
    displayedCommitReview && currentReviewKey && displayedCommitReview.key === currentReviewKey,
  );
  const isReviewBusy =
    loading ||
    stagingBusy ||
    loadingStagedCommitDiff ||
    (reviewingStagedCommit && loadingDiff);
  const canCommitNow = Boolean(
    commitGuard.canCommit &&
      !committing &&
      !isReviewBusy &&
      !stagedCommitDiffError &&
      displayedReviewMatches,
  );

  const handleCommit = async () => {
    const trimmed = commitMessage.trim();
    if (!api || !trimmed || committingRef.current) return;
    const liveReviewBusy =
      loadingRef.current ||
      stagingBusyRef.current ||
      loadingStagedCommitDiffRef.current ||
      (reviewingStagedCommitRef.current && loadingDiffRef.current);
    const targetCwd = cwd;
    const commitSeq = ++commitSeqRef.current;
    committingRef.current = true;
    setCommitting(true);
    setCommitFeedback(null);
    setActionError(null);
    try {
      const outcome = await executeGitPanelCommit({
        cwd: targetCwd,
        message: trimmed,
        status,
        displayedReview: displayedCommitReviewRef.current,
        isReviewLoading: liveReviewBusy,
        reviewError: stagedCommitDiffErrorRef.current,
        commitGit: api.commitGit,
      });
      if (!mountedRef.current || cwdRef.current !== targetCwd || commitSeqRef.current !== commitSeq) {
        return;
      }
      if (outcome.ok) {
        setCommitMessage("");
      }
      setCommitFeedback(outcome.feedback);
      if (outcome.shouldReloadStatus) {
        await loadStatus();
      }
      if (outcome.ok) {
        notifyParentGitChanged();
      }
    } catch (error) {
      if (mountedRef.current && cwdRef.current === targetCwd && commitSeqRef.current === commitSeq) {
        setCommitFeedback({
          kind: "error",
          text: formatGitError(error, "提交失败"),
        });
      }
    } finally {
      if (cwdRef.current === targetCwd && commitSeqRef.current === commitSeq) {
        committingRef.current = false;
        if (mountedRef.current) {
          setCommitting(false);
        }
      }
    }
  };

  const allDiffLines = useMemo(
    () => (diffText ? diffText.split(/\r?\n/) : []),
    [diffText],
  );
  const diffTruncated = allDiffLines.length > MAX_DIFF_RENDER_LINES;
  const visibleDiffLines = useMemo(
    () => (diffTruncated ? allDiffLines.slice(0, MAX_DIFF_RENDER_LINES) : allDiffLines),
    [allDiffLines, diffTruncated],
  );

  const selectedFileMeta = useMemo(
    () => (selectedFile && status ? status.files.find((f) => f.path === selectedFile.path) ?? null : null),
    [selectedFile, status],
  );

  const handleLineClick = (index: number, shiftKey: boolean) => {
    if (!onQuoteDiff) return;
    if (shiftKey && selectedRange) {
      setSelectedRange({
        start: Math.min(selectedRange.start, index),
        end: Math.max(selectedRange.end, index),
      });
    } else if (selectedRange && selectedRange.start === index && selectedRange.end === index) {
      setSelectedRange(null);
    } else {
      setSelectedRange({ start: index, end: index });
    }
  };

  const handleQuoteCurrentDiff = () => {
    if (!onQuoteDiff || !diffText) return;
    const label = selectedFile
      ? `#${selectedFile.path}`
      : reviewingStagedCommit
        ? "即将提交的暂存改动"
        : "";
    if (!label) return;
    const snippet = selectedRange
      ? visibleDiffLines.slice(selectedRange.start, selectedRange.end + 1).join("\n")
      : diffText.slice(0, 3000);
    onQuoteDiff(
      `关于 ${label} 的以下改动：\n\`\`\`diff\n${snippet}\n\`\`\`\n请帮我检查并调整：`,
    );
  };

  const body = (
    <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
      {!embedded && (
        <div className="rounded-xl border border-zinc-200/80 bg-white p-3 shadow-card">
          <div className="mb-2 text-[11px] font-medium text-zinc-400">独立会话上下文</div>
          <div className="space-y-1.5">
            {thread.memberSessionIds && Object.keys(thread.memberSessionIds).length > 0
              ? Object.entries(thread.memberSessionIds).map(([participantKey, sid]) => {
                  const agentPart = participantKey.split("::")[0] as AgentId;
                  const modelPart = participantKey.split("::").slice(1).join("::");
                  const cleanModel = modelPart.includes("::")
                    ? modelPart.split("::").slice(1).join("::")
                    : modelPart;
                  const label = cleanModel || AGENT_DESCRIPTORS[agentPart]?.shortName || participantKey;
                  return (
                    <div
                      key={participantKey}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate font-mono text-zinc-700" title={participantKey}>
                        @{label}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="max-w-28 truncate font-mono text-[10px] text-zinc-400" title={sid}>
                          {sid}
                        </span>
                        <button
                          type="button"
                          disabled={Boolean(clearingSessionKeys[participantKey])}
                          onClick={() =>
                            void handleClearSessionClick(participantKey, agentPart, participantKey)
                          }
                          title="重置此模型上下文"
                          className="rounded-md p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
                        >
                          <RotateCcw
                            className={cn(
                              "h-3 w-3",
                              clearingSessionKeys[participantKey] && "animate-spin",
                            )}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })
              : AGENT_ORDER.map((agentId) => {
                  const desc = AGENT_DESCRIPTORS[agentId];
                  const sid = thread.providerSessionIds[agentId];
                  return (
                    <div key={agentId} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-zinc-700">{desc.shortName}</span>
                      {sid ? (
                        <div className="flex items-center gap-1.5">
                          <span className="max-w-32 truncate font-mono text-[10px] text-zinc-400" title={sid}>
                            {sid}
                          </span>
                          <button
                            type="button"
                            disabled={Boolean(clearingSessionKeys[agentId])}
                            onClick={() => void handleClearSessionClick(agentId, agentId)}
                            title="重置上下文"
                            className="rounded-md p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
                          >
                            <RotateCcw
                              className={cn(
                                "h-3 w-3",
                                clearingSessionKeys[agentId] && "animate-spin",
                              )}
                            />
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-zinc-300">未建立</span>
                      )}
                    </div>
                  );
                })}
          </div>
        </div>
      )}

      {thread.worktreeBranch &&
        (() => {
          const hasWorktreeBaseBinding = Boolean(
            thread.worktreeBaseBranch || thread.worktreeBaseHead,
          );
          const assistantTurns = thread.turns.filter((item) => item.role === "assistant");
          const latestAssistant = assistantTurns[assistantTurns.length - 1];
          const latestAssistantIncomplete = Boolean(
            latestAssistant && latestAssistant.status !== "completed",
          );
          const canOneClickMerge = hasWorktreeBaseBinding && !latestAssistantIncomplete;
          const mergeBlockedHint = !hasWorktreeBaseBinding
            ? "旧版隔离分支未记录原目标分支，为防误合已禁用一键合入；你仍可在下方查看 Diff 后手工合入。"
            : latestAssistant?.status === "aborted"
              ? "最近一轮执行已中止，不支持一键合入；可查看下方 Diff 或完成一轮执行后再合入。"
              : latestAssistant?.status === "error"
                ? "最近一轮执行失败，不支持一键合入；可查看下方 Diff 或修复并完成执行后再合入。"
                : latestAssistant?.status === "running"
                  ? "当前会话仍在执行中，完成后方可一键合入。"
                  : undefined;

          return (
            <div className="rounded-xl border border-brand-100 bg-brand-50/40 p-3 shadow-card">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <GitMerge className="h-3.5 w-3.5 shrink-0 text-brand-600" />
                  <span className="truncate font-mono text-xs font-semibold text-zinc-900">
                    Worktree: {thread.worktreeBranch}
                  </span>
                </div>
                <span className="shrink-0 rounded-full bg-brand-100/70 px-2 py-0.5 text-[10px] font-medium text-brand-700">
                  {thread.worktreeBaseBranch ? `目标: ${thread.worktreeBaseBranch}` : "隔离分支"}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                {mergeBlockedHint ??
                  `本会话的修改在独立目录执行，不影响主工作区。提交改动后可一键合并回${
                    thread.worktreeBaseBranch ? `原分支 ${thread.worktreeBaseBranch}` : "主分支"
                  }。`}
              </p>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {onMergeWorktree && canOneClickMerge && (
                  <button
                    type="button"
                    disabled={worktreeBusy}
                    onClick={() =>
                      void runWorktreeAction(
                        () => onMergeWorktree(thread.id),
                        "合并 Worktree 失败",
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
                  >
                    <GitMerge className="h-3 w-3" />
                    <span>
                      {thread.worktreeBaseBranch
                        ? `合并回 ${thread.worktreeBaseBranch}`
                        : "合并回主分支"}
                    </span>
                  </button>
                )}
                {onMergeWorktree && !canOneClickMerge && (
                  <span
                    title={mergeBlockedHint}
                    className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1 text-[11px] text-zinc-500"
                  >
                    <span>{!hasWorktreeBaseBinding ? "旧版分支 · 仅看 Diff" : "未完成 · 仅看 Diff"}</span>
                  </span>
                )}
                {onRemoveWorktree && (
                  <button
                    type="button"
                    disabled={worktreeBusy}
                    onClick={() =>
                      void runWorktreeAction(
                        () => onRemoveWorktree({ threadId: thread.id }),
                        "清理 Worktree 失败",
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>清理 Worktree</span>
                  </button>
                )}
              </div>
            </div>
          );
        })()}

      {actionError && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-[11.5px] leading-relaxed text-rose-700 shadow-card">
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span className="break-words">{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            title="关闭提示"
            className="shrink-0 rounded p-0.5 text-rose-400 transition hover:bg-rose-100 hover:text-rose-700"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {!status && loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-zinc-200/80 bg-white p-4 text-xs text-zinc-400 shadow-card">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500" />
          <span>正在检查 Git 状态…</span>
        </div>
      ) : !status && actionError ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 bg-white p-4 text-xs text-zinc-500 shadow-card">
          <span>无法加载 Git 状态，请重试。</span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadStatus()}
            className="shrink-0 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-45"
          >
            重试
          </button>
        </div>
      ) : !status || !status.isGitRepo ? (
        <div className="rounded-xl border border-zinc-200/80 bg-white p-4 text-xs text-zinc-500 shadow-card">
          {status?.error ? (
            <div className="space-y-1.5">
              <div className="font-medium text-rose-600">读取 Git 状态失败</div>
              <div className="break-words font-mono text-[11px] text-zinc-500">{status.error}</div>
            </div>
          ) : (
            "当前目录不是 Git 仓库。"
          )}
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-zinc-200/80 bg-white p-3 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <span className="truncate font-mono text-xs font-semibold text-zinc-900">
                  {status.branch}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-[11px] text-zinc-400">{status.files.length} 个变更</span>
                {embedded && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadStatus()}
                    title="刷新 Git 状态"
                    className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-45"
                  >
                    <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
                  </button>
                )}
              </div>
            </div>
            {status.headSummary && (
              <div className="mt-1 truncate font-mono text-[11px] text-zinc-400" title={status.headSummary}>
                {status.headSummary}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[11px] font-medium text-zinc-500">变更文件</span>
              {status.files.length > 0 && (
                <button
                  type="button"
                  disabled={stagingBusy}
                  onClick={() => void handleStageAll()}
                  className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-600 transition hover:bg-brand-50 hover:text-brand-700 disabled:opacity-45"
                >
                  全部暂存
                </button>
              )}
            </div>

            {status.files.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-200 bg-white/70 px-3.5 py-3 text-xs text-zinc-400">
                工作区干净，暂无未提交改动。
              </div>
            ) : (
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {status.files.map((file) => {
                  const selected = selectedFile?.path === file.path;
                  return (
                    <div
                      key={file.path}
                      onClick={() => handleSelectFile(file)}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition",
                        selected
                          ? "border-brand-200 bg-brand-50/70 text-zinc-900 shadow-card"
                          : "border-zinc-200/70 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50/60 hover:text-zinc-900",
                      )}
                    >
                      <span
                        className="min-w-0 flex-1 truncate whitespace-pre font-mono text-[11.5px]"
                        title={file.path}
                      >
                        {file.path}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold",
                            statusCodeClass(
                              file.untracked ? "U" : `${file.indexStatus}${file.worktreeStatus}`.trim(),
                            ),
                          )}
                        >
                          {file.untracked ? "U" : `${file.indexStatus}${file.worktreeStatus}`.trim()}
                        </span>
                        <button
                          type="button"
                          disabled={stagingBusy}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleToggleStage(file);
                          }}
                          title={file.staged && !file.unstaged ? "取消暂存" : "暂存"}
                          className="rounded-md p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
                        >
                          {file.staged && !file.unstaged ? (
                            <Minus className="h-3.5 w-3.5" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {(selectedFile || reviewingStagedCommit) && (
            <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white shadow-card">
              <div className="flex items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/60 px-3 py-1.5 text-[11px] text-zinc-700">
                <span
                  className="min-w-0 truncate whitespace-pre font-mono"
                  title={selectedFile ? selectedFile.path : "即将提交的全部暂存差异"}
                >
                  {selectedFile
                    ? selectedFile.path
                    : `即将提交的暂存差异（${commitGuard.stagedCount} 个文件）`}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {selectedFile && onOpenFile && (
                    <button
                      type="button"
                      onClick={() => onOpenFile(selectedFile.path)}
                      title="在内置文件预览器中打开完整文件"
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-600 transition hover:border-zinc-300 hover:text-zinc-950"
                    >
                      <FileCode2 className="h-2.5 w-2.5" />
                      <span>查看文件</span>
                    </button>
                  )}
                  {onQuoteDiff && diffText && (
                    <button
                      type="button"
                      onClick={handleQuoteCurrentDiff}
                      title="点击或 Shift+点击选中 Diff 行，发送到输入框提问"
                      className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-0.5 text-[10.5px] font-medium text-brand-700 ring-1 ring-inset ring-brand-100 transition hover:bg-brand-100"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      <span>
                        {selectedRange
                          ? `引用选中 ${selectedRange.end - selectedRange.start + 1} 行`
                          : "引用 Diff 提问"}
                      </span>
                    </button>
                  )}
                  {selectedFile && selectedFileMeta?.staged && selectedFileMeta?.unstaged ? (
                    <div className="inline-flex items-center rounded-md bg-zinc-200/60 p-0.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => handleSwitchSelectedSide(false)}
                        className={cn(
                          "rounded px-1.5 py-0.5 font-medium transition",
                          !selectedFile.staged
                            ? "bg-white text-zinc-900 shadow-card"
                            : "text-zinc-500 hover:text-zinc-800",
                        )}
                      >
                        工作区
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchSelectedSide(true)}
                        className={cn(
                          "rounded px-1.5 py-0.5 font-medium transition",
                          selectedFile.staged
                            ? "bg-white text-zinc-900 shadow-card"
                            : "text-zinc-500 hover:text-zinc-800",
                        )}
                      >
                        已暂存
                      </button>
                    </div>
                  ) : (
                    <span className="text-[10px] text-zinc-400">
                      {reviewingStagedCommit || selectedFile?.staged ? "已暂存" : "工作区"}
                    </span>
                  )}
                </div>
              </div>
              <div className="max-h-96 overflow-auto py-2">
                {loadingDiff && visibleDiffLines.length === 0 ? (
                  <div className="flex items-center gap-1.5 px-3 py-2 text-xs text-zinc-400">
                    <Loader2 className="h-3 w-3 animate-spin text-brand-500" />
                    <span>正在加载差异…</span>
                  </div>
                ) : visibleDiffLines.length > 0 ? (
                  <>
                    {visibleDiffLines.map((line, index) => {
                      const isSelected =
                        selectedRange !== null &&
                        index >= selectedRange.start &&
                        index <= selectedRange.end;
                      let styleClass = "border-l-2 border-l-transparent text-zinc-600";
                      if (line.startsWith("+") && !line.startsWith("+++")) {
                        styleClass = "border-l-2 border-l-emerald-400 bg-emerald-50 text-emerald-800";
                      } else if (line.startsWith("-") && !line.startsWith("---")) {
                        styleClass = "border-l-2 border-l-rose-300 bg-rose-50 text-rose-700";
                      } else if (line.startsWith("@@")) {
                        styleClass =
                          "border-l-2 border-l-brand-200 bg-brand-50/60 font-medium text-brand-700";
                      }
                      return (
                        <div
                          key={index}
                          onClick={(event) => handleLineClick(index, event.shiftKey)}
                          className={cn(
                            "cursor-pointer px-2.5 font-mono text-[11px] leading-[1.6] whitespace-pre transition select-none",
                            isSelected
                              ? "border-l-2 border-l-brand-500 bg-brand-100/80 text-brand-900"
                              : styleClass,
                          )}
                        >
                          {line || " "}
                        </div>
                      );
                    })}
                    {diffTruncated && (
                      <div className="mt-1 border-t border-zinc-100 px-3 pt-2 text-center text-[11px] text-zinc-400">
                        Diff 较长（共 {allDiffLines.length} 行），仅展示前 {MAX_DIFF_RENDER_LINES} 行
                      </div>
                    )}
                  </>
                ) : (
                  <div className="px-3 py-2 text-xs text-zinc-400">无差异内容</div>
                )}
              </div>
            </div>
          )}

          <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-white p-3 shadow-card">
            {commitGuard.blockReason && (
              <div className="flex items-start justify-between gap-2 rounded-lg border border-amber-200/80 bg-amber-50/80 px-2.5 py-2 text-[11px] leading-relaxed text-amber-800">
                <div className="flex min-w-0 items-start gap-1.5">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span className="break-words">{commitGuard.blockReason}</span>
                </div>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadStatus()}
                  className="shrink-0 rounded-md border border-amber-300/80 bg-white px-2 py-0.5 text-[10.5px] font-medium text-amber-800 transition hover:bg-amber-100/60 disabled:opacity-45"
                >
                  刷新
                </button>
              </div>
            )}
            {commitGuard.stagedCount > 0 && (
              <div className="space-y-1.5 rounded-lg border border-zinc-200/70 bg-zinc-50/70 p-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-600">
                  <span className="font-medium">
                    即将提交的暂存改动（{commitGuard.stagedCount} 个文件）
                  </span>
                  <button
                    type="button"
                    onClick={handleReviewStagedCommitDiff}
                    className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-600 transition hover:bg-brand-50 hover:text-brand-700"
                  >
                    {reviewingStagedCommit ? "刷新全量差异" : "展开完整差异"}
                  </button>
                </div>
                {commitGuard.stagedPaths.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {commitGuard.stagedPaths.slice(0, 8).map((stagedPath) => (
                      <span
                        key={stagedPath}
                        className="rounded bg-white px-1.5 py-0.5 whitespace-pre font-mono text-[10px] text-zinc-700 ring-1 ring-inset ring-zinc-200/80"
                      >
                        {stagedPath}
                      </span>
                    ))}
                    {commitGuard.stagedPaths.length > 8 && (
                      <span className="px-1 py-0.5 text-[10px] text-zinc-400">
                        +{commitGuard.stagedPaths.length - 8} 项
                      </span>
                    )}
                  </div>
                )}
                {isReviewBusy ? (
                  <div className="flex items-center gap-1 text-[10.5px] text-zinc-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>正在同步即将提交的暂存差异…</span>
                  </div>
                ) : stagedCommitDiffError ? (
                  <div className="rounded-md border border-rose-200/80 bg-rose-50/70 px-2 py-1.5 text-[10.5px] text-rose-700">
                    暂存差异加载失败，已暂停提交：{stagedCommitDiffError}
                  </div>
                ) : displayedReviewMatches && displayedCommitReview?.diff ? (
                  <pre className="max-h-36 overflow-auto rounded-md border border-zinc-200/70 bg-white px-2 py-1.5 font-mono text-[10.5px] leading-relaxed text-zinc-700 whitespace-pre">
                    {displayedCommitReview.diff.split(/\r?\n/).slice(0, 80).join("\n")}
                  </pre>
                ) : null}
              </div>
            )}
            <input
              type="text"
              value={commitMessage}
              disabled={committing}
              onChange={(event) => {
                setCommitMessage(event.target.value);
                if (commitFeedback?.kind === "error") setCommitFeedback(null);
              }}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (
                  event.key === "Enter" &&
                  canCommitNow &&
                  commitMessage.trim()
                ) {
                  event.preventDefault();
                  void handleCommit();
                }
              }}
              placeholder="输入提交信息…"
              className="field w-full px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 disabled:opacity-60"
            />
            <div className="flex items-center justify-between gap-2">
              <span
                title={commitFeedback?.text}
                className={cn(
                  "min-w-0 flex-1 text-[11px]",
                  commitFeedback?.kind === "error"
                    ? "break-words text-rose-600"
                    : commitFeedback?.kind === "warning"
                      ? "break-words text-amber-700"
                      : commitFeedback?.kind === "success"
                        ? "truncate text-emerald-700"
                        : "truncate text-zinc-500",
                )}
              >
                {commitFeedback?.text ?? ""}
              </span>
              <button
                type="button"
                disabled={!canCommitNow || !commitMessage.trim()}
                onClick={() => void handleCommit()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
              >
                {committing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>{committing ? "提交中…" : "提交"}</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );

  if (embedded) {
    return <div className="flex min-h-0 flex-1 flex-col bg-zinc-50/60">{body}</div>;
  }

  return (
    <aside className="flex h-full w-88 shrink-0 flex-col overflow-hidden rounded-[14px] bg-zinc-50/60 shadow-panel">
      <div className="flex h-11 items-center justify-between border-b border-zinc-100 bg-white px-3.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-700">
          <GitBranch className="h-3.5 w-3.5 text-zinc-500" />
          <span>工作区与 Git</span>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void api?.openInFinder(cwd)}
            title="在访达中打开"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void api?.openInTerminal(cwd)}
            title="在终端中打开"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadStatus()}
            title="刷新"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-45"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>
      {body}
    </aside>
  );
}, areGitPanelPropsEqual);
