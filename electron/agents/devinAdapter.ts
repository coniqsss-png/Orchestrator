import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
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
  UsageStats,
} from "../../shared/types";
import { stripAnsi } from "../preview/PreviewService";
import {
  buildAugmentedPath,
  cleanupSpawnSpecFiles,
  ensurePrivateTempDir,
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

const EFFORT_SORT_ORDER: ReasoningEffort[] = ["off", "low", "medium", "high", "xhigh", "max"];
const SPEED_TIER_SUFFIX_RE = /-(lightning|fast|priority)$/i;

export type DevinVariantMap = Record<string, Partial<Record<ReasoningEffort, string>>>;

interface RawDevinVariant {
  model_uid?: string;
  label?: string;
  max_context_tokens?: number;
  cost_tier?: string;
}

interface RawDevinFamily {
  family_label?: string;
  family_uid?: string;
  slug?: string;
  aliases?: string[];
  variants?: RawDevinVariant[];
}

const FALLBACK_DEVIN_MODELS: ModelOption[] = [
  {
    id: "adaptive",
    name: "Adaptive",
    agentId: "devin",
    supportedEfforts: [],
    supportsImage: true,
    badge: "Devin",
  },
  {
    id: "swe-2.1",
    name: "SWE-2.1",
    agentId: "devin",
    supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    contextWindow: 262_144,
    supportsImage: true,
    badge: "Free",
  },
];

function inferDevinBadge(slug: string, label: string, isFree: boolean): string {
  if (isFree) return "Free";
  const lower = `${slug} ${label}`.toLowerCase();
  if (lower.includes("swe") || lower.includes("adaptive")) return "Cognition";
  if (lower.includes("claude")) return "Anthropic";
  if (lower.includes("gpt") || lower.includes("codex") || lower.includes("o3") || lower.includes("o4")) {
    return "OpenAI";
  }
  if (lower.includes("gemini")) return "Google";
  if (lower.includes("deepseek")) return "DeepSeek";
  if (lower.includes("glm")) return "Zhipu";
  if (lower.includes("kimi")) return "Moonshot";
  if (lower.includes("qwen")) return "Qwen";
  if (lower.includes("grok")) return "xAI";
  if (lower.includes("nemotron")) return "NVIDIA";
  return "Devin";
}

function extractEffortFromDevinUid(uid: string): ReasoningEffort | null {
  const lower = uid.toLowerCase();
  if (lower.endsWith("-none")) return "off";
  if (lower.endsWith("-xhigh")) return "xhigh";
  if (lower.endsWith("-max")) return "max";
  if (lower.endsWith("-high")) return "high";
  if (lower.endsWith("-medium")) return "medium";
  if (lower.endsWith("-low")) return "low";
  if (lower.endsWith("-minimal")) return "low";
  if (lower.endsWith("-thinking")) return "high";
  return null;
}

function chooseDefaultEffort(efforts: ReasoningEffort[]): ReasoningEffort | undefined {
  if (efforts.length === 0) return undefined;
  if (efforts.includes("high")) return "high";
  if (efforts.includes("medium")) return "medium";
  return efforts[0];
}

/**
 * Parses `devin models list --format json` output into clean model families,
 * extracting exact context windows, Free/provider badges, and effort-to-UID maps.
 */
export function parseDevinModelsJson(
  stdout: string,
  customDefaultModel?: string,
): {
  models: ModelOption[];
  variantMap: DevinVariantMap;
  defaultUidMap: Record<string, string>;
} {
  let parsed: { families?: RawDevinFamily[] } | null = null;
  try {
    const cleaned = stripAnsi(stdout);
    const startIdx = cleaned.indexOf("{");
    const endIdx = cleaned.lastIndexOf("}");
    if (startIdx >= 0 && endIdx > startIdx) {
      parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1)) as { families?: RawDevinFamily[] };
    }
  } catch {
    return { models: [], variantMap: {}, defaultUidMap: {} };
  }

  const families = Array.isArray(parsed?.families) ? parsed.families : [];
  const models: ModelOption[] = [];
  const variantMap: DevinVariantMap = Object.create(null);
  const defaultUidMap: Record<string, string> = Object.create(null);
  const seenIds = new Set<string>();

  for (const family of families) {
    const slug = (family.slug ?? family.family_uid ?? "").trim();
    const label = (family.family_label ?? slug).trim();
    const variants = Array.isArray(family.variants)
      ? family.variants.filter((v) => typeof v.model_uid === "string" && v.model_uid.trim().length > 0)
      : [];
    if (!slug || !label || variants.length === 0 || seenIds.has(slug)) continue;
    seenIds.add(slug);

    // Prefer standard-tier variants over paid fast/lightning/priority variants
    const standardVariants = variants.filter((v) => !SPEED_TIER_SUFFIX_RE.test(v.model_uid!));
    const pool = standardVariants.length > 0 ? standardVariants : variants;

    const effortsMap: Partial<Record<ReasoningEffort, string>> = {};
    let hasThinkingPair = false;
    let baseNoThinkingUid: string | undefined;

    for (const variant of pool) {
      const uid = variant.model_uid!.trim();
      // Skip 1M duplicate suffix if a base variant exists for the same effort
      if (/-1m$/i.test(uid)) continue;
      if (uid.toLowerCase().endsWith("-thinking")) {
        hasThinkingPair = true;
        effortsMap.high = uid;
        continue;
      }
      const eff = extractEffortFromDevinUid(uid);
      if (eff) {
        // Don't let `-minimal` overwrite an explicit `-low`
        if (!(eff === "low" && uid.toLowerCase().endsWith("-minimal") && effortsMap.low)) {
          effortsMap[eff] = uid;
        }
      } else if (!baseNoThinkingUid) {
        baseNoThinkingUid = uid;
      }
    }

    if (hasThinkingPair && baseNoThinkingUid && !effortsMap.off) {
      effortsMap.off = baseNoThinkingUid;
    }

    const supportedEfforts = EFFORT_SORT_ORDER.filter((eff) => Boolean(effortsMap[eff]));
    const defaultEffort = chooseDefaultEffort(supportedEfforts);

    if (supportedEfforts.length > 0) {
      variantMap[slug] = effortsMap;
    }

    const preferredUid =
      (defaultEffort && effortsMap[defaultEffort]) ||
      baseNoThinkingUid ||
      pool[0]?.model_uid?.trim() ||
      slug;
    defaultUidMap[slug] = preferredUid;

    const preferredVariant =
      pool.find((v) => v.model_uid?.trim() === preferredUid) ?? pool[0];
    const maxContext = pool.reduce(
      (max, v) =>
        typeof v.max_context_tokens === "number" && v.max_context_tokens > max
          ? v.max_context_tokens
          : max,
      0,
    );
    const isFree =
      preferredVariant?.cost_tier?.toLowerCase() === "free" ||
      pool.some((v) => v.cost_tier?.toLowerCase() === "free");

    models.push({
      id: slug,
      name: label,
      agentId: "devin",
      supportedEfforts,
      defaultEffort,
      contextWindow: maxContext > 0 ? maxContext : undefined,
      supportsImage: true,
      badge: inferDevinBadge(slug, label, isFree),
    });
  }

  const custom = customDefaultModel?.trim();
  if (custom && !seenIds.has(custom)) {
    models.unshift({
      id: custom,
      name: custom,
      agentId: "devin",
      supportedEfforts: [],
      supportsImage: true,
      badge: "custom",
    });
  }

  return { models, variantMap, defaultUidMap };
}

