import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Columns2,
  FileCode2,
  FolderPlus,
  GitBranch,
  Globe,
  Info,
  MessageSquarePlus,
  PanelLeft,
  PanelRight,
  Settings,
  Terminal,
  X,
} from "lucide-react";
import { makeParticipantKey } from "../shared/catalog";
import { buildConversationRenderBlocks } from "../shared/dispatch";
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
import { CollaborationProcessDrawer } from "./components/CollaborationProcessDrawer";
import { Composer, type ComposerDraftCommand } from "./components/Composer";
import type { FileViewerOpenCommand } from "./components/FileViewerPanel";
import type { FileLinkClickPayload } from "./components/MarkdownBlock";
import { MessageTurn } from "./components/MessageTurn";
import { ModelLogoAvatar, ModelLogoIcon } from "./components/ModelLogo";
import { PendingRelayCard } from "./components/PendingRelayCard";
import { Sidebar } from "./components/Sidebar";
import { WorkbenchPanel, type WorkbenchTab } from "./components/WorkbenchPanel";
import { cn } from "./lib/utils";

const TERMINAL_BUFFER_MAX = 80_000;
const WEEKDAYS_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function getWeekdayGreeting(): string {
  const day = WEEKDAYS_CN[new Date().getDay()] ?? "今天";
  return `${day}快乐，Orchestrator`;
}

