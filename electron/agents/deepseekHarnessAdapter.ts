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
  spawnStreamingCli,
  splitExtraArgs,
  writePrivateTempFile,
  type AgentAdapter,
  type AgentRunInput,
  type AgentRunResult,
  type AgentSpawnSpec,
} from "./types";

const DEFAULT_DSH_PATHS = [
  "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
  path.join(
    os.homedir(),
    "Applications",
    "DeepSeek Harness.app",
    "Contents",
    "Resources",
    "runtime",
    "cli",
    "bin",
    "dsh",
  ),
];

const VALID_EFFORTS = new Set<ReasoningEffort>(["off", "low", "medium", "high", "xhigh", "max"]);

export interface ParsedDesktopDshConfig {
  defaultProvider?: string;
  defaultModel?: string;
  defaultEffort?: ReasoningEffort;
  llmDeepseekConfigYaml?: string;
  llmPiAiConfigYaml?: string;
  customModels: ModelOption[];
}

export function encodeDeepSeekModelKey(provider: string, modelId: string): string {
  return `${provider}::${modelId}`;
}

export function decodeDeepSeekModelKey(encoded: string): { provider?: string; modelId: string } {
  const idx = encoded.indexOf("::");
  if (idx <= 0) {
    return { modelId: encoded.trim() };
  }
  return {
    provider: encoded.slice(0, idx).trim(),
    modelId: encoded.slice(idx + 2).trim(),
  };
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function extractTopLevelEntryLines(yaml: string, targetId: string): string[] | null {
  const lines = yaml.split(/\r?\n/);
  const idPattern = new RegExp(`^-\\s+id:\\s*["']?${targetId}["']?\\s*$`);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (idPattern.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;

  const collected: string[] = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^-\s+/.test(line)) break;
    if (/^#/.test(line)) break;
    collected.push(line);
  }
  while (collected.length > 0 && collected[collected.length - 1].trim() === "") {
    collected.pop();
  }
  return collected;
}

export function parseDesktopDshPatch(yaml: string): ParsedDesktopDshConfig {
  const result: ParsedDesktopDshConfig = { customModels: [] };

  const defaultEntry = extractTopLevelEntryLines(yaml, "agent-default-model");
  if (defaultEntry) {
    for (const line of defaultEntry) {
      const providerMatch = /^\s+provider:\s*(.+)$/.exec(line);
      if (providerMatch) result.defaultProvider = unquoteYamlScalar(providerMatch[1]);
      const modelMatch = /^\s+model:\s*(.+)$/.exec(line);
      if (modelMatch) result.defaultModel = unquoteYamlScalar(modelMatch[1]);
      const effortMatch = /^\s+reasoningEffort:\s*(.+)$/.exec(line);
      if (effortMatch) {
        const eff = unquoteYamlScalar(effortMatch[1]) as ReasoningEffort;
        if (VALID_EFFORTS.has(eff)) result.defaultEffort = eff;
      }
    }
  }

  const deepseekEntry = extractTopLevelEntryLines(yaml, "llm-deepseek");
  if (deepseekEntry) {
    const configStartIdx = deepseekEntry.findIndex((line) => /^\s{2}config:\s*$/.test(line));
    if (configStartIdx >= 0) {
      result.llmDeepseekConfigYaml = [
        "- op: set",
        "  id: llm-deepseek",
        ...deepseekEntry.slice(configStartIdx),
      ].join("\n");
    }
  }

  const piAiEntry = extractTopLevelEntryLines(yaml, "llm-pi-ai");
  if (piAiEntry) {
    // Keep config block verbatim so dsh --patch mounts the exact desktop custom providers
    const configStartIdx = piAiEntry.findIndex((line) => /^\s{2}config:\s*$/.test(line));
    if (configStartIdx >= 0) {
      result.llmPiAiConfigYaml = [
        "- op: set",
        "  id: llm-pi-ai",
        ...piAiEntry.slice(configStartIdx),
      ].join("\n");
    }

    // Parse providers & models from `config.providers.<providerId>.models`
    let inProviders = false;
    let currentProviderId: string | null = null;
    let currentProviderDisplayName: string | null = null;
    let inModels = false;
    let inInput = false;
    let inReasoningEfforts = false;
    let currentModel: {
      id: string;
      name?: string;
      contextWindow?: number;
      input: string[];
      efforts: ReasoningEffort[];
    } | null = null;

    const flushModel = () => {
      if (!currentProviderId || !currentModel?.id) return;
      const efforts = currentModel.efforts;
      const isDefault =
        result.defaultProvider === currentProviderId && result.defaultModel === currentModel.id;
      // Never auto-default to "max"/"xhigh" even if desktop config had max, to prevent
      // runaway thinking-token bills across multi-step tool loops (users can still pick Max explicitly).
      const safeDesktopEffort =
        isDefault &&
        result.defaultEffort &&
        result.defaultEffort !== "max" &&
        result.defaultEffort !== "xhigh" &&
        efforts.includes(result.defaultEffort)
          ? result.defaultEffort
          : undefined;
      const defaultEffort =
        safeDesktopEffort ??
        (efforts.includes("high")
          ? "high"
          : efforts.includes("medium")
            ? "medium"
            : efforts.includes("low")
              ? "low"
              : efforts[0]);

      result.customModels.push({
        id: encodeDeepSeekModelKey(currentProviderId, currentModel.id),
        name: currentModel.name || currentModel.id,
        agentId: "deepseek-harness",
        supportedEfforts: efforts,
        defaultEffort,
        contextWindow: currentModel.contextWindow ?? 1_048_576,
        supportsImage: currentModel.input.includes("image"),
        badge: currentProviderDisplayName || currentProviderId,
      });
      currentModel = null;
    };

    for (const line of piAiEntry) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const indent = line.match(/^(\s*)/)?.[1].length ?? 0;

      if (indent === 4 && /^\s{4}providers:\s*$/.test(line)) {
        inProviders = true;
        continue;
      }
      if (!inProviders) continue;
      if (indent <= 4) {
        flushModel();
        inProviders = false;
        continue;
      }

      if (indent === 6) {
        flushModel();
        const providerMatch = /^\s{6}([^:\s][^:]*):\s*$/.exec(line);
        if (providerMatch) {
          currentProviderId = unquoteYamlScalar(providerMatch[1]);
          currentProviderDisplayName = currentProviderId;
          inModels = false;
          inInput = false;
          inReasoningEfforts = false;
        }
        continue;
      }

      if (!currentProviderId) continue;

      if (indent === 8) {
        flushModel();
        inInput = false;
        inReasoningEfforts = false;
        const displayMatch = /^\s{8}displayName:\s*(.+)$/.exec(line);
        if (displayMatch) {
          currentProviderDisplayName = unquoteYamlScalar(displayMatch[1]);
        }
        inModels = /^\s{8}models:\s*$/.test(line);
        continue;
      }

      if (!inModels) continue;

      const modelStart = /^\s{10}-\s+id:\s*(.+)$/.exec(line);
      if (modelStart) {
        flushModel();
        inInput = false;
        inReasoningEfforts = false;
        currentModel = {
          id: unquoteYamlScalar(modelStart[1]),
          input: [],
          efforts: [],
        };
        continue;
      }

      if (!currentModel) continue;

      if (indent === 12) {
        inInput = false;
        inReasoningEfforts = false;
        const nameMatch = /^\s{12}name:\s*(.+)$/.exec(line);
        if (nameMatch) {
          currentModel.name = unquoteYamlScalar(nameMatch[1]);
          continue;
        }
        const ctxMatch = /^\s{12}contextWindow:\s*(\d+)/.exec(line);
        if (ctxMatch) {
          currentModel.contextWindow = Number(ctxMatch[1]);
          continue;
        }
        if (/^\s{12}input:\s*$/.test(line)) {
          inInput = true;
          continue;
        }
        if (/^\s{12}reasoningEfforts:\s*$/.test(line)) {
          inReasoningEfforts = true;
          continue;
        }
        continue;
      }

      if (indent >= 14 && inInput) {
        const modality = /^\s+-\s+(.+)$/.exec(line);
        if (modality) currentModel.input.push(unquoteYamlScalar(modality[1]));
        continue;
      }

      if (indent >= 14 && inReasoningEfforts) {
        const effortKey = /^\s+([a-zA-Z0-9_-]+):\s*/.exec(line);
        if (effortKey) {
          const eff = effortKey[1].toLowerCase() as ReasoningEffort;
          if (VALID_EFFORTS.has(eff) && !currentModel.efforts.includes(eff)) {
            currentModel.efforts.push(eff);
          }
        }
      }
    }
    flushModel();
  }

  return result;
}

