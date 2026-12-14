import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentConfig,
  AgentDetection,
  ImageAttachment,
  ModelOption,
  PermissionMode,
  ReasoningEffort,
} from "../../shared/types";
import { stripAnsi } from "../preview/PreviewService";
import {
  buildAugmentedPath,
  expandHomePath,
  findInPath,
  formatCommandPreview,
  isExecutableFile,
  probeVersion,
  spawnStreamingCli,
  splitExtraArgs,
  type AgentAdapter,
  type AgentRunInput,
  type AgentRunResult,
  type AgentSpawnSpec,
} from "./types";

const execFileAsync = promisify(execFile);

const EFFORT_SORT_ORDER: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;
const DISPLAY_EFFORT_PARENS_RE = /\s*\((?:low|medium|high|xhigh|extra\s*high|max)\)\s*$/i;

export type AntigravityVariantMap = Record<string, Partial<Record<ReasoningEffort, string>>>;

const FALLBACK_ANTIGRAVITY_MODELS: ModelOption[] = [
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    agentId: "antigravity",
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    contextWindow: 1_000_000,
    supportsImage: true,
    badge: "Google",
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini 4 Carbon",
    agentId: "antigravity",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    contextWindow: 1_000_000,
    supportsImage: true,
    badge: "Google",
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    agentId: "antigravity",
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    contextWindow: 1_000_000,
    supportsImage: true,
    badge: "Google",
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    agentId: "antigravity",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    contextWindow: 1_000_000,
    supportsImage: true,
    badge: "Anthropic",
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    agentId: "antigravity",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    contextWindow: 1_000_000,
    supportsImage: true,
    badge: "Anthropic",
  },
];

const FALLBACK_VARIANT_MAP: AntigravityVariantMap = {
  "gemini-4-neon": {
    low: "gemini-4-neon-low",
    medium: "gemini-4-neon-medium",
    high: "gemini-4-neon-high",
    xhigh: "gemini-4-neon-xhigh",
  },
  "gemini-4-carbon": {
    low: "gemini-4-carbon-low",
    medium: "gemini-4-carbon-medium",
    high: "gemini-4-carbon-high",
  },
  "gemini-4-hydrogen": {
    low: "gemini-4-hydrogen-low",
    medium: "gemini-4-hydrogen-medium",
    high: "gemini-4-hydrogen-high",
    xhigh: "gemini-4-hydrogen-xhigh",
  },
  "claude-opus-5-5": {
    low: "claude-opus-5-5-low",
    medium: "claude-opus-5-5-medium",
    high: "claude-opus-5-5-high",
  },
  "claude-sonnet-5-5": {
    low: "claude-sonnet-5-5-low",
    medium: "claude-sonnet-5-5-medium",
    high: "claude-sonnet-5-5-high",
  },
};

function inferAntigravityBadge(id: string, name: string): string {
  const lower = `${id} ${name}`.toLowerCase();
  if (lower.includes("claude") || lower.includes("anthropic")) return "Anthropic";
  if (lower.includes("gemini") || lower.includes("gemma") || lower.includes("orchestrator")) {
    return "Google";
  }
  return "Antigravity";
}

function inferAntigravityContextWindow(id: string): number {
  const lower = id.toLowerCase();
  if (lower.includes("gemini") || lower.includes("claude-opus-5") || lower.includes("claude-sonnet-5")) {
    return 1_000_000;
  }
  return 200_000;
}

function chooseDefaultEffort(efforts: ReasoningEffort[]): ReasoningEffort | undefined {
  if (efforts.length === 0) return undefined;
  if (efforts.includes("high")) return "high";
  if (efforts.includes("medium")) return "medium";
  return efforts[0];
}

export function mapAntigravityEffort(
  effort?: ReasoningEffort,
): "low" | "medium" | "high" | "xhigh" | "max" | undefined {
  if (!effort || effort === "off") return undefined;
  if (
    effort === "low" ||
    effort === "medium" ||
    effort === "high" ||
    effort === "xhigh" ||
    effort === "max"
  ) {
    return effort;
  }
  return undefined;
}

/**
 * Maps Orchestrator's permission mode to official Google Antigravity CLI (`agy`) flags.
 * Strictly relies on documented CLI flags so authentication, sandbox, and runtime policies
 * remain completely inside the official unmodified `agy` binary.
 */
