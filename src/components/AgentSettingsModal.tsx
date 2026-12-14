import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Check,
  ChevronRight,
  Eye,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Slash,
  Trash2,
  X,
} from "lucide-react";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  PERMISSION_MODE_LABELS,
  type AgentConfig,
  type AgentDetection,
  type AgentId,
  type AppPreferences,
  type PermissionMode,
  type SlashCommand,
} from "../../shared/types";
import { isImeComposing } from "../lib/keyboard";
import { useAnimatedPresence } from "../lib/motion";
import { cn, formatCompactTokens } from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";
import { ModelLogoAvatar, ModelLogoIcon } from "./ModelLogo";

interface AgentSettingsModalProps {
  open: boolean;
  configs: Record<AgentId, AgentConfig>;
  detections: Record<AgentId, AgentDetection>;
  preferences: AppPreferences;
  slashCommands: SlashCommand[];
  scanning: boolean;
  onClose: () => void;
  onRescan: () => Promise<void>;
  onSaveConfig: (agentId: AgentId, patch: Partial<AgentConfig>) => Promise<void>;
  onUpdatePreferences: (patch: Partial<AppPreferences>) => Promise<void>;
  onSaveSlashCommands: (commands: SlashCommand[]) => Promise<void>;
}

const ENV_VAR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_ENV_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isValidEnvVarKey(key: string): boolean {
  return ENV_VAR_KEY_RE.test(key) && !FORBIDDEN_ENV_KEYS.has(key);
}

export function serializeEnvVars(envVars: Record<string, string>): string {
  if (!envVars || typeof envVars !== "object") return "";
  return Object.entries(envVars)
    .filter(([key]) => !FORBIDDEN_ENV_KEYS.has(key))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function parseEnvVars(text: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!isValidEnvVarKey(key)) continue;
    const value = line.slice(eqIdx + 1).trim();
    result[key] = value;
  }
  return result;
}

export function validateAndParseEnvVars(
  text: string,
): { ok: true; envVars: Record<string, string> } | { ok: false; error: string; line: number } {
  const result: Record<string, string> = Object.create(null);
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNumber = idx + 1;
    const line = lines[idx].trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) {
      return {
        ok: false,
        line: lineNumber,
        error: `环境变量第 ${lineNumber} 行缺少 "="，请使用 KEY=VALUE 格式（或以 # 开头注释）。`,
      };
    }
    const key = line.slice(0, eqIdx).trim();
    if (!key) {
      return {
        ok: false,
        line: lineNumber,
        error: `环境变量第 ${lineNumber} 行缺少变量名，请使用 KEY=VALUE 格式。`,
      };
    }
    if (FORBIDDEN_ENV_KEYS.has(key)) {
      return {
        ok: false,
        line: lineNumber,
        error: `环境变量第 ${lineNumber} 行的变量名 "${key}" 为保留键名，禁止使用。`,
      };
    }
    if (!isValidEnvVarKey(key)) {
      return {
        ok: false,
        line: lineNumber,
        error: `环境变量第 ${lineNumber} 行的变量名 "${key}" 格式无效（仅允许字母、数字、下划线，且不能以数字开头）。`,
      };
    }
    const value = line.slice(eqIdx + 1).trim();
    result[key] = value;
  }
  return { ok: true, envVars: result };
}

export type SettingsSection = AgentId | "commands" | "general";

export type SettingsModalCloseSource = "escape" | "backdrop" | "button";
export type SettingsModalCloseAction = "ignore" | "close" | "confirm" | "cancel-confirm";

export function resolveSettingsModalCloseAction(options: {
  busy: boolean;
  hasDirtyDrafts: boolean;
  confirmOpen: boolean;
  source: SettingsModalCloseSource;
}): SettingsModalCloseAction {
  if (options.busy) return "ignore";
  if (!options.hasDirtyDrafts) return "close";
  if (options.confirmOpen) {
    return options.source === "escape" ? "cancel-confirm" : "ignore";
  }
  return "confirm";
}

export function shouldFlashSettingsSavedTip(
  mounted: boolean,
  isOpen: boolean,
  activeSection: SettingsSection,
  targetSection: SettingsSection,
): boolean {
  return mounted && isOpen && activeSection === targetSection;
}

interface AgentDraft {
  binaryPath: string;
  defaultMode: PermissionMode;
  model: string;
  extraArgs: string;
  envText: string;
}

function buildAgentDraft(cfg: AgentConfig): AgentDraft {
  return {
    binaryPath: cfg.binaryPath,
    defaultMode: cfg.defaultMode,
    model: cfg.model,
    extraArgs: cfg.extraArgs,
    envText: serializeEnvVars(cfg.envVars),
  };
}

const SLASH_TRIGGER_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const FORBIDDEN_TRIGGER_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function nextUniqueSlashTrigger(existing: ReadonlyArray<{ trigger: string }>): string {
  const used = new Set(
    existing.map((cmd) => cmd.trigger.trim().replace(/^\/+/, "").trim().toLowerCase()).filter(Boolean),
  );
  if (!used.has("custom")) return "custom";
  let suffix = 2;
  while (used.has(`custom-${suffix}`)) {
    suffix += 1;
  }
  return `custom-${suffix}`;
}