const MAX_DSH_PATCH_BYTES = 1024 * 1024;

function loadDesktopDshConfig(config?: AgentConfig): ParsedDesktopDshConfig {
  const dshHome =
    config?.envVars?.DSH_HOME?.trim() ||
    process.env.DSH_HOME?.trim() ||
    path.join(os.homedir(), ".dsh");
  const desktopPatchPath = path.join(dshHome, "profiles", "desktop", "cordis.patch.yml");
  if (!isReadableFile(desktopPatchPath)) {
    return { customModels: [] };
  }
  try {
    const stat = fs.statSync(desktopPatchPath);
    if (!stat.isFile() || stat.size > MAX_DSH_PATCH_BYTES) {
      return { customModels: [] };
    }
    return parseDesktopDshPatch(fs.readFileSync(desktopPatchPath, "utf8"));
  } catch {
    return { customModels: [] };
  }
}

function discoverDeepSeekModels(config: AgentConfig): ModelOption[] {
  const desktop = loadDesktopDshConfig(config);
  // Always use dsh's built-in `deepseek-official` (DeepSeek API via `@deepseek-ai/dsh-llm-deepseek-api-key`
  // + local credentials store). `deepseek-account` is disabled in `dsh --profile headless` and fails with
  // `ACCOUNT_SIGN_IN_REQUIRED`.
  const officialProvider = "deepseek-official";
  const officialBadge = "DeepSeek API";

  const officialModels: ModelOption[] = [
    {
      id: encodeDeepSeekModelKey(officialProvider, "deepseek-flash"),
      name: "DeepSeek-V4.1-Flash",
      agentId: "deepseek-harness",
      supportedEfforts: ["off", "low", "high", "max"],
      defaultEffort: "high",
      contextWindow: 1_048_576,
      supportsImage: true,
      badge: officialBadge,
    },
    {
      id: encodeDeepSeekModelKey(officialProvider, "deepseek-v4-pro"),
      name: "DeepSeek-V4-Pro",
      agentId: "deepseek-harness",
      supportedEfforts: ["off", "low", "high", "max"],
      defaultEffort: "high",
      contextWindow: 1_048_576,
      supportsImage: false,
      badge: officialBadge,
    },
  ];

  const all = [...desktop.customModels, ...officialModels];

  // Put the desktop profile's active default model first so headless matches the user's desktop setup
  if (desktop.defaultProvider && desktop.defaultModel) {
    const normalizedDefaultProvider =
      desktop.defaultProvider === "deepseek-account" ? officialProvider : desktop.defaultProvider;
    const defaultKey = encodeDeepSeekModelKey(normalizedDefaultProvider, desktop.defaultModel);
    const idx = all.findIndex((m) => m.id === defaultKey);
    if (idx > 0) {
      const [chosen] = all.splice(idx, 1);
      all.unshift(chosen);
    }
  }

  return all;
}

