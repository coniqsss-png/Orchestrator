import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AtSign,
  Check,
  FileCode2,
  FileText,
  GitBranch,
  Globe,
  Layers,
  Network,
  RotateCcw,
  Save,
  Terminal,
  X,
} from "lucide-react";
import { buildMentionCatalog } from "../../shared/catalog";
import {
  AGENT_DESCRIPTORS,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type ImageAttachment,
  type PreviewWorkspaceState,
  type ReasoningEffort,
  type Thread,
  type Workspace,
} from "../../shared/types";
import type { VisualArtifact } from "../../shared/visualBlocks";
import { areWorkbenchPanelPropsEqual } from "../lib/renderMemo";
import { cn, formatCompactTokens } from "../lib/utils";
import { CanvasPanel } from "./CanvasPanel";
import { FileViewerPanel, type FileViewerOpenCommand } from "./FileViewerPanel";
import type { FileEditorSessions } from "../lib/fileEditorSessions";
import { GitPanel } from "./GitPanel";
import { ModelLogoAvatar, ModelLogoIcon } from "./ModelLogo";
import { PreviewPanel } from "./PreviewPanel";
import { TerminalPane } from "./TerminalPane";

export type WorkbenchTab = "files" | "canvas" | "preview" | "changes" | "terminal" | "context";

export interface WorkbenchPanelProps {
  activeTab: WorkbenchTab;
  workspace: Workspace;
  effectiveCwd: string;
  thread: Thread;
  detections: Record<AgentId, AgentDetection>;
  previewState: PreviewWorkspaceState | null;
  terminalOutput: string;
  terminalRunning: boolean;
  gitChangeCount: number;
  refreshSignal: number;
  fileOpenCommand?: FileViewerOpenCommand | null;
  editorSessions: FileEditorSessions;
  onFileOpenCommandConsumed: (id: number) => void;
  searchFocusSignal?: number;
  visualArtifacts?: VisualArtifact[];
  activeVisualId?: string | null;
  onSelectVisualId?: (id: string) => void;
  onSendVisualPrompt?: (prompt: string) => void;
  onFileSaved?: () => void;
  onChangeTab: (tab: WorkbenchTab) => void;
  onUpdatePreviewState: (state: PreviewWorkspaceState) => void;
  onTerminalStart: () => Promise<void>;
  onTerminalWrite: (data: string) => Promise<void>;
  onTerminalStop: () => Promise<void>;
  onTerminalClear: () => Promise<void>;
  onAttachScreenshot: (attachment: ImageAttachment) => void;
  onSendErrorToComposer: (prompt: string) => void;
  onQuoteFileRef: (text: string) => void;
  onOpenFileInViewer: (filePath: string) => void;
  onMentionHandle: (handle: string) => void;
  onChangeMemberEffort: (participantKey: string, effort: ReasoningEffort) => Promise<void>;
  onSaveWorkspaceRules: (rules: string, syncToAgentsMd: boolean) => Promise<void>;
  onClearSession: (agentId: AgentId, memberId?: string) => Promise<void>;
  onMergeWorktree: (threadId?: string) => Promise<void>;
  onRemoveWorktree: (options?: { force?: boolean; threadId?: string }) => Promise<void>;
  onClose: () => void;
}

const MIN_WORKBENCH_WIDTH = 360;
const MAX_WORKBENCH_WIDTH = 1040;
const MAX_WORKBENCH_VIEWPORT_RATIO = 0.68;
const EMPTY_VISUAL_ARTIFACTS: VisualArtifact[] = [];

function clampWorkbenchWidth(candidate: number): number {
  const viewportMax =
    typeof window !== "undefined"
      ? Math.max(MIN_WORKBENCH_WIDTH, Math.floor(window.innerWidth * MAX_WORKBENCH_VIEWPORT_RATIO))
      : MAX_WORKBENCH_WIDTH;
  const upper = Math.min(MAX_WORKBENCH_WIDTH, viewportMax);
  return Math.max(MIN_WORKBENCH_WIDTH, Math.min(upper, candidate));
}

