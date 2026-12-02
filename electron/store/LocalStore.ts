import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_ORDER,
  createDefaultAgentConfigs,
  createDefaultPreferences,
  createDefaultSlashCommands,
  type AgentConfig,
  type AgentId,
  type AppPreferences,
  type CreateGroupThreadInput,
  type PendingRelay,
  type PermissionMode,
  type ReasoningEffort,
  type SlashCommand,
  type Thread,
  type Turn,
  type Workspace,
} from "../../shared/types";

export interface PersistedData {
  version: 1;
  workspaces: Workspace[];
  threads: Thread[];
  agentConfigs: Record<AgentId, AgentConfig>;
  slashCommands: SlashCommand[];
  preferences: AppPreferences;
}

const MAX_TOOL_INPUT_CHARS = 2_400;
const MAX_TOOL_OUTPUT_CHARS = 4_000;
const MAX_THINKING_CHARS = 24_000;

function trimStoredString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const omitted = value.length - maxChars;
  return `${value.slice(0, maxChars)}\n…[已截断 ${omitted} 字符以优化本地存储]`;
}

/**
 * Strips dead/oversized payload fields (`rawEvents`, huge tool outputs, runaway thinking)
 * from a Turn before writing to `state.json`. Returns true if any mutation occurred.
 */
export function sanitizeTurnForStorage(turn: Turn): boolean {
  let mutated = false;
  if (turn.rawEvents !== undefined) {
    delete turn.rawEvents;
    mutated = true;
  }
  if (typeof turn.thinking === "string" && turn.thinking.length > MAX_THINKING_CHARS) {
    turn.thinking = trimStoredString(turn.thinking, MAX_THINKING_CHARS);
    mutated = true;
  }
  if (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
    for (const tc of turn.toolCalls) {
      if (typeof tc.input === "string" && tc.input.length > MAX_TOOL_INPUT_CHARS) {
        tc.input = trimStoredString(tc.input, MAX_TOOL_INPUT_CHARS);
        mutated = true;
      }
      if (typeof tc.output === "string" && tc.output.length > MAX_TOOL_OUTPUT_CHARS) {
        tc.output = trimStoredString(tc.output, MAX_TOOL_OUTPUT_CHARS);
        mutated = true;
      }
    }
  }
  return mutated;
}

