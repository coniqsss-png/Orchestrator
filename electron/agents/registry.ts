import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildMentionCatalog,
  makeParticipantKey,
  type MentionableModel,
} from "../../shared/catalog";
import {
  AGENT_ORDER,
  type AgentDetection,
  type AgentId,
  type ImageAttachment,
  type PendingRelay,
  type PermissionMode,
  type ReasoningEffort,
  type RelayMode,
  type SendMessageInput,
  type StreamEvent,
  type Thread,
  type Turn,
} from "../../shared/types";
import type { GitService } from "../git/GitService";
import type { LocalStore } from "../store/LocalStore";
import { CodexAdapter } from "./codexAdapter";
import { DeepSeekHarnessAdapter } from "./deepseekHarnessAdapter";
import {
  buildCollabPrompt,
  extractAutoRelayTarget,
  extractHandoffNote,
  findMentionedModelsInOrder,
} from "./groupProtocol";
import type { AgentAdapter, NormalizedAgentEvent } from "./types";
import { ZCodeAdapter } from "./zcodeAdapter";

export interface RunNotificationSummary {
  threadId: string;
  workspaceName: string;
  title: string;
  kind: "completed" | "error" | "confirm";
  detail: string;
}

function resolveDefaultParticipant(
  catalog: MentionableModel[],
  agentId: AgentId,
  model: string,
  reasoningEffort?: ReasoningEffort,
): MentionableModel {
  const key = makeParticipantKey(agentId, model);
  const exact = catalog.find((item) => item.participantKey === key);
  if (exact) {
    return {
      ...exact,
      reasoningEffort: reasoningEffort ?? exact.reasoningEffort,
    };
  }
  const byAgent = catalog.find((item) => item.agentId === agentId);
  if (byAgent) {
    return {
      ...byAgent,
      model: model || byAgent.model,
      reasoningEffort: reasoningEffort ?? byAgent.reasoningEffort,
    };
  }
  return {
    participantKey: key,
    handle: model || agentId,
    aliases: [],
    agentId,
    model,
    modelName: model || agentId,
    reasoningEffort,
    supportedEfforts: [],
    ready: true,
  };
}

function getParticipantSessionId(thread: Thread, participant: MentionableModel): string | undefined {
  return (
    thread.memberSessionIds?.[participant.participantKey] ??
    (thread.agentId === participant.agentId && (!thread.model || thread.model === participant.model)
      ? thread.providerSessionIds[participant.agentId]
      : undefined)
  );
}

export function resolveEffectiveProjectRules(cwd: string, workspaceRules?: string): string {
  if (workspaceRules && workspaceRules.trim().length > 0) {
    return workspaceRules.trim();
  }
  const candidates = [
    path.join(cwd, "AGENTS.md"),
    path.join(cwd, ".orchestrator", "rules.md"),
    path.join(cwd, "CLAUDE.md"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const text = fs.readFileSync(candidate, "utf8").trim();
        if (text) return text.slice(0, 6000);
      }
    } catch {
      // ignore read failure
    }
  }
  return "";
}

function resolveRelayMode(thread: Thread): RelayMode {
  if (thread.relayMode) return thread.relayMode;
  return thread.autoRelayEnabled === false ? "manual" : "auto";
}

export class AgentOrchestrator {
  private readonly store: LocalStore;
  private readonly gitService?: GitService;
  private readonly adapters: Record<AgentId, AgentAdapter>;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly listeners = new Set<(event: StreamEvent) => void>();
  private readonly runEndListeners = new Set<(summary: RunNotificationSummary) => void>();
  private detections: Record<AgentId, AgentDetection>;

  constructor(store: LocalStore, gitService?: GitService) {
    this.store = store;
    this.gitService = gitService;
    this.adapters = {
      codex: new CodexAdapter(),
      "deepseek-harness": new DeepSeekHarnessAdapter(),
      zcode: new ZCodeAdapter(),
    };
    const now = new Date().toISOString();
    this.detections = {
      codex: {
        id: "codex",
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "尚未检测",
        checkedAt: now,
        models: [],
      },
      "deepseek-harness": {
        id: "deepseek-harness",
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "尚未检测",
        checkedAt: now,
        models: [],
      },
      zcode: {
        id: "zcode",
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "尚未检测",
        checkedAt: now,
        models: [],
      },
    };
  }

