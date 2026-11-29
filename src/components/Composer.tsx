import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Eye,
  FileText,
  Folder,
  GitBranch,
  Globe,
  Hash,
  ImagePlus,
  Repeat2,
  ShieldAlert,
  Slash,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { buildMentionCatalog, makeParticipantKey, type MentionableModel } from "../../shared/catalog";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  parseReasoningEffortToken,
  PERMISSION_MODE_LABELS,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type DispatchMode,
  type ImageAttachment,
  type PermissionMode,
  type ReasoningEffort,
  type RelayMode,
  type SlashCommand,
  type Thread,
} from "../../shared/types";
import { cn, formatCompactTokens, getAgentMonogram, getAgentTone } from "../lib/utils";
import { ContextWindowIndicator } from "./ContextWindowIndicator";
import { ModelPicker, resolveActiveModelOption } from "./ModelPicker";

export type ComposerDraftCommand =
  | {
      id: number;
      mode: "insertMention" | "replace";
      value: string;
    }
  | {
      id: number;
      mode: "attachImage";
      attachment: ImageAttachment;
    };

interface ComposerProps {
  thread: Thread;
  workspaceName: string;
  effectiveCwd: string;
  gitBranch?: string;
  gitChangeCount?: number;
  previewRunning?: boolean;
  terminalRunning?: boolean;
  relayMode: RelayMode;
  slashCommands: SlashCommand[];
  detections: Record<AgentId, AgentDetection>;
  isRunning: boolean;
  draftCommand?: ComposerDraftCommand | null;
  onSend: (
    prompt: string,
    attachments: ImageAttachment[],
    dispatchMode: DispatchMode,
  ) => Promise<void>;
  onAbort: () => Promise<void>;
  onSelectModel: (selection: {
    agentId: AgentId;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) => Promise<void>;
  onChangePermissionMode: (mode: PermissionMode) => Promise<void>;
  onChangeMemberEffort: (participantKey: string, effort: ReasoningEffort) => Promise<void>;
  onCycleRelayMode: () => void;
  onOpenChanges: () => void;
  onOpenPreview: () => void;
  onOpenTerminal: () => void;
  onClearSession: (agentId: AgentId, participantKey?: string) => Promise<void>;
  onOpenSettings: () => void;
}

const EFFORT_SUFFIX_SOURCE = "(?:[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?";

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
      `(?:^|[\\s，。！？、；：（）()\\[\\]「」“”"'])(@${escapeRegExp(token)}${EFFORT_SUFFIX_SOURCE})(?=$|[\\s，。！？、；：（）()\\[\\]「」“”"',.:;!?])`,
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
    `(^|[\\s，。！？、；：（）()\\[\\]「」“”"'])@(?:${pattern})${EFFORT_SUFFIX_SOURCE}(?=$|[\\s，。！？、；：（）()\\[\\]「」“”"',.:;!?])`,
    "gi",
  );
  return text.replace(regex, `$1@${item.handle}:${effort}`);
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

