import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Eye, Settings } from "lucide-react";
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
import { cn, formatCompactTokens, getAgentMonogram, getAgentTone } from "../lib/utils";

interface ModelPickerProps {
  thread: Thread;
  detections: Record<AgentId, AgentDetection>;
  disabled?: boolean;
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
  const byExact = models.find((item) => item.id === thread.model);
  if (byExact) return byExact;

  const byName = models.find((item) => item.name === thread.model);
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

  const modelKey = (item: ModelOption) => `${item.agentId}:${item.id}`;
  const agentModels = getModelsForAgent(focusedAgent, detections);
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
              setFocusedAgent(thread.agentId);
              setHoveredModelKey(
                activeOption.supportedEfforts.length > 0 ? modelKey(activeOption) : null,
              );
            }
            return next;
          });
        }}
        className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs whitespace-nowrap transition hover:bg-zinc-100 disabled:opacity-50 disabled:hover:bg-transparent"
      >
        <span
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", getAgentTone(thread.agentId).dot)}
        />
        <span className="hidden text-zinc-500 @[720px]:inline">{activeAgentDescriptor.shortName}</span>
        <span className="hidden text-zinc-300 @[720px]:inline">/</span>
        <span className="font-medium text-zinc-800">{activeOption.name}</span>
        {activeEffort && (
          <span className="text-zinc-400">
            {REASONING_EFFORT_LABELS[activeEffort].shortLabel}
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
      </button>

      {open && (
        <div className="absolute bottom-full left-0 z-40 mb-2 flex animate-pop-in items-end">
          {/* Level 1: Agents */}
          <div className="w-56 rounded-xl border border-zinc-200/70 bg-white shadow-pop">
            <div className="px-3.5 pt-2.5 pb-1.5 text-[11.5px] font-medium text-zinc-400">智能体</div>
            <div className="space-y-0.5 px-1 pb-1">
              {AGENT_ORDER.map((agentId) => {
                const desc = AGENT_DESCRIPTORS[agentId];
                const det = detections[agentId];
                const modelsCount = getModelsForAgent(agentId, detections).length;
                const isCurrentAgent = thread.agentId === agentId;
                const isFocused = focusedAgent === agentId;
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
                      "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                      isFocused ? "bg-zinc-100" : "hover:bg-zinc-100",
                      !ready && "opacity-50",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          "flex h-6 w-6 shrink-0 items-center justify-center rounded-md font-mono text-[9.5px] font-bold",
                          ready
                            ? cn(getAgentTone(agentId).avatar, "shadow-card")
                            : "border border-zinc-200 bg-zinc-50 text-zinc-400",
                        )}
                      >
                        {getAgentMonogram(agentId)}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-zinc-900">
                          {desc.name}
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          {ready ? `${modelsCount} 个模型` : "未就绪"}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 text-zinc-400">
                      {isCurrentAgent && <Check className="h-3.5 w-3.5 text-brand-600" />}
                      <ChevronRight className="h-3.5 w-3.5" />
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="border-t border-zinc-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <span className="inline-flex items-center gap-2">
                  <Settings className="h-3.5 w-3.5 text-zinc-400" />
                  <span>管理本机智能体</span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
              </button>
            </div>
          </div>

          {/* Level 2: Models inside focused Agent */}
          <div className="pl-1.5">
            <div className="w-72 rounded-xl border border-zinc-200/70 bg-white shadow-pop">
              <div className="flex items-center justify-between px-3.5 pt-2.5 pb-1.5 text-[11.5px] font-medium text-zinc-400">
                <span>{AGENT_DESCRIPTORS[focusedAgent].name}</span>
                <span>{agentModels.length} 个模型</span>
              </div>

              <div className="max-h-80 space-y-0.5 overflow-y-auto px-1 pb-1">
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
                        "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                        isSelected
                          ? "bg-brand-50/70"
                          : isHovered
                            ? "bg-zinc-100"
                            : "hover:bg-zinc-100",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-zinc-900">
                          {item.name}
                        </span>
                        {shownEffort && (
                          <span className="shrink-0 text-[12px] text-zinc-400">
                            {REASONING_EFFORT_LABELS[shownEffort].shortLabel}
                          </span>
                        )}
                        {item.badge && (
                          <span className="shrink-0 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
                            {item.badge}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 text-zinc-400">
                        {item.supportsImage && (
                          <span title="支持图片识别" className="text-zinc-400">
                            <Eye className="h-3 w-3" />
                          </span>
                        )}
                        {item.contextWindow && (
                          <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
                            {formatCompactTokens(item.contextWindow)}
                          </span>
                        )}
                        {isSelected && <Check className="h-3.5 w-3.5 text-brand-600" />}
                        {item.supportedEfforts.length > 0 && (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Level 3: Thinking Effort for hovered model */}
          {hoveredModel && hoveredModel.supportedEfforts.length > 0 && (
            <div className="pl-1.5">
              <div className="w-52 animate-pop-in rounded-xl border border-zinc-200/70 bg-white p-1 shadow-pop">
                <div className="px-2.5 pt-1.5 pb-1 text-[11.5px] font-medium text-zinc-400">
                  思考强度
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
                          "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition",
                          isActiveEffort ? "bg-brand-50/70" : "hover:bg-zinc-100",
                        )}
                      >
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-zinc-900">{meta.label}</div>
                          <div className="text-[11px] text-zinc-400">{meta.description}</div>
                        </div>
                        {isActiveEffort && <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" />}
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