function upsertTurn(thread: Thread, nextTurn: Turn): Thread {
  const index = thread.turns.findIndex((item) => item.id === nextTurn.id);
  const turns =
    index >= 0
      ? thread.turns.map((item, idx) => (idx === index ? nextTurn : item))
      : [...thread.turns, nextTurn];
  return { ...thread, turns, updatedAt: new Date().toISOString() };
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
  const [compactingThreadId, setCompactingThreadId] = useState<string | null>(null);
  const [fileOpenCommand, setFileOpenCommand] = useState<FileViewerOpenCommand | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const draftCounterRef = useRef(1);
  const fileCmdCounterRef = useRef(1);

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

  const renderBlocks = useMemo(
    () => (activeThread ? buildConversationRenderBlocks(activeThread.turns) : []),
    [activeThread],
  );

  const participantHandles = useMemo(() => {
    if (!activeThread) return [];
    const seen = new Set<string>();
    const list: Array<{ handle: string; agentId?: AgentId; model?: string; running: boolean }> = [];
    for (const turn of activeThread.turns) {
      if (turn.role === "assistant" && turn.memberHandle) {
        if (!seen.has(turn.memberHandle)) {
          seen.add(turn.memberHandle);
          list.push({
            handle: turn.memberHandle,
            agentId: turn.agentId,
            model: turn.model,
            running: turn.status === "running",
          });
        } else {
          const existing = list.find((item) => item.handle === turn.memberHandle);
          if (existing) {
            if (!existing.model && turn.model) existing.model = turn.model;
            if (turn.status === "running") existing.running = true;
          }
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
        void api.openLocalPath({
          targetPath: payload.path,
          cwd: effectiveCwd,
          hintPaths: payload.hintPaths,
          line: payload.line,
          endLine: payload.endLine,
        });
        return;
      }
      setWorkbenchTab("files");
      setWorkbenchOpen(true);
      setFileOpenCommand({
        id: fileCmdCounterRef.current++,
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
      } else if (key === "e" && event.shiftKey) {
        event.preventDefault();
        openOrToggleWorkbenchTab("files");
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
    return (
      <div className="flex h-full items-center justify-center bg-canvas text-xs text-zinc-400">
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
  const isEmptyThread = activeThread ? activeThread.turns.length === 0 : false;
  const weekdayGreeting = getWeekdayGreeting();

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
    let nextState = await api.updateAgentConfig(agentId, patch);
    if (
      patch.enabled === false &&
      activeThread &&
      activeThread.agentId === agentId &&
      !nextState.activeRunThreadIds.includes(activeThread.id)
    ) {
      const fallbackAgent =
        AGENT_ORDER.find(
          (id) =>
            nextState.agentConfigs[id].enabled !== false &&
            nextState.agentDetections[id].status === "ready",
        ) ?? AGENT_ORDER.find((id) => nextState.agentConfigs[id].enabled !== false);
      if (fallbackAgent) {
        const fallbackModel = nextState.agentDetections[fallbackAgent].models?.[0];
        nextState = await api.updateThreadSettings(activeThread.id, {
          agentId: fallbackAgent,
          model: fallbackModel?.id ?? "",
          reasoningEffort: fallbackModel?.defaultEffort ?? fallbackModel?.supportedEfforts[0],
        });
      }
    }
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

  const handleCompactSession = async (
    agentId: AgentId,
    participantKey?: string,
    focusNote?: string,
  ) => {
    if (!activeThread || !api) return;
    const threadId = activeThread.id;
    setCompactingThreadId(threadId);
    setBannerMessage("正在由当前模型提炼结构化工程状态摘要，请稍候…");
    try {
      const nextState = await api.compactThreadSession(
        threadId,
        agentId,
        participantKey,
        focusNote,
      );
      setState(nextState);
      setBannerMessage(
        "已完成智能上下文压缩：架构认知、代码改动与待办摘要已保存，下条消息将在全新低消耗窗口无缝续接。",
      );
    } finally {
      setCompactingThreadId((prev) => (prev === threadId ? null : prev));
    }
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
    <div className="flex h-full w-full overflow-hidden bg-canvas text-zinc-900">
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

      {/* Pane 2: Pure-White Edge-to-Edge Claude Desktop Main Canvas */}
      <main className="@container relative flex min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {activeThread && activeWorkspace ? (
          <>
            {/* Quiet Minimal Top Bar (borderless on empty state, hairline divider during active conversation) */}
            <header
              className={cn(
                "drag-region flex h-12 shrink-0 items-center justify-between gap-3 bg-white pr-3",
                isEmptyThread ? "border-b border-transparent" : "border-b border-zinc-100",
                sidebarOpen ? "pl-5" : "pl-[74px]",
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

                {!isEmptyThread && (
                  <>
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
                        className="field w-64 px-2 py-0.5 text-[13px] font-medium text-zinc-900"
                      />
                    ) : (
                      <button
                        type="button"
                        onDoubleClick={() => {
                          setHeaderTitleDraft(activeThread.title);
                          setEditingHeaderTitle(true);
                        }}
                        title="双击重命名会话"
                        className="min-w-0 truncate rounded-md px-1.5 py-0.5 text-left text-[13.5px] font-medium tracking-tight text-zinc-900 transition hover:bg-zinc-100"
                      >
                        {activeThread.title}
                      </button>
                    )}

                    {activeThread.worktreeBranch && (
                      <button
                        type="button"
                        onClick={() => openOrToggleWorkbenchTab("changes")}
                        title={`Git Worktree 隔离分支：${activeThread.worktreeBranch}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[10.5px] font-medium text-zinc-600 transition hover:bg-zinc-200/70 hover:text-zinc-900"
                      >
                        <GitBranch className="h-3 w-3 text-zinc-400" />
                        <span className="max-w-28 truncate">{activeThread.worktreeBranch}</span>
                      </button>
                    )}

                    {participantHandles.length > 0 && (
                      <div className="ml-1 hidden items-center gap-1 @[920px]:flex">
                        {participantHandles.slice(0, 3).map((item) => (
                          <button
                            key={item.handle}
                            type="button"
                            onClick={() => dispatchMentionInsert(item.handle)}
                            title={`点击在输入框插入 @${item.handle}`}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 transition ring-inset",
                              item.running
                                ? "bg-brand-50 text-brand-700 ring-brand-100"
                                : "bg-white text-zinc-600 ring-zinc-200 hover:text-zinc-900 hover:ring-zinc-300",
                            )}
                          >
                            <ModelLogoIcon
                              agentId={item.agentId}
                              model={item.model}
                              handle={item.handle}
                              className="h-3 w-3"
                            />
                            <span className="max-w-32 truncate">@{item.handle}</span>
                            {item.running && (
                              <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand-500" />
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Whisper-Quiet Right Workbench Controls */}
              <div className="no-drag flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("files")}
                  title="内置文件预览器 (⌘⇧E)"
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition",
                    workbenchOpen && workbenchTab === "files"
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  <FileCode2 className="h-4 w-4" />
                  {!isEmptyThread && <span className="hidden @[640px]:inline">文件</span>}
                </button>

                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("preview")}
                  title="内置浏览器与编译预览 (⌘⇧P)"
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition",
                    workbenchOpen && workbenchTab === "preview"
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  {previewRunning && (
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                  )}
                  <Globe className="h-4 w-4" />
                  {!isEmptyThread && <span className="hidden @[640px]:inline">预览</span>}
                </button>

                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("changes")}
                  title="代码变更与 Git Diff (⌘⇧G)"
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition",
                    workbenchOpen && workbenchTab === "changes"
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  <GitBranch className="h-4 w-4" />
                  {!isEmptyThread && <span className="hidden @[640px]:inline">变更</span>}
                  {gitChangeCount > 0 && (
                    <span className="min-w-4 rounded-full bg-brand-500 px-1 text-center font-mono text-[10px] leading-4 font-semibold text-white tabular-nums">
                      {gitChangeCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => openOrToggleWorkbenchTab("terminal")}
                  title="内置交互终端 (⌘⇧T)"
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition",
                    workbenchOpen && workbenchTab === "terminal"
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  {terminalRunning && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
                  <Terminal className="h-4 w-4" />
                  {!isEmptyThread && <span className="hidden @[640px]:inline">终端</span>}
                </button>

                <button
                  type="button"
                  onClick={() => setWorkbenchOpen((prev) => !prev)}
                  title="展开/收起右侧工作台 (⌘\)"
                  className={cn(
                    "inline-flex h-8 w-8 items-center justify-center rounded-lg transition",
                    workbenchOpen
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  <PanelRight className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  title="智能体设置 (⌘,)"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                >
                  <Settings className="h-4 w-4" />
                </button>
              </div>
            </header>

            {bannerMessage && (
              <div className="animate-fade-in mx-auto mt-3 flex w-[calc(100%-2.5rem)] max-w-[740px] items-center justify-between gap-3 rounded-xl border border-brand-100 bg-brand-50/60 px-3.5 py-2 text-xs text-zinc-700">
                <span className="flex min-w-0 items-center gap-2">
                  <Info className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                  <span className="min-w-0">{bannerMessage}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setBannerMessage(null)}
                  title="关闭"
                  className="shrink-0 rounded-md p-0.5 text-zinc-400 transition hover:bg-white hover:text-zinc-900"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {isEmptyThread ? (
              /* Claude Desktop Serene Centered Empty State */
              <div className="animate-fade-in flex flex-1 flex-col items-center justify-center px-6 pb-20">
                <h2 className="mb-7 text-center font-serif text-[32px] leading-tight font-normal tracking-[-0.02em] text-zinc-900">
                  {weekdayGreeting}
                </h2>

                <div className="w-full">
                  <Composer
                    centered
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
                    onOpenSettings={() => setShowSettings(true)}
                  />
                </div>
              </div>
            ) : (
              <>
                {/* Main Scrollable Conversation Stream */}
                <div
                  ref={scrollContainerRef}
                  onScroll={handleScroll}
                  className="relative flex-1 overflow-y-auto px-6 py-7"
                >
                  <div className="mx-auto w-full max-w-[960px] space-y-6 pb-4">
                    {renderBlocks.map((block) =>
                      block.kind === "collab-process" ? (
                        <CollaborationProcessDrawer
                          key={block.key}
                          turns={block.turns}
                          defaultExpanded={preferences.collapseIntermediateTurns === false}
                          effectiveCwd={effectiveCwd}
                          onMentionHandle={dispatchMentionInsert}
                          onRollbackCheckpoint={handleRollbackCheckpoint}
                          onQuoteText={dispatchDraftReplace}
                          onOpenFile={handleOpenFileLink}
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
                            return (
                              <>
                                <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500">
                                  <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-0.5 font-medium text-brand-700 ring-1 ring-brand-100 ring-inset">
                                    {runningCount > 0 ? (
                                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-500" />
                                    ) : (
                                      <Columns2 className="h-3 w-3 text-brand-500" />
                                    )}
                                    <span>
                                      {delegator
                                        ? runningCount > 0
                                          ? `并行分工执行 · @${delegator} 派发（${runningCount}/${block.turns.length} 运行中）`
                                          : `并行分工完成 · @${delegator} 派发`
                                        : runningCount > 0
                                          ? `并行执行中 · ${runningCount}/${block.turns.length} 个模型运行中`
                                          : `并行方案对比 · ${block.turns.length} 个模型同时完成`}
                                    </span>
                                  </span>
                                  <span className="h-px flex-1 bg-gradient-to-r from-zinc-200/80 to-transparent" />
                                </div>
                                <div
                                  className={cn(
                                    "grid grid-cols-1 gap-4 xl:grid-cols-2",
                                    block.turns.length >= 3 && "2xl:grid-cols-3",
                                  )}
                                >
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
                                      onOpenFile={handleOpenFileLink}
                                      onAdoptParallel={
                                        block.allowAdopt
                                          ? (handle) =>
                                              dispatchDraftReplace(
                                                `采纳 @${handle} 的方案，请基于此方案继续落地实施：`,
                                              )
                                          : undefined
                                      }
                                    />
                                  ))}
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      ) : (
                        <div key={block.turn.id} className="mx-auto w-full max-w-[740px]">
                          <MessageTurn
                            turn={block.turn}
                            previousTurnRole={block.prevRole}
                            effectiveCwd={effectiveCwd}
                            finalReportBadge={block.isFinalReport}
                            onMentionHandle={dispatchMentionInsert}
                            onRollbackCheckpoint={handleRollbackCheckpoint}
                            onQuoteText={dispatchDraftReplace}
                            onOpenFile={handleOpenFileLink}
                          />
                        </div>
                      ),
                    )}

                    {activeThread.pendingRelay && (
                      <div className="mx-auto w-full max-w-[740px]">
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
                </div>

                {showScrollBottom && (
                  <div className="pointer-events-none absolute right-0 bottom-40 left-0 z-20 flex justify-center">
                    <button
                      type="button"
                      onClick={scrollToBottom}
                      className="animate-pop-in pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-zinc-200/70 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-pop backdrop-blur-md transition hover:text-zinc-950"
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
                  onOpenSettings={() => setShowSettings(true)}
                />
              </>
            )}
          </>
        ) : (
          <div className="flex h-full flex-col bg-white">
            <div
              className={cn(
                "drag-region flex h-12 shrink-0 items-center pr-4",
                sidebarOpen ? "pl-5" : "pl-[74px]",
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
              <div className="animate-fade-in w-full max-w-xl space-y-7">
                <div className="space-y-3">
                  <h1 className="font-serif text-[32px] font-normal tracking-[-0.02em] text-zinc-900">
                    Orchestrator
                  </h1>
                  <p className="text-[14px] leading-relaxed text-zinc-500">
                    纯本地多智能体统筹工作台。直接连接本机已安装的 DeepSeek Harness、ZCode、Codex、Claude Code、OpenCode、Qoder 与 Devin，随时 @ 任意模型自动接力或并行对比协作。
                  </p>
                </div>

                <div className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-1">
                  {AGENT_ORDER.filter(
                    (id) =>
                      state.agentConfigs[id].enabled !== false &&
                      state.agentDetections[id].status !== "disabled",
                  ).map((id) => {
                    const desc = AGENT_DESCRIPTORS[id];
                    const det = state.agentDetections[id];
                    const ready = det.status === "ready";
                    const modelCount = det.models?.length ?? 0;
                    return (
                      <div
                        key={id}
                        className="flex items-center justify-between rounded-xl px-3.5 py-3 text-xs transition hover:bg-white"
                      >
                        <div className="flex items-center gap-3">
                          <ModelLogoAvatar agentId={id} size="lg" muted={!ready} />
                          <div>
                            <div className="text-[13px] font-medium text-zinc-900">{desc.name}</div>
                            <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                              {det.version ?? det.detail}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {ready && modelCount > 0 && (
                            <span className="rounded-md bg-white px-2 py-0.5 font-mono text-[10.5px] text-zinc-500 ring-1 ring-zinc-200/80 ring-inset">
                              {modelCount} 模型
                            </span>
                          )}
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                              ready ? "bg-emerald-50 text-emerald-700" : "bg-zinc-100 text-zinc-400",
                            )}
                          >
                            <span
                              className={cn(
                                "h-1.5 w-1.5 rounded-full",
                                ready ? "bg-emerald-500" : "bg-zinc-300",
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
                    className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-[13px] font-medium text-white transition hover:bg-brand-700"
                  >
                    <FolderPlus className="h-4 w-4" />
                    <span>选择本地项目</span>
                  </button>
                  {state.workspaces[0] && (
                    <button
                      type="button"
                      onClick={() => void handleCreateThread(state.workspaces[0].id)}
                      className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-[13px] font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50"
                    >
                      <MessageSquarePlus className="h-4 w-4" />
                      <span>新建会话</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowSettings(true)}
                    className="inline-flex items-center gap-2 rounded-xl px-3 py-2.5 text-[13px] font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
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

      {/* Pane 3: Flush Edge-to-Edge Resizable Right Workbench (Preview / Changes / Terminal / Context) */}
      {activeThread && activeWorkspace && workbenchOpen && (
        <div className="flex min-h-0 shrink-0">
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
          fileOpenCommand={fileOpenCommand}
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
          onQuoteFileRef={dispatchFileQuoteInsert}
          onOpenFileInViewer={(filePath) => handleOpenFileLink({ path: filePath, label: filePath })}
          onMentionHandle={dispatchMentionInsert}
          onChangeMemberEffort={handleChangeMemberEffort}
          onSaveWorkspaceRules={handleSaveWorkspaceRules}
          onClearSession={handleClearSession}
          onMergeWorktree={handleMergeWorktree}
          onRemoveWorktree={handleRemoveWorktree}
          onClose={() => setWorkbenchOpen(false)}
          />
        </div>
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
