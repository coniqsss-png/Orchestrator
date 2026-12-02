import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Columns2,
  Download,
  FileCode2,
  FolderPlus,
  GitBranch,
  Globe,
  Info,
  MessageSquarePlus,
  PanelLeft,
  PanelRight,
  Play,
  Search,
  Settings,
  SlidersHorizontal,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { makeParticipantKey } from "../shared/catalog";
import { buildConversationRenderBlocks } from "../shared/dispatch";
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
  type PermissionMode,
  type PreviewWorkspaceState,
  type ReasoningEffort,
  type RelayMode,
  type SlashCommand,
  type StreamEvent,
  type Thread,
  type Turn,
  type Workspace,
} from "../shared/types";
import { AgentSettingsModal } from "./components/AgentSettingsModal";
import { CollaborationProcessDrawer } from "./components/CollaborationProcessDrawer";
import { Composer, type ComposerDraftCommand } from "./components/Composer";
import type { FileViewerOpenCommand } from "./components/FileViewerPanel";
import { GroupChatModal } from "./components/GroupChatModal";
import type { FileLinkClickPayload } from "./components/MarkdownBlock";
import { MessageTurn, type ReplyToPreview } from "./components/MessageTurn";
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
  const [repoSearchFocusTick, setRepoSearchFocusTick] = useState(0);
  const [gitSummary, setGitSummary] = useState<GitStatusSnapshot | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState("");
  const [draftCommand, setDraftCommand] = useState<ComposerDraftCommand | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [compactingThreadId, setCompactingThreadId] = useState<string | null>(null);
  const [fileOpenCommand, setFileOpenCommand] = useState<FileViewerOpenCommand | null>(null);
  const [groupModal, setGroupModal] = useState<{
    open: boolean;
    workspaceId: string;
    editingThread: Thread | null;
  }>({ open: false, workspaceId: "", editingThread: null });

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
  const isGroupChat = activeThread?.mode === "group";

  const renderBlocks = useMemo(
    () =>
      activeThread
        ? buildConversationRenderBlocks(activeThread.turns, {
            isGroupChat: activeThread.mode === "group",
          })
        : [],
    [activeThread],
  );

  const runningMemberKeys = useMemo(() => {
    const set = new Set<string>();
    if (!activeThread) return set;
    for (const turn of activeThread.turns) {
      if (turn.role === "assistant" && turn.status === "running") {
        if (turn.memberId) set.add(turn.memberId);
        if (turn.memberHandle) set.add(turn.memberHandle);
      }
    }
    return set;
  }, [activeThread]);

  const groupReplyPreviewMap = useMemo(() => {
    const map = new Map<string, ReplyToPreview>();
    if (!activeThread || activeThread.mode !== "group") return map;
    const shortName = (handle: string) =>
      handle.includes("/") ? handle.split("/").slice(1).join("/") : handle;
    const excerptOf = (text: string) => {
      const compact = text
        .replace(/```[\s\S]*?```/g, " [代码] ")
        .replace(/[#*_>`~]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!compact) return undefined;
      return compact.length > 68 ? `${compact.slice(0, 68)}…` : compact;
    };

    for (let i = 0; i < activeThread.turns.length; i += 1) {
      const turn = activeThread.turns[i];
      if (turn.role !== "assistant" || !turn.triggeredByHandle) continue;
      const targetLower = turn.triggeredByHandle.toLowerCase();
      let matchedTurn: Turn | undefined;
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = activeThread.turns[j];
        if (
          prev.role === "assistant" &&
          prev.memberHandle &&
          prev.memberHandle.toLowerCase() === targetLower
        ) {
          matchedTurn = prev;
          break;
        }
      }
      map.set(turn.id, {
        handle: shortName(turn.triggeredByHandle),
        excerpt: matchedTurn ? excerptOf(matchedTurn.content) : undefined,
      });
    }
    return map;
  }, [activeThread]);

  const groupTypingTurns = useMemo(() => {
    if (!activeThread || activeThread.mode !== "group") return [];
    return activeThread.turns.filter(
      (turn) => turn.role === "assistant" && turn.status === "running",
    );
  }, [activeThread]);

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

  const handleOpenCreateGroup = useCallback((workspaceId: string) => {
    setBannerMessage(null);
    setGroupModal({ open: true, workspaceId, editingThread: null });
  }, []);

  const handleOpenEditGroup = useCallback((thread: Thread) => {
    setBannerMessage(null);
    setGroupModal({ open: true, workspaceId: thread.workspaceId, editingThread: thread });
  }, []);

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
      } else if (key === "f" && event.shiftKey) {
        event.preventDefault();
        setWorkbenchTab("files");
        setWorkbenchOpen(true);
        setRepoSearchFocusTick((tick) => tick + 1);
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

  const handlePickAndAddWorkspace = async (): Promise<Workspace | null> => {
    const folder = await api.pickWorkspaceFolder();
    if (!folder) return null;
    const nextState = await api.addWorkspace(folder);
    setState(nextState);
    return nextState.workspaces.find((item) => item.path === folder) ?? nextState.workspaces[0] ?? null;
  };

  const handleAddWorkspace = async () => {
    const added = await handlePickAndAddWorkspace();
    if (!added) return;
    const snapshot = await api.getState();
    setState(snapshot);
    const existingThread = snapshot.threads.find((item) => item.workspaceId === added.id);
    if (existingThread) {
      setActiveThreadId(existingThread.id);
    } else {
      const created = await api.createThread(added.id);
      setState(created.state);
      setActiveThreadId(created.thread.id);
    }
  };

  const handleChangeThreadWorkspace = async (workspaceId: string) => {
    if (!activeThread || activeThread.workspaceId === workspaceId) return;
    const targetWs = state.workspaces.find((ws) => ws.id === workspaceId);
    const nextState = await api.updateThreadSettings(activeThread.id, { workspaceId });
    setState(nextState);
    setGitRefreshTick((tick) => tick + 1);
    if (targetWs) {
      setBannerMessage(
        activeThread.turns.length > 0
          ? `已将当前${activeThread.mode === "group" ? "群聊" : "会话"}工作区切换至「${targetWs.name}」，后续命令将在新目录中执行。`
          : `工作区已切换至「${targetWs.name}」。`,
      );
    }
  };

  const handleAddAndSwitchWorkspace = async () => {
    const added = await handlePickAndAddWorkspace();
    if (!added) return;
    if (activeThread) {
      const nextState = await api.updateThreadSettings(activeThread.id, { workspaceId: added.id });
      setState(nextState);
      setGitRefreshTick((tick) => tick + 1);
      setBannerMessage(`已添加并切换至工作区「${added.name}」。`);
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
    options?: { interrupt?: boolean },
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
      interrupt: options?.interrupt,
    });
    if (!result.ok && result.error) {
      setBannerMessage(result.error);
    }
  };

  const handleCreateGroupThread = async (input: CreateGroupThreadInput) => {
    setBannerMessage(null);
    const created = await api.createGroupThread(input);
    setState(created.state);
    setActiveThreadId(created.thread.id);
  };

  const handleUpdateGroupThread = async (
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
    setBannerMessage(null);
    const nextState = await api.updateThreadSettings(threadId, patch);
    setState(nextState);
    if (patch.workspaceId) {
      setGitRefreshTick((tick) => tick + 1);
    }
  };

  const handleCycleGroupMode = async () => {
    if (!activeThread || activeThread.mode !== "group") return;
    const current: GroupChatMode = activeThread.groupMode ?? "free";
    const next: GroupChatMode =
      current === "free" ? "round-robin" : current === "round-robin" ? "broadcast" : "free";
    const nextState = await api.updateThreadSettings(activeThread.id, { groupMode: next });
    setState(nextState);
  };

  const handleCycleGroupMaxRounds = async () => {
    if (!activeThread || activeThread.mode !== "group") return;
    const options = [4, 6, 8, 12, 0];
    const current = activeThread.groupMaxRounds ?? 6;
    const idx = options.indexOf(current);
    const next = options[(idx + 1) % options.length] ?? 6;
    const nextState = await api.updateThreadSettings(activeThread.id, { groupMaxRounds: next });
    setState(nextState);
  };

  const handleContinueGroupChat = async () => {
    if (!activeThread || activeThread.mode !== "group") return;
    setBannerMessage(null);
    nearBottomRef.current = true;
    const res = await api.continueGroupChat(activeThread.id);
    if (!res.ok && res.error) {
      setBannerMessage(res.error);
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

  const handleRetryTurn = async (turnId: string, options?: { rollbackCode?: boolean }) => {
    if (!activeThread) return;
    setBannerMessage(null);
    const res = await api.retryTurn(activeThread.id, turnId, options);
    if (res.state) {
      setState(res.state);
    }
    if (!res.ok) {
      setBannerMessage(res.error ?? "重试失败。");
    } else if (options?.rollbackCode) {
      setGitRefreshTick((tick) => tick + 1);
    }
  };

  const handleEditAndResend = async (
    userTurnId: string,
    newPrompt: string,
    options?: { rollbackCode?: boolean },
  ) => {
    if (!activeThread) return;
    setBannerMessage(null);
    const res = await api.editAndResendTurn(activeThread.id, userTurnId, newPrompt, options);
    if (res.state) {
      setState(res.state);
    }
    if (!res.ok) {
      setBannerMessage(res.error ?? "编辑重发失败。");
    } else if (options?.rollbackCode) {
      setGitRefreshTick((tick) => tick + 1);
    }
  };

  const handleForkThread = async (turnId: string) => {
    if (!activeThread) return;
    setBannerMessage(null);
    const res = await api.forkThread(activeThread.id, turnId);
    if (!res.ok || !res.state || !res.thread) {
      setBannerMessage(res.error ?? "分叉会话失败。");
      return;
    }
    setState(res.state);
    setActiveThreadId(res.thread.id);
    setBannerMessage(`已从此处分叉出独立会话「${res.thread.title}」，原会话保持不变。`);
  };

  const handleExportMarkdown = async () => {
    if (!activeThread) return;
    const res = await api.exportThreadMarkdown(activeThread.id);
    if (res.canceled) return;
    if (!res.ok) {
      setBannerMessage(res.error ?? "导出 Markdown 失败。");
      return;
    }
    setBannerMessage(`已导出对话到 ${res.filePath}`);
  };

  const turnHasSubsequentCodeChanges = (turnId: string): boolean => {
    if (!activeThread) return false;
    const idx = activeThread.turns.findIndex((t) => t.id === turnId);
    if (idx < 0) return false;
    // Walk back to triggering user turn when checking an assistant turn
    let startIdx = idx;
    if (activeThread.turns[idx].role !== "user") {
      for (let i = idx; i >= 0; i -= 1) {
        if (activeThread.turns[i].role === "user") {
          startIdx = i;
          break;
        }
      }
    }
    return activeThread.turns
      .slice(startIdx)
      .some((t) => Boolean(t.checkpoint && t.checkpoint.changedFiles > 0 && !t.checkpoint.rolledBackAt));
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
          onOpenCreateGroup={handleOpenCreateGroup}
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
                    {isGroupChat && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10.5px] font-semibold text-brand-700 ring-1 ring-brand-100 ring-inset">
                        <Users className="h-3 w-3" />
                        <span>群聊</span>
                      </span>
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

                    {!isGroupChat && participantHandles.length > 0 && (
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
                {!isEmptyThread && (
                  <button
                    type="button"
                    onClick={() => void handleExportMarkdown()}
                    title="导出当前会话为 Markdown"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span className="hidden @[900px]:inline">导出</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setWorkbenchTab("files");
                    setWorkbenchOpen(true);
                    setRepoSearchFocusTick((tick) => tick + 1);
                  }}
                  title="全仓库代码搜索 (⌘⇧F)"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                >
                  <Search className="h-3.5 w-3.5" />
                  {!isEmptyThread && <span className="hidden @[860px]:inline">搜代码</span>}
                </button>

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

            {/* Group Chat Roster & Live Presence Bar */}
            {!isEmptyThread && isGroupChat && (
              <div className="shrink-0 border-b border-zinc-200/70 bg-white px-5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {(activeThread.members ?? []).map((member) => {
                      const speaking =
                        runningMemberKeys.has(member.id) || runningMemberKeys.has(member.handle);
                      const shortNickname = member.handle.includes("/")
                        ? member.handle.split("/").slice(1).join("/")
                        : member.handle;
                      return (
                        <button
                          key={member.id}
                          type="button"
                          onClick={() => dispatchMentionInsert(member.handle)}
                          title={`点击在输入框 @${member.handle}${member.role ? `（${member.role}）` : ""}`}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium ring-1 transition ring-inset",
                            speaking
                              ? "bg-brand-50 text-brand-700 ring-brand-200"
                              : "bg-zinc-50/70 text-zinc-700 ring-zinc-200/80 hover:bg-white hover:text-zinc-950 hover:ring-zinc-300",
                          )}
                        >
                          <span className="relative flex shrink-0 items-center justify-center">
                            <ModelLogoIcon
                              agentId={member.agentId}
                              model={member.model}
                              handle={member.handle}
                              className="h-3.5 w-3.5"
                            />
                            <span
                              className={cn(
                                "absolute -right-0.5 -bottom-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-white",
                                speaking ? "animate-pulse bg-brand-500" : "bg-emerald-500",
                              )}
                            />
                          </span>
                          <span className="max-w-44 truncate">{shortNickname}</span>
                          {member.role && (
                            <span className="rounded bg-white px-1.5 py-0 text-[10px] font-medium text-zinc-500 ring-1 ring-zinc-200/70 ring-inset">
                              {member.role}
                            </span>
                          )}
                          {speaking && (
                            <span className="text-[10px] font-normal text-brand-600">输入中</span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {!isRunning && (
                      <button
                        type="button"
                        onClick={() => void handleContinueGroupChat()}
                        title="让 AI 们沿着当前讨论继续自主交流"
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-brand-50 px-2.5 text-[11.5px] font-medium text-brand-700 ring-1 ring-brand-200/80 transition ring-inset hover:bg-brand-100/70"
                      >
                        <Play className="h-3 w-3" />
                        <span>继续讨论</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenEditGroup(activeThread)}
                      title="管理群成员、角色分工与讨论模式"
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-white px-2.5 text-[11.5px] font-medium text-zinc-600 transition hover:border-zinc-300 hover:text-zinc-950"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      <span>管理群聊</span>
                    </button>
                  </div>
                </div>

                {activeThread.groupTopic && (
                  <div className="mt-1.5 truncate text-[11.5px] text-zinc-500">
                    <span className="font-medium text-zinc-600">群议题：</span>
                    {activeThread.groupTopic}
                  </div>
                )}
              </div>
            )}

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
              /* Claude Desktop Serene Centered Empty State (Single or Group Chat) */
              <div className="animate-fade-in flex flex-1 flex-col items-center justify-center px-6 pb-20">
                {isGroupChat ? (
                  <div className="mb-6 flex w-full max-w-[660px] flex-col items-center text-center">
                    <div className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-[11.5px] font-medium text-brand-700 ring-1 ring-brand-100 ring-inset">
                      <Users className="h-3.5 w-3.5" />
                      <span>
                        AI 群聊 · {GROUP_CHAT_MODE_LABELS[activeThread.groupMode ?? "free"].label} ·{" "}
                        {activeThread.members?.length ?? 0} 位成员
                      </span>
                    </div>
                    <h2 className="font-serif text-[28px] leading-tight font-normal tracking-[-0.02em] text-zinc-900">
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
                          className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-white hover:text-zinc-950"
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
                        className="inline-flex items-center gap-1 rounded-full border border-dashed border-zinc-300 px-2.5 py-1 text-[11.5px] font-medium text-zinc-500 transition hover:border-zinc-400 hover:text-zinc-900"
                      >
                        <SlidersHorizontal className="h-3 w-3" />
                        <span>调整成员与角色</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <h2 className="mb-7 text-center font-serif text-[32px] leading-tight font-normal tracking-[-0.02em] text-zinc-900">
                    {weekdayGreeting}
                  </h2>
                )}

                <div className="w-full">
                  <Composer
                    centered
                    thread={activeThread}
                    workspaces={state.workspaces}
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
                    onChangeWorkspace={handleChangeThreadWorkspace}
                    onAddWorkspace={() => void handleAddAndSwitchWorkspace()}
                    onCycleRelayMode={() => void handleCycleRelayMode()}
                    onOpenManageGroup={isGroupChat ? () => handleOpenEditGroup(activeThread) : undefined}
                    onCycleGroupMode={isGroupChat ? handleCycleGroupMode : undefined}
                    onCycleGroupMaxRounds={
                      isGroupChat ? handleCycleGroupMaxRounds : undefined
                    }
                    onOpenFiles={() => openOrToggleWorkbenchTab("files")}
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
                  className={cn(
                    "relative flex-1 overflow-y-auto px-6 py-6",
                    isGroupChat ? "bg-[#f7f6f3]" : "bg-white",
                  )}
                >
                  <div
                    className={cn(
                      "mx-auto w-full pb-4",
                      isGroupChat ? "max-w-[780px] space-y-4" : "max-w-[1080px] space-y-6",
                    )}
                  >
                    {renderBlocks.map((block) =>
                      block.kind === "collab-process" ? (
                        <CollaborationProcessDrawer
                          key={block.key}
                          turns={block.turns}
                          defaultExpanded={preferences.collapseIntermediateTurns === false}
                          effectiveCwd={effectiveCwd}
                          disabledActions={isRunning}
                          onMentionHandle={dispatchMentionInsert}
                          onRollbackCheckpoint={handleRollbackCheckpoint}
                          onQuoteText={dispatchDraftReplace}
                          onOpenFile={handleOpenFileLink}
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
                                    "grid grid-cols-1 gap-4 @[720px]:grid-cols-2",
                                    block.turns.length >= 3 && "@[1020px]:grid-cols-3",
                                  )}
                                >
                                  {block.turns.map((turn) => (
                                    <MessageTurn
                                      key={turn.id}
                                      turn={turn}
                                      previousTurnRole={block.prevRole}
                                      effectiveCwd={effectiveCwd}
                                      compactParallel
                                      isGroupChat={isGroupChat}
                                      disabledActions={isRunning}
                                      hasSubsequentCodeChanges={turnHasSubsequentCodeChanges(turn.id)}
                                      onMentionHandle={dispatchMentionInsert}
                                      onRollbackCheckpoint={handleRollbackCheckpoint}
                                      onQuoteText={dispatchDraftReplace}
                                      onOpenFile={handleOpenFileLink}
                                      onRetryTurn={handleRetryTurn}
                                      onForkThread={handleForkThread}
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
                        <div
                          key={block.turn.id}
                          className={cn(
                            "mx-auto w-full",
                            isGroupChat ? "max-w-[780px]" : "max-w-[740px]",
                          )}
                        >
                          <MessageTurn
                            turn={block.turn}
                            previousTurnRole={block.prevRole}
                            effectiveCwd={effectiveCwd}
                            finalReportBadge={block.isFinalReport}
                            isGroupChat={isGroupChat}
                            disabledActions={isRunning}
                            hasSubsequentCodeChanges={turnHasSubsequentCodeChanges(block.turn.id)}
                            replyToPreview={
                              isGroupChat ? groupReplyPreviewMap.get(block.turn.id) : undefined
                            }
                            onMentionHandle={dispatchMentionInsert}
                            onRollbackCheckpoint={handleRollbackCheckpoint}
                            onQuoteText={dispatchDraftReplace}
                            onOpenFile={handleOpenFileLink}
                            onRetryTurn={handleRetryTurn}
                            onEditAndResend={handleEditAndResend}
                            onForkThread={handleForkThread}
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

                    {isGroupChat && isRunning && groupTypingTurns.length > 0 && (
                      <div className="mx-auto flex w-full max-w-[780px] items-center gap-2 pl-12 text-xs text-zinc-500">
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
                      <div className="mx-auto flex w-full max-w-[780px] items-center justify-between gap-3 rounded-2xl border border-zinc-200/80 bg-white/85 px-4 py-2.5 text-xs text-zinc-500 shadow-card">
                        <span className="min-w-0 truncate">
                          本轮群聊暂告一段落 · 随时发消息加入讨论，或让 AI 们继续聊下去
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleContinueGroupChat()}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-1.5 text-xs font-medium text-brand-700 ring-1 ring-brand-200/80 transition ring-inset hover:bg-brand-100/70"
                        >
                          <Play className="h-3 w-3" />
                          <span>继续讨论</span>
                        </button>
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
                  workspaces={state.workspaces}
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
                  onChangeWorkspace={handleChangeThreadWorkspace}
                  onAddWorkspace={() => void handleAddAndSwitchWorkspace()}
                  onCycleRelayMode={() => void handleCycleRelayMode()}
                  onOpenManageGroup={isGroupChat ? () => handleOpenEditGroup(activeThread) : undefined}
                  onCycleGroupMode={isGroupChat ? handleCycleGroupMode : undefined}
                  onCycleGroupMaxRounds={
                    isGroupChat ? handleCycleGroupMaxRounds : undefined
                  }
                  onOpenFiles={() => openOrToggleWorkbenchTab("files")}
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
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCreateThread(state.workspaces[0].id)}
                        className="inline-flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-[13px] font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50"
                      >
                        <MessageSquarePlus className="h-4 w-4" />
                        <span>新建会话</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenCreateGroup(state.workspaces[0].id)}
                        className="inline-flex items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/70 px-4 py-2.5 text-[13px] font-medium text-brand-700 transition hover:bg-brand-100/70"
                      >
                        <Users className="h-4 w-4" />
                        <span>新建群聊</span>
                      </button>
                    </>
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
          searchFocusSignal={repoSearchFocusTick}
          onFileSaved={() => setGitRefreshTick((tick) => tick + 1)}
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

      <GroupChatModal
        open={groupModal.open}
        workspaceId={groupModal.workspaceId}
        workspaces={state.workspaces}
        editingThread={groupModal.editingThread}
        detections={state.agentDetections}
        onClose={() => setGroupModal((prev) => ({ ...prev, open: false }))}
        onAddWorkspace={handlePickAndAddWorkspace}
        onCreate={handleCreateGroupThread}
        onUpdate={handleUpdateGroupThread}
      />
    </div>
  );
}
