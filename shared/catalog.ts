import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  type AgentDetection,
  type AgentId,
  type ModelOption,
  type ReasoningEffort,
} from "./types";

export interface MentionableModel {
  participantKey: string;
  handle: string;
  aliases: string[];
  agentId: AgentId;
  model: string;
  modelName: string;
  reasoningEffort?: ReasoningEffort;
  explicitEffort?: boolean;
  supportedEfforts: ReasoningEffort[];
  contextWindow?: number;
  supportsImage?: boolean;
  badge?: string;
  ready: boolean;
}

export function makeParticipantKey(agentId: AgentId, model: string): string {
  return `${agentId}::${model}`;
}

export function sanitizeModelHandle(name: string): string {
  return name.trim().replace(/\s+/g, "-").replace(/[@，。！？、；：（）()[\]<>]/g, "");
}

function getAgentModels(agentId: AgentId, detections: Record<AgentId, AgentDetection>): ModelOption[] {
  const list = detections[agentId]?.models ?? [];
  if (list.length > 0) return list;
  return [
    {
      id: "",
      name: AGENT_DESCRIPTORS[agentId].name,
      agentId,
      supportedEfforts: [],
    },
  ];
}

/**
 * Builds the live flat catalog of all @-mentionable models across installed agents.
 * - Cross-agent colliding model names (e.g. DeepSeek-V4.1-Flash in both DeepSeek Harness & ZCode)
 *   are automatically prefixed with `<AgentShortName>/` so every @handle is unambiguous.
 * - First model of each agent also accepts convenient short aliases (`@deepseek`, `@zcode`, `@gpt`, `@codex`).
 */
export function buildMentionCatalog(
  detections: Record<AgentId, AgentDetection>,
): MentionableModel[] {
  const rawEntries: Array<{
    agentId: AgentId;
    option: ModelOption;
    baseHandle: string;
    ready: boolean;
    indexInAgent: number;
  }> = [];

  for (const agentId of AGENT_ORDER) {
    const det = detections[agentId];
    if (det?.status === "disabled") continue;
    const ready = det?.status === "ready";
    const models = getAgentModels(agentId, detections);
    models.forEach((option, indexInAgent) => {
      const baseHandle = sanitizeModelHandle(option.name) || AGENT_DESCRIPTORS[agentId].shortName;
      rawEntries.push({ agentId, option, baseHandle, ready, indexInAgent });
    });
  }

  // Count how many distinct agents declare each baseHandle (case-insensitive)
  const agentsPerHandle = new Map<string, Set<AgentId>>();
  for (const entry of rawEntries) {
    const key = entry.baseHandle.toLowerCase();
    const set = agentsPerHandle.get(key) ?? new Set<AgentId>();
    set.add(entry.agentId);
    agentsPerHandle.set(key, set);
  }

  const usedHandles = new Set<string>();

  return rawEntries.map((entry) => {
    const collidesAcrossAgents = (agentsPerHandle.get(entry.baseHandle.toLowerCase())?.size ?? 0) > 1;
    let handle = collidesAcrossAgents
      ? `${AGENT_DESCRIPTORS[entry.agentId].shortName}/${entry.baseHandle}`
      : entry.baseHandle;

    // Ensure strict uniqueness even within the same agent (e.g. two ZCode providers with same model)
    if (usedHandles.has(handle.toLowerCase())) {
      const suffix = entry.option.badge ? sanitizeModelHandle(entry.option.badge) : String(entry.indexInAgent + 1);
      handle = `${AGENT_DESCRIPTORS[entry.agentId].shortName}/${entry.baseHandle}-${suffix}`;
    }
    usedHandles.add(handle.toLowerCase());

    const aliases: string[] = [];
    if (entry.indexInAgent === 0) {
      if (entry.agentId === "deepseek-harness") aliases.push("deepseek", "dsh");
      if (entry.agentId === "zcode") aliases.push("zcode");
      if (entry.agentId === "codex") aliases.push("gpt", "codex");
      if (entry.agentId === "claude-code") aliases.push("claude");
      if (entry.agentId === "opencode") aliases.push("opencode", "oc");
      if (entry.agentId === "qoder") aliases.push("qoder");
      if (entry.agentId === "devin") aliases.push("devin");
      if (entry.agentId === "antigravity") aliases.push("antigravity", "agy");
    }

    return {
      participantKey: makeParticipantKey(entry.agentId, entry.option.id),
      handle,
      aliases,
      agentId: entry.agentId,
      model: entry.option.id,
      modelName: entry.option.name,
      reasoningEffort: entry.option.defaultEffort ?? entry.option.supportedEfforts[0],
      supportedEfforts: entry.option.supportedEfforts,
      contextWindow: entry.option.contextWindow,
      supportsImage: entry.option.supportsImage,
      badge: entry.option.badge,
      ready: entry.ready,
    };
  });
}
