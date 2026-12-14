import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Search, Settings, X } from "lucide-react";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type ModelOption,
  type ReasoningEffort,
  type Thread,
} from "../../shared/types";
import { tryBeginSingleFlight } from "../lib/asyncGuards";
import { isImeComposing } from "../lib/keyboard";
import { useAnimatedPresence } from "../lib/motion";
import { areModelPickerPropsEqual } from "../lib/renderMemo";
import { cn, formatCompactTokens } from "../lib/utils";
import { ModelLogoAvatar, ModelLogoIcon } from "./ModelLogo";

interface ModelPickerProps {
  thread: Thread;
  detections: Record<AgentId, AgentDetection>;
  disabled?: boolean;
  align?: "left" | "right";
  direction?: "up" | "down";
  onSelect: (selection: {
    agentId: AgentId;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }) => Promise<void>;
  onOpenSettings: () => void;
}

function getModelsForAgent(agentId: AgentId, detections: Record<AgentId, AgentDetection>): ModelOption[] {
  const det = detections[agentId];
  if (det?.models && det.models.length > 0) {
    return det.models;
  }
  return [
    {
      id: "",
      name: AGENT_DESCRIPTORS[agentId].name,
      agentId,
      supportedEfforts: [],
    },
  ];
}

export function resolveActiveModelOption(
  thread: Pick<Thread, "agentId" | "model">,
  detections: Record<AgentId, AgentDetection>,
): ModelOption {
  const models = getModelsForAgent(thread.agentId, detections);
  const normalizedModel =
    thread.agentId === "deepseek-harness" && thread.model.startsWith("deepseek-account::")
      ? thread.model.replace(/^deepseek-account::/, "deepseek-official::")
      : thread.model;
  const byExact = models.find((item) => item.id === normalizedModel);
  if (byExact) return byExact;

  // Antigravity groups effort-suffixed CLI IDs (e.g. `claude-opus-5-5-high`) under family IDs
  if (thread.agentId === "antigravity" && normalizedModel) {
    const strippedEffort = normalizedModel.replace(/-(?:low|medium|high|xhigh|max)$/i, "");
    if (strippedEffort !== normalizedModel) {
      const byFamily = models.find(
        (item) => item.id.toLowerCase() === strippedEffort.toLowerCase(),
      );
      if (byFamily) return byFamily;
    }
  }

  const lower = normalizedModel.toLowerCase();
  if (lower) {
    const byIdCi = models.find((item) => item.id.toLowerCase() === lower);
    if (byIdCi) return byIdCi;

    const byName = models.find(
      (item) => item.name === normalizedModel || item.name.toLowerCase() === lower,
    );
    if (byName) return byName;
  }

  if (models[0]) return models[0];

  return {
    id: thread.model,
    name: thread.model || AGENT_DESCRIPTORS[thread.agentId].name,
    agentId: thread.agentId,
    supportedEfforts: [],
  };
}

