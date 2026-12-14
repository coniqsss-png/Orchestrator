import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  canonicalizePluginRegistryUrl,
  createPluginManifestTemplate,
  DEFAULT_MAX_PLUGIN_RULE_CHARS,
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  getPluginExtensionPoints,
  isIpLiteralHost,
  isLoopbackHost,
  isLoopbackPluginUrl,
  isPrivateOrRestrictedHost,
  isSafePluginUrl,
  isSafeRelativePluginPath,
  MAX_MARKETPLACE_FILE_CHARS,
  MAX_MARKETPLACE_FILES_PER_PLUGIN,
  MAX_MARKETPLACE_TOTAL_FILES_CHARS,
  MAX_REMOTE_REGISTRY_BYTES,
  parseRemoteRegistryPayload,
  PLUGIN_ID_REGEX,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  validatePluginManifest,
  type ActivatedSkillRecord,
  type CreateLocalPluginInput,
  type DeclaredExternalAdapterRecord,
  type ExportPluginBundleInput,
  type ExportPluginBundleResult,
  type ExternalPluginAdapterBridge,
  type ExternalPluginAdapterFactory,
  type ExternalPluginHostContext,
  type InstalledPluginRecord,
  type PluginExternalAdapterProtocol,
  type PluginLibrarySnapshot,
  type PluginLoadError,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginMarketplaceFile,
  type PluginMcpServerStatus,
  type PluginRegistryConfig,
  type PluginRuleBudget,
  type PluginScope,
  type PluginSettingsMap,
  type PluginSettingValue,
  type PluginSkillContribution,
  type PluginSlashCommandItem,
  type PluginSourceKind,
  type ProbeExternalAdapterInput,
  type ProbeExternalAdapterResult,
  type ReadPluginEditableSourceInput,
  type ReadPluginEditableSourceResult,
  type ResolveActiveRulesResult,
} from "../../shared/pluginSdk";
import { createDefaultSlashCommands, type AgentId, type SlashCommand } from "../../shared/types";
import { expandHomePath, findInPath, isExecutableFile } from "../agents/types";
import { isPathInsideOrEqual, tryRealpath } from "../security/workspaceAccess";
import type { LocalStore } from "../store/LocalStore";
import { getBuiltinMarketplaceEntries } from "./builtinMarketplace";

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_SKILL_FILE_BYTES = 64 * 1024;
const MAX_PLUGIN_RULE_BLOCK_TOTAL_CHARS = DEFAULT_MAX_PLUGIN_RULE_CHARS;
const MAX_SCAN_DIRS_PER_ROOT = 200;
const MAX_SCAN_CACHE_ROOTS = 32;
export const MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS = 360;
const MAX_IMPORT_DEPTH = 6;
const MAX_IMPORT_FILES = 200;
const MAX_IMPORT_SINGLE_FILE_BYTES = 1024 * 1024;
const MAX_IMPORT_TOTAL_BYTES = 5 * 1024 * 1024;
const DEFAULT_REMOTE_FETCH_TIMEOUT_MS = 8_000;
const ADAPTER_PROBE_TIMEOUT_MS = 5_000;
const MAX_REMOTE_REDIRECTS = 3;
const MAX_SETTING_STRING_CHARS = 4_096;
export const MAX_PLUGIN_REGISTRIES = 20;
const MAX_CONCURRENT_REGISTRY_REFRESHES = 3;

export type PluginDnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family?: number }>>;

const SUPPORTED_EXTERNAL_PROTOCOLS = new Set<PluginExternalAdapterProtocol>([
  "cli-ndjson",
  "http-bridge",
  "mcp-agent",
]);

export interface PluginServiceOptions {
  /** Override managed global plugins directory (defaults to `<ORCHESTRATOR_DATA_DIR or ~/.orchestrator>/plugins`). */
  globalPluginsDir?: string;
  /** Optional custom fetch implementation (for tests or proxies). */
  fetchImpl?: typeof fetch;
  /** Optional DNS lookup resolver used to verify remote host A/AAAA records against DNS rebinding. */
  dnsLookupImpl?: PluginDnsLookupFn;
  /** Fetch timeout in ms for remote registries (default 8000). */
  remoteFetchTimeoutMs?: number;
}

export interface ActiveRuleBlocksOptions {
  /** User/run prompt text used to activate matching "on-demand" skills. */
  promptText?: string;
  /** Maximum injected plugin rule characters (default 6000). */
  maxTotalChars?: number;
  /** When true, emit ONLY prompt-matched "on-demand" skills (used on resumed native sessions to avoid re-injecting always-on rules). */
  onDemandOnly?: boolean;
}

export interface ResolveActiveRulesOptions extends ActiveRuleBlocksOptions {
  /** Optional active workspace path (resolves workspace plugins overriding global plugins). */
  workspacePath?: string | null;
  /** Optional target agent ID used to filter agent-scoped skills. */
  agentId?: AgentId;
}

interface ScannedPluginSkillMetrics {
  allSkillChars: number;
  allSkillBlockCount: number;
  anyPopulatedSkillCount: number;
  alwaysSkillBlocks: string[];
  alwaysSkillChars: number;
  alwaysPopulatedSkillCount: number;
  declaredSkillCount: number;
  skillWarnings: string[];
}

interface ScannedRootResult {
  plugins: InstalledPluginRecord[];
  errors: PluginLoadError[];
  alwaysRuleBlocksByKey: Map<string, string[]>;
  skillMetricsByKey: Map<string, ScannedPluginSkillMetrics>;
  skillFileContentsByKey: Map<string, string>;
}

interface ScanAllResult {
  installed: InstalledPluginRecord[];
  active: InstalledPluginRecord[];
  loadErrors: PluginLoadError[];
  alwaysRuleBlocksByKey: Map<string, string[]>;
  skillMetricsByKey: Map<string, ScannedPluginSkillMetrics>;
  skillFileContentsByKey: Map<string, string>;
}

interface TrackedPathStamp {
  path: string;
  exists: boolean;
  isSymlink: boolean;
  isFile: boolean;
  isDirectory: boolean;
  size: bigint;
  ino: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  targetSize?: bigint;
  targetIno?: bigint;
  targetMtimeNs?: bigint;
  targetCtimeNs?: bigint;
}

interface CachedRootScan {
  rootRealDir: string;
  scope: PluginScope;
  storePluginStateVersion: number;
  rootMtimeNs: bigint;
  rootCtimeNs: bigint;
  entryNames: string[];
  trackedPaths: TrackedPathStamp[];
  result: ScannedRootResult;
}

function slimMarketplaceFilesForSnapshot(
  files: readonly PluginMarketplaceFile[] | undefined,
): PluginMarketplaceFile[] | undefined {
  if (!files) return undefined;
  return files.map((file) => {
    if (file.content.length <= MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS) {
      return { relativePath: file.relativePath, content: file.content };
    }
    return {
      relativePath: file.relativePath,
      content: file.content.slice(0, MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS).trimEnd(),
    };
  });
}

function snapshotPathStamp(targetPath: string): TrackedPathStamp {
  try {
    const lstat = fs.lstatSync(targetPath, { bigint: true });
    const stamp: TrackedPathStamp = {
      path: targetPath,
      exists: true,
      isSymlink: lstat.isSymbolicLink(),
      isFile: lstat.isFile(),
      isDirectory: lstat.isDirectory(),
      size: lstat.size,
      ino: lstat.ino,
      mtimeNs: lstat.mtimeNs,
      ctimeNs: lstat.ctimeNs,
    };
    if (stamp.isSymlink) {
      try {
        const targetStat = fs.statSync(targetPath, { bigint: true });
        stamp.targetSize = targetStat.size;
        stamp.targetIno = targetStat.ino;
        stamp.targetMtimeNs = targetStat.mtimeNs;
        stamp.targetCtimeNs = targetStat.ctimeNs;
      } catch {
        // broken symlink target
      }
    }
    return stamp;
  } catch {
    return {
      path: targetPath,
      exists: false,
      isSymlink: false,
      isFile: false,
      isDirectory: false,
      size: 0n,
      ino: 0n,
      mtimeNs: 0n,
      ctimeNs: 0n,
    };
  }
}

function arePathStampsEqual(a: TrackedPathStamp, b: TrackedPathStamp): boolean {
  return (
    a.exists === b.exists &&
    a.isSymlink === b.isSymlink &&
    a.isFile === b.isFile &&
    a.isDirectory === b.isDirectory &&
    a.size === b.size &&
    a.ino === b.ino &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.targetSize === b.targetSize &&
    a.targetIno === b.targetIno &&
    a.targetMtimeNs === b.targetMtimeNs &&
    a.targetCtimeNs === b.targetCtimeNs
  );
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function pathExistsIncludingSymlink(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isValidPluginId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    PLUGIN_ID_REGEX.test(value) &&
    !value.includes("..") &&
    !FORBIDDEN_PLUGIN_OBJECT_KEYS.has(value)
  );
}

function readContainedRegularFileUtf8(
  rootRealDir: string,
  relPath: string,
  maxBytes: number,
): { ok: true; content: string } | { ok: false; error: string } {
  const candidate = path.resolve(rootRealDir, relPath);
  if (!isPathInsideOrEqual(candidate, rootRealDir) || candidate === rootRealDir) {
    return { ok: false, error: `路径越界：${relPath}` };
  }

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(candidate);
  } catch {
    return { ok: false, error: `文件不存在：${relPath}` };
  }

  const realCandidate = tryRealpath(candidate);
  if (!realCandidate || !isPathInsideOrEqual(realCandidate, rootRealDir)) {
    return { ok: false, error: `安全限制：文件通过软链接逃逸插件目录（${relPath}）` };
  }
  if (lstat.isSymbolicLink()) {
    // Even if a symlink targets inside the plugin dir, verify target is a regular file.
    try {
      const targetStat = fs.statSync(realCandidate);
      if (!targetStat.isFile()) {
        return { ok: false, error: `目标不是常规文件：${relPath}` };
      }
    } catch {
      return { ok: false, error: `软链接目标不可读：${relPath}` };
    }
  } else if (!lstat.isFile()) {
    return { ok: false, error: `目标不是常规文件：${relPath}` };
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(realCandidate, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      return { ok: false, error: `目标不是常规文件：${relPath}` };
    }
    if (stat.size > maxBytes) {
      return {
        ok: false,
        error: `文件体积超过上限（${maxBytes} 字节）：${relPath}`,
      };
    }
    const buf = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buf.length) {
      const n = fs.readSync(fd, buf, offset, buf.length - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    if (offset > maxBytes) {
      return {
        ok: false,
        error: `文件体积超过上限（${maxBytes} 字节）：${relPath}`,
      };
    }
    return { ok: true, content: buf.subarray(0, offset).toString("utf8") };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : `读取文件失败：${relPath}`,
    };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function buildDefaultSettingsForManifest(manifest: PluginManifest): PluginSettingsMap {
  const defaults: PluginSettingsMap = {};
  if (!manifest.settingsSchema) return defaults;
  for (const field of manifest.settingsSchema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    if (field.defaultValue !== undefined && field.type !== "secret") {
      defaults[field.key] = field.defaultValue;
    }
  }
  return defaults;
}

function isNonEmptySettingValue(value: PluginSettingValue | undefined): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "boolean";
}

function computeMcpStatuses(
  manifest: PluginManifest,
  settings: PluginSettingsMap,
): PluginMcpServerStatus[] {
  const servers = manifest.contributes.mcpServers;
  if (!servers || servers.length === 0) return [];
  return servers.map((server) => {
    const requiredKeys = server.envKeys ?? [];
    const missingKeys = requiredKeys.filter(
      (key) => !hasOwn(settings, key) || !isNonEmptySettingValue(settings[key]),
    );
    return {
      pluginId: manifest.id,
      pluginName: manifest.name,
      server: structuredClone(server),
      configured: missingKeys.length === 0,
      missingKeys,
    };
  });
}

function formatNonSecretPluginSettingsLines(
  manifest: PluginManifest,
  settings: PluginSettingsMap,
): string[] {
  const schema = manifest.settingsSchema ?? [];
  if (schema.length === 0) return [];
  const lines: string[] = [];

  for (const field of schema) {
    // CRITICAL SECURITY INVARIANT: secret fields must NEVER enter prompt or rule blocks.
    if (field.type === "secret") continue;
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;

    const value = hasOwn(settings, field.key) ? settings[field.key] : field.defaultValue;
    if (value === undefined || value === null) continue;

    let formatted: string;
    if (field.type === "boolean") {
      if (typeof value !== "boolean") continue;
      formatted = value ? "开启" : "关闭";
    } else if (field.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      formatted = String(value);
    } else if (field.type === "select") {
      if (typeof value !== "string" || !value.trim()) continue;
      const trimmed = value.trim();
      const option = field.options?.find((opt) => opt.value === trimmed);
      formatted = option ? `${option.label} (${option.value})` : trimmed;
    } else {
      if (typeof value !== "string") continue;
      const cleaned = value.replace(/[\r\n]+/g, " ").trim();
      if (!cleaned) continue;
      formatted = cleaned.length > 240 ? `${cleaned.slice(0, 239)}…` : cleaned;
    }

    lines.push(`- ${field.label}: ${formatted}`);
  }

  return lines;
}

// Use the same formatting for the budget preview and the actual prompt. A
// single-skill plugin often repeats its name in the manifest and file heading.
function formatSkillBlock(pluginName: string, skillName: string, body: string) {
  const title = pluginName === skillName ? pluginName : `${pluginName} · ${skillName}`;
  const heading = `# ${skillName}\n\n`;
  return {
    header: `[Plugin: ${title}]`,
    body: body.startsWith(heading) ? body.slice(heading.length) : body,
  };
}

const DEFAULT_SLASH_COMMANDS = createDefaultSlashCommands();

// Composer inserts a single template at the start of the prompt. Compare the
// complete text, including repeated @model placeholders, never just its title.
function expandedTemplateLength(prompt: string, rawTemplate: string): number {
  const template = rawTemplate.trim().toLowerCase().replace(/\s+/g, " ");
  if (prompt.startsWith(template)) {
    // A short custom template such as "test" must not match "testing".
    if (/[a-z0-9_]$/.test(template) && /[a-z0-9_]/.test(prompt[template.length] ?? "")) return 0;
    return template.length;
  }
  if (!template.includes("{{") || !prompt.includes("@")) return 0;

  // Use literal delimiters, avoiding a backtracking regex built from plugin data.
  const parts = template.split(/(\{\{(?:first|second)\}\})/);
  if (!prompt.startsWith(parts[0]) || parts.length === 1) return 0;
  // An arbitrary @mention is insufficient evidence for a placeholder-only template.
  if (!parts.some((part, index) => index % 2 === 0 && part.trim())) return 0;
  const handles = new Map<string, string>();
  let offset = parts[0].length;
  for (let i = 1; i < parts.length; i += 2) {
    if (prompt[offset] !== "@") return 0;
    const next = parts[i + 1];
    const delimiter = next || (i + 2 < parts.length ? "@" : " ");
    let end = prompt.indexOf(delimiter, offset + 1);
    if (end < 0) {
      if (next || i + 2 < parts.length) return 0;
      end = prompt.length;
    }
    const handle = prompt.slice(offset + 1, end);
    if (!handle || /[\s@]/.test(handle)) return 0;
    const previous = handles.get(parts[i]);
    if (previous && previous !== handle) return 0;
    handles.set(parts[i], handle);
    offset = end + next.length;
  }
  return offset;
}