export function resolveDevinModelUid(
  model: string | undefined,
  effort: ReasoningEffort | undefined,
  variantMap: DevinVariantMap = {},
  defaultUidMap: Record<string, string> = {},
): string | undefined {
  const trimmed = model?.trim();
  if (!trimmed) return undefined;

  const familyVariants = Object.prototype.hasOwnProperty.call(variantMap, trimmed)
    ? variantMap[trimmed]
    : undefined;
  if (familyVariants) {
    if (effort && familyVariants[effort]) {
      return familyVariants[effort];
    }
    const available = EFFORT_SORT_ORDER.filter((eff) => Boolean(familyVariants[eff]));
    if (effort === "max" && available.length > 0) {
      return familyVariants[available[available.length - 1]];
    }
    if (effort === "xhigh" && available.length > 0) {
      return familyVariants.max ?? familyVariants[available[available.length - 1]];
    }
    if (effort === "off" && available.length > 0) {
      return familyVariants[available[0]];
    }
    const fallbackEff = chooseDefaultEffort(available);
    if (fallbackEff && familyVariants[fallbackEff]) {
      return familyVariants[fallbackEff];
    }
  }

  return Object.prototype.hasOwnProperty.call(defaultUidMap, trimmed)
    ? defaultUidMap[trimmed]
    : trimmed;
}

