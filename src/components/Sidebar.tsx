import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Terminal,
  Trash2,
  Users,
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
import { cn } from "../lib/utils";
import { ModelLogoAvatar } from "./ModelLogo";

interface SidebarProps {
  workspaces: Workspace[];
  threads: Thread[];
  activeThreadId: string | null;
  activeRunThreadIds: string[];
  detections: Record<AgentId, AgentDetection>;
  scanning: boolean;
  onSelectThread: (threadId: string) => void;
  onCreateThread: (workspaceId: string) => void;
  onOpenCreateGroup: (workspaceId: string) => void;
  onCreateWorktreeThread: (workspaceId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onRenameThread: (threadId: string, title: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (workspaceId: string) => void;
  onRescanAgents: () => void;
  onOpenSettings: () => void;
  onCollapse: () => void;
}

function findThreadSearchSnippet(thread: Thread, lowerQuery: string): string | null {
  if (!lowerQuery) return null;
  if (thread.groupTopic && thread.groupTopic.toLowerCase().includes(lowerQuery)) {
    const compact = thread.groupTopic.replace(/\s+/g, " ").trim();
    return compact.length > 56 ? `${compact.slice(0, 56)}…` : compact;
  }
  for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
    const raw = thread.turns[i].content;
    if (!raw) continue;
    const compact = raw.replace(/\s+/g, " ").trim();
    const idx = compact.toLowerCase().indexOf(lowerQuery);
    if (idx < 0) continue;
    const start = Math.max(0, idx - 16);
    const end = Math.min(compact.length, idx + lowerQuery.length + 34);
    const prefix = start > 0 ? "…" : "";
    const suffix = end < compact.length ? "…" : "";
    return `${prefix}${compact.slice(start, end)}${suffix}`;
  }
  return null;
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
  onOpenCreateGroup,
  onCreateWorktreeThread,
  onDeleteThread,
  onRenameThread,
  onAddWorkspace,
  onRemoveWorkspace,
  onRescanAgents,
  onOpenSettings,
  onCollapse,
}: SidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [groupsCollapsed, setGroupsCollapsed] = useState(false);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({});
  const [menuWorkspaceId, setMenuWorkspaceId] = useState<string | null>(null);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const api = window.orchestrator;
  const lowerQuery = query.trim().toLowerCase();
  const runningSet = new Set(activeRunThreadIds);
  const enabledAgents = AGENT_ORDER.filter((id) => detections[id].status !== "disabled");
  const readyCount = enabledAgents.filter((id) => detections[id].status === "ready").length;
  const quickWorkspaceId =
    threads.find((thread) => thread.id === activeThreadId)?.workspaceId ?? workspaces[0]?.id ?? null;
  const workspaceById = new Map(workspaces.map((ws) => [ws.id, ws]));
  const threadSnippetMap = new Map<string, string>();
  if (lowerQuery) {
    for (const thread of threads) {
      const snippet = findThreadSearchSnippet(thread, lowerQuery);
      if (snippet) threadSnippetMap.set(thread.id, snippet);
    }
  }
  const matchedGroupThreads = threads
    .filter((thread) => {
      if (thread.mode !== "group") return false;
      if (!lowerQuery) return true;
      const wsName = workspaceById.get(thread.workspaceId)?.name ?? "";
      return (
        thread.title.toLowerCase().includes(lowerQuery) ||
        wsName.toLowerCase().includes(lowerQuery) ||
        threadSnippetMap.has(thread.id)
      );
    })
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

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

  useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchOpen]);

  const toggleCollapsed = (workspaceId: string) => {
    setCollapsedWorkspaces((prev) => ({ ...prev, [workspaceId]: !prev[workspaceId] }));
  };

  const commitRename = (threadId: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onRenameThread(threadId, trimmed);
    }
    setEditingThreadId(null);
  };

  return (
    <aside className="flex h-full w-[252px] shrink-0 flex-col border-r border-zinc-200/80 bg-sidebar select-none">
      {/* macOS Traffic-Light Bar (Claude Desktop quiet alignment) */}
      <div className="drag-region flex h-12 shrink-0 items-center justify-between pr-2.5 pl-[74px]">
        <button
          type="button"
          onClick={onCollapse}
          title="收起侧边栏 (⌘B)"
          className="no-drag rounded-lg p-1.5 text-zinc-500 transition hover:bg-black/[0.06] hover:text-zinc-900"
        >
          <PanelLeft className="h-[15px] w-[15px]" />
        </button>
        <div className="no-drag flex items-center gap-0.5">
          {quickWorkspaceId && (
            <button
              type="button"
              onClick={() => onCreateThread(quickWorkspaceId)}
              title="新建会话 (⌘N)"
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-black/[0.06] hover:text-zinc-900"
            >
              <Plus className="h-[15px] w-[15px]" />
            </button>
          )}
        </div>
      </div>

      {/* Primary Action + Quiet Nav (Claude Desktop style) */}
      <div className="space-y-0.5 px-2.5 pb-4">
        <button
          type="button"
          onClick={() => (quickWorkspaceId ? onCreateThread(quickWorkspaceId) : onAddWorkspace())}
          title={quickWorkspaceId ? "在当前项目新建会话 (⌘N)" : "选择本地项目目录"}
          className="mb-1 flex w-full items-center gap-2.5 rounded-[10px] bg-black/[0.065] px-2.5 py-[7px] text-left text-[13.5px] font-normal text-zinc-900 transition hover:bg-black/[0.1]"
        >
          <Plus className="h-4 w-4 shrink-0 text-zinc-700" />
          <span className="flex-1">新建</span>
        </button>

        {quickWorkspaceId && (
          <button
            type="button"
            onClick={() => onOpenCreateGroup(quickWorkspaceId)}
            title="在当前项目新建多 AI 群聊"
            className="mb-1 flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left text-[13.5px] font-normal text-zinc-800 transition hover:bg-black/[0.05]"
          >
            <Users className="h-4 w-4 shrink-0 text-brand-600" />
            <span className="flex-1">新建群聊</span>
          </button>
        )}

        {searchOpen ? (
          <div className="relative my-0.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setQuery("");
                  setSearchOpen(false);
                }
              }}
              placeholder="搜索标题或聊天记录…"
              className="w-full rounded-[10px] border border-zinc-300/80 bg-white py-1.5 pr-7 pl-8 text-[13px] text-zinc-900 placeholder:text-zinc-400 focus:border-brand-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSearchOpen(false);
              }}
              title="关闭搜索"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left text-[13.5px] font-normal text-zinc-800 transition hover:bg-black/[0.05]"
          >
            <Search className="h-4 w-4 shrink-0 text-zinc-600" />
            <span>搜索</span>
          </button>
        )}

        <button
          type="button"
          onClick={onAddWorkspace}
          className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left text-[13.5px] font-normal text-zinc-800 transition hover:bg-black/[0.05]"
        >
          <FolderPlus className="h-4 w-4 shrink-0 text-zinc-600" />
          <span>项目</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left text-[13.5px] font-normal text-zinc-800 transition hover:bg-black/[0.05]"
        >
          <Settings className="h-4 w-4 shrink-0 text-zinc-600" />
          <span>设置</span>
        </button>
      </div>

      {/* Dedicated AI Group Chats Section + Workspace Single-Chat List */}
      <div className="flex-1 space-y-3 overflow-y-auto px-2.5 pb-3">
        {workspaces.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300/80 bg-white/60 p-4 text-center">
            <p className="text-[12.5px] text-zinc-600">尚未添加项目目录</p>
            <button
              type="button"
              onClick={onAddWorkspace}
              className="mt-2.5 inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>选择本地项目</span>
            </button>
          </div>
        ) : (
          <>
            {/* Section 1: Dedicated AI Group Chats */}
            {matchedGroupThreads.length > 0 && (
              <div className="space-y-0.5">
                <div className="group flex items-center justify-between gap-1 px-2 py-1">
                  <button
                    type="button"
                    onClick={() => setGroupsCollapsed((prev) => !prev)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-semibold tracking-wide text-brand-700 transition hover:text-brand-800"
                  >
                    <Users className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                    <span className="truncate">AI 群聊</span>
                    <span className="rounded-full bg-brand-50 px-1.5 py-0 font-mono text-[10px] font-medium text-brand-700 tabular-nums">
                      {matchedGroupThreads.length}
                    </span>
                    {!lowerQuery && groupsCollapsed ? (
                      <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                    )}
                  </button>
                  {quickWorkspaceId && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setGroupsCollapsed(false);
                        onOpenCreateGroup(quickWorkspaceId);
                      }}
                      title="新建 AI 群聊"
                      className="rounded-md p-1 text-zinc-400 opacity-0 transition group-hover:opacity-100 hover:bg-black/[0.06] hover:text-zinc-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {(lowerQuery || !groupsCollapsed) && (
                  <div className="space-y-0.5">
                    {matchedGroupThreads.map((thread) => {
                      const active = thread.id === activeThreadId;
                      const running = runningSet.has(thread.id);
                      const ws = workspaceById.get(thread.workspaceId);

                      return (
                        <div
                          key={thread.id}
                          onClick={() => onSelectThread(thread.id)}
                          onDoubleClick={() => {
                            setEditingThreadId(thread.id);
                            setEditingTitle(thread.title);
                          }}
                          className={cn(
                            "group flex cursor-pointer items-center justify-between gap-2 rounded-[10px] px-2.5 py-[7px] transition",
                            active
                              ? "bg-white text-zinc-950 shadow-card ring-1 ring-zinc-200/80 ring-inset"
                              : "text-zinc-800 hover:bg-black/[0.045] hover:text-zinc-950",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {running ? (
                                <span className="relative flex h-1.5 w-1.5 shrink-0">
                                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60" />
                                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-brand-500" />
                                </span>
                              ) : (
                                <Users className="h-3.5 w-3.5 shrink-0 text-brand-500/85" />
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
                                <span
                                  className={cn(
                                    "truncate text-[13px]",
                                    active ? "font-semibold" : "font-medium",
                                  )}
                                >
                                  {thread.title}
                                </span>
                              )}
                            </div>

                            {editingThreadId !== thread.id && (
                              <div className="mt-0.5 flex items-center gap-1.5 pl-5 text-[10.5px] text-zinc-400">
                                {ws && (
                                  <span
                                    title={ws.path}
                                    className="inline-flex min-w-0 items-center gap-1 truncate"
                                  >
                                    <Folder className="h-2.5 w-2.5 shrink-0" />
                                    <span className="truncate">{ws.name}</span>
                                  </span>
                                )}
                                {thread.members && thread.members.length > 0 && (
                                  <span className="shrink-0 tabular-nums">
                                    · {thread.members.length} 位 AI
                                  </span>
                                )}
                              </div>
                            )}

                            {editingThreadId !== thread.id && lowerQuery && threadSnippetMap.get(thread.id) && (
                              <div className="mt-0.5 truncate pl-5 text-[11px] text-zinc-500">
                                {threadSnippetMap.get(thread.id)}
                              </div>
                            )}
                          </div>

                          {editingThreadId !== thread.id && (
                            <div className="flex shrink-0 items-center gap-0.5">
                              {thread.members && thread.members.length > 0 && (
                                <div className="flex items-center -space-x-1 group-hover:hidden">
                                  {thread.members.slice(0, 3).map((m) => (
                                    <ModelLogoAvatar
                                      key={m.id}
                                      agentId={m.agentId}
                                      model={m.model}
                                      handle={m.handle}
                                      size="xs"
                                      shape="circle"
                                      className={active ? "ring-1 ring-white" : "ring-1 ring-sidebar"}
                                    />
                                  ))}
                                </div>
                              )}
                              <div className="hidden items-center gap-0.5 group-hover:flex">
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setEditingThreadId(thread.id);
                                    setEditingTitle(thread.title);
                                  }}
                                  title="重命名群聊"
                                  className="rounded p-0.5 text-zinc-400 transition hover:bg-black/[0.07] hover:text-zinc-900"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onDeleteThread(thread.id);
                                  }}
                                  title="删除群聊"
                                  className="rounded p-0.5 text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="pt-2">
                  <div className="border-t border-zinc-200/80 pt-2.5 px-2 text-[11px] font-medium tracking-wide text-zinc-400">
                    工作区单聊
                  </div>
                </div>
              </div>
            )}

            {/* Section 2: Workspace Single-Chat Threads */}
            {workspaces.map((workspace) => {
              const matchedThreads = threads.filter((thread) => {
                if (thread.mode === "group") return false;
                if (thread.workspaceId !== workspace.id) return false;
                if (!lowerQuery) return true;
                return (
                  thread.title.toLowerCase().includes(lowerQuery) ||
                  workspace.name.toLowerCase().includes(lowerQuery) ||
                  threadSnippetMap.has(thread.id)
                );
              });

              if (lowerQuery && matchedThreads.length === 0) {
                return null;
              }

              const sortedThreads = [...matchedThreads].sort(
                (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
              );

              const isCollapsed = !lowerQuery && Boolean(collapsedWorkspaces[workspace.id]);
              const menuOpen = menuWorkspaceId === workspace.id;

              return (
                <div key={workspace.id} className="space-y-0.5">
                <div className="group relative flex items-center justify-between gap-1 px-2 py-1">
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(workspace.id)}
                    title={workspace.path}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left text-[12px] font-normal text-zinc-500 transition hover:text-zinc-800"
                  >
                    <span className="truncate">{workspace.name}</span>
                    {isCollapsed ? (
                      <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 text-zinc-400">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setCollapsedWorkspaces((prev) => ({ ...prev, [workspace.id]: false }));
                        onCreateThread(workspace.id);
                      }}
                      title="在此目录新建会话"
                      className="rounded-md p-1 opacity-0 transition group-hover:opacity-100 hover:bg-black/[0.06] hover:text-zinc-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setMenuWorkspaceId((prev) => (prev === workspace.id ? null : workspace.id));
                      }}
                      title="更多操作"
                      className="rounded-md p-1 opacity-0 transition group-hover:opacity-100 hover:bg-black/[0.06] hover:text-zinc-800"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {menuOpen && (
                    <div
                      ref={menuRef}
                      className="animate-pop-in absolute top-full right-1 z-30 mt-1 w-48 rounded-xl border border-zinc-200/80 bg-white p-1 shadow-pop"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMenuWorkspaceId(null);
                          setCollapsedWorkspaces((prev) => ({ ...prev, [workspace.id]: false }));
                          onOpenCreateGroup(workspace.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-zinc-800 transition hover:bg-zinc-100"
                      >
                        <Users className="h-3.5 w-3.5 text-brand-500" />
                        <span>新建 AI 群聊</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuWorkspaceId(null);
                          setCollapsedWorkspaces((prev) => ({ ...prev, [workspace.id]: false }));
                          onCreateWorktreeThread(workspace.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-zinc-800 transition hover:bg-zinc-100"
                      >
                        <GitBranch className="h-3.5 w-3.5 text-brand-500" />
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
                  <div className="space-y-0.5">
                    {sortedThreads.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => onCreateThread(workspace.id)}
                        className="w-full rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-zinc-400 transition hover:bg-black/[0.045] hover:text-zinc-700"
                      >
                        + 新建会话
                      </button>
                    ) : (
                      sortedThreads.map((thread) => {
                        const active = thread.id === activeThreadId;
                        const running = runningSet.has(thread.id);

                        return (
                          <div
                            key={thread.id}
                            onClick={() => onSelectThread(thread.id)}
                            onDoubleClick={() => {
                              setEditingThreadId(thread.id);
                              setEditingTitle(thread.title);
                            }}
                            className={cn(
                              "group flex cursor-pointer items-center justify-between gap-2 rounded-[9px] px-2.5 py-[6.5px] text-[13.5px] transition",
                              active
                                ? "bg-black/[0.07] font-medium text-zinc-950"
                                : "font-normal text-zinc-800 hover:bg-black/[0.045] hover:text-zinc-950",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              {running ? (
                                <span className="relative flex h-1.5 w-1.5 shrink-0">
                                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60" />
                                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-brand-500" />
                                </span>
                              ) : thread.mode === "group" ? (
                                <Users className="h-3.5 w-3.5 shrink-0 text-brand-500/90" />
                              ) : null}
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
                                <div className="min-w-0 flex-1">
                                  <div className="truncate">{thread.title}</div>
                                  {lowerQuery && threadSnippetMap.get(thread.id) && (
                                    <div className="mt-0.5 truncate text-[11px] font-normal text-zinc-500">
                                      {threadSnippetMap.get(thread.id)}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>

                            {editingThreadId !== thread.id && (
                              <div className="flex shrink-0 items-center gap-0.5">
                                {thread.mode === "group" && thread.members && thread.members.length > 0 && (
                                  <div className="flex items-center -space-x-1 group-hover:hidden">
                                    {thread.members.slice(0, 3).map((m) => (
                                      <ModelLogoAvatar
                                        key={m.id}
                                        agentId={m.agentId}
                                        model={m.model}
                                        handle={m.handle}
                                        size="xs"
                                        shape="circle"
                                        className="ring-1 ring-sidebar"
                                      />
                                    ))}
                                  </div>
                                )}
                                {thread.worktreeBranch && (
                                  <span
                                    title={`Worktree: ${thread.worktreeBranch}`}
                                    className="rounded bg-black/[0.06] px-1 py-0 font-mono text-[9px] text-zinc-600 group-hover:hidden"
                                  >
                                    WT
                                  </span>
                                )}
                                <div className="hidden items-center gap-0.5 group-hover:flex">
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setEditingThreadId(thread.id);
                                      setEditingTitle(thread.title);
                                    }}
                                    title="重命名"
                                    className="rounded p-0.5 text-zinc-400 transition hover:bg-black/[0.07] hover:text-zinc-900"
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
          })}
          </>
        )}
      </div>

      {/* Bottom Quiet Status Footer (Claude Desktop style) */}
      <div className="flex items-center justify-between border-t border-zinc-200/70 px-2.5 py-2">
        <button
          type="button"
          onClick={onOpenSettings}
          title="管理本机智能体 (⌘,)"
          className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-zinc-700 transition hover:bg-black/[0.05] hover:text-zinc-950"
        >
          <div className="flex items-center -space-x-1">
            {enabledAgents
              .filter((id) => detections[id].status === "ready")
              .slice(0, 4)
              .map((id) => (
                <ModelLogoAvatar
                  key={id}
                  agentId={id}
                  size="sm"
                  shape="circle"
                  title={`${AGENT_DESCRIPTORS[id].name}：已就绪`}
                  className="ring-1 ring-sidebar"
                />
              ))}
          </div>
          <span className="truncate font-normal text-zinc-700 tabular-nums">
            {readyCount}/{enabledAgents.length} 就绪
          </span>
        </button>

        <button
          type="button"
          onClick={onRescanAgents}
          title="重新检测本机智能体"
          className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-black/[0.06] hover:text-zinc-900"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
        </button>
      </div>
    </aside>
  );
}
