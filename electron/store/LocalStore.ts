import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AttachmentPreviewCache,
  AttachmentStore,
  DEFAULT_ATTACHMENT_PRUNE_MIN_AGE_MS,
  MAX_ATTACHMENT_IMAGE_BYTES,
} from "../attachments/AttachmentStore";
import {
  AGENT_ORDER,
  createDefaultAgentConfigs,
  createDefaultPreferences,
  createDefaultSlashCommands,
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  isValidPermissionMode,
  type ActivatedSkillRecord,
  type AgentConfig,
  type AgentId,
  type AppPreferences,
  type CreateGroupThreadInput,
  type GroupChatMode,
  type PendingRelay,
  type PermissionMode,
  type PluginPersistedState,
  type PluginRegistryConfig,
  type PluginSettingsMap,
  type PluginSourceKind,
  type ReasoningEffort,
  type RelayMode,
  type SessionUsageSnapshot,
  type SlashCommand,
  type Thread,
  type ThreadMember,
  type ThreadMode,
  type Turn,
  type Workspace,
} from "../../shared/types";

export interface PersistedData {
  version: 1;
  /** Monotonic save revision used to detect and block concurrent multi-instance overwrites. */
  revision?: number;
  workspaces: Workspace[];
  threads: Thread[];
  agentConfigs: Record<AgentId, AgentConfig>;
  slashCommands: SlashCommand[];
  preferences: AppPreferences;
  pluginStates?: Record<string, PluginPersistedState>;
  pluginRegistries?: PluginRegistryConfig[];
}

export type UserMessageSettings = Partial<Pick<
  Thread, "agentId" | "model" | "reasoningEffort" | "permissionMode" | "memberEfforts"
>>;

export class LocalStoreConflictError extends Error {
  readonly filePath: string;

  constructor(filePath: string) {
    super(
      `状态文件已被另一个 Orchestrator 实例修改（${filePath}），已阻止覆盖写入以保护历史数据。请只保留单个实例运行后重试。`,
    );
    this.name = "LocalStoreConflictError";
    this.filePath = filePath;
  }
}

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

const MAX_TOOL_INPUT_CHARS = 2_400;
const MAX_TOOL_OUTPUT_CHARS = 4_000;
const MAX_TOOL_SUMMARY_CHARS = 1_200;
const MAX_THINKING_CHARS = 24_000;
const MAX_ERROR_CHARS = 8_000;
const MAX_COMPACTED_SUMMARY_CHARS = 24_000;
const MAX_ACTIVATED_SKILLS_PER_TURN = 24;
const MAX_ACTIVATED_SKILL_FIELD_CHARS = 80;

function trimStoredString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const omitted = value.length - maxChars;
  return `${value.slice(0, maxChars)}\n…[已截断 ${omitted} 字符以优化本地存储]`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Strips dead/oversized payload fields (`rawEvents`, persisted `previewDataUrl` blobs,
 * huge tool outputs, runaway thinking) from a Turn before writing to `state.json`.
 * Returns true if any mutation occurred.
 */
