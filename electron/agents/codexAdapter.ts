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

const ALLOWED_CODEX_EFFORTS = new Set<ReasoningEffort>(["low", "medium", "high", "xhigh", "max"]);

const FALLBACK_CODEX_MODELS: ModelOption[] = [
  {
    id: "",
    name: "Codex 默认模型",
    agentId: "codex",
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    contextWindow: 272_000,
    supportsImage: true,
  },
];

function discoverCodexModels(config: AgentConfig): ModelOption[] {
  const codexHome =
    config.envVars.CODEX_HOME?.trim() ||
    process.env.CODEX_HOME?.trim() ||
    path.join(os.homedir(), ".codex");
  // Prefer `models_cache.json` (active ChatGPT CLI account login) over legacy desktop caches
  const cacheCandidates = [
    path.join(codexHome, "models_cache.json"),
    path.join(codexHome, "models_cache.codex_work_desktop.json"),
  ];

  const MAX_CODEX_MODELS_CACHE_BYTES = 4 * 1024 * 1024;
  for (const cachePath of cacheCandidates) {
    try {
      if (!fs.existsSync(cachePath)) continue;
      const stat = fs.statSync(cachePath);
      if (!stat.isFile() || stat.size > MAX_CODEX_MODELS_CACHE_BYTES) continue;
      const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
        models?: Array<{
          slug?: string;
          display_name?: string;
          context_window?: number;
          input_modalities?: string[];
          default_reasoning_level?: string;
          supported_reasoning_levels?: Array<{ effort?: string }>;
          visibility?: string;
        }>;
      };
      if (!Array.isArray(parsed.models) || parsed.models.length === 0) continue;

      const options: ModelOption[] = [];
      const seen = new Set<string>();
      for (const item of parsed.models) {
        if (!item.slug || seen.has(item.slug)) continue;
        if (item.visibility === "hide") continue;
        seen.add(item.slug);

        const rawEfforts = (item.supported_reasoning_levels ?? [])
          .map((entry) => entry.effort)
          .filter((value): value is ReasoningEffort =>
            Boolean(value && ALLOWED_CODEX_EFFORTS.has(value as ReasoningEffort)),
          );
        const supportedEfforts: ReasoningEffort[] =
          rawEfforts.length > 0 ? rawEfforts : ["low", "medium", "high", "xhigh"];
        const defaultEffort =
          item.default_reasoning_level &&
          supportedEfforts.includes(item.default_reasoning_level as ReasoningEffort)
            ? (item.default_reasoning_level as ReasoningEffort)
            : supportedEfforts.includes("medium")
              ? "medium"
              : supportedEfforts[0];

        options.push({
          id: item.slug,
          name: item.display_name?.trim() || item.slug,
          agentId: "codex",
          supportedEfforts,
          defaultEffort,
          contextWindow:
            typeof item.context_window === "number" && item.context_window > 0
              ? item.context_window
              : 272_000,
          supportsImage: Array.isArray(item.input_modalities)
            ? item.input_modalities.includes("image")
            : true,
          badge: "ChatGPT",
        });

        if (options.length >= 8) break;
      }

      if (options.length > 0) return options;
    } catch {
      // Ignore unreadable cache and fall through
    }
  }

  return FALLBACK_CODEX_MODELS;
}

