import { useMemo, useState } from "react";
import { ArrowRight, Check, ShieldAlert, X } from "lucide-react";
import { buildMentionCatalog } from "../../shared/catalog";
import {
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type PendingRelay,
  type ReasoningEffort,
} from "../../shared/types";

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

  const selectedModel = useMemo(
    () => catalog.find((item) => item.participantKey === targetKey) ?? null,
    [catalog, targetKey],
  );
  const supportedEfforts = selectedModel?.supportedEfforts ?? pending.supportedEfforts;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onConfirm({
        extraNote: extraNote.trim() || undefined,
        overrideParticipantKey: targetKey,
        overrideEffort: effort,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="animate-fade-in overflow-hidden rounded-2xl border border-zinc-300 border-l-[3px] border-l-zinc-900 bg-white shadow-[0_4px_20px_rgba(0,0,0,0.05)]">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-200/80 bg-[#fafafa] px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2 font-semibold text-zinc-900">
          <ShieldAlert className="h-3.5 w-3.5 text-zinc-900" />
          <span>交接确认 · 等待你放行</span>
        </div>
        <div className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-500">
          <span>@{pending.fromHandle}</span>
          <ArrowRight className="h-3 w-3 text-zinc-900" />
          <span className="font-semibold text-zinc-950">
            @{selectedModel?.handle ?? pending.toHandle}
          </span>
        </div>
      </div>

      <div className="space-y-3 p-4 text-xs">
        {pending.note && (
          <div className="rounded-xl border border-zinc-200/80 bg-[#fafafa] px-3 py-2 text-[12.5px] leading-relaxed text-zinc-700">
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
            className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11.5px] font-medium text-zinc-900 focus:border-zinc-400 focus:outline-none"
          >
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
                className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11.5px] font-medium text-zinc-800 focus:border-zinc-400 focus:outline-none"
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
          className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
        />

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void onCancel()}
            className="inline-flex items-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
            <span>取消交接</span>
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-zinc-700 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{submitting ? "正在唤醒…" : "确认放行"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
