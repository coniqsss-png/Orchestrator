import {
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  MAX_PLUGIN_SKILL_KEYWORD_CHARS,
  MAX_PLUGIN_SKILL_KEYWORDS,
  MAX_PLUGIN_SKILL_SLASH_TRIGGERS,
  MAX_REMOTE_REGISTRY_BYTES,
  PLUGIN_ID_REGEX,
  PLUGIN_SDK_VERSION,
  PLUGIN_SLUG_REGEX,
  parseRemoteRegistryPayload,
  validatePluginManifest,
  type ActivatedSkillMatchKind,
  type ActivatedSkillRecord,
  type AppStateSnapshot,
  type CompactThreadSessionResult,
  type CreateLocalPluginInput,
  type InstalledPluginRecord,
  type PluginCategory,
  type PluginExtensionPoint,
  type PluginExternalAdapterProtocol,
  type PluginLibrarySnapshot,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginMarketplaceFile,
  type PluginScope,
  type PluginSettingField,
  type PluginSettingsMap,
  type PluginSkillActivation,
  type PluginSkillContribution,
  type PluginSlashCommandContribution,
  type PluginSlashCommandItem,
  type ProbeExternalAdapterResult,
  type SlashCommand,
} from "../../shared/types";

export interface ComposerSlashCommandItem extends SlashCommand {
  pluginId?: string;
  pluginName?: string;
  pluginScope?: PluginScope;
  /** Still available by name, exact trigger, and the plugin library's quick try. */
  searchOnly?: boolean;
}

export type InstalledScopeFilter = "all" | PluginScope;
export type MarketplaceExtensionFilter = "all" | PluginExtensionPoint;
export type MarketplaceCategoryFilter = "all" | PluginCategory;
export type MarketplaceInstallStatusFilter = "all" | "not-installed" | "installed";
export const MARKETPLACE_PAGE_SIZE = 24;
export type PluginSettingsDraftValue = string | boolean;
export type PluginSettingsDraft = Record<string, PluginSettingsDraftValue>;

export interface MarketplaceCategoryBucket {
  category: PluginCategory;
  label: string;
  count: number;
}

export interface MarketplaceSkillPreviewItem {
  id: string;
  name: string;
  description?: string;
  snippet?: string;
  sourceLabel?: string;
}

export interface MarketplaceEntryPreview {
  slashCommands: Array<{ trigger: string; label: string; description: string }>;
  skills: MarketplaceSkillPreviewItem[];
  mcpServers: Array<{ id: string; name: string; transport: string; envKeysCount: number }>;
  agentAdapters: Array<{ id: string; name: string; protocol: string }>;
  settingsCount: number;
  requiredSettingsCount: number;
}

export interface PluginStarterBundleDefinition {
  id: string;
  name: string;
  description: string;
  pluginIds: readonly string[];
}

export interface ResolvedStarterBundle {
  id: string;
  name: string;
  description: string;
  availableEntries: PluginMarketplaceEntry[];
  installedIds: string[];
  missingEntries: PluginMarketplaceEntry[];
  totalAvailable: number;
  missingCount: number;
  allInstalled: boolean;
}

export interface InstalledPluginCapabilities {
  slashCommands: Array<{ trigger: string; label: string; description: string }>;
  skills: Array<{
    id: string;
    name: string;
    description?: string;
    activation: "always" | "on-demand";
    sourceLabel?: string;
    agents?: string[];
    keywords?: string[];
  }>;
  mcpServers: Array<{
    id: string;
    name: string;
    description?: string;
    transport: string;
    configured: boolean;
    envKeys: string[];
    missingKeys: string[];
  }>;
  agentAdapters: Array<{
    id: string;
    name: string;
    description?: string;
    protocol: string;
    readOnlyEnforcement: "sandbox" | "cli-plan" | "none";
    modelCount: number;
    modelNames: string[];
  }>;
  totalCount: number;
}

export interface PluginRuleBudgetView {
  activeAlwaysChars: number;
  maxTotalChars: number;
  activeOnDemandCount: number;
  usagePercent: number;
  truncatedCount: number;
  truncatedPluginIds: string[];
  truncatedNames: string[];
  tone: "normal" | "warn" | "truncated";
}

export interface CustomSkillWizardDraft {
  name: string;
  id: string;
  description: string;
  category: PluginCategory;
  activation: PluginSkillActivation;
  keywordsText: string;
  slashTrigger: string;
  slashLabel: string;
  slashTemplate: string;
  ruleMarkdown: string;
}

export type CustomSkillBuildResult =
  | {
      ok: true;
      input: CreateLocalPluginInput;
      fieldErrors: Record<string, string>;
      manifestErrors: string[];
    }
  | {
      ok: false;
      fieldErrors: Record<string, string>;
      manifestErrors: string[];
    };

export interface SidebarPluginBadge {
  enabledCount: number;
  installedCount: number;
  hasAttention: boolean;
  attentionCount: number;
}

export const PLUGIN_SCOPE_LABELS: Record<PluginScope, string> = {
  global: "全局",
  workspace: "当前工作区",
};

export const PLUGIN_CATEGORY_ORDER: readonly PluginCategory[] = [
  "workflow",
  "review",
  "architecture",
  "release",
  "mcp",
  "adapter",
  "utility",
] as const;

export const PLUGIN_CATEGORY_LABELS: Record<PluginCategory, string> = {
  workflow: "工作流",
  review: "代码审查",
  architecture: "架构设计",
  release: "发布交付",
  mcp: "MCP 工具",
  adapter: "外部适配器",
  utility: "效率工具",
};

export const PLUGIN_STARTER_BUNDLES: readonly PluginStarterBundleDefinition[] = [
  {
    id: "code-changes",
    name: "需求与代码改造",
    description: "澄清需求，追踪现有调用链，分步重构并拆分 Git 提交",
    pluginIds: [
      "interactive-clarifier",
      "legacy-code-archaeologist",
      "safe-refactoring-coach",
      "git-workflow-master",
    ],
  },
  {
    id: "debug-testing",
    name: "排错与回归测试",
    description: "复现缺陷，检查并发竞态和状态转换，补齐边界用例",
    pluginIds: [
      "bug-detective",
      "test-craftsman",
      "concurrency-reliability-auditor",
      "state-machine-modeler",
    ],
  },
  {
    id: "desktop-frontend",
    name: "桌面与前端",
    description: "检查 Electron 进程隔离、React 渲染性能、Markdown 编辑与 TypeScript 类型",
    pluginIds: [
      "electron-desktop-guardian",
      "react-perf-specialist",
      "markdown-richtext-editor",
      "typescript-strict-guru",
    ],
  },
  {
    id: "plugin-development",
    name: "接口与插件开发",
    description: "设计 API 与 IPC 契约，编写插件和 Agent 工具，检查敏感数据脱敏",
    pluginIds: [
      "api-contract-architect",
      "skill-plugin-author",
      "ai-agent-tool-designer",
      "privacy-pii-compliance",
    ],
  },
] as const;

const FEATURED_PLUGIN_IDS = new Set(PLUGIN_STARTER_BUNDLES.flatMap((bundle) => bundle.pluginIds));

export const PLUGIN_ADAPTER_READONLY_LABELS: Record<"sandbox" | "cli-plan" | "none", string> = {
  sandbox: "沙箱只读",
  "cli-plan": "规划模式",
  none: "无只读模式",
};

export const PLUGIN_EXTENSION_LABELS: Record<PluginExtensionPoint, string> = {
  slashCommands: "快捷指令",
  skills: "规则技能",
  mcpServers: "MCP 服务",
  agentAdapters: "外部适配器",
};

export const PLUGIN_ADAPTER_PROTOCOL_LABELS: Record<PluginExternalAdapterProtocol, string> = {
  "cli-ndjson": "CLI NDJSON 流",
  "http-bridge": "HTTP 桥接",
  "mcp-agent": "MCP Agent 协议",
};

function hasOwn(obj: object | null | undefined, key: string): boolean {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
}

function normalizeTrigger(trigger: string): string {
  return trigger.trim().replace(/^\/+/, "").toLowerCase();
}

/**
 * Formats a plugin slash command trigger into a clean Composer insertion token (`/<trigger>`).
 * Returns `""` when the trigger is empty or invalid.
 */