function resolveCodexBinary(config: AgentConfig): string | null {
  if (config.binaryPath.trim()) {
    const manual = expandHomePath(config.binaryPath);
    if (isExecutableFile(manual)) return manual;
    return findInPath(manual);
  }

  const fromPath = findInPath("codex");
  if (fromPath) return fromPath;

  const home = os.homedir();
  const fallbacks = [
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    path.join(home, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex"),
    "/Applications/Codex.app/Contents/Resources/codex",
    path.join(home, "Applications", "Codex.app", "Contents", "Resources", "codex"),
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    path.join(home, ".local", "bin", "codex"),
    path.join(home, ".npm-global", "bin", "codex"),
    path.join(home, ".volta", "bin", "codex"),
    path.join(home, ".bun", "bin", "codex"),
  ];
  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function buildCodexArgs(input: {
  cwd: string;
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  sessionId?: string;
  disableDeepseekMcpBridge?: boolean;
  extraArgs?: string;
}): string[] {
  const isResume = Boolean(input.sessionId?.trim());
  const args: string[] = isResume ? ["exec", "resume"] : ["exec"];

  args.push("--json", "--skip-git-repo-check");

  if (!isResume) {
    args.push("--cd", input.cwd);
    if (input.permissionMode === "full-auto" || input.permissionMode === "edit") {
      args.push("--dangerously-bypass-approvals-and-sandbox");
    } else if (input.permissionMode === "default") {
      args.push("--sandbox", "workspace-write");
    } else if (input.permissionMode === "plan") {
      args.push("--sandbox", "read-only");
    }
  } else if (input.permissionMode === "full-auto" || input.permissionMode === "edit") {
    args.push("--dangerously-bypass-approvals-and-sandbox");
  } else if (input.permissionMode === "default") {
    args.push("-c", 'sandbox_mode="workspace-write"');
  } else if (input.permissionMode === "plan") {
    args.push("-c", 'sandbox_mode="read-only"');
  }

  const extraTokens = input.extraArgs?.trim() ? splitExtraArgs(input.extraArgs) : [];
  const hasCustomProviderOverride = extraTokens.some((tok) => tok.includes("model_provider"));
  if (!hasCustomProviderOverride) {
    // Route through the built-in OpenAI / ChatGPT OAuth provider (`codex login` GPT account quota)
    // even if `~/.codex/config.toml` specifies a custom third-party `model_provider`.
    args.push("-c", 'model_provider="openai"');
  }

  if (input.disableDeepseekMcpBridge) {
    args.push("-c", "mcp_servers.deepseek.enabled=false");
  }

  if (input.model?.trim()) {
    args.push("--model", input.model.trim());
  }

  if (input.reasoningEffort && ALLOWED_CODEX_EFFORTS.has(input.reasoningEffort)) {
    args.push("-c", `model_reasoning_effort="${input.reasoningEffort}"`);
  }

  for (const image of input.attachments ?? []) {
    if (image.path.trim()) {
      args.push("-i", image.path.trim());
    }
  }

  if (extraTokens.length > 0) {
    args.push(...extraTokens);
  }

  if (!extraTokens.includes("--")) {
    args.push("--");
  }

  if (isResume && input.sessionId) {
    args.push(input.sessionId.trim());
  }

  args.push(input.prompt);
  return args;
}

export class CodexAdapter implements AgentAdapter {
  readonly id = "codex" as const;
  readonly readOnlyEnforcement = "sandbox" as const;

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const models = discoverCodexModels(config);
    const binary = resolveCodexBinary(config);
    if (!binary) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail: "未检测到 codex CLI（含 PATH 与 ChatGPT.app 内置路径）。可安装 @openai/codex 或手动指定路径。",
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
      detail: "已就绪（通过 codex exec --json 驱动）",
      checkedAt,
      models,
    };
  }

  async buildSpawnSpec(input: Omit<AgentRunInput, "signal" | "emit">): Promise<AgentSpawnSpec> {
    const binary = resolveCodexBinary(input.config);
    if (!binary) {
      throw new Error("未找到 codex 可执行文件，请先安装 Codex CLI 或在设置中填写二进制路径。");
    }

    const discovered = discoverCodexModels(input.config);
    const manualModel = input.config.model.trim();
    const requestedModel = input.model?.trim() || "";
    const matchedDiscovered =
      discovered.find((m) => m.id === requestedModel || m.name === requestedModel) ??
      (manualModel
        ? discovered.find((m) => m.id === manualModel || m.name === manualModel)
        : undefined);

    // Ensure stale model slugs from old caches or `config.toml` fall back to an active ChatGPT model
    const resolvedModel =
      matchedDiscovered?.id ||
      manualModel ||
      discovered.find((m) => m.id.trim().length > 0)?.id ||
      requestedModel;

    const activeOption =
      discovered.find((m) => m.id === resolvedModel) ?? matchedDiscovered ?? discovered[0];
    const requestedEffort = input.reasoningEffort ?? input.config.defaultEffort;
    const resolvedEffort: ReasoningEffort =
      requestedEffort && ALLOWED_CODEX_EFFORTS.has(requestedEffort)
        ? requestedEffort
        : activeOption?.defaultEffort ?? "medium";

    const codexHome =
      input.config.envVars.CODEX_HOME?.trim() ||
      process.env.CODEX_HOME?.trim() ||
      path.join(os.homedir(), ".codex");
    let hasDeepseekMcpBridge = false;
    try {
      const MAX_CODEX_CONFIG_BYTES = 1 * 1024 * 1024;
      const tomlPath = path.join(codexHome, "config.toml");
      const stat = fs.statSync(tomlPath);
      if (stat.isFile() && stat.size <= MAX_CODEX_CONFIG_BYTES) {
        hasDeepseekMcpBridge = fs.readFileSync(tomlPath, "utf8").includes("[mcp_servers.deepseek]");
      }
    } catch {
      // ignore missing or unreadable config.toml
    }

    const args = buildCodexArgs({
      cwd: input.cwd,
      prompt: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      model: resolvedModel,
      reasoningEffort: resolvedEffort,
      sessionId: input.sessionId,
      disableDeepseekMcpBridge: hasDeepseekMcpBridge,
      extraArgs: input.config.extraArgs,
    });
    return {
      command: binary,
      args,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...input.config.envVars,
      },
      preview: formatCommandPreview(binary, args),
    };
  }

  async runTurn(input: AgentRunInput): Promise<AgentRunResult> {
    const spec = input.precomputedSpec ?? (await this.buildSpawnSpec(input));
    return spawnStreamingCli(this.id, spec, input);
  }
}
