import type { MentionableModel } from "../../shared/catalog";
import type {
  AgentId,
  PendingRelay,
  PermissionMode,
  ReasoningEffort,
} from "../../shared/types";

export interface PendingRelayFormState {
  targetKey: string;
  effort: ReasoningEffort | undefined;
  permissionMode: PermissionMode;
  extraNote: string;
}

export interface PendingRelayTargetView {
  selectedModel: MentionableModel | null;
  canConfirmTarget: boolean;
  supportedEfforts: ReasoningEffort[];
  headerTarget: {
    agentId?: AgentId;
    model?: string;
    handle: string;
    badge?: string;
  };
  fallbackOption: {
    value: string;
    label: string;
    disabled: true;
  } | null;
  unavailableReason: string | null;
}

/**
 * Stable identity key for a pending relay handoff card.
 * Intentionally excludes external `currentPermissionMode` so unrelated thread
 * permission changes do not wipe user edits inside an open confirmation card.
 */
export function getPendingRelayIdentityKey(
  pending: Pick<PendingRelay, "createdAt" | "toParticipantKey" | "fromHandle">,
  threadId?: string,
): string {
  const base = `${pending.createdAt}\0${pending.toParticipantKey}\0${pending.fromHandle}`;
  return threadId ? `${threadId}\0${base}` : base;
}

export function createInitialPendingRelayFormState(
  pending: Pick<PendingRelay, "toParticipantKey" | "toEffort" | "suggestedPermissionMode">,
  currentPermissionMode: PermissionMode,
): PendingRelayFormState {
  return {
    targetKey: pending.toParticipantKey,
    effort: pending.toEffort,
    permissionMode: pending.suggestedPermissionMode ?? currentPermissionMode,
    extraNote: "",
  };
}

/**
 * Reconciles form state when props update: preserves user edits as long as the
 * pending relay identity is unchanged, and resets cleanly when a new relay arrives.
 */
export function reconcilePendingRelayFormState(
  prevRelayKey: string,
  prevState: PendingRelayFormState,
  nextPending: Pick<
    PendingRelay,
    "createdAt" | "toParticipantKey" | "fromHandle" | "toEffort" | "suggestedPermissionMode"
  >,
  nextCurrentPermissionMode: PermissionMode,
  threadId?: string,
): { relayKey: string; state: PendingRelayFormState; reset: boolean } {
  const nextRelayKey = getPendingRelayIdentityKey(nextPending, threadId);
  if (nextRelayKey === prevRelayKey) {
    return { relayKey: prevRelayKey, state: prevState, reset: false };
  }
  return {
    relayKey: nextRelayKey,
    state: createInitialPendingRelayFormState(nextPending, nextCurrentPermissionMode),
    reset: true,
  };
}

function parseFallbackParticipant(participantKey: string): {
  agentId?: AgentId;
  model?: string;
  handle: string;
} {
  const sepIdx = participantKey.indexOf("::");
  if (sepIdx <= 0) {
    return { handle: participantKey || "未知模型" };
  }
  const agentPart = participantKey.slice(0, sepIdx) as AgentId;
  const modelPart = participantKey.slice(sepIdx + 2);
  return {
    agentId: agentPart,
    model: modelPart || undefined,
    handle: modelPart || agentPart,
  };
}

/**
 * Resolves the active relay target against the current ready/all CLI catalogs.
 * When `targetKey` (whether initial or manually overridden) is absent or unready
 * after a rescan, produces a disabled fallback `<option>` bound to `targetKey`
 * and blocks confirmation until the user selects a ready target.
 */
export function resolvePendingRelayTargetView(
  pending: Pick<
    PendingRelay,
    "toParticipantKey" | "toAgentId" | "toModel" | "toHandle" | "supportedEfforts"
  >,
  targetKey: string,
  allCatalog: readonly MentionableModel[],
  readyCatalog: readonly MentionableModel[],
  lastKnownHandle?: string,
): PendingRelayTargetView {
  const readyModel = readyCatalog.find((item) => item.participantKey === targetKey) ?? null;
  if (readyModel) {
    return {
      selectedModel: readyModel,
      canConfirmTarget: true,
      supportedEfforts: readyModel.supportedEfforts,
      headerTarget: {
        agentId: readyModel.agentId,
        model: readyModel.model,
        handle: readyModel.handle,
        badge: readyModel.badge,
      },
      fallbackOption: null,
      unavailableReason: null,
    };
  }

  const unreadyMatch = allCatalog.find((item) => item.participantKey === targetKey) ?? null;
  const isInitialTarget = targetKey === pending.toParticipantKey;
  const parsed = parseFallbackParticipant(targetKey);

  const handle =
    unreadyMatch?.handle ??
    lastKnownHandle ??
    (isInitialTarget ? pending.toHandle : parsed.handle);
  const agentId =
    unreadyMatch?.agentId ?? (isInitialTarget ? pending.toAgentId : parsed.agentId);
  const model =
    unreadyMatch?.model ?? (isInitialTarget ? pending.toModel : parsed.model);
  const badge = unreadyMatch?.badge;
  const supportedEfforts =
    unreadyMatch?.supportedEfforts ?? (isInitialTarget ? pending.supportedEfforts : []);

  const unavailableReason =
    readyCatalog.length > 0
      ? "当前选中的接棒模型未就绪，请在上方切换为其他已就绪模型后再放行。"
      : "当前暂无已就绪的可用模型，请先在设置中检测并启用智能体后再放行。";

  return {
    selectedModel: null,
    canConfirmTarget: false,
    supportedEfforts,
    headerTarget: {
      agentId,
      model,
      handle,
      badge,
    },
    fallbackOption: {
      value: targetKey,
      label: `@${handle}（未就绪）`,
      disabled: true,
    },
    unavailableReason,
  };
}

export function canConfirmPendingRelay(
  submitting: boolean,
  targetView: Pick<PendingRelayTargetView, "canConfirmTarget">,
  disabled = false,
): boolean {
  return !disabled && !submitting && targetView.canConfirmTarget;
}