export function formatQuickTrySlashTrigger(rawTrigger: string): string {
  const cleaned = rawTrigger
    .replace(/[\r\n\0\t]/g, "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/\s+/g, "");
  return cleaned ? `/${cleaned}` : "";
}

/**
 * Resolves an exact slash command from the Composer command pool by trigger
 * (ignoring case and optional leading `/`).
 */
export function findSlashCommandByTrigger(
  commands: readonly ComposerSlashCommandItem[],
  rawTrigger: string,
): ComposerSlashCommandItem | null {
  const target = normalizeTrigger(rawTrigger);
  if (!target) return null;
  for (let i = 0; i < commands.length; i += 1) {
    if (normalizeTrigger(commands[i].trigger) === target) {
      return commands[i];
    }
  }
  return null;
}

/**
 * Formats snapshot `ruleBudget` telemetry into a UI-ready view model for Tab 1's
 * compact context budget meter.
 */
export function formatPluginRuleBudget(
  snapshot: PluginLibrarySnapshot | null,
): PluginRuleBudgetView | null {
  const budget = snapshot?.ruleBudget;
  if (!budget) return null;

  const nameById = new Map<string, string>();
  for (const plugin of snapshot.installed) {
    if (!nameById.has(plugin.id) || !plugin.shadowedByWorkspace) {
      nameById.set(plugin.id, plugin.manifest.name);
    }
  }

  const maxTotalChars = Math.max(1, budget.maxTotalChars);
  const activeAlwaysChars = Math.max(0, budget.activeAlwaysChars);
  const activeOnDemandCount = Math.max(0, budget.activeOnDemandCount);
  const usagePercent = Math.min(100, Math.round((activeAlwaysChars / maxTotalChars) * 100));
  const truncatedPluginIds = [...budget.truncatedPluginIds];
  const truncatedNames = truncatedPluginIds.map((id) => nameById.get(id) ?? id);
  const truncatedCount = truncatedPluginIds.length;

  let tone: PluginRuleBudgetView["tone"] = "normal";
  if (truncatedCount > 0 || activeAlwaysChars > maxTotalChars) {
    tone = "truncated";
  } else if (usagePercent >= 80) {
    tone = "warn";
  }

  return {
    activeAlwaysChars,
    maxTotalChars,
    activeOnDemandCount,
    usagePercent,
    truncatedCount,
    truncatedPluginIds,
    truncatedNames,
    tone,
  };
}

export function createInitialCustomSkillDraft(): CustomSkillWizardDraft {
  return {
    name: "",
    id: "",
    description: "",
    category: "workflow",
    activation: "on-demand",
    keywordsText: "",
    slashTrigger: "",
    slashLabel: "",
    slashTemplate: "",
    ruleMarkdown: "",
  };
}

/**
 * Converts a display name into a valid lowercase slug candidate for `orchestrator.plugin.json`.
 */
export function slugifyCustomSkillId(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 64)
    .replace(/[^a-z0-9]+$/g, "");
}

function deriveSafeSkillIdSlug(pluginId: string): string {
  const base = pluginId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 58)
    .replace(/[^a-z0-9]+$/g, "");
  const candidate = base ? `${base}-rules` : "custom-rules";
  return !FORBIDDEN_PLUGIN_OBJECT_KEYS.has(candidate) && PLUGIN_SLUG_REGEX.test(candidate)
    ? candidate
    : "custom-rules";
}

/**
 * Parses comma / Chinese-comma / whitespace separated skill keywords cleanly,
 * deduplicating case-insensitively and enforcing SDK bounds.
 */
export function parseSkillKeywordsInput(raw: string): string[] {
  const parts = raw
    .split(/[\s,，、;；]+/)
    .map((part) => part.replace(/\0/g, "").trim())
    .filter((part) => part.length > 0);

  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (result.length >= MAX_PLUGIN_SKILL_KEYWORDS) break;
    const bounded = part.slice(0, MAX_PLUGIN_SKILL_KEYWORD_CHARS);
    const key = bounded.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(bounded);
  }
  return result;
}

/**
 * Validates and builds a `CreateLocalPluginInput` payload for the 1-click "新建自定义 Skill"
 * wizard, running live `validatePluginManifest` verification before IPC submission.
 */
export function buildCustomSkillPluginPayload(
  draft: CustomSkillWizardDraft,
  scope: PluginScope,
  workspacePath?: string,
): CustomSkillBuildResult {
  const fieldErrors: Record<string, string> = {};
  const name = draft.name.trim();
  const id = draft.id.trim().toLowerCase();
  const description = draft.description.trim();
  const ruleMarkdown = draft.ruleMarkdown.trim();
  const rawTrigger = draft.slashTrigger.trim().replace(/^\/+/, "").toLowerCase();
  const slashLabel = draft.slashLabel.trim();
  const slashTemplate = draft.slashTemplate.trim();
  const hasSlashInput = Boolean(rawTrigger || slashLabel || slashTemplate);
  const keywords =
    draft.activation === "on-demand" ? parseSkillKeywordsInput(draft.keywordsText) : [];

  if (!name) {
    fieldErrors.name = "请填写技能名称";
  }
  if (!id) {
    fieldErrors.id = "请填写英文插件 ID（例如 my-team-skill）";
  } else if (
    FORBIDDEN_PLUGIN_OBJECT_KEYS.has(id) ||
    id.includes("..") ||
    id.endsWith(".") ||
    !PLUGIN_ID_REGEX.test(id)
  ) {
    fieldErrors.id =
      "ID 需为 2–64 位小写字母、数字、单点、下划线或连字符，以字母/数字开头且不能包含 ..";
  }
  if (!ruleMarkdown) {
    fieldErrors.ruleMarkdown = "请填写至少一条可执行的 Markdown 规则内容";
  }
  if (draft.activation === "on-demand" && keywords.length === 0 && !rawTrigger) {
    fieldErrors.keywordsText = "按需激活请至少填写 1 个关键词，或配置下方斜杠触发词";
  }
  if (hasSlashInput) {
    if (!rawTrigger) {
      fieldErrors.slashTrigger = "填写快捷指令时请指定英文触发词";
    } else if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(rawTrigger) || !PLUGIN_SLUG_REGEX.test(rawTrigger)) {
      fieldErrors.slashTrigger = "触发词仅支持小写字母、数字、下划线或连字符";
    }
    if (!slashTemplate) {
      fieldErrors.slashTemplate = "请填写选中该指令后展开的提示词模板";
    }
  }
  if (scope === "workspace" && !workspacePath?.trim()) {
    fieldErrors.scope = "当前未打开工作区，请改为创建到全局目录";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors, manifestErrors: [] };
  }

  const ruleFilePath = `rules/${id}.md`;
  const effectiveDescription = description || `${name} 自定义工程技能与规则`;
  const derivedTags: string[] = [];
  const seenTags = new Set<string>();
  for (const kw of keywords) {
    if (derivedTags.length >= 6) break;
    const tag = kw.slice(0, 32).trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seenTags.has(key)) continue;
    seenTags.add(key);
    derivedTags.push(tag);
  }

  const manifest: PluginManifest = {
    sdkVersion: PLUGIN_SDK_VERSION,
    id,
    name,
    version: "1.0.0",
    description: effectiveDescription,
    author: "Local Custom",
    category: draft.category,
    ...(derivedTags.length > 0 ? { tags: derivedTags } : {}),
    contributes: {
      ...(hasSlashInput && rawTrigger
        ? {
            slashCommands: [
              {
                trigger: rawTrigger,
                label: slashLabel || name,
                description: effectiveDescription,
                template: slashTemplate,
              },
            ],
          }
        : {}),
      skills: [
        {
          id: deriveSafeSkillIdSlug(id),
          name,
          description: effectiveDescription,
          file: ruleFilePath,
          activation: draft.activation,
          ...(keywords.length > 0 ? { keywords } : {}),
          ...(rawTrigger ? { slashTriggers: [rawTrigger] } : {}),
        },
      ],
    },
  };

  const validated = validatePluginManifest(manifest);
  if (!validated.ok) {
    return {
      ok: false,
      fieldErrors,
      manifestErrors: validated.errors,
    };
  }

  return {
    ok: true,
    input: {
      manifest: validated.manifest,
      files: [{ relativePath: ruleFilePath, content: `${ruleMarkdown}\n` }],
      scope,
      ...(scope === "workspace" && workspacePath?.trim()
        ? { workspacePath: workspacePath.trim() }
        : {}),
    },
    fieldErrors: {},
    manifestErrors: [],
  };
}

/**
 * Extracts structured capability details for an installed plugin card's expandable inspector:
 * slash commands, skills/rules (with activation & target agents), MCP server envKey readiness,
 * and reserved external agent adapters (protocol, models, readOnlyEnforcement).
 */
export function extractInstalledPluginCapabilities(
  plugin: InstalledPluginRecord,
): InstalledPluginCapabilities {
  const { contributes } = plugin.manifest;

  const slashCommands = (contributes.slashCommands ?? []).map((cmd) => ({
    trigger: cmd.trigger.trim().replace(/^\/+/, ""),
    label: cmd.label,
    description: cmd.description,
  }));

  const skills = (contributes.skills ?? []).map((skill) => ({
    id: skill.id,
    name: skill.name,
    ...(skill.description ? { description: skill.description } : {}),
    activation: (skill.activation === "on-demand" ? "on-demand" : "always") as
      | "always"
      | "on-demand",
    ...(skill.file
      ? { sourceLabel: skill.file }
      : skill.content
        ? { sourceLabel: "内联规则" }
        : {}),
    ...(skill.agents && skill.agents.length > 0 ? { agents: [...skill.agents] } : {}),
    ...(skill.keywords && skill.keywords.length > 0 ? { keywords: [...skill.keywords] } : {}),
  }));

  const mcpStatusById = new Map(plugin.mcpStatuses.map((s) => [s.server.id, s]));
  const mcpServers = (contributes.mcpServers ?? []).map((server) => {
    const status = mcpStatusById.get(server.id);
    const envKeys = server.envKeys ? [...server.envKeys] : [];
    const missingKeys = status ? [...status.missingKeys] : [];
    const configured = status ? status.configured : envKeys.length === 0;
    return {
      id: server.id,
      name: server.name,
      ...(server.description ? { description: server.description } : {}),
      transport: server.transport,
      configured,
      envKeys,
      missingKeys,
    };
  });

  const agentAdapters = (contributes.agentAdapters ?? []).map((adapter) => {
    const models = adapter.models ?? [];
    return {
      id: adapter.id,
      name: adapter.name,
      ...(adapter.description ? { description: adapter.description } : {}),
      protocol: adapter.protocol,
      readOnlyEnforcement: adapter.readOnlyEnforcement ?? "none",
      modelCount: models.length,
      modelNames: models.map((m) => m.name || m.id),
    };
  });

  return {
    slashCommands,
    skills,
    mcpServers,
    agentAdapters,
    totalCount:
      slashCommands.length + skills.length + mcpServers.length + agentAdapters.length,
  };
}

