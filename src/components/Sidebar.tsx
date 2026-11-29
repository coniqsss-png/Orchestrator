import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  ListFilter,
  MessageCirclePlus,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  type AgentDetection,
  type AgentId,
  type Thread,
  type Workspace,
} from "../../shared/types";
import { cn, formatRelativeTime, getAgentMonogram, getAgentTone } from "../lib/utils";

interface SidebarProps {
  workspaces: Workspace[];
  threads: Thread[];
  activeThreadId: string | null;
  activeRunThreadIds: string[];
  detections: Record<AgentId, AgentDetection>;
  scanning: boolean;
  onSelectThread: (threadId: string) => void;
  onCreateThread: (workspaceId: string) => void;
  onCreateWorktreeThread: (workspaceId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onRenameThread: (threadId: string, title: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (workspaceId: string) => void;
  onRescanAgents: () => void;
  onOpenSettings: () => void;
  onCollapse: () => void;
}

function countDistinctModels(thread: Thread): number {
  const handles = new Set<string>();
  for (const turn of thread.turns) {
    if (turn.role === "assistant" && turn.memberHandle) {
      handles.add(turn.memberHandle);
    }
  }
  return handles.size;
}

export function Sidebar({
  workspaces,
  threads,
  activeThreadId,
  activeRunThreadIds,
  detections,
  scanning,
  onSelectThread,
  onCreateThread,
  onCreateWorktreeThread,
  onDeleteThread,
  onRenameThread,
  onAddWorkspace,
  onRemoveWorkspace,
  onRescanAgents,
  onOpenSettings,
  onCollapse,
}: SidebarProps) {
  const [query, setQuery] = useState("");
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({});
  const [sortByName, setSortByName] = useState<Record<string, boolean>>({});
  const [menuWorkspaceId, setMenuWorkspaceId] = useState<string | null>(null);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);

  const api = window.orchestrator;
  const lowerQuery = query.trim().toLowerCase();
  const runningSet = new Set(activeRunThreadIds);
  const readyCount = AGENT_ORDER.filter((id) => detections[id].status === "ready").length;
  const quickWorkspaceId =
    threads.find((thread) => thread.id === activeThreadId)?.workspaceId ?? workspaces[0]?.id ?? null;

  useEffect(() => {
    if (!menuWorkspaceId) return;
    const handleOutside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setMenuWorkspaceId(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [menuWorkspaceId]);

  const toggleCollapsed = (workspaceId: string) => {
    setCollapsedWorkspaces((prev) => ({ ...prev, [workspaceId]: !prev[workspaceId] }));
  };

  const toggleSort = (workspaceId: string) => {
    setSortByName((prev) => ({ ...prev, [workspaceId]: !prev[workspaceId] }));
  };

  const commitRename = (threadId: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onRenameThread(threadId, trimmed);
    }
    setEditingThreadId(null);
  };

  return (
    <aside className="flex h-full w-[264px] shrink-0 flex-col bg-transparent">
      {/* macOS Traffic-Light Drag Bar (aligned with the floating main panel header) */}
      <div className="drag-region flex h-[52px] shrink-0 items-center justify-between pt-2 pr-2 pl-[80px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="brand-gradient flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[6px] text-white shadow-[0_2px_6px_-2px_rgba(74,116,242,0.6)]">
            <Sparkles className="h-2.5 w-2.5" />
          </span>
          <span className="truncate text-[13px] font-semibold tracking-tight text-zinc-900">Orchestrator</span>
        </div>
        <div className="no-drag flex shrink-0 items-center">
          <button
            type="button"
            onClick={onAddWorkspace}
            title="添加本地项目目录"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900"
          >
            <FolderPlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onCollapse}
            title="收起侧边栏 (⌘B)"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* New Thread + Search */}
      <div className="space-y-1.5 px-2.5 pt-1.5 pb-3">
        {quickWorkspaceId && (
          <button
            type="button"
            onClick={() => onCreateThread(quickWorkspaceId)}
            title="在当前项目新建会话 (⌘N)"
            className="group flex w-full items-center gap-2 rounded-[10px] border border-zinc-200/70 bg-white px-2.5 py-[7px] text-left text-[12.5px] font-medium text-zinc-800 shadow-card transition hover:border-zinc-300"
          >
            <MessageCirclePlus className="h-3.5 w-3.5 text-brand-600" />
            <span className="flex-1">新建会话</span>
            <span className="kbd opacity-70 transition group-hover:opacity-100">⌘N</span>
          </button>
        )}
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索会话…"
            className="w-full rounded-[10px] border border-transparent bg-zinc-200/45 py-1.5 pr-7 pl-8 text-xs text-zinc-800 transition placeholder:text-zinc-400 hover:bg-zinc-200/70 focus:border-brand-300 focus:bg-white focus:shadow-glow focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              title="清空搜索"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Project & Thread Tree */}
      <div className="flex-1 space-y-3 overflow-y-auto px-2 pb-3">
        {workspaces.length === 0 ? (
          <div className="mx-1 rounded-2xl border border-dashed border-zinc-300/80 bg-white/60 p-5 text-center">
            <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
              <FolderPlus className="h-4 w-4" />
            </div>
            <p className="text-xs font-medium text-zinc-700">尚未添加项目目录</p>
            <p className="mt-1 text-[11px] text-zinc-400">选择一个本地代码仓库开始协作</p>
            <button
              type="button"
              onClick={onAddWorkspace}
              className="mt-3 inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>选择目录</span>
            </button>
          </div>
        ) : (
          workspaces.map((workspace) => {
            const matchedThreads = threads.filter((thread) => {
              if (thread.workspaceId !== workspace.id) return false;
              if (!lowerQuery) return true;
              return (
                thread.title.toLowerCase().includes(lowerQuery) ||
                workspace.name.toLowerCase().includes(lowerQuery)
              );
            });

            if (lowerQuery && matchedThreads.length === 0) {
              return null;
            }

            const sortedThreads = sortByName[workspace.id]
              ? [...matchedThreads].sort((a, b) => a.title.localeCompare(b.title, "zh-CN"))
              : [...matchedThreads].sort(
                  (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
                );

            const isCollapsed = !lowerQuery && Boolean(collapsedWorkspaces[workspace.id]);
            const menuOpen = menuWorkspaceId === workspace.id;

            return (
              <div key={workspace.id} className="space-y-0.5">
                <div
                  className={cn(
                    "group relative flex items-center justify-between gap-1 rounded-lg px-2 py-1 transition",
                    menuOpen ? "bg-zinc-200/60" : "hover:bg-zinc-200/45",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(workspace.id)}
                    title={workspace.path}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <span className="text-zinc-400">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </span>
                    {isCollapsed ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    )}
                    <span className="truncate text-[12px] font-semibold text-zinc-600">
                      {workspace.name}
                    </span>
                    {sortedThreads.length > 0 && (
                      <span className="text-[10.5px] text-zinc-400 tabular-nums">
                        {sortedThreads.length}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 text-zinc-400">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setMenuWorkspaceId((prev) => (prev === workspace.id ? null : workspace.id));
                      }}
                      title="更多操作"
                      className="rounded-md p-1 opacity-0 transition group-hover:opacity-100 hover:bg-zinc-200/80 hover:text-zinc-900"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleSort(workspace.id);
                      }}
                      title={sortByName[workspace.id] ? "按最近更新排序" : "按名称排序"}
                      className={cn(
                        "rounded-md p-1 transition hover:bg-zinc-200/80 hover:text-zinc-900",
                        sortByName[workspace.id]
                          ? "text-zinc-800 opacity-100"
                          : "opacity-0 group-hover:opacity-100",
                      )}
                    >
                      <ListFilter className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setCollapsedWorkspaces((prev) => ({ ...prev, [workspace.id]: false }));
                        onCreateThread(workspace.id);
                      }}
                      title="在此目录新建会话 (⌘N)"
                      className="rounded-md p-1 text-zinc-500 opacity-0 transition group-hover:opacity-100 hover:bg-zinc-200/80 hover:text-zinc-900"
                    >
                      <MessageCirclePlus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {menuOpen && (
                    <div
                      ref={menuRef}
                      className="animate-pop-in absolute top-full right-2 z-30 mt-1 w-48 rounded-xl border border-zinc-200/70 bg-white p-1 shadow-pop"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMenuWorkspaceId(null);
                          setCollapsedWorkspaces((prev) => ({ ...prev, [workspace.id]: false }));
                          onCreateWorktreeThread(workspace.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-zinc-800 transition hover:bg-zinc-100"
                      >
                        <GitBranch className="h-3.5 w-3.5 text-violet-500" />
                        <span>新建隔离分支会话</span>
                      </button>
                      <div className="my-1 border-t border-zinc-100" />
                      <button
                        type="button"
                        onClick={() => {
                          setMenuWorkspaceId(null);
                          void api?.openInFinder(workspace.path);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-700 transition hover:bg-zinc-100"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-zinc-400" />
                        <span>在访达中打开</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuWorkspaceId(null);
                          void api?.openInTerminal(workspace.path);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-700 transition hover:bg-zinc-100"
                      >
                        <Terminal className="h-3.5 w-3.5 text-zinc-400" />
                        <span>在终端中打开</span>
                      </button>
                      <div className="my-1 border-t border-zinc-100" />
                      <button
                        type="button"
                        onClick={() => {
                          setMenuWorkspaceId(null);
                          onRemoveWorkspace(workspace.id);
                        }}
                        className="group/del flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-zinc-600 transition hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-zinc-400 group-hover/del:text-rose-500" />
                        <span>移除项目</span>
                      </button>
                    </div>
                  )}
                </div>

                {!isCollapsed && (
                  <div className="space-y-0.5 pl-2">
                    {sortedThreads.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => onCreateThread(workspace.id)}
                        className="w-full rounded-lg py-1.5 pr-2.5 pl-6 text-left text-xs text-zinc-400 transition hover:bg-zinc-200/45 hover:text-zinc-700"
                      >
                        + 新建会话
                      </button>
                    ) : (
                      sortedThreads.map((thread) => {
                        const active = thread.id === activeThreadId;
                        const running = runningSet.has(thread.id);
                        const modelCount = countDistinctModels(thread);

                        return (
                          <div
                            key={thread.id}
                            onClick={() => onSelectThread(thread.id)}
                            onDoubleClick={() => {
                              setEditingThreadId(thread.id);
                              setEditingTitle(thread.title);
                            }}
                            className={cn(
                              "group flex cursor-pointer items-center justify-between gap-2 rounded-[10px] py-[7px] pr-2 pl-5 text-[12.5px] transition",
                              active
                                ? "bg-white font-medium text-zinc-950 shadow-card ring-1 ring-zinc-200/60"
                                : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-950",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              {running && (
                                <span className="relative flex h-1.5 w-1.5 shrink-0">
                                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60" />
                                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-brand-500" />
                                </span>
                              )}
                              {editingThreadId === thread.id ? (
                                <input
                                  autoFocus
                                  value={editingTitle}
                                  onClick={(event) => event.stopPropagation()}
                                  onChange={(event) => setEditingTitle(event.target.value)}
                                  onBlur={() => commitRename(thread.id)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") commitRename(thread.id);
                                    if (event.key === "Escape") setEditingThreadId(null);
                                  }}
                                  className="field w-full px-1.5 py-0.5 text-xs text-zinc-900"
                                />
                              ) : (
                                <span className="truncate">{thread.title}</span>
                              )}
                            </div>

                            {editingThreadId !== thread.id && (
                              <div className="flex shrink-0 items-center gap-1">
                                <div className="flex items-center gap-1 group-hover:hidden">
                                  {thread.worktreeBranch && (
                                    <span
                                      title={`Worktree: ${thread.worktreeBranch}`}
                                      className="inline-flex items-center rounded bg-violet-50 px-1 py-0 font-mono text-[9px] font-semibold text-violet-600 ring-1 ring-violet-100 ring-inset"
                                    >
                                      WT
                                    </span>
                                  )}
                                  {modelCount >= 2 && (
                                    <span className="rounded bg-zinc-200/60 px-1 py-0 font-mono text-[9.5px] font-medium text-zinc-500">
                                      {modelCount}模型
                                    </span>
                                  )}
                                  <span className={cn("text-[11px] tabular-nums", running ? "font-medium text-brand-600" : "text-zinc-400")}>
                                    {running ? "运行中" : formatRelativeTime(thread.updatedAt)}
                                  </span>
                                </div>

                                <div className="hidden items-center gap-0.5 group-hover:flex">
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setEditingThreadId(thread.id);
                                      setEditingTitle(thread.title);
                                    }}
                                    title="重命名"
                                    className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-900"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      onDeleteThread(thread.id);
                                    }}
                                    title="删除会话"
                                    className="rounded p-0.5 text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Agent Status Strip */}
      <div className="flex items-center justify-between px-2.5 pt-1.5 pb-2.5">
        <button
          type="button"
          onClick={onOpenSettings}
          title="管理本机智能体 (⌘,)"
          className="flex min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5 text-xs text-zinc-600 transition hover:bg-zinc-200/50 hover:text-zinc-950"
        >
          <div className="flex items-center gap-[3px]">
            {AGENT_ORDER.map((id) => {
              const ready = detections[id].status === "ready";
              return (
                <span
                  key={id}
                  title={`${AGENT_DESCRIPTORS[id].name}：${ready ? "已就绪" : "未就绪"}`}
                  className={cn(
                    "flex h-[18px] w-[18px] items-center justify-center rounded-[6px] font-mono text-[7.5px] font-bold",
                    ready ? getAgentTone(id).avatar : "bg-zinc-200 text-zinc-400",
                  )}
                >
                  {getAgentMonogram(id)}
                </span>
              );
            })}
          </div>
          <span className="font-medium text-zinc-700 tabular-nums">
            {readyCount}/{AGENT_ORDER.length} 就绪
          </span>
        </button>

        <button
          type="button"
          onClick={onRescanAgents}
          title="重新检测本机智能体"
          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/50 hover:text-zinc-900"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
        </button>
      </div>
    </aside>
  );
}
