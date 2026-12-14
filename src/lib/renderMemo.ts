import type {
  SessionUsageSnapshot,
  Thread,
  Turn,
  UsageStats,
  Workspace,
} from "../../shared/types";
import type { VisualArtifact } from "../../shared/visualBlocks";

type PropComparatorMap<T extends object> = {
  [K in keyof T]?: (prev: T[K], next: T[K]) => boolean;
};

function areShallowRecordsEqual<T extends object>(
  prev: T | undefined,
  next: T | undefined,
): boolean {
  if (Object.is(prev, next)) return true;
  if (!prev || !next) return false;
  const prevKeys = Object.keys(prev) as Array<keyof T>;
  const nextKeys = Object.keys(next) as Array<keyof T>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i];
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    if (!Object.is(prev[key], next[key])) return false;
  }
  return true;
}

function areSessionSnapshotsEqual(
  prev: Omit<SessionUsageSnapshot, "sessionId" | "updatedAt"> | undefined,
  next: Omit<SessionUsageSnapshot, "sessionId" | "updatedAt"> | undefined,
): boolean {
  return areShallowRecordsEqual(prev, next);
}

export function areUsageStatsEqual(
  prev: UsageStats | undefined,
  next: UsageStats | undefined,
): boolean {
  if (Object.is(prev, next)) return true;
  if (!prev || !next) return false;
  return (
    prev.scope === next.scope &&
    prev.contextTokens === next.contextTokens &&
    prev.inputTokens === next.inputTokens &&
    prev.outputTokens === next.outputTokens &&
    prev.totalTokens === next.totalTokens &&
    prev.cacheReadTokens === next.cacheReadTokens &&
    prev.cacheWriteTokens === next.cacheWriteTokens &&
    prev.cumulativeInputTokens === next.cumulativeInputTokens &&
    prev.cumulativeOutputTokens === next.cumulativeOutputTokens &&
    prev.cumulativeCacheReadTokens === next.cumulativeCacheReadTokens &&
    prev.cumulativeCacheWriteTokens === next.cumulativeCacheWriteTokens &&
    prev.cumulativeTotalTokens === next.cumulativeTotalTokens &&
    prev.apiCalls === next.apiCalls &&
    prev.completedToolCalls === next.completedToolCalls &&
    prev.cacheReportedCalls === next.cacheReportedCalls &&
    prev.cacheReportedPromptTokens === next.cacheReportedPromptTokens &&
    prev.cacheReportedReadTokens === next.cacheReportedReadTokens &&
    prev.turnUsageUnknown === next.turnUsageUnknown &&
    prev.auxiliaryTotalTokens === next.auxiliaryTotalTokens &&
    prev.auxiliaryBillableTokens === next.auxiliaryBillableTokens &&
    areSessionSnapshotsEqual(prev.sessionSnapshot, next.sessionSnapshot)
  );
}

function looksLikeLegacyUsageJson(content: string): boolean {
  const trimmed = content.trim();
  return trimmed.startsWith("{") && trimmed.endsWith("}");
}