/**
 * Merges user-managed slash commands with active plugin-contributed slash commands.
 * - Never mutates `userCommands` or `pluginCommands`.
 * - User-defined commands always take precedence on case-insensitive trigger collisions.
 * - Returns the exact `userCommands` array reference when no plugin commands are added,
 *   preserving React.memo / `areComposerPropsEqual` referential stability.
 */
export function mergeSlashCommands(
  userCommands: SlashCommand[],
  pluginCommands?: readonly PluginSlashCommandItem[] | null,
): ComposerSlashCommandItem[] {
  if (!pluginCommands || pluginCommands.length === 0) {
    return userCommands;
  }

  const seenTriggers = new Set<string>();
  for (let i = 0; i < userCommands.length; i += 1) {
    const normalized = normalizeTrigger(userCommands[i].trigger);
    if (normalized) seenTriggers.add(normalized);
  }

  const extras: ComposerSlashCommandItem[] = [];
  const commandCounts = new Map<string, number>();
  for (let i = 0; i < pluginCommands.length; i += 1) {
    const item = pluginCommands[i];
    const normalized = normalizeTrigger(item.trigger);
    // Count before deduplication so a user override doesn't promote a third command.
    let searchOnly = false;
    if (item.source === "marketplace") {
      const index = commandCounts.get(item.pluginId) ?? 0;
      commandCounts.set(item.pluginId, index + 1);
      searchOnly = !(
        (FEATURED_PLUGIN_IDS.has(item.pluginId) && index < 2) ||
        (item.pluginId === "code-review-toolkit" && normalized === "security-audit")
      );
    }
    if (!normalized || seenTriggers.has(normalized)) continue;
    seenTriggers.add(normalized);
    extras.push({
      id: item.id,
      trigger: item.trigger.trim().replace(/^\/+/, ""),
      label: item.label,
      description: item.description,
      template: item.template,
      builtin: false,
      pluginId: item.pluginId,
      pluginName: item.pluginName,
      pluginScope: item.scope,
      ...(searchOnly ? { searchOnly: true } : {}),
    });
  }

  if (extras.length === 0) {
    return userCommands;
  }

  return [...userCommands, ...extras];
}

/**
 * A bare slash lists frequent built-ins and custom commands. Search ranks the full pool:
 *   0: exact trigger match (`trigger === q`)
 *   1: prefix trigger match (`trigger.startsWith(q)`)
 *   2: substring trigger match (`trigger.includes(q)`)
 *   3: label match
 *   4: description or pluginName match
 * Equal ranks break deterministically: user/built-in commands ahead of plugin commands,
 * then shorter triggers, then original input order.
 */
export function rankSlashCommands(
  pool: readonly ComposerSlashCommandItem[],
  rawQuery: string,
): ComposerSlashCommandItem[] {
  const q = rawQuery.trim().toLowerCase();
  const normalizedQ = q.replace(/^\/+/, "");
  if (!normalizedQ) {
    return pool.filter((cmd) => !cmd.searchOnly);
  }

  const scored: Array<{
    item: ComposerSlashCommandItem;
    rank: number;
    isPlugin: number;
    triggerLen: number;
    index: number;
  }> = [];

  for (let i = 0; i < pool.length; i += 1) {
    const item = pool[i];
    const trigger = normalizeTrigger(item.trigger);
    const label = item.label.toLowerCase();
    const description = item.description.toLowerCase();
    const pluginName = (item.pluginName ?? "").toLowerCase();

    let rank = -1;
    if (trigger === normalizedQ) {
      rank = 0;
    } else if (trigger.startsWith(normalizedQ)) {
      rank = 1;
    } else if (trigger.includes(normalizedQ)) {
      rank = 2;
    } else if (label.includes(normalizedQ) || (q !== normalizedQ && label.includes(q))) {
      rank = 3;
    } else if (
      description.includes(normalizedQ) ||
      pluginName.includes(normalizedQ) ||
      (q !== normalizedQ && (description.includes(q) || pluginName.includes(q)))
    ) {
      rank = 4;
    }

    if (rank >= 0) {
      scored.push({
        item,
        rank,
        isPlugin: item.pluginId ? 1 : 0,
        triggerLen: trigger.length,
        index: i,
      });
    }
  }

  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.isPlugin - b.isPlugin ||
      a.triggerLen - b.triggerLen ||
      a.index - b.index,
  );

  return scored.map((entry) => entry.item);
}

export const COMPACT_SUCCESS_BANNER =
  "已完成智能上下文压缩：架构认知、代码改动与待办摘要已保存，下条消息将在全新低消耗窗口无缝续接。";

export interface CompactSessionFeedback {
  ok: boolean;
  bannerMessage: string;
  state?: AppStateSnapshot;
}

/**
 * Strips Electron's `Error invoking remote method '...': Error:` wrapper so user-facing
 * banners show clean domain errors.
 */
export function extractReadableIpcError(error: unknown, fallback: string): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const cleaned = raw
    .trim()
    .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();
  return cleaned || fallback;
}

/**
 * Validates the result of `compactThreadSession` (supporting both `AppStateSnapshot` and
 * structured `CompactThreadSessionResult`) so the UI never displays a false-success banner
 * on backend no-op, cancellation, or deleted thread.
 */
export function resolveCompactSessionOutcome(
  result: AppStateSnapshot | CompactThreadSessionResult | null | undefined,
  threadId: string,
  participantKey?: string,
): CompactSessionFeedback {
  if (!result || typeof result !== "object") {
    return {
      ok: false,
      bannerMessage: "智能上下文压缩未完成，请稍后重试。",
    };
  }

  if ("compacted" in result) {
    if (!result.ok || !result.compacted) {
      return {
        ok: false,
        state: result.state,
        bannerMessage: result.error?.trim() || "智能上下文压缩未完成，请稍后重试。",
      };
    }
    return {
      ok: true,
      state: result.state,
      bannerMessage: COMPACT_SUCCESS_BANNER,
    };
  }

  const updatedThread = result.threads.find((thread) => thread.id === threadId);
  if (!updatedThread) {
    return {
      ok: false,
      state: result,
      bannerMessage: "会话已被删除，未保存上下文压缩结果。",
    };
  }

  const normalizedKey = participantKey?.trim() || undefined;
  const pendingMap = updatedThread.memberPendingCompaction;
  const hasCompacted = normalizedKey
    ? Boolean(pendingMap && hasOwn(pendingMap, normalizedKey) && pendingMap[normalizedKey])
    : Boolean(pendingMap && Object.values(pendingMap).some(Boolean));

  if (!hasCompacted) {
    return {
      ok: false,
      state: result,
      bannerMessage: "智能上下文压缩未生效，请稍后重试。",
    };
  }

  return {
    ok: true,
    state: result,
    bannerMessage: COMPACT_SUCCESS_BANNER,
  };
}

function isSettingFieldValuePresent(
  field: PluginSettingField,
  settings: PluginSettingsMap,
): boolean {
  if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) return true;
  const raw = hasOwn(settings, field.key) ? settings[field.key] : field.defaultValue;
  if (field.type === "boolean") {
    return typeof raw === "boolean";
  }
  if (field.type === "number") {
    if (typeof raw === "number") return Number.isFinite(raw);
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      return trimmed.length > 0 && Number.isFinite(Number(trimmed));
    }
    return false;
  }
  return typeof raw === "string" && raw.trim().length > 0;
}

/**
 * Returns required setting keys missing a configured value on an installed plugin.
 */
export function getPluginMissingRequiredKeys(plugin: InstalledPluginRecord): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  const schema = plugin.manifest.settingsSchema ?? [];

  for (const field of schema) {
    if (!field.required || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    if (!isSettingFieldValuePresent(field, plugin.settings)) {
      if (!seen.has(field.key)) {
        seen.add(field.key);
        missing.push(field.key);
      }
    }
  }

  for (const mcp of plugin.mcpStatuses) {
    for (const key of mcp.missingKeys) {
      if (!seen.has(key)) {
        seen.add(key);
        missing.push(key);
      }
    }
  }

  return missing;
}

