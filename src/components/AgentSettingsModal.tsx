import { useEffect, useState } from "react";
import { Bell, Check, Eye, Plus, RefreshCw, Save, Slash, Trash2, X } from "lucide-react";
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
import { cn, formatCompactTokens, getAgentMonogram } from "../lib/utils";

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

function serializeEnvVars(envVars: Record<string, string>): string {
  return Object.entries(envVars)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function parseEnvVars(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

type SettingsSection = AgentId | "commands" | "general";

export function AgentSettingsModal({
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
  const [section, setSection] = useState<SettingsSection>("deepseek-harness");
  const [drafts, setDrafts] = useState<
    Record<
      AgentId,
      {
        binaryPath: string;
        defaultMode: PermissionMode;
        model: string;
        extraArgs: string;
        envText: string;
      }
    >
  >(() => ({
    codex: {
      binaryPath: configs.codex.binaryPath,
      defaultMode: configs.codex.defaultMode,
      model: configs.codex.model,
      extraArgs: configs.codex.extraArgs,
      envText: serializeEnvVars(configs.codex.envVars),
    },
    "deepseek-harness": {
      binaryPath: configs["deepseek-harness"].binaryPath,
      defaultMode: configs["deepseek-harness"].defaultMode,
      model: configs["deepseek-harness"].model,
      extraArgs: configs["deepseek-harness"].extraArgs,
      envText: serializeEnvVars(configs["deepseek-harness"].envVars),
    },
    zcode: {
      binaryPath: configs.zcode.binaryPath,
      defaultMode: configs.zcode.defaultMode,
      model: configs.zcode.model,
      extraArgs: configs.zcode.extraArgs,
      envText: serializeEnvVars(configs.zcode.envVars),
    },
  }));
  const [commandsDraft, setCommandsDraft] = useState<SlashCommand[]>(() =>
    slashCommands.map((cmd) => ({ ...cmd })),
  );
  const [saving, setSaving] = useState(false);
  const [savedTip, setSavedTip] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const isAgentSection = section !== "commands" && section !== "general";
  const selectedAgent: AgentId = isAgentSection ? section : "deepseek-harness";
  const descriptor = AGENT_DESCRIPTORS[selectedAgent];
  const detection = detections[selectedAgent];
  const draft = drafts[selectedAgent];
  const detectedModels = detection.models ?? [];

  const updateDraft = (patch: Partial<typeof draft>) => {
    setDrafts((prev) => ({
      ...prev,
      [selectedAgent]: { ...prev[selectedAgent], ...patch },
    }));
  };

  const handleSaveAgent = async () => {
    setSaving(true);
    try {
      await onSaveConfig(selectedAgent, {
        binaryPath: draft.binaryPath.trim(),
        defaultMode: draft.defaultMode,
        model: draft.model.trim(),
        extraArgs: draft.extraArgs.trim(),
        envVars: parseEnvVars(draft.envText),
      });
      setSavedTip(true);
      setTimeout(() => setSavedTip(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCommands = async () => {
    setSaving(true);
    try {
      await onSaveSlashCommands(commandsDraft);
      setSavedTip(true);
      setTimeout(() => setSavedTip(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-6 backdrop-blur-[3px]"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="animate-fade-in flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-200/95 bg-white shadow-[0_24px_64px_rgba(0,0,0,0.14)]"
      >
        <div className="flex items-center justify-between border-b border-zinc-200/80 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-950">工作台设置</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              管理本机智能体 CLI、快捷协作指令（`/`）与系统通知偏好。
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onRescan()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} />
              <span>重新检测</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭 (Esc)"
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-12">
          <div className="col-span-4 space-y-1.5 border-r border-zinc-200/80 bg-[#f7f7f8] p-3">
            <div className="px-2 pt-1 pb-0.5 text-[10.5px] font-medium text-zinc-400">本机智能体</div>
            {AGENT_ORDER.map((id) => {
              const desc = AGENT_DESCRIPTORS[id];
              const det = detections[id];
              const active = section === id;
              const ready = det.status === "ready";
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSection(id)}
                  className={cn(
                    "w-full rounded-xl border px-3 py-2.5 text-left transition",
                    active
                      ? "border-zinc-200/90 bg-white text-zinc-950 shadow-[0_1px_3px_rgba(0,0,0,0.05)]"
                      : "border-transparent text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "flex h-5 w-5 items-center justify-center rounded-md font-mono text-[9.5px] font-bold",
                          ready ? "bg-zinc-900 text-white" : "bg-zinc-200 text-zinc-500",
                        )}
                      >
                        {getAgentMonogram(id)}
                      </span>
                      <span className="text-xs font-semibold">{desc.name}</span>
                    </div>
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        ready ? "bg-zinc-900" : "bg-zinc-300",
                      )}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 pl-7 font-mono text-[10px] text-zinc-400">
                    <span className="truncate">{det.version ?? "未检测到"}</span>
                    {ready && det.models && (
                      <span className="shrink-0">{det.models.length} 模型</span>
                    )}
                  </div>
                </button>
              );
            })}

            <div className="my-2 border-t border-zinc-200/80" />
            <div className="px-2 pb-0.5 text-[10.5px] font-medium text-zinc-400">工作台偏好</div>

            <button
              type="button"
              onClick={() => setSection("commands")}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition",
                section === "commands"
                  ? "border-zinc-200/90 bg-white font-semibold text-zinc-950 shadow-[0_1px_3px_rgba(0,0,0,0.05)]"
                  : "border-transparent font-medium text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900",
              )}
            >
              <span className="inline-flex items-center gap-2">
                <Slash className="h-3.5 w-3.5 text-zinc-500" />
                <span>快捷指令配方</span>
              </span>
              <span className="font-mono text-[10.5px] text-zinc-400">{commandsDraft.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setSection("general")}
              className={cn(
                "flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition",
                section === "general"
                  ? "border-zinc-200/90 bg-white font-semibold text-zinc-950 shadow-[0_1px_3px_rgba(0,0,0,0.05)]"
                  : "border-transparent font-medium text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900",
              )}
            >
              <Bell className="h-3.5 w-3.5 text-zinc-500" />
              <span>通知与常规</span>
            </button>
          </div>

          <div className="col-span-8 space-y-4 overflow-y-auto bg-white p-5">
            {isAgentSection ? (
              <>
                <div className="rounded-xl border border-zinc-200/90 bg-[#fafafa] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-zinc-900 font-mono text-[10px] font-bold text-white">
                        {getAgentMonogram(selectedAgent)}
                      </span>
                      <span className="text-sm font-semibold text-zinc-950">{descriptor.name}</span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-zinc-700">
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          detection.status === "ready" ? "bg-zinc-900" : "bg-zinc-300",
                        )}
                      />
                      {detection.status === "ready" ? "已就绪" : "未就绪"}
                    </span>
                  </div>

                  <div className="mt-2.5 space-y-1 font-mono text-[11px] text-zinc-500">
                    <div>{detection.detail}</div>
                    {detection.binaryPath && (
                      <div className="break-all">路径：{detection.binaryPath}</div>
                    )}
                    {detection.version && <div>版本：{detection.version}</div>}
                  </div>

                  {detectedModels.length > 0 && (
                    <div className="mt-3 border-t border-zinc-200/80 pt-2.5">
                      <div className="mb-1.5 text-[10.5px] font-medium text-zinc-400">
                        已发现模型 ({detectedModels.length})
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {detectedModels.map((model) => (
                          <span
                            key={model.id || model.name}
                            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2 py-0.5 font-mono text-[11px] text-zinc-700"
                          >
                            <span>{model.name}</span>
                            {model.contextWindow && (
                              <span className="text-[10px] text-zinc-400">
                                {formatCompactTokens(model.contextWindow)}
                              </span>
                            )}
                            {model.supportsImage && <Eye className="h-3 w-3 text-zinc-400" />}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3.5">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-700">
                      默认权限模式
                    </label>
                    <div className="grid grid-cols-4 gap-1 rounded-xl border border-zinc-200/90 bg-[#fafafa] p-1">
                      {descriptor.supportedModes.map((mode) => {
                        const selected = draft.defaultMode === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => updateDraft({ defaultMode: mode })}
                            className={cn(
                              "rounded-lg px-2 py-1.5 text-xs font-medium transition",
                              selected
                                ? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-zinc-200/90"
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
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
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
                        className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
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
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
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
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  {savedTip && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600">
                      <Check className="h-3.5 w-3.5 text-zinc-900" />
                      已保存
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveAgent()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-zinc-700 disabled:opacity-50"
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
                    <h3 className="text-sm font-semibold text-zinc-950">自定义快捷指令（`/`）</h3>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      在输入框开头输入 <code className="rounded bg-zinc-100 px-1">/指令名</code>{" "}
                      快速展开模板；支持{" "}
                      <code className="rounded bg-zinc-100 px-1">{"{{first}}"}</code> /{" "}
                      <code className="rounded bg-zinc-100 px-1">{"{{second}}"}</code>{" "}
                      自动替换为本机就绪模型。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setCommandsDraft((prev) => [
                        ...prev,
                        {
                          id: `cmd_${Date.now()}`,
                          trigger: "custom",
                          label: "自定义配方",
                          description: "",
                          template: "{{first}} 请帮我：",
                        },
                      ])
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:border-zinc-400 hover:text-zinc-950"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>新增</span>
                  </button>
                </div>

                <div className="space-y-3">
                  {commandsDraft.map((cmd, idx) => (
                    <div
                      key={cmd.id}
                      className="space-y-2 rounded-xl border border-zinc-200/90 bg-[#fafafa] p-3"
                    >
                      <div className="flex items-center gap-2">
                        <div className="flex items-center rounded-lg border border-zinc-200 bg-white px-2 py-1">
                          <span className="font-mono text-xs text-zinc-400">/</span>
                          <input
                            type="text"
                            value={cmd.trigger}
                            onChange={(event) =>
                              setCommandsDraft((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, trigger: event.target.value } : item,
                                ),
                              )
                            }
                            className="w-24 bg-transparent font-mono text-xs font-semibold text-zinc-900 focus:outline-none"
                          />
                        </div>
                        <input
                          type="text"
                          value={cmd.label}
                          onChange={(event) =>
                            setCommandsDraft((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, label: event.target.value } : item,
                              ),
                            )
                          }
                          placeholder="名称"
                          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-900 focus:border-zinc-400 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setCommandsDraft((prev) => prev.filter((_, i) => i !== idx))
                          }
                          title="删除指令"
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-900"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={cmd.description}
                        onChange={(event) =>
                          setCommandsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, description: event.target.value } : item,
                            ),
                          )
                        }
                        placeholder="一句话说明（选填）"
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] text-zinc-600 focus:border-zinc-400 focus:outline-none"
                      />
                      <textarea
                        rows={3}
                        value={cmd.template}
                        onChange={(event) =>
                          setCommandsDraft((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, template: event.target.value } : item,
                            ),
                          )
                        }
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed text-zinc-800 focus:border-zinc-400 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-end gap-3 pt-1">
                  {savedTip && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600">
                      <Check className="h-3.5 w-3.5 text-zinc-900" />
                      已保存
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveCommands()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-zinc-700 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? "保存中…" : "保存指令"}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-950">通知与常规偏好</h3>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    管理任务结束提醒与桌面端体验开关。
                  </p>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-2xl border border-zinc-200/90 bg-[#fafafa] p-4">
                  <div>
                    <div className="text-xs font-semibold text-zinc-900">macOS 系统完成通知</div>
                    <div className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                      窗口处于后台时，多模型接力完成、出错或等待交接确认时自动弹出系统通知，点击通知直达对应会话。
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdatePreferences({
                        desktopNotifications: !preferences.desktopNotifications,
                      })
                    }
                    className={cn(
                      "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition",
                      preferences.desktopNotifications ? "bg-zinc-900" : "bg-zinc-300",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-block h-4 w-4 transform rounded-full bg-white shadow transition",
                        preferences.desktopNotifications ? "translate-x-6" : "translate-x-1",
                      )}
                    />
                  </button>
                </div>

                <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 text-xs text-zinc-500 space-y-1.5">
                  <div className="font-semibold text-zinc-900">常用快捷键</div>
                  <div className="grid grid-cols-2 gap-y-1.5 pt-1 font-mono text-[11px]">
                    <span>⌘B · 折叠/展开侧边栏</span>
                    <span>⌘\ · 展开/收起右侧工作台</span>
                    <span>⌘⇧P · 预览浏览器</span>
                    <span>⌘⇧G · 代码变更 / Diff</span>
                    <span>⌘⇧T · 内置终端</span>
                    <span>⌘N · 新建会话</span>
                    <span>⌘, · 打开设置</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
