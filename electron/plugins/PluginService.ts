import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createPluginManifestTemplate,
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  getPluginExtensionPoints,
  isLoopbackPluginUrl,
  isSafePluginUrl,
  isSafeRelativePluginPath,
  MAX_REMOTE_REGISTRY_BYTES,
  parseRemoteRegistryPayload,
  PLUGIN_ID_REGEX,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  validatePluginManifest,
  type DeclaredExternalAdapterRecord,
  type ExternalPluginAdapterBridge,
  type ExternalPluginAdapterFactory,
  type ExternalPluginHostContext,
  type InstalledPluginRecord,
  type PluginExternalAdapterProtocol,
  type PluginLibrarySnapshot,
  type PluginLoadError,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginMcpServerStatus,
  type PluginRegistryConfig,
  type PluginScope,
  type PluginSettingsMap,
  type PluginSettingValue,
  type PluginSlashCommandItem,
  type PluginSourceKind,
} from "../../shared/pluginSdk";
import type { AgentId } from "../../shared/types";
import { isPathInsideOrEqual, tryRealpath } from "../security/workspaceAccess";
import type { LocalStore } from "../store/LocalStore";
import { getBuiltinMarketplaceEntries } from "./builtinMarketplace";

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_SKILL_FILE_BYTES = 64 * 1024;
const MAX_PLUGIN_RULE_BLOCK_TOTAL_CHARS = 6_000;
const MAX_SCAN_DIRS_PER_ROOT = 100;
const MAX_IMPORT_DEPTH = 6;
const MAX_IMPORT_FILES = 200;
const MAX_IMPORT_SINGLE_FILE_BYTES = 1024 * 1024;
const MAX_IMPORT_TOTAL_BYTES = 5 * 1024 * 1024;
const DEFAULT_REMOTE_FETCH_TIMEOUT_MS = 8_000;
const MAX_REMOTE_REDIRECTS = 3;
const MAX_SETTING_STRING_CHARS = 4_096;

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
  /** Fetch timeout in ms for remote registries (default 8000). */
  remoteFetchTimeoutMs?: number;
}

