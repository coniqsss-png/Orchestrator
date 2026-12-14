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

const FALLBACK_QODER_MODELS: ModelOption[] = [
  {
    id: "auto",
    name: "Qoder Auto",
    agentId: "qoder",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    supportsImage: true,
    badge: "Qoder",
  },
  {
    id: "performance",
    name: "Qoder Performance",
    agentId: "qoder",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    supportsImage: true,
    badge: "Qoder",
  },
  {
    id: "efficient",
    name: "Qoder Efficient",
    agentId: "qoder",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    supportsImage: true,
    badge: "Qoder",
  },
  {
    id: "lite",
    name: "Qoder Lite",
    agentId: "qoder",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "low",
    supportsImage: true,
    badge: "Qoder",
  },
];

export function mapQoderEffort(effort?: ReasoningEffort): "low" | "medium" | "high" | undefined {
  if (!effort || effort === "off") return undefined;
  if (effort === "low" || effort === "medium" || effort === "high") return effort;
  return "high";
}

export function mapQoderPermissionArgs(mode: PermissionMode): string[] {
  switch (mode) {
    case "plan":
      return ["--permission-mode", "plan"];
    case "default":
      return [];
    case "edit":
      return ["--permission-mode", "accept_edits"];
    case "full-auto":
      return ["--yolo"];
  }
}

export function parseQoderModelsOutput(stdout: string): ModelOption[] {
  const cleaned = stripAnsi(stdout);
  const models: ModelOption[] = [];
  const seen = new Set<string>();

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*•]\s*/, "");
    if (!line || /^(available|models|name|id|usage|error)/i.test(line)) continue;

    // Supports either `model-id   Display Name` / `model-id\tDisplay Name` or bare `model-id`
    const twoCol = /^([a-z0-9][a-z0-9._:/-]{1,63})(?:\t+|\s{2,})(.+)$/i.exec(line);
    const id = twoCol ? twoCol[1].trim() : /^([a-z0-9][a-z0-9._:/-]{1,63})$/i.exec(line)?.[1];
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());

    const label = twoCol ? twoCol[2].replace(/\s*\(.*?\)\s*$/, "").trim() || id : id;
    models.push({
      id,
      name: label,
      agentId: "qoder",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "high",
      supportsImage: true,
      badge: "Qoder",
    });
  }

  return models;
}

export function buildQoderArgs(options: {
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  sessionId?: string;
  extraArgs?: string;
}): string[] {
  let effectivePrompt = options.prompt;
  const validAttachments = (options.attachments ?? []).filter((att) => att.path.trim().length > 0);
  if (validAttachments.length > 0) {
    const list = validAttachments.map((att, idx) => `${idx + 1}. ${att.path.trim()}`).join("\n");
    effectivePrompt = `${options.prompt}\n\n[用户附带了本地图片文件，请直接读取查看以下路径：]\n${list}`;
  }

  const args: string[] = [
    "-p",
    effectivePrompt,
    "--output-format",
    "stream-json",
    ...mapQoderPermissionArgs(options.permissionMode),
  ];

  const model = options.model?.trim();
  if (model) {
    args.push("--model", model);
  }

  const effort = mapQoderEffort(options.reasoningEffort);
  if (effort) {
    args.push("--reasoning-effort", effort);
  }

  if (options.sessionId) {
    args.push("--resume", options.sessionId);
  }

  if (options.extraArgs) {
    args.push(...splitExtraArgs(options.extraArgs));
  }

  return args;
}

function resolveQoderCandidates(config: AgentConfig): string[] {
  const home = os.homedir();
  const configured = expandHomePath(config.binaryPath);
  const configuredResolved = configured
    ? isExecutableFile(configured)
      ? configured
      : findInPath(configured)
    : null;
  const candidates = [
    configuredResolved,
    findInPath("qodercli"),
    path.join(home, ".local", "bin", "qodercli"),
    "/opt/homebrew/bin/qodercli",
    "/usr/local/bin/qodercli",
    path.join(home, ".qoder", "bin", "qodercli"),
    findInPath("qoder"),
    path.join(home, ".qoder", "entry", "qoder"),
  ].filter((item): item is string => Boolean(item));

  return Array.from(new Set(candidates)).filter((filePath) => isExecutableFile(filePath));
}