export function sanitizeTurnForStorage(turn: Turn): boolean {
  let mutated = false;
  if (turn.rawEvents !== undefined) {
    delete turn.rawEvents;
    mutated = true;
  }
  if (Array.isArray(turn.attachments) && turn.attachments.length > 0) {
    for (const att of turn.attachments) {
      if (isPlainObject(att) && att.previewDataUrl !== undefined) {
        delete att.previewDataUrl;
        mutated = true;
      }
    }
  }
  if (typeof turn.thinking === "string" && turn.thinking.length > MAX_THINKING_CHARS) {
    turn.thinking = trimStoredString(turn.thinking, MAX_THINKING_CHARS);
    mutated = true;
  }
  if (typeof turn.error === "string" && turn.error.length > MAX_ERROR_CHARS) {
    turn.error = trimStoredString(turn.error, MAX_ERROR_CHARS);
    mutated = true;
  }
  if (
    typeof turn.compactedSummary === "string" &&
    turn.compactedSummary.length > MAX_COMPACTED_SUMMARY_CHARS
  ) {
    turn.compactedSummary = trimStoredString(turn.compactedSummary, MAX_COMPACTED_SUMMARY_CHARS);
    mutated = true;
  }
  if (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
    for (const tc of turn.toolCalls) {
      if (typeof tc.summary === "string" && tc.summary.length > MAX_TOOL_SUMMARY_CHARS) {
        tc.summary = trimStoredString(tc.summary, MAX_TOOL_SUMMARY_CHARS);
        mutated = true;
      }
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
  if (turn.activatedSkills !== undefined) {
    if (!Array.isArray(turn.activatedSkills)) {
      delete turn.activatedSkills;
      mutated = true;
    } else {
      const cleaned: ActivatedSkillRecord[] = [];
      const seen = new Set<string>();
      let skillsChanged = false;
      for (const rawItem of turn.activatedSkills) {
        if (cleaned.length >= MAX_ACTIVATED_SKILLS_PER_TURN) {
          skillsChanged = true;
          break;
        }
        if (!isPlainObject(rawItem)) {
          skillsChanged = true;
          continue;
        }
        const rawPluginId = typeof rawItem.pluginId === "string" ? rawItem.pluginId.trim() : "";
        const rawPluginName =
          typeof rawItem.pluginName === "string" ? rawItem.pluginName.trim() : "";
        const rawSkillId = typeof rawItem.skillId === "string" ? rawItem.skillId.trim() : "";
        const rawSkillName = typeof rawItem.skillName === "string" ? rawItem.skillName.trim() : "";
        const activation = rawItem.activation;
        const matchedBy = rawItem.matchedBy;
        if (
          !rawPluginId ||
          !rawPluginName ||
          !rawSkillId ||
          !rawSkillName ||
          (activation !== "always" && activation !== "on-demand") ||
          (matchedBy !== "always" && matchedBy !== "slash" && matchedBy !== "keyword")
        ) {
          skillsChanged = true;
          continue;
        }
        const pluginId = rawPluginId.slice(0, MAX_ACTIVATED_SKILL_FIELD_CHARS);
        const pluginName = rawPluginName.slice(0, MAX_ACTIVATED_SKILL_FIELD_CHARS);
        const skillId = rawSkillId.slice(0, MAX_ACTIVATED_SKILL_FIELD_CHARS);
        const skillName = rawSkillName.slice(0, MAX_ACTIVATED_SKILL_FIELD_CHARS);
        const dedupeKey = `${pluginId}:${skillId}`;
        if (seen.has(dedupeKey)) {
          skillsChanged = true;
          continue;
        }
        seen.add(dedupeKey);

        const rawToken =
          typeof rawItem.matchedToken === "string" ? rawItem.matchedToken.trim() : "";
        const matchedToken = rawToken ? rawToken.slice(0, MAX_ACTIVATED_SKILL_FIELD_CHARS) : undefined;
        const entry: ActivatedSkillRecord = {
          pluginId,
          pluginName,
          skillId,
          skillName,
          activation,
          matchedBy,
          ...(matchedToken ? { matchedToken } : {}),
        };

        const rawKeys = Object.keys(rawItem);
        const expectedKeyCount = matchedToken ? 7 : 6;
        if (
          rawKeys.length !== expectedKeyCount ||
          rawItem.pluginId !== pluginId ||
          rawItem.pluginName !== pluginName ||
          rawItem.skillId !== skillId ||
          rawItem.skillName !== skillName ||
          (matchedToken ? rawItem.matchedToken !== matchedToken : "matchedToken" in rawItem)
        ) {
          skillsChanged = true;
        }
        cleaned.push(entry);
      }

      if (cleaned.length === 0) {
        delete turn.activatedSkills;
        mutated = true;
      } else if (skillsChanged || cleaned.length !== turn.activatedSkills.length) {
        turn.activatedSkills = cleaned;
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

export const MAX_SLASH_COMMANDS = 200;
const MAX_SLASH_COMMAND_ID_CHARS = 80;
const MAX_SLASH_COMMAND_TRIGGER_CHARS = 64;
const MAX_SLASH_COMMAND_LABEL_CHARS = 120;
const MAX_SLASH_COMMAND_DESCRIPTION_CHARS = 400;
const MAX_SLASH_COMMAND_TEMPLATE_CHARS = 16_000;

export const MAX_AGENT_ENV_VARS = 64;
const MAX_AGENT_ENV_KEY_CHARS = 128;
const MAX_AGENT_ENV_VALUE_CHARS = 8_192;
const MAX_THREAD_MEMBERS = 24;
const VALID_ENV_VAR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VALID_REASONING_EFFORTS = new Set<string>(["off", "low", "medium", "high", "xhigh", "max"]);
const VALID_THREAD_MODES = new Set<string>(["chat", "group"]);
const VALID_GROUP_CHAT_MODES = new Set<string>(["free", "round-robin", "broadcast"]);
const VALID_RELAY_MODES = new Set<string>(["auto", "confirm", "manual"]);

function isValidReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && VALID_REASONING_EFFORTS.has(value);
}

function isValidThreadMode(value: unknown): value is ThreadMode {
  return typeof value === "string" && VALID_THREAD_MODES.has(value);
}

function isValidGroupChatMode(value: unknown): value is GroupChatMode {
  return typeof value === "string" && VALID_GROUP_CHAT_MODES.has(value);
}

function isValidRelayMode(value: unknown): value is RelayMode {
  return typeof value === "string" && VALID_RELAY_MODES.has(value);
}

function sanitizeAgentEnvVars(raw: unknown): Record<string, string> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw)) {
    if (count >= MAX_AGENT_ENV_VARS) break;
    if (
      !key ||
      key.length > MAX_AGENT_ENV_KEY_CHARS ||
      FORBIDDEN_PLUGIN_OBJECT_KEYS.has(key) ||
      !VALID_ENV_VAR_KEY_RE.test(key)
    ) {
      continue;
    }
    if (typeof val !== "string" || val.includes("\0")) continue;
    result[key] = val.slice(0, MAX_AGENT_ENV_VALUE_CHARS);
    count += 1;
  }
  return result;
}

function sanitizeThreadMembers(rawMembers: unknown[]): ThreadMember[] {
  const result: ThreadMember[] = [];
  const seenIds = new Set<string>();
  for (const raw of rawMembers) {
    if (result.length >= MAX_THREAD_MEMBERS) break;
    if (!isPlainObject(raw)) continue;
    const rawId = hasOwnProp(raw, "id") && typeof raw.id === "string" ? raw.id : "";
    const id = stripControlChars(rawId).trim().slice(0, 128);
    if (!id || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(id) || seenIds.has(id)) continue;
    const rawAgentId = hasOwnProp(raw, "agentId") ? raw.agentId : undefined;
    if (typeof rawAgentId !== "string" || !AGENT_ORDER.includes(rawAgentId as AgentId)) {
      continue;
    }
    const rawHandle = hasOwnProp(raw, "handle") && typeof raw.handle === "string" ? raw.handle : "";
    const handle = stripControlChars(rawHandle).trim().slice(0, 80) || id;
    const rawRole = hasOwnProp(raw, "role") && typeof raw.role === "string" ? raw.role : "";
    const role = stripControlChars(rawRole).trim().slice(0, 240);
    const rawModel = hasOwnProp(raw, "model") && typeof raw.model === "string" ? raw.model : "";
    const model = stripControlChars(rawModel).trim().slice(0, 256);
    const rawEffort = hasOwnProp(raw, "reasoningEffort") ? raw.reasoningEffort : undefined;
    const member: ThreadMember = {
      id,
      handle,
      role,
      agentId: rawAgentId as AgentId,
      model,
      ...(isValidReasoningEffort(rawEffort) ? { reasoningEffort: rawEffort } : {}),
    };
    seenIds.add(id);
    result.push(member);
  }
  return result;
}

function hasOwnProp(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function clampFiniteInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function stripControlChars(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, "");
}

function sanitizePreferencesPatch(raw: unknown): Partial<AppPreferences> {
  if (!isPlainObject(raw)) return {};
  const next: Partial<AppPreferences> = {};
  if (hasOwnProp(raw, "desktopNotifications") && typeof raw.desktopNotifications === "boolean") {
    next.desktopNotifications = raw.desktopNotifications;
  }
  if (
    hasOwnProp(raw, "collapseIntermediateTurns") &&
    typeof raw.collapseIntermediateTurns === "boolean"
  ) {
    next.collapseIntermediateTurns = raw.collapseIntermediateTurns;
  }
  if (hasOwnProp(raw, "costGuardEnabled") && typeof raw.costGuardEnabled === "boolean") {
    next.costGuardEnabled = raw.costGuardEnabled;
  }
  if (hasOwnProp(raw, "maxStepsPerTurn")) {
    const clamped = clampFiniteInt(raw.maxStepsPerTurn, 0, 10_000);
    if (clamped !== undefined) next.maxStepsPerTurn = clamped;
  }
  if (hasOwnProp(raw, "maxCumulativeTokensPerTurn")) {
    const clamped = clampFiniteInt(raw.maxCumulativeTokensPerTurn, 0, 100_000_000);
    if (clamped !== undefined) next.maxCumulativeTokensPerTurn = clamped;
  }
  if (hasOwnProp(raw, "maxTurnDurationMinutes")) {
    const clamped = clampFiniteInt(raw.maxTurnDurationMinutes, 0, 1_440);
    if (clamped !== undefined) next.maxTurnDurationMinutes = clamped;
  }
  if (hasOwnProp(raw, "autoCompactWindowPercent")) {
    const clamped = clampFiniteInt(raw.autoCompactWindowPercent, 0, 100);
    if (clamped !== undefined) next.autoCompactWindowPercent = clamped;
  }
  if (hasOwnProp(raw, "autoCompactThresholdTokens")) {
    const clamped = clampFiniteInt(raw.autoCompactThresholdTokens, 0, 10_000_000);
    if (clamped !== undefined) next.autoCompactThresholdTokens = clamped;
  }
  if (hasOwnProp(raw, "staleCacheMinutes")) {
    const clamped = clampFiniteInt(raw.staleCacheMinutes, 0, 1_440);
    if (clamped !== undefined) next.staleCacheMinutes = clamped;
  }
  return next;
}

function sanitizeSlashCommandList(rawCommands: unknown): SlashCommand[] {
  if (!Array.isArray(rawCommands)) return [];
  const result: SlashCommand[] = [];
  const seenIds = new Set<string>();
  for (const rawCmd of rawCommands) {
    if (result.length >= MAX_SLASH_COMMANDS) break;
    if (!isPlainObject(rawCmd)) continue;

    const rawTrigger =
      hasOwnProp(rawCmd, "trigger") && typeof rawCmd.trigger === "string" ? rawCmd.trigger : "";
    const trigger = stripControlChars(rawTrigger)
      .replace(/^\/+/, "")
      .trim()
      .slice(0, MAX_SLASH_COMMAND_TRIGGER_CHARS);
    if (!trigger) continue;

    const rawTemplate =
      hasOwnProp(rawCmd, "template") && typeof rawCmd.template === "string" ? rawCmd.template : "";
    const template = rawTemplate.replace(/\0/g, "").slice(0, MAX_SLASH_COMMAND_TEMPLATE_CHARS);
    if (!template.trim()) continue;

    const rawId = hasOwnProp(rawCmd, "id") && typeof rawCmd.id === "string" ? rawCmd.id : "";
    let id = stripControlChars(rawId).trim().slice(0, MAX_SLASH_COMMAND_ID_CHARS);
    if (!id || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(id) || seenIds.has(id)) {
      id = `cmd_${randomUUID().slice(0, 8)}`;
    }
    seenIds.add(id);

    const rawLabel =
      hasOwnProp(rawCmd, "label") && typeof rawCmd.label === "string" ? rawCmd.label : "";
    const label =
      stripControlChars(rawLabel).trim().slice(0, MAX_SLASH_COMMAND_LABEL_CHARS) || trigger;

    const rawDescription =
      hasOwnProp(rawCmd, "description") && typeof rawCmd.description === "string"
        ? rawCmd.description
        : "";
    const description = stripControlChars(rawDescription)
      .trim()
      .slice(0, MAX_SLASH_COMMAND_DESCRIPTION_CHARS);

    const cleanCmd: SlashCommand = {
      id,
      trigger,
      label,
      description,
      template,
      ...(hasOwnProp(rawCmd, "builtin") && rawCmd.builtin === true ? { builtin: true } : {}),
    };
    result.push(cleanCmd);
  }
  return result;
}

export interface LocalStoreOptions {
  attachmentsDir?: string;
  attachmentStore?: AttachmentStore;
  attachmentPruneMinAgeMs?: number;
  maxAttachmentPreviewBytes?: number;
}

export class LocalStore {
  private readonly filePath: string;
  private readonly attachmentsDir: string;
  private readonly attachmentStore: AttachmentStore;
  private readonly attachmentPruneMinAgeMs: number;
  private readonly maxAttachmentPreviewBytes: number;
  private readonly previewCache = new AttachmentPreviewCache();
  private pruneInFlight: Promise<{ deletedPaths: string[] }> | null = null;
  private pruneQueued = false;
  private pluginStateVersion = 0;
  private data: PersistedData;
  private loadedNeedsCompactSave = false;
  private lastKnownDiskHash: string | null = null;

  constructor(customFilePath?: string, options?: LocalStoreOptions) {
    const envDataDir = process.env.ORCHESTRATOR_DATA_DIR?.trim();
    const defaultDir = envDataDir
      ? path.resolve(envDataDir)
      : path.join(os.homedir(), ".orchestrator");
    this.filePath = customFilePath ?? path.join(defaultDir, "state.json");
    this.attachmentsDir = options?.attachmentsDir
      ? path.resolve(options.attachmentsDir)
      : options?.attachmentStore
        ? options.attachmentStore.rootDir
        : path.join(path.dirname(path.resolve(this.filePath)), "attachments");
    this.attachmentStore = options?.attachmentStore ?? new AttachmentStore(this.attachmentsDir);
    this.attachmentPruneMinAgeMs =
      typeof options?.attachmentPruneMinAgeMs === "number" &&
      Number.isFinite(options.attachmentPruneMinAgeMs) &&
      options.attachmentPruneMinAgeMs >= 0
        ? options.attachmentPruneMinAgeMs
        : DEFAULT_ATTACHMENT_PRUNE_MIN_AGE_MS;
    this.maxAttachmentPreviewBytes =
      typeof options?.maxAttachmentPreviewBytes === "number" &&
      Number.isFinite(options.maxAttachmentPreviewBytes) &&
      options.maxAttachmentPreviewBytes > 0
        ? Math.floor(options.maxAttachmentPreviewBytes)
        : MAX_ATTACHMENT_IMAGE_BYTES;
    if (!customFilePath && !envDataDir) {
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

  private backupCorruptFile(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupPath = `${this.filePath}.corrupt-${stamp}-${randomUUID().slice(0, 6)}.bak`;
      fs.copyFileSync(this.filePath, backupPath);
      console.error(`[LocalStore] Backed up corrupt state file to ${backupPath}`);
    } catch {
      // Best-effort backup; never crash startup
    }
  }

  private load(): PersistedData {
    const defaults = this.createEmpty();
    try {
      if (!fs.existsSync(this.filePath)) {
        this.lastKnownDiskHash = null;
        return defaults;
      }
      const rawBuf = fs.readFileSync(this.filePath);
      this.lastKnownDiskHash = sha256Buffer(rawBuf);
      const rawWithBom = rawBuf.toString("utf8");
      const raw = rawWithBom.startsWith("\uFEFF") ? rawWithBom.slice(1) : rawWithBom;
      if (raw.includes('\n  "version"')) {
        this.loadedNeedsCompactSave = true;
      }
      const parsedRaw: unknown = JSON.parse(raw);
      if (!isPlainObject(parsedRaw)) {
        this.backupCorruptFile();
        return defaults;
      }
      const parsed = parsedRaw as Partial<PersistedData>;
      const defaultConfigs = createDefaultAgentConfigs();
      const mergedConfigs = {} as Record<AgentId, AgentConfig>;
      for (const agentId of AGENT_ORDER) {
        const rawCfg = isPlainObject(parsed.agentConfigs)
          ? parsed.agentConfigs[agentId]
          : undefined;
        const cfgObj = isPlainObject(rawCfg) ? (rawCfg as Partial<AgentConfig>) : {};
        mergedConfigs[agentId] = {
          ...defaultConfigs[agentId],
          ...cfgObj,
          envVars: isPlainObject(cfgObj.envVars)
            ? ({ ...cfgObj.envVars } as Record<string, string>)
            : { ...defaultConfigs[agentId].envVars },
        };
      }

      const rawPreferences = isPlainObject(parsed.preferences)
        ? (parsed.preferences as Partial<AppPreferences>)
        : {};
      const rawCostGuardVersion =
        hasOwnProp(rawPreferences as Record<string, unknown>, "costGuardVersion") &&
        typeof rawPreferences.costGuardVersion === "number" &&
        Number.isFinite(rawPreferences.costGuardVersion)
          ? Math.floor(rawPreferences.costGuardVersion)
          : undefined;
      const mergedPreferences: AppPreferences = {
        ...createDefaultPreferences(),
        ...sanitizePreferencesPatch(rawPreferences),
        ...(rawCostGuardVersion !== undefined ? { costGuardVersion: rawCostGuardVersion } : {}),
      };
      // Migrate overly aggressive v1 hard-breaker defaults (35 steps / 1.5M raw / 8 min)
      // to v2 non-disruptive safety net (100 steps / 3M billable-weighted / 20 min).
      if ((rawPreferences.costGuardVersion ?? 1) < 2) {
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
        this.loadedNeedsCompactSave = true;
      }
      // Migrate v2 lossy 100K / 8-minute session-wiping defaults to v3/v4:
      // disable arbitrary 100K/8m cutoffs and enable mature harness 85%-of-model-window auto-compaction.
      if ((rawPreferences.costGuardVersion ?? 1) < 3) {
        if (mergedPreferences.autoCompactThresholdTokens === 100_000) {
          mergedPreferences.autoCompactThresholdTokens = 0;
        }
        if (mergedPreferences.staleCacheMinutes === 8) {
          mergedPreferences.staleCacheMinutes = 0;
        }
        mergedPreferences.costGuardVersion = 3;
        this.loadedNeedsCompactSave = true;
      }
      if ((rawPreferences.costGuardVersion ?? 1) < 4) {
        if (mergedPreferences.autoCompactWindowPercent === undefined) {
          mergedPreferences.autoCompactWindowPercent = 85;
        }
        mergedPreferences.costGuardVersion = 4;
        this.loadedNeedsCompactSave = true;
      }

      const workspaces = Array.isArray(parsed.workspaces)
        ? parsed.workspaces.filter(
            (ws): ws is Workspace =>
              isPlainObject(ws) && typeof ws.id === "string" && typeof ws.path === "string",
          )
        : [];

      const threads = Array.isArray(parsed.threads)
        ? parsed.threads
            .filter(
              (th): th is Thread =>
                isPlainObject(th) &&
                typeof th.id === "string" &&
                typeof th.workspaceId === "string",
            )
            .map((th) => ({
              ...th,
              turns: Array.isArray(th.turns) ? th.turns.filter((t) => isPlainObject(t)) : [],
              providerSessionIds: isPlainObject(th.providerSessionIds)
                ? (th.providerSessionIds as Partial<Record<AgentId, string>>)
                : {},
            }))
        : [];

      const defaultSlashCommands = createDefaultSlashCommands();
      let slashCommands: SlashCommand[];
      if (Array.isArray(parsed.slashCommands) && parsed.slashCommands.length > 0) {
        const existingCommands = parsed.slashCommands.filter(
          (cmd): cmd is SlashCommand =>
            isPlainObject(cmd) &&
            typeof cmd.id === "string" &&
            typeof cmd.trigger === "string" &&
            typeof cmd.template === "string",
        );
        const existingIds = new Set(existingCommands.map((cmd) => cmd.id));
        const missingBuiltins = defaultSlashCommands.filter(
          (cmd) => cmd.builtin === true && !existingIds.has(cmd.id),
        );
        if (missingBuiltins.length > 0) {
          slashCommands = [...existingCommands, ...missingBuiltins];
          this.loadedNeedsCompactSave = true;
        } else {
          slashCommands = existingCommands.length > 0 ? existingCommands : defaultSlashCommands;
        }
      } else {
        slashCommands = defaultSlashCommands;
      }

      const pluginStates: Record<string, PluginPersistedState> = {};
      if (isPlainObject(parsed.pluginStates)) {
        for (const [pluginId, rawState] of Object.entries(parsed.pluginStates)) {
          if (!pluginId || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(pluginId) || !isPlainObject(rawState)) {
            continue;
          }
          const sanitizedSettings: PluginSettingsMap = {};
          if (isPlainObject(rawState.settings)) {
            for (const [key, val] of Object.entries(rawState.settings)) {
              if (!key || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(key)) continue;
              if (
                typeof val === "string" ||
                typeof val === "boolean" ||
                (typeof val === "number" && Number.isFinite(val))
              ) {
                sanitizedSettings[key] = val;
              }
            }
          }
          const rawSource = rawState.source;
          const source: PluginSourceKind | undefined =
            rawSource === "local" || rawSource === "marketplace" || rawSource === "remote"
              ? rawSource
              : undefined;
          pluginStates[pluginId] = {
            enabled: typeof rawState.enabled === "boolean" ? rawState.enabled : true,
            settings: sanitizedSettings,
            ...(typeof rawState.installedAt === "string" ? { installedAt: rawState.installedAt } : {}),
            ...(source ? { source } : {}),
            ...(typeof rawState.registryId === "string" ? { registryId: rawState.registryId } : {}),
          };
        }
      }

      const pluginRegistries: PluginRegistryConfig[] = Array.isArray(parsed.pluginRegistries)
        ? parsed.pluginRegistries
            .filter(
              (item): item is PluginRegistryConfig =>
                isPlainObject(item) &&
                typeof item.id === "string" &&
                typeof item.url === "string" &&
                item.id.trim().length > 0 &&
                item.url.trim().length > 0,
            )
            .map((item) => ({
              id: item.id,
              name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.url,
              url: item.url.trim(),
              enabled: typeof item.enabled === "boolean" ? item.enabled : true,
              addedAt:
                typeof item.addedAt === "string" && item.addedAt
                  ? item.addedAt
                  : new Date().toISOString(),
              ...(typeof item.lastFetchedAt === "string" ? { lastFetchedAt: item.lastFetchedAt } : {}),
              ...(typeof item.lastError === "string" ? { lastError: item.lastError } : {}),
            }))
        : [];

      return {
        version: 1,
        revision:
          typeof parsed.revision === "number" && Number.isFinite(parsed.revision)
            ? Math.max(0, Math.floor(parsed.revision))
            : 0,
        workspaces,
        threads,
        agentConfigs: mergedConfigs,
        slashCommands,
        preferences: mergedPreferences,
        pluginStates,
        pluginRegistries,
      };
    } catch {
      this.backupCorruptFile();
      return defaults;
    }
  }

  private createEmpty(): PersistedData {
    return {
      version: 1,
      revision: 0,
      workspaces: [],
      threads: [],
      agentConfigs: createDefaultAgentConfigs(),
      slashCommands: createDefaultSlashCommands(),
      preferences: createDefaultPreferences(),
      pluginStates: {},
      pluginRegistries: [],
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
          if (Array.isArray(turn.toolCalls)) {
            for (const tc of turn.toolCalls) {
              if (tc.status === "running") {
                tc.status = "error";
              }
            }
          }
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

  private acquireWriteLock(lockPath: string): number {
    const deadline = Date.now() + 500;
    const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
    while (true) {
      try {
        const lockFd = fs.openSync(lockPath, "wx", 0o600);
        try {
          fs.writeSync(
            lockFd,
            JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }),
            0,
            "utf8",
          );
          return lockFd;
        } catch (writeError) {
          try {
            fs.closeSync(lockFd);
          } catch {
            // ignore close error
          }
          try {
            fs.rmSync(lockPath, { force: true });
          } catch {
            // ignore unlink error
          }
          throw writeError;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code !== "EEXIST") {
          throw error;
        }
        // Recover stale lock left behind by a crashed process.
        // Never steal a lock whose owner pid is still alive, even if mtime is old
        // (a slow save must not be overwritten by another LocalStore instance).
        try {
          const stat = fs.statSync(lockPath);
          const tooOld = Date.now() - stat.mtimeMs > 10_000;
          let parsedLock: { pid?: number; acquiredAt?: number } | null = null;
          try {
            const rawLock = fs.readFileSync(lockPath, "utf8");
            const parsed = JSON.parse(rawLock) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              parsedLock = parsed as { pid?: number; acquiredAt?: number };
            }
          } catch (parseError) {
            const parseCode = (parseError as NodeJS.ErrnoException)?.code;
            if (parseCode === "ENOENT") {
              throw parseError;
            }
            // Invalid JSON, including an empty file left by a crash between create and write.
            parsedLock = null;
          }
          const ownerPid = parsedLock?.pid;
          const hasValidPid =
            typeof ownerPid === "number" && Number.isInteger(ownerPid) && ownerPid > 0;
          if (hasValidPid) {
            if (!isProcessAlive(ownerPid)) {
              fs.rmSync(lockPath, { force: true });
              continue;
            }
          } else if (tooOld) {
            // Corrupt, empty, or pid-less lock: recover only after it has expired.
            fs.rmSync(lockPath, { force: true });
            continue;
          }
        } catch {
          // Lock disappeared or is being written right now; retry briefly
        }
        if (Date.now() >= deadline) {
          throw new LocalStoreConflictError(this.filePath);
        }
        Atomics.wait(sleepBuf, 0, 0, 15);
      }
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const lockPath = `${this.filePath}.write.lock`;
    const lockFd = this.acquireWriteLock(lockPath);
    const tmpPath = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    let fd: number | null = null;
    try {
      // Optimistic concurrency guard: never silently clobber writes from another LocalStore instance
      const currentDiskHash = fs.existsSync(this.filePath)
        ? sha256Buffer(fs.readFileSync(this.filePath))
        : null;
      if (currentDiskHash !== this.lastKnownDiskHash) {
        throw new LocalStoreConflictError(this.filePath);
      }

      const nextRevision = (this.data.revision ?? 0) + 1;
      const payload = Buffer.from(
        JSON.stringify({ ...this.data, revision: nextRevision }),
        "utf8",
      );
      fd = fs.openSync(tmpPath, "w", 0o600);
      let written = 0;
      while (written < payload.length) {
        written += fs.writeSync(fd, payload, written, payload.length - written);
      }
      try {
        fs.fsyncSync(fd);
      } catch {
        // Ignore fsync unsupported on virtual/network filesystems
      }
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmpPath, this.filePath);
      this.data.revision = nextRevision;
      this.lastKnownDiskHash = sha256Buffer(payload);
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw error;
    } finally {
      try {
        fs.closeSync(lockFd);
      } catch {
        // ignore close error
      }
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  private rehydrateTurnAttachments(turn: Turn): void {
    if (!Array.isArray(turn.attachments) || turn.attachments.length === 0) return;
    for (const att of turn.attachments) {
      if (!isPlainObject(att)) continue;
      const dataUrl = this.previewCache.getPreviewDataUrl(
        att.path,
        this.attachmentsDir,
        this.maxAttachmentPreviewBytes,
      );
      if (dataUrl) {
        att.previewDataUrl = dataUrl;
      } else if (att.previewDataUrl !== undefined) {
        delete att.previewDataUrl;
      }
    }
  }

  getReferencedAttachmentPaths(): string[] {
    const paths = new Set<string>();
    for (const thread of this.data.threads) {
      for (const turn of thread.turns) {
        if (!Array.isArray(turn.attachments)) continue;
        for (const att of turn.attachments) {
          if (typeof att?.path === "string" && att.path.trim()) {
            paths.add(att.path);
          }
        }
      }
    }
    return Array.from(paths);
  }

  getPreviewCacheSize(): number {
    return this.previewCache.size;
  }

  evictAttachmentPreviews(filePaths: Iterable<string>): number {
    return this.previewCache.evictPaths(filePaths);
  }

  async pruneUnreferencedAttachments(options?: {
    minAgeMs?: number;
    nowMs?: number;
  }): Promise<{ deletedPaths: string[] }> {
    if (this.pruneInFlight) {
      await this.pruneInFlight.catch(() => undefined);
    }
    const referenced = this.getReferencedAttachmentPaths();
    this.previewCache.retainOnlyPaths(referenced);
    const result = await this.attachmentStore.pruneUnreferencedFiles(referenced, {
      minAgeMs: options?.minAgeMs ?? this.attachmentPruneMinAgeMs,
      nowMs: options?.nowMs,
    });
    if (result.deletedPaths.length > 0) {
      this.previewCache.evictPaths(result.deletedPaths);
    }
    return result;
  }

  private handleAttachmentReferencesChanged(): void {
    const referenced = this.getReferencedAttachmentPaths();
    this.previewCache.retainOnlyPaths(referenced);
    this.scheduleAttachmentPrune();
  }

  private scheduleAttachmentPrune(): void {
    if (this.pruneInFlight) {
      this.pruneQueued = true;
      return;
    }
    const runLoop = async (): Promise<{ deletedPaths: string[] }> => {
      let lastResult: { deletedPaths: string[] } = { deletedPaths: [] };
      try {
        do {
          this.pruneQueued = false;
          const referenced = this.getReferencedAttachmentPaths();
          lastResult = await this.attachmentStore
            .pruneUnreferencedFiles(referenced, { minAgeMs: this.attachmentPruneMinAgeMs })
            .catch(() => ({ deletedPaths: [] as string[] }));
          if (lastResult.deletedPaths.length > 0) {
            this.previewCache.evictPaths(lastResult.deletedPaths);
          }
        } while (this.pruneQueued);
      } finally {
        this.pruneInFlight = null;
      }
      return lastResult;
    };
    this.pruneInFlight = runLoop();
    void this.pruneInFlight.catch(() => undefined);
  }

  private rehydrateThreadAttachments(thread: Thread): void {
    if (!Array.isArray(thread.turns) || thread.turns.length === 0) return;
    for (const turn of thread.turns) {
      this.rehydrateTurnAttachments(turn);
    }
  }

  getData(options?: { includeAttachmentPreviews?: boolean }): PersistedData {
    const cloned = structuredClone(this.data);
    if (options?.includeAttachmentPreviews !== false) {
      for (const thread of cloned.threads) {
        this.rehydrateThreadAttachments(thread);
      }
    }
    return cloned;
  }

  getWorkspace(workspaceId: string): Workspace | undefined {
    const ws = this.data.workspaces.find((item) => item.id === workspaceId);
    return ws ? structuredClone(ws) : undefined;
  }

  getThread(threadId: string): Thread | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return undefined;
    const cloned = structuredClone(thread);
    this.rehydrateThreadAttachments(cloned);
    return cloned;
  }

  getAgentConfig(agentId: AgentId): AgentConfig {
    return structuredClone(this.data.agentConfigs[agentId]);
  }

  private saveWithRollback(rollback: () => void): void {
    try {
      this.save();
    } catch (error) {
      rollback();
      throw error;
    }
  }

  private mutateThreadAndSave<R>(threadId: string, mutator: (thread: Thread) => R): R | undefined {
    const index = this.data.threads.findIndex((item) => item.id === threadId);
    if (index < 0) return undefined;
    const original = structuredClone(this.data.threads[index]);
    let result: R;
    try {
      result = mutator(this.data.threads[index]);
      this.save();
    } catch (error) {
      this.data.threads[index] = original;
      throw error;
    }
    return result;
  }

  addWorkspace(folderPath: string): Workspace {
    const trimmed = typeof folderPath === "string" ? folderPath.trim() : "";
    if (!trimmed) {
      throw new Error("项目目录路径不能为空。");
    }
    const normalized = path.resolve(trimmed);
    const existing = this.data.workspaces.find((item) => item.path === normalized);
    const now = new Date().toISOString();
    if (existing) {
      const prevLastOpenedAt = existing.lastOpenedAt;
      existing.lastOpenedAt = now;
      this.saveWithRollback(() => {
        existing.lastOpenedAt = prevLastOpenedAt;
      });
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
    this.saveWithRollback(() => {
      this.data.workspaces.shift();
    });
    return structuredClone(workspace);
  }

  removeWorkspace(workspaceId: string): void {
    const prevWorkspaces = this.data.workspaces;
    const prevThreads = this.data.threads;
    this.data.workspaces = prevWorkspaces.filter((item) => item.id !== workspaceId);
    this.data.threads = prevThreads.filter((item) => item.workspaceId !== workspaceId);
    this.saveWithRollback(() => {
      this.data.workspaces = prevWorkspaces;
      this.data.threads = prevThreads;
    });
    this.handleAttachmentReferencesChanged();
  }

  createThread(
    workspaceId: string,
    preferredAgentId?: AgentId,
    worktree?: { path: string; branch: string; baseBranch?: string; baseHead?: string },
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
      ...(worktree
        ? {
            worktreePath: worktree.path,
            worktreeBranch: worktree.branch,
            ...(worktree.baseBranch ? { worktreeBaseBranch: worktree.baseBranch } : {}),
            ...(worktree.baseHead ? { worktreeBaseHead: worktree.baseHead } : {}),
          }
        : {}),
      providerSessionIds: {},
      turns: [],
      createdAt: now,
      updatedAt: now,
    };
    this.data.threads.unshift(thread);
    this.saveWithRollback(() => {
      this.data.threads.shift();
    });
    return structuredClone(thread);
  }

  createGroupThread(input: CreateGroupThreadInput): Thread {
    const members = Array.isArray(input.members) ? input.members : [];
    const primary = members[0];
    const agentId: AgentId =
      primary && AGENT_ORDER.includes(primary.agentId) ? primary.agentId : "deepseek-harness";
    const config = this.data.agentConfigs[agentId];
    const now = new Date().toISOString();
    const memberEfforts: Record<string, ReasoningEffort> = {};
    for (const member of members) {
      if (member.reasoningEffort) {
        memberEfforts[member.id] = member.reasoningEffort;
      }
    }
    const rawMaxRounds =
      typeof input.groupMaxRounds === "number" && Number.isFinite(input.groupMaxRounds)
        ? input.groupMaxRounds
        : 6;
    const maxRounds = rawMaxRounds <= 0 ? 0 : Math.min(50, Math.floor(rawMaxRounds));
    const title =
      (typeof input.title === "string" ? input.title.trim() : "") ||
      (members.length > 0
        ? `${members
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
      members: structuredClone(members),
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
    this.saveWithRollback(() => {
      this.data.threads.shift();
    });
    return structuredClone(thread);
  }

  clearThreadWorktree(threadId: string): void {
    this.mutateThreadAndSave(threadId, (thread) => {
      delete thread.worktreePath;
      delete thread.worktreeBranch;
      delete thread.worktreeBaseBranch;
      delete thread.worktreeBaseHead;
      // Reset CLI session bindings & usage baselines tied to the old worktree cwd while preserving chat turns
      thread.providerSessionIds = {};
      delete thread.providerSessionCwds;
      delete thread.memberSessionIds;
      delete thread.memberSessionCwds;
      delete thread.memberCursors;
      delete thread.memberLastActiveAt;
      delete thread.memberContextTokens;
      delete thread.memberSessionUsageSnapshots;
      delete thread.memberPendingCompaction;
      delete thread.memberCompactedSummaries;
      thread.pendingRelay = undefined;
      thread.updatedAt = new Date().toISOString();
    });
  }

  updateWorkspaceRules(workspaceId: string, rules: string): void {
    const ws = this.data.workspaces.find((item) => item.id === workspaceId);
    if (!ws) return;
    const prevRules = ws.rules;
    ws.rules = typeof rules === "string" ? rules : "";
    this.saveWithRollback(() => {
      ws.rules = prevRules;
    });
  }

  getSlashCommands(): readonly SlashCommand[] {
    return structuredClone(this.data.slashCommands);
  }

  saveSlashCommands(commands: SlashCommand[]): void {
    if (!Array.isArray(commands)) return;
    const prevCommands = this.data.slashCommands;
    this.data.slashCommands = sanitizeSlashCommandList(commands);
    this.saveWithRollback(() => {
      this.data.slashCommands = prevCommands;
    });
  }

  updatePreferences(patch: Partial<AppPreferences>): void {
    const sanitized = sanitizePreferencesPatch(patch);
    if (Object.keys(sanitized).length === 0) return;
    const prevPreferences = this.data.preferences;
    this.data.preferences = {
      ...prevPreferences,
      ...sanitized,
    };
    this.saveWithRollback(() => {
      this.data.preferences = prevPreferences;
    });
  }

  getPluginStateVersion(): number {
    return this.pluginStateVersion;
  }

  getPluginStates(): Record<string, PluginPersistedState> {
    return structuredClone(this.data.pluginStates ?? {});
  }

  getPluginState(pluginId: string): PluginPersistedState | undefined {
    if (!pluginId || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(pluginId) || !this.data.pluginStates) {
      return undefined;
    }
    const state = Object.prototype.hasOwnProperty.call(this.data.pluginStates, pluginId)
      ? this.data.pluginStates[pluginId]
      : undefined;
    return state ? structuredClone(state) : undefined;
  }

  upsertPluginState(
    pluginId: string,
    patch: Partial<PluginPersistedState>,
  ): PluginPersistedState {
    if (!pluginId || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(pluginId)) {
      throw new Error(`Invalid pluginId: ${pluginId}`);
    }
    const hadPluginStates = this.data.pluginStates !== undefined;
    const prevMap = this.data.pluginStates;
    const existing =
      prevMap && Object.prototype.hasOwnProperty.call(prevMap, pluginId)
        ? prevMap[pluginId]
        : undefined;
    const rawSettings = patch.settings ?? existing?.settings ?? {};
    const safeSettings: PluginSettingsMap = {};
    for (const [key, val] of Object.entries(rawSettings)) {
      if (!key || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(key)) continue;
      if (
        typeof val === "string" ||
        typeof val === "boolean" ||
        (typeof val === "number" && Number.isFinite(val))
      ) {
        safeSettings[key] = val;
      }
    }
    const next: PluginPersistedState = {
      enabled: patch.enabled ?? existing?.enabled ?? true,
      settings: safeSettings,
      ...(patch.installedAt !== undefined
        ? { installedAt: patch.installedAt }
        : existing?.installedAt !== undefined
          ? { installedAt: existing.installedAt }
          : {}),
      ...(patch.source !== undefined
        ? { source: patch.source }
        : existing?.source !== undefined
          ? { source: existing.source }
          : {}),
      ...(patch.registryId !== undefined
        ? { registryId: patch.registryId }
        : existing?.registryId !== undefined
          ? { registryId: existing.registryId }
          : {}),
    };
    const prevVersion = this.pluginStateVersion;
    if (!this.data.pluginStates) {
      this.data.pluginStates = {};
    }
    this.data.pluginStates[pluginId] = next;
    this.pluginStateVersion += 1;
    this.saveWithRollback(() => {
      if (!hadPluginStates) {
        this.data.pluginStates = undefined;
      } else if (existing !== undefined) {
        this.data.pluginStates![pluginId] = existing;
      } else {
        delete this.data.pluginStates![pluginId];
      }
      this.pluginStateVersion = prevVersion;
    });
    return structuredClone(next);
  }

  removePluginState(pluginId: string): void {
    if (
      !pluginId ||
      FORBIDDEN_PLUGIN_OBJECT_KEYS.has(pluginId) ||
      !this.data.pluginStates ||
      !Object.prototype.hasOwnProperty.call(this.data.pluginStates, pluginId)
    ) {
      return;
    }
    const prevEntry = this.data.pluginStates[pluginId];
    const prevVersion = this.pluginStateVersion;
    delete this.data.pluginStates[pluginId];
    this.pluginStateVersion += 1;
    this.saveWithRollback(() => {
      this.data.pluginStates![pluginId] = prevEntry;
      this.pluginStateVersion = prevVersion;
    });
  }

  getPluginRegistries(): PluginRegistryConfig[] {
    return structuredClone(this.data.pluginRegistries ?? []);
  }

  savePluginRegistries(registries: PluginRegistryConfig[]): void {
    if (!Array.isArray(registries)) return;
    const prevRegistries = this.data.pluginRegistries;
    this.data.pluginRegistries = structuredClone(registries);
    this.saveWithRollback(() => {
      this.data.pluginRegistries = prevRegistries;
    });
  }

  setPendingRelay(threadId: string, pendingRelay: PendingRelay | null): Thread | undefined {
    const saved = this.mutateThreadAndSave(threadId, (thread) => {
      thread.pendingRelay = pendingRelay;
      thread.updatedAt = new Date().toISOString();
      return structuredClone(thread);
    });
    if (!saved) return undefined;
    this.rehydrateThreadAttachments(saved);
    return saved;
  }

  renameThread(threadId: string, title: string): void {
    if (typeof title !== "string") return;
    const trimmed = title.trim();
    if (!trimmed) return;
    this.mutateThreadAndSave(threadId, (thread) => {
      thread.title = trimmed;
      thread.updatedAt = new Date().toISOString();
    });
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
    if (!isPlainObject(patch)) return;
    const rawPatch = patch as Record<string, unknown>;
    this.mutateThreadAndSave(threadId, (thread) => {
      if (hasOwnProp(rawPatch, "workspaceId") && typeof patch.workspaceId === "string" && patch.workspaceId !== thread.workspaceId) {
        if (thread.worktreePath || thread.worktreeBranch) {
          throw new Error(
            "当前会话已绑定独立 Git Worktree，无法直接切换工作区。请先合入或清理该 Worktree 后再切换。",
          );
        }
        if (thread.turns.some((turn) => turn.parallelWorktree?.status === "active")) {
          throw new Error(
            "当前会话存在尚未处理的并行对比 Worktree 分支，无法直接切换工作区。请先采纳或清理候选分支后再切换。",
          );
        }
        if (thread.turns.some((turn) => turn.status === "running")) {
          throw new Error("当前会话正在执行中，无法切换工作区。请先等待完成或中止后再切换。");
        }
        if (this.data.workspaces.some((ws) => ws.id === patch.workspaceId)) {
          thread.workspaceId = patch.workspaceId;
          // Reset CLI sessions bound to the old working directory so agents start cleanly in the new cwd
          thread.providerSessionIds = {};
          delete thread.providerSessionCwds;
          delete thread.memberSessionIds;
          delete thread.memberSessionCwds;
          delete thread.memberCursors;
          delete thread.memberLastActiveAt;
          delete thread.memberContextTokens;
          delete thread.memberSessionUsageSnapshots;
          delete thread.memberPendingCompaction;
          delete thread.memberCompactedSummaries;
          thread.pendingRelay = undefined;
        }
      }
      if (hasOwnProp(rawPatch, "title") && typeof patch.title === "string" && patch.title.trim()) {
        thread.title = stripControlChars(patch.title).trim().slice(0, 200);
      }
      if (hasOwnProp(rawPatch, "mode") && isValidThreadMode(patch.mode)) {
        thread.mode = patch.mode;
      }
      if (hasOwnProp(rawPatch, "groupMode") && isValidGroupChatMode(patch.groupMode)) {
        thread.groupMode = patch.groupMode;
      }
      if (hasOwnProp(rawPatch, "groupTopic")) {
        thread.groupTopic =
          typeof patch.groupTopic === "string"
            ? stripControlChars(patch.groupTopic).trim().slice(0, 400) || undefined
            : undefined;
      }
      if (
        hasOwnProp(rawPatch, "groupMaxRounds") &&
        typeof patch.groupMaxRounds === "number" &&
        Number.isFinite(patch.groupMaxRounds)
      ) {
        thread.groupMaxRounds =
          patch.groupMaxRounds <= 0 ? 0 : Math.min(50, Math.floor(patch.groupMaxRounds));
      }
      if (hasOwnProp(rawPatch, "agentId") && typeof patch.agentId === "string" && AGENT_ORDER.includes(patch.agentId)) {
        thread.agentId = patch.agentId;
        const agentCfg = this.data.agentConfigs[patch.agentId];
        if (!hasOwnProp(rawPatch, "model") || typeof patch.model !== "string") {
          thread.model = agentCfg.model;
        }
        if (!hasOwnProp(rawPatch, "reasoningEffort")) {
          thread.reasoningEffort = agentCfg.defaultEffort;
        }
        if (!hasOwnProp(rawPatch, "permissionMode") || !isValidPermissionMode(patch.permissionMode)) {
          thread.permissionMode = agentCfg.defaultMode;
        }
      }
      if (hasOwnProp(rawPatch, "permissionMode") && isValidPermissionMode(patch.permissionMode)) {
        thread.permissionMode = patch.permissionMode;
      }
      if (hasOwnProp(rawPatch, "model") && typeof patch.model === "string") {
        thread.model = stripControlChars(patch.model).slice(0, 256);
      }
      if (hasOwnProp(rawPatch, "reasoningEffort")) {
        if (patch.reasoningEffort === undefined) {
          thread.reasoningEffort = undefined;
        } else if (isValidReasoningEffort(patch.reasoningEffort)) {
          thread.reasoningEffort = patch.reasoningEffort;
        }
      }
      if (hasOwnProp(rawPatch, "members") && Array.isArray(patch.members)) {
        const sanitizedMembers = sanitizeThreadMembers(patch.members);
        thread.members = sanitizedMembers;
        // Sync primary agent/model & per-member reasoning efforts when group roster changes
        if (sanitizedMembers.length > 0 && thread.mode === "group") {
          if (!hasOwnProp(rawPatch, "agentId") && AGENT_ORDER.includes(sanitizedMembers[0].agentId)) {
            thread.agentId = sanitizedMembers[0].agentId;
          }
          if (!hasOwnProp(rawPatch, "model")) thread.model = sanitizedMembers[0].model;
        }
        const validIds = new Set(sanitizedMembers.map((m) => m.id));
        const syncedEfforts: Record<string, ReasoningEffort> = {};
        for (const [id, effort] of Object.entries(thread.memberEfforts ?? {})) {
          if (validIds.has(id) && isValidReasoningEffort(effort)) {
            syncedEfforts[id] = effort;
          }
        }
        for (const member of sanitizedMembers) {
          if (member.reasoningEffort) {
            syncedEfforts[member.id] = member.reasoningEffort;
          }
        }
        if (Object.keys(syncedEfforts).length > 0) {
          thread.memberEfforts = syncedEfforts;
        } else {
          delete thread.memberEfforts;
        }
        // Clean up ALL stale per-member session maps (including memberSessionCwds) for removed members
        if (thread.memberSessionIds) {
          for (const id of Object.keys(thread.memberSessionIds)) {
            if (!validIds.has(id)) delete thread.memberSessionIds[id];
          }
        }
        if (thread.memberSessionCwds) {
          for (const id of Object.keys(thread.memberSessionCwds)) {
            if (!validIds.has(id)) delete thread.memberSessionCwds[id];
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
        if (thread.memberSessionUsageSnapshots) {
          for (const id of Object.keys(thread.memberSessionUsageSnapshots)) {
            if (!validIds.has(id)) delete thread.memberSessionUsageSnapshots[id];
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
      if (hasOwnProp(rawPatch, "memberEfforts") && isPlainObject(patch.memberEfforts)) {
        const mergedEfforts: Record<string, ReasoningEffort> = {
          ...(thread.memberEfforts ?? {}),
        };
        for (const [key, val] of Object.entries(patch.memberEfforts)) {
          const cleanKey = stripControlChars(key).trim().slice(0, 128);
          if (!cleanKey || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(cleanKey)) continue;
          if (!isValidReasoningEffort(val)) continue;
          mergedEfforts[cleanKey] = val;
        }
        if (Object.keys(mergedEfforts).length > 0) {
          thread.memberEfforts = mergedEfforts;
        }
      }
      if (hasOwnProp(rawPatch, "autoRelayEnabled") && typeof patch.autoRelayEnabled === "boolean") {
        thread.autoRelayEnabled = patch.autoRelayEnabled;
        if (!hasOwnProp(rawPatch, "relayMode") || !isValidRelayMode(patch.relayMode)) {
          thread.relayMode = patch.autoRelayEnabled ? "auto" : "manual";
        }
      }
      if (hasOwnProp(rawPatch, "relayMode") && isValidRelayMode(patch.relayMode)) {
        thread.relayMode = patch.relayMode;
        thread.autoRelayEnabled = patch.relayMode !== "manual";
      }
      if (
        hasOwnProp(rawPatch, "maxAutoRelays") &&
        typeof patch.maxAutoRelays === "number" &&
        Number.isFinite(patch.maxAutoRelays)
      ) {
        thread.maxAutoRelays = Math.max(1, Math.min(12, Math.floor(patch.maxAutoRelays)));
      }
      thread.updatedAt = new Date().toISOString();
    });
  }

  setMemberEffort(threadId: string, participantKey: string, effort: ReasoningEffort): void {
    if (typeof participantKey !== "string") return;
    const cleanKey = stripControlChars(participantKey).trim().slice(0, 128);
    if (!cleanKey || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(cleanKey) || !isValidReasoningEffort(effort)) {
      return;
    }
    this.mutateThreadAndSave(threadId, (thread) => {
      thread.memberEfforts = {
        ...(thread.memberEfforts ?? {}),
        [cleanKey]: effort,
      };
      thread.updatedAt = new Date().toISOString();
    });
  }

  deleteThread(threadId: string): void {
    const prevThreads = this.data.threads;
    this.data.threads = prevThreads.filter((item) => item.id !== threadId);
    this.saveWithRollback(() => {
      this.data.threads = prevThreads;
    });
    this.handleAttachmentReferencesChanged();
  }

  clearThreadSession(threadId: string, agentId: AgentId, memberId?: string): void {
    this.mutateThreadAndSave(threadId, (thread) => {
      const deleteMemberKey = (key: string) => {
        if (thread.memberSessionIds) delete thread.memberSessionIds[key];
        if (thread.memberSessionCwds) delete thread.memberSessionCwds[key];
        if (thread.memberCursors) delete thread.memberCursors[key];
        if (thread.memberLastActiveAt) delete thread.memberLastActiveAt[key];
        if (thread.memberContextTokens) delete thread.memberContextTokens[key];
        if (thread.memberSessionUsageSnapshots) delete thread.memberSessionUsageSnapshots[key];
        if (thread.memberPendingCompaction) delete thread.memberPendingCompaction[key];
        if (thread.memberCompactedSummaries) delete thread.memberCompactedSummaries[key];
      };
      if (memberId) {
        deleteMemberKey(memberId);
        const isPrimaryMember =
          thread.agentId === agentId &&
          (!thread.model ||
            memberId === `${agentId}::${thread.model}` ||
            memberId === agentId ||
            thread.members?.[0]?.id === memberId);
        if (isPrimaryMember) {
          delete thread.providerSessionIds[agentId];
          if (thread.providerSessionCwds) delete thread.providerSessionCwds[agentId];
        }
      } else {
        delete thread.providerSessionIds[agentId];
        if (thread.providerSessionCwds) delete thread.providerSessionCwds[agentId];
        const prefix = `${agentId}::`;
        const keysToClear = new Set<string>([agentId, `${agentId}::${thread.model || ""}`]);
        for (const map of [
          thread.memberSessionIds,
          thread.memberSessionCwds,
          thread.memberCursors,
          thread.memberLastActiveAt,
          thread.memberContextTokens,
          thread.memberSessionUsageSnapshots,
          thread.memberPendingCompaction,
          thread.memberCompactedSummaries,
        ]) {
          if (!map) continue;
          for (const k of Object.keys(map)) {
            if (k === agentId || k.startsWith(prefix)) {
              keysToClear.add(k);
            }
          }
        }
        for (const k of keysToClear) {
          deleteMemberKey(k);
        }
      }
      thread.updatedAt = new Date().toISOString();
    });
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
    this.mutateThreadAndSave(threadId, (thread) => {
      const key = memberId ?? `${agentId}::${thread.model || ""}`;
      if (thread.memberSessionIds) delete thread.memberSessionIds[key];
      if (thread.memberSessionCwds) delete thread.memberSessionCwds[key];
      const isPrimaryMember =
        thread.agentId === agentId &&
        (!memberId ||
          !thread.model ||
          memberId === `${agentId}::${thread.model}` ||
          memberId === agentId ||
          thread.members?.[0]?.id === memberId);
      if (isPrimaryMember) {
        delete thread.providerSessionIds[agentId];
        if (thread.providerSessionCwds) delete thread.providerSessionCwds[agentId];
      }
      if (thread.memberLastActiveAt) delete thread.memberLastActiveAt[key];
      if (thread.memberContextTokens) delete thread.memberContextTokens[key];
      if (thread.memberSessionUsageSnapshots) delete thread.memberSessionUsageSnapshots[key];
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
    });
  }

  recordMemberActivity(
    threadId: string,
    participantKey: string,
    contextTokens?: number | null,
  ): void {
    this.mutateThreadAndSave(threadId, (thread) => {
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
      } else if (contextTokens === null && thread.memberContextTokens) {
        delete thread.memberContextTokens[participantKey];
      }
      if (thread.memberPendingCompaction?.[participantKey]) {
        delete thread.memberPendingCompaction[participantKey];
      }
      if (thread.memberCompactedSummaries?.[participantKey]) {
        delete thread.memberCompactedSummaries[participantKey];
      }
      thread.updatedAt = now;
    });
  }

  setMemberSessionUsageSnapshot(
    threadId: string,
    participantKey: string,
    snapshot: SessionUsageSnapshot,
  ): void {
    if (!snapshot.sessionId.trim()) return;
    this.mutateThreadAndSave(threadId, (thread) => {
      const now = new Date().toISOString();
      thread.memberSessionUsageSnapshots = {
        ...(thread.memberSessionUsageSnapshots ?? {}),
        [participantKey]: {
          ...snapshot,
          sessionId: snapshot.sessionId.trim(),
          ...(snapshot.cwd?.trim() ? { cwd: path.resolve(snapshot.cwd.trim()) } : {}),
          updatedAt: snapshot.updatedAt ?? now,
        },
      };
      thread.updatedAt = now;
    });
  }

  private resetThreadBindings(thread: Thread): void {
    thread.providerSessionIds = {};
    thread.providerSessionCwds = {};
    thread.memberSessionIds = {};
    thread.memberSessionCwds = {};
    thread.memberCursors = {};
    thread.memberLastActiveAt = {};
    thread.memberContextTokens = {};
    thread.memberSessionUsageSnapshots = {};
    thread.memberPendingCompaction = {};
    thread.memberCompactedSummaries = {};
    thread.pendingRelay = undefined;
  }

  /** Saves the replacement user turn and removal of its old suffix in one state write. */
  commitUserMessage(
    threadId: string,
    turn: Turn,
    options: {
      expectedUpdatedAt: string;
      replaceFromUserTurnId?: string;
      settings: UserMessageSettings;
    },
  ): Thread | null {
    const index = this.data.threads.findIndex((item) => item.id === threadId);
    const original = this.data.threads[index];
    if (!original || original.updatedAt !== options.expectedUpdatedAt || turn.role !== "user") {
      return null;
    }
    const from = options.replaceFromUserTurnId
      ? original.turns.findIndex((item) => item.id === options.replaceFromUserTurnId && item.role === "user")
      : original.turns.length;
    if (from < 0) return null;

    const userTurn = structuredClone(turn);
    sanitizeTurnForStorage(userTurn);
    const next: Thread = {
      ...original,
      ...options.settings,
      pendingRelay: undefined,
      turns: [...original.turns.slice(0, from), userTurn],
      updatedAt: new Date().toISOString(),
    };
    if (options.replaceFromUserTurnId) this.resetThreadBindings(next);
    if (next.title === "新会话") {
      const compact = turn.content.replace(/\s+/g, " ").trim();
      if (compact) next.title = compact.length > 36 ? `${compact.slice(0, 36)}…` : compact;
    }
    this.data.threads[index] = next;
    try {
      this.save();
    } catch (error) {
      this.data.threads[index] = original;
      throw error;
    }
    if (from < original.turns.length) {
      this.handleAttachmentReferencesChanged();
    }
    const cloned = structuredClone(next);
    this.rehydrateThreadAttachments(cloned);
    return cloned;
  }

  appendTurn(threadId: string, turn: Turn): Turn {
    const saved = this.mutateThreadAndSave(threadId, (thread) => {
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
      return structuredClone(cloned);
    });
    if (!saved) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    this.rehydrateTurnAttachments(saved);
    return saved;
  }

  getTurn(threadId: string, turnId: string): Turn | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return undefined;
    const turn = thread.turns.find((item) => item.id === turnId);
    if (!turn) return undefined;
    const result = structuredClone(turn);
    this.rehydrateTurnAttachments(result);
    return result;
  }

  /**
   * High-frequency in-memory turn mutation for live streaming deltas.
   * Avoids per-token `structuredClone` and disk writes; callers should take an isolated
   * snapshot via `getTurn(threadId, turnId)` only when flushing a throttled broadcast.
   */
  mutateTurnLive(
    threadId: string,
    turnId: string,
    updater: (turn: Turn) => void,
  ): boolean {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return false;
    const turn = thread.turns.find((item) => item.id === turnId);
    if (!turn) return false;
    updater(turn);
    if (Array.isArray(turn.attachments) && turn.attachments.length > 0) {
      for (const att of turn.attachments) {
        if (isPlainObject(att) && att.previewDataUrl !== undefined) {
          delete att.previewDataUrl;
        }
      }
    }
    thread.updatedAt = new Date().toISOString();
    return true;
  }

  updateTurn(threadId: string, turnId: string, updater: (turn: Turn) => void, persist = true): Turn | undefined {
    const thread = this.data.threads.find((item) => item.id === threadId);
    if (!thread) return undefined;
    const turnIdx = thread.turns.findIndex((item) => item.id === turnId);
    if (turnIdx < 0) return undefined;
    const turn = thread.turns[turnIdx];
    const prevTurnSnapshot = persist ? structuredClone(turn) : undefined;
    const prevUpdatedAt = thread.updatedAt;
    try {
      updater(turn);
      if (persist) {
        sanitizeTurnForStorage(turn);
      } else if (Array.isArray(turn.attachments) && turn.attachments.length > 0) {
        for (const att of turn.attachments) {
          if (isPlainObject(att) && att.previewDataUrl !== undefined) {
            delete att.previewDataUrl;
          }
        }
      }
      thread.updatedAt = new Date().toISOString();
      if (persist) {
        this.save();
      }
    } catch (error) {
      if (persist && prevTurnSnapshot) {
        thread.turns[turnIdx] = prevTurnSnapshot;
        thread.updatedAt = prevUpdatedAt;
      }
      throw error;
    }
    const result = structuredClone(thread.turns[turnIdx]);
    this.rehydrateTurnAttachments(result);
    return result;
  }

  /**
   * Truncates turns starting at `fromIndex` (inclusive) and resets native CLI session IDs/cursors
   * so resumed CLI harnesses never retain discarded turns.
   */
  truncateThreadFromIndex(
    threadId: string,
    fromIndex: number,
  ): { removedTurns: Turn[]; thread: Thread } | null {
    const existing = this.data.threads.find((item) => item.id === threadId);
    if (!existing || fromIndex < 0 || fromIndex >= existing.turns.length) return null;

    const outcome = this.mutateThreadAndSave(threadId, (thread) => {
      const removedTurns = structuredClone(thread.turns.slice(fromIndex));
      thread.turns = thread.turns.slice(0, fromIndex);
      // Reset all CLI sessions & cursors so remaining history reseeds the next run.
      this.resetThreadBindings(thread);
      thread.updatedAt = new Date().toISOString();
      return {
        removedTurns,
        thread: structuredClone(thread),
      };
    });
    if (!outcome) return null;

    for (const removed of outcome.removedTurns) {
      this.rehydrateTurnAttachments(removed);
    }
    this.handleAttachmentReferencesChanged();
    this.rehydrateThreadAttachments(outcome.thread);
    return outcome;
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
      if (turn.status === "running") {
        turn.status = "aborted";
        turn.finishedAt = turn.finishedAt ?? now;
        if (Array.isArray(turn.toolCalls)) {
          for (const tc of turn.toolCalls) {
            if (tc.status === "running") tc.status = "error";
          }
        }
      }
      return {
        ...turn,
        id: `turn_${randomUUID().slice(0, 10)}`,
        providerSessionId: undefined,
        parallelWorktree: undefined,
        // Forks copy conversations, not the source worktree's restore rights.
        checkpoint: undefined,
      };
    });

    const forked: Thread = {
      ...structuredClone(source),
      id: `thr_${randomUUID().slice(0, 8)}`,
      title: `${baseTitle} · 分叉`,
      turns: clonedTurns,
      providerSessionIds: {},
      providerSessionCwds: {},
      memberSessionIds: {},
      memberSessionCwds: {},
      memberCursors: {},
      memberLastActiveAt: {},
      memberContextTokens: {},
      memberSessionUsageSnapshots: {},
      memberPendingCompaction: {},
      memberCompactedSummaries: {},
      pendingRelay: undefined,
      worktreePath: undefined,
      worktreeBranch: undefined,
      worktreeBaseBranch: undefined,
      worktreeBaseHead: undefined,
      createdAt: now,
      updatedAt: now,
    };

    this.data.threads.unshift(forked);
    this.saveWithRollback(() => {
      this.data.threads.shift();
    });
    const result = structuredClone(forked);
    this.rehydrateThreadAttachments(result);
    return result;
  }

  setProviderSessionId(
    threadId: string,
    agentId: AgentId,
    sessionId: string,
    memberId?: string,
    cwd?: string,
  ): void {
    const existing = this.data.threads.find((item) => item.id === threadId);
    const trimmed = sessionId.trim();
    if (!existing || !trimmed) return;
    const normalizedCwd = cwd?.trim() ? path.resolve(cwd.trim()) : undefined;
    if (memberId) {
      const sameSession = existing.memberSessionIds?.[memberId] === trimmed;
      const sameCwd =
        normalizedCwd === undefined || existing.memberSessionCwds?.[memberId] === normalizedCwd;
      if (sameSession && sameCwd) return;
    } else {
      const sameSession = existing.providerSessionIds[agentId] === trimmed;
      const sameCwd =
        normalizedCwd === undefined || existing.providerSessionCwds?.[agentId] === normalizedCwd;
      if (sameSession && sameCwd) return;
    }
    this.mutateThreadAndSave(threadId, (thread) => {
      if (memberId) {
        thread.memberSessionIds = {
          ...(thread.memberSessionIds ?? {}),
          [memberId]: trimmed,
        };
        if (normalizedCwd) {
          thread.memberSessionCwds = {
            ...(thread.memberSessionCwds ?? {}),
            [memberId]: normalizedCwd,
          };
        }
      } else {
        thread.providerSessionIds[agentId] = trimmed;
        if (normalizedCwd) {
          thread.providerSessionCwds = {
            ...(thread.providerSessionCwds ?? {}),
            [agentId]: normalizedCwd,
          };
        }
      }
      thread.updatedAt = new Date().toISOString();
    });
  }

  setMemberCursor(threadId: string, memberId: string, turnCount: number): void {
    this.mutateThreadAndSave(threadId, (thread) => {
      thread.memberCursors = {
        ...(thread.memberCursors ?? {}),
        [memberId]: turnCount,
      };
      thread.updatedAt = new Date().toISOString();
    });
  }

  updateAgentConfig(agentId: AgentId, patch: Partial<AgentConfig>): AgentConfig {
    if (!AGENT_ORDER.includes(agentId)) {
      throw new Error(`Unknown agentId: ${String(agentId)}`);
    }
    const current = this.data.agentConfigs[agentId];
    const safePatch = isPlainObject(patch) ? (patch as Record<string, unknown>) : {};

    const enabled =
      hasOwnProp(safePatch, "enabled") && typeof safePatch.enabled === "boolean"
        ? safePatch.enabled
        : current.enabled;
    const binaryPath =
      hasOwnProp(safePatch, "binaryPath") && typeof safePatch.binaryPath === "string"
        ? safePatch.binaryPath.replace(/\0/g, "").slice(0, 1_024)
        : current.binaryPath;
    const defaultMode: PermissionMode =
      hasOwnProp(safePatch, "defaultMode") && isValidPermissionMode(safePatch.defaultMode)
        ? safePatch.defaultMode
        : current.defaultMode;
    const model =
      hasOwnProp(safePatch, "model") && typeof safePatch.model === "string"
        ? stripControlChars(safePatch.model).slice(0, 256)
        : current.model;
    const extraArgs =
      hasOwnProp(safePatch, "extraArgs") && typeof safePatch.extraArgs === "string"
        ? safePatch.extraArgs.replace(/\0/g, "").slice(0, 4_096)
        : current.extraArgs;
    let defaultEffort = current.defaultEffort;
    if (hasOwnProp(safePatch, "defaultEffort")) {
      if (safePatch.defaultEffort === undefined) {
        defaultEffort = undefined;
      } else if (isValidReasoningEffort(safePatch.defaultEffort)) {
        defaultEffort = safePatch.defaultEffort;
      }
    }
    const envVars =
      hasOwnProp(safePatch, "envVars") && isPlainObject(safePatch.envVars)
        ? sanitizeAgentEnvVars(safePatch.envVars)
        : { ...current.envVars };

    const next: AgentConfig = {
      enabled,
      binaryPath,
      defaultMode,
      model,
      ...(defaultEffort !== undefined ? { defaultEffort } : {}),
      extraArgs,
      envVars,
    };
    this.data.agentConfigs[agentId] = next;
    this.saveWithRollback(() => {
      this.data.agentConfigs[agentId] = current;
    });
    return structuredClone(next);
  }
}