/**
 * Computes compact Sidebar footer badge metrics for the Plugin Library row.
 * Shadowed global copies (overridden by a workspace plugin with the same ID) are excluded
 * from active counts so numbers stay accurate and noise-free.
 */
export function computeSidebarPluginBadge(
  snapshot: PluginLibrarySnapshot | null,
): SidebarPluginBadge {
  if (!snapshot) {
    return { enabledCount: 0, installedCount: 0, hasAttention: false, attentionCount: 0 };
  }

  let installedCount = 0;
  let enabledCount = 0;
  let attentionCount = 0;

  for (const plugin of snapshot.installed) {
    if (plugin.shadowedByWorkspace) continue;
    installedCount += 1;
    if (!plugin.enabled) continue;
    enabledCount += 1;

    const hasMissingRequired = getPluginMissingRequiredKeys(plugin).length > 0;
    const hasUnconfiguredMcp = plugin.mcpStatuses.some(
      (mcp) => !mcp.configured || mcp.missingKeys.length > 0,
    );
    if (hasMissingRequired || hasUnconfiguredMcp) {
      attentionCount += 1;
    }
  }

  return {
    enabledCount,
    installedCount,
    hasAttention: attentionCount > 0,
    attentionCount,
  };
}

function matchesPluginSearch(
  plugin: Pick<PluginManifest, "id" | "name" | "description" | "author" | "tags">,
  contributes: PluginManifest["contributes"],
  query: string,
): boolean {
  if (!query) return true;
  const matches = (value?: string) => value?.toLowerCase().includes(query) ?? false;
  return Boolean(
    matches(plugin.id) ||
    matches(plugin.name) ||
    matches(plugin.description) ||
    matches(plugin.author) ||
    plugin.tags?.some(matches) ||
    contributes.slashCommands?.some((cmd) =>
      matches(cmd.trigger) || matches(cmd.label) || matches(cmd.description),
    ) ||
    contributes.skills?.some((skill) =>
      matches(skill.name) || matches(skill.description) ||
      skill.keywords?.some(matches) || skill.slashTriggers?.some(matches),
    ) ||
    contributes.mcpServers?.some((server) =>
      matches(server.id) || matches(server.name) || matches(server.description),
    ) ||
    contributes.agentAdapters?.some((adapter) =>
      matches(adapter.id) || matches(adapter.name) || matches(adapter.protocol),
    ),
  );
}

export function filterInstalledPlugins(
  installed: readonly InstalledPluginRecord[],
  filter: { query: string; scope: InstalledScopeFilter },
): InstalledPluginRecord[] {
  const query = normalizeTrigger(filter.query);
  return installed.filter(({ scope, manifest }) =>
    (filter.scope === "all" || scope === filter.scope) &&
    matchesPluginSearch(manifest, manifest.contributes, query),
  );
}

export function getAvailableMarketplaceCategories(
  entries: readonly PluginMarketplaceEntry[],
): MarketplaceCategoryBucket[] {
  const counts = new Map<PluginCategory, number>();
  for (const entry of entries) {
    counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  }
  const buckets: MarketplaceCategoryBucket[] = [];
  for (const category of PLUGIN_CATEGORY_ORDER) {
    const count = counts.get(category) ?? 0;
    if (count > 0) {
      buckets.push({
        category,
        label: PLUGIN_CATEGORY_LABELS[category] ?? category,
        count,
      });
    }
  }
  return buckets;
}

export function filterMarketplaceEntries(
  entries: readonly PluginMarketplaceEntry[],
  filter: {
    query: string;
    extensionPoint: MarketplaceExtensionFilter;
    category?: MarketplaceCategoryFilter;
    installStatus?: MarketplaceInstallStatusFilter;
    installedPluginIds?: ReadonlySet<string>;
  },
): PluginMarketplaceEntry[] {
  const query = normalizeTrigger(filter.query);
  const categoryFilter = filter.category ?? "all";
  const installStatus = filter.installStatus ?? "all";
  const installedIds = filter.installedPluginIds;

  return entries.filter((entry) => {
    if (installStatus !== "all") {
      const isInstalled = installedIds
        ? installedIds.has(entry.id)
        : Boolean(entry.installed || (entry.installedScopes?.length ?? 0) > 0);
      if (installStatus === "installed" && !isInstalled) return false;
      if (installStatus === "not-installed" && isInstalled) return false;
    }
    if (categoryFilter !== "all" && entry.category !== categoryFilter) {
      return false;
    }
    if (
      filter.extensionPoint !== "all" &&
      !entry.extensionPoints.includes(filter.extensionPoint)
    ) {
      return false;
    }
    return (
      matchesPluginSearch(entry, entry.manifest.contributes, query) ||
      (entry.registryName ?? "").toLowerCase().includes(query) ||
      (PLUGIN_CATEGORY_LABELS[entry.category] ?? "").toLowerCase().includes(query)
    );
  });
}

function buildRuleSnippet(raw: string, maxChars: number): string | undefined {
  const cleanedLines = raw
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/^\s*[-*+]\s+/, "• ")
        .replace(/`([^`]+)`/g, "$1")
        .trim(),
    )
    .filter((line) => line.length > 0 && !/^```/.test(line));

  if (cleanedLines.length === 0) return undefined;
  const joined = cleanedLines.join("\n");
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Extracts concise pre-install preview details for a marketplace entry:
 * slash triggers, skill rule snippets (inline or bundled `rules/*.md`), MCP/adapter
 * declarations, and settings schema counts.
 */
export function extractMarketplacePreview(
  entry: PluginMarketplaceEntry,
  maxSnippetChars = 220,
): MarketplaceEntryPreview {
  const fileMap = new Map<string, string>();
  for (const file of entry.files ?? []) {
    fileMap.set(file.relativePath, file.content);
  }

  const { contributes, settingsSchema } = entry.manifest;
  const slashCommands = (contributes.slashCommands ?? []).map((cmd) => ({
    trigger: cmd.trigger.trim().replace(/^\/+/, ""),
    label: cmd.label,
    description: cmd.description,
  }));

  const skills: MarketplaceSkillPreviewItem[] = (contributes.skills ?? []).map((skill) => {
    const fileContent = skill.file ? fileMap.get(skill.file) : undefined;
    const rawCombined = [skill.content?.trim(), fileContent?.trim()]
      .filter((part): part is string => Boolean(part))
      .join("\n");
    const snippet = rawCombined ? buildRuleSnippet(rawCombined, maxSnippetChars) : undefined;
    return {
      id: skill.id,
      name: skill.name,
      ...(skill.description ? { description: skill.description } : {}),
      ...(snippet ? { snippet } : {}),
      ...(skill.file
        ? { sourceLabel: skill.file }
        : skill.content
          ? { sourceLabel: "内联规则" }
          : {}),
    };
  });

  const mcpServers = (contributes.mcpServers ?? []).map((server) => ({
    id: server.id,
    name: server.name,
    transport: server.transport,
    envKeysCount: server.envKeys?.length ?? 0,
  }));

  const agentAdapters = (contributes.agentAdapters ?? []).map((adapter) => ({
    id: adapter.id,
    name: adapter.name,
    protocol: adapter.protocol,
  }));

  const schema = settingsSchema ?? [];
  const requiredSettingsCount = schema.filter((field) => field.required).length;

  return {
    slashCommands,
    skills,
    mcpServers,
    agentAdapters,
    settingsCount: schema.length,
    requiredSettingsCount,
  };
}

/**
 * Resolves curated starter bundles dynamically against the live marketplace catalog
 * and currently installed plugins in `targetScope`. Works seamlessly as the catalog grows.
 */
export function resolveStarterBundles(
  bundles: readonly PluginStarterBundleDefinition[],
  marketplace: readonly PluginMarketplaceEntry[],
  installed: readonly InstalledPluginRecord[] | undefined,
  targetScope: PluginScope,
): ResolvedStarterBundle[] {
  const entryById = new Map<string, PluginMarketplaceEntry>();
  for (const entry of marketplace) {
    const existing = entryById.get(entry.id);
    if (!existing || (existing.source !== "builtin" && entry.source === "builtin")) {
      entryById.set(entry.id, entry);
    }
  }

  const resolved: ResolvedStarterBundle[] = [];
  for (const bundle of bundles) {
    const availableEntries: PluginMarketplaceEntry[] = [];
    const seenIds = new Set<string>();
    for (const pluginId of bundle.pluginIds) {
      if (seenIds.has(pluginId)) continue;
      const match = entryById.get(pluginId);
      if (match) {
        seenIds.add(pluginId);
        availableEntries.push(match);
      }
    }
    if (availableEntries.length === 0) continue;

    const installedIds: string[] = [];
    const missingEntries: PluginMarketplaceEntry[] = [];
    for (const entry of availableEntries) {
      if (isMarketplaceEntryInstalledInScope(entry, targetScope, installed)) {
        installedIds.push(entry.id);
      } else {
        missingEntries.push(entry);
      }
    }

    resolved.push({
      id: bundle.id,
      name: bundle.name,
      description: bundle.description,
      availableEntries,
      installedIds,
      missingEntries,
      totalAvailable: availableEntries.length,
      missingCount: missingEntries.length,
      allInstalled: missingEntries.length === 0,
    });
  }

  return resolved;
}