export function validateAndNormalizeSlashCommands(
  commands: readonly SlashCommand[],
): { ok: true; commands: SlashCommand[] } | { ok: false; error: string } {
  const seenTriggers = new Set<string>();
  const normalized: SlashCommand[] = [];
  for (const cmd of commands) {
    const trigger = cmd.trigger.trim().replace(/^\/+/, "").trim();
    if (!trigger) {
      return { ok: false, error: "请为每条快捷指令填写触发名（或删除空条目）。" };
    }
    if (/\s/.test(trigger) || !SLASH_TRIGGER_RE.test(trigger)) {
      return {
        ok: false,
        error: `指令 /${trigger} 格式无效：仅允许字母、数字、下划线或连字符（1-64 字符，不能包含空白或标点）。`,
      };
    }
    const lowerTrigger = trigger.toLowerCase();
    if (FORBIDDEN_TRIGGER_KEYS.has(lowerTrigger)) {
      return { ok: false, error: `指令触发名 /${trigger} 为保留名称，请更换其他名称。` };
    }
    if (!cmd.template.trim()) {
      return { ok: false, error: `指令 /${trigger} 的模板内容不能为空。` };
    }
    if (seenTriggers.has(lowerTrigger)) {
      return { ok: false, error: `指令触发名 /${trigger} 重复，请使用不同名称。` };
    }
    seenTriggers.add(lowerTrigger);
    normalized.push({
      ...cmd,
      trigger,
      label: cmd.label.trim() || trigger,
      description: cmd.description.trim(),
    });
  }
  return { ok: true, commands: normalized };
}

function buildAllDrafts(configs: Record<AgentId, AgentConfig>): Record<AgentId, AgentDraft> {
  const initial = {} as Record<AgentId, AgentDraft>;
  for (const id of AGENT_ORDER) {
    initial[id] = buildAgentDraft(configs[id]);
  }
  return initial;
}

