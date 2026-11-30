import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Eye, Settings } from "lucide-react";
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
import { cn, formatCompactTokens, getAgentTone } from "../lib/utils";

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
  if (det.models && det.models.length > 0) {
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
  thread: Thread,
  detections: Record<AgentId, AgentDetection>,
): ModelOption {
  const models = getModelsForAgent(thread.agentId, detections);
  const normalizedModel =
    thread.agentId === "deepseek-harness" && thread.model.startsWith("deepseek-account::")
      ? thread.model.replace(/^deepseek-account::/, "deepseek-official::")
      : thread.model;
  const byExact = models.find((item) => item.id === normalizedModel);
  if (byExact) return byExact;

  const byName = models.find((item) => item.name === normalizedModel);
  if (byName) return byName;

  if (models[0]) return models[0];

  return {
    id: thread.model,
    name: thread.model || AGENT_DESCRIPTORS[thread.agentId].name,
    agentId: thread.agentId,
    supportedEfforts: [],
  };
}

export function ModelPicker({
  thread,
  detections,
  disabled,
  align = "left",
  direction = "up",
  onSelect,
  onOpenSettings,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [focusedAgent, setFocusedAgent] = useState<AgentId>(thread.agentId);
  const [hoveredModelKey, setHoveredModelKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const activeOption = useMemo(
    () => resolveActiveModelOption(thread, detections),
    [thread, detections],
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
      if (event.key === "Escape") {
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

  const visibleAgents = useMemo(
    () => AGENT_ORDER.filter((id) => detections[id].status !== "disabled"),
    [detections],
  );
  const effectiveFocusedAgent = visibleAgents.includes(focusedAgent)
    ? focusedAgent
    : visibleAgents[0] ?? thread.agentId;
  const activeAgentDisabled = detections[thread.agentId].status === "disabled";

  const modelKey = (item: ModelOption) => `${item.agentId}:${item.id}`;
  const agentModels =
    visibleAgents.length > 0 ? getModelsForAgent(effectiveFocusedAgent, detections) : [];
  const hoveredModel = agentModels.find((item) => modelKey(item) === hoveredModelKey) ?? null;

  const handleChooseModel = async (item: ModelOption, effort?: ReasoningEffort) => {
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
    await onSelect({
      agentId: item.agentId,
      model: item.id,
      reasoningEffort: resolvedEffort,
    });
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen((prev) => {
            const next = !prev;
            if (next) {
              setFocusedAgent(
                visibleAgents.includes(thread.agentId)
                  ? thread.agentId
                  : visibleAgents[0] ?? thread.agentId,
              );
              setHoveredModelKey(
                activeOption.supportedEfforts.length > 0 ? modelKey(activeOption) : null,
              );
            }
            return next;
          });
        }}
        className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] whitespace-nowrap transition hover:bg-zinc-100 disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <span
          className={cn(
            "max-w-[170px] truncate font-normal",
            activeAgentDisabled ? "text-zinc-400" : "text-zinc-800",
          )}
          title={`${activeAgentDescriptor.name} / ${activeOption.name}`}
        >
          {activeOption.name}
        </span>
        {activeAgentDisabled && (
          <span className="shrink-0 rounded bg-zinc-100 px-1 py-0 text-[10px] text-zinc-400">已停用</span>
        )}
        {activeEffort && (
          <span className="shrink-0 font-normal text-zinc-400">
            {REASONING_EFFORT_LABELS[activeEffort].shortLabel}
          </span>
        )}
      </button>

      {open && (
        <div
          className={cn(
            "animate-pop-in absolute z-40 flex",
            direction === "down" ? "top-full mt-2 items-start" : "bottom-full mb-2 items-end",
            align === "right" ? "right-0 flex-row-reverse" : "left-0",
          )}
        >
          {/* Level 1: Agents */}
          <div className="w-56 rounded-2xl border border-zinc-200/80 bg-white shadow-pop">
            <div className="px-3.5 pt-2.5 pb-1.5 text-[11px] font-medium text-zinc-400">智能体</div>
            <div className="max-h-[min(19rem,40vh)] space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
              {visibleAgents.length === 0 ? (
                <div className="px-2.5 py-4 text-center text-xs text-zinc-400">
                  所有智能体均已停用，请在设置中启用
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
                        setFocusedAgent(agentId);
                        setHoveredModelKey(null);
                      }}
                      onClick={() => {
                        setFocusedAgent(agentId);
                        setHoveredModelKey(null);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition",
                        isFocused ? "bg-zinc-100/90" : "hover:bg-zinc-100/70",
                        !ready && "opacity-45",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            ready ? getAgentTone(agentId).dot : "bg-zinc-300",
                          )}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-zinc-900">
                            {desc.name}
                          </div>
                          <div className="text-[11px] text-zinc-400">
                            {ready ? `${modelsCount} 个模型` : "未就绪"}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1 text-zinc-300">
                        {isCurrentAgent && <Check className="h-3.5 w-3.5 text-zinc-700" />}
                        <ChevronRight className="h-3.5 w-3.5" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <div className="border-t border-zinc-100 p-1.5">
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
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-zinc-300" />
              </button>
            </div>
          </div>

          {/* Level 2: Models inside focused Agent */}
          {visibleAgents.length > 0 && (
          <div className={align === "right" ? "pr-2" : "pl-2"}>
            <div className="w-[330px] rounded-2xl border border-zinc-200/80 bg-white shadow-pop">
              <div className="flex items-center justify-between px-3.5 pt-2.5 pb-1.5 text-[11px] font-medium text-zinc-400">
                <span>{AGENT_DESCRIPTORS[effectiveFocusedAgent].name}</span>
                <span className="tabular-nums">{agentModels.length} 个模型</span>
              </div>

              <div className="max-h-[min(19rem,40vh)] space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
                {agentModels.map((item) => {
                  const key = modelKey(item);
                  const isSelected =
                    item.agentId === activeOption.agentId && item.id === activeOption.id;
                  const isHovered = hoveredModelKey === key;
                  const shownEffort = isSelected
                    ? activeEffort
                    : item.defaultEffort ?? item.supportedEfforts[0];

                  return (
                    <button
                      key={key}
                      type="button"
                      onMouseEnter={() =>
                        setHoveredModelKey(item.supportedEfforts.length > 0 ? key : null)
                      }
                      onClick={() => void handleChooseModel(item)}
                      className={cn(
                        "flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition",
                        isSelected
                          ? "bg-zinc-100/90"
                          : isHovered
                            ? "bg-zinc-100/70"
                            : "hover:bg-zinc-100/70",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <span className="truncate text-[13px] font-medium text-zinc-900">
                          {item.name}
                        </span>
                        {item.badge && (
                          <span className="shrink-0 text-[11.5px] font-normal text-zinc-400">
                            · {item.badge}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-400">
                        {item.supportsImage && (
                          <span title="支持图片识别" className="text-zinc-300">
                            <Eye className="h-3.5 w-3.5" />
                          </span>
                        )}
                        {item.contextWindow && (
                          <span className="tabular-nums">
                            {formatCompactTokens(item.contextWindow)}
                          </span>
                        )}
                        {shownEffort && (
                          <span className="text-zinc-500">
                            {REASONING_EFFORT_LABELS[shownEffort].shortLabel}
                          </span>
                        )}
                        {isSelected && <Check className="h-3.5 w-3.5 text-zinc-700" />}
                        {item.supportedEfforts.length > 0 && (
                          <ChevronRight className="h-3.5 w-3.5 text-zinc-300" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          )}

          {/* Level 3: Thinking Effort for hovered model */}
          {hoveredModel && hoveredModel.supportedEfforts.length > 0 && (
            <div className={align === "right" ? "pr-2" : "pl-2"}>
              <div className="w-52 animate-pop-in rounded-2xl border border-zinc-200/80 bg-white p-1.5 shadow-pop">
                <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-zinc-400">
                  <span className="shrink-0">思考强度</span>
                  <span className="truncate font-normal">{hoveredModel.name}</span>
                </div>
                <div className="space-y-0.5">
                  {hoveredModel.supportedEfforts.map((effort) => {
                    const meta = REASONING_EFFORT_LABELS[effort];
                    const isCurrentModel =
                      hoveredModel.agentId === activeOption.agentId &&
                      hoveredModel.id === activeOption.id;
                    const isActiveEffort = isCurrentModel && activeEffort === effort;

                    return (
                      <button
                        key={effort}
                        type="button"
                        onClick={() => void handleChooseModel(hoveredModel, effort)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition",
                          isActiveEffort ? "bg-zinc-100/90" : "hover:bg-zinc-100/70",
                        )}
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-zinc-900">{meta.label}</div>
                          <div className="text-[11px] text-zinc-400">{meta.description}</div>
                        </div>
                        {isActiveEffort && <Check className="h-3.5 w-3.5 shrink-0 text-zinc-700" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
