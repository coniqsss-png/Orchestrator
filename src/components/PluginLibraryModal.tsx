import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FolderInput,
  FolderOpen,
  Globe,
  Layers,
  Pencil,
  Play,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  createPluginManifestTemplate,
  isSafePluginUrl,
  type CreateLocalPluginInput,
  type DeclaredExternalAdapterRecord,
  type InstalledPluginRecord,
  type PluginLibrarySnapshot,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginMarketplaceFile,
  type PluginScope,
  type PluginSettingField,
  type PluginSettingsMap,
  type PluginSkillActivation,
  type ProbeExternalAdapterResult,
} from "../../shared/types";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../lib/asyncGuards";
import { isImeComposing } from "../lib/keyboard";
import { useAnimatedPresence } from "../lib/motion";
import {
  MARKETPLACE_PAGE_SIZE,
  PLUGIN_ADAPTER_PROTOCOL_LABELS,
  PLUGIN_ADAPTER_READONLY_LABELS,
  PLUGIN_CATEGORY_LABELS,
  PLUGIN_CATEGORY_ORDER,
  PLUGIN_EXTENSION_LABELS,
  PLUGIN_SCOPE_LABELS,
  PLUGIN_STARTER_BUNDLES,
  applyEditableSkillDraft,
  buildCustomSkillPluginPayload,
  buildInstalledScopesByPluginId,
  buildMarketplaceView,
  buildPluginSettingsPayload,
  createInitialCustomSkillDraft,
  createPluginSettingsDraft,
  extractEditableSkillDraft,
  extractInstalledPluginCapabilities,
  extractMarketplacePreview,
  filterInstalledPlugins,
  filterMarketplaceEntries,
  formatAdapterProbeResult,
  formatPluginRuleBudget,
  getAvailableMarketplaceCategories,
  getPluginMissingRequiredKeys,
  isCustomSkillDraftDirty,
  isEditableSkillDraftDirty,
  isPluginSettingsDirty,
  parseImportablePluginJson,
  parseSkillKeywordsInput,
  resolvePluginModalCloseAction,
  resolveStarterBundles,
  slugifyCustomSkillId,
  validatePluginSettingsDraft,
  type CustomSkillWizardDraft,
  type EditableSkillDraft,
  type ImportablePluginEntry,
  type InstalledScopeFilter,
  type MarketplaceCategoryFilter,
  type MarketplaceExtensionFilter,
  type MarketplaceInstallStatusFilter,
  type MarketplaceSection,
  type PluginSettingsDraft,
  type ResolvedStarterBundle,
} from "../lib/pluginUi";
import { cn, copyToClipboard, formatRelativeTime } from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";

export type PluginLibraryTab = "installed" | "marketplace" | "external";

export interface PluginLibraryModalProps {
  open: boolean;
  snapshot: PluginLibrarySnapshot | null;
  workspacePath?: string;
  workspaceName?: string;
  loading?: boolean;
  initialTab?: PluginLibraryTab;
  onClose: () => void;
  onSnapshotChange: (snapshot: PluginLibrarySnapshot) => void;
  onRefresh: () => Promise<PluginLibrarySnapshot | null>;
  onInsertSlashCommand?: (trigger: string) => void;
}

interface InlineBanner {
  tone: "error" | "success" | "info";
  message: string;
  actionTab?: PluginLibraryTab;
  actionLabel?: string;
  copyText?: string;
  copyLabel?: string;
}

