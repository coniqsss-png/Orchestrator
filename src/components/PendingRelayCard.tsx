import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Check, ShieldAlert, X } from "lucide-react";
import { buildMentionCatalog } from "../../shared/catalog";
import {
  PERMISSION_MODE_LABELS,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type PendingRelay,
  type PermissionMode,
  type ReasoningEffort,
} from "../../shared/types";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../lib/asyncGuards";
import { isImeComposing } from "../lib/keyboard";
import {
  canConfirmPendingRelay,
  createInitialPendingRelayFormState,
  getPendingRelayIdentityKey,
  reconcilePendingRelayFormState,
  resolvePendingRelayTargetView,
} from "../lib/pendingRelay";
import { ModelLogoIcon } from "./ModelLogo";

const PERMISSION_MODES: PermissionMode[] = ["plan", "default", "edit", "full-auto"];

export interface PendingRelayCardProps {
  threadId: string;
  pending: PendingRelay;
  currentPermissionMode: PermissionMode;
  detections: Record<AgentId, AgentDetection>;
  disabled?: boolean;
  onConfirm: (options: {
    threadId: string;
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
    overridePermissionMode?: PermissionMode;
  }) => Promise<void>;
  onCancel: (threadId: string) => Promise<void>;
}

export const PendingRelayCard = memo(function PendingRelayCard({
  threadId,
  pending,
  currentPermissionMode,
  detections,
  disabled = false,
  onConfirm,
  onCancel,
}: PendingRelayCardProps) {
  const allCatalog = useMemo(() => buildMentionCatalog(detections), [detections]);
  const readyCatalog = useMemo(
    () => allCatalog.filter((item) => item.ready),
    [allCatalog],
  );

  const [formState, setFormState] = useState(() =>
    createInitialPendingRelayFormState(pending, currentPermissionMode),
  );
  const [submitting, setSubmitting] = useState(false);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const submitSeqRef = useRef(0);
  const lastRelayKeyRef = useRef(getPendingRelayIdentityKey(pending, threadId));
  const currentPermissionModeRef = useRef(currentPermissionMode);
  currentPermissionModeRef.current = currentPermissionMode;
  const knownHandlesRef = useRef<Map<string, string>>(
    new Map([[pending.toParticipantKey, pending.toHandle]]),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      invalidateSingleFlightSeq(submittingRef, submitSeqRef);
    };
  }, []);

  // Reset form state ONLY when a genuinely new pending relay or thread arrives (not on external permissionMode changes)
  const relayKey = getPendingRelayIdentityKey(pending, threadId);
  useEffect(() => {
    const prevKey = lastRelayKeyRef.current;
    if (relayKey === prevKey) return;
    lastRelayKeyRef.current = relayKey;
    invalidateSingleFlightSeq(submittingRef, submitSeqRef);
    setSubmitting(false);
    knownHandlesRef.current.set(pending.toParticipantKey, pending.toHandle);
    setFormState((prev) =>
      reconcilePendingRelayFormState(
        prevKey,
        prev,
        pending,
        currentPermissionModeRef.current,
        threadId,
      ).state,
    );
  }, [relayKey, pending, threadId]);

  const { targetKey, effort, permissionMode, extraNote } = formState;

  const targetView = useMemo(
    () =>
      resolvePendingRelayTargetView(
        pending,
        targetKey,
        allCatalog,
        readyCatalog,
        knownHandlesRef.current.get(targetKey),
      ),
    [pending, targetKey, allCatalog, readyCatalog],
  );

  const controlsDisabled = disabled || submitting;
  const canConfirm = canConfirmPendingRelay(submitting, targetView, disabled);
  const { supportedEfforts, headerTarget, fallbackOption, unavailableReason } = targetView;

  const handleConfirm = async () => {
    if (!canConfirm) return;
    const seq = beginSingleFlightSeq(submittingRef, submitSeqRef);
    if (seq === null) return;
    const targetThreadId = threadId;
    setSubmitting(true);
    try {
      await onConfirm({
        threadId: targetThreadId,
        extraNote: extraNote.trim() || undefined,
        overrideParticipantKey: targetKey,
        overrideEffort: effort,
        overridePermissionMode: permissionMode,
      });
    } catch {
      // Error surfaced by parent banner
    } finally {
      if (finishSingleFlightSeq(submittingRef, submitSeqRef, seq) && mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleCancel = async () => {
    if (controlsDisabled) return;
    const seq = beginSingleFlightSeq(submittingRef, submitSeqRef);
    if (seq === null) return;
    const targetThreadId = threadId;
    setSubmitting(true);
    try {
      await onCancel(targetThreadId);
    } catch {
      // Error surfaced by parent banner
    } finally {
      if (finishSingleFlightSeq(submittingRef, submitSeqRef, seq) && mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <div className="animate-pop-in overflow-hidden rounded-2xl border border-zinc-200/80 bg-white shadow-composer">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-100 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2 font-medium text-zinc-900">
          <ShieldAlert className="h-3.5 w-3.5 text-brand-500" />
          <span>确认交接</span>
        </div>
        <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-500">
          <span className="inline-flex items-center gap-1">
            <ModelLogoIcon handle={pending.fromHandle} className="h-3.5 w-3.5" />
            <span>@{pending.fromHandle}</span>
          </span>
          <ArrowRight className="h-3 w-3 text-zinc-400" />
          <span className="inline-flex items-center gap-1 font-medium text-zinc-900">
            <ModelLogoIcon
              agentId={headerTarget.agentId}
              model={headerTarget.model}
              handle={headerTarget.handle}
              badge={headerTarget.badge}
              className="h-3.5 w-3.5"
            />
            <span>@{headerTarget.handle}</span>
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
            disabled={controlsDisabled}
            onChange={(event) => {
              const nextKey = event.target.value;
              const nextModel = readyCatalog.find((item) => item.participantKey === nextKey);
              if (nextModel) {
                knownHandlesRef.current.set(nextKey, nextModel.handle);
              }
              setFormState((prev) => ({
                ...prev,
                targetKey: nextKey,
                effort: nextModel?.reasoningEffort ?? nextModel?.supportedEfforts[0],
              }));
            }}
            className="field px-2.5 py-1 text-[12px] font-medium text-zinc-900"
          >
            {fallbackOption && (
              <option value={fallbackOption.value} disabled={fallbackOption.disabled}>
                {fallbackOption.label}
              </option>
            )}
            {readyCatalog.map((item) => (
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
                disabled={controlsDisabled}
                onChange={(event) =>
                  setFormState((prev) => ({
                    ...prev,
                    effort: event.target.value as ReasoningEffort,
                  }))
                }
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

          <label className="ml-1 text-[11px] font-medium text-zinc-500">接棒权限</label>
          <select
            value={permissionMode}
            disabled={controlsDisabled}
            onChange={(event) =>
              setFormState((prev) => ({
                ...prev,
                permissionMode: event.target.value as PermissionMode,
              }))
            }
            title={PERMISSION_MODE_LABELS[permissionMode].description}
            className="field px-2 py-1 text-[11.5px] font-medium text-zinc-800"
          >
            {PERMISSION_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {PERMISSION_MODE_LABELS[mode].label}
              </option>
            ))}
          </select>
          {pending.fromPermissionMode === "plan" && permissionMode !== "plan" && (
            <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
              规划 → 实施
            </span>
          )}
        </div>

        {unavailableReason && (
          <div
            role="status"
            className="flex items-center gap-1.5 rounded-xl border border-amber-200/80 bg-amber-50/75 px-3 py-2 text-[11.5px] text-amber-800"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>{unavailableReason}</span>
          </div>
        )}

        <input
          type="text"
          value={extraNote}
          disabled={controlsDisabled}
          onChange={(event) =>
            setFormState((prev) => ({ ...prev, extraNote: event.target.value }))
          }
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposing(event)) {
              event.preventDefault();
              if (canConfirm) {
                void handleConfirm();
              }
            }
          }}
          placeholder="可选：补充一句提醒给下一棒模型（留空直接按原交接内容放行）…"
          className="field w-full px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 disabled:opacity-60"
        />

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void handleCancel()}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" />
            <span>取消交接</span>
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            title={unavailableReason ?? undefined}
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
});