export function mapAntigravityPermissionArgs(mode: PermissionMode): string[] {
  switch (mode) {
    case "plan":
      return ["--mode", "plan"];
    case "default":
      return ["--sandbox"];
    case "edit":
      return ["--mode", "accept-edits", "--sandbox"];
    case "full-auto":
      return ["--dangerously-skip-permissions"];
  }
}

/**
 * Parses `agy models` output (stripping ANSI codes and spinner carriage returns)
 * and groups effort-suffixed variants (e.g. `gemini-4-neon-low/medium/high/xhigh`)
 * into clean model families with exact effort-to-model-ID mappings.
 */
export function parseAntigravityModelsOutput(
  stdout: string,
  customDefaultModel?: string,
): {
  models: ModelOption[];
  variantMap: AntigravityVariantMap;
  defaultModelMap: Record<string, string>;
} {
  const cleaned = stripAnsi(stdout);
  const rawEntries: Array<{ id: string; label: string }> = [];
  const seenRawIds = new Set<string>();

  for (const segment of cleaned.split(/\r|\n/)) {
    const line = segment.trim().replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*/, "");
    if (
      !line ||
      /^(fetching available models|available models|models|usage|error|warning|failed|(?:id|model(?:_id)?|name)\s+)/i.test(
        line,
      )
    ) {
      continue;
    }

    const twoCol = /^([a-z0-9][a-z0-9._:/-]{1,79})(?:\t+|\s{2,})(.+)$/i.exec(line);
    if (!twoCol) continue;

    const id = twoCol[1].trim();
    const label = twoCol[2].trim();
    if (!id || !label || seenRawIds.has(id.toLowerCase())) continue;
    seenRawIds.add(id.toLowerCase());
    rawEntries.push({ id, label });
  }

  interface GroupedFamily {
    familyId: string;
    name: string;
    efforts: Partial<Record<ReasoningEffort, string>>;
    standaloneId?: string;
    firstSeenId: string;
  }

  const families: GroupedFamily[] = [];
  const familyById = new Map<string, GroupedFamily>();

  for (const entry of rawEntries) {
    const effMatch = EFFORT_SUFFIX_RE.exec(entry.id);
    if (effMatch) {
      const effort = effMatch[1].toLowerCase() as ReasoningEffort;
      const familyId = entry.id.slice(0, -effMatch[0].length);
      const baseName = entry.label.replace(DISPLAY_EFFORT_PARENS_RE, "").trim() || familyId;

      let family = familyById.get(familyId);
      if (!family) {
        family = {
          familyId,
          name: baseName,
          efforts: {},
          firstSeenId: entry.id,
        };
        familyById.set(familyId, family);
        families.push(family);
      }
      family.efforts[effort] = entry.id;
    } else {
      let family = familyById.get(entry.id);
      if (!family) {
        family = {
          familyId: entry.id,
          name: entry.label,
          efforts: {},
          standaloneId: entry.id,
          firstSeenId: entry.id,
        };
        familyById.set(entry.id, family);
        families.push(family);
      } else {
        family.standaloneId = entry.id;
      }
    }
  }

  const models: ModelOption[] = [];
  const variantMap: AntigravityVariantMap = Object.create(null);
  const defaultModelMap: Record<string, string> = Object.create(null);

  for (const family of families) {
    const supportedEfforts = EFFORT_SORT_ORDER.filter((eff) => Boolean(family.efforts[eff]));
    const defaultEffort = chooseDefaultEffort(supportedEfforts);
    if (supportedEfforts.length > 0) {
      variantMap[family.familyId] = family.efforts;
    }
    const preferredId =
      (defaultEffort && family.efforts[defaultEffort]) ||
      family.standaloneId ||
      family.firstSeenId;
    defaultModelMap[family.familyId] = preferredId;

    models.push({
      id: family.familyId,
      name: family.name,
      agentId: "antigravity",
      supportedEfforts,
      defaultEffort,
      contextWindow: inferAntigravityContextWindow(family.familyId),
      supportsImage: true,
      badge: inferAntigravityBadge(family.familyId, family.name),
    });
  }

  const custom = customDefaultModel?.trim();
  if (custom && !models.some((item) => item.id === custom)) {
    models.unshift({
      id: custom,
      name: custom,
      agentId: "antigravity",
      supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: "high",
      contextWindow: inferAntigravityContextWindow(custom),
      supportsImage: true,
      badge: "custom",
    });
  }

  return { models, variantMap, defaultModelMap };
}