function parseSkillPrompt(
  active: InstalledPluginRecord[],
  hostCommands: readonly SlashCommand[],
  promptText?: string,
) {
  const commands = new Map<string, { order: number; owner?: string }>();
  const prompt = promptText?.trim().toLowerCase().replace(/\s+/g, " ");
  if (!prompt) return { commands, keywordText: "" };

  const known = new Set<string>();
  const overrides = new Set<string>();
  let expanded: { trigger: string; owner?: string } | undefined;
  let prefixLength = 0;
  // Composer lists saved commands before plugin commands. A user can edit a
  // built-in in place, retaining its id and builtin flag but changing its intent.
  for (const cmd of hostCommands) {
    const trigger = cmd.trigger.trim().replace(/^\/+/, "").toLowerCase();
    known.add(trigger);
    const original = DEFAULT_SLASH_COMMANDS.find((item) => item.trigger === trigger);
    if (!cmd.builtin || original?.id !== cmd.id || original.template.trim() !== cmd.template.trim()) {
      overrides.add(trigger);
    }
    const length = expandedTemplateLength(prompt, cmd.template);
    if (length > prefixLength) {
      expanded = { trigger };
      prefixLength = length;
    }
  }
  const menuTriggers = new Set(known);
  for (const { manifest } of active) {
    for (const { trigger, template } of manifest.contributes.slashCommands ?? []) {
      if (menuTriggers.has(trigger)) continue;
      menuTriggers.add(trigger);
      known.add(trigger);
      const length = expandedTemplateLength(prompt, template);
      if (length > prefixLength) {
        expanded = { trigger, owner: manifest.id };
        prefixLength = length;
      }
    }
    // Older plugins may bind /aliases without contributing a menu command.
    for (const skill of manifest.contributes.skills ?? []) {
      for (const trigger of skill.slashTriggers ?? []) known.add(trigger);
    }
  }

  // Host commands can bind skills via slashTriggers, without a second menu entry.
  // A personal command masks its template and suppresses same-name bindings.
  if (expanded && !overrides.has(expanded.trigger)) {
    commands.set(expanded.trigger, { order: 0, owner: expanded.owner });
  }
  // Ignore command examples, but keep diagnostic text inside code blocks.
  const slash = /(^|[^a-z0-9_./:-])\/([a-z0-9][a-z0-9_-]{0,63})(?=$|[^a-z0-9_/-])/g;
  const input = prompt.slice(prefixLength);
  const documenting = /\breadme\b|文档|示例|使用说明/.test(input);
  const userText = input.replace(/```.*?```|~~~.*?~~~|`[^`]+`/g, (code) => {
    if (/^`[^`]+ --(?:version|help)`$/.test(code)) return " ";
    if (documenting && /^`[\w.-]+ [^`]+`$/.test(code)) return " ";
    return code.replace(slash, "$1 ");
  });
  // Neither the slug of a selected command nor a negated one is a keyword.
  const keywordText = userText.replace(
    slash,
    (match, before: string, trigger: string, offset: number) => {
      if (!known.has(trigger)) return match;
      if (!overrides.has(trigger) && !isExcluded(userText, offset + before.length)) {
        commands.set(trigger, { order: commands.get(trigger)?.order ?? commands.size });
      }
      return before + " ";
    },
  );
  return { commands, keywordText };
}

// Match a direct exclusion and at most one preceding list item. Stop at a
// clause break so "别动状态机和单元测试，检查日志脱敏" still activates the last skill.
const ZH_ACTION = "(?:改动?|修改|更改|动|碰|调整|重构|添加|新增|补充?|写|跑|做|运行|执行|调用|使用|用)";
const EXCLUDE_ZH = new RegExp(
  // A bare 别 in the middle of a word (e.g. 识别状态机) is not a negative.
  `(?:(?:不要|勿|无需|无须|不需要|不用|不必) *${ZH_ACTION}?|别 *${ZH_ACTION}|(?:^|[ ，。；请也先但])别) *` +
  "(?:当前|已有|现有|原有|这个)?的? *(?:/?[\u4e00-\u9fffa-z0-9_-]{1,12} *(?:和|或|与|、) *)?$",
);
const EXCLUDE_EN = new RegExp(
  "\\b(?:(?:do not|don['’]t|never|no need to) (?:touch|change|edit|modify|update|refactor|add|write|run|use|invoke|do)|no need for) " +
  "(?:(?:/?[a-z0-9_-]+ ){1,4}(?:and|or) )?(?:(?:the|any|our|this|current|existing) ){0,2}$",
);

function isExcluded(text: string, offset: number): boolean {
  const before = text.slice(Math.max(0, offset - 64), offset).replace(/["'“‘「*`]+$/, "");
  return EXCLUDE_ZH.test(before) || EXCLUDE_EN.test(before);
}

function promptMatchesKeyword(promptLower: string, rawKeyword: string): boolean {
  const kw = rawKeyword.trim().toLowerCase();
  if (!kw) return false;
  for (let i = promptLower.indexOf(kw); i >= 0; i = promptLower.indexOf(kw, i + 1)) {
    const left = promptLower[i - 1] ?? "";
    const right = promptLower[i + kw.length] ?? "";
    // A directory or file in a compiler location (src/i18n/index.ts) isn't a request.
    if (/[\\/]/.test(left) && /[\\/.]/.test(right)) continue;
    // Keep ASCII identifier boundaries while allowing mixed Chinese and English.
    if (/^[a-z0-9]/.test(kw) && /[a-z0-9_]/.test(left)) continue;
    if (/[a-z0-9]$/.test(kw) && /[a-z0-9_]/.test(right)) continue;
    // A version lookup ends at the version token. Keep "Playwright 版本兼容问题".
    if (/^[a-z0-9_.-]+$/.test(kw) &&
        /^ *(?:版本号?|--version|version)[?？。.!]*$/.test(promptLower.slice(i + kw.length))) continue;
    if (!isExcluded(promptLower, i)) return true;
  }
  return false;
}

function computeActiveRuleBudget(
  active: InstalledPluginRecord[],
  alwaysRuleBlocksByKey: Map<string, string[]>,
  maxTotalChars: number,
): PluginRuleBudget {
  const cap = Math.max(256, Math.floor(maxTotalChars));
  let activeAlwaysChars = 0;
  let activeOnDemandCount = 0;
  let usedChars = 0;
  let totalBlocks = 0;
  let capReached = false;
  const truncatedPluginIds: string[] = [];
  const truncatedSet = new Set<string>();

  for (const plugin of active) {
    for (const skill of plugin.manifest.contributes.skills ?? []) {
      if (skill.activation === "on-demand") {
        activeOnDemandCount += 1;
      }
    }
    const pluginKey = `${plugin.scope}:${plugin.id}`;
    const pluginBlocks = alwaysRuleBlocksByKey.get(pluginKey) ?? [];
    for (const block of pluginBlocks) {
      const sep = totalBlocks > 0 ? 2 : 0;
      activeAlwaysChars += sep + block.length;
      totalBlocks += 1;

      if (capReached) {
        if (!truncatedSet.has(plugin.id)) {
          truncatedSet.add(plugin.id);
          truncatedPluginIds.push(plugin.id);
        }
      } else if (usedChars + sep + block.length <= cap) {
        usedChars += sep + block.length;
      } else {
        capReached = true;
        usedChars = cap;
        if (!truncatedSet.has(plugin.id)) {
          truncatedSet.add(plugin.id);
          truncatedPluginIds.push(plugin.id);
        }
      }
    }
  }

  return {
    activeAlwaysChars,
    activeOnDemandCount,
    maxTotalChars: cap,
    truncatedPluginIds,
  };
}

function sanitizeSettingsAgainstSchema(
  manifest: PluginManifest,
  incoming: PluginSettingsMap,
  existing: PluginSettingsMap,
): PluginSettingsMap {
  const schema = manifest.settingsSchema ?? [];
  if (schema.length === 0) return {};
  const next: PluginSettingsMap = { ...buildDefaultSettingsForManifest(manifest) };

  // Preserve valid existing own values; invalid incoming types leave the previous valid value intact.
  for (const field of schema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    if (hasOwn(existing, field.key)) {
      const prevVal = existing[field.key];
      if (
        typeof prevVal === "string" ||
        typeof prevVal === "boolean" ||
        (typeof prevVal === "number" && Number.isFinite(prevVal))
      ) {
        next[field.key] = prevVal;
      }
    }
  }

  for (const field of schema) {
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
    if (!hasOwn(incoming, field.key)) continue;
    const rawVal = incoming[field.key];
    if (rawVal === undefined || rawVal === null) {
      delete next[field.key];
      continue;
    }
    if (field.type === "boolean") {
      if (typeof rawVal === "boolean") {
        next[field.key] = rawVal;
      }
      continue;
    }
    if (field.type === "number") {
      if (typeof rawVal === "string") {
        const trimmedNum = rawVal.trim();
        if (!trimmedNum) {
          delete next[field.key];
          continue;
        }
        const parsedNum = Number(trimmedNum);
        if (Number.isFinite(parsedNum)) {
          next[field.key] = parsedNum;
        }
      } else if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
        next[field.key] = rawVal;
      }
      continue;
    }
    if (typeof rawVal !== "string") continue;
    const trimmed = rawVal.trim();
    if (!trimmed) {
      delete next[field.key];
      continue;
    }
    const bounded = trimmed.slice(0, MAX_SETTING_STRING_CHARS);
    if (field.type === "select" && field.options && field.options.length > 0) {
      if (field.options.some((opt) => opt.value === bounded)) {
        next[field.key] = bounded;
      }
      continue;
    }
    next[field.key] = bounded;
  }

  return next;
}

function collectSafeDirectoryTree(
  sourceRootReal: string,
): { ok: true; files: Array<{ relPath: string; sourcePath: string; size: number }> } | {
  ok: false;
  error: string;
} {
  const collected: Array<{ relPath: string; sourcePath: string; size: number }> = [];
  let totalBytes = 0;

  const walk = (currentDir: string, relPrefix: string, depth: number): string | null => {
    if (depth > MAX_IMPORT_DEPTH) {
      return `插件目录嵌套层级超过限制（最大 ${MAX_IMPORT_DEPTH} 层）。`;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (error) {
      return `无法读取插件目录：${error instanceof Error ? error.message : String(error)}`;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(fullPath);
      } catch {
        return `无法读取文件元数据：${relPath}`;
      }

      if (lstat.isSymbolicLink()) {
        return `安全限制：插件目录包含符号链接（${relPath}），已拒绝导入。`;
      }
      if (lstat.isDirectory()) {
        const subErr = walk(fullPath, relPath, depth + 1);
        if (subErr) return subErr;
        continue;
      }
      if (!lstat.isFile()) {
        return `安全限制：插件目录包含不支持的特殊文件类型（${relPath}）。`;
      }
      if (collected.length >= MAX_IMPORT_FILES) {
        return `插件目录文件数量超过上限（最多 ${MAX_IMPORT_FILES} 个文件）。`;
      }
      if (lstat.size > MAX_IMPORT_SINGLE_FILE_BYTES) {
        return `插件文件 ${relPath} 体积超过单文件上限（1 MiB）。`;
      }
      totalBytes += lstat.size;
      if (totalBytes > MAX_IMPORT_TOTAL_BYTES) {
        return `插件目录总大小超过上限（5 MiB）。`;
      }
      collected.push({ relPath, sourcePath: fullPath, size: lstat.size });
    }
    return null;
  };

  const err = walk(sourceRootReal, "", 0);
  if (err) return { ok: false, error: err };
  return { ok: true, files: collected };
}

function computePluginRuleCharTotals(
  manifest: PluginManifest,
  settings: PluginSettingsMap,
  metrics: ScannedPluginSkillMetrics,
): {
  ruleCharCount: number;
  alwaysRuleCharCount: number;
  alwaysRuleBlocks: string[];
} {
  let ruleCharCount = metrics.allSkillChars;
  let allRuleBlockCount = metrics.allSkillBlockCount;
  let alwaysRuleCharCount = metrics.alwaysSkillChars;
  const alwaysRuleBlocks = [...metrics.alwaysSkillBlocks];

  // Skill-less plugins (declaredSkillCount === 0, e.g. MCP/adapter/slash-only packs)
  // must NOT count non-skill settings toward rule budgets or inject `[Plugin: ... · 偏好设置]`.
  if (metrics.declaredSkillCount > 0 && metrics.anyPopulatedSkillCount > 0) {
    const settingLines = formatNonSecretPluginSettingsLines(manifest, settings);
    if (settingLines.length > 0) {
      const settingsBlock = `[Plugin: ${manifest.name} · 偏好设置]\n${settingLines.join("\n")}`;
      ruleCharCount += (allRuleBlockCount > 0 ? 2 : 0) + settingsBlock.length;
      allRuleBlockCount += 1;
      if (metrics.alwaysPopulatedSkillCount > 0) {
        alwaysRuleCharCount += (alwaysRuleBlocks.length > 0 ? 2 : 0) + settingsBlock.length;
        alwaysRuleBlocks.push(settingsBlock);
      }
    }
  }

  return { ruleCharCount, alwaysRuleCharCount, alwaysRuleBlocks };
}

function validateAndNormalizePluginFiles(
  rawFiles: unknown,
): { ok: true; files: PluginMarketplaceFile[] } | { ok: false; error: string } {
  if (rawFiles === undefined) {
    return { ok: true, files: [] };
  }
  if (!Array.isArray(rawFiles)) {
    return { ok: false, error: "插件资源文件列表必须是数组。" };
  }
  if (rawFiles.length > MAX_MARKETPLACE_FILES_PER_PLUGIN) {
    return {
      ok: false,
      error: `插件资源文件数量超过上限（最多 ${MAX_MARKETPLACE_FILES_PER_PLUGIN} 个）。`,
    };
  }
  const normalized: PluginMarketplaceFile[] = [];
  const seenLower = new Set<string>();
  let totalChars = 0;

  for (const item of rawFiles) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "插件资源文件项必须是对象。" };
    }
    const candidate = item as Record<string, unknown>;
    if (!isSafeRelativePluginPath(candidate.relativePath, [".md", ".txt", ".json"])) {
      return {
        ok: false,
        error: `非法插件资源路径（仅允许安全相对 .md/.txt/.json 路径）：${String(candidate.relativePath)}`,
      };
    }
    if (typeof candidate.content !== "string") {
      return {
        ok: false,
        error: `插件资源文件内容必须为字符串：${candidate.relativePath}`,
      };
    }
    if (candidate.content.includes("\0")) {
      return {
        ok: false,
        error: `安全限制：插件资源文件不能包含空字节：${candidate.relativePath}`,
      };
    }
    if (candidate.content.length > MAX_MARKETPLACE_FILE_CHARS) {
      return {
        ok: false,
        error: `插件资源文件超过单文件长度上限（${MAX_MARKETPLACE_FILE_CHARS} 字符）：${candidate.relativePath}`,
      };
    }
    const relTrimmed = candidate.relativePath.trim();
    const relLower = relTrimmed.toLowerCase();
    if (relLower === PLUGIN_MANIFEST_FILENAME.toLowerCase()) {
      return {
        ok: false,
        error: `安全限制：插件资源文件禁止覆盖 ${PLUGIN_MANIFEST_FILENAME}`,
      };
    }
    if (seenLower.has(relLower)) continue;
    seenLower.add(relLower);

    totalChars += candidate.content.length;
    if (totalChars > MAX_MARKETPLACE_TOTAL_FILES_CHARS) {
      return {
        ok: false,
        error: `插件资源文件总大小超过上限（${MAX_MARKETPLACE_TOTAL_FILES_CHARS} 字符）。`,
      };
    }
    normalized.push({ relativePath: relTrimmed, content: candidate.content });
  }

  return { ok: true, files: normalized };
}

