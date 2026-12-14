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

const MAX_DISCOVERED_OPENCODE_MODELS = 24;

const CURATED_OPENCODE_PATTERNS = [
  /claude-opus-5-5$/i,
  /claude-sonnet-5-5$/i,
  /gpt-6\.1-sol$/i,
  /gpt-6\.2-sol$/i,
  /gemini-4-carbon$/i,
  /gemini-3\.8-flash$/i,
  /deepseek-v4-pro$/i,
  /deepseek-v4\.1-flash$/i,
  /glm-5\.3$/i,
  /kimi-k3$/i,
  /qwen3\.8-max$/i,
  /grok-4\.7$/i,
  /-free$/i,
];

const FALLBACK_OPENCODE_MODELS: ModelOption[] = [
  {
    id: "",
    name: "OpenCode 默认模型",
    agentId: "opencode",
    supportedEfforts: ["low", "medium", "high", "max"],
    defaultEffort: "high",
    supportsImage: true,
    badge: "OpenCode",
  },
];

export function mapOpenCodeVariant(effort?: ReasoningEffort): string | undefined {
  if (!effort || effort === "off") return undefined;
  if (effort === "xhigh") return "max";
  return effort;
}

/**
 * Parses `opencode models` stdout (`provider/model-id` per line).
 * User-configured custom providers come first, followed by curated flagship models
 * from `opencode` / `opencode-go`, capped so the @-mention menu stays fast and clean.
 */
export function parseOpenCodeModelsOutput(
  stdout: string,
  customDefaultModel?: string,
): ModelOption[] {
  const cleaned = stripAnsi(stdout);
  const customProviderEntries: Array<{ id: string; provider: string; modelName: string }> = [];
  const builtinEntries: Array<{ id: string; provider: string; modelName: string }> = [];
  const seen = new Set<string>();

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("/") || /\s/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);

    const slashIdx = line.indexOf("/");
    const provider = line.slice(0, slashIdx).trim();
    const modelName = line.slice(slashIdx + 1).trim();
    if (!provider || !modelName) continue;

    if (provider === "opencode" || provider === "opencode-go") {
      builtinEntries.push({ id: line, provider, modelName });
    } else {
      customProviderEntries.push({ id: line, provider, modelName });
    }
  }

  const prioritizedBuiltins = [
    ...builtinEntries.filter((entry) =>
      CURATED_OPENCODE_PATTERNS.some((pattern) => pattern.test(entry.modelName)),
    ),
    ...builtinEntries.filter(
      (entry) => !CURATED_OPENCODE_PATTERNS.some((pattern) => pattern.test(entry.modelName)),
    ),
  ];

  const combined = [...customProviderEntries, ...prioritizedBuiltins].slice(
    0,
    MAX_DISCOVERED_OPENCODE_MODELS,
  );

  const models: ModelOption[] = combined.map((entry) => ({
    id: entry.id,
    name: entry.modelName,
    agentId: "opencode",
    supportedEfforts: ["low", "medium", "high", "max"],
    defaultEffort: "high",
    supportsImage: true,
    badge: entry.provider,
  }));

  const configured = customDefaultModel?.trim();
  if (configured && !models.some((item) => item.id === configured)) {
    const slashIdx = configured.indexOf("/");
    models.unshift({
      id: configured,
      name: slashIdx > 0 ? configured.slice(slashIdx + 1) : configured,
      agentId: "opencode",
      supportedEfforts: ["low", "medium", "high", "max"],
      defaultEffort: "high",
      supportsImage: true,
      badge: slashIdx > 0 ? configured.slice(0, slashIdx) : "custom",
    });
  }

  return models;
}