function triggerJsonFileDownload(filename: string, content: string): boolean {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } finally {
    if (typeof window !== "undefined") {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } else {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

const TABS: readonly PluginLibraryTab[] = ["installed", "marketplace", "external"] as const;

const MARKETPLACE_FILTER_CHIPS: ReadonlyArray<{
  id: MarketplaceExtensionFilter;
  label: string;
}> = [
  { id: "all", label: "全部" },
  { id: "slashCommands", label: "快捷指令" },
  { id: "skills", label: "规则技能" },
  { id: "mcpServers", label: "MCP" },
  { id: "agentAdapters", label: "适配器" },
];

const MARKETPLACE_INSTALL_STATUS_CHIPS: ReadonlyArray<{
  id: MarketplaceInstallStatusFilter;
  label: string;
}> = [
  { id: "all", label: "全部" },
  { id: "not-installed", label: "未安装" },
  { id: "installed", label: "已安装" },
];

const EMPTY_PLUGIN_SCOPES: readonly PluginScope[] = [];

const EXTENSION_OVERVIEW_CARDS = [
  {
    key: "slashCommands",
    title: "快捷指令 · slashCommands",
    status: "已实时接入",
    statusTone: "emerald",
    description:
      "启用后立即注入输入框 `/` 菜单，并附带插件来源标识；用户自定义同名指令始终优先，停用即移除。",
    icon: Terminal,
  },
  {
    key: "skills",
    title: "规则 / 技能 · skills",
    status: "已实时接入",
    statusTone: "emerald",
    description:
      "支持内联文本或插件目录内相对 `.md` / `.txt` 文件，按目标智能体热注入 `<project_rules>` 上下文。",
    icon: Sparkles,
  },
  {
    key: "mcpServers",
    title: "外接 MCP 服务 · mcpServers",
    status: "声明与密钥配置就绪",
    statusTone: "amber",
    description:
      "支持 `stdio` / `http` / `sse` 服务声明与 `envKeys` 校验；密钥仅保存在本地 `0600` 状态文件，严禁写入清单。",
    icon: Server,
  },
  {
    key: "agentAdapters",
    title: "自定义 Agent 适配器 · agentAdapters",
    status: "外接接口预留",
    statusTone: "zinc",
    description:
      "支持 `cli-ndjson` / `http-bridge` / `mcp-agent` 声明，预留 `ExternalPluginAdapterBridge` 宿主工厂对接扩展。",
    icon: Cpu,
  },
] as const;

function getPluginRecordKey(plugin: Pick<InstalledPluginRecord, "id" | "scope">): string {
  return `${plugin.scope}:${plugin.id}`;
}

function getMarketplaceEntryKey(entry: PluginMarketplaceEntry): string {
  return `${entry.source}:${entry.registryId ?? "builtin"}:${entry.id}`;
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export interface PluginSettingsFormProps {
  plugin: InstalledPluginRecord;
  busy: boolean;
  savedFlash: boolean;
  dirtyKey?: string;
  onDirtyChange?: (key: string, dirty: boolean) => void;
  onSave: (
    plugin: InstalledPluginRecord,
    draft: PluginSettingsDraft,
  ) => Promise<PluginSettingsMap | null>;
}

export const PluginSettingsForm = memo(function PluginSettingsForm({
  plugin,
  busy,
  savedFlash,
  dirtyKey,
  onDirtyChange,
  onSave,
}: PluginSettingsFormProps) {
  const schema = plugin.manifest.settingsSchema ?? [];
  const persistedDraft = useMemo(
    () => createPluginSettingsDraft(schema, plugin.settings),
    [schema, plugin.settings],
  );
  const persistedSignature = useMemo(() => JSON.stringify(persistedDraft), [persistedDraft]);
  const [draft, setDraft] = useState<PluginSettingsDraft>(persistedDraft);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const formMountedRef = useRef(true);
  const prevPersistedSignatureRef = useRef(persistedSignature);

  useEffect(() => {
    formMountedRef.current = true;
    return () => {
      formMountedRef.current = false;
    };
  }, []);

  // Sync draft only when actual persisted values or schema change (preserves unsaved edits across unrelated rescans/toggles)
  useEffect(() => {
    if (prevPersistedSignatureRef.current === persistedSignature) return;
    prevPersistedSignatureRef.current = persistedSignature;
    setDraft(persistedDraft);
    setFieldErrors({});
    setRevealedSecrets({});
  }, [persistedSignature, persistedDraft]);

  const dirty = useMemo(
    () => isPluginSettingsDirty(schema, draft, plugin.settings),
    [schema, draft, plugin.settings],
  );

  useEffect(() => {
    if (!dirtyKey || !onDirtyChange) return;
    onDirtyChange(dirtyKey, dirty);
  }, [dirtyKey, onDirtyChange, dirty]);

  useEffect(() => {
    if (!dirtyKey || !onDirtyChange) return;
    return () => {
      onDirtyChange(dirtyKey, false);
    };
  }, [dirtyKey, onDirtyChange]);

  const handleFieldChange = (field: PluginSettingField, value: string | boolean) => {
    setDraft((prev) => ({ ...prev, [field.key]: value }));
    setFieldErrors((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, field.key)) return prev;
      const next = { ...prev };
      delete next[field.key];
      return next;
    });
  };

  const handleSubmit = async () => {
    if (busy) return;
    const errors = validatePluginSettingsDraft(schema, draft);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    const savedSettings = await onSave(plugin, draft);
    if (savedSettings !== null && formMountedRef.current) {
      const nextDraft = createPluginSettingsDraft(schema, savedSettings);
      prevPersistedSignatureRef.current = JSON.stringify(nextDraft);
      setDraft(nextDraft);
      setFieldErrors({});
      setRevealedSecrets({});
    }
  };

  const handleReset = () => {
    setDraft(createPluginSettingsDraft(schema, plugin.settings));
    setFieldErrors({});
    setRevealedSecrets({});
  };

  return (
    <div className="mt-3 rounded-xl border border-zinc-200/75 bg-zinc-50/75 p-3.5">
      <div className="space-y-3">
        {schema.map((field) => {
          const val = Object.prototype.hasOwnProperty.call(draft, field.key)
            ? draft[field.key]
            : field.type === "boolean"
              ? false
              : "";
          const errorMsg = Object.prototype.hasOwnProperty.call(fieldErrors, field.key)
            ? fieldErrors[field.key]
            : undefined;
          const isSecretRevealed = Boolean(revealedSecrets[field.key]);
          const inputId = `plugin-setting-${plugin.scope}-${plugin.id}-${field.key}`;

          return (
            <div key={field.key} className="space-y-1">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor={inputId}
                  className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-700"
                >
                  <span>{field.label}</span>
                  {field.required && <span className="text-brand-600">*</span>}
                  <span className="font-mono text-[10.5px] font-normal text-zinc-400">
                    {field.key}
                  </span>
                </label>

                {field.type === "boolean" && (
                  <button
                    id={inputId}
                    type="button"
                    role="switch"
                    aria-checked={Boolean(val)}
                    disabled={busy}
                    onClick={() => handleFieldChange(field, !Boolean(val))}
                    className={cn(
                      "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
                      val ? "bg-brand-600" : "bg-zinc-300",
                      busy && "opacity-60",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-card transition-transform",
                        val ? "translate-x-4.5" : "translate-x-1",
                      )}
                    />
                  </button>
                )}
              </div>

              {field.description && (
                <p className="text-[11px] leading-relaxed text-zinc-500">{field.description}</p>
              )}

              {field.type === "select" &&
                (() => {
                  const currentVal = typeof val === "string" ? val : "";
                  const options = field.options ?? [];
                  const hasMatchingOption = options.some((opt) => opt.value === currentVal);
                  return (
                    <select
                      id={inputId}
                      value={hasMatchingOption ? currentVal : ""}
                      disabled={busy}
                      onChange={(event) => handleFieldChange(field, event.target.value)}
                      className={cn(
                        "field h-8.5 w-full bg-white px-2.5 text-[12.5px] text-zinc-800",
                        errorMsg && "border-rose-300",
                      )}
                    >
                      {!field.required ? (
                        <option value="">（未设置）</option>
                      ) : !hasMatchingOption ? (
                        <option value="" disabled>
                          请选择…
                        </option>
                      ) : null}
                      {options.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  );
                })()}

              {field.type === "secret" && (
                <div className="relative">
                  <input
                    id={inputId}
                    type={isSecretRevealed ? "text" : "password"}
                    value={typeof val === "string" ? val : ""}
                    disabled={busy}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={field.placeholder ?? "输入密钥…"}
                    onChange={(event) => handleFieldChange(field, event.target.value)}
                    className={cn(
                      "field h-8.5 w-full bg-white pr-9 pl-2.5 font-mono text-[12px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400",
                      errorMsg && "border-rose-300",
                    )}
                  />
                  <button
                    type="button"
                    aria-label={isSecretRevealed ? "隐藏密钥" : "显示密钥"}
                    title={isSecretRevealed ? "隐藏密钥" : "显示密钥"}
                    onClick={() =>
                      setRevealedSecrets((prev) => ({
                        ...prev,
                        [field.key]: !prev[field.key],
                      }))
                    }
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700"
                  >
                    {isSecretRevealed ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              )}

              {field.type === "number" && (
                <input
                  id={inputId}
                  type="text"
                  inputMode="decimal"
                  value={typeof val === "string" ? val : ""}
                  disabled={busy}
                  placeholder={field.placeholder ?? "留空可清除该数值项"}
                  onChange={(event) => handleFieldChange(field, event.target.value)}
                  className={cn(
                    "field h-8.5 w-full bg-white px-2.5 font-mono text-[12px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400",
                    errorMsg && "border-rose-300",
                  )}
                />
              )}

              {field.type === "string" && (
                <input
                  id={inputId}
                  type="text"
                  value={typeof val === "string" ? val : ""}
                  disabled={busy}
                  placeholder={field.placeholder ?? ""}
                  onChange={(event) => handleFieldChange(field, event.target.value)}
                  className={cn(
                    "field h-8.5 w-full bg-white px-2.5 text-[12.5px] text-zinc-900 placeholder:text-zinc-400",
                    errorMsg && "border-rose-300",
                  )}
                />
              )}

              {errorMsg && <div className="text-[11px] text-rose-600">{errorMsg}</div>}
            </div>
          );
        })}
      </div>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 pt-3">
        <span className="text-[11px] text-zinc-400">
          密钥与配置仅保存在本地 0600 权限状态文件中，不会写入插件目录。
        </span>
        <div className="flex items-center gap-2">
          {savedFlash && !dirty && (
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-600">
              <Check className="h-3.5 w-3.5" />
              <span>已保存</span>
            </span>
          )}
          {dirty && (
            <button
              type="button"
              disabled={busy}
              onClick={handleReset}
              className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[12px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
            >
              重置
            </button>
          )}
          <button
            type="button"
            disabled={!dirty || busy}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1 text-[12px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
          >
            <span>保存配置</span>
          </button>
        </div>
      </div>
    </div>
  );
});

const MarketplacePreviewPanel = memo(function MarketplacePreviewPanel({
  entry,
}: {
  entry: PluginMarketplaceEntry;
}) {
  const preview = useMemo(() => extractMarketplacePreview(entry), [entry]);
  return (
    <div className="mt-3 space-y-2.5 rounded-lg border border-zinc-200/75 bg-zinc-50/75 p-3 text-[11.5px]">
      {preview.slashCommands.length > 0 && (
        <div>
          <div className="text-[10.5px] font-medium text-zinc-400">
            包含快捷指令 ({preview.slashCommands.length})
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {preview.slashCommands.map((cmd) => (
              <span
                key={cmd.trigger}
                title={`${cmd.label}：${cmd.description}`}
                className="inline-flex items-center gap-1 rounded-md bg-white px-1.5 py-0.5 ring-1 ring-zinc-200/80 ring-inset"
              >
                <span className="font-mono text-[11px] font-medium text-zinc-900">
                  /{cmd.trigger}
                </span>
                <span className="text-[10.5px] text-zinc-500">{cmd.label}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {preview.skills.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[10.5px] font-medium text-zinc-400">
            规则与技能预览 ({preview.skills.length})
          </div>
          {preview.skills.map((skill) => (
            <div
              key={skill.id}
              className="rounded-md bg-white px-2.5 py-2 ring-1 ring-zinc-200/70 ring-inset"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-zinc-800">{skill.name}</span>
                {skill.sourceLabel && (
                  <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                    {skill.sourceLabel}
                  </span>
                )}
              </div>
              {skill.snippet ? (
                <p className="mt-1 line-clamp-4 whitespace-pre-line text-[11px] leading-relaxed text-zinc-500">
                  {skill.snippet}
                </p>
              ) : skill.description ? (
                <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                  {skill.description}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {preview.mcpServers.length > 0 && (
        <div>
          <div className="text-[10.5px] font-medium text-zinc-400">
            声明 MCP 服务 ({preview.mcpServers.length})
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {preview.mcpServers.map((server) => (
              <span
                key={server.id}
                className="rounded-md bg-white px-2 py-0.5 text-[11px] text-zinc-700 ring-1 ring-zinc-200/80 ring-inset"
              >
                {server.name} ({server.transport})
              </span>
            ))}
          </div>
        </div>
      )}

      {preview.agentAdapters.length > 0 && (
        <div>
          <div className="text-[10.5px] font-medium text-zinc-400">
            外部适配器声明 ({preview.agentAdapters.length})
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {preview.agentAdapters.map((adapter) => (
              <span
                key={adapter.id}
                className="rounded-md bg-white px-2 py-0.5 text-[11px] text-zinc-700 ring-1 ring-zinc-200/80 ring-inset"
              >
                {adapter.name} ({adapter.protocol})
              </span>
            ))}
          </div>
        </div>
      )}

      {preview.settingsCount > 0 && (
        <div className="text-[11px] text-zinc-500">
          可配置参数：{preview.settingsCount} 项
          {preview.requiredSettingsCount > 0
            ? `（其中 ${preview.requiredSettingsCount} 项必填）`
            : "（均含默认值，安装后可按需微调）"}
        </div>
      )}
    </div>
  );
});

export interface InstalledCapabilitiesPanelProps {
  plugin: InstalledPluginRecord;
  canQuickTry: boolean;
  onInsertSlashCommand?: (trigger: string) => void;
}

export const InstalledCapabilitiesPanel = memo(function InstalledCapabilitiesPanel({
  plugin,
  canQuickTry,
  onInsertSlashCommand,
}: InstalledCapabilitiesPanelProps) {
  const caps = useMemo(() => extractInstalledPluginCapabilities(plugin), [plugin]);

  if (caps.totalCount === 0) return null;

  return (
    <div className="mt-3 space-y-3 rounded-xl border border-zinc-200/75 bg-zinc-50/70 p-3.5 text-[12px]">
      {caps.slashCommands.length > 0 && (
        <div>
          <div className="text-[11px] font-medium text-zinc-400">
            快捷指令（{caps.slashCommands.length}）
          </div>
          <div className="mt-1.5 space-y-1.5">
            {caps.slashCommands.map((cmd) => (
              <div
                key={cmd.trigger}
                className="flex items-start justify-between gap-2.5 rounded-lg bg-white px-3 py-2 ring-1 ring-zinc-200/70 ring-inset"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[12px] font-medium text-zinc-900">
                      /{cmd.trigger}
                    </span>
                    <span className="text-[12px] text-zinc-700">{cmd.label}</span>
                  </div>
                  {cmd.description && (
                    <div className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                      {cmd.description}
                    </div>
                  )}
                </div>
                {onInsertSlashCommand && (
                  <button
                    type="button"
                    disabled={!canQuickTry}
                    title={
                      canQuickTry
                        ? `将 /${cmd.trigger} 填入输入框试用`
                        : "请先启用当前生效版本的插件后再试用"
                    }
                    onClick={() => onInsertSlashCommand(cmd.trigger)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200/90 bg-zinc-50 px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:border-brand-200 hover:bg-brand-50/70 hover:text-brand-700 disabled:opacity-45"
                  >
                    <Play className="h-2.5 w-2.5" />
                    <span>试一试</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {caps.skills.length > 0 && (
        <div>
          <div className="text-[11px] font-medium text-zinc-400">
            规则 / 技能（{caps.skills.length}）
          </div>
          <div className="mt-1.5 space-y-1.5">
            {caps.skills.map((skill) => (
              <div
                key={skill.id}
                className="rounded-lg bg-white px-3 py-2 ring-1 ring-zinc-200/70 ring-inset"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-zinc-800">{skill.name}</span>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0 text-[10px] font-medium",
                        skill.activation === "on-demand"
                          ? "bg-brand-50 text-brand-700"
                          : "bg-zinc-100 text-zinc-600",
                      )}
                    >
                      {skill.activation === "on-demand" ? "按需激活" : "常驻"}
                    </span>
                    {skill.agents && skill.agents.length > 0 && (
                      <span className="rounded bg-zinc-100 px-1.5 py-0 font-mono text-[10px] text-zinc-500">
                        仅限 {skill.agents.join(", ")}
                      </span>
                    )}
                  </div>
                  {skill.sourceLabel && (
                    <span className="font-mono text-[10.5px] text-zinc-400">
                      {skill.sourceLabel}
                    </span>
                  )}
                </div>
                {skill.description && (
                  <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                    {skill.description}
                  </p>
                )}
                {skill.keywords && skill.keywords.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="text-[10.5px] text-zinc-400">关键词：</span>
                    {skill.keywords.slice(0, 6).map((kw) => (
                      <span
                        key={kw}
                        className="rounded bg-zinc-100/90 px-1.5 py-0 text-[10px] text-zinc-600"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {caps.mcpServers.length > 0 && (
        <div>
          <div className="text-[11px] font-medium text-zinc-400">
            MCP 服务（{caps.mcpServers.length}）
          </div>
          <div className="mt-1.5 space-y-1.5">
            {caps.mcpServers.map((server) => {
              const missingSet = new Set(server.missingKeys);
              return (
                <div
                  key={server.id}
                  className="rounded-lg bg-white px-3 py-2 ring-1 ring-zinc-200/70 ring-inset"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-zinc-800">{server.name}</span>
                      <span className="rounded bg-zinc-100 px-1.5 py-0 font-mono text-[10px] text-zinc-500">
                        {server.transport}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0 text-[10px] font-medium",
                        server.configured
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-amber-50 text-amber-700",
                      )}
                    >
                      {server.configured
                        ? "已就绪"
                        : `缺 ${server.missingKeys.length} 项配置`}
                    </span>
                  </div>
                  {server.description && (
                    <p className="mt-0.5 text-[11px] text-zinc-500">{server.description}</p>
                  )}
                  {server.envKeys.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <span className="text-[10.5px] text-zinc-400">envKeys：</span>
                      {server.envKeys.map((key) => {
                        const isMissing = missingSet.has(key);
                        return (
                          <span
                            key={key}
                            className={cn(
                              "rounded px-1.5 py-0 font-mono text-[10px]",
                              isMissing
                                ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200/70 ring-inset"
                                : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 ring-inset",
                            )}
                          >
                            {key}
                            {isMissing ? " (未配置)" : " (已配置)"}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {caps.agentAdapters.length > 0 && (
        <div>
          <div className="text-[11px] font-medium text-zinc-400">
            外接 Agent 适配器（{caps.agentAdapters.length} · 预留接口）
          </div>
          <div className="mt-1.5 space-y-1.5">
            {caps.agentAdapters.map((adapter) => (
              <div
                key={adapter.id}
                className="rounded-lg bg-white px-3 py-2 ring-1 ring-zinc-200/70 ring-inset"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-zinc-800">{adapter.name}</span>
                    <span className="rounded bg-zinc-100 px-1.5 py-0 font-mono text-[10px] text-zinc-600">
                      {PLUGIN_ADAPTER_PROTOCOL_LABELS[
                        adapter.protocol as keyof typeof PLUGIN_ADAPTER_PROTOCOL_LABELS
                      ] ?? adapter.protocol}
                    </span>
                    <span className="rounded bg-zinc-100 px-1.5 py-0 text-[10px] text-zinc-500">
                      {PLUGIN_ADAPTER_READONLY_LABELS[adapter.readOnlyEnforcement]}
                    </span>
                  </div>
                  <span className="text-[10.5px] text-zinc-400 tabular-nums">
                    {adapter.modelCount > 0 ? `${adapter.modelCount} 个声明模型` : "动态模型"}
                  </span>
                </div>
                {adapter.description && (
                  <p className="mt-0.5 text-[11px] text-zinc-500">{adapter.description}</p>
                )}
                {adapter.modelNames.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {adapter.modelNames.map((name) => (
                      <span
                        key={name}
                        className="rounded bg-zinc-100/90 px-1.5 py-0 font-mono text-[10px] text-zinc-600"
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});

export interface CustomSkillWizardProps {
  scope: PluginScope;
  workspacePath?: string;
  busy: boolean;
  dirtyKey?: string;
  onDirtyChange?: (key: string, dirty: boolean) => void;
  onChangeScope: (scope: PluginScope) => void;
  onSubmit: (input: CreateLocalPluginInput) => Promise<boolean>;
}

export const CustomSkillWizard = memo(function CustomSkillWizard({
  scope,
  workspacePath,
  busy,
  dirtyKey,
  onDirtyChange,
  onChangeScope,
  onSubmit,
}: CustomSkillWizardProps) {
  const [draft, setDraft] = useState<CustomSkillWizardDraft>(createInitialCustomSkillDraft);
  const [idTouched, setIdTouched] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const wizardMountedRef = useRef(true);

  useEffect(() => {
    wizardMountedRef.current = true;
    return () => {
      wizardMountedRef.current = false;
    };
  }, []);

  const dirty = useMemo(() => isCustomSkillDraftDirty(draft), [draft]);

  useEffect(() => {
    if (!dirtyKey || !onDirtyChange) return;
    onDirtyChange(dirtyKey, dirty);
  }, [dirtyKey, onDirtyChange, dirty]);

  useEffect(() => {
    if (!dirtyKey || !onDirtyChange) return;
    return () => {
      onDirtyChange(dirtyKey, false);
    };
  }, [dirtyKey, onDirtyChange]);

  const validation = useMemo(
    () => buildCustomSkillPluginPayload(draft, scope, workspacePath),
    [draft, scope, workspacePath],
  );
  const parsedKeywords = useMemo(
    () => (draft.activation === "on-demand" ? parseSkillKeywordsInput(draft.keywordsText) : []),
    [draft.activation, draft.keywordsText],
  );

  const handleNameChange = (nextName: string) => {
    setDraft((prev) => ({
      ...prev,
      name: nextName,
      ...(!idTouched ? { id: slugifyCustomSkillId(nextName) } : {}),
    }));
  };

  const handleReset = () => {
    setDraft(createInitialCustomSkillDraft());
    setIdTouched(false);
    setShowErrors(false);
  };

  const handleCreate = async () => {
    if (busy) return;
    if (!validation.ok) {
      setShowErrors(true);
      return;
    }
    const ok = await onSubmit(validation.input);
    if (ok && wizardMountedRef.current) {
      handleReset();
    }
  };

  const err = (key: string): string | undefined =>
    showErrors && Object.prototype.hasOwnProperty.call(validation.fieldErrors, key)
      ? validation.fieldErrors[key]
      : undefined;

  return (
    <div className="mt-3.5 space-y-3 border-t border-zinc-100 pt-3.5">
      {/* Row 1: Display Name & Slug ID */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="custom-skill-name"
            className="block text-[11.5px] font-medium text-zinc-600"
          >
            技能名称 <span className="text-brand-600">*</span>
          </label>
          <input
            id="custom-skill-name"
            type="text"
            value={draft.name}
            disabled={busy}
            onChange={(event) => handleNameChange(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void handleCreate();
              }
            }}
            placeholder="例如：My Team Code Style / 接口规范助手"
            className={cn(
              "field h-8.5 w-full bg-zinc-50/70 px-2.5 text-[12.5px] text-zinc-900 placeholder:text-zinc-400 focus:bg-white",
              err("name") && "border-rose-300",
            )}
          />
          {err("name") && <div className="text-[11px] text-rose-600">{err("name")}</div>}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="custom-skill-id"
            className="block text-[11.5px] font-medium text-zinc-600"
          >
            插件 ID <span className="text-brand-600">*</span>
          </label>
          <input
            id="custom-skill-id"
            type="text"
            value={draft.id}
            disabled={busy}
            spellCheck={false}
            onChange={(event) => {
              setIdTouched(true);
              setDraft((prev) => ({ ...prev, id: event.target.value }));
            }}
            placeholder="例如：my-team-style（小写英文/数字/连字符）"
            className={cn(
              "field h-8.5 w-full bg-zinc-50/70 px-2.5 font-mono text-[12px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400 focus:bg-white",
              err("id") && "border-rose-300",
            )}
          />
          {err("id") && <div className="text-[11px] text-rose-600">{err("id")}</div>}
        </div>
      </div>

      {/* Row 2: Category & Activation Mode */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="custom-skill-category"
            className="block text-[11.5px] font-medium text-zinc-600"
          >
            分类
          </label>
          <select
            id="custom-skill-category"
            value={draft.category}
            disabled={busy}
            onChange={(event) =>
              setDraft((prev) => ({
                ...prev,
                category: event.target.value as CustomSkillWizardDraft["category"],
              }))
            }
            className="field h-8.5 w-full bg-zinc-50/70 px-2.5 text-[12.5px] text-zinc-800 focus:bg-white"
          >
            {PLUGIN_CATEGORY_ORDER.map((category) => (
              <option key={category} value={category}>
                {PLUGIN_CATEGORY_LABELS[category]}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <span className="block text-[11.5px] font-medium text-zinc-600">激活方式</span>
          <div className="inline-grid h-8.5 w-full grid-cols-2 rounded-lg border border-zinc-200/80 bg-zinc-50/80 p-0.5 text-[12px]">
            {(
              [
                { id: "on-demand", label: "按需激活（推荐）" },
                { id: "always", label: "常驻上下文" },
              ] as ReadonlyArray<{ id: PluginSkillActivation; label: string }>
            ).map((opt) => {
              const active = draft.activation === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busy}
                  onClick={() => setDraft((prev) => ({ ...prev, activation: opt.id }))}
                  className={cn(
                    "rounded-md font-medium transition-colors",
                    active ? "bg-white text-zinc-900 shadow-card" : "text-zinc-500 hover:text-zinc-800",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Row 3: On-Demand Keywords */}
      {draft.activation === "on-demand" && (
        <div className="space-y-1">
          <label
            htmlFor="custom-skill-keywords"
            className="flex items-center justify-between text-[11.5px] font-medium text-zinc-600"
          >
            <span>按需触发关键词（中英均可，逗号或空格分隔）</span>
            <span className="font-normal text-zinc-400 tabular-nums">
              {parsedKeywords.length} / 16
            </span>
          </label>
          <input
            id="custom-skill-keywords"
            type="text"
            value={draft.keywordsText}
            disabled={busy}
            onChange={(event) =>
              setDraft((prev) => ({ ...prev, keywordsText: event.target.value }))
            }
            placeholder="例如：sql, migration, 迁移, 索引, schema"
            className={cn(
              "field h-8.5 w-full bg-zinc-50/70 px-2.5 text-[12px] text-zinc-900 placeholder:text-zinc-400 focus:bg-white",
              err("keywordsText") && "border-rose-300",
            )}
          />
          {parsedKeywords.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {parsedKeywords.map((kw) => (
                <span
                  key={kw}
                  className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10.5px] text-zinc-600"
                >
                  {kw}
                </span>
              ))}
            </div>
          )}
          {err("keywordsText") && (
            <div className="text-[11px] text-rose-600">{err("keywordsText")}</div>
          )}
        </div>
      )}

      {/* Row 4: Short Description */}
      <div className="space-y-1">
        <label
          htmlFor="custom-skill-desc"
          className="block text-[11.5px] font-medium text-zinc-600"
        >
          简短说明（可选）
        </label>
        <input
          id="custom-skill-desc"
          type="text"
          value={draft.description}
          disabled={busy}
          onChange={(event) => setDraft((prev) => ({ ...prev, description: event.target.value }))}
          placeholder="一句话描述该技能的适用场景与价值"
          className="field h-8.5 w-full bg-zinc-50/70 px-2.5 text-[12px] text-zinc-900 placeholder:text-zinc-400 focus:bg-white"
        />
      </div>

      {/* Row 5: Optional Slash Command */}
      <div className="rounded-lg border border-zinc-200/75 bg-zinc-50/55 p-3">
        <div className="text-[11.5px] font-medium text-zinc-700">配套快捷斜杠指令（可选）</div>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <input
              type="text"
              value={draft.slashTrigger}
              disabled={busy}
              spellCheck={false}
              aria-label="斜杠触发词"
              onChange={(event) =>
                setDraft((prev) => ({ ...prev, slashTrigger: event.target.value }))
              }
              placeholder="触发词（例如 team-check，无需 /）"
              className={cn(
                "field h-8 w-full bg-white px-2.5 font-mono text-[12px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400",
                err("slashTrigger") && "border-rose-300",
              )}
            />
            {err("slashTrigger") && (
              <div className="text-[11px] text-rose-600">{err("slashTrigger")}</div>
            )}
          </div>
          <input
            type="text"
            value={draft.slashLabel}
            disabled={busy}
            aria-label="斜杠指令名称"
            onChange={(event) => setDraft((prev) => ({ ...prev, slashLabel: event.target.value }))}
            placeholder="显示名称（留空则复用技能名称）"
            className="field h-8 w-full bg-white px-2.5 text-[12px] text-zinc-900 placeholder:text-zinc-400"
          />
        </div>
        <div className="mt-2 space-y-1">
          <textarea
            rows={2}
            value={draft.slashTemplate}
            disabled={busy}
            aria-label="斜杠指令展开模板"
            onChange={(event) =>
              setDraft((prev) => ({ ...prev, slashTemplate: event.target.value }))
            }
            placeholder="选中指令后填入输入框的模板（支持 {{first}} / {{second}} 占位）"
            className={cn(
              "field w-full resize-y bg-white px-2.5 py-1.5 text-[12px] leading-relaxed text-zinc-900 placeholder:text-zinc-400",
              err("slashTemplate") && "border-rose-300",
            )}
          />
          {err("slashTemplate") && (
            <div className="text-[11px] text-rose-600">{err("slashTemplate")}</div>
          )}
        </div>
      </div>

      {/* Row 6: Rule Markdown Body */}
      <div className="space-y-1">
        <label
          htmlFor="custom-skill-markdown"
          className="flex items-center justify-between text-[11.5px] font-medium text-zinc-600"
        >
          <span>
            规则正文 Markdown（写入 <code className="font-mono text-[11px]">rules/{draft.id.trim().toLowerCase() || "<id>"}.md</code>）{" "}
            <span className="text-brand-600">*</span>
          </span>
          <span className="font-normal text-zinc-400 tabular-nums">
            {draft.ruleMarkdown.trim().length} 字
          </span>
        </label>
        <textarea
          id="custom-skill-markdown"
          rows={5}
          value={draft.ruleMarkdown}
          disabled={busy}
          onChange={(event) =>
            setDraft((prev) => ({ ...prev, ruleMarkdown: event.target.value }))
          }
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void handleCreate();
            }
          }}
          placeholder={"# 团队工程规范\n\n- 改动接口时同步更新类型定义与单测\n- 优先给出最小可行修改，不顺手重构无关文件"}
          className={cn(
            "field w-full resize-y bg-zinc-50/70 px-3 py-2 font-mono text-[12px] leading-relaxed text-zinc-900 placeholder:font-sans placeholder:text-zinc-400 focus:bg-white",
            err("ruleMarkdown") && "border-rose-300",
          )}
        />
        {err("ruleMarkdown") && (
          <div className="text-[11px] text-rose-600">{err("ruleMarkdown")}</div>
        )}
      </div>

      {/* Manifest Validation Errors */}
      {showErrors && validation.manifestErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200/80 bg-rose-50/85 px-3 py-2 text-[11.5px] text-rose-700"
        >
          清单校验未通过：{validation.manifestErrors.slice(0, 3).join("；")}
        </div>
      )}

      {/* Footer: Scope Picker, Live Validation Status & Submit */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-zinc-50/80 p-0.5 text-[11.5px]">
            {(["global", "workspace"] as const).map((target) => {
              const active = scope === target;
              const disabled = target === "workspace" && !workspacePath;
              return (
                <button
                  key={target}
                  type="button"
                  disabled={disabled || busy}
                  title={disabled ? "打开项目工作区后可保存到工作区插件目录" : undefined}
                  onClick={() => onChangeScope(target)}
                  className={cn(
                    "rounded-md px-2.5 py-1 font-medium transition-colors",
                    active
                      ? "bg-white text-zinc-900 shadow-card"
                      : "text-zinc-500 hover:text-zinc-900 disabled:opacity-40",
                  )}
                >
                  {PLUGIN_SCOPE_LABELS[target]}
                </button>
              );
            })}
          </div>
          {validation.ok ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
              <Check className="h-3 w-3" />
              <span>清单校验通过</span>
            </span>
          ) : (
            <span className="text-[11px] text-zinc-400">⌘↵ 快速创建并立即启用</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleReset}
            className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
          >
            重置
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCreate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>创建并启用</span>
          </button>
        </div>
      </div>
    </div>
  );
});

export interface PasteJsonImportPanelProps {
  scope: PluginScope;
  workspacePath?: string;
  busy: boolean;
  onChangeScope: (scope: PluginScope) => void;
  onImport: (
    entries: readonly ImportablePluginEntry[],
    options: { scope: PluginScope; overwrite: boolean },
  ) => Promise<boolean>;
}

export const PasteJsonImportPanel = memo(function PasteJsonImportPanel({
  scope,
  workspacePath,
  busy,
  onChangeScope,
  onImport,
}: PasteJsonImportPanelProps) {
  const [rawJson, setRawJson] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [fileLoadError, setFileLoadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const parsed = useMemo(() => parseImportablePluginJson(rawJson), [rawJson]);
  const canImport = parsed.ok && !busy && !(scope === "workspace" && !workspacePath);

  const handleImportSubmit = async () => {
    if (!parsed.ok || busy) return;
    if (scope === "workspace" && !workspacePath) return;
    setFileLoadError(null);
    const ok = await onImport(parsed.entries, { scope, overwrite });
    if (ok && mountedRef.current) {
      setRawJson("");
      setOverwrite(false);
    }
  };

  const handlePickJsonFile = async (file: File | null) => {
    if (!file) return;
    setFileLoadError(null);
    try {
      const content = await file.text();
      if (!mountedRef.current) return;
      setRawJson(content);
    } catch {
      if (mountedRef.current) {
        setFileLoadError("读取所选 JSON 文件失败，请检查文件编码后重试。");
      }
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  return (
    <div className="mt-3.5 space-y-3 border-t border-zinc-100 pt-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11.5px] font-medium text-zinc-700">
          粘贴分享 JSON 包或独立 {PLUGIN_MANIFEST_FILENAME}
        </span>
        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(event) => void handlePickJsonFile(event.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
          >
            <Upload className="h-3 w-3" />
            <span>选择 .json 文件</span>
          </button>
          {rawJson.trim().length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRawJson("");
                setFileLoadError(null);
              }}
              className="rounded-md px-2 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-50"
            >
              清空
            </button>
          )}
        </div>
      </div>

      <textarea
        rows={6}
        value={rawJson}
        disabled={busy}
        spellCheck={false}
        onChange={(event) => {
          setFileLoadError(null);
          setRawJson(event.target.value);
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canImport) {
            event.preventDefault();
            void handleImportSubmit();
          }
        }}
        placeholder={`粘贴由「已安装 → 导出」生成的 JSON 分享包，或直接粘贴单个 ${PLUGIN_MANIFEST_FILENAME} 内容…`}
        className="field w-full resize-y bg-zinc-50/70 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-zinc-800 placeholder:font-sans placeholder:text-zinc-400 focus:bg-white"
      />

      {fileLoadError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200/80 bg-rose-50/85 px-3 py-2 text-[11.5px] text-rose-700"
        >
          {fileLoadError}
        </div>
      )}

      {!parsed.ok && !parsed.empty && (
        <div
          role="alert"
          className="space-y-1 rounded-lg border border-rose-200/80 bg-rose-50/85 px-3 py-2 text-[11.5px] text-rose-700"
        >
          <div className="font-medium">{parsed.error}</div>
          {parsed.errors.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-rose-600">
              {parsed.errors.slice(0, 4).map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {parsed.ok && (
        <div className="space-y-2.5 rounded-xl border border-emerald-200/75 bg-emerald-50/35 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
              <Check className="h-3.5 w-3.5 shrink-0" />
              <span>
                校验通过 · {parsed.format === "bundle" ? "分享 JSON 包" : "独立清单"}（
                {parsed.entries.length} 个插件）
              </span>
            </span>
            {parsed.bundleName && (
              <span className="truncate text-[11px] text-zinc-500">{parsed.bundleName}</span>
            )}
          </div>

          <div className="space-y-1.5">
            {parsed.entries.map((entry) => (
              <div
                key={entry.manifest.id}
                className="rounded-lg border border-zinc-200/75 bg-white px-3 py-2 text-[11.5px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-semibold text-zinc-900">
                      {entry.manifest.name}
                    </span>
                    <span className="font-mono text-[10.5px] text-zinc-400">
                      v{entry.manifest.version}
                    </span>
                  </div>
                  <span className="font-mono text-[10.5px] text-zinc-400">
                    {entry.manifest.id}
                  </span>
                </div>
                {entry.manifest.description && (
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500">
                    {entry.manifest.description}
                  </p>
                )}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                  {entry.slashTriggers.slice(0, 6).map((trigger) => (
                    <span
                      key={trigger}
                      className="rounded bg-zinc-100 px-1.5 py-0 font-mono font-medium text-zinc-700"
                    >
                      {trigger}
                    </span>
                  ))}
                  {entry.slashTriggers.length > 6 && (
                    <span className="text-zinc-400">+{entry.slashTriggers.length - 6}</span>
                  )}
                  {entry.skillCount > 0 && (
                    <span className="rounded bg-brand-50 px-1.5 py-0 text-brand-700">
                      {entry.skillCount} 项技能
                    </span>
                  )}
                  {entry.mcpCount > 0 && (
                    <span className="rounded bg-zinc-100 px-1.5 py-0 text-zinc-600">
                      {entry.mcpCount} 个 MCP
                    </span>
                  )}
                  {entry.adapterCount > 0 && (
                    <span className="rounded bg-zinc-100 px-1.5 py-0 text-zinc-600">
                      {entry.adapterCount} 个适配器
                    </span>
                  )}
                  {entry.files.length > 0 && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0 text-emerald-700">
                      含 {entry.files.length} 个规则文件
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {parsed.warnings.length > 0 && (
            <div className="space-y-1 rounded-lg border border-amber-200/80 bg-amber-50/85 px-3 py-2 text-[11px] text-amber-800">
              {parsed.warnings.map((warning) => (
                <div key={warning} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600" />
                  <span>{warning}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Footer: Target Scope, Overwrite Toggle & 1-Click Import */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-zinc-50/80 p-0.5 text-[11.5px]">
            {(["global", "workspace"] as const).map((target) => {
              const active = scope === target;
              const disabled = target === "workspace" && !workspacePath;
              return (
                <button
                  key={target}
                  type="button"
                  disabled={disabled || busy}
                  title={disabled ? "打开项目工作区后可导入到工作区插件目录" : undefined}
                  onClick={() => onChangeScope(target)}
                  className={cn(
                    "rounded-md px-2.5 py-1 font-medium transition-colors",
                    active
                      ? "bg-white text-zinc-900 shadow-card"
                      : "text-zinc-500 hover:text-zinc-900 disabled:opacity-40",
                  )}
                >
                  {PLUGIN_SCOPE_LABELS[target]}
                </button>
              );
            })}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-zinc-600 select-none">
            <input
              type="checkbox"
              checked={overwrite}
              disabled={busy}
              onChange={(event) => setOverwrite(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-zinc-300 accent-brand-600"
            />
            <span>允许覆盖已有同名插件</span>
          </label>
        </div>

        <button
          type="button"
          disabled={!canImport}
          onClick={() => void handleImportSubmit()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>
            {parsed.ok && parsed.entries.length > 1
              ? `导入并启用（${parsed.entries.length} 个）`
              : "导入并启用"}
          </span>
        </button>
      </div>
    </div>
  );
});

export interface InstalledSkillEditorPanelProps {
  plugin: InstalledPluginRecord;
  sourceManifest: PluginManifest;
  sourceFiles: readonly PluginMarketplaceFile[];
  busy: boolean;
  dirtyKey?: string;
  onDirtyChange?: (key: string, dirty: boolean) => void;
  onCancel: () => void;
  onSave: (
    plugin: InstalledPluginRecord,
    manifest: PluginManifest,
    files: PluginMarketplaceFile[],
  ) => Promise<boolean>;
}

export const InstalledSkillEditorPanel = memo(function InstalledSkillEditorPanel({
  plugin,
  sourceManifest,
  sourceFiles,
  busy,
  dirtyKey,
  onDirtyChange,
  onCancel,
  onSave,
}: InstalledSkillEditorPanelProps) {
  const initialDraft = useMemo(
    () => extractEditableSkillDraft(sourceManifest, sourceFiles),
    [sourceManifest, sourceFiles],
  );
  const [draft, setDraft] = useState<EditableSkillDraft>(initialDraft);
  const [submittedOnce, setSubmittedOnce] = useState(false);

  useEffect(() => {
    setDraft(initialDraft);
    setSubmittedOnce(false);
  }, [initialDraft]);

  const dirty = useMemo(
    () => isEditableSkillDraftDirty(draft, initialDraft),
    [draft, initialDraft],
  );

  useEffect(() => {
    if (!dirtyKey || !onDirtyChange) return;
    onDirtyChange(dirtyKey, dirty);
  }, [dirtyKey, onDirtyChange, dirty]);

  useEffect(() => {
    if (!dirtyKey || !onDirtyChange) return;
    return () => {
      onDirtyChange(dirtyKey, false);
    };
  }, [dirtyKey, onDirtyChange]);

  const validation = useMemo(
    () => applyEditableSkillDraft(sourceManifest, sourceFiles, draft),
    [sourceManifest, sourceFiles, draft],
  );
  const parsedKeywords = useMemo(
    () => parseSkillKeywordsInput(draft.keywordsText),
    [draft.keywordsText],
  );

  const extraSlashCount = Math.max(0, (sourceManifest.contributes.slashCommands?.length ?? 0) - 1);
  const extraSkillCount = Math.max(0, (sourceManifest.contributes.skills?.length ?? 0) - 1);
  const preservedExtrasCount =
    extraSlashCount +
    extraSkillCount +
    (sourceManifest.contributes.mcpServers?.length ?? 0) +
    (sourceManifest.contributes.agentAdapters?.length ?? 0) +
    (sourceManifest.settingsSchema?.length ?? 0);

  const handleSave = async () => {
    setSubmittedOnce(true);
    if (!validation.ok || busy) return;
    await onSave(plugin, validation.manifest, validation.files);
  };

  const handleReset = () => {
    setDraft(extractEditableSkillDraft(sourceManifest, sourceFiles));
    setSubmittedOnce(false);
  };

  const fieldError = (key: string) => (submittedOnce ? validation.fieldErrors[key] : undefined);

  return (
    <div className="mt-3 space-y-3 rounded-xl border border-zinc-200/85 bg-zinc-50/75 p-3.5 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-zinc-900">
          <Pencil className="h-3.5 w-3.5 text-brand-600" />
          <span>应用内编辑插件规则</span>
          <span className="font-mono text-[10.5px] font-normal text-zinc-400">
            {plugin.id}
          </span>
        </div>
        {preservedExtrasCount > 0 && (
          <span className="text-[11px] text-zinc-400">
            自动保留其余配置、MCP、适配器与扩展项
          </span>
        )}
      </div>

      {/* Row 1: Name + Category */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="space-y-1 sm:col-span-2">
          <label className="text-[11px] font-medium text-zinc-600">插件名称 *</label>
          <input
            type="text"
            value={draft.name}
            disabled={busy}
            maxLength={80}
            onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            className={cn(
              "field h-8 w-full bg-white px-2.5 text-[12px] text-zinc-900",
              fieldError("name") && "border-rose-300",
            )}
          />
          {fieldError("name") && (
            <div className="text-[10.5px] text-rose-600">{fieldError("name")}</div>
          )}
        </div>

        <div className="space-y-1">
          <label className="text-[11px] font-medium text-zinc-600">分类</label>
          <select
            value={draft.category}
            disabled={busy}
            onChange={(event) =>
              setDraft((prev) => ({
                ...prev,
                category: event.target.value as EditableSkillDraft["category"],
              }))
            }
            className="field h-8 w-full bg-white px-2 text-[12px] text-zinc-800"
          >
            {PLUGIN_CATEGORY_ORDER.map((category) => (
              <option key={category} value={category}>
                {PLUGIN_CATEGORY_LABELS[category]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Row 2: Description */}
      <div className="space-y-1">
        <label className="text-[11px] font-medium text-zinc-600">插件简介 *</label>
        <input
          type="text"
          value={draft.description}
          disabled={busy}
          maxLength={240}
          onChange={(event) => setDraft((prev) => ({ ...prev, description: event.target.value }))}
          className={cn(
            "field h-8 w-full bg-white px-2.5 text-[12px] text-zinc-900",
            fieldError("description") && "border-rose-300",
          )}
        />
        {fieldError("description") && (
          <div className="text-[10.5px] text-rose-600">{fieldError("description")}</div>
        )}
      </div>

      {/* Row 3: Primary Skill Activation, Keywords, Slash Triggers & Rule Markdown */}
      <div className="space-y-2.5 rounded-lg border border-zinc-200/75 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-medium text-zinc-800">
            主规则技能
            {extraSkillCount > 0 && (
              <span className="ml-1.5 font-normal text-zinc-400">
                （其余 {extraSkillCount} 项技能自动保留）
              </span>
            )}
          </span>
          <span className="font-mono text-[10.5px] text-zinc-400">
            {draft.ruleFilePath ? draft.ruleFilePath : draft.ruleStorage === "inline" && draft.hasSkill ? "内联规则" : `rules/${plugin.id}.md`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-zinc-500">激活方式</span>
          <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-zinc-50 p-0.5 text-[11px]">
            {(
              [
                { id: "on-demand", label: "按需激活（推荐）" },
                { id: "always", label: "常驻上下文" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={busy}
                onClick={() => setDraft((prev) => ({ ...prev, activation: opt.id }))}
                className={cn(
                  "rounded-md px-2.5 py-0.5 font-medium transition-colors",
                  draft.activation === opt.id
                    ? "bg-white text-zinc-900 shadow-card"
                    : "text-zinc-500 hover:text-zinc-900",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {draft.activation === "on-demand" && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-zinc-600">按需触发关键词</label>
                <span className="text-[10.5px] text-zinc-400 tabular-nums">
                  {parsedKeywords.length}/16
                </span>
              </div>
              <input
                type="text"
                value={draft.keywordsText}
                disabled={busy}
                placeholder="逗号或空格分隔（如 sql, 迁移, index）"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, keywordsText: event.target.value }))
                }
                className={cn(
                  "field h-8 w-full bg-zinc-50/70 px-2.5 text-[11.5px] text-zinc-900 placeholder:text-zinc-400 focus:bg-white",
                  fieldError("keywordsText") && "border-rose-300",
                )}
              />
              {fieldError("keywordsText") && (
                <div className="text-[10.5px] text-rose-600">{fieldError("keywordsText")}</div>
              )}
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-600">
                关联斜杠触发词（可选）
              </label>
              <input
                type="text"
                value={draft.slashTriggersText}
                disabled={busy}
                placeholder="如 sql-audit, db-check"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, slashTriggersText: event.target.value }))
                }
                className={cn(
                  "field h-8 w-full bg-zinc-50/70 px-2.5 font-mono text-[11.5px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400 focus:bg-white",
                  fieldError("slashTriggersText") && "border-rose-300",
                )}
              />
              {fieldError("slashTriggersText") && (
                <div className="text-[10.5px] text-rose-600">
                  {fieldError("slashTriggersText")}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-medium text-zinc-600">
              规则正文 Markdown{draft.hasSkill ? " *" : "（可选）"}
            </label>
            <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
              {draft.ruleMarkdown.trim().length} 字
            </span>
          </div>
          <textarea
            rows={6}
            value={draft.ruleMarkdown}
            disabled={busy}
            spellCheck={false}
            onChange={(event) =>
              setDraft((prev) => ({ ...prev, ruleMarkdown: event.target.value }))
            }
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !busy) {
                event.preventDefault();
                void handleSave();
              }
            }}
            placeholder="# 规则清单&#10;- 写下可执行、可验证的团队工程约束…"
            className={cn(
              "field w-full resize-y bg-zinc-50/70 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-zinc-800 placeholder:font-sans placeholder:text-zinc-400 focus:bg-white",
              fieldError("ruleMarkdown") && "border-rose-300",
            )}
          />
          {fieldError("ruleMarkdown") && (
            <div className="text-[10.5px] text-rose-600">{fieldError("ruleMarkdown")}</div>
          )}
        </div>
      </div>

      {/* Row 4: Primary Slash Command */}
      <div className="space-y-2 rounded-lg border border-zinc-200/75 bg-white p-3">
        <div className="text-[11.5px] font-medium text-zinc-800">
          主快捷斜杠指令（可选）
          {extraSlashCount > 0 && (
            <span className="ml-1.5 font-normal text-zinc-400">
              （其余 {extraSlashCount} 条指令自动保留）
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <input
              type="text"
              value={draft.slashTrigger}
              disabled={busy}
              maxLength={64}
              placeholder="触发词（不含 /，如 sql-audit）"
              onChange={(event) =>
                setDraft((prev) => ({
                  ...prev,
                  slashTrigger: event.target.value.replace(/^\/+/, ""),
                }))
              }
              className={cn(
                "field h-8 w-full bg-zinc-50/70 px-2.5 font-mono text-[11.5px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400 focus:bg-white",
                fieldError("slashTrigger") && "border-rose-300",
              )}
            />
            {fieldError("slashTrigger") && (
              <div className="text-[10.5px] text-rose-600">{fieldError("slashTrigger")}</div>
            )}
          </div>
          <input
            type="text"
            value={draft.slashLabel}
            disabled={busy}
            maxLength={80}
            placeholder="菜单展示标题（可选）"
            onChange={(event) =>
              setDraft((prev) => ({ ...prev, slashLabel: event.target.value }))
            }
            className="field h-8 w-full bg-zinc-50/70 px-2.5 text-[11.5px] text-zinc-900 placeholder:text-zinc-400 focus:bg-white"
          />
        </div>
        <textarea
          rows={2}
          value={draft.slashTemplate}
          disabled={busy}
          maxLength={8000}
          placeholder="选中该快捷指令后自动展开的提示词模板…"
          onChange={(event) =>
            setDraft((prev) => ({ ...prev, slashTemplate: event.target.value }))
          }
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !busy) {
              event.preventDefault();
              void handleSave();
            }
          }}
          className={cn(
            "field w-full resize-y bg-zinc-50/70 px-2.5 py-1.5 text-[11.5px] leading-relaxed text-zinc-800 placeholder:text-zinc-400 focus:bg-white",
            fieldError("slashTemplate") && "border-rose-300",
          )}
        />
        {fieldError("slashTemplate") && (
          <div className="text-[10.5px] text-rose-600">{fieldError("slashTemplate")}</div>
        )}
      </div>

      {/* Live Manifest Validation Errors */}
      {submittedOnce && validation.manifestErrors.length > 0 && (
        <div
          role="alert"
          className="space-y-0.5 rounded-lg border border-rose-200/80 bg-rose-50/85 px-3 py-2 text-[11px] text-rose-700"
        >
          <div className="font-medium">清单校验未通过：</div>
          {validation.manifestErrors.slice(0, 4).map((err) => (
            <div key={err}>• {err}</div>
          ))}
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/65 pt-2.5">
        <span className="text-[11px] text-zinc-400">
          {validation.ok ? "校验通过 · 保存后立即热重载生效（⌘↵）" : "修正高亮字段后即可保存"}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleReset}
            className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
          >
            重置
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg px-2.5 py-1 text-[11.5px] font-medium text-zinc-500 transition-colors hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1 text-[11.5px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            <span>保存更改</span>
          </button>
        </div>
      </div>
    </div>
  );
});

export const PluginLibraryModal = memo(function PluginLibraryModal({
  open,
  snapshot,
  workspacePath,
  workspaceName,
  loading = false,
  initialTab = "installed",
  onClose,
  onSnapshotChange,
  onRefresh,
  onInsertSlashCommand,
}: PluginLibraryModalProps) {
  const presence = useAnimatedPresence(open, 150);
  const [activeTab, setActiveTab] = useState<PluginLibraryTab>(initialTab);
  const [banner, setBanner] = useState<InlineBanner | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [mutatingKey, setMutatingKey] = useState<string | null>(null);

  // Tab 1: Installed state
  const [installedQuery, setInstalledQuery] = useState("");
  const deferredInstalledQuery = useDeferredValue(installedQuery);
  const [installedScope, setInstalledScope] = useState<InstalledScopeFilter>("all");
  const [expandedSettingsKeys, setExpandedSettingsKeys] = useState<Record<string, boolean>>({});
  const [expandedDetailsKeys, setExpandedDetailsKeys] = useState<Record<string, boolean>>({});
  const [expandedEditorKeys, setExpandedEditorKeys] = useState<Record<string, boolean>>({});
  const [editingSourcesByKey, setEditingSourcesByKey] = useState<
    Record<string, { manifest: PluginManifest; files: PluginMarketplaceFile[] }>
  >({});
  const [confirmUninstallKey, setConfirmUninstallKey] = useState<string | null>(null);
  const [savedPluginKey, setSavedPluginKey] = useState<string | null>(null);
  const [loadErrorsOpen, setLoadErrorsOpen] = useState(true);

  // Tab 2: Marketplace & Registries state
  const [marketQuery, setMarketQuery] = useState("");
  const deferredMarketQuery = useDeferredValue(marketQuery);
  const [marketCategory, setMarketCategory] = useState<MarketplaceCategoryFilter>("all");
  const [marketExtension, setMarketExtension] = useState<MarketplaceExtensionFilter>("all");
  const [marketInstallStatus, setMarketInstallStatus] =
    useState<MarketplaceInstallStatusFilter>("all");
  const [marketVisibleCount, setMarketVisibleCount] = useState(MARKETPLACE_PAGE_SIZE);
  const [expandedSections, setExpandedSections] = useState<Partial<Record<MarketplaceSection, boolean>>>({});
  const [installScope, setInstallScope] = useState<PluginScope>("global");
  const [bundlesPanelOpen, setBundlesPanelOpen] = useState(false);
  const [bundleInstallProgress, setBundleInstallProgress] = useState<{
    bundleId: string;
    current: number;
    total: number;
  } | null>(null);
  const [expandedMarketPreviewKeys, setExpandedMarketPreviewKeys] = useState<
    Record<string, boolean>
  >({});
  const [registryPanelOpen, setRegistryPanelOpen] = useState(false);
  const [registryNameDraft, setRegistryNameDraft] = useState("");
  const [registryUrlDraft, setRegistryUrlDraft] = useState("");
  const [refreshingRegistries, setRefreshingRegistries] = useState(false);

  // Tab 3: External import, Custom Skill Wizard, JSON Import & SDK template state
  const [importScope, setImportScope] = useState<PluginScope>("global");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [jsonImportOpen, setJsonImportOpen] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);
  const [copiedTemplate, setCopiedTemplate] = useState(false);
  const [copiedBannerJson, setCopiedBannerJson] = useState(false);
  const [probingAdapterKeys, setProbingAdapterKeys] = useState<Record<string, boolean>>({});
  const [adapterProbeResults, setAdapterProbeResults] = useState<
    Record<string, ProbeExternalAdapterResult>
  >({});
  const [dirtyFormKeys, setDirtyFormKeys] = useState<Record<string, boolean>>({});
  const [confirmDiscardClose, setConfirmDiscardClose] = useState(false);

  const mountedRef = useRef(true);
  const wasOpenRef = useRef(false);
  const inFlightActionRef = useRef(false);
  const actionSeqRef = useRef(0);
  const workspaceEpochRef = useRef(0);
  const probeEpochRef = useRef(0);
  const probingAdapterKeysRef = useRef<Record<string, boolean>>({});
  const copiedTimerRef = useRef<number | null>(null);
  const copiedBannerTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  const hasUnsavedEdits = useMemo(
    () => Object.values(dirtyFormKeys).some(Boolean),
    [dirtyFormKeys],
  );
  const hasUnsavedEditsRef = useRef(hasUnsavedEdits);
  hasUnsavedEditsRef.current = hasUnsavedEdits;
  const confirmDiscardCloseRef = useRef(confirmDiscardClose);
  confirmDiscardCloseRef.current = confirmDiscardClose;

  useEffect(() => {
    if (!hasUnsavedEdits && confirmDiscardClose) {
      setConfirmDiscardClose(false);
    }
  }, [hasUnsavedEdits, confirmDiscardClose]);

  const handleDirtyFormChange = useCallback((formKey: string, dirty: boolean) => {
    setDirtyFormKeys((prev) => {
      const current = Boolean(prev[formKey]);
      if (current === dirty) return prev;
      if (!dirty) {
        const next = { ...prev };
        delete next[formKey];
        return next;
      }
      return { ...prev, [formKey]: true };
    });
  }, []);

  // Sliding 3-tab pill measurement
  const tabStripRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Partial<Record<PluginLibraryTab, HTMLButtonElement | null>>>({});
  const [tabPill, setTabPill] = useState<{
    left: number;
    width: number;
    animated: boolean;
  } | null>(null);

  const busy = rescanning || importingLocal || refreshingRegistries || mutatingKey !== null;

  const handleRequestClose = useCallback(
    (source: "escape" | "backdrop" | "button") => {
      const action = resolvePluginModalCloseAction({
        busy: busy || inFlightActionRef.current,
        hasUnsavedEdits: hasUnsavedEditsRef.current,
        confirmOpen: confirmDiscardCloseRef.current,
        source,
      });
      if (action === "close") {
        setConfirmDiscardClose(false);
        onClose();
      } else if (action === "confirm") {
        setConfirmDiscardClose(true);
      } else if (action === "dismiss-confirm") {
        setConfirmDiscardClose(false);
      }
    },
    [busy, onClose],
  );

  const handleForceClose = useCallback(() => {
    setConfirmDiscardClose(false);
    setDirtyFormKeys({});
    onClose();
  }, [onClose]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      workspaceEpochRef.current += 1;
      probeEpochRef.current += 1;
      invalidateSingleFlightSeq(inFlightActionRef, actionSeqRef);
      probingAdapterKeysRef.current = {};
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      if (copiedBannerTimerRef.current !== null) {
        window.clearTimeout(copiedBannerTimerRef.current);
        copiedBannerTimerRef.current = null;
      }
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);

  // Reset transient confirmations & refresh snapshot whenever modal opens
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      probeEpochRef.current += 1;
      probingAdapterKeysRef.current = {};
      setEditingSourcesByKey({});
      setExpandedEditorKeys({});
      setDirtyFormKeys({});
      setConfirmDiscardClose(false);
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      probeEpochRef.current += 1;
      probingAdapterKeysRef.current = {};
      setActiveTab(initialTab);
      setConfirmUninstallKey(null);
      setEditingSourcesByKey({});
      setExpandedEditorKeys({});
      setDirtyFormKeys({});
      setConfirmDiscardClose(false);
      setAdapterProbeResults({});
      setProbingAdapterKeys({});
      setBanner(null);
      setCopiedBannerJson(false);
      if (!workspacePath) {
        setInstalledScope("all");
        setInstallScope("global");
        setImportScope("global");
      }
      void onRefresh();
    }
  }, [open, workspacePath, initialTab, onRefresh]);

  // Reset workspace/probe epochs, in-flight locks, editor sources & workspace-only filters when workspacePath changes
  useEffect(() => {
    workspaceEpochRef.current += 1;
    probeEpochRef.current += 1;
    invalidateSingleFlightSeq(inFlightActionRef, actionSeqRef);
    probingAdapterKeysRef.current = {};
    setRescanning(false);
    setRefreshingRegistries(false);
    setImportingLocal(false);
    setMutatingKey(null);
    setBundleInstallProgress(null);
    setEditingSourcesByKey({});
    setExpandedEditorKeys({});
    setDirtyFormKeys({});
    setConfirmDiscardClose(false);
    setAdapterProbeResults({});
    setProbingAdapterKeys({});
    if (!workspacePath) {
      setInstalledScope((prev) => (prev === "workspace" ? "all" : prev));
      setInstallScope((prev) => (prev === "workspace" ? "global" : prev));
      setImportScope((prev) => (prev === "workspace" ? "global" : prev));
    }
  }, [workspacePath]);

  // Escape to close (guarded against IME composition, active mutations, and unsaved form drafts)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) {
        event.preventDefault();
        handleRequestClose("escape");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, handleRequestClose]);

  const installedPlugins = snapshot?.installed ?? [];
  const loadErrors = snapshot?.loadErrors ?? [];
  const marketplaceEntries = snapshot?.marketplace ?? [];
  const registries = snapshot?.registries ?? [];
  const declaredExternalAdapters = snapshot?.declaredExternalAdapters ?? [];

  const activeInstalledCount = useMemo(
    () => installedPlugins.filter((plugin) => !plugin.shadowedByWorkspace).length,
    [installedPlugins],
  );

  const measureTabPill = useCallback(() => {
    const activeBtn = tabButtonRefs.current[activeTab];
    if (!activeBtn) return;
    const nextLeft = activeBtn.offsetLeft;
    const nextWidth = activeBtn.offsetWidth;
    if (nextWidth <= 0) return;
    setTabPill((prev) => {
      if (prev && prev.left === nextLeft && prev.width === nextWidth) return prev;
      return { left: nextLeft, width: nextWidth, animated: Boolean(prev) };
    });
  }, [activeTab]);

  useLayoutEffect(() => {
    if (!presence.mounted) {
      setTabPill(null);
      return;
    }
    measureTabPill();
  }, [presence.mounted, measureTabPill, activeInstalledCount]);

  useEffect(() => {
    const strip = tabStripRef.current;
    if (!presence.mounted || !strip || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureTabPill());
    ro.observe(strip);
    return () => ro.disconnect();
  }, [presence.mounted, measureTabPill]);

  const filteredInstalled = useMemo(
    () =>
      filterInstalledPlugins(installedPlugins, {
        query: deferredInstalledQuery,
        scope: installedScope,
      }),
    [installedPlugins, deferredInstalledQuery, installedScope],
  );

  const ruleBudgetView = useMemo(() => formatPluginRuleBudget(snapshot), [snapshot]);

  const availableMarketCategories = useMemo(
    () => getAvailableMarketplaceCategories(marketplaceEntries),
    [marketplaceEntries],
  );

  useEffect(() => {
    if (
      marketCategory !== "all" &&
      !availableMarketCategories.some((bucket) => bucket.category === marketCategory)
    ) {
      setMarketCategory("all");
    }
  }, [marketCategory, availableMarketCategories]);

  const installedScopesByPluginId = useMemo(
    () => buildInstalledScopesByPluginId(installedPlugins),
    [installedPlugins],
  );
  const installedPluginIdSet = useMemo(
    () => new Set(installedScopesByPluginId.keys()),
    [installedScopesByPluginId],
  );

  const filteredMarketplace = useMemo(
    () =>
      filterMarketplaceEntries(marketplaceEntries, {
        query: deferredMarketQuery,
        extensionPoint: marketExtension,
        category: marketCategory,
        installStatus: marketInstallStatus,
        installedPluginIds: installedPluginIdSet,
      }),
    [
      marketplaceEntries,
      deferredMarketQuery,
      marketExtension,
      marketCategory,
      marketInstallStatus,
      installedPluginIdSet,
    ],
  );

  useEffect(() => {
    setMarketVisibleCount(MARKETPLACE_PAGE_SIZE);
  }, [deferredMarketQuery, marketCategory, marketExtension, marketInstallStatus]);

  const hasActiveMarketFilters = Boolean(
    deferredMarketQuery.trim() ||
      marketCategory !== "all" ||
      marketExtension !== "all" ||
      marketInstallStatus !== "all",
  );

  const marketplaceView = useMemo(
    () => buildMarketplaceView(filteredMarketplace, {
      filtering: hasActiveMarketFilters,
      expanded: expandedSections,
      limit: marketVisibleCount,
    }),
    [filteredMarketplace, hasActiveMarketFilters, expandedSections, marketVisibleCount],
  );

  const handleResetMarketFilters = useCallback(() => {
    setMarketQuery("");
    setMarketCategory("all");
    setMarketExtension("all");
    setMarketInstallStatus("all");
  }, []);

  const resolvedStarterBundles = useMemo(
    () =>
      resolveStarterBundles(
        PLUGIN_STARTER_BUNDLES,
        marketplaceEntries,
        installedPlugins,
        installScope,
      ),
    [marketplaceEntries, installedPlugins, installScope],
  );

  const starterBundlesMissingTotal = useMemo(
    () =>
      resolvedStarterBundles.reduce(
        (sum, bundle) => sum + (bundle.allInstalled ? 0 : 1),
        0,
      ),
    [resolvedStarterBundles],
  );

  const manifestTemplate = useMemo(
    () => snapshot?.manifestTemplate || createPluginManifestTemplate(),
    [snapshot?.manifestTemplate],
  );

  const handleRescan = async () => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    setRescanning(true);
    setBanner(null);
    try {
      const next = await api.pluginsRescan(targetWorkspacePath);
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(next);
      setBanner({
        tone: "info",
        message: `已完成插件扫描：发现 ${next.installed.filter((p) => !p.shadowedByWorkspace).length} 个已安装插件${next.loadErrors.length > 0 ? `，${next.loadErrors.length} 个目录存在清单错误` : ""}。`,
      });
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "重新扫描插件失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setRescanning(false);
      }
    }
  };

  const handleTogglePlugin = async (plugin: InstalledPluginRecord) => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    const recordKey = getPluginRecordKey(plugin);
    setMutatingKey(recordKey);
    setBanner(null);
    try {
      const res = await api.pluginsToggle({
        pluginId: plugin.id,
        enabled: !plugin.enabled,
        workspacePath: targetWorkspacePath,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(res.snapshot);
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "切换插件状态失败。" });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "切换插件状态失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleSavePluginSettings = useCallback(
    async (
      plugin: InstalledPluginRecord,
      draft: PluginSettingsDraft,
    ): Promise<PluginSettingsMap | null> => {
      const api = window.orchestrator;
      if (!api) return null;
      const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
      if (seq === null) return null;
      const epoch = workspaceEpochRef.current;
      const targetWorkspacePath = workspacePath;
      const schema = plugin.manifest.settingsSchema ?? [];
      const payload = buildPluginSettingsPayload(schema, draft);
      const recordKey = getPluginRecordKey(plugin);
      setMutatingKey(recordKey);
      setBanner(null);
      try {
        const res = await api.pluginsUpdateSettings({
          pluginId: plugin.id,
          settings: payload,
          workspacePath: targetWorkspacePath,
        });
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return null;
        onSnapshotChange(res.snapshot);
        if (!res.ok) {
          setBanner({ tone: "error", message: res.error ?? "保存插件配置失败。" });
          return null;
        }
        setSavedPluginKey(recordKey);
        if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) setSavedPluginKey(null);
          savedTimerRef.current = null;
        }, 1800);
        const updatedRecord =
          res.snapshot.installed.find((p) => p.id === plugin.id && p.scope === plugin.scope) ??
          res.snapshot.installed.find((p) => p.id === plugin.id);
        return updatedRecord?.settings ?? {};
      } catch (error) {
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return null;
        setBanner({ tone: "error", message: getErrorMessage(error, "保存插件配置失败。") });
        return null;
      } finally {
        if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
          setMutatingKey(null);
        }
      }
    },
    [workspacePath, onSnapshotChange],
  );

  const handleUninstallPlugin = async (plugin: InstalledPluginRecord) => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    const recordKey = getPluginRecordKey(plugin);
    setMutatingKey(recordKey);
    setBanner(null);
    try {
      const res = await api.pluginsUninstall({
        pluginId: plugin.id,
        scope: plugin.scope,
        workspacePath: targetWorkspacePath,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(res.snapshot);
      setConfirmUninstallKey(null);
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "卸载插件失败。" });
      } else {
        setBanner({
          tone: "success",
          message: `已卸载${PLUGIN_SCOPE_LABELS[plugin.scope]}插件「${plugin.manifest.name}」。`,
        });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "卸载插件失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleOpenPluginDir = async (scope: PluginScope, pluginId?: string) => {
    const api = window.orchestrator;
    if (!api) return;
    const epoch = workspaceEpochRef.current;
    try {
      const res = await api.pluginsOpenDir({ scope, pluginId, workspacePath });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "打开插件目录失败。" });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "打开插件目录失败。") });
    }
  };

  const handleExportPlugin = async (plugin: InstalledPluginRecord) => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    const recordKey = getPluginRecordKey(plugin);
    setMutatingKey(`export:${recordKey}`);
    setBanner(null);
    setCopiedBannerJson(false);
    try {
      const res = await api.pluginsExport({
        pluginId: plugin.id,
        scope: plugin.scope,
        workspacePath: targetWorkspacePath,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      if (!res.ok || !res.bundleJson) {
        setBanner({ tone: "error", message: res.error ?? "导出插件失败。" });
        return;
      }
      const safeFilename = res.filename || `${plugin.id}.orchestrator-plugin.json`;
      triggerJsonFileDownload(safeFilename, res.bundleJson);
      setBanner({
        tone: "success",
        message: `已导出 ${safeFilename}（不含本地配置与密钥）`,
        copyText: res.bundleJson,
        copyLabel: "复制 JSON",
      });
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "导出插件失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleCopyBannerText = async (text: string) => {
    const ok = await copyToClipboard(text);
    if (!ok || !mountedRef.current) return;
    setCopiedBannerJson(true);
    if (copiedBannerTimerRef.current !== null) {
      window.clearTimeout(copiedBannerTimerRef.current);
    }
    copiedBannerTimerRef.current = window.setTimeout(() => {
      copiedBannerTimerRef.current = null;
      if (mountedRef.current) setCopiedBannerJson(false);
    }, 1800);
  };

  const handleToggleEditPlugin = async (plugin: InstalledPluginRecord) => {
    const recordKey = getPluginRecordKey(plugin);
    if (expandedEditorKeys[recordKey]) {
      setExpandedEditorKeys((prev) => ({ ...prev, [recordKey]: false }));
      return;
    }
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    setMutatingKey(`read-source:${recordKey}`);
    setBanner(null);
    setCopiedBannerJson(false);
    try {
      const res = await api.pluginsReadSource({
        pluginId: plugin.id,
        scope: plugin.scope,
        ...(plugin.scope === "workspace" && targetWorkspacePath
          ? { workspacePath: targetWorkspacePath }
          : {}),
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      if (!res.ok || !res.manifest) {
        setBanner({ tone: "error", message: res.error ?? "读取插件源码失败。" });
        return;
      }
      setEditingSourcesByKey((prev) => ({
        ...prev,
        [recordKey]: { manifest: res.manifest!, files: res.files ?? [] },
      }));
      setExpandedEditorKeys((prev) => ({ ...prev, [recordKey]: true }));
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "读取插件源码失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleSaveEditedPlugin = useCallback(
    async (
      plugin: InstalledPluginRecord,
      nextManifest: PluginManifest,
      nextFiles: PluginMarketplaceFile[],
    ): Promise<boolean> => {
      const api = window.orchestrator;
      if (!api) return false;
      const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
      if (seq === null) return false;
      const epoch = workspaceEpochRef.current;
      const targetWorkspacePath = workspacePath;
      const recordKey = getPluginRecordKey(plugin);
      setMutatingKey(`edit-save:${recordKey}`);
      setBanner(null);
      setCopiedBannerJson(false);
      try {
        const res = await api.pluginsCreateLocal({
          manifest: nextManifest,
          ...(nextFiles.length > 0 ? { files: nextFiles } : {}),
          scope: plugin.scope,
          ...(plugin.scope === "workspace" && targetWorkspacePath
            ? { workspacePath: targetWorkspacePath }
            : {}),
          overwrite: true,
        });
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return false;
        onSnapshotChange(res.snapshot);
        if (!res.ok) {
          setBanner({ tone: "error", message: res.error ?? "保存插件更改失败。" });
          return false;
        }
        setEditingSourcesByKey((prev) => ({
          ...prev,
          [recordKey]: { manifest: nextManifest, files: nextFiles },
        }));
        setExpandedEditorKeys((prev) => ({ ...prev, [recordKey]: false }));
        setBanner({
          tone: "success",
          message: `已保存「${res.plugin?.manifest.name ?? nextManifest.name}」更改并热生效。`,
        });
        return true;
      } catch (error) {
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return false;
        setBanner({ tone: "error", message: getErrorMessage(error, "保存插件更改失败。") });
        return false;
      } finally {
        if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
          setMutatingKey(null);
        }
      }
    },
    [onSnapshotChange, workspacePath],
  );

  const handleProbeExternalAdapter = async (item: DeclaredExternalAdapterRecord) => {
    const api = window.orchestrator;
    const adapterKey = `${item.scope}:${item.pluginId}:${item.declaration.id}`;
    if (!api || probingAdapterKeysRef.current[adapterKey]) return;
    const probeEpoch = probeEpochRef.current;
    probingAdapterKeysRef.current[adapterKey] = true;
    setProbingAdapterKeys((prev) => ({ ...prev, [adapterKey]: true }));
    try {
      const res = await api.pluginsProbeExternalAdapter({
        pluginId: item.pluginId,
        adapterId: item.declaration.id,
        scope: item.scope,
        ...(item.scope === "workspace" && workspacePath ? { workspacePath } : {}),
      });
      if (!mountedRef.current || probeEpochRef.current !== probeEpoch) return;
      setAdapterProbeResults((prev) => ({ ...prev, [adapterKey]: res }));
    } catch (error) {
      if (!mountedRef.current || probeEpochRef.current !== probeEpoch) return;
      const errMsg = getErrorMessage(error, "探测连通性失败。");
      setAdapterProbeResults((prev) => ({
        ...prev,
        [adapterKey]: {
          ok: false,
          reachable: false,
          protocol: item.declaration.protocol,
          latencyMs: 0,
          detail: errMsg,
          error: errMsg,
        },
      }));
    } finally {
      if (probeEpochRef.current === probeEpoch) {
        delete probingAdapterKeysRef.current[adapterKey];
        if (mountedRef.current) {
          setProbingAdapterKeys((prev) => {
            if (!prev[adapterKey]) return prev;
            const next = { ...prev };
            delete next[adapterKey];
            return next;
          });
        }
      }
    }
  };

  const handleInstallMarketplace = async (entry: PluginMarketplaceEntry) => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetScope = installScope;
    const targetWorkspacePath = workspacePath;
    const entryKey = getMarketplaceEntryKey(entry);
    setMutatingKey(entryKey);
    setBanner(null);
    try {
      const res = await api.pluginsInstallMarketplace({
        pluginId: entry.id,
        scope: targetScope,
        workspacePath: targetWorkspacePath,
        registryId: entry.registryId,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(res.snapshot);
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "安装插件失败。" });
      } else {
        setBanner({
          tone: "success",
          message: `已安装「${entry.name}」到${PLUGIN_SCOPE_LABELS[targetScope]}插件目录并立即生效。`,
          actionTab: "installed",
          actionLabel: "去管理",
        });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "安装插件失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleInstallStarterBundle = async (bundle: ResolvedStarterBundle) => {
    const api = window.orchestrator;
    if (!api || bundle.missingEntries.length === 0) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetScope = installScope;
    const targetWorkspacePath = workspacePath;
    const queue = [...bundle.missingEntries];
    setMutatingKey(`bundle:${bundle.id}`);
    setBundleInstallProgress({ bundleId: bundle.id, current: 0, total: queue.length });
    setBanner(null);

    const installedNames: string[] = [];
    const failedItems: Array<{ name: string; error: string }> = [];

    try {
      for (let i = 0; i < queue.length; i += 1) {
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) break;
        const entry = queue[i];
        setBundleInstallProgress({ bundleId: bundle.id, current: i + 1, total: queue.length });
        try {
          const res = await api.pluginsInstallMarketplace({
            pluginId: entry.id,
            scope: targetScope,
            workspacePath: targetWorkspacePath,
            registryId: entry.registryId,
          });
          if (!mountedRef.current || workspaceEpochRef.current !== epoch) break;
          onSnapshotChange(res.snapshot);
          if (res.ok) {
            installedNames.push(entry.name);
          } else {
            failedItems.push({ name: entry.name, error: res.error ?? "安装失败" });
          }
        } catch (error) {
          if (!mountedRef.current || workspaceEpochRef.current !== epoch) break;
          failedItems.push({
            name: entry.name,
            error: getErrorMessage(error, "安装失败"),
          });
        }
      }

      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      if (failedItems.length === 0 && installedNames.length > 0) {
        setBanner({
          tone: "success",
          message: `已安装「${bundle.name}」组合包（新增 ${installedNames.length} 项到${PLUGIN_SCOPE_LABELS[targetScope]}目录并立即生效）。`,
          actionTab: "installed",
          actionLabel: "去管理",
        });
      } else if (installedNames.length > 0 && failedItems.length > 0) {
        setBanner({
          tone: "error",
          message: `「${bundle.name}」已安装 ${installedNames.length} 项，${failedItems.length} 项失败（${failedItems[0].name}：${failedItems[0].error}）。`,
          actionTab: "installed",
          actionLabel: "查看已安装",
        });
      } else if (failedItems.length > 0) {
        setBanner({
          tone: "error",
          message: `安装「${bundle.name}」失败：${failedItems[0].name}（${failedItems[0].error}）。`,
        });
      }
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setBundleInstallProgress(null);
        setMutatingKey(null);
      }
    }
  };

  const handleAddRegistry = async () => {
    const api = window.orchestrator;
    if (!api || inFlightActionRef.current) return;
    const url = registryUrlDraft.trim();
    if (!url) {
      setBanner({ tone: "error", message: "请输入远程插件源 URL（支持 https:// 或本机回环地址）。" });
      return;
    }
    if (!isSafePluginUrl(url)) {
      setBanner({
        tone: "error",
        message: "无效的插件源 URL：仅支持 https:// 或本机 localhost / 127.0.0.1 地址。",
      });
      return;
    }
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    setMutatingKey("registry:add");
    setBanner(null);
    try {
      const res = await api.pluginsAddRegistry({
        name: registryNameDraft.trim() || undefined,
        url,
        workspacePath: targetWorkspacePath,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(res.snapshot);
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "添加远程插件源失败。" });
      } else {
        setRegistryNameDraft("");
        setRegistryUrlDraft("");
        if (res.fetchError) {
          setBanner({
            tone: "info",
            message: `已保存插件源「${res.registry?.name ?? url}」，但首次拉取失败：${res.fetchError}`,
          });
        } else {
          setBanner({
            tone: "success",
            message: `已添加并同步远程插件源「${res.registry?.name ?? url}」。`,
          });
        }
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "添加远程插件源失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleRemoveRegistry = async (registryId: string, registryName: string) => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    setMutatingKey(`registry:${registryId}`);
    setBanner(null);
    try {
      const res = await api.pluginsRemoveRegistry({
        registryId,
        workspacePath: targetWorkspacePath,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(res.snapshot);
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "移除远程插件源失败。" });
      } else {
        setBanner({ tone: "info", message: `已移除远程插件源「${registryName}」。` });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "移除远程插件源失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setMutatingKey(null);
      }
    }
  };

  const handleRefreshRegistries = async () => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetWorkspacePath = workspacePath;
    setRefreshingRegistries(true);
    setBanner(null);
    try {
      const res = await api.pluginsRefreshRegistries(targetWorkspacePath);
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      onSnapshotChange(res.snapshot);
      if (res.errors.length > 0) {
        setBanner({
          tone: "error",
          message: `部分远程插件源同步失败（${res.errors.length} 个）：${res.errors[0].error}`,
        });
      } else {
        setBanner({ tone: "success", message: "远程插件源已全部同步更新。" });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "刷新远程插件源失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setRefreshingRegistries(false);
      }
    }
  };

  const handlePickAndImport = async () => {
    const api = window.orchestrator;
    if (!api) return;
    const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
    if (seq === null) return;
    const epoch = workspaceEpochRef.current;
    const targetScope = importScope;
    const targetWorkspacePath = workspacePath;
    setImportingLocal(true);
    setBanner(null);
    try {
      const res = await api.pluginsPickAndImport({
        scope: targetScope,
        workspacePath: targetWorkspacePath,
      });
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      if (res.canceled) return;
      onSnapshotChange(res.snapshot);
      if (!res.ok) {
        setBanner({ tone: "error", message: res.error ?? "导入本地插件目录失败。" });
      } else {
        setBanner({
          tone: "success",
          message: `已导入本地插件「${res.plugin?.manifest.name ?? "新插件"}」到${PLUGIN_SCOPE_LABELS[targetScope]}目录。`,
          actionTab: "installed",
          actionLabel: "查看已安装",
        });
      }
    } catch (error) {
      if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
      setBanner({ tone: "error", message: getErrorMessage(error, "导入本地插件目录失败。") });
    } finally {
      if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
        setImportingLocal(false);
      }
    }
  };

  const handleCreateCustomSkill = useCallback(
    async (input: CreateLocalPluginInput): Promise<boolean> => {
      const api = window.orchestrator;
      if (!api) return false;
      const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
      if (seq === null) return false;
      const epoch = workspaceEpochRef.current;
      setMutatingKey("custom-skill:create");
      setBanner(null);
      try {
        const res = await api.pluginsCreateLocal(input);
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return false;
        onSnapshotChange(res.snapshot);
        if (!res.ok) {
          setBanner({ tone: "error", message: res.error ?? "创建自定义 Skill 失败。" });
          return false;
        }
        setWizardOpen(false);
        setBanner({
          tone: "success",
          message: `已创建并启用自定义 Skill「${res.plugin?.manifest.name ?? input.manifest.name}」（${PLUGIN_SCOPE_LABELS[input.scope]}）。`,
          actionTab: "installed",
          actionLabel: "查看已安装",
        });
        return true;
      } catch (error) {
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return false;
        setBanner({ tone: "error", message: getErrorMessage(error, "创建自定义 Skill 失败。") });
        return false;
      } finally {
        if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
          setMutatingKey(null);
        }
      }
    },
    [onSnapshotChange],
  );

  const handleImportJsonEntries = useCallback(
    async (
      entries: readonly ImportablePluginEntry[],
      options: { scope: PluginScope; overwrite: boolean },
    ): Promise<boolean> => {
      const api = window.orchestrator;
      if (!api || entries.length === 0) return false;
      const seq = beginSingleFlightSeq(inFlightActionRef, actionSeqRef);
      if (seq === null) return false;
      const epoch = workspaceEpochRef.current;
      const targetWorkspacePath = workspacePath;
      setMutatingKey("json-import");
      setBanner(null);
      setCopiedBannerJson(false);

      const importedNames: string[] = [];
      const failedItems: Array<{ name: string; error: string }> = [];

      try {
        for (const entry of entries) {
          if (!mountedRef.current || workspaceEpochRef.current !== epoch) break;
          try {
            const res = await api.pluginsCreateLocal({
              manifest: entry.manifest,
              ...(entry.files.length > 0 ? { files: entry.files } : {}),
              scope: options.scope,
              ...(options.scope === "workspace" && targetWorkspacePath
                ? { workspacePath: targetWorkspacePath }
                : {}),
              overwrite: options.overwrite,
            });
            if (!mountedRef.current || workspaceEpochRef.current !== epoch) break;
            onSnapshotChange(res.snapshot);
            if (res.ok) {
              importedNames.push(res.plugin?.manifest.name ?? entry.manifest.name);
            } else {
              failedItems.push({
                name: entry.manifest.name,
                error: res.error ?? "导入失败",
              });
            }
          } catch (error) {
            if (!mountedRef.current || workspaceEpochRef.current !== epoch) break;
            failedItems.push({
              name: entry.manifest.name,
              error: getErrorMessage(error, "导入失败"),
            });
          }
        }

        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return false;

        if (failedItems.length === 0 && importedNames.length > 0) {
          setJsonImportOpen(false);
          setBanner({
            tone: "success",
            message:
              importedNames.length === 1
                ? `已从分享 JSON 导入并启用「${importedNames[0]}」（${PLUGIN_SCOPE_LABELS[options.scope]}）。`
                : `已从分享 JSON 导入并启用 ${importedNames.length} 个插件到${PLUGIN_SCOPE_LABELS[options.scope]}目录。`,
            actionTab: "installed",
            actionLabel: "查看已安装",
          });
          return true;
        }

        if (importedNames.length > 0) {
          const firstFail = failedItems[0];
          setBanner({
            tone: "info",
            message: `部分导入完成：成功 ${importedNames.length} 个，失败 ${failedItems.length} 个（如「${firstFail.name}」：${firstFail.error}）。`,
            actionTab: "installed",
            actionLabel: "查看已安装",
          });
          return false;
        }

        const firstFail = failedItems[0];
        setBanner({
          tone: "error",
          message: firstFail
            ? `导入「${firstFail.name}」失败：${firstFail.error}`
            : "从分享 JSON 导入插件失败。",
        });
        return false;
      } finally {
        if (finishSingleFlightSeq(inFlightActionRef, actionSeqRef, seq) && mountedRef.current) {
          setMutatingKey(null);
        }
      }
    },
    [onSnapshotChange, workspacePath],
  );

  const handleCopyTemplate = async () => {
    const ok = await copyToClipboard(manifestTemplate);
    if (!mountedRef.current) return;
    if (!ok) {
      setBanner({ tone: "error", message: "复制失败，请手动选中清单内容复制。" });
      return;
    }
    setCopiedTemplate(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedTemplate(false);
      copiedTimerRef.current = null;
    }, 1800);
  };

  if (!presence.mounted) return null;

  return (
    <div
      onClick={() => handleRequestClose("backdrop")}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/28 p-6 backdrop-blur-[3px]",
        presence.stage === "enter"
          ? "animate-backdrop-in"
          : "pointer-events-none animate-backdrop-out",
      )}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="plugin-library-title"
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "gpu-layer flex h-[min(86vh,720px)] w-[min(94vw,920px)] flex-col overflow-hidden rounded-2xl border border-zinc-200/75 bg-white shadow-modal",
          presence.stage === "enter" ? "animate-modal-in" : "animate-modal-out",
        )}
      >
        {/* Minimalist Top Header with Sliding 3-Tab Pill */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <Puzzle className="h-3.5 w-3.5" />
            </div>
            <div className="flex min-w-0 items-baseline gap-2">
              <h2
                id="plugin-library-title"
                className="text-[15px] font-semibold tracking-[-0.015em] text-zinc-900"
              >
                插件库
              </h2>
              <span
                title={workspacePath || "当前未选中项目工作区，仅展示全局插件"}
                className="max-w-[200px] truncate rounded-md bg-zinc-100/90 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500"
              >
                {workspacePath && workspaceName ? `工作区 · ${workspaceName}` : "全局模式"}
              </span>
            </div>
          </div>

          {/* Sliding 3-Tab Switcher */}
          <div
            ref={tabStripRef}
            role="tablist"
            aria-label="插件库分区"
            className="relative inline-grid grid-cols-3 rounded-[10px] bg-zinc-100/90 p-0.5"
          >
            {tabPill && (
              <div
                aria-hidden="true"
                style={{
                  width: `${tabPill.width}px`,
                  transform: `translate3d(${tabPill.left}px, 0, 0)`,
                }}
                className={cn(
                  "workbench-tab-pill pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-[8px] bg-white shadow-card",
                  tabPill.animated &&
                    "transition-[transform,width] duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]",
                )}
              />
            )}
            {TABS.map((tab) => {
              const active = activeTab === tab;
              const label =
                tab === "installed" ? "已安装" : tab === "marketplace" ? "插件市场" : "外接插件";
              return (
                <button
                  key={tab}
                  ref={(el) => {
                    tabButtonRefs.current[tab] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab)}
                  className={cn(
                    "relative z-10 inline-flex items-center justify-center gap-1.5 rounded-[8px] px-3.5 py-1.5 text-[12px] font-medium transition-colors duration-150",
                    active ? "text-zinc-900" : "text-zinc-500 hover:text-zinc-900",
                  )}
                >
                  <span>{label}</span>
                  {tab === "installed" && activeInstalledCount > 0 && (
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0 text-[10px] tabular-nums",
                        active ? "bg-zinc-100 text-zinc-700" : "bg-zinc-200/70 text-zinc-500",
                      )}
                    >
                      {activeInstalledCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRescan()}
              title="重新扫描全局与当前工作区插件目录"
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1.5 text-[12px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", (rescanning || loading) && "animate-spin")} />
              <span>重新扫描</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleRequestClose("button")}
              aria-label="关闭插件库"
              title="关闭 (Esc)"
              className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Inline Non-Blocking Unsaved Modal-Edits Confirmation */}
        {confirmDiscardClose && hasUnsavedEdits && (
          <div
            role="alert"
            className="animate-fade-in flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-50/90 px-5 py-2.5 text-[12px] text-amber-900"
          >
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>当前表单存在未保存的编辑内容，关闭插件库将丢失这些更改。</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmDiscardClose(false)}
                className="rounded-md border border-amber-300/80 bg-white px-2.5 py-1 text-[11.5px] font-medium text-amber-900 transition hover:bg-amber-100/70"
              >
                继续编辑
              </button>
              <button
                type="button"
                onClick={handleForceClose}
                className="rounded-md bg-rose-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-card transition hover:bg-rose-700"
              >
                放弃并关闭
              </button>
            </div>
          </div>
        )}

        {/* Inline Dismissible Status / Error Banner */}
        {banner && (
          <div
            role={banner.tone === "error" ? "alert" : "status"}
            className={cn(
              "flex shrink-0 items-center justify-between gap-3 border-b px-5 py-2 text-[12px]",
              banner.tone === "error" && "border-rose-200/70 bg-rose-50/90 text-rose-700",
              banner.tone === "success" && "border-emerald-200/70 bg-emerald-50/85 text-emerald-700",
              banner.tone === "info" && "border-zinc-200/70 bg-zinc-50 text-zinc-600",
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              {banner.tone === "error" ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Check className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="truncate">{banner.message}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {banner.copyText && banner.copyLabel && (
                <button
                  type="button"
                  onClick={() => void handleCopyBannerText(banner.copyText!)}
                  className="inline-flex items-center gap-1 rounded-md bg-white/85 px-2 py-0.5 text-[11.5px] font-medium text-zinc-800 ring-1 ring-zinc-200/80 transition-colors hover:bg-white"
                >
                  {copiedBannerJson ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3 text-zinc-500" />
                  )}
                  <span>{copiedBannerJson ? "已复制" : banner.copyLabel}</span>
                </button>
              )}
              {banner.actionTab && banner.actionLabel && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab(banner.actionTab!);
                    setBanner(null);
                  }}
                  className="rounded-md bg-white/85 px-2 py-0.5 text-[11.5px] font-medium text-zinc-800 ring-1 ring-zinc-200/80 transition-colors hover:bg-white"
                >
                  {banner.actionLabel}
                </button>
              )}
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => {
                  setBanner(null);
                  setCopiedBannerJson(false);
                }}
                className="rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Tab Body */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-zinc-50/45 px-5 py-4">
          {/* TAB 1: INSTALLED PLUGINS */}
          {activeTab === "installed" && (
            <div className="animate-tab-in space-y-4">
              {/* Search & Scope Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="relative min-w-[220px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={installedQuery}
                    onChange={(event) => setInstalledQuery(event.target.value)}
                    placeholder="搜索已安装插件、/指令、技能或 MCP 服务…"
                    className="field h-9 w-full bg-white pr-8 pl-8.5 text-[12.5px] text-zinc-900 placeholder:text-zinc-400"
                  />
                  {installedQuery && (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setInstalledQuery("")}
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-white p-0.5 text-[12px]">
                  {(
                    [
                      { id: "all", label: "全部", disabled: false },
                      { id: "global", label: "全局", disabled: false },
                      {
                        id: "workspace",
                        label: "当前工作区",
                        disabled: !workspacePath,
                      },
                    ] as const
                  ).map((item) => {
                    const active = installedScope === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={item.disabled}
                        title={item.disabled ? "打开项目工作区后可筛选工作区插件" : undefined}
                        onClick={() => setInstalledScope(item.id)}
                        className={cn(
                          "rounded-md px-2.5 py-1 font-medium transition-colors",
                          active
                            ? "bg-zinc-900 text-white"
                            : "text-zinc-500 hover:text-zinc-900 disabled:opacity-40",
                        )}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Rule Context Budget Meter */}
              {ruleBudgetView &&
                (ruleBudgetView.activeAlwaysChars > 0 ||
                  ruleBudgetView.activeOnDemandCount > 0 ||
                  ruleBudgetView.truncatedCount > 0) && (
                  <div
                    className={cn(
                      "rounded-xl border px-3.5 py-2.5 text-[12px]",
                      ruleBudgetView.tone === "truncated"
                        ? "border-amber-200/80 bg-amber-50/70"
                        : "border-zinc-200/75 bg-white",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2 text-zinc-700">
                        <span className="font-medium text-zinc-800">规则上下文预算</span>
                        <span className="tabular-nums text-zinc-600">
                          常驻 {ruleBudgetView.activeAlwaysChars.toLocaleString("en-US")} /{" "}
                          {ruleBudgetView.maxTotalChars.toLocaleString("en-US")} 字
                        </span>
                        <span className="text-zinc-300">·</span>
                        <span className="tabular-nums text-zinc-500">
                          按需 {ruleBudgetView.activeOnDemandCount} 项（命中时注入）
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <div
                          aria-hidden="true"
                          className="h-1.5 w-24 overflow-hidden rounded-full bg-zinc-200/80"
                        >
                          <div
                            style={{ width: `${ruleBudgetView.usagePercent}%` }}
                            className={cn(
                              "h-full rounded-full transition-[width] duration-200",
                              ruleBudgetView.tone === "normal" ? "bg-zinc-900" : "bg-amber-500",
                            )}
                          />
                        </div>
                        <span
                          className={cn(
                            "text-[11px] font-medium tabular-nums",
                            ruleBudgetView.tone === "normal" ? "text-zinc-500" : "text-amber-700",
                          )}
                        >
                          {ruleBudgetView.usagePercent}%
                        </span>
                      </div>
                    </div>

                    {ruleBudgetView.truncatedCount > 0 && (
                      <div className="mt-1.5 flex items-start gap-1.5 text-[11.5px] text-amber-800">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                        <span>
                          常驻规则超出上限，以下插件可能被截断或跳过：
                          {ruleBudgetView.truncatedNames.join("、")}（建议将专项规则改为按需激活）。
                        </span>
                      </div>
                    )}
                  </div>
                )}

              {/* Load Errors Card */}
              {loadErrors.length > 0 && (
                <div className="rounded-xl border border-amber-200/80 bg-amber-50/70 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setLoadErrorsOpen((prev) => !prev)}
                      className="flex items-center gap-2 text-left text-[12.5px] font-medium text-amber-900"
                    >
                      {loadErrorsOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-amber-700" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-amber-700" />
                      )}
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                      <span>发现 {loadErrors.length} 个插件目录未能加载</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenPluginDir(
                          loadErrors[0].scope === "workspace" && workspacePath
                            ? "workspace"
                            : "global",
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-white/85 px-2 py-0.5 text-[11.5px] font-medium text-amber-900 ring-1 ring-amber-200/90 transition-colors hover:bg-white"
                    >
                      <FolderOpen className="h-3 w-3" />
                      <span>打开插件目录</span>
                    </button>
                  </div>
                  <CollapsibleSection open={loadErrorsOpen}>
                    <div className="mt-2.5 space-y-1.5">
                      {loadErrors.map((err, idx) => (
                        <div
                          key={`${err.scope}:${err.dirName}:${idx}`}
                          className="rounded-lg bg-white/85 px-3 py-2 text-[11.5px] text-amber-900 ring-1 ring-amber-200/60"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-medium">{err.dirName}</span>
                            <span className="rounded bg-amber-100/90 px-1.5 py-0 text-[10px] font-medium text-amber-800">
                              {PLUGIN_SCOPE_LABELS[err.scope]}
                            </span>
                          </div>
                          <div className="mt-0.5 text-amber-800/90">{err.message}</div>
                        </div>
                      ))}
                    </div>
                  </CollapsibleSection>
                </div>
              )}

              {/* Installed Plugin List or Empty State */}
              {filteredInstalled.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200/90 bg-white px-6 py-12 text-center">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-zinc-100 text-zinc-500">
                    <Puzzle className="h-5 w-5" />
                  </div>
                  {installedPlugins.length > 0 ? (
                    <>
                      <h3 className="mt-3 text-[13.5px] font-semibold text-zinc-900">
                        没有匹配的已安装插件
                      </h3>
                      <p className="mt-1 text-[12px] text-zinc-500">
                        尝试更换搜索关键词，或切换回「全部」作用域查看。
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setInstalledQuery("");
                          setInstalledScope("all");
                        }}
                        className="mt-4 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                      >
                        清除筛选条件
                      </button>
                    </>
                  ) : (
                    <>
                      <h3 className="mt-3 text-[14px] font-semibold text-zinc-900">
                        尚未安装任何插件
                      </h3>
                      <p className="mt-1.5 max-w-[420px] text-[12.5px] leading-relaxed text-zinc-500">
                        插件可为工作台扩展 `/` 快捷指令、智能体规则技能、外接 MCP 服务与自定义适配器，启用后即时生效。
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveTab("marketplace")}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 py-2 text-[12.5px] font-medium text-white shadow-card transition-colors hover:bg-brand-700"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>浏览插件市场</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab("external")}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[12.5px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                        >
                          <FolderInput className="h-3.5 w-3.5" />
                          <span>导入本地插件</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredInstalled.map((plugin) => {
                    const recordKey = getPluginRecordKey(plugin);
                    const { manifest } = plugin;
                    const slashCount = manifest.contributes.slashCommands?.length ?? 0;
                    const skillCount = manifest.contributes.skills?.length ?? 0;
                    const mcpCount = manifest.contributes.mcpServers?.length ?? 0;
                    const adapterCount = manifest.contributes.agentAdapters?.length ?? 0;
                    const schema = manifest.settingsSchema ?? [];
                    const hasSchema = schema.length > 0;
                    const missingKeys = getPluginMissingRequiredKeys(plugin);
                    const unconfiguredMcpCount = plugin.mcpStatuses.filter(
                      (mcp) => !mcp.configured || mcp.missingKeys.length > 0,
                    ).length;
                    const settingsOpen = Boolean(expandedSettingsKeys[recordKey]);
                    const detailsOpen = Boolean(expandedDetailsKeys[recordKey]);
                    const hasCapabilities =
                      slashCount + skillCount + mcpCount + adapterCount > 0;
                    const canQuickTry =
                      plugin.enabled && !plugin.shadowedByWorkspace && Boolean(onInsertSlashCommand);
                    const slashList = manifest.contributes.slashCommands ?? [];
                    const isConfirmingUninstall = confirmUninstallKey === recordKey;
                    const isCardBusy = mutatingKey === recordKey;

                    return (
                      <div
                        key={recordKey}
                        className={cn(
                          "rounded-xl border bg-white p-4 shadow-card transition-colors",
                          plugin.shadowedByWorkspace
                            ? "border-zinc-200/70 bg-zinc-50/70 opacity-85"
                            : "border-zinc-200/80",
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-zinc-900">
                                {manifest.name}
                              </h3>
                              <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-500">
                                v{manifest.version}
                              </span>
                              <span
                                className={cn(
                                  "rounded-md px-1.5 py-0.5 text-[10.5px] font-medium",
                                  plugin.scope === "workspace"
                                    ? "bg-brand-50 text-brand-700 ring-1 ring-brand-100 ring-inset"
                                    : "bg-zinc-100 text-zinc-600",
                                )}
                              >
                                {PLUGIN_SCOPE_LABELS[plugin.scope]}
                              </span>
                              {plugin.shadowsGlobal && (
                                <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-600">
                                  优先覆盖全局版本
                                </span>
                              )}
                              {plugin.shadowedByWorkspace && (
                                <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/70 ring-inset">
                                  已被当前工作区版本覆盖
                                </span>
                              )}
                              {plugin.enabled &&
                                !plugin.shadowedByWorkspace &&
                                missingKeys.length > 0 && (
                                  <span
                                    title={`缺少必填配置：${missingKeys.join(", ")}`}
                                    className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200/70 ring-inset"
                                  >
                                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                    <span>需配置 {missingKeys.length} 项</span>
                                  </span>
                                )}
                            </div>

                            <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-500">
                              {manifest.description}
                            </p>

                            {/* Non-zero Extension Point Pills */}
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              {slashCount > 0 && (
                                <span
                                  title={(manifest.contributes.slashCommands ?? [])
                                    .map((cmd) => `/${cmd.trigger}`)
                                    .join("  ")}
                                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-zinc-50/90 px-2 py-0.5 text-[11px] font-medium text-zinc-700"
                                >
                                  <Terminal className="h-3 w-3 text-zinc-400" />
                                  <span>指令 · {slashCount}</span>
                                </span>
                              )}
                              {skillCount > 0 && (
                                <span
                                  title={(manifest.contributes.skills ?? [])
                                    .map((skill) => skill.name)
                                    .join("、")}
                                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-zinc-50/90 px-2 py-0.5 text-[11px] font-medium text-zinc-700"
                                >
                                  <Sparkles className="h-3 w-3 text-zinc-400" />
                                  <span>规则/技能 · {skillCount}</span>
                                </span>
                              )}
                              {skillCount > 0 &&
                                (() => {
                                  const summary = plugin.skillActivationSummary;
                                  const hasAlways = summary
                                    ? summary.always > 0
                                    : (manifest.contributes.skills ?? []).some(
                                        (s) => s.activation !== "on-demand",
                                      );
                                  const hasOnDemand = summary
                                    ? summary.onDemand > 0
                                    : Boolean(plugin.hasOnDemandSkills) ||
                                      (manifest.contributes.skills ?? []).some(
                                        (s) => s.activation === "on-demand",
                                      );
                                  const activationLabel =
                                    hasAlways && hasOnDemand
                                      ? "常驻+按需"
                                      : hasOnDemand
                                        ? "按需"
                                        : "常驻";
                                  return (
                                    <span
                                      className={cn(
                                        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums",
                                        hasOnDemand && !hasAlways
                                          ? "bg-brand-50 text-brand-700"
                                          : "bg-zinc-100 text-zinc-600",
                                      )}
                                    >
                                      <span>{activationLabel}</span>
                                      {typeof plugin.ruleCharCount === "number" &&
                                        plugin.ruleCharCount > 0 && (
                                          <span className="opacity-75">
                                            · {plugin.ruleCharCount.toLocaleString("en-US")} 字
                                          </span>
                                        )}
                                    </span>
                                  );
                                })()}
                              {mcpCount > 0 && (
                                <span
                                  title={plugin.mcpStatuses
                                    .map((m) =>
                                      m.configured
                                        ? `${m.server.name} (${m.server.transport})：已就绪`
                                        : `${m.server.name} (${m.server.transport})：缺 ${m.missingKeys.join(", ")}`,
                                    )
                                    .join("\n")}
                                  className={cn(
                                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium",
                                    unconfiguredMcpCount > 0
                                      ? "border-amber-200/80 bg-amber-50/80 text-amber-800"
                                      : "border-emerald-200/70 bg-emerald-50/70 text-emerald-700",
                                  )}
                                >
                                  <span
                                    className={cn(
                                      "h-1.5 w-1.5 rounded-full",
                                      unconfiguredMcpCount > 0 ? "bg-amber-500" : "bg-emerald-500",
                                    )}
                                  />
                                  <span>
                                    MCP · {mcpCount}
                                    {unconfiguredMcpCount > 0 ? " (待配置)" : " (已就绪)"}
                                  </span>
                                </span>
                              )}
                              {adapterCount > 0 && (
                                <span
                                  title={(manifest.contributes.agentAdapters ?? [])
                                    .map(
                                      (a) =>
                                        `${a.name} (${PLUGIN_ADAPTER_PROTOCOL_LABELS[a.protocol] ?? a.protocol})`,
                                    )
                                    .join("、")}
                                  className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-zinc-50/90 px-2 py-0.5 text-[11px] font-medium text-zinc-600"
                                >
                                  <Cpu className="h-3 w-3 text-zinc-400" />
                                  <span>适配器 · {adapterCount} (预留)</span>
                                </span>
                              )}
                              {manifest.author && (
                                <span className="ml-1 text-[11px] text-zinc-400">
                                  by {manifest.author}
                                </span>
                              )}
                              {manifest.homepage && isSafePluginUrl(manifest.homepage, false) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void window.orchestrator?.openExternalUrl(manifest.homepage!)
                                  }
                                  className="inline-flex items-center gap-0.5 text-[11px] text-zinc-400 transition-colors hover:text-zinc-700"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                  <span>主页</span>
                                </button>
                              )}
                            </div>

                            {canQuickTry && !detailsOpen && slashList.length > 0 && (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] text-zinc-400">快捷试用</span>
                                {slashList.slice(0, 3).map((cmd) => (
                                  <button
                                    key={cmd.trigger}
                                    type="button"
                                    title={`${cmd.label}：点击直接展开 /${cmd.trigger} 模板到输入框`}
                                    onClick={() => onInsertSlashCommand?.(cmd.trigger)}
                                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-zinc-700 transition-colors hover:border-brand-200 hover:bg-brand-50/70 hover:text-brand-700"
                                  >
                                    <span>/{cmd.trigger.trim().replace(/^\/+/, "")}</span>
                                  </button>
                                ))}
                                {slashList.length > 3 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedDetailsKeys((prev) => ({
                                        ...prev,
                                        [recordKey]: true,
                                      }))
                                    }
                                    className="rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700"
                                  >
                                    +{slashList.length - 3} 更多
                                  </button>
                                )}
                              </div>
                            )}

                            {plugin.warnings.length > 0 && (
                              <div className="mt-2 rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-[11.5px] text-amber-800 ring-1 ring-amber-200/70 ring-inset">
                                {plugin.warnings.join("；")}
                              </div>
                            )}
                          </div>

                          {/* Enable / Disable Switch */}
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <button
                              type="button"
                              role="switch"
                              aria-label={`${plugin.enabled ? "停用" : "启用"} ${manifest.name}`}
                              aria-checked={plugin.enabled}
                              disabled={busy}
                              onClick={() => void handleTogglePlugin(plugin)}
                              className={cn(
                                "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
                                plugin.enabled ? "bg-brand-600" : "bg-zinc-300",
                                busy && "opacity-60",
                              )}
                            >
                              <span
                                className={cn(
                                  "inline-block h-4 w-4 transform rounded-full bg-white shadow-card transition-transform",
                                  plugin.enabled ? "translate-x-6" : "translate-x-1",
                                )}
                              />
                            </button>
                            <span className="text-[10.5px] text-zinc-400">
                              {isCardBusy ? "处理中…" : plugin.enabled ? "已启用" : "已停用"}
                            </span>
                          </div>
                        </div>

                        {/* Card Footer Actions */}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2.5">
                          <span
                            title={plugin.installDir}
                            className="max-w-[300px] truncate font-mono text-[10.5px] text-zinc-400"
                          >
                            {plugin.id}
                          </span>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {hasCapabilities && (
                              <button
                                type="button"
                                aria-expanded={detailsOpen}
                                onClick={() =>
                                  setExpandedDetailsKeys((prev) => ({
                                    ...prev,
                                    [recordKey]: !prev[recordKey],
                                  }))
                                }
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                                  detailsOpen
                                    ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                                    : "border-zinc-200/90 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
                                )}
                              >
                                <Eye className="h-3 w-3" />
                                <span>{detailsOpen ? "收起详情" : "查看能力详情"}</span>
                              </button>
                            )}

                            {hasSchema && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSettingsKeys((prev) => ({
                                    ...prev,
                                    [recordKey]: !prev[recordKey],
                                  }))
                                }
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                                  settingsOpen
                                    ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                                    : "border-zinc-200/90 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
                                )}
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span>{settingsOpen ? "收起配置" : "配置"}</span>
                                {missingKeys.length > 0 && !settingsOpen && (
                                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                )}
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={busy}
                              aria-expanded={Boolean(expandedEditorKeys[recordKey])}
                              title="应用内编辑规则 Markdown、触发方式与快捷指令"
                              onClick={() => void handleToggleEditPlugin(plugin)}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-50",
                                expandedEditorKeys[recordKey]
                                  ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                                  : "border-zinc-200/90 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
                              )}
                            >
                              <Pencil className="h-3 w-3" />
                              <span>
                                {mutatingKey === `read-source:${recordKey}`
                                  ? "读取中…"
                                  : expandedEditorKeys[recordKey]
                                    ? "收起编辑"
                                    : "编辑"}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={busy}
                              title="导出为可分享的插件 JSON（不含本地配置与密钥）"
                              onClick={() => void handleExportPlugin(plugin)}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
                            >
                              <Download className="h-3 w-3" />
                              <span>{mutatingKey === `export:${recordKey}` ? "导出中…" : "导出"}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleOpenPluginDir(plugin.scope, plugin.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
                            >
                              <FolderOpen className="h-3 w-3" />
                              <span>打开目录</span>
                            </button>

                            {plugin.canUninstall &&
                              (isConfirmingUninstall ? (
                                <div className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-1.5 py-0.5 ring-1 ring-rose-200/80 ring-inset">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleUninstallPlugin(plugin)}
                                    className="rounded-md bg-rose-600 px-2 py-0.5 text-[11.5px] font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-50"
                                  >
                                    确认卸载
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => setConfirmUninstallKey(null)}
                                    className="rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-zinc-600 transition-colors hover:bg-white hover:text-zinc-900"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmUninstallKey(recordKey)}
                                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>卸载</span>
                                </button>
                              ))}
                          </div>
                        </div>

                        {/* Expandable Installed Capabilities Inspector */}
                        {hasCapabilities && (
                          <CollapsibleSection open={detailsOpen} unmountOnExit>
                            <InstalledCapabilitiesPanel
                              plugin={plugin}
                              canQuickTry={canQuickTry}
                              onInsertSlashCommand={onInsertSlashCommand}
                            />
                          </CollapsibleSection>
                        )}

                        {/* Expandable Schema-Driven Settings Form */}
                        {hasSchema && (
                          <CollapsibleSection open={settingsOpen} unmountOnExit>
                            <PluginSettingsForm
                              plugin={plugin}
                              busy={busy}
                              savedFlash={savedPluginKey === recordKey}
                              dirtyKey={`settings:${recordKey}`}
                              onDirtyChange={handleDirtyFormChange}
                              onSave={handleSavePluginSettings}
                            />
                          </CollapsibleSection>
                        )}

                        {/* Expandable In-App Skill & Rule Editor */}
                        {editingSourcesByKey[recordKey] && (
                          <CollapsibleSection
                            open={Boolean(expandedEditorKeys[recordKey])}
                            unmountOnExit
                          >
                            <InstalledSkillEditorPanel
                              plugin={plugin}
                              sourceManifest={editingSourcesByKey[recordKey].manifest}
                              sourceFiles={editingSourcesByKey[recordKey].files}
                              busy={busy}
                              dirtyKey={`editor:${recordKey}`}
                              onDirtyChange={handleDirtyFormChange}
                              onCancel={() =>
                                setExpandedEditorKeys((prev) => ({
                                  ...prev,
                                  [recordKey]: false,
                                }))
                              }
                              onSave={handleSaveEditedPlugin}
                            />
                          </CollapsibleSection>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: PLUGIN MARKETPLACE & REMOTE REGISTRIES */}
          {activeTab === "marketplace" && (
            <div className="animate-tab-in space-y-4">
              {/* Search & Install Scope Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="relative min-w-[220px] flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    value={marketQuery}
                    onChange={(event) => setMarketQuery(event.target.value)}
                    placeholder="搜索插件名、/快捷指令、技能规则或标签…"
                    className="field h-9 w-full bg-white pr-8 pl-8.5 text-[12.5px] text-zinc-900 placeholder:text-zinc-400"
                  />
                  {marketQuery && (
                    <button
                      type="button"
                      aria-label="清空市场搜索"
                      onClick={() => setMarketQuery("")}
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {/* Target Install Scope Picker */}
                <div className="flex items-center gap-1.5 text-[12px]">
                  <span className="text-zinc-500">安装至</span>
                  <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-white p-0.5">
                    {(["global", "workspace"] as const).map((scope) => {
                      const active = installScope === scope;
                      const disabled = scope === "workspace" && !workspacePath;
                      return (
                        <button
                          key={scope}
                          type="button"
                          disabled={disabled}
                          title={disabled ? "打开项目工作区后可安装到工作区级目录" : undefined}
                          onClick={() => setInstallScope(scope)}
                          className={cn(
                            "rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors",
                            active
                              ? "bg-zinc-900 text-white"
                              : "text-zinc-500 hover:text-zinc-900 disabled:opacity-40",
                          )}
                        >
                          {PLUGIN_SCOPE_LABELS[scope]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Category Filter Pills & Collapsible Drawer Toggles */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label="插件分类筛选"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => setMarketCategory("all")}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                        marketCategory === "all"
                          ? "border-zinc-900 bg-zinc-900 text-white"
                          : "border-zinc-200/80 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900",
                      )}
                    >
                      <span>全部</span>
                      <span
                        className={cn(
                          "text-[10px] tabular-nums",
                          marketCategory === "all" ? "text-zinc-300" : "text-zinc-400",
                        )}
                      >
                        {marketplaceEntries.length}
                      </span>
                    </button>

                    {availableMarketCategories.map((bucket) => {
                      const active = marketCategory === bucket.category;
                      return (
                        <button
                          key={bucket.category}
                          type="button"
                          onClick={() => setMarketCategory(bucket.category)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                            active
                              ? "border-zinc-900 bg-zinc-900 text-white"
                              : "border-zinc-200/80 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900",
                          )}
                        >
                          <span>{bucket.label}</span>
                          <span
                            className={cn(
                              "text-[10px] tabular-nums",
                              active ? "text-zinc-300" : "text-zinc-400",
                            )}
                          >
                            {bucket.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {resolvedStarterBundles.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setBundlesPanelOpen((prev) => !prev)}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                          bundlesPanelOpen
                            ? "border-brand-200 bg-brand-50/75 text-brand-700"
                            : "border-zinc-200/80 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900",
                        )}
                      >
                        <Layers className="h-3.5 w-3.5 text-brand-500" />
                        <span>精选组合包</span>
                        {starterBundlesMissingTotal > 0 && (
                          <span className="rounded-full bg-brand-100/80 px-1.5 py-0 text-[10px] text-brand-700 tabular-nums">
                            {resolvedStarterBundles.length}
                          </span>
                        )}
                        <ChevronDown
                          className={cn(
                            "h-3 w-3 transition-transform duration-200",
                            bundlesPanelOpen && "rotate-180",
                          )}
                        />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setRegistryPanelOpen((prev) => !prev)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                        registryPanelOpen
                          ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                          : "border-zinc-200/80 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900",
                      )}
                    >
                      <Globe className="h-3.5 w-3.5 text-zinc-400" />
                      <span>远程插件源</span>
                      {registries.length > 0 && (
                        <span className="rounded-full bg-zinc-200/80 px-1.5 py-0 text-[10px] text-zinc-700 tabular-nums">
                          {registries.length}
                        </span>
                      )}
                      <ChevronDown
                        className={cn(
                          "h-3 w-3 transition-transform duration-200",
                          registryPanelOpen && "rotate-180",
                        )}
                      />
                    </button>
                  </div>
                </div>

                {/* Secondary Extension-Point & Install-Status Filter Strip & Result Count */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="mr-0.5 text-zinc-400">扩展能力</span>
                      {MARKETPLACE_FILTER_CHIPS.map((chip) => {
                        const active = marketExtension === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={() => setMarketExtension(chip.id)}
                            className={cn(
                              "rounded-md px-2 py-0.5 font-medium transition-colors",
                              active
                                ? "bg-zinc-200/90 text-zinc-900"
                                : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800",
                            )}
                          >
                            {chip.label}
                          </button>
                        );
                      })}
                    </div>

                    <span className="hidden h-3 w-px bg-zinc-200 sm:inline-block" />

                    <div className="flex flex-wrap items-center gap-1">
                      <span className="mr-0.5 text-zinc-400">状态</span>
                      {MARKETPLACE_INSTALL_STATUS_CHIPS.map((chip) => {
                        const active = marketInstallStatus === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={() => setMarketInstallStatus(chip.id)}
                            className={cn(
                              "rounded-md px-2 py-0.5 font-medium transition-colors",
                              active
                                ? "bg-zinc-200/90 text-zinc-900"
                                : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800",
                            )}
                          >
                            {chip.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {hasActiveMarketFilters && (
                      <button
                        type="button"
                        onClick={handleResetMarketFilters}
                        className="font-medium text-brand-600 transition-colors hover:text-brand-700"
                      >
                        清空筛选
                      </button>
                    )}
                    <span className="text-zinc-400 tabular-nums">
                      {marketplaceView.hasMore
                        ? `已展示 ${marketplaceView.visibleCount} / ${marketplaceView.totalCount} 项（共 ${marketplaceEntries.length} 项）`
                        : `显示 ${marketplaceView.visibleCount} / ${marketplaceEntries.length} 项`}
                    </span>
                  </div>
                </div>
              </div>

              {/* Collapsible Starter Bundles Strip */}
              {resolvedStarterBundles.length > 0 && (
                <CollapsibleSection open={bundlesPanelOpen} unmountOnExit>
                  <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[13px] font-semibold text-zinc-900">
                          精选组合包（Starter Bundles）
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-zinc-500">
                          按场景一键顺序补齐尚未安装的插件到「{PLUGIN_SCOPE_LABELS[installScope]}」目录。
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {resolvedStarterBundles.map((bundle) => {
                        const isInstallingThis = bundleInstallProgress?.bundleId === bundle.id;
                        const installedIdSet = new Set(bundle.installedIds);
                        return (
                          <div
                            key={bundle.id}
                            className="flex flex-col justify-between rounded-xl border border-zinc-200/75 bg-zinc-50/60 p-3"
                          >
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12.5px] font-semibold text-zinc-900">
                                  {bundle.name}
                                </span>
                                <span className="text-[10.5px] text-zinc-400 tabular-nums">
                                  {bundle.installedIds.length}/{bundle.totalAvailable} 已装
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11.5px] leading-relaxed text-zinc-500">
                                {bundle.description}
                              </p>
                              <div className="mt-2 flex flex-wrap gap-1">
                                {bundle.availableEntries.map((item) => {
                                  const already = installedIdSet.has(item.id);
                                  return (
                                    <span
                                      key={item.id}
                                      className={cn(
                                        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px]",
                                        already
                                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 ring-inset"
                                          : "bg-white text-zinc-600 ring-1 ring-zinc-200/80 ring-inset",
                                      )}
                                    >
                                      {already && <Check className="h-2.5 w-2.5" />}
                                      <span>{item.name}</span>
                                    </span>
                                  );
                                })}
                              </div>
                            </div>

                            <div className="mt-2.5 flex items-center justify-end border-t border-zinc-200/60 pt-2">
                              {bundle.allInstalled ? (
                                <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-emerald-700">
                                  <Check className="h-3.5 w-3.5" />
                                  <span>已全部安装</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleInstallStarterBundle(bundle)}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
                                >
                                  <span>
                                    {isInstallingThis && bundleInstallProgress
                                      ? `安装中 (${bundleInstallProgress.current}/${bundleInstallProgress.total})…`
                                      : `一键补齐 ${bundle.missingCount} 项`}
                                  </span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </CollapsibleSection>
              )}

              {/* Collapsible Remote Registry URL Manager */}
              <CollapsibleSection open={registryPanelOpen}>
                <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[13px] font-semibold text-zinc-900">
                        远程插件源（Registry URL）
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-zinc-500">
                        接入团队内部或社区 HTTPS 插件索引 JSON（本地开发支持 127.0.0.1 / localhost）。
                      </p>
                    </div>
                    {registries.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRefreshRegistries()}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={cn("h-3 w-3", refreshingRegistries && "animate-spin")}
                        />
                        <span>刷新全部</span>
                      </button>
                    )}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={registryNameDraft}
                      disabled={busy}
                      onChange={(event) => setRegistryNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !isImeComposing(event)) {
                          event.preventDefault();
                          void handleAddRegistry();
                        }
                      }}
                      placeholder="名称（可选，如团队源）"
                      className="field h-8.5 w-44 bg-zinc-50/70 px-2.5 text-[12px] text-zinc-900 placeholder:text-zinc-400"
                    />
                    <input
                      type="url"
                      value={registryUrlDraft}
                      disabled={busy}
                      onChange={(event) => setRegistryUrlDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && !isImeComposing(event)) {
                          event.preventDefault();
                          void handleAddRegistry();
                        }
                      }}
                      placeholder="https://example.com/orchestrator-registry.json"
                      className="field h-8.5 min-w-[240px] flex-1 bg-zinc-50/70 px-2.5 font-mono text-[12px] text-zinc-900 placeholder:font-sans placeholder:text-zinc-400"
                    />
                    <button
                      type="button"
                      disabled={busy || !registryUrlDraft.trim()}
                      onClick={() => void handleAddRegistry()}
                      className="inline-flex h-8.5 items-center gap-1 rounded-lg bg-zinc-900 px-3 text-[12px] font-medium text-white transition-colors hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>添加源</span>
                    </button>
                  </div>

                  {registries.length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-zinc-100 pt-3">
                      {registries.map((registry) => (
                        <div
                          key={registry.id}
                          className="flex items-start justify-between gap-3 rounded-lg border border-zinc-200/70 bg-zinc-50/60 px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[12.5px] font-medium text-zinc-900">
                                {registry.name}
                              </span>
                              {registry.lastFetchedAt && (() => {
                                const rel = formatRelativeTime(registry.lastFetchedAt);
                                return (
                                  <span className="text-[11px] text-zinc-400">
                                    {rel === "刚刚" || rel.includes("/")
                                      ? `更新于 ${rel}`
                                      : `更新于 ${rel}前`}
                                  </span>
                                );
                              })()}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                              {registry.url}
                            </div>
                            {registry.lastError && (
                              <div className="mt-1 text-[11px] text-rose-600">
                                拉取失败：{registry.lastError}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRemoveRegistry(registry.id, registry.name)}
                            className="shrink-0 rounded-md px-2 py-1 text-[11.5px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                          >
                            移除
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </CollapsibleSection>

              {/* 2-Column Marketplace Grid */}
              {filteredMarketplace.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-200/90 bg-white px-6 py-12 text-center">
                  <Search className="h-5 w-5 text-zinc-400" />
                  <h3 className="mt-3 text-[13.5px] font-semibold text-zinc-900">
                    没有找到匹配的插件
                  </h3>
                  <p className="mt-1 text-[12px] text-zinc-500">
                    可以尝试清除筛选，或在上方添加团队远程插件源。
                  </p>
                  <button
                    type="button"
                    onClick={handleResetMarketFilters}
                    className="mt-4 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                  >
                    重置筛选
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {marketplaceView.rows.map((entry) => {
                      if ("section" in entry) {
                        const { section, expanded, label, count } = entry;
                        return (
                          <button
                            key={section}
                            type="button"
                            aria-expanded={expanded}
                            onClick={() =>
                              setExpandedSections((prev) => ({ ...prev, [section]: !prev[section] }))
                            }
                            className="col-span-full flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-[12.5px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                          >
                            <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-90")} />
                            <span>{label}</span>
                            <span className="text-zinc-400 tabular-nums">{count}</span>
                            <span className="ml-auto text-[11.5px] text-zinc-500">{expanded ? "收起" : "展开"}</span>
                          </button>
                        );
                      }
                      const entryKey = getMarketplaceEntryKey(entry);
                      const installedScopes =
                        installedScopesByPluginId.get(entry.id) ?? EMPTY_PLUGIN_SCOPES;
                      const installedInTarget = installedScopes.includes(installScope);
                      const isInstalling = mutatingKey === entryKey;
                      const previewOpen = Boolean(expandedMarketPreviewKeys[entryKey]);
                      const slashPreviewCount = entry.manifest.contributes.slashCommands?.length ?? 0;
                      const skillPreviewCount = entry.manifest.contributes.skills?.length ?? 0;
                      const mcpPreviewCount = entry.manifest.contributes.mcpServers?.length ?? 0;
                      const adapterPreviewCount = entry.manifest.contributes.agentAdapters?.length ?? 0;
                      const settingsPreviewCount = entry.manifest.settingsSchema?.length ?? 0;
                      const hasPreviewContent =
                        slashPreviewCount > 0 ||
                        skillPreviewCount > 0 ||
                        mcpPreviewCount > 0 ||
                        adapterPreviewCount > 0 ||
                        settingsPreviewCount > 0;

                      return (
                        <div
                          key={entryKey}
                          style={
                            marketplaceView.visibleCount > 12
                              ? {
                                  contentVisibility: "auto",
                                  containIntrinsicSize: "auto 210px",
                                }
                              : undefined
                          }
                          className="flex flex-col justify-between rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card transition-colors hover:border-zinc-300/90"
                        >
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  "rounded-md px-1.5 py-0.5 text-[10.5px] font-medium",
                                  entry.source === "builtin"
                                    ? "bg-brand-50 text-brand-700 ring-1 ring-brand-100 ring-inset"
                                    : "bg-zinc-100 text-zinc-600",
                                )}
                              >
                                {entry.source === "builtin"
                                  ? "内置"
                                  : entry.registryName || "远程源"}
                              </span>
                              <span className="rounded-md bg-zinc-100/90 px-1.5 py-0.5 text-[10.5px] text-zinc-500">
                                {PLUGIN_CATEGORY_LABELS[entry.category] ?? entry.category}
                              </span>
                            </div>
                            <span className="font-mono text-[10.5px] text-zinc-400">
                              v{entry.version}
                            </span>
                          </div>

                          <h3 className="mt-2.5 text-[14px] font-semibold tracking-[-0.01em] text-zinc-900">
                            {entry.name}
                          </h3>
                          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-zinc-500">
                            {entry.description}
                          </p>

                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            {entry.extensionPoints.map((point) => (
                              <span
                                key={point}
                                className="rounded-md border border-zinc-200/80 bg-zinc-50/90 px-2 py-0.5 text-[10.5px] font-medium text-zinc-600"
                              >
                                {PLUGIN_EXTENSION_LABELS[point]}
                              </span>
                            ))}
                            {settingsPreviewCount > 0 && (
                              <span className="rounded-md bg-zinc-100/80 px-1.5 py-0.5 text-[10.5px] text-zinc-500 tabular-nums">
                                {settingsPreviewCount} 项配置
                              </span>
                            )}
                          </div>

                          {/* Pre-install Expandable Skill / Command Preview */}
                          {hasPreviewContent && (
                            <CollapsibleSection open={previewOpen} unmountOnExit>
                              <MarketplacePreviewPanel entry={entry} />
                            </CollapsibleSection>
                          )}
                        </div>

                        <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-zinc-100 pt-3">
                          <div className="min-w-0 truncate text-[11px] text-zinc-400">
                            {installedScopes.length > 0 ? (
                              <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                <Check className="h-3 w-3" />
                                <span>
                                  已安装（
                                  {installedScopes
                                    .map((scope) => PLUGIN_SCOPE_LABELS[scope])
                                    .join(" / ")}
                                  ）
                                </span>
                              </span>
                            ) : (
                              <span>{entry.author ? `by ${entry.author}` : entry.id}</span>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {hasPreviewContent && (
                              <button
                                type="button"
                                aria-expanded={previewOpen}
                                onClick={() =>
                                  setExpandedMarketPreviewKeys((prev) => ({
                                    ...prev,
                                    [entryKey]: !prev[entryKey],
                                  }))
                                }
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors",
                                  previewOpen
                                    ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                                    : "border-zinc-200/90 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
                                )}
                              >
                                <Eye className="h-3 w-3" />
                                <span>{previewOpen ? "收起" : "预览"}</span>
                              </button>
                            )}

                            {installedInTarget ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setInstalledQuery(entry.id);
                                  setInstalledScope("all");
                                  setActiveTab("installed");
                                }}
                                className="shrink-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                              >
                                已安装 · 去管理
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleInstallMarketplace(entry)}
                                className="shrink-0 rounded-lg bg-zinc-900 px-3 py-1 text-[12px] font-medium text-white shadow-card transition-colors hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
                              >
                                {isInstalling
                                  ? "安装中…"
                                  : installedScopes.length > 0
                                    ? `安装到${PLUGIN_SCOPE_LABELS[installScope]}`
                                    : "一键安装"}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  </div>

                  {marketplaceView.hasMore && (
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          setMarketVisibleCount((prev) => prev + MARKETPLACE_PAGE_SIZE)
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-3.5 py-1.5 text-[12px] font-medium text-zinc-700 shadow-card transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
                      >
                        <span>显示更多（剩余 {marketplaceView.remainingCount} 个）</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMarketVisibleCount(filteredMarketplace.length)}
                        className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                      >
                        全部展开
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: EXTERNAL PLUGINS, CUSTOM SKILL WIZARD, LOCAL IMPORT & SDK TEMPLATE */}
          {activeTab === "external" && (
            <div className="animate-tab-in space-y-4">
              {/* Collapsible 1-Click Custom Skill Wizard */}
              <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                      <Sparkles className="h-4 w-4 text-brand-600" />
                      <span>新建自定义 Skill</span>
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                      无需手工编写 JSON，直接填写规则、按需关键词与可选斜杠指令，一键生成并自动启用本地插件包。
                    </p>
                  </div>

                  <button
                    type="button"
                    aria-expanded={wizardOpen}
                    onClick={() => setWizardOpen((prev) => !prev)}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors",
                      wizardOpen
                        ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                        : "border-brand-200 bg-brand-50/70 text-brand-700 hover:bg-brand-50",
                    )}
                  >
                    <Plus className={cn("h-3.5 w-3.5 transition-transform", wizardOpen && "rotate-45")} />
                    <span>{wizardOpen ? "收起向导" : "打开创建向导"}</span>
                  </button>
                </div>

                <CollapsibleSection open={wizardOpen} unmountOnExit>
                  <CustomSkillWizard
                    scope={importScope}
                    workspacePath={workspacePath}
                    busy={busy}
                    dirtyKey="custom-skill-wizard"
                    onDirtyChange={handleDirtyFormChange}
                    onChangeScope={setImportScope}
                    onSubmit={handleCreateCustomSkill}
                  />
                </CollapsibleSection>
              </div>

              {/* Collapsible 1-Click Paste-JSON Share Bundle Import */}
              <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                      <Upload className="h-4 w-4 text-brand-600" />
                      <span>从分享 JSON 导入</span>
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                      粘贴团队成员导出的插件分享 JSON 包或独立 <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">{PLUGIN_MANIFEST_FILENAME}</code>，实时预检后一键导入并启用（不含本地配置与密钥）。
                    </p>
                  </div>

                  <button
                    type="button"
                    aria-expanded={jsonImportOpen}
                    onClick={() => setJsonImportOpen((prev) => !prev)}
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors",
                      jsonImportOpen
                        ? "border-zinc-300 bg-zinc-100 text-zinc-900"
                        : "border-zinc-200/90 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950",
                    )}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{jsonImportOpen ? "收起 JSON 导入" : "粘贴 JSON 导入"}</span>
                  </button>
                </div>

                <CollapsibleSection open={jsonImportOpen} unmountOnExit>
                  <PasteJsonImportPanel
                    scope={importScope}
                    workspacePath={workspacePath}
                    busy={busy}
                    onChangeScope={setImportScope}
                    onImport={handleImportJsonEntries}
                  />
                </CollapsibleSection>
              </div>

              {/* Local Folder Import & Managed Directories */}
              <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-900">
                      <FolderInput className="h-4 w-4 text-brand-600" />
                      <span>导入本地外接插件</span>
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
                      选择包含 <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">{PLUGIN_MANIFEST_FILENAME}</code> 的本地目录，校验清单与路径安全后自动复制到受管插件目录。
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-zinc-50/80 p-0.5">
                      {(["global", "workspace"] as const).map((scope) => {
                        const active = importScope === scope;
                        const disabled = scope === "workspace" && !workspacePath;
                        return (
                          <button
                            key={scope}
                            type="button"
                            disabled={disabled}
                            title={disabled ? "打开项目工作区后可导入到工作区目录" : undefined}
                            onClick={() => setImportScope(scope)}
                            className={cn(
                              "rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                              active
                                ? "bg-white text-zinc-900 shadow-card"
                                : "text-zinc-500 hover:text-zinc-900 disabled:opacity-40",
                            )}
                          >
                            {PLUGIN_SCOPE_LABELS[scope]}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePickAndImport()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:opacity-50"
                    >
                      <FolderInput className="h-3.5 w-3.5" />
                      <span>{importingLocal ? "导入中…" : "选择插件目录并导入"}</span>
                    </button>
                  </div>
                </div>

                {/* Managed Scan Directories */}
                <div className="mt-3.5 grid grid-cols-1 gap-2 border-t border-zinc-100 pt-3 sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/70 bg-zinc-50/70 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-zinc-500">全局插件目录</div>
                      <div
                        title={snapshot?.globalPluginsDir}
                        className="mt-0.5 truncate font-mono text-[11px] text-zinc-700"
                      >
                        {snapshot?.globalPluginsDir ?? "~/.orchestrator/plugins"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleOpenPluginDir("global")}
                      title="在 Finder 中打开全局插件目录"
                      className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900"
                    >
                      打开
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/70 bg-zinc-50/70 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-zinc-500">
                        当前工作区插件目录（优先覆盖同名全局插件）
                      </div>
                      <div
                        title={snapshot?.workspacePluginsDir ?? undefined}
                        className="mt-0.5 truncate font-mono text-[11px] text-zinc-700"
                      >
                        {snapshot?.workspacePluginsDir ??
                          (workspacePath
                            ? `${workspacePath}/.orchestrator/plugins`
                            : "未打开工作区")}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!workspacePath}
                      onClick={() => void handleOpenPluginDir("workspace")}
                      title={
                        workspacePath
                          ? "在 Finder 中打开当前工作区插件目录"
                          : "打开工作区后可用"
                      }
                      className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-40"
                    >
                      打开
                    </button>
                  </div>
                </div>
              </div>

              {/* 4 Extension Points Overview (2x2 Grid) */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-[12.5px] font-semibold text-zinc-800">
                    Plugin SDK v{snapshot?.sdkVersion ?? PLUGIN_SDK_VERSION} · 四大扩展点
                  </h3>
                  <span className="font-mono text-[11px] text-zinc-400">
                    参考文档：docs/plugin-sdk.md
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {EXTENSION_OVERVIEW_CARDS.map((card) => {
                    const Icon = card.icon;
                    return (
                      <div
                        key={card.key}
                        className="rounded-xl border border-zinc-200/80 bg-white p-3.5 shadow-card"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-zinc-900">
                            <Icon className="h-3.5 w-3.5 text-zinc-500" />
                            <span>{card.title}</span>
                          </div>
                          <span
                            className={cn(
                              "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium",
                              card.statusTone === "emerald" && "bg-emerald-50 text-emerald-700",
                              card.statusTone === "amber" && "bg-amber-50 text-amber-700",
                              card.statusTone === "zinc" && "bg-zinc-100 text-zinc-600",
                            )}
                          >
                            {card.status}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[11.5px] leading-relaxed text-zinc-500">
                          {card.description}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Declared External Adapters Status */}
              <div className="rounded-xl border border-zinc-200/80 bg-white p-4 shadow-card">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900">
                    <Plug className="h-3.5 w-3.5 text-zinc-500" />
                    <span>外接 Agent 适配器声明状态</span>
                  </div>
                  <span className="text-[11px] text-zinc-400 tabular-nums">
                    {declaredExternalAdapters.length} 项声明
                  </span>
                </div>
                {declaredExternalAdapters.length === 0 ? (
                  <p className="mt-1.5 text-[12px] text-zinc-500">
                    当前暂无已启用插件声明外部 Agent 适配器。后续外接运行器可通过清单{" "}
                    <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
                      contributes.agentAdapters
                    </code>{" "}
                    与宿主 SDK 接口无缝挂载。
                  </p>
                ) : (
                  <div className="mt-2.5 space-y-2">
                    {declaredExternalAdapters.map((item) => {
                      const adapterKey = `${item.scope}:${item.pluginId}:${item.declaration.id}`;
                      const probing = Boolean(probingAdapterKeys[adapterKey]);
                      const rawProbe = adapterProbeResults[adapterKey];
                      const formattedProbe = rawProbe ? formatAdapterProbeResult(rawProbe) : null;

                      return (
                        <div
                          key={adapterKey}
                          className="space-y-2 rounded-lg border border-zinc-200/75 bg-zinc-50/70 px-3 py-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[12.5px] font-medium text-zinc-900">
                                  {item.declaration.name}
                                </span>
                                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-500 ring-1 ring-zinc-200/80">
                                  {PLUGIN_ADAPTER_PROTOCOL_LABELS[item.declaration.protocol] ??
                                    item.declaration.protocol}
                                </span>
                                <span className="text-[11px] text-zinc-400">
                                  来自 {item.pluginName} · {PLUGIN_SCOPE_LABELS[item.scope]}
                                </span>
                              </div>
                              {item.declaration.description && (
                                <div className="mt-0.5 text-[11.5px] text-zinc-500">
                                  {item.declaration.description}
                                </div>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                disabled={probing}
                                onClick={() => void handleProbeExternalAdapter(item)}
                                className="inline-flex items-center gap-1 rounded-md border border-zinc-200/90 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
                              >
                                {probing ? (
                                  <RefreshCw className="h-3 w-3 animate-spin text-brand-600" />
                                ) : (
                                  <Activity className="h-3 w-3 text-zinc-400" />
                                )}
                                <span>{probing ? "探测中…" : "探测连通性"}</span>
                              </button>

                              <span
                                className={cn(
                                  "shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-medium",
                                  item.runtimeRegistered
                                    ? "bg-emerald-50 text-emerald-700"
                                    : "bg-zinc-200/70 text-zinc-600",
                                )}
                              >
                                {item.runtimeRegistered ? "已注册运行" : "已声明 · 预留接口"}
                              </span>
                            </div>
                          </div>

                          {formattedProbe && (
                            <div
                              title={formattedProbe.tooltip}
                              className={cn(
                                "flex items-center gap-2 rounded-md border px-2.5 py-1 text-[11px]",
                                formattedProbe.tone === "emerald" &&
                                  "border-emerald-200/75 bg-emerald-50/75 text-emerald-700",
                                formattedProbe.tone === "amber" &&
                                  "border-amber-200/75 bg-amber-50/80 text-amber-800",
                                formattedProbe.tone === "rose" &&
                                  "border-rose-200/75 bg-rose-50/80 text-rose-700",
                              )}
                            >
                              <span className="shrink-0 font-medium tabular-nums">
                                {formattedProbe.label}
                              </span>
                              {formattedProbe.detail &&
                                formattedProbe.detail !== formattedProbe.label && (
                                  <span className="min-w-0 truncate opacity-85">
                                    · {formattedProbe.detail}
                                  </span>
                                )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Interactive Manifest Template Viewer */}
              <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white shadow-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/80 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <FileCode2 className="h-3.5 w-3.5 text-zinc-500" />
                    <span className="font-mono text-[12px] font-medium text-zinc-800">
                      {snapshot?.manifestFilename ?? PLUGIN_MANIFEST_FILENAME}
                    </span>
                    <span className="rounded bg-zinc-200/70 px-1.5 py-0 text-[10px] font-medium text-zinc-600">
                      标准清单模板
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCopyTemplate()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950"
                  >
                    {copiedTemplate ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" />
                        <span className="text-emerald-700">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制模板</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="max-h-72 overflow-auto bg-zinc-50/40 p-4 font-mono text-[11.5px] leading-relaxed text-zinc-700">
                  <code>{manifestTemplate}</code>
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
