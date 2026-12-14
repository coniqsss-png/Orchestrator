import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  Columns2,
  Eye,
  FileCode2,
  FileText,
  Folder,
  FolderPlus,
  GitBranch,
  Hash,
  Image as ImageIcon,
  Plus,
  Repeat2,
  Slash,
  Square,
  Users,
  X,
  Zap,
} from "lucide-react";
import { buildMentionCatalog, makeParticipantKey, type MentionableModel } from "../../shared/catalog";
import { inferSmartDispatchMode } from "../../shared/dispatch";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  GROUP_CHAT_MODE_LABELS,
  parseReasoningEffortToken,
  PERMISSION_MODE_LABELS,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type DispatchMode,
  type GroupChatMode,
  type ImageAttachment,
  type ParallelWriteMode,
  type PermissionMode,
  type ReasoningEffort,
  type RelayMode,
  type Thread,
  type ThreadMember,
  type Workspace,
} from "../../shared/types";
import type { ComposerDraftStore } from "../lib/composerDrafts";
import {
  findSlashCommandByTrigger,
  rankSlashCommands,
  type ComposerSlashCommandItem,
} from "../lib/pluginUi";
import {
  insertTokenAtCursor,
  isImeComposing,
  resolveEmptyPopoverKeyAction,
} from "../lib/keyboard";
import { useAnimatedPresence } from "../lib/motion";
import { areComposerPropsEqual } from "../lib/renderMemo";
import { cn, formatCompactTokens } from "../lib/utils";
import { ContextWindowIndicator } from "./ContextWindowIndicator";
import { ModelLogoAvatar, ModelLogoIcon } from "./ModelLogo";
import { ModelPicker, resolveActiveModelOption } from "./ModelPicker";

export type ComposerDraftCommand =
  | {
      id: number;
      mode: "insertMention" | "insertText" | "replace" | "applySlashCommand";
      value: string;
    }
  | {
      id: number;
      mode: "attachImage";
      attachment: ImageAttachment;
    };

