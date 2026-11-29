import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_ORDER,
  createDefaultAgentConfigs,
  type AgentConfig,
  type AgentId,
  type PermissionMode,
  type ReasoningEffort,
  type Thread,
  type Turn,
  type Workspace,
} from "../../shared/types";

export interface PersistedData {
  version: 1;
  workspaces: Workspace[];
  threads: Thread[];
  agentConfigs: Record<AgentId, AgentConfig>;
}

const MAX_RAW_EVENTS_PER_TURN = 120;

export class LocalStore {
  private readonly filePath: string;
  private data: PersistedData;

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
      const parsed = JSON.parse(raw) as Partial<PersistedData>;
      const defaultConfigs = createDefaultAgentConfigs();
      const mergedConfigs: Record<AgentId, AgentConfig> = {
        codex: { ...defaultConfigs.codex, ...(parsed.agentConfigs?.codex ?? {}) },
        "deepseek-harness": {
          ...defaultConfigs["deepseek-harness"],
          ...(parsed.agentConfigs?.["deepseek-harness"] ?? {}),
        },
        zcode: { ...defaultConfigs.zcode, ...(parsed.agentConfigs?.zcode ?? {}) },
      };

      return {
        version: 1,
        workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
        threads: Array.isArray(parsed.threads) ? parsed.threads : [],
        agentConfigs: mergedConfigs,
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
    };
  }

  private recoverInterruptedTurns(): void {
    let changed = false;
    const now = new Date().toISOString();
    for (const thread of this.data.threads) {
      for (const turn of thread.turns) {
        if (turn.status === "running") {
          turn.status = "aborted";
          turn.error = turn.error ?? "应用在上一次运行中退出，已自动终止该轮次。";
          turn.finishedAt = now;
          changed = true;
        }
      }
    }
    if (changed) {
      this.save();
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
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

  createThread(workspaceId: string, preferredAgentId?: AgentId): Thread {
    const agentId =
      preferredAgentId && AGENT_ORDER.includes(preferredAgentId) ? preferredAgentId : "deepseek-harness";
    const config = this.data.agentConfigs[agentId];
    const now = new Date().toISOString();
    const thread: Thread = {
      id: `th_${randomUUID().slice(0, 10)}`,
      workspaceId,
      title: "新会话",
      agentId,
      permissionMode: config.defaultMode,
      model: config.model,
      reasoningEffort: config.defaultEffort,
      providerSessionIds: {},
      turns: [],
      createdAt: now,
      updatedAt: now,
    };
    this.data.threads.unshift(thread);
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
        | "agentId"
        | "permissionMode"
        | "model"
        | "reasoningEffort"
        | "members"
        | "memberEfforts"
        | "autoRelayEnabled"
        | "maxAutoRelays"
      >
    >,
  ): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return;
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
    }
    if (patch.memberEfforts !== undefined) {
      thread.memberEfforts = { ...(thread.memberEfforts ?? {}), ...patch.memberEfforts };
    }
    if (patch.autoRelayEnabled !== undefined) {
      thread.autoRelayEnabled = patch.autoRelayEnabled;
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
    } else {
      delete thread.providerSessionIds[agentId];
    }
    thread.updatedAt = new Date().toISOString();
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
    thread.turns.push(structuredClone(turn));
    thread.updatedAt = new Date().toISOString();
    this.save();
    return structuredClone(turn);
  }

  updateTurn(threadId: string, turnId: string, updater: (turn: Turn) => void, persist = true): Turn | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return undefined;
    const turn = thread.turns.find((item) => item.id === turnId);
    if (!turn) return undefined;
    updater(turn);
    if (turn.rawEvents && turn.rawEvents.length > MAX_RAW_EVENTS_PER_TURN) {
      turn.rawEvents = turn.rawEvents.slice(-MAX_RAW_EVENTS_PER_TURN);
    }
    thread.updatedAt = new Date().toISOString();
    if (persist) {
      this.save();
    }
    return structuredClone(turn);
  }

  setProviderSessionId(threadId: string, agentId: AgentId, sessionId: string, memberId?: string): void {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread || !sessionId.trim()) return;
    if (memberId) {
      thread.memberSessionIds = {
        ...(thread.memberSessionIds ?? {}),
        [memberId]: sessionId.trim(),
      };
    } else {
      thread.providerSessionIds[agentId] = sessionId.trim();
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