  subscribe(listener: (event: StreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onRunComplete(listener: (summary: RunNotificationSummary) => void): () => void {
    this.runEndListeners.add(listener);
    return () => {
      this.runEndListeners.delete(listener);
    };
  }

  private broadcast(event: StreamEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private notifyRunComplete(summary: RunNotificationSummary): void {
    for (const listener of this.runEndListeners) {
      listener(summary);
    }
  }

  getDetections(): Record<AgentId, AgentDetection> {
    return structuredClone(this.detections);
  }

  getActiveThreadIds(): string[] {
    return Array.from(this.activeControllers.keys());
  }

  async detectAll(): Promise<Record<AgentId, AgentDetection>> {
    const entries = await Promise.all(
      AGENT_ORDER.map(async (id) => {
        const config = this.store.getAgentConfig(id);
        const result = await this.adapters[id].detect(config);
        return [id, result] as const;
      }),
    );
    const next = { ...this.detections };
    for (const [id, detection] of entries) {
      next[id] = detection;
    }
    this.detections = next;
    this.broadcast({ type: "detections-updated", detections: this.getDetections() });
    return this.getDetections();
  }

  private resolveEffectiveParticipant(
    candidate: MentionableModel,
    currentThread: Thread,
    defaultParticipant: MentionableModel,
  ): MentionableModel {
    if (candidate.explicitEffort && candidate.reasoningEffort) {
      return candidate;
    }
    const saved = currentThread.memberEfforts?.[candidate.participantKey];
    if (saved && candidate.supportedEfforts.includes(saved)) {
      return { ...candidate, reasoningEffort: saved };
    }
    if (
      candidate.participantKey === defaultParticipant.participantKey &&
      defaultParticipant.reasoningEffort
    ) {
      return { ...candidate, reasoningEffort: defaultParticipant.reasoningEffort };
    }
    return candidate;
  }

  private async runSingleTurn(params: {
    threadId: string;
    cwd: string;
    participant: MentionableModel;
    permissionMode: PermissionMode;
    effectivePrompt: string;
    attachments: ImageAttachment[];
    existingSessionId?: string;
    triggeredByHandle?: string;
    autoRelayStep?: number;
    parallelGroupId?: string;
    skipCheckpoint?: boolean;
    signal: AbortSignal;
  }): Promise<Turn | undefined> {
    const {
      threadId,
      cwd,
      participant,
      permissionMode,
      effectivePrompt,
      attachments,
      existingSessionId,
      triggeredByHandle,
      autoRelayStep,
      parallelGroupId,
      skipCheckpoint,
      signal,
    } = params;

    const beforeTree =
      !skipCheckpoint && this.gitService
        ? await this.gitService.captureCheckpointTree(cwd)
        : null;

    const now = new Date().toISOString();
    const assistantTurnId = `turn_${randomUUID().slice(0, 10)}`;
    const assistantTurn: Turn = {
      id: assistantTurnId,
      role: "assistant",
      agentId: participant.agentId,
      memberId: participant.participantKey,
      memberHandle: participant.handle,
      triggeredByHandle,
      autoRelayStep,
      parallelGroupId,
      model: participant.model || undefined,
      reasoningEffort: participant.reasoningEffort,
      permissionMode,
      content: "",
      thinking: "",
      toolCalls: [],
      rawEvents: [],
      status: "running",
      providerSessionId: existingSessionId,
      ...(beforeTree
        ? {
            checkpoint: {
              beforeTree,
              changedFiles: 0,
              insertions: 0,
              deletions: 0,
            },
          }
        : {}),
      startedAt: now,
    };
    this.store.appendTurn(threadId, assistantTurn);
    this.broadcast({ type: "turn-started", threadId, turn: assistantTurn });

    const adapter = this.adapters[participant.agentId];
    const config = this.store.getAgentConfig(participant.agentId);
    const startMs = Date.now();
    let lastBroadcastAt = 0;

    const applyEvent = (event: NormalizedAgentEvent) => {
      const updated = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          switch (event.type) {
            case "session":
              turn.providerSessionId = event.sessionId;
              this.store.setProviderSessionId(
                threadId,
                participant.agentId,
                event.sessionId,
                participant.participantKey,
              );
              break;
            case "text_delta":
              turn.content += event.text;
              break;
            case "text_replace":
              turn.content = event.text;
              break;
            case "thinking_delta":
              turn.thinking = `${turn.thinking ?? ""}${event.text}`;
              break;
            case "tool_call": {
              const list = turn.toolCalls ?? [];
              const idx = list.findIndex((item) => item.id === event.toolCall.id);
              if (idx >= 0) {
                list[idx] = {
                  ...list[idx],
                  ...event.toolCall,
                  input: event.toolCall.input ?? list[idx].input,
                  output: event.toolCall.output ?? list[idx].output,
                  summary: event.toolCall.summary ?? list[idx].summary,
                };
              } else {
                list.push(event.toolCall);
              }
              turn.toolCalls = list;
              break;
            }
            case "usage":
              turn.usage = event.usage;
              break;
            case "raw": {
              const rawList = turn.rawEvents ?? [];
              rawList.push({
                timestamp: new Date().toISOString(),
                stream: event.stream,
                raw: event.raw,
              });
              turn.rawEvents = rawList;
              break;
            }
            case "error":
              turn.error = turn.error ? `${turn.error}\n${event.message}` : event.message;
              break;
          }
        },
        false,
      );

      if (!updated) return;
      const nowMs = Date.now();
      if (event.type !== "raw" || nowMs - lastBroadcastAt > 120) {
        lastBroadcastAt = nowMs;
        this.broadcast({ type: "turn-updated", threadId, turn: updated });
      }
    };

    try {
      const spec = await adapter.buildSpawnSpec({
        cwd,
        prompt: effectivePrompt,
        attachments,
        permissionMode,
        model: participant.model,
        reasoningEffort: participant.reasoningEffort,
        sessionId: existingSessionId,
        config,
      });

      const withPreview = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.commandPreview = spec.preview;
        },
        true,
      );
      if (withPreview) {
        this.broadcast({ type: "turn-updated", threadId, turn: withPreview });
      }

      const result = await adapter.runTurn({
        cwd,
        prompt: effectivePrompt,
        attachments,
        permissionMode,
        model: participant.model,
        reasoningEffort: participant.reasoningEffort,
        sessionId: existingSessionId,
        config,
        signal,
        emit: applyEvent,
      });

      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startMs;

      let checkpointPatch: Turn["checkpoint"];
      if (beforeTree && this.gitService) {
        const afterTree = await this.gitService.captureCheckpointTree(cwd);
        if (afterTree) {
          const stats = await this.gitService.computeCheckpointStats(cwd, beforeTree, afterTree);
          checkpointPatch = {
            beforeTree,
            afterTree,
            changedFiles: stats.changedFiles,
            insertions: stats.insertions,
            deletions: stats.deletions,
          };
        }
      }

      const finalTurn = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.finishedAt = finishedAt;
          turn.durationMs = durationMs;
          turn.commandPreview = result.commandPreview;
          if (checkpointPatch) {
            turn.checkpoint = checkpointPatch;
          }
          if (turn.toolCalls) {
            turn.toolCalls = turn.toolCalls.map((item) =>
              item.status === "running"
                ? { ...item, status: result.aborted ? "error" : "done" }
                : item,
            );
          }
          if (result.aborted) {
            turn.status = "aborted";
            if (!turn.error) {
              turn.error = "已手动停止本次执行。";
            }
          } else if (result.exitCode !== 0 && result.exitCode !== null) {
            turn.status = "error";
            if (!turn.error) {
              turn.error = `进程异常退出（退出码 ${result.exitCode}）。`;
            }
          } else if (turn.error && !turn.content.trim()) {
            turn.status = "error";
          } else {
            turn.status = "completed";
          }
        },
        true,
      );

      if (finalTurn?.status === "completed") {
        const latestThread = this.store.getThread(threadId);
        if (latestThread) {
          this.store.setMemberCursor(threadId, participant.participantKey, latestThread.turns.length);
        }
      }

      if (finalTurn) {
        this.broadcast({ type: "turn-updated", threadId, turn: finalTurn });
      }
      return finalTurn;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const finalTurn = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.status = "error";
          turn.error = message;
          turn.finishedAt = new Date().toISOString();
          turn.durationMs = Date.now() - startMs;
        },
        true,
      );
      if (finalTurn) {
        this.broadcast({ type: "turn-updated", threadId, turn: finalTurn });
      }
      return finalTurn;
    }
  }

  private buildPeers(
    catalog: MentionableModel[],
    thread: Thread,
    mentioned: MentionableModel[],
  ): MentionableModel[] {
    const priorKeys = new Set<string>(
      thread.turns
        .filter((t) => t.role === "assistant" && t.memberId)
        .map((t) => t.memberId as string),
    );
    const peerMap = new Map<string, MentionableModel>();
    for (const item of mentioned) peerMap.set(item.participantKey, item);
    for (const key of priorKeys) {
      const found = catalog.find((item) => item.participantKey === key);
      if (found) peerMap.set(found.participantKey, found);
    }
    for (const item of catalog) {
      if (item.ready && !peerMap.has(item.participantKey)) {
        peerMap.set(item.participantKey, item);
      }
    }
    return Array.from(peerMap.values());
  }

  private executeRelayLoop(params: {
    threadId: string;
    cwd: string;
    workspaceName: string;
    projectRules: string;
    catalog: MentionableModel[];
    peers: MentionableModel[];
    defaultParticipant: MentionableModel;
    initialParticipant: MentionableModel;
    initialTriggeredByHandle?: string;
    initialExtraRelayNote?: string;
    initialHop?: number;
    rawPrompt?: string;
    attachments: ImageAttachment[];
    permissionMode: PermissionMode;
    isCollaborative: boolean;
  }): void {
    const {
      threadId,
      cwd,
      workspaceName,
      projectRules,
      catalog,
      peers,
      defaultParticipant,
      initialParticipant,
      initialTriggeredByHandle,
      initialExtraRelayNote,
      initialHop = 0,
      rawPrompt,
      attachments,
      permissionMode,
      isCollaborative,
    } = params;

    const controller = new AbortController();
    this.activeControllers.set(threadId, controller);

    void (async () => {
      let current: MentionableModel | undefined = initialParticipant;
      let triggeredByHandle: string | undefined = initialTriggeredByHandle;
      let extraRelayNote: string | undefined = initialExtraRelayNote;
      let hop = initialHop;
      let lastFinishedTurn: Turn | undefined;
      let pausedForConfirmation: PendingRelay | null = null;
      const spokeHandles: string[] = [];

      try {
        while (current && !controller.signal.aborted) {
          const latestThread = this.store.getThread(threadId);
          if (!latestThread) break;

          const relayMode = resolveRelayMode(latestThread);
          const maxRelays = latestThread.maxAutoRelays ?? 6;
          const existingSessionId = getParticipantSessionId(latestThread, current);
          const cursor = latestThread.memberCursors?.[current.participantKey] ?? 0;
          const safeCursor = Math.min(cursor, latestThread.turns.length);
          const deltaTurns = latestThread.turns.slice(safeCursor);
          const effectiveTurns =
            deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

          const needsCollabEnvelope =
            isCollaborative ||
            hop > 0 ||
            Boolean(extraRelayNote) ||
            (effectiveTurns.length > 1 && !existingSessionId);

          let effectivePrompt: string;
          if (needsCollabEnvelope) {
            effectivePrompt = buildCollabPrompt({
              target: current,
              peers,
              isFirstSessionTurn: !existingSessionId,
              deltaTurns: effectiveTurns,
              triggeredByHandle,
              projectRules,
              extraRelayNote,
            });
          } else {
            const base = rawPrompt ?? effectiveTurns[effectiveTurns.length - 1]?.content ?? "";
            effectivePrompt =
              !existingSessionId && projectRules
                ? `<project_rules>\n${projectRules}\n</project_rules>\n\n${base}`
                : base;
          }

          const turnAttachments = hop === 0 && !initialTriggeredByHandle ? attachments : [];
          spokeHandles.push(`@${current.handle}`);

          const finished = await this.runSingleTurn({
            threadId,
            cwd,
            participant: current,
            permissionMode,
            effectivePrompt,
            attachments: turnAttachments,
            existingSessionId,
            triggeredByHandle,
            autoRelayStep: hop > 0 ? hop : undefined,
            signal: controller.signal,
          });

          extraRelayNote = undefined;
          lastFinishedTurn = finished;
          if (!finished || finished.status !== "completed" || controller.signal.aborted) {
            break;
          }

          if (relayMode === "manual" || hop >= maxRelays) {
            break;
          }

          const nextParticipant = extractAutoRelayTarget(
            finished.content,
            catalog,
            current.participantKey,
          );
          if (!nextParticipant) {
            break;
          }

          if (nextParticipant.explicitEffort && nextParticipant.reasoningEffort) {
            this.store.setMemberEffort(
              threadId,
              nextParticipant.participantKey,
              nextParticipant.reasoningEffort,
            );
          }

          const latestForRelay = this.store.getThread(threadId) ?? latestThread;
          const resolvedNext = this.resolveEffectiveParticipant(
            nextParticipant,
            latestForRelay,
            defaultParticipant,
          );

          // Feature #7: Human-in-the-loop confirmation gate
          if (relayMode === "confirm") {
            const pending: PendingRelay = {
              fromHandle: current.handle,
              toParticipantKey: resolvedNext.participantKey,
              toHandle: resolvedNext.handle,
              toAgentId: resolvedNext.agentId,
              toModel: resolvedNext.model,
              toEffort: resolvedNext.reasoningEffort,
              supportedEfforts: resolvedNext.supportedEfforts,
              note: extractHandoffNote(finished.content),
              createdAt: new Date().toISOString(),
            };
            pausedForConfirmation = pending;
            const threadWithPending = this.store.setPendingRelay(threadId, pending);
            if (threadWithPending) {
              this.broadcast({ type: "thread-updated", thread: threadWithPending });
            }
            break;
          }

          triggeredByHandle = current.handle;
          current = resolvedNext;
          hop += 1;
        }
      } finally {
        this.activeControllers.delete(threadId);
        const updatedThread = this.store.getThread(threadId);
        if (lastFinishedTurn && updatedThread) {
          this.broadcast({
            type: "turn-finished",
            threadId,
            turn: lastFinishedTurn,
            thread: updatedThread,
          });

          if (!controller.signal.aborted) {
            if (pausedForConfirmation) {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "confirm",
                detail: `@${pausedForConfirmation.fromHandle} 请求交接给 @${pausedForConfirmation.toHandle}，等待确认放行`,
              });
            } else if (lastFinishedTurn.status === "error") {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "error",
                detail: `${spokeHandles[spokeHandles.length - 1] ?? "模型"} 执行出错`,
              });
            } else {
              this.notifyRunComplete({
                threadId,
                workspaceName,
                title: updatedThread.title,
                kind: "completed",
                detail: `${spokeHandles.join(" → ")} 已完成回复`,
              });
            }
          }
        }
      }
    })();
  }

  async sendMessage(input: SendMessageInput): Promise<{ ok: boolean; error?: string }> {
    const attachments = input.attachments ?? [];
    const promptText =
      input.prompt.trim() || (attachments.length > 0 ? "请识别并分析附带的图片。" : "");
    if (!promptText) {
      return { ok: false, error: "消息不能为空。" };
    }
    if (this.activeControllers.has(input.threadId)) {
      return { ok: false, error: "当前会话已有正在运行的任务，请等待完成或点击停止。" };
    }

    const thread = this.store.getThread(input.threadId);
    if (!thread) {
      return { ok: false, error: "会话不存在。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    if (!workspace) {
      return { ok: false, error: "关联的工作区目录不存在。" };
    }

    // Clear any stale pending relay when user sends a new message
    if (thread.pendingRelay) {
      const cleared = this.store.setPendingRelay(thread.id, null);
      if (cleared) {
        this.broadcast({ type: "thread-updated", thread: cleared });
      }
    }

    const effectiveCwd =
      thread.worktreePath && fs.existsSync(thread.worktreePath)
        ? thread.worktreePath
        : workspace.path;

    const catalog = buildMentionCatalog(this.detections);
    const selectedAgentId = input.agentId ?? thread.agentId;
    const selectedModel = input.model !== undefined ? input.model : thread.model;
    const selectedEffort =
      input.reasoningEffort !== undefined ? input.reasoningEffort : thread.reasoningEffort;
    const permissionMode = input.permissionMode ?? thread.permissionMode;

    this.store.updateThreadSettings(thread.id, {
      agentId: selectedAgentId,
      model: selectedModel,
      reasoningEffort: selectedEffort,
      permissionMode,
    });

    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      selectedAgentId,
      selectedModel,
      selectedEffort,
    );

    const mentionedInPrompt = findMentionedModelsInOrder(promptText, catalog);
    for (const mentioned of mentionedInPrompt) {
      if (mentioned.explicitEffort && mentioned.reasoningEffort) {
        this.store.setMemberEffort(thread.id, mentioned.participantKey, mentioned.reasoningEffort);
      }
    }

    const refreshedThread = this.store.getThread(thread.id) ?? thread;
    const projectRules = resolveEffectiveProjectRules(effectiveCwd, workspace.rules);
    const peers = this.buildPeers(catalog, refreshedThread, mentionedInPrompt);

    const now = new Date().toISOString();
    const userTurn: Turn = {
      id: `turn_${randomUUID().slice(0, 10)}`,
      role: "user",
      content: promptText,
      ...(attachments.length > 0 ? { attachments } : {}),
      status: "completed",
      startedAt: now,
      finishedAt: now,
    };
    this.store.appendTurn(thread.id, userTurn);
    this.broadcast({ type: "turn-started", threadId: thread.id, turn: userTurn });

    // Feature #5: Parallel multi-model comparison dispatch
    if (input.dispatchMode === "parallel" && mentionedInPrompt.length >= 2) {
      const parallelTargets = mentionedInPrompt.map((item) =>
        this.resolveEffectiveParticipant(item, refreshedThread, defaultParticipant),
      );
      const parallelGroupId = `pg_${randomUUID().slice(0, 8)}`;
      const controller = new AbortController();
      this.activeControllers.set(thread.id, controller);

      void (async () => {
        let lastTurn: Turn | undefined;
        try {
          const latestThread = this.store.getThread(thread.id) ?? refreshedThread;
          const results = await Promise.all(
            parallelTargets.map(async (target) => {
              const existingSessionId = getParticipantSessionId(latestThread, target);
              const cursor = latestThread.memberCursors?.[target.participantKey] ?? 0;
              const safeCursor = Math.min(cursor, latestThread.turns.length);
              const deltaTurns = latestThread.turns.slice(safeCursor);
              const effectiveTurns =
                deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

              const effectivePrompt = buildCollabPrompt({
                target,
                peers,
                isFirstSessionTurn: !existingSessionId,
                deltaTurns: effectiveTurns,
                projectRules,
                parallelPeers: parallelTargets,
              });

              return this.runSingleTurn({
                threadId: thread.id,
                cwd: effectiveCwd,
                participant: target,
                permissionMode,
                effectivePrompt,
                attachments,
                existingSessionId,
                parallelGroupId,
                skipCheckpoint: true,
                signal: controller.signal,
              });
            }),
          );
          lastTurn = results.filter((t): t is Turn => Boolean(t)).pop();
        } finally {
          this.activeControllers.delete(thread.id);
          const updatedThread = this.store.getThread(thread.id);
          if (lastTurn && updatedThread) {
            this.broadcast({
              type: "turn-finished",
              threadId: thread.id,
              turn: lastTurn,
              thread: updatedThread,
            });
            if (!controller.signal.aborted) {
              this.notifyRunComplete({
                threadId: thread.id,
                workspaceName: workspace.name,
                title: updatedThread.title,
                kind: "completed",
                detail: `并行对比已完成（${parallelTargets.map((t) => `@${t.handle}`).join(" · ")}）`,
              });
            }
          }
        }
      })();

      return { ok: true };
    }

    const initialParticipant = this.resolveEffectiveParticipant(
      mentionedInPrompt[0] ?? defaultParticipant,
      refreshedThread,
      defaultParticipant,
    );

    const priorKeys = new Set<string>(
      refreshedThread.turns
        .filter((t) => t.role === "assistant" && t.memberId)
        .map((t) => t.memberId as string),
    );
    const involvedKeys = new Set<string>([
      ...priorKeys,
      initialParticipant.participantKey,
      ...mentionedInPrompt.map((m) => m.participantKey),
    ]);
    const isCollaborative = involvedKeys.size > 1 || mentionedInPrompt.length > 0;

    this.executeRelayLoop({
      threadId: thread.id,
      cwd: effectiveCwd,
      workspaceName: workspace.name,
      projectRules,
      catalog,
      peers,
      defaultParticipant,
      initialParticipant,
      rawPrompt: promptText,
      attachments,
      permissionMode,
      isCollaborative,
    });

    return { ok: true };
  }

  async confirmPendingRelay(input: {
    threadId: string;
    extraNote?: string;
    overrideParticipantKey?: string;
    overrideEffort?: ReasoningEffort;
  }): Promise<{ ok: boolean; error?: string }> {
    if (this.activeControllers.has(input.threadId)) {
      return { ok: false, error: "当前会话正在执行中，请稍候。" };
    }
    const thread = this.store.getThread(input.threadId);
    if (!thread?.pendingRelay) {
      return { ok: false, error: "当前没有待确认的交接任务。" };
    }
    const workspace = this.store.getWorkspace(thread.workspaceId);
    if (!workspace) {
      return { ok: false, error: "关联的工作区不存在。" };
    }

    const pending = thread.pendingRelay;
    const cleared = this.store.setPendingRelay(thread.id, null);
    if (cleared) {
      this.broadcast({ type: "thread-updated", thread: cleared });
    }

    const catalog = buildMentionCatalog(this.detections);
    const targetKey = input.overrideParticipantKey || pending.toParticipantKey;
    const matched = catalog.find((item) => item.participantKey === targetKey);
    const baseParticipant: MentionableModel = matched ?? {
      participantKey: pending.toParticipantKey,
      handle: pending.toHandle,
      aliases: [],
      agentId: pending.toAgentId,
      model: pending.toModel,
      modelName: pending.toModel,
      reasoningEffort: pending.toEffort,
      supportedEfforts: pending.supportedEfforts,
      ready: true,
    };

    const chosenEffort = input.overrideEffort ?? pending.toEffort ?? baseParticipant.reasoningEffort;
    if (chosenEffort) {
      this.store.setMemberEffort(thread.id, baseParticipant.participantKey, chosenEffort);
    }

    const effectiveParticipant: MentionableModel = {
      ...baseParticipant,
      reasoningEffort: chosenEffort,
      explicitEffort: Boolean(chosenEffort),
    };

    const effectiveCwd =
      thread.worktreePath && fs.existsSync(thread.worktreePath)
        ? thread.worktreePath
        : workspace.path;
    const projectRules = resolveEffectiveProjectRules(effectiveCwd, workspace.rules);
    const defaultParticipant = resolveDefaultParticipant(
      catalog,
      thread.agentId,
      thread.model,
      thread.reasoningEffort,
    );
    const peers = this.buildPeers(catalog, thread, [effectiveParticipant]);

    this.executeRelayLoop({
      threadId: thread.id,
      cwd: effectiveCwd,
      workspaceName: workspace.name,
      projectRules,
      catalog,
      peers,
      defaultParticipant,
      initialParticipant: effectiveParticipant,
      initialTriggeredByHandle: pending.fromHandle,
      initialExtraRelayNote: input.extraNote?.trim() || undefined,
      initialHop: 1,
      attachments: [],
      permissionMode: thread.permissionMode,
      isCollaborative: true,
    });

    return { ok: true };
  }

  cancelPendingRelay(threadId: string): Thread | undefined {
    const updated = this.store.setPendingRelay(threadId, null);
    if (updated) {
      this.broadcast({ type: "thread-updated", thread: updated });
    }
    return updated;
  }

  abortThread(threadId: string): void {
    const controller = this.activeControllers.get(threadId);
    if (controller) {
      controller.abort();
    }
  }

  abortAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort();
    }
    this.activeControllers.clear();
  }
}