interface ComposerProps {
  thread: Thread;
  draftStore: ComposerDraftStore;
  workspaces: Workspace[];
  workspaceName: string;
  effectiveCwd: string;
  gitBranch?: string;
  gitChangeCount?: number;
  relayMode: RelayMode;
  slashCommands: ComposerSlashCommandItem[];
  detections: Record<AgentId, AgentDetection>;
  isRunning: boolean;
  centered?: boolean;
  draftCommand?: ComposerDraftCommand | null;
  onDraftCommandConsumed?: (id: number) => void;
  onSend: (
    prompt: string,
    attachments: ImageAttachment[],
    dispatchMode: DispatchMode,
    options?: { interrupt?: boolean; parallelWriteMode?: ParallelWriteMode },
  ) => Promise<boolean | void>;
  onAbort: () => Promise<void>;
  onSelectModel: (selection: {
    agentId: AgentId;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) => Promise<void>;
  onChangePermissionMode: (mode: PermissionMode) => Promise<void>;
  onChangeMemberEffort: (participantKey: string, effort: ReasoningEffort) => Promise<void>;
  onChangeWorkspace?: (workspaceId: string) => Promise<void>;
  onAddWorkspace?: () => void;
  onCycleRelayMode: () => void;
  onOpenManageGroup?: () => void;
  onCycleGroupMode?: () => Promise<void>;
  onCycleGroupMaxRounds?: () => Promise<void>;
  onOpenFiles?: () => void;
  onOpenChanges: () => void;
  autoCompactWindowPercent?: number;
  autoCompactThresholdTokens?: number;
  compacting?: boolean;
  onCompactSession: (agentId: AgentId, participantKey?: string, focusNote?: string) => Promise<void>;
  onClearSession: (agentId: AgentId, participantKey?: string) => Promise<void>;
  onOpenSettings: () => void;
}

const EFFORT_SUFFIX_SOURCE = "(?:[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?";
const MENTION_END_BOUNDARY = "(?=$|[\\s，。！？、；：（）()\\[\\]「」“”\"',:;!?]|\\.(?![A-Za-z0-9]))";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveItemEffort(
  item: MentionableModel,
  rawEffort?: string,
  memberEfforts?: Record<string, ReasoningEffort>,
): MentionableModel {
  const parsed = parseReasoningEffortToken(rawEffort);
  if (parsed && item.supportedEfforts.length > 0) {
    const resolved = item.supportedEfforts.includes(parsed)
      ? parsed
      : parsed === "max"
        ? item.supportedEfforts[item.supportedEfforts.length - 1]
        : item.reasoningEffort;
    return { ...item, reasoningEffort: resolved, explicitEffort: true };
  }
  const saved = memberEfforts?.[item.participantKey];
  if (saved && item.supportedEfforts.includes(saved)) {
    return { ...item, reasoningEffort: saved };
  }
  return item;
}

function detectDraftMentions(
  text: string,
  catalog: MentionableModel[],
  memberEfforts?: Record<string, ReasoningEffort>,
): MentionableModel[] {
  if (!text.includes("@") || catalog.length === 0) return [];
  const candidates: Array<{ token: string; item: MentionableModel }> = [];
  for (const item of catalog) {
    if (item.handle.trim()) candidates.push({ token: item.handle.trim(), item });
    for (const alias of item.aliases) {
      if (alias.trim()) candidates.push({ token: alias.trim(), item });
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length);

  const hits: Array<{ index: number; item: MentionableModel }> = [];
  for (const { token, item } of candidates) {
    const regex = new RegExp(
      `(?:^|[\\s，。！？、；：（）()\\[\\]「」“”"'])(@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE})${MENTION_END_BOUNDARY}`,
      "gi",
    );
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      hits.push({
        index: match.index + match[0].indexOf("@"),
        item: resolveItemEffort(item, match[2], memberEfforts),
      });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const seen = new Map<string, number>();
  const ordered: MentionableModel[] = [];
  for (const hit of hits) {
    const existingIdx = seen.get(hit.item.participantKey);
    if (existingIdx !== undefined) {
      if (hit.item.explicitEffort && !ordered[existingIdx].explicitEffort) {
        ordered[existingIdx] = hit.item;
      }
      continue;
    }
    seen.set(hit.item.participantKey, ordered.length);
    ordered.push(hit.item);
  }
  return ordered;
}

function rewriteDraftMentionEffort(
  text: string,
  item: MentionableModel,
  effort: ReasoningEffort,
): string {
  const tokens = [item.handle, ...item.aliases]
    .map((t) => t.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return text;
  const pattern = tokens.map(escapeRegExp).join("|");
  const regex = new RegExp(
    `(^|[\\s，。！？、；：（）()\\[\\]「」“”"'])@(?:${pattern})${EFFORT_SUFFIX_SOURCE}${MENTION_END_BOUNDARY}`,
    "gi",
  );
  return text.replace(regex, `$1@${item.handle}:${effort}`);
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const EMPTY_MEMBERS: ThreadMember[] = [];
const SUPPORTED_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || SUPPORTED_IMAGE_EXT_RE.test(file.name);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取图片内容"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

const PermissionModePicker = memo(function PermissionModePicker({
  modes,
  value,
  relayMode,
  onCycleRelayMode,
  disabled,
  align = "right",
  direction = "up",
  onChange,
}: {
  modes: PermissionMode[];
  value: PermissionMode;
  relayMode?: RelayMode;
  onCycleRelayMode?: () => void;
  disabled?: boolean;
  align?: "left" | "right";
  direction?: "up" | "down";
  onChange: (mode: PermissionMode) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const presence = useAnimatedPresence(open, 130);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) setOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const relayLabel =
    relayMode === "auto"
      ? "自动接力"
      : relayMode === "confirm"
        ? "交接确认"
        : relayMode === "manual"
          ? "仅手动"
          : null;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        title={
          relayLabel
            ? `权限：${PERMISSION_MODE_LABELS[value].label} · 交接：${relayLabel}`
            : `权限：${PERMISSION_MODE_LABELS[value].label}`
        }
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-normal whitespace-nowrap text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
      >
        <span>{PERMISSION_MODE_LABELS[value].label}</span>
        {relayMode === "confirm" && (
          <span className="h-1.5 w-1.5 rounded-full bg-brand-500" title="已开启交接前人工确认" />
        )}
      </button>

      {presence.mounted && (
        <div
          className={cn(
            "gpu-layer absolute z-40 max-h-[min(20rem,50vh)] w-64 overflow-y-auto rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-pop",
            direction === "down"
              ? align === "right"
                ? "top-full mt-2 origin-top-right"
                : "top-full mt-2 origin-top-left"
              : align === "right"
                ? "bottom-full mb-2 origin-bottom-right"
                : "bottom-full mb-2 origin-bottom-left",
            align === "right" ? "right-0" : "left-0",
            presence.stage === "enter" ? "animate-pop-in" : "pointer-events-none animate-pop-out",
          )}
        >
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-zinc-400">权限模式</div>
          <div className="space-y-0.5">
            {modes.map((mode) => {
              const meta = PERMISSION_MODE_LABELS[mode];
              const selected = mode === value;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    void onChange(mode).catch(() => {});
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors",
                    selected ? "bg-zinc-100/90" : "hover:bg-zinc-100/70",
                  )}
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-zinc-900">{meta.label}</div>
                    <div className="text-[11px] text-zinc-400">{meta.description}</div>
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-700" />}
                </button>
              );
            })}
          </div>

          {relayMode && onCycleRelayMode && (
            <>
              <div className="my-1.5 border-t border-zinc-100" />
              <button
                type="button"
                onClick={() => onCycleRelayMode()}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-zinc-100/70"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-zinc-900">多模型交接策略</div>
                  <div className="text-[11px] text-zinc-400">
                    {relayMode === "auto"
                      ? "末尾 @ 其他模型时自动接力"
                      : relayMode === "confirm"
                        ? "交接前暂停等你确认放行"
                        : "不自动接力，由你手动触发"}
                  </div>
                </div>
                <span className="shrink-0 rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700">
                  {relayLabel}
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
});

export const Composer = memo(function Composer({
  thread,
  draftStore,
  workspaces,
  workspaceName,
  effectiveCwd,
  gitBranch,
  gitChangeCount = 0,
  relayMode,
  slashCommands,
  detections,
  isRunning,
  centered = false,
  draftCommand,
  onDraftCommandConsumed,
  onSend,
  onAbort,
  onSelectModel,
  onChangePermissionMode,
  onChangeMemberEffort,
  onChangeWorkspace,
  onAddWorkspace,
  onCycleRelayMode,
  onOpenManageGroup,
  onCycleGroupMode,
  onCycleGroupMaxRounds,
  onOpenFiles,
  onOpenChanges,
  autoCompactWindowPercent,
  autoCompactThresholdTokens,
  compacting = false,
  onCompactSession,
  onClearSession,
  onOpenSettings,
}: ComposerProps) {
  const subscribeDraft = useCallback(
    (listener: () => void) => draftStore.subscribe(thread.id, listener),
    [draftStore, thread.id],
  );
  const getDraft = useCallback(
    () => draftStore.get(thread.id),
    [draftStore, thread.id],
  );
  const { text, attachments } = useSyncExternalStore(subscribeDraft, getDraft, getDraft);
  const setText = useCallback(
    (action: SetStateAction<string>) => draftStore.setText(thread.id, action),
    [draftStore, thread.id],
  );
  const setAttachments = useCallback(
    (action: SetStateAction<ImageAttachment[]>) => draftStore.setAttachments(thread.id, action),
    [draftStore, thread.id],
  );
  const [dragging, setDragging] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dispatchMode, setDispatchMode] = useState<DispatchMode>("parallel");
  const [dispatchModeManual, setDispatchModeManual] = useState(false);
  const [parallelWriteMode, setParallelWriteMode] = useState<ParallelWriteMode>("read-only");

  const [mentionQuery, setMentionQuery] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionFocusPane, setMentionFocusPane] = useState<"model" | "effort">("model");
  const [mentionEffortIndex, setMentionEffortIndex] = useState(0);

  const [fileQuery, setFileQuery] = useState<{ start: number; query: string } | null>(null);
  const [fileIndex, setFileIndex] = useState(0);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const loadedFilesCwdRef = useRef<string | null>(null);

  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const [openPipelineEffortKey, setOpenPipelineEffortKey] = useState<string | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const plusMenuPresence = useAnimatedPresence(plusMenuOpen, 130);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const workspaceMenuPresence = useAnimatedPresence(workspaceMenuOpen, 130);
  const [popoverMaxHeight, setPopoverMaxHeight] = useState(320);
  const composerBoxRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionMenuRef = useRef<HTMLDivElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const pipelineBarRef = useRef<HTMLDivElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const lastCommandIdRef = useRef<number | null>(null);
  const slashPoolRef = useRef<ComposerSlashCommandItem[]>([]);
  const applySlashCommandRef = useRef<(cmd: ComposerSlashCommandItem) => void>(() => {});
  const focusRafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const activeCwdRef = useRef(effectiveCwd);
  activeCwdRef.current = effectiveCwd;
  const activeThreadIdRef = useRef(thread.id);
  const prevThreadIdRef = useRef(thread.id);

  const scheduleTextareaFocus = useCallback((cursor?: number) => {
    if (focusRafRef.current !== null) {
      cancelAnimationFrame(focusRafRef.current);
    }
    focusRafRef.current = requestAnimationFrame(() => {
      focusRafRef.current = null;
      if (!mountedRef.current) return;
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      if (cursor !== undefined) {
        el.setSelectionRange(cursor, cursor);
      }
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (focusRafRef.current !== null) {
        cancelAnimationFrame(focusRafRef.current);
        focusRafRef.current = null;
      }
    };
  }, []);

  // Clear transient popovers/flags on thread switch; text & attachments live in draftStore
  useEffect(() => {
    const prevId = prevThreadIdRef.current;
    activeThreadIdRef.current = thread.id;
    if (prevId !== thread.id) {
      prevThreadIdRef.current = thread.id;
      setAttachmentError(null);
      setDragging(false);
      setMentionQuery(null);
      setFileQuery(null);
      setSlashQuery(null);
      setParallelWriteMode("read-only");
      setOpenPipelineEffortKey(null);
      setPlusMenuOpen(false);
      setWorkspaceMenuOpen(false);
      setDispatchModeManual(false);
    }
  }, [thread.id]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (!plusMenuRef.current?.contains(event.target as Node)) {
        setPlusMenuOpen(false);
      }
    };
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) setPlusMenuOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [plusMenuOpen]);

  useEffect(() => {
    if (!workspaceMenuOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (!workspaceMenuRef.current?.contains(event.target as Node)) {
        setWorkspaceMenuOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) {
        setWorkspaceMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [workspaceMenuOpen]);

  const api = window.orchestrator;
  const isGroupChat = thread.mode === "group";
  const inputLocked = isRunning && !isGroupChat;
  const groupMembers = thread.members ?? EMPTY_MEMBERS;
  const groupMemberIds = useMemo(() => new Set(groupMembers.map((m) => m.id)), [groupMembers]);
  const groupRoleById = useMemo(
    () => new Map(groupMembers.map((m) => [m.id, m.role])),
    [groupMembers],
  );
  const groupMode: GroupChatMode = thread.groupMode ?? "free";
  const groupMaxRounds = thread.groupMaxRounds ?? 6;
  const hasReadyGroupMember = useMemo(
    () =>
      groupMembers.some((m) => detections[m.agentId]?.status === "ready"),
    [groupMembers, detections],
  );

  const descriptor = AGENT_DESCRIPTORS[thread.agentId];
  const detection = detections[thread.agentId];
  const activeModel = useMemo(
    () => resolveActiveModelOption({ agentId: thread.agentId, model: thread.model }, detections),
    [thread.agentId, thread.model, detections],
  );
  const activeParticipantKey = makeParticipantKey(activeModel.agentId, activeModel.id);

  const catalog = useMemo(() => buildMentionCatalog(detections), [detections]);
  const draftMentions = useMemo(
    () => detectDraftMentions(text, catalog, thread.memberEfforts),
    [text, catalog, thread.memberEfforts],
  );

  // Smart default dispatch mode: parallel when delegating independent work to 2+ models,
  // sequential relay when prompt describes a staged handoff (e.g. "完成后请 @B 审查").
  useEffect(() => {
    if (draftMentions.length < 2) {
      setDispatchModeManual(false);
      return;
    }
    if (!dispatchModeManual) {
      setDispatchMode(inferSmartDispatchMode(text));
    }
  }, [text, draftMentions.length, dispatchModeManual]);

  // Apply external insertMention / replace / attachImage commands from Header, Empty State, Preview, or MessageTurn
  useEffect(() => {
    if (!draftCommand || draftCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = draftCommand.id;
    onDraftCommandConsumed?.(draftCommand.id);

    if (draftCommand.mode === "attachImage") {
      setAttachments((prev) => [...prev, draftCommand.attachment]);
      setAttachmentError(null);
      scheduleTextareaFocus();
      return;
    }

    if (draftCommand.mode === "replace") {
      setText(draftCommand.value);
      setMentionQuery(null);
      setFileQuery(null);
      setSlashQuery(null);
      scheduleTextareaFocus(draftCommand.value.length);
      return;
    }

    if (draftCommand.mode === "applySlashCommand") {
      const matched = findSlashCommandByTrigger(slashPoolRef.current, draftCommand.value);
      if (matched) {
        applySlashCommandRef.current(matched);
      } else {
        const cleanQuery = draftCommand.value.trim().replace(/^\/+/, "");
        const nextText = `/${cleanQuery}`;
        setText(nextText);
        setMentionQuery(null);
        setFileQuery(null);
        setSlashQuery(cleanQuery);
        scheduleTextareaFocus(nextText.length);
      }
      return;
    }

    const token =
      draftCommand.mode === "insertText"
        ? draftCommand.value.trim()
        : `@${draftCommand.value.trim().replace(/^@/, "")}`;
    if (!token || token === "@") {
      setMentionQuery(null);
      return;
    }

    const el = textareaRef.current;
    const currentText = draftStore.get(thread.id).text;
    const inserted = insertTokenAtCursor(
      currentText,
      token,
      el?.selectionStart,
      el?.selectionEnd,
    );
    setText(inserted.text);
    setMentionQuery(null);
    scheduleTextareaFocus(inserted.cursor);
  }, [
    draftCommand,
    draftStore,
    onDraftCommandConsumed,
    scheduleTextareaFocus,
    setAttachments,
    setText,
    thread.id,
  ]);

  const mentionCandidates = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.trim().toLowerCase();
    const hasReady = catalog.some((item) => item.ready);
    const pool = hasReady ? catalog.filter((item) => item.ready) : catalog;
    return pool.filter((item) => {
      if (!q) return true;
      return (
        item.handle.toLowerCase().includes(q) ||
        item.modelName.toLowerCase().includes(q) ||
        AGENT_DESCRIPTORS[item.agentId].name.toLowerCase().includes(q) ||
        AGENT_DESCRIPTORS[item.agentId].shortName.toLowerCase().includes(q) ||
        item.aliases.some((alias) => alias.toLowerCase().includes(q))
      );
    });
  }, [catalog, mentionQuery]);

  const groupedMentionCandidates = useMemo(() => {
    const groups: Array<{
      agentId: AgentId;
      items: Array<{ item: MentionableModel; flatIndex: number }>;
    }> = [];
    let flatIndex = 0;
    for (const agentId of AGENT_ORDER) {
      const items = mentionCandidates
        .filter((item) => item.agentId === agentId)
        .map((item) => ({ item, flatIndex: flatIndex++ }));
      if (items.length > 0) {
        groups.push({ agentId, items });
      }
    }
    return groups;
  }, [mentionCandidates]);

  const flatOrderedCandidates = useMemo(
    () => groupedMentionCandidates.flatMap((group) => group.items.map((entry) => entry.item)),
    [groupedMentionCandidates],
  );

  // Reset cached file list when cwd changes
  useEffect(() => {
    loadedFilesCwdRef.current = null;
    setWorkspaceFiles([]);
  }, [effectiveCwd]);

  const ensureWorkspaceFilesLoaded = () => {
    if (!api || !effectiveCwd || loadedFilesCwdRef.current === effectiveCwd) return;
    const targetCwd = effectiveCwd;
    loadedFilesCwdRef.current = targetCwd;
    void api
      .listWorkspaceFiles(targetCwd)
      .then((files) => {
        if (mountedRef.current && activeCwdRef.current === targetCwd) {
          setWorkspaceFiles(files);
        }
      })
      .catch(() => {
        if (loadedFilesCwdRef.current === targetCwd) {
          loadedFilesCwdRef.current = null;
        }
      });
  };

  const fileCandidates = useMemo(() => {
    if (!fileQuery) return [];
    const q = fileQuery.query.trim().toLowerCase();
    if (!q) return workspaceFiles.slice(0, 14);
    const scored: Array<{ file: string; score: number }> = [];
    for (const file of workspaceFiles) {
      const lower = file.toLowerCase();
      const base = lower.split("/").pop() ?? lower;
      if (base.startsWith(q)) scored.push({ file, score: 0 });
      else if (base.includes(q)) scored.push({ file, score: 1 });
      else if (lower.includes(q)) scored.push({ file, score: 2 });
    }
    scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length);
    return scored.slice(0, 14).map((s) => s.file);
  }, [fileQuery, workspaceFiles]);

  const slashPool = useMemo(() => {
    const builtinCompact: ComposerSlashCommandItem = {
      id: "__builtin_compact__",
      trigger: "compact",
      label: "智能压缩当前上下文",
      description: "由当前模型提炼结构化工程摘要并开启干净窗口（可跟保留重点，如 /compact 保留接口定义）",
      template: "/compact ",
      builtin: true,
    };
    return !isGroupChat && thread.turns.length > 0
      ? [builtinCompact, ...slashCommands]
      : slashCommands;
  }, [slashCommands, thread.turns.length, isGroupChat]);
  slashPoolRef.current = slashPool;

  const slashCandidates = useMemo(() => {
    if (slashQuery === null) return [];
    return rankSlashCommands(slashPool, slashQuery);
  }, [slashQuery, slashPool]);

  useEffect(() => {
    setFileIndex(0);
  }, [fileQuery?.query]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  // Reset dispatchMode back to relay if fewer than 2 mentions remain
  useEffect(() => {
    if (draftMentions.length < 2 && dispatchMode === "parallel") {
      setDispatchMode("relay");
    }
  }, [draftMentions.length, dispatchMode]);

  useEffect(() => {
    if (!fileQuery) return;
    ensureWorkspaceFilesLoaded();
    const handleOutside = (event: MouseEvent) => {
      if (
        !fileMenuRef.current?.contains(event.target as Node) &&
        !textareaRef.current?.contains(event.target as Node)
      ) {
        setFileQuery(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [fileQuery]);

  useEffect(() => {
    if (slashQuery === null) return;
    const handleOutside = (event: MouseEvent) => {
      if (
        !slashMenuRef.current?.contains(event.target as Node) &&
        !textareaRef.current?.contains(event.target as Node)
      ) {
        setSlashQuery(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [slashQuery]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  useEffect(() => {
    setMentionIndex(0);
    setMentionFocusPane("model");
    setMentionEffortIndex(0);
  }, [mentionQuery?.query]);

  useEffect(() => {
    if (!mentionQuery) {
      setMentionFocusPane("model");
      return;
    }
    const handleOutside = (event: MouseEvent) => {
      if (
        !mentionMenuRef.current?.contains(event.target as Node) &&
        !textareaRef.current?.contains(event.target as Node)
      ) {
        setMentionQuery(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [mentionQuery]);

  useEffect(() => {
    if (!openPipelineEffortKey) return;
    const handleOutside = (event: MouseEvent) => {
      if (!pipelineBarRef.current?.contains(event.target as Node)) {
        setOpenPipelineEffortKey(null);
      }
    };
    const handleEsc = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) setOpenPipelineEffortKey(null);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [openPipelineEffortKey]);

  const updateMentionState = (value: string, cursorPos: number | null) => {
    if (cursorPos === null) {
      setMentionQuery((prev) => (prev === null ? prev : null));
      setFileQuery((prev) => (prev === null ? prev : null));
      setSlashQuery((prev) => (prev === null ? prev : null));
      return;
    }
    const beforeCursor = value.slice(0, cursorPos);

    // 1. Slash command at very beginning of input: /cmd
    const slashMatch = /^\/([^\s]*)$/.exec(beforeCursor);
    if (slashMatch) {
      const nextSlash = slashMatch[1];
      setSlashQuery((prev) => (prev === nextSlash ? prev : nextSlash));
      setMentionQuery((prev) => (prev === null ? prev : null));
      setFileQuery((prev) => (prev === null ? prev : null));
      return;
    }
    setSlashQuery((prev) => (prev === null ? prev : null));

    // 2. @model mention
    const atMatch = /(?:^|[\s,;:，。！？、；：（）()[\]「」“”"'])@([^\s@]*)$/.exec(beforeCursor);
    if (atMatch) {
      const start = cursorPos - atMatch[1].length - 1;
      const nextQuery = atMatch[1];
      setMentionQuery((prev) =>
        prev && prev.start === start && prev.query === nextQuery
          ? prev
          : { start, query: nextQuery },
      );
      setFileQuery((prev) => (prev === null ? prev : null));
      return;
    }
    setMentionQuery((prev) => (prev === null ? prev : null));

    // 3. #file mention
    const hashMatch = /(?:^|[\s,;:，。！？、；：（）()[\]「」“”"'])#([^\s#]*)$/.exec(beforeCursor);
    if (hashMatch) {
      const start = cursorPos - hashMatch[1].length - 1;
      const nextQuery = hashMatch[1];
      setFileQuery((prev) =>
        prev && prev.start === start && prev.query === nextQuery
          ? prev
          : { start, query: nextQuery },
      );
      return;
    }
    setFileQuery((prev) => (prev === null ? prev : null));
  };

  const triggerHashButton = () => {
    const el = textareaRef.current;
    if (!el || inputLocked) return;
    ensureWorkspaceFilesLoaded();
    const cursor = el.selectionStart ?? text.length;
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/[\s,;:，。！？、；：（）()[\]「」“”"']$/.test(prefix) ? " " : "";
    const nextText = `${prefix}${spacer}#${suffix}`;
    const nextCursor = prefix.length + spacer.length + 1;
    setText(nextText);
    setFileQuery({ start: nextCursor - 1, query: "" });
    setMentionQuery(null);
    setSlashQuery(null);
    scheduleTextareaFocus(nextCursor);
  };

  const insertFileMention = (filePath: string) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    if (fileQuery) {
      const prefix = text.slice(0, fileQuery.start);
      const replaceEnd = Math.max(cursor, fileQuery.start + 1);
      const suffix = text.slice(replaceEnd);
      const nextText = `${prefix}#${filePath} ${suffix}`;
      setText(nextText);
      setFileQuery(null);
      scheduleTextareaFocus(prefix.length + filePath.length + 2);
    }
  };

  const applySlashCommand = (cmd: ComposerSlashCommandItem) => {
    if (cmd.id === "__builtin_compact__") {
      setText("/compact ");
      setSlashQuery(null);
      scheduleTextareaFocus(9);
      return;
    }
    const ready = catalog.filter((item) => item.ready);
    const first = ready[0] ? `@${ready[0].handle}` : "@deepseek";
    const second =
      (ready.find((item) => item.agentId !== ready[0]?.agentId) ?? ready[1])
        ? `@${(ready.find((item) => item.agentId !== ready[0]?.agentId) ?? ready[1])!.handle}`
        : "@gpt";
    const expanded = cmd.template
      .replace(/\{\{first\}\}/g, first)
      .replace(/\{\{second\}\}/g, second);
    setText(expanded);
    setSlashQuery(null);
    if (cmd.trigger === "compare") {
      setDispatchMode("parallel");
      setDispatchModeManual(true);
      setParallelWriteMode("read-only");
    }
    scheduleTextareaFocus(expanded.length);
  };
  applySlashCommandRef.current = applySlashCommand;

  const triggerAtButton = () => {
    const el = textareaRef.current;
    if (!el || inputLocked) return;
    const cursor = el.selectionStart ?? text.length;
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/[\s,;:，。！？、；：（）()[\]「」“”"']$/.test(prefix) ? " " : "";
    const nextText = `${prefix}${spacer}@${suffix}`;
    const nextCursor = prefix.length + spacer.length + 1;
    setText(nextText);
    setMentionQuery({ start: nextCursor - 1, query: "" });
    setFileQuery(null);
    setSlashQuery(null);
    scheduleTextareaFocus(nextCursor);
  };

  const getEffectiveEffort = (item: MentionableModel): ReasoningEffort | undefined => {
    if (item.supportedEfforts.length === 0) return undefined;
    const saved = thread.memberEfforts?.[item.participantKey];
    if (saved && item.supportedEfforts.includes(saved)) return saved;
    if (item.participantKey === activeParticipantKey && thread.reasoningEffort && item.supportedEfforts.includes(thread.reasoningEffort)) {
      return thread.reasoningEffort;
    }
    return item.reasoningEffort ?? item.supportedEfforts[0];
  };

  const insertMention = (item: MentionableModel, explicitEffort?: ReasoningEffort) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const mentionTag = explicitEffort ? `@${item.handle}:${explicitEffort}` : `@${item.handle}`;

    if (explicitEffort) {
      void onChangeMemberEffort(item.participantKey, explicitEffort).catch(() => {});
    }

    if (mentionQuery) {
      const prefix = text.slice(0, mentionQuery.start);
      const replaceEnd = Math.max(cursor, mentionQuery.start + 1);
      const suffix = text.slice(replaceEnd);
      const nextText = `${prefix}${mentionTag} ${suffix}`;
      setText(nextText);
      setMentionQuery(null);
      setMentionFocusPane("model");
      scheduleTextareaFocus(prefix.length + mentionTag.length + 1);
      return;
    }
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/\s$/.test(prefix) ? " " : "";
    const insertion = `${spacer}${mentionTag} `;
    setText(`${prefix}${insertion}${suffix}`);
    scheduleTextareaFocus(prefix.length + insertion.length);
  };

  const appendImageFiles = async (files: File[]) => {
    if (!api || inputLocked) return;
    const targetThreadId = thread.id;
    setAttachmentError(null);
    const saved: ImageAttachment[] = [];
    let lastError: string | null = null;
    for (const file of files) {
      if (!isImageFile(file)) continue;
      if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
        lastError = `图片「${file.name || "剪贴板图片"}」大小超出限制（最大 15MB）。`;
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const item = await api.saveClipboardImage(dataUrl, file.name || undefined);
        saved.push(item);
      } catch (error) {
        lastError = error instanceof Error ? error.message : "添加图片失败";
      }
    }
    if (saved.length > 0) {
      draftStore.appendAttachments(targetThreadId, saved);
    }
    if (lastError && mountedRef.current && activeThreadIdRef.current === targetThreadId) {
      setAttachmentError(lastError);
    }
  };

  const handlePickImages = async () => {
    if (!api || inputLocked) return;
    const targetThreadId = thread.id;
    setAttachmentError(null);
    try {
      const picked = await api.pickImages();
      if (picked.length === 0) return;
      draftStore.appendAttachments(targetThreadId, picked);
    } catch (error) {
      if (mountedRef.current && activeThreadIdRef.current === targetThreadId) {
        setAttachmentError(error instanceof Error ? error.message : "选择图片失败");
      }
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (inputLocked) return;
    const items = Array.from(event.clipboardData?.items ?? []);
    const imageFiles = items
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (imageFiles.length > 0) {
      event.preventDefault();
      void appendImageFiles(imageFiles);
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (inputLocked) return;
    if (event.dataTransfer.types.includes("Files")) {
      event.preventDefault();
      setDragging(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) {
      setDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (inputLocked) return;
    const allFiles = Array.from(event.dataTransfer.files ?? []);
    if (allFiles.length === 0) return;
    const imageFiles = allFiles.filter(isImageFile);
    if (imageFiles.length > 0) {
      void appendImageFiles(imageFiles);
    } else {
      setAttachmentError("仅支持拖入图片文件（PNG / JPEG / WebP / GIF）。");
    }
  };

  const hasExplicitMention =
    draftMentions.length > 0 ||
    /(?:^|[\s,;:，。！？、；：（）()[\]「」“”"'])@\S+/.test(text);
  const targetReadyToSend = isGroupChat
    ? hasReadyGroupMember
    : hasExplicitMention || detection?.status === "ready";

  const submit = async (interrupt = false) => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || inputLocked || sending || compacting) return;

    const compactMatch = /^\/compact(?:\s+([\s\S]*))?$/i.exec(trimmed);
    if (
      compactMatch &&
      !isGroupChat &&
      thread.turns.length > 0 &&
      attachments.length === 0 &&
      !isRunning
    ) {
      const submittedThreadId = thread.id;
      const submittedText = text;
      const submittedAttachments = attachments;
      setSending(true);
      setSlashQuery(null);
      setMentionQuery(null);
      setFileQuery(null);
      try {
        await onCompactSession(
          thread.agentId,
          activeParticipantKey,
          compactMatch[1]?.trim() || undefined,
        );
        draftStore.clearIfMatching(submittedThreadId, submittedText, submittedAttachments);
      } catch {
        // Error surfaced by parent banner; keep /compact draft intact
      } finally {
        if (mountedRef.current) setSending(false);
      }
      return;
    }

    if (!targetReadyToSend) return;

    const submittedThreadId = thread.id;
    const submittedText = text;
    const submittedAttachments = attachments;
    setSending(true);
    setAttachmentError(null);
    setMentionQuery(null);
    setFileQuery(null);
    setSlashQuery(null);
    const effectiveDispatchMode: DispatchMode =
      draftMentions.length >= 2 ? dispatchMode : "relay";
    const effectiveParallelWriteMode: ParallelWriteMode | undefined =
      !isGroupChat && effectiveDispatchMode === "parallel" && draftMentions.length >= 2
        ? gitBranch
          ? parallelWriteMode
          : "read-only"
        : undefined;
    try {
      const sendResult = await onSend(
        trimmed,
        [...submittedAttachments],
        effectiveDispatchMode,
        interrupt || effectiveParallelWriteMode
          ? {
              ...(interrupt ? { interrupt: true } : {}),
              ...(effectiveParallelWriteMode
                ? { parallelWriteMode: effectiveParallelWriteMode }
                : {}),
            }
          : undefined,
      );
      if (sendResult !== false) {
        draftStore.clearIfMatching(submittedThreadId, submittedText, submittedAttachments);
        if (mountedRef.current && activeThreadIdRef.current === submittedThreadId) {
          setDispatchMode("parallel");
          setDispatchModeManual(false);
          setParallelWriteMode("read-only");
        }
      }
    } catch {
      // Error surfaced by parent banner; preserve draft text and attachments
    } finally {
      if (mountedRef.current) setSending(false);
    }
  };

  const showBroadcastAllOption = Boolean(
    isGroupChat &&
      mentionQuery &&
      (!mentionQuery.query.trim() ||
        "all所有人全员".includes(mentionQuery.query.trim().toLowerCase())),
  );
  const broadcastOffset = showBroadcastAllOption ? 1 : 0;
  const totalMentionItems = flatOrderedCandidates.length + broadcastOffset;
  const clampedMentionIndex =
    totalMentionItems > 0 ? Math.min(mentionIndex, totalMentionItems - 1) : 0;
  const isBroadcastAllFocused = Boolean(
    mentionQuery && showBroadcastAllOption && clampedMentionIndex === 0,
  );
  const focusedMentionCandidate =
    mentionQuery && !isBroadcastAllFocused && flatOrderedCandidates.length > 0
      ? flatOrderedCandidates[clampedMentionIndex - broadcastOffset] ?? flatOrderedCandidates[0]
      : null;

  const insertBroadcastAllMention = () => {
    if (!mentionQuery) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const prefix = text.slice(0, mentionQuery.start);
    const replaceEnd = Math.max(cursor, mentionQuery.start + 1);
    const suffix = text.slice(replaceEnd);
    setText(`${prefix}@all ${suffix}`);
    setMentionQuery(null);
    setMentionFocusPane("model");
    scheduleTextareaFocus(prefix.length + 5);
  };

  useEffect(() => {
    if (!mentionQuery) return;
    mentionMenuRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [mentionQuery, clampedMentionIndex]);

  useEffect(() => {
    if (!fileQuery) return;
    fileMenuRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [fileQuery, fileIndex]);

  useEffect(() => {
    if (slashQuery === null) return;
    slashMenuRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [slashQuery, slashIndex]);

  const anyInputPopoverOpen =
    Boolean(mentionQuery && (groupedMentionCandidates.length > 0 || showBroadcastAllOption)) ||
    Boolean(fileQuery) ||
    Boolean(slashQuery !== null && slashCandidates.length > 0);

  useLayoutEffect(() => {
    if (!anyInputPopoverOpen) return;
    const updateHeight = () => {
      const rect = composerBoxRef.current?.getBoundingClientRect();
      if (!rect) return;
      const available = centered
        ? window.innerHeight - rect.bottom - 20
        : rect.top - 20;
      setPopoverMaxHeight(Math.max(200, Math.min(340, Math.floor(available))));
    };
    updateHeight();
    window.addEventListener("resize", updateHeight);
    return () => window.removeEventListener("resize", updateHeight);
  }, [anyInputPopoverOpen, centered]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event)) return;

    const emptyPopoverAction = resolveEmptyPopoverKeyAction(
      {
        slashOpen: slashQuery !== null && slashCandidates.length > 0,
        slashCount: slashCandidates.length,
        fileOpen: Boolean(fileQuery),
        fileCount: fileCandidates.length,
        mentionOpen: Boolean(mentionQuery && totalMentionItems > 0),
        mentionCount: totalMentionItems,
      },
      { key: event.key, shiftKey: event.shiftKey },
    );
    if (emptyPopoverAction) {
      event.preventDefault();
      if (emptyPopoverAction.type === "dismiss") {
        if (emptyPopoverAction.popover === "file") setFileQuery(null);
        else if (emptyPopoverAction.popover === "slash") setSlashQuery(null);
        else setMentionQuery(null);
      }
      return;
    }

    if (slashQuery !== null && slashCandidates.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((prev) => (prev + 1) % slashCandidates.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((prev) => (prev - 1 + slashCandidates.length) % slashCandidates.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const chosen = slashCandidates[slashIndex] ?? slashCandidates[0];
        if (chosen) applySlashCommand(chosen);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashQuery(null);
        return;
      }
    }

    if (fileQuery && fileCandidates.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setFileIndex((prev) => (prev + 1) % fileCandidates.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setFileIndex((prev) => (prev - 1 + fileCandidates.length) % fileCandidates.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const chosen = fileCandidates[fileIndex] ?? fileCandidates[0];
        if (chosen) insertFileMention(chosen);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setFileQuery(null);
        return;
      }
    }

    if (mentionQuery && totalMentionItems > 0) {
      const focused = focusedMentionCandidate;
      const efforts = focused?.supportedEfforts ?? [];

      if (mentionFocusPane === "effort" && focused && efforts.length > 0) {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          setMentionEffortIndex((prev) => (prev + 1) % efforts.length);
          return;
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setMentionEffortIndex((prev) => (prev - 1 + efforts.length) % efforts.length);
          return;
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          setMentionFocusPane("model");
          setMentionIndex((prev) =>
            event.key === "ArrowDown"
              ? (prev + 1) % totalMentionItems
              : (prev - 1 + totalMentionItems) % totalMentionItems,
          );
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const chosenEffort = efforts[mentionEffortIndex] ?? efforts[0];
          insertMention(focused, chosenEffort);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setMentionQuery(null);
          return;
        }
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((prev) => (prev + 1) % totalMentionItems);
        setMentionFocusPane("model");
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((prev) => (prev - 1 + totalMentionItems) % totalMentionItems);
        setMentionFocusPane("model");
        return;
      }
      if (event.key === "ArrowRight" && focused && efforts.length > 0) {
        event.preventDefault();
        const currentEff = getEffectiveEffort(focused);
        const idx = currentEff ? Math.max(0, efforts.indexOf(currentEff)) : 0;
        setMentionEffortIndex(idx);
        setMentionFocusPane("effort");
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        if (isBroadcastAllFocused) {
          insertBroadcastAllMention();
        } else if (focused) {
          insertMention(focused);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionQuery(null);
        return;
      }
    }

    if (event.key === "Escape" && (slashQuery !== null || mentionQuery !== null || fileQuery !== null)) {
      event.preventDefault();
      setSlashQuery(null);
      setMentionQuery(null);
      setFileQuery(null);
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      const shouldInterrupt = Boolean(isGroupChat && isRunning && (event.metaKey || event.ctrlKey));
      void submit(shouldInterrupt);
    }
  };

  const runningAssistantTurns = useMemo(
    () =>
      isRunning
        ? thread.turns.filter((t) => t.role === "assistant" && t.status === "running")
        : [],
    [isRunning, thread.turns],
  );

  const showVisionWarning =
    attachments.length > 0 && !hasExplicitMention && activeModel.supportsImage === false;

  return (
    <div
      className={cn(
        "relative z-30",
        centered
          ? "w-full"
          : isGroupChat
            ? "border-t border-zinc-200/70 bg-white px-6 pt-3 pb-4"
            : "bg-gradient-to-t from-white via-white/95 to-transparent px-6 pt-3 pb-4",
      )}
    >
      <div
        className={cn(
          "relative mx-auto",
          centered ? "max-w-[640px]" : isGroupChat ? "max-w-[740px]" : "max-w-[700px]",
        )}
      >
        {!isGroupChat && !hasExplicitMention && detection?.status !== "ready" && (
          <div className="animate-fade-in mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800">
            <span>
              {descriptor.name} 未就绪：{detection?.detail ?? "请先在设置中检测并配置。"}
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="shrink-0 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 shadow-card transition hover:bg-zinc-50"
            >
              配置
            </button>
          </div>
        )}

        {isGroupChat && !hasReadyGroupMember && (
          <div className="animate-fade-in mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800">
            <span>当前群聊暂无已就绪的 AI 成员，请添加可用模型后再开始对话。</span>
            {onOpenManageGroup && (
              <button
                type="button"
                onClick={onOpenManageGroup}
                className="shrink-0 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 shadow-card transition hover:bg-zinc-50"
              >
                管理成员
              </button>
            )}
          </div>
        )}

        {(showVisionWarning || attachmentError) && (
          <div className="animate-fade-in mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800">
            <span>
              {attachmentError ??
                `${activeModel.name} 当前可能不支持图片识别，建议切换或 @ 支持视觉的模型。`}
            </span>
            {attachmentError && (
              <button
                type="button"
                onClick={() => setAttachmentError(null)}
                title="关闭提示"
                className="shrink-0 rounded p-0.5 text-amber-600/80 transition hover:bg-amber-100/80 hover:text-amber-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        <div ref={composerBoxRef} className="relative">
          {/* / Slash Command Picker Popover */}
          {slashQuery !== null && slashCandidates.length > 0 && (
            <div
              ref={slashMenuRef}
              style={{ maxHeight: `${popoverMaxHeight}px` }}
              className={cn(
                "gpu-layer animate-pop-in absolute left-0 z-40 flex w-[min(384px,calc(100cqw-32px))] flex-col overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-pop",
                centered ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
              )}
            >
              <div className="flex shrink-0 items-center justify-between px-3.5 pt-2.5 pb-1.5 text-[11px] font-medium text-zinc-400">
                <span>快捷指令配方</span>
                <span className="tabular-nums">
                  {slashQuery.trim()
                    ? `${slashCandidates.length} / ${slashPool.length} 项匹配`
                    : `${slashCandidates.length} 项指令`}
                </span>
              </div>
              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
                {slashCandidates.map((cmd, idx) => (
                  <button
                    key={cmd.id}
                    type="button"
                    data-active={idx === slashIndex || undefined}
                    onMouseEnter={() => setSlashIndex(idx)}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applySlashCommand(cmd);
                    }}
                    className={cn(
                      "flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition",
                      idx === slashIndex ? "bg-zinc-100/90" : "hover:bg-zinc-100/70",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[12px] font-medium text-zinc-900">
                          /{cmd.trigger}
                        </span>
                        <span className="truncate text-[12.5px] font-normal text-zinc-600">
                          {cmd.label}
                        </span>
                        {cmd.pluginName && (
                          <span className="ml-auto shrink-0 rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
                            {cmd.pluginName}
                          </span>
                        )}
                      </div>
                      {cmd.description && (
                        <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                          {cmd.description}
                        </div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              <div className="flex shrink-0 items-center justify-between border-t border-zinc-100 px-3.5 py-2 text-[11px] text-zinc-400">
                <span>↑↓ 选择 · Enter 展开</span>
                <span>设置 / 插件库中可管理</span>
              </div>
            </div>
          )}

          {/* # File Mention Autocomplete Popover */}
          {fileQuery && (
            <div
              ref={fileMenuRef}
              style={{ maxHeight: `${popoverMaxHeight}px` }}
              className={cn(
                "gpu-layer animate-pop-in absolute left-0 z-40 flex w-[min(420px,calc(100cqw-32px))] flex-col overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-pop",
                centered ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
              )}
            >
              <div className="flex shrink-0 items-center justify-between px-3.5 pt-2.5 pb-1.5 text-[11px] font-medium text-zinc-400">
                <span>引用项目文件</span>
                <span className="tabular-nums">{fileCandidates.length} 项匹配</span>
              </div>
              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
                {fileCandidates.length === 0 ? (
                  <div className="px-3 py-4 text-center text-xs text-zinc-400">未找到匹配文件</div>
                ) : (
                  fileCandidates.map((filePath, idx) => {
                    const parts = filePath.split("/");
                    const fileName = parts.pop() ?? filePath;
                    const dirPath = parts.join("/");
                    return (
                      <button
                        key={filePath}
                        type="button"
                        data-active={idx === fileIndex || undefined}
                        onMouseEnter={() => setFileIndex(idx)}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          insertFileMention(filePath);
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left transition",
                          idx === fileIndex ? "bg-zinc-100/90" : "hover:bg-zinc-100/70",
                        )}
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        <span className="shrink-0 text-[13px] font-medium text-zinc-900">
                          {fileName}
                        </span>
                        {dirPath && (
                          <span className="min-w-0 flex-1 truncate text-[11.5px] text-zinc-400">
                            {dirPath}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
              <div className="flex shrink-0 items-center justify-between border-t border-zinc-100 px-3.5 py-2 text-[11px] text-zinc-400">
                <span>↑↓ 选择 · Enter / Tab 插入</span>
                <span>Esc 取消</span>
              </div>
            </div>
          )}

          {/* @ Mention Autocomplete Popover with Inline Thinking Effort Strip */}
          {mentionQuery && (groupedMentionCandidates.length > 0 || showBroadcastAllOption) && (
            <div
              ref={mentionMenuRef}
              style={{ maxHeight: `${popoverMaxHeight}px` }}
              className={cn(
                "gpu-layer animate-pop-in absolute left-0 z-40 flex w-[min(420px,calc(100cqw-32px))] flex-col overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-pop",
                centered ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
              )}
            >
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                {showBroadcastAllOption && (
                    <div
                      className={cn(
                        groupedMentionCandidates.length > 0 && "mb-1.5 border-b border-zinc-100 pb-1.5",
                      )}
                    >
                      <button
                        type="button"
                        data-active={isBroadcastAllFocused || undefined}
                        onMouseEnter={() => {
                          setMentionIndex(0);
                          setMentionFocusPane("model");
                        }}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          insertBroadcastAllMention();
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition",
                          isBroadcastAllFocused
                            ? "bg-brand-50/90 ring-1 ring-brand-200/70 ring-inset"
                            : "hover:bg-brand-50/70",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-600 ring-1 ring-brand-200/70 ring-inset">
                            <Users className="h-3 w-3" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-semibold text-zinc-900">
                              @all · 全体群成员
                            </div>
                            <div className="text-[10.5px] text-zinc-400">
                              同时通知全部 {groupMembers.length} 位 AI 并行回复
                            </div>
                          </div>
                        </div>
                      </button>
                    </div>
                  )}

                {groupedMentionCandidates.map((group, groupIdx) => (
                  <div
                    key={group.agentId}
                    className={cn(groupIdx > 0 && "mt-1.5 border-t border-zinc-100 pt-1.5")}
                  >
                    <div className="flex items-center gap-1.5 px-2.5 pt-1 pb-1 text-[11px] font-medium text-zinc-400">
                      <ModelLogoIcon agentId={group.agentId} className="h-3.5 w-3.5" />
                      <span>{AGENT_DESCRIPTORS[group.agentId].name}</span>
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map(({ item, flatIndex }) => {
                        const eff = getEffectiveEffort(item);
                        const navIndex = flatIndex + broadcastOffset;
                        const active = navIndex === clampedMentionIndex;
                        const metaParts = [
                          item.badge,
                          item.contextWindow ? formatCompactTokens(item.contextWindow) : null,
                          item.supportsImage ? "视觉" : null,
                        ].filter(Boolean);
                        return (
                          <button
                            key={item.participantKey}
                            type="button"
                            data-active={active || undefined}
                            title={`插入 @${item.handle}`}
                            onMouseEnter={() => {
                              setMentionIndex(navIndex);
                              setMentionFocusPane("model");
                            }}
                            onMouseDown={(event) => {
                              event.preventDefault();
                              insertMention(item);
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-1.5 text-left transition",
                              active ? "bg-zinc-100/90" : "hover:bg-zinc-100/60",
                              !item.ready && "opacity-45",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <ModelLogoIcon
                                agentId={item.agentId}
                                model={item.model}
                                handle={item.modelName}
                                badge={item.badge}
                                muted={!item.ready}
                                className="h-4 w-4"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[13px] font-medium text-zinc-900">
                                    {item.modelName}
                                  </span>
                                  {isGroupChat && groupMemberIds.has(item.participantKey) && (
                                    <span className="shrink-0 rounded bg-brand-50 px-1 py-0 text-[10px] font-medium text-brand-700">
                                      {groupRoleById.get(item.participantKey)?.trim() || "群成员"}
                                    </span>
                                  )}
                                </div>
                                {metaParts.length > 0 && (
                                  <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                                    {metaParts.join(" · ")}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-zinc-400">
                              {!item.ready ? (
                                <span>未就绪</span>
                              ) : eff ? (
                                <span className="text-zinc-500">
                                  {REASONING_EFFORT_LABELS[eff].shortLabel}
                                </span>
                              ) : null}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* Fixed-Height Thinking Effort Slot for Focused @Model (zero hover jitter!) */}
              {focusedMentionCandidate && (
                <div className="flex h-[62px] shrink-0 flex-col justify-center border-t border-zinc-100 px-3">
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                    <span className="shrink-0 font-medium">思考强度</span>
                    <span className="truncate">{focusedMentionCandidate.modelName}</span>
                  </div>
                  {focusedMentionCandidate.supportedEfforts.length > 0 ? (
                    <div className="flex h-7 items-center gap-0.5 rounded-xl bg-zinc-100/80 p-0.5">
                      {focusedMentionCandidate.supportedEfforts.map((effort, idx) => {
                        const meta = REASONING_EFFORT_LABELS[effort];
                        const currentEff = getEffectiveEffort(focusedMentionCandidate);
                        const isSelected =
                          mentionFocusPane === "effort"
                            ? mentionEffortIndex === idx
                            : currentEff === effort;
                        return (
                          <button
                            key={effort}
                            type="button"
                            title={meta.description}
                            onMouseEnter={() => {
                              setMentionFocusPane("effort");
                              setMentionEffortIndex(idx);
                            }}
                            onMouseDown={(event) => {
                              event.preventDefault();
                              insertMention(focusedMentionCandidate, effort);
                            }}
                            className={cn(
                              "flex h-full flex-1 items-center justify-center rounded-lg px-2 text-[11.5px] font-medium transition-colors",
                              isSelected
                                ? "bg-white text-zinc-900 shadow-card"
                                : "text-zinc-500 hover:text-zinc-900",
                            )}
                          >
                            {meta.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex h-7 items-center justify-center rounded-xl bg-zinc-50 text-[11px] text-zinc-400">
                      默认思考模式（无需手动调节）
                    </div>
                  )}
                </div>
              )}

              <div className="flex shrink-0 items-center justify-between border-t border-zinc-100 px-3.5 py-2 text-[11px] text-zinc-400">
                <span>↑↓ 选择模型 · ←→ 思考强度 · Enter 插入</span>
                <span>Esc</span>
              </div>
            </div>
          )}

        {/* Quiet Editorial Composer Box */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            "rounded-[22px] border bg-white transition-[border-color,box-shadow,background-color] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
            dragging
              ? "border-brand-400 bg-brand-50/35 shadow-composer-focus ring-4 ring-brand-500/10"
              : "border-zinc-200/85 shadow-composer focus-within:border-zinc-300/90 focus-within:shadow-composer-focus",
          )}
        >
          {/* Live Running Strip (placed cleanly above textarea so bottom toolbar never overlaps) */}
          {isRunning && runningAssistantTurns.length > 0 && (
            <div className="animate-fade-in flex flex-wrap items-center justify-between gap-2 rounded-t-[22px] border-b border-zinc-100 bg-brand-50/40 px-4 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-brand-700">
                  <span className="animate-breathe h-1.5 w-1.5 rounded-full bg-brand-500" />
                  <span>
                    {runningAssistantTurns.length > 1
                      ? `并行执行中 (${runningAssistantTurns.length})`
                      : "正在执行"}
                  </span>
                </span>
                {runningAssistantTurns.map((runningTurn) => (
                  <span
                    key={runningTurn.id}
                    className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-800 shadow-card ring-1 ring-brand-100 ring-inset"
                  >
                    <ModelLogoIcon
                      agentId={runningTurn.agentId}
                      model={runningTurn.model}
                      handle={runningTurn.memberHandle}
                      className="h-3 w-3"
                    />
                    <span className="max-w-44 truncate">
                      @{runningTurn.memberHandle ?? runningTurn.model ?? "模型"}
                    </span>
                  </span>
                ))}
              </div>
              {isGroupChat && (
                <span className="text-[10.5px] text-zinc-400">
                  可直接输入插话 · ⌘Enter 立即打断
                </span>
              )}
            </div>
          )}

          {/* Live Mention Pipeline Preview with Inline Effort Switcher & Parallel/Relay Toggle */}
          {!isRunning && draftMentions.length > 0 && (
            <div
              ref={pipelineBarRef}
              className="animate-fade-in flex flex-wrap items-center justify-between gap-2 rounded-t-[22px] border-b border-zinc-100 bg-zinc-50/70 px-4 py-2 text-[11px]"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-zinc-400">
                  {draftMentions.length > 1
                    ? dispatchMode === "parallel"
                      ? "并行执行"
                      : "顺序接力"
                    : "指定执行"}
                </span>
                {draftMentions.map((item, idx) => {
                  const eff = item.explicitEffort ? item.reasoningEffort : getEffectiveEffort(item);
                  const effortMenuOpen = openPipelineEffortKey === item.participantKey;
                  return (
                    <div key={item.participantKey} className="relative inline-flex items-center gap-1.5">
                      {idx > 0 &&
                        (dispatchMode === "parallel" ? (
                          <span className="font-mono text-[11px] font-semibold text-brand-400">∥</span>
                        ) : (
                          <ArrowRight className="h-3 w-3 text-brand-400" />
                        ))}
                      <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-white shadow-card">
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11.5px] font-semibold text-zinc-900">
                          <ModelLogoIcon
                            agentId={item.agentId}
                            model={item.model}
                            handle={item.handle}
                            badge={item.badge}
                            className="h-3.5 w-3.5"
                          />
                          <span>@{item.handle}</span>
                        </span>

                        {item.supportedEfforts.length > 0 && eff && (
                          <button
                            type="button"
                            onClick={() =>
                              setOpenPipelineEffortKey((prev) =>
                                prev === item.participantKey ? null : item.participantKey,
                              )
                            }
                            title={`点击调整 @${item.handle} 的思考强度`}
                            className={cn(
                              "inline-flex items-center gap-0.5 rounded-r-lg border-l border-zinc-200/80 px-1.5 py-0.5 text-[10.5px] font-medium transition",
                              effortMenuOpen
                                ? "bg-brand-50 text-brand-700"
                                : "bg-zinc-50 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950",
                            )}
                          >
                            <span>{REASONING_EFFORT_LABELS[eff].shortLabel}</span>
                            <ChevronDown className="h-3 w-3 opacity-70" />
                          </button>
                        )}
                      </div>

                      {effortMenuOpen && item.supportedEfforts.length > 0 && (
                        <div
                          className={cn(
                            "animate-pop-in absolute left-0 z-50 w-48 rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-pop",
                            centered ? "top-full mt-1.5" : "bottom-full mb-1.5",
                          )}
                        >
                          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-zinc-400">
                            思考强度 · {item.modelName}
                          </div>
                          <div className="space-y-0.5">
                            {item.supportedEfforts.map((optionEffort) => {
                              const meta = REASONING_EFFORT_LABELS[optionEffort];
                              const selected = eff === optionEffort;
                              return (
                                <button
                                  key={optionEffort}
                                  type="button"
                                  onClick={() => {
                                    setText((prev) =>
                                      rewriteDraftMentionEffort(prev, item, optionEffort),
                                    );
                                    void onChangeMemberEffort(
                                      item.participantKey,
                                      optionEffort,
                                    ).catch(() => {});
                                    setOpenPipelineEffortKey(null);
                                  }}
                                  className={cn(
                                    "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition",
                                    selected ? "bg-zinc-100/90" : "hover:bg-zinc-100/70",
                                  )}
                                >
                                  <div className="min-w-0">
                                    <div className="text-[12.5px] font-medium text-zinc-900">
                                      {meta.label}
                                    </div>
                                    <div className="text-[10.5px] text-zinc-400">
                                      {meta.description}
                                    </div>
                                  </div>
                                  {selected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-zinc-700" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {draftMentions.length >= 2 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="inline-flex shrink-0 items-center rounded-lg bg-zinc-200/60 p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setDispatchMode("parallel");
                        setDispatchModeManual(true);
                      }}
                      title="多个模型同时并行对比方案或分析（默认只读，可选每模型独立 Worktree 改代码）"
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition",
                        dispatchMode === "parallel"
                          ? "bg-white text-zinc-900 shadow-card"
                          : "text-zinc-500 hover:text-zinc-900",
                      )}
                    >
                      <Columns2 className="h-3 w-3" />
                      <span>并行对比</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDispatchMode("relay");
                        setDispatchModeManual(true);
                      }}
                      title="按顺序依次接力执行（适合一个模型规划，另一个执行或审查）"
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition",
                        dispatchMode === "relay"
                          ? "bg-white text-zinc-900 shadow-card"
                          : "text-zinc-500 hover:text-zinc-900",
                      )}
                    >
                      <Repeat2 className="h-3 w-3" />
                      <span>顺序接力</span>
                    </button>
                  </div>

                  {!isGroupChat && dispatchMode === "parallel" && (
                    <div className="inline-flex shrink-0 items-center rounded-lg bg-zinc-200/60 p-0.5">
                      <button
                        type="button"
                        onClick={() => setParallelWriteMode("read-only")}
                        title="并行对比默认以只读（仅规划）模式运行，避免多个模型同时改写同一目录"
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition",
                          parallelWriteMode === "read-only" || !gitBranch
                            ? "bg-white text-zinc-900 shadow-card"
                            : "text-zinc-500 hover:text-zinc-900",
                        )}
                      >
                        <Eye className="h-3 w-3" />
                        <span>只读对比</span>
                      </button>
                      <button
                        type="button"
                        disabled={!gitBranch}
                        onClick={() => setParallelWriteMode("worktree")}
                        title={
                          !gitBranch
                            ? "当前目录不是 Git 仓库，无法创建隔离 Worktree（仅支持只读对比）"
                            : gitChangeCount > 0
                              ? `当前工作区有 ${gitChangeCount} 处未提交改动或未跟踪文件；Git Worktree 仅基于已提交的 HEAD 创建，需先提交或清理后再开启并行写入`
                              : "为每个并行模型创建独立 Git Worktree 分支并分别记录 Diff（基于已提交的 HEAD），完成后一键采纳并合入胜出分支"
                        }
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45",
                          parallelWriteMode === "worktree" && gitBranch
                            ? "bg-white text-brand-700 shadow-card"
                            : "text-zinc-500 hover:text-zinc-900",
                        )}
                      >
                        <GitBranch className="h-3 w-3" />
                        <span>分 Worktree 改代码</span>
                        {gitBranch && gitChangeCount > 0 && (
                          <span className="rounded bg-amber-100 px-1 py-0 text-[9.5px] font-medium text-amber-700">
                            需先提交({gitChangeCount})
                          </span>
                        )}
                      </button>
                    </div>
                  )}
                  {!isGroupChat &&
                    dispatchMode === "parallel" &&
                    (parallelWriteMode === "read-only" || !gitBranch) &&
                    draftMentions.some(
                      (m) => AGENT_DESCRIPTORS[m.agentId].readOnlyEnforcement === "none",
                    ) && (
                      <span
                        title="Devin CLI 无原生只读/规划模式（plan 映射为 --permission-mode auto），不可参与共享目录只读对比；请切换为「分 Worktree 改代码」或更换支持只读模式的模型"
                        className="inline-flex items-center rounded-md bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset"
                      >
                        含无原生只读 CLI（如 Devin），请改用「分 Worktree」或换模型
                      </span>
                    )}
                  {!isGroupChat &&
                    dispatchMode === "parallel" &&
                    parallelWriteMode === "worktree" &&
                    gitBranch &&
                    gitChangeCount > 0 && (
                      <span
                        title="Git Worktree 仅检出已提交的 HEAD，并行候选看不到未提交/未跟踪文件；请先在右侧 Git 面板提交或清理后再发送"
                        className="inline-flex items-center rounded-md bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/80 ring-inset"
                      >
                        有 {gitChangeCount} 处未提交改动，候选不可见（请先提交）
                      </span>
                    )}
                </div>
              )}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3.5 pt-3">
              {attachments.map((image) => (
                <div
                  key={image.id}
                  className="group animate-pop-in relative h-14 w-14 overflow-hidden rounded-xl border border-zinc-200/80 bg-zinc-50 shadow-card"
                >
                  {image.previewDataUrl ? (
                    <img
                      src={image.previewDataUrl}
                      alt={image.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center p-1 text-[10px] text-zinc-400">
                      {image.name}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((item) => item.id !== image.id))
                    }
                    title="移除图片"
                    className="absolute top-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-zinc-900/80 text-white opacity-0 transition group-hover:opacity-100 hover:bg-zinc-900"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={centered ? 2 : 1}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              updateMentionState(event.target.value, event.target.selectionStart);
            }}
            onClick={(event) =>
              updateMentionState(event.currentTarget.value, event.currentTarget.selectionStart)
            }
            onSelect={(event) => {
              if (mentionFocusPane !== "effort") {
                updateMentionState(event.currentTarget.value, event.currentTarget.selectionStart);
              }
            }}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            placeholder={
              isGroupChat
                ? isRunning
                  ? "输入插话（Enter 下轮生效 · ⌘Enter 立即打断）"
                  : centered
                    ? "抛出议题或任务，让群里的 AI 开始讨论…"
                    : "在群聊中发言、@成员 或 #引用文件…"
                : centered
                  ? "今天想一起构建什么？"
                  : "输入消息，键入 @ / # 呼唤模型、指令或文件…"
            }
            disabled={inputLocked}
            className="max-h-52 w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[14.5px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus-visible:outline-none disabled:opacity-60"
          />

          {/* Single Unified Integrated Composer Footer */}
          <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
            <div className="flex min-w-0 items-center gap-0.5">
              {/* Unified + Menu (Image / @Model / #File / /Slash) */}
              <div ref={plusMenuRef} className="relative">
                <button
                  type="button"
                  disabled={inputLocked}
                  onClick={() => setPlusMenuOpen((prev) => !prev)}
                  title="插入图片、@模型、#文件或 /指令"
                  className={cn(
                    "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 disabled:opacity-50",
                    plusMenuOpen
                      ? "bg-zinc-100 text-zinc-900"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  <Plus
                    className={cn(
                      "h-4 w-4 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
                      plusMenuOpen && "rotate-45",
                    )}
                  />
                </button>

                {plusMenuPresence.mounted && (
                  <div
                    className={cn(
                      "gpu-layer absolute left-0 z-50 w-52 overflow-hidden rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-pop",
                      centered ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
                      plusMenuPresence.stage === "enter"
                        ? "animate-pop-in"
                        : "pointer-events-none animate-pop-out",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        void handlePickImages();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <ImageIcon className="h-3.5 w-3.5 text-zinc-400" />
                      <span>添加图片</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        triggerAtButton();
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <span className="flex items-center gap-2.5">
                        <AtSign className="h-3.5 w-3.5 text-zinc-400" />
                        <span>{isGroupChat ? "点名群成员" : "呼唤其他模型"}</span>
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400">@</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        triggerHashButton();
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <span className="flex items-center gap-2.5">
                        <Hash className="h-3.5 w-3.5 text-zinc-400" />
                        <span>引用项目文件</span>
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400">#</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        setText("/");
                        setSlashQuery("");
                        setMentionQuery(null);
                        setFileQuery(null);
                        scheduleTextareaFocus(1);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <span className="flex items-center gap-2.5">
                        <Slash className="h-3.5 w-3.5 text-zinc-400" />
                        <span>快捷指令配方</span>
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400">/</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Integrated Quiet Workspace Switcher */}
              <div ref={workspaceMenuRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => setWorkspaceMenuOpen((prev) => !prev)}
                  title={`当前工作区：${effectiveCwd || workspaceName}${gitBranch ? ` (${gitBranch})` : ""}`}
                  className={cn(
                    "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-normal transition-colors duration-150",
                    workspaceMenuOpen
                      ? "bg-zinc-100 text-zinc-950"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="max-w-28 truncate">{workspaceName}</span>
                  {gitBranch && (
                    <span className="hidden max-w-20 truncate text-[11.5px] text-zinc-400 @[560px]:inline">
                      · {gitBranch}
                    </span>
                  )}
                  <ChevronDown
                    className={cn(
                      "h-3 w-3 shrink-0 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
                      workspaceMenuOpen && "rotate-180",
                    )}
                  />
                </button>

                {workspaceMenuPresence.mounted && (
                  <div
                    className={cn(
                      "gpu-layer absolute left-0 z-50 w-72 overflow-hidden rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-pop",
                      centered ? "top-full mt-2 origin-top-left" : "bottom-full mb-2 origin-bottom-left",
                      workspaceMenuPresence.stage === "enter"
                        ? "animate-pop-in"
                        : "pointer-events-none animate-pop-out",
                    )}
                  >
                    <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-zinc-400">
                      <span>{isRunning ? "当前工作区（运行中不可切换）" : "切换工作区目录"}</span>
                      <span className="tabular-nums">{workspaces.length} 个项目</span>
                    </div>

                    <div className="max-h-52 space-y-0.5 overflow-y-auto">
                      {workspaces.map((ws) => {
                        const active = ws.id === thread.workspaceId;
                        return (
                          <button
                            key={ws.id}
                            type="button"
                            disabled={isRunning && !active}
                            onClick={() => {
                              setWorkspaceMenuOpen(false);
                              if (!active && onChangeWorkspace) {
                                void onChangeWorkspace(ws.id).catch(() => {});
                              }
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors",
                              active
                                ? "bg-brand-50/75 text-zinc-900"
                                : "text-zinc-700 hover:bg-zinc-100/80 hover:text-zinc-950 disabled:opacity-45",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <Folder
                                className={cn(
                                  "h-3.5 w-3.5 shrink-0",
                                  active ? "text-brand-600" : "text-zinc-400",
                                )}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12.5px] font-medium">{ws.name}</div>
                                <div className="truncate font-mono text-[10.5px] text-zinc-400">
                                  {ws.path}
                                </div>
                              </div>
                            </div>
                            {active && <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" />}
                          </button>
                        );
                      })}
                    </div>

                    <div className="my-1.5 border-t border-zinc-100" />

                    <div className="space-y-0.5">
                      {onAddWorkspace && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => {
                            setWorkspaceMenuOpen(false);
                            onAddWorkspace();
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100/80 hover:text-zinc-950 disabled:opacity-45"
                        >
                          <FolderPlus className="h-3.5 w-3.5 text-brand-600" />
                          <span>选择新的本地项目目录…</span>
                        </button>
                      )}

                      {onOpenFiles && (
                        <button
                          type="button"
                          onClick={() => {
                            setWorkspaceMenuOpen(false);
                            onOpenFiles();
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] text-zinc-600 transition-colors hover:bg-zinc-100/80 hover:text-zinc-950"
                        >
                          <FileCode2 className="h-3.5 w-3.5 text-zinc-400" />
                          <span>查看工作区文件</span>
                        </button>
                      )}

                      {(gitBranch || gitChangeCount > 0) && (
                        <button
                          type="button"
                          onClick={() => {
                            setWorkspaceMenuOpen(false);
                            onOpenChanges();
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12px] text-zinc-600 transition-colors hover:bg-zinc-100/80 hover:text-zinc-950"
                        >
                          <span className="flex items-center gap-2">
                            <GitBranch className="h-3.5 w-3.5 text-zinc-400" />
                            <span>查看 Git 变更</span>
                          </span>
                          {gitChangeCount > 0 && (
                            <span className="rounded-full bg-brand-50 px-1.5 py-0 font-mono text-[10.5px] font-semibold text-brand-700 tabular-nums">
                              {gitChangeCount}
                            </span>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isGroupChat ? (
                <>
                  {onCycleGroupMode && (
                    <button
                      type="button"
                      onClick={() => void onCycleGroupMode().catch(() => {})}
                      title={`${GROUP_CHAT_MODE_LABELS[groupMode].label}：${GROUP_CHAT_MODE_LABELS[groupMode].description}（点击切换）`}
                      className="inline-flex items-center rounded-lg px-2 py-1 text-[12.5px] text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                    >
                      <span>{GROUP_CHAT_MODE_LABELS[groupMode].shortLabel}</span>
                    </button>
                  )}
                  {onCycleGroupMaxRounds && groupMode !== "broadcast" && (
                    <button
                      type="button"
                      onClick={() => void onCycleGroupMaxRounds().catch(() => {})}
                      title="点击切换单次自动对话上限（4 / 6 / 8 / 12 轮 / 不限）"
                      className="hidden items-center rounded-lg px-2 py-1 text-[12px] text-zinc-400 tabular-nums transition-colors hover:bg-zinc-100 hover:text-zinc-900 @[540px]:inline-flex"
                    >
                      <span>{groupMaxRounds <= 0 ? "不限轮数" : `${groupMaxRounds} 轮`}</span>
                    </button>
                  )}
                  {centered && onOpenManageGroup && (
                    <button
                      type="button"
                      onClick={onOpenManageGroup}
                      title="管理群聊成员与角色"
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                    >
                      <div className="flex items-center -space-x-1">
                        {groupMembers.slice(0, 3).map((m) => (
                          <ModelLogoAvatar
                            key={m.id}
                            agentId={m.agentId}
                            model={m.model}
                            handle={m.handle}
                            size="xs"
                            shape="circle"
                            className="ring-1 ring-white"
                          />
                        ))}
                      </div>
                      <span>{groupMembers.length}</span>
                    </button>
                  )}
                </>
              ) : (
                <ModelPicker
                  thread={thread}
                  detections={detections}
                  disabled={isRunning}
                  align="right"
                  direction={centered ? "down" : "up"}
                  onSelect={onSelectModel}
                  onOpenSettings={onOpenSettings}
                />
              )}

              <div className="hidden items-center gap-1 @[480px]:flex">
                {!isGroupChat &&
                  thread.permissionMode === "plan" &&
                  descriptor.readOnlyEnforcement === "none" && (
                    <span
                      title={descriptor.readOnlyDetail}
                      className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700"
                    >
                      无只读
                    </span>
                  )}
                <PermissionModePicker
                  modes={descriptor.supportedModes}
                  value={thread.permissionMode}
                  relayMode={!isGroupChat ? relayMode : undefined}
                  onCycleRelayMode={!isGroupChat ? onCycleRelayMode : undefined}
                  disabled={isRunning && !isGroupChat}
                  align="right"
                  direction={centered ? "down" : "up"}
                  onChange={onChangePermissionMode}
                />
              </div>

              {!centered && !isGroupChat && (
                <ContextWindowIndicator
                  thread={thread}
                  activeModel={activeModel}
                  activeParticipantKey={activeParticipantKey}
                  autoCompactWindowPercent={autoCompactWindowPercent}
                  autoCompactThresholdTokens={autoCompactThresholdTokens}
                  compacting={compacting}
                  disabled={isRunning}
                  onCompactSession={() => onCompactSession(thread.agentId, activeParticipantKey)}
                  onClearSession={() => onClearSession(thread.agentId, activeParticipantKey)}
                />
              )}

              {isRunning ? (
                <div className="ml-0.5 flex items-center gap-1.5">
                  {isGroupChat && (text.trim().length > 0 || attachments.length > 0) && (
                    <>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => void submit(true)}
                        title="立即打断当前发言 AI 并执行你的指令 (⌘Enter)"
                        className="inline-flex h-7 items-center gap-1 rounded-full bg-amber-500 px-2.5 text-[11.5px] font-medium text-white transition-colors hover:bg-amber-600 disabled:opacity-50"
                      >
                        <Zap className="h-3 w-3 fill-current" />
                        <span>立即插话</span>
                      </button>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => void submit(false)}
                        title="发送插话（当前 AI 说完后立即执行，Enter）"
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-600 text-white transition-colors hover:bg-brand-700 disabled:opacity-50"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void onAbort().catch(() => {})}
                    title={isGroupChat ? "暂停群聊讨论" : "停止当前执行与后续接力"}
                    className="animate-badge-pop flex h-7 w-7 items-center justify-center rounded-full bg-zinc-900 text-white transition-colors hover:bg-zinc-700"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void submit(false)}
                  disabled={
                    (!text.trim() && attachments.length === 0) ||
                    sending ||
                    compacting ||
                    !targetReadyToSend
                  }
                  title="发送（Enter）"
                  className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-full bg-zinc-900 text-white transition-[background-color,color,opacity] duration-150 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}, areComposerPropsEqual);
