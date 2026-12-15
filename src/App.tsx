import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Download,
  FileCode2,
  FolderPlus,
  GitBranch,
  Globe,
  Info,
  MessageSquarePlus,
  MoreHorizontal,
  Network,
  PanelLeft,
  PanelRight,
  Play,
  Puzzle,
  Search,
  Settings,
  SlidersHorizontal,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { makeParticipantKey } from "../shared/catalog";
import type { ConversationRenderBlock } from "../shared/dispatch";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  GROUP_CHAT_MODE_LABELS,
  createDefaultPreferences,
  createDefaultSlashCommands,
  type AgentConfig,
  type AgentId,
  type AppPreferences,
  type AppStateSnapshot,
  type CreateGroupThreadInput,
  type DispatchMode,
  type GitStatusSnapshot,
  type GroupChatMode,
  type ImageAttachment,
  type ParallelWriteMode,
  type PermissionMode,
  type PluginLibrarySnapshot,
  type PluginSlashCommandItem,
  type PreviewWorkspaceState,
  type ReasoningEffort,
  type RelayMode,
  type SlashCommand,
  type StreamEvent,
  type Thread,
  type Turn,
  type WorktreeLockHolder,
  type WorktreeMergeReviewBundle,
  type WorktreeMergeReviewToken,
  type Workspace,
} from "../shared/types";
import type {
  CompareData,
  FlowchartData,
  MindMapData,
  VisualArtifact,
} from "../shared/visualBlocks";
import { AgentSettingsModal } from "./components/AgentSettingsModal";
import { CollaborationProcessDrawer } from "./components/CollaborationProcessDrawer";
import { Composer, type ComposerDraftCommand } from "./components/Composer";
import { ErrorBoundary } from "./components/ErrorBoundary";
import type { FileViewerOpenCommand } from "./components/FileViewerPanel";
import {
  buildCodeChangesSignature,
  buildGroupReplyPreviewMapFromSignature,
  buildGroupReplyPreviewSignature,
  buildRunningMembersSignature,
  buildStableConversationRenderBlocks,
  buildUserTurnOrderSignature,
  computeRunningMemberKeysFromSignature,
  computeTurnsWithSubsequentCodeChangesFromSignature,
  computeTurnsWithSubsequentUserTurnFromSignature,
  getVisualArtifactsForTurns,
  reconcileThreadSnapshot,
  resolveGlobalShortcutAction,
} from "./lib/appStreamingMemo";
import { AskUserSessions } from "./lib/askUserSessions";
import { tryBeginSingleFlight } from "./lib/asyncGuards";
import { ComposerDraftStore } from "./lib/composerDrafts";
import {
  collectActiveWorkspacePaths,
  FileEditorSessions,
  retainRecordKeys,
} from "./lib/fileEditorSessions";
import {
  makeParallelGroupBusyKey,
  resolveWorktreeConfirmAction,
  resolveWorktreeTargetThreadId,
  type WorktreeConfirmDialogState,
  type WorktreeConfirmMode,
} from "./lib/worktreeDialog";
import { GroupChatModal } from "./components/GroupChatModal";
import { WorktreeBusyBanner } from "./components/WorktreeBusyBanner";
import { WorktreeMergeReviewDialog } from "./components/WorktreeMergeReviewDialog";
import type { FileLinkClickPayload } from "./components/MarkdownBlock";
import { MessageTurn } from "./components/MessageTurn";
import { ModelLogoAvatar, ModelLogoIcon } from "./components/ModelLogo";
import { PendingRelayCard } from "./components/PendingRelayCard";
import { PluginLibraryModal } from "./components/PluginLibraryModal";
import { Sidebar } from "./components/Sidebar";
import { WorkbenchPanel, type WorkbenchTab } from "./components/WorkbenchPanel";
import { isImeComposing } from "./lib/keyboard";
import { useAnimatedPresence } from "./lib/motion";
import {
  computeSidebarPluginBadge,
  extractReadableIpcError,
  formatQuickTrySlashTrigger,
  mergeSlashCommands,
  resolveCompactSessionOutcome,
} from "./lib/pluginUi";
import { areVisualArtifactArraysEqual } from "./lib/renderMemo";
import { cn } from "./lib/utils";

const TERMINAL_BUFFER_MAX = 80_000;
const WEEKDAYS_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const DEFAULT_PREFERENCES = createDefaultPreferences();
const DEFAULT_SLASH_COMMANDS = createDefaultSlashCommands();
const EMPTY_PLUGIN_SLASH_COMMANDS: readonly PluginSlashCommandItem[] = [];

function getWeekdayGreeting(): string {
  const day = WEEKDAYS_CN[new Date().getDay()] ?? "今天";
  return `${day}快乐，Orchestrator`;
}

function upsertTurn(thread: Thread, nextTurn: Turn, bumpUpdatedAt = false): Thread {
  const index = thread.turns.findIndex((item) => item.id === nextTurn.id);
  const turns =
    index >= 0
      ? thread.turns.map((item, idx) => (idx === index ? nextTurn : item))
      : [...thread.turns, nextTurn];
  return bumpUpdatedAt || index < 0
    ? { ...thread, turns, updatedAt: new Date().toISOString() }
    : { ...thread, turns };
}

function getErrorMessage(error: unknown, fallback: string): string {
  return extractReadableIpcError(error, fallback);
}

function isVisualReadyForAutoOpen(artifact: VisualArtifact): boolean {
  if (!artifact.autoOpen) return false;
  if (artifact.closed) return true;
  if (artifact.kind === "mindmap") {
    return (artifact.data as MindMapData).nodeCount >= 4;
  }
  if (artifact.kind === "flowchart") {
    return (artifact.data as FlowchartData).nodes.length >= 2;
  }
  return (artifact.data as CompareData).options.length >= 2;
}

