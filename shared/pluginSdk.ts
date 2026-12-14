import type {
  AgentId,
  PermissionMode,
  ReadOnlyEnforcementLevel,
  ReasoningEffort,
} from "./types";

export const PLUGIN_SDK_VERSION = "1.0" as const;
export const PLUGIN_MANIFEST_FILENAME = "orchestrator.plugin.json" as const;

export const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9._-]{1,63}$/;
export const PLUGIN_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const PLUGIN_ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
export const PLUGIN_SEMVER_REGEX =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const FORBIDDEN_PLUGIN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const MAX_PLUGIN_SLASH_COMMANDS = 32;
export const MAX_PLUGIN_SKILLS = 24;
export const MAX_PLUGIN_MCP_SERVERS = 16;
export const MAX_PLUGIN_AGENT_ADAPTERS = 8;
export const MAX_PLUGIN_SETTINGS_FIELDS = 24;
export const MAX_PLUGIN_TAGS = 12;
export const MAX_PLUGIN_SKILL_KEYWORDS = 16;
export const MAX_PLUGIN_SKILL_KEYWORD_CHARS = 40;
export const MAX_PLUGIN_SKILL_SLASH_TRIGGERS = 16;
export const DEFAULT_MAX_PLUGIN_RULE_CHARS = 6_000;
export const MAX_PLUGIN_INLINE_RULE_CHARS = 16_000;
export const MAX_PLUGIN_TEMPLATE_CHARS = 8_000;
export const MAX_REMOTE_REGISTRY_BYTES = 2 * 1024 * 1024;
export const MAX_REMOTE_REGISTRY_ENTRIES = 200;
export const MAX_MARKETPLACE_FILES_PER_PLUGIN = 32;
export const MAX_MARKETPLACE_FILE_CHARS = 64 * 1024;
export const MAX_MARKETPLACE_TOTAL_FILES_CHARS = 256 * 1024;

export type PluginScope = "global" | "workspace";
export type PluginSourceKind = "local" | "marketplace" | "remote";
export type PluginCategory =
  | "workflow"
  | "review"
  | "architecture"
  | "release"
  | "mcp"
  | "adapter"
  | "utility";
export type PluginExtensionPoint =
  | "slashCommands"
  | "skills"
  | "mcpServers"
  | "agentAdapters";
export type PluginSettingFieldType = "string" | "secret" | "boolean" | "number" | "select";
export type PluginSkillActivation = "always" | "on-demand";
export type PluginMcpTransport = "stdio" | "http" | "sse";
export type PluginExternalAdapterProtocol = "cli-ndjson" | "http-bridge" | "mcp-agent";
export type PluginSettingValue = string | number | boolean;
export type PluginSettingsMap = Record<string, PluginSettingValue>;

const VALID_CATEGORIES = new Set<PluginCategory>([
  "workflow",
  "review",
  "architecture",
  "release",
  "mcp",
  "adapter",
  "utility",
]);

const VALID_SETTING_TYPES = new Set<PluginSettingFieldType>([
  "string",
  "secret",
  "boolean",
  "number",
  "select",
]);

const VALID_SKILL_ACTIVATIONS = new Set<PluginSkillActivation>(["always", "on-demand"]);

const VALID_MCP_TRANSPORTS = new Set<PluginMcpTransport>(["stdio", "http", "sse"]);

const VALID_ADAPTER_PROTOCOLS = new Set<PluginExternalAdapterProtocol>([
  "cli-ndjson",
  "http-bridge",
  "mcp-agent",
]);

const VALID_READONLY_LEVELS = new Set<ReadOnlyEnforcementLevel>([
  "sandbox",
  "cli-plan",
  "none",
]);

const VALID_AGENT_IDS = new Set<AgentId>([
  "codex",
  "deepseek-harness",
  "zcode",
  "claude-code",
  "opencode",
  "qoder",
  "devin",
  "antigravity",
]);

