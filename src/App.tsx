import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  Bug,
  Columns2,
  Folder,
  FolderPlus,
  GitBranch,
  Globe,
  Layers,
  MessageSquarePlus,
  PanelLeft,
  PanelRight,
  Settings,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "lucide-react";
import { buildMentionCatalog, makeParticipantKey } from "../shared/catalog";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  createDefaultPreferences,
  createDefaultSlashCommands,
  type AgentConfig,
  type AgentId,
  type AppPreferences,
  type AppStateSnapshot,
  type DispatchMode,
  type GitStatusSnapshot,
  type ImageAttachment,
  type PermissionMode,
  type PreviewWorkspaceState,
  type ReasoningEffort,
  type RelayMode,
  type SlashCommand,
  type StreamEvent,
  type Thread,
  type Turn,
} from "../shared/types";
import { AgentSettingsModal } from "./components/AgentSettingsModal";
import { Composer, type ComposerDraftCommand } from "./components/Composer";
import { MessageTurn } from "./components/MessageTurn";
import { PendingRelayCard } from "./components/PendingRelayCard";
import { Sidebar } from "./components/Sidebar";
import { WorkbenchPanel, type WorkbenchTab } from "./components/WorkbenchPanel";
import { cn, formatCompactTokens, getAgentMonogram } from "./lib/utils";

const TERMINAL_BUFFER_MAX = 80_000;

function upsertTurn(thread: Thread, nextTurn: Turn): Thread {
  const index = thread.turns.findIndex((item) => item.id === nextTurn.id);
  const turns =
    index >= 0
      ? thread.turns.map((item, idx) => (idx === index ? nextTurn : item))
      : [...thread.turns, nextTurn];
  return { ...thread, turns, updatedAt: new Date().toISOString() };
}

type RenderBlock =
  | { kind: "single"; turn: Turn; prevRole?: Turn["role"] }
  | { kind: "parallel"; groupId: string; turns: Turn[]; prevRole?: Turn["role"] };

function groupTurnsForRender(turns: Turn[]): RenderBlock[] {
  const blocks: RenderBlock[] = [];
  let i = 0;
  while (i < turns.length) {
    const turn = turns[i];
    const prevRole = i > 0 ? turns[i - 1]?.role : undefined;
    if (turn.role === "assistant" && turn.parallelGroupId) {
      const groupId = turn.parallelGroupId;
      const group: Turn[] = [turn];
      let j = i + 1;
      while (j < turns.length && turns[j].parallelGroupId === groupId) {
        group.push(turns[j]);
        j += 1;
      }
      if (group.length >= 2) {
        blocks.push({ kind: "parallel", groupId, turns: group, prevRole });
        i = j;
        continue;
      }
    }
    blocks.push({ kind: "single", turn, prevRole });
    i += 1;
  }
  return blocks;
}