export function mapDeepSeekEffort(
  effort: ReasoningEffort | undefined,
  supportedEfforts?: ReasoningEffort[],
): ReasoningEffort | undefined {
  if (!effort) return undefined;
  if (supportedEfforts && supportedEfforts.length > 0) {
    if (supportedEfforts.includes(effort)) return effort;
    if (effort === "high" && supportedEfforts.includes("medium")) return "medium";
    if (effort === "high" && supportedEfforts.includes("max")) return "max";
    if (effort === "xhigh" && supportedEfforts.includes("max")) return "max";
    if (effort === "medium" && supportedEfforts.includes("high")) return "high";
    return supportedEfforts[0];
  }
  switch (effort) {
    case "off":
      return "off";
    case "low":
      return "low";
    case "medium":
    case "high":
      return "high";
    case "xhigh":
    case "max":
      return "max";
  }
}

function formatYamlScalar(value: string): string {
  if (/^[a-zA-Z0-9._/-]+$/.test(value)) {
    return value;
  }
  return JSON.stringify(value);
}

function writeDeepSeekPatchFile(input: {
  provider: string;
  modelId: string;
  effort?: ReasoningEffort;
  llmDeepseekConfigYaml?: string;
  llmPiAiConfigYaml?: string;
}): string {
  const safeName = `${input.provider}_${input.modelId}_${input.effort ?? "default"}`.replace(
    /[^a-zA-Z0-9._-]/g,
    "_",
  );

  const blocks: string[] = [
    // dsh's headless profile disables @deepseek-ai/dsh-credentials-local by default;
    // re-enable it so headless can use credentials (including DeepSeek API key) saved by DeepSeek Harness.
    ["- op: set", "  id: credentials", "  disabled: false"].join("\n"),
  ];
  if (input.llmDeepseekConfigYaml) {
    blocks.push(input.llmDeepseekConfigYaml);
  }
  if (input.llmPiAiConfigYaml) {
    blocks.push(input.llmPiAiConfigYaml);
  }

  const modelLines = [
    "- op: set",
    "  id: agent-default-model",
    "  config:",
    `    provider: ${formatYamlScalar(input.provider)}`,
    `    model: ${formatYamlScalar(input.modelId)}`,
  ];
  if (input.effort) {
    modelLines.push(`    reasoningEffort: ${input.effort}`);
  }
  blocks.push(modelLines.join("\n"));

  return writePrivateTempFile(
    "orchestrator-dsh-patches",
    safeName,
    ".yml",
    `${blocks.join("\n")}\n`,
  );
}