export function mapDevinPermissionArgs(mode: PermissionMode): string[] {
  switch (mode) {
    case "plan":
      return ["--permission-mode", "auto"];
    case "default":
      return ["--permission-mode", "accept-edits"];
    case "edit":
    case "full-auto":
      // Avoid `--sandbox` in edit/full-auto modes: sandbox blocks `/tmp`, `kill`, and JVM/Mockito
      // agent attachment, causing Devin to burn 20+ extra retry steps (~1M+ wasted tokens).
      return ["--permission-mode", "dangerous"];
  }
}

export function parseDevinExportJson(raw: string): {
  sessionId?: string;
  usage?: UsageStats;
} {
  try {
    type DevinStepMetrics = {
      prompt_tokens?: number;
      completion_tokens?: number;
      cached_tokens?: number;
      cache_read_tokens?: number;
      cache_read_input_tokens?: number;
    };
    const parsed = JSON.parse(raw) as {
      session_id?: string;
      final_metrics?: {
        total_prompt_tokens?: number;
        total_completion_tokens?: number;
        total_cached_tokens?: number;
        total_cache_read_tokens?: number;
        total_steps?: number;
      };
      steps?: Array<{
        source?: string;
        role?: string;
        metrics?: DevinStepMetrics;
      }>;
    };
    const sessionId =
      typeof parsed.session_id === "string" && parsed.session_id.trim().length > 0
        ? parsed.session_id.trim()
        : undefined;

    const asNonNegative = (value: unknown): number | undefined =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

    const readCached = (m?: DevinStepMetrics): number | undefined => {
      if (!m) return undefined;
      return (
        asNonNegative(m.cached_tokens) ??
        asNonNegative(m.cache_read_tokens) ??
        asNonNegative(m.cache_read_input_tokens)
      );
    };

    const fm = parsed.final_metrics;
    const allSteps = Array.isArray(parsed.steps) ? parsed.steps : [];

    // On `--resume`, Devin's ATIF `--export` includes every previous turn in `steps` and
    // accumulates all turns into `final_metrics`. Slice from the latest `source === "user"`
    // boundary so each Orchestrator turn records accurate per-turn usage (no cross-turn double counting).
    let lastUserIdx = -1;
    for (let i = allSteps.length - 1; i >= 0; i -= 1) {
      const step = allSteps[i];
      if (step?.source === "user" || step?.role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const turnSteps = lastUserIdx >= 0 ? allSteps.slice(lastUserIdx + 1) : allSteps;
    const stepsWithMetrics = turnSteps.filter((s) => Boolean(s?.metrics));
    const hasStepMetrics = stepsWithMetrics.length > 0;
    const lastMetrics = stepsWithMetrics[stepsWithMetrics.length - 1]?.metrics;
    // Only fall back to session-wide `final_metrics` when `steps` has no user boundary
    // (if the latest turn ended right after `source: "user"` with 0 agent steps, attributing
    // `final_metrics` would double-count all earlier resumed turns!).
    const canFallbackToFinalMetrics = !hasStepMetrics && lastUserIdx < 0;

    // Only aggregate cache telemetry across steps that explicitly reported it (including explicit 0);
    // never zero-fill steps that omitted cache fields.
    const cacheReportedSteps = stepsWithMetrics.filter(
      (s) => readCached(s.metrics) !== undefined,
    );
    const hasExplicitStepCache = cacheReportedSteps.length > 0;

    if (hasStepMetrics) {
      const lastPrompt = asNonNegative(lastMetrics?.prompt_tokens);
      const lastCompletion = asNonNegative(lastMetrics?.completion_tokens);
      const lastCached = readCached(lastMetrics);
      const lastTotal =
        lastPrompt !== undefined || lastCompletion !== undefined
          ? (lastPrompt ?? 0) + (lastCompletion ?? 0)
          : undefined;

      const cumPrompt = stepsWithMetrics.reduce(
        (sum, s) => sum + (asNonNegative(s.metrics?.prompt_tokens) ?? 0),
        0,
      );
      const cumCompletion = stepsWithMetrics.reduce(
        (sum, s) => sum + (asNonNegative(s.metrics?.completion_tokens) ?? 0),
        0,
      );
      const cumTotal = cumPrompt + cumCompletion;
      const cacheReportedPromptTokens = hasExplicitStepCache
        ? cacheReportedSteps.reduce((sum, s) => {
            const p = asNonNegative(s.metrics?.prompt_tokens) ?? 0;
            const c = readCached(s.metrics) ?? 0;
            return sum + Math.max(p, c);
          }, 0)
        : undefined;
      const cacheReportedReadTokens = hasExplicitStepCache
        ? cacheReportedSteps.reduce((sum, s) => sum + (readCached(s.metrics) ?? 0), 0)
        : undefined;

      const usage: UsageStats | undefined =
        lastTotal !== undefined || cumTotal > 0
          ? {
              scope: "turn-cumulative",
              ...(lastTotal !== undefined ? { contextTokens: lastTotal } : {}),
              ...(lastPrompt !== undefined ? { inputTokens: lastPrompt } : {}),
              ...(lastCompletion !== undefined ? { outputTokens: lastCompletion } : {}),
              ...(lastTotal !== undefined ? { totalTokens: lastTotal } : {}),
              ...(lastCached !== undefined ? { cacheReadTokens: lastCached } : {}),
              cumulativeInputTokens: cumPrompt,
              cumulativeOutputTokens: cumCompletion,
              ...(cacheReportedReadTokens !== undefined
                ? { cumulativeCacheReadTokens: cacheReportedReadTokens }
                : {}),
              cumulativeTotalTokens: cumTotal,
              apiCalls: stepsWithMetrics.length,
              ...(hasExplicitStepCache
                ? {
                    cacheReportedCalls: cacheReportedSteps.length,
                    cacheReportedPromptTokens,
                    cacheReportedReadTokens,
                  }
                : {}),
            }
          : undefined;

      return { sessionId, usage };
    }

    if (canFallbackToFinalMetrics && fm) {
      const snapPrompt = asNonNegative(fm.total_prompt_tokens);
      const snapCompletion = asNonNegative(fm.total_completion_tokens);
      const snapCached =
        asNonNegative(fm.total_cached_tokens) ?? asNonNegative(fm.total_cache_read_tokens);
      const snapTotal =
        snapPrompt !== undefined || snapCompletion !== undefined
          ? (snapPrompt ?? 0) + (snapCompletion ?? 0)
          : undefined;

      const usage: UsageStats | undefined =
        snapTotal !== undefined
          ? {
              scope: "session-cumulative",
              sessionSnapshot: {
                ...(snapPrompt !== undefined ? { inputTokens: snapPrompt } : {}),
                ...(snapCompletion !== undefined ? { outputTokens: snapCompletion } : {}),
                ...(snapCached !== undefined ? { cacheReadTokens: snapCached } : {}),
                totalTokens: snapTotal,
              },
            }
          : undefined;

      return { sessionId, usage };
    }

    return { sessionId };
  } catch {
    return {};
  }
}

export function buildDevinArgs(options: {
  prompt: string;
  attachments?: ImageAttachment[];
  permissionMode: PermissionMode;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  variantMap?: DevinVariantMap;
  defaultUidMap?: Record<string, string>;
  sessionId?: string;
  exportPath?: string;
  extraArgs?: string;
}): string[] {
  let effectivePrompt = options.prompt;
  const validAttachments = (options.attachments ?? []).filter((att) => att.path.trim().length > 0);
  if (validAttachments.length > 0) {
    const list = validAttachments.map((att, idx) => `${idx + 1}. ${att.path.trim()}`).join("\n");
    effectivePrompt = `${options.prompt}\n\n[用户附带了本地图片文件，请直接查看以下路径：]\n${list}`;
  }

  const args: string[] = [
    ...mapDevinPermissionArgs(options.permissionMode),
    "--respect-workspace-trust",
    "false",
    "--verbosity",
    "1",
  ];

  const resolvedModel = resolveDevinModelUid(
    options.model,
    options.reasoningEffort,
    options.variantMap,
    options.defaultUidMap,
  );
  if (resolvedModel) {
    args.push("--model", resolvedModel);
  }

  if (options.sessionId) {
    args.push("--resume", options.sessionId);
  }

  if (options.exportPath) {
    args.push("--export", options.exportPath);
  }

  args.push("--print");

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

function resolveDevinBinary(config: AgentConfig): string | null {
  const configured = expandHomePath(config.binaryPath);
  if (configured) {
    if (isExecutableFile(configured)) return configured;
    const configuredOnPath = findInPath(configured);
    if (configuredOnPath) return configuredOnPath;
  }

  const fromPath = findInPath("devin");
  if (fromPath) return fromPath;

  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", "devin"),
    path.join(home, ".devin", "bin", "devin"),
    "/opt/homebrew/bin/devin",
    "/usr/local/bin/devin",
  ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

async function discoverDevinModels(
  binaryPath: string,
  config: AgentConfig,
): Promise<{
  models: ModelOption[];
  variantMap: DevinVariantMap;
  defaultUidMap: Record<string, string>;
}> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ["models", "list", "--format", "json"], {
      timeout: 20_000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        PATH: buildAugmentedPath(),
        ...config.envVars,
      },
    });
    const parsed = parseDevinModelsJson(stdout, config.model);
    if (parsed.models.length > 0) {
      return parsed;
    }
  } catch {
    // Fall back cleanly if offline or network is unavailable
  }

  const fallback = FALLBACK_DEVIN_MODELS.map((item) => ({ ...item }));
  const custom = config.model.trim();
  if (custom && !fallback.some((item) => item.id === custom)) {
    fallback.unshift({
      id: custom,
      name: custom,
      agentId: "devin",
      supportedEfforts: [],
      supportsImage: true,
      badge: "custom",
    });
  }
  return { models: fallback, variantMap: {}, defaultUidMap: {} };
}