/**
 * Resolves a model family ID + reasoning effort into the exact `agy --model` identifier,
 * falling back to `--effort` only when the selected model doesn't encode effort in its ID.
 */
export function resolveAntigravityModelSpec(
  model: string | undefined,
  effort: ReasoningEffort | undefined,
  variantMap: AntigravityVariantMap = {},
  defaultModelMap: Record<string, string> = {},
): { modelId?: string; passEffortFlag: boolean } {
  const trimmed = model?.trim();
  if (!trimmed) {
    return { modelId: undefined, passEffortFlag: true };
  }

  const familyVariants = Object.prototype.hasOwnProperty.call(variantMap, trimmed)
    ? variantMap[trimmed]
    : undefined;
  if (familyVariants) {
    if (effort && familyVariants[effort]) {
      return { modelId: familyVariants[effort], passEffortFlag: false };
    }
    const available = EFFORT_SORT_ORDER.filter((eff) => Boolean(familyVariants[eff]));
    if (effort === "max" && available.length > 0) {
      return { modelId: familyVariants[available[available.length - 1]], passEffortFlag: false };
    }
    if (effort === "xhigh" && available.length > 0) {
      return {
        modelId: familyVariants.max ?? familyVariants[available[available.length - 1]],
        passEffortFlag: false,
      };
    }
    if (effort === "off" && available.length > 0) {
      return { modelId: familyVariants[available[0]], passEffortFlag: false };
    }
    const fallbackEff = chooseDefaultEffort(available);
    if (fallbackEff && familyVariants[fallbackEff]) {
      return { modelId: familyVariants[fallbackEff], passEffortFlag: false };
    }
  }

  const mapped = Object.prototype.hasOwnProperty.call(defaultModelMap, trimmed)
    ? defaultModelMap[trimmed]
    : trimmed;
  return {
    modelId: mapped,
    passEffortFlag: !EFFORT_SUFFIX_RE.test(mapped),
  };
}

export function buildAntigravityArgs(options: {
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  variantMap?: AntigravityVariantMap;
  defaultModelMap?: Record<string, string>;
  sessionId?: string;
  extraArgs?: string;
}): string[] {
  let effectivePrompt = options.prompt;
  const attachmentDirs: string[] = [];

  const validAttachments = (options.attachments ?? []).filter((att) => att.path.trim().length > 0);
  if (validAttachments.length > 0) {
    const dirs = Array.from(new Set(validAttachments.map((att) => path.dirname(att.path.trim()))));
    attachmentDirs.push(...dirs);
    const imageList = validAttachments
      .map((att, idx) => `${idx + 1}. ${att.path.trim()}`)
      .join("\n");
    effectivePrompt = `${options.prompt}\n\n[用户附带了本地图片文件，请使用 view_file 工具查看以下路径：]\n${imageList}`;
  }

  const args: string[] = [
    "-p",
    effectivePrompt,
    "--output-format",
    "stream-json",
    ...mapAntigravityPermissionArgs(options.permissionMode),
  ];

  // Note: `agy` warns that `--mode plan` has no effect if `--disable-slash-commands` is passed.
  if (options.permissionMode !== "plan") {
    args.push("--disable-slash-commands");
  }

  const resolvedModel = resolveAntigravityModelSpec(
    options.model,
    options.reasoningEffort,
    options.variantMap,
    options.defaultModelMap,
  );
  if (resolvedModel.modelId) {
    args.push("--model", resolvedModel.modelId);
  }

  if (resolvedModel.passEffortFlag) {
    const mappedEffort = mapAntigravityEffort(options.reasoningEffort);
    if (mappedEffort) {
      args.push("--effort", mappedEffort);
    }
  }

  if (options.sessionId) {
    args.push("--resume", options.sessionId);
  }

  for (const dir of attachmentDirs) {
    args.push("--add-dir", dir);
  }

  if (options.extraArgs) {
    args.push(...splitExtraArgs(options.extraArgs));
  }

  return args;
}

