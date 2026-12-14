import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentConfig,
  AgentDetection,
  ImageAttachment,
  ModelOption,
  PermissionMode,
  ReasoningEffort,
} from "../../shared/types";
import {
  buildAugmentedPath,
  cleanupSpawnSpecFiles,
  expandHomePath,
  findInPath,
  formatCommandPreview,
  isExecutableFile,
  isReadableFile,
  probeVersion,
  resolveNodeExecutable,
  spawnStreamingCli,
  splitExtraArgs,
  writePrivateTempFile,
  type AgentAdapter,
  type AgentRunInput,
  type AgentRunResult,
  type AgentSpawnSpec,
} from "./types";

const DEFAULT_ZCODE_SCRIPT_PATHS = [
  "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs",
  path.join(os.homedir(), "Applications", "ZCode.app", "Contents", "Resources", "glm", "zcode.cjs"),
];

const DEFAULT_ZCODE_BUILTIN_CONFIGS = [
  "/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json",
  path.join(
    os.homedir(),
    "Applications",
    "ZCode.app",
    "Contents",
    "Resources",
    "config",
    "provider",
    "zcode-builtin.json",
  ),
];

interface ResolvedZCode {
  command: string;
  prefixArgs: string[];
  binaryPath: string;
  envOverrides: Record<string, string>;
}

interface BuiltinModelRule {
  modelMatch?: string;
  config?: {
    properties?: {
      contextWindow?: number;
      inputFormat?: {
        supportsImage?: boolean;
      };
    };
    optionSpecs?: {
      reasoningLevel?: {
        values?: string[];
      };
    };
  };
}

