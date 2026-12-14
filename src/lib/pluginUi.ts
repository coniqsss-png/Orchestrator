import {
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  type InstalledPluginRecord,
  type PluginCategory,
  type PluginExtensionPoint,
  type PluginExternalAdapterProtocol,
  type PluginLibrarySnapshot,
  type PluginMarketplaceEntry,
  type PluginScope,
  type PluginSettingField,
  type PluginSettingsMap,
  type PluginSlashCommandItem,
  type SlashCommand,
} from "../../shared/types";

export interface ComposerSlashCommandItem extends SlashCommand {
  pluginId?: string;
  pluginName?: string;
  pluginScope?: PluginScope;
}

export type InstalledScopeFilter = "all" | PluginScope;
export type MarketplaceExtensionFilter = "all" | PluginExtensionPoint;
export type PluginSettingsDraftValue = string | boolean;
export type PluginSettingsDraft = Record<string, PluginSettingsDraftValue>;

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

export const PLUGIN_CATEGORY_LABELS: Record<PluginCategory, string> = {
  workflow: "工作流",
  review: "代码审查",
  architecture: "架构设计",
  release: "发布交付",
  mcp: "MCP 工具",
  adapter: "外部适配器",
  utility: "效率工具",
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
  for (let i = 0; i < pluginCommands.length; i += 1) {
    const item = pluginCommands[i];
    const normalized = normalizeTrigger(item.trigger);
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
    });
  }

  if (extras.length === 0) {
    return userCommands;
  }

  return [...userCommands, ...extras];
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

export function filterInstalledPlugins(
  installed: readonly InstalledPluginRecord[],
  filter: { query: string; scope: InstalledScopeFilter },
): InstalledPluginRecord[] {
  const q = filter.query.trim().toLowerCase();
  return installed.filter((plugin) => {
    if (filter.scope !== "all" && plugin.scope !== filter.scope) {
      return false;
    }
    if (!q) return true;
    const { manifest } = plugin;
    if (
      manifest.name.toLowerCase().includes(q) ||
      manifest.id.toLowerCase().includes(q) ||
      manifest.description.toLowerCase().includes(q) ||
      (manifest.author ?? "").toLowerCase().includes(q) ||
      (manifest.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
    ) {
      return true;
    }
    if (
      (manifest.contributes.slashCommands ?? []).some(
        (cmd) =>
          cmd.trigger.toLowerCase().includes(q) ||
          cmd.label.toLowerCase().includes(q) ||
          cmd.description.toLowerCase().includes(q),
      )
    ) {
      return true;
    }
    if (
      (manifest.contributes.skills ?? []).some(
        (skill) =>
          skill.name.toLowerCase().includes(q) ||
          (skill.description ?? "").toLowerCase().includes(q),
      )
    ) {
      return true;
    }
    if (
      (manifest.contributes.mcpServers ?? []).some(
        (server) =>
          server.name.toLowerCase().includes(q) ||
          server.id.toLowerCase().includes(q) ||
          (server.description ?? "").toLowerCase().includes(q),
      )
    ) {
      return true;
    }
    if (
      (manifest.contributes.agentAdapters ?? []).some(
        (adapter) =>
          adapter.name.toLowerCase().includes(q) ||
          adapter.id.toLowerCase().includes(q) ||
          adapter.protocol.toLowerCase().includes(q),
      )
    ) {
      return true;
    }
    return false;
  });
}

export function filterMarketplaceEntries(
  entries: readonly PluginMarketplaceEntry[],
  filter: { query: string; extensionPoint: MarketplaceExtensionFilter },
): PluginMarketplaceEntry[] {
  const q = filter.query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (
      filter.extensionPoint !== "all" &&
      !entry.extensionPoints.includes(filter.extensionPoint)
    ) {
      return false;
    }
    if (!q) return true;
    return (
      entry.name.toLowerCase().includes(q) ||
      entry.id.toLowerCase().includes(q) ||
      entry.description.toLowerCase().includes(q) ||
      (entry.author ?? "").toLowerCase().includes(q) ||
      (entry.registryName ?? "").toLowerCase().includes(q) ||
      entry.tags.some((tag) => tag.toLowerCase().includes(q)) ||
      (PLUGIN_CATEGORY_LABELS[entry.category] ?? "").toLowerCase().includes(q)
    );
  });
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