export function areTurnArraysEqual(
  prev: readonly Turn[],
  next: readonly Turn[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

export function areVisualArtifactArraysEqual(
  prev: readonly VisualArtifact[] | undefined,
  next: readonly VisualArtifact[] | undefined,
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

function areComposerRelevantTurnFieldsEqual(prev: Turn, next: Turn): boolean {
  if (prev === next) return true;
  if (
    prev.id !== next.id ||
    prev.role !== next.role ||
    prev.status !== next.status ||
    prev.agentId !== next.agentId ||
    prev.model !== next.model ||
    prev.memberId !== next.memberId ||
    prev.memberHandle !== next.memberHandle ||
    prev.providerSessionId !== next.providerSessionId ||
    Boolean(prev.parallelWorktree) !== Boolean(next.parallelWorktree) ||
    !areUsageStatsEqual(prev.usage, next.usage)
  ) {
    return false;
  }
  // Preserve ContextWindowIndicator's legacy JSON usage recovery if usage is absent.
  if (
    !prev.usage &&
    !next.usage &&
    (looksLikeLegacyUsageJson(prev.content) || looksLikeLegacyUsageJson(next.content))
  ) {
    return prev.content === next.content;
  }
  return true;
}

/**
 * Compares two Thread objects across every field observed by Composer and its child
 * ContextWindowIndicator, allowing Composer to skip 60fps streaming re-renders when
 * only running turn text/thinking/toolCalls changed.
 */
export function areComposerThreadsEqual(prev: Thread, next: Thread): boolean {
  if (prev === next) return true;
  if (
    prev.id !== next.id ||
    prev.workspaceId !== next.workspaceId ||
    prev.mode !== next.mode ||
    prev.agentId !== next.agentId ||
    prev.permissionMode !== next.permissionMode ||
    prev.model !== next.model ||
    prev.reasoningEffort !== next.reasoningEffort ||
    prev.members !== next.members ||
    prev.groupMode !== next.groupMode ||
    prev.groupMaxRounds !== next.groupMaxRounds ||
    prev.memberEfforts !== next.memberEfforts ||
    prev.providerSessionIds !== next.providerSessionIds ||
    prev.memberSessionIds !== next.memberSessionIds ||
    prev.memberPendingCompaction !== next.memberPendingCompaction ||
    prev.turns.length !== next.turns.length
  ) {
    return false;
  }
  for (let i = 0; i < prev.turns.length; i += 1) {
    if (!areComposerRelevantTurnFieldsEqual(prev.turns[i], next.turns[i])) {
      return false;
    }
  }
  return true;
}

function getLatestAssistantTurnStatus(turns: readonly Turn[]): Turn["status"] | null {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i].role === "assistant") {
      return turns[i].status;
    }
  }
  return null;
}

/**
 * Compares two Thread objects across every field observed by WorkbenchPanel and GitPanel
 * (thread identity, session bindings, member efforts, worktree metadata, and latest
 * assistant turn completion status for the worktree merge guard).
 */
export function areWorkbenchThreadsEqual(prev: Thread, next: Thread): boolean {
  if (prev === next) return true;
  if (
    prev.id !== next.id ||
    prev.worktreePath !== next.worktreePath ||
    prev.worktreeBranch !== next.worktreeBranch ||
    prev.worktreeBaseBranch !== next.worktreeBaseBranch ||
    prev.worktreeBaseHead !== next.worktreeBaseHead ||
    prev.memberSessionIds !== next.memberSessionIds ||
    prev.memberEfforts !== next.memberEfforts ||
    prev.providerSessionIds !== next.providerSessionIds
  ) {
    return false;
  }
  if (prev.worktreeBranch) {
    return getLatestAssistantTurnStatus(prev.turns) === getLatestAssistantTurnStatus(next.turns);
  }
  return true;
}

export function arePropsEqualWithOverrides<T extends object>(
  prev: T,
  next: T,
  overrides: PropComparatorMap<T>,
): boolean {
  if (Object.is(prev, next)) return true;
  const prevKeys = Object.keys(prev) as Array<keyof T>;
  const nextKeys = Object.keys(next) as Array<keyof T>;
  if (prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i];
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    const custom = overrides[key];
    if (custom) {
      if (!custom(prev[key], next[key])) return false;
    } else if (!Object.is(prev[key], next[key])) {
      return false;
    }
  }
  return true;
}

export function areCollaborationDrawerPropsEqual<T extends { turns: Turn[] }>(
  prev: T,
  next: T,
): boolean {
  return arePropsEqualWithOverrides(prev, next, {
    turns: areTurnArraysEqual,
  } as PropComparatorMap<T>);
}