function resolveDeepSeekHarnessBinary(config: AgentConfig): string | null {
  if (config.binaryPath.trim()) {
    const manual = expandHomePath(config.binaryPath);
    if (isExecutableFile(manual)) return manual;
    return findInPath(manual);
  }

  const fromPath = findInPath("dsh");
  if (fromPath) return fromPath;

  for (const candidate of DEFAULT_DSH_PATHS) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function mapDeepSeekPermissionPreset(permissionMode: PermissionMode): string {
  switch (permissionMode) {
    case "plan":
      return "read-only";
    case "default":
    case "edit":
      return "workspace-write";
    case "full-auto":
      return "danger-full-access";
  }
}

export function buildDeepSeekHarnessArgs(input: {
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  sessionId?: string;
  patchFile?: string;
  extraArgs?: string;
}): string[] {
  const args: string[] = ["--profile", "headless"];

  if (input.patchFile) {
    args.push("--patch", input.patchFile);
  }

  args.push("--json");

  if (input.sessionId?.trim()) {
    args.push("--session-id", input.sessionId.trim());
  }

  const preset = mapDeepSeekPermissionPreset(input.permissionMode);
  args.push("--permission-mode", preset);

  if (input.permissionMode !== "default") {
    args.push("--approval-policy", "never");
  }

  const imageList = (input.attachments ?? []).filter((item) => item.path.trim().length > 0);
  const attachmentDirs = Array.from(new Set(imageList.map((item) => path.dirname(item.path))));
  for (const dir of attachmentDirs) {
    args.push("--add-dir", dir);
  }

  const extraTokens = input.extraArgs?.trim() ? splitExtraArgs(input.extraArgs) : [];
  if (extraTokens.length > 0) {
    args.push(...extraTokens);
  }

  const finalPrompt =
    imageList.length > 0
      ? [
          "用户附带了以下本地图片，请先使用 read_image 工具查看图片内容后再回答：",
          ...imageList.map((img) => `- ${img.path}`),
          "",
          input.prompt,
        ].join("\n")
      : input.prompt;

  if (!extraTokens.includes("--")) {
    args.push("--");
  }
  args.push(finalPrompt);
  return args;
}

export class DeepSeekHarnessAdapter implements AgentAdapter {
  readonly id = "deepseek-harness" as const;
  readonly readOnlyEnforcement = "sandbox" as const;

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const models = discoverDeepSeekModels(config);
    const binary = resolveDeepSeekHarnessBinary(config);
    if (!binary) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "未检测到 DeepSeek Harness CLI（dsh）。请确认已安装 DeepSeek Harness.app 或手动填写 dsh 路径。",
        checkedAt,
        models,
      };
    }

    const probe = await probeVersion(binary, ["--version"], config.envVars);
    if (probe.error) {
      return {
        id: this.id,
        status: "error",
        binaryPath: binary,
        runnerCommand: binary,
        version: null,
        detail: `检测到 ${binary}，但版本探测失败：${probe.error}`,
        checkedAt,
        models,
      };
    }

    return {
      id: this.id,
      status: "ready",
      binaryPath: binary,
      runnerCommand: binary,
      version: probe.version,
      detail: "已就绪（通过 dsh --profile headless --json 驱动）",
      checkedAt,
      models,
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const binary = resolveDeepSeekHarnessBinary(input.config);
    if (!binary) {
      throw new Error("未找到 DeepSeek Harness (dsh) 可执行文件，请检查安装路径。");
    }

    const desktop = loadDesktopDshConfig(input.config);
    const discovered = discoverDeepSeekModels(input.config);
    const preset = mapDeepSeekPermissionPreset(input.permissionMode);

    const rawSelection = (input.model || input.config.model || "").trim();
    const decoded = rawSelection ? decodeDeepSeekModelKey(rawSelection) : { modelId: "" };

    let chosenProvider = decoded.provider;
    let chosenModelId = decoded.modelId;

    if (!chosenModelId) {
      const first = discovered[0];
      const firstDecoded = first ? decodeDeepSeekModelKey(first.id) : { modelId: "deepseek-flash" };
      chosenProvider = firstDecoded.provider;
      chosenModelId = firstDecoded.modelId;
    }

    if (chosenProvider === "deepseek-account") {
      // Headless profile disables account OAuth login; remap legacy saved account selections to DeepSeek API.
      chosenProvider = "deepseek-official";
    }

    if (!chosenProvider) {
      // Legacy unprefixed model ID: prefer desktop active provider if it matches, else DeepSeek API (`deepseek-official`)
      const matchingCustom = desktop.customModels.find(
        (m) => decodeDeepSeekModelKey(m.id).modelId === chosenModelId,
      );
      if (matchingCustom) {
        chosenProvider = decodeDeepSeekModelKey(matchingCustom.id).provider;
      } else if (chosenModelId === "deepseek-flash" && desktop.defaultProvider && desktop.defaultModel) {
        chosenProvider =
          desktop.defaultProvider === "deepseek-account"
            ? "deepseek-official"
            : desktop.defaultProvider;
        chosenModelId = desktop.defaultModel;
      } else {
        chosenProvider = "deepseek-official";
      }
    }

    const resolvedProvider = chosenProvider ?? "deepseek-official";
    const encodedChosen = encodeDeepSeekModelKey(resolvedProvider, chosenModelId);
    const matchedOption = discovered.find((m) => m.id === encodedChosen);
    const chosenEffort = mapDeepSeekEffort(
      input.reasoningEffort ?? input.config.defaultEffort ?? matchedOption?.defaultEffort,
      matchedOption?.supportedEfforts,
    );

    const patchFile = writeDeepSeekPatchFile({
      provider: resolvedProvider,
      modelId: chosenModelId,
      effort: chosenEffort,
      llmDeepseekConfigYaml: desktop.llmDeepseekConfigYaml,
      llmPiAiConfigYaml: desktop.llmPiAiConfigYaml,
    });

    const args = buildDeepSeekHarnessArgs({
      prompt: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      sessionId: input.sessionId,
      patchFile,
      extraArgs: input.config.extraArgs,
    });

    return {
      command: binary,
      args,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...input.config.envVars,
        // dsh's default headless profile fails permissionPresets activation if DSH_PERMISSION_MODE is unset.
        // Placed AFTER user envVars so config.envVars cannot silently override `plan` read-only enforcement.
        DSH_PERMISSION_MODE: preset,
      },
      preview: formatCommandPreview(binary, args),
      cleanupFiles: [patchFile],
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