export function App() {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [initRetryTick, setInitRetryTick] = useState(0);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>("preview");
  const [previewStates, setPreviewStates] = useState<Record<string, PreviewWorkspaceState>>({});
  const [terminalBuffers, setTerminalBuffers] = useState<Record<string, string>>({});
  const [terminalRunningByPath, setTerminalRunningByPath] = useState<Record<string, boolean>>({});
  const [showSettings, setShowSettings] = useState(false);
  const [showPluginLibrary, setShowPluginLibrary] = useState(false);
  const [pluginSnapshot, setPluginSnapshot] = useState<PluginLibrarySnapshot | null>(null);
  const [pluginLoading, setPluginLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [gitRefreshTick, setGitRefreshTick] = useState(0);
  const [repoSearchFocusTick, setRepoSearchFocusTick] = useState(0);
  const [gitSummary, setGitSummary] = useState<GitStatusSnapshot | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [mergeReviewDialog, setMergeReviewDialog] = useState<{
    open: boolean;
    kind: "parallel" | "thread";
    threadId: string;
    turnId?: string;
    title: string;
    loading: boolean;
    submitting: boolean;
    bundle: WorktreeMergeReviewBundle | null;
    staleNotice: string | null;
    conflictPaths: string[] | null;
    error: string | null;
  } | null>(null);
  const mergeReviewSeqRef = useRef(0);
  const mergeReviewSubmittingRef = useRef(false);
  const [worktreeBusy, setWorktreeBusy] = useState<{
    threadId: string;
    workspaceId: string;
    mode: "conflict" | "queued";
    message: string;
    holder?: WorktreeLockHolder;
    waiterId?: string;
    busyAction?: "waiting" | "creating-worktree" | "canceling" | null;
    retryWithWait?: () => Promise<{
      ok: boolean;
      queued?: boolean;
      waiterId?: string;
      lockHolder?: WorktreeLockHolder;
      error?: string;
    }>;
  } | null>(null);
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState("");
  const [draftCommand, setDraftCommand] = useState<ComposerDraftCommand | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [compactingThreadId, setCompactingThreadId] = useState<string | null>(null);
  const compactingThreadIdRef = useRef<string | null>(null);
  const [fileOpenCommand, setFileOpenCommand] = useState<FileViewerOpenCommand | null>(null);
  const [composerDrafts] = useState(() => new ComposerDraftStore());
  const [askUserSessions] = useState(() => new AskUserSessions());
  const [fileEditorSessions] = useState(() => new FileEditorSessions());
  const handleFileOpenCommandConsumed = useCallback((id: number) => {
    setFileOpenCommand((current) => current?.id === id ? null : current);
  }, []);

  const pruneOrphanedWorkspaceState = useCallback(
    (snapshot: Pick<AppStateSnapshot, "workspaces" | "threads">) => {
      const validPaths = collectActiveWorkspacePaths(snapshot.workspaces, snapshot.threads);
      fileEditorSessions.retainOnly(validPaths);
      for (const path of Array.from(pendingTerminalChunksRef.current.keys())) {
        if (!validPaths.has(path)) {
          pendingTerminalChunksRef.current.delete(path);
        }
      }
      setTerminalBuffers((prev) => retainRecordKeys(prev, validPaths));
      setTerminalRunningByPath((prev) => retainRecordKeys(prev, validPaths));
      setPreviewStates((prev) => retainRecordKeys(prev, validPaths));
      setFileOpenCommand((prev) => (prev && !validPaths.has(prev.cwd) ? null : prev));
    },
    [fileEditorSessions],
  );

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!fileEditorSessions.hasDirtyDrafts()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [fileEditorSessions]);
  const [activeVisualId, setActiveVisualId] = useState<string | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [groupRosterOpen, setGroupRosterOpen] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement>(null);
  const groupRosterRef = useRef<HTMLDivElement>(null);
  const [groupModal, setGroupModal] = useState<{
    open: boolean;
    workspaceId: string;
    editingThreadId: string | null;
  }>({ open: false, workspaceId: "", editingThreadId: null });
  const [worktreeConfirmDialog, setWorktreeConfirmDialog] =
    useState<WorktreeConfirmDialogState | null>(null);
  const worktreeConfirmBusyRef = useRef(false);
  const discardingParallelGroupsRef = useRef<Set<string>>(new Set());
  const [discardingParallelGroups, setDiscardingParallelGroups] = useState<Record<string, boolean>>(
    {},
  );

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const programmaticScrollUntilRef = useRef(0);
  const draftCounterRef = useRef(1);
  const fileCmdCounterRef = useRef(1);
  const headerRenameFinalizedRef = useRef(false);
  const seenAutoOpenVisualIdsRef = useRef<Set<string>>(new Set());
  const seenVisualThreadIdRef = useRef<string | null>(null);
  const pendingTurnUpdatesRef = useRef<Map<string, { threadId: string; turn: Turn }>>(new Map());
  const pendingTerminalChunksRef = useRef<Map<string, string>>(new Map());
  const pluginSnapshotSeqRef = useRef(0);
  const lastLocalPluginMutationAtRef = useRef(0);
  const pluginUpdatedTimerRef = useRef<number | null>(null);

  const api = window.orchestrator;

  const fetchPluginSnapshot = useCallback(
    async (
      targetWorkspacePath?: string,
      options?: { silent?: boolean },
    ): Promise<PluginLibrarySnapshot | null> => {
      if (!api) return null;
      const seq = ++pluginSnapshotSeqRef.current;
      if (!options?.silent) {
        setPluginLoading(true);
      }
      try {
        const next = await api.pluginsGetSnapshot(targetWorkspacePath);
        if (seq !== pluginSnapshotSeqRef.current) return null;
        setPluginSnapshot(next);
        return next;
      } catch {
        return null;
      } finally {
        if (!options?.silent && seq === pluginSnapshotSeqRef.current) {
          setPluginLoading(false);
        }
      }
    },
    [api],
  );

  useEffect(() => {
    return () => {
      pluginSnapshotSeqRef.current += 1;
      if (pluginUpdatedTimerRef.current !== null) {
        window.clearTimeout(pluginUpdatedTimerRef.current);
        pluginUpdatedTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!api) return;
    let mounted = true;
    let turnRafId: number | null = null;
    let termRafId: number | null = null;

    setInitError(null);
    void api
      .getState()
      .then((snapshot) => {
        if (!mounted) return;
        setState(snapshot);
        setActiveThreadId((prev) =>
          prev && snapshot.threads.some((t) => t.id === prev)
            ? prev
            : (snapshot.threads[0]?.id ?? null),
        );
      })
      .catch((error) => {
        if (!mounted) return;
        setInitError(getErrorMessage(error, "初始化工作台状态失败，请重试。"));
      });

    const flushPendingTurnUpdates = () => {
      turnRafId = null;
      const pending = pendingTurnUpdatesRef.current;
      if (pending.size === 0) return;
      const batch = Array.from(pending.values());
      pending.clear();
      setState((prev) => {
        if (!prev) return prev;
        const updatesByThread = new Map<string, Turn[]>();
        for (const item of batch) {
          const list = updatesByThread.get(item.threadId);
          if (list) list.push(item.turn);
          else updatesByThread.set(item.threadId, [item.turn]);
        }
        return {
          ...prev,
          threads: prev.threads.map((thread) => {
            const updates = updatesByThread.get(thread.id);
            if (!updates) return thread;
            let nextThread = thread;
            for (const turn of updates) {
              nextThread = upsertTurn(nextThread, turn, false);
            }
            return nextThread;
          }),
        };
      });
    };

    const dropPendingTurnUpdatesForThread = (threadId: string) => {
      const pending = pendingTurnUpdatesRef.current;
      for (const [key, item] of pending.entries()) {
        if (item.threadId === threadId) pending.delete(key);
      }
    };

    const flushPendingTerminalOutput = () => {
      termRafId = null;
      const pending = pendingTerminalChunksRef.current;
      if (pending.size === 0) return;
      const entries = Array.from(pending.entries());
      pending.clear();
      setTerminalBuffers((prev) => {
        const next = { ...prev };
        for (const [workspacePath, chunk] of entries) {
          const combined = `${next[workspacePath] ?? ""}${chunk}`;
          next[workspacePath] =
            combined.length > TERMINAL_BUFFER_MAX
              ? combined.slice(-TERMINAL_BUFFER_MAX)
              : combined;
        }
        return next;
      });
      setTerminalRunningByPath((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [workspacePath] of entries) {
          if (!next[workspacePath]) {
            next[workspacePath] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    const unsubscribe = api.onStreamEvent((event: StreamEvent) => {
      if (event.type === "preview-updated") {
        setPreviewStates((prev) => ({
          ...prev,
          [event.state.workspacePath]: event.state,
        }));
        return;
      }

      if (event.type === "focus-thread") {
        setActiveThreadId(event.threadId);
        return;
      }

      if (event.type === "worktree-waiter-updated") {
        setWorktreeBusy((prev) => {
          if (event.status === "queued") {
            const matchedThread = stateRef.current?.threads.find((t) => t.id === event.threadId);
            return {
              threadId: event.threadId,
              workspaceId: matchedThread?.workspaceId ?? prev?.workspaceId ?? "",
              mode: "queued",
              message: "已加入当前工作树等待队列，前一个写入任务退出后将自动开始。",
              holder: event.lockHolder ?? prev?.holder,
              waiterId: event.waiterId,
              busyAction: null,
            };
          }
          if (!prev || prev.threadId !== event.threadId) return prev;
          if (event.status === "started" || event.status === "canceled") {
            return null;
          }
          return null;
        });
        if (event.status === "failed" && event.error) {
          setBannerMessage(event.error);
        }
        return;
      }

      if (event.type === "terminal-output") {
        const pending = pendingTerminalChunksRef.current;
        const nextChunk = `${pending.get(event.workspacePath) ?? ""}${event.data}`;
        pending.set(
          event.workspacePath,
          nextChunk.length > TERMINAL_BUFFER_MAX
            ? nextChunk.slice(-TERMINAL_BUFFER_MAX)
            : nextChunk,
        );
        if (termRafId === null) {
          termRafId = requestAnimationFrame(flushPendingTerminalOutput);
        }
        return;
      }

      if (event.type === "terminal-exit") {
        if (termRafId !== null) {
          cancelAnimationFrame(termRafId);
          flushPendingTerminalOutput();
        }
        setTerminalRunningByPath((prev) => ({
          ...prev,
          [event.workspacePath]: false,
        }));
        return;
      }

      if (event.type === "turn-updated") {
        pendingTurnUpdatesRef.current.set(`${event.threadId}::${event.turn.id}`, {
          threadId: event.threadId,
          turn: event.turn,
        });
        if (turnRafId === null) {
          turnRafId = requestAnimationFrame(flushPendingTurnUpdates);
        }
        return;
      }

      if (event.type === "turn-started") {
        pendingTurnUpdatesRef.current.delete(`${event.threadId}::${event.turn.id}`);
        setState((prev) => {
          if (!prev) return prev;
          const activeRunThreadIds =
            event.turn.role === "assistant" && !prev.activeRunThreadIds.includes(event.threadId)
              ? [...prev.activeRunThreadIds, event.threadId]
              : prev.activeRunThreadIds;
          return {
            ...prev,
            activeRunThreadIds,
            threads: prev.threads.map((thread) =>
              thread.id === event.threadId ? upsertTurn(thread, event.turn, true) : thread,
            ),
          };
        });
        return;
      }

      if (event.type === "thread-updated") {
        dropPendingTurnUpdatesForThread(event.thread.id);
        setState((prev) => {
          if (!prev) return prev;
          const idx = prev.threads.findIndex((thread) => thread.id === event.thread.id);
          if (idx < 0) {
            return {
              ...prev,
              threads: [event.thread, ...prev.threads],
            };
          }
          const current = prev.threads[idx];
          const reconciled = reconcileThreadSnapshot(current, event.thread);
          if (reconciled === current) return prev;
          const nextThreads = prev.threads.slice();
          nextThreads[idx] = reconciled;
          return {
            ...prev,
            threads: nextThreads,
          };
        });
        return;
      }

      if (event.type === "turn-finished") {
        dropPendingTurnUpdatesForThread(event.threadId);
        setGitRefreshTick((tick) => tick + 1);
        setState((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            activeRunThreadIds: prev.activeRunThreadIds.filter((id) => id !== event.threadId),
            threads: prev.threads.map((thread) =>
              thread.id === event.threadId
                ? reconcileThreadSnapshot(thread, event.thread)
                : thread,
            ),
          };
        });
        return;
      }

      if (event.type === "detections-updated") {
        setState((prev) => (prev ? { ...prev, agentDetections: event.detections } : prev));
        return;
      }

      if (event.type === "plugins-updated") {
        const currentWsPath = activeWorkspaceRef.current?.path;
        if (!event.workspacePath || event.workspacePath === currentWsPath) {
          if (Date.now() - lastLocalPluginMutationAtRef.current < 400) {
            return;
          }
          if (pluginUpdatedTimerRef.current !== null) {
            window.clearTimeout(pluginUpdatedTimerRef.current);
          }
          pluginUpdatedTimerRef.current = window.setTimeout(() => {
            pluginUpdatedTimerRef.current = null;
            if (Date.now() - lastLocalPluginMutationAtRef.current < 400) {
              return;
            }
            void fetchPluginSnapshot(activeWorkspaceRef.current?.path, { silent: true });
          }, 80);
        }
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
      if (turnRafId !== null) cancelAnimationFrame(turnRafId);
      if (termRafId !== null) cancelAnimationFrame(termRafId);
      if (pluginUpdatedTimerRef.current !== null) {
        window.clearTimeout(pluginUpdatedTimerRef.current);
        pluginUpdatedTimerRef.current = null;
      }
      pendingTurnUpdatesRef.current.clear();
      pendingTerminalChunksRef.current.clear();
    };
  }, [api, initRetryTick, fetchPluginSnapshot]);

  const activeThread = useMemo(
    () => state?.threads.find((thread) => thread.id === activeThreadId) ?? null,
    [state, activeThreadId],
  );

  const activeWorkspace = useMemo(
    () =>
      activeThread && state
        ? state.workspaces.find((workspace) => workspace.id === activeThread.workspaceId) ?? null
        : null,
    [state, activeThread],
  );

  const effectiveCwd = activeThread?.worktreePath || activeWorkspace?.path || "";
  const isGroupChat = activeThread?.mode === "group";
  const relayMode: RelayMode =
    activeThread?.relayMode ?? (activeThread?.autoRelayEnabled === false ? "manual" : "auto");

  // Latest-value refs keep action callbacks referentially stable across 60fps streaming ticks
  const stateRef = useRef(state);
  const activeThreadRef = useRef(activeThread);
  const activeWorkspaceRef = useRef(activeWorkspace);
  const effectiveCwdRef = useRef(effectiveCwd);
  const relayModeRef = useRef(relayMode);
  const workbenchOpenRef = useRef(workbenchOpen);
  const workbenchTabRef = useRef(workbenchTab);
  const prevRenderBlocksRef = useRef<ConversationRenderBlock[]>([]);
  const prevVisualArtifactsRef = useRef<VisualArtifact[]>([]);
  stateRef.current = state;
  activeThreadRef.current = activeThread;
  activeWorkspaceRef.current = activeWorkspace;
  effectiveCwdRef.current = effectiveCwd;
  relayModeRef.current = relayMode;
  workbenchOpenRef.current = workbenchOpen;
  workbenchTabRef.current = workbenchTab;

  const collapsedNavPresence = useAnimatedPresence(!sidebarOpen, 130);
  const headerMenuPresence = useAnimatedPresence(headerMenuOpen, 130);

  // Load / reload Plugin Library snapshot whenever active workspace changes
  useEffect(() => {
    if (!api) return;
    void fetchPluginSnapshot(activeWorkspace?.path);
  }, [api, activeWorkspace?.path, fetchPluginSnapshot]);

  const userSlashCommands = state?.slashCommands ?? DEFAULT_SLASH_COMMANDS;
  const mergedSlashCommands = useMemo(
    () =>
      mergeSlashCommands(
        userSlashCommands,
        pluginSnapshot?.activeSlashCommands ?? EMPTY_PLUGIN_SLASH_COMMANDS,
      ),
    [userSlashCommands, pluginSnapshot?.activeSlashCommands],
  );
  const sidebarPluginBadge = useMemo(
    () => computeSidebarPluginBadge(pluginSnapshot),
    [pluginSnapshot],
  );

  const handleOpenPluginLibrary = useCallback(() => {
    setShowSettings(false);
    setShowPluginLibrary(true);
  }, []);

  const handleClosePluginLibrary = useCallback(() => {
    setShowPluginLibrary(false);
  }, []);

  const handlePluginSnapshotChange = useCallback((next: PluginLibrarySnapshot) => {
    lastLocalPluginMutationAtRef.current = Date.now();
    if (pluginUpdatedTimerRef.current !== null) {
      window.clearTimeout(pluginUpdatedTimerRef.current);
      pluginUpdatedTimerRef.current = null;
    }
    pluginSnapshotSeqRef.current += 1;
    setPluginLoading(false);
    setPluginSnapshot(next);
  }, []);

  const handleRefreshActivePlugins = useCallback(async () => {
    return fetchPluginSnapshot(activeWorkspaceRef.current?.path);
  }, [fetchPluginSnapshot]);

  const handleInsertPluginSlashCommand = useCallback((trigger: string) => {
    const token = formatQuickTrySlashTrigger(trigger);
    if (!token) return;
    const cleanTrigger = token.slice(1);
    setShowPluginLibrary(false);
    if (!activeThreadRef.current) {
      setBannerMessage(`请先打开或新建一个会话后再试用 ${token} 快捷指令。`);
      return;
    }
    setDraftCommand({
      id: draftCounterRef.current++,
      mode: "applySlashCommand",
      value: cleanTrigger,
    });
  }, []);
  const groupRosterPresence = useAnimatedPresence(groupRosterOpen, 130);
  const showWorkbench = Boolean(activeThread && activeWorkspace && workbenchOpen);
  const workbenchPresence = useAnimatedPresence(showWorkbench, 180);
  const scrollBottomPresence = useAnimatedPresence(showScrollBottom, 130);
  const bannerPresence = useAnimatedPresence(Boolean(bannerMessage), 160);
  const lastBannerMessageRef = useRef<string | null>(null);
  if (bannerMessage) {
    lastBannerMessageRef.current = bannerMessage;
  }
  const renderedBannerMessage = bannerMessage ?? lastBannerMessageRef.current;

  const worktreeDialogPresence = useAnimatedPresence(Boolean(worktreeConfirmDialog), 150);
  const lastWorktreeDialogRef = useRef(worktreeConfirmDialog);
  if (worktreeConfirmDialog) {
    lastWorktreeDialogRef.current = worktreeConfirmDialog;
  }
  const renderedWorktreeDialog = worktreeConfirmDialog ?? lastWorktreeDialogRef.current;

  const worktreeDialogOpen = Boolean(worktreeConfirmDialog);
  const worktreeDialogBusy = Boolean(worktreeConfirmDialog?.busy);
  useEffect(() => {
    if (!worktreeDialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !isImeComposing(event) &&
        !worktreeDialogBusy &&
        !worktreeConfirmBusyRef.current
      ) {
        event.preventDefault();
        setWorktreeConfirmDialog(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [worktreeDialogOpen, worktreeDialogBusy]);

  useEffect(() => {
    if (!headerMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (!headerMenuRef.current?.contains(event.target as Node)) {
        setHeaderMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHeaderMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [headerMenuOpen]);

  useEffect(() => {
    if (!groupRosterOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (!groupRosterRef.current?.contains(event.target as Node)) {
        setGroupRosterOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setGroupRosterOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [groupRosterOpen]);

  useEffect(() => {
    setHeaderMenuOpen(false);
    setGroupRosterOpen(false);
  }, [activeThread?.id]);

  useEffect(() => {
    if (!bannerMessage) return;
    if (/(?:失败|错误|无法|正在|不可|拦截|禁止|冲突|警告)/.test(bannerMessage)) return;
    const timer = window.setTimeout(() => {
      setBannerMessage((prev) => (prev === bannerMessage ? null : prev));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [bannerMessage]);
  const lastWorkbenchCtxRef = useRef<{
    thread: Thread;
    workspace: Workspace;
    effectiveCwd: string;
  } | null>(null);
  if (activeThread && activeWorkspace) {
    lastWorkbenchCtxRef.current = {
      thread: activeThread,
      workspace: activeWorkspace,
      effectiveCwd,
    };
  }
  const renderedWorkbenchCtx =
    activeThread && activeWorkspace
      ? { thread: activeThread, workspace: activeWorkspace, effectiveCwd }
      : lastWorkbenchCtxRef.current;

  const activeThreadTurns = activeThread?.turns;
  const codeChangesSignature = buildCodeChangesSignature(activeThreadTurns);
  const turnsWithSubsequentCodeChanges = useMemo(
    () => computeTurnsWithSubsequentCodeChangesFromSignature(codeChangesSignature),
    [codeChangesSignature],
  );

  const userTurnOrderSignature = buildUserTurnOrderSignature(activeThreadTurns);
  const turnsWithSubsequentUserTurn = useMemo(
    () => computeTurnsWithSubsequentUserTurnFromSignature(userTurnOrderSignature),
    [userTurnOrderSignature],
  );

  const streamProgressKey = useMemo(() => {
    if (!activeThread || activeThread.turns.length === 0) return "";
    let runningSig = "";
    for (const t of activeThread.turns) {
      if (t.status === "running") {
        runningSig += `${t.id}:${t.content.length}:${t.thinking?.length ?? 0}:${t.toolCalls?.length ?? 0}|`;
      }
    }
    const last = activeThread.turns[activeThread.turns.length - 1];
    return `${activeThread.turns.length}|${last.id}:${last.status}:${last.content.length}|${runningSig}|${activeThread.pendingRelay?.createdAt ?? ""}`;
  }, [activeThread]);

  const activeThreadMode = activeThread?.mode;
  const renderBlocks = useMemo(() => {
    const next = buildStableConversationRenderBlocks(
      activeThreadTurns,
      activeThreadMode === "group",
      prevRenderBlocksRef.current,
    );
    prevRenderBlocksRef.current = next;
    return next;
  }, [activeThreadTurns, activeThreadMode]);

  const activeThreadIdForVisuals = activeThread?.id ?? null;
  const threadVisualArtifacts = useMemo(() => {
    const next = activeThreadTurns ? getVisualArtifactsForTurns(activeThreadTurns) : [];
    if (areVisualArtifactArraysEqual(prevVisualArtifactsRef.current, next)) {
      return prevVisualArtifactsRef.current;
    }
    prevVisualArtifactsRef.current = next;
    return next;
  }, [activeThreadTurns]);

  const hasStreamingVisual = useMemo(
    () => threadVisualArtifacts.some((artifact) => !artifact.closed),
    [threadVisualArtifacts],
  );

  useEffect(() => {
    if (!activeThreadIdForVisuals) {
      seenVisualThreadIdRef.current = null;
      seenAutoOpenVisualIdsRef.current = new Set();
      setActiveVisualId(null);
      return;
    }

    // Seed all existing visual artifacts on initial load or thread switch so opening
    // historical conversations never pops open the right Workbench unexpectedly.
    if (seenVisualThreadIdRef.current !== activeThreadIdForVisuals) {
      seenVisualThreadIdRef.current = activeThreadIdForVisuals;
      seenAutoOpenVisualIdsRef.current = new Set(
        threadVisualArtifacts.map((artifact) => artifact.id),
      );
      setActiveVisualId(threadVisualArtifacts[threadVisualArtifacts.length - 1]?.id ?? null);
      return;
    }

    const readyToAutoOpen = threadVisualArtifacts.filter(
      (artifact) =>
        !seenAutoOpenVisualIdsRef.current.has(artifact.id) &&
        isVisualReadyForAutoOpen(artifact),
    );

    if (readyToAutoOpen.length > 0) {
      for (const artifact of readyToAutoOpen) {
        seenAutoOpenVisualIdsRef.current.add(artifact.id);
      }
      const latest = readyToAutoOpen[readyToAutoOpen.length - 1];
      setActiveVisualId(latest.id);
      setWorkbenchTab("canvas");
      setWorkbenchOpen(true);
      return;
    }

    if (threadVisualArtifacts.length === 0) {
      setActiveVisualId((prev) => (prev === null ? prev : null));
      return;
    }

    setActiveVisualId((prev) =>
      prev && threadVisualArtifacts.some((artifact) => artifact.id === prev)
        ? prev
        : threadVisualArtifacts[threadVisualArtifacts.length - 1].id,
    );
  }, [activeThreadIdForVisuals, threadVisualArtifacts]);

  const runningMembersSignature = buildRunningMembersSignature(activeThreadTurns);
  const runningMemberKeys = useMemo(
    () => computeRunningMemberKeysFromSignature(runningMembersSignature),
    [runningMembersSignature],
  );

  const groupReplyPreviewSignature = buildGroupReplyPreviewSignature(
    activeThreadTurns,
    activeThread?.mode === "group",
  );
  const groupReplyPreviewMap = useMemo(
    () => buildGroupReplyPreviewMapFromSignature(groupReplyPreviewSignature),
    [groupReplyPreviewSignature],
  );

  const groupTypingTurns = useMemo(() => {
    if (!activeThread || activeThread.mode !== "group") return [];
    return activeThread.turns.filter(
      (turn) => turn.role === "assistant" && turn.status === "running",
    );
  }, [activeThread]);

  // Fetch Git summary whenever effectiveCwd changes or a turn completes
  useEffect(() => {
    if (!api || !effectiveCwd) {
      setGitSummary(null);
      return;
    }
    let cancelled = false;
    void api
      .getGitStatus(effectiveCwd)
      .then((snapshot) => {
        if (!cancelled) setGitSummary(snapshot);
      })
      .catch(() => {
        if (!cancelled) setGitSummary(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, effectiveCwd, gitRefreshTick]);

  // Load preview detection/state whenever effectiveCwd changes or workbench opens
  useEffect(() => {
    if (!api || !effectiveCwd) return;
    let cancelled = false;
    void api
      .getPreviewState(effectiveCwd)
      .then((nextState) => {
        if (!cancelled) {
          setPreviewStates((prev) => ({
            ...prev,
            [nextState.workspacePath]: nextState,
          }));
        }
      })
      .catch(() => {
        // ignore if main process has not restarted yet
      });
    return () => {
      cancelled = true;
    };
  }, [api, effectiveCwd, workbenchOpen]);

  // Reset scroll & transient draft command state when switching threads
  useEffect(() => {
    nearBottomRef.current = true;
    programmaticScrollUntilRef.current = 0;
    setShowScrollBottom(false);
    setEditingHeaderTitle(false);
    setDraftCommand(null);
    const rafId = requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeThread?.id]);

  // Smart auto-scroll when new turns arrive or any running turn streams updates while near bottom.
  // Uses direct scrollTop inside rAF instead of behavior:"smooth" to avoid easing fights & false scroll-up detection.
  useEffect(() => {
    if (!nearBottomRef.current || !streamProgressKey) return;
    const rafId = requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (!el || !nearBottomRef.current) return;
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(rafId);
  }, [streamProgressKey]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceToBottom < 40) {
      programmaticScrollUntilRef.current = 0;
    }
    if (Date.now() < programmaticScrollUntilRef.current) {
      return;
    }
    const near = distanceToBottom < 120;
    nearBottomRef.current = near;
    setShowScrollBottom(!near && el.scrollHeight > el.clientHeight + 160);
  }, []);

  const cancelProgrammaticScroll = useCallback(() => {
    programmaticScrollUntilRef.current = 0;
  }, []);

  const scrollToBottom = useCallback(() => {
    nearBottomRef.current = true;
    programmaticScrollUntilRef.current = Date.now() + 500;
    setShowScrollBottom(false);
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, []);

  const openOrToggleWorkbenchTab = useCallback((tab: WorkbenchTab) => {
    if (workbenchOpenRef.current && workbenchTabRef.current === tab) {
      setWorkbenchOpen(false);
    } else {
      setWorkbenchTab(tab);
      setWorkbenchOpen(true);
    }
  }, []);

  const handleOpenFilesTab = useCallback(() => {
    openOrToggleWorkbenchTab("files");
  }, [openOrToggleWorkbenchTab]);

  const handleOpenChangesTab = useCallback(() => {
    openOrToggleWorkbenchTab("changes");
  }, [openOrToggleWorkbenchTab]);

  const handleCloseWorkbench = useCallback(() => {
    setWorkbenchOpen(false);
  }, []);

  const handleFileSaved = useCallback(() => {
    setGitRefreshTick((tick) => tick + 1);
  }, []);

  const handleUpdatePreviewState = useCallback((nextState: PreviewWorkspaceState) => {
    setPreviewStates((prev) => ({
      ...prev,
      [nextState.workspacePath]: nextState,
    }));
  }, []);

  const handleDraftCommandConsumed = useCallback((id: number) => {
    setDraftCommand((prev) => (prev?.id === id ? null : prev));
  }, []);

  const dispatchMentionInsert = useCallback((handle: string) => {
    setDraftCommand({
      id: draftCounterRef.current++,
      mode: "insertMention",
      value: handle,
    });
  }, []);

  const dispatchDraftReplace = useCallback((text: string) => {
    setDraftCommand({
      id: draftCounterRef.current++,
      mode: "replace",
      value: text,
    });
  }, []);

  const handleOpenVisualArtifact = useCallback((artifact: VisualArtifact) => {
    seenAutoOpenVisualIdsRef.current.add(artifact.id);
    setActiveVisualId(artifact.id);
    setWorkbenchTab("canvas");
    setWorkbenchOpen(true);
  }, []);

  const handleVisualPromptAction = useCallback(
    (prompt: string) => {
      dispatchDraftReplace(prompt);
    },
    [dispatchDraftReplace],
  );

  const handleAdoptParallel = useCallback(
    (handle: string) => {
      dispatchDraftReplace(`采纳 @${handle} 的方案，请基于此方案继续落地实施：`);
    },
    [dispatchDraftReplace],
  );

  const openWorktreeMergeReview = useCallback(
    async (params: { kind: "parallel" | "thread"; threadId: string; turnId?: string; title: string }) => {
      if (!api) return;
      const seq = ++mergeReviewSeqRef.current;
      mergeReviewSubmittingRef.current = false;
      setBannerMessage(null);
      setMergeReviewDialog({
        open: true,
        kind: params.kind,
        threadId: params.threadId,
        turnId: params.turnId,
        title: params.title,
        loading: true,
        submitting: false,
        bundle: null,
        staleNotice: null,
        conflictPaths: null,
        error: null,
      });
      try {
        const bundle =
          params.kind === "parallel" && params.turnId
            ? await api.prepareParallelAdoptionReview(params.threadId, params.turnId)
            : await api.prepareWorktreeMergeReview(params.threadId);
        if (mergeReviewSeqRef.current !== seq) return;
        setMergeReviewDialog((prev) =>
          prev && prev.open
            ? {
                ...prev,
                loading: false,
                bundle,
                error: !bundle.ok ? (bundle.error ?? "无法生成审阅快照。") : null,
              }
            : prev,
        );
      } catch (error) {
        if (mergeReviewSeqRef.current !== seq) return;
        setMergeReviewDialog((prev) =>
          prev && prev.open
            ? {
                ...prev,
                loading: false,
                error: getErrorMessage(error, "生成采纳审阅快照失败。"),
              }
            : prev,
        );
      }
    },
    [api],
  );

  const handleConfirmWorktreeMergeReview = useCallback(
    async (review: WorktreeMergeReviewToken) => {
      if (
        mergeReviewSubmittingRef.current ||
        !api ||
        !mergeReviewDialog ||
        mergeReviewDialog.loading ||
        mergeReviewDialog.submitting
      ) {
        return;
      }
      mergeReviewSubmittingRef.current = true;
      const seq = ++mergeReviewSeqRef.current;
      const current = mergeReviewDialog;
      const matchesCurrent = (prev: typeof mergeReviewDialog | null): prev is typeof current =>
        Boolean(
          prev &&
            prev.open &&
            prev.kind === current.kind &&
            prev.threadId === current.threadId &&
            prev.turnId === current.turnId,
        );
      setMergeReviewDialog((prev) =>
        matchesCurrent(prev) ? { ...prev!, submitting: true, error: null, conflictPaths: null } : prev,
      );
      try {
        const res =
          current.kind === "parallel" && current.turnId
            ? await api.adoptParallelWorktree(current.threadId, current.turnId, review)
            : await api.mergeWorktreeThread(current.threadId, review);
        if (res.state) {
          setState(res.state);
        }
        if (!res.ok) {
          if (mergeReviewSeqRef.current !== seq) return;
          if (res.refreshedReview) {
            setMergeReviewDialog((prev) =>
              matchesCurrent(prev)
                ? {
                    ...prev!,
                    submitting: false,
                    bundle: res.refreshedReview!,
                    staleNotice: res.error ?? "仓库状态在审阅后发生变化，已刷新 Diff，请重新确认。",
                    conflictPaths: res.conflictPaths ?? null,
                    error: null,
                  }
                : prev,
            );
            setGitRefreshTick((tick) => tick + 1);
            return;
          }
          setMergeReviewDialog((prev) =>
            matchesCurrent(prev)
              ? {
                  ...prev!,
                  submitting: false,
                  conflictPaths: res.conflictPaths ?? null,
                  error: res.error ?? "合入分支失败。",
                }
              : prev,
          );
          return;
        }
        if (mergeReviewSeqRef.current === seq) {
          setMergeReviewDialog((prev) => (matchesCurrent(prev) ? null : prev));
        }
        if (res.state) {
          pruneOrphanedWorkspaceState(res.state);
        }
        setGitRefreshTick((tick) => tick + 1);
        const msgParts = [
          res.summary ?? "已成功合入已审阅的分支改动。",
          res.warning,
          "cleanupWarning" in res ? res.cleanupWarning : undefined,
        ].filter(Boolean);
        setBannerMessage(msgParts.join(" "));
      } catch (error) {
        if (mergeReviewSeqRef.current !== seq) return;
        setMergeReviewDialog((prev) =>
          matchesCurrent(prev)
            ? {
                ...prev!,
                submitting: false,
                error: getErrorMessage(error, "合入分支失败。"),
              }
            : prev,
        );
      } finally {
        if (mergeReviewSeqRef.current === seq) {
          mergeReviewSubmittingRef.current = false;
        }
      }
    },
    [api, mergeReviewDialog, pruneOrphanedWorkspaceState],
  );

  const handleAdoptParallelWorktree = useCallback(
    async (turnId: string, explicitThreadId?: string) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      const matchedTurn = stateRef.current?.threads
        .find((t) => t.id === targetThreadId)
        ?.turns.find((t) => t.id === turnId);
      const label = matchedTurn?.memberHandle ? `采纳 @${matchedTurn.memberHandle} 的方案` : "采纳并行对比方案";
      await openWorktreeMergeReview({
        kind: "parallel",
        threadId: targetThreadId,
        turnId,
        title: label,
      });
    },
    [api, openWorktreeMergeReview],
  );

  const handleDiscardParallelWorktrees = useCallback(
    async (parallelGroupId: string, options?: { force?: boolean; threadId?: string }) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        options?.threadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      const busyKey = makeParallelGroupBusyKey(targetThreadId, parallelGroupId);
      if (discardingParallelGroupsRef.current.has(busyKey)) return;
      discardingParallelGroupsRef.current.add(busyKey);
      setDiscardingParallelGroups((prev) => ({ ...prev, [busyKey]: true }));
      setBannerMessage(null);
      try {
        const res = await api.discardParallelWorktrees(
          targetThreadId,
          parallelGroupId,
          options?.force ? { force: true } : undefined,
        );
        if (res.state) {
          setState(res.state);
        }
        if (!res.ok) {
          if (res.requiresForce && !options?.force) {
            setWorktreeConfirmDialog({
              kind: "discard-parallel",
              title: "确认丢弃候选 Worktree 分支？",
              message:
                res.error ??
                "候选 Worktree 中仍有未提交改动、未跟踪文件或未合入提交，默认已拦截清理。",
              safetyItems: res.safetyItems ?? [],
              threadId: targetThreadId,
              parallelGroupId,
            });
            return;
          }
          setBannerMessage(res.error ?? "清理对比分支失败。");
          return;
        }
        if (res.state) {
          pruneOrphanedWorkspaceState(res.state);
        }
        setGitRefreshTick((tick) => tick + 1);
        setBannerMessage("已清理该批并行对比的临时 Worktree 分支。");
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "清理对比分支失败。"));
      } finally {
        discardingParallelGroupsRef.current.delete(busyKey);
        setDiscardingParallelGroups((prev) => {
          if (!prev[busyKey]) return prev;
          const next = { ...prev };
          delete next[busyKey];
          return next;
        });
      }
    },
    [api, pruneOrphanedWorkspaceState],
  );

  const dispatchFileQuoteInsert = useCallback((filePath: string) => {
    const clean = filePath.trim().replace(/^#/, "");
    if (!clean) return;
    setDraftCommand({
      id: draftCounterRef.current++,
      mode: "insertText",
      value: `#${clean}`,
    });
  }, []);

  const handleOpenFileLink = useCallback(
    (payload: FileLinkClickPayload) => {
      if (payload.openExternal && api) {
        void api
          .openLocalPath({
            targetPath: payload.path,
            cwd: effectiveCwd,
            hintPaths: payload.hintPaths,
            line: payload.line,
            endLine: payload.endLine,
          })
          .catch((error) => {
            setBannerMessage(getErrorMessage(error, "打开本地文件失败。"));
          });
        return;
      }
      setWorkbenchTab("files");
      setWorkbenchOpen(true);
      setFileOpenCommand({
        id: fileCmdCounterRef.current++,
        cwd: effectiveCwd,
        payload,
      });
    },
    [api, effectiveCwd],
  );

  const dispatchAttachImage = useCallback((attachment: ImageAttachment) => {
    setDraftCommand({
      id: draftCounterRef.current++,
      mode: "attachImage",
      attachment,
    });
  }, []);

  const handleCreateThread = useCallback(
    async (workspaceId: string) => {
      if (!api) return;
      setBannerMessage(null);
      try {
        const created = await api.createThread(workspaceId);
        setState(created.state);
        setActiveThreadId(created.thread.id);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "新建会话失败。"));
      }
    },
    [api],
  );

  const handleCreateWorktreeThread = useCallback(
    async (workspaceId: string) => {
      if (!api) return;
      setBannerMessage(null);
      try {
        const res = await api.createWorktreeThread(workspaceId);
        if (!res.ok || !res.state || !res.thread) {
          setBannerMessage(res.error ?? "创建 Git Worktree 隔离会话失败");
          return;
        }
        setState(res.state);
        setActiveThreadId(res.thread.id);
        setGitRefreshTick((tick) => tick + 1);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "创建 Git Worktree 隔离会话失败。"));
      }
    },
    [api],
  );

  const handleOpenCreateGroup = useCallback((workspaceId: string) => {
    setBannerMessage(null);
    setGroupModal({ open: true, workspaceId, editingThreadId: null });
  }, []);

  const handleOpenEditGroup = useCallback((thread: Thread) => {
    setBannerMessage(null);
    setGroupModal({ open: true, workspaceId: thread.workspaceId, editingThreadId: thread.id });
  }, []);

  const handleDeleteThread = useCallback(
    async (threadId: string, options?: { force?: boolean; keepWorktrees?: boolean }) => {
      if (!api) return;
      try {
        const res = await api.deleteThread(threadId, options);
        setState(res.state);
        if (!res.ok) {
          if (res.requiresForce && !options?.force && !options?.keepWorktrees) {
            setWorktreeConfirmDialog({
              kind: "delete-thread",
              title: "删除会话前发现未保存的 Worktree 改动",
              message:
                res.error ??
                "该会话关联的 Worktree 中包含未提交改动或未合入提交，已拦截删除。",
              safetyItems: res.safetyItems ?? [],
              threadId,
            });
            return;
          }
          setBannerMessage(res.error ?? "删除会话失败。");
          return;
        }
        composerDrafts.delete(threadId);
        askUserSessions.deleteThread(threadId);
        pruneOrphanedWorkspaceState(res.state);
        setActiveThreadId((prev) =>
          prev && res.state.threads.some((t) => t.id === prev)
            ? prev
            : (res.state.threads[0]?.id ?? null),
        );
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "删除会话失败。"));
      }
    },
    [api, askUserSessions, composerDrafts, pruneOrphanedWorkspaceState],
  );

  const handleRenameThread = useCallback(
    async (threadId: string, title: string) => {
      if (!api) return;
      try {
        const nextState = await api.renameThread(threadId, title);
        setState(nextState);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "重命名会话失败。"));
      }
    },
    [api],
  );

  const handleRemoveWorkspace = useCallback(
    async (workspaceId: string, options?: { force?: boolean; keepWorktrees?: boolean }) => {
      if (!api) return;
      try {
        const res = await api.removeWorkspace(workspaceId, options);
        setState(res.state);
        if (!res.ok) {
          if (res.requiresForce && !options?.force && !options?.keepWorktrees) {
            setWorktreeConfirmDialog({
              kind: "remove-workspace",
              title: "移除工作区前发现未保存的 Worktree 改动",
              message:
                res.error ??
                "该工作区下存在含未提交改动或未合入提交的 Worktree，已拦截移除。",
              safetyItems: res.safetyItems ?? [],
              workspaceId,
            });
            return;
          }
          setBannerMessage(res.error ?? "移除工作区失败。");
          return;
        }
        const survivingThreadIds = res.state.threads.map((t) => t.id);
        composerDrafts.retainOnly(survivingThreadIds);
        askUserSessions.retainOnlyThreads(survivingThreadIds);
        pruneOrphanedWorkspaceState(res.state);
        setActiveThreadId((prev) =>
          prev && res.state.threads.some((t) => t.id === prev)
            ? prev
            : (res.state.threads[0]?.id ?? null),
        );
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "移除工作区失败。"));
      }
    },
    [api, askUserSessions, composerDrafts, pruneOrphanedWorkspaceState],
  );

  const rescanningRef = useRef(false);

  const handleRescanAgents = useCallback(async () => {
    if (!api || !tryBeginSingleFlight(rescanningRef)) return;
    setScanning(true);
    try {
      const detections = await api.rescanAgents();
      setState((prev) => (prev ? { ...prev, agentDetections: detections } : prev));
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "重新检测本机智能体失败。"));
    } finally {
      rescanningRef.current = false;
      setScanning(false);
    }
  }, [api]);

  const pickAndAddWorkspaceWithState = useCallback(
    async (): Promise<{ workspace: Workspace; state: AppStateSnapshot } | null> => {
      if (!api) return null;
      try {
        const folder = await api.pickWorkspaceFolder();
        if (!folder) return null;
        const nextState = await api.addWorkspace(folder);
        setState(nextState);
        const workspace =
          nextState.workspaces.find((item) => item.path === folder) ??
          nextState.workspaces[0] ??
          null;
        return workspace ? { workspace, state: nextState } : null;
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "添加本地项目目录失败。"));
        return null;
      }
    },
    [api],
  );

  const handlePickAndAddWorkspace = useCallback(async (): Promise<Workspace | null> => {
    const result = await pickAndAddWorkspaceWithState();
    return result?.workspace ?? null;
  }, [pickAndAddWorkspaceWithState]);

  const handleAddWorkspace = useCallback(async () => {
    if (!api) return;
    const result = await pickAndAddWorkspaceWithState();
    if (!result) return;
    try {
      const existingThread = result.state.threads.find(
        (item) => item.workspaceId === result.workspace.id,
      );
      if (existingThread) {
        setActiveThreadId(existingThread.id);
      } else {
        const created = await api.createThread(result.workspace.id);
        setState(created.state);
        setActiveThreadId(created.thread.id);
      }
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "打开项目会话失败。"));
    }
  }, [api, pickAndAddWorkspaceWithState]);

  const handleOpenSettings = useCallback(() => setShowSettings(true), []);
  const handleCloseSettings = useCallback(() => setShowSettings(false), []);
  const handleCloseGroupModal = useCallback(
    () => setGroupModal((prev) => ({ ...prev, open: false })),
    [],
  );
  const handleCollapseSidebar = useCallback(() => setSidebarOpen(false), []);
  const handleOpenManageActiveGroup = useCallback(() => {
    const thread = activeThreadRef.current;
    if (thread) handleOpenEditGroup(thread);
  }, [handleOpenEditGroup]);
  const handleOpenFilePathInViewer = useCallback(
    (filePath: string) => handleOpenFileLink({ path: filePath, label: filePath }),
    [handleOpenFileLink],
  );

  const handleRollbackCheckpoint = useCallback(
    async (turnId: string, explicitThreadId?: string) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      setBannerMessage(null);
      try {
        const res = await api.rollbackToCheckpoint(targetThreadId, turnId);
        if (!res.ok) {
          setBannerMessage(res.error ?? "回滚检查点失败");
          return;
        }
        if (res.state) {
          setState(res.state);
        }
        setGitRefreshTick((tick) => tick + 1);
        setBannerMessage("已将工作区代码回滚到该轮修改前的状态。");
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "回滚检查点失败。"));
      }
    },
    [api],
  );

  const handleRetryTurn = useCallback(
    async (
      turnId: string,
      options?: { rollbackCode?: boolean },
      explicitThreadId?: string,
    ) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      setBannerMessage(null);
      try {
        const res = await api.retryTurn(targetThreadId, turnId, options);
        if (res.state) {
          setState(res.state);
        }
        if (!res.ok) {
          if (res.code === "worktree_busy") {
            const matchedThread = stateRef.current?.threads.find((t) => t.id === targetThreadId);
            setWorktreeBusy({
              threadId: targetThreadId,
              workspaceId: matchedThread?.workspaceId ?? "",
              mode: "conflict",
              message: res.error ?? "当前工作树正忙。",
              holder: res.lockHolder,
              retryWithWait: () =>
                api.retryTurn(targetThreadId, turnId, { ...options, onBusy: "wait" }),
            });
          } else {
            setBannerMessage(res.error ?? "重试失败。");
          }
        } else {
          if (res.state) {
            const updatedThread = res.state.threads.find((t) => t.id === targetThreadId);
            if (updatedThread) {
              askUserSessions.retainOnlyThreadTurns(
                targetThreadId,
                updatedThread.turns.map((t) => t.id),
              );
            }
            pruneOrphanedWorkspaceState(res.state);
          }
          if (options?.rollbackCode) setGitRefreshTick((tick) => tick + 1);
          if (res.warning) setBannerMessage(`警告：${res.warning}`);
        }
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "重试失败。"));
      }
    },
    [api, askUserSessions, pruneOrphanedWorkspaceState],
  );

  const handleEditAndResend = useCallback(
    async (
      userTurnId: string,
      newPrompt: string,
      options?: { rollbackCode?: boolean },
      explicitThreadId?: string,
    ) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return false;
      setBannerMessage(null);
      try {
        const res = await api.editAndResendTurn(targetThreadId, userTurnId, newPrompt, options);
        if (res.state) {
          setState(res.state);
        }
        if (!res.ok) {
          if (res.code === "worktree_busy") {
            const matchedThread = stateRef.current?.threads.find((t) => t.id === targetThreadId);
            setWorktreeBusy({
              threadId: targetThreadId,
              workspaceId: matchedThread?.workspaceId ?? "",
              mode: "conflict",
              message: res.error ?? "当前工作树正忙。",
              holder: res.lockHolder,
              retryWithWait: () =>
                api.editAndResendTurn(targetThreadId, userTurnId, newPrompt, {
                  ...options,
                  onBusy: "wait",
                }),
            });
          } else {
            setBannerMessage(res.error ?? "编辑重发失败。");
          }
          return false;
        }
        if (res.state) {
          const updatedThread = res.state.threads.find((t) => t.id === targetThreadId);
          if (updatedThread) {
            askUserSessions.retainOnlyThreadTurns(
              targetThreadId,
              updatedThread.turns.map((t) => t.id),
            );
          }
          pruneOrphanedWorkspaceState(res.state);
        }
        if (options?.rollbackCode) setGitRefreshTick((tick) => tick + 1);
        if (res.warning) setBannerMessage(`警告：${res.warning}`);
        return true;
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "编辑重发失败。"));
        return false;
      }
    },
    [api, askUserSessions, pruneOrphanedWorkspaceState],
  );

  const handleForkThread = useCallback(
    async (turnId: string, explicitThreadId?: string) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      setBannerMessage(null);
      try {
        const res = await api.forkThread(targetThreadId, turnId);
        if (!res.ok || !res.state || !res.thread) {
          setBannerMessage(res.error ?? "分叉会话失败。");
          return;
        }
        setState(res.state);
        setActiveThreadId(res.thread.id);
        setBannerMessage(`已从此处分叉出独立会话「${res.thread.title}」，原会话保持不变。`);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "分叉会话失败。"));
      }
    },
    [api],
  );

  // macOS keyboard shortcuts (IME-safe and gated against open modals / confirmation dialogs):
  // Cmd+B (Sidebar), Cmd+\ (Workbench), Cmd+Shift+E (Files), Cmd+Shift+F (Repo Search),
  // Cmd+Shift+M (Visual Canvas), Cmd+Shift+P (Preview), Cmd+Shift+G (Changes), Cmd+Shift+T (Terminal),
  // Cmd+Shift+X (Plugin Library), Cmd+N (New Thread), Cmd+, (Settings)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveGlobalShortcutAction(event, {
        showSettings,
        showPluginLibrary,
        groupModalOpen: groupModal.open,
        worktreeDialogOpen,
      });
      if (!action) return;

      switch (action) {
        case "toggle-settings":
          event.preventDefault();
          if (!showSettings) setShowPluginLibrary(false);
          setShowSettings((prev) => !prev);
          break;
        case "toggle-plugins":
          event.preventDefault();
          if (!showPluginLibrary) setShowSettings(false);
          setShowPluginLibrary((prev) => !prev);
          break;
        case "toggle-sidebar":
          event.preventDefault();
          setSidebarOpen((prev) => !prev);
          break;
        case "toggle-workbench":
          event.preventDefault();
          setWorkbenchOpen((prev) => !prev);
          break;
        case "workbench-files":
          event.preventDefault();
          openOrToggleWorkbenchTab("files");
          break;
        case "workbench-repo-search":
          event.preventDefault();
          setWorkbenchTab("files");
          setWorkbenchOpen(true);
          setRepoSearchFocusTick((tick) => tick + 1);
          break;
        case "workbench-canvas":
          event.preventDefault();
          openOrToggleWorkbenchTab("canvas");
          break;
        case "workbench-changes":
          event.preventDefault();
          openOrToggleWorkbenchTab("changes");
          break;
        case "workbench-preview":
          event.preventDefault();
          openOrToggleWorkbenchTab("preview");
          break;
        case "workbench-terminal":
          event.preventDefault();
          openOrToggleWorkbenchTab("terminal");
          break;
        case "new-thread": {
          const wsId = activeWorkspace?.id ?? state?.workspaces[0]?.id;
          if (wsId) {
            event.preventDefault();
            void handleCreateThread(wsId);
          }
          break;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeWorkspace?.id,
    state?.workspaces,
    showSettings,
    showPluginLibrary,
    groupModal.open,
    worktreeDialogOpen,
    handleCreateThread,
    openOrToggleWorkbenchTab,
  ]);

  const handleChangeThreadWorkspace = useCallback(
    async (workspaceId: string) => {
      const thread = activeThreadRef.current;
      const currentState = stateRef.current;
      if (!api || !thread || !currentState || thread.workspaceId === workspaceId) return;
      const targetWs = currentState.workspaces.find((ws) => ws.id === workspaceId);
      try {
        const nextState = await api.updateThreadSettings(thread.id, { workspaceId });
        setState(nextState);
        setGitRefreshTick((tick) => tick + 1);
        if (targetWs) {
          setBannerMessage(
            thread.turns.length > 0
              ? `已将当前${thread.mode === "group" ? "群聊" : "会话"}工作区切换至「${targetWs.name}」，后续命令将在新目录中执行。`
              : `工作区已切换至「${targetWs.name}」。`,
          );
        }
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "切换工作区失败。"));
      }
    },
    [api],
  );

  const handleAddAndSwitchWorkspace = useCallback(async () => {
    if (!api) return;
    const added = await handlePickAndAddWorkspace();
    if (!added) return;
    const thread = activeThreadRef.current;
    if (thread) {
      try {
        const nextState = await api.updateThreadSettings(thread.id, { workspaceId: added.id });
        setState(nextState);
        setGitRefreshTick((tick) => tick + 1);
        setBannerMessage(`已添加并切换至工作区「${added.name}」。`);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "切换至新工作区失败。"));
      }
    }
  }, [api, handlePickAndAddWorkspace]);

  const handleSaveAgentConfig = useCallback(
    async (agentId: AgentId, patch: Partial<AgentConfig>) => {
      if (!api) return;
      let nextState = await api.updateAgentConfig(agentId, patch);
      const thread = activeThreadRef.current;
      if (
        patch.enabled === false &&
        thread &&
        thread.mode !== "group" &&
        thread.agentId === agentId &&
        !nextState.activeRunThreadIds.includes(thread.id)
      ) {
        const fallbackAgent =
          AGENT_ORDER.find(
            (id) =>
              nextState.agentConfigs[id].enabled !== false &&
              nextState.agentDetections[id].status === "ready",
          ) ?? AGENT_ORDER.find((id) => nextState.agentConfigs[id].enabled !== false);
        if (fallbackAgent) {
          const fallbackModel = nextState.agentDetections[fallbackAgent].models?.[0];
          nextState = await api.updateThreadSettings(thread.id, {
            agentId: fallbackAgent,
            model: fallbackModel?.id ?? "",
            reasoningEffort: fallbackModel?.defaultEffort ?? fallbackModel?.supportedEfforts[0],
          });
        }
      }
      setState(nextState);
    },
    [api],
  );

  const handleUpdatePreferences = useCallback(
    async (patch: Partial<AppPreferences>) => {
      if (!api) return;
      const nextState = await api.updatePreferences(patch);
      setState(nextState);
    },
    [api],
  );

  const handleSaveSlashCommands = useCallback(
    async (commands: SlashCommand[]) => {
      if (!api) return;
      const nextState = await api.saveSlashCommands(commands);
      setState(nextState);
    },
    [api],
  );

  const handleSaveWorkspaceRules = useCallback(
    async (rules: string, syncToAgentsMd: boolean) => {
      const workspace = activeWorkspaceRef.current;
      if (!api || !workspace) return;
      try {
        const nextState = await api.updateWorkspaceRules(workspace.id, rules, syncToAgentsMd);
        setState(nextState);
        if (syncToAgentsMd) {
          setGitRefreshTick((tick) => tick + 1);
        }
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "保存项目规则失败。"));
      }
    },
    [api],
  );

  const handleSend = useCallback(
    async (
      prompt: string,
      attachments: ImageAttachment[],
      dispatchMode: DispatchMode,
      options?: { interrupt?: boolean; parallelWriteMode?: ParallelWriteMode },
    ): Promise<boolean> => {
      const thread = activeThreadRef.current;
      if (!api || !thread) return false;
      setBannerMessage(null);
      setWorktreeBusy((prev) => (prev?.threadId === thread.id && prev.mode === "conflict" ? null : prev));
      nearBottomRef.current = true;
      const payload = {
        threadId: thread.id,
        prompt,
        attachments,
        agentId: thread.agentId,
        permissionMode: thread.permissionMode,
        model: thread.model,
        reasoningEffort: thread.reasoningEffort,
        dispatchMode,
        parallelWriteMode: options?.parallelWriteMode,
        interrupt: options?.interrupt,
      };
      try {
        const result = await api.sendMessage(payload);
        if (!result.ok) {
          if (result.code === "worktree_busy") {
            setWorktreeBusy({
              threadId: thread.id,
              workspaceId: thread.workspaceId,
              mode: "conflict",
              message: result.error ?? "当前工作树正忙。",
              holder: result.lockHolder,
              retryWithWait: () => api.sendMessage({ ...payload, onBusy: "wait" }),
            });
          } else if (result.error) {
            setBannerMessage(result.error);
          }
          return false;
        }
        return true;
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "发送消息失败，请稍后重试。"));
        return false;
      }
    },
    [api],
  );

  const handleSubmitAskUserReply = useCallback(
    async (formattedPrompt: string): Promise<boolean> => {
      const trimmed = formattedPrompt.trim();
      if (!trimmed) return false;
      return handleSend(trimmed, [], "relay");
    },
    [handleSend],
  );

  const handleFillAskUserReply = useCallback(
    (formattedPrompt: string) => {
      const trimmed = formattedPrompt.trim();
      if (!trimmed) return;
      dispatchDraftReplace(trimmed);
    },
    [dispatchDraftReplace],
  );

  const handleCreateGroupThread = useCallback(
    async (input: CreateGroupThreadInput) => {
      if (!api) return;
      setBannerMessage(null);
      const created = await api.createGroupThread(input);
      setState(created.state);
      setActiveThreadId(created.thread.id);
    },
    [api],
  );

  const handleUpdateGroupThread = useCallback(
    async (
      threadId: string,
      patch: Partial<
        Pick<
          Thread,
          | "workspaceId"
          | "title"
          | "members"
          | "groupMode"
          | "groupTopic"
          | "groupMaxRounds"
          | "permissionMode"
        >
      >,
    ) => {
      if (!api) return;
      setBannerMessage(null);
      const nextState = await api.updateThreadSettings(threadId, patch);
      setState(nextState);
      if (patch.workspaceId) {
        setGitRefreshTick((tick) => tick + 1);
      }
    },
    [api],
  );

  const handleCycleGroupMode = useCallback(async () => {
    const thread = activeThreadRef.current;
    if (!api || !thread || thread.mode !== "group") return;
    const current: GroupChatMode = thread.groupMode ?? "free";
    const next: GroupChatMode =
      current === "free" ? "round-robin" : current === "round-robin" ? "broadcast" : "free";
    try {
      const nextState = await api.updateThreadSettings(thread.id, { groupMode: next });
      setState(nextState);
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "切换群聊模式失败。"));
    }
  }, [api]);

  const handleCycleGroupMaxRounds = useCallback(async () => {
    const thread = activeThreadRef.current;
    if (!api || !thread || thread.mode !== "group") return;
    const options = [4, 6, 8, 12, 0];
    const current = thread.groupMaxRounds ?? 6;
    const idx = options.indexOf(current);
    const next = options[(idx + 1) % options.length] ?? 6;
    try {
      const nextState = await api.updateThreadSettings(thread.id, { groupMaxRounds: next });
      setState(nextState);
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "调整群聊轮数上限失败。"));
    }
  }, [api]);

  const handleContinueGroupChat = useCallback(async () => {
    const thread = activeThreadRef.current;
    if (!api || !thread || thread.mode !== "group") return;
    setBannerMessage(null);
    nearBottomRef.current = true;
    try {
      const res = await api.continueGroupChat(thread.id);
      if (!res.ok) {
        if (res.code === "worktree_busy") {
          setWorktreeBusy({
            threadId: thread.id,
            workspaceId: thread.workspaceId,
            mode: "conflict",
            message: res.error ?? "当前工作树正忙。",
            holder: res.lockHolder,
            retryWithWait: () => api.continueGroupChat(thread.id, undefined, { onBusy: "wait" }),
          });
        } else if (res.error) {
          setBannerMessage(res.error);
        }
      }
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "继续群聊失败。"));
    }
  }, [api]);

  const handleSelectModel = useCallback(
    async (selection: {
      agentId: AgentId;
      model: string;
      reasoningEffort?: ReasoningEffort;
    }) => {
      const thread = activeThreadRef.current;
      if (!api || !thread) return;
      const participantKey = makeParticipantKey(selection.agentId, selection.model);
      try {
        const nextState = await api.updateThreadSettings(thread.id, {
          agentId: selection.agentId,
          model: selection.model,
          reasoningEffort: selection.reasoningEffort,
          ...(selection.reasoningEffort
            ? { memberEfforts: { [participantKey]: selection.reasoningEffort } }
            : {}),
        });
        setState(nextState);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "切换模型失败。"));
      }
    },
    [api],
  );

  const handleChangeMemberEffort = useCallback(
    async (participantKey: string, effort: ReasoningEffort) => {
      const thread = activeThreadRef.current;
      if (!api || !thread) return;
      const currentActiveKey = makeParticipantKey(thread.agentId, thread.model);
      try {
        const nextState = await api.updateThreadSettings(thread.id, {
          memberEfforts: { [participantKey]: effort },
          ...(participantKey === currentActiveKey ? { reasoningEffort: effort } : {}),
        });
        setState(nextState);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "调整思考强度失败。"));
      }
    },
    [api],
  );

  const handleChangePermissionMode = useCallback(
    async (permissionMode: PermissionMode) => {
      const thread = activeThreadRef.current;
      if (!api || !thread) return;
      try {
        const nextState = await api.updateThreadSettings(thread.id, { permissionMode });
        setState(nextState);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "切换权限模式失败。"));
      }
    },
    [api],
  );

  const handleCycleRelayMode = useCallback(async () => {
    const thread = activeThreadRef.current;
    if (!api || !thread) return;
    const currentRelay = relayModeRef.current;
    const nextMode: RelayMode =
      currentRelay === "auto" ? "confirm" : currentRelay === "confirm" ? "manual" : "auto";
    try {
      const nextState = await api.updateThreadSettings(thread.id, {
        relayMode: nextMode,
        autoRelayEnabled: nextMode !== "manual",
      });
      setState(nextState);
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "切换接力模式失败。"));
    }
  }, [api]);

  const handleConfirmPendingRelay = useCallback(
    async (options: {
      threadId: string;
      extraNote?: string;
      overrideParticipantKey?: string;
      overrideEffort?: ReasoningEffort;
      overridePermissionMode?: PermissionMode;
    }) => {
      if (!api || !options.threadId) return;
      setBannerMessage(null);
      if (activeThreadRef.current?.id === options.threadId) {
        nearBottomRef.current = true;
      }
      try {
        const res = await api.confirmPendingRelay(options);
        if (!res.ok) {
          if (res.code === "worktree_busy") {
            const matchedThread = stateRef.current?.threads.find((t) => t.id === options.threadId);
            setWorktreeBusy({
              threadId: options.threadId,
              workspaceId: matchedThread?.workspaceId ?? "",
              mode: "conflict",
              message: res.error ?? "当前工作树正忙。",
              holder: res.lockHolder,
              retryWithWait: () => api.confirmPendingRelay({ ...options, onBusy: "wait" }),
            });
          } else if (res.error) {
            setBannerMessage(res.error);
          }
        }
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "确认放行交接失败。"));
      }
    },
    [api],
  );

  const handleCancelPendingRelay = useCallback(
    async (threadId: string) => {
      if (!api || !threadId) return;
      try {
        const nextState = await api.cancelPendingRelay(threadId);
        setState(nextState);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "取消交接失败。"));
      }
    },
    [api],
  );

  const handleMergeWorktree = useCallback(
    async (explicitThreadId?: string) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      const matchedThread = stateRef.current?.threads.find((t) => t.id === targetThreadId);
      const label = matchedThread?.worktreeBranch
        ? `合并 Worktree 分支 ${matchedThread.worktreeBranch}`
        : "合并 Worktree 分支";
      await openWorktreeMergeReview({
        kind: "thread",
        threadId: targetThreadId,
        title: label,
      });
    },
    [api, openWorktreeMergeReview],
  );

  const handleRemoveWorktree = useCallback(
    async (options?: { force?: boolean; threadId?: string }) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        options?.threadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      setBannerMessage(null);
      try {
        const res = await api.removeWorktreeThread(
          targetThreadId,
          options?.force ? { force: true } : undefined,
        );
        setState(res.state);
        setGitRefreshTick((tick) => tick + 1);
        if (!res.ok) {
          if (res.requiresForce && !options?.force) {
            setWorktreeConfirmDialog({
              kind: "remove-worktree",
              title: "确认清理并丢弃隔离 Worktree 改动？",
              message:
                res.error ??
                "该 Worktree 中仍有未提交改动、未跟踪文件或未合入提交，默认已拦截清理。",
              safetyItems: res.safety ? [res.safety] : [],
              threadId: targetThreadId,
            });
            return;
          }
          setBannerMessage(res.error ?? "清理 Worktree 失败");
        } else {
          pruneOrphanedWorkspaceState(res.state);
          setBannerMessage("已清理隔离 Worktree 并重置旧会话绑定，该会话已切回主工作区。");
        }
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "清理 Worktree 失败。"));
      }
    },
    [api, pruneOrphanedWorkspaceState],
  );

  const handleTerminalStart = useCallback(async () => {
    const cwd = effectiveCwdRef.current;
    if (!api || !cwd) return;
    const res = await api.terminalStart(cwd);
    pendingTerminalChunksRef.current.delete(cwd);
    setTerminalBuffers((prev) => ({ ...prev, [cwd]: res.buffer }));
    setTerminalRunningByPath((prev) => ({ ...prev, [cwd]: res.running }));
  }, [api]);

  const handleTerminalWrite = useCallback(
    async (data: string) => {
      const cwd = effectiveCwdRef.current;
      if (!api || !cwd) return;
      await api.terminalWrite(cwd, data);
    },
    [api],
  );

  const handleTerminalStop = useCallback(async () => {
    const cwd = effectiveCwdRef.current;
    if (!api || !cwd) return;
    await api.terminalStop(cwd);
    setTerminalRunningByPath((prev) => ({ ...prev, [cwd]: false }));
  }, [api]);

  const handleTerminalClear = useCallback(async () => {
    const cwd = effectiveCwdRef.current;
    if (!api || !cwd) return;
    await api.terminalClear(cwd);
    pendingTerminalChunksRef.current.delete(cwd);
    setTerminalBuffers((prev) => ({ ...prev, [cwd]: "" }));
  }, [api]);

  const handleClearSession = useCallback(
    async (agentId: AgentId, participantKey?: string, explicitThreadId?: string) => {
      const targetThreadId = resolveWorktreeTargetThreadId(
        explicitThreadId,
        activeThreadRef.current?.id,
      );
      if (!api || !targetThreadId) return;
      if (compactingThreadIdRef.current === targetThreadId) return;
      try {
        const nextState = await api.clearThreadSession(targetThreadId, agentId, participantKey);
        setState(nextState);
      } catch (error) {
        setBannerMessage(getErrorMessage(error, "清空上下文失败。"));
      }
    },
    [api],
  );

  const handleAbortRun = useCallback(async () => {
    const thread = activeThreadRef.current;
    if (!api || !thread) return;
    try {
      await api.abortRun(thread.id);
      setWorktreeBusy((prev) => (prev?.threadId === thread.id && prev.mode === "queued" ? null : prev));
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "停止运行失败。"));
    }
  }, [api]);

  const handleWaitForWorktree = useCallback(async () => {
    if (!worktreeBusy?.retryWithWait) return;
    setWorktreeBusy((prev) => (prev ? { ...prev, busyAction: "waiting" } : null));
    try {
      const res = await worktreeBusy.retryWithWait();
      if (!res.ok) {
        setWorktreeBusy(null);
        setBannerMessage(res.error ?? "加入等待队列失败。");
        return;
      }
      if (res.queued && res.waiterId) {
        setWorktreeBusy((prev) =>
          prev
            ? {
                ...prev,
                mode: "queued",
                waiterId: res.waiterId,
                holder: res.lockHolder ?? prev.holder,
                busyAction: null,
              }
            : null,
        );
      } else {
        setWorktreeBusy(null);
      }
    } catch (error) {
      setWorktreeBusy(null);
      setBannerMessage(getErrorMessage(error, "加入等待队列失败。"));
    }
  }, [worktreeBusy]);

  const handleCancelWorktreeWait = useCallback(async () => {
    if (!api || !worktreeBusy?.waiterId) return;
    const waiterId = worktreeBusy.waiterId;
    setWorktreeBusy((prev) => (prev ? { ...prev, busyAction: "canceling" } : null));
    try {
      await api.cancelWorktreeWaiter(waiterId);
      setWorktreeBusy(null);
    } catch (error) {
      setWorktreeBusy((prev) => (prev ? { ...prev, busyAction: null } : null));
      setBannerMessage(getErrorMessage(error, "取消等待失败。"));
    }
  }, [api, worktreeBusy]);

  const handleExportMarkdown = useCallback(async () => {
    const thread = activeThreadRef.current;
    if (!api || !thread) return;
    try {
      const res = await api.exportThreadMarkdown(thread.id);
      if (res.canceled) return;
      if (!res.ok) {
        setBannerMessage(res.error ?? "导出 Markdown 失败。");
        return;
      }
      setBannerMessage(`已导出对话到 ${res.filePath}`);
    } catch (error) {
      setBannerMessage(getErrorMessage(error, "导出 Markdown 失败。"));
    }
  }, [api]);

  const handleCompactSession = useCallback(
    async (agentId: AgentId, participantKey?: string, focusNote?: string) => {
      const thread = activeThreadRef.current;
      if (!thread || !api) return;
      const threadId = thread.id;
      if (compactingThreadIdRef.current === threadId) {
        const busyMsg = "当前会话正在压缩上下文，请稍候。";
        setBannerMessage(busyMsg);
        throw new Error(busyMsg);
      }
      compactingThreadIdRef.current = threadId;
      setCompactingThreadId(threadId);
      setBannerMessage("正在由当前模型提炼结构化工程状态摘要，请稍候…");
      try {
        const result = await api.compactThreadSession(
          threadId,
          agentId,
          participantKey,
          focusNote,
        );
        const outcome = resolveCompactSessionOutcome(result, threadId, participantKey);
        if (outcome.state) {
          setState(outcome.state);
        }
        setBannerMessage(outcome.bannerMessage);
        if (!outcome.ok) {
          throw new Error(outcome.bannerMessage);
        }
      } catch (error) {
        const message = extractReadableIpcError(error, "智能上下文压缩失败，请稍后重试。");
        setBannerMessage(message);
        throw error;
      } finally {
        if (compactingThreadIdRef.current === threadId) {
          compactingThreadIdRef.current = null;
        }
        setCompactingThreadId((prev) => (prev === threadId ? null : prev));
      }
    },
    [api],
  );

  if (!api) {
    return (
      <div className="flex h-full items-center justify-center bg-canvas p-8 text-center">
        <div className="max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h1 className="text-base font-semibold text-zinc-900">请在 Electron 桌面端运行 Orchestrator</h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-500">
            运行 <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-800">npm run dev</code> 启动桌面端。
          </p>
        </div>
      </div>
    );
  }

  if (!state) {
    if (initError) {
      return (
        <div className="flex h-full items-center justify-center bg-canvas p-8 text-center">
          <div className="max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
            <h1 className="text-base font-semibold text-zinc-900">初始化工作台失败</h1>
            <p className="mt-2 text-xs leading-relaxed text-zinc-500">{initError}</p>
            <button
              type="button"
              onClick={() => setInitRetryTick((tick) => tick + 1)}
              className="mt-4 inline-flex items-center rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-brand-700"
            >
              重新加载
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-full items-center justify-center bg-canvas text-xs text-zinc-400">
        正在初始化工作台…
      </div>
    );
  }

  const isRunning = activeThread ? state.activeRunThreadIds.includes(activeThread.id) : false;
  const gitChangeCount = gitSummary?.isGitRepo ? gitSummary.files.length : 0;
  const gitBranch = gitSummary?.isGitRepo ? gitSummary.branch : undefined;
  const activePreviewState = effectiveCwd ? previewStates[effectiveCwd] ?? null : null;
  const previewRunning =
    activePreviewState?.devStatus === "running" || activePreviewState?.devStatus === "starting";
  const terminalOutput = effectiveCwd ? terminalBuffers[effectiveCwd] ?? "" : "";
  const terminalRunning = effectiveCwd ? Boolean(terminalRunningByPath[effectiveCwd]) : false;
  const preferences = state.preferences ?? DEFAULT_PREFERENCES;
  const isEmptyThread = activeThread ? activeThread.turns.length === 0 : false;
  const weekdayGreeting = getWeekdayGreeting();
  const editingGroupThread = groupModal.editingThreadId
    ? state.threads.find((t) => t.id === groupModal.editingThreadId) ?? null
    : null;

  const handleConfirmWorktreeAction = async (mode: WorktreeConfirmMode) => {
    if (!worktreeConfirmDialog || worktreeConfirmDialog.busy) return;
    if (!tryBeginSingleFlight(worktreeConfirmBusyRef)) return;
    const dialog = worktreeConfirmDialog;
    const action = resolveWorktreeConfirmAction(dialog, mode);
    if (!action) {
      worktreeConfirmBusyRef.current = false;
      setWorktreeConfirmDialog(null);
      return;
    }
    setWorktreeConfirmDialog((prev) => (prev ? { ...prev, busy: true } : null));
    try {
      if (action.kind === "remove-worktree") {
        await handleRemoveWorktree({ force: action.force, threadId: action.threadId });
      } else if (action.kind === "discard-parallel") {
        await handleDiscardParallelWorktrees(action.parallelGroupId, {
          force: action.force,
          threadId: action.threadId,
        });
      } else if (action.kind === "delete-thread") {
        await handleDeleteThread(action.threadId, action.options);
      } else if (action.kind === "remove-workspace") {
        await handleRemoveWorkspace(action.workspaceId, action.options);
      }
    } finally {
      worktreeConfirmBusyRef.current = false;
      setWorktreeConfirmDialog(null);
    }
  };

  const startHeaderTitleEdit = () => {
    if (!activeThread) return;
    headerRenameFinalizedRef.current = false;
    setHeaderTitleDraft(activeThread.title);
    setEditingHeaderTitle(true);
  };

  const cancelHeaderTitleEdit = () => {
    headerRenameFinalizedRef.current = true;
    setEditingHeaderTitle(false);
  };

  const commitHeaderTitle = () => {
    if (headerRenameFinalizedRef.current) return;
    headerRenameFinalizedRef.current = true;
    if (activeThread) {
      const trimmed = headerTitleDraft.trim();
      if (trimmed && trimmed !== activeThread.title) {
        void handleRenameThread(activeThread.id, trimmed);
      }
    }
    setEditingHeaderTitle(false);
  };

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-canvas text-zinc-900">
      {/* Pane 1: Smooth Width-Transitioning Collapsible Left Sidebar */}
      <div
        aria-hidden={!sidebarOpen}
        inert={!sidebarOpen || undefined}
        className={cn(
          "sidebar-shell h-full shrink-0 overflow-hidden transition-[width] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
          sidebarOpen ? "w-[252px]" : "pointer-events-none w-0",
        )}
      >
        <div
          className={cn(
            "sidebar-shell h-full w-[252px] transition-[transform,opacity] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
            sidebarOpen ? "translate-x-0 opacity-100" : "-translate-x-3 opacity-0",
          )}
        >
          <Sidebar
            workspaces={state.workspaces}
            threads={state.threads}
            activeThreadId={activeThreadId}
            activeRunThreadIds={state.activeRunThreadIds}
            detections={state.agentDetections}
            scanning={scanning}
            onSelectThread={setActiveThreadId}
            onCreateThread={handleCreateThread}
            onCreateWorktreeThread={handleCreateWorktreeThread}
            onOpenCreateGroup={handleOpenCreateGroup}
            onDeleteThread={handleDeleteThread}
            onRenameThread={handleRenameThread}
            onAddWorkspace={handleAddWorkspace}
            onRemoveWorkspace={handleRemoveWorkspace}
            onRescanAgents={handleRescanAgents}
            enabledPluginCount={sidebarPluginBadge.enabledCount}
            pluginNeedsAttention={sidebarPluginBadge.hasAttention}
            onOpenPluginLibrary={handleOpenPluginLibrary}
            onOpenSettings={handleOpenSettings}
            onCollapse={handleCollapseSidebar}
          />
        </div>
      </div>

      {/* Pane 2: Pure-White Edge-to-Edge Main Canvas */}
      <main className="@container relative flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {activeThread && activeWorkspace ? (
          <>
            {/* Quiet Minimal Top Bar (synchronized padding glide with sidebar) */}
            <header
              className={cn(
                "sidebar-shell drag-region flex h-12 shrink-0 items-center justify-between gap-3 bg-white pr-3 transition-[padding-left,border-color] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                isEmptyThread ? "border-b border-transparent" : "border-b border-zinc-100/90",
                sidebarOpen ? "pl-5" : "pl-[74px]",
              )}
            >
              <div className="no-drag flex min-w-0 items-center gap-1.5">
                {collapsedNavPresence.mounted && (
                  <div
                    className={cn(
                      "flex items-center gap-0.5",
                      collapsedNavPresence.stage === "enter"
                        ? "animate-pop-in"
                        : "pointer-events-none animate-pop-out",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSidebarOpen(true)}
                      title="展开侧边栏 (⌘B)"
                      className="rounded-lg p-1.5 text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <PanelLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateThread(activeWorkspace.id)}
                      title="新建会话 (⌘N)"
                      className="mr-0.5 rounded-lg p-1.5 text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <MessageSquarePlus className="h-4 w-4" />
                    </button>
                  </div>
                )}

                {!isEmptyThread && (
                  <>
                    {editingHeaderTitle ? (
                      <input
                        autoFocus
                        value={headerTitleDraft}
                        onChange={(event) => setHeaderTitleDraft(event.target.value)}
                        onBlur={commitHeaderTitle}
                        onKeyDown={(event) => {
                          if (isImeComposing(event)) return;
                          if (event.key === "Enter") {
                            event.preventDefault();
                            commitHeaderTitle();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            cancelHeaderTitleEdit();
                          }
                        }}
                        className="field w-64 px-2 py-0.5 text-[13px] font-medium text-zinc-900"
                      />
                    ) : (
                      <button
                        type="button"
                        onDoubleClick={startHeaderTitleEdit}
                        title="双击重命名会话"
                        className="min-w-0 truncate rounded-md px-1.5 py-0.5 text-left text-[13.5px] font-medium tracking-[-0.01em] text-zinc-900 transition-colors duration-150 hover:bg-zinc-100"
                      >
                        {activeThread.title}
                      </button>
                    )}

                    {isGroupChat && (
                      <div ref={groupRosterRef} className="relative shrink-0">
                        <button
                          type="button"
                          onClick={() => setGroupRosterOpen((prev) => !prev)}
                          title="查看群成员、议题与群聊操作"
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] text-zinc-500 transition-colors duration-150",
                            groupRosterOpen
                              ? "bg-zinc-100 text-zinc-900"
                              : "hover:bg-zinc-100 hover:text-zinc-900",
                          )}
                        >
                          <div className="flex items-center -space-x-1">
                            {(activeThread.members ?? []).slice(0, 4).map((member) => (
                              <ModelLogoAvatar
                                key={member.id}
                                agentId={member.agentId}
                                model={member.model}
                                handle={member.handle}
                                size="xs"
                                shape="circle"
                                className="ring-1 ring-white"
                              />
                            ))}
                          </div>
                          <span className="tabular-nums">{activeThread.members?.length ?? 0}</span>
                        </button>

                        {groupRosterPresence.mounted && (
                          <div
                            className={cn(
                              "gpu-layer absolute top-full left-0 z-40 mt-2 w-72 origin-top-left overflow-hidden rounded-2xl border border-zinc-200/80 bg-white p-2 shadow-pop",
                              groupRosterPresence.stage === "enter"
                                ? "animate-pop-in"
                                : "pointer-events-none animate-pop-out",
                            )}
                          >
                            <div className="flex items-center justify-between px-2 pt-1 pb-1.5">
                              <span className="text-[11px] font-medium text-zinc-400">
                                群成员 · {GROUP_CHAT_MODE_LABELS[activeThread.groupMode ?? "free"].label}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setGroupRosterOpen(false);
                                  handleOpenEditGroup(activeThread);
                                }}
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span>管理</span>
                              </button>
                            </div>

                            {activeThread.groupTopic && (
                              <div className="mx-1 mb-1.5 rounded-xl bg-zinc-50 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-zinc-600">
                                {activeThread.groupTopic}
                              </div>
                            )}

                            <div className="space-y-0.5">
                              {(activeThread.members ?? []).map((member) => {
                                const speaking =
                                  runningMemberKeys.has(member.id) ||
                                  runningMemberKeys.has(member.handle);
                                const shortNickname = member.handle.includes("/")
                                  ? member.handle.split("/").slice(1).join("/")
                                  : member.handle;
                                return (
                                  <button
                                    key={member.id}
                                    type="button"
                                    onClick={() => {
                                      setGroupRosterOpen(false);
                                      dispatchMentionInsert(member.handle);
                                    }}
                                    title={`点击 @${member.handle}`}
                                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left text-xs transition-colors hover:bg-zinc-100/80"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <ModelLogoIcon
                                        agentId={member.agentId}
                                        model={member.model}
                                        handle={member.handle}
                                        className="h-3.5 w-3.5 shrink-0"
                                      />
                                      <span className="truncate font-medium text-zinc-800">
                                        {shortNickname}
                                      </span>
                                      {member.role && (
                                        <span className="shrink-0 text-[11px] text-zinc-400">
                                          · {member.role}
                                        </span>
                                      )}
                                    </span>
                                    {speaking && (
                                      <span className="shrink-0 text-[10.5px] text-brand-600">
                                        输入中
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>

                            {!isRunning && (
                              <div className="mt-1.5 border-t border-zinc-100 pt-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setGroupRosterOpen(false);
                                    void handleContinueGroupChat();
                                  }}
                                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-100/80 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-200/70 hover:text-zinc-950"
                                >
                                  <Play className="h-3 w-3" />
                                  <span>让 AI 继续讨论</span>
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {activeThread.worktreeBranch && (
                      <button
                        type="button"
                        onClick={() => openOrToggleWorkbenchTab("changes")}
                        title={`Git Worktree 隔离分支：${activeThread.worktreeBranch}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-800"
                      >
                        <GitBranch className="h-3 w-3" />
                        <span className="max-w-28 truncate">{activeThread.worktreeBranch}</span>
                      </button>
                    )}
                  </>
                )}
              </div>

              {/* Ultra-Minimal Top-Right Controls: Unified Workbench Toggle + Quiet Overflow Menu */}
              <div className="no-drag flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setWorkbenchOpen((prev) => !prev)}
                  title="展开/收起右侧工作台 (⌘\)"
                  className={cn(
                    "relative inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 transition-colors duration-150",
                    workbenchOpen
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  <PanelRight className="h-[15px] w-[15px]" />
                  {!workbenchOpen && gitChangeCount > 0 && (
                    <span className="animate-badge-pop font-mono text-[10.5px] font-medium text-zinc-500 tabular-nums">
                      {gitChangeCount}
                    </span>
                  )}
                  {!workbenchOpen &&
                    gitChangeCount === 0 &&
                    (hasStreamingVisual || previewRunning || terminalRunning) && (
                      <span className="animate-breathe absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-brand-500" />
                    )}
                </button>

                <div ref={headerMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setHeaderMenuOpen((prev) => !prev)}
                    title="更多工具与操作"
                    className={cn(
                      "inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150",
                      headerMenuOpen
                        ? "bg-zinc-100 text-zinc-900"
                        : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                    )}
                  >
                    <MoreHorizontal className="h-[15px] w-[15px]" />
                  </button>

                  {headerMenuPresence.mounted && (
                    <div
                      className={cn(
                        "gpu-layer absolute top-full right-0 z-40 mt-1.5 w-52 origin-top-right overflow-hidden rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-pop",
                        headerMenuPresence.stage === "enter"
                          ? "animate-pop-in"
                          : "pointer-events-none animate-pop-out",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openOrToggleWorkbenchTab("files");
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
                          <span>文件浏览器</span>
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧E</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setWorkbenchTab("files");
                          setWorkbenchOpen(true);
                          setRepoSearchFocusTick((tick) => tick + 1);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <Search className="h-3.5 w-3.5 text-zinc-400" />
                          <span>全仓库搜代码</span>
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧F</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openOrToggleWorkbenchTab("canvas");
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <Network className="h-3.5 w-3.5 text-zinc-400" />
                          <span>可视化图谱</span>
                          {threadVisualArtifacts.length > 0 && (
                            <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                              {threadVisualArtifacts.length}
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧M</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openOrToggleWorkbenchTab("preview");
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <Globe className="h-3.5 w-3.5 text-zinc-400" />
                          <span>内置预览</span>
                          {previewRunning && (
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧P</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openOrToggleWorkbenchTab("changes");
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <GitBranch className="h-3.5 w-3.5 text-zinc-400" />
                          <span>Git 变更</span>
                          {gitChangeCount > 0 && (
                            <span className="font-mono text-[10px] text-brand-600 tabular-nums">
                              {gitChangeCount}
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧G</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          openOrToggleWorkbenchTab("terminal");
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <Terminal className="h-3.5 w-3.5 text-zinc-400" />
                          <span>内置终端</span>
                          {terminalRunning && (
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧T</span>
                      </button>

                      <div className="my-1 border-t border-zinc-100" />

                      {!isEmptyThread && (
                        <button
                          type="button"
                          onClick={() => {
                            setHeaderMenuOpen(false);
                            void handleExportMarkdown();
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                        >
                          <Download className="h-3.5 w-3.5 text-zinc-400" />
                          <span>导出 Markdown</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setShowPluginLibrary(true);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <Puzzle className="h-3.5 w-3.5 text-zinc-400" />
                          <span>插件库</span>
                          {sidebarPluginBadge.hasAttention ? (
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          ) : sidebarPluginBadge.enabledCount > 0 ? (
                            <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                              {sidebarPluginBadge.enabledCount}
                            </span>
                          ) : null}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘⇧X</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setHeaderMenuOpen(false);
                          setShowSettings(true);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                      >
                        <span className="flex items-center gap-2">
                          <Settings className="h-3.5 w-3.5 text-zinc-400" />
                          <span>工作台设置</span>
                        </span>
                        <span className="font-mono text-[10px] text-zinc-400">⌘,</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </header>

            {/* Floating Frosted Toast (zero layout shift on show/dismiss) */}
            {worktreeBusy && worktreeBusy.threadId === activeThread.id ? (
              <WorktreeBusyBanner
                mode={worktreeBusy.mode}
                message={worktreeBusy.message}
                holder={worktreeBusy.holder}
                busyAction={worktreeBusy.busyAction}
                canCreateWorktree={Boolean(worktreeBusy.workspaceId)}
                onWait={worktreeBusy.retryWithWait ? () => void handleWaitForWorktree() : undefined}
                onCreateWorktree={
                  worktreeBusy.workspaceId
                    ? () => {
                        const wsId = worktreeBusy.workspaceId;
                        setWorktreeBusy(null);
                        void handleCreateWorktreeThread(wsId);
                      }
                    : undefined
                }
                onCancelWait={() => void handleCancelWorktreeWait()}
                onDismiss={() => setWorktreeBusy(null)}
              />
            ) : bannerPresence.mounted && renderedBannerMessage && (
              <div className="pointer-events-none absolute top-14 right-0 left-0 z-30 flex justify-center px-5">
                <div
                  className={cn(
                    "gpu-layer flex max-w-[640px] items-center gap-2.5 rounded-full border border-zinc-200/80 bg-white/95 py-1.5 pr-2 pl-3.5 text-xs text-zinc-700 shadow-pop backdrop-blur-md",
                    bannerPresence.stage === "enter"
                      ? "pointer-events-auto animate-toast-in"
                      : "pointer-events-none animate-toast-out",
                  )}
                >
                  <Info className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                  <span className="min-w-0 truncate">{renderedBannerMessage}</span>
                  <button
                    type="button"
                    onClick={() => setBannerMessage(null)}
                    title="关闭"
                    className="shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}

            {isEmptyThread ? (
              /* Serene Centered Empty State with Graceful Staggered Entrance */
              <div
                key={`empty-${activeThread.id}`}
                className="flex flex-1 flex-col items-center justify-center px-6 pb-20"
              >
                {isGroupChat ? (
                  <div className="animate-hero-in mb-6 flex w-full max-w-[660px] flex-col items-center text-center">
                    <div className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-[11.5px] font-medium text-brand-700 ring-1 ring-brand-100 ring-inset">
                      <Users className="h-3.5 w-3.5" />
                      <span>
                        AI 群聊 · {GROUP_CHAT_MODE_LABELS[activeThread.groupMode ?? "free"].label} ·{" "}
                        {activeThread.members?.length ?? 0} 位成员
                      </span>
                    </div>
                    <h2 className="text-[26px] leading-tight font-medium tracking-[-0.025em] text-zinc-900">
                      {activeThread.title}
                    </h2>
                    {activeThread.groupTopic && (
                      <p className="mt-2 max-w-[560px] text-[13px] leading-relaxed text-zinc-500">
                        {activeThread.groupTopic}
                      </p>
                    )}

                    <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
                      {(activeThread.members ?? []).map((member) => (
                        <button
                          key={member.id}
                          type="button"
                          onClick={() => dispatchMentionInsert(member.handle)}
                          title={`点击在输入框 @${member.handle}`}
                          className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 transition-colors duration-150 hover:border-zinc-300 hover:bg-white hover:text-zinc-950"
                        >
                          <ModelLogoAvatar
                            agentId={member.agentId}
                            model={member.model}
                            handle={member.handle}
                            size="xs"
                          />
                          <span>@{member.handle}</span>
                          {member.role && (
                            <span className="rounded bg-white px-1.5 py-0 text-[10px] font-medium text-zinc-500 ring-1 ring-zinc-200/80 ring-inset">
                              {member.role}
                            </span>
                          )}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleOpenEditGroup(activeThread)}
                        className="inline-flex items-center gap-1 rounded-full border border-dashed border-zinc-300 px-2.5 py-1 text-[11.5px] font-medium text-zinc-500 transition-colors duration-150 hover:border-zinc-400 hover:text-zinc-900"
                      >
                        <SlidersHorizontal className="h-3 w-3" />
                        <span>调整成员与角色</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <h2 className="animate-hero-in mb-7 text-center text-[28px] leading-tight font-medium tracking-[-0.025em] text-zinc-900">
                    {weekdayGreeting}
                  </h2>
                )}

                <div className="animate-hero-in w-full [animation-delay:60ms]">
                  <Composer
                    centered
                    thread={activeThread}
                    draftStore={composerDrafts}
                    workspaces={state.workspaces}
                    workspaceName={activeWorkspace.name}
                    effectiveCwd={effectiveCwd}
                    gitBranch={gitBranch}
                    gitChangeCount={gitChangeCount}
                    relayMode={relayMode}
                    slashCommands={mergedSlashCommands}
                    detections={state.agentDetections}
                    isRunning={isRunning}
                    draftCommand={draftCommand}
                    onDraftCommandConsumed={handleDraftCommandConsumed}
                    onSend={handleSend}
                    onAbort={handleAbortRun}
                    onSelectModel={handleSelectModel}
                    onChangePermissionMode={handleChangePermissionMode}
                    onChangeMemberEffort={handleChangeMemberEffort}
                    onChangeWorkspace={handleChangeThreadWorkspace}
                    onAddWorkspace={handleAddAndSwitchWorkspace}
                    onCycleRelayMode={handleCycleRelayMode}
                    onOpenManageGroup={isGroupChat ? handleOpenManageActiveGroup : undefined}
                    onCycleGroupMode={isGroupChat ? handleCycleGroupMode : undefined}
                    onCycleGroupMaxRounds={
                      isGroupChat ? handleCycleGroupMaxRounds : undefined
                    }
                    onOpenFiles={handleOpenFilesTab}
                    onOpenChanges={handleOpenChangesTab}
                    autoCompactWindowPercent={
                      preferences.costGuardEnabled
                        ? (preferences.autoCompactWindowPercent ?? 85)
                        : 0
                    }
                    autoCompactThresholdTokens={
                      preferences.costGuardEnabled ? preferences.autoCompactThresholdTokens : 0
                    }
                    compacting={compactingThreadId === activeThread.id}
                    onCompactSession={handleCompactSession}
                    onClearSession={handleClearSession}
                    onOpenSettings={handleOpenSettings}
                  />
                </div>

                {isGroupChat && (
                  <div className="mt-4 flex w-full max-w-[660px] flex-wrap items-center justify-center gap-2">
                    {[
                      {
                        label: "架构头脑风暴",
                        prompt:
                          "请大家一起讨论当前项目的整体架构和最值得优先优化的 3 个点，互相补充或提出不同观点，最后收敛出可执行建议。",
                      },
                      {
                        label: "多视角代码审查",
                        prompt:
                          "请各位按照自己的角色视角审查当前代码库，互相指出潜在风险与改进方案，达成一致后再向我汇报。",
                      },
                      {
                        label: "@all 全员表态分工",
                        prompt:
                          "@all 请先各自简短说明你的视角、最关注的技术风险，以及建议的分工方式。",
                      },
                    ].map((starter) => (
                      <button
                        key={starter.label}
                        type="button"
                        onClick={() => dispatchDraftReplace(starter.prompt)}
                        className="rounded-full border border-zinc-200/80 bg-zinc-50/70 px-3 py-1.5 text-[12px] text-zinc-600 transition hover:border-brand-200 hover:bg-brand-50/50 hover:text-zinc-900"
                      >
                        {starter.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <>
                {/* Main Scrollable Conversation Stream */}
                <div
                  ref={scrollContainerRef}
                  onScroll={handleScroll}
                  onWheel={cancelProgrammaticScroll}
                  onPointerDown={cancelProgrammaticScroll}
                  className={cn(
                    "contain-pane relative flex-1 overflow-y-auto px-6 py-7",
                    isGroupChat ? "bg-[#f7f6f3]" : "bg-white",
                  )}
                >
                  <div
                    key={activeThread.id}
                    className={cn(
                      "animate-tab-in mx-auto w-full pb-4",
                      isGroupChat ? "max-w-[740px] space-y-4" : "max-w-[1040px] space-y-7",
                    )}
                  >
                    {renderBlocks.map((block) =>
                      block.kind === "collab-process" ? (
                        <CollaborationProcessDrawer
                          key={block.key}
                          turns={block.turns}
                          threadId={activeThread.id}
                          defaultExpanded={preferences.collapseIntermediateTurns === false}
                          effectiveCwd={effectiveCwd}
                          isGroupChat={isGroupChat}
                          disabledActions={isRunning}
                          hasSubsequentUserTurn={block.turns.some((t) =>
                            turnsWithSubsequentUserTurn.has(t.id),
                          )}
                          askUserSessions={askUserSessions}
                          onMentionHandle={dispatchMentionInsert}
                          onRollbackCheckpoint={handleRollbackCheckpoint}
                          onQuoteText={dispatchDraftReplace}
                          onOpenFile={handleOpenFileLink}
                          onOpenVisualArtifact={handleOpenVisualArtifact}
                          onVisualPromptAction={handleVisualPromptAction}
                          onSubmitAskUserReply={handleSubmitAskUserReply}
                          onFillAskUserReply={handleFillAskUserReply}
                          onForkThread={handleForkThread}
                        />
                      ) : block.kind === "parallel-compare" ? (
                        <div key={block.groupId} className="space-y-2.5">
                          {(() => {
                            const runningCount = block.turns.filter(
                              (item) => item.status === "running",
                            ).length;
                            const delegator = block.turns.find(
                              (item) => item.triggeredByHandle,
                            )?.triggeredByHandle;
                            const hasWorktreeIsolation = block.turns.some((item) =>
                              Boolean(item.parallelWorktree),
                            );
                            const hasActiveParallelWorktrees = block.turns.some(
                              (item) => item.parallelWorktree?.status === "active",
                            );
                            const isReadOnlyCompare =
                              !hasWorktreeIsolation &&
                              block.turns.every((item) => item.permissionMode === "plan");
                            return (
                              <>
                                <div className="flex items-center gap-3 text-[11.5px] text-zinc-400">
                                  <span className="inline-flex items-center gap-1.5 font-medium text-zinc-500">
                                    {runningCount > 0 && (
                                      <span className="animate-breathe h-1.5 w-1.5 rounded-full bg-brand-500" />
                                    )}
                                    <span>
                                      {delegator
                                        ? runningCount > 0
                                          ? `并行分工 · @${delegator}（${runningCount}/${block.turns.length}）`
                                          : `并行分工 · @${delegator}`
                                        : runningCount > 0
                                          ? `并行执行中（${runningCount}/${block.turns.length}）`
                                          : hasWorktreeIsolation
                                            ? `并行对比 · 独立分支`
                                            : isReadOnlyCompare
                                              ? `并行对比 · 只读`
                                              : `并行对比 · ${block.turns.length} 模型`}
                                    </span>
                                  </span>
                                  <span className="h-px flex-1 bg-zinc-200/70" />
                                  {runningCount === 0 &&
                                    hasActiveParallelWorktrees &&
                                    (() => {
                                      const discardBusy = Boolean(
                                        discardingParallelGroups[
                                          makeParallelGroupBusyKey(activeThread.id, block.groupId)
                                        ],
                                      );
                                      return (
                                        <button
                                          type="button"
                                          disabled={isRunning || discardBusy}
                                          aria-busy={discardBusy || undefined}
                                          onClick={() =>
                                            void handleDiscardParallelWorktrees(block.groupId, {
                                              threadId: activeThread.id,
                                            })
                                          }
                                          title="清理本批尚未合入的临时对比 Worktree 分支（含未保存改动时会先弹出确认）"
                                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
                                        >
                                          <X className="h-3 w-3" />
                                          <span>
                                            {discardBusy
                                              ? "清理中…"
                                              : block.turns.some(
                                                    (item) =>
                                                      item.parallelWorktree?.status === "adopted",
                                                  )
                                                ? "清理剩余分支"
                                                : "清理候选分支"}
                                          </span>
                                        </button>
                                      );
                                    })()}
                                </div>
                                <div
                                  className={cn(
                                    "grid grid-cols-1 gap-4 @[720px]:grid-cols-2",
                                    block.turns.length >= 3 && "@[1020px]:grid-cols-3",
                                  )}
                                >
                                  {block.turns.map((turn) => (
                                    <MessageTurn
                                      key={turn.id}
                                      turn={turn}
                                      threadId={activeThread.id}
                                      previousTurnRole={block.prevRole}
                                      effectiveCwd={effectiveCwd}
                                      compactParallel
                                      isGroupChat={isGroupChat}
                                      disabledActions={isRunning}
                                      hasSubsequentCodeChanges={turnsWithSubsequentCodeChanges.has(
                                        turn.id,
                                      )}
                                      hasSubsequentUserTurn={turnsWithSubsequentUserTurn.has(
                                        turn.id,
                                      )}
                                      askUserSessions={askUserSessions}
                                      onMentionHandle={dispatchMentionInsert}
                                      onRollbackCheckpoint={handleRollbackCheckpoint}
                                      onQuoteText={dispatchDraftReplace}
                                      onOpenFile={handleOpenFileLink}
                                      onOpenVisualArtifact={handleOpenVisualArtifact}
                                      onVisualPromptAction={handleVisualPromptAction}
                                      onSubmitAskUserReply={handleSubmitAskUserReply}
                                      onFillAskUserReply={handleFillAskUserReply}
                                      onRetryTurn={handleRetryTurn}
                                      onForkThread={handleForkThread}
                                      onAdoptParallel={
                                        block.allowAdopt ? handleAdoptParallel : undefined
                                      }
                                      onAdoptParallelWorktree={
                                        block.allowAdopt ? handleAdoptParallelWorktree : undefined
                                      }
                                    />
                                  ))}
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      ) : (
                        <div
                          key={block.turn.id}
                          className={cn(
                            "mx-auto w-full",
                            isGroupChat ? "max-w-[740px]" : "max-w-[700px]",
                          )}
                        >
                          <MessageTurn
                            turn={block.turn}
                            threadId={activeThread.id}
                            previousTurnRole={block.prevRole}
                            effectiveCwd={effectiveCwd}
                            finalReportBadge={block.isFinalReport}
                            isGroupChat={isGroupChat}
                            disabledActions={isRunning}
                            hasSubsequentCodeChanges={turnsWithSubsequentCodeChanges.has(
                              block.turn.id,
                            )}
                            hasSubsequentUserTurn={turnsWithSubsequentUserTurn.has(block.turn.id)}
                            askUserSessions={askUserSessions}
                            replyToPreview={
                              isGroupChat ? groupReplyPreviewMap.get(block.turn.id) : undefined
                            }
                            onMentionHandle={dispatchMentionInsert}
                            onRollbackCheckpoint={handleRollbackCheckpoint}
                            onQuoteText={dispatchDraftReplace}
                            onOpenFile={handleOpenFileLink}
                            onOpenVisualArtifact={handleOpenVisualArtifact}
                            onVisualPromptAction={handleVisualPromptAction}
                            onSubmitAskUserReply={handleSubmitAskUserReply}
                            onFillAskUserReply={handleFillAskUserReply}
                            onRetryTurn={handleRetryTurn}
                            onEditAndResend={handleEditAndResend}
                            onForkThread={handleForkThread}
                          />
                        </div>
                      ),
                    )}

                    {activeThread.pendingRelay && (
                      <div className="mx-auto w-full max-w-[700px]">
                        <PendingRelayCard
                          threadId={activeThread.id}
                          pending={activeThread.pendingRelay}
                          currentPermissionMode={activeThread.permissionMode}
                          detections={state.agentDetections}
                          disabled={isRunning || compactingThreadId === activeThread.id}
                          onConfirm={handleConfirmPendingRelay}
                          onCancel={handleCancelPendingRelay}
                        />
                      </div>
                    )}

                    {isGroupChat && isRunning && groupTypingTurns.length > 0 && (
                      <div className="animate-fade-in mx-auto flex w-full max-w-[780px] items-center gap-2 pl-12 text-xs text-zinc-500">
                        <div className="flex items-center -space-x-1">
                          {groupTypingTurns.slice(0, 4).map((t) => (
                            <ModelLogoAvatar
                              key={t.id}
                              agentId={t.agentId}
                              model={t.model}
                              handle={t.memberHandle}
                              size="xs"
                              shape="circle"
                              className="ring-1 ring-[#f7f6f3]"
                            />
                          ))}
                        </div>
                        <span className="truncate">
                          {groupTypingTurns
                            .map((t) => {
                              const h = t.memberHandle ?? t.model ?? "成员";
                              return h.includes("/") ? h.split("/").slice(1).join("/") : h;
                            })
                            .join("、")}{" "}
                          正在输入
                        </span>
                        <span className="flex items-center gap-0.5">
                          <span className="typing-dot h-1 w-1 rounded-full bg-brand-500" />
                          <span className="typing-dot h-1 w-1 rounded-full bg-brand-500" />
                          <span className="typing-dot h-1 w-1 rounded-full bg-brand-500" />
                        </span>
                      </div>
                    )}

                    {isGroupChat && !isRunning && activeThread.turns.length > 0 && (
                      <div className="animate-fade-in mx-auto flex w-full max-w-[780px] justify-center pt-1">
                        <button
                          type="button"
                          onClick={() => void handleContinueGroupChat()}
                          className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200/80 bg-white/90 px-3.5 py-1.5 text-xs font-medium text-zinc-600 shadow-card transition-colors duration-150 hover:border-brand-200 hover:bg-brand-50/70 hover:text-brand-700"
                        >
                          <Play className="h-3 w-3 text-brand-500" />
                          <span>让 AI 继续讨论</span>
                        </button>
                      </div>
                    )}

                    <div ref={messagesEndRef} />
                  </div>
                </div>

                {scrollBottomPresence.mounted && (
                  <div className="pointer-events-none absolute right-0 bottom-40 left-0 z-20 flex justify-center">
                    <button
                      type="button"
                      onClick={scrollToBottom}
                      className={cn(
                        "gpu-layer inline-flex items-center gap-1.5 rounded-full border border-zinc-200/70 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-pop backdrop-blur-md transition-colors hover:text-zinc-950",
                        scrollBottomPresence.stage === "enter"
                          ? "pointer-events-auto animate-pop-in"
                          : "pointer-events-none animate-pop-out",
                      )}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                      <span>回到底部</span>
                    </button>
                  </div>
                )}

                <Composer
                  thread={activeThread}
                  draftStore={composerDrafts}
                  workspaces={state.workspaces}
                  workspaceName={activeWorkspace.name}
                  effectiveCwd={effectiveCwd}
                  gitBranch={gitBranch}
                  gitChangeCount={gitChangeCount}
                  relayMode={relayMode}
                  slashCommands={mergedSlashCommands}
                  detections={state.agentDetections}
                  isRunning={isRunning}
                  draftCommand={draftCommand}
                  onDraftCommandConsumed={handleDraftCommandConsumed}
                  onSend={handleSend}
                  onAbort={handleAbortRun}
                  onSelectModel={handleSelectModel}
                  onChangePermissionMode={handleChangePermissionMode}
                  onChangeMemberEffort={handleChangeMemberEffort}
                  onChangeWorkspace={handleChangeThreadWorkspace}
                  onAddWorkspace={handleAddAndSwitchWorkspace}
                  onCycleRelayMode={handleCycleRelayMode}
                  onOpenManageGroup={isGroupChat ? handleOpenManageActiveGroup : undefined}
                  onCycleGroupMode={isGroupChat ? handleCycleGroupMode : undefined}
                  onCycleGroupMaxRounds={
                    isGroupChat ? handleCycleGroupMaxRounds : undefined
                  }
                  onOpenFiles={handleOpenFilesTab}
                  onOpenChanges={handleOpenChangesTab}
                  autoCompactWindowPercent={
                    preferences.costGuardEnabled
                      ? (preferences.autoCompactWindowPercent ?? 85)
                      : 0
                  }
                  autoCompactThresholdTokens={
                    preferences.costGuardEnabled ? preferences.autoCompactThresholdTokens : 0
                  }
                  compacting={compactingThreadId === activeThread.id}
                  onCompactSession={handleCompactSession}
                  onClearSession={handleClearSession}
                  onOpenSettings={handleOpenSettings}
                />
              </>
            )}
          </>
        ) : (
          <div className="flex h-full flex-col bg-white">
            <div
              className={cn(
                "sidebar-shell drag-region flex h-12 shrink-0 items-center pr-4 transition-[padding-left] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                sidebarOpen ? "pl-5" : "pl-[74px]",
              )}
            >
              {collapsedNavPresence.mounted && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  title="展开侧边栏 (⌘B)"
                  className={cn(
                    "no-drag rounded-lg p-1.5 text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950",
                    collapsedNavPresence.stage === "enter"
                      ? "animate-pop-in"
                      : "pointer-events-none animate-pop-out",
                  )}
                >
                  <PanelLeft className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="flex flex-1 items-center justify-center px-8 pb-14">
              {(() => {
                const readyAgentIds = AGENT_ORDER.filter(
                  (id) =>
                    state.agentConfigs[id].enabled !== false &&
                    state.agentDetections[id].status === "ready",
                );
                return (
                  <div className="w-full max-w-[520px] text-center">
                    <h1 className="animate-hero-in text-[30px] leading-tight font-semibold tracking-[-0.03em] text-zinc-900">
                      Orchestrator
                    </h1>
                    <p className="animate-hero-in mx-auto mt-2.5 max-w-[420px] text-[13.5px] leading-relaxed text-zinc-500 [animation-delay:45ms]">
                      纯本地多智能体协同工作台，直接调度本机已安装的编码 CLI，随时 @ 任意模型接力或隔离对比。
                    </p>

                    <div className="animate-hero-in mt-6 flex flex-wrap items-center justify-center gap-1.5 [animation-delay:90ms]">
                      {readyAgentIds.length > 0 ? (
                        readyAgentIds.map((id) => {
                          const desc = AGENT_DESCRIPTORS[id];
                          const modelCount = state.agentDetections[id].models?.length ?? 0;
                          return (
                            <span
                              key={id}
                              title={`${desc.name}${modelCount > 0 ? ` · ${modelCount} 个模型` : ""}`}
                              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200/75 bg-zinc-50/75 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700"
                            >
                              <ModelLogoAvatar agentId={id} size="xs" />
                              <span>{desc.shortName}</span>
                            </span>
                          );
                        })
                      ) : (
                        <span className="rounded-full bg-zinc-100 px-3 py-1 text-xs text-zinc-500">
                          暂未检测到已就绪的本地 CLI，可在设置中配置路径
                        </span>
                      )}
                    </div>

                    <div className="animate-hero-in mt-7 flex flex-wrap items-center justify-center gap-2.5 [animation-delay:130ms]">
                      <button
                        type="button"
                        onClick={() => void handleAddWorkspace()}
                        className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-[13px] font-medium text-white shadow-card transition-colors duration-150 hover:bg-brand-700"
                      >
                        <FolderPlus className="h-4 w-4" />
                        <span>选择本地项目</span>
                      </button>
                      {state.workspaces[0] && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleCreateThread(state.workspaces[0].id)}
                            className="inline-flex items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-4 py-2.5 text-[13px] font-medium text-zinc-700 transition-colors duration-150 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
                          >
                            <MessageSquarePlus className="h-4 w-4" />
                            <span>新建会话</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenCreateGroup(state.workspaces[0].id)}
                            className="inline-flex items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-4 py-2.5 text-[13px] font-medium text-zinc-700 transition-colors duration-150 hover:border-brand-200 hover:bg-brand-50/50 hover:text-brand-700"
                          >
                            <Users className="h-4 w-4 text-brand-500" />
                            <span>新建群聊</span>
                          </button>
                        </>
                      )}
                      {readyAgentIds.length === 0 && (
                        <button
                          type="button"
                          onClick={() => setShowSettings(true)}
                          className="inline-flex items-center gap-2 rounded-xl border border-zinc-200/90 bg-white px-4 py-2.5 text-[13px] font-medium text-zinc-700 transition-colors duration-150 hover:bg-zinc-50"
                        >
                          <Settings className="h-4 w-4" />
                          <span>配置智能体</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        )}
      </main>

      {/* Pane 3: Flush Edge-to-Edge Resizable Right Workbench (Files / Canvas / Preview / Changes / Terminal / Context) */}
      {workbenchPresence.mounted && renderedWorkbenchCtx && (
        <div
          className={cn(
            "flex h-full min-h-0 shrink-0",
            workbenchPresence.stage === "enter"
              ? "animate-panel-right-in"
              : "gpu-layer pointer-events-none absolute top-0 right-0 bottom-0 z-30 animate-panel-right-out shadow-pop",
          )}
        >
          <ErrorBoundary
            scope="pane"
            title="工作台渲染遇到异常"
            description="工作台视图渲染失败，左侧对话与未保存草稿不受影响。你可以尝试恢复，或切换到其他标签页。"
            resetKeys={[
              workbenchTab,
              renderedWorkbenchCtx.thread.id,
              renderedWorkbenchCtx.effectiveCwd,
              activeVisualId,
            ]}
            secondaryActionLabel="关闭工作台"
            onSecondaryAction={handleCloseWorkbench}
          >
            <WorkbenchPanel
              activeTab={workbenchTab}
              workspace={renderedWorkbenchCtx.workspace}
              effectiveCwd={renderedWorkbenchCtx.effectiveCwd}
              thread={renderedWorkbenchCtx.thread}
              detections={state.agentDetections}
              previewState={activePreviewState}
              terminalOutput={terminalOutput}
              terminalRunning={terminalRunning}
              gitChangeCount={gitChangeCount}
              refreshSignal={gitRefreshTick}
              fileOpenCommand={fileOpenCommand}
              editorSessions={fileEditorSessions}
              onFileOpenCommandConsumed={handleFileOpenCommandConsumed}
              searchFocusSignal={repoSearchFocusTick}
              visualArtifacts={threadVisualArtifacts}
              activeVisualId={activeVisualId}
              onSelectVisualId={setActiveVisualId}
              onSendVisualPrompt={handleVisualPromptAction}
              onFileSaved={handleFileSaved}
              onChangeTab={setWorkbenchTab}
              onUpdatePreviewState={handleUpdatePreviewState}
              onTerminalStart={handleTerminalStart}
              onTerminalWrite={handleTerminalWrite}
              onTerminalStop={handleTerminalStop}
              onTerminalClear={handleTerminalClear}
              onAttachScreenshot={dispatchAttachImage}
              onSendErrorToComposer={dispatchDraftReplace}
              onQuoteFileRef={dispatchFileQuoteInsert}
              onOpenFileInViewer={handleOpenFilePathInViewer}
              onMentionHandle={dispatchMentionInsert}
              onChangeMemberEffort={handleChangeMemberEffort}
              onSaveWorkspaceRules={handleSaveWorkspaceRules}
              onClearSession={handleClearSession}
              onMergeWorktree={handleMergeWorktree}
              onRemoveWorktree={handleRemoveWorktree}
              onClose={handleCloseWorkbench}
            />
          </ErrorBoundary>
        </div>
      )}

      <AgentSettingsModal
        open={showSettings}
        configs={state.agentConfigs}
        detections={state.agentDetections}
        preferences={preferences}
        slashCommands={userSlashCommands}
        scanning={scanning}
        onClose={handleCloseSettings}
        onRescan={handleRescanAgents}
        onSaveConfig={handleSaveAgentConfig}
        onUpdatePreferences={handleUpdatePreferences}
        onSaveSlashCommands={handleSaveSlashCommands}
      />

      <PluginLibraryModal
        open={showPluginLibrary}
        snapshot={pluginSnapshot}
        workspacePath={activeWorkspace?.path}
        workspaceName={activeWorkspace?.name}
        loading={pluginLoading}
        onClose={handleClosePluginLibrary}
        onSnapshotChange={handlePluginSnapshotChange}
        onRefresh={handleRefreshActivePlugins}
        onInsertSlashCommand={activeThread ? handleInsertPluginSlashCommand : undefined}
      />

      <GroupChatModal
        open={groupModal.open}
        workspaceId={groupModal.workspaceId}
        workspaces={state.workspaces}
        editingThread={editingGroupThread}
        detections={state.agentDetections}
        onClose={handleCloseGroupModal}
        onAddWorkspace={handlePickAndAddWorkspace}
        onCreate={handleCreateGroupThread}
        onUpdate={handleUpdateGroupThread}
      />

      <WorktreeMergeReviewDialog
        open={Boolean(mergeReviewDialog?.open)}
        title={mergeReviewDialog?.title ?? "采纳审阅"}
        loading={Boolean(mergeReviewDialog?.loading)}
        submitting={Boolean(mergeReviewDialog?.submitting)}
        bundle={mergeReviewDialog?.bundle ?? null}
        staleNotice={mergeReviewDialog?.staleNotice}
        conflictPaths={mergeReviewDialog?.conflictPaths}
        error={mergeReviewDialog?.error}
        onRefresh={() => {
          if (mergeReviewDialog) {
            void openWorktreeMergeReview({
              kind: mergeReviewDialog.kind,
              threadId: mergeReviewDialog.threadId,
              turnId: mergeReviewDialog.turnId,
              title: mergeReviewDialog.title,
            });
          }
        }}
        onConfirm={(review) => void handleConfirmWorktreeMergeReview(review)}
        onClose={() => {
          mergeReviewSubmittingRef.current = false;
          mergeReviewSeqRef.current += 1;
          setMergeReviewDialog(null);
        }}
      />

      {worktreeDialogPresence.mounted && renderedWorktreeDialog && (
        <div
          className={cn(
            "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/30 p-4 backdrop-blur-[3px]",
            worktreeDialogPresence.stage === "enter"
              ? "animate-backdrop-in"
              : "pointer-events-none animate-backdrop-out",
          )}
          onClick={() => {
            if (!renderedWorktreeDialog.busy && !worktreeConfirmBusyRef.current) {
              setWorktreeConfirmDialog(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="worktree-confirm-dialog-title"
            aria-describedby="worktree-confirm-dialog-desc"
            className={cn(
              "gpu-layer w-full max-w-lg rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-modal",
              worktreeDialogPresence.stage === "enter" ? "animate-modal-in" : "animate-modal-out",
            )}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 ring-1 ring-amber-200/80 ring-inset">
                <AlertTriangle className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="worktree-confirm-dialog-title"
                  className="text-[15px] font-semibold text-zinc-950"
                >
                  {renderedWorktreeDialog.title}
                </h3>
                <p
                  id="worktree-confirm-dialog-desc"
                  className="mt-1 text-[12.5px] leading-relaxed text-zinc-600"
                >
                  {renderedWorktreeDialog.message}
                </p>
              </div>
            </div>

            {renderedWorktreeDialog.safetyItems.length > 0 && (
              <div className="mt-3.5 max-h-56 space-y-2 overflow-y-auto rounded-xl border border-zinc-200/80 bg-zinc-50/80 p-3">
                {renderedWorktreeDialog.safetyItems.map((item) => (
                  <div
                    key={`${item.worktreePath}-${item.branch ?? ""}`}
                    className="rounded-lg bg-white p-2.5 text-[11.5px] ring-1 ring-zinc-200/70 ring-inset"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-mono font-semibold text-zinc-900">
                        {item.branch ?? "隔离 Worktree"}
                      </span>
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                        {item.uncommittedCount > 0 && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700">
                            {item.uncommittedCount} 处未提交
                          </span>
                        )}
                        {item.untrackedCount > 0 && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-700">
                            {item.untrackedCount} 个未跟踪文件
                          </span>
                        )}
                        {item.unmergedCommitCount > 0 && (
                          <span className="rounded bg-rose-50 px-1.5 py-0.5 font-medium text-rose-700">
                            {item.unmergedCommitCount} 个未合入提交
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="mt-1 truncate font-mono text-[10.5px] text-zinc-400">
                      {item.worktreePath}
                    </div>
                    {item.samplePaths.length > 0 && (
                      <div className="mt-1.5 text-[11px] text-zinc-600">
                        涉及文件：{item.samplePaths.join("、")}
                      </div>
                    )}
                    {item.unmergedCommitSubjects.length > 0 && (
                      <div className="mt-1 text-[11px] text-zinc-600">
                        未合入提交：{item.unmergedCommitSubjects.join("；")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={renderedWorktreeDialog.busy}
                onClick={() => {
                  if (!worktreeConfirmBusyRef.current) setWorktreeConfirmDialog(null);
                }}
                className="rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50"
              >
                取消保留
              </button>
              {(renderedWorktreeDialog.kind === "delete-thread" ||
                renderedWorktreeDialog.kind === "remove-workspace") && (
                <button
                  type="button"
                  disabled={renderedWorktreeDialog.busy}
                  onClick={() => void handleConfirmWorktreeAction("keepWorktrees")}
                  className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-100 disabled:opacity-50"
                >
                  仅删记录（保留磁盘分支）
                </button>
              )}
              <button
                type="button"
                disabled={renderedWorktreeDialog.busy}
                onClick={() => void handleConfirmWorktreeAction("force")}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white shadow-card transition-colors hover:bg-rose-700 disabled:opacity-50"
              >
                {renderedWorktreeDialog.busy ? "处理中…" : "确认永久丢弃改动"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