export function buildInstalledScopesByPluginId(
  installed: readonly InstalledPluginRecord[],
): Map<string, PluginScope[]> {
  const map = new Map<string, PluginScope[]>();
  for (const plugin of installed) {
    const existing = map.get(plugin.id);
    if (!existing) {
      map.set(plugin.id, [plugin.scope]);
    } else if (!existing.includes(plugin.scope)) {
      existing.push(plugin.scope);
    }
  }
  return map;
}

export interface ProgressiveMarketplaceSlice<T> {
  visibleItems: T[];
  totalCount: number;
  visibleCount: number;
  remainingCount: number;
  hasMore: boolean;
}

/**
 * Slices a filtered marketplace list for progressive batch rendering (e.g. 24 cards
 * at a time) so 68–80+ packs stay instantaneous with zero DOM lag.
 */
export function sliceMarketplaceEntries<T>(
  entries: readonly T[],
  visibleLimit: number,
): ProgressiveMarketplaceSlice<T> {
  const totalCount = entries.length;
  const clampedLimit = Math.max(0, Math.floor(visibleLimit));
  const visibleCount = Math.min(totalCount, clampedLimit);
  const remainingCount = totalCount - visibleCount;
  return {
    visibleItems: entries.slice(0, visibleCount),
    totalCount,
    visibleCount,
    remainingCount,
    hasMore: remainingCount > 0,
  };
}

const MARKETPLACE_SECTIONS = {
  specialist: "专项技能",
  general: "通用审查与发布",
  examples: "扩展示例",
} as const;
const GENERAL_PLUGIN_IDS = new Set([
  "code-review-toolkit",
  "architecture-adr-writer",
  "release-changelog-assistant",
]);
export type MarketplaceSection = keyof typeof MARKETPLACE_SECTIONS;

interface MarketplaceSectionHeader {
  section: MarketplaceSection;
  label: string;
  count: number;
  expanded: boolean;
}

/** Only collapse the built-in catalog. Filters and remote registries always use the full list. */
export function buildMarketplaceView(
  entries: readonly PluginMarketplaceEntry[],
  options: {
    filtering: boolean;
    expanded: Partial<Record<MarketplaceSection, boolean>>;
    limit: number;
  },
) {
  const main = entries.filter((entry) =>
    entry.source === "builtin" && (options.filtering || FEATURED_PLUGIN_IDS.has(entry.id)),
  );
  const rows: Array<PluginMarketplaceEntry | MarketplaceSectionHeader> = [...main];
  let visibleCount = main.length;
  if (!options.filtering && main.length) {
    const groups: Record<MarketplaceSection, PluginMarketplaceEntry[]> = {
      specialist: [],
      general: [],
      examples: [],
    };
    for (const entry of entries) {
      if (entry.source !== "builtin" || FEATURED_PLUGIN_IDS.has(entry.id)) continue;
      if (entry.category === "mcp" || entry.category === "adapter") {
        groups.examples.push(entry);
      } else if (GENERAL_PLUGIN_IDS.has(entry.id)) {
        groups.general.push(entry);
      } else {
        groups.specialist.push(entry);
      }
    }
    for (const section of Object.keys(groups) as MarketplaceSection[]) {
      const items = groups[section];
      if (!items.length) continue;
      const expanded = Boolean(options.expanded[section]);
      rows.push({ section, label: MARKETPLACE_SECTIONS[section], count: items.length, expanded });
      if (expanded) {
        rows.push(...items);
        visibleCount += items.length;
      }
    }
  }

  // Keep progressive rendering for large registries and catalogs without a featured set.
  const remaining = main.length ? entries.filter((entry) => entry.source === "remote") : entries;
  const page = sliceMarketplaceEntries(remaining, options.limit);
  rows.push(...page.visibleItems);
  return {
    rows,
    visibleCount: visibleCount + page.visibleCount,
    totalCount: visibleCount + page.totalCount,
    remainingCount: page.remainingCount,
    hasMore: page.hasMore,
  };
}

export function getMarketplaceInstalledScopes(
  entry: PluginMarketplaceEntry,
  installed?: readonly InstalledPluginRecord[],
): PluginScope[] {
  if (installed) {
    const scopes: PluginScope[] = [];
    for (const plugin of installed) {
      if (plugin.id === entry.id && !scopes.includes(plugin.scope)) {
        scopes.push(plugin.scope);
      }
    }
    return scopes;
  }
  return entry.installedScopes ? [...entry.installedScopes] : [];
}

export function isMarketplaceEntryInstalledInScope(
  entry: PluginMarketplaceEntry,
  scope: PluginScope,
  installed?: readonly InstalledPluginRecord[],
): boolean {
  return getMarketplaceInstalledScopes(entry, installed).includes(scope);
}

/**
 * Builds the editable form draft for a plugin's `settingsSchema`, applying schema defaults
 * for unset keys while guarding against prototype-polluting keys.
 */
export function createPluginSettingsDraft(
  schema: readonly PluginSettingField[],
  persisted: PluginSettingsMap,
): PluginSettingsDraft {
  const draft: PluginSettingsDraft = {};
  for (const field of schema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    const raw = hasOwn(persisted, field.key) ? persisted[field.key] : field.defaultValue;
    if (field.type === "boolean") {
      draft[field.key] = typeof raw === "boolean" ? raw : false;
    } else if (field.type === "number") {
      if (typeof raw === "number" && Number.isFinite(raw)) {
        draft[field.key] = String(raw);
      } else if (typeof raw === "string") {
        draft[field.key] = raw;
      } else {
        draft[field.key] = "";
      }
    } else {
      draft[field.key] =
        typeof raw === "string" ? raw : raw !== undefined && raw !== null ? String(raw) : "";
    }
  }
  return draft;
}

/**
 * Validates a plugin settings form draft against `settingsSchema`.
 * Returns a map of `field.key -> error message` (empty object means valid).
 * Note: Clearing an optional `number` field to `""` is valid and clears the setting on save.
 */
export function validatePluginSettingsDraft(
  schema: readonly PluginSettingField[],
  draft: PluginSettingsDraft,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of schema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    const val = hasOwn(draft, field.key) ? draft[field.key] : undefined;

    if (field.type === "boolean") {
      continue;
    }

    const str = typeof val === "string" ? val.trim() : "";

    if (field.type === "number") {
      if (!str) {
        if (field.required) {
          errors[field.key] = "请填写必填项";
        }
        continue;
      }
      if (!Number.isFinite(Number(str))) {
        errors[field.key] = "请输入有效数字";
      }
      continue;
    }

    if (!str) {
      if (field.required) {
        errors[field.key] = "请填写必填项";
      }
      continue;
    }

    if (field.type === "select" && field.options && field.options.length > 0) {
      if (!field.options.some((opt) => opt.value === str)) {
        errors[field.key] = "请选择有效选项";
      }
    }
  }
  return errors;
}

/**
 * Converts a validated form draft into the `PluginSettingsMap` payload expected by
 * `pluginsUpdateSettings`. Empty strings for optional text/secret/number/select fields
 * are sent as `""` so the backend deletes them cleanly (never coerced to `0`).
 */
export function buildPluginSettingsPayload(
  schema: readonly PluginSettingField[],
  draft: PluginSettingsDraft,
): PluginSettingsMap {
  const payload: PluginSettingsMap = {};
  for (const field of schema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    const val = hasOwn(draft, field.key) ? draft[field.key] : undefined;
    if (field.type === "boolean") {
      payload[field.key] = Boolean(val);
      continue;
    }
    const str = typeof val === "string" ? val.trim() : "";
    if (field.type === "number") {
      if (!str) {
        payload[field.key] = "";
      } else {
        const parsed = Number(str);
        payload[field.key] = Number.isFinite(parsed) ? parsed : "";
      }
      continue;
    }
    payload[field.key] = str;
  }
  return payload;
}

function normalizeDraftFieldForComparison(
  field: PluginSettingField,
  value: PluginSettingsDraftValue | undefined,
): string | number | boolean {
  if (field.type === "boolean") {
    return Boolean(value);
  }
  const str = typeof value === "string" ? value.trim() : "";
  if (field.type === "number") {
    if (!str) return "";
    const parsed = Number(str);
    return Number.isFinite(parsed) ? parsed : str;
  }
  return str;
}

/**
 * Checks whether the current form draft differs from the persisted settings baseline.
 */
export function isPluginSettingsDirty(
  schema: readonly PluginSettingField[],
  draft: PluginSettingsDraft,
  persisted: PluginSettingsMap,
): boolean {
  const baseline = createPluginSettingsDraft(schema, persisted);
  for (const field of schema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    const currentVal = normalizeDraftFieldForComparison(
      field,
      hasOwn(draft, field.key) ? draft[field.key] : undefined,
    );
    const baselineVal = normalizeDraftFieldForComparison(
      field,
      hasOwn(baseline, field.key) ? baseline[field.key] : undefined,
    );
    if (!Object.is(currentVal, baselineVal)) {
      return true;
    }
  }
  return false;
}

