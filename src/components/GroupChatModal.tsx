import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  FolderPlus,
  Plus,
  Search,
  Trash2,
  Users,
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
import { useAnimatedPresence } from "../lib/motion";
import { cn, formatCompactTokens } from "../lib/utils";
import { ModelLogoAvatar, ModelLogoIcon } from "./ModelLogo";

const ROLE_PRESETS = ["架构师", "前端开发", "后端开发", "代码审查", "测试验收", "产品视角"] as const;
const MAX_ROUNDS_OPTIONS = [4, 6, 8, 12, 0] as const;
const PERMISSION_MODES: PermissionMode[] = ["plan", "default", "edit", "full-auto"];

interface GroupChatModalProps {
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

function buildInitialSelectedMembers(
  catalog: MentionableModel[],
  editingThread?: Thread | null,
): ThreadMember[] {
  if (editingThread?.members && editingThread.members.length > 0) {
    return editingThread.members.map((m) => ({
      ...m,
      reasoningEffort: editingThread.memberEfforts?.[m.id] ?? m.reasoningEffort,
    }));
  }
  // Smart default: pick up to 2–3 ready models from distinct platforms so users can start in 1 click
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

export function GroupChatModal({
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
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setSelectedWorkspaceId(editingThread?.workspaceId || workspaceId || workspaces[0]?.id || "");
      setTitle(editingThread?.title ?? "");
      setGroupMode(editingThread?.groupMode ?? "free");
      setGroupMaxRounds(editingThread?.groupMaxRounds ?? 6);
      setPermissionMode(editingThread?.permissionMode ?? "edit");
      setGroupTopic(editingThread?.groupTopic ?? "");
      setMembers(buildInitialSelectedMembers(catalog, editingThread));
      setSearch("");
      setErrorMessage(null);
    }
  }, [open, editingThread, workspaceId, workspaces, catalog]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, submitting]);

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

  if (!presence.mounted) return null;

  const selectedIds = new Set(members.map((m) => m.id));
  const catalogByKey = new Map(catalog.map((item) => [item.participantKey, item]));

  const toggleMember = (item: MentionableModel) => {
    setErrorMessage(null);
    setMembers((prev) => {
      if (prev.some((m) => m.id === item.participantKey)) {
        return prev.filter((m) => m.id !== item.participantKey);
      }
      if (prev.length >= 6) return prev;
      return [
        ...prev,
        {
          id: item.participantKey,
          handle: item.handle,
          role: "",
          agentId: item.agentId,
          model: item.model,
          reasoningEffort: item.reasoningEffort,
        },
      ];
    });
  };

  const updateMember = (id: string, patch: Partial<ThreadMember>) => {
    setMembers((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const moveMember = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= members.length) return;
    setMembers((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(targetIdx, 0, item);
      return next;
    });
  };

  const effectiveWorkspaceId = workspaces.some((ws) => ws.id === selectedWorkspaceId)
    ? selectedWorkspaceId
    : workspaces.some((ws) => ws.id === workspaceId)
      ? workspaceId
      : workspaces[0]?.id ?? "";
  const selectedWorkspace =
    workspaces.find((ws) => ws.id === effectiveWorkspaceId) ?? null;

  const handlePickNewWorkspace = async () => {
    if (!onAddWorkspace || submitting) return;
    setErrorMessage(null);
    try {
      const added = await onAddWorkspace();
      if (added) {
        setSelectedWorkspaceId(added.id);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "添加工作区失败。");
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (!effectiveWorkspaceId) {
      setErrorMessage("请先选择或添加一个本地工作区目录。");
      return;
    }
    if (members.length === 0) {
      setErrorMessage("请至少选择 1 位 AI 成员加入群聊。");
      return;
    }
    const sanitizedMembers: ThreadMember[] = members.map((m) => ({
      ...m,
      role: m.role.trim(),
    }));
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
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存群聊配置失败，请重试。");
    } finally {
      setSubmitting(false);
    }
  };

  const autoPlaceholderTitle =
    members.length > 0
      ? `${members
          .slice(0, 3)
          .map((m) => m.handle.split("/").pop() || m.handle)
          .join(" · ")} 群聊`
      : "例如：架构评审群 / 前后端联调群";

  return (
    <div
      onClick={() => {
        if (!submitting) onClose();
      }}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/35 p-6 backdrop-blur-[2px]",
        presence.stage === "enter"
          ? "animate-backdrop-in"
          : "pointer-events-none animate-backdrop-out",
      )}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "gpu-layer flex h-[min(86vh,720px)] w-[min(94vw,880px)] flex-col overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-modal",
          presence.stage === "enter" ? "animate-modal-in" : "animate-modal-out",
        )}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-200/70 bg-zinc-50/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-brand-200/70 bg-brand-50 text-brand-600 shadow-card">
              <Users className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[15px] font-semibold text-zinc-950">
                {editingThread ? "管理 AI 群聊" : "新建 AI 群聊"}
              </h2>
              <p className="text-[11.5px] text-zinc-500">
                工作区：{selectedWorkspace?.name ?? "未选择"} · 让多个 AI 直接在群内自由讨论，你也可以随时插话下达指令
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body: Left Available Models Picker + Right Group Settings & Roster */}
        <div className="grid min-h-0 flex-1 grid-cols-12 overflow-hidden">
          {/* Left Pane: Model Picker */}
          <div className="col-span-5 flex min-h-0 flex-col border-r border-zinc-200/70 bg-zinc-50/50">
            <div className="shrink-0 space-y-2 border-b border-zinc-200/60 px-3.5 py-3">
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-semibold text-zinc-700">选择进群 AI 成员</span>
                <span className="text-zinc-400 tabular-nums">{members.length} / 6 已选</span>
              </div>
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={`搜索 ${readyCatalog.length} 个已就绪模型…`}
                  className="field h-8 w-full pr-7 pl-8 text-xs text-zinc-800 placeholder:text-zinc-400"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-2 text-zinc-400 hover:text-zinc-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
              {groupedCatalog.length === 0 ? (
                <div className="px-3 py-8 text-center text-xs text-zinc-400">
                  {readyCatalog.length === 0
                    ? "当前暂无已就绪的本机智能体，请先在设置中配置。"
                    : "未找到匹配的模型"}
                </div>
              ) : (
                groupedCatalog.map((group) => (
                  <div key={group.agentId}>
                    <div className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-medium text-zinc-400">
                      <ModelLogoIcon agentId={group.agentId} className="h-3.5 w-3.5" />
                      <span>{AGENT_DESCRIPTORS[group.agentId].name}</span>
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map((item) => {
                        const selected = selectedIds.has(item.participantKey);
                        const disabled = !selected && members.length >= 6;
                        return (
                          <button
                            key={item.participantKey}
                            type="button"
                            disabled={disabled}
                            onClick={() => toggleMember(item)}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition",
                              selected
                                ? "bg-brand-50/80 text-zinc-900 ring-1 ring-brand-200/80 ring-inset"
                                : "text-zinc-700 hover:bg-white hover:shadow-card",
                              disabled && "cursor-not-allowed opacity-45",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <ModelLogoIcon
                                agentId={item.agentId}
                                model={item.model}
                                handle={item.modelName}
                                badge={item.badge}
                                className="h-4 w-4"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12.5px] font-medium text-zinc-900">
                                  {item.modelName}
                                </div>
                                <div className="truncate text-[10.5px] text-zinc-400">
                                  {[
                                    item.badge,
                                    item.contextWindow ? formatCompactTokens(item.contextWindow) : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ") || AGENT_DESCRIPTORS[item.agentId].shortName}
                                </div>
                              </div>
                            </div>
                            <span
                              className={cn(
                                "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition",
                                selected
                                  ? "border-brand-600 bg-brand-600 text-white"
                                  : "border-zinc-200 bg-white text-zinc-400",
                              )}
                            >
                              {selected ? (
                                <Check className="h-3 w-3 stroke-[2.75]" />
                              ) : (
                                <Plus className="h-3 w-3" />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right Pane: Group Config + Selected Member Roles */}
          <div className="col-span-7 flex min-h-0 flex-col overflow-y-auto bg-white p-5">
            <div className="space-y-4">
              {/* Group Name + Target Workspace */}
              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-7">
                  <label className="mb-1.5 block text-xs font-semibold text-zinc-700">群聊名称</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={autoPlaceholderTitle}
                    className="field w-full px-3 py-2 text-[13px] text-zinc-900 placeholder:text-zinc-400"
                  />
                </div>
                <div className="col-span-5">
                  <label className="mb-1.5 block text-xs font-semibold text-zinc-700">
                    所属工作区
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={effectiveWorkspaceId}
                      onChange={(event) => {
                        setErrorMessage(null);
                        setSelectedWorkspaceId(event.target.value);
                      }}
                      title={selectedWorkspace?.path}
                      className="field h-[38px] min-w-0 flex-1 px-2.5 text-[12.5px] font-medium text-zinc-800"
                    >
                      {workspaces.length === 0 ? (
                        <option value="">请先添加本地项目目录</option>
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
                        className="inline-flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] border border-zinc-200 bg-white text-zinc-500 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
                      >
                        <FolderPlus className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Group Mode */}
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-700">群内对话模式</label>
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-zinc-100 p-1">
                  {(["free", "round-robin", "broadcast"] as GroupChatMode[]).map((mode) => {
                    const active = groupMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setGroupMode(mode)}
                        className={cn(
                          "rounded-lg px-2.5 py-1.5 text-xs font-medium transition",
                          active
                            ? "bg-white text-zinc-900 shadow-card"
                            : "text-zinc-500 hover:text-zinc-900",
                        )}
                      >
                        {GROUP_CHAT_MODE_LABELS[mode].label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[11.5px] text-zinc-500">
                  {GROUP_CHAT_MODE_LABELS[groupMode].description}
                </p>
              </div>

              {/* Max Rounds + Permission Mode */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-zinc-700">
                    单次自动对话上限
                  </label>
                  <div className="flex items-center gap-1 rounded-xl bg-zinc-100 p-1">
                    {MAX_ROUNDS_OPTIONS.map((count) => (
                      <button
                        key={count}
                        type="button"
                        onClick={() => setGroupMaxRounds(count)}
                        className={cn(
                          "flex-1 rounded-lg py-1 text-[11.5px] font-medium tabular-nums transition",
                          groupMaxRounds === count
                            ? "bg-white text-zinc-900 shadow-card"
                            : "text-zinc-500 hover:text-zinc-900",
                        )}
                      >
                        {count === 0 ? "不限" : `${count}轮`}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-zinc-700">
                    群聊默认权限
                  </label>
                  <select
                    value={permissionMode}
                    onChange={(event) => setPermissionMode(event.target.value as PermissionMode)}
                    className="field h-[34px] w-full px-2.5 text-xs font-medium text-zinc-800"
                  >
                    {PERMISSION_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {PERMISSION_MODE_LABELS[mode].label} — {PERMISSION_MODE_LABELS[mode].description}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Group Topic / Rules */}
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-700">
                  群聊主题 / 讨论约定（可选）
                </label>
                <textarea
                  rows={2}
                  value={groupTopic}
                  onChange={(event) => setGroupTopic(event.target.value)}
                  placeholder="例如：先围绕重构方案自由辩论并互相指出风险，达成一致后 @用户 确认再动手改代码"
                  className="field w-full resize-none px-3 py-2 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400"
                />
              </div>

              {/* Selected Roster with Roles & Thinking Effort */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-semibold text-zinc-700">
                    群成员与角色分工（{members.length}）
                  </label>
                  {members.length < 2 && (
                    <span className="text-[11px] text-amber-600">建议至少选 2 位成员开启群内互聊</span>
                  )}
                </div>

                {members.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/70 px-4 py-6 text-center text-xs text-zinc-400">
                    请从左侧选择要加入群聊的 AI 模型
                  </div>
                ) : (
                  <div className="space-y-2">
                    {members.map((member, index) => {
                      const meta = catalogByKey.get(member.id);
                      const supportedEfforts = meta?.supportedEfforts ?? [];
                      return (
                        <div
                          key={member.id}
                          className="animate-pop-in rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="w-4 text-center font-mono text-[10.5px] font-semibold text-zinc-400 tabular-nums">
                                {index + 1}
                              </span>
                              <ModelLogoAvatar
                                agentId={member.agentId}
                                model={member.model}
                                handle={member.handle}
                                badge={meta?.badge}
                                size="sm"
                              />
                              <span className="truncate text-[12.5px] font-semibold text-zinc-900">
                                @{member.handle}
                              </span>
                              {(!meta || !meta.ready) && (
                                <span className="shrink-0 rounded bg-amber-50 px-1.5 py-0 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset">
                                  未就绪
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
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
                                  className="field px-1.5 py-0.5 text-[11px] font-medium text-zinc-700"
                                >
                                  {supportedEfforts.map((eff) => (
                                    <option key={eff} value={eff}>
                                      {REASONING_EFFORT_LABELS[eff].shortLabel}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <button
                                type="button"
                                disabled={index === 0}
                                onClick={() => moveMember(index, -1)}
                                title="上移发言顺序"
                                className="rounded p-1 text-zinc-400 transition hover:bg-white hover:text-zinc-900 disabled:opacity-30"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={index === members.length - 1}
                                onClick={() => moveMember(index, 1)}
                                title="下移发言顺序"
                                className="rounded p-1 text-zinc-400 transition hover:bg-white hover:text-zinc-900 disabled:opacity-30"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setMembers((prev) => prev.filter((m) => m.id !== member.id))
                                }
                                title="移出群聊"
                                className="rounded p-1 text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          {/* Optional Role Input + Quick Role Chips */}
                          <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-6">
                            <input
                              type="text"
                              value={member.role}
                              onChange={(event) =>
                                updateMember(member.id, { role: event.target.value })
                              }
                              placeholder="角色/职责（可选，如 架构师、前端、审查官）"
                              className="field h-7 min-w-[160px] flex-1 px-2 text-[11.5px] text-zinc-800 placeholder:text-zinc-400"
                            />
                            <div className="flex flex-wrap items-center gap-1">
                              {ROLE_PRESETS.slice(0, 4).map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() =>
                                    updateMember(member.id, {
                                      role: member.role === preset ? "" : preset,
                                    })
                                  }
                                  className={cn(
                                    "rounded-md px-1.5 py-0.5 text-[10.5px] transition",
                                    member.role === preset
                                      ? "bg-brand-600 font-medium text-white"
                                      : "bg-white text-zinc-500 ring-1 ring-zinc-200/80 ring-inset hover:text-zinc-900",
                                  )}
                                >
                                  {preset}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-zinc-200/70 bg-zinc-50/70 px-5 py-3">
          {errorMessage ? (
            <span className="animate-fade-in min-w-0 truncate text-[11.5px] font-medium text-rose-600">
              {errorMessage}
            </span>
          ) : (
            <span className="text-[11.5px] text-zinc-500">
              每位成员均独立保留原生上下文与 KV 缓存，增量同步群内新消息以减少重复上下文消耗。
            </span>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-600 shadow-card transition hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              disabled={members.length === 0 || !effectiveWorkspaceId || submitting}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
            >
              <Users className="h-3.5 w-3.5" />
              <span>
                {submitting
                  ? "保存中…"
                  : editingThread
                    ? "保存群聊配置"
                    : `创建群聊（${members.length} 位 AI）`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