const VALID_EFFORTS = new Set<ReasoningEffort>([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export interface PluginSettingSelectOption {
  label: string;
  value: string;
}

export interface PluginSettingField {
  key: string;
  label: string;
  type: PluginSettingFieldType;
  description?: string;
  required?: boolean;
  placeholder?: string;
  defaultValue?: PluginSettingValue;
  options?: PluginSettingSelectOption[];
}

export interface PluginSlashCommandContribution {
  trigger: string;
  label: string;
  description: string;
  template: string;
}

export interface PluginSkillContribution {
  id: string;
  name: string;
  description?: string;
  /** Inline Markdown/text prompt rule content (can be combined with or replaced by `file`). */
  content?: string;
  /** Relative `.md` / `.txt` file strictly inside the plugin directory. */
  file?: string;
  /** Optional list of built-in AgentIds this rule targets (omit to apply to all agents). */
  agents?: AgentId[];
  /**
   * Activation mode:
   * - "always" (default when omitted): injected into `<project_rules>` on every new session.
   * - "on-demand": injected only when the prompt matches `keywords`, `slashTriggers`, or this plugin's slash commands.
   */
  activation?: PluginSkillActivation;
  /** Case-insensitive keywords/phrases that trigger an "on-demand" skill when matched in the prompt (max 16 items × 40 chars). */
  keywords?: string[];
  /** Slash command triggers (slug format, without leading `/`) that activate an "on-demand" skill (max 16 items). */
  slashTriggers?: string[];
}

export interface PluginMcpServerContribution {
  id: string;
  name: string;
  description?: string;
  transport: PluginMcpTransport;
  /** For `stdio` transport: executable command name or path. */
  command?: string;
  /** For `stdio` transport: CLI arguments. */
  args?: string[];
  /** For `http` / `sse` transport: server URL (`https://` or loopback `http://`). */
  url?: string;
  /**
   * Declarative environment variable / setting keys required by this server.
   * Secrets must NEVER be hardcoded in manifests; configure values via plugin settings.
   */
  envKeys?: string[];
}

export interface PluginExternalAdapterModel {
  id: string;
  name: string;
  supportedEfforts?: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
  contextWindow?: number;
  supportsImage?: boolean;
  badge?: string;
}

export interface PluginAgentAdapterContribution {
  id: string;
  name: string;
  description?: string;
  protocol: PluginExternalAdapterProtocol;
  command?: string;
  args?: string[];
  endpoint?: string;
  /** Reserved relative module entry path strictly inside the plugin directory. */
  entry?: string;
  readOnlyEnforcement?: ReadOnlyEnforcementLevel;
  models?: PluginExternalAdapterModel[];
}

export interface PluginContributions {
  slashCommands?: PluginSlashCommandContribution[];
  skills?: PluginSkillContribution[];
  mcpServers?: PluginMcpServerContribution[];
  agentAdapters?: PluginAgentAdapterContribution[];
}

export interface PluginManifest {
  sdkVersion: typeof PLUGIN_SDK_VERSION;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  category?: PluginCategory;
  tags?: string[];
  settingsSchema?: PluginSettingField[];
  contributes: PluginContributions;
}

// ============================================================================
// Reserved External Plugin Host / Adapter SDK Interfaces
// ============================================================================

export interface ExternalPluginHostContext {
  readonly sdkVersion: typeof PLUGIN_SDK_VERSION;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly pluginVersion: string;
  readonly pluginDir: string;
  readonly scope: PluginScope;
  readonly workspacePath?: string;
  readonly settings: Readonly<PluginSettingsMap>;
}

export interface ExternalPluginAdapterDetection {
  id: string;
  status: "ready" | "missing" | "error";
  version?: string | null;
  detail: string;
  models: PluginExternalAdapterModel[];
}

export type ExternalPluginAdapterEvent =
  | { type: "session"; sessionId: string }
  | { type: "text_delta"; text: string }
  | { type: "text_replace"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "error"; message: string };

export interface ExternalPluginAdapterRunInput {
  cwd: string;
  prompt: string;
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  sessionId?: string;
  signal: AbortSignal;
  emit: (event: ExternalPluginAdapterEvent) => void;
}

export interface ExternalPluginAdapterResult {
  exitCode: number | null;
  aborted: boolean;
  commandPreview: string;
}

export interface ExternalPluginAdapterBridge {
  readonly pluginId: string;
  readonly adapterId: string;
  readonly protocol: PluginExternalAdapterProtocol;
  readonly readOnlyEnforcement?: ReadOnlyEnforcementLevel;
  detect(context: ExternalPluginHostContext): Promise<ExternalPluginAdapterDetection>;
  runTurn(
    context: ExternalPluginHostContext,
    input: ExternalPluginAdapterRunInput,
  ): Promise<ExternalPluginAdapterResult>;
  dispose?(): Promise<void> | void;
}

export type ExternalPluginAdapterFactory = (
  declaration: PluginAgentAdapterContribution,
  context: ExternalPluginHostContext,
) => ExternalPluginAdapterBridge;

export interface DeclaredExternalAdapterRecord {
  pluginId: string;
  pluginName: string;
  pluginVersion: string;
  scope: PluginScope;
  pluginDir: string;
  declaration: PluginAgentAdapterContribution;
  runtimeRegistered: boolean;
  protocolSupported: boolean;
}

// ============================================================================
// Persisted State, Registry, Marketplace & UI Snapshot Types
// ============================================================================

export interface PluginPersistedState {
  enabled: boolean;
  settings: PluginSettingsMap;
  installedAt?: string;
  source?: PluginSourceKind;
  registryId?: string;
}

export interface PluginRegistryConfig {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  addedAt: string;
  lastFetchedAt?: string;
  lastError?: string;
}

export interface PluginMcpServerStatus {
  pluginId: string;
  pluginName: string;
  server: PluginMcpServerContribution;
  configured: boolean;
  missingKeys: string[];
}

export interface PluginSlashCommandItem {
  id: string;
  trigger: string;
  label: string;
  description: string;
  template: string;
  pluginId: string;
  pluginName: string;
  scope: PluginScope;
  /** Older snapshots may not identify the command's installation source. */
  source?: PluginSourceKind;
}

export interface PluginSkillActivationSummary {
  always: number;
  onDemand: number;
}

export type ActivatedSkillMatchKind = "always" | "slash" | "keyword";

export interface ActivatedSkillRecord {
  pluginId: string;
  pluginName: string;
  skillId: string;
  skillName: string;
  activation: PluginSkillActivation;
  matchedBy: ActivatedSkillMatchKind;
  matchedToken?: string;
}

export interface ResolveActiveRulesResult {
  text: string;
  activatedSkills: ActivatedSkillRecord[];
  truncatedPluginIds: string[];
}

export interface ExportPluginBundleInput {
  pluginId: string;
  scope: PluginScope;
  workspacePath?: string;
}

export interface ExportPluginBundleResult {
  ok: boolean;
  bundleJson?: string;
  filename?: string;
  error?: string;
}

export interface ReadPluginEditableSourceInput {
  pluginId: string;
  scope: PluginScope;
  workspacePath?: string;
}

export interface ReadPluginEditableSourceResult {
  ok: boolean;
  manifest?: PluginManifest;
  files?: PluginMarketplaceFile[];
  error?: string;
}

export interface ProbeExternalAdapterInput {
  pluginId: string;
  adapterId: string;
  scope: PluginScope;
  workspacePath?: string;
}

export interface ProbeExternalAdapterResult {
  ok: boolean;
  reachable: boolean;
  protocol?: PluginExternalAdapterProtocol;
  statusCode?: number;
  latencyMs: number;
  resolvedTarget?: string;
  detail: string;
  error?: string;
}

export interface PluginRuleBudget {
  /** Uncapped total characters across all currently active always-on skill rule blocks (and their non-secret settings footers). */
  activeAlwaysChars: number;
  /** Number of currently active "on-demand" skills (consume 0 always-on budget until matched by a prompt). */
  activeOnDemandCount: number;
  /** Maximum injected plugin rule characters per run. */
  maxTotalChars: number;
  /** Active plugin IDs whose always-on rules were partially truncated or omitted under `maxTotalChars`. */
  truncatedPluginIds: string[];
}

export interface InstalledPluginRecord {
  id: string;
  manifest: PluginManifest;
  scope: PluginScope;
  installDir: string;
  enabled: boolean;
  source: PluginSourceKind;
  registryId?: string;
  installedAt?: string;
  shadowsGlobal?: boolean;
  shadowedByWorkspace?: boolean;
  settings: PluginSettingsMap;
  warnings: string[];
  mcpStatuses: PluginMcpServerStatus[];
  extensionPoints: PluginExtensionPoint[];
  canUninstall: boolean;
  /** Total resolved rule characters across all skills (and non-secret settings) of this plugin. */
  ruleCharCount?: number;
  /** Resolved always-on rule characters contributed by this plugin when enabled. */
  alwaysRuleCharCount?: number;
  /** True when this plugin declares at least one "on-demand" skill. */
  hasOnDemandSkills?: boolean;
  /** Breakdown of "always" vs "on-demand" skills declared by this plugin. */
  skillActivationSummary?: PluginSkillActivationSummary;
}

export interface PluginLoadError {
  dirName: string;
  scope: PluginScope;
  message: string;
}

export interface PluginMarketplaceFile {
  relativePath: string;
  content: string;
}

export interface CreateLocalPluginInput {
  manifest: PluginManifest;
  files?: PluginMarketplaceFile[];
  scope: PluginScope;
  workspacePath?: string;
  overwrite?: boolean;
}

export interface PluginMarketplaceEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  category: PluginCategory;
  tags: string[];
  source: "builtin" | "remote";
  registryId?: string;
  registryName?: string;
  extensionPoints: PluginExtensionPoint[];
  manifest: PluginManifest;
  files?: PluginMarketplaceFile[];
  installed?: boolean;
  installedScopes?: PluginScope[];
}

export interface PluginLibrarySnapshot {
  globalPluginsDir: string;
  workspacePluginsDir: string | null;
  workspacePath: string | null;
  installed: InstalledPluginRecord[];
  loadErrors: PluginLoadError[];
  marketplace: PluginMarketplaceEntry[];
  registries: PluginRegistryConfig[];
  activeSlashCommands: PluginSlashCommandItem[];
  activeMcpServers: PluginMcpServerStatus[];
  declaredExternalAdapters: DeclaredExternalAdapterRecord[];
  /** Prompt context-budget telemetry for active plugin rule blocks (populated by PluginService.getSnapshot). */
  ruleBudget?: PluginRuleBudget;
  sdkVersion: typeof PLUGIN_SDK_VERSION;
  manifestFilename: typeof PLUGIN_MANIFEST_FILENAME;
  manifestTemplate: string;
}

export type PluginManifestValidationResult =
  | { ok: true; manifest: PluginManifest }
  | { ok: false; errors: string[] };

export type RemoteRegistryParseResult =
  | {
      ok: true;
      name?: string;
      entries: PluginMarketplaceEntry[];
      skippedCount: number;
    }
  | {
      ok: false;
      error: string;
    };

// ============================================================================
// Validation & Template Helpers
// ============================================================================

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readBoundedString(
  value: unknown,
  field: string,
  maxLen: number,
  required: boolean,
  errors: string[],
): string | undefined {
  if (value === undefined || value === null) {
    if (required) errors.push(`${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") {
    errors.push(`${field} must be a string`);
    return undefined;
  }
  const trimmed = value.trim();
  if (required && trimmed.length === 0) {
    errors.push(`${field} must not be empty`);
    return undefined;
  }
  if (trimmed.length > maxLen) {
    errors.push(`${field} exceeds max length of ${maxLen} characters`);
    return undefined;
  }
  if (trimmed.includes("\0")) {
    errors.push(`${field} must not contain null bytes`);
    return undefined;
  }
  return trimmed;
}

export function isSafeRelativePluginPath(
  rawPath: unknown,
  allowedExtensions?: readonly string[],
): rawPath is string {
  if (typeof rawPath !== "string") return false;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (trimmed.includes("\0") || trimmed.includes("\\")) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("~") || /^[a-zA-Z]:/.test(trimmed)) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return false;

  const segments = trimmed.split("/");
  if (segments.length === 0 || segments.length > 8) return false;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") return false;
    if (/[\r\n]/.test(segment)) return false;
  }

  if (allowedExtensions && allowedExtensions.length > 0) {
    const lower = trimmed.toLowerCase();
    if (!allowedExtensions.some((ext) => lower.endsWith(ext.toLowerCase()))) {
      return false;
    }
  }
  return true;
}

function normalizeHostForIpCheck(rawHost: string): string {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf("%");
  if (zoneIdx >= 0) {
    host = host.slice(0, zoneIdx);
  }
  return host.replace(/\.+$/, "");
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIpv6Groups(host: string): number[] | null {
  if (!host.includes(":")) return null;
  let normalized = host;
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];

  let tokens: string[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing <= 0) return null;
    tokens = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    tokens = left;
  }

  const groups: number[] = [];
  for (const token of tokens) {
    if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

function isLoopbackIpv4(octets: [number, number, number, number]): boolean {
  return octets[0] === 127;
}

function isPrivateOrRestrictedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC-1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / internal
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC-1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC-1918
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function extractMappedIpv4FromIpv6(groups: number[]): [number, number, number, number] | null {
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
  }
  return null;
}

function isLoopbackIpv6(groups: number[]): boolean {
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  ) {
    return true;
  }
  const mappedV4 = extractMappedIpv4FromIpv6(groups);
  if (mappedV4) {
    return isLoopbackIpv4(mappedV4);
  }
  // Deprecated IPv4-compatible IPv6 ::127.x.x.x
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    ((groups[6] >> 8) & 0xff) === 127
  ) {
    return true;
  }
  return false;
}

function isPrivateOrRestrictedIpv6(groups: number[]): boolean {
  if (groups.every((g) => g === 0)) return true; // :: unspecified
  if (isLoopbackIpv6(groups)) return true;
  const mappedV4 = extractMappedIpv4FromIpv6(groups);
  if (mappedV4) {
    return isPrivateOrRestrictedIpv4(mappedV4);
  }
  // Deprecated IPv4-compatible IPv6 ::a.b.c.d
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    (groups[6] !== 0 || groups[7] > 1)
  ) {
    return true;
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((groups[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  // IPv6 transition & special-use/reserved SSRF ranges:
  // NAT64 well-known prefix 64:ff9b::/96 (RFC 6052) and local-use 64:ff9b:1::/48 (RFC 8215)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (
      groups[2] === 0x0001 ||
      (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0)
    ) {
      return true;
    }
  }
  // Discard-only 100::/64 (RFC 6666)
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;
  // Teredo 2001:0000::/32 (RFC 4380) & Documentation 2001:db8::/32 (RFC 3849)
  if (groups[0] === 0x2001 && (groups[1] === 0x0000 || groups[1] === 0x0db8)) return true;
  // Benchmarking 2001:2::/48 (RFC 5180)
  if (groups[0] === 0x2001 && groups[1] === 0x0002 && groups[2] === 0x0000) return true;
  // 6to4 2002::/16 (RFC 3056, embeds arbitrary IPv4 in groups[1..2])
  if (groups[0] === 0x2002) return true;
  return false;
}

export function isIpLiteralHost(rawHost: string): boolean {
  const host = normalizeHostForIpCheck(rawHost);
  if (!host) return false;
  return parseIpv4Octets(host) !== null || parseIpv6Groups(host) !== null;
}

export function isLoopbackHost(rawHost: string): boolean {
  const host = normalizeHostForIpCheck(rawHost);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  const v4 = parseIpv4Octets(host);
  if (v4) return isLoopbackIpv4(v4);
  const v6 = parseIpv6Groups(host);
  if (v6) return isLoopbackIpv6(v6);
  return false;
}

export function isPrivateOrRestrictedHost(rawHost: string): boolean {
  const host = normalizeHostForIpCheck(rawHost);
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "metadata.google.internal" ||
    host === "metadata.goog"
  ) {
    return true;
  }
  const v4 = parseIpv4Octets(host);
  if (v4) return isPrivateOrRestrictedIpv4(v4);
  const v6 = parseIpv6Groups(host);
  if (v6) return isPrivateOrRestrictedIpv6(v6);
  return false;
}

export function isLoopbackPluginUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\0]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function isSafePluginUrl(rawUrl: unknown, allowLoopback = true): rawUrl is string {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\0]/.test(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const loopback = isLoopbackHost(parsed.hostname);
  const restricted = isPrivateOrRestrictedHost(parsed.hostname);
  if (restricted && !loopback) {
    return false;
  }
  if (loopback) {
    return allowLoopback && (parsed.protocol === "http:" || parsed.protocol === "https:");
  }
  return parsed.protocol === "https:";
}

export function canonicalizePluginRegistryUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function getPluginExtensionPoints(manifest: PluginManifest): PluginExtensionPoint[] {
  const points: PluginExtensionPoint[] = [];
  if (manifest.contributes.slashCommands && manifest.contributes.slashCommands.length > 0) {
    points.push("slashCommands");
  }
  if (manifest.contributes.skills && manifest.contributes.skills.length > 0) {
    points.push("skills");
  }
  if (manifest.contributes.mcpServers && manifest.contributes.mcpServers.length > 0) {
    points.push("mcpServers");
  }
  if (manifest.contributes.agentAdapters && manifest.contributes.agentAdapters.length > 0) {
    points.push("agentAdapters");
  }
  return points;
}

export function inferPluginCategory(manifest: PluginManifest): PluginCategory {
  if (manifest.category && VALID_CATEGORIES.has(manifest.category)) {
    return manifest.category;
  }
  const points = getPluginExtensionPoints(manifest);
  if (points.includes("agentAdapters")) return "adapter";
  if (points.includes("mcpServers")) return "mcp";
  if (points.includes("skills")) return "workflow";
  return "utility";
}

export function validatePluginManifest(raw: unknown): PluginManifestValidationResult {
  const errors: string[] = [];
  if (!isPlainRecord(raw)) {
    return { ok: false, errors: ["Manifest must be a JSON object"] };
  }

  if (raw.sdkVersion !== PLUGIN_SDK_VERSION) {
    errors.push(`sdkVersion must be "${PLUGIN_SDK_VERSION}"`);
  }

  const id = readBoundedString(raw.id, "id", 64, true, errors);
  if (id && (!PLUGIN_ID_REGEX.test(id) || id.includes("..") || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(id))) {
    errors.push("id must match ^[a-z0-9][a-z0-9._-]{1,63}$ without '..' or reserved names");
  }

  const name = readBoundedString(raw.name, "name", 80, true, errors);
  const version = readBoundedString(raw.version, "version", 40, true, errors);
  if (version && !PLUGIN_SEMVER_REGEX.test(version)) {
    errors.push("version must be a valid semantic version (e.g. 1.0.0)");
  }
  const description = readBoundedString(raw.description, "description", 400, true, errors);
  const author = readBoundedString(raw.author, "author", 80, false, errors);
  const homepage = readBoundedString(raw.homepage, "homepage", 512, false, errors);
  if (homepage && !isSafePluginUrl(homepage, true)) {
    errors.push("homepage must be a valid https:// (or loopback http://) URL");
  }

  let category: PluginCategory | undefined;
  if (raw.category !== undefined) {
    if (typeof raw.category === "string" && VALID_CATEGORIES.has(raw.category as PluginCategory)) {
      category = raw.category as PluginCategory;
    } else {
      errors.push(`category must be one of: ${Array.from(VALID_CATEGORIES).join(", ")}`);
    }
  }

  let tags: string[] | undefined;
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags)) {
      errors.push("tags must be an array of strings");
    } else if (raw.tags.length > MAX_PLUGIN_TAGS) {
      errors.push(`tags must have at most ${MAX_PLUGIN_TAGS} items`);
    } else {
      const normalizedTags: string[] = [];
      const seenTags = new Set<string>();
      for (let i = 0; i < raw.tags.length; i += 1) {
        const tag = readBoundedString(raw.tags[i], `tags[${i}]`, 32, true, errors);
        if (tag && !seenTags.has(tag.toLowerCase())) {
          seenTags.add(tag.toLowerCase());
          normalizedTags.push(tag);
        }
      }
      tags = normalizedTags;
    }
  }

  let settingsSchema: PluginSettingField[] | undefined;
  if (raw.settingsSchema !== undefined) {
    if (!Array.isArray(raw.settingsSchema)) {
      errors.push("settingsSchema must be an array");
    } else if (raw.settingsSchema.length > MAX_PLUGIN_SETTINGS_FIELDS) {
      errors.push(`settingsSchema must have at most ${MAX_PLUGIN_SETTINGS_FIELDS} fields`);
    } else {
      const parsedFields: PluginSettingField[] = [];
      const seenKeys = new Set<string>();
      for (let i = 0; i < raw.settingsSchema.length; i += 1) {
        const field = raw.settingsSchema[i];
        const prefix = `settingsSchema[${i}]`;
        if (!isPlainRecord(field)) {
          errors.push(`${prefix} must be an object`);
          continue;
        }
        const key = readBoundedString(field.key, `${prefix}.key`, 64, true, errors);
        if (key && (!PLUGIN_ENV_KEY_REGEX.test(key) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(key))) {
          errors.push(
            `${prefix}.key must match ^[A-Za-z_][A-Za-z0-9_.-]{0,63}$ and not be a reserved key`,
          );
        }
        if (key && seenKeys.has(key)) {
          errors.push(`${prefix}.key "${key}" is duplicated`);
        }
        if (key) seenKeys.add(key);

        const label = readBoundedString(field.label, `${prefix}.label`, 80, true, errors);
        const fieldType = field.type;
        if (
          typeof fieldType !== "string" ||
          !VALID_SETTING_TYPES.has(fieldType as PluginSettingFieldType)
        ) {
          errors.push(`${prefix}.type must be one of: string, secret, boolean, number, select`);
          continue;
        }
        const typedFieldType = fieldType as PluginSettingFieldType;
        const fieldDesc = readBoundedString(
          field.description,
          `${prefix}.description`,
          240,
          false,
          errors,
        );
        const placeholder = readBoundedString(
          field.placeholder,
          `${prefix}.placeholder`,
          120,
          false,
          errors,
        );
        const required = typeof field.required === "boolean" ? field.required : undefined;

        let options: PluginSettingSelectOption[] | undefined;
        if (typedFieldType === "select") {
          if (!Array.isArray(field.options) || field.options.length === 0) {
            errors.push(`${prefix}.options must be a non-empty array for select fields`);
          } else if (field.options.length > 32) {
            errors.push(`${prefix}.options must have at most 32 items`);
          } else {
            options = [];
            for (let j = 0; j < field.options.length; j += 1) {
              const opt = field.options[j];
              if (!isPlainRecord(opt)) {
                errors.push(`${prefix}.options[${j}] must be an object`);
                continue;
              }
              const optLabel = readBoundedString(
                opt.label,
                `${prefix}.options[${j}].label`,
                80,
                true,
                errors,
              );
              const optValue = readBoundedString(
                opt.value,
                `${prefix}.options[${j}].value`,
                120,
                true,
                errors,
              );
              if (optLabel && optValue) {
                options.push({ label: optLabel, value: optValue });
              }
            }
          }
        }

        let defaultValue: PluginSettingValue | undefined;
        if (field.defaultValue !== undefined) {
          if (typedFieldType === "secret") {
            errors.push(`${prefix}.defaultValue is not allowed for secret fields`);
          } else if (typedFieldType === "boolean") {
            if (typeof field.defaultValue === "boolean") {
              defaultValue = field.defaultValue;
            } else {
              errors.push(`${prefix}.defaultValue must be a boolean`);
            }
          } else if (typedFieldType === "number") {
            if (typeof field.defaultValue === "number" && Number.isFinite(field.defaultValue)) {
              defaultValue = field.defaultValue;
            } else {
              errors.push(`${prefix}.defaultValue must be a finite number`);
            }
          } else if (typeof field.defaultValue === "string" && field.defaultValue.length <= 512) {
            if (typedFieldType === "select" && options && options.length > 0) {
              if (options.some((opt) => opt.value === field.defaultValue)) {
                defaultValue = field.defaultValue;
              } else {
                errors.push(`${prefix}.defaultValue must match one of the declared option values`);
              }
            } else {
              defaultValue = field.defaultValue;
            }
          } else {
            errors.push(`${prefix}.defaultValue must be a string <= 512 characters`);
          }
        }

        if (key && label) {
          parsedFields.push({
            key,
            label,
            type: typedFieldType,
            ...(fieldDesc ? { description: fieldDesc } : {}),
            ...(required !== undefined ? { required } : {}),
            ...(placeholder ? { placeholder } : {}),
            ...(defaultValue !== undefined ? { defaultValue } : {}),
            ...(options ? { options } : {}),
          });
        }
      }
      settingsSchema = parsedFields;
    }
  }

  const contributes: PluginContributions = {};
  if (!isPlainRecord(raw.contributes)) {
    errors.push("contributes must be an object");
  } else {
    // 1. slashCommands
    if (raw.contributes.slashCommands !== undefined) {
      if (!Array.isArray(raw.contributes.slashCommands)) {
        errors.push("contributes.slashCommands must be an array");
      } else if (raw.contributes.slashCommands.length > MAX_PLUGIN_SLASH_COMMANDS) {
        errors.push(`contributes.slashCommands exceeds max of ${MAX_PLUGIN_SLASH_COMMANDS}`);
      } else {
        const list: PluginSlashCommandContribution[] = [];
        const seenTriggers = new Set<string>();
        for (let i = 0; i < raw.contributes.slashCommands.length; i += 1) {
          const item = raw.contributes.slashCommands[i];
          const prefix = `contributes.slashCommands[${i}]`;
          if (!isPlainRecord(item)) {
            errors.push(`${prefix} must be an object`);
            continue;
          }
          const rawTrigger = readBoundedString(item.trigger, `${prefix}.trigger`, 64, true, errors);
          const trigger = rawTrigger?.replace(/^\/+/, "").toLowerCase();
          if (
            rawTrigger !== undefined &&
            (!trigger || !PLUGIN_SLUG_REGEX.test(trigger) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(trigger))
          ) {
            errors.push(
              `${prefix}.trigger must match ^[a-z0-9][a-z0-9_-]{0,63}$ and not be a reserved key`,
            );
          }
          if (trigger && seenTriggers.has(trigger)) {
            errors.push(`${prefix}.trigger "${trigger}" is duplicated`);
          }
          if (trigger) seenTriggers.add(trigger);

          const label = readBoundedString(item.label, `${prefix}.label`, 80, true, errors);
          const desc =
            readBoundedString(item.description, `${prefix}.description`, 240, false, errors) ?? "";
          const template = readBoundedString(
            item.template,
            `${prefix}.template`,
            MAX_PLUGIN_TEMPLATE_CHARS,
            true,
            errors,
          );
          if (trigger && label && template) {
            list.push({ trigger, label, description: desc, template });
          }
        }
        if (list.length > 0) contributes.slashCommands = list;
      }
    }

    // 2. skills / rules
    if (raw.contributes.skills !== undefined) {
      if (!Array.isArray(raw.contributes.skills)) {
        errors.push("contributes.skills must be an array");
      } else if (raw.contributes.skills.length > MAX_PLUGIN_SKILLS) {
        errors.push(`contributes.skills exceeds max of ${MAX_PLUGIN_SKILLS}`);
      } else {
        const list: PluginSkillContribution[] = [];
        const seenIds = new Set<string>();
        for (let i = 0; i < raw.contributes.skills.length; i += 1) {
          const item = raw.contributes.skills[i];
          const prefix = `contributes.skills[${i}]`;
          if (!isPlainRecord(item)) {
            errors.push(`${prefix} must be an object`);
            continue;
          }
          const skillId = readBoundedString(item.id, `${prefix}.id`, 64, true, errors);
          if (skillId && (!PLUGIN_SLUG_REGEX.test(skillId) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(skillId))) {
            errors.push(
              `${prefix}.id must match ^[a-z0-9][a-z0-9_-]{0,63}$ and not be a reserved key`,
            );
          }
          if (skillId && seenIds.has(skillId)) {
            errors.push(`${prefix}.id "${skillId}" is duplicated`);
          }
          if (skillId) seenIds.add(skillId);

          const skillName = readBoundedString(item.name, `${prefix}.name`, 80, true, errors);
          const skillDesc = readBoundedString(
            item.description,
            `${prefix}.description`,
            240,
            false,
            errors,
          );
          const content = readBoundedString(
            item.content,
            `${prefix}.content`,
            MAX_PLUGIN_INLINE_RULE_CHARS,
            false,
            errors,
          );
          let file: string | undefined;
          if (item.file !== undefined) {
            if (!isSafeRelativePluginPath(item.file, [".md", ".txt"])) {
              errors.push(
                `${prefix}.file must be a safe relative .md or .txt path inside the plugin directory`,
              );
            } else {
              file = item.file.trim();
            }
          }
          if (!content && !file) {
            errors.push(`${prefix} must define inline content or a relative .md/.txt file`);
          }

          let agents: AgentId[] | undefined;
          if (item.agents !== undefined) {
            if (!Array.isArray(item.agents)) {
              errors.push(`${prefix}.agents must be an array of AgentId`);
            } else {
              const filtered: AgentId[] = [];
              for (const ag of item.agents) {
                if (typeof ag === "string" && VALID_AGENT_IDS.has(ag as AgentId)) {
                  if (!filtered.includes(ag as AgentId)) {
                    filtered.push(ag as AgentId);
                  }
                } else {
                  errors.push(`${prefix}.agents contains unknown agentId "${String(ag)}"`);
                }
              }
              if (filtered.length > 0) agents = filtered;
            }
          }

          let activation: PluginSkillActivation | undefined;
          if (item.activation !== undefined) {
            if (
              typeof item.activation === "string" &&
              VALID_SKILL_ACTIVATIONS.has(item.activation as PluginSkillActivation)
            ) {
              activation = item.activation as PluginSkillActivation;
            } else {
              errors.push(`${prefix}.activation must be one of: always, on-demand`);
            }
          }

          let keywords: string[] | undefined;
          if (item.keywords !== undefined) {
            if (!Array.isArray(item.keywords)) {
              errors.push(`${prefix}.keywords must be an array of strings`);
            } else if (item.keywords.length > MAX_PLUGIN_SKILL_KEYWORDS) {
              errors.push(
                `${prefix}.keywords must have at most ${MAX_PLUGIN_SKILL_KEYWORDS} items`,
              );
            } else {
              const normalizedKeywords: string[] = [];
              const seenKeywords = new Set<string>();
              for (let j = 0; j < item.keywords.length; j += 1) {
                const kw = readBoundedString(
                  item.keywords[j],
                  `${prefix}.keywords[${j}]`,
                  MAX_PLUGIN_SKILL_KEYWORD_CHARS,
                  true,
                  errors,
                );
                if (kw && !seenKeywords.has(kw.toLowerCase())) {
                  seenKeywords.add(kw.toLowerCase());
                  normalizedKeywords.push(kw);
                }
              }
              if (normalizedKeywords.length > 0) keywords = normalizedKeywords;
            }
          }

          let slashTriggers: string[] | undefined;
          if (item.slashTriggers !== undefined) {
            if (!Array.isArray(item.slashTriggers)) {
              errors.push(`${prefix}.slashTriggers must be an array of strings`);
            } else if (item.slashTriggers.length > MAX_PLUGIN_SKILL_SLASH_TRIGGERS) {
              errors.push(
                `${prefix}.slashTriggers must have at most ${MAX_PLUGIN_SKILL_SLASH_TRIGGERS} items`,
              );
            } else {
              const normalizedTriggers: string[] = [];
              const seenSkillTriggers = new Set<string>();
              for (let j = 0; j < item.slashTriggers.length; j += 1) {
                const rawTrig = readBoundedString(
                  item.slashTriggers[j],
                  `${prefix}.slashTriggers[${j}]`,
                  64,
                  true,
                  errors,
                );
                const trig = rawTrig?.replace(/^\/+/, "").toLowerCase();
                if (
                  rawTrig !== undefined &&
                  (!trig || !PLUGIN_SLUG_REGEX.test(trig) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(trig))
                ) {
                  errors.push(
                    `${prefix}.slashTriggers[${j}] must match ^[a-z0-9][a-z0-9_-]{0,63}$ and not be a reserved key`,
                  );
                } else if (trig && !seenSkillTriggers.has(trig)) {
                  seenSkillTriggers.add(trig);
                  normalizedTriggers.push(trig);
                }
              }
              if (normalizedTriggers.length > 0) slashTriggers = normalizedTriggers;
            }
          }

          if (skillId && skillName && (content || file)) {
            list.push({
              id: skillId,
              name: skillName,
              ...(skillDesc ? { description: skillDesc } : {}),
              ...(content ? { content } : {}),
              ...(file ? { file } : {}),
              ...(agents ? { agents } : {}),
              ...(activation ? { activation } : {}),
              ...(keywords ? { keywords } : {}),
              ...(slashTriggers ? { slashTriggers } : {}),
            });
          }
        }
        if (list.length > 0) contributes.skills = list;
      }
    }

    // 3. mcpServers
    if (raw.contributes.mcpServers !== undefined) {
      if (!Array.isArray(raw.contributes.mcpServers)) {
        errors.push("contributes.mcpServers must be an array");
      } else if (raw.contributes.mcpServers.length > MAX_PLUGIN_MCP_SERVERS) {
        errors.push(`contributes.mcpServers exceeds max of ${MAX_PLUGIN_MCP_SERVERS}`);
      } else {
        const list: PluginMcpServerContribution[] = [];
        const seenIds = new Set<string>();
        for (let i = 0; i < raw.contributes.mcpServers.length; i += 1) {
          const item = raw.contributes.mcpServers[i];
          const prefix = `contributes.mcpServers[${i}]`;
          if (!isPlainRecord(item)) {
            errors.push(`${prefix} must be an object`);
            continue;
          }
          if ("env" in item && item.env !== undefined) {
            errors.push(
              `${prefix}.env is forbidden in manifests; declare envKeys and bind secret values via settingsSchema`,
            );
          }

          const serverId = readBoundedString(item.id, `${prefix}.id`, 64, true, errors);
          if (
            serverId &&
            (!PLUGIN_SLUG_REGEX.test(serverId) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(serverId))
          ) {
            errors.push(
              `${prefix}.id must match ^[a-z0-9][a-z0-9_-]{0,63}$ and not be a reserved key`,
            );
          }
          if (serverId && seenIds.has(serverId)) {
            errors.push(`${prefix}.id "${serverId}" is duplicated`);
          }
          if (serverId) seenIds.add(serverId);

          const serverName = readBoundedString(item.name, `${prefix}.name`, 80, true, errors);
          const serverDesc = readBoundedString(
            item.description,
            `${prefix}.description`,
            240,
            false,
            errors,
          );

          const transport = item.transport;
          if (
            typeof transport !== "string" ||
            !VALID_MCP_TRANSPORTS.has(transport as PluginMcpTransport)
          ) {
            errors.push(`${prefix}.transport must be one of: stdio, http, sse`);
            continue;
          }
          const typedTransport = transport as PluginMcpTransport;

          let command: string | undefined;
          let args: string[] | undefined;
          let url: string | undefined;

          if (typedTransport === "stdio") {
            command = readBoundedString(item.command, `${prefix}.command`, 240, true, errors);
            if (command && /[\r\n]/.test(command)) {
              errors.push(`${prefix}.command must not contain newlines`);
            }
            if (item.args !== undefined) {
              if (!Array.isArray(item.args) || item.args.length > 32) {
                errors.push(`${prefix}.args must be an array of at most 32 strings`);
              } else {
                const parsedArgs: string[] = [];
                for (let j = 0; j < item.args.length; j += 1) {
                  const arg = readBoundedString(item.args[j], `${prefix}.args[${j}]`, 400, false, errors);
                  if (arg !== undefined) parsedArgs.push(arg);
                }
                args = parsedArgs;
              }
            }
          } else {
            url = readBoundedString(item.url, `${prefix}.url`, 1024, true, errors);
            if (url && !isSafePluginUrl(url, true)) {
              errors.push(`${prefix}.url must be a valid https:// (or loopback http://) URL`);
            }
          }

          let envKeys: string[] | undefined;
          if (item.envKeys !== undefined) {
            if (!Array.isArray(item.envKeys) || item.envKeys.length > 24) {
              errors.push(`${prefix}.envKeys must be an array of at most 24 key names`);
            } else {
              const keys: string[] = [];
              for (let j = 0; j < item.envKeys.length; j += 1) {
                const k = readBoundedString(item.envKeys[j], `${prefix}.envKeys[${j}]`, 64, true, errors);
                if (k && (!PLUGIN_ENV_KEY_REGEX.test(k) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(k))) {
                  errors.push(
                    `${prefix}.envKeys[${j}] must match ^[A-Za-z_][A-Za-z0-9_.-]{0,63}$ and not be a reserved key`,
                  );
                } else if (k && !keys.includes(k)) {
                  keys.push(k);
                }
              }
              if (keys.length > 0) envKeys = keys;
            }
          }

          if (serverId && serverName) {
            list.push({
              id: serverId,
              name: serverName,
              ...(serverDesc ? { description: serverDesc } : {}),
              transport: typedTransport,
              ...(command ? { command } : {}),
              ...(args ? { args } : {}),
              ...(url ? { url } : {}),
              ...(envKeys ? { envKeys } : {}),
            });
          }
        }
        if (list.length > 0) contributes.mcpServers = list;
      }
    }

    // 4. agentAdapters (reserved external adapter interface)
    if (raw.contributes.agentAdapters !== undefined) {
      if (!Array.isArray(raw.contributes.agentAdapters)) {
        errors.push("contributes.agentAdapters must be an array");
      } else if (raw.contributes.agentAdapters.length > MAX_PLUGIN_AGENT_ADAPTERS) {
        errors.push(`contributes.agentAdapters exceeds max of ${MAX_PLUGIN_AGENT_ADAPTERS}`);
      } else {
        const list: PluginAgentAdapterContribution[] = [];
        const seenIds = new Set<string>();
        for (let i = 0; i < raw.contributes.agentAdapters.length; i += 1) {
          const item = raw.contributes.agentAdapters[i];
          const prefix = `contributes.agentAdapters[${i}]`;
          if (!isPlainRecord(item)) {
            errors.push(`${prefix} must be an object`);
            continue;
          }

          const adapterId = readBoundedString(item.id, `${prefix}.id`, 64, true, errors);
          if (
            adapterId &&
            (!PLUGIN_SLUG_REGEX.test(adapterId) || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(adapterId))
          ) {
            errors.push(
              `${prefix}.id must match ^[a-z0-9][a-z0-9_-]{0,63}$ and not be a reserved key`,
            );
          }
          if (adapterId && seenIds.has(adapterId)) {
            errors.push(`${prefix}.id "${adapterId}" is duplicated`);
          }
          if (adapterId) seenIds.add(adapterId);

          const adapterName = readBoundedString(item.name, `${prefix}.name`, 80, true, errors);
          const adapterDesc = readBoundedString(
            item.description,
            `${prefix}.description`,
            240,
            false,
            errors,
          );

          const protocol = item.protocol;
          if (
            typeof protocol !== "string" ||
            !VALID_ADAPTER_PROTOCOLS.has(protocol as PluginExternalAdapterProtocol)
          ) {
            errors.push(`${prefix}.protocol must be one of: cli-ndjson, http-bridge, mcp-agent`);
            continue;
          }
          const typedProtocol = protocol as PluginExternalAdapterProtocol;

          let command: string | undefined;
          let args: string[] | undefined;
          let endpoint: string | undefined;
          let entry: string | undefined;

          if (item.command !== undefined) {
            command = readBoundedString(item.command, `${prefix}.command`, 240, true, errors);
            if (command && /[\r\n]/.test(command)) {
              errors.push(`${prefix}.command must not contain newlines`);
            }
          }
          if (typedProtocol === "cli-ndjson" && !command) {
            errors.push(`${prefix}.command is required for cli-ndjson protocol`);
          }

          if (item.args !== undefined) {
            if (!Array.isArray(item.args) || item.args.length > 32) {
              errors.push(`${prefix}.args must be an array of at most 32 strings`);
            } else {
              const parsedArgs: string[] = [];
              for (let j = 0; j < item.args.length; j += 1) {
                const arg = readBoundedString(item.args[j], `${prefix}.args[${j}]`, 400, false, errors);
                if (arg !== undefined) parsedArgs.push(arg);
              }
              args = parsedArgs;
            }
          }

          if (item.endpoint !== undefined) {
            endpoint = readBoundedString(item.endpoint, `${prefix}.endpoint`, 1024, true, errors);
            if (endpoint && !isSafePluginUrl(endpoint, true)) {
              errors.push(`${prefix}.endpoint must be a valid https:// (or loopback http://) URL`);
            }
          }
          if (typedProtocol === "http-bridge" && !endpoint) {
            errors.push(`${prefix}.endpoint is required for http-bridge protocol`);
          }

          if (item.entry !== undefined) {
            if (!isSafeRelativePluginPath(item.entry, [".js", ".mjs", ".cjs", ".ts"])) {
              errors.push(
                `${prefix}.entry must be a safe relative .js/.mjs/.cjs/.ts path inside the plugin directory`,
              );
            } else {
              entry = item.entry.trim();
            }
          }

          let readOnlyEnforcement: ReadOnlyEnforcementLevel | undefined;
          if (item.readOnlyEnforcement !== undefined) {
            if (
              typeof item.readOnlyEnforcement === "string" &&
              VALID_READONLY_LEVELS.has(item.readOnlyEnforcement as ReadOnlyEnforcementLevel)
            ) {
              readOnlyEnforcement = item.readOnlyEnforcement as ReadOnlyEnforcementLevel;
            } else {
              errors.push(
                `${prefix}.readOnlyEnforcement must be one of: sandbox, cli-plan, none`,
              );
            }
          }

          let models: PluginExternalAdapterModel[] | undefined;
          if (item.models !== undefined) {
            if (!Array.isArray(item.models) || item.models.length > 32) {
              errors.push(`${prefix}.models must be an array of at most 32 models`);
            } else {
              const parsedModels: PluginExternalAdapterModel[] = [];
              for (let j = 0; j < item.models.length; j += 1) {
                const m = item.models[j];
                const mPrefix = `${prefix}.models[${j}]`;
                if (!isPlainRecord(m)) {
                  errors.push(`${mPrefix} must be an object`);
                  continue;
                }
                const mId = readBoundedString(m.id, `${mPrefix}.id`, 120, true, errors);
                const mName = readBoundedString(m.name, `${mPrefix}.name`, 80, true, errors);
                let supportedEfforts: ReasoningEffort[] | undefined;
                if (m.supportedEfforts !== undefined) {
                  if (!Array.isArray(m.supportedEfforts)) {
                    errors.push(`${mPrefix}.supportedEfforts must be an array`);
                  } else {
                    const effs: ReasoningEffort[] = [];
                    for (const e of m.supportedEfforts) {
                      if (typeof e === "string" && VALID_EFFORTS.has(e as ReasoningEffort)) {
                        if (!effs.includes(e as ReasoningEffort)) effs.push(e as ReasoningEffort);
                      } else {
                        errors.push(`${mPrefix}.supportedEfforts contains invalid effort "${String(e)}"`);
                      }
                    }
                    supportedEfforts = effs;
                  }
                }
                let defaultEffort: ReasoningEffort | undefined;
                if (m.defaultEffort !== undefined) {
                  if (
                    typeof m.defaultEffort === "string" &&
                    VALID_EFFORTS.has(m.defaultEffort as ReasoningEffort)
                  ) {
                    defaultEffort = m.defaultEffort as ReasoningEffort;
                  } else {
                    errors.push(`${mPrefix}.defaultEffort is invalid`);
                  }
                }
                let contextWindow: number | undefined;
                if (m.contextWindow !== undefined) {
                  if (
                    typeof m.contextWindow === "number" &&
                    Number.isFinite(m.contextWindow) &&
                    m.contextWindow > 0 &&
                    m.contextWindow <= 10_000_000
                  ) {
                    contextWindow = Math.floor(m.contextWindow);
                  } else {
                    errors.push(`${mPrefix}.contextWindow must be a positive number <= 10000000`);
                  }
                }
                const supportsImage =
                  typeof m.supportsImage === "boolean" ? m.supportsImage : undefined;
                const badge = readBoundedString(m.badge, `${mPrefix}.badge`, 32, false, errors);
                if (mId && mName) {
                  parsedModels.push({
                    id: mId,
                    name: mName,
                    ...(supportedEfforts ? { supportedEfforts } : {}),
                    ...(defaultEffort ? { defaultEffort } : {}),
                    ...(contextWindow !== undefined ? { contextWindow } : {}),
                    ...(supportsImage !== undefined ? { supportsImage } : {}),
                    ...(badge ? { badge } : {}),
                  });
                }
              }
              if (parsedModels.length > 0) models = parsedModels;
            }
          }

          if (adapterId && adapterName) {
            list.push({
              id: adapterId,
              name: adapterName,
              ...(adapterDesc ? { description: adapterDesc } : {}),
              protocol: typedProtocol,
              ...(command ? { command } : {}),
              ...(args ? { args } : {}),
              ...(endpoint ? { endpoint } : {}),
              ...(entry ? { entry } : {}),
              ...(readOnlyEnforcement ? { readOnlyEnforcement } : {}),
              ...(models ? { models } : {}),
            });
          }
        }
        if (list.length > 0) contributes.agentAdapters = list;
      }
    }

    const totalContribs =
      (contributes.slashCommands?.length ?? 0) +
      (contributes.skills?.length ?? 0) +
      (contributes.mcpServers?.length ?? 0) +
      (contributes.agentAdapters?.length ?? 0);
    if (totalContribs === 0 && errors.length === 0) {
      errors.push(
        "contributes must declare at least one slashCommand, skill, mcpServer, or agentAdapter",
      );
    }
  }

  if (errors.length > 0 || !id || !name || !version || !description) {
    return { ok: false, errors };
  }

  const manifest: PluginManifest = {
    sdkVersion: PLUGIN_SDK_VERSION,
    id,
    name,
    version,
    description,
    ...(author ? { author } : {}),
    ...(homepage ? { homepage } : {}),
    ...(category ? { category } : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(settingsSchema && settingsSchema.length > 0 ? { settingsSchema } : {}),
    contributes,
  };
  return { ok: true, manifest };
}

