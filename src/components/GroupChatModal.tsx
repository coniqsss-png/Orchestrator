import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  FolderPlus,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { buildMentionCatalog, type MentionableModel } from "../../shared/catalog";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  GROUP_CHAT_MODE_LABELS,
  PERMISSION_MODE_LABELS,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type CreateGroupThreadInput,
  type GroupChatMode,
  type PermissionMode,
  type ReasoningEffort,
  type Thread,
  type ThreadMember,
  type Workspace,
} from "../../shared/types";
import { tryBeginSingleFlight } from "../lib/asyncGuards";
import { isImeComposing } from "../lib/keyboard";
import { useAnimatedPresence } from "../lib/motion";
import { cn, formatCompactTokens } from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";
import { ModelLogoIcon } from "./ModelLogo";

const ROLE_PRESETS = ["架构师", "前端开发", "后端开发", "代码审查", "测试验收", "产品视角"] as const;
const MAX_ROUNDS_OPTIONS = [4, 6, 8, 12, 0] as const;
const PERMISSION_MODES: PermissionMode[] = ["plan", "default", "edit", "full-auto"];
const GROUP_MODES: GroupChatMode[] = ["free", "round-robin", "broadcast"];

export interface GroupChatModalProps {
  open: boolean;
  workspaceId: string;
  workspaces: Workspace[];
  /** When provided, edits an existing group thread; otherwise creates a new group chat. */
  editingThread?: Thread | null;
  detections: Record<AgentId, AgentDetection>;
  onClose: () => void;
  onAddWorkspace?: () => Promise<Workspace | null>;
  onCreate: (input: CreateGroupThreadInput) => Promise<void>;
  onUpdate: (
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
  ) => Promise<void>;
}

export function buildInitialSelectedMembers(
  catalog: MentionableModel[],
  editingThread?: Thread | null,
): ThreadMember[] {
  if (editingThread?.members && editingThread.members.length > 0) {
    return editingThread.members.map((m) => ({
      ...m,
      reasoningEffort: editingThread.memberEfforts?.[m.id] ?? m.reasoningEffort,
    }));
  }
  const ready = catalog.filter((item) => item.ready);
  const picked: MentionableModel[] = [];
  const seenAgents = new Set<AgentId>();
  for (const item of ready) {
    if (picked.length >= 3) break;
    if (!seenAgents.has(item.agentId)) {
      picked.push(item);
      seenAgents.add(item.agentId);
    }
  }
  if (picked.length < 2) {
    for (const item of ready) {
      if (picked.length >= 2) break;
      if (!picked.some((p) => p.participantKey === item.participantKey)) {
        picked.push(item);
      }
    }
  }
  return picked.map((item) => ({
    id: item.participantKey,
    handle: item.handle,
    role: "",
    agentId: item.agentId,
    model: item.model,
    reasoningEffort: item.reasoningEffort,
  }));
}

function shortMemberName(handle: string): string {
  return handle.includes("/") ? handle.split("/").slice(1).join("/") : handle;
}

export function areGroupChatModalPropsEqual(
  prev: GroupChatModalProps,
  next: GroupChatModalProps,
): boolean {
  if (prev.open !== next.open) return false;
  // While closed, skip 60fps streaming re-renders even if editingThread updates in background
  if (!next.open) return true;
  return (
    prev.workspaceId === next.workspaceId &&
    prev.workspaces === next.workspaces &&
    prev.editingThread === next.editingThread &&
    prev.detections === next.detections &&
    prev.onClose === next.onClose &&
    prev.onAddWorkspace === next.onAddWorkspace &&
    prev.onCreate === next.onCreate &&
    prev.onUpdate === next.onUpdate
  );
}

export function toggleGroupChatMember(
  prev: readonly ThreadMember[],
  item: MentionableModel,
  maxMembers = 6,
): { next: ThreadMember[]; removedId: string | null } {
  if (prev.some((m) => m.id === item.participantKey)) {
    return {
      next: prev.filter((m) => m.id !== item.participantKey),
      removedId: item.participantKey,
    };
  }
  if (prev.length >= maxMembers) {
    return { next: prev as ThreadMember[], removedId: null };
  }
  return {
    next: [
      ...prev,
      {
        id: item.participantKey,
        handle: item.handle,
        role: "",
        agentId: item.agentId,
        model: item.model,
        reasoningEffort: item.reasoningEffort,
      },
    ],
    removedId: null,
  };
}