export interface ActivatedSkillDisplayItem {
  key: string;
  pluginId: string;
  pluginName: string;
  skillId: string;
  skillName: string;
  activation: PluginSkillActivation;
  matchedBy: ActivatedSkillMatchKind;
  matchedToken?: string;
  reasonLabel: string;
}

export interface ActivatedSkillsSummary {
  totalCount: number;
  onDemandCount: number;
  alwaysCount: number;
  /** True when at least one on-demand skill matched by slash trigger or keyword. */
  hasOnDemand: boolean;
  /** Concise single-line label for the whisper-quiet assistant turn indicator pill. */
  pillLabel: string;
  /** Multi-line plain-text tooltip explaining every fired skill and why it matched. */
  tooltip: string;
  /** Sorted detail list prioritizing `slash` > `keyword` > `always`. */
  items: ActivatedSkillDisplayItem[];
}

function getActivatedSkillMatchPriority(matchedBy: ActivatedSkillMatchKind): number {
  if (matchedBy === "slash") return 0;
  if (matchedBy === "keyword") return 1;
  return 2;
}

function formatActivatedSkillReasonLabel(
  matchedBy: ActivatedSkillMatchKind,
  matchedToken?: string,
): string {
  const token = typeof matchedToken === "string" ? matchedToken.trim() : "";
  if (matchedBy === "slash") {
    const cleanTrigger = token.replace(/^\/+/, "");
    return cleanTrigger ? `指令 /${cleanTrigger}` : "指令触发";
  }
  if (matchedBy === "keyword") {
    return token ? `关键词「${token}」` : "关键词触发";
  }
  return "常驻";
}

/**
 * Summarizes per-turn `ActivatedSkillRecord[]` telemetry for `MessageTurn`:
 * prioritizes on-demand specialist matches (`slash` > `keyword`) ahead of `always`
 * rules, builds a whisper-quiet pill label, and produces structured detail items + tooltip.
 */
export function summarizeActivatedSkills(
  skills?: readonly ActivatedSkillRecord[] | null,
): ActivatedSkillsSummary | null {
  if (!Array.isArray(skills) || skills.length === 0) {
    return null;
  }

  const deduped = new Map<string, { item: ActivatedSkillDisplayItem; order: number }>();
  let order = 0;

  for (const raw of skills) {
    if (!raw || typeof raw !== "object") continue;
    const pluginId = typeof raw.pluginId === "string" ? raw.pluginId.trim() : "";
    const skillId = typeof raw.skillId === "string" ? raw.skillId.trim() : "";
    const pluginName = typeof raw.pluginName === "string" ? raw.pluginName.trim() : "";
    const skillName = typeof raw.skillName === "string" ? raw.skillName.trim() : "";
    if (!pluginId && !skillId && !pluginName && !skillName) continue;

    const matchedBy: ActivatedSkillMatchKind =
      raw.matchedBy === "slash" || raw.matchedBy === "keyword" || raw.matchedBy === "always"
        ? raw.matchedBy
        : raw.activation === "on-demand"
          ? "keyword"
          : "always";
    const activation: PluginSkillActivation =
      raw.activation === "on-demand" || matchedBy !== "always" ? "on-demand" : "always";
    const matchedToken =
      typeof raw.matchedToken === "string" && raw.matchedToken.trim()
        ? raw.matchedToken.trim()
        : undefined;
    const key = `${pluginId || pluginName}:${skillId || skillName}`;
    const item: ActivatedSkillDisplayItem = {
      key,
      pluginId,
      pluginName: pluginName || skillName || pluginId,
      skillId,
      skillName: skillName || pluginName || skillId,
      activation,
      matchedBy,
      ...(matchedToken ? { matchedToken } : {}),
      reasonLabel: formatActivatedSkillReasonLabel(matchedBy, matchedToken),
    };

    const existing = deduped.get(key);
    if (
      !existing ||
      getActivatedSkillMatchPriority(item.matchedBy) <
        getActivatedSkillMatchPriority(existing.item.matchedBy)
    ) {
      deduped.set(key, { item, order: existing ? existing.order : order++ });
    }
  }

  if (deduped.size === 0) {
    return null;
  }

  const items = Array.from(deduped.values())
    .sort(
      (a, b) =>
        getActivatedSkillMatchPriority(a.item.matchedBy) -
          getActivatedSkillMatchPriority(b.item.matchedBy) || a.order - b.order,
    )
    .map((entry) => entry.item);

  const onDemandItems = items.filter((item) => item.matchedBy !== "always");
  const totalCount = items.length;
  const onDemandCount = onDemandItems.length;
  const alwaysCount = totalCount - onDemandCount;
  const hasOnDemand = onDemandCount > 0;

  let pillLabel: string;
  if (hasOnDemand) {
    const primary = onDemandItems[0];
    const displayName = primary.pluginName || primary.skillName;
    pillLabel =
      totalCount > 1
        ? `技能 · ${displayName} +${totalCount - 1}`
        : `技能 · ${displayName}`;
  } else {
    pillLabel = `常驻技能 · ${alwaysCount}`;
  }

  const tooltipHeader = hasOnDemand
    ? `本轮已激活 ${totalCount} 项技能（含 ${onDemandCount} 项按需触发）`
    : `本轮已加载 ${alwaysCount} 项常驻技能`;
  const tooltipLines = items.map((item) => {
    const label =
      item.pluginName && item.skillName && item.pluginName !== item.skillName
        ? `${item.pluginName} / ${item.skillName}`
        : item.pluginName || item.skillName;
    return `• ${label}（${item.reasonLabel}）`;
  });

  return {
    totalCount,
    onDemandCount,
    alwaysCount,
    hasOnDemand,
    pillLabel,
    tooltip: `${tooltipHeader}\n${tooltipLines.join("\n")}`,
    items,
  };
}

export interface ImportablePluginEntry {
  manifest: PluginManifest;
  files: PluginMarketplaceFile[];
  slashTriggers: string[];
  skillCount: number;
  mcpCount: number;
  adapterCount: number;
  missingSkillFiles: string[];
}

export type ParseImportablePluginJsonResult =
  | {
      ok: true;
      format: "bundle" | "manifest";
      bundleName?: string;
      entries: ImportablePluginEntry[];
      skippedCount: number;
      warnings: string[];
    }
  | {
      ok: false;
      empty: boolean;
      error: string;
      errors: string[];
    };

function buildImportableEntry(
  manifest: PluginManifest,
  files: readonly PluginMarketplaceFile[],
): ImportablePluginEntry {
  const bundledPaths = new Set(files.map((file) => file.relativePath.trim()));
  const missingSkillFiles: string[] = [];
  for (const skill of manifest.contributes.skills ?? []) {
    if (skill.file && !bundledPaths.has(skill.file.trim())) {
      missingSkillFiles.push(skill.file.trim());
    }
  }
  return {
    manifest,
    files: [...files],
    slashTriggers: (manifest.contributes.slashCommands ?? []).map(
      (cmd) => `/${cmd.trigger.trim().replace(/^\/+/, "")}`,
    ),
    skillCount: manifest.contributes.skills?.length ?? 0,
    mcpCount: manifest.contributes.mcpServers?.length ?? 0,
    adapterCount: manifest.contributes.agentAdapters?.length ?? 0,
    missingSkillFiles,
  };
}

/**
 * Parses and validates pasted JSON for 1-click Tab 3 import.
 * Accepts either:
 * 1. An exported portable bundle / Registry JSON (`{ sdkVersion/schemaVersion: "1.0", plugins: [{ manifest, files }] }`)
 *    or single `{ manifest, files }` entry — validated via `parseRemoteRegistryPayload`, or
 * 2. A standalone `orchestrator.plugin.json` manifest — validated via `validatePluginManifest`,
 *    warning clearly if any `skills[].file` paths are not bundled in standalone JSON.
 * Never imports or preserves persisted user settings or secrets.
 */