interface PersonalProviderRule {
  providerId?: string;
  providerName?: string;
  config?: {
    personalModelIds?: string[];
    modelOrder?: string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface PersonalProviderConfig {
  schemaVersion?: number;
  config?: {
    providerOrder?: string[];
    defaultModelSelection?: {
      providerId: string;
      modelId: string;
      options?: {
        reasoningLevel?: string;
      };
    };
    providerConfigRules?: {
      providerRules?: PersonalProviderRule[];
      [key: string]: unknown;
    };
    modelConfigRules?: {
      providerModelRules?: Array<{
        providerId?: string;
        modelId?: string;
        config?: {
          enabled?: boolean;
          properties?: {
            contextWindow?: number;
            inputFormat?: {
              supportsImage?: boolean;
            };
          };
          optionSpecs?: {
            reasoningLevel?: {
              values?: string[];
            };
          };
        };
      }>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export function encodeZCodeModelKey(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`;
}

export function decodeZCodeModelKey(encoded: string): { providerId?: string; modelId: string } {
  const sepIdx = encoded.indexOf("::");
  if (sepIdx <= 0) {
    return { modelId: encoded.trim() };
  }
  return {
    providerId: encoded.slice(0, sepIdx).trim(),
    modelId: encoded.slice(sepIdx + 2).trim(),
  };
}

export function resolveZCodeBuiltinConfigPath(binaryPath?: string): string | null {
  const relativeCandidates = binaryPath
    ? [
        path.resolve(path.dirname(binaryPath), "provider", "zcode-builtin.json"),
        path.resolve(path.dirname(binaryPath), "..", "config", "provider", "zcode-builtin.json"),
        ...DEFAULT_ZCODE_BUILTIN_CONFIGS,
      ]
    : [...DEFAULT_ZCODE_BUILTIN_CONFIGS];

  for (const candidate of relativeCandidates) {
    if (isReadableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getPersonalProviderConfigPath(config?: AgentConfig): string {
  const custom = config?.envVars?.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim();
  if (custom) {
    return expandHomePath(custom);
  }
  return path.join(os.homedir(), ".zcode", "v2", "provider_config.json");
}

const CANONICAL_EFFORT_ORDER: ReasoningEffort[] = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function mapZCodeReasoningLevels(rawValues: string[]): ReasoningEffort[] {
  const mapped = new Set<ReasoningEffort>();
  for (const raw of rawValues) {
    const lower = raw.trim().toLowerCase();
    if (lower === "disabled" || lower === "none" || lower === "off") mapped.add("off");
    else if (lower === "minimal" || lower === "low") mapped.add("low");
    else if (lower === "medium") mapped.add("medium");
    else if (lower === "enabled" || lower === "high") mapped.add("high");
    else if (lower === "xhigh") mapped.add("xhigh");
    else if (lower === "max") mapped.add("max");
  }
  const ordered = CANONICAL_EFFORT_ORDER.filter((eff) => mapped.has(eff));
  return ordered.length >= 2 ? ordered : [];
}

export function resolveZCodeReasoningLevelValue(
  effort: ReasoningEffort | undefined,
  allowedRawValues: string[],
): string | undefined {
  if (!effort || allowedRawValues.length === 0) return undefined;
  const findInPriority = (candidates: string[]) => {
    for (const candidate of candidates) {
      const matched = allowedRawValues.find((value) => value.trim().toLowerCase() === candidate);
      if (matched) return matched;
    }
    return undefined;
  };

  switch (effort) {
    case "off":
      return findInPriority(["disabled", "none", "off"]);
    case "low":
      return findInPriority(["low", "minimal"]);
    case "medium":
      return findInPriority(["medium", "high", "low"]);
    case "high":
      return findInPriority(["high", "enabled"]);
    case "xhigh":
      return findInPriority(["xhigh", "max", "high"]);
    case "max":
      return findInPriority(["max", "xhigh", "high", "enabled"]);
  }
}

const MAX_ZCODE_CONFIG_BYTES = 4 * 1024 * 1024;
const MAX_ZCODE_MODEL_RULE_PATTERN_CHARS = 256;
const compiledZCodeRulesCache = new WeakMap<
  BuiltinModelRule[],
  Array<{ regex: RegExp; rule: BuiltinModelRule }>
>();

function readBoundedZCodeConfig(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_ZCODE_CONFIG_BYTES) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function getCompiledZCodeModelRules(
  builtinRules: BuiltinModelRule[],
): Array<{ regex: RegExp; rule: BuiltinModelRule }> {
  const cached = compiledZCodeRulesCache.get(builtinRules);
  if (cached) return cached;
  const compiled: Array<{ regex: RegExp; rule: BuiltinModelRule }> = [];
  for (const rule of builtinRules) {
    if (
      typeof rule.modelMatch !== "string" ||
      !rule.modelMatch ||
      rule.modelMatch.length > MAX_ZCODE_MODEL_RULE_PATTERN_CHARS
    ) {
      continue;
    }
    try {
      compiled.push({ regex: new RegExp(`^(?:${rule.modelMatch})$`, "i"), rule });
    } catch {
      // Ignore malformed regex rule
    }
  }
  compiledZCodeRulesCache.set(builtinRules, compiled);
  return compiled;
}

function loadZCodeBuiltinModelRules(binaryPath?: string): BuiltinModelRule[] {
  const builtinPath = resolveZCodeBuiltinConfigPath(binaryPath);
  if (!builtinPath) return [];
  const raw = readBoundedZCodeConfig(builtinPath);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as {
      config?: { modelConfigRules?: { modelRules?: BuiltinModelRule[] } };
    };
    if (Array.isArray(parsed.config?.modelConfigRules?.modelRules)) {
      return parsed.config.modelConfigRules.modelRules;
    }
  } catch {
    // Ignore parse failure
  }
  return [];
}

export function resolveZCodeModelProperties(
  modelId: string,
  builtinRules: BuiltinModelRule[],
  override?: { contextWindow?: number; supportsImage?: boolean; reasoningValues?: string[] },
): {
  contextWindow: number;
  supportsImage: boolean;
  rawReasoningValues: string[];
  supportedEfforts: ReasoningEffort[];
  defaultEffort?: ReasoningEffort;
} {
  let contextWindow = 1_000_000;
  let supportsImage = false;
  let rawReasoningValues: string[] = [];

  for (const { regex, rule } of getCompiledZCodeModelRules(builtinRules)) {
    if (!regex.test(modelId)) continue;
    if (typeof rule.config?.properties?.contextWindow === "number") {
      contextWindow = rule.config.properties.contextWindow;
    }
    if (typeof rule.config?.properties?.inputFormat?.supportsImage === "boolean") {
      supportsImage = rule.config.properties.inputFormat.supportsImage;
    }
    if (Array.isArray(rule.config?.optionSpecs?.reasoningLevel?.values)) {
      rawReasoningValues = rule.config.optionSpecs.reasoningLevel.values;
    }
  }

  if (typeof override?.contextWindow === "number" && override.contextWindow > 0) {
    contextWindow = override.contextWindow;
  }
  if (typeof override?.supportsImage === "boolean") {
    supportsImage = override.supportsImage;
  }
  if (Array.isArray(override?.reasoningValues) && override.reasoningValues.length > 0) {
    rawReasoningValues = override.reasoningValues;
  }

  const supportedEfforts = mapZCodeReasoningLevels(rawReasoningValues);
  const defaultEffort = supportedEfforts.includes("high")
    ? "high"
    : supportedEfforts.includes("medium")
      ? "medium"
      : supportedEfforts.includes("low")
        ? "low"
        : supportedEfforts.find((eff) => eff !== "off") ?? supportedEfforts[0];

  return {
    contextWindow,
    supportsImage,
    rawReasoningValues,
    supportedEfforts,
    defaultEffort,
  };
}

function discoverZCodeModels(binaryPath?: string, config?: AgentConfig): ModelOption[] {
  const builtinRules = loadZCodeBuiltinModelRules(binaryPath);

  const personalConfigPath = getPersonalProviderConfigPath(config);
  const rawPersonal = isReadableFile(personalConfigPath)
    ? readBoundedZCodeConfig(personalConfigPath)
    : null;
  if (rawPersonal) {
    try {
      const personal = JSON.parse(rawPersonal) as PersonalProviderConfig;
      const providerOrder = personal.config?.providerOrder ?? [];
      const providerRules = personal.config?.providerConfigRules?.providerRules ?? [];
      const modelRules = personal.config?.modelConfigRules?.providerModelRules ?? [];

      const orderedProviders = [
        ...providerOrder
          .map((id) => providerRules.find((rule) => rule.providerId === id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item)),
        ...providerRules.filter((rule) => !providerOrder.includes(rule.providerId ?? "")),
      ];

      const models: ModelOption[] = [];
      const seen = new Set<string>();

      for (const provider of orderedProviders) {
        const providerId = provider.providerId;
        if (!providerId) continue;
        const candidates = Array.from(
          new Set([
            ...(provider.config?.modelOrder ?? []),
            ...(provider.config?.personalModelIds ?? []),
          ]),
        );
        for (const modelId of candidates) {
          if (!modelId) continue;
          const matchedRule = modelRules.find(
            (rule) => rule.providerId === providerId && rule.modelId === modelId,
          );
          if (matchedRule?.config?.enabled === false) continue;

          const encodedId = encodeZCodeModelKey(providerId, modelId);
          if (seen.has(encodedId)) continue;
          seen.add(encodedId);

          const props = resolveZCodeModelProperties(modelId, builtinRules, {
            contextWindow: matchedRule?.config?.properties?.contextWindow,
            supportsImage: matchedRule?.config?.properties?.inputFormat?.supportsImage,
            reasoningValues: matchedRule?.config?.optionSpecs?.reasoningLevel?.values,
          });
          models.push({
            id: encodedId,
            name: modelId,
            agentId: "zcode",
            supportedEfforts: props.supportedEfforts,
            defaultEffort: props.defaultEffort,
            contextWindow: props.contextWindow,
            supportsImage: props.supportsImage,
            badge: provider.providerName?.trim() || undefined,
          });
        }
      }

      if (models.length > 0) {
        return models;
      }
    } catch {
      // Ignore parse failure and fall back cleanly
    }
  }

  const fallbackProps = resolveZCodeModelProperties("GLM-5.3", builtinRules);
  return [
    {
      id: "",
      name: "GLM-5.3",
      agentId: "zcode",
      supportedEfforts: fallbackProps.supportedEfforts,
      defaultEffort: fallbackProps.defaultEffort,
      contextWindow: fallbackProps.contextWindow,
      supportsImage: true,
    },
  ];
}

/**
 * Creates an ephemeral copy of ZCode's non-secret provider_config.json with the selected
 * provider/model and reasoningLevel set as defaultModelSelection, without mutating the user's file.
 */
function createSelectedZCodePersonalConfig(
  selectedModelKey?: string,
  reasoningEffort?: ReasoningEffort,
  binaryPath?: string,
  config?: AgentConfig,
): string | null {
  const key = selectedModelKey?.trim();
  if (!key) return null;
  const personalPath = getPersonalProviderConfigPath(config);
  if (!isReadableFile(personalPath)) return null;

  const { providerId, modelId } = decodeZCodeModelKey(key);
  if (!modelId) return null;

  const rawPersonal = readBoundedZCodeConfig(personalPath);
  if (!rawPersonal) return null;

  try {
    const parsed = JSON.parse(rawPersonal) as PersonalProviderConfig;
    const providerRules = parsed.config?.providerConfigRules?.providerRules;
    if (!parsed.config || !Array.isArray(providerRules) || providerRules.length === 0) {
      return null;
    }

    const targetProvider =
      (providerId
        ? providerRules.find((rule) => rule.providerId === providerId)
        : undefined) ??
      providerRules.find((rule) => {
        const list = [
          ...(rule.config?.modelOrder ?? []),
          ...(rule.config?.personalModelIds ?? []),
        ];
        return list.includes(modelId);
      });

    if (!targetProvider?.providerId) return null;

    const existingOrder = parsed.config.providerOrder ?? [];
    parsed.config.providerOrder = [
      targetProvider.providerId,
      ...existingOrder.filter((id) => id !== targetProvider.providerId),
    ];

    if (targetProvider.config) {
      const currentOrder = targetProvider.config.modelOrder ?? targetProvider.config.personalModelIds ?? [];
      targetProvider.config.modelOrder = [
        modelId,
        ...currentOrder.filter((id) => id !== modelId),
      ];
      if (Array.isArray(targetProvider.config.personalModelIds)) {
        targetProvider.config.personalModelIds = [
          modelId,
          ...targetProvider.config.personalModelIds.filter((id) => id !== modelId),
        ];
      }
    }

    const builtinRules = loadZCodeBuiltinModelRules(binaryPath);
    const modelRule = parsed.config.modelConfigRules?.providerModelRules?.find(
      (rule) => rule.providerId === targetProvider.providerId && rule.modelId === modelId,
    );
    const props = resolveZCodeModelProperties(modelId, builtinRules, {
      reasoningValues: modelRule?.config?.optionSpecs?.reasoningLevel?.values,
    });
    const zcodeReasoningLevel = resolveZCodeReasoningLevelValue(
      reasoningEffort,
      props.rawReasoningValues,
    );

    parsed.config.defaultModelSelection = {
      providerId: targetProvider.providerId,
      modelId,
      ...(zcodeReasoningLevel ? { options: { reasoningLevel: zcodeReasoningLevel } } : {}),
    };

    const levelSuffix = zcodeReasoningLevel ? `_${zcodeReasoningLevel}` : "";
    const safeName = `${targetProvider.providerId}_${modelId}${levelSuffix}`.replace(
      /[^a-zA-Z0-9._-]/g,
      "_",
    );
    return writePrivateTempFile(
      "orchestrator-zcode-configs",
      safeName,
      ".json",
      `${JSON.stringify(parsed, null, 2)}\n`,
    );
  } catch {
    return null;
  }
}

function withZCodeRuntimeEnv(binaryPath: string, baseEnv: Record<string, string>): Record<string, string> {
  const builtinConfig = resolveZCodeBuiltinConfigPath(binaryPath);
  if (!builtinConfig) return baseEnv;
  return {
    ...baseEnv,
    ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: builtinConfig,
  };
}

function resolveZCodeRunner(config: AgentConfig): ResolvedZCode | null {
  if (config.binaryPath.trim()) {
    const manual = expandHomePath(config.binaryPath);
    if (manual.endsWith(".cjs") || manual.endsWith(".js") || manual.endsWith(".mjs")) {
      if (isReadableFile(manual)) {
        const node = resolveNodeExecutable();
        return {
          command: node.command,
          prefixArgs: [manual],
          binaryPath: manual,
          envOverrides: withZCodeRuntimeEnv(manual, node.envOverrides),
        };
      }
      return null;
    }
    if (isExecutableFile(manual)) {
      return {
        command: manual,
        prefixArgs: [],
        binaryPath: manual,
        envOverrides: withZCodeRuntimeEnv(manual, {}),
      };
    }
    const onPath = findInPath(manual);
    if (onPath) {
      return {
        command: onPath,
        prefixArgs: [],
        binaryPath: onPath,
        envOverrides: withZCodeRuntimeEnv(onPath, {}),
      };
    }
    return null;
  }

  const fromPath = findInPath("zcode");
  if (fromPath) {
    return {
      command: fromPath,
      prefixArgs: [],
      binaryPath: fromPath,
      envOverrides: withZCodeRuntimeEnv(fromPath, {}),
    };
  }

  for (const scriptPath of DEFAULT_ZCODE_SCRIPT_PATHS) {
    if (isReadableFile(scriptPath)) {
      const node = resolveNodeExecutable();
      return {
        command: node.command,
        prefixArgs: [scriptPath],
        binaryPath: scriptPath,
        envOverrides: withZCodeRuntimeEnv(scriptPath, node.envOverrides),
      };
    }
  }

  return null;
}

function mapZCodeMode(mode: PermissionMode): string {
  switch (mode) {
    case "plan":
      return "plan";
    case "default":
      return "guarded";
    case "edit":
      return "edit";
    case "full-auto":
      return "yolo";
  }
}

export function buildZCodeArgs(input: {
  cwd: string;
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  sessionId?: string;
  extraArgs?: string;
}): string[] {
  const args: string[] = [
    "-p",
    input.prompt,
    "--json",
    "--no-color",
    "--cwd",
    input.cwd,
    "--mode",
    mapZCodeMode(input.permissionMode),
  ];

  for (const image of input.attachments ?? []) {
    if (image.path.trim()) {
      args.push("--attach", image.path.trim());
    }
  }

  if (input.sessionId?.trim()) {
    args.push("--resume", input.sessionId.trim());
  }

  if (input.extraArgs?.trim()) {
    args.push(...splitExtraArgs(input.extraArgs));
  }

  return args;
}

export class ZCodeAdapter implements AgentAdapter {
  readonly id = "zcode" as const;
  readonly readOnlyEnforcement = "cli-plan" as const;

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const runner = resolveZCodeRunner(config);
    const models = discoverZCodeModels(runner?.binaryPath, config);
    if (!runner) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "未检测到 ZCode CLI。请确认已安装 ZCode.app，或在设置中指定 zcode / zcode.cjs 路径。",
        checkedAt,
        models,
      };
    }

    const probe = await probeVersion(runner.command, [...runner.prefixArgs, "--version"], {
      ...runner.envOverrides,
      ...config.envVars,
    });
    const runnerCommand = formatCommandPreview(runner.command, runner.prefixArgs);
    if (probe.error) {
      return {
        id: this.id,
        status: "error",
        binaryPath: runner.binaryPath,
        runnerCommand,
        version: null,
        detail: `检测到 ${runner.binaryPath}，但版本探测失败：${probe.error}`,
        checkedAt,
        models,
      };
    }

    return {
      id: this.id,
      status: "ready",
      binaryPath: runner.binaryPath,
      runnerCommand,
      version: probe.version,
      detail: "已就绪（通过 zcode -p --json 驱动）",
      checkedAt,
      models,
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const runner = resolveZCodeRunner(input.config);
    if (!runner) {
      throw new Error("未找到 ZCode CLI（zcode 或 ZCode.app 内置 zcode.cjs），请检查设置。");
    }
    const cliArgs = buildZCodeArgs({
      cwd: input.cwd,
      prompt: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      sessionId: input.sessionId,
      extraArgs: input.config.extraArgs,
    });
    const fullArgs = [...runner.prefixArgs, ...cliArgs];
    const personalOverride = createSelectedZCodePersonalConfig(
      input.model || input.config.model,
      input.reasoningEffort ?? input.config.defaultEffort,
      runner.binaryPath,
      input.config,
    );

    return {
      command: runner.command,
      args: fullArgs,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...runner.envOverrides,
        ...input.config.envVars,
        ...(personalOverride ? { ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: personalOverride } : {}),
      },
      preview: formatCommandPreview(runner.command, fullArgs),
      ...(personalOverride ? { cleanupFiles: [personalOverride] } : {}),
    };
  }

  async runTurn(input: AgentRunInput): Promise<AgentRunResult> {
    const spec = input.precomputedSpec ?? (await this.buildSpawnSpec(input));
    try {
      return await spawnStreamingCli(this.id, spec, input);
    } finally {
      cleanupSpawnSpecFiles(spec);
    }
  }
}