export function updateGroupChatMember(
  prev: readonly ThreadMember[],
  id: string,
  patch: Partial<ThreadMember>,
): ThreadMember[] {
  let changed = false;
  const next = prev.map((member) => {
    if (member.id !== id) return member;
    changed = true;
    return { ...member, ...patch };
  });
  return changed ? next : (prev as ThreadMember[]);
}

export function moveGroupChatMember(
  prev: readonly ThreadMember[],
  index: number,
  delta: -1 | 1,
): ThreadMember[] {
  const targetIdx = index + delta;
  if (index < 0 || index >= prev.length || targetIdx < 0 || targetIdx >= prev.length) {
    return prev as ThreadMember[];
  }
  const next = [...prev];
  const [item] = next.splice(index, 1);
  next.splice(targetIdx, 0, item);
  return next;
}

export function removeGroupChatMember(
  prev: readonly ThreadMember[],
  id: string,
): ThreadMember[] {
  if (!prev.some((member) => member.id === id)) {
    return prev as ThreadMember[];
  }
  return prev.filter((member) => member.id !== id);
}

export function shouldAutoSeedGroupMembers(options: {
  open: boolean;
  isCreateMode: boolean;
  userEditedMembers: boolean;
  currentMembersCount: number;
  readyCatalogCount: number;
}): boolean {
  return (
    options.open &&
    options.isCreateMode &&
    !options.userEditedMembers &&
    options.currentMembersCount === 0 &&
    options.readyCatalogCount > 0
  );
}