export class DevinAdapter implements AgentAdapter {
  readonly id = "devin" as const;
  readonly readOnlyEnforcement = "none" as const;
  private cachedVariantMap: DevinVariantMap = Object.create(null);
  private cachedDefaultUidMap: Record<string, string> = Object.create(null);

  async detect(config: AgentConfig): Promise<AgentDetection> {
    const checkedAt = new Date().toISOString();
    const binaryPath = resolveDevinBinary(config);
    if (!binaryPath) {
      return {
        id: this.id,
        status: "missing",
        binaryPath: null,
        runnerCommand: null,
        version: null,
        detail:
          "未检测到 Devin CLI（可运行 curl -fsSL https://cli.devin.ai/install.sh | bash 安装后点击重新检测）。",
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
        detail: `检测 Devin CLI 失败：${probe.error}`,
        checkedAt,
        models: [],
      };
    }

    const discovered = await discoverDevinModels(binaryPath, config);
    this.cachedVariantMap = discovered.variantMap;
    this.cachedDefaultUidMap = discovered.defaultUidMap;

    return {
      id: this.id,
      status: "ready",
      binaryPath,
      runnerCommand: binaryPath,
      version: probe.version ?? "devin",
      detail: `已检测到 Devin CLI（${discovered.models.length} 个模型族，支持思考强度切换）`,
      checkedAt,
      models: discovered.models,
    };
  }