function swapStagedDir(stagingDir: string, destDir: string): void {
  const backupDir = pathExistsIncludingSymlink(destDir)
    ? path.join(
        path.dirname(destDir),
        `.backup-${path.basename(destDir)}-${randomUUID().slice(0, 8)}`,
      )
    : null;
  try {
    if (backupDir) {
      fs.renameSync(destDir, backupDir);
    }
    fs.renameSync(stagingDir, destDir);
    if (backupDir) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (error) {
    // Roll back backup if swap failed
    if (
      backupDir &&
      pathExistsIncludingSymlink(backupDir) &&
      !pathExistsIncludingSymlink(destDir)
    ) {
      try {
        fs.renameSync(backupDir, destDir);
      } catch {
        // ignore rollback error
      }
    }
    throw error;
  } finally {
    if (pathExistsIncludingSymlink(stagingDir)) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export class PluginService {
  private readonly store: LocalStore;
  private readonly globalPluginsDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly dnsLookupImpl: PluginDnsLookupFn | null;
  private readonly remoteFetchTimeoutMs: number;
  private readonly remoteEntriesByRegistryId = new Map<string, PluginMarketplaceEntry[]>();
  private readonly externalAdapterFactories = new Map<string, ExternalPluginAdapterFactory>();
  private readonly listeners = new Set<(workspacePath: string | null) => void>();
  private readonly rootScanCache = new Map<string, CachedRootScan>();
  private cachedBuiltinEntries: readonly PluginMarketplaceEntry[] | null = null;
  private cachedSlimBuiltinEntries: readonly PluginMarketplaceEntry[] | null = null;
  private readonly cachedManifestTemplate = createPluginManifestTemplate();

  constructor(store: LocalStore, options?: PluginServiceOptions) {
    this.store = store;
    const envDataDir = process.env.ORCHESTRATOR_DATA_DIR?.trim();
    this.globalPluginsDir = options?.globalPluginsDir
      ? path.resolve(options.globalPluginsDir)
      : envDataDir
        ? path.join(path.resolve(envDataDir), "plugins")
        : path.join(os.homedir(), ".orchestrator", "plugins");
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    // In production (default fetch), always verify remote DNS records via OS lookup to block DNS rebinding.
    // When tests supply a custom mock `fetchImpl` without `dnsLookupImpl`, skip live OS DNS unless explicitly injected.
    this.dnsLookupImpl =
      options?.dnsLookupImpl ??
      (options?.fetchImpl
        ? null
        : async (hostname: string) => dns.lookup(hostname, { all: true, verbatim: true }));
    this.remoteFetchTimeoutMs =
      typeof options?.remoteFetchTimeoutMs === "number" &&
      Number.isFinite(options.remoteFetchTimeoutMs) &&
      options.remoteFetchTimeoutMs >= 100
        ? Math.floor(options.remoteFetchTimeoutMs)
        : DEFAULT_REMOTE_FETCH_TIMEOUT_MS;
  }

  getGlobalPluginsDir(): string {
    return this.globalPluginsDir;
  }

  getWorkspacePluginsDir(workspacePath?: string | null): string | null {
    if (!workspacePath || typeof workspacePath !== "string" || !workspacePath.trim()) {
      return null;
    }
    return path.join(path.resolve(workspacePath.trim()), ".orchestrator", "plugins");
  }

  subscribe(listener: (workspacePath: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyUpdated(workspacePath?: string | null): void {
    const normalized = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    for (const listener of this.listeners) {
      try {
        listener(normalized);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  /**
   * Resolves and verifies that a workspace `.orchestrator/plugins` directory (and its `.orchestrator`
   * parent if present) does NOT traverse an escaping symlink outside the workspace root.
   */
  private resolveSafeWorkspacePluginsDir(
    workspacePath: string,
    createIfMissing: boolean,
  ): { ok: true; dir: string; realDir: string } | { ok: false; error: string } {
    const resolvedWs = path.resolve(workspacePath);
    const realWs = tryRealpath(resolvedWs);
    if (!realWs) {
      return { ok: false, error: "工作区目录不存在。" };
    }
    try {
      if (!fs.statSync(realWs).isDirectory()) {
        return { ok: false, error: "工作区路径不是有效目录。" };
      }
    } catch {
      return { ok: false, error: "无法访问工作区目录。" };
    }

    const orchestratorDir = path.join(realWs, ".orchestrator");
    const pluginsDir = path.join(orchestratorDir, "plugins");

    if (fs.existsSync(orchestratorDir)) {
      const realOrch = tryRealpath(orchestratorDir);
      if (!realOrch || !isPathInsideOrEqual(realOrch, realWs)) {
        return { ok: false, error: "安全限制：.orchestrator 目录指向工作区外路径。" };
      }
      try {
        if (!fs.statSync(realOrch).isDirectory()) {
          return { ok: false, error: ".orchestrator 不是目录。" };
        }
      } catch {
        return { ok: false, error: "无法访问 .orchestrator 目录。" };
      }
    } else if (createIfMissing) {
      fs.mkdirSync(orchestratorDir, { recursive: true });
    } else {
      return { ok: false, error: "工作区插件目录尚不存在。" };
    }

    if (fs.existsSync(pluginsDir)) {
      const realPlugins = tryRealpath(pluginsDir);
      if (!realPlugins || !isPathInsideOrEqual(realPlugins, realWs)) {
        return { ok: false, error: "安全限制：.orchestrator/plugins 指向工作区外路径。" };
      }
      try {
        if (!fs.statSync(realPlugins).isDirectory()) {
          return { ok: false, error: ".orchestrator/plugins 不是目录。" };
        }
      } catch {
        return { ok: false, error: "无法访问 .orchestrator/plugins 目录。" };
      }
      return { ok: true, dir: pluginsDir, realDir: realPlugins };
    }

    if (!createIfMissing) {
      return { ok: false, error: "工作区插件目录尚不存在。" };
    }
    fs.mkdirSync(pluginsDir, { recursive: true });
    const realPlugins = tryRealpath(pluginsDir);
    if (!realPlugins || !isPathInsideOrEqual(realPlugins, realWs)) {
      return { ok: false, error: "安全限制：创建的工作区插件目录越界。" };
    }
    return { ok: true, dir: pluginsDir, realDir: realPlugins };
  }

  private resolveSafeGlobalPluginsDir(
    createIfMissing: boolean,
  ): { ok: true; dir: string; realDir: string } | { ok: false; error: string } {
    if (!fs.existsSync(this.globalPluginsDir)) {
      if (!createIfMissing) {
        return { ok: false, error: "全局插件目录尚不存在。" };
      }
      fs.mkdirSync(this.globalPluginsDir, { recursive: true, mode: 0o700 });
    }
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(this.globalPluginsDir);
    } catch {
      return { ok: false, error: "无法访问全局插件目录。" };
    }
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      return { ok: false, error: "安全限制：全局插件目录不能为符号链接或非目录。" };
    }
    const realDir = tryRealpath(this.globalPluginsDir);
    if (!realDir) {
      return { ok: false, error: "无法解析全局插件目录。" };
    }
    return { ok: true, dir: this.globalPluginsDir, realDir };
  }

  invalidateScanCache(scope?: PluginScope): void {
    if (!scope) {
      this.rootScanCache.clear();
      return;
    }
    const prefix = `${scope}:`;
    for (const key of Array.from(this.rootScanCache.keys())) {
      if (key.startsWith(prefix)) {
        this.rootScanCache.delete(key);
      }
    }
  }

  private getStorePluginStateVersion(): number | null {
    return typeof this.store.getPluginStateVersion === "function"
      ? this.store.getPluginStateVersion()
      : null;
  }

  private isCachedRootScanFresh(
    cached: CachedRootScan,
    currentStoreVersion: number | null,
  ): boolean {
    if (currentStoreVersion === null || cached.storePluginStateVersion !== currentStoreVersion) {
      return false;
    }
    let rootStat: fs.BigIntStats;
    try {
      rootStat = fs.lstatSync(cached.rootRealDir, { bigint: true });
    } catch {
      return false;
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return false;
    }
    if (rootStat.mtimeNs !== cached.rootMtimeNs || rootStat.ctimeNs !== cached.rootCtimeNs) {
      return false;
    }
    let currentNames: string[];
    try {
      currentNames = fs
        .readdirSync(cached.rootRealDir, { withFileTypes: true })
        .map((e) => e.name)
        .filter((name) => !name.startsWith("."))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_SCAN_DIRS_PER_ROOT);
    } catch {
      return false;
    }
    if (currentNames.length !== cached.entryNames.length) {
      return false;
    }
    for (let i = 0; i < currentNames.length; i += 1) {
      if (currentNames[i] !== cached.entryNames[i]) {
        return false;
      }
    }
    for (const prevStamp of cached.trackedPaths) {
      const nextStamp = snapshotPathStamp(prevStamp.path);
      if (!arePathStampsEqual(prevStamp, nextStamp)) {
        return false;
      }
    }
    return true;
  }

  private scanPluginsRoot(
    rootRealDir: string,
    scope: PluginScope,
  ): ScannedRootResult {
    const cacheKey = `${scope}:${rootRealDir}`;
    const currentStoreVersion = this.getStorePluginStateVersion();
    const cached = this.rootScanCache.get(cacheKey);
    if (cached && this.isCachedRootScanFresh(cached, currentStoreVersion)) {
      return cached.result;
    }

    const plugins: InstalledPluginRecord[] = [];
    const errors: PluginLoadError[] = [];
    const alwaysRuleBlocksByKey = new Map<string, string[]>();
    const skillMetricsByKey = new Map<string, ScannedPluginSkillMetrics>();
    const skillFileContentsByKey = new Map<string, string>();
    const persistedStates = this.store.getPluginStates();

    let rootStat: fs.BigIntStats | null = null;
    try {
      rootStat = fs.lstatSync(rootRealDir, { bigint: true });
    } catch {
      this.rootScanCache.delete(cacheKey);
      return { plugins, errors, alwaysRuleBlocksByKey, skillMetricsByKey, skillFileContentsByKey };
    }

    let entries: fs.Dirent[];
    try {
      entries = fs
        .readdirSync(rootRealDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      this.rootScanCache.delete(cacheKey);
      return { plugins, errors, alwaysRuleBlocksByKey, skillMetricsByKey, skillFileContentsByKey };
    }

    let scannedCount = 0;
    const seenIdsInScope = new Set<string>();
    const entryNames: string[] = [];
    const trackedPathSet = new Set<string>();

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (scannedCount >= MAX_SCAN_DIRS_PER_ROOT) break;
      scannedCount += 1;
      entryNames.push(entry.name);

      const candidateDir = path.join(rootRealDir, entry.name);
      trackedPathSet.add(candidateDir);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(candidateDir);
      } catch {
        continue;
      }

      // Fail-closed: reject symlinked plugin directories pointing outside managed root
      const realPluginDir = tryRealpath(candidateDir);
      if (
        !realPluginDir ||
        !isPathInsideOrEqual(realPluginDir, rootRealDir) ||
        realPluginDir === rootRealDir
      ) {
        errors.push({
          dirName: entry.name,
          scope,
          message: "插件目录通过软链接指向受管目录外部，已跳过。",
        });
        continue;
      }
      try {
        if (!fs.statSync(realPluginDir).isDirectory()) continue;
      } catch {
        continue;
      }
      trackedPathSet.add(realPluginDir);
      trackedPathSet.add(path.join(realPluginDir, PLUGIN_MANIFEST_FILENAME));

      const manifestRead = readContainedRegularFileUtf8(
        realPluginDir,
        PLUGIN_MANIFEST_FILENAME,
        MAX_MANIFEST_BYTES,
      );
      if (!manifestRead.ok) {
        // Ignore directories that do not contain an orchestrator.plugin.json at all unless broken symlink
        if (!manifestRead.error.startsWith("文件不存在")) {
          errors.push({ dirName: entry.name, scope, message: manifestRead.error });
        }
        continue;
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(manifestRead.content);
      } catch {
        errors.push({
          dirName: entry.name,
          scope,
          message: `${PLUGIN_MANIFEST_FILENAME} 不是合法 JSON。`,
        });
        continue;
      }

      const validated = validatePluginManifest(rawJson);
      if (!validated.ok) {
        errors.push({
          dirName: entry.name,
          scope,
          message: validated.errors.slice(0, 3).join("；"),
        });
        continue;
      }

      const { manifest } = validated;
      if (seenIdsInScope.has(manifest.id)) {
        errors.push({
          dirName: entry.name,
          scope,
          message: `检测到重复的插件 ID "${manifest.id}"，已跳过重复目录。`,
        });
        continue;
      }
      seenIdsInScope.add(manifest.id);

      const persisted = hasOwn(persistedStates, manifest.id)
        ? persistedStates[manifest.id]
        : undefined;
      const defaultSettings = buildDefaultSettingsForManifest(manifest);
      const settings: PluginSettingsMap = {
        ...defaultSettings,
        ...(persisted?.settings ?? {}),
      };
      const enabled = persisted ? persisted.enabled : true;
      const source: PluginSourceKind = persisted?.source ?? "local";
      const warnings: string[] = [];

      // Validate file-backed skills fail-closed and compute resolved rule char metrics in one pass.
      const declaredSkills = manifest.contributes.skills ?? [];
      let allSkillChars = 0;
      let alwaysSkillChars = 0;
      let alwaysSkillCount = 0;
      let onDemandSkillCount = 0;
      let anyPopulatedSkillCount = 0;
      let alwaysPopulatedSkillCount = 0;
      let allSkillBlockCount = 0;
      const alwaysSkillBlocks: string[] = [];

      for (const skill of declaredSkills) {
        const parts: string[] = [];
        if (skill.content?.trim()) {
          parts.push(skill.content.trim());
        }
        if (skill.file) {
          const resolvedSkillFile = path.resolve(realPluginDir, skill.file);
          if (
            isPathInsideOrEqual(resolvedSkillFile, realPluginDir) &&
            resolvedSkillFile !== realPluginDir
          ) {
            trackedPathSet.add(resolvedSkillFile);
            let parentDir = path.dirname(resolvedSkillFile);
            while (
              parentDir !== realPluginDir &&
              isPathInsideOrEqual(parentDir, realPluginDir)
            ) {
              trackedPathSet.add(parentDir);
              const nextParent = path.dirname(parentDir);
              if (nextParent === parentDir) break;
              parentDir = nextParent;
            }
          }
          const check = readContainedRegularFileUtf8(
            realPluginDir,
            skill.file,
            MAX_SKILL_FILE_BYTES,
          );
          if (!check.ok) {
            warnings.push(`技能「${skill.name}」规则文件不可用：${check.error}`);
          } else {
            skillFileContentsByKey.set(`${scope}:${manifest.id}:${skill.id}`, check.content);
            if (check.content.trim()) {
              parts.push(check.content.trim());
            }
          }
        }

        const isOnDemand = skill.activation === "on-demand";
        if (isOnDemand) {
          onDemandSkillCount += 1;
        } else {
          alwaysSkillCount += 1;
        }

        if (parts.length > 0) {
          anyPopulatedSkillCount += 1;
          const { header, body } = formatSkillBlock(manifest.name, skill.name, parts.join("\n\n"));
          const block = `${header}\n${body}`;
          allSkillChars += (allSkillBlockCount > 0 ? 2 : 0) + block.length;
          allSkillBlockCount += 1;
          if (!isOnDemand) {
            alwaysPopulatedSkillCount += 1;
            alwaysSkillChars += (alwaysSkillBlocks.length > 0 ? 2 : 0) + block.length;
            alwaysSkillBlocks.push(block);
          }
        }
      }

      const skillWarnings = [...warnings];
      const skillMetrics: ScannedPluginSkillMetrics = {
        allSkillChars,
        allSkillBlockCount,
        anyPopulatedSkillCount,
        alwaysSkillBlocks,
        alwaysSkillChars,
        alwaysPopulatedSkillCount,
        declaredSkillCount: declaredSkills.length,
        skillWarnings,
      };
      const { ruleCharCount, alwaysRuleCharCount, alwaysRuleBlocks } =
        computePluginRuleCharTotals(manifest, settings, skillMetrics);
      const recordKey = `${scope}:${manifest.id}`;
      alwaysRuleBlocksByKey.set(recordKey, alwaysRuleBlocks);
      skillMetricsByKey.set(recordKey, skillMetrics);

      const mcpStatuses = computeMcpStatuses(manifest, settings);
      for (const status of mcpStatuses) {
        if (!status.configured) {
          warnings.push(
            `MCP「${status.server.name}」缺少配置项：${status.missingKeys.join(", ")}`,
          );
        }
      }

      const canUninstall =
        !lstat.isSymbolicLink() &&
        path.dirname(realPluginDir) === rootRealDir;

      plugins.push({
        id: manifest.id,
        manifest,
        scope,
        installDir: realPluginDir,
        enabled,
        source,
        ...(persisted?.registryId ? { registryId: persisted.registryId } : {}),
        ...(persisted?.installedAt ? { installedAt: persisted.installedAt } : {}),
        settings,
        warnings,
        mcpStatuses,
        extensionPoints: getPluginExtensionPoints(manifest),
        canUninstall,
        ruleCharCount,
        alwaysRuleCharCount,
        hasOnDemandSkills: onDemandSkillCount > 0,
        skillActivationSummary: {
          always: alwaysSkillCount,
          onDemand: onDemandSkillCount,
        },
      });
    }

    plugins.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, "zh-CN"));
    const result: ScannedRootResult = {
      plugins,
      errors,
      alwaysRuleBlocksByKey,
      skillMetricsByKey,
      skillFileContentsByKey,
    };

    if (currentStoreVersion !== null && rootStat && !rootStat.isSymbolicLink() && rootStat.isDirectory()) {
      const trackedPaths = Array.from(trackedPathSet, snapshotPathStamp);
      if (this.rootScanCache.has(cacheKey)) {
        this.rootScanCache.delete(cacheKey);
      } else if (this.rootScanCache.size >= MAX_SCAN_CACHE_ROOTS) {
        const oldestKey = this.rootScanCache.keys().next().value;
        if (oldestKey !== undefined) {
          this.rootScanCache.delete(oldestKey);
        }
      }
      this.rootScanCache.set(cacheKey, {
        rootRealDir,
        scope,
        storePluginStateVersion: currentStoreVersion,
        rootMtimeNs: rootStat.mtimeNs,
        rootCtimeNs: rootStat.ctimeNs,
        entryNames,
        trackedPaths,
        result,
      });
    }

    return result;
  }

  /**
   * Scans global and (optional) workspace plugins directories with deterministic precedence:
   * workspace plugins override global plugins sharing the same `manifest.id`.
   */
  private scanAll(workspacePath?: string | null): ScanAllResult {
    const loadErrors: PluginLoadError[] = [];
    const alwaysRuleBlocksByKey = new Map<string, string[]>();
    const skillMetricsByKey = new Map<string, ScannedPluginSkillMetrics>();
    const skillFileContentsByKey = new Map<string, string>();
    const globalDir = this.resolveSafeGlobalPluginsDir(false);
    const globalResult: ScannedRootResult = globalDir.ok
      ? this.scanPluginsRoot(globalDir.realDir, "global")
      : {
          plugins: [],
          errors: [],
          alwaysRuleBlocksByKey: new Map<string, string[]>(),
          skillMetricsByKey: new Map<string, ScannedPluginSkillMetrics>(),
          skillFileContentsByKey: new Map<string, string>(),
        };
    loadErrors.push(...globalResult.errors);
    for (const [k, v] of globalResult.alwaysRuleBlocksByKey) {
      alwaysRuleBlocksByKey.set(k, v);
    }
    for (const [k, v] of globalResult.skillMetricsByKey) {
      skillMetricsByKey.set(k, v);
    }
    for (const [k, v] of globalResult.skillFileContentsByKey) {
      skillFileContentsByKey.set(k, v);
    }

    let workspaceResult: ScannedRootResult = {
      plugins: [],
      errors: [],
      alwaysRuleBlocksByKey: new Map<string, string[]>(),
      skillMetricsByKey: new Map<string, ScannedPluginSkillMetrics>(),
      skillFileContentsByKey: new Map<string, string>(),
    };
    if (workspacePath && workspacePath.trim()) {
      const wsDir = this.resolveSafeWorkspacePluginsDir(workspacePath, false);
      if (wsDir.ok) {
        workspaceResult = this.scanPluginsRoot(wsDir.realDir, "workspace");
        loadErrors.push(...workspaceResult.errors);
        for (const [k, v] of workspaceResult.alwaysRuleBlocksByKey) {
          alwaysRuleBlocksByKey.set(k, v);
        }
        for (const [k, v] of workspaceResult.skillMetricsByKey) {
          skillMetricsByKey.set(k, v);
        }
        for (const [k, v] of workspaceResult.skillFileContentsByKey) {
          skillFileContentsByKey.set(k, v);
        }
      } else if (wsDir.error.startsWith("安全限制")) {
        loadErrors.push({ dirName: ".orchestrator/plugins", scope: "workspace", message: wsDir.error });
      }
    }

    const wsIds = new Set(workspaceResult.plugins.map((p) => p.id));
    const globalIds = new Set(globalResult.plugins.map((p) => p.id));

    const workspaceRecords = workspaceResult.plugins.map((record) => ({
      ...record,
      ...(globalIds.has(record.id) ? { shadowsGlobal: true } : {}),
    }));
    const globalRecords = globalResult.plugins.map((record) => ({
      ...record,
      ...(wsIds.has(record.id) ? { shadowedByWorkspace: true } : {}),
    }));

    const installed = [...workspaceRecords, ...globalRecords];
    const active = installed.filter((record) => record.enabled && !record.shadowedByWorkspace);

    return {
      installed,
      active,
      loadErrors,
      alwaysRuleBlocksByKey,
      skillMetricsByKey,
      skillFileContentsByKey,
    };
  }

  getActiveSlashCommands(workspacePath?: string | null): PluginSlashCommandItem[] {
    return this.collectSlashCommands(this.scanAll(workspacePath).active);
  }

  private collectSlashCommands(active: readonly InstalledPluginRecord[]): PluginSlashCommandItem[] {
    const commands: PluginSlashCommandItem[] = [];
    const seenTriggers = new Set<string>();

    for (const plugin of active) {
      for (const cmd of plugin.manifest.contributes.slashCommands ?? []) {
        const triggerKey = cmd.trigger.toLowerCase();
        if (seenTriggers.has(triggerKey)) continue;
        seenTriggers.add(triggerKey);
        commands.push({
          ...cmd,
          id: `plugin:${plugin.id}:${cmd.trigger}`,
          pluginId: plugin.id,
          pluginName: plugin.manifest.name,
          scope: plugin.scope,
          source: plugin.source,
        });
      }
    }
    return commands;
  }

  resolveActiveRules(options?: ResolveActiveRulesOptions): ResolveActiveRulesResult {
    const workspacePath = options?.workspacePath;
    const agentId = options?.agentId;
    const promptText = options?.promptText;
    const maxTotalChars = options?.maxTotalChars ?? MAX_PLUGIN_RULE_BLOCK_TOTAL_CHARS;
    const onDemandOnly = Boolean(options?.onDemandOnly);

    const { active, skillFileContentsByKey } = this.scanAll(workspacePath);
    const blocks: string[] = [];
    const activatedSkills: ActivatedSkillRecord[] = [];
    const truncatedPluginIds: string[] = [];
    const truncatedSet = new Set<string>();
    let totalChars = 0;
    let budgetExhausted = false;
    const cap = Math.max(256, Math.floor(maxTotalChars));

    const markTruncated = (pluginId: string): void => {
      if (!truncatedSet.has(pluginId)) {
        truncatedSet.add(pluginId);
        truncatedPluginIds.push(pluginId);
      }
    };

    type PushBlockOutcome = "full" | "partial" | "omitted";

    const tryPushBlock = (header: string, body: string): PushBlockOutcome => {
      if (budgetExhausted) return "omitted";
      const block = `${header}\n${body}`;
      const separatorLen = blocks.length > 0 ? 2 : 0;
      if (totalChars + separatorLen + block.length <= cap) {
        blocks.push(block);
        totalChars += separatorLen + block.length;
        return "full";
      }
      budgetExhausted = true;
      const remaining = cap - totalChars - separatorLen;
      if (remaining > header.length + 24) {
        blocks.push(`${block.slice(0, remaining - 1).trimEnd()}…`);
        totalChars = cap;
        return "partial";
      }
      return "omitted";
    };

    const loadSkillBody = (
      plugin: InstalledPluginRecord,
      skill: PluginSkillContribution,
    ): string => {
      const parts: string[] = [];
      if (skill.content?.trim()) {
        parts.push(skill.content.trim());
      }
      if (skill.file) {
        const cachedContent = skillFileContentsByKey.get(
          `${plugin.scope}:${plugin.id}:${skill.id}`,
        );
        if (cachedContent !== undefined && cachedContent.trim()) {
          parts.push(cachedContent.trim());
        }
      }
      return parts.join("\n\n");
    };

    const pushPluginSettings = (plugin: InstalledPluginRecord): PushBlockOutcome => {
      const settingLines = formatNonSecretPluginSettingsLines(
        plugin.manifest,
        plugin.settings,
      );
      if (settingLines.length === 0) return "full";
      return tryPushBlock(
        `[Plugin: ${plugin.manifest.name} · 偏好设置]`,
        settingLines.join("\n"),
      );
    };

    const { commands, keywordText } = parseSkillPrompt(
      active,
      promptText ? this.store.getSlashCommands() : [],
      promptText,
    );
    const prepared: Array<{
      plugin: InstalledPluginRecord;
      body: string;
      priority: number;
      record: ActivatedSkillRecord;
    }> = [];

    for (const plugin of active) {
      const { slashCommands = [], skills = [] } = plugin.manifest.contributes;
      const defaultTriggers = slashCommands.map((cmd) => cmd.trigger);
      for (const skill of skills) {
        if (skill.agents && skill.agents.length > 0 && agentId && !skill.agents.includes(agentId)) {
          continue;
        }
        const activation = skill.activation ?? "always";
        if (activation === "always" && onDemandOnly) continue;

        const triggers = skill.slashTriggers?.length ? skill.slashTriggers : defaultTriggers;
        let command: string | undefined;
        let priority = commands.size;
        for (const trigger of triggers) {
          const selection = commands.get(trigger);
          if (!selection || (selection.owner && selection.owner !== plugin.id)) continue;
          if (selection.order < priority) {
            command = trigger;
            priority = selection.order;
          }
        }

        const record: ActivatedSkillRecord = {
          pluginId: plugin.id,
          pluginName: plugin.manifest.name,
          skillId: skill.id,
          skillName: skill.name,
          activation,
          matchedBy: "always",
        };
        if (activation === "on-demand") {
          if (command) {
            record.matchedBy = "slash";
            record.matchedToken = `/${command}`;
          } else {
            const keyword = skill.keywords?.find((kw) => promptMatchesKeyword(keywordText, kw));
            if (!keyword) continue;
            record.matchedBy = "keyword";
            record.matchedToken = keyword.trim();
          }
        } else if (!command) {
          priority++;
        }
        const body = loadSkillBody(plugin, skill);
        if (body) prepared.push({ plugin, body, priority, record });
      }
    }

    // Explicit commands (including an always-on owner) win the budget in
    // prompt order, then user keywords, then the remaining always-on skills.
    prepared.sort((a, b) =>
      a.priority - b.priority ||
      Number(a.record.activation === "always") - Number(b.record.activation === "always"),
    );
    const settingsEmitted = new Set<string>();
    for (const [index, { plugin, body, record }] of prepared.entries()) {
      const block = formatSkillBlock(record.pluginName, record.skillName, body);
      const outcome = tryPushBlock(block.header, block.body);
      if (outcome !== "full") markTruncated(plugin.id);
      if (outcome === "omitted") continue;
      activatedSkills.push(record);

      // Emit preferences once, only for plugins with a rule in this prompt.
      if (prepared[index + 1]?.plugin !== plugin && !settingsEmitted.has(plugin.id)) {
        settingsEmitted.add(plugin.id);
        if (pushPluginSettings(plugin) !== "full") markTruncated(plugin.id);
      }
    }

    return {
      text: blocks.join("\n\n"),
      activatedSkills,
      truncatedPluginIds,
    };
  }

  getActiveRuleBlocks(
    workspacePath?: string | null,
    agentId?: AgentId,
    maxTotalCharsOrOptions?: number | ActiveRuleBlocksOptions,
  ): string {
    const options: ActiveRuleBlocksOptions =
      typeof maxTotalCharsOrOptions === "number"
        ? { maxTotalChars: maxTotalCharsOrOptions }
        : (maxTotalCharsOrOptions ?? {});
    return this.resolveActiveRules({
      workspacePath,
      agentId,
      ...options,
    }).text;
  }

  getActiveMcpServers(workspacePath?: string | null): PluginMcpServerStatus[] {
    const { active } = this.scanAll(workspacePath);
    const list: PluginMcpServerStatus[] = [];
    for (const plugin of active) {
      list.push(...plugin.mcpStatuses);
    }
    return list;
  }

  /**
   * Main-process-only helper that resolves configured secret/setting env vars for an active MCP server.
   * Secret values are never emitted over read-only MCP status APIs.
   */
  resolveMcpServerEnv(
    pluginId: string,
    serverId: string,
    workspacePath?: string | null,
  ): Record<string, string> | null {
    const { active } = this.scanAll(workspacePath);
    const plugin = active.find((p) => p.id === pluginId);
    if (!plugin) return null;
    const server = plugin.manifest.contributes.mcpServers?.find((s) => s.id === serverId);
    if (!server) return null;
    const env: Record<string, string> = {};
    for (const key of server.envKeys ?? []) {
      if (!hasOwn(plugin.settings, key)) continue;
      const value = plugin.settings[key];
      if (isNonEmptySettingValue(value)) {
        env[key] = String(value);
      }
    }
    return env;
  }

  /**
   * Registers a programmatic runtime factory for reserved external agent adapters.
   * `protocolOrKey` can be either `"<pluginId>:<adapterId>"` (specific adapter override)
   * or a protocol name (`"cli-ndjson" | "http-bridge" | "mcp-agent"`).
   */
  registerExternalAdapterFactory(
    protocolOrKey: string,
    factory: ExternalPluginAdapterFactory,
  ): () => void {
    const key = protocolOrKey.trim();
    if (!key) {
      throw new Error("External adapter factory key must not be empty");
    }
    this.externalAdapterFactories.set(key, factory);
    return () => {
      if (this.externalAdapterFactories.get(key) === factory) {
        this.externalAdapterFactories.delete(key);
      }
    };
  }

  getDeclaredExternalAdapters(workspacePath?: string | null): DeclaredExternalAdapterRecord[] {
    const { active } = this.scanAll(workspacePath);
    const records: DeclaredExternalAdapterRecord[] = [];
    for (const plugin of active) {
      for (const declaration of plugin.manifest.contributes.agentAdapters ?? []) {
        const specificKey = `${plugin.id}:${declaration.id}`;
        const runtimeRegistered =
          this.externalAdapterFactories.has(specificKey) ||
          this.externalAdapterFactories.has(declaration.protocol);
        records.push({
          pluginId: plugin.id,
          pluginName: plugin.manifest.name,
          pluginVersion: plugin.manifest.version,
          scope: plugin.scope,
          pluginDir: plugin.installDir,
          declaration: structuredClone(declaration),
          runtimeRegistered,
          protocolSupported: SUPPORTED_EXTERNAL_PROTOCOLS.has(declaration.protocol),
        });
      }
    }
    return records;
  }

  createExternalAdapterBridge(
    pluginId: string,
    adapterId: string,
    workspacePath?: string | null,
  ): ExternalPluginAdapterBridge | null {
    const { active } = this.scanAll(workspacePath);
    const plugin = active.find((item) => item.id === pluginId);
    if (!plugin) return null;
    const declaration = plugin.manifest.contributes.agentAdapters?.find((a) => a.id === adapterId);
    if (!declaration) return null;

    const factory =
      this.externalAdapterFactories.get(`${plugin.id}:${declaration.id}`) ??
      this.externalAdapterFactories.get(declaration.protocol);
    if (!factory) return null;

    const context: ExternalPluginHostContext = Object.freeze({
      sdkVersion: PLUGIN_SDK_VERSION,
      pluginId: plugin.id,
      pluginName: plugin.manifest.name,
      pluginVersion: plugin.manifest.version,
      pluginDir: plugin.installDir,
      scope: plugin.scope,
      ...(workspacePath?.trim() ? { workspacePath: path.resolve(workspacePath.trim()) } : {}),
      settings: Object.freeze({ ...plugin.settings }),
    });
    return factory(structuredClone(declaration), context);
  }

  private getCachedBuiltinMarketplaceEntries(): readonly PluginMarketplaceEntry[] {
    if (!this.cachedBuiltinEntries) {
      this.cachedBuiltinEntries = getBuiltinMarketplaceEntries();
    }
    return this.cachedBuiltinEntries;
  }

  private getCachedSlimBuiltinMarketplaceEntries(): readonly PluginMarketplaceEntry[] {
    if (!this.cachedSlimBuiltinEntries) {
      this.cachedSlimBuiltinEntries = this.getCachedBuiltinMarketplaceEntries().map((entry) => ({
        ...entry,
        ...(entry.files ? { files: slimMarketplaceFilesForSnapshot(entry.files) } : {}),
      }));
    }
    return this.cachedSlimBuiltinEntries;
  }

  private findMarketplaceEntry(
    pluginId: string,
    registryId?: string,
  ): PluginMarketplaceEntry | undefined {
    const builtinEntries = this.getCachedBuiltinMarketplaceEntries();
    const registries = this.store.getPluginRegistries();

    if (registryId) {
      for (const reg of registries) {
        if (!reg.enabled || reg.id !== registryId) continue;
        const found = this.remoteEntriesByRegistryId
          .get(reg.id)
          ?.find((entry) => entry.id === pluginId);
        if (found) return found;
      }
    }

    const builtinMatch = builtinEntries.find((entry) => entry.id === pluginId);
    if (builtinMatch) return builtinMatch;

    for (const reg of registries) {
      if (!reg.enabled) continue;
      const found = this.remoteEntriesByRegistryId
        .get(reg.id)
        ?.find((entry) => entry.id === pluginId);
      if (found) return found;
    }
    return undefined;
  }

  private buildMarketplaceList(installed: InstalledPluginRecord[]): PluginMarketplaceEntry[] {
    const installedScopesById = new Map<string, Set<PluginScope>>();
    for (const item of installed) {
      const set = installedScopesById.get(item.id) ?? new Set<PluginScope>();
      set.add(item.scope);
      installedScopesById.set(item.id, set);
    }

    const builtinEntries = this.getCachedSlimBuiltinMarketplaceEntries();
    const remoteEntries: PluginMarketplaceEntry[] = [];
    const registries = this.store.getPluginRegistries();
    for (const reg of registries) {
      if (!reg.enabled) continue;
      const cached = this.remoteEntriesByRegistryId.get(reg.id);
      if (cached) {
        for (const entry of cached) {
          remoteEntries.push({
            ...entry,
            ...(entry.files ? { files: slimMarketplaceFilesForSnapshot(entry.files) } : {}),
          });
        }
      }
    }

    return [...builtinEntries, ...remoteEntries].map((entry) => {
      const scopes = installedScopesById.get(entry.id);
      return {
        ...entry,
        ...(entry.files
          ? { files: entry.files.map((file) => ({ relativePath: file.relativePath, content: file.content })) }
          : {}),
        tags: [...entry.tags],
        extensionPoints: [...entry.extensionPoints],
        installed: Boolean(scopes && scopes.size > 0),
        installedScopes: scopes ? Array.from(scopes) : [],
      };
    });
  }

  private buildSnapshotFromScan(
    normalizedWs: string | null,
    scan: ScanAllResult,
  ): PluginLibrarySnapshot {
    const { installed, active, loadErrors, alwaysRuleBlocksByKey } = scan;

    const activeSlashCommands = this.collectSlashCommands(active);
    const activeMcpServers: PluginMcpServerStatus[] = [];
    const declaredExternalAdapters: DeclaredExternalAdapterRecord[] = [];

    for (const plugin of active) {
      activeMcpServers.push(...plugin.mcpStatuses);
      for (const declaration of plugin.manifest.contributes.agentAdapters ?? []) {
        const specificKey = `${plugin.id}:${declaration.id}`;
        declaredExternalAdapters.push({
          pluginId: plugin.id,
          pluginName: plugin.manifest.name,
          pluginVersion: plugin.manifest.version,
          scope: plugin.scope,
          pluginDir: plugin.installDir,
          declaration: structuredClone(declaration),
          runtimeRegistered:
            this.externalAdapterFactories.has(specificKey) ||
            this.externalAdapterFactories.has(declaration.protocol),
          protocolSupported: SUPPORTED_EXTERNAL_PROTOCOLS.has(declaration.protocol),
        });
      }
    }

    const ruleBudget = computeActiveRuleBudget(
      active,
      alwaysRuleBlocksByKey,
      MAX_PLUGIN_RULE_BLOCK_TOTAL_CHARS,
    );

    return {
      globalPluginsDir: this.globalPluginsDir,
      workspacePluginsDir: this.getWorkspacePluginsDir(normalizedWs),
      workspacePath: normalizedWs,
      installed: structuredClone(installed),
      loadErrors: structuredClone(loadErrors),
      marketplace: this.buildMarketplaceList(installed),
      registries: this.store.getPluginRegistries(),
      activeSlashCommands,
      activeMcpServers,
      declaredExternalAdapters,
      ruleBudget,
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: this.cachedManifestTemplate,
    };
  }

  getSnapshot(workspacePath?: string | null): PluginLibrarySnapshot {
    const normalizedWs = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    const scan = this.scanAll(normalizedWs);
    return this.buildSnapshotFromScan(normalizedWs, scan);
  }

  rescan(workspacePath?: string | null): PluginLibrarySnapshot {
    this.invalidateScanCache();
    return this.getSnapshot(workspacePath);
  }

  togglePlugin(
    pluginId: string,
    enabled: boolean,
    workspacePath?: string | null,
  ): { ok: boolean; error?: string; snapshot: PluginLibrarySnapshot } {
    const normalizedWs = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    if (!isValidPluginId(pluginId)) {
      return { ok: false, error: "无效的插件 ID。", snapshot: this.getSnapshot(normalizedWs) };
    }
    const scan = this.scanAll(normalizedWs);
    const match = scan.installed.find((p) => p.id === pluginId);
    if (!match) {
      return {
        ok: false,
        error: `未找到已安装的插件：${pluginId}`,
        snapshot: this.buildSnapshotFromScan(normalizedWs, scan),
      };
    }

    const nextEnabled = Boolean(enabled);
    this.store.upsertPluginState(pluginId, {
      enabled: nextEnabled,
      settings: match.settings,
      source: match.source,
      ...(match.registryId ? { registryId: match.registryId } : {}),
      ...(match.installedAt ? { installedAt: match.installedAt } : {}),
    });
    this.invalidateScanCache();

    const updatedInstalled = scan.installed.map((record) =>
      record.id === pluginId ? { ...record, enabled: nextEnabled } : record,
    );
    const updatedScan: ScanAllResult = {
      ...scan,
      installed: updatedInstalled,
      active: updatedInstalled.filter((record) => record.enabled && !record.shadowedByWorkspace),
    };
    this.notifyUpdated(normalizedWs);
    return { ok: true, snapshot: this.buildSnapshotFromScan(normalizedWs, updatedScan) };
  }

  updatePluginSettings(
    pluginId: string,
    settings: PluginSettingsMap,
    workspacePath?: string | null,
  ): { ok: boolean; error?: string; snapshot: PluginLibrarySnapshot } {
    const normalizedWs = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    if (!isValidPluginId(pluginId)) {
      return { ok: false, error: "无效的插件 ID。", snapshot: this.getSnapshot(normalizedWs) };
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      return { ok: false, error: "插件配置参数无效。", snapshot: this.getSnapshot(normalizedWs) };
    }
    const scan = this.scanAll(normalizedWs);
    const match =
      scan.installed.find((p) => p.id === pluginId && !p.shadowedByWorkspace) ??
      scan.installed.find((p) => p.id === pluginId);
    if (!match) {
      return {
        ok: false,
        error: `未找到已安装的插件：${pluginId}`,
        snapshot: this.buildSnapshotFromScan(normalizedWs, scan),
      };
    }

    const sanitized = sanitizeSettingsAgainstSchema(match.manifest, settings, match.settings);
    this.store.upsertPluginState(pluginId, {
      enabled: match.enabled,
      settings: sanitized,
      source: match.source,
      ...(match.registryId ? { registryId: match.registryId } : {}),
      ...(match.installedAt ? { installedAt: match.installedAt } : {}),
    });
    this.invalidateScanCache();

    const nextAlwaysRuleBlocksByKey = new Map(scan.alwaysRuleBlocksByKey);
    const updatedInstalled = scan.installed.map((record) => {
      if (record.id !== pluginId) return record;
      const mergedSettings: PluginSettingsMap = {
        ...buildDefaultSettingsForManifest(record.manifest),
        ...sanitized,
      };
      const mcpStatuses = computeMcpStatuses(record.manifest, mergedSettings);
      const recordKey = `${record.scope}:${record.id}`;
      const metrics = scan.skillMetricsByKey.get(recordKey);
      const warnings = [...(metrics?.skillWarnings ?? [])];
      for (const status of mcpStatuses) {
        if (!status.configured) {
          warnings.push(
            `MCP「${status.server.name}」缺少配置项：${status.missingKeys.join(", ")}`,
          );
        }
      }
      if (metrics) {
        const totals = computePluginRuleCharTotals(
          record.manifest,
          mergedSettings,
          metrics,
        );
        nextAlwaysRuleBlocksByKey.set(recordKey, totals.alwaysRuleBlocks);
        return {
          ...record,
          settings: mergedSettings,
          mcpStatuses,
          warnings,
          ruleCharCount: totals.ruleCharCount,
          alwaysRuleCharCount: totals.alwaysRuleCharCount,
        };
      }
      return {
        ...record,
        settings: mergedSettings,
        mcpStatuses,
        warnings,
      };
    });

    const updatedScan: ScanAllResult = {
      ...scan,
      installed: updatedInstalled,
      active: updatedInstalled.filter((record) => record.enabled && !record.shadowedByWorkspace),
      alwaysRuleBlocksByKey: nextAlwaysRuleBlocksByKey,
    };
    this.notifyUpdated(normalizedWs);
    return { ok: true, snapshot: this.buildSnapshotFromScan(normalizedWs, updatedScan) };
  }

  private findConflictingSiblingPluginDir(
    rootRealDir: string,
    scope: PluginScope,
    pluginId: string,
    destDir: string,
  ): string | null {
    const scanned = this.scanPluginsRoot(rootRealDir, scope);
    const targetDirName = path.basename(destDir);
    const existingSameId = scanned.plugins.find((p) => p.id === pluginId);
    if (existingSameId && path.resolve(existingSameId.installDir) !== path.resolve(destDir)) {
      return path.basename(existingSameId.installDir);
    }
    const duplicateErr = scanned.errors.find(
      (err) => err.dirName !== targetDirName && err.message.includes(`"${pluginId}"`),
    );
    if (duplicateErr) {
      return duplicateErr.dirName;
    }
    return null;
  }

  private resolveManagedTargetRoot(
    scope: PluginScope,
    workspacePath?: string | null,
    createIfMissing = true,
  ): { ok: true; dir: string; realDir: string } | { ok: false; error: string } {
    if (scope === "global") {
      return this.resolveSafeGlobalPluginsDir(createIfMissing);
    }
    if (!workspacePath || !workspacePath.trim()) {
      return { ok: false, error: "工作区级插件需要提供当前工作区路径。" };
    }
    return this.resolveSafeWorkspacePluginsDir(workspacePath, createIfMissing);
  }

  importLocalPlugin(
    sourceDir: string,
    scope: PluginScope,
    workspacePath?: string | null,
  ): {
    ok: boolean;
    error?: string;
    plugin?: InstalledPluginRecord;
    snapshot: PluginLibrarySnapshot;
  } {
    if (typeof sourceDir !== "string" || !sourceDir.trim()) {
      return { ok: false, error: "无效的本地插件目录路径。", snapshot: this.getSnapshot(workspacePath) };
    }
    const realSourceDir = tryRealpath(sourceDir);
    if (!realSourceDir) {
      return { ok: false, error: "所选插件目录不存在。", snapshot: this.getSnapshot(workspacePath) };
    }
    try {
      if (!fs.statSync(realSourceDir).isDirectory()) {
        return { ok: false, error: "所选路径不是有效目录。", snapshot: this.getSnapshot(workspacePath) };
      }
    } catch {
      return { ok: false, error: "无法访问所选插件目录。", snapshot: this.getSnapshot(workspacePath) };
    }

    const manifestRead = readContainedRegularFileUtf8(
      realSourceDir,
      PLUGIN_MANIFEST_FILENAME,
      MAX_MANIFEST_BYTES,
    );
    if (!manifestRead.ok) {
      return {
        ok: false,
        error: `插件目录缺少有效清单 ${PLUGIN_MANIFEST_FILENAME}：${manifestRead.error}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(manifestRead.content);
    } catch {
      return {
        ok: false,
        error: `${PLUGIN_MANIFEST_FILENAME} 不是合法 JSON。`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const validated = validatePluginManifest(rawJson);
    if (!validated.ok) {
      return {
        ok: false,
        error: `插件清单校验失败：${validated.errors.slice(0, 4).join("；")}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }
    const { manifest } = validated;

    const tree = collectSafeDirectoryTree(realSourceDir);
    if (!tree.ok) {
      return { ok: false, error: tree.error, snapshot: this.getSnapshot(workspacePath) };
    }

    // Verify all declared file-backed skills exist in the collected safe file set
    const collectedRelPaths = new Set(tree.files.map((f) => f.relPath));
    for (const skill of manifest.contributes.skills ?? []) {
      if (skill.file && !collectedRelPaths.has(skill.file)) {
        return {
          ok: false,
          error: `技能「${skill.name}」引用的规则文件不存在或不可导入：${skill.file}`,
          snapshot: this.getSnapshot(workspacePath),
        };
      }
    }

    const targetRoot = this.resolveManagedTargetRoot(scope, workspacePath, true);
    if (!targetRoot.ok) {
      return { ok: false, error: targetRoot.error, snapshot: this.getSnapshot(workspacePath) };
    }

    const destDir = path.join(targetRoot.realDir, manifest.id);
    let destIsSymlink = false;
    try {
      destIsSymlink = fs.lstatSync(destDir).isSymbolicLink();
    } catch {
      destIsSymlink = false;
    }
    const existingDestReal = destIsSymlink ? null : tryRealpath(destDir);
    const isSameDir = !destIsSymlink && existingDestReal !== null && existingDestReal === realSourceDir;

    if (!isSameDir) {
      const siblingConflict = this.findConflictingSiblingPluginDir(
        targetRoot.realDir,
        scope,
        manifest.id,
        destDir,
      );
      if (siblingConflict) {
        return {
          ok: false,
          error: `当前作用域目录「${siblingConflict}」已声明相同的插件 ID "${manifest.id}"，请先卸载冲突目录或更换插件 ID。`,
          snapshot: this.getSnapshot(workspacePath),
        };
      }
      const stagingDir = path.join(
        targetRoot.realDir,
        `.staging-${manifest.id}-${randomUUID().slice(0, 8)}`,
      );
      try {
        fs.mkdirSync(stagingDir, { recursive: true, mode: scope === "global" ? 0o700 : 0o755 });
        for (const item of tree.files) {
          const destFile = path.resolve(stagingDir, item.relPath);
          if (!isPathInsideOrEqual(destFile, stagingDir)) {
            throw new Error(`安全限制：目标文件路径越界（${item.relPath}）`);
          }
          fs.mkdirSync(path.dirname(destFile), { recursive: true });
          fs.copyFileSync(item.sourcePath, destFile);
        }
        // Always write the already-validated manifest last so a concurrent edit
        // between validation and copy cannot smuggle unvalidated fields.
        fs.writeFileSync(
          path.join(stagingDir, PLUGIN_MANIFEST_FILENAME),
          `${JSON.stringify(manifest, null, 2)}\n`,
          "utf8",
        );
        swapStagedDir(stagingDir, destDir);
      } catch (error) {
        if (fs.existsSync(stagingDir)) {
          try {
            fs.rmSync(stagingDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup failure
          }
        }
        return {
          ok: false,
          error: `导入插件失败：${error instanceof Error ? error.message : String(error)}`,
          snapshot: this.getSnapshot(workspacePath),
        };
      }
    }

    const existingState = this.store.getPluginState(manifest.id);
    const mergedSettings = sanitizeSettingsAgainstSchema(
      manifest,
      existingState?.settings ?? {},
      buildDefaultSettingsForManifest(manifest),
    );
    this.store.upsertPluginState(manifest.id, {
      enabled: true,
      settings: mergedSettings,
      installedAt: new Date().toISOString(),
      source: "local",
    });
    this.invalidateScanCache();

    this.notifyUpdated(workspacePath);
    const snapshot = this.getSnapshot(workspacePath);
    const installedPlugin = snapshot.installed.find(
      (p) => p.id === manifest.id && p.scope === scope,
    );
    return {
      ok: true,
      ...(installedPlugin ? { plugin: installedPlugin } : {}),
      snapshot,
    };
  }

  createLocalPlugin(input: CreateLocalPluginInput): {
    ok: boolean;
    error?: string;
    plugin?: InstalledPluginRecord;
    snapshot: PluginLibrarySnapshot;
  } {
    const workspacePath = input?.workspacePath;
    if (!input || typeof input !== "object" || (input.scope !== "global" && input.scope !== "workspace")) {
      return {
        ok: false,
        error: "无效的本地插件创建参数。",
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const validated = validatePluginManifest(input.manifest);
    if (!validated.ok) {
      return {
        ok: false,
        error: `插件清单校验失败：${validated.errors.slice(0, 4).join("；")}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }
    const { manifest } = validated;

    const normalizedFilesRes = validateAndNormalizePluginFiles(input.files);
    if (!normalizedFilesRes.ok) {
      return {
        ok: false,
        error: normalizedFilesRes.error,
        snapshot: this.getSnapshot(workspacePath),
      };
    }
    const normalizedFiles = normalizedFilesRes.files;

    const providedRelPaths = new Set(normalizedFiles.map((file) => file.relativePath));
    for (const skill of manifest.contributes.skills ?? []) {
      if (skill.file && !providedRelPaths.has(skill.file)) {
        return {
          ok: false,
          error: `技能「${skill.name}」引用的规则文件未包含在创建列表中：${skill.file}`,
          snapshot: this.getSnapshot(workspacePath),
        };
      }
    }

    const targetRoot = this.resolveManagedTargetRoot(input.scope, workspacePath, true);
    if (!targetRoot.ok) {
      return {
        ok: false,
        error: targetRoot.error,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const destDir = path.join(targetRoot.realDir, manifest.id);
    const siblingConflict = this.findConflictingSiblingPluginDir(
      targetRoot.realDir,
      input.scope,
      manifest.id,
      destDir,
    );
    if (siblingConflict) {
      return {
        ok: false,
        error: `当前作用域目录「${siblingConflict}」已声明相同的插件 ID "${manifest.id}"，请先卸载冲突目录或更换插件 ID。`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    if (!input.overwrite && pathExistsIncludingSymlink(destDir)) {
      return {
        ok: false,
        error: `当前作用域已存在插件 "${manifest.id}"，如需覆盖请启用覆盖选项或更换插件 ID。`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const stagingDir = path.join(
      targetRoot.realDir,
      `.staging-${manifest.id}-${randomUUID().slice(0, 8)}`,
    );
    try {
      fs.mkdirSync(stagingDir, {
        recursive: true,
        mode: input.scope === "global" ? 0o700 : 0o755,
      });
      for (const file of normalizedFiles) {
        const destFile = path.resolve(stagingDir, file.relativePath);
        if (!isPathInsideOrEqual(destFile, stagingDir) || destFile === stagingDir) {
          throw new Error(`插件资源路径越界：${file.relativePath}`);
        }
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.writeFileSync(destFile, file.content, "utf8");
      }
      // Write validated manifest LAST as defense-in-depth so bundled files can never overwrite it.
      fs.writeFileSync(
        path.join(stagingDir, PLUGIN_MANIFEST_FILENAME),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      );
      swapStagedDir(stagingDir, destDir);
    } catch (error) {
      if (fs.existsSync(stagingDir)) {
        try {
          fs.rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      return {
        ok: false,
        error: `创建本地插件失败：${error instanceof Error ? error.message : String(error)}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const existingState = this.store.getPluginState(manifest.id);
    const mergedSettings = sanitizeSettingsAgainstSchema(
      manifest,
      existingState?.settings ?? {},
      buildDefaultSettingsForManifest(manifest),
    );
    this.store.upsertPluginState(manifest.id, {
      enabled: true,
      settings: mergedSettings,
      installedAt: new Date().toISOString(),
      source: "local",
    });
    this.invalidateScanCache();

    this.notifyUpdated(workspacePath);
    const snapshot = this.getSnapshot(workspacePath);
    const createdPlugin = snapshot.installed.find(
      (p) => p.id === manifest.id && p.scope === input.scope,
    );
    return {
      ok: true,
      ...(createdPlugin ? { plugin: createdPlugin } : {}),
      snapshot,
    };
  }

  installMarketplacePlugin(
    pluginId: string,
    scope: PluginScope,
    workspacePath?: string | null,
    registryId?: string,
  ): {
    ok: boolean;
    error?: string;
    plugin?: InstalledPluginRecord;
    snapshot: PluginLibrarySnapshot;
  } {
    if (!isValidPluginId(pluginId)) {
      return { ok: false, error: "无效的插件 ID。", snapshot: this.getSnapshot(workspacePath) };
    }

    const entry = this.findMarketplaceEntry(pluginId, registryId);
    if (!entry) {
      return {
        ok: false,
        error: `插件市场中未找到插件：${pluginId}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const validated = validatePluginManifest(entry.manifest);
    if (!validated.ok) {
      return {
        ok: false,
        error: `插件清单校验失败：${validated.errors.join("；")}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }
    const { manifest } = validated;

    const targetRoot = this.resolveManagedTargetRoot(scope, workspacePath, true);
    if (!targetRoot.ok) {
      return { ok: false, error: targetRoot.error, snapshot: this.getSnapshot(workspacePath) };
    }

    const destDir = path.join(targetRoot.realDir, manifest.id);
    const siblingConflict = this.findConflictingSiblingPluginDir(
      targetRoot.realDir,
      scope,
      manifest.id,
      destDir,
    );
    if (siblingConflict) {
      return {
        ok: false,
        error: `当前作用域目录「${siblingConflict}」已声明相同的插件 ID "${manifest.id}"，请先卸载冲突目录后再安装。`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const stagingDir = path.join(
      targetRoot.realDir,
      `.staging-${manifest.id}-${randomUUID().slice(0, 8)}`,
    );

    try {
      fs.mkdirSync(stagingDir, { recursive: true, mode: scope === "global" ? 0o700 : 0o755 });
      const writtenRelLower = new Set<string>();
      for (const file of entry.files ?? []) {
        if (!isSafeRelativePluginPath(file.relativePath, [".md", ".txt", ".json"])) {
          throw new Error(`非法插件资源路径：${file.relativePath}`);
        }
        const relTrimmed = file.relativePath.trim();
        const relLower = relTrimmed.toLowerCase();
        if (relLower === PLUGIN_MANIFEST_FILENAME.toLowerCase()) {
          throw new Error(`安全限制：插件资源文件禁止覆盖 ${PLUGIN_MANIFEST_FILENAME}`);
        }
        if (writtenRelLower.has(relLower)) continue;
        writtenRelLower.add(relLower);
        const destFile = path.resolve(stagingDir, relTrimmed);
        if (!isPathInsideOrEqual(destFile, stagingDir) || destFile === stagingDir) {
          throw new Error(`插件资源路径越界：${relTrimmed}`);
        }
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.writeFileSync(destFile, file.content, "utf8");
      }
      // Write validated manifest LAST as defense-in-depth so bundled files can never overwrite it.
      fs.writeFileSync(
        path.join(stagingDir, PLUGIN_MANIFEST_FILENAME),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      );
      swapStagedDir(stagingDir, destDir);
    } catch (error) {
      if (fs.existsSync(stagingDir)) {
        try {
          fs.rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      return {
        ok: false,
        error: `安装插件失败：${error instanceof Error ? error.message : String(error)}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    const existingState = this.store.getPluginState(manifest.id);
    const mergedSettings = sanitizeSettingsAgainstSchema(
      manifest,
      existingState?.settings ?? {},
      buildDefaultSettingsForManifest(manifest),
    );
    this.store.upsertPluginState(manifest.id, {
      enabled: true,
      settings: mergedSettings,
      installedAt: new Date().toISOString(),
      source: entry.source === "builtin" ? "marketplace" : "remote",
      ...(entry.registryId ? { registryId: entry.registryId } : {}),
    });
    this.invalidateScanCache();

    this.notifyUpdated(workspacePath);
    const snapshot = this.getSnapshot(workspacePath);
    const installedPlugin = snapshot.installed.find(
      (p) => p.id === manifest.id && p.scope === scope,
    );
    return {
      ok: true,
      ...(installedPlugin ? { plugin: installedPlugin } : {}),
      snapshot,
    };
  }

  resolveManagedPluginDir(input: {
    pluginId?: string;
    scope: PluginScope;
    workspacePath?: string | null;
    createRootIfMissing?: boolean;
    requireUninstallable?: boolean;
  }): { ok: true; dir: string } | { ok: false; error: string } {
    const rootRes = this.resolveManagedTargetRoot(
      input.scope,
      input.workspacePath,
      Boolean(input.createRootIfMissing && !input.pluginId),
    );
    if (!rootRes.ok) return rootRes;

    if (!input.pluginId) {
      return { ok: true, dir: rootRes.realDir };
    }
    if (!isValidPluginId(input.pluginId)) {
      return { ok: false, error: "无效的插件 ID。" };
    }

    // Resolve strictly via scanned manifests so a mismatched folder name can never be deleted
    // or opened under another plugin's ID.
    const scanned = this.scanPluginsRoot(rootRes.realDir, input.scope);
    const match = scanned.plugins.find((p) => p.id === input.pluginId);
    if (!match) {
      return { ok: false, error: `未找到插件目录：${input.pluginId}` };
    }
    if (input.requireUninstallable && !match.canUninstall) {
      return { ok: false, error: "安全限制：拒绝操作符号链接或非受管插件目录。" };
    }

    const candidateDir = match.installDir;
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(candidateDir);
    } catch {
      return { ok: false, error: "无法访问插件目录。" };
    }
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      return { ok: false, error: "安全限制：拒绝操作符号链接或非目录插件路径。" };
    }
    const realDir = tryRealpath(candidateDir);
    if (
      !realDir ||
      !isPathInsideOrEqual(realDir, rootRes.realDir) ||
      path.dirname(realDir) !== rootRes.realDir
    ) {
      return { ok: false, error: "安全限制：插件路径不在受管插件目录内。" };
    }
    return { ok: true, dir: realDir };
  }

  private isPluginInstalledInOtherWorkspaces(
    pluginId: string,
    excludedWorkspacePath: string | null,
  ): boolean {
    const checkedDirs = new Set<string>();
    const globalDir = this.resolveSafeGlobalPluginsDir(false);
    if (globalDir.ok) {
      checkedDirs.add(globalDir.realDir);
    }
    if (excludedWorkspacePath) {
      const excludedWsDir = this.resolveSafeWorkspacePluginsDir(excludedWorkspacePath, false);
      if (excludedWsDir.ok) {
        checkedDirs.add(excludedWsDir.realDir);
      }
    }

    const workspaces = this.store.getData({ includeAttachmentPreviews: false }).workspaces ?? [];
    for (const workspace of workspaces) {
      if (!workspace?.path || typeof workspace.path !== "string" || !workspace.path.trim()) {
        continue;
      }
      const wsDir = this.resolveSafeWorkspacePluginsDir(workspace.path, false);
      if (!wsDir.ok) continue;
      if (checkedDirs.has(wsDir.realDir)) continue;
      checkedDirs.add(wsDir.realDir);

      const scanned = this.scanPluginsRoot(wsDir.realDir, "workspace");
      if (scanned.plugins.some((p) => p.id === pluginId)) {
        return true;
      }
    }
    return false;
  }

  uninstallPlugin(
    pluginId: string,
    scope: PluginScope,
    workspacePath?: string | null,
  ): { ok: boolean; error?: string; snapshot: PluginLibrarySnapshot } {
    const resolved = this.resolveManagedPluginDir({
      pluginId,
      scope,
      workspacePath,
      createRootIfMissing: false,
      requireUninstallable: true,
    });
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, snapshot: this.getSnapshot(workspacePath) };
    }

    try {
      fs.rmSync(resolved.dir, { recursive: true, force: true });
    } catch (error) {
      return {
        ok: false,
        error: `卸载插件失败：${error instanceof Error ? error.message : String(error)}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }
    this.invalidateScanCache();

    // Remove persisted state (including secrets) once no copy remains in the global dir,
    // current workspace, or any other registered workspace, reusing this single
    // post-uninstall scan for the returned snapshot.
    const normalizedWs = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    const postScan = this.scanAll(normalizedWs);
    const remaining =
      postScan.installed.some((p) => p.id === pluginId) ||
      this.isPluginInstalledInOtherWorkspaces(pluginId, normalizedWs);
    if (!remaining) {
      this.store.removePluginState(pluginId);
      this.invalidateScanCache();
    }

    this.notifyUpdated(normalizedWs);
    return { ok: true, snapshot: this.buildSnapshotFromScan(normalizedWs, postScan) };
  }

  /**
   * Reads the validated manifest and bundled `.md`/`.txt` resource files of an installed plugin
   * for safe in-app editing or portable export.
   * CRITICAL SECURITY INVARIANT: Persisted LocalStore `settings` and `secret` values are NEVER returned.
   */
  readPluginEditableSource(input: ReadPluginEditableSourceInput): ReadPluginEditableSourceResult {
    if (
      !input ||
      typeof input !== "object" ||
      !isValidPluginId(input.pluginId) ||
      (input.scope !== "global" && input.scope !== "workspace")
    ) {
      return { ok: false, error: "无效的插件源码读取参数。" };
    }

    const resolved = this.resolveManagedPluginDir({
      pluginId: input.pluginId,
      scope: input.scope,
      workspacePath: input.workspacePath,
      createRootIfMissing: false,
    });
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }

    const manifestPath = path.join(resolved.dir, PLUGIN_MANIFEST_FILENAME);
    let manifestStat: fs.Stats;
    try {
      manifestStat = fs.lstatSync(manifestPath);
    } catch {
      return { ok: false, error: `插件清单文件不存在：${PLUGIN_MANIFEST_FILENAME}` };
    }
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      return {
        ok: false,
        error: `安全限制：拒绝读取符号链接或非文件清单 ${PLUGIN_MANIFEST_FILENAME}。`,
      };
    }

    const manifestRead = readContainedRegularFileUtf8(
      resolved.dir,
      PLUGIN_MANIFEST_FILENAME,
      MAX_MANIFEST_BYTES,
    );
    if (!manifestRead.ok) {
      return { ok: false, error: `无法读取插件清单：${manifestRead.error}` };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(manifestRead.content);
    } catch {
      return { ok: false, error: `${PLUGIN_MANIFEST_FILENAME} 不是合法 JSON。` };
    }

    const validated = validatePluginManifest(rawJson);
    if (!validated.ok) {
      return {
        ok: false,
        error: `插件清单校验失败：${validated.errors.slice(0, 4).join("；")}`,
      };
    }
    const { manifest } = validated;
    if (manifest.id !== input.pluginId) {
      return {
        ok: false,
        error: `插件清单 ID 不匹配：期望 "${input.pluginId}"，实际 "${manifest.id}"。`,
      };
    }

    const requiredSkillFiles = new Map<string, string>();
    for (const skill of manifest.contributes.skills ?? []) {
      if (skill.file) {
        requiredSkillFiles.set(skill.file, skill.name);
      }
    }

    const files: PluginMarketplaceFile[] = [];
    const seenLower = new Set<string>();
    let totalChars = 0;

    const collectBundledFiles = (
      currentDir: string,
      relPrefix: string,
      depth: number,
    ): string | null => {
      if (depth > MAX_IMPORT_DEPTH) {
        return `插件目录嵌套层级超过限制（最大 ${MAX_IMPORT_DEPTH} 层）。`;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs
          .readdirSync(currentDir, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch (error) {
        return `无法读取插件目录：${error instanceof Error ? error.message : String(error)}`;
      }

      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const fullPath = path.join(currentDir, entry.name);
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

        let lstat: fs.Stats;
        try {
          lstat = fs.lstatSync(fullPath);
        } catch {
          return `无法读取文件元数据：${relPath}`;
        }

        if (lstat.isSymbolicLink()) {
          // Fail closed if a symlink sits on or above any declared skill file; ignore stray symlinks otherwise.
          const blocksRequired =
            requiredSkillFiles.has(relPath) ||
            Array.from(requiredSkillFiles.keys()).some((req) => req.startsWith(`${relPath}/`));
          if (blocksRequired) {
            return `安全限制：插件规则路径包含符号链接（${relPath}），已拒绝读取。`;
          }
          continue;
        }

        if (lstat.isDirectory()) {
          const subErr = collectBundledFiles(fullPath, relPath, depth + 1);
          if (subErr) return subErr;
          continue;
        }

        if (!lstat.isFile()) continue;
        const relLower = relPath.toLowerCase();
        if (relLower === PLUGIN_MANIFEST_FILENAME.toLowerCase()) continue;
        if (!isSafeRelativePluginPath(relPath, [".md", ".txt"])) continue;
        if (seenLower.has(relLower)) continue;

        if (files.length >= MAX_MARKETPLACE_FILES_PER_PLUGIN) {
          return `插件资源文件数量超过上限（最多 ${MAX_MARKETPLACE_FILES_PER_PLUGIN} 个）。`;
        }

        const readRes = readContainedRegularFileUtf8(
          resolved.dir,
          relPath,
          Math.min(MAX_IMPORT_SINGLE_FILE_BYTES, MAX_MARKETPLACE_FILE_CHARS * 4),
        );
        if (!readRes.ok) {
          return `无法读取插件资源文件 ${relPath}：${readRes.error}`;
        }
        if (readRes.content.includes("\0")) {
          return `安全限制：插件资源文件不能包含空字节：${relPath}`;
        }
        if (readRes.content.length > MAX_MARKETPLACE_FILE_CHARS) {
          return `插件资源文件超过单文件长度上限（${MAX_MARKETPLACE_FILE_CHARS} 字符）：${relPath}`;
        }
        totalChars += readRes.content.length;
        if (totalChars > MAX_MARKETPLACE_TOTAL_FILES_CHARS) {
          return `插件资源文件总大小超过上限（${MAX_MARKETPLACE_TOTAL_FILES_CHARS} 字符）。`;
        }

        seenLower.add(relLower);
        files.push({ relativePath: relPath, content: readRes.content });
      }
      return null;
    };

    const walkErr = collectBundledFiles(resolved.dir, "", 0);
    if (walkErr) {
      return { ok: false, error: walkErr };
    }

    // Verify all declared file-backed skills were safely collected
    const collectedPaths = new Set(files.map((f) => f.relativePath));
    for (const [reqFile, skillName] of requiredSkillFiles) {
      if (!collectedPaths.has(reqFile)) {
        return {
          ok: false,
          error: `技能「${skillName}」引用的规则文件缺失或不可读取：${reqFile}`,
        };
      }
    }

    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return {
      ok: true,
      manifest,
      files,
    };
  }

  /**
   * Exports an installed plugin as a portable, single-entry Registry/Shareable JSON bundle
   * containing ONLY the validated manifest and bundled `.md`/`.txt` resource files.
   * CRITICAL SECURITY INVARIANT: Persisted LocalStore `settings` and `secret` values are NEVER exported.
   */
  exportPluginBundle(input: ExportPluginBundleInput): ExportPluginBundleResult {
    const source = this.readPluginEditableSource(input);
    if (!source.ok || !source.manifest) {
      return { ok: false, error: source.error ?? "无法导出插件。" };
    }

    const { manifest } = source;
    const files = source.files ?? [];

    const exportPayload = {
      sdkVersion: PLUGIN_SDK_VERSION,
      schemaVersion: PLUGIN_SDK_VERSION,
      name: manifest.name,
      plugins: [
        {
          manifest,
          files,
        },
      ],
    };
    const bundleJson = `${JSON.stringify(exportPayload, null, 2)}\n`;
    if (Buffer.byteLength(bundleJson, "utf8") > MAX_REMOTE_REGISTRY_BYTES) {
      return {
        ok: false,
        error: `导出文件体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
      };
    }

    const safeVersion = manifest.version.replace(/[^a-zA-Z0-9._+-]/g, "-");
    const filename = `${manifest.id}-v${safeVersion}.orchestrator-plugin.json`;
    return {
      ok: true,
      bundleJson,
      filename,
    };
  }

  private formatSafeProbeUrlTarget(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return rawUrl;
    }
  }

  private resolveNonSecretAdapterEndpoint(
    manifest: PluginManifest,
    declarationEndpoint: string | undefined,
    persistedSettings: PluginSettingsMap | undefined,
  ): string | undefined {
    const schema = manifest.settingsSchema ?? [];
    const adapterCount = manifest.contributes.agentAdapters?.length ?? 0;
    if (persistedSettings && schema.length > 0) {
      for (const field of schema) {
        // CRITICAL SECURITY INVARIANT: never read `type: "secret"` fields for endpoint probing.
        if (field.type !== "string" || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
        const isEndpointField =
          field.key === "CUSTOM_AGENT_ENDPOINT" ||
          (adapterCount === 1 && /(?:^|_)ENDPOINT$/i.test(field.key));
        if (!isEndpointField) continue;
        const val = hasOwn(persistedSettings, field.key)
          ? persistedSettings[field.key]
          : undefined;
        if (typeof val === "string" && val.trim()) {
          return val.trim();
        }
      }
    }
    return declarationEndpoint?.trim() || undefined;
  }

  private async verifyRemoteHostDnsSafe(
    rawUrl: string,
    initialIsLoopback: boolean,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, error: "安全限制：目标 URL 无效。" };
    }
    const hostname = parsed.hostname;
    if (initialIsLoopback && isLoopbackHost(hostname)) {
      return { ok: true };
    }
    if (isLoopbackHost(hostname) || isPrivateOrRestrictedHost(hostname)) {
      return {
        ok: false,
        error: "安全限制：禁止访问回环、内网或云元数据地址。",
      };
    }
    if (isIpLiteralHost(hostname) || !this.dnsLookupImpl) {
      return { ok: true };
    }

    let records: Array<{ address: string; family?: number }>;
    try {
      records = await this.dnsLookupImpl(hostname);
    } catch {
      return {
        ok: false,
        error: "安全限制：目标域名 DNS 解析失败，已拒绝请求。",
      };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return {
        ok: false,
        error: "安全限制：目标域名未返回有效 IP 地址，已拒绝请求。",
      };
    }
    for (const record of records) {
      if (typeof record?.address !== "string" || isPrivateOrRestrictedHost(record.address)) {
        return {
          ok: false,
          error: "安全限制：目标域名解析到回环、内网或受限 IP（疑似 DNS 重绑定），已拦截请求。",
        };
      }
    }
    return { ok: true };
  }

  private async probeHttpAdapterEndpoint(
    rawUrl: string,
    protocol: PluginExternalAdapterProtocol,
    startedAt: number,
  ): Promise<ProbeExternalAdapterResult> {
    if (!isSafePluginUrl(rawUrl, true)) {
      const error = "安全限制：外接适配器端点必须为公网 https:// 或显式本地回环地址，禁止内网/云元数据地址。";
      return {
        ok: false,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        detail: error,
        error,
      };
    }

    const initialParsed = new URL(rawUrl);
    const initialIsLoopback = isLoopbackPluginUrl(rawUrl);
    const initialIsHttps = initialParsed.protocol === "https:";
    let currentUrl = rawUrl;
    const timeoutMs = Math.min(this.remoteFetchTimeoutMs, ADAPTER_PROBE_TIMEOUT_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    const doProbeRequest = async (url: string, method: "HEAD" | "GET") =>
      this.fetchImpl(url, {
        method,
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "application/json, text/plain, */*",
          "User-Agent": `Orchestrator-PluginSDK/${PLUGIN_SDK_VERSION}`,
        },
      });

    try {
      for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
        if (!isSafePluginUrl(currentUrl, initialIsLoopback)) {
          const error = "安全限制：外接适配器端点必须为公网 https:// 或显式本地回环地址，禁止内网/云元数据地址。";
          return {
            ok: false,
            reachable: false,
            protocol,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
            detail: error,
            error,
          };
        }

        const dnsCheck = await this.verifyRemoteHostDnsSafe(currentUrl, initialIsLoopback);
        if (!dnsCheck.ok) {
          return {
            ok: false,
            reachable: false,
            protocol,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
            detail: dnsCheck.error,
            error: dnsCheck.error,
          };
        }

        let response = await doProbeRequest(currentUrl, "HEAD");
        if (response.status === 405) {
          await response.body?.cancel().catch(() => undefined);
          response = await doProbeRequest(currentUrl, "GET");
        }

        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => undefined);
          const location = response.headers.get("location");
          if (!location || hop === MAX_REMOTE_REDIRECTS) {
            const error = "适配器端点重定向无效或次数过多。";
            return {
              ok: false,
              reachable: false,
              protocol,
              statusCode: response.status,
              latencyMs: Date.now() - startedAt,
              resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
              detail: error,
              error,
            };
          }
          let nextParsed: URL;
          try {
            nextParsed = new URL(location, currentUrl);
          } catch {
            const error = "适配器端点重定向目标 URL 无效。";
            return {
              ok: false,
              reachable: false,
              protocol,
              statusCode: response.status,
              latencyMs: Date.now() - startedAt,
              resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
              detail: error,
              error,
            };
          }
          const nextUrl = nextParsed.toString();
          if (initialIsHttps && nextParsed.protocol !== "https:") {
            const error = "安全限制：禁止从 HTTPS 降级重定向到非 HTTPS 地址。";
            return {
              ok: false,
              reachable: false,
              protocol,
              statusCode: response.status,
              latencyMs: Date.now() - startedAt,
              resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
              detail: error,
              error,
            };
          }
          if (!initialIsLoopback && isLoopbackPluginUrl(nextUrl)) {
            const error = "安全限制：禁止外部端点重定向到本地回环地址。";
            return {
              ok: false,
              reachable: false,
              protocol,
              statusCode: response.status,
              latencyMs: Date.now() - startedAt,
              resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
              detail: error,
              error,
            };
          }
          if (!isSafePluginUrl(nextUrl, initialIsLoopback)) {
            const error = "安全限制：拒绝重定向到非 HTTPS / 非回环地址。";
            return {
              ok: false,
              reachable: false,
              protocol,
              statusCode: response.status,
              latencyMs: Date.now() - startedAt,
              resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
              detail: error,
              error,
            };
          }
          currentUrl = nextUrl;
          continue;
        }

        await response.body?.cancel().catch(() => undefined);
        const latencyMs = Date.now() - startedAt;
        const resolvedTarget = this.formatSafeProbeUrlTarget(currentUrl);
        const status = response.status;

        if (status >= 200 && status < 300) {
          return {
            ok: true,
            reachable: true,
            protocol,
            statusCode: status,
            latencyMs,
            resolvedTarget,
            detail: `端点已连通（HTTP ${status}，耗时 ${latencyMs} ms）。`,
          };
        }
        if (status === 401 || status === 403) {
          return {
            ok: true,
            reachable: true,
            protocol,
            statusCode: status,
            latencyMs,
            resolvedTarget,
            detail: `端点已响应（HTTP ${status}，运行时将使用已配置的鉴权凭据）。`,
          };
        }
        if (status === 400 || status === 405 || status === 415 || status === 422) {
          return {
            ok: true,
            reachable: true,
            protocol,
            statusCode: status,
            latencyMs,
            resolvedTarget,
            detail: `端点已连通（HTTP ${status}，接口仅接受运行时 POST 请求）。`,
          };
        }
        return {
          ok: true,
          reachable: false,
          protocol,
          statusCode: status,
          latencyMs,
          resolvedTarget,
          detail: `端点返回异常状态码（HTTP ${status}）。`,
        };
      }

      const error = "适配器端点重定向次数过多。";
      return {
        ok: false,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
        detail: error,
        error,
      };
    } catch (error) {
      const isAbort = error instanceof Error && error.name === "AbortError";
      const detail = isAbort
        ? "端点探测超时（5 秒内未响应）。"
        : "无法连接到目标端点（服务未启动或网络不可达）。";
      return {
        ok: true,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        resolvedTarget: this.formatSafeProbeUrlTarget(currentUrl),
        detail,
        error: isAbort ? "timeout" : "unreachable",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private probeCliAdapterCommand(
    rawCommand: string | undefined,
    rawEntry: string | undefined,
    pluginRealDir: string,
    protocol: PluginExternalAdapterProtocol,
    startedAt: number,
  ): ProbeExternalAdapterResult {
    const trimmed = rawCommand?.trim() ?? "";
    if (!trimmed) {
      return {
        ok: true,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        detail: "适配器未声明可执行的 CLI 命令。",
      };
    }
    if (/[\0\r\n]/.test(trimmed)) {
      const error = "安全限制：CLI 命令路径包含非法控制字符。";
      return {
        ok: false,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        detail: error,
        error,
      };
    }

    const expanded = expandHomePath(trimmed);
    let resolvedBin: string | null = null;
    if (trimmed.includes("/") || trimmed.includes("\\")) {
      if (path.isAbsolute(expanded)) {
        resolvedBin = isExecutableFile(expanded) ? expanded : null;
      } else {
        const candidate = path.resolve(pluginRealDir, expanded);
        if (!isPathInsideOrEqual(candidate, pluginRealDir)) {
          const error = "安全限制：相对 CLI 路径越界，已拒绝探测。";
          return {
            ok: false,
            reachable: false,
            protocol,
            latencyMs: Date.now() - startedAt,
            detail: error,
            error,
          };
        }
        const realCandidate = tryRealpath(candidate);
        if (realCandidate && !isPathInsideOrEqual(realCandidate, pluginRealDir)) {
          const error = "安全限制：相对 CLI 路径通过软链接逃逸插件目录，已拒绝探测。";
          return {
            ok: false,
            reachable: false,
            protocol,
            latencyMs: Date.now() - startedAt,
            detail: error,
            error,
          };
        }
        resolvedBin = realCandidate && isExecutableFile(realCandidate) ? realCandidate : null;
      }
    } else {
      resolvedBin = findInPath(trimmed);
    }

    if (!resolvedBin) {
      return {
        ok: true,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        detail: `未找到可执行 CLI「${trimmed}」（请确认已安装且具备可执行权限）。`,
      };
    }

    if (rawEntry?.trim()) {
      const entryRel = rawEntry.trim();
      const entryCandidate = path.resolve(pluginRealDir, entryRel);
      if (!isPathInsideOrEqual(entryCandidate, pluginRealDir)) {
        const error = `安全限制：入口脚本路径越界（${entryRel}）。`;
        return {
          ok: false,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          resolvedTarget: resolvedBin,
          detail: error,
          error,
        };
      }
      let entryStat: fs.Stats;
      try {
        entryStat = fs.lstatSync(entryCandidate);
      } catch {
        return {
          ok: true,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          resolvedTarget: resolvedBin,
          detail: `CLI「${resolvedBin}」可用，但入口脚本不存在：${entryRel}`,
        };
      }
      const realEntry = tryRealpath(entryCandidate);
      if (
        entryStat.isSymbolicLink() ||
        !entryStat.isFile() ||
        !realEntry ||
        !isPathInsideOrEqual(realEntry, pluginRealDir)
      ) {
        const error = `安全限制：入口脚本为符号链接或不在插件目录内（${entryRel}）。`;
        return {
          ok: false,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          resolvedTarget: resolvedBin,
          detail: error,
          error,
        };
      }
    }

    return {
      ok: true,
      reachable: true,
      protocol,
      latencyMs: Date.now() - startedAt,
      resolvedTarget: resolvedBin,
      detail: `已检测到可执行 CLI：${resolvedBin}`,
    };
  }

  /**
   * Probes connectivity or executable availability of a declared external agent adapter
   * without spawning untrusted binaries or leaking secret settings.
   */
  async probeExternalAdapter(
    input: ProbeExternalAdapterInput,
  ): Promise<ProbeExternalAdapterResult> {
    const startedAt = Date.now();
    if (
      !input ||
      typeof input !== "object" ||
      !isValidPluginId(input.pluginId) ||
      typeof input.adapterId !== "string" ||
      !input.adapterId.trim() ||
      (input.scope !== "global" && input.scope !== "workspace")
    ) {
      const error = "无效的外接适配器探测参数。";
      return { ok: false, reachable: false, latencyMs: 0, detail: error, error };
    }

    const resolved = this.resolveManagedPluginDir({
      pluginId: input.pluginId,
      scope: input.scope,
      workspacePath: input.workspacePath,
      createRootIfMissing: false,
    });
    if (!resolved.ok) {
      return {
        ok: false,
        reachable: false,
        latencyMs: Date.now() - startedAt,
        detail: resolved.error,
        error: resolved.error,
      };
    }

    const manifestPath = path.join(resolved.dir, PLUGIN_MANIFEST_FILENAME);
    let manifestStat: fs.Stats;
    try {
      manifestStat = fs.lstatSync(manifestPath);
    } catch {
      const error = `插件清单文件不存在：${PLUGIN_MANIFEST_FILENAME}`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      const error = `安全限制：拒绝读取符号链接或非文件清单 ${PLUGIN_MANIFEST_FILENAME}。`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }

    const manifestRead = readContainedRegularFileUtf8(
      resolved.dir,
      PLUGIN_MANIFEST_FILENAME,
      MAX_MANIFEST_BYTES,
    );
    if (!manifestRead.ok) {
      const error = `无法读取插件清单：${manifestRead.error}`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(manifestRead.content);
    } catch {
      const error = `${PLUGIN_MANIFEST_FILENAME} 不是合法 JSON。`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }

    const validated = validatePluginManifest(rawJson);
    if (!validated.ok) {
      const error = `插件清单校验失败：${validated.errors.slice(0, 4).join("；")}`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }
    const { manifest } = validated;
    if (manifest.id !== input.pluginId) {
      const error = `插件清单 ID 不匹配：期望 "${input.pluginId}"，实际 "${manifest.id}"。`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }

    const adapterId = input.adapterId.trim();
    const declaration = manifest.contributes.agentAdapters?.find((a) => a.id === adapterId);
    if (!declaration) {
      const error = `未在插件 "${manifest.id}" 中找到外接适配器 "${adapterId}"。`;
      return { ok: false, reachable: false, latencyMs: Date.now() - startedAt, detail: error, error };
    }

    const persistedSettings = this.store.getPluginState(manifest.id)?.settings;
    const targetUrl = this.resolveNonSecretAdapterEndpoint(
      manifest,
      declaration.endpoint,
      persistedSettings,
    );

    if (declaration.protocol === "http-bridge") {
      if (!targetUrl) {
        return {
          ok: true,
          reachable: false,
          protocol: "http-bridge",
          latencyMs: Date.now() - startedAt,
          detail: "未声明或未配置 HTTP Bridge 端点 URL。",
        };
      }
      return this.probeHttpAdapterEndpoint(targetUrl, "http-bridge", startedAt);
    }

    if (declaration.protocol === "cli-ndjson") {
      return this.probeCliAdapterCommand(
        declaration.command,
        declaration.entry,
        resolved.dir,
        "cli-ndjson",
        startedAt,
      );
    }

    // mcp-agent: prefer HTTP endpoint probe when declared, otherwise non-executing CLI availability check
    if (targetUrl) {
      return this.probeHttpAdapterEndpoint(targetUrl, "mcp-agent", startedAt);
    }
    if (declaration.command?.trim()) {
      return this.probeCliAdapterCommand(
        declaration.command,
        declaration.entry,
        resolved.dir,
        "mcp-agent",
        startedAt,
      );
    }
    return {
      ok: true,
      reachable: false,
      protocol: "mcp-agent",
      latencyMs: Date.now() - startedAt,
      detail: "MCP Agent 适配器未声明可探测的 endpoint 或 command。",
    };
  }

  private async fetchRemoteRegistryJson(
    rawUrl: string,
  ): Promise<{ ok: true; payload: unknown } | { ok: false; error: string }> {
    if (!isSafePluginUrl(rawUrl, true)) {
      return {
        ok: false,
        error: "安全限制：Registry URL 必须为公网 https:// 或本地回环地址，禁止内网/云元数据地址。",
      };
    }
    const initialParsed = new URL(rawUrl);
    const initialIsLoopback = isLoopbackPluginUrl(rawUrl);
    const initialIsHttps = initialParsed.protocol === "https:";
    let currentUrl = rawUrl;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.remoteFetchTimeoutMs);
    timer.unref?.();

    try {
      for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
        if (!isSafePluginUrl(currentUrl, initialIsLoopback)) {
          return {
            ok: false,
            error: "安全限制：Registry URL 必须为公网 https:// 或本地回环地址，禁止内网/云元数据地址。",
          };
        }

        const dnsCheck = await this.verifyRemoteHostDnsSafe(currentUrl, initialIsLoopback);
        if (!dnsCheck.ok) {
          return { ok: false, error: dnsCheck.error };
        }

        const response = await this.fetchImpl(currentUrl, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": `Orchestrator-PluginSDK/${PLUGIN_SDK_VERSION}`,
          },
        });

        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => undefined);
          const location = response.headers.get("location");
          if (!location || hop === MAX_REMOTE_REDIRECTS) {
            return { ok: false, error: "Registry 重定向无效或次数过多。" };
          }
          let nextParsed: URL;
          try {
            nextParsed = new URL(location, currentUrl);
          } catch {
            return { ok: false, error: "Registry 重定向目标 URL 无效。" };
          }
          const nextUrl = nextParsed.toString();
          if (initialIsHttps && nextParsed.protocol !== "https:") {
            return { ok: false, error: "安全限制：禁止从 HTTPS 降级重定向到非 HTTPS 地址。" };
          }
          if (!initialIsLoopback && isLoopbackPluginUrl(nextUrl)) {
            return { ok: false, error: "安全限制：禁止外部 Registry 重定向到本地回环地址。" };
          }
          if (!isSafePluginUrl(nextUrl, initialIsLoopback)) {
            return { ok: false, error: "安全限制：拒绝重定向到非 HTTPS / 非回环地址。" };
          }
          currentUrl = nextUrl;
          continue;
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return { ok: false, error: `Registry 请求失败（HTTP ${response.status}）。` };
        }

        const contentLengthHeader = response.headers.get("content-length");
        if (contentLengthHeader) {
          const declaredBytes = Number(contentLengthHeader);
          if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REMOTE_REGISTRY_BYTES) {
            await response.body?.cancel().catch(() => undefined);
            return {
              ok: false,
              error: `Registry 响应体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
            };
          }
        }

        // Read response stream with strict byte ceiling to prevent memory exhaustion
        let rawText: string;
        if (response.body && typeof response.body.getReader === "function") {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value) continue;
              totalBytes += value.byteLength;
              if (totalBytes > MAX_REMOTE_REGISTRY_BYTES) {
                await reader.cancel().catch(() => undefined);
                return {
                  ok: false,
                  error: `Registry 响应体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
                };
              }
              chunks.push(value);
            }
          } finally {
            reader.releaseLock();
          }
          rawText = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
        } else {
          const buf = Buffer.from(await response.arrayBuffer());
          if (buf.byteLength > MAX_REMOTE_REGISTRY_BYTES) {
            return {
              ok: false,
              error: `Registry 响应体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
            };
          }
          rawText = buf.toString("utf8");
        }

        try {
          return { ok: true, payload: JSON.parse(rawText) };
        } catch {
          return { ok: false, error: "Registry 返回内容不是合法 JSON。" };
        }
      }
      return { ok: false, error: "Registry 重定向次数超过上限。" };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, error: `Registry 拉取超时（>${this.remoteFetchTimeoutMs}ms）。` };
      }
      return {
        ok: false,
        error: `Registry 网络请求失败：${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchAndCacheSingleRegistry(
    registry: PluginRegistryConfig,
    adoptRemoteName = false,
  ): Promise<{ ok: true; updated: PluginRegistryConfig } | { ok: false; error: string; updated: PluginRegistryConfig }> {
    const fetched = await this.fetchRemoteRegistryJson(registry.url);
    if (!fetched.ok) {
      return {
        ok: false,
        error: fetched.error,
        updated: { ...registry, lastError: fetched.error },
      };
    }
    const parsed = parseRemoteRegistryPayload(fetched.payload, {
      id: registry.id,
      name: registry.name,
    });
    if (!parsed.ok) {
      return {
        ok: false,
        error: parsed.error,
        updated: { ...registry, lastError: parsed.error },
      };
    }
    this.remoteEntriesByRegistryId.set(registry.id, parsed.entries);
    const updated: PluginRegistryConfig = {
      ...registry,
      ...(parsed.name && (adoptRemoteName || !registry.name) ? { name: parsed.name } : {}),
      lastFetchedAt: new Date().toISOString(),
    };
    delete updated.lastError;
    return { ok: true, updated };
  }

  async addPluginRegistry(input: {
    name?: string;
    url: string;
    workspacePath?: string | null;
  }): Promise<{
    ok: boolean;
    error?: string;
    fetchError?: string;
    registry?: PluginRegistryConfig;
    snapshot: PluginLibrarySnapshot;
  }> {
    const rawUrl = typeof input?.url === "string" ? input.url.trim() : "";
    if (!isSafePluginUrl(rawUrl, true)) {
      return {
        ok: false,
        error: "安全限制：Registry URL 仅允许公网 https:// 或本地回环 http://127.0.0.1 / localhost 地址。",
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }

    const canonicalUrl = canonicalizePluginRegistryUrl(rawUrl);
    const existing = this.store.getPluginRegistries();
    if (existing.length >= MAX_PLUGIN_REGISTRIES) {
      return {
        ok: false,
        error: `插件市场源数量已达上限（最多 ${MAX_PLUGIN_REGISTRIES} 个），请先移除不需要的源。`,
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }
    if (existing.some((item) => canonicalizePluginRegistryUrl(item.url) === canonicalUrl)) {
      return {
        ok: false,
        error: "该 Registry URL 已存在，无需重复添加。",
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }

    let defaultName = canonicalUrl;
    try {
      const parsedUrl = new URL(canonicalUrl);
      defaultName = parsedUrl.hostname;
    } catch {
      // fallback
    }
    const hasExplicitName = typeof input?.name === "string" && input.name.trim().length > 0;
    const cleanName = hasExplicitName ? input.name!.trim().slice(0, 80) : defaultName;

    const newRegistry: PluginRegistryConfig = {
      id: `reg_${randomUUID().slice(0, 10)}`,
      name: cleanName,
      url: canonicalUrl,
      enabled: true,
      addedAt: new Date().toISOString(),
    };

    const fetchResult = await this.fetchAndCacheSingleRegistry(newRegistry, !hasExplicitName);
    const savedRegistry = fetchResult.updated;
    // Re-read after awaiting network fetch to avoid clobbering concurrent registry edits.
    const latest = this.store.getPluginRegistries();
    if (latest.some((item) => canonicalizePluginRegistryUrl(item.url) === canonicalUrl)) {
      this.remoteEntriesByRegistryId.delete(newRegistry.id);
      return {
        ok: false,
        error: "该 Registry URL 已存在，无需重复添加。",
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }
    if (latest.length >= MAX_PLUGIN_REGISTRIES) {
      this.remoteEntriesByRegistryId.delete(newRegistry.id);
      return {
        ok: false,
        error: `插件市场源数量已达上限（最多 ${MAX_PLUGIN_REGISTRIES} 个），请先移除不需要的源。`,
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }
    this.store.savePluginRegistries([...latest, savedRegistry]);
    this.notifyUpdated(input?.workspacePath);

    return {
      ok: true,
      ...(fetchResult.ok ? {} : { fetchError: fetchResult.error }),
      registry: savedRegistry,
      snapshot: this.getSnapshot(input?.workspacePath),
    };
  }

  removePluginRegistry(
    registryId: string,
    workspacePath?: string | null,
  ): { ok: boolean; error?: string; snapshot: PluginLibrarySnapshot } {
    if (typeof registryId !== "string" || !registryId.trim()) {
      return { ok: false, error: "无效的 Registry ID。", snapshot: this.getSnapshot(workspacePath) };
    }
    const existing = this.store.getPluginRegistries();
    const filtered = existing.filter((item) => item.id !== registryId);
    if (filtered.length === existing.length) {
      return {
        ok: false,
        error: "未找到指定的 Registry。",
        snapshot: this.getSnapshot(workspacePath),
      };
    }
    this.remoteEntriesByRegistryId.delete(registryId);
    this.store.savePluginRegistries(filtered);
    this.notifyUpdated(workspacePath);
    return { ok: true, snapshot: this.getSnapshot(workspacePath) };
  }

  async refreshPluginRegistries(workspacePath?: string | null): Promise<{
    ok: boolean;
    errors: Array<{ registryId: string; error: string }>;
    snapshot: PluginLibrarySnapshot;
  }> {
    const initialRegistries = this.store.getPluginRegistries();
    if (initialRegistries.length === 0) {
      return { ok: true, errors: [], snapshot: this.getSnapshot(workspacePath) };
    }

    const updatedById = new Map<string, PluginRegistryConfig>();
    const enabledRegistries = initialRegistries.filter((reg) => reg.enabled);
    const orderedErrors: Array<{ registryId: string; error: string } | null> = Array.from(
      { length: enabledRegistries.length },
      () => null,
    );

    if (enabledRegistries.length > 0) {
      let nextIdx = 0;
      const workerCount = Math.min(MAX_CONCURRENT_REGISTRY_REFRESHES, enabledRegistries.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (nextIdx < enabledRegistries.length) {
          const currentIdx = nextIdx;
          nextIdx += 1;
          const reg = enabledRegistries[currentIdx];
          const res = await this.fetchAndCacheSingleRegistry(reg);
          updatedById.set(reg.id, res.updated);
          if (!res.ok) {
            orderedErrors[currentIdx] = { registryId: reg.id, error: res.error };
          }
        }
      });
      await Promise.all(workers);
    }

    const errors = orderedErrors.filter(
      (item): item is { registryId: string; error: string } => item !== null,
    );

    // Re-read current registries after async fetches so concurrent adds/removes are preserved
    // and removed registries are never resurrected or left cached.
    const latest = this.store.getPluginRegistries();
    const latestIds = new Set(latest.map((item) => item.id));
    for (const fetchedId of updatedById.keys()) {
      if (!latestIds.has(fetchedId)) {
        this.remoteEntriesByRegistryId.delete(fetchedId);
      }
    }
    const merged = latest.map((item) => updatedById.get(item.id) ?? item);

    this.store.savePluginRegistries(merged);
    this.notifyUpdated(workspacePath);
    return {
      ok: errors.length === 0,
      errors,
      snapshot: this.getSnapshot(workspacePath),
    };
  }
}