export function buildOpenCodeArgs(options: {
  cwd: string;
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  sessionId?: string;
  extraArgs?: string;
}): string[] {
  const args: string[] = ["run", "--format", "json", "--dir", options.cwd, "--thinking"];

  if (options.permissionMode === "plan") {
    args.push("--agent", "plan");
  } else if (options.permissionMode === "full-auto") {
    args.push("--auto");
  }

  const model = options.model?.trim();
  if (model) {
    args.push("--model", model);
  }

  const variant = mapOpenCodeVariant(options.reasoningEffort);
  if (variant) {
    args.push("--variant", variant);
  }

  if (options.sessionId) {
    args.push("--session", options.sessionId);
  }

  if (options.attachments && options.attachments.length > 0) {
    for (const att of options.attachments) {
      if (att.path.trim()) {
        args.push("--file", att.path.trim());
      }
    }
  }

  const extraTokens = options.extraArgs ? splitExtraArgs(options.extraArgs) : [];
  if (extraTokens.length > 0) {
    args.push(...extraTokens);
  }

  if (!extraTokens.includes("--")) {
    args.push("--");
  }
  args.push(options.prompt);
  return args;
}

function resolveOpenCodeBinary(config: AgentConfig): string | null {
  const configured = expandHomePath(config.binaryPath);
  if (configured) {
    if (isExecutableFile(configured)) return configured;
    const configuredOnPath = findInPath(configured);
    if (configuredOnPath) return configuredOnPath;
  }

  const fromPath = findInPath("opencode");
  if (fromPath) return fromPath;

  const home = os.homedir();
  const candidates = [
    "/opt/homebrew/bin/opencode",
    "/usr/local/bin/opencode",
    path.join(home, ".opencode", "bin", "opencode"),
    path.join(home, ".local", "bin", "opencode"),
  ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

async function discoverOpenCodeModels(
  binaryPath: string,
  config: AgentConfig,
): Promise<ModelOption[]> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ["models"], {
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...config.envVars,
      },
    });
    const parsed = parseOpenCodeModelsOutput(stdout, config.model);
    if (parsed.length > 0) return parsed;
  } catch {
    // Fall back cleanly if opencode models cannot be queried
  }
  const fallback = FALLBACK_OPENCODE_MODELS.map((item) => ({ ...item }));
  const custom = config.model.trim();
  if (custom && !fallback.some((item) => item.id === custom)) {
    const slashIdx = custom.indexOf("/");
    fallback.unshift({
      id: custom,
      name: slashIdx > 0 ? custom.slice(slashIdx + 1) : custom,
      agentId: "opencode",
      supportedEfforts: ["low", "medium", "high", "max"],
      defaultEffort: config.defaultEffort ?? "high",
      supportsImage: true,
      badge: slashIdx > 0 ? custom.slice(0, slashIdx) : "custom",
    });
  }
  return fallback;
}

export class OpenCodeAdapter implements AgentAdapter {
  readonly id = "opencode" as const;
  readonly readOnlyEnforcement = "cli-plan" as const;

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const binaryPath = resolveOpenCodeBinary(config);
    if (!binaryPath) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "未检测到 OpenCode CLI（可运行 brew install anomalyco/tap/opencode 安装）。",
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
        detail: `检测 OpenCode CLI 失败：${probe.error}`,
        checkedAt,
        models: [],
      };
    }

    const models = await discoverOpenCodeModels(binaryPath, config);
    return {
      id: this.id,
      status: "ready",
      binaryPath,
      runnerCommand: binaryPath,
      version: probe.version ? `opencode ${probe.version}` : "opencode",
      detail: `已检测到 OpenCode CLI（${models.length} 个模型，原生 JSON 事件流）`,
      checkedAt,
      models,
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const binaryPath = resolveOpenCodeBinary(input.config);
    if (!binaryPath) {
      throw new Error("未找到 OpenCode CLI（opencode），请在设置中配置路径。");
    }

    const args = buildOpenCodeArgs({
      cwd: input.cwd,
      prompt: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      model: input.model || input.config.model || undefined,
      reasoningEffort: input.reasoningEffort ?? input.config.defaultEffort,
      sessionId: input.sessionId,
      extraArgs: input.config.extraArgs,
    });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: buildAugmentedPath(),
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