  async buildSpawnSpec(
    input: Omit<AgentRunInput, "signal" | "emit">,
    exportPath?: string,
  ): Promise<AgentSpawnSpec> {
    const binaryPath = resolveDevinBinary(input.config);
    if (!binaryPath) {
      throw new Error("未找到 Devin CLI（devin），请先安装或在设置中配置路径。");
    }

    const resolvedExportPath =
      exportPath ??
      path.join(
        ensurePrivateTempDir("orchestrator-devin-exports"),
        `devin-${process.pid}-${randomUUID().slice(0, 12)}.json`,
      );

    const args = buildDevinArgs({
      prompt: input.prompt,
      attachments: input.attachments,
      permissionMode: input.permissionMode,
      model: input.model || input.config.model || undefined,
      reasoningEffort: input.reasoningEffort ?? input.config.defaultEffort,
      variantMap: this.cachedVariantMap,
      defaultUidMap: this.cachedDefaultUidMap,
      sessionId: input.sessionId,
      exportPath: resolvedExportPath,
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
      cleanupFiles: [resolvedExportPath],
    };
  }

  async runTurn(input: AgentRunInput): Promise<AgentRunResult> {
    const spec = input.precomputedSpec ?? (await this.buildSpawnSpec(input));
    const exportIdx = spec.args.indexOf("--export");
    const candidateExportPath =
      exportIdx >= 0 && typeof spec.args[exportIdx + 1] === "string"
        ? spec.args[exportIdx + 1]
        : undefined;
    // Security invariant: only read and clean up private temp export files owned by this spec's
    // cleanupFiles list; never touch or delete arbitrary user-supplied `--export` paths.
    const ownedExportPath =
      candidateExportPath &&
      Array.isArray(spec.cleanupFiles) &&
      spec.cleanupFiles.includes(candidateExportPath)
        ? candidateExportPath
        : undefined;

    try {
      const result = await spawnStreamingCli(this.id, spec, input);
      if (ownedExportPath) {
        const MAX_DEVIN_EXPORT_BYTES = 16 * 1024 * 1024;
        const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
        let fd: number | undefined;
        try {
          fd = fs.openSync(ownedExportPath, openFlags);
          const stat = fs.fstatSync(fd);
          if (stat.isFile() && stat.size > 0 && stat.size <= MAX_DEVIN_EXPORT_BYTES) {
            const buf = Buffer.alloc(stat.size + 1);
            let offset = 0;
            while (offset < buf.length) {
              const n = fs.readSync(fd, buf, offset, buf.length - offset, offset);
              if (n <= 0) break;
              offset += n;
            }
            if (offset > 0 && offset <= MAX_DEVIN_EXPORT_BYTES) {
              const exported = parseDevinExportJson(buf.subarray(0, offset).toString("utf8"));
              if (exported.sessionId) {
                input.emit({ type: "session", sessionId: exported.sessionId });
              }
              if (exported.usage) {
                input.emit({ type: "usage", usage: exported.usage });
              }
            }
          }
        } catch {
          // Ignore missing, symlinked, or unreadable export file so completed turn output is preserved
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
      return result;
    } finally {
      cleanupSpawnSpecFiles(spec);
    }
  }
}