export function App() {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>("preview");
  const [previewStates, setPreviewStates] = useState<Record<string, PreviewWorkspaceState>>({});
  const [terminalBuffers, setTerminalBuffers] = useState<Record<string, string>>({});
  const [terminalRunningByPath, setTerminalRunningByPath] = useState<Record<string, boolean>>({});
  const [showSettings, setShowSettings] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [gitRefreshTick, setGitRefreshTick] = useState(0);
  const [gitSummary, setGitSummary] = useState<GitStatusSnapshot | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState("");
  const [draftCommand, setDraftCommand] = useState<ComposerDraftCommand | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const draftCounterRef = useRef(1);

  const api = window.orchestrator;

  useEffect(() => {
    if (!api) return;
    let mounted = true;
    void api.getState().then((snapshot) => {
      if (!mounted) return;
      setState(snapshot);
      if (snapshot.threads.length > 0) {
        setActiveThreadId(snapshot.threads[0].id);
      }
    });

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

      if (event.type === "terminal-output") {
        setTerminalBuffers((prev) => {
          const next = `${prev[event.workspacePath] ?? ""}${event.data}`;
          return {
            ...prev,
            [event.workspacePath]:
              next.length > TERMINAL_BUFFER_MAX ? next.slice(-TERMINAL_BUFFER_MAX) : next,
          };
        });
        setTerminalRunningByPath((prev) =>
          prev[event.workspacePath] ? prev : { ...prev, [event.workspacePath]: true },
        );
        return;
      }

      if (event.type === "terminal-exit") {
        setTerminalRunningByPath((prev) => ({
          ...prev,
          [event.workspacePath]: false,
        }));
        return;
      }

      setState((prev) => {
        if (!prev) return prev;
        switch (event.type) {
          case "detections-updated":
            return { ...prev, agentDetections: event.detections };
          case "thread-updated":
            return {
              ...prev,
              threads: prev.threads.map((thread) =>
                thread.id === event.thread.id ? event.thread : thread,
              ),
            };
          case "turn-started": {
            const activeRunThreadIds =
              event.turn.role === "assistant" && !prev.activeRunThreadIds.includes(event.threadId)
                ? [...prev.activeRunThreadIds, event.threadId]
                : prev.activeRunThreadIds;
            return {
              ...prev,
              activeRunThreadIds,
              threads: prev.threads.map((thread) =>
                thread.id === event.threadId ? upsertTurn(thread, event.turn) : thread,
              ),
            };
          }
          case "turn-updated":
            return {
              ...prev,
              threads: prev.threads.map((thread) =>
                thread.id === event.threadId ? upsertTurn(thread, event.turn) : thread,
              ),
            };
          case "turn-finished":
            setGitRefreshTick((tick) => tick + 1);
            return {
              ...prev,
              activeRunThreadIds: prev.activeRunThreadIds.filter((id) => id !== event.threadId),
              threads: prev.threads.map((thread) =>
                thread.id === event.threadId ? event.thread : thread,
              ),
            };
        }
      });
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [api]);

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

  const readyCatalog = useMemo(
    () => (state ? buildMentionCatalog(state.agentDetections).filter((item) => item.ready) : []),
    [state],
  );

  const renderBlocks = useMemo(
    () => (activeThread ? groupTurnsForRender(activeThread.turns) : []),
    [activeThread],
  );

  const participantHandles = useMemo(() => {
    if (!activeThread) return [];
    const seen = new Set<string>();
    const list: Array<{ handle: string; agentId?: AgentId; running: boolean }> = [];
    for (const turn of activeThread.turns) {
      if (turn.role === "assistant" && turn.memberHandle) {
        if (!seen.has(turn.memberHandle)) {
          seen.add(turn.memberHandle);
          list.push({
            handle: turn.memberHandle,
            agentId: turn.agentId,
            running: turn.status === "running",
          });
        } else if (turn.status === "running") {
          const existing = list.find((item) => item.handle === turn.memberHandle);
          if (existing) existing.running = true;
        }
      }
    }
    return list;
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

  // Reset scroll state when switching threads
  useEffect(() => {
    nearBottomRef.current = true;
    setShowScrollBottom(false);
    setEditingHeaderTitle(false);
    requestAnimationFrame(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    });
  }, [activeThread?.id]);

  // Smart auto-scroll when new turns arrive or stream updates while near bottom
  const lastTurn = activeThread?.turns[activeThread.turns.length - 1];
  useEffect(() => {
    if (nearBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [
    activeThread?.turns.length,
    lastTurn?.content.length,
    lastTurn?.status,
    activeThread?.pendingRelay?.createdAt,
  ]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distanceToBottom < 120;
    nearBottomRef.current = near;
    setShowScrollBottom(!near && el.scrollHeight > el.clientHeight + 160);
  }, []);

  const scrollToBottom = useCallback(() => {
    nearBottomRef.current = true;
    setShowScrollBottom(false);
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, []);

  const openOrToggleWorkbenchTab = useCallback(
    (tab: WorkbenchTab) => {
      setWorkbenchOpen((wasOpen) => {
        if (wasOpen && workbenchTab === tab) {
          return false;
        }
        setWorkbenchTab(tab);
        return true;
      });
    },
    [workbenchTab],
  );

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
      const created = await api.createThread(workspaceId);
      setState(created.state);
      setActiveThreadId(created.thread.id);
    },
    [api],
  );

  const handleCreateWorktreeThread = useCallback(
    async (workspaceId: string) => {
      if (!api) return;
      setBannerMessage(null);
      const res = await api.createWorktreeThread(workspaceId);
      if (!res.ok || !res.state || !res.thread) {
        setBannerMessage(res.error ?? "创建 Git Worktree 隔离会话失败");
        return;
      }
      setState(res.state);
      setActiveThreadId(res.thread.id);
      setGitRefreshTick((tick) => tick + 1);
    },
    [api],
  );

  // macOS keyboard shortcuts:
  // Cmd+B (Sidebar), Cmd+\ (Workbench), Cmd+Shift+P (Preview), Cmd+Shift+G (Changes), Cmd+Shift+T (Terminal), Cmd+N (New Thread), Cmd+, (Settings)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey) return;
      const key = event.key.toLowerCase();
      if (event.key === "," && !event.shiftKey) {
        event.preventDefault();
        setShowSettings((prev) => !prev);
      } else if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        setSidebarOpen((prev) => !prev);
      } else if (event.key === "\\" && !event.shiftKey) {
        event.preventDefault();
        setWorkbenchOpen((prev) => !prev);
      } else if (key === "g" && event.shiftKey) {
        event.preventDefault();
        openOrToggleWorkbenchTab("changes");
      } else if (key === "p" && event.shiftKey) {
        event.preventDefault();
        openOrToggleWorkbenchTab("preview");
      } else if (key === "t" && event.shiftKey) {
        event.preventDefault();
        openOrToggleWorkbenchTab("terminal");
      } else if (key === "n" && !event.shiftKey) {
        const wsId = activeWorkspace?.id ?? state?.workspaces[0]?.id;
        if (wsId) {
          event.preventDefault();
          void handleCreateThread(wsId);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeWorkspace?.id, state?.workspaces, handleCreateThread, openOrToggleWorkbenchTab]);

  if (!api) {
    return (
      <div className="flex h-full items-center justify-center bg-white p-8 text-center">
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
    return (
      <div className="flex h-full items-center justify-center bg-white text-xs text-zinc-400">
        正在初始化工作台…
      </div>
    );
  }

  const isRunning = activeThread ? state.activeRunThreadIds.includes(activeThread.id) : false;
  const relayMode: RelayMode =
    activeThread?.relayMode ?? (activeThread?.autoRelayEnabled === false ? "manual" : "auto");
  const gitChangeCount = gitSummary?.isGitRepo ? gitSummary.files.length : 0;
  const gitBranch = gitSummary?.isGitRepo ? gitSummary.branch : undefined;
  const activePreviewState = effectiveCwd ? previewStates[effectiveCwd] ?? null : null;
  const previewRunning =
    activePreviewState?.devStatus === "running" || activePreviewState?.devStatus === "starting";
  const terminalOutput = effectiveCwd ? terminalBuffers[effectiveCwd] ?? "" : "";
  const terminalRunning = effectiveCwd ? Boolean(terminalRunningByPath[effectiveCwd]) : false;
  const preferences = state.preferences ?? createDefaultPreferences();
  const slashCommands = state.slashCommands ?? createDefaultSlashCommands();

  const starterPrimary = readyCatalog[0];
  const starterReviewer =
    readyCatalog.find((item) => item.agentId !== starterPrimary?.agentId) ?? readyCatalog[1];

  const handleAddWorkspace = async () => {
    const folder = await api.pickWorkspaceFolder();
    if (!folder) return;
    const nextState = await api.addWorkspace(folder);
    setState(nextState);
    const added = nextState.workspaces.find((item) => item.path === folder) ?? nextState.workspaces[0];
    if (added) {
      const existingThread = nextState.threads.find((item) => item.workspaceId === added.id);
      if (existingThread) {
        setActiveThreadId(existingThread.id);
      } else {
        const created = await api.createThread(added.id);
        setState(created.state);
        setActiveThreadId(created.thread.id);
      }
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    const nextState = await api.deleteThread(threadId);
    setState(nextState);
    if (activeThreadId === threadId) {
      setActiveThreadId(nextState.threads[0]?.id ?? null);
    }
  };

  const handleRenameThread = async (threadId: string, title: string) => {
    const nextState = await api.renameThread(threadId, title);
    setState(nextState);
  };

  const handleRemoveWorkspace = async (workspaceId: string) => {
    const nextState = await api.removeWorkspace(workspaceId);
    setState(nextState);
    if (activeThread?.workspaceId === workspaceId) {
      setActiveThreadId(nextState.threads[0]?.id ?? null);
    }
  };

  const handleRescanAgents = async () => {
    setScanning(true);
    try {
      const detections = await api.rescanAgents();
      setState((prev) => (prev ? { ...prev, agentDetections: detections } : prev));
    } finally {
      setScanning(false);
    }
  };

  const handleSaveAgentConfig = async (agentId: AgentId, patch: Partial<AgentConfig>) => {
    const nextState = await api.updateAgentConfig(agentId, patch);
    setState(nextState);
  };

  const handleUpdatePreferences = async (patch: Partial<AppPreferences>) => {
    const nextState = await api.updatePreferences(patch);
    setState(nextState);
  };

  const handleSaveSlashCommands = async (commands: SlashCommand[]) => {
    const nextState = await api.saveSlashCommands(commands);
    setState(nextState);
  };

  const handleSaveWorkspaceRules = async (rules: string, syncToAgentsMd: boolean) => {
    if (!activeWorkspace) return;
    const nextState = await api.updateWorkspaceRules(activeWorkspace.id, rules, syncToAgentsMd);
    setState(nextState);
    if (syncToAgentsMd) {
      setGitRefreshTick((tick) => tick + 1);
    }
  };

  const handleSend = async (
    prompt: string,
    attachments: ImageAttachment[],
    dispatchMode: DispatchMode,
  ) => {
    if (!activeThread) return;
    setBannerMessage(null);
    nearBottomRef.current = true;
    const result = await api.sendMessage({
      threadId: activeThread.id,
      prompt,
      attachments,
      agentId: activeThread.agentId,
      permissionMode: activeThread.permissionMode,
      model: activeThread.model,
      reasoningEffort: activeThread.reasoningEffort,
      dispatchMode,
    });
    if (!result.ok && result.error) {
      setBannerMessage(result.error);
    }
  };

  const handleSelectModel = async (selection: {
    agentId: AgentId;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) => {
    if (!activeThread) return;
    const participantKey = makeParticipantKey(selection.agentId, selection.model);
    const nextState = await api.updateThreadSettings(activeThread.id, {
      agentId: selection.agentId,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort,
      ...(selection.reasoningEffort
        ? { memberEfforts: { [participantKey]: selection.reasoningEffort } }
        : {}),
    });
    setState(nextState);
  };

  const handleChangeMemberEffort = async (participantKey: string, effort: ReasoningEffort) => {
    if (!activeThread) return;
    const currentActiveKey = makeParticipantKey(activeThread.agentId, activeThread.model);
    const nextState = await api.updateThreadSettings(activeThread.id, {
      memberEfforts: { [participantKey]: effort },
      ...(participantKey === currentActiveKey ? { reasoningEffort: effort } : {}),
    });
    setState(nextState);
  };

  const handleChangePermissionMode = async (permissionMode: PermissionMode) => {
    if (!activeThread) return;
    const nextState = await api.updateThreadSettings(activeThread.id, { permissionMode });
    setState(nextState);
  };

  const handleCycleRelayMode = async () => {
    if (!activeThread) return;
    const nextMode: RelayMode =
      relayMode === "auto" ? "confirm" : relayMode === "confirm" ? "manual" : "auto";
    const nextState = await api.updateThreadSettings(activeThread.id, {
      relayMode: nextMode,
      autoRelayEnabled: nextMode !== "manual",
    });
    setState(nextState);
  };

  const handleConfirmPendingRelay = async (options: {
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
  }) => {
    if (!activeThread) return;
    setBannerMessage(null);
    nearBottomRef.current = true;
    const res = await api.confirmPendingRelay({
      threadId: activeThread.id,
      ...options,
    });
    if (!res.ok && res.error) {
      setBannerMessage(res.error);
    }
  };

  const handleCancelPendingRelay = async () => {
    if (!activeThread) return;
    const nextState = await api.cancelPendingRelay(activeThread.id);
    setState(nextState);
  };

  const handleRollbackCheckpoint = async (turnId: string, targetTree: string) => {
    if (!activeThread || !effectiveCwd) return;
    setBannerMessage(null);
    const res = await api.rollbackToCheckpoint(effectiveCwd, activeThread.id, turnId, targetTree);
    if (!res.ok) {
      setBannerMessage(res.error ?? "回滚检查点失败");
      return;
    }
    if (res.state) {
      setState(res.state);
    }
    setGitRefreshTick((tick) => tick + 1);
    setBannerMessage("已将工作区代码回滚到该轮修改前的状态。");
  };

  const handleMergeWorktree = async () => {
    if (!activeThread) return;
    setBannerMessage(null);
    const res = await api.mergeWorktreeThread(activeThread.id);
    setState(res.state);
    setGitRefreshTick((tick) => tick + 1);
    if (!res.ok) {
      setBannerMessage(res.error ?? "合并 Worktree 失败");
    } else {
      setBannerMessage(res.summary ?? "已成功将 Worktree 分支合并回主分支。");
    }
  };

  const handleRemoveWorktree = async () => {
    if (!activeThread) return;
    setBannerMessage(null);
    const res = await api.removeWorktreeThread(activeThread.id);
    setState(res.state);
    setGitRefreshTick((tick) => tick + 1);
    if (!res.ok) {
      setBannerMessage(res.error ?? "清理 Worktree 失败");
    } else {
      setBannerMessage("已清理隔离 Worktree，该会话已切回主工作区。");
    }
  };

  const handleTerminalStart = async () => {
    if (!effectiveCwd) return;
    const res = await api.terminalStart(effectiveCwd);
    setTerminalBuffers((prev) => ({ ...prev, [effectiveCwd]: res.buffer }));
    setTerminalRunningByPath((prev) => ({ ...prev, [effectiveCwd]: res.running }));
  };

  const handleTerminalWrite = async (data: string) => {
    if (!effectiveCwd) return;
    await api.terminalWrite(effectiveCwd, data);
  };

  const handleTerminalStop = async () => {
    if (!effectiveCwd) return;
    await api.terminalStop(effectiveCwd);
    setTerminalRunningByPath((prev) => ({ ...prev, [effectiveCwd]: false }));
  };

  const handleTerminalClear = async () => {
    if (!effectiveCwd) return;
    await api.terminalClear(effectiveCwd);
    setTerminalBuffers((prev) => ({ ...prev, [effectiveCwd]: "" }));
  };

  const handleClearSession = async (agentId: AgentId, participantKey?: string) => {
    if (!activeThread) return;
    const nextState = await api.clearThreadSession(activeThread.id, agentId, participantKey);
    setState(nextState);
  };

  const commitHeaderTitle = () => {
    if (activeThread) {
      const trimmed = headerTitleDraft.trim();
      if (trimmed && trimmed !== activeThread.title) {
        void handleRenameThread(activeThread.id, trimmed);
      }
    }
    setEditingHeaderTitle(false);
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-white text-zinc-900">
      {/* Pane 1: Collapsible Antigravity Left Sidebar */}
      {sidebarOpen && (
        <Sidebar
          workspaces={state.workspaces}
          threads={state.threads}
          activeThreadId={activeThreadId}
          activeRunThreadIds={state.activeRunThreadIds}
          detections={state.agentDetections}
          scanning={scanning}
          onSelectThread={setActiveThreadId}
          onCreateThread={(workspaceId) => void handleCreateThread(workspaceId)}
          onCreateWorktreeThread={(workspaceId) => void handleCreateWorktreeThread(workspaceId)}
          onDeleteThread={(threadId) => void handleDeleteThread(threadId)}
          onRenameThread={(threadId, title) => void handleRenameThread(threadId, title)}
          onAddWorkspace={() => void handleAddWorkspace()}
          onRemoveWorkspace={(workspaceId) => void handleRemoveWorkspace(workspaceId)}
          onRescanAgents={() => void handleRescanAgents()}
          onOpenSettings={() => setShowSettings(true)}
          onCollapse={() => setSidebarOpen(false)}
        />
      )}

      {/* Pane 2: Center Antigravity Agent Conversation Column */}
      <main className="relative flex min-w-0 flex-1 flex-col bg-white">
        {activeThread && activeWorkspace ? (
          <>
            {/* Unified h-11 Minimal Top Bar */}
            <header
              className={cn(
                "drag-region flex h-11 shrink-0 items-center justify-between gap-3 border-b border-zinc-200/75 bg-white/95 pr-3.5 backdrop-blur-md",
                sidebarOpen ? "pl-4" : "pl-[76px]",
              )}
            >
              <div className="no-drag flex min-w-0 items-center gap-1.5">
                {!sidebarOpen && (
                  <>
                    <button
                      type="button"
                      onClick={() => setSidebarOpen(true)}
                      title="展开侧边栏 (⌘B)"
                      className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <PanelLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateThread(activeWorkspace.id)}
                      title="新建会话 (⌘N)"
                      className="mr-1 rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <MessageSquarePlus className="h-4 w-4" />
                    </button>
                  </>
                )}

                {editingHeaderTitle ? (
                  <input
                    autoFocus
                    value={headerTitleDraft}
                    onChange={(event) => setHeaderTitleDraft(event.target.value)}
                    onBlur={commitHeaderTitle}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") commitHeaderTitle();
                      if (event.key === "Escape") setEditingHeaderTitle(false);
                    }}
                    className="w-64 rounded-md border border-zinc-300 bg-white px-2 py-0.5 text-[13px] font-medium text-zinc-900 focus:border-zinc-500 focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onDoubleClick={() => {
                      setHeaderTitleDraft(activeThread.title);
                      setEditingHeaderTitle(true);
                    }}
                    title="双击重命名会话"
                    className="min-w-0 truncate rounded-md px-1.5 py-0.5 text-left text-[13.5px] font-semibold tracking-tight text-zinc-900 transition hover:bg-zinc-100"
                  >
                    {activeThread.title}
                  </button>
                )}

                {activeThread.worktreeBranch && (
                  <button
                    type="button"
                    onClick={() => openOrToggleWorkbenchTab("changes")}
                    title={`Git Worktree 隔离分支：${activeThread.worktreeBranch}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-300 bg-[#fafafa] px-2 py-0.5 font-mono text-[10.5px] font-medium text-zinc-800 transition hover:border-zinc-500"
                  >
                    <GitBranch className="h-3 w-3 text-zinc-600" />
                    <span className="max-w-28 truncate">{activeThread.worktreeBranch}</span>
                  </button>
                )}

                {participantHandles.length > 0 && (
                  <div className="ml-1 hidden items-center gap-1 xl:flex">
                    {participantHandles.slice(0, 3).map((item) => (
                      <button
                        key={item.handle}
                        type="button"
                        onClick={() => dispatchMentionInsert(item.handle)}
                        title={`点击在输入框插入 @${item.handle}`}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] transition",
                          item.running
                            ? "border-zinc-900 bg-zinc-900 text-white"
                            : "border-zinc-200/90 bg-white text-zinc-500 hover:border-zinc-400 hover:text-zinc-950",
                        )}
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            item.running ? "animate-pulse bg-white" : "bg-zinc-300",
                          )}
                        />
                        <span className="max-w-32 truncate">@{item.handle}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Right Workbench Controls */}
              <div className="no-drag flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("preview")}
                  title="内置浏览器与编译预览 (⌘⇧P)"
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition",
                    workbenchOpen && workbenchTab === "preview"
                      ? "bg-zinc-900 text-white"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950",
                  )}
                >
                  {previewRunning && (
                    <span
                      className={cn(
                        "h-1.5 w-1.5 animate-pulse rounded-full",
                        workbenchOpen && workbenchTab === "preview" ? "bg-white" : "bg-zinc-900",
                      )}
                    />
                  )}
                  <Globe className="h-3.5 w-3.5" />
                  <span>预览</span>
                </button>

                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("changes")}
                  title="代码变更与 Git Diff (⌘⇧G)"
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition",
                    workbenchOpen && workbenchTab === "changes"
                      ? "bg-zinc-900 text-white"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950",
                  )}
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>变更</span>
                  {gitChangeCount > 0 && (
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0 font-mono text-[10px] font-semibold tabular-nums",
                        workbenchOpen && workbenchTab === "changes"
                          ? "bg-white/20 text-white"
                          : "bg-zinc-200 text-zinc-800",
                      )}
                    >
                      {gitChangeCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("terminal")}
                  title="内置交互终端 (⌘⇧T)"
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition",
                    workbenchOpen && workbenchTab === "terminal"
                      ? "bg-zinc-900 text-white"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950",
                  )}
                >
                  {terminalRunning && (
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        workbenchOpen && workbenchTab === "terminal" ? "bg-white" : "bg-zinc-900",
                      )}
                    />
                  )}
                  <Terminal className="h-3.5 w-3.5" />
                  <span>终端</span>
                </button>

                <span className="mx-0.5 h-3.5 w-px bg-zinc-200" />

                <button
                  type="button"
                  onClick={() => setWorkbenchOpen((prev) => !prev)}
                  title="展开/收起右侧工作台 (⌘\)"
                  className={cn(
                    "rounded-lg p-1.5 transition",
                    workbenchOpen
                      ? "bg-zinc-100 text-zinc-950"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950",
                  )}
                >
                  <PanelRight className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  title="智能体设置 (⌘,)"
                  className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950"
                >
                  <Settings className="h-4 w-4" />
                </button>
              </div>
            </header>

            {bannerMessage && (
              <div className="flex items-center justify-between border-b border-zinc-200 bg-[#fafafa] px-5 py-2 text-xs text-zinc-700">
                <span>{bannerMessage}</span>
                <button
                  type="button"
                  onClick={() => setBannerMessage(null)}
                  className="text-zinc-400 hover:text-zinc-900"
                >
                  关闭
                </button>
              </div>
            )}

            {/* Main Scrollable Stream / Antigravity Empty State */}
            <div
              ref={scrollContainerRef}
              onScroll={handleScroll}
              className="relative flex-1 overflow-y-auto px-5 py-6"
            >
              {activeThread.turns.length === 0 ? (
                <div className="mx-auto flex min-h-full max-w-[760px] flex-col justify-center py-6">
                  <div className="mb-7 space-y-2.5">
                    <div className="inline-flex items-center gap-2 rounded-full border border-zinc-200/90 bg-[#fafafa] px-3 py-1 text-xs text-zinc-600">
                      <Folder className="h-3.5 w-3.5 text-zinc-400" />
                      <span className="font-medium text-zinc-900">{activeWorkspace.name}</span>
                      {gitBranch && (
                        <>
                          <span className="text-zinc-300">·</span>
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-500">
                            <GitBranch className="h-3 w-3" />
                            {gitBranch}
                          </span>
                        </>
                      )}
                      {activeThread.worktreeBranch && (
                        <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-white">
                          WORKTREE
                        </span>
                      )}
                    </div>

                    <h2 className="text-[22px] font-semibold tracking-tight text-zinc-950">
                      需要我帮你处理什么？
                    </h2>
                    <p className="text-[13px] leading-relaxed text-zinc-500">
                      直接输入需求，或使用{" "}
                      <code className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11.5px] text-zinc-800">
                        @模型
                      </code>{" "}
                      接力 / 并行对比、
                      <code className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11.5px] text-zinc-800">
                        #文件
                      </code>{" "}
                      精准引用路径、
                      <code className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11.5px] text-zinc-800">
                        /指令
                      </code>{" "}
                      调用快捷配方。
                    </p>
                  </div>

                  {readyCatalog.length > 0 && (
                    <div className="mb-6">
                      <div className="mb-2 text-[11px] font-medium text-zinc-400">
                        点击快速 @ 呼唤模型
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {readyCatalog.map((item) => (
                          <button
                            key={item.participantKey}
                            type="button"
                            onClick={() => dispatchMentionInsert(item.handle)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white px-2.5 py-1.5 text-xs transition hover:border-zinc-400 hover:bg-[#fafafa]"
                          >
                            <span className="flex h-4 w-4 items-center justify-center rounded bg-zinc-900 font-mono text-[9px] font-bold text-white">
                              {getAgentMonogram(item.agentId)}
                            </span>
                            <span className="font-mono text-[12px] font-medium text-zinc-900">
                              @{item.handle}
                            </span>
                            {item.contextWindow && (
                              <span className="font-mono text-[10.5px] text-zinc-400">
                                {formatCompactTokens(item.contextWindow)}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (starterPrimary && starterReviewer) {
                          dispatchDraftReplace(
                            `@${starterPrimary.handle} 帮我实现本次改动，完成后请 @${starterReviewer.handle} 逐项审核代码质量与边界情况，审核通过后由对方汇报最终结论。`,
                          );
                        } else {
                          dispatchDraftReplace("帮我完成本次代码改动，并给出自检与验证结论。");
                        }
                      }}
                      className="group rounded-2xl border border-zinc-200/85 bg-white p-4 text-left transition hover:border-zinc-400 hover:bg-[#fafafa]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200/90 bg-[#fafafa] text-zinc-700 transition group-hover:border-zinc-900 group-hover:bg-zinc-900 group-hover:text-white">
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-zinc-900" />
                      </div>
                      <div className="mt-3 text-[13px] font-semibold text-zinc-900">
                        修改 + 自动接力审查
                      </div>
                      <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                        {starterPrimary && starterReviewer
                          ? `@${starterPrimary.handle} 编写改动 → @${starterReviewer.handle} 自动审核并汇报`
                          : "按需指定执行与审查模型，自动接力闭环"}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        dispatchDraftReplace(
                          "先梳理一下当前项目的目录结构、核心入口、技术栈和关键数据流，用简洁表格总结。",
                        )
                      }
                      className="group rounded-2xl border border-zinc-200/85 bg-white p-4 text-left transition hover:border-zinc-400 hover:bg-[#fafafa]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200/90 bg-[#fafafa] text-zinc-700 transition group-hover:border-zinc-900 group-hover:bg-zinc-900 group-hover:text-white">
                          <Layers className="h-3.5 w-3.5" />
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-zinc-900" />
                      </div>
                      <div className="mt-3 text-[13px] font-semibold text-zinc-900">
                        项目架构快速摸底
                      </div>
                      <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                        扫描目录结构、依赖栈与核心模块，快速建立全局上下文
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        dispatchDraftReplace(
                          "帮我排查当前项目中的潜在 Bug、类型问题和性能瓶颈，按严重程度列出位置与修复建议。",
                        )
                      }
                      className="group rounded-2xl border border-zinc-200/85 bg-white p-4 text-left transition hover:border-zinc-400 hover:bg-[#fafafa]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200/90 bg-[#fafafa] text-zinc-700 transition group-hover:border-zinc-900 group-hover:bg-zinc-900 group-hover:text-white">
                          <Bug className="h-3.5 w-3.5" />
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-zinc-900" />
                      </div>
                      <div className="mt-3 text-[13px] font-semibold text-zinc-900">
                        定位问题与质量巡检
                      </div>
                      <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                        检索边界漏洞、隐蔽报错与可维护性风险，输出修复清单
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        dispatchDraftReplace(
                          "查看当前工作区的 git diff，总结所有未提交改动并检查是否存在遗漏或回归风险。",
                        )
                      }
                      className="group rounded-2xl border border-zinc-200/85 bg-white p-4 text-left transition hover:border-zinc-400 hover:bg-[#fafafa]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200/90 bg-[#fafafa] text-zinc-700 transition group-hover:border-zinc-900 group-hover:bg-zinc-900 group-hover:text-white">
                          <Sparkles className="h-3.5 w-3.5" />
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-zinc-900" />
                      </div>
                      <div className="mt-3 text-[13px] font-semibold text-zinc-900">
                        审查未提交的 Git 改动
                      </div>
                      <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                        检查本地 Diff、核对回归风险，必要时直接给出提交说明
                      </div>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mx-auto w-full max-w-[960px] space-y-6 pb-4">
                  {renderBlocks.map((block) =>
                    block.kind === "parallel" ? (
                      <div key={block.groupId} className="space-y-2.5">
                        <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500">
                          <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-[#fafafa] px-2.5 py-0.5 font-medium text-zinc-700">
                            <Columns2 className="h-3 w-3 text-zinc-900" />
                            <span>并行方案对比 · {block.turns.length} 个模型同时回答</span>
                          </span>
                          <span className="h-px flex-1 bg-zinc-200/70" />
                        </div>
                        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                          {block.turns.map((turn) => (
                            <MessageTurn
                              key={turn.id}
                              turn={turn}
                              previousTurnRole={block.prevRole}
                              effectiveCwd={effectiveCwd}
                              compactParallel
                              onMentionHandle={dispatchMentionInsert}
                              onRollbackCheckpoint={handleRollbackCheckpoint}
                              onQuoteText={dispatchDraftReplace}
                              onAdoptParallel={(handle) =>
                                dispatchDraftReplace(
                                  `采纳 @${handle} 的方案，请基于此方案继续落地实施：`,
                                )
                              }
                            />
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div key={block.turn.id} className="mx-auto w-full max-w-[760px]">
                        <MessageTurn
                          turn={block.turn}
                          previousTurnRole={block.prevRole}
                          effectiveCwd={effectiveCwd}
                          onMentionHandle={dispatchMentionInsert}
                          onRollbackCheckpoint={handleRollbackCheckpoint}
                          onQuoteText={dispatchDraftReplace}
                        />
                      </div>
                    ),
                  )}

                  {activeThread.pendingRelay && (
                    <div className="mx-auto w-full max-w-[760px]">
                      <PendingRelayCard
                        pending={activeThread.pendingRelay}
                        detections={state.agentDetections}
                        onConfirm={handleConfirmPendingRelay}
                        onCancel={handleCancelPendingRelay}
                      />
                    </div>
                  )}

                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>

            {showScrollBottom && (
              <div className="pointer-events-none absolute right-0 bottom-40 left-0 z-20 flex justify-center">
                <button
                  type="button"
                  onClick={scrollToBottom}
                  className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-zinc-200/95 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-[0_4px_16px_rgba(0,0,0,0.08)] backdrop-blur-md transition hover:border-zinc-400 hover:text-zinc-950"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                  <span>回到底部</span>
                </button>
              </div>
            )}

            <Composer
              thread={activeThread}
              workspaceName={activeWorkspace.name}
              effectiveCwd={effectiveCwd}
              gitBranch={gitBranch}
              gitChangeCount={gitChangeCount}
              previewRunning={previewRunning}
              terminalRunning={terminalRunning}
              relayMode={relayMode}
              slashCommands={slashCommands}
              detections={state.agentDetections}
              isRunning={isRunning}
              draftCommand={draftCommand}
              onSend={handleSend}
              onAbort={() => api.abortRun(activeThread.id)}
              onSelectModel={handleSelectModel}
              onChangePermissionMode={handleChangePermissionMode}
              onChangeMemberEffort={handleChangeMemberEffort}
              onCycleRelayMode={() => void handleCycleRelayMode()}
              onOpenChanges={() => openOrToggleWorkbenchTab("changes")}
              onOpenPreview={() => openOrToggleWorkbenchTab("preview")}
              onOpenTerminal={() => openOrToggleWorkbenchTab("terminal")}
              onClearSession={handleClearSession}
              onOpenSettings={() => setShowSettings(true)}
            />
          </>
        ) : (
          <div className="flex h-full flex-col bg-white">
            <div
              className={cn(
                "drag-region flex h-11 shrink-0 items-center border-b border-zinc-200/70 pr-4",
                sidebarOpen ? "pl-4" : "pl-[76px]",
              )}
            >
              {!sidebarOpen && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  title="展开侧边栏 (⌘B)"
                  className="no-drag rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950"
                >
                  <PanelLeft className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="flex flex-1 items-center justify-center p-8">
              <div className="w-full max-w-xl space-y-6">
                <div className="space-y-2">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-900 font-mono text-sm font-bold text-white shadow-sm">
                    OR
                  </div>
                  <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Orchestrator</h1>
                  <p className="text-sm leading-relaxed text-zinc-500">
                    纯本地多智能体统筹工作台。直接连接本机已安装的 DeepSeek Harness、ZCode 与 Codex，随时 @ 任意模型自动接力或并行对比协作。
                  </p>
                </div>

                <div className="divide-y divide-zinc-200/80 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white shadow-[0_1px_4px_rgba(0,0,0,0.03)]">
                  {AGENT_ORDER.map((id) => {
                    const desc = AGENT_DESCRIPTORS[id];
                    const det = state.agentDetections[id];
                    const ready = det.status === "ready";
                    const modelCount = det.models?.length ?? 0;
                    return (
                      <div key={id} className="flex items-center justify-between px-4 py-3.5 text-xs">
                        <div className="flex items-center gap-3">
                          <span
                            className={cn(
                              "flex h-7 w-7 items-center justify-center rounded-lg font-mono text-[10.5px] font-bold",
                              ready
                                ? "bg-zinc-900 text-white"
                                : "border border-zinc-200 bg-zinc-50 text-zinc-400",
                            )}
                          >
                            {getAgentMonogram(id)}
                          </span>
                          <div>
                            <div className="font-semibold text-zinc-900">{desc.name}</div>
                            <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                              {det.version ?? det.detail}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {ready && modelCount > 0 && (
                            <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[10.5px] text-zinc-600">
                              {modelCount} 模型
                            </span>
                          )}
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                              ready
                                ? "border-zinc-200 bg-[#fafafa] text-zinc-800"
                                : "border-zinc-200/70 bg-white text-zinc-400",
                            )}
                          >
                            <span
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                ready ? "bg-zinc-900" : "bg-zinc-300",
                              )}
                            />
                            {ready ? "已就绪" : "未就绪"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleAddWorkspace()}
                    className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-medium text-white shadow-xs transition hover:bg-zinc-700"
                  >
                    <FolderPlus className="h-4 w-4" />
                    <span>选择本地项目</span>
                  </button>
                  {state.workspaces[0] && (
                    <button
                      type="button"
                      onClick={() => void handleCreateThread(state.workspaces[0].id)}
                      className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50"
                    >
                      <MessageSquarePlus className="h-4 w-4" />
                      <span>新建会话</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowSettings(true)}
                    className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-medium text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-50"
                  >
                    <Settings className="h-4 w-4" />
                    <span>智能体设置</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Pane 3: Unified Resizable Antigravity Right Workbench (Preview / Changes / Terminal / Context) */}
      {activeThread && activeWorkspace && workbenchOpen && (
        <WorkbenchPanel
          activeTab={workbenchTab}
          workspace={activeWorkspace}
          effectiveCwd={effectiveCwd}
          thread={activeThread}
          detections={state.agentDetections}
          previewState={activePreviewState}
          terminalOutput={terminalOutput}
          terminalRunning={terminalRunning}
          gitChangeCount={gitChangeCount}
          refreshSignal={gitRefreshTick}
          onChangeTab={setWorkbenchTab}
          onUpdatePreviewState={(nextState) =>
            setPreviewStates((prev) => ({
              ...prev,
              [nextState.workspacePath]: nextState,
            }))
          }
          onTerminalStart={handleTerminalStart}
          onTerminalWrite={handleTerminalWrite}
          onTerminalStop={handleTerminalStop}
          onTerminalClear={handleTerminalClear}
          onAttachScreenshot={dispatchAttachImage}
          onSendErrorToComposer={dispatchDraftReplace}
          onMentionHandle={dispatchMentionInsert}
          onChangeMemberEffort={handleChangeMemberEffort}
          onSaveWorkspaceRules={handleSaveWorkspaceRules}
          onClearSession={handleClearSession}
          onMergeWorktree={handleMergeWorktree}
          onRemoveWorktree={handleRemoveWorktree}
          onClose={() => setWorkbenchOpen(false)}
        />
      )}

      <AgentSettingsModal
        key={showSettings ? "open" : "closed"}
        open={showSettings}
        configs={state.agentConfigs}
        detections={state.agentDetections}
        preferences={preferences}
        slashCommands={slashCommands}
        scanning={scanning}
        onClose={() => setShowSettings(false)}
        onRescan={handleRescanAgents}
        onSaveConfig={handleSaveAgentConfig}
        onUpdatePreferences={handleUpdatePreferences}
        onSaveSlashCommands={handleSaveSlashCommands}
      />
    </div>
  );
}
