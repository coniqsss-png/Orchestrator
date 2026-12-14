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

const DEFAULT_CLAUDE_MODELS: ModelOption[] = [
  {
    id: "",
    name: "Claude 默认模型",
    agentId: "claude-code",
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 200_000,
    supportsImage: true,
    badge: "Claude",
  },
  {
    id: "fable",
    name: "Claude Fable",
    agentId: "claude-code",
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 1_000_000,
    supportsImage: true,
    badge: "Anthropic",
  },
  {
    id: "opus",
    name: "Claude Opus",
    agentId: "claude-code",
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 200_000,
    supportsImage: true,
    badge: "Anthropic",
  },
  {
    id: "sonnet",
    name: "Claude Sonnet",
    agentId: "claude-code",
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 200_000,
    supportsImage: true,
    badge: "Anthropic",
  },
  {
    id: "haiku",
    name: "Claude Haiku",
    agentId: "claude-code",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "medium",
    contextWindow: 200_000,
    supportsImage: true,
    badge: "Anthropic",
  },
];

export function mapClaudePermissionArgs(mode: PermissionMode): string[] {
  switch (mode) {
    case "plan":
      return ["--permission-mode", "plan"];
    case "default":
      return ["--permission-mode", "acceptEdits"];
    case "edit":
      return ["--permission-mode", "auto"];
    case "full-auto":
      return ["--permission-mode", "bypassPermissions", "--dangerously-skip-permissions"];
  }
}

export function buildClaudeCodeArgs(options: {
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  sessionId?: string;
  extraArgs?: string;
}): string[] {
  const args: string[] = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--disable-slash-commands",
    ...mapClaudePermissionArgs(options.permissionMode),
  ];

  const model = options.model?.trim();
  if (model) {
    args.push("--model", model);
  }

  if (options.reasoningEffort && options.reasoningEffort !== "off") {
    args.push("--effort", options.reasoningEffort);
  }

  if (options.sessionId) {
    args.push("--resume", options.sessionId);
  }

  let effectivePrompt = options.prompt;
  const validAttachments = (options.attachments ?? []).filter((att) => att.path.trim().length > 0);
  if (validAttachments.length > 0) {
    const dirs = Array.from(new Set(validAttachments.map((att) => path.dirname(att.path.trim()))));
    for (const dir of dirs) {
      args.push("--add-dir", dir);
    }
    const imageList = validAttachments
      .map((att, idx) => `${idx + 1}. ${att.path.trim()}`)
      .join("\n");
    effectivePrompt = `${options.prompt}\n\n[用户附带了本地图片文件，请使用 Read 工具查看以下路径：]\n${imageList}`;
  }

  const extraTokens = options.extraArgs ? splitExtraArgs(options.extraArgs) : [];
  if (extraTokens.length > 0) {
    args.push(...extraTokens);
  }

  if (!extraTokens.includes("--")) {
    args.push("--");
  }
  args.push(effectivePrompt);
  return args;
}

function resolveClaudeBinary(config: AgentConfig): string | null {
  const configured = expandHomePath(config.binaryPath);
  if (configured) {
    if (isExecutableFile(configured)) return configured;
    const configuredOnPath = findInPath(configured);
    if (configuredOnPath) return configuredOnPath;
  }

  const fromPath = findInPath("claude");
  if (fromPath) return fromPath;

  const home = os.homedir();
  const candidates = [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(home, ".local", "bin", "claude"),
    path.join(home, ".claude", "local", "claude"),
  ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

function buildClaudeModelList(config: AgentConfig): ModelOption[] {
  const models = DEFAULT_CLAUDE_MODELS.map((item) => ({ ...item }));
  const customModel = config.model.trim();
  if (customModel && !models.some((item) => item.id === customModel)) {
    models.unshift({
      id: customModel,
      name: customModel,
      agentId: "claude-code",
      supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: config.defaultEffort ?? "high",
      contextWindow: 200_000,
      supportsImage: true,
      badge: "custom",
    });
  }
  return models;
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = "claude-code" as const;
  readonly readOnlyEnforcement = "cli-plan" as const;

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const binaryPath = resolveClaudeBinary(config);
    if (!binaryPath) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "未检测到 Claude Code CLI（可运行 npm i -g @anthropic-ai/claude-code 安装）。",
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
        detail: `检测 Claude Code CLI 失败：${probe.error}`,
        checkedAt,
        models: [],
      };
    }

    const models = buildClaudeModelList(config);
    return {
      id: this.id,
      status: "ready",
      binaryPath,
      runnerCommand: binaryPath,
      version: probe.version ?? "claude",
      detail: `已检测到 Claude Code CLI（${models.length} 个模型，原生 stream-json）`,
      checkedAt,
      models,
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const binaryPath = resolveClaudeBinary(input.config);
    if (!binaryPath) {
      throw new Error("未找到 Claude Code CLI（claude），请在设置中配置路径。");
    }

    const args = buildClaudeCodeArgs({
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
