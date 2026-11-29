import { randomUUID } from "node:crypto";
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
  type PermissionMode,
  type ReasoningEffort,
  type SendMessageInput,
  type StreamEvent,
  type Thread,
  type Turn,
} from "../../shared/types";
import type { LocalStore } from "../store/LocalStore";
import { CodexAdapter } from "./codexAdapter";
import { DeepSeekHarnessAdapter } from "./deepseekHarnessAdapter";
import {
  buildCollabPrompt,
  extractAutoRelayTarget,
  findMentionedModelsInOrder,
} from "./groupProtocol";
import type { AgentAdapter, NormalizedAgentEvent } from "./types";
import { ZCodeAdapter } from "./zcodeAdapter";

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
    // Graceful compatibility with pre-collaboration 1-on-1 sessions
    (thread.agentId === participant.agentId && (!thread.model || thread.model === participant.model)
      ? thread.providerSessionIds[participant.agentId]
      : undefined)
  );
}

export class AgentOrchestrator {
  private readonly store: LocalStore;
  private readonly adapters: Record<AgentId, AgentAdapter>;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly listeners = new Set<(event: StreamEvent) => void>();
  private detections: Record<AgentId, AgentDetection>;

  constructor(store: LocalStore) {
    this.store = store;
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

  private broadcast(event: StreamEvent): void {
    for (const listener of this.listeners) {
      listener(event);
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
      signal,
    } = params;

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
      model: participant.model || undefined,
      reasoningEffort: participant.reasoningEffort,
      permissionMode,
      content: "",
      thinking: "",
      toolCalls: [],
      rawEvents: [],
      status: "running",
      providerSessionId: existingSessionId,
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

      const finalTurn = this.store.updateTurn(
        threadId,
        assistantTurnId,
        (turn) => {
          turn.finishedAt = finishedAt;
          turn.durationMs = durationMs;
          turn.commandPreview = result.commandPreview;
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

    // Persist any explicit @handle:effort overrides from the user prompt so downstream auto-relays inherit them
    for (const mentioned of mentionedInPrompt) {
      if (mentioned.explicitEffort && mentioned.reasoningEffort) {
        this.store.setMemberEffort(thread.id, mentioned.participantKey, mentioned.reasoningEffort);
      }
    }

    const resolveEffectiveParticipant = (
      candidate: MentionableModel,
      currentThread: Thread,
    ): MentionableModel => {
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
    };

    const refreshedThread = this.store.getThread(thread.id) ?? thread;
    const initialParticipant = resolveEffectiveParticipant(
      mentionedInPrompt[0] ?? defaultParticipant,
      refreshedThread,
    );

    // Collect all models that have participated in this thread or were just @mentioned
    const priorKeys = new Set<string>(
      thread.turns
        .filter((t) => t.role === "assistant" && t.memberId)
        .map((t) => t.memberId as string),
    );
    const involvedKeys = new Set<string>([
      ...priorKeys,
      initialParticipant.participantKey,
      ...mentionedInPrompt.map((m) => m.participantKey),
    ]);
    const isCollaborative = involvedKeys.size > 1 || mentionedInPrompt.length > 0;

    // Peers shown in the collaboration protocol: explicitly involved models + other ready models
    const peerMap = new Map<string, MentionableModel>();
    for (const item of mentionedInPrompt) peerMap.set(item.participantKey, item);
    for (const key of priorKeys) {
      const found = catalog.find((item) => item.participantKey === key);
      if (found) peerMap.set(found.participantKey, found);
    }
    for (const item of catalog) {
      if (item.ready && !peerMap.has(item.participantKey)) {
        peerMap.set(item.participantKey, item);
      }
    }
    const peers = Array.from(peerMap.values());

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

    const controller = new AbortController();
    this.activeControllers.set(thread.id, controller);

    const autoRelayEnabled = thread.autoRelayEnabled ?? true;
    const maxRelays = thread.maxAutoRelays ?? 6;

    void (async () => {
      let current: MentionableModel | undefined = initialParticipant;
      let triggeredByHandle: string | undefined;
      let hop = 0;
      let lastFinishedTurn: Turn | undefined;

      try {
        while (current && !controller.signal.aborted) {
          const latestThread = this.store.getThread(thread.id);
          if (!latestThread) break;

          const existingSessionId = getParticipantSessionId(latestThread, current);
          const cursor = latestThread.memberCursors?.[current.participantKey] ?? 0;
          const safeCursor = Math.min(cursor, latestThread.turns.length);
          const deltaTurns = latestThread.turns.slice(safeCursor);
          const effectiveTurns =
            deltaTurns.length > 0 ? deltaTurns : latestThread.turns.slice(-1);

          // Plain 1-on-1 single-model chat gets the raw prompt directly with zero overhead.
          // Multi-model / @-mentioned threads use delta sync + concise @handoff protocol.
          const needsCollabEnvelope =
            isCollaborative || hop > 0 || (effectiveTurns.length > 1 && !existingSessionId);

          const effectivePrompt = needsCollabEnvelope
            ? buildCollabPrompt({
                target: current,
                peers,
                isFirstSessionTurn: !existingSessionId,
                deltaTurns: effectiveTurns,
                triggeredByHandle,
              })
            : promptText;

          const turnAttachments = hop === 0 ? attachments : [];

          const finished = await this.runSingleTurn({
            threadId: thread.id,
            cwd: workspace.path,
            participant: current,
            permissionMode,
            effectivePrompt,
            attachments: turnAttachments,
            existingSessionId,
            triggeredByHandle,
            autoRelayStep: hop > 0 ? hop : undefined,
            signal: controller.signal,
          });

          lastFinishedTurn = finished;
          if (!finished || finished.status !== "completed" || controller.signal.aborted) {
            break;
          }

          if (!autoRelayEnabled || hop >= maxRelays) {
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
              thread.id,
              nextParticipant.participantKey,
              nextParticipant.reasoningEffort,
            );
          }

          const latestForRelay = this.store.getThread(thread.id) ?? latestThread;
          triggeredByHandle = current.handle;
          current = resolveEffectiveParticipant(nextParticipant, latestForRelay);
          hop += 1;
        }
      } finally {
        this.activeControllers.delete(thread.id);
        const updatedThread = this.store.getThread(thread.id);
        if (lastFinishedTurn && updatedThread) {
          this.broadcast({
            type: "turn-finished",
            threadId: thread.id,
            turn: lastFinishedTurn,
            thread: updatedThread,
          });
        }
      }
    })();

    return { ok: true };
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