export function parseImportablePluginJson(rawText: string): ParseImportablePluginJsonResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      empty: true,
      error: "请粘贴导出的分享 JSON 包或 orchestrator.plugin.json 内容",
      errors: [],
    };
  }
  if (rawText.length > MAX_REMOTE_REGISTRY_BYTES) {
    return {
      ok: false,
      empty: false,
      error: "JSON 内容超过 2MB 体积上限，请拆分为较小的插件包后重试。",
      errors: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      empty: false,
      error: "JSON 格式无效，请检查括号、引号与逗号是否完整。",
      errors: [],
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      empty: false,
      error: "JSON 根节点必须为对象（支持导出分享包或独立 orchestrator.plugin.json）。",
      errors: [],
    };
  }

  const record = parsed as Record<string, unknown>;
  const warnings: string[] = [];

  // Case 1: Exported bundle / Registry JSON (`plugins` array) or single `{ manifest, files }` wrapper
  const isRegistryShape = "plugins" in record;
  const isSingleBundleWrapper =
    !isRegistryShape &&
    record.manifest !== undefined &&
    typeof record.manifest === "object" &&
    record.manifest !== null &&
    !Array.isArray(record.manifest);

  if (isRegistryShape || isSingleBundleWrapper) {
    if (
      record.schemaVersion !== undefined &&
      record.schemaVersion !== PLUGIN_SDK_VERSION
    ) {
      return {
        ok: false,
        empty: false,
        error: `不支持的分享包 schemaVersion（期望 "${PLUGIN_SDK_VERSION}"）`,
        errors: [],
      };
    }

    const normalizedBundle = isSingleBundleWrapper
      ? {
          sdkVersion: PLUGIN_SDK_VERSION,
          name:
            typeof record.name === "string" && record.name.trim()
              ? record.name.trim()
              : "粘贴导入插件包",
          plugins: [record],
        }
      : record.sdkVersion === undefined && record.schemaVersion === PLUGIN_SDK_VERSION
        ? { ...record, sdkVersion: PLUGIN_SDK_VERSION }
        : record;

    const regResult = parseRemoteRegistryPayload(normalizedBundle, {
      id: "pasted-json",
      name: "分享 JSON 导入",
    });
    if (!regResult.ok) {
      return {
        ok: false,
        empty: false,
        error: regResult.error,
        errors: [],
      };
    }
    if (regResult.entries.length === 0) {
      return {
        ok: false,
        empty: false,
        error: "JSON 分享包中未包含可导入的插件条目。",
        errors: [],
      };
    }

    const entries = regResult.entries.map((entry) =>
      buildImportableEntry(entry.manifest, entry.files ?? []),
    );
    if (regResult.skippedCount > 0) {
      warnings.push(
        `已自动跳过 ${regResult.skippedCount} 个不符合 SDK v${PLUGIN_SDK_VERSION} 规范或重名的条目。`,
      );
    }
    for (const entry of entries) {
      if (entry.missingSkillFiles.length > 0) {
        warnings.push(
          `「${entry.manifest.name}」引用的外部规则文件未包含在 JSON 中：${entry.missingSkillFiles.join("、")}`,
        );
      }
    }

    return {
      ok: true,
      format: "bundle",
      bundleName: regResult.name,
      entries,
      skippedCount: regResult.skippedCount,
      warnings,
    };
  }

  // Case 2: Standalone `orchestrator.plugin.json` manifest
  const validated = validatePluginManifest(record);
  if (!validated.ok) {
    return {
      ok: false,
      empty: false,
      error: "插件清单校验未通过，请修正以下字段：",
      errors: validated.errors,
    };
  }

  const entry = buildImportableEntry(validated.manifest, []);
  if (entry.missingSkillFiles.length > 0) {
    warnings.push(
      `独立清单引用了外部规则文件（${entry.missingSkillFiles.join("、")}），纯 JSON 导入不包含这些文件；若需携带规则文件，请使用「导出」生成的分享 JSON 包或「导入本地外接插件」。`,
    );
  }

  return {
    ok: true,
    format: "manifest",
    entries: [entry],
    skippedCount: 0,
    warnings,
  };
}

export interface EditableSkillDraft {
  name: string;
  description: string;
  category: PluginCategory;
  hasSkill: boolean;
  ruleStorage: "file" | "inline";
  ruleFilePath?: string;
  activation: PluginSkillActivation;
  keywordsText: string;
  slashTriggersText: string;
  ruleMarkdown: string;
  slashTrigger: string;
  slashLabel: string;
  slashTemplate: string;
}

export type ApplyEditableSkillDraftResult =
  | {
      ok: true;
      manifest: PluginManifest;
      files: PluginMarketplaceFile[];
      fieldErrors: Record<string, string>;
      manifestErrors: string[];
    }
  | {
      ok: false;
      fieldErrors: Record<string, string>;
      manifestErrors: string[];
    };

function parseSkillSlashTriggersInput(raw: string): {
  triggers: string[];
  invalidTokens: string[];
} {
  const parts = raw
    .split(/[\s,，、;；]+/)
    .map((part) => part.replace(/\0/g, "").trim().replace(/^\/+/, "").toLowerCase())
    .filter((part) => part.length > 0);

  const triggers: string[] = [];
  const invalidTokens: string[] = [];
  const seen = new Set<string>();

  for (const token of parts) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(token) || !PLUGIN_SLUG_REGEX.test(token)) {
      invalidTokens.push(token);
      continue;
    }
    if (seen.has(token) || triggers.length >= MAX_PLUGIN_SKILL_SLASH_TRIGGERS) continue;
    seen.add(token);
    triggers.push(token);
  }

  return { triggers, invalidTokens };
}

/**
 * Extracts an in-app editable draft from an installed plugin's manifest & bundled files
 * (returned by `api.pluginsReadSource`).
 */
export function extractEditableSkillDraft(
  manifest: PluginManifest,
  files: readonly PluginMarketplaceFile[] = [],
): EditableSkillDraft {
  const fileMap = new Map<string, string>();
  for (const file of files) {
    fileMap.set(file.relativePath, file.content);
  }

  const primarySkill = manifest.contributes.skills?.[0];
  const primarySlash = manifest.contributes.slashCommands?.[0];
  const hasSkill = Boolean(primarySkill);
  const ruleFilePath = primarySkill?.file?.trim() || undefined;
  const ruleStorage: "file" | "inline" = ruleFilePath ? "file" : "inline";
  const rawRuleMarkdown = ruleFilePath
    ? fileMap.get(ruleFilePath) ?? primarySkill?.content ?? ""
    : primarySkill?.content ?? "";

  return {
    name: manifest.name,
    description: manifest.description,
    category: manifest.category ?? "workflow",
    hasSkill,
    ruleStorage,
    ...(ruleFilePath ? { ruleFilePath } : {}),
    activation: primarySkill?.activation === "on-demand" ? "on-demand" : "always",
    keywordsText: (primarySkill?.keywords ?? []).join(", "),
    slashTriggersText: (primarySkill?.slashTriggers ?? []).join(", "),
    ruleMarkdown: rawRuleMarkdown.replace(/\n$/, ""),
    slashTrigger: primarySlash?.trigger ?? "",
    slashLabel: primarySlash?.label ?? "",
    slashTemplate: primarySlash?.template ?? "",
  };
}

/**
 * Applies an `EditableSkillDraft` onto `baseManifest` and `baseFiles`, updating the plugin's
 * metadata, primary skill, and primary slash command while strictly preserving all other
 * contributions (`settingsSchema`, `mcpServers`, `agentAdapters`, extra skills, extra slash
 * commands, and all non-primary bundled files).
 */