function formatWorkbenchError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
  return cleaned || fallback;
}

export const WorkbenchPanel = memo(function WorkbenchPanel({
  activeTab,
  workspace,
  effectiveCwd,
  thread,
  detections,
  previewState,
  terminalOutput,
  terminalRunning,
  gitChangeCount,
  refreshSignal,
  fileOpenCommand,
  editorSessions,
  onFileOpenCommandConsumed,
  searchFocusSignal,
  visualArtifacts = EMPTY_VISUAL_ARTIFACTS,
  activeVisualId = null,
  onSelectVisualId,
  onSendVisualPrompt,
  onFileSaved,
  onChangeTab,
  onUpdatePreviewState,
  onTerminalStart,
  onTerminalWrite,
  onTerminalStop,
  onTerminalClear,
  onAttachScreenshot,
  onSendErrorToComposer,
  onQuoteFileRef,
  onOpenFileInViewer,
  onMentionHandle,
  onChangeMemberEffort,
  onSaveWorkspaceRules,
  onClearSession,
  onMergeWorktree,
  onRemoveWorktree,
  onClose,
}: WorkbenchPanelProps) {
  const [width, setWidth] = useState(() => clampWorkbenchWidth(580));
  const [resizing, setResizing] = useState(false);

  // Lazy-mount Canvas, Changes & Terminal tabs on first visit, then keep mounted so state persists across tab switches
  const [hasMountedCanvas, setHasMountedCanvas] = useState(() => activeTab === "canvas");
  const [hasMountedChanges, setHasMountedChanges] = useState(() => activeTab === "changes");
  const [hasMountedTerminal, setHasMountedTerminal] = useState(() => activeTab === "terminal");
  const [localVisualId, setLocalVisualId] = useState<string | null>(null);

  const [dirtyFileCount, setDirtyFileCount] = useState(0);

  const [rulesDraft, setRulesDraft] = useState(workspace.rules ?? "");
  const [rulesFileSource, setRulesFileSource] = useState<string | null>(null);
  const [savingRules, setSavingRules] = useState(false);
  const [rulesSavedTip, setRulesSavedTip] = useState(false);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);

  const asideRef = useRef<HTMLElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Partial<Record<WorkbenchTab, HTMLButtonElement | null>>>({});
  const [tabIndicator, setTabIndicator] = useState<{
    left: number;
    width: number;
    animated: boolean;
  } | null>(null);
  const liveWidthRef = useRef(width);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const rulesDirtyRef = useRef(false);
  const rulesDraftRef = useRef(rulesDraft);
  const workspaceRulesRef = useRef(workspace.rules);
  const workspaceIdRef = useRef(workspace.id);
  const threadIdRef = useRef(thread.id);
  const effectiveCwdRef = useRef(effectiveCwd);
  const savingRulesRef = useRef(false);
  const saveRulesSeqRef = useRef(0);
  const rulesSavedTimerRef = useRef<number | null>(null);
  const clearingSessionKeysRef = useRef<Set<string>>(new Set());
  const clearSessionEpochRef = useRef(0);
  const [clearingSessionKeys, setClearingSessionKeys] = useState<Record<string, boolean>>({});
  const mountedRef = useRef(true);

  liveWidthRef.current = width;
  rulesDraftRef.current = rulesDraft;
  workspaceRulesRef.current = workspace.rules;
  workspaceIdRef.current = workspace.id;
  threadIdRef.current = thread.id;
  effectiveCwdRef.current = effectiveCwd;

  const api = window.orchestrator;
  const previewRunning =
    previewState?.devStatus === "running" || previewState?.devStatus === "starting";

  const catalog = useMemo(() => buildMentionCatalog(detections), [detections]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearSessionEpochRef.current += 1;
      clearingSessionKeysRef.current.clear();
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      if (rulesSavedTimerRef.current !== null) {
        window.clearTimeout(rulesSavedTimerRef.current);
        rulesSavedTimerRef.current = null;
      }
    };
  }, []);

  // Clamp panel width when the window is resized smaller
  useEffect(() => {
    const onWindowResize = () => {
      setWidth((prev) => clampWorkbenchWidth(prev));
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);

  // Latch lazy-mounted tabs once visited
  useEffect(() => {
    if (activeTab === "canvas" && !hasMountedCanvas) {
      setHasMountedCanvas(true);
    } else if (activeTab === "changes" && !hasMountedChanges) {
      setHasMountedChanges(true);
    } else if (activeTab === "terminal" && !hasMountedTerminal) {
      setHasMountedTerminal(true);
    }
  }, [activeTab, hasMountedCanvas, hasMountedChanges, hasMountedTerminal]);

  useEffect(() => {
    clearSessionEpochRef.current += 1;
    clearingSessionKeysRef.current.clear();
    setClearingSessionKeys({});
    setContextError(null);
  }, [workspace.id, effectiveCwd, thread.id]);

  const handleClearParticipantSession = useCallback(
    async (agentId: AgentId, participantKey: string) => {
      if (clearingSessionKeysRef.current.has(participantKey)) return;
      clearingSessionKeysRef.current.add(participantKey);
      const epoch = clearSessionEpochRef.current;
      const targetWorkspaceId = workspace.id;
      const targetThreadId = thread.id;
      const targetCwd = effectiveCwd;
      setClearingSessionKeys((prev) => ({ ...prev, [participantKey]: true }));
      setContextError(null);
      try {
        await onClearSession(agentId, participantKey);
      } catch (error) {
        if (
          mountedRef.current &&
          clearSessionEpochRef.current === epoch &&
          workspaceIdRef.current === targetWorkspaceId &&
          threadIdRef.current === targetThreadId &&
          effectiveCwdRef.current === targetCwd
        ) {
          setContextError(formatWorkbenchError(error, "重置模型上下文失败"));
        }
      } finally {
        if (clearSessionEpochRef.current === epoch) {
          clearingSessionKeysRef.current.delete(participantKey);
          if (mountedRef.current) {
            setClearingSessionKeys((prev) => {
              if (!prev[participantKey]) return prev;
              const next = { ...prev };
              delete next[participantKey];
              return next;
            });
          }
        }
      }
    },
    [effectiveCwd, onClearSession, thread.id, workspace.id],
  );

  useEffect(() => {
    setLocalVisualId(null);
  }, [thread.id]);

  // Reset rules draft & detect existing AGENTS.md when workspace / cwd changes
  useEffect(() => {
    if (rulesSavedTimerRef.current !== null) {
      window.clearTimeout(rulesSavedTimerRef.current);
      rulesSavedTimerRef.current = null;
    }
    saveRulesSeqRef.current += 1;
    savingRulesRef.current = false;
    setSavingRules(false);
    rulesDirtyRef.current = false;
    setRulesDraft(workspaceRulesRef.current ?? "");
    setRulesFileSource(null);
    setRulesSavedTip(false);
    setRulesError(null);

    if (!api || !effectiveCwd) return;
    let cancelled = false;
    void api
      .readWorkspaceRulesFile(effectiveCwd)
      .then((res) => {
        if (cancelled || !mountedRef.current) return;
        setRulesFileSource(res.source);
        // Never overwrite rulesDraft if the user already started editing while IPC was in flight
        if (!workspaceRulesRef.current && res.content && !rulesDirtyRef.current) {
          setRulesDraft(res.content);
        }
      })
      .catch(() => {
        // Ignore read error when project directory has no rules file
      });
    return () => {
      cancelled = true;
    };
  }, [api, workspace.id, effectiveCwd]);

  // Sync external workspace.rules updates without clearing saved toast or clobbering dirty edits
  useEffect(() => {
    if (!rulesDirtyRef.current && !savingRulesRef.current) {
      setRulesDraft(workspace.rules ?? "");
    }
  }, [workspace.rules]);

  const handleStartResize = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    resizeCleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = liveWidthRef.current;
    let pendingClientX = startX;
    let rafId: number | null = null;

    setResizing(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const applyWidth = (clientX: number) => {
      const delta = startX - clientX;
      const nextWidth = clampWorkbenchWidth(startWidth + delta);
      liveWidthRef.current = nextWidth;
      if (asideRef.current) {
        asideRef.current.style.width = `${nextWidth}px`;
      }
    };

    const onMouseMove = (moveEvent: MouseEvent) => {
      pendingClientX = moveEvent.clientX;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        applyWidth(pendingClientX);
      });
    };

    const cleanup = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
        applyWidth(pendingClientX);
      }
      if (mountedRef.current) {
        setResizing(false);
        setWidth(liveWidthRef.current);
      }
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
  }, []);

  const sessionRows = useMemo(() => {
    const memberMap = thread.memberSessionIds ?? {};
    const keys = Object.keys(memberMap);
    return keys.map((participantKey) => {
      const match = catalog.find((item) => item.participantKey === participantKey);
      const agentId = (match?.agentId ?? participantKey.split("::")[0]) as AgentId;
      const fallbackModel = participantKey.split("::").slice(1).join("::");
      const cleanModel = fallbackModel.includes("::")
        ? fallbackModel.split("::").slice(1).join("::")
        : fallbackModel;
      const handle =
        match?.handle ?? (cleanModel || AGENT_DESCRIPTORS[agentId]?.shortName || participantKey);
      const supportedEfforts = match?.supportedEfforts ?? [];
      const currentEffort =
        thread.memberEfforts?.[participantKey] ?? match?.reasoningEffort ?? supportedEfforts[0];
      return {
        participantKey,
        agentId,
        model: match?.model ?? cleanModel,
        handle,
        sessionId: memberMap[participantKey],
        contextWindow: match?.contextWindow,
        supportedEfforts,
        currentEffort,
      };
    });
  }, [thread.memberSessionIds, thread.memberEfforts, catalog]);

  const handleSaveRules = async (syncToAgentsMd: boolean) => {
    if (savingRulesRef.current) return;
    const draftToSave = rulesDraftRef.current;
    const targetWorkspaceId = workspaceIdRef.current;
    const seq = ++saveRulesSeqRef.current;
    savingRulesRef.current = true;
    setSavingRules(true);
    setRulesError(null);
    setRulesSavedTip(false);
    try {
      await onSaveWorkspaceRules(draftToSave, syncToAgentsMd);
      if (
        !mountedRef.current ||
        workspaceIdRef.current !== targetWorkspaceId ||
        saveRulesSeqRef.current !== seq
      ) {
        return;
      }
      // Preserve dirty flag if the user kept typing while the save IPC was in flight
      if (rulesDraftRef.current === draftToSave) {
        rulesDirtyRef.current = false;
      }
      if (syncToAgentsMd) setRulesFileSource("AGENTS.md");
      setRulesSavedTip(true);
      if (rulesSavedTimerRef.current !== null) {
        window.clearTimeout(rulesSavedTimerRef.current);
      }
      rulesSavedTimerRef.current = window.setTimeout(() => {
        rulesSavedTimerRef.current = null;
        if (mountedRef.current) setRulesSavedTip(false);
      }, 1800);
    } catch (error) {
      if (
        mountedRef.current &&
        workspaceIdRef.current === targetWorkspaceId &&
        saveRulesSeqRef.current === seq
      ) {
        setRulesError(formatWorkbenchError(error, "保存项目规范失败"));
      }
    } finally {
      if (workspaceIdRef.current === targetWorkspaceId && saveRulesSeqRef.current === seq) {
        savingRulesRef.current = false;
        if (mountedRef.current) {
          setSavingRules(false);
        }
      }
    }
  };

  const previewWorkspace = useMemo(
    () => ({ ...workspace, path: effectiveCwd }),
    [workspace, effectiveCwd],
  );

  const visualStreaming = useMemo(
    () => visualArtifacts.some((item) => !item.closed),
    [visualArtifacts],
  );

  const resolvedVisualId = onSelectVisualId ? activeVisualId : localVisualId;
  const handleSelectVisualArtifact = useCallback(
    (id: string) => {
      if (onSelectVisualId) onSelectVisualId(id);
      else setLocalVisualId(id);
    },
    [onSelectVisualId],
  );
  const handleVisualPromptAction = onSendVisualPrompt ?? onSendErrorToComposer;

  const measureActiveTab = useCallback(() => {
    const activeBtn = tabButtonRefs.current[activeTab];
    if (!activeBtn) return;
    const nextLeft = activeBtn.offsetLeft;
    const nextWidth = activeBtn.offsetWidth;
    if (nextWidth <= 0) return;
    setTabIndicator((prev) => {
      if (prev && prev.left === nextLeft && prev.width === nextWidth) return prev;
      return { left: nextLeft, width: nextWidth, animated: Boolean(prev) };
    });
  }, [activeTab]);

  useLayoutEffect(() => {
    measureActiveTab();
  }, [
    measureActiveTab,
    dirtyFileCount,
    visualArtifacts.length,
    visualStreaming,
    previewRunning,
    gitChangeCount,
    terminalRunning,
    sessionRows.length,
  ]);

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureActiveTab());
    ro.observe(strip);
    return () => ro.disconnect();
  }, [measureActiveTab]);

  return (
    <aside
      ref={asideRef}
      style={{ width: `${width}px` }}
      className="contain-pane relative flex h-full shrink-0 flex-col overflow-hidden border-l border-zinc-200/70 bg-white"
    >
      {/* Smooth Left Edge Splitter */}
      <div
        onMouseDown={handleStartResize}
        title="拖动调整工作区宽度"
        className={cn(
          "absolute top-0 bottom-0 left-0 z-30 w-1.5 cursor-col-resize transition-colors duration-150",
          resizing ? "bg-brand-500/35" : "hover:bg-brand-500/20",
        )}
      />

      {/* Unified h-12 Workbench Tab Bar with Sliding Active Pill */}
      <div className="drag-region flex h-12 shrink-0 items-center justify-between gap-2 border-b border-zinc-100/90 bg-white px-2.5">
        <div
          ref={tabStripRef}
          className="no-drag relative flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-zinc-100/85 p-0.5"
        >
          {tabIndicator && (
            <div
              aria-hidden="true"
              style={{
                width: `${tabIndicator.width}px`,
                transform: `translate3d(${tabIndicator.left}px, 0, 0)`,
              }}
              className={cn(
                "workbench-tab-pill pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-[6px] bg-white shadow-card",
                tabIndicator.animated &&
                  "transition-[transform,width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
              )}
            />
          )}

          <button
            ref={(el) => {
              tabButtonRefs.current.files = el;
            }}
            type="button"
            onClick={() => onChangeTab("files")}
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors duration-150",
              activeTab === "files"
                ? "text-zinc-900"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            <span>文件</span>
            {dirtyFileCount > 0 && (
              <span
                title={`${dirtyFileCount} 个文件有未保存改动，收起或切换工作区时会保留在本次应用会话中`}
                className="animate-badge-pop h-1.5 w-1.5 rounded-full bg-brand-500"
              />
            )}
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current.canvas = el;
            }}
            type="button"
            onClick={() => onChangeTab("canvas")}
            title="可视化图谱与思维导图 (⌘⇧M)"
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors duration-150",
              activeTab === "canvas"
                ? "text-zinc-900"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            {visualStreaming && (
              <span className="animate-breathe h-1.5 w-1.5 rounded-full bg-brand-500" />
            )}
            <Network className="h-3.5 w-3.5" />
            <span>图谱</span>
            {visualArtifacts.length > 0 && (
              <span
                className={cn(
                  "animate-badge-pop rounded-full px-1.5 font-mono text-[10px] font-semibold tabular-nums",
                  activeTab === "canvas" ? "bg-zinc-200/80 text-zinc-700" : "bg-zinc-200/60 text-zinc-600",
                )}
              >
                {visualArtifacts.length}
              </span>
            )}
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current.preview = el;
            }}
            type="button"
            onClick={() => onChangeTab("preview")}
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors duration-150",
              activeTab === "preview"
                ? "text-zinc-900"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            {previewRunning && (
              <span className="animate-breathe h-1.5 w-1.5 rounded-full bg-emerald-500" />
            )}
            <Globe className="h-3.5 w-3.5" />
            <span>预览</span>
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current.changes = el;
            }}
            type="button"
            onClick={() => onChangeTab("changes")}
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors duration-150",
              activeTab === "changes"
                ? "text-zinc-900"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>变更</span>
            {gitChangeCount > 0 && (
              <span
                className={cn(
                  "animate-badge-pop rounded-full px-1.5 font-mono text-[10px] font-semibold tabular-nums",
                  activeTab === "changes" ? "bg-zinc-200/80 text-zinc-700" : "bg-zinc-200/60 text-zinc-600",
                )}
              >
                {gitChangeCount}
              </span>
            )}
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current.terminal = el;
            }}
            type="button"
            onClick={() => onChangeTab("terminal")}
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors duration-150",
              activeTab === "terminal"
                ? "text-zinc-900"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            {terminalRunning && <span className="animate-breathe h-1.5 w-1.5 rounded-full bg-emerald-500" />}
            <Terminal className="h-3.5 w-3.5" />
            <span>终端</span>
          </button>

          <button
            ref={(el) => {
              tabButtonRefs.current.context = el;
            }}
            type="button"
            onClick={() => onChangeTab("context")}
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors duration-150",
              activeTab === "context"
                ? "text-zinc-900"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>协作</span>
            {sessionRows.length > 0 && (
              <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                {sessionRows.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          title="收起右侧工作台 (⌘\)"
          className="no-drag shrink-0 rounded-lg p-1.5 text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-900"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Tab 0: Built-in File Explorer & Previewer (kept mounted to preserve open tabs, tree & drafts) */}
      <div
        className={cn(
          "min-h-0 flex-1 flex-col",
          activeTab === "files" ? "animate-tab-in flex" : "hidden",
        )}
      >
        <FileViewerPanel
          key={effectiveCwd}
          effectiveCwd={effectiveCwd}
          workspaceName={workspace.name}
          editorSessions={editorSessions}
          openCommand={fileOpenCommand}
          onOpenCommandConsumed={onFileOpenCommandConsumed}
          refreshSignal={refreshSignal}
          searchFocusSignal={searchFocusSignal}
          active={activeTab === "files"}
          onQuoteFileRef={onQuoteFileRef}
          onFileSaved={onFileSaved}
          onDirtyCountChange={setDirtyFileCount}
        />
      </div>

      {/* Tab 1: Interactive Visual Canvas (lazy-mounted on first visit, kept mounted to preserve zoom/pan/collapse state) */}
      {hasMountedCanvas && (
        <div
          className={cn(
            "min-h-0 flex-1 flex-col",
            activeTab === "canvas" ? "animate-tab-in flex" : "hidden",
          )}
        >
          <CanvasPanel
            active={activeTab === "canvas"}
            artifacts={visualArtifacts}
            selectedArtifactId={resolvedVisualId}
            onSelectArtifact={handleSelectVisualArtifact}
            onPromptAction={handleVisualPromptAction}
          />
        </div>
      )}

      {/* Tab 2: Preview (kept mounted to preserve live webview state) */}
      <div
        className={cn(
          "min-h-0 flex-1 flex-col",
          activeTab === "preview" ? "animate-tab-in flex" : "hidden",
        )}
      >
        <PreviewPanel
          workspace={previewWorkspace}
          previewState={previewState}
          refreshSignal={refreshSignal}
          embedded
          externalResizing={resizing}
          onUpdateState={onUpdatePreviewState}
          onAttachScreenshot={onAttachScreenshot}
          onSendErrorToComposer={onSendErrorToComposer}
        />
      </div>

      {/* Tab 2: Git Changes & Worktree (lazy-mounted on first visit, kept mounted to preserve commit draft) */}
      {hasMountedChanges && (
        <div
          className={cn(
            "min-h-0 flex-1 flex-col",
            activeTab === "changes" ? "animate-tab-in flex" : "hidden",
          )}
        >
          <GitPanel
            workspace={workspace}
            thread={thread}
            effectiveCwd={effectiveCwd}
            refreshSignal={refreshSignal}
            embedded
            active={activeTab === "changes"}
            onClearSession={onClearSession}
            onQuoteDiff={onSendErrorToComposer}
            onOpenFile={onOpenFileInViewer}
            onGitChanged={onFileSaved}
            onMergeWorktree={onMergeWorktree}
            onRemoveWorktree={onRemoveWorktree}
          />
        </div>
      )}

      {/* Tab 3: Built-in Interactive Terminal (lazy-mounted on first visit, kept mounted to preserve history & stopped state) */}
      {hasMountedTerminal && (
        <div
          className={cn(
            "min-h-0 flex-1 flex-col",
            activeTab === "terminal" ? "animate-tab-in flex" : "hidden",
          )}
        >
          <TerminalPane
            cwd={effectiveCwd}
            output={terminalOutput}
            running={terminalRunning}
            active={activeTab === "terminal"}
            onStart={onTerminalStart}
            onWrite={onTerminalWrite}
            onStop={onTerminalStop}
            onClear={onTerminalClear}
            onSendOutputToComposer={onSendErrorToComposer}
          />
        </div>
      )}

      {/* Tab 4: Collaboration Sessions + Unified Project Rules (AGENTS.md) */}
      {activeTab === "context" && (
        <div className="animate-tab-in flex-1 space-y-3 overflow-y-auto bg-zinc-50/60 p-3.5">
          {contextError && (
            <div className="animate-fade-in flex items-start justify-between gap-2 rounded-xl border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-[11.5px] text-rose-700 shadow-card">
              <div className="flex min-w-0 items-start gap-1.5">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
                <span className="break-words">{contextError}</span>
              </div>
              <button
                type="button"
                onClick={() => setContextError(null)}
                className="shrink-0 rounded p-0.5 text-rose-400 transition hover:bg-rose-100 hover:text-rose-700"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-zinc-900">当前会话已建立的独立上下文</h3>
              <span className="font-mono text-[11px] text-zinc-400">
                {sessionRows.length} 个模型
              </span>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
              每个模型保持独立原生 Session 与独立思考强度，交接时仅同步未读增量消息。
            </p>

            {sessionRows.length === 0 ? (
              <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/70 px-3.5 py-4 text-center text-xs text-zinc-400">
                发送消息后将自动建立独立模型上下文
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {sessionRows.map((row) => (
                  <div
                    key={row.participantKey}
                    className="flex items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2.5 transition hover:bg-zinc-100/70"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <ModelLogoAvatar
                        agentId={row.agentId}
                        model={row.model}
                        handle={row.handle}
                        size="md"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-semibold text-zinc-900">
                          @{row.handle}
                        </div>
                        <div
                          className="truncate font-mono text-[10px] text-zinc-400"
                          title={row.sessionId}
                        >
                          {row.sessionId}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {row.supportedEfforts.length > 0 && row.currentEffort && (
                        <select
                          value={row.currentEffort}
                          onChange={(event) => {
                            setContextError(null);
                            void onChangeMemberEffort(
                              row.participantKey,
                              event.target.value as ReasoningEffort,
                            ).catch((error) => {
                              if (mountedRef.current) {
                                setContextError(formatWorkbenchError(error, "调整思考强度失败"));
                              }
                            });
                          }}
                          title={`调整 @${row.handle} 在本会话的思考强度`}
                          className="field px-1.5 py-1 text-[10.5px] font-medium text-zinc-700"
                        >
                          {row.supportedEfforts.map((eff) => (
                            <option key={eff} value={eff}>
                              {REASONING_EFFORT_LABELS[eff].shortLabel}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={() => onMentionHandle(row.handle)}
                        title={`在输入框插入 @${row.handle}`}
                        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
                      >
                        <AtSign className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(clearingSessionKeys[row.participantKey])}
                        onClick={() => void handleClearParticipantSession(row.agentId, row.participantKey)}
                        title="重置此模型原生上下文"
                        className="rounded-lg border border-zinc-200 bg-white p-1 text-zinc-400 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-45"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Feature #9: Unified Project Rules / AGENTS.md */}
          <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-zinc-500" />
                <h3 className="text-xs font-semibold text-zinc-900">统一项目规范与记忆</h3>
              </div>
              {rulesFileSource && (
                <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                  {rulesFileSource}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
              DeepSeek、ZCode、Codex 首次进入本项目的对话时都会自动注入此规则，保持统一代码规范与约束。
            </p>
            <textarea
              rows={6}
              value={rulesDraft}
              onChange={(event) => {
                rulesDirtyRef.current = true;
                setRulesDraft(event.target.value);
                if (rulesError) setRulesError(null);
              }}
              placeholder="例如：&#10;- 保持现有视觉风格与目录结构，不要随意引入大型依赖&#10;- 改动完成后必须运行 npm run build 验证&#10;- 禁止修改生产环境配置"
              className="field mt-2.5 w-full px-3 py-2 font-mono text-[11.5px] leading-relaxed text-zinc-800 placeholder:text-zinc-400"
            />
            <div className="mt-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-zinc-500">
                {rulesError ? (
                  <span className="truncate text-rose-600" title={rulesError}>
                    {rulesError}
                  </span>
                ) : rulesSavedTip ? (
                  <>
                    <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                    <span>已保存</span>
                  </>
                ) : null}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={savingRules}
                  onClick={() => void handleSaveRules(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50"
                >
                  <Save className="h-3 w-3" />
                  <span>仅保存</span>
                </button>
                <button
                  type="button"
                  disabled={savingRules}
                  onClick={() => void handleSaveRules(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
                >
                  <span>同步写入 AGENTS.md</span>
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
            <h3 className="text-xs font-semibold text-zinc-900">本机可随时 @ 呼唤的模型</h3>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {catalog
                .filter((item) => item.ready)
                .map((item) => (
                  <button
                    key={item.participantKey}
                    type="button"
                    onClick={() => onMentionHandle(item.handle)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1.5 text-xs transition hover:border-zinc-300 hover:bg-zinc-50"
                  >
                    <ModelLogoIcon
                      agentId={item.agentId}
                      model={item.model}
                      handle={item.handle}
                      badge={item.badge}
                      className="h-3.5 w-3.5"
                    />
                    <span className="font-mono text-[11.5px] font-medium text-zinc-900">
                      @{item.handle}
                    </span>
                    {item.contextWindow && (
                      <span className="font-mono text-[10px] text-zinc-400">
                        {formatCompactTokens(item.contextWindow)}
                      </span>
                    )}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}, areWorkbenchPanelPropsEqual);