export const AgentSettingsModal = memo(function AgentSettingsModal({
  open,
  configs,
  detections,
  preferences,
  slashCommands,
  scanning,
  onClose,
  onRescan,
  onSaveConfig,
  onUpdatePreferences,
  onSaveSlashCommands,
}: AgentSettingsModalProps) {
  const presence = useAnimatedPresence(open, 150);
  const [section, setSection] = useState<SettingsSection>(
    () =>
      AGENT_ORDER.find(
        (id) => configs[id]?.enabled !== false && detections[id]?.status === "ready",
      ) ?? AGENT_ORDER[0],
  );
  const [drafts, setDrafts] = useState<Record<AgentId, AgentDraft>>(() => buildAllDrafts(configs));
  const [commandsDraft, setCommandsDraft] = useState<SlashCommand[]>(() =>
    slashCommands.map((cmd) => ({ ...cmd })),
  );
  const [saving, setSaving] = useState(false);
  const [togglingAgent, setTogglingAgent] = useState<AgentId | null>(null);
  const [savedTip, setSavedTip] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasDirtyDrafts, setHasDirtyDrafts] = useState(false);
  const [confirmDiscardClose, setConfirmDiscardClose] = useState(false);
  const [showInactiveAgents, setShowInactiveAgents] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const dirtyAgentsRef = useRef<Set<AgentId>>(new Set());
  const commandsDirtyRef = useRef(false);
  const draftRevisionRef = useRef<Partial<Record<AgentId, number>>>({});
  const commandsRevisionRef = useRef(0);
  const confirmDiscardCloseRef = useRef(false);
  const savedTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef(open);
  const isOpenRef = useRef(open);
  const activeSectionRef = useRef<SettingsSection>(section);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const togglingRef = useRef(false);
  const rescanningRef = useRef(false);
  const prefSeqRef = useRef(0);
  const prefQueueRef = useRef<Promise<void>>(Promise.resolve());

  isOpenRef.current = open;
  activeSectionRef.current = section;
  confirmDiscardCloseRef.current = confirmDiscardClose;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);

  // Reset transient state & dirty tracking whenever the modal opens (even if kept mounted)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setConfirmDiscardClose(false);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      dirtyAgentsRef.current.clear();
      commandsDirtyRef.current = false;
      setHasDirtyDrafts(false);
      setConfirmDiscardClose(false);
      setDrafts(buildAllDrafts(configs));
      setCommandsDraft(slashCommands.map((cmd) => ({ ...cmd })));
      setSection(
        AGENT_ORDER.find(
          (id) => configs[id]?.enabled !== false && detections[id]?.status === "ready",
        ) ?? AGENT_ORDER[0],
      );
      setShowAllModels(false);
      setShowInactiveAgents(false);
      setSavedTip(false);
      setErrorMessage(null);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    }
  }, [open, configs, detections, slashCommands]);

  useEffect(() => {
    setShowAllModels(false);
    setSavedTip(false);
    setErrorMessage(null);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, [section]);

  // Keep non-dirty agent drafts in sync when configs change externally while modal is open
  useEffect(() => {
    setDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of AGENT_ORDER) {
        if (dirtyAgentsRef.current.has(id)) continue;
        const fresh = buildAgentDraft(configs[id]);
        const cur = prev[id];
        if (
          !cur ||
          cur.binaryPath !== fresh.binaryPath ||
          cur.defaultMode !== fresh.defaultMode ||
          cur.model !== fresh.model ||
          cur.extraArgs !== fresh.extraArgs ||
          cur.envText !== fresh.envText
        ) {
          next[id] = fresh;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [configs]);

  // Keep slashCommands draft in sync when not locally edited (including post-save normalization)
  useEffect(() => {
    if (!commandsDirtyRef.current) {
      setCommandsDraft(slashCommands.map((cmd) => ({ ...cmd })));
    }
  }, [slashCommands]);

  const handleRequestClose = useCallback(
    (source: SettingsModalCloseSource) => {
      const action = resolveSettingsModalCloseAction({
        busy: saving || togglingAgent !== null || savingRef.current || togglingRef.current,
        hasDirtyDrafts: dirtyAgentsRef.current.size > 0 || commandsDirtyRef.current,
        confirmOpen: confirmDiscardCloseRef.current,
        source,
      });
      if (action === "close") {
        setConfirmDiscardClose(false);
        onClose();
      } else if (action === "confirm") {
        setConfirmDiscardClose(true);
      } else if (action === "cancel-confirm") {
        setConfirmDiscardClose(false);
      }
    },
    [onClose, saving, togglingAgent],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) {
        event.stopPropagation();
        handleRequestClose("escape");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleRequestClose]);

  if (!presence.mounted) return null;

  const isAgentSection = section !== "commands" && section !== "general";
  const selectedAgent: AgentId = isAgentSection ? section : AGENT_ORDER[0];
  const descriptor = AGENT_DESCRIPTORS[selectedAgent];
  const detection = detections[selectedAgent];
  const selectedEnabled = configs[selectedAgent].enabled !== false;
  const draft = drafts[selectedAgent];
  const detectedModels = detection.models ?? [];

  const activeAgentIds = AGENT_ORDER.filter(
    (id) => configs[id].enabled !== false && detections[id].status === "ready",
  );
  const inactiveAgentIds = AGENT_ORDER.filter((id) => !activeAgentIds.includes(id));
  const inactiveExpanded =
    showInactiveAgents ||
    activeAgentIds.length === 0 ||
    (isAgentSection && inactiveAgentIds.includes(selectedAgent));
  const visibleModels =
    showAllModels || detectedModels.length <= 8 ? detectedModels : detectedModels.slice(0, 8);

  const flashSavedTip = (targetSection: SettingsSection) => {
    if (
      !shouldFlashSettingsSavedTip(
        mountedRef.current,
        isOpenRef.current,
        activeSectionRef.current,
        targetSection,
      )
    ) {
      return;
    }
    setSavedTip(true);
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => {
      savedTimerRef.current = null;
      if (!mountedRef.current) return;
      setSavedTip(false);
    }, 1800);
  };

  const handleRescan = async () => {
    if (scanning || rescanningRef.current) return;
    rescanningRef.current = true;
    setErrorMessage(null);
    try {
      await onRescan();
    } catch (error) {
      if (mountedRef.current) {
        setErrorMessage(error instanceof Error ? error.message : "重新检测智能体失败。");
      }
    } finally {
      rescanningRef.current = false;
    }
  };

  const handleToggleAgentEnabled = async (agentId: AgentId) => {
    if (togglingRef.current || savingRef.current) return;
    togglingRef.current = true;
    const targetSection = activeSectionRef.current;
    setErrorMessage(null);
    setConfirmDiscardClose(false);
    setTogglingAgent(agentId);
    try {
      await onSaveConfig(agentId, { enabled: configs[agentId].enabled === false });
    } catch (error) {
      if (mountedRef.current && activeSectionRef.current === targetSection) {
        setErrorMessage(error instanceof Error ? error.message : "切换智能体状态失败。");
      }
    } finally {
      togglingRef.current = false;
      if (mountedRef.current) {
        setTogglingAgent(null);
      }
    }
  };

  const handleSafeUpdatePreferences = (patch: Partial<AppPreferences>): Promise<void> => {
    const seq = ++prefSeqRef.current;
    const targetSection = activeSectionRef.current;
    setErrorMessage(null);
    const run = prefQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          await onUpdatePreferences(patch);
        } catch (error) {
          if (
            mountedRef.current &&
            prefSeqRef.current === seq &&
            activeSectionRef.current === targetSection
          ) {
            setErrorMessage(error instanceof Error ? error.message : "保存偏好设置失败。");
          }
        }
      });
    prefQueueRef.current = run;
    return run;
  };

  const syncDirtyDraftsState = () => {
    const dirty = dirtyAgentsRef.current.size > 0 || commandsDirtyRef.current;
    setHasDirtyDrafts(dirty);
    if (!dirty) {
      setConfirmDiscardClose(false);
    }
  };

  const markCommandsDirty = () => {
    commandsDirtyRef.current = true;
    commandsRevisionRef.current += 1;
    setHasDirtyDrafts(true);
    setConfirmDiscardClose(false);
  };

  const handleConfirmDiscardClose = () => {
    if (saving || togglingAgent !== null || savingRef.current || togglingRef.current) return;
    dirtyAgentsRef.current.clear();
    commandsDirtyRef.current = false;
    setHasDirtyDrafts(false);
    setConfirmDiscardClose(false);
    onClose();
  };

  const updateDraft = (patch: Partial<AgentDraft>) => {
    dirtyAgentsRef.current.add(selectedAgent);
    draftRevisionRef.current[selectedAgent] = (draftRevisionRef.current[selectedAgent] ?? 0) + 1;
    setHasDirtyDrafts(true);
    setConfirmDiscardClose(false);
    setErrorMessage(null);
    setDrafts((prev) => ({
      ...prev,
      [selectedAgent]: { ...prev[selectedAgent], ...patch },
    }));
  };

  const handleSaveAgent = async () => {
    if (savingRef.current || togglingRef.current) return;
    const targetAgent = selectedAgent;
    const targetSection: SettingsSection = targetAgent;
    setErrorMessage(null);
    setConfirmDiscardClose(false);
    const envValidation = validateAndParseEnvVars(draft.envText);
    if (!envValidation.ok) {
      setErrorMessage(envValidation.error);
      return;
    }
    savingRef.current = true;
    const saveRev = draftRevisionRef.current[targetAgent] ?? 0;
    setSaving(true);
    const parsedEnv = envValidation.envVars;
    const normalizedPatch: Partial<AgentConfig> = {
      binaryPath: draft.binaryPath.trim(),
      defaultMode: draft.defaultMode,
      model: draft.model.trim(),
      extraArgs: draft.extraArgs.trim(),
      envVars: parsedEnv,
    };
    try {
      await onSaveConfig(targetAgent, normalizedPatch);
      if (!mountedRef.current) return;
      if ((draftRevisionRef.current[targetAgent] ?? 0) === saveRev) {
        dirtyAgentsRef.current.delete(targetAgent);
        syncDirtyDraftsState();
        setDrafts((prev) => ({
          ...prev,
          [targetAgent]: {
            binaryPath: normalizedPatch.binaryPath ?? "",
            defaultMode: normalizedPatch.defaultMode ?? draft.defaultMode,
            model: normalizedPatch.model ?? "",
            extraArgs: normalizedPatch.extraArgs ?? "",
            envText: serializeEnvVars(parsedEnv),
          },
        }));
      }
      flashSavedTip(targetSection);
    } catch (error) {
      if (mountedRef.current && activeSectionRef.current === targetSection) {
        setErrorMessage(error instanceof Error ? error.message : "保存配置失败，请重试。");
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleSaveCommands = async () => {
    if (savingRef.current || togglingRef.current) return;
    const targetSection: SettingsSection = "commands";
    setErrorMessage(null);
    setConfirmDiscardClose(false);
    const validation = validateAndNormalizeSlashCommands(commandsDraft);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }
    const normalized = validation.commands;

    savingRef.current = true;
    const saveRev = commandsRevisionRef.current;
    setSaving(true);
    try {
      await onSaveSlashCommands(normalized);
      if (!mountedRef.current) return;
      if (commandsRevisionRef.current === saveRev) {
        commandsDirtyRef.current = false;
        syncDirtyDraftsState();
        setCommandsDraft(normalized);
      }
      flashSavedTip(targetSection);
    } catch (error) {
      if (mountedRef.current && activeSectionRef.current === targetSection) {
        setErrorMessage(error instanceof Error ? error.message : "保存快捷指令失败，请重试。");
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  return (
    <div
      onClick={() => handleRequestClose("backdrop")}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/25 p-6 backdrop-blur-[3px]",
        presence.stage === "enter"
          ? "animate-backdrop-in"
          : "pointer-events-none animate-backdrop-out",
      )}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "gpu-layer flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-modal",
          presence.stage === "enter" ? "animate-modal-in" : "animate-modal-out",
        )}
      >
        <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-4">
          <div>
            <h2 className="text-[17px] font-semibold tracking-[-0.018em] text-zinc-900">
              工作台设置
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              管理本机智能体 CLI、快捷协作指令（`/`）与系统通知偏好。
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleRescan()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
              <span>重新检测</span>
            </button>
            <button
              type="button"
              disabled={saving || togglingAgent !== null}
              onClick={() => handleRequestClose("button")}
              title="关闭 (Esc)"
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {confirmDiscardClose && hasDirtyDrafts && (
          <div
            role="alert"
            className="animate-fade-in flex items-center justify-between gap-3 border-b border-amber-200/80 bg-amber-50/90 px-5 py-2.5 text-xs text-amber-900"
          >
            <span>当前有未保存的配置草稿，关闭弹窗将丢失这些更改。</span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscardClose(false)}
                className="rounded-lg border border-amber-300/80 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 transition hover:bg-amber-100/60"
              >
                继续编辑
              </button>
              <button
                type="button"
                disabled={saving || togglingAgent !== null}
                onClick={handleConfirmDiscardClose}
                className="rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-medium text-white shadow-card transition hover:bg-amber-700 disabled:opacity-50"
              >
                放弃更改
              </button>
            </div>
          </div>
        )}

        <div className="grid min-h-0 flex-1 grid-cols-12">
          <div className="col-span-4 space-y-1 overflow-y-auto border-r border-zinc-100 bg-zinc-50/70 p-3">
            {(() => {
              const renderAgentItem = (id: AgentId) => {
                const desc = AGENT_DESCRIPTORS[id];
                const det = detections[id];
                const active = section === id;
                const isEnabled = configs[id].enabled !== false && det.status !== "disabled";
                const ready = isEnabled && det.status === "ready";
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSection(id)}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-left transition",
                      active
                        ? "border-zinc-200/70 bg-white text-zinc-900 shadow-card"
                        : "border-transparent text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900",
                      !isEnabled && "opacity-60",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ModelLogoAvatar agentId={id} size="sm" muted={!ready} />
                        <span className="text-[12.5px] font-medium text-zinc-900">{desc.name}</span>
                      </div>
                      {!isEnabled ? (
                        <span className="rounded bg-zinc-200/80 px-1.5 py-0 text-[10px] font-normal text-zinc-500">
                          已停用
                        </span>
                      ) : (
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            ready ? "bg-emerald-500" : "bg-zinc-300",
                          )}
                        />
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 pl-7 text-[11px] text-zinc-400 tabular-nums">
                      <span className="truncate">
                        {!isEnabled ? "已取消使用" : det.version ?? "未检测到"}
                      </span>
                      {ready && det.models && (
                        <span className="shrink-0">{det.models.length} 模型</span>
                      )}
                    </div>
                  </button>
                );
              };

              return (
                <>
                  {activeAgentIds.length > 0 && (
                    <>
                      <div className="flex items-center justify-between px-2 pt-1 pb-0.5 text-[11px] font-medium text-zinc-400">
                        <span>已启用智能体</span>
                        <span className="tabular-nums">{activeAgentIds.length}</span>
                      </div>
                      {activeAgentIds.map(renderAgentItem)}
                    </>
                  )}

                  {inactiveAgentIds.length > 0 && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => setShowInactiveAgents((prev) => !prev)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-800"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <ChevronRight
                            className={cn(
                              "h-3.5 w-3.5 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                              inactiveExpanded && "rotate-90",
                            )}
                          />
                          <span>已停用 / 未就绪</span>
                        </span>
                        <span className="rounded-full bg-zinc-200/70 px-1.5 py-0 text-[10.5px] text-zinc-500 tabular-nums">
                          {inactiveAgentIds.length}
                        </span>
                      </button>
                      <CollapsibleSection open={inactiveExpanded}>
                        <div className="mt-1 space-y-1">{inactiveAgentIds.map(renderAgentItem)}</div>
                      </CollapsibleSection>
                    </div>
                  )}
                </>
              );
            })()}

            <div className="mx-2 my-2 border-t border-zinc-200/70" />
            <div className="px-2 pb-0.5 text-[10.5px] font-medium text-zinc-400">工作台偏好</div>

            <button
              type="button"
              onClick={() => setSection("commands")}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition",
                section === "commands"
                  ? "border-zinc-200/70 bg-white font-semibold text-zinc-900 shadow-card"
                  : "border-transparent font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900",
              )}
            >
              <span className="inline-flex items-center gap-2">
                <Slash className="h-3.5 w-3.5 text-zinc-500" />
                <span>快捷指令配方</span>
              </span>
              <span className="text-[11px] text-zinc-400 tabular-nums">{commandsDraft.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setSection("general")}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition",
                section === "general"
                  ? "border-zinc-200/70 bg-white font-semibold text-zinc-900 shadow-card"
                  : "border-transparent font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900",
              )}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-zinc-500" />
              <span>防护与常规</span>
            </button>
          </div>

          <div className="col-span-8 overflow-y-auto bg-white p-5">
            {errorMessage && (
              <div className="animate-fade-in mb-4 flex items-center justify-between gap-2 rounded-xl border border-rose-200/80 bg-rose-50/70 px-3.5 py-2 text-xs text-rose-700">
                <span>{errorMessage}</span>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="shrink-0 rounded p-0.5 text-rose-400 transition-colors hover:text-rose-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <div key={section} className="animate-tab-in space-y-4">
            {isAgentSection ? (
              <>
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ModelLogoAvatar
                        agentId={selectedAgent}
                        size="md"
                        muted={!(selectedEnabled && detection.status === "ready")}
                      />
                      <span className="text-[14px] font-medium text-zinc-900">{descriptor.name}</span>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                          !selectedEnabled
                            ? "bg-zinc-200/70 text-zinc-500"
                            : detection.status === "ready"
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-zinc-100 text-zinc-500",
                        )}
                      >
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            selectedEnabled && detection.status === "ready"
                              ? "bg-emerald-500"
                              : "bg-zinc-300",
                          )}
                        />
                        {!selectedEnabled
                          ? "已停用"
                          : detection.status === "ready"
                            ? "已就绪"
                            : "未就绪"}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-medium text-zinc-500">
                        {togglingAgent === selectedAgent
                          ? "切换中…"
                          : selectedEnabled
                            ? "启用中"
                            : "已停用"}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={selectedEnabled}
                        disabled={saving || togglingAgent !== null}
                        onClick={() => void handleToggleAgentEnabled(selectedAgent)}
                        title={
                          selectedEnabled
                            ? `停用 ${descriptor.name}（隐藏并跳过检测）`
                            : `重新启用 ${descriptor.name}`
                        }
                        className={cn(
                          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50",
                          selectedEnabled ? "bg-brand-600" : "bg-zinc-300",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-card transition",
                            selectedEnabled ? "translate-x-[18px]" : "translate-x-[3px]",
                          )}
                        />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 space-y-1 text-[12px] leading-relaxed text-zinc-500">
                    <div>{detection.detail}</div>
                    {detection.binaryPath && (
                      <div className="break-all">路径：{detection.binaryPath}</div>
                    )}
                    {detection.version && <div>版本：{detection.version}</div>}
                  </div>

                  {detectedModels.length > 0 && (
                    <div className="mt-3 border-t border-zinc-200/70 pt-2.5">
                      <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-zinc-400">
                        <span className="tabular-nums">已发现模型 ({detectedModels.length})</span>
                        {detectedModels.length > 8 && (
                          <button
                            type="button"
                            onClick={() => setShowAllModels((prev) => !prev)}
                            className="font-medium text-brand-600 transition hover:text-brand-700"
                          >
                            {showAllModels ? "收起" : `展开全部 (${detectedModels.length})`}
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {visibleModels.map((model) => (
                          <span
                            key={model.id || model.name}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1 text-[12px] text-zinc-800 shadow-card ring-1 ring-zinc-200/70 ring-inset"
                          >
                            <ModelLogoIcon
                              agentId={selectedAgent}
                              model={model.id}
                              handle={model.name}
                              badge={model.badge}
                              className="h-3.5 w-3.5"
                            />
                            <span className="font-medium">{model.name}</span>
                            {model.contextWindow && (
                              <span className="text-[11px] text-zinc-400 tabular-nums">
                                {formatCompactTokens(model.contextWindow)}
                              </span>
                            )}
                            {model.supportsImage && <Eye className="h-3 w-3 text-zinc-400" />}
                          </span>
                        ))}
                        {!showAllModels && detectedModels.length > 8 && (
                          <button
                            type="button"
                            onClick={() => setShowAllModels(true)}
                            className="inline-flex items-center rounded-lg border border-dashed border-zinc-300 bg-white/70 px-2.5 py-1 text-[11.5px] text-zinc-500 tabular-nums transition hover:border-zinc-400 hover:text-zinc-800"
                          >
                            +{detectedModels.length - 8} 更多
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3.5">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-700">
                      默认权限模式
                    </label>
                    <div className="grid grid-cols-4 gap-0.5 rounded-lg bg-zinc-100 p-0.5">
                      {descriptor.supportedModes.map((mode) => {
                        const selected = draft.defaultMode === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => updateDraft({ defaultMode: mode })}
                            className={cn(
                              "rounded-md px-2 py-1.5 text-xs font-medium transition",
                              selected
                                ? "bg-white text-zinc-900 shadow-card"
                                : "text-zinc-500 hover:text-zinc-900",
                            )}
                          >
                            {PERMISSION_MODE_LABELS[mode].label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-700">
                      自定义路径（留空自动检测）
                    </label>
                    <input
                      type="text"
                      value={draft.binaryPath}
                      onChange={(event) => updateDraft({ binaryPath: event.target.value })}
                      placeholder={descriptor.defaultBinaryHint}
                      className="field w-full px-3 py-2 text-[13px] text-zinc-900 placeholder:text-zinc-400"
                    />
                  </div>

                  {descriptor.supportsModelOverride && (
                    <div>
                      <label className="mb-1 block text-xs font-medium text-zinc-700">默认模型</label>
                      <input
                        type="text"
                        value={draft.model}
                        onChange={(event) => updateDraft({ model: event.target.value })}
                        placeholder="留空使用默认"
                        className="field w-full px-3 py-2 text-[13px] text-zinc-900 placeholder:text-zinc-400"
                      />
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-700">附加参数</label>
                    <input
                      type="text"
                      value={draft.extraArgs}
                      onChange={(event) => updateDraft({ extraArgs: event.target.value })}
                      placeholder="例如 --verbose"
                      className="field w-full px-3 py-2 text-[13px] text-zinc-900 placeholder:text-zinc-400"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-700">
                      环境变量（每行一个 KEY=VALUE）
                    </label>
                    <textarea
                      rows={3}
                      value={draft.envText}
                      onChange={(event) => updateDraft({ envText: event.target.value })}
                      placeholder="KEY=VALUE"
                      className="field w-full px-3 py-2 text-[13px] text-zinc-900 placeholder:text-zinc-400"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  {savedTip && (
                    <span className="inline-flex animate-fade-in items-center gap-1 text-xs font-medium text-emerald-700">
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      已保存
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={saving || togglingAgent !== null}
                    onClick={() => void handleSaveAgent()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? "保存中…" : "保存配置"}</span>
                  </button>
                </div>
              </>
            ) : section === "commands" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-900">自定义快捷指令（`/`）</h3>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      在输入框开头输入 <code className="rounded bg-zinc-100 px-1 text-zinc-700">/指令名</code>{" "}
                      快速展开模板；支持{" "}
                      <code className="rounded bg-zinc-100 px-1 text-zinc-700">{"{{first}}"}</code> /{" "}
                      <code className="rounded bg-zinc-100 px-1 text-zinc-700">{"{{second}}"}</code>{" "}
                      自动替换为本机就绪模型。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      markCommandsDirty();
                      setErrorMessage(null);
                      setCommandsDraft((prev) => [
                        ...prev,
                        {
                          id: `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                          trigger: nextUniqueSlashTrigger(prev),
                          label: "自定义配方",
                          description: "",
                          template: "{{first}} 请帮我：",
                        },
                      ]);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新增</span>
                  </button>
                </div>

                <div className="space-y-3">
                  {commandsDraft.map((cmd, idx) => (
                    <div
                      key={cmd.id}
                      className="space-y-2 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-3"
                    >
                      <div className="flex items-center gap-2">
                        <div className="field flex items-center px-2.5 py-1">
                          <span className="text-xs text-zinc-400">/</span>
                          <input
                            type="text"
                            value={cmd.trigger}
                            onChange={(event) => {
                              markCommandsDirty();
                              setErrorMessage(null);
                              setCommandsDraft((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, trigger: event.target.value } : item,
                                ),
                              );
                            }}
                            className="w-24 bg-transparent text-xs font-medium text-zinc-900 focus:outline-none"
                          />
                        </div>
                        <input
                          type="text"
                          value={cmd.label}
                          onChange={(event) => {
                            markCommandsDirty();
                            setCommandsDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, label: event.target.value } : item,
                              ),
                            );
                          }}
                          placeholder="名称"
                          className="field min-w-0 flex-1 px-2.5 py-1 text-xs text-zinc-900"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            markCommandsDirty();
                            setErrorMessage(null);
                            setCommandsDraft((prev) => prev.filter((_, i) => i !== idx));
                          }}
                          title="删除指令"
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={cmd.description}
                        onChange={(event) => {
                          markCommandsDirty();
                          setCommandsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, description: event.target.value } : item,
                            ),
                          );
                        }}
                        placeholder="一句话说明（选填）"
                        className="field w-full px-2.5 py-1 text-[11.5px] text-zinc-600"
                      />
                      <textarea
                        rows={3}
                        value={cmd.template}
                        onChange={(event) => {
                          markCommandsDirty();
                          setErrorMessage(null);
                          setCommandsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, template: event.target.value } : item,
                            ),
                          );
                        }}
                        className="field w-full px-2.5 py-1.5 text-[12.5px] leading-relaxed text-zinc-800"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-end gap-3 pt-1">
                  {savedTip && (
                    <span className="inline-flex animate-fade-in items-center gap-1 text-xs font-medium text-emerald-700">
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      已保存
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={saving || togglingAgent !== null}
                    onClick={() => void handleSaveCommands()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? "保存中…" : "保存指令"}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-900">估算用量防护与常规偏好</h3>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    内置死循环熔断、长任务预警与上下文自动压缩机制；所有 Token 折算数值均为本地估算用量，不代表官方订阅剩余额度或实际账单。
                  </p>
                </div>

                {/* Cost Guard & Context Compaction Card */}
                <div className="space-y-3.5 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                        <ShieldCheck className="h-3.5 w-3.5 text-brand-600" />
                        <span>估算用量预警与熔断（Cost Guard）</span>
                      </div>
                      <div className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                        平时 100% 保留完整原生会话与官方 KV 缓存；高水位自动提炼结构化摘要切换新窗口，并在检测到死循环或超长任务时暂停保护。
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={preferences.costGuardEnabled}
                      onClick={() =>
                        void handleSafeUpdatePreferences({
                          costGuardEnabled: !preferences.costGuardEnabled,
                        })
                      }
                      className={cn(
                        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition",
                        preferences.costGuardEnabled ? "bg-brand-600" : "bg-zinc-300",
                      )}
                    >
                      <span
                        className={cn(
                          "inline-block h-4 w-4 transform rounded-full bg-white shadow-card transition",
                          preferences.costGuardEnabled ? "translate-x-6" : "translate-x-1",
                        )}
                      />
                    </button>
                  </div>

                  <CollapsibleSection open={preferences.costGuardEnabled}>
                    <div className="space-y-3 border-t border-zinc-200/70 pt-3">
                      <div className="rounded-lg border border-zinc-200/70 bg-white px-3 py-2 text-[11px] leading-relaxed text-zinc-500">
                        <span className="font-medium text-zinc-700">估算说明（非官方订阅剩余额度）：</span>
                        本地按固定权重折算估算用量（未缓存输入 1x、缓存读 0.1x、缓存写 1.25x、输出 3x），适合做长任务预警与死循环停机；部分 CLI（如 Codex / ZCode / Devin）仅在一轮结束后才上报完整用量，因此不能保证将官方订阅窗口（如 5 小时额度）精确卡在指定值。
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11.5px]">
                          <span className="font-medium text-zinc-700">智能自动压缩水位（按模型真实窗口比例）</span>
                          <span className="text-[10.5px] text-zinc-400">如 272K 模型的 85% ≈ 231K · 1M 模型 ≈ 850K</span>
                        </div>
                        <div className="grid grid-cols-4 gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
                          {[
                            { label: "75% 窗口", value: 75 },
                            { label: "85% · 推荐", value: 85 },
                            { label: "92% 窗口", value: 92 },
                            { label: "关闭", value: 0 },
                          ].map((opt) => {
                            const activePercent =
                              preferences.autoCompactThresholdTokens > 0
                                ? -1
                                : (preferences.autoCompactWindowPercent ?? 85);
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() =>
                                  void handleSafeUpdatePreferences({
                                    autoCompactWindowPercent: opt.value,
                                    autoCompactThresholdTokens: 0,
                                  })
                                }
                                className={cn(
                                  "rounded-md px-2 py-1 text-[11px] font-medium transition",
                                  activePercent === opt.value
                                    ? "bg-white text-zinc-900 shadow-card"
                                    : "text-zinc-500 hover:text-zinc-900",
                                )}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11.5px]">
                          <span className="font-medium text-zinc-700">单轮估算用量上限（加权 Token）</span>
                          <span className="text-[10.5px] text-zinc-400">缓存读 0.1x · 仅作预警参考，非订阅额度</span>
                        </div>
                        <div className="grid grid-cols-4 gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
                          {[
                            { label: "1.5M 估算", value: 1_500_000 },
                            { label: "3M 估算 · 推荐", value: 3_000_000 },
                            { label: "6M 估算", value: 6_000_000 },
                            { label: "不限制", value: 0 },
                          ].map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() =>
                                void handleSafeUpdatePreferences({
                                  maxCumulativeTokensPerTurn: opt.value,
                                })
                              }
                              className={cn(
                                "rounded-md px-2 py-1 text-[11px] font-medium transition",
                                preferences.maxCumulativeTokensPerTurn === opt.value
                                  ? "bg-white text-zinc-900 shadow-card"
                                  : "text-zinc-500 hover:text-zinc-900",
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11.5px]">
                          <span className="font-medium text-zinc-700">单轮极端步数安全网</span>
                          <span className="text-[10.5px] text-zinc-400">仅拦截超长失控循环，不影响正常开发验证</span>
                        </div>
                        <div className="grid grid-cols-4 gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
                          {[
                            { label: "50 步", value: 50 },
                            { label: "100 步 · 推荐", value: 100 },
                            { label: "200 步", value: 200 },
                            { label: "不限制", value: 0 },
                          ].map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() =>
                                void handleSafeUpdatePreferences({ maxStepsPerTurn: opt.value })
                              }
                              className={cn(
                                "rounded-md px-2 py-1 text-[11px] font-medium transition",
                                preferences.maxStepsPerTurn === opt.value
                                  ? "bg-white text-zinc-900 shadow-card"
                                  : "text-zinc-500 hover:text-zinc-900",
                              )}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <div className="mb-1 text-[11.5px] font-medium text-zinc-700">
                            长时空闲自动归档（可选）
                          </div>
                          <div className="grid grid-cols-4 gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
                            {[
                              { label: "关·推荐", value: 0 },
                              { label: "30分", value: 30 },
                              { label: "60分", value: 60 },
                              { label: "120分", value: 120 },
                            ].map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() =>
                                  void handleSafeUpdatePreferences({ staleCacheMinutes: opt.value })
                                }
                                className={cn(
                                  "rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                                  preferences.staleCacheMinutes === opt.value
                                    ? "bg-white text-zinc-900 shadow-card"
                                    : "text-zinc-500 hover:text-zinc-900",
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <div className="mb-1 text-[11.5px] font-medium text-zinc-700">
                            单轮最长耗时兜底
                          </div>
                          <div className="grid grid-cols-4 gap-0.5 rounded-lg bg-zinc-200/60 p-0.5">
                            {[
                              { label: "10分", value: 10 },
                              { label: "20分", value: 20 },
                              { label: "40分", value: 40 },
                              { label: "无限", value: 0 },
                            ].map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() =>
                                  void handleSafeUpdatePreferences({
                                    maxTurnDurationMinutes: opt.value,
                                  })
                                }
                                className={cn(
                                  "rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                                  preferences.maxTurnDurationMinutes === opt.value
                                    ? "bg-white text-zinc-900 shadow-card"
                                    : "text-zinc-500 hover:text-zinc-900",
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </CollapsibleSection>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4">
                  <div>
                    <div className="text-xs font-semibold text-zinc-900">
                      多模型协作默认折叠中间过程（只展示最终汇报）
                    </div>
                    <div className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                      指定统筹/汇报模型或多模型接力时，默认收起中间分工与子模型汇报，直接呈现指定模型的最终输出；随时可点击「查看中间汇报」展开全部过程。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.collapseIntermediateTurns !== false}
                    onClick={() =>
                      void handleSafeUpdatePreferences({
                        collapseIntermediateTurns: preferences.collapseIntermediateTurns === false,
                      })
                    }
                    className={cn(
                      "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition",
                      preferences.collapseIntermediateTurns !== false
                        ? "bg-brand-600"
                        : "bg-zinc-300",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-block h-4 w-4 transform rounded-full bg-white shadow-card transition",
                        preferences.collapseIntermediateTurns !== false
                          ? "translate-x-6"
                          : "translate-x-1",
                      )}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-zinc-200/80 bg-zinc-50/60 p-4">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                      <Bell className="h-3.5 w-3.5 text-zinc-500" />
                      <span>macOS 系统完成通知</span>
                    </div>
                    <div className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                      窗口处于后台时，多模型接力完成、出错或等待交接确认时自动弹出系统通知，点击通知直达对应会话。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.desktopNotifications}
                    onClick={() =>
                      void handleSafeUpdatePreferences({
                        desktopNotifications: !preferences.desktopNotifications,
                      })
                    }
                    className={cn(
                      "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition",
                      preferences.desktopNotifications ? "bg-brand-600" : "bg-zinc-300",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-block h-4 w-4 transform rounded-full bg-white shadow-card transition",
                        preferences.desktopNotifications ? "translate-x-6" : "translate-x-1",
                      )}
                    />
                  </button>
                </div>

                <div className="space-y-1.5 rounded-xl border border-zinc-200/80 bg-white p-4 text-xs text-zinc-500">
                  <div className="font-semibold text-zinc-900">常用快捷键</div>
                  <div className="grid grid-cols-2 gap-y-1.5 pt-1 text-[12px] text-zinc-600">
                    <span>⌘B · 折叠/展开侧边栏</span>
                    <span>⌘\ · 展开/收起右侧工作台</span>
                    <span>⌘⇧E · 内置文件预览</span>
                    <span>⌘⇧F · 全仓库代码搜索</span>
                    <span>⌘⇧M · 可视化图谱与思维导图</span>
                    <span>⌘⇧P · 预览浏览器</span>
                    <span>⌘⇧G · 代码变更 / Diff</span>
                    <span>⌘⇧T · 内置终端</span>
                    <span>⌘N · 新建会话</span>
                    <span>⌘⇧X · 打开插件库</span>
                    <span>⌘, · 打开设置</span>
                  </div>
                </div>
              </div>
            )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