export function applyEditableSkillDraft(
  baseManifest: PluginManifest,
  baseFiles: readonly PluginMarketplaceFile[],
  draft: EditableSkillDraft,
): ApplyEditableSkillDraftResult {
  const fieldErrors: Record<string, string> = {};
  const name = draft.name.trim();
  const description = draft.description.trim();
  const ruleMarkdown = draft.ruleMarkdown.trim();
  const rawTrigger = draft.slashTrigger.trim().replace(/^\/+/, "").toLowerCase();
  const slashLabel = draft.slashLabel.trim();
  const slashTemplate = draft.slashTemplate.trim();
  const hasSlashInput = Boolean(rawTrigger || slashLabel || slashTemplate);

  const existingSkills = baseManifest.contributes.skills ?? [];
  const primarySkill = existingSkills[0];
  const willHaveSkill = Boolean(primarySkill || ruleMarkdown);

  const keywords =
    willHaveSkill && draft.activation === "on-demand"
      ? parseSkillKeywordsInput(draft.keywordsText)
      : [];
  const parsedSlashTriggers =
    willHaveSkill && draft.activation === "on-demand"
      ? parseSkillSlashTriggersInput(draft.slashTriggersText)
      : { triggers: [], invalidTokens: [] };

  if (!name) {
    fieldErrors.name = "请填写插件名称";
  }
  if (!description) {
    fieldErrors.description = "请填写插件简介";
  }
  if (primarySkill && !ruleMarkdown) {
    fieldErrors.ruleMarkdown = "请填写至少一条可执行的 Markdown 规则内容";
  }
  if (parsedSlashTriggers.invalidTokens.length > 0) {
    fieldErrors.slashTriggersText = `包含无效触发词：${parsedSlashTriggers.invalidTokens.slice(0, 3).join("、")}`;
  }
  if (
    willHaveSkill &&
    draft.activation === "on-demand" &&
    keywords.length === 0 &&
    parsedSlashTriggers.triggers.length === 0 &&
    !rawTrigger
  ) {
    fieldErrors.keywordsText = "按需激活请至少填写 1 个关键词或斜杠触发词";
  }
  if (hasSlashInput) {
    if (!rawTrigger) {
      fieldErrors.slashTrigger = "填写快捷指令时请指定英文触发词";
    } else if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(rawTrigger) || !PLUGIN_SLUG_REGEX.test(rawTrigger)) {
      fieldErrors.slashTrigger = "触发词仅支持小写字母、数字、下划线或连字符";
    }
    if (!slashTemplate) {
      fieldErrors.slashTemplate = "请填写选中该指令后展开的提示词模板";
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors, manifestErrors: [] };
  }

  // Update primary slash command while preserving all extra slash commands verbatim
  const existingSlashCommands = baseManifest.contributes.slashCommands ?? [];
  const primarySlash = existingSlashCommands[0];
  const extraSlashCommands = existingSlashCommands.slice(1);
  let nextSlashCommands: PluginSlashCommandContribution[] | undefined;
  if (hasSlashInput && rawTrigger) {
    const updatedPrimarySlash: PluginSlashCommandContribution = {
      trigger: rawTrigger,
      label: slashLabel || primarySlash?.label || name,
      description: primarySlash?.description || description,
      template: slashTemplate,
    };
    nextSlashCommands = [updatedPrimarySlash, ...extraSlashCommands];
  } else if (extraSlashCommands.length > 0) {
    nextSlashCommands = extraSlashCommands;
  }

  // Update primary skill and its backing file while preserving all extra skills & other files verbatim
  const extraSkills = existingSkills.slice(1);
  let nextSkills: PluginSkillContribution[] | undefined =
    existingSkills.length > 0 ? [...existingSkills] : undefined;
  let nextFiles: PluginMarketplaceFile[] = baseFiles.map((file) => ({ ...file }));

  if (willHaveSkill) {
    const useFileStorage = Boolean(
      primarySkill ? primarySkill.file || draft.ruleStorage === "file" : true,
    );
    const targetFilePath = useFileStorage
      ? primarySkill?.file?.trim() || draft.ruleFilePath?.trim() || `rules/${baseManifest.id}.md`
      : undefined;

    const effectiveSlashTriggers =
      draft.activation === "on-demand"
        ? parsedSlashTriggers.triggers.length > 0
          ? parsedSlashTriggers.triggers
          : rawTrigger
            ? [rawTrigger]
            : []
        : [];

    const nextSkillName =
      primarySkill && primarySkill.name !== baseManifest.name ? primarySkill.name : name;
    const nextSkillDesc =
      primarySkill && primarySkill.description && primarySkill.description !== baseManifest.description
        ? primarySkill.description
        : description;

    const updatedPrimarySkill: PluginSkillContribution = {
      id: primarySkill?.id ?? deriveSafeSkillIdSlug(baseManifest.id),
      name: nextSkillName,
      ...(nextSkillDesc ? { description: nextSkillDesc } : {}),
      ...(targetFilePath ? { file: targetFilePath } : { content: ruleMarkdown }),
      ...(primarySkill?.agents && primarySkill.agents.length > 0
        ? { agents: [...primarySkill.agents] }
        : {}),
      activation: draft.activation,
      ...(draft.activation === "on-demand" && keywords.length > 0 ? { keywords } : {}),
      ...(draft.activation === "on-demand" && effectiveSlashTriggers.length > 0
        ? { slashTriggers: effectiveSlashTriggers }
        : {}),
    };

    nextSkills = [updatedPrimarySkill, ...extraSkills];

    if (targetFilePath) {
      const updatedFile: PluginMarketplaceFile = {
        relativePath: targetFilePath,
        content: `${ruleMarkdown}\n`,
      };
      const existingIdx = nextFiles.findIndex((file) => file.relativePath === targetFilePath);
      if (existingIdx >= 0) {
        nextFiles[existingIdx] = updatedFile;
      } else {
        nextFiles = [...nextFiles, updatedFile];
      }
    }
  }

  const nextContributes: PluginManifest["contributes"] = {
    ...(baseManifest.contributes.mcpServers
      ? { mcpServers: baseManifest.contributes.mcpServers }
      : {}),
    ...(baseManifest.contributes.agentAdapters
      ? { agentAdapters: baseManifest.contributes.agentAdapters }
      : {}),
    ...(nextSlashCommands && nextSlashCommands.length > 0
      ? { slashCommands: nextSlashCommands }
      : {}),
    ...(nextSkills && nextSkills.length > 0 ? { skills: nextSkills } : {}),
  };

  const nextManifest: PluginManifest = {
    ...baseManifest,
    name,
    description,
    category: draft.category,
    contributes: nextContributes,
  };

  const validated = validatePluginManifest(nextManifest);
  if (!validated.ok) {
    return {
      ok: false,
      fieldErrors,
      manifestErrors: validated.errors,
    };
  }

  return {
    ok: true,
    manifest: validated.manifest,
    files: nextFiles,
    fieldErrors: {},
    manifestErrors: [],
  };
}

export interface FormattedAdapterProbeBadge {
  tone: "emerald" | "amber" | "rose";
  label: string;
  detail: string;
  tooltip: string;
}

/**
 * Formats a `ProbeExternalAdapterResult` into a compact, non-overflowing UI badge
 * and hover tooltip for Tab 3 (`外接 Agent 适配器声明状态`).
 */
export function formatAdapterProbeResult(
  result: ProbeExternalAdapterResult,
): FormattedAdapterProbeBadge {
  const latencyText =
    Number.isFinite(result.latencyMs) && result.latencyMs >= 0
      ? `${Math.round(result.latencyMs)}ms`
      : "";
  const detailText = (result.detail || result.error || "").trim();

  if (result.ok && result.reachable) {
    let label: string;
    if (typeof result.statusCode === "number") {
      label = latencyText
        ? `已连通 · HTTP ${result.statusCode} · ${latencyText}`
        : `已连通 · HTTP ${result.statusCode}`;
    } else if (result.protocol === "cli-ndjson") {
      label = latencyText ? `可执行 · ${latencyText}` : "可执行";
    } else {
      label = latencyText ? `已连通 · ${latencyText}` : "已连通";
    }
    const detail = detailText || result.resolvedTarget || label;
    const tooltip = [label, result.resolvedTarget, detailText].filter(Boolean).join("\n");
    return { tone: "emerald", label, detail, tooltip };
  }

  if (result.ok && !result.reachable) {
    const isWarning =
      (typeof result.statusCode === "number" &&
        result.statusCode >= 400 &&
        result.statusCode < 500) ||
      /未配置|未指定|missing|unauthorized|forbidden/i.test(detailText);
    let label: string;
    if (typeof result.statusCode === "number") {
      label = latencyText
        ? `不可达 · HTTP ${result.statusCode} · ${latencyText}`
        : `不可达 · HTTP ${result.statusCode}`;
    } else if (result.protocol === "cli-ndjson") {
      label = latencyText ? `不可执行 · ${latencyText}` : "不可执行";
    } else {
      label = latencyText ? `未连通 · ${latencyText}` : "未连通";
    }
    const detail = detailText || label;
    const tooltip = [label, result.resolvedTarget, detailText].filter(Boolean).join("\n");
    return { tone: isWarning ? "amber" : "rose", label, detail, tooltip };
  }

  const label = "探测失败";
  const detail = (result.error || result.detail || "探测请求失败").trim();
  const tooltip = [label, result.resolvedTarget, detail].filter(Boolean).join("\n");
  return { tone: "rose", label, detail, tooltip };
}

export function isCustomSkillDraftDirty(draft: CustomSkillWizardDraft): boolean {
  const initial = createInitialCustomSkillDraft();
  return (
    draft.name.trim() !== initial.name ||
    draft.id.trim() !== initial.id ||
    draft.description.trim() !== initial.description ||
    draft.category !== initial.category ||
    draft.activation !== initial.activation ||
    draft.keywordsText.trim() !== initial.keywordsText ||
    draft.slashTrigger.trim() !== initial.slashTrigger ||
    draft.slashLabel.trim() !== initial.slashLabel ||
    draft.slashTemplate.trim() !== initial.slashTemplate ||
    draft.ruleMarkdown.trim() !== initial.ruleMarkdown
  );
}

export function isEditableSkillDraftDirty(
  draft: EditableSkillDraft,
  initialDraft: EditableSkillDraft,
): boolean {
  return (
    draft.name !== initialDraft.name ||
    draft.description !== initialDraft.description ||
    draft.category !== initialDraft.category ||
    draft.hasSkill !== initialDraft.hasSkill ||
    draft.ruleStorage !== initialDraft.ruleStorage ||
    draft.ruleFilePath !== initialDraft.ruleFilePath ||
    draft.activation !== initialDraft.activation ||
    draft.keywordsText !== initialDraft.keywordsText ||
    draft.slashTriggersText !== initialDraft.slashTriggersText ||
    draft.ruleMarkdown !== initialDraft.ruleMarkdown ||
    draft.slashTrigger !== initialDraft.slashTrigger ||
    draft.slashLabel !== initialDraft.slashLabel ||
    draft.slashTemplate !== initialDraft.slashTemplate
  );
}

export type PluginModalCloseAction = "block" | "confirm" | "dismiss-confirm" | "close";

export function resolvePluginModalCloseAction(options: {
  busy: boolean;
  hasUnsavedEdits: boolean;
  confirmOpen: boolean;
  source: "escape" | "backdrop" | "button";
}): PluginModalCloseAction {
  if (options.busy) return "block";
  if (!options.hasUnsavedEdits) return "close";
  if (options.confirmOpen && options.source === "escape") {
    return "dismiss-confirm";
  }
  return "confirm";
}