export function formatThreadAsMarkdown(thread: Thread, workspaceName?: string): string {
  const lines: string[] = [];
  lines.push(`# ${thread.title}`);
  lines.push("");

  const meta: string[] = [];
  if (workspaceName) meta.push(`- **工作区**: ${workspaceName}`);
  meta.push(`- **模式**: ${thread.mode === "group" ? "AI 群聊" : "单聊 / 协作"}`);
  if (thread.mode === "group" && thread.members && thread.members.length > 0) {
    const memberDesc = thread.members
      .map((m) => (m.role ? `@${m.handle} (${m.role})` : `@${m.handle}`))
      .join("、");
    meta.push(`- **群成员**: ${memberDesc}`);
  }
  if (thread.groupTopic?.trim()) {
    meta.push(`- **议题**: ${thread.groupTopic.trim()}`);
  }
  meta.push(`- **导出时间**: ${new Date().toLocaleString("zh-CN", { hour12: false })}`);
  lines.push(...meta);
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const turn of thread.turns) {
    const timeStr = turn.startedAt
      ? new Date(turn.startedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
      : "";

    if (turn.role === "user") {
      lines.push(`## 用户${timeStr ? ` (${timeStr})` : ""}`);
      lines.push("");
      lines.push(turn.content.trim() || "*(空消息)*");
      if (turn.attachments && turn.attachments.length > 0) {
        lines.push("");
        lines.push(`> 附件图片：${turn.attachments.map((a) => a.name).join("、")}`);
      }
      lines.push("");
      continue;
    }

    const speaker = turn.memberHandle
      ? `@${turn.memberHandle}`
      : turn.model || turn.agentId || "Assistant";
    const metaTags: string[] = [];
    if (turn.memberRole) metaTags.push(turn.memberRole);
    if (turn.reasoningEffort) metaTags.push(turn.reasoningEffort);
    if (turn.durationMs) metaTags.push(`${(turn.durationMs / 1000).toFixed(1)}s`);
    if (turn.usage?.cumulativeTotalTokens ?? turn.usage?.totalTokens) {
      const tok = turn.usage.cumulativeTotalTokens ?? turn.usage.totalTokens ?? 0;
      metaTags.push(`${tok.toLocaleString("en-US")} tok`);
    }
    if (timeStr) metaTags.push(timeStr);

    lines.push(`## ${speaker}${metaTags.length > 0 ? ` (${metaTags.join(" · ")})` : ""}`);
    lines.push("");

    if (turn.triggeredByHandle) {
      lines.push(`> ↩ 回复 @${turn.triggeredByHandle}`);
      lines.push("");
    }

    if (turn.content.trim()) {
      lines.push(turn.content.trim());
      lines.push("");
    } else if (turn.error) {
      lines.push(`> ⚠️ ${turn.error}`);
      lines.push("");
    } else {
      lines.push("*(无文本输出)*");
      lines.push("");
    }

    if (turn.toolCalls && turn.toolCalls.length > 0) {
      lines.push(`<details><summary>工具调用记录（${turn.toolCalls.length} 项）</summary>`);
      lines.push("");
      for (const tc of turn.toolCalls) {
        const label = tc.summary || tc.name;
        lines.push(`- **${tc.name}** [${tc.status}]: ${label}`);
      }
      lines.push("");
      lines.push("</details>");
      lines.push("");
    }

    if (turn.error && turn.content.trim()) {
      lines.push(`> ⚠️ ${turn.error}`);
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export class LocalStore {
  private readonly filePath: string;
  private data: PersistedData;
  private loadedNeedsCompactSave = false;

  constructor(customFilePath?: string) {
    this.filePath = customFilePath ?? path.join(os.homedir(), ".orchestrator", "state.json");
    if (!customFilePath) {
      this.migrateLegacyStateIfNeeded();
    }
    this.data = this.load();
    this.recoverInterruptedTurns();
  }

  private migrateLegacyStateIfNeeded(): void {
    if (fs.existsSync(this.filePath)) return;
    const legacyPath = path.join(os.homedir(), ".onlyme", "state.json");
    if (!fs.existsSync(legacyPath)) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.copyFileSync(legacyPath, this.filePath);
    } catch {
      // Ignore migration failure; fresh store will be initialized cleanly
    }
  }

  private load(): PersistedData {
    const defaults = this.createEmpty();
    try {
      if (!fs.existsSync(this.filePath)) {
        return defaults;
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      if (raw.includes('\n  "version"')) {
        this.loadedNeedsCompactSave = true;
      }
      const parsed = JSON.parse(raw) as Partial<PersistedData>;
      const defaultConfigs = createDefaultAgentConfigs();
      const mergedConfigs = {} as Record<AgentId, AgentConfig>;
      for (const agentId of AGENT_ORDER) {
        mergedConfigs[agentId] = {
          ...defaultConfigs[agentId],
          ...(parsed.agentConfigs?.[agentId] ?? {}),
        };
      }

      const mergedPreferences: AppPreferences = {
        ...createDefaultPreferences(),
        ...(parsed.preferences ?? {}),
      };
      // Migrate overly aggressive v1 hard-breaker defaults (35 steps / 1.5M raw / 8 min)
      // to v2 non-disruptive safety net (100 steps / 3M billable-weighted / 20 min).
      if ((parsed.preferences?.costGuardVersion ?? 1) < 2) {
        if (mergedPreferences.maxStepsPerTurn === 35) {
          mergedPreferences.maxStepsPerTurn = 100;
        }
        if (mergedPreferences.maxCumulativeTokensPerTurn === 1_500_000) {
          mergedPreferences.maxCumulativeTokensPerTurn = 3_000_000;
        }
        if (mergedPreferences.maxTurnDurationMinutes === 8) {
          mergedPreferences.maxTurnDurationMinutes = 20;
        }
        mergedPreferences.costGuardVersion = 2;
      }
      // Migrate v2 lossy 100K / 8-minute session-wiping defaults to v3/v4:
      // disable arbitrary 100K/8m cutoffs and enable mature harness 85%-of-model-window auto-compaction.
      if ((parsed.preferences?.costGuardVersion ?? 1) < 3) {
        if (mergedPreferences.autoCompactThresholdTokens === 100_000) {
          mergedPreferences.autoCompactThresholdTokens = 0;
        }
        if (mergedPreferences.staleCacheMinutes === 8) {
          mergedPreferences.staleCacheMinutes = 0;
        }
        mergedPreferences.costGuardVersion = 3;
      }
      if ((parsed.preferences?.costGuardVersion ?? 1) < 4) {
        if (mergedPreferences.autoCompactWindowPercent === undefined) {
          mergedPreferences.autoCompactWindowPercent = 85;
        }
        mergedPreferences.costGuardVersion = 4;
      }

      return {
        version: 1,
        workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
        threads: Array.isArray(parsed.threads) ? parsed.threads : [],
        agentConfigs: mergedConfigs,
        slashCommands:
          Array.isArray(parsed.slashCommands) && parsed.slashCommands.length > 0
            ? parsed.slashCommands
            : createDefaultSlashCommands(),
        preferences: mergedPreferences,
      };
    } catch {
      return defaults;
    }
  }

  private createEmpty(): PersistedData {
    return {
      version: 1,
      workspaces: [],
      threads: [],
      agentConfigs: createDefaultAgentConfigs(),
      slashCommands: createDefaultSlashCommands(),
      preferences: createDefaultPreferences(),
    };
  }

  private recoverInterruptedTurns(): void {
    let changed = this.loadedNeedsCompactSave;
    const now = new Date().toISOString();
    for (const thread of this.data.threads) {
      for (const turn of thread.turns) {
        if (turn.status === "running") {
          turn.status = "aborted";
          turn.error = turn.error ?? "应用在上一次运行中退出，已自动终止该轮次。";
          turn.finishedAt = now;
          changed = true;
        }
        if (sanitizeTurnForStorage(turn)) {
          changed = true;
        }
      }
    }
    this.loadedNeedsCompactSave = false;
    if (changed) {
      this.save();
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data), "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }

  getData(): PersistedData {
    return structuredClone(this.data);
  }

  getWorkspace(workspaceId: string): Workspace | undefined {
    return this.data.workspaces.find((item) => item.id === workspaceId);
  }

  getThread(threadId: string): Thread | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    return thread ? structuredClone(thread) : undefined;
  }

  getAgentConfig(agentId: AgentId): AgentConfig {
    return structuredClone(this.data.agentConfigs[agentId]);
  }

  addWorkspace(folderPath: string): Workspace {
    const normalized = path.resolve(folderPath);
    const existing = this.data.workspaces.find((item) => item.path === normalized);
    const now = new Date().toISOString();
    if (existing) {
      existing.lastOpenedAt = now;
      this.save();
      return structuredClone(existing);
    }

    const workspace: Workspace = {
      id: `ws_${randomUUID().slice(0, 8)}`,
      name: path.basename(normalized) || normalized,
      path: normalized,
      createdAt: now,
      lastOpenedAt: now,
    };
    this.data.workspaces.unshift(workspace);
    this.save();
    return structuredClone(workspace);
  }

  removeWorkspace(workspaceId: string): void {
    this.data.workspaces = this.data.workspaces.filter((item) => item.id !== workspaceId);
    this.data.threads = this.data.threads.filter((item) => item.workspaceId !== workspaceId);
    this.save();
  }

  createThread(
    workspaceId: string,
    preferredAgentId?: AgentId,
    worktree?: { path: string; branch: string },
  ): Thread {
    const agentId =
      preferredAgentId && AGENT_ORDER.includes(preferredAgentId) ? preferredAgentId : "deepseek-harness";
    const config = this.data.agentConfigs[agentId];
    const now = new Date().toISOString();
    const thread: Thread = {
      id: `th_${randomUUID().slice(0, 10)}`,
      workspaceId,
      title: worktree ? worktree.branch.replace(/^orch\//, "") : "新会话",
      agentId,
      permissionMode: config.defaultMode,
      model: config.model,
      reasoningEffort: config.defaultEffort,
      ...(worktree ? { worktreePath: worktree.path, worktreeBranch: worktree.branch } : {}),
      providerSessionIds: {},
      turns: [],
      createdAt: now,
      updatedAt: now,
    };
    this.data.threads.unshift(thread);
    this.save();
    return structuredClone(thread);
  }

  createGroupThread(input: CreateGroupThreadInput): Thread {
    const primary = input.members[0];
    const agentId: AgentId =
      primary && AGENT_ORDER.includes(primary.agentId) ? primary.agentId : "deepseek-harness";
    const config = this.data.agentConfigs[agentId];
    const now = new Date().toISOString();
    const memberEfforts: Record<string, ReasoningEffort> = {};
    for (const member of input.members) {
      if (member.reasoningEffort) {
        memberEfforts[member.id] = member.reasoningEffort;
      }
    }
    const rawMaxRounds = input.groupMaxRounds ?? 6;
    const maxRounds = rawMaxRounds <= 0 ? 0 : Math.min(50, Math.floor(rawMaxRounds));
    const title =
      input.title.trim() ||
      (input.members.length > 0
        ? `${input.members
            .slice(0, 3)
            .map((m) => m.handle.split("/").pop() || m.handle)
            .join(" · ")} 群聊`
        : "AI 群聊");

    const thread: Thread = {
      id: `th_${randomUUID().slice(0, 10)}`,
      workspaceId: input.workspaceId,
      title,
      mode: "group",
      agentId,
      permissionMode: input.permissionMode ?? config.defaultMode,
      model: primary?.model ?? config.model,
      reasoningEffort: primary?.reasoningEffort ?? config.defaultEffort,
      members: structuredClone(input.members),
      groupMode: input.groupMode ?? "free",
      ...(input.groupTopic?.trim() ? { groupTopic: input.groupTopic.trim() } : {}),
      groupMaxRounds: maxRounds,
      ...(Object.keys(memberEfforts).length > 0 ? { memberEfforts } : {}),
      providerSessionIds: {},
      turns: [],
      createdAt: now,
      updatedAt: now,
    };
    this.data.threads.unshift(thread);
    this.save();
    return structuredClone(thread);
  }

  clearThreadWorktree(threadId: string): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    delete thread.worktreePath;
    delete thread.worktreeBranch;
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  updateWorkspaceRules(workspaceId: string, rules: string): void {
    const ws = this.data.workspaces.find((item) => item.id === workspaceId);
    if (!ws) return;
    ws.rules = rules;
    this.save();
  }

  saveSlashCommands(commands: SlashCommand[]): void {
    this.data.slashCommands = commands
      .map((cmd) => ({
        ...cmd,
        trigger: cmd.trigger.replace(/^\/+/, "").trim(),
        label: cmd.label.trim() || cmd.trigger,
        description: cmd.description.trim(),
        template: cmd.template,
      }))
      .filter((cmd) => cmd.trigger.length > 0 && cmd.template.trim().length > 0);
    this.save();
  }

  updatePreferences(patch: Partial<AppPreferences>): void {
    this.data.preferences = {
      ...this.data.preferences,
      ...patch,
    };
    this.save();
  }

  setPendingRelay(threadId: string, pendingRelay: PendingRelay | null): Thread | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return undefined;
    thread.pendingRelay = pendingRelay;
    thread.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(thread);
  }

  renameThread(threadId: string, title: string): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    const trimmed = title.trim();
    if (!trimmed) return;
    thread.title = trimmed;
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  updateThreadSettings(
    threadId: string,
    patch: Partial<
      Pick<
        Thread,
        | "workspaceId"
        | "title"
        | "mode"
        | "agentId"
        | "permissionMode"
        | "model"
        | "reasoningEffort"
        | "members"
        | "groupMode"
        | "groupTopic"
        | "groupMaxRounds"
        | "memberEfforts"
        | "autoRelayEnabled"
        | "relayMode"
        | "maxAutoRelays"
      >
    >,
  ): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    if (
      patch.workspaceId !== undefined &&
      patch.workspaceId !== thread.workspaceId &&
      this.data.workspaces.some((ws) => ws.id === patch.workspaceId)
    ) {
      thread.workspaceId = patch.workspaceId;
      delete thread.worktreePath;
      delete thread.worktreeBranch;
      // Reset CLI sessions bound to the old working directory so agents start cleanly in the new cwd
      thread.providerSessionIds = {};
      delete thread.memberSessionIds;
      delete thread.memberCursors;
      delete thread.memberLastActiveAt;
      delete thread.memberContextTokens;
      delete thread.memberPendingCompaction;
      delete thread.memberCompactedSummaries;
    }
    if (patch.title !== undefined && patch.title.trim()) {
      thread.title = patch.title.trim();
    }
    if (patch.mode !== undefined) {
      thread.mode = patch.mode;
    }
    if (patch.groupMode !== undefined) {
      thread.groupMode = patch.groupMode;
    }
    if ("groupTopic" in patch) {
      thread.groupTopic = patch.groupTopic?.trim() || undefined;
    }
    if (patch.groupMaxRounds !== undefined) {
      thread.groupMaxRounds =
        patch.groupMaxRounds <= 0 ? 0 : Math.min(50, Math.floor(patch.groupMaxRounds));
    }
    if (patch.agentId !== undefined) {
      thread.agentId = patch.agentId;
      if (patch.model === undefined) {
        thread.model = this.data.agentConfigs[patch.agentId].model;
      }
      if (patch.reasoningEffort === undefined) {
        thread.reasoningEffort = this.data.agentConfigs[patch.agentId].defaultEffort;
      }
      if (patch.permissionMode === undefined) {
        thread.permissionMode = this.data.agentConfigs[patch.agentId].defaultMode;
      }
    }
    if (patch.permissionMode !== undefined) {
      thread.permissionMode = patch.permissionMode;
    }
    if (patch.model !== undefined) {
      thread.model = patch.model;
    }
    if ("reasoningEffort" in patch) {
      thread.reasoningEffort = patch.reasoningEffort;
    }
    if (patch.members !== undefined) {
      thread.members = structuredClone(patch.members);
      // Sync primary agent/model & per-member reasoning efforts when group roster changes
      if (patch.members.length > 0 && thread.mode === "group") {
        if (patch.agentId === undefined) thread.agentId = patch.members[0].agentId;
        if (patch.model === undefined) thread.model = patch.members[0].model;
      }
      const syncedEfforts: Record<string, ReasoningEffort> = { ...(thread.memberEfforts ?? {}) };
      for (const member of patch.members) {
        if (member.reasoningEffort) {
          syncedEfforts[member.id] = member.reasoningEffort;
        }
      }
      if (Object.keys(syncedEfforts).length > 0) {
        thread.memberEfforts = syncedEfforts;
      }
      // Clean up stale session IDs/cursors for removed members
      const validIds = new Set(patch.members.map((m) => m.id));
      if (thread.memberSessionIds) {
        for (const id of Object.keys(thread.memberSessionIds)) {
          if (!validIds.has(id)) delete thread.memberSessionIds[id];
        }
      }
      if (thread.memberCursors) {
        for (const id of Object.keys(thread.memberCursors)) {
          if (!validIds.has(id)) delete thread.memberCursors[id];
        }
      }
      if (thread.memberLastActiveAt) {
        for (const id of Object.keys(thread.memberLastActiveAt)) {
          if (!validIds.has(id)) delete thread.memberLastActiveAt[id];
        }
      }
      if (thread.memberContextTokens) {
        for (const id of Object.keys(thread.memberContextTokens)) {
          if (!validIds.has(id)) delete thread.memberContextTokens[id];
        }
      }
      if (thread.memberPendingCompaction) {
        for (const id of Object.keys(thread.memberPendingCompaction)) {
          if (!validIds.has(id)) delete thread.memberPendingCompaction[id];
        }
      }
      if (thread.memberCompactedSummaries) {
        for (const id of Object.keys(thread.memberCompactedSummaries)) {
          if (!validIds.has(id)) delete thread.memberCompactedSummaries[id];
        }
      }
    }
    if (patch.memberEfforts !== undefined) {
      thread.memberEfforts = { ...(thread.memberEfforts ?? {}), ...patch.memberEfforts };
    }
    if (patch.autoRelayEnabled !== undefined) {
      thread.autoRelayEnabled = patch.autoRelayEnabled;
      if (patch.relayMode === undefined) {
        thread.relayMode = patch.autoRelayEnabled ? "auto" : "manual";
      }
    }
    if (patch.relayMode !== undefined) {
      thread.relayMode = patch.relayMode;
      thread.autoRelayEnabled = patch.relayMode !== "manual";
    }
    if (patch.maxAutoRelays !== undefined) {
      thread.maxAutoRelays = Math.max(1, Math.min(12, Math.floor(patch.maxAutoRelays)));
    }
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  setMemberEffort(threadId: string, participantKey: string, effort: ReasoningEffort): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    thread.memberEfforts = {
      ...(thread.memberEfforts ?? {}),
      [participantKey]: effort,
    };
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  deleteThread(threadId: string): void {
    this.data.threads = this.data.threads.filter((item) => item.id !== threadId);
    this.save();
  }

  clearThreadSession(threadId: string, agentId: AgentId, memberId?: string): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    if (memberId) {
      if (thread.memberSessionIds) delete thread.memberSessionIds[memberId];
      if (thread.memberCursors) delete thread.memberCursors[memberId];
      if (thread.memberLastActiveAt) delete thread.memberLastActiveAt[memberId];
      if (thread.memberContextTokens) delete thread.memberContextTokens[memberId];
      if (thread.memberPendingCompaction) delete thread.memberPendingCompaction[memberId];
      if (thread.memberCompactedSummaries) delete thread.memberCompactedSummaries[memberId];
      if (thread.agentId === agentId) {
        delete thread.providerSessionIds[agentId];
      }
    } else {
      delete thread.providerSessionIds[agentId];
    }
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  /**
   * Resets the bloated native CLI session for a participant while marking it for
   * automatic compact-summary seeding on its next turn (preserving key context at ~5% token cost).
   */
  compactThreadSession(
    threadId: string,
    agentId: AgentId,
    memberId?: string,
    precomputedSummary?: string,
  ): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    const key = memberId ?? `${agentId}::${thread.model || ""}`;
    if (thread.memberSessionIds) delete thread.memberSessionIds[key];
    if (thread.agentId === agentId) {
      delete thread.providerSessionIds[agentId];
    }
    if (thread.memberLastActiveAt) delete thread.memberLastActiveAt[key];
    if (thread.memberContextTokens) delete thread.memberContextTokens[key];
    thread.memberCursors = {
      ...(thread.memberCursors ?? {}),
      [key]: thread.turns.length,
    };
    thread.memberPendingCompaction = {
      ...(thread.memberPendingCompaction ?? {}),
      [key]: true,
    };
    if (precomputedSummary?.trim()) {
      thread.memberCompactedSummaries = {
        ...(thread.memberCompactedSummaries ?? {}),
        [key]: precomputedSummary.trim(),
      };
    } else if (thread.memberCompactedSummaries) {
      delete thread.memberCompactedSummaries[key];
    }
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  recordMemberActivity(threadId: string, participantKey: string, contextTokens?: number): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    const now = new Date().toISOString();
    thread.memberLastActiveAt = {
      ...(thread.memberLastActiveAt ?? {}),
      [participantKey]: now,
    };
    if (typeof contextTokens === "number" && Number.isFinite(contextTokens) && contextTokens > 0) {
      thread.memberContextTokens = {
        ...(thread.memberContextTokens ?? {}),
        [participantKey]: Math.round(contextTokens),
      };
    }
    if (thread.memberPendingCompaction?.[participantKey]) {
      delete thread.memberPendingCompaction[participantKey];
    }
    if (thread.memberCompactedSummaries?.[participantKey]) {
      delete thread.memberCompactedSummaries[participantKey];
    }
    thread.updatedAt = now;
    this.save();
  }

  appendTurn(threadId: string, turn: Turn): Turn {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    if (turn.role === "user" && thread.title === "新会话") {
      const compact = turn.content.replace(/\s+/g, " ").trim();
      if (compact) {
        thread.title = compact.length > 36 ? `${compact.slice(0, 36)}…` : compact;
      }
    }
    const cloned = structuredClone(turn);
    sanitizeTurnForStorage(cloned);
    thread.turns.push(cloned);
    thread.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(cloned);
  }

  updateTurn(threadId: string, turnId: string, updater: (turn: Turn) => void, persist = true): Turn | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return undefined;
    const turn = thread.turns.find((item) => item.id === turnId);
    if (!turn) return undefined;
    updater(turn);
    if (persist) {
      sanitizeTurnForStorage(turn);
    }
    thread.updatedAt = new Date().toISOString();
    if (persist) {
      this.save();
    }
    return structuredClone(turn);
  }

  /**
   * Truncates turns starting at `fromIndex` (inclusive) and resets native CLI session IDs/cursors
   * so resumed CLI harnesses never retain discarded turns.
   */
  truncateThreadFromIndex(
    threadId: string,
    fromIndex: number,
  ): { removedTurns: Turn[]; thread: Thread } | null {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return null;
    if (fromIndex < 0 || fromIndex >= thread.turns.length) return null;

    const removedTurns = structuredClone(thread.turns.slice(fromIndex));
    thread.turns = thread.turns.slice(0, fromIndex);
    // Reset all CLI sessions & cursors cleanly so subsequent turns re-seed accurately from remaining history
    thread.providerSessionIds = {};
    thread.memberSessionIds = {};
    thread.memberCursors = {};
    thread.memberLastActiveAt = {};
    thread.memberContextTokens = {};
    thread.memberPendingCompaction = {};
    thread.memberCompactedSummaries = {};
    thread.pendingRelay = undefined;
    thread.updatedAt = new Date().toISOString();
    this.save();
    return {
      removedTurns,
      thread: structuredClone(thread),
    };
  }

  /**
   * Forks an existing thread up to and including `upToTurnId`, creating an independent branch
   * with fresh turn IDs and cleared CLI session handles so the parent thread is never mutated.
   */
  forkThread(threadId: string, upToTurnId: string): Thread | null {
    const source = this.data.threads.find((item) => item.id === threadId);
    if (!source) return null;
    const targetIdx = source.turns.findIndex((item) => item.id === upToTurnId);
    if (targetIdx < 0) return null;

    const now = new Date().toISOString();
    const baseTitle = source.title.replace(/(?:\s*·\s*分叉)+$/, "").trim() || source.title;
    const clonedTurns = structuredClone(source.turns.slice(0, targetIdx + 1)).map((turn) => {
      sanitizeTurnForStorage(turn);
      return {
        ...turn,
        id: `turn_${randomUUID().slice(0, 10)}`,
        providerSessionId: undefined,
      };
    });

    const forked: Thread = {
      ...structuredClone(source),
      id: `thr_${randomUUID().slice(0, 8)}`,
      title: `${baseTitle} · 分叉`,
      turns: clonedTurns,
      providerSessionIds: {},
      memberSessionIds: {},
      memberCursors: {},
      memberLastActiveAt: {},
      memberContextTokens: {},
      memberPendingCompaction: {},
      memberCompactedSummaries: {},
      pendingRelay: undefined,
      worktreePath: undefined,
      worktreeBranch: undefined,
      createdAt: now,
      updatedAt: now,
    };

    this.data.threads.unshift(forked);
    this.save();
    return structuredClone(forked);
  }

  setProviderSessionId(threadId: string, agentId: AgentId, sessionId: string, memberId?: string): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    const trimmed = sessionId.trim();
    if (!thread || !trimmed) return;
    if (memberId) {
      if (thread.memberSessionIds?.[memberId] === trimmed) return;
      thread.memberSessionIds = {
        ...(thread.memberSessionIds ?? {}),
        [memberId]: trimmed,
      };
    } else {
      if (thread.providerSessionIds[agentId] === trimmed) return;
      thread.providerSessionIds[agentId] = trimmed;
    }
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  setMemberCursor(threadId: string, memberId: string, turnCount: number): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
    thread.memberCursors = {
      ...(thread.memberCursors ?? {}),
      [memberId]: turnCount,
    };
    thread.updatedAt = new Date().toISOString();
    this.save();
  }

  updateAgentConfig(agentId: AgentId, patch: Partial<AgentConfig>): AgentConfig {
    const current = this.data.agentConfigs[agentId];
    const next: AgentConfig = {
      ...current,
      ...patch,
      defaultMode: (patch.defaultMode ?? current.defaultMode) as PermissionMode,
      envVars: patch.envVars !== undefined ? { ...patch.envVars } : { ...current.envVars },
    };
    this.data.agentConfigs[agentId] = next;
    this.save();
    return structuredClone(next);
  }
}