export function createPluginManifestTemplate(): string {
  const template: PluginManifest = {
    sdkVersion: PLUGIN_SDK_VERSION,
    id: "my-team-toolkit",
    name: "My Team Toolkit",
    version: "1.0.0",
    description: "为 Orchestrator 添加团队自定义斜杠指令、规则技能、MCP 服务声明与外接智能体适配器。",
    author: "Your Team",
    category: "workflow",
    tags: ["workflow", "mcp", "rules"],
    settingsSchema: [
      {
        key: "TEAM_API_TOKEN",
        label: "Team API Token",
        type: "secret",
        description: "用于访问内部 MCP 服务的令牌（仅保存在本地 0600 配置中）",
        required: false,
        placeholder: "tok_...",
      },
    ],
    contributes: {
      slashCommands: [
        {
          trigger: "team-check",
          label: "团队上线前检查",
          description: "检查类型安全、回归测试、配置变更与回滚方案",
          template:
            "请按团队上线标准核查当前改动：\n1. 类型检查与测试覆盖\n2. 边界异常与安全校验\n3. 兼容性与回滚路径\n",
        },
      ],
      skills: [
        {
          id: "team-conventions",
          name: "团队工程规范",
          description: "在每次对话中注入精简的团队编码与架构约束",
          content:
            "修改代码时保持最小增量、优先抽取纯函数便于单测，并在涉及文件或进程操作时做严格边界校验。",
        },
      ],
      mcpServers: [
        {
          id: "team-mcp",
          name: "Team Internal MCP",
          description: "声明式接入团队内部工具（密钥通过插件设置绑定，不写死在清单中）",
          transport: "http",
          url: "https://mcp.example.com/sse",
          envKeys: ["TEAM_API_TOKEN"],
        },
      ],
      agentAdapters: [
        {
          id: "team-custom-agent",
          name: "Team Custom Agent (Reserved)",
          description: "预留的外接自定义 Agent 协议声明（cli-ndjson / http-bridge / mcp-agent）",
          protocol: "http-bridge",
          endpoint: "http://127.0.0.1:4310/v1/turn",
          readOnlyEnforcement: "cli-plan",
          models: [
            {
              id: "team-coder-v1",
              name: "Team Coder v1",
              supportedEfforts: ["low", "medium", "high"],
              defaultEffort: "medium",
              contextWindow: 128000,
            },
          ],
        },
      ],
    },
  };
  return JSON.stringify(template, null, 2);
}