function PermissionModePicker({
  modes,
  value,
  disabled,
  onChange,
}: {
  modes: PermissionMode[];
  value: PermissionMode;
  disabled?: boolean;
  onChange: (mode: PermissionMode) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent | globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50"
      >
        <span>{PERMISSION_MODE_LABELS[value].label}</span>
        <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
      </button>

      {open && (
        <div className="animate-pop-in absolute bottom-full left-0 z-40 mb-2 w-60 rounded-xl border border-zinc-200/70 bg-white p-1 shadow-pop">
          <div className="px-2.5 pt-1.5 pb-1 text-[11.5px] font-medium text-zinc-400">权限模式</div>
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
                    void onChange(mode);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                    selected ? "bg-brand-50/70" : "hover:bg-zinc-100",
                  )}
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-zinc-900">{meta.label}</div>
                    <div className="text-[11px] text-zinc-400">{meta.description}</div>
                  </div>
                  {selected && <Check className="h-4 w-4 shrink-0 text-brand-600" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function Composer({
  thread,
  workspaceName,
  effectiveCwd,
  gitBranch,
  gitChangeCount = 0,
  previewRunning = false,
  terminalRunning = false,
  relayMode,
  slashCommands,
  detections,
  isRunning,
  draftCommand,
  onSend,
  onAbort,
  onSelectModel,
  onChangePermissionMode,
  onChangeMemberEffort,
  onCycleRelayMode,
  onOpenChanges,
  onOpenPreview,
  onOpenTerminal,
  onClearSession,
  onOpenSettings,
}: ComposerProps) {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dispatchMode, setDispatchMode] = useState<DispatchMode>("relay");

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
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionMenuRef = useRef<HTMLDivElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const pipelineBarRef = useRef<HTMLDivElement>(null);
  const lastCommandIdRef = useRef<number | null>(null);

  const api = window.orchestrator;
  const descriptor = AGENT_DESCRIPTORS[thread.agentId];
  const detection = detections[thread.agentId];
  const activeModel = useMemo(
    () => resolveActiveModelOption(thread, detections),
    [thread, detections],
  );
  const activeParticipantKey = makeParticipantKey(activeModel.agentId, activeModel.id);

  const catalog = useMemo(() => buildMentionCatalog(detections), [detections]);
  const draftMentions = useMemo(
    () => detectDraftMentions(text, catalog, thread.memberEfforts),
    [text, catalog, thread.memberEfforts],
  );

  // Apply external insertMention / replace / attachImage commands from Header, Empty State, Preview, or MessageTurn
  useEffect(() => {
    if (!draftCommand || draftCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = draftCommand.id;

    if (draftCommand.mode === "attachImage") {
      setAttachments((prev) => [...prev, draftCommand.attachment]);
      setAttachmentError(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
      return;
    }

    if (draftCommand.mode === "replace") {
      setText(draftCommand.value);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(draftCommand.value.length, draftCommand.value.length);
      });
      return;
    }

    const handle = draftCommand.value.replace(/^@/, "");
    setText((prev) => {
      const el = textareaRef.current;
      const cursor = el?.selectionStart ?? prev.length;
      const prefix = prev.slice(0, cursor);
      const suffix = prev.slice(cursor);
      const spacer = prefix.length > 0 && !/[\s，。！？、；：]$/.test(prefix) ? " " : "";
      const insertion = `${spacer}@${handle} `;
      const nextPos = prefix.length + insertion.length;
      requestAnimationFrame(() => {
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      });
      return `${prefix}${insertion}${suffix}`;
    });
    setMentionQuery(null);
  }, [draftCommand]);

  const mentionCandidates = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.trim().toLowerCase();
    return catalog.filter((item) => {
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
    loadedFilesCwdRef.current = effectiveCwd;
    void api.listWorkspaceFiles(effectiveCwd).then((files) => {
      setWorkspaceFiles(files);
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

  const slashCandidates = useMemo(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.trim().toLowerCase();
    return slashCommands.filter((cmd) => {
      if (!q) return true;
      return (
        cmd.trigger.toLowerCase().includes(q) ||
        cmd.label.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q)
      );
    });
  }, [slashQuery, slashCommands]);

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
      if (event.key === "Escape") setOpenPipelineEffortKey(null);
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
      setMentionQuery(null);
      setFileQuery(null);
      setSlashQuery(null);
      return;
    }
    const beforeCursor = value.slice(0, cursorPos);

    // 1. Slash command at very beginning of input: /cmd
    const slashMatch = /^\/([^\s]*)$/.exec(beforeCursor);
    if (slashMatch) {
      setSlashQuery(slashMatch[1]);
      setMentionQuery(null);
      setFileQuery(null);
      return;
    }
    setSlashQuery(null);

    // 2. @model mention
    const atMatch = /(?:^|[\s，。！？、；：（）()[\]])@([^\s@]*)$/.exec(beforeCursor);
    if (atMatch) {
      const start = cursorPos - atMatch[1].length - 1;
      setMentionQuery({ start, query: atMatch[1] });
      setFileQuery(null);
      return;
    }
    setMentionQuery(null);

    // 3. #file mention
    const hashMatch = /(?:^|[\s，。！？、；：（）()[\]])#([^\s#]*)$/.exec(beforeCursor);
    if (hashMatch) {
      const start = cursorPos - hashMatch[1].length - 1;
      setFileQuery({ start, query: hashMatch[1] });
      return;
    }
    setFileQuery(null);
  };

  const triggerHashButton = () => {
    const el = textareaRef.current;
    if (!el || isRunning) return;
    ensureWorkspaceFilesLoaded();
    const cursor = el.selectionStart ?? text.length;
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/[\s，。！？、；：（）()[\]]$/.test(prefix) ? " " : "";
    const nextText = `${prefix}${spacer}#${suffix}`;
    const nextCursor = prefix.length + spacer.length + 1;
    setText(nextText);
    setFileQuery({ start: nextCursor - 1, query: "" });
    setMentionQuery(null);
    setSlashQuery(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const insertFileMention = (filePath: string) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    if (fileQuery) {
      const prefix = text.slice(0, fileQuery.start);
      const suffix = text.slice(cursor);
      const nextText = `${prefix}#${filePath} ${suffix}`;
      setText(nextText);
      setFileQuery(null);
      requestAnimationFrame(() => {
        if (!el) return;
        const pos = prefix.length + filePath.length + 2;
        el.focus();
        el.setSelectionRange(pos, pos);
      });
    }
  };

  const applySlashCommand = (cmd: SlashCommand) => {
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
    }
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(expanded.length, expanded.length);
    });
  };

  const triggerAtButton = () => {
    const el = textareaRef.current;
    if (!el || isRunning) return;
    const cursor = el.selectionStart ?? text.length;
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/[\s，。！？、；：（）()[\]]$/.test(prefix) ? " " : "";
    const nextText = `${prefix}${spacer}@${suffix}`;
    const nextCursor = prefix.length + spacer.length + 1;
    setText(nextText);
    setMentionQuery({ start: nextCursor - 1, query: "" });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextCursor, nextCursor);
    });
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
      void onChangeMemberEffort(item.participantKey, explicitEffort);
    }

    if (mentionQuery) {
      const prefix = text.slice(0, mentionQuery.start);
      const suffix = text.slice(cursor);
      const nextText = `${prefix}${mentionTag} ${suffix}`;
      setText(nextText);
      setMentionQuery(null);
      setMentionFocusPane("model");
      requestAnimationFrame(() => {
        if (!el) return;
        const pos = prefix.length + mentionTag.length + 1;
        el.focus();
        el.setSelectionRange(pos, pos);
      });
      return;
    }
    const prefix = text.slice(0, cursor);
    const suffix = text.slice(cursor);
    const spacer = prefix.length > 0 && !/\s$/.test(prefix) ? " " : "";
    const insertion = `${spacer}${mentionTag} `;
    setText(`${prefix}${insertion}${suffix}`);
    requestAnimationFrame(() => {
      if (!el) return;
      const pos = prefix.length + insertion.length;
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const appendImageFiles = async (files: File[]) => {
    if (!api) return;
    setAttachmentError(null);
    const saved: ImageAttachment[] = [];
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const item = await api.saveClipboardImage(dataUrl, file.name || undefined);
        saved.push(item);
      } catch (error) {
        setAttachmentError(error instanceof Error ? error.message : "添加图片失败");
      }
    }
    if (saved.length > 0) {
      setAttachments((prev) => [...prev, ...saved]);
    }
  };

  const handlePickImages = async () => {
    if (!api || isRunning) return;
    setAttachmentError(null);
    const picked = await api.pickImages();
    if (picked.length > 0) {
      setAttachments((prev) => [...prev, ...picked]);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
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
    const files = Array.from(event.dataTransfer.files ?? []).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (files.length > 0) {
      void appendImageFiles(files);
    }
  };

  const submit = async () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || isRunning || sending) return;
    setSending(true);
    setAttachmentError(null);
    setMentionQuery(null);
    setFileQuery(null);
    setSlashQuery(null);
    const effectiveDispatchMode: DispatchMode =
      draftMentions.length >= 2 ? dispatchMode : "relay";
    try {
      await onSend(trimmed, attachments, effectiveDispatchMode);
      setText("");
      setAttachments([]);
      setDispatchMode("relay");
    } finally {
      setSending(false);
    }
  };

  const focusedMentionCandidate =
    mentionQuery && flatOrderedCandidates.length > 0
      ? flatOrderedCandidates[mentionIndex] ?? flatOrderedCandidates[0]
      : null;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;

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

    if (mentionQuery && flatOrderedCandidates.length > 0) {
      const focused = flatOrderedCandidates[mentionIndex] ?? flatOrderedCandidates[0];
      const efforts = focused?.supportedEfforts ?? [];

      if (mentionFocusPane === "effort" && focused && efforts.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setMentionEffortIndex((prev) => (prev + 1) % efforts.length);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setMentionEffortIndex((prev) => (prev - 1 + efforts.length) % efforts.length);
          return;
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setMentionFocusPane("model");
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
        setMentionIndex((prev) => (prev + 1) % flatOrderedCandidates.length);
        setMentionFocusPane("model");
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex(
          (prev) => (prev - 1 + flatOrderedCandidates.length) % flatOrderedCandidates.length,
        );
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
        if (focused) insertMention(focused);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMentionQuery(null);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const runningAssistantTurn = isRunning
    ? [...thread.turns].reverse().find((t) => t.role === "assistant" && t.status === "running")
    : undefined;

  const hasExplicitMention = draftMentions.length > 0 || /(?:^|[\s，。！？、；：（）()[\]])@\S+/.test(text);
  const showVisionWarning =
    attachments.length > 0 && !hasExplicitMention && activeModel.supportsImage === false;

  return (
    <div className="relative z-30 bg-gradient-to-t from-white via-white to-white/0 px-5 pt-3 pb-3">
      <div className="relative mx-auto max-w-[760px]">
        {!hasExplicitMention && detection.status !== "ready" && (
          <div className="animate-fade-in mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800">
            <span>
              {descriptor.name} 未就绪：{detection.detail}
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

        {(showVisionWarning || attachmentError) && (
          <div className="animate-fade-in mb-2 rounded-xl border border-amber-200/70 bg-amber-50/70 px-3.5 py-2 text-xs text-amber-800">
            {attachmentError ??
              `${activeModel.name} 当前可能不支持图片识别，建议切换或 @ 支持视觉的模型。`}
          </div>
        )}

        {/* / Slash Command Picker Popover */}
        {slashQuery !== null && slashCandidates.length > 0 && (
          <div
            ref={slashMenuRef}
            className="animate-pop-in absolute bottom-full left-0 z-40 mb-2 w-96 overflow-hidden rounded-xl border border-zinc-200/70 bg-white shadow-pop"
          >
            <div className="border-b border-zinc-100 px-3 py-2 text-[11px] font-medium text-zinc-400">
              快捷指令配方
            </div>
            <div className="max-h-64 space-y-0.5 overflow-y-auto p-1.5">
              {slashCandidates.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  onMouseEnter={() => setSlashIndex(idx)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applySlashCommand(cmd);
                  }}
                  className={cn(
                    "flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                    idx === slashIndex ? "bg-brand-50/70" : "hover:bg-zinc-100",
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[12px] font-semibold text-brand-700">
                        /{cmd.trigger}
                      </span>
                      <span className="text-xs font-medium text-zinc-700">{cmd.label}</span>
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
            <div className="flex items-center justify-between border-t border-zinc-100 bg-zinc-50 px-3 py-1.5 text-[10.5px] text-zinc-400">
              <span>↑↓ 选择 · Enter 展开模板</span>
              <span>可在设置中自定义</span>
            </div>
          </div>
        )}

        {/* # File Mention Autocomplete Popover */}
        {fileQuery && (
          <div
            ref={fileMenuRef}
            className="animate-pop-in absolute bottom-full left-0 z-40 mb-2 w-[420px] max-w-full overflow-hidden rounded-xl border border-zinc-200/70 bg-white shadow-pop"
          >
            <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-2 text-[11px] font-medium text-zinc-400">
              <span>引用项目文件</span>
              <span className="font-mono text-[10px]">{fileCandidates.length} 项匹配</span>
            </div>
            <div className="max-h-64 space-y-0.5 overflow-y-auto p-1.5">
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
                      onMouseEnter={() => setFileIndex(idx)}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        insertFileMention(filePath);
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition",
                        idx === fileIndex ? "bg-brand-50/70" : "hover:bg-zinc-100",
                      )}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      <span className="shrink-0 font-mono text-[12px] font-medium text-zinc-900">
                        {fileName}
                      </span>
                      {dirPath && (
                        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-zinc-400">
                          {dirPath}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
            <div className="flex items-center justify-between border-t border-zinc-100 bg-zinc-50 px-3 py-1.5 text-[10.5px] text-zinc-400">
              <span>↑↓ 选择 · Enter / Tab 插入文件路径</span>
              <span>Esc 取消</span>
            </div>
          </div>
        )}

        {/* @ Mention Autocomplete Popover with Cascading Thinking Effort Submenu */}
        {mentionQuery && groupedMentionCandidates.length > 0 && (
          <div
            ref={mentionMenuRef}
            className="absolute bottom-full left-0 z-40 mb-2 flex items-end"
          >
            <div className="animate-pop-in w-96 overflow-hidden rounded-xl border border-zinc-200/70 bg-white shadow-pop">
              <div className="max-h-72 overflow-y-auto p-1.5">
                {groupedMentionCandidates.map((group, groupIdx) => (
                  <div
                    key={group.agentId}
                    className={cn(groupIdx > 0 && "mt-1 border-t border-zinc-100 pt-1")}
                  >
                    <div className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-[11px] font-medium text-zinc-400">
                      <span className={cn("flex h-4 w-4 items-center justify-center rounded-[5px] font-mono text-[7.5px] font-bold", getAgentTone(group.agentId).avatar)}>
                        {getAgentMonogram(group.agentId)}
                      </span>
                      <span>{AGENT_DESCRIPTORS[group.agentId].name}</span>
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map(({ item, flatIndex }) => {
                        const eff = getEffectiveEffort(item);
                        const active = flatIndex === mentionIndex;
                        return (
                          <button
                            key={item.participantKey}
                            type="button"
                            onMouseEnter={() => {
                              setMentionIndex(flatIndex);
                              setMentionFocusPane("model");
                            }}
                            onMouseDown={(event) => {
                              event.preventDefault();
                              insertMention(item);
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                              active ? "bg-brand-50/70" : "hover:bg-zinc-100",
                              !item.ready && "opacity-50",
                            )}
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <span className="truncate font-mono text-[12.5px] font-semibold text-zinc-900">
                                @{item.handle}
                              </span>
                              {item.badge && (
                                <span className="shrink-0 rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500">
                                  {item.badge}
                                </span>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-zinc-400">
                              {item.supportsImage && (
                                <span
                                  title="支持图片识别"
                                  className="inline-flex items-center rounded bg-zinc-100 px-1 py-0.5 text-zinc-500"
                                >
                                  <Eye className="h-3 w-3" />
                                </span>
                              )}
                              {item.contextWindow && (
                                <span className="font-mono tabular-nums">
                                  {formatCompactTokens(item.contextWindow)}
                                </span>
                              )}
                              <span>
                                {!item.ready
                                  ? "未就绪"
                                  : eff
                                    ? REASONING_EFFORT_LABELS[eff].shortLabel
                                    : ""}
                              </span>
                              {item.supportedEfforts.length > 0 && (
                                <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between border-t border-zinc-100 bg-zinc-50 px-3 py-1.5 text-[10.5px] text-zinc-400">
                <span>↑↓ 选择 · → 调思考强度 · Enter 插入</span>
                <span>Esc 取消</span>
              </div>
            </div>

            {/* Level 2: Thinking Effort Submenu for Focused @Model */}
            {focusedMentionCandidate && focusedMentionCandidate.supportedEfforts.length > 0 && (
              <div className="pl-1.5">
                <div className="animate-pop-in w-52 rounded-xl border border-zinc-200/70 bg-white p-1 shadow-pop">
                  <div className="flex items-center justify-between px-2.5 pt-1.5 pb-1 text-[11px] font-medium text-zinc-400">
                    <span>思考强度</span>
                    <span className="max-w-24 truncate font-mono text-[10px]">
                      @{focusedMentionCandidate.handle}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {focusedMentionCandidate.supportedEfforts.map((effort, idx) => {
                      const meta = REASONING_EFFORT_LABELS[effort];
                      const currentEff = getEffectiveEffort(focusedMentionCandidate);
                      const isCurrent = currentEff === effort;
                      const isKeyboardFocused =
                        mentionFocusPane === "effort" && mentionEffortIndex === idx;
                      return (
                        <button
                          key={effort}
                          type="button"
                          onMouseEnter={() => {
                            setMentionFocusPane("effort");
                            setMentionEffortIndex(idx);
                          }}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            insertMention(focusedMentionCandidate, effort);
                          }}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                            isKeyboardFocused || isCurrent
                              ? "bg-brand-50/70"
                              : "hover:bg-zinc-100",
                          )}
                        >
                          <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-zinc-900">
                              {meta.label}
                            </div>
                            <div className="text-[10.5px] text-zinc-400">{meta.description}</div>
                          </div>
                          {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Main Elevated Composer Card */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            "rounded-[22px] border bg-white transition duration-200",
            dragging
              ? "border-brand-400 bg-brand-50/40 shadow-composer ring-4 ring-brand-500/10"
              : "border-zinc-200/80 shadow-composer focus-within:border-brand-300 focus-within:ring-4 focus-within:ring-brand-500/[0.08]",
          )}
        >
          {/* Live Mention Pipeline Preview with Inline Effort Switcher & Parallel/Relay Toggle */}
          {draftMentions.length > 0 && (
            <div
              ref={pipelineBarRef}
              className="flex flex-wrap items-center justify-between gap-2 rounded-t-[22px] border-b border-zinc-100 bg-zinc-50/70 px-4 py-2 text-[11px]"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-zinc-400">
                  {draftMentions.length > 1
                    ? dispatchMode === "parallel"
                      ? "并行对比"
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
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-900">
                          <span className={cn("h-1.5 w-1.5 rounded-full", getAgentTone(item.agentId).dot)} />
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
                        <div className="animate-pop-in absolute bottom-full left-0 z-50 mb-1.5 w-48 rounded-xl border border-zinc-200/70 bg-white p-1 shadow-pop">
                          <div className="px-2.5 pt-1 pb-1 text-[10.5px] font-medium text-zinc-400">
                            思考强度 · @{item.handle}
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
                                    void onChangeMemberEffort(item.participantKey, optionEffort);
                                    setOpenPipelineEffortKey(null);
                                  }}
                                  className={cn(
                                    "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition",
                                    selected ? "bg-brand-50/70" : "hover:bg-zinc-100",
                                  )}
                                >
                                  <div className="min-w-0">
                                    <div className="text-[12px] font-medium text-zinc-900">
                                      {meta.label}
                                    </div>
                                    <div className="text-[10px] text-zinc-400">
                                      {meta.description}
                                    </div>
                                  </div>
                                  {selected && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" />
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
                <div className="inline-flex shrink-0 items-center rounded-lg bg-zinc-200/60 p-0.5">
                  <button
                    type="button"
                    onClick={() => setDispatchMode("relay")}
                    title="按顺序依次接力执行（适合写代码 + 审查）"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium transition",
                      dispatchMode === "relay"
                        ? "bg-white text-zinc-900 shadow-card"
                        : "text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    <Repeat2 className="h-3 w-3" />
                    <span>接力</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDispatchMode("parallel")}
                    title="多个模型同时独立作答并排对比（适合方案选型/分析）"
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
                </div>
              )}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3.5 pt-3">
              {attachments.map((image) => (
                <div
                  key={image.id}
                  className="group relative h-14 w-14 overflow-hidden rounded-xl border border-zinc-200/80 bg-zinc-50 shadow-card"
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
            rows={1}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              updateMentionState(event.target.value, event.target.selectionStart);
            }}
            onClick={(event) =>
              updateMentionState(event.currentTarget.value, event.currentTarget.selectionStart)
            }
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            placeholder="输入任务，@ 呼唤模型，# 引用文件，/ 快捷配方（支持粘贴图片）…"
            disabled={isRunning}
            className="max-h-52 w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[14px] leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus-visible:outline-none disabled:opacity-60"
          />

          <div className="flex items-center justify-between gap-2 px-3 pt-1 pb-2.5">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                disabled={isRunning}
                onClick={() => void handlePickImages()}
                title="添加图片（也支持 Cmd+V 粘贴或拖拽）"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50"
              >
                <ImagePlus className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={isRunning}
                onClick={triggerAtButton}
                title="随时 @ 呼唤其他智能体/模型协作"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50"
              >
                <AtSign className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={isRunning}
                onClick={triggerHashButton}
                title="输入 # 快速搜索并引用项目文件"
                className="hidden h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50 @[600px]:inline-flex"
              >
                <Hash className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                disabled={isRunning}
                onClick={() => {
                  setText("/");
                  setSlashQuery("");
                  setMentionQuery(null);
                  setFileQuery(null);
                  requestAnimationFrame(() => {
                    const el = textareaRef.current;
                    if (!el) return;
                    el.focus();
                    el.setSelectionRange(1, 1);
                  });
                }}
                title="输入 / 展开快捷协作指令配方"
                className="hidden h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50 @[600px]:inline-flex"
              >
                <Slash className="h-3.5 w-3.5" />
              </button>

              <span className="h-3.5 w-px bg-zinc-200" />

              <ModelPicker
                thread={thread}
                detections={detections}
                disabled={isRunning}
                onSelect={onSelectModel}
                onOpenSettings={onOpenSettings}
              />

              <div className="hidden items-center gap-1 @[540px]:flex">
                <span className="h-3.5 w-px bg-zinc-200" />
                <PermissionModePicker
                  modes={descriptor.supportedModes}
                  value={thread.permissionMode}
                  disabled={isRunning}
                  onChange={onChangePermissionMode}
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {isRunning && runningAssistantTurn?.memberHandle && (
                <span className="hidden items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap text-brand-700 ring-1 ring-brand-100 ring-inset @[720px]:inline-flex">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-500" />
                  <span>@{runningAssistantTurn.memberHandle}</span>
                </span>
              )}

              <ContextWindowIndicator
                thread={thread}
                activeModel={activeModel}
                activeParticipantKey={activeParticipantKey}
                disabled={isRunning}
                onClearSession={() => onClearSession(thread.agentId, activeParticipantKey)}
              />

              {isRunning ? (
                <button
                  type="button"
                  onClick={() => void onAbort()}
                  title="停止当前执行与后续接力"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-900 text-white shadow-card transition hover:bg-zinc-700"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={
                    (!text.trim() && attachments.length === 0) ||
                    sending ||
                    (!hasExplicitMention && detection.status !== "ready")
                  }
                  title="发送（Enter）"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-white shadow-[0_4px_12px_-4px_rgba(52,89,230,0.7)] transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Antigravity-style Bottom Workspace Footer Strip */}
        <div className="mt-2 flex items-center justify-between gap-3 px-1.5 text-[11.5px] text-zinc-400">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenChanges}
              title="打开工作区变更与 Git Diff (⌘⇧G)"
              className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
            >
              <Folder className="h-3 w-3 shrink-0 text-zinc-400" />
              <span className="max-w-28 truncate font-medium">{workspaceName}</span>
              {gitBranch && (
                <>
                  <span className="text-zinc-300">·</span>
                  <GitBranch className="h-3 w-3 shrink-0 text-zinc-400" />
                  <span className="max-w-24 truncate font-mono text-[11px]">{gitBranch}</span>
                </>
              )}
              {gitChangeCount > 0 && (
                <span className="shrink-0 rounded-full bg-zinc-100 px-1.5 py-0 font-mono text-[10px] font-semibold whitespace-nowrap text-zinc-600 tabular-nums">
                  {gitChangeCount} 变更
                </span>
              )}
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onCycleRelayMode}
              title={
                relayMode === "auto"
                  ? "自动接力：模型末尾 @ 其他模型时自动唤醒下一棒（点击切换为「交接确认」）"
                  : relayMode === "confirm"
                    ? "交接确认：模型请求交接前先暂停等你确认或补充说明（点击切换为「手动」）"
                    : "手动模式：不自动接力（点击切换为「自动接力」）"
              }
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition hover:bg-zinc-100",
                relayMode !== "manual"
                  ? "text-zinc-600 hover:text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-700",
              )}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  relayMode === "auto"
                    ? "bg-brand-500"
                    : relayMode === "confirm"
                      ? "border border-amber-500 bg-white"
                      : "bg-zinc-300",
                )}
              />
              {relayMode === "confirm" ? (
                <ShieldAlert className="h-3 w-3" />
              ) : (
                <Repeat2 className="h-3 w-3" />
              )}
              <span>
                {relayMode === "auto"
                  ? "自动接力"
                  : relayMode === "confirm"
                    ? "交接确认"
                    : "手动"}
              </span>
            </button>

            <span className="text-zinc-200">·</span>

            <button
              type="button"
              onClick={onOpenTerminal}
              title="打开内置终端 (⌘⇧T)"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950"
            >
              {terminalRunning && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
              <Terminal className="h-3 w-3" />
              <span className="hidden @[640px]:inline">终端</span>
            </button>

            <span className="text-zinc-200">·</span>

            <button
              type="button"
              onClick={onOpenPreview}
              title="打开内置预览浏览器 (⌘⇧P)"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950"
            >
              {previewRunning && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              )}
              <Globe className="h-3 w-3" />
              <span className="hidden @[640px]:inline">{previewRunning ? "预览运行中" : "预览"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