export const ModelPicker = memo(function ModelPicker({
  thread,
  detections,
  disabled,
  align = "left",
  direction = "up",
  onSelect,
  onOpenSettings,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const presence = useAnimatedPresence(open, 130);
  const [focusedAgent, setFocusedAgent] = useState<AgentId>(thread.agentId);
  const [hoveredModelKey, setHoveredModelKey] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [popupBounds, setPopupBounds] = useState<{ height: number; maxWidth: number }>({
    height: 320,
    maxWidth: 468,
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const selectingRef = useRef(false);

  const activeOption = useMemo(
    () => resolveActiveModelOption({ agentId: thread.agentId, model: thread.model }, detections),
    [thread.agentId, thread.model, detections],
  );
  const activeAgentDescriptor = AGENT_DESCRIPTORS[thread.agentId];

  const activeEffort: ReasoningEffort | undefined =
    activeOption.supportedEfforts.length > 0
      ? thread.reasoningEffort && activeOption.supportedEfforts.includes(thread.reasoningEffort)
        ? thread.reasoningEffort
        : activeOption.defaultEffort ?? activeOption.supportedEfforts[0]
      : undefined;

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const updateBounds = () => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const mainRect = el.closest("main")?.getBoundingClientRect();
      const leftEdge = mainRect?.left ?? 0;
      const rightEdge = mainRect?.right ?? window.innerWidth;

      const availableHeight =
        direction === "down"
          ? window.innerHeight - rect.bottom - 20
          : rect.top - 20;
      const availableWidth =
        align === "right"
          ? rect.right - leftEdge - 16
          : rightEdge - rect.left - 16;

      setPopupBounds({
        height: Math.max(220, Math.min(340, Math.floor(availableHeight))),
        maxWidth: Math.max(280, Math.min(468, Math.floor(availableWidth))),
      });
    };
    updateBounds();
    window.addEventListener("resize", updateBounds);
    return () => window.removeEventListener("resize", updateBounds);
  }, [open, direction, align]);

  const { visibleAgents, unreadyCount } = useMemo(() => {
    const enabled = AGENT_ORDER.filter((id) => detections[id]?.status !== "disabled");
    const ready = enabled.filter((id) => detections[id]?.status === "ready");
    if (ready.length > 0) {
      return {
        visibleAgents: ready,
        unreadyCount: enabled.length - ready.length,
      };
    }
    return {
      visibleAgents: enabled,
      unreadyCount: 0,
    };
  }, [detections]);

  const effectiveFocusedAgent = visibleAgents.includes(focusedAgent)
    ? focusedAgent
    : visibleAgents[0] ?? thread.agentId;
  const activeAgentDisabled = detections[thread.agentId]?.status === "disabled";

  const modelKey = (item: ModelOption) => `${item.agentId}:${item.id}`;
  const isFocusedAgentReady = detections[effectiveFocusedAgent]?.status === "ready";
  const allAgentModels = useMemo(
    () =>
      visibleAgents.length > 0 ? getModelsForAgent(effectiveFocusedAgent, detections) : [],
    [visibleAgents.length, effectiveFocusedAgent, detections],
  );
  const agentModels = useMemo(() => {
    const trimmedSearch = modelSearch.trim().toLowerCase();
    if (!trimmedSearch) return allAgentModels;
    return allAgentModels.filter(
      (m) =>
        m.name.toLowerCase().includes(trimmedSearch) ||
        m.id.toLowerCase().includes(trimmedSearch) ||
        (m.badge ?? "").toLowerCase().includes(trimmedSearch),
    );
  }, [allAgentModels, modelSearch]);

  const hoveredModel = agentModels.find((item) => modelKey(item) === hoveredModelKey) ?? null;
  const selectedInAgent =
    agentModels.find(
      (item) => item.agentId === activeOption.agentId && item.id === activeOption.id,
    ) ?? null;
  const effortTargetModel =
    hoveredModel ?? selectedInAgent ?? agentModels[0] ?? null;

  const getShownEffort = (item: ModelOption): ReasoningEffort | undefined => {
    if (item.supportedEfforts.length === 0) return undefined;
    const isCurrent = item.agentId === activeOption.agentId && item.id === activeOption.id;
    if (isCurrent && activeEffort) return activeEffort;
    return item.defaultEffort ?? item.supportedEfforts[0];
  };

  const handleChooseModel = async (item: ModelOption, effort?: ReasoningEffort) => {
    if (!tryBeginSingleFlight(selectingRef)) return;
    const resolvedEffort =
      item.supportedEfforts.length > 0
        ? effort ??
          (item.agentId === thread.agentId &&
          item.id === activeOption.id &&
          thread.reasoningEffort &&
          item.supportedEfforts.includes(thread.reasoningEffort)
            ? thread.reasoningEffort
            : item.defaultEffort ?? item.supportedEfforts[0])
        : undefined;

    setOpen(false);
    try {
      await onSelect({
        agentId: item.agentId,
        model: item.id,
        reasoningEffort: resolvedEffort,
      });
    } catch {
      // Error surfaced by parent banner
    } finally {
      selectingRef.current = false;
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (open) {
            setOpen(false);
            return;
          }
          setFocusedAgent(
            visibleAgents.includes(thread.agentId)
              ? thread.agentId
              : visibleAgents[0] ?? thread.agentId,
          );
          setHoveredModelKey(null);
          setModelSearch("");
          setOpen(true);
        }}
        className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] whitespace-nowrap transition-colors hover:bg-zinc-100 disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <ModelLogoIcon
          agentId={activeOption.agentId}
          model={activeOption.id}
          handle={activeOption.name}
          badge={activeOption.badge}
          muted={activeAgentDisabled}
          className="h-3.5 w-3.5"
        />
        <span
          className={cn(
            "max-w-[148px] truncate font-normal",
            activeAgentDisabled ? "text-zinc-400" : "text-zinc-700",
          )}
          title={`${activeAgentDescriptor.name} / ${activeOption.name}`}
        >
          {activeOption.name}
        </span>
        {activeAgentDisabled && (
          <span className="shrink-0 rounded bg-zinc-100 px-1 py-0 text-[10px] text-zinc-400">
            已停用
          </span>
        )}
        {activeEffort && (
          <span className="shrink-0 font-normal text-zinc-400">
            {REASONING_EFFORT_LABELS[activeEffort].shortLabel}
          </span>
        )}
      </button>

      {presence.mounted && (
        <div
          style={{
            height: `${popupBounds.height}px`,
            width: `${popupBounds.maxWidth}px`,
          }}
          className={cn(
            "gpu-layer absolute z-40 flex flex-col overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-pop",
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
          {/* Unified Two-Pane Surface: Ready Agents (Left Rail) + Models & Fixed-Height Effort Slot (Right Pane) */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left Rail: Ready Agents */}
            <div className="flex w-[154px] shrink-0 flex-col border-r border-zinc-100 bg-zinc-50/50">
              <div className="flex h-9 shrink-0 items-center px-3 text-[11px] font-medium text-zinc-400">
                智能体
              </div>
              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
                {visibleAgents.length === 0 ? (
                  <div className="px-2 py-4 text-center text-[11.5px] text-zinc-400">
                    全部已停用
                  </div>
                ) : (
                  visibleAgents.map((agentId) => {
                    const desc = AGENT_DESCRIPTORS[agentId];
                    const det = detections[agentId];
                    const modelsCount = getModelsForAgent(agentId, detections).length;
                    const isCurrentAgent = thread.agentId === agentId;
                    const isFocused = effectiveFocusedAgent === agentId;
                    const ready = det.status === "ready";

                    return (
                      <button
                        key={agentId}
                        type="button"
                        onMouseEnter={() => {
                          if (focusedAgent !== agentId) {
                            setFocusedAgent(agentId);
                            setHoveredModelKey(null);
                            setModelSearch("");
                          }
                        }}
                        onClick={() => {
                          setFocusedAgent(agentId);
                          setHoveredModelKey(null);
                          setModelSearch("");
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-1.5 rounded-xl px-2.5 py-1.5 text-left transition",
                          isFocused
                            ? "bg-white text-zinc-900 shadow-card"
                            : "text-zinc-700 hover:bg-black/[0.04]",
                          !ready && "opacity-45",
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <ModelLogoAvatar agentId={agentId} size="sm" muted={!ready} />
                          <div className="min-w-0">
                            <div className="truncate text-[12.5px] font-medium text-zinc-900">
                              {desc.shortName}
                            </div>
                            <div className="text-[10.5px] text-zinc-400">
                              {ready ? `${modelsCount} 个模型` : "未就绪"}
                            </div>
                          </div>
                        </div>
                        {isCurrentAgent && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-zinc-700" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right Pane: Models List + Fixed-Height Effort Slot (zero layout shift on hover!) */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
              <div className="flex h-9 shrink-0 items-center justify-between gap-2 px-3.5 text-[11px] font-medium text-zinc-400">
                <span className="truncate">{AGENT_DESCRIPTORS[effectiveFocusedAgent].name}</span>
                {allAgentModels.length > 10 ? (
                  <div className="relative flex w-36 shrink-0 items-center">
                    <Search className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-400" />
                    <input
                      type="text"
                      value={modelSearch}
                      onChange={(event) => setModelSearch(event.target.value)}
                      onKeyDown={(event) => {
                        if (isImeComposing(event)) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          if (isFocusedAgentReady && agentModels.length > 0) {
                            void handleChooseModel(agentModels[0]);
                          }
                        }
                      }}
                      placeholder={`搜索 ${allAgentModels.length} 个模型…`}
                      className="h-6 w-full rounded-lg bg-zinc-100/80 pr-5 pl-6 text-[11px] font-normal text-zinc-800 placeholder:text-zinc-400 focus:bg-zinc-100 focus:outline-none"
                    />
                    {modelSearch && (
                      <button
                        type="button"
                        onClick={() => setModelSearch("")}
                        className="absolute right-1.5 text-zinc-400 hover:text-zinc-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="shrink-0 tabular-nums">{allAgentModels.length} 个模型</span>
                )}
              </div>

              <div
                key={effectiveFocusedAgent}
                className="animate-tab-in min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-1.5"
              >
                {agentModels.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-zinc-400">未找到匹配模型</div>
                ) : (
                  agentModels.map((item) => {
                    const key = modelKey(item);
                    const isSelected =
                      item.agentId === activeOption.agentId && item.id === activeOption.id;
                    const isHovered = hoveredModelKey === key;
                    const shownEffort = getShownEffort(item);
                    const metaParts = [
                      item.badge,
                      item.contextWindow ? formatCompactTokens(item.contextWindow) : null,
                      item.supportsImage ? "视觉" : null,
                    ].filter(Boolean);

                    return (
                      <button
                        key={key}
                        type="button"
                        onMouseEnter={() => {
                          if (hoveredModelKey !== key) setHoveredModelKey(key);
                        }}
                        onClick={() => void handleChooseModel(item)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors",
                          isSelected
                            ? "bg-zinc-100/90"
                            : isHovered
                              ? "bg-zinc-100/60"
                              : "hover:bg-zinc-100/60",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <ModelLogoIcon
                            agentId={item.agentId}
                            model={item.id}
                            handle={item.name}
                            badge={item.badge}
                            className="h-4 w-4"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-medium text-zinc-900">
                              {item.name}
                            </div>
                            {metaParts.length > 0 && (
                              <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                                {metaParts.join(" · ")}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {shownEffort && (
                            <span className="text-[11px] text-zinc-400">
                              {REASONING_EFFORT_LABELS[shownEffort].shortLabel}
                            </span>
                          )}
                          {isSelected && <Check className="h-3.5 w-3.5 text-zinc-700" />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Fixed-Height Thinking Effort Slot (never mounts/unmounts on hover -> zero jitter!) */}
              {effortTargetModel && (
                <div className="flex h-[62px] shrink-0 flex-col justify-center border-t border-zinc-100 px-3">
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                    <span className="shrink-0 font-medium">思考强度</span>
                    <span className="truncate">{effortTargetModel.name}</span>
                  </div>
                  {effortTargetModel.supportedEfforts.length > 0 ? (
                    <div className="flex h-7 items-center gap-0.5 rounded-xl bg-zinc-100/80 p-0.5">
                      {effortTargetModel.supportedEfforts.map((effort) => {
                        const meta = REASONING_EFFORT_LABELS[effort];
                        const currentEff = getShownEffort(effortTargetModel);
                        const isCurrent = currentEff === effort;
                        return (
                          <button
                            key={effort}
                            type="button"
                            title={meta.description}
                            onClick={() => void handleChooseModel(effortTargetModel, effort)}
                            className={cn(
                              "flex h-full flex-1 items-center justify-center rounded-lg px-2 text-[11.5px] font-medium transition-colors",
                              isCurrent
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
            </div>
          </div>

          {/* Quiet Footer (always visible, never clipped off-screen) */}
          <div className="shrink-0 border-t border-zinc-100 bg-white px-2 py-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              className="flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[12px] text-zinc-500 transition hover:bg-zinc-100/70 hover:text-zinc-900"
            >
              <span className="inline-flex items-center gap-2">
                <Settings className="h-3.5 w-3.5 text-zinc-400" />
                <span>管理本机智能体</span>
                {unreadyCount > 0 && (
                  <span className="text-[11px] text-zinc-400">· {unreadyCount} 未就绪</span>
                )}
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-zinc-300" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}, areModelPickerPropsEqual);