function parseBundledMarketplaceFiles(rawFiles: unknown): {
  ok: true;
  files?: PluginMarketplaceFile[];
} | { ok: false; error: string } {
  if (rawFiles === undefined) return { ok: true };
  if (!Array.isArray(rawFiles)) {
    return { ok: false, error: "plugin files must be an array" };
  }
  if (rawFiles.length > MAX_MARKETPLACE_FILES_PER_PLUGIN) {
    return {
      ok: false,
      error: `plugin files exceeds max of ${MAX_MARKETPLACE_FILES_PER_PLUGIN}`,
    };
  }
  const files: PluginMarketplaceFile[] = [];
  const seenPaths = new Set<string>();
  let totalChars = 0;
  for (const rawFile of rawFiles) {
    if (!isPlainRecord(rawFile)) {
      return { ok: false, error: "each plugin file must be an object" };
    }
    if (!isSafeRelativePluginPath(rawFile.relativePath, [".md", ".txt", ".json"])) {
      return {
        ok: false,
        error: `invalid plugin file relativePath: ${String(rawFile.relativePath)}`,
      };
    }
    if (typeof rawFile.content !== "string") {
      return { ok: false, error: `file content for ${rawFile.relativePath} must be a string` };
    }
    if (rawFile.content.length > MAX_MARKETPLACE_FILE_CHARS) {
      return {
        ok: false,
        error: `file ${rawFile.relativePath} exceeds max size of ${MAX_MARKETPLACE_FILE_CHARS} chars`,
      };
    }
    totalChars += rawFile.content.length;
    if (totalChars > MAX_MARKETPLACE_TOTAL_FILES_CHARS) {
      return {
        ok: false,
        error: `bundled files total size exceeds ${MAX_MARKETPLACE_TOTAL_FILES_CHARS} chars`,
      };
    }
    const rel = rawFile.relativePath.trim();
    const relLower = rel.toLowerCase();
    if (relLower === PLUGIN_MANIFEST_FILENAME.toLowerCase()) {
      return {
        ok: false,
        error: `bundled plugin files must not overwrite ${PLUGIN_MANIFEST_FILENAME}`,
      };
    }
    if (seenPaths.has(relLower)) continue;
    seenPaths.add(relLower);
    files.push({ relativePath: rel, content: rawFile.content });
  }
  return { ok: true, files: files.length > 0 ? files : undefined };
}