export function areComposerPropsEqual<T extends { thread: Thread }>(
  prev: T,
  next: T,
): boolean {
  return arePropsEqualWithOverrides(prev, next, {
    thread: areComposerThreadsEqual,
  } as PropComparatorMap<T>);
}

export function areWorkbenchPanelPropsEqual<
  T extends { thread: Thread; visualArtifacts?: VisualArtifact[] },
>(prev: T, next: T): boolean {
  return arePropsEqualWithOverrides(prev, next, {
    thread: areWorkbenchThreadsEqual,
    visualArtifacts: areVisualArtifactArraysEqual,
  } as PropComparatorMap<T>);
}

export function areGitPanelPropsEqual<T extends { thread: Thread }>(
  prev: T,
  next: T,
): boolean {
  return arePropsEqualWithOverrides(prev, next, {
    thread: areWorkbenchThreadsEqual,
  } as PropComparatorMap<T>);
}

function areStringArraysEqual(
  prev: readonly string[],
  next: readonly string[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

function areWorkspacesEqualForSidebar(
  prev: readonly Workspace[],
  next: readonly Workspace[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (a.id !== b.id || a.name !== b.name || a.path !== b.path) {
      return false;
    }
  }
  return true;
}

function areThreadMembersEqualForSidebar(
  prev: Thread["members"],
  next: Thread["members"],
): boolean {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (
      a.id !== b.id ||
      a.agentId !== b.agentId ||
      a.model !== b.model ||
      a.handle !== b.handle
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Compares two Thread objects across every field observed by Sidebar (list grouping,
 * ordering, titles, badges, group avatars, search topic, and turn count) so 60fps
 * streaming `turn-updated` ticks that only mutate running turn text/thinking/toolCalls
 * do not trigger full sidebar re-renders, timestamp sorting, or chat-history scans.
 */
export function areSidebarThreadEqual(prev: Thread, next: Thread): boolean {
  if (prev === next) return true;
  return (
    prev.id === next.id &&
    prev.workspaceId === next.workspaceId &&
    prev.mode === next.mode &&
    prev.title === next.title &&
    prev.updatedAt === next.updatedAt &&
    prev.worktreeBranch === next.worktreeBranch &&
    prev.groupTopic === next.groupTopic &&
    prev.turns.length === next.turns.length &&
    areThreadMembersEqualForSidebar(prev.members, next.members)
  );
}

export function areSidebarThreadsEqual(
  prev: readonly Thread[],
  next: readonly Thread[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!areSidebarThreadEqual(prev[i], next[i])) return false;
  }
  return true;
}

export function areSidebarPropsEqual<
  T extends {
    workspaces: Workspace[];
    threads: Thread[];
    activeRunThreadIds: string[];
  },
>(prev: T, next: T): boolean {
  return arePropsEqualWithOverrides(prev, next, {
    workspaces: areWorkspacesEqualForSidebar,
    threads: areSidebarThreadsEqual,
    activeRunThreadIds: areStringArraysEqual,
  } as PropComparatorMap<T>);
}

/**
 * Compares two Thread objects across the exact fields read by ModelPicker
 * (`agentId`, `model`, `reasoningEffort`), preventing unnecessary re-renders
 * when unrelated thread metadata, turns, or usage update.
 */
export function areModelPickerThreadsEqual(
  prev: Pick<Thread, "agentId" | "model" | "reasoningEffort">,
  next: Pick<Thread, "agentId" | "model" | "reasoningEffort">,
): boolean {
  if (prev === next) return true;
  return (
    prev.agentId === next.agentId &&
    prev.model === next.model &&
    prev.reasoningEffort === next.reasoningEffort
  );
}

export function areModelPickerPropsEqual<
  T extends { thread: Pick<Thread, "agentId" | "model" | "reasoningEffort"> },
>(prev: T, next: T): boolean {
  return arePropsEqualWithOverrides(prev, next, {
    thread: areModelPickerThreadsEqual,
  } as PropComparatorMap<T>);
}
