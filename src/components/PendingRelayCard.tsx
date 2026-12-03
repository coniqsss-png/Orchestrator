import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, ShieldAlert, X } from "lucide-react";
import { buildMentionCatalog } from "../../shared/catalog";
import {
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type PendingRelay,
  type ReasoningEffort,
} from "../../shared/types";
import { ModelLogoIcon } from "./ModelLogo";

interface PendingRelayCardProps {
  pending: PendingRelay;
  detections: Record<AgentId, AgentDetection>;
  onConfirm: (options: {
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
  }) => Promise<void>;
  onCancel: () => Promise<void>;
}

export function PendingRelayCard({
  pending,
  detections,
  onConfirm,
  onCancel,
}: PendingRelayCardProps) {
  const catalog = useMemo(
    () => buildMentionCatalog(detections).filter((item) => item.ready),
    [detections],
  );
  const [targetKey, setTargetKey] = useState(pending.toParticipantKey);
  const [effort, setEffort] = useState<ReasoningEffort | undefined>(pending.toEffort);
  const [extraNote, setExtraNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setTargetKey(pending.toParticipantKey);
    setEffort(pending.toEffort);
    setExtraNote("");
  }, [pending.createdAt, pending.toParticipantKey, pending.toEffort]);

  const selectedModel = useMemo(
    () => catalog.find((item) => item.participantKey === targetKey) ?? null,
    [catalog, targetKey],
  );
  const hasTargetInCatalog = Boolean(selectedModel);
  const supportedEfforts = selectedModel?.supportedEfforts ?? pending.supportedEfforts;

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm({
        extraNote: extraNote.trim() || undefined,
        overrideParticipantKey: targetKey,
        overrideEffort: effort,
      });
    } catch {
      // Error surfaced by parent banner
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onCancel();
    } catch {
      // Error surfaced by parent banner
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="animate-fade-in overflow-hidden rounded-2xl border border-brand-200/70 bg-white shadow-composer ring-4 ring-brand-500/5">
      <div className="flex items-center justify-between gap-2 border-b border-brand-100/70 bg-brand-50/60 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2 font-semibold text-zinc-900">
          <ShieldAlert className="h-3.5 w-3.5 text-brand-600" />
          <span>交接确认 · 等待你放行</span>
        </div>
        <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-500">
          <span className="inline-flex items-center gap-1">
            <ModelLogoIcon handle={pending.fromHandle} className="h-3.5 w-3.5" />
            <span>@{pending.fromHandle}</span>
          </span>
          <ArrowRight className="h-3 w-3 text-brand-500" />
          <span className="inline-flex items-center gap-1 font-semibold text-brand-700">
            <ModelLogoIcon
              agentId={selectedModel?.agentId ?? pending.toAgentId}
              model={selectedModel?.model ?? pending.toModel}
              handle={selectedModel?.handle ?? pending.toHandle}
              badge={selectedModel?.badge}
              className="h-3.5 w-3.5"
            />
            <span>@{selectedModel?.handle ?? pending.toHandle}</span>
          </span>
        </div>
      </div>

      <div className="space-y-3 p-4 text-xs">
        {pending.note && (
          <div className="rounded-xl bg-zinc-50 px-3 py-2 text-[12.5px] leading-relaxed text-zinc-700 ring-1 ring-zinc-200/60 ring-inset">
            {pending.note}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[11px] font-medium text-zinc-500">接棒模型</label>
          <select
            value={targetKey}
            onChange={(event) => {
              const nextKey = event.target.value;
              setTargetKey(nextKey);
              const nextModel = catalog.find((item) => item.participantKey === nextKey);
              setEffort(nextModel?.reasoningEffort ?? nextModel?.supportedEfforts[0]);
            }}
            className="field px-2.5 py-1 text-[12px] font-medium text-zinc-900"
          >
            {!hasTargetInCatalog && (
              <option value={pending.toParticipantKey}>@{pending.toHandle}（未就绪）</option>
            )}
            {catalog.map((item) => (
              <option key={item.participantKey} value={item.participantKey}>
                @{item.handle}
              </option>
            ))}
          </select>

          {supportedEfforts.length > 0 && (
            <>
              <label className="ml-1 text-[11px] font-medium text-zinc-500">思考强度</label>
              <select
                value={effort ?? supportedEfforts[0]}
                onChange={(event) => setEffort(event.target.value as ReasoningEffort)}
                className="field px-2 py-1 text-[11.5px] font-medium text-zinc-800"
              >
                {supportedEfforts.map((eff) => (
                  <option key={eff} value={eff}>
                    {REASONING_EFFORT_LABELS[eff].label}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        <input
          type="text"
          value={extraNote}
          onChange={(event) => setExtraNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void handleConfirm();
            }
          }}
          placeholder="可选：补充一句提醒给下一棒模型（留空直接按原交接内容放行）…"
          className="field w-full px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400"
        />

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleCancel()}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
            <span>取消交接</span>
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{submitting ? "正在唤醒…" : "确认放行"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