interface ScannedRootResult {
  plugins: InstalledPluginRecord[];
  errors: PluginLoadError[];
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
  persistedSettings: PluginSettingsMap | undefined,
  includeDefaults: boolean,
): string[] {
  const schema = manifest.settingsSchema ?? [];
  if (schema.length === 0) return [];
  const lines: string[] = [];

  for (const field of schema) {
    // CRITICAL SECURITY INVARIANT: secret fields must NEVER enter prompt or rule blocks.
    if (field.type === "secret") continue;
    if (FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;

    let value: PluginSettingValue | undefined;
    if (includeDefaults) {
      value = hasOwn(settings, field.key) ? settings[field.key] : field.defaultValue;
    } else if (persistedSettings && hasOwn(persistedSettings, field.key)) {
      value = persistedSettings[field.key];
    }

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
      if (entry.name === ".DS_Store") continue;
      if (entry.name === "." || entry.name === "..") continue;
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
  private readonly remoteFetchTimeoutMs: number;
  private readonly remoteEntriesByRegistryId = new Map<string, PluginMarketplaceEntry[]>();
  private readonly externalAdapterFactories = new Map<string, ExternalPluginAdapterFactory>();
  private readonly listeners = new Set<(workspacePath: string | null) => void>();

  constructor(store: LocalStore, options?: PluginServiceOptions) {
    this.store = store;
    const envDataDir = process.env.ORCHESTRATOR_DATA_DIR?.trim();
    this.globalPluginsDir = options?.globalPluginsDir
      ? path.resolve(options.globalPluginsDir)
      : envDataDir
        ? path.join(path.resolve(envDataDir), "plugins")
        : path.join(os.homedir(), ".orchestrator", "plugins");
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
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

  private scanPluginsRoot(
    rootRealDir: string,
    scope: PluginScope,
  ): ScannedRootResult {
    const plugins: InstalledPluginRecord[] = [];
    const errors: PluginLoadError[] = [];
    const persistedStates = this.store.getPluginStates();

    let entries: fs.Dirent[];
    try {
      entries = fs
        .readdirSync(rootRealDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return { plugins, errors };
    }

    let scannedCount = 0;
    const seenIdsInScope = new Set<string>();

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (scannedCount >= MAX_SCAN_DIRS_PER_ROOT) break;
      scannedCount += 1;

      const candidateDir = path.join(rootRealDir, entry.name);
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

      // Validate file-backed skills fail-closed (never leak external files or crash scan)
      for (const skill of manifest.contributes.skills ?? []) {
        if (skill.file) {
          const check = readContainedRegularFileUtf8(
            realPluginDir,
            skill.file,
            MAX_SKILL_FILE_BYTES,
          );
          if (!check.ok) {
            warnings.push(`技能「${skill.name}」规则文件不可用：${check.error}`);
          }
        }
      }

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
      });
    }

    plugins.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, "zh-CN"));
    return { plugins, errors };
  }

  /**
   * Scans global and (optional) workspace plugins directories with deterministic precedence:
   * workspace plugins override global plugins sharing the same `manifest.id`.
   */
  private scanAll(workspacePath?: string | null): {
    installed: InstalledPluginRecord[];
    active: InstalledPluginRecord[];
    loadErrors: PluginLoadError[];
  } {
    const loadErrors: PluginLoadError[] = [];
    const globalDir = this.resolveSafeGlobalPluginsDir(false);
    const globalResult = globalDir.ok
      ? this.scanPluginsRoot(globalDir.realDir, "global")
      : { plugins: [], errors: [] };
    loadErrors.push(...globalResult.errors);

    let workspaceResult: ScannedRootResult = { plugins: [], errors: [] };
    if (workspacePath && workspacePath.trim()) {
      const wsDir = this.resolveSafeWorkspacePluginsDir(workspacePath, false);
      if (wsDir.ok) {
        workspaceResult = this.scanPluginsRoot(wsDir.realDir, "workspace");
        loadErrors.push(...workspaceResult.errors);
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

    return { installed, active, loadErrors };
  }

  getActiveSlashCommands(workspacePath?: string | null): PluginSlashCommandItem[] {
    const { active } = this.scanAll(workspacePath);
    const commands: PluginSlashCommandItem[] = [];
    const seenTriggers = new Set<string>();

    for (const plugin of active) {
      for (const cmd of plugin.manifest.contributes.slashCommands ?? []) {
        const triggerKey = cmd.trigger.toLowerCase();
        if (seenTriggers.has(triggerKey)) continue;
        seenTriggers.add(triggerKey);
        commands.push({
          id: `plugin:${plugin.id}:${cmd.trigger}`,
          trigger: cmd.trigger,
          label: cmd.label,
          description: cmd.description,
          template: cmd.template,
          pluginId: plugin.id,
          pluginName: plugin.manifest.name,
          scope: plugin.scope,
        });
      }
    }
    return commands;
  }

  getActiveRuleBlocks(
    workspacePath?: string | null,
    agentId?: AgentId,
    maxTotalChars = MAX_PLUGIN_RULE_BLOCK_TOTAL_CHARS,
  ): string {
    const { active } = this.scanAll(workspacePath);
    const persistedStates = this.store.getPluginStates();
    const blocks: string[] = [];
    let totalChars = 0;
    const cap = Math.max(256, Math.floor(maxTotalChars));

    const tryPushBlock = (header: string, body: string): boolean => {
      const block = `${header}\n${body}`;
      const separatorLen = blocks.length > 0 ? 2 : 0;
      if (totalChars + separatorLen + block.length <= cap) {
        blocks.push(block);
        totalChars += separatorLen + block.length;
        return true;
      }
      const remaining = cap - totalChars - separatorLen;
      if (remaining > header.length + 24) {
        blocks.push(`${block.slice(0, remaining - 1).trimEnd()}…`);
      }
      return false;
    };

    for (const plugin of active) {
      const skills = plugin.manifest.contributes.skills ?? [];
      let matchedSkillCount = 0;

      for (const skill of skills) {
        if (skill.agents && skill.agents.length > 0 && agentId && !skill.agents.includes(agentId)) {
          continue;
        }
        const parts: string[] = [];
        if (skill.content?.trim()) {
          parts.push(skill.content.trim());
        }
        if (skill.file) {
          const readRes = readContainedRegularFileUtf8(
            plugin.installDir,
            skill.file,
            MAX_SKILL_FILE_BYTES,
          );
          if (readRes.ok && readRes.content.trim()) {
            parts.push(readRes.content.trim());
          }
        }
        if (parts.length === 0) continue;

        matchedSkillCount += 1;
        const header = `[Plugin: ${plugin.manifest.name} · ${skill.name}]`;
        if (!tryPushBlock(header, parts.join("\n\n"))) {
          return blocks.join("\n\n");
        }
      }

      // Append non-secret plugin settings so user configuration takes immediate effect in prompts.
      // Skip if this plugin declares skills exclusively targeting other agents.
      const shouldIncludeSettings = matchedSkillCount > 0 || skills.length === 0;
      if (shouldIncludeSettings) {
        const persisted = hasOwn(persistedStates, plugin.id)
          ? persistedStates[plugin.id]?.settings
          : undefined;
        const settingLines = formatNonSecretPluginSettingsLines(
          plugin.manifest,
          plugin.settings,
          persisted,
          matchedSkillCount > 0,
        );
        if (settingLines.length > 0) {
          const header = `[Plugin: ${plugin.manifest.name} · 偏好设置]`;
          if (!tryPushBlock(header, settingLines.join("\n"))) {
            return blocks.join("\n\n");
          }
        }
      }
    }

    return blocks.join("\n\n");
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

  private buildMarketplaceList(installed: InstalledPluginRecord[]): PluginMarketplaceEntry[] {
    const installedScopesById = new Map<string, Set<PluginScope>>();
    for (const item of installed) {
      const set = installedScopesById.get(item.id) ?? new Set<PluginScope>();
      set.add(item.scope);
      installedScopesById.set(item.id, set);
    }

    const builtinEntries = getBuiltinMarketplaceEntries();
    const remoteEntries: PluginMarketplaceEntry[] = [];
    const registries = this.store.getPluginRegistries();
    for (const reg of registries) {
      if (!reg.enabled) continue;
      const cached = this.remoteEntriesByRegistryId.get(reg.id);
      if (cached) {
        remoteEntries.push(...cached);
      }
    }

    return [...builtinEntries, ...remoteEntries].map((entry) => {
      const scopes = installedScopesById.get(entry.id);
      return {
        ...entry,
        installed: Boolean(scopes && scopes.size > 0),
        installedScopes: scopes ? Array.from(scopes) : [],
      };
    });
  }

  getSnapshot(workspacePath?: string | null): PluginLibrarySnapshot {
    const normalizedWs = workspacePath?.trim() ? path.resolve(workspacePath.trim()) : null;
    const { installed, active, loadErrors } = this.scanAll(normalizedWs);

    const activeSlashCommands: PluginSlashCommandItem[] = [];
    const seenTriggers = new Set<string>();
    const activeMcpServers: PluginMcpServerStatus[] = [];
    const declaredExternalAdapters: DeclaredExternalAdapterRecord[] = [];

    for (const plugin of active) {
      for (const cmd of plugin.manifest.contributes.slashCommands ?? []) {
        const triggerKey = cmd.trigger.toLowerCase();
        if (seenTriggers.has(triggerKey)) continue;
        seenTriggers.add(triggerKey);
        activeSlashCommands.push({
          id: `plugin:${plugin.id}:${cmd.trigger}`,
          trigger: cmd.trigger,
          label: cmd.label,
          description: cmd.description,
          template: cmd.template,
          pluginId: plugin.id,
          pluginName: plugin.manifest.name,
          scope: plugin.scope,
        });
      }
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

    return {
      globalPluginsDir: this.globalPluginsDir,
      workspacePluginsDir: this.getWorkspacePluginsDir(normalizedWs),
      workspacePath: normalizedWs,
      installed,
      loadErrors,
      marketplace: this.buildMarketplaceList(installed),
      registries: this.store.getPluginRegistries(),
      activeSlashCommands,
      activeMcpServers,
      declaredExternalAdapters,
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };
  }

  togglePlugin(
    pluginId: string,
    enabled: boolean,
    workspacePath?: string | null,
  ): { ok: boolean; error?: string; snapshot: PluginLibrarySnapshot } {
    if (!isValidPluginId(pluginId)) {
      return { ok: false, error: "无效的插件 ID。", snapshot: this.getSnapshot(workspacePath) };
    }
    const { installed } = this.scanAll(workspacePath);
    const match = installed.find((p) => p.id === pluginId);
    if (!match) {
      return {
        ok: false,
        error: `未找到已安装的插件：${pluginId}`,
        snapshot: this.getSnapshot(workspacePath),
      };
    }

    this.store.upsertPluginState(pluginId, {
      enabled: Boolean(enabled),
      settings: match.settings,
      source: match.source,
      ...(match.registryId ? { registryId: match.registryId } : {}),
      ...(match.installedAt ? { installedAt: match.installedAt } : {}),
    });
    this.notifyUpdated(workspacePath);
    return { ok: true, snapshot: this.getSnapshot(workspacePath) };
  }

  updatePluginSettings(
    pluginId: string,
    settings: PluginSettingsMap,
    workspacePath?: string | null,
  ): { ok: boolean; error?: string; snapshot: PluginLibrarySnapshot } {
    if (!isValidPluginId(pluginId)) {
      return { ok: false, error: "无效的插件 ID。", snapshot: this.getSnapshot(workspacePath) };
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      return { ok: false, error: "插件配置参数无效。", snapshot: this.getSnapshot(workspacePath) };
    }
    const { installed } = this.scanAll(workspacePath);
    const match =
      installed.find((p) => p.id === pluginId && !p.shadowedByWorkspace) ??
      installed.find((p) => p.id === pluginId);
    if (!match) {
      return {
        ok: false,
        error: `未找到已安装的插件：${pluginId}`,
        snapshot: this.getSnapshot(workspacePath),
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
    this.notifyUpdated(workspacePath);
    return { ok: true, snapshot: this.getSnapshot(workspacePath) };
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

    const candidates = this.buildMarketplaceList([]);
    const entry =
      (registryId
        ? candidates.find((c) => c.id === pluginId && c.registryId === registryId)
        : undefined) ?? candidates.find((c) => c.id === pluginId);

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

    // Remove persisted state (including secrets) once no copy remains in either scope
    const remaining = this.scanAll(workspacePath).installed.some((p) => p.id === pluginId);
    if (!remaining) {
      this.store.removePluginState(pluginId);
    }

    this.notifyUpdated(workspacePath);
    return { ok: true, snapshot: this.getSnapshot(workspacePath) };
  }

  private async fetchRemoteRegistryJson(
    rawUrl: string,
  ): Promise<{ ok: true; payload: unknown } | { ok: false; error: string }> {
    if (!isSafePluginUrl(rawUrl, true)) {
      return { ok: false, error: "安全限制：Registry URL 必须为 https:// 或本地回环 http:// 地址。" };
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
          return { ok: false, error: "安全限制：Registry URL 必须为 https:// 或本地回环 http:// 地址。" };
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
        error: "安全限制：Registry URL 仅允许 https:// 或本地回环 http://127.0.0.1 / localhost 地址。",
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }

    const existing = this.store.getPluginRegistries();
    if (existing.some((item) => item.url === rawUrl)) {
      return {
        ok: false,
        error: "该 Registry URL 已存在，无需重复添加。",
        snapshot: this.getSnapshot(input?.workspacePath),
      };
    }

    let defaultName = rawUrl;
    try {
      const parsedUrl = new URL(rawUrl);
      defaultName = parsedUrl.hostname;
    } catch {
      // fallback
    }
    const hasExplicitName = typeof input?.name === "string" && input.name.trim().length > 0;
    const cleanName = hasExplicitName ? input.name!.trim().slice(0, 80) : defaultName;

    const newRegistry: PluginRegistryConfig = {
      id: `reg_${randomUUID().slice(0, 10)}`,
      name: cleanName,
      url: rawUrl,
      enabled: true,
      addedAt: new Date().toISOString(),
    };

    const fetchResult = await this.fetchAndCacheSingleRegistry(newRegistry, !hasExplicitName);
    const savedRegistry = fetchResult.updated;
    // Re-read after awaiting network fetch to avoid clobbering concurrent registry edits.
    const latest = this.store.getPluginRegistries();
    if (latest.some((item) => item.url === rawUrl)) {
      this.remoteEntriesByRegistryId.delete(newRegistry.id);
      return {
        ok: false,
        error: "该 Registry URL 已存在，无需重复添加。",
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
    const errors: Array<{ registryId: string; error: string }> = [];

    for (const reg of initialRegistries) {
      if (!reg.enabled) continue;
      const res = await this.fetchAndCacheSingleRegistry(reg);
      updatedById.set(reg.id, res.updated);
      if (!res.ok) {
        errors.push({ registryId: reg.id, error: res.error });
      }
    }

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
