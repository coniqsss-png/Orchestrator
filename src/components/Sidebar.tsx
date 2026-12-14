import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  FolderOpen,
  FolderPlus,
  GitBranch,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  Puzzle,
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
import { isImeComposing } from "../lib/keyboard";
import { useAnimatedPresence } from "../lib/motion";
import { areSidebarPropsEqual } from "../lib/renderMemo";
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
  enabledPluginCount?: number;
  pluginNeedsAttention?: boolean;
  onOpenPluginLibrary?: () => void;
  onOpenSettings: () => void;
  onCollapse: () => void;
}

export function findThreadSearchSnippet(thread: Thread, lowerQuery: string): string | null {
  if (!lowerQuery) return null;
  if (thread.groupTopic && thread.groupTopic.toLowerCase().includes(lowerQuery)) {
    const compact = thread.groupTopic.replace(/\s+/g, " ").trim();
    return compact.length > 56 ? `${compact.slice(0, 56)}…` : compact;
  }
  const hasWhitespace = /\s/.test(lowerQuery);
  for (let i = thread.turns.length - 1; i >= 0; i -= 1) {
    const raw = thread.turns[i].content;
    if (!raw) continue;
    const rawIdx = raw.toLowerCase().indexOf(lowerQuery);
    if (rawIdx >= 0) {
      const winStart = Math.max(0, rawIdx - 80);
      const winEnd = Math.min(raw.length, rawIdx + lowerQuery.length + 140);
      const compact = raw.slice(winStart, winEnd).replace(/\s+/g, " ").trim();
      const localIdx = compact.toLowerCase().indexOf(lowerQuery);
      if (localIdx < 0) continue;
      const start = Math.max(0, localIdx - 16);
      const end = Math.min(compact.length, localIdx + lowerQuery.length + 34);
      const prefix = winStart > 0 || start > 0 ? "…" : "";
      const suffix = winEnd < raw.length || end < compact.length ? "…" : "";
      return `${prefix}${compact.slice(start, end)}${suffix}`;
    }
    if (!hasWhitespace) continue;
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

export const Sidebar = memo(function Sidebar({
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
  enabledPluginCount = 0,
  pluginNeedsAttention = false,
  onOpenPluginLibrary,
  onOpenSettings,
  onCollapse,
}: SidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [groupsCollapsed, setGroupsCollapsed] = useState(false);
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({});
  const [menuWorkspaceId, setMenuWorkspaceId] = useState<string | null>(null);
  const lastMenuWorkspaceIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (menuWorkspaceId) {
      lastMenuWorkspaceIdRef.current = menuWorkspaceId;
    }
  }, [menuWorkspaceId]);
  const menuPresence = useAnimatedPresence(Boolean(menuWorkspaceId), 130);
  const renderedMenuWorkspaceId = menuWorkspaceId ?? lastMenuWorkspaceIdRef.current;
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const renameFinalizedRef = useRef(false);

  const api = typeof window !== "undefined" ? window.orchestrator : undefined;
  const deferredQuery = useDeferredValue(query);
  const lowerQuery = deferredQuery.trim().toLowerCase();
  const runningSet = useMemo(() => new Set(activeRunThreadIds), [activeRunThreadIds]);
  const enabledAgents = useMemo(
    () => AGENT_ORDER.filter((id) => detections[id]?.status !== "disabled"),
    [detections],
  );
  const readyCount = useMemo(
    () => enabledAgents.filter((id) => detections[id]?.status === "ready").length,
    [enabledAgents, detections],
  );
  const quickWorkspaceId = useMemo(
    () =>
      threads.find((thread) => thread.id === activeThreadId)?.workspaceId ??
      workspaces[0]?.id ??
      null,
    [threads, activeThreadId, workspaces],
  );
  const workspaceById = useMemo(
    () => new Map(workspaces.map((ws) => [ws.id, ws])),
    [workspaces],
  );
  const threadSnippetMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!lowerQuery) return map;
    for (const thread of threads) {
      const snippet = findThreadSearchSnippet(thread, lowerQuery);
      if (snippet) map.set(thread.id, snippet);
    }
    return map;
  }, [threads, lowerQuery]);

  const matchedGroupThreads = useMemo(
    () =>
      threads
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
        .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)),
    [threads, lowerQuery, workspaceById, threadSnippetMap],
  );

  const visibleWorkspaceGroups = useMemo(() => {
    const groups: Array<{ workspace: Workspace; sortedThreads: Thread[] }> = [];
    for (const workspace of workspaces) {
      const matched = threads.filter((thread) => {
        if (thread.mode === "group") return false;
        if (thread.workspaceId !== workspace.id) return false;
        if (!lowerQuery) return true;
        return (
          thread.title.toLowerCase().includes(lowerQuery) ||
          workspace.name.toLowerCase().includes(lowerQuery) ||
          threadSnippetMap.has(thread.id)
        );
      });
      if (lowerQuery && matched.length === 0) continue;
      matched.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
      groups.push({ workspace, sortedThreads: matched });
    }
    return groups;
  }, [workspaces, threads, lowerQuery, threadSnippetMap]);

  useEffect(() => {
    if (editingThreadId && !threads.some((t) => t.id === editingThreadId)) {
      setEditingThreadId(null);
    }
  }, [editingThreadId, threads]);

  useEffect(() => {
    if (!menuWorkspaceId) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (menuRef.current?.contains(target)) return;
      if (target?.closest(`[data-workspace-menu-trigger="${menuWorkspaceId}"]`)) return;
      setMenuWorkspaceId(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuWorkspaceId(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuWorkspaceId]);

  useEffect(() => {
    if (!searchOpen) return;
    const rafId = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(rafId);
  }, [searchOpen]);

  const toggleCollapsed = (workspaceId: string) => {
    if (lowerQuery) return;
    setCollapsedWorkspaces((prev) => ({ ...prev, [workspaceId]: !prev[workspaceId] }));
  };

  const startRename = (thread: Thread) => {
    renameFinalizedRef.current = false;
    setEditingThreadId(thread.id);
    setEditingTitle(thread.title);
  };

  const cancelRename = () => {
    renameFinalizedRef.current = true;
    setEditingThreadId(null);
  };

  const commitRename = (threadId: string, originalTitle: string) => {
    if (renameFinalizedRef.current) return;
    renameFinalizedRef.current = true;
    const trimmed = editingTitle.trim();
    if (trimmed && trimmed !== originalTitle) {
      onRenameThread(threadId, trimmed);
    }
    setEditingThreadId(null);
  };

  return (
    <aside className="flex h-full w-[252px] shrink-0 flex-col border-r border-zinc-200/70 bg-sidebar select-none">
      {/* macOS Traffic-Light Bar (Claude Desktop quiet alignment) */}
      <div className="drag-region flex h-12 shrink-0 items-center justify-between pr-2.5 pl-[74px]">
        <button
          type="button"
          onClick={onCollapse}
          title="收起侧边栏 (⌘B)"
          className="no-drag rounded-lg p-1.5 text-zinc-500 transition-colors duration-150 hover:bg-black/[0.06] hover:text-zinc-900"
        >
          <PanelLeft className="h-[15px] w-[15px]" />
        </button>
      </div>

      {/* Compact 1-Row Primary Action Strip (frees vertical space for threads) */}
      <div className="space-y-1.5 px-2.5 pb-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => (quickWorkspaceId ? onCreateThread(quickWorkspaceId) : onAddWorkspace())}
            title={quickWorkspaceId ? "在当前项目新建会话 (⌘N)" : "选择本地项目目录"}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-[9px] bg-black/[0.055] px-2.5 py-[6.5px] text-left text-[13px] font-medium text-zinc-900 transition-colors duration-150 hover:bg-black/[0.09]"
          >
            <Plus className="h-3.5 w-3.5 shrink-0 text-zinc-700" />
            <span className="truncate">新建会话</span>
          </button>

          {quickWorkspaceId && (
            <button
              type="button"
              onClick={() => onOpenCreateGroup(quickWorkspaceId)}
              title="新建多 AI 群聊"
              className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[9px] text-zinc-500 transition-colors duration-150 hover:bg-black/[0.055] hover:text-zinc-900"
            >
              <Users className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (searchOpen) {
                setQuery("");
                setSearchOpen(false);
              } else {
                setSearchOpen(true);
              }
            }}
            title="搜索会话或聊天记录"
            className={cn(
              "flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[9px] transition-colors duration-150",
              searchOpen
                ? "bg-black/[0.075] text-zinc-900"
                : "text-zinc-500 hover:bg-black/[0.055] hover:text-zinc-900",
            )}
          >
            <Search className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onAddWorkspace}
            title="添加本地项目目录"
            className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[9px] text-zinc-500 transition-colors duration-150 hover:bg-black/[0.055] hover:text-zinc-900"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
        </div>

        {searchOpen && (
          <div className="animate-pop-in relative origin-top">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key === "Escape") {
                  setQuery("");
                  setSearchOpen(false);
                }
              }}
              placeholder="搜索标题或记录…"
              className="w-full rounded-[9px] border border-zinc-200/90 bg-white py-1.5 pr-7 pl-8 text-[12.5px] text-zinc-900 transition-[border-color,box-shadow] duration-150 placeholder:text-zinc-400 focus:border-brand-400 focus:shadow-glow focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSearchOpen(false);
              }}
              title="关闭搜索"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 transition-colors hover:text-zinc-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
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
            {/* Section 1: Flat AI Group Chats */}
            {matchedGroupThreads.length > 0 && (
              <div className="space-y-0.5">
                <div className="group flex items-center justify-between gap-1 px-2 py-1">
                  <button
                    type="button"
                    onClick={() => setGroupsCollapsed((prev) => !prev)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-medium text-zinc-400 transition-colors hover:text-zinc-700"
                  >
                    <ChevronRight
                      className={cn(
                        "h-3 w-3 shrink-0 text-zinc-400 transition-transform duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
                        !lowerQuery && groupsCollapsed ? "rotate-0" : "rotate-90",
                      )}
                    />
                    <span className="truncate">群聊</span>
                    <span className="text-[10.5px] font-normal text-zinc-400/80 tabular-nums">
                      {matchedGroupThreads.length}
                    </span>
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
                      className="rounded-md p-1 text-zinc-400 opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:bg-black/[0.06] hover:text-zinc-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div
                  aria-hidden={!lowerQuery && groupsCollapsed}
                  inert={(!lowerQuery && groupsCollapsed) || undefined}
                  className={cn(
                    "sidebar-accordion grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                    !lowerQuery && groupsCollapsed
                      ? "pointer-events-none grid-rows-[0fr] opacity-0"
                      : "grid-rows-[1fr] opacity-100",
                  )}
                >
                  <div className="overflow-hidden">
                    <div
                      className={cn(
                        "sidebar-accordion-inner space-y-0.5 pl-2 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                        !lowerQuery && groupsCollapsed && "-translate-y-1",
                      )}
                    >
                      {matchedGroupThreads.map((thread) => {
                        const active = thread.id === activeThreadId;
                        const running = runningSet.has(thread.id);
                        const ws = workspaceById.get(thread.workspaceId);

                        return (
                          <div
                            key={thread.id}
                            onClick={() => onSelectThread(thread.id)}
                            onDoubleClick={() => startRename(thread)}
                            title={ws ? `${thread.title} · ${ws.name}` : thread.title}
                            className={cn(
                              "group relative flex cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2 py-[6px] transition-colors duration-150",
                              active
                                ? "bg-black/[0.065] text-zinc-950"
                                : "text-zinc-700 hover:bg-black/[0.04] hover:text-zinc-950",
                            )}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                {running ? (
                                  <span className="animate-breathe h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                                ) : (
                                  <Users className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                                )}
                                {editingThreadId === thread.id ? (
                                  <input
                                    autoFocus
                                    value={editingTitle}
                                    onClick={(event) => event.stopPropagation()}
                                    onDoubleClick={(event) => event.stopPropagation()}
                                    onChange={(event) => setEditingTitle(event.target.value)}
                                    onBlur={() => commitRename(thread.id, thread.title)}
                                    onKeyDown={(event) => {
                                      if (isImeComposing(event)) return;
                                      if (event.key === "Enter") {
                                        event.preventDefault();
                                        commitRename(thread.id, thread.title);
                                      } else if (event.key === "Escape") {
                                        event.preventDefault();
                                        cancelRename();
                                      }
                                    }}
                                    className="field w-full px-1.5 py-0.5 text-xs text-zinc-900"
                                  />
                                ) : (
                                  <span
                                    className={cn(
                                      "truncate text-[13px]",
                                      active ? "font-medium" : "font-normal",
                                    )}
                                  >
                                    {thread.title}
                                  </span>
                                )}
                              </div>

                              {editingThreadId !== thread.id && lowerQuery && threadSnippetMap.get(thread.id) && (
                                <div className="mt-0.5 truncate pl-5 text-[11px] text-zinc-500">
                                  {threadSnippetMap.get(thread.id)}
                                </div>
                              )}
                            </div>

                            {editingThreadId !== thread.id && (
                              <div className="relative flex h-5 shrink-0 items-center justify-end">
                                {thread.members && thread.members.length > 0 && (
                                  <div className="flex items-center -space-x-1 transition-opacity duration-150 group-hover:pointer-events-none group-hover:opacity-0">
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
                                <div className="pointer-events-none absolute right-0 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100">
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      startRename(thread);
                                    }}
                                    title="重命名群聊"
                                    className="rounded p-1 text-zinc-400 transition-colors hover:bg-black/[0.07] hover:text-zinc-900"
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
                                    className="rounded p-1 text-zinc-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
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
                  </div>
                </div>
              </div>
            )}

            {lowerQuery && matchedGroupThreads.length === 0 && visibleWorkspaceGroups.length === 0 && (
              <div className="rounded-xl border border-dashed border-zinc-300/80 bg-white/60 px-3 py-6 text-center">
                <p className="text-[12px] text-zinc-500">未找到匹配的会话或聊天记录</p>
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  className="mt-2 rounded-lg px-2.5 py-1 text-[11.5px] font-medium text-brand-700 transition hover:bg-brand-50"
                >
                  清空搜索词
                </button>
              </div>
            )}

            {/* Section 2: Flat, Unboxed Workspace Thread Groups */}
            <div className="space-y-3">
              {visibleWorkspaceGroups.map(({ workspace, sortedThreads }) => {
                const isCollapsed = !lowerQuery && Boolean(collapsedWorkspaces[workspace.id]);
                const menuOpen = menuWorkspaceId === workspace.id;
                const menuMountedHere =
                  menuPresence.mounted && renderedMenuWorkspaceId === workspace.id;
                const hasActiveThread = sortedThreads.some((thread) => thread.id === activeThreadId);
                const hasRunningThread = sortedThreads.some((thread) => runningSet.has(thread.id));

                return (
                  <div
                    key={workspace.id}
                    className={cn("group/ws relative", menuMountedHere && "z-20")}
                  >
                    <div className="group relative flex items-center justify-between gap-1 rounded-[8px] px-2 py-1 transition-colors duration-150 hover:bg-black/[0.035]">
                      <button
                        type="button"
                        onClick={() => toggleCollapsed(workspace.id)}
                        title={workspace.path}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <ChevronRight
                          className={cn(
                            "h-3 w-3 shrink-0 text-zinc-400 transition-transform duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
                            isCollapsed ? "rotate-0" : "rotate-90",
                          )}
                        />
                        <span
                          className={cn(
                            "truncate text-[12px] font-medium tracking-[-0.005em] transition-colors",
                            hasActiveThread ? "text-zinc-800" : "text-zinc-500 group-hover:text-zinc-800",
                          )}
                        >
                          {workspace.name}
                        </span>
                        {hasRunningThread && (
                          <span className="animate-breathe h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                        )}
                        {sortedThreads.length > 0 && isCollapsed && (
                          <span className="shrink-0 text-[10.5px] font-normal text-zinc-400 tabular-nums">
                            {sortedThreads.length}
                          </span>
                        )}
                      </button>

                      <div
                        className={cn(
                          "flex shrink-0 items-center gap-0.5 text-zinc-500 transition-[transform,opacity] duration-200 ease-out",
                          menuOpen
                            ? "translate-x-0 opacity-100"
                            : "translate-x-1 opacity-0 group-hover:translate-x-0 group-hover:opacity-100",
                        )}
                      >
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setCollapsedWorkspaces((prev) => ({ ...prev, [workspace.id]: false }));
                            onCreateThread(workspace.id);
                          }}
                          title="在此目录新建会话"
                          className="rounded-md p-1 transition-colors hover:bg-black/[0.07] hover:text-zinc-900"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          data-workspace-menu-trigger={workspace.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            setMenuWorkspaceId((prev) => (prev === workspace.id ? null : workspace.id));
                          }}
                          title="更多操作"
                          className={cn(
                            "rounded-md p-1 transition-colors hover:bg-black/[0.07] hover:text-zinc-900",
                            menuOpen && "bg-black/[0.08] text-zinc-900",
                          )}
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {menuMountedHere && (
                        <div
                          ref={menuRef}
                          className={cn(
                            "gpu-layer absolute top-full right-1 z-30 mt-1 w-48 origin-top-right rounded-xl border border-zinc-200/80 bg-white p-1 shadow-pop",
                            menuPresence.stage === "enter"
                              ? "animate-pop-in"
                              : "pointer-events-none animate-pop-out",
                          )}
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
                              void api?.openInFinder(workspace.path).catch(() => {});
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
                              void api?.openInTerminal(workspace.path).catch(() => {});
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

                    <div
                      aria-hidden={isCollapsed}
                      inert={isCollapsed || undefined}
                      className={cn(
                        "sidebar-accordion grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                        isCollapsed
                          ? "pointer-events-none grid-rows-[0fr] opacity-0"
                          : "grid-rows-[1fr] opacity-100",
                      )}
                    >
                      <div className="overflow-hidden">
                        <div
                          className={cn(
                            "sidebar-accordion-inner mt-0.5 space-y-0.5 pl-2 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                            isCollapsed && "-translate-y-1",
                          )}
                        >
                          {sortedThreads.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => onCreateThread(workspace.id)}
                              className="w-full rounded-[8px] px-2 py-[5.5px] text-left text-[12.5px] text-zinc-400 transition-colors duration-150 hover:bg-black/[0.045] hover:text-zinc-700"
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
                                  onDoubleClick={() => startRename(thread)}
                                  className={cn(
                                    "group relative flex cursor-pointer items-center justify-between gap-2 rounded-[8px] px-2 py-[5.5px] text-[13px] transition-colors duration-150",
                                    active
                                      ? "bg-black/[0.07] font-medium text-zinc-950"
                                      : "font-normal text-zinc-700 hover:bg-black/[0.045] hover:text-zinc-950",
                                  )}
                                >
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    {running ? (
                                      <span className="animate-breathe h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                                    ) : thread.mode === "group" ? (
                                      <Users className="h-3.5 w-3.5 shrink-0 text-brand-500/90" />
                                    ) : null}
                                    {editingThreadId === thread.id ? (
                                      <input
                                        autoFocus
                                        value={editingTitle}
                                        onClick={(event) => event.stopPropagation()}
                                        onDoubleClick={(event) => event.stopPropagation()}
                                        onChange={(event) => setEditingTitle(event.target.value)}
                                        onBlur={() => commitRename(thread.id, thread.title)}
                                        onKeyDown={(event) => {
                                          if (isImeComposing(event)) return;
                                          if (event.key === "Enter") {
                                            event.preventDefault();
                                            commitRename(thread.id, thread.title);
                                          } else if (event.key === "Escape") {
                                            event.preventDefault();
                                            cancelRename();
                                          }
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
                                    <div className="relative flex h-5 shrink-0 items-center justify-end">
                                      <div className="flex items-center gap-1 transition-opacity duration-150 group-hover:pointer-events-none group-hover:opacity-0">
                                        {thread.mode === "group" && thread.members && thread.members.length > 0 && (
                                          <div className="flex items-center -space-x-1">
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
                                            className="rounded bg-black/[0.06] px-1 py-0 font-mono text-[9px] text-zinc-600"
                                          >
                                            WT
                                          </span>
                                        )}
                                      </div>
                                      <div className="pointer-events-none absolute right-0 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100">
                                        <button
                                          type="button"
                                          onClick={(event) => {
                                            event.stopPropagation();
                                            startRename(thread);
                                          }}
                                          title="重命名"
                                          className="rounded p-1 text-zinc-400 transition-colors hover:bg-black/[0.07] hover:text-zinc-900"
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
                                          className="rounded p-1 text-zinc-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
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
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Bottom Quiet Status, Plugin Library & Settings Footer */}
      <div className="space-y-0.5 border-t border-zinc-200/60 px-2.5 py-2">
        {onOpenPluginLibrary && (
          <button
            type="button"
            onClick={onOpenPluginLibrary}
            title="插件库：扩展指令、规则技能与外接能力 (⌘⇧X)"
            className="group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-zinc-700 transition-colors duration-150 hover:bg-black/[0.05] hover:text-zinc-950"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Puzzle className="h-3.5 w-3.5 shrink-0 text-zinc-400 transition-colors group-hover:text-zinc-700" />
              <span className="truncate font-normal text-zinc-600 transition-colors group-hover:text-zinc-900">
                插件库
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              {pluginNeedsAttention && (
                <span
                  title="有已启用插件缺少必填配置或环境变量"
                  className="h-1.5 w-1.5 rounded-full bg-amber-500"
                />
              )}
              {enabledPluginCount > 0 && (
                <span className="text-[11px] font-normal text-zinc-400 tabular-nums transition-colors group-hover:text-zinc-600">
                  {enabledPluginCount} 已启用
                </span>
              )}
            </span>
          </button>
        )}

        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={onOpenSettings}
            title="工作台设置与本机智能体管理 (⌘,)"
            className="group flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-zinc-700 transition-colors duration-150 hover:bg-black/[0.05] hover:text-zinc-950"
          >
            <span className="flex min-w-0 items-center gap-2">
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
              <span className="truncate font-normal text-zinc-600 tabular-nums transition-colors group-hover:text-zinc-900">
                {readyCount}/{enabledAgents.length} 就绪
              </span>
            </span>
            <Settings className="h-3.5 w-3.5 shrink-0 text-zinc-400 transition-colors group-hover:text-zinc-700" />
          </button>

          <button
            type="button"
            disabled={scanning}
            aria-busy={scanning}
            onClick={onRescanAgents}
            title="重新检测本机智能体"
            className="shrink-0 rounded-lg p-1.5 text-zinc-400 transition-colors duration-150 hover:bg-black/[0.06] hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
          </button>
        </div>
      </div>
    </aside>
  );
}, areSidebarPropsEqual);