function resolveAntigravityBinary(config: AgentConfig): string | null {
  const configured = expandHomePath(config.binaryPath);
  if (configured) {
    if (isExecutableFile(configured)) return configured;
    const configuredOnPath = findInPath(configured);
    if (configuredOnPath) return configuredOnPath;
  }

  const fromPath = findInPath("agy");
  if (fromPath) return fromPath;

  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
    "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
  ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

function buildFallbackDefaultModelMap(): Record<string, string> {
  const defaultModelMap: Record<string, string> = Object.create(null);
  for (const [familyId, variants] of Object.entries(FALLBACK_VARIANT_MAP)) {
    const preferred = variants.high ?? variants.medium ?? variants.low;
    if (preferred) defaultModelMap[familyId] = preferred;
  }
  return defaultModelMap;
}

async function discoverAntigravityModels(
  binaryPath: string,
  config: AgentConfig,
): Promise<{
  models: ModelOption[];
  variantMap: AntigravityVariantMap;
  defaultModelMap: Record<string, string>;
}> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ["models"], {
      timeout: 25_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        NO_COLOR: "1",
        ...config.envVars,
      },
    });
    const parsed = parseAntigravityModelsOutput(stdout, config.model);
    if (parsed.models.length > 0) {
      return parsed;
    }
  } catch {
    // Fall back cleanly if offline or `agy models` times out
  }

  const fallbackModels = FALLBACK_ANTIGRAVITY_MODELS.map((item) => ({ ...item }));
  const custom = config.model.trim();
  if (custom && !fallbackModels.some((item) => item.id === custom)) {
    fallbackModels.unshift({
      id: custom,
      name: custom,
      agentId: "antigravity",
      supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: config.defaultEffort ?? "high",
      contextWindow: inferAntigravityContextWindow(custom),
      supportsImage: true,
      badge: "custom",
    });
  }
  return {
    models: fallbackModels,
    variantMap: Object.assign(Object.create(null), FALLBACK_VARIANT_MAP) as AntigravityVariantMap,
    defaultModelMap: buildFallbackDefaultModelMap(),
  };
}

export class AntigravityAdapter implements AgentAdapter {
  readonly id = "antigravity" as const;
  readonly readOnlyEnforcement = "cli-plan" as const;
  private cachedVariantMap: AntigravityVariantMap = Object.assign(
    Object.create(null),
    FALLBACK_VARIANT_MAP,
  ) as AntigravityVariantMap;
  private cachedDefaultModelMap: Record<string, string> = buildFallbackDefaultModelMap();

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const binaryPath = resolveAntigravityBinary(config);
    if (!binaryPath) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail:
          "未检测到官方 Google Antigravity CLI（agy），请参考 https://antigravity.google/docs/cli/reference.md 安装并登录。",
        checkedAt,
        models: [],
      };
    }

    const probe = await probeVersion(binaryPath, ["--version"], config.envVars);
    if (probe.error) {
      return {
        id: this.id,
        status: "error",
        binaryPath,
        runnerCommand: binaryPath,
        version: null,
        detail: `检测 Antigravity CLI 失败：${probe.error}`,
        checkedAt,
        models: [],
      };
    }

    const discovered = await discoverAntigravityModels(binaryPath, config);
    this.cachedVariantMap = discovered.variantMap;
    this.cachedDefaultModelMap = discovered.defaultModelMap;

    return {
      id: this.id,
      status: "ready",
      binaryPath,
      runnerCommand: binaryPath,
      version: probe.version ?? "agy",
      detail: `已检测到官方 Antigravity CLI（${discovered.models.length} 个模型族，原生 stream-json + 会话恢复）`,
      checkedAt,
      models: discovered.models,
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const binaryPath = resolveAntigravityBinary(input.config);
    if (!binaryPath) {
      throw new Error("未找到官方 Antigravity CLI（agy），请先安装或在设置中配置路径。");
    }

    const args = buildAntigravityArgs({
      prompt: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      model: input.model || input.config.model || undefined,
      reasoningEffort: input.reasoningEffort ?? input.config.defaultEffort,
      variantMap: this.cachedVariantMap,
      defaultModelMap: this.cachedDefaultModelMap,
      sessionId: input.sessionId,
      extraArgs: input.config.extraArgs,
    });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: buildAugmentedPath(),
      NO_COLOR: "1",
      ...input.config.envVars,
    };

    return {
      command: binaryPath,
      args,
      env,
      preview: formatCommandPreview(binaryPath, args),
    };
  }

  async runTurn(input: AgentRunInput): Promise<AgentRunResult> {
    const spec = input.precomputedSpec ?? (await this.buildSpawnSpec(input));
    return spawnStreamingCli(this.id, spec, input);
  }
}