async function discoverQoderModels(
  binaryPath: string,
  config: AgentConfig,
): Promise<ModelOption[]> {
  let models: ModelOption[] = [];
  try {
    const { stdout } = await execFileAsync(binaryPath, ["--list-models"], {
      timeout: 12_000,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...config.envVars,
      },
    });
    models = parseQoderModelsOutput(stdout);
  } catch {
    // Fall back to built-in model tiers
  }

  if (models.length === 0) {
    models = FALLBACK_QODER_MODELS.map((item) => ({ ...item }));
  }

  const customModel = config.model.trim();
  if (customModel && !models.some((item) => item.id === customModel)) {
    models.unshift({
      id: customModel,
      name: customModel,
      agentId: "qoder",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: config.defaultEffort ?? "high",
      supportsImage: true,
      badge: "custom",
    });
  }

  return models;
}

export class QoderAdapter implements AgentAdapter {
  readonly id = "qoder" as const;
  readonly readOnlyEnforcement = "cli-plan" as const;
  private verifiedBinaryPath: string | null = null;
  private verifiedConfigBinary = "";

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const candidates = resolveQoderCandidates(config);
    if (candidates.length === 0) {
      this.verifiedBinaryPath = null;
      this.verifiedConfigBinary = config.binaryPath.trim();
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail:
          "未检测到 Qoder CLI（可运行 curl -fsSL https://qoder.com/install | bash 或 npm i -g @qoder-ai/qodercli 安装）。",
        checkedAt,
        models: [],
      };
    }

    let foundShimOnly = false;
    for (const candidate of candidates) {
      const probe = await probeVersion(candidate, ["--version"], config.envVars);
      const out = `${probe.version ?? ""} ${probe.error ?? ""}`;
      if (/not installed|qoder\.com/i.test(out)) {
        foundShimOnly = true;
        continue;
      }
      if (!probe.error && probe.version) {
        this.verifiedBinaryPath = candidate;
        this.verifiedConfigBinary = config.binaryPath.trim();
        const models = await discoverQoderModels(candidate, config);
        return {
          id: this.id,
          status: "ready",
          binaryPath: candidate,
          runnerCommand: candidate,
          version: probe.version,
          detail: `已检测到 Qoder CLI（${models.length} 个模型，原生 stream-json）`,
          checkedAt,
          models,
        };
      }
    }

    this.verifiedBinaryPath = null;
    this.verifiedConfigBinary = config.binaryPath.trim();
    return {
      id: this.id,
      status: "missing",
      binaryPath: candidates[0] ?? null,
      runnerCommand: null,
      version: null,
      detail: foundShimOnly
        ? "检测到 Qoder 启动器，但尚未安装 Qoder CLI（运行 curl -fsSL https://qoder.com/install | bash 或 npm i -g @qoder-ai/qodercli 后重新检测）。"
        : "检测到 Qoder 可执行文件但无法读取版本号，请检查 CLI 安装或在设置中指定 qodercli 路径。",
      checkedAt,
      models: [],
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const configuredTrimmed = input.config.binaryPath.trim();
    const cachedValid =
      this.verifiedBinaryPath &&
      this.verifiedConfigBinary === configuredTrimmed &&
      isExecutableFile(this.verifiedBinaryPath)
        ? this.verifiedBinaryPath
        : null;
    const candidates = resolveQoderCandidates(input.config);
    const binaryPath = cachedValid ?? candidates[0];
    if (!binaryPath) {
      throw new Error("未找到 Qoder CLI（qodercli），请先安装或在设置中配置路径。");
    }

    const args = buildQoderArgs({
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