export const GroupChatModal = memo(function GroupChatModal({
  open,
  workspaceId,
  workspaces,
  editingThread,
  detections,
  onClose,
  onAddWorkspace,
  onCreate,
  onUpdate,
}: GroupChatModalProps) {
  const presence = useAnimatedPresence(open, 150);
  const catalog = useMemo(() => buildMentionCatalog(detections), [detections]);
  const readyCatalog = useMemo(() => catalog.filter((item) => item.ready), [catalog]);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const [title, setTitle] = useState("");
  const [groupMode, setGroupMode] = useState<GroupChatMode>("free");
  const [groupMaxRounds, setGroupMaxRounds] = useState<number>(6);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("edit");
  const [groupTopic, setGroupTopic] = useState("");
  const [members, setMembers] = useState<ThreadMember[]>([]);
  const [search, setSearch] = useState("");
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const initializedTargetKeyRef = useRef<string | null>(null);
  const userEditedMembersRef = useRef(false);
  const submittingRef = useRef(false);
  const pickingWorkspaceRef = useRef(false);
  const openRef = useRef(open);
  const membersRef = useRef(members);
  const mountedRef = useRef(true);

  openRef.current = open;
  membersRef.current = members;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submittingRef.current = false;
      pickingWorkspaceRef.current = false;
    };
  }, []);

  const modeStripRef = useRef<HTMLDivElement>(null);
  const modeButtonRefs = useRef<Partial<Record<GroupChatMode, HTMLButtonElement | null>>>({});
  const [modePill, setModePill] = useState<{
    left: number;
    width: number;
    animated: boolean;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      initializedTargetKeyRef.current = null;
      userEditedMembersRef.current = false;
      return;
    }
    const targetKey = editingThread?.id ? `edit:${editingThread.id}` : "__create__";
    if (initializedTargetKeyRef.current !== targetKey) {
      initializedTargetKeyRef.current = targetKey;
      userEditedMembersRef.current = false;
      setSelectedWorkspaceId(editingThread?.workspaceId || workspaceId || workspaces[0]?.id || "");
      setTitle(editingThread?.title ?? "");
      setGroupMode(editingThread?.groupMode ?? "free");
      setGroupMaxRounds(editingThread?.groupMaxRounds ?? 6);
      setPermissionMode(editingThread?.permissionMode ?? "edit");
      setGroupTopic(editingThread?.groupTopic ?? "");
      const initialMembers = buildInitialSelectedMembers(catalog, editingThread);
      membersRef.current = initialMembers;
      setMembers(initialMembers);
      setSearch("");
      setEditingRoleId(null);
      setShowAdvanced(false);
      setErrorMessage(null);
      setModePill(null);
      return;
    }
    if (
      shouldAutoSeedGroupMembers({
        open,
        isCreateMode: !editingThread,
        userEditedMembers: userEditedMembersRef.current,
        currentMembersCount: membersRef.current.length,
        readyCatalogCount: readyCatalog.length,
      })
    ) {
      const seeded = buildInitialSelectedMembers(catalog, null);
      if (seeded.length > 0) {
        membersRef.current = seeded;
        setMembers(seeded);
      }
    }
  }, [open, editingThread, workspaceId, workspaces, catalog, readyCatalog.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !isImeComposing(event) &&
        !submitting &&
        !submittingRef.current
      ) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, submitting]);

  const measureModePill = useCallback(() => {
    const activeBtn = modeButtonRefs.current[groupMode];
    if (!activeBtn) return;
    const nextLeft = activeBtn.offsetLeft;
    const nextWidth = activeBtn.offsetWidth;
    if (nextWidth <= 0) return;
    setModePill((prev) => {
      if (prev && prev.left === nextLeft && prev.width === nextWidth) return prev;
      return { left: nextLeft, width: nextWidth, animated: Boolean(prev) };
    });
  }, [groupMode]);

  useLayoutEffect(() => {
    if (!presence.mounted) return;
    measureModePill();
  }, [presence.mounted, measureModePill]);

  useEffect(() => {
    const strip = modeStripRef.current;
    if (!presence.mounted || !strip || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureModePill());
    ro.observe(strip);
    return () => ro.disconnect();
  }, [presence.mounted, measureModePill]);

  const groupedCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = readyCatalog.filter((item) => {
      if (!q) return true;
      return (
        item.handle.toLowerCase().includes(q) ||
        item.modelName.toLowerCase().includes(q) ||
        item.model.toLowerCase().includes(q) ||
        (item.badge ?? "").toLowerCase().includes(q) ||
        item.aliases.some((alias) => alias.toLowerCase().includes(q)) ||
        AGENT_DESCRIPTORS[item.agentId].name.toLowerCase().includes(q) ||
        AGENT_DESCRIPTORS[item.agentId].shortName.toLowerCase().includes(q)
      );
    });
    const groups: Array<{ agentId: AgentId; items: MentionableModel[] }> = [];
    for (const agentId of AGENT_ORDER) {
      const items = filtered.filter((item) => item.agentId === agentId);
      if (items.length > 0) groups.push({ agentId, items });
    }
    return groups;
  }, [readyCatalog, search]);

  const selectedIds = useMemo(() => new Set(members.map((m) => m.id)), [members]);
  const catalogByKey = useMemo(
    () => new Map(catalog.map((item) => [item.participantKey, item])),
    [catalog],
  );

  if (!presence.mounted) return null;

  const commitMembers = (next: ThreadMember[]) => {
    userEditedMembersRef.current = true;
    membersRef.current = next;
    setMembers(next);
  };

  const toggleMember = (item: MentionableModel) => {
    setErrorMessage(null);
    const { next, removedId } = toggleGroupChatMember(membersRef.current, item);
    if (next === membersRef.current) return;
    commitMembers(next);
    if (removedId && editingRoleId === removedId) {
      setEditingRoleId(null);
    }
  };

  const updateMember = (id: string, patch: Partial<ThreadMember>) => {
    const next = updateGroupChatMember(membersRef.current, id, patch);
    if (next === membersRef.current) return;
    commitMembers(next);
  };

  const moveMember = (index: number, delta: -1 | 1) => {
    const next = moveGroupChatMember(membersRef.current, index, delta);
    if (next === membersRef.current) return;
    commitMembers(next);
  };

  const removeMember = (id: string) => {
    setErrorMessage(null);
    const next = removeGroupChatMember(membersRef.current, id);
    if (next === membersRef.current) return;
    commitMembers(next);
    if (editingRoleId === id) {
      setEditingRoleId(null);
    }
  };

  const effectiveWorkspaceId = workspaces.some((ws) => ws.id === selectedWorkspaceId)
    ? selectedWorkspaceId
    : workspaces.some((ws) => ws.id === workspaceId)
      ? workspaceId
      : workspaces[0]?.id ?? "";
  const selectedWorkspace = workspaces.find((ws) => ws.id === effectiveWorkspaceId) ?? null;

  const handlePickNewWorkspace = async () => {
    if (
      !onAddWorkspace ||
      submitting ||
      submittingRef.current ||
      !tryBeginSingleFlight(pickingWorkspaceRef)
    ) {
      return;
    }
    setErrorMessage(null);
    try {
      const added = await onAddWorkspace();
      if (added && mountedRef.current && openRef.current) {
        setSelectedWorkspaceId(added.id);
      }
    } catch (error) {
      if (mountedRef.current && openRef.current) {
        setErrorMessage(error instanceof Error ? error.message : "添加工作区失败。");
      }
    } finally {
      pickingWorkspaceRef.current = false;
    }
  };

  const handleSubmit = async () => {
    if (submittingRef.current || submitting) return;
    if (!effectiveWorkspaceId) {
      setErrorMessage("请先选择或添加一个本地工作区目录。");
      return;
    }
    const currentMembers = membersRef.current;
    if (currentMembers.length === 0) {
      setErrorMessage("请至少选择 1 位 AI 成员加入群聊。");
      return;
    }
    const sanitizedMembers: ThreadMember[] = currentMembers.map((m) => ({
      ...m,
      role: m.role.trim(),
    }));
    submittingRef.current = true;
    setErrorMessage(null);
    setSubmitting(true);
    try {
      if (editingThread) {
        await onUpdate(editingThread.id, {
          workspaceId: effectiveWorkspaceId,
          title: title.trim() || editingThread.title,
          members: sanitizedMembers,
          groupMode,
          groupTopic: groupTopic.trim(),
          groupMaxRounds,
          permissionMode,
        });
      } else {
        await onCreate({
          workspaceId: effectiveWorkspaceId,
          title: title.trim(),
          members: sanitizedMembers,
          groupMode,
          groupTopic: groupTopic.trim() || undefined,
          groupMaxRounds,
          permissionMode,
        });
      }
      if (mountedRef.current) {
        onClose();
      }
    } catch (error) {
      if (mountedRef.current) {
        setErrorMessage(error instanceof Error ? error.message : "保存群聊配置失败，请重试。");
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const autoPlaceholderTitle =
    members.length > 0
      ? `${members
          .slice(0, 3)
          .map((m) => shortMemberName(m.handle))
          .join(" · ")} 群聊`
      : "例如：架构评审群 / 前后端联调群";

  const advancedSummary = [
    PERMISSION_MODE_LABELS[permissionMode].label,
    groupMode !== "broadcast" ? (groupMaxRounds === 0 ? "不限轮数" : `上限 ${groupMaxRounds} 轮`) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      onClick={() => {
        if (!submitting && !submittingRef.current) onClose();
      }}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/28 p-6 backdrop-blur-[3px]",
        presence.stage === "enter"
          ? "animate-backdrop-in"
          : "pointer-events-none animate-backdrop-out",
      )}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "gpu-layer flex h-[min(82vh,620px)] w-[min(92vw,790px)] flex-col overflow-hidden rounded-2xl border border-zinc-200/75 bg-white shadow-modal",
          presence.stage === "enter" ? "animate-modal-in" : "animate-modal-out",
        )}
      >
        {/* Minimal Clean Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-100 px-5 py-3.5">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-zinc-900">
              {editingThread ? "管理群聊" : "新建群聊"}
            </h2>
            <span className="text-[12px] text-zinc-400 tabular-nums">
              {members.length} / 6 位成员
            </span>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            title="关闭 (Esc)"
            className="rounded-lg p-1.5 text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-Column Body: Calm Model Selector + Streamlined Group Setup */}
        <div className="grid min-h-0 flex-1 grid-cols-12 overflow-hidden">
          {/* Left Pane: Flat Model Catalog */}
          <div className="col-span-5 flex min-h-0 flex-col border-r border-zinc-100 bg-[#fafaf9]">
            <div className="shrink-0 p-3">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={`搜索 ${readyCatalog.length} 个模型…`}
                  className="h-8 w-full rounded-[9px] bg-black/[0.045] pr-7 pl-8 text-[12.5px] text-zinc-800 transition-[background-color,box-shadow] duration-150 placeholder:text-zinc-400 focus:bg-white focus:ring-1 focus:ring-zinc-300/90 focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-2 text-zinc-400 transition-colors hover:text-zinc-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2.5 pb-3">
              {groupedCatalog.length === 0 ? (
                <div className="px-3 py-10 text-center text-xs text-zinc-400">
                  {readyCatalog.length === 0
                    ? "暂无已就绪的本地模型，请先在设置中配置"
                    : "未找到匹配的模型"}
                </div>
              ) : (
                groupedCatalog.map((group) => (
                  <div key={group.agentId}>
                    <div className="mb-1 px-2 text-[11px] font-medium text-zinc-400">
                      {AGENT_DESCRIPTORS[group.agentId].name}
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map((item) => {
                        const selected = selectedIds.has(item.participantKey);
                        const disabled = !selected && members.length >= 6;
                        const subMeta = [
                          item.badge,
                          item.contextWindow ? formatCompactTokens(item.contextWindow) : null,
                        ]
                          .filter(Boolean)
                          .join(" · ");

                        return (
                          <button
                            key={item.participantKey}
                            type="button"
                            disabled={disabled}
                            onClick={() => toggleMember(item)}
                            className={cn(
                              "group flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-[7px] text-left transition-colors duration-150",
                              selected
                                ? "bg-white text-zinc-950 shadow-card ring-1 ring-zinc-200/75 ring-inset"
                                : "text-zinc-700 hover:bg-black/[0.04] hover:text-zinc-950",
                              disabled && "cursor-not-allowed opacity-40",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <ModelLogoIcon
                                agentId={item.agentId}
                                model={item.model}
                                handle={item.modelName}
                                badge={item.badge}
                                className="h-3.5 w-3.5 shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12.5px] font-medium text-zinc-900">
                                  {item.modelName}
                                </div>
                                {subMeta && (
                                  <div className="truncate text-[10.5px] text-zinc-400">
                                    {subMeta}
                                  </div>
                                )}
                              </div>
                            </div>

                            {selected ? (
                              <span className="animate-badge-pop flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-white">
                                <Check className="h-2.5 w-2.5 stroke-[3]" />
                              </span>
                            ) : (
                              <Plus className="h-3.5 w-3.5 shrink-0 text-zinc-400 opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right Pane: Focused Group Setup */}
          <div className="col-span-7 flex min-h-0 flex-col overflow-y-auto bg-white px-5 py-4">
            <div className="space-y-4">
              {/* Row 1: Group Name + Workspace */}
              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-7">
                  <label className="mb-1.5 block text-[11.5px] font-medium text-zinc-500">
                    名称
                  </label>
                  <input
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={autoPlaceholderTitle}
                    className="field h-9 w-full px-3 text-[13px] text-zinc-900 placeholder:text-zinc-400"
                  />
                </div>
                <div className="col-span-5">
                  <label className="mb-1.5 block text-[11.5px] font-medium text-zinc-500">
                    工作区
                  </label>
                  <div className="flex items-center gap-1">
                    <select
                      value={effectiveWorkspaceId}
                      onChange={(event) => {
                        setErrorMessage(null);
                        setSelectedWorkspaceId(event.target.value);
                      }}
                      title={selectedWorkspace?.path}
                      className="field h-9 min-w-0 flex-1 px-2.5 text-[12.5px] text-zinc-800"
                    >
                      {workspaces.length === 0 ? (
                        <option value="">添加项目目录</option>
                      ) : (
                        workspaces.map((ws) => (
                          <option key={ws.id} value={ws.id}>
                            {ws.name}
                          </option>
                        ))
                      )}
                    </select>
                    {onAddWorkspace && (
                      <button
                        type="button"
                        onClick={() => void handlePickNewWorkspace()}
                        title="添加新的本地工作区目录"
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-zinc-200 bg-white text-zinc-400 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
                      >
                        <FolderPlus className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Row 2: Discussion Mode with Sliding Active Pill */}
              <div>
                <label className="mb-1.5 block text-[11.5px] font-medium text-zinc-500">
                  讨论模式
                </label>
                <div
                  ref={modeStripRef}
                  className="relative grid grid-cols-3 rounded-[10px] bg-zinc-100/85 p-0.5"
                >
                  {modePill && (
                    <div
                      aria-hidden="true"
                      style={{
                        width: `${modePill.width}px`,
                        transform: `translate3d(${modePill.left}px, 0, 0)`,
                      }}
                      className={cn(
                        "workbench-tab-pill pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-[8px] bg-white shadow-card",
                        modePill.animated &&
                          "transition-[transform,width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
                      )}
                    />
                  )}
                  {GROUP_MODES.map((mode) => {
                    const active = groupMode === mode;
                    return (
                      <button
                        key={mode}
                        ref={(el) => {
                          modeButtonRefs.current[mode] = el;
                        }}
                        type="button"
                        onClick={() => setGroupMode(mode)}
                        className={cn(
                          "relative z-10 rounded-[8px] py-1.5 text-[12px] font-medium transition-colors duration-150",
                          active ? "text-zinc-900" : "text-zinc-500 hover:text-zinc-900",
                        )}
                      >
                        {GROUP_CHAT_MODE_LABELS[mode].label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[11px] text-zinc-400">
                  {GROUP_CHAT_MODE_LABELS[groupMode].description}
                </p>
              </div>

              {/* Row 3: Compact Selected Members List (role chips expand on demand per member) */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[11.5px] font-medium text-zinc-500">
                    已选成员
                  </label>
                  {members.length < 2 && (
                    <span className="text-[11px] text-amber-600">建议至少选 2 位成员</span>
                  )}
                </div>

                {members.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-200/90 px-4 py-6 text-center text-xs text-zinc-400">
                    从左侧选择要加入群聊的 AI 模型
                  </div>
                ) : (
                  <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200/70 bg-white">
                    {members.map((member, index) => {
                      const meta = catalogByKey.get(member.id);
                      const supportedEfforts = meta?.supportedEfforts ?? [];
                      const isEditingRole = editingRoleId === member.id;
                      const displayName = shortMemberName(member.handle);

                      return (
                        <div key={member.id} className="group/row px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <ModelLogoIcon
                                agentId={member.agentId}
                                model={member.model}
                                handle={member.handle}
                                badge={meta?.badge}
                                className="h-4 w-4 shrink-0"
                              />
                              <span
                                title={`@${member.handle}`}
                                className="truncate text-[12.5px] font-medium text-zinc-900"
                              >
                                {displayName}
                              </span>
                              {(!meta || !meta.ready) && (
                                <span className="shrink-0 text-[10.5px] font-medium text-amber-600">
                                  未就绪
                                </span>
                              )}

                              <button
                                type="button"
                                onClick={() =>
                                  setEditingRoleId((prev) => (prev === member.id ? null : member.id))
                                }
                                title="为该成员分配角色分工"
                                className={cn(
                                  "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] transition-colors duration-150",
                                  member.role.trim()
                                    ? "bg-zinc-100 font-medium text-zinc-600 hover:bg-zinc-200/75 hover:text-zinc-900"
                                    : isEditingRole
                                      ? "bg-zinc-100 text-zinc-700"
                                      : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700",
                                )}
                              >
                                {member.role.trim() ? member.role.trim() : "+ 角色"}
                              </button>
                            </div>

                            <div className="flex shrink-0 items-center gap-0.5">
                              {supportedEfforts.length > 0 && (
                                <select
                                  value={
                                    member.reasoningEffort &&
                                    supportedEfforts.includes(member.reasoningEffort)
                                      ? member.reasoningEffort
                                      : supportedEfforts[0]
                                  }
                                  onChange={(event) =>
                                    updateMember(member.id, {
                                      reasoningEffort: event.target.value as ReasoningEffort,
                                    })
                                  }
                                  title="思考强度"
                                  className="cursor-pointer rounded-md bg-transparent px-1.5 py-0.5 text-[11px] text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus:outline-none"
                                >
                                  {supportedEfforts.map((eff) => (
                                    <option key={eff} value={eff}>
                                      {REASONING_EFFORT_LABELS[eff].shortLabel}
                                    </option>
                                  ))}
                                </select>
                              )}

                              <div className="flex items-center opacity-0 transition-opacity duration-150 group-hover/row:opacity-100">
                                <button
                                  type="button"
                                  disabled={index === 0}
                                  onClick={() => moveMember(index, -1)}
                                  title="上移顺序"
                                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-25"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={index === members.length - 1}
                                  onClick={() => moveMember(index, 1)}
                                  title="下移顺序"
                                  className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-25"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                              </div>

                              <button
                                type="button"
                                onClick={() => removeMember(member.id)}
                                title="移出群聊"
                                className="rounded p-1 text-zinc-300 transition-colors hover:bg-zinc-100 hover:text-zinc-700"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          <CollapsibleSection open={isEditingRole}>
                            <div className="mt-2 space-y-1.5 pl-6">
                              <input
                                type="text"
                                value={member.role}
                                onChange={(event) =>
                                  updateMember(member.id, { role: event.target.value })
                                }
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" && !isImeComposing(event)) {
                                    event.preventDefault();
                                    setEditingRoleId(null);
                                  }
                                }}
                                placeholder="输入角色职责（如 架构师、审查官）"
                                className="field h-7 w-full px-2.5 text-[11.5px] text-zinc-800 placeholder:text-zinc-400"
                              />
                              <div className="flex flex-wrap items-center gap-1">
                                {ROLE_PRESETS.map((preset) => (
                                  <button
                                    key={preset}
                                    type="button"
                                    onClick={() =>
                                      updateMember(member.id, {
                                        role: member.role === preset ? "" : preset,
                                      })
                                    }
                                    className={cn(
                                      "rounded-md px-2 py-0.5 text-[10.5px] transition-colors",
                                      member.role === preset
                                        ? "bg-zinc-900 font-medium text-white"
                                        : "bg-zinc-100/80 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900",
                                    )}
                                  >
                                    {preset}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </CollapsibleSection>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Row 4: Sleek Optional Topic Input */}
              <div>
                <label className="mb-1.5 block text-[11.5px] font-medium text-zinc-500">
                  议题或约定 <span className="font-normal text-zinc-400">（可选）</span>
                </label>
                <input
                  type="text"
                  value={groupTopic}
                  onChange={(event) => setGroupTopic(event.target.value)}
                  placeholder="例如：先围绕方案辩论并指出风险，达成共识后再动手改代码"
                  className="field h-9 w-full px-3 text-[12.5px] text-zinc-900 placeholder:text-zinc-400"
                />
              </div>

              {/* Row 5: Collapsible Advanced Settings (Permission + Max Rounds) */}
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((prev) => !prev)}
                  className="group flex w-full items-center justify-between rounded-lg py-1 text-left text-[12px] text-zinc-500 transition-colors hover:text-zinc-900"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" />
                    <span>权限与轮数设置</span>
                    <span className="text-[11.5px] text-zinc-400">· {advancedSummary}</span>
                  </span>
                  <ChevronRight
                    className={cn(
                      "h-3.5 w-3.5 text-zinc-400 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]",
                      showAdvanced && "rotate-90",
                    )}
                  />
                </button>

                <CollapsibleSection open={showAdvanced}>
                  <div className="mt-2.5 space-y-3 rounded-xl bg-zinc-50/75 p-3">
                    <div>
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-[11px] font-medium text-zinc-500">默认权限</span>
                        <span className="text-[11px] text-zinc-400">
                          {PERMISSION_MODE_LABELS[permissionMode].description}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1 rounded-lg bg-zinc-200/55 p-0.5">
                        {PERMISSION_MODES.map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setPermissionMode(mode)}
                            className={cn(
                              "rounded-[6px] py-1 text-[11.5px] font-medium transition-colors",
                              permissionMode === mode
                                ? "bg-white text-zinc-900 shadow-card"
                                : "text-zinc-500 hover:text-zinc-900",
                            )}
                          >
                            {PERMISSION_MODE_LABELS[mode].label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {groupMode !== "broadcast" && (
                      <div>
                        <div className="mb-1.5 text-[11px] font-medium text-zinc-500">
                          单次自动对话上限
                        </div>
                        <div className="grid grid-cols-5 gap-1 rounded-lg bg-zinc-200/55 p-0.5">
                          {MAX_ROUNDS_OPTIONS.map((count) => (
                            <button
                              key={count}
                              type="button"
                              onClick={() => setGroupMaxRounds(count)}
                              className={cn(
                                "rounded-[6px] py-1 text-[11.5px] font-medium tabular-nums transition-colors",
                                groupMaxRounds === count
                                  ? "bg-white text-zinc-900 shadow-card"
                                  : "text-zinc-500 hover:text-zinc-900",
                              )}
                            >
                              {count === 0 ? "不限" : `${count} 轮`}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </CollapsibleSection>
              </div>
            </div>
          </div>
        </div>

        {/* Minimal White Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-zinc-100 bg-white px-5 py-3">
          <div className="min-w-0 flex-1">
            {errorMessage && (
              <span className="animate-fade-in block truncate text-[12px] font-medium text-rose-600">
                {errorMessage}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={members.length === 0 || !effectiveWorkspaceId || submitting}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-1.5 text-[12.5px] font-medium text-white shadow-card transition-colors hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
            >
              <span>
                {submitting
                  ? "保存中…"
                  : editingThread
                    ? "保存修改"
                    : `创建群聊（${members.length}）`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}, areGroupChatModalPropsEqual);