export function parseRemoteRegistryPayload(
  raw: unknown,
  registry: { id: string; name: string },
): RemoteRegistryParseResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "Registry payload must be a JSON object" };
  }
  if (raw.sdkVersion !== PLUGIN_SDK_VERSION) {
    return {
      ok: false,
      error: `Unsupported registry sdkVersion (expected "${PLUGIN_SDK_VERSION}")`,
    };
  }
  if (!Array.isArray(raw.plugins)) {
    return { ok: false, error: "Registry payload must contain a plugins array" };
  }
  if (raw.plugins.length > MAX_REMOTE_REGISTRY_ENTRIES) {
    return {
      ok: false,
      error: `Registry contains too many plugins (max ${MAX_REMOTE_REGISTRY_ENTRIES})`,
    };
  }

  const registryName =
    typeof raw.name === "string" && raw.name.trim().length > 0 && raw.name.trim().length <= 80
      ? raw.name.trim()
      : registry.name;

  const entries: PluginMarketplaceEntry[] = [];
  const seenIds = new Set<string>();
  let skippedCount = 0;

  for (const rawItem of raw.plugins) {
    if (!isPlainRecord(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const candidateManifest = "manifest" in rawItem ? rawItem.manifest : rawItem;
    const validated = validatePluginManifest(candidateManifest);
    if (!validated.ok) {
      skippedCount += 1;
      continue;
    }
    const parsedFiles = parseBundledMarketplaceFiles(
      "manifest" in rawItem ? rawItem.files : undefined,
    );
    if (!parsedFiles.ok) {
      skippedCount += 1;
      continue;
    }

    const { manifest } = validated;
    if (seenIds.has(manifest.id)) {
      skippedCount += 1;
      continue;
    }
    seenIds.add(manifest.id);

    entries.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
      category: inferPluginCategory(manifest),
      tags: manifest.tags ?? [],
      source: "remote",
      registryId: registry.id,
      registryName,
      extensionPoints: getPluginExtensionPoints(manifest),
      manifest,
      ...(parsedFiles.files ? { files: parsedFiles.files } : {}),
    });
  }

  if (raw.plugins.length > 0 && entries.length === 0) {
    return {
      ok: false,
      error: "Registry contained no valid plugin manifests matching SDK v1.0",
    };
  }

  return { ok: true, name: registryName, entries, skippedCount };
}
