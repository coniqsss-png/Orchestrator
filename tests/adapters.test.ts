import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AntigravityAdapter,
  buildAntigravityArgs,
  mapAntigravityPermissionArgs,
  parseAntigravityModelsOutput,
  resolveAntigravityModelSpec,
} from "../electron/agents/antigravityAdapter";
import { buildClaudeCodeArgs } from "../electron/agents/claudeCodeAdapter";
import { buildCodexArgs } from "../electron/agents/codexAdapter";
import {
  buildDeepSeekHarnessArgs,
  DeepSeekHarnessAdapter,
  mapDeepSeekEffort,
  mapDeepSeekPermissionPreset,
  parseDesktopDshPatch,
} from "../electron/agents/deepseekHarnessAdapter";
import {
  buildDevinArgs,
  DevinAdapter,
  parseDevinExportJson,
  parseDevinModelsJson,
  resolveDevinModelUid,
} from "../electron/agents/devinAdapter";
import {
  buildOpenCodeArgs,
  parseOpenCodeModelsOutput,
} from "../electron/agents/openCodeAdapter";
import { resolveZCodeModelProperties } from "../electron/agents/zcodeAdapter";
import {
  buildQoderArgs,
  parseQoderModelsOutput,
  QoderAdapter,
} from "../electron/agents/qoderAdapter";
import {
  buildZCodeArgs,
  decodeZCodeModelKey,
  encodeZCodeModelKey,
  mapZCodeReasoningLevels,
  resolveZCodeReasoningLevelValue,
  ZCodeAdapter,
} from "../electron/agents/zcodeAdapter";
import {
  cleanupSpawnSpecFiles,
  ensurePrivateTempDir,
  expandHomePath,
  getActiveStreamingCliCount,
  spawnStreamingCli,
  splitExtraArgs,
  terminateActiveStreamingClis,
  type NormalizedAgentEvent,
} from "../electron/agents/types";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

const SAMPLE_IMAGE = {
  id: "img_1",
  name: "shot.png",
  path: "/tmp/orchestrator-att/shot.png",
  mimeType: "image/png",
};

describe("CLI argument builders", () => {
  it("builds Codex new-turn and resume arguments pinned to ChatGPT provider, effort, and images", () => {
    expect(
      buildCodexArgs({
        cwd: "/tmp/repo",
        prompt: "fix tests",
        attachments: [SAMPLE_IMAGE],
        permissionMode: "edit",
        model: "gpt-6-luna",
        reasoningEffort: "xhigh",
        disableDeepseekMcpBridge: true,
      }),
    ).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--cd",
      "/tmp/repo",
      "--dangerously-bypass-approvals-and-sandbox",
      "-c",
      'model_provider="openai"',
      "-c",
      "mcp_servers.deepseek.enabled=false",
      "--model",
      "gpt-6-luna",
      "-c",
      'model_reasoning_effort="xhigh"',
      "-i",
      "/tmp/orchestrator-att/shot.png",
      "--",
      "fix tests",
    ]);

    expect(
      buildCodexArgs({
        cwd: "/tmp/repo",
        prompt: "continue",
        attachments: [SAMPLE_IMAGE],
        permissionMode: "full-auto",
        reasoningEffort: "high",
        sessionId: "thr_abc",
      }),
    ).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check",
      "--dangerously-bypass-approvals-and-sandbox",
      "-c",
      'model_provider="openai"',
      "-c",
      'model_reasoning_effort="high"',
      "-i",
      "/tmp/orchestrator-att/shot.png",
      "--",
      "thr_abc",
      "continue",
    ]);

    // Leading-dash prompts (`- 修复...`, `---`) are safely isolated behind `--` without duplicating user `--`
    const codexDashPrompt = buildCodexArgs({
      cwd: "/tmp/repo",
      prompt: "- 修复登录边界\n---\n不要误解析为参数",
      permissionMode: "plan",
    });
    expect(codexDashPrompt.slice(-2)).toEqual([
      "--",
      "- 修复登录边界\n---\n不要误解析为参数",
    ]);
    const codexResumeDash = buildCodexArgs({
      cwd: "/tmp/repo",
      prompt: "---\n继续修复",
      permissionMode: "plan",
      sessionId: "thr_plan",
    });
    expect(codexResumeDash.slice(-3)).toEqual(["--", "thr_plan", "---\n继续修复"]);
    expect(
      buildCodexArgs({
        cwd: "/tmp/repo",
        prompt: "- item",
        permissionMode: "plan",
        extraArgs: "--",
      }).filter((tok) => tok === "--"),
    ).toHaveLength(1);

    // Resuming in plan mode preserves read-only sandbox_mode so prompt prefix cache stays warm
    expect(
      buildCodexArgs({
        cwd: "/tmp/repo",
        prompt: "inspect only",
        permissionMode: "plan",
        sessionId: "thr_plan",
      }),
    ).toContain('sandbox_mode="read-only"');
  });

  it("builds DeepSeek Harness headless JSON arguments, patch, effort, and image --add-dir", () => {
    expect(mapDeepSeekPermissionPreset("plan")).toBe("read-only");
    expect(mapDeepSeekPermissionPreset("edit")).toBe("workspace-write");
    expect(mapDeepSeekPermissionPreset("full-auto")).toBe("danger-full-access");
    expect(mapDeepSeekEffort("off")).toBe("off");
    expect(mapDeepSeekEffort("low")).toBe("low");
    expect(mapDeepSeekEffort("high")).toBe("high");
    expect(mapDeepSeekEffort("high", ["off", "low", "medium", "max"])).toBe("medium");
    expect(mapDeepSeekEffort("max", ["off", "low", "medium", "max"])).toBe("max");
    expect(mapDeepSeekEffort("xhigh")).toBe("max");

    const args = buildDeepSeekHarnessArgs({
      prompt: "describe screenshot",
      attachments: [SAMPLE_IMAGE],
      permissionMode: "edit",
      sessionId: "sess_1",
      patchFile: "/tmp/patch.yml",
    });

    expect(args.slice(0, -1)).toEqual([
      "--profile",
      "headless",
      "--patch",
      "/tmp/patch.yml",
      "--json",
      "--session-id",
      "sess_1",
      "--permission-mode",
      "workspace-write",
      "--approval-policy",
      "never",
      "--add-dir",
      "/tmp/orchestrator-att",
      "--",
    ]);
    expect(args[args.length - 1]).toContain("read_image");
    expect(args[args.length - 1]).toContain("/tmp/orchestrator-att/shot.png");
    expect(args[args.length - 1]).toContain("describe screenshot");

    // Leading-dash prompts (`- 修复...`, `---`) stay strictly behind `--` in DeepSeek Harness args
    const dshDash = buildDeepSeekHarnessArgs({
      prompt: "- 修复登录接口\n---\n检查错误码",
      permissionMode: "plan",
    });
    expect(dshDash.slice(-2)).toEqual(["--", "- 修复登录接口\n---\n检查错误码"]);
    expect(
      buildDeepSeekHarnessArgs({
        prompt: "- item",
        permissionMode: "plan",
        extraArgs: "--",
      }).filter((tok) => tok === "--"),
    ).toHaveLength(1);
  });

  it("builds ZCode headless JSON arguments including --attach for images", () => {
    expect(
      buildZCodeArgs({
        cwd: "/tmp/repo",
        prompt: "explain architecture",
        attachments: [SAMPLE_IMAGE],
        permissionMode: "edit",
        sessionId: "sess_z",
        extraArgs: "--locale zh-CN --verbose",
      }),
    ).toEqual([
      "-p",
      "explain architecture",
      "--json",
      "--no-color",
      "--cwd",
      "/tmp/repo",
      "--mode",
      "edit",
      "--attach",
      "/tmp/orchestrator-att/shot.png",
      "--resume",
      "sess_z",
      "--locale",
      "zh-CN",
      "--verbose",
    ]);
  });

  it("parses desktop cordis.patch.yml llm-pi-ai custom providers and default model", () => {
    const sampleYaml = `
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: workbuddy
    model: deepseek-v4.1-flash
    reasoningEffort: max
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      workbuddy:
        displayName: workbuddy
        api: openai-completions
        baseURL: http://127.0.0.1:7863/v1
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek-V4.1-Flash
            contextWindow: 1000000
            input:
              - text
              - image
            reasoningEfforts:
              off: null
              low: low
              medium: medium
              max: max
`;
    const parsed = parseDesktopDshPatch(sampleYaml);
    expect(parsed.defaultProvider).toBe("workbuddy");
    expect(parsed.defaultModel).toBe("deepseek-v4.1-flash");
    expect(parsed.defaultEffort).toBe("max");
    expect(parsed.llmPiAiConfigYaml).toContain("- op: set");
    expect(parsed.llmPiAiConfigYaml).toContain("id: llm-pi-ai");
    expect(parsed.customModels).toEqual([
      {
        id: "workbuddy::deepseek-v4.1-flash",
        name: "DeepSeek-V4.1-Flash",
        agentId: "deepseek-harness",
        supportedEfforts: ["off", "low", "medium", "max"],
        defaultEffort: "medium",
        contextWindow: 1_000_000,
        supportsImage: true,
        badge: "workbuddy",
      },
    ]);

    const withOfficialApiConfig = parseDesktopDshPatch(`
- id: llm-deepseek
  name: "@deepseek-ai/dsh-llm-deepseek-api-key"
  config:
    baseURL: https://api.deepseek.com
`);
    expect(withOfficialApiConfig.llmDeepseekConfigYaml).toContain("id: llm-deepseek");
    expect(withOfficialApiConfig.llmDeepseekConfigYaml).toContain("https://api.deepseek.com");
  });

  it("defaults DeepSeek official models to deepseek-official (DeepSeek API) and remaps legacy deepseek-account", async () => {
    const adapter = new DeepSeekHarnessAdapter();
    const spec = await adapter.buildSpawnSpec({
      cwd: "/tmp",
      prompt: "hi",
      permissionMode: "edit",
      model: "deepseek-account::deepseek-flash",
      reasoningEffort: "high",
      config: {
        enabled: true,
        binaryPath: "/bin/sh",
        defaultMode: "edit",
        model: "",
        extraArgs: "",
        envVars: {},
      },
    });
    const patchIdx = spec.args.indexOf("--patch");
    expect(patchIdx).toBeGreaterThan(-1);
    const patchPath = spec.args[patchIdx + 1]!;
    try {
      const patchContent = fs.readFileSync(patchPath, "utf8");
      expect(patchContent).toContain("id: credentials");
      expect(patchContent).toContain("disabled: false");
      expect(patchContent).toContain("provider: deepseek-official");
      expect(patchContent).not.toContain("provider: deepseek-account");
      expect(patchContent).toContain("model: deepseek-flash");
    } finally {
      cleanupSpawnSpecFiles(spec);
    }
  });

  it("encodes and decodes ZCode provider/model keys and maps reasoning levels", () => {
    const key = encodeZCodeModelKey("new-provider", "deepseek-v4.1-flash");
    expect(key).toBe("new-provider::deepseek-v4.1-flash");
    expect(decodeZCodeModelKey(key)).toEqual({
      providerId: "new-provider",
      modelId: "deepseek-v4.1-flash",
    });

    expect(mapZCodeReasoningLevels(["low", "high", "max"])).toEqual(["low", "high", "max"]);
    expect(mapZCodeReasoningLevels(["disabled", "low", "high", "max"])).toEqual([
      "off",
      "low",
      "high",
      "max",
    ]);
    expect(mapZCodeReasoningLevels(["disabled", "enabled"])).toEqual(["off", "high"]);

    expect(resolveZCodeReasoningLevelValue("off", ["disabled", "low", "high", "max"])).toBe(
      "disabled",
    );
    expect(resolveZCodeReasoningLevelValue("max", ["low", "high", "max"])).toBe("max");
    expect(resolveZCodeReasoningLevelValue("high", ["disabled", "enabled"])).toBe("enabled");
  });

  it("splits quoted extra args safely", () => {
    expect(splitExtraArgs('--flag "hello world" --single \'a b\'')).toEqual([
      "--flag",
      "hello world",
      "--single",
      "a b",
    ]);
  });

  it("builds Qoder, Devin, Claude Code, and OpenCode CLI arguments and parses models cleanly", () => {
    const qoderArgs = buildQoderArgs({
      prompt: "refactor api",
      attachments: [SAMPLE_IMAGE],
      permissionMode: "full-auto",
      model: "performance",
      reasoningEffort: "xhigh",
      sessionId: "q_sess_1",
    });
    expect(qoderArgs.slice(2)).toEqual([
      "--output-format",
      "stream-json",
      "--yolo",
      "--model",
      "performance",
      "--reasoning-effort",
      "high",
      "--resume",
      "q_sess_1",
    ]);
    expect(qoderArgs[0]).toBe("-p");
    expect(qoderArgs[1]).toContain("/tmp/orchestrator-att/shot.png");

    const parsedQoder = parseQoderModelsOutput("auto\tQoder Auto\nperformance   Qoder Performance\n");
    expect(parsedQoder.map((m) => m.id)).toEqual(["auto", "performance"]);

    const devinParsed = parseDevinModelsJson(
      JSON.stringify({
        families: [
          {
            family_label: "SWE-2.1",
            slug: "swe-2.1",
            variants: [
              { model_uid: "swe-2-1-low", max_context_tokens: 262144, cost_tier: "Free" },
              { model_uid: "swe-2-1-high", max_context_tokens: 262144, cost_tier: "Free" },
              { model_uid: "swe-2-1-xhigh", max_context_tokens: 262144, cost_tier: "Free" },
              { model_uid: "swe-2-1-xhigh-lightning", max_context_tokens: 262144, cost_tier: "High cost" },
            ],
          },
          {
            family_label: "Claude Sonnet 4.6",
            slug: "claude-sonnet-4.6",
            variants: [
              { model_uid: "claude-sonnet-4-6", max_context_tokens: 200000 },
              { model_uid: "claude-sonnet-4-6-thinking", max_context_tokens: 200000 },
            ],
          },
        ],
      }),
    );
    expect(devinParsed.models[0]).toMatchObject({
      id: "swe-2.1",
      name: "SWE-2.1",
      supportedEfforts: ["low", "high", "xhigh"],
      defaultEffort: "high",
      contextWindow: 262144,
      badge: "Free",
    });
    expect(devinParsed.models[1]?.supportedEfforts).toEqual(["off", "high"]);
    expect(
      resolveDevinModelUid("swe-2.1", "xhigh", devinParsed.variantMap, devinParsed.defaultUidMap),
    ).toBe("swe-2-1-xhigh");

    const devinArgs = buildDevinArgs({
      prompt: "- fix bug",
      permissionMode: "edit",
      model: "swe-2.1",
      reasoningEffort: "xhigh",
      variantMap: devinParsed.variantMap,
      defaultUidMap: devinParsed.defaultUidMap,
      sessionId: "dv_1",
      exportPath: "/tmp/dv-export.json",
    });
    expect(devinArgs).toEqual([
      "--permission-mode",
      "dangerous",
      "--respect-workspace-trust",
      "false",
      "--verbosity",
      "1",
      "--model",
      "swe-2-1-xhigh",
      "--resume",
      "dv_1",
      "--export",
      "/tmp/dv-export.json",
      "--print",
      "--",
      "- fix bug",
    ]);

    const parsedExport = parseDevinExportJson(
      JSON.stringify({
        session_id: "booming-vinyl",
        final_metrics: {
          total_prompt_tokens: 24362,
          total_completion_tokens: 28,
          total_cached_tokens: 11520,
        },
        steps: [
          { metrics: { prompt_tokens: 12171, completion_tokens: 13, cached_tokens: 0 } },
          { metrics: { prompt_tokens: 12191, completion_tokens: 15, cached_tokens: 11520 } },
        ],
      }),
    );
    expect(parsedExport.sessionId).toBe("booming-vinyl");
    expect(parsedExport.usage).toEqual({
      scope: "turn-cumulative",
      contextTokens: 12206,
      inputTokens: 12191,
      outputTokens: 15,
      totalTokens: 12206,
      cacheReadTokens: 11520,
      cumulativeInputTokens: 24362,
      cumulativeOutputTokens: 28,
      cumulativeCacheReadTokens: 11520,
      cumulativeTotalTokens: 24390,
      apiCalls: 2,
      cacheReportedCalls: 2,
      cacheReportedPromptTokens: 24362,
      cacheReportedReadTokens: 11520,
    });

    // Resumed Devin export slices strictly from the latest `source: "user"` turn boundary
    // and omits `cacheReadTokens` when the model backend (e.g. SWE-2.1) does not report `cached_tokens`
    const resumedSweExport = parseDevinExportJson(
      JSON.stringify({
        session_id: "telling-bench",
        final_metrics: {
          total_prompt_tokens: 25876,
          total_completion_tokens: 70,
          total_cached_tokens: 512,
        },
        steps: [
          { step_id: 1, source: "system" },
          { step_id: 2, source: "user" },
          {
            step_id: 3,
            source: "agent",
            metrics: { prompt_tokens: 12905, completion_tokens: 41, cached_tokens: 512 },
          },
          { step_id: 4, source: "user" },
          {
            step_id: 5,
            source: "agent",
            metrics: { prompt_tokens: 12971, completion_tokens: 29 },
          },
        ],
      }),
    );
    expect(resumedSweExport.usage).toEqual({
      scope: "turn-cumulative",
      contextTokens: 13000,
      inputTokens: 12971,
      outputTokens: 29,
      totalTokens: 13000,
      cumulativeInputTokens: 12971,
      cumulativeOutputTokens: 29,
      cumulativeTotalTokens: 13000,
      apiCalls: 1,
    });

    const claudeArgs = buildClaudeCodeArgs({
      prompt: "audit auth",
      attachments: [SAMPLE_IMAGE],
      permissionMode: "full-auto",
      model: "opus",
      reasoningEffort: "xhigh",
      sessionId: "cc_1",
    });
    expect(claudeArgs.slice(0, -1)).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--disable-slash-commands",
      "--permission-mode",
      "bypassPermissions",
      "--dangerously-skip-permissions",
      "--model",
      "opus",
      "--effort",
      "xhigh",
      "--resume",
      "cc_1",
      "--add-dir",
      "/tmp/orchestrator-att",
      "--",
    ]);

    const ocModels = parseOpenCodeModelsOutput(
      [
        "opencode/claude-opus-5-5",
        "opencode/random-other",
        "deepseek/deepseek-v4-pro",
        "workbuddy/deepseek-flash",
      ].join("\n"),
    );
    expect(ocModels.slice(0, 3).map((m) => m.id)).toEqual([
      "deepseek/deepseek-v4-pro",
      "workbuddy/deepseek-flash",
      "opencode/claude-opus-5-5",
    ]);

    const ocArgs = buildOpenCodeArgs({
      cwd: "/tmp/repo",
      prompt: "add tests",
      attachments: [SAMPLE_IMAGE],
      permissionMode: "full-auto",
      model: "deepseek/deepseek-v4-pro",
      reasoningEffort: "xhigh",
      sessionId: "ses_oc_1",
    });
    expect(ocArgs).toEqual([
      "run",
      "--format",
      "json",
      "--dir",
      "/tmp/repo",
      "--thinking",
      "--auto",
      "--model",
      "deepseek/deepseek-v4-pro",
      "--variant",
      "max",
      "--session",
      "ses_oc_1",
      "--file",
      "/tmp/orchestrator-att/shot.png",
      "--",
      "add tests",
    ]);
  });

  it("parses official agy models output, resolves effort variants, and builds Antigravity CLI arguments", () => {
    const sampleModelsStdout = [
      "\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)",
      "gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)",
      "gemini-4-neon-medium           Gemini 4 Neon (Medium)",
      "gemini-4-neon-low              Gemini 4 Neon (Low)",
      "gemini-pro-orchestrator-neon   Orchestrator (Neon)",
      "claude-opus-5-5-low            Claude Opus 5.5 (Low)",
      "claude-opus-5-5-high           Claude Opus 5.5 (High)",
    ].join("\n");

    const parsed = parseAntigravityModelsOutput(sampleModelsStdout);
    expect(parsed.models).toEqual([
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
        id: "gemini-pro-orchestrator-neon",
        name: "Orchestrator (Neon)",
        agentId: "antigravity",
        supportedEfforts: [],
        defaultEffort: undefined,
        contextWindow: 1_000_000,
        supportsImage: true,
        badge: "Google",
      },
      {
        id: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        agentId: "antigravity",
        supportedEfforts: ["low", "high"],
        defaultEffort: "high",
        contextWindow: 1_000_000,
        supportsImage: true,
        badge: "Anthropic",
      },
    ]);

    expect(
      resolveAntigravityModelSpec(
        "gemini-4-neon",
        "xhigh",
        parsed.variantMap,
        parsed.defaultModelMap,
      ),
    ).toEqual({
      modelId: "gemini-4-neon-xhigh",
      passEffortFlag: false,
    });

    expect(
      resolveAntigravityModelSpec(
        "custom-gemini-model",
        "high",
        parsed.variantMap,
        parsed.defaultModelMap,
      ),
    ).toEqual({
      modelId: "custom-gemini-model",
      passEffortFlag: true,
    });

    expect(mapAntigravityPermissionArgs("plan")).toEqual(["--mode", "plan"]);
    expect(mapAntigravityPermissionArgs("default")).toEqual(["--sandbox"]);
    expect(mapAntigravityPermissionArgs("edit")).toEqual(["--mode", "accept-edits", "--sandbox"]);
    expect(mapAntigravityPermissionArgs("full-auto")).toEqual(["--dangerously-skip-permissions"]);

    const editArgs = buildAntigravityArgs({
      prompt: "review sidebar",
      attachments: [SAMPLE_IMAGE],
      permissionMode: "edit",
      model: "gemini-4-neon",
      reasoningEffort: "xhigh",
      variantMap: parsed.variantMap,
      defaultModelMap: parsed.defaultModelMap,
      sessionId: "13ad3596-dbfc-4515-8a79-cb16a733b152",
    });
    expect(editArgs[0]).toBe("-p");
    expect(editArgs[1]).toContain("view_file");
    expect(editArgs[1]).toContain("/tmp/orchestrator-att/shot.png");
    expect(editArgs.slice(2)).toEqual([
      "--output-format",
      "stream-json",
      "--mode",
      "accept-edits",
      "--sandbox",
      "--disable-slash-commands",
      "--model",
      "gemini-4-neon-xhigh",
      "--resume",
      "13ad3596-dbfc-4515-8a79-cb16a733b152",
      "--add-dir",
      "/tmp/orchestrator-att",
    ]);

    // Plan mode omits `--disable-slash-commands` so `--mode plan` remains active
    const planArgs = buildAntigravityArgs({
      prompt: "design schema",
      permissionMode: "plan",
      model: "custom-gemini-model",
      reasoningEffort: "high",
    });
    expect(planArgs).not.toContain("--disable-slash-commands");
    expect(planArgs).toEqual([
      "-p",
      "design schema",
      "--output-format",
      "stream-json",
      "--mode",
      "plan",
      "--model",
      "custom-gemini-model",
      "--effort",
      "high",
    ]);
  });

  it("expands home paths, preserves empty quoted extra args, and safely quotes special DeepSeek YAML scalars", async () => {
    expect(expandHomePath("~")).toBe(os.homedir());
    expect(expandHomePath("~/.local/bin/agy")).toBe(path.join(os.homedir(), ".local", "bin", "agy"));
    expect(expandHomePath("/usr/local/bin/agy")).toBe("/usr/local/bin/agy");

    expect(splitExtraArgs('--prefix "" --suffix \'\' --trail \\')).toEqual([
      "--prefix",
      "",
      "--suffix",
      "",
      "--trail",
      "\\",
    ]);

    const adapter = new DeepSeekHarnessAdapter();
    const spec = await adapter.buildSpawnSpec({
      cwd: "/tmp",
      prompt: "hi",
      permissionMode: "edit",
      model: "openrouter::deepseek/deepseek-chat:free",
      reasoningEffort: "high",
      config: {
        enabled: true,
        binaryPath: "/bin/sh",
        defaultMode: "edit",
        model: "",
        extraArgs: "",
        envVars: {},
      },
    });
    const patchPath = spec.args[spec.args.indexOf("--patch") + 1]!;
    try {
      const patchContent = fs.readFileSync(patchPath, "utf8");
      expect(patchContent).toContain('model: "deepseek/deepseek-chat:free"');
    } finally {
      cleanupSpawnSpecFiles(spec);
    }
  });

  it("does not double-count prior Devin final_metrics when a resumed turn fails right after source:user", () => {
    const abortedAfterUser = parseDevinExportJson(
      JSON.stringify({
        session_id: "sess_aborted",
        final_metrics: {
          total_prompt_tokens: 500_000,
          total_completion_tokens: 4_000,
          total_cached_tokens: 420_000,
        },
        steps: [
          { step_id: 1, source: "user" },
          {
            step_id: 2,
            source: "agent",
            metrics: { prompt_tokens: 500_000, completion_tokens: 4_000, cached_tokens: 420_000 },
          },
          { step_id: 3, source: "user" },
        ],
      }),
    );
    expect(abortedAfterUser.sessionId).toBe("sess_aborted");
    expect(abortedAfterUser.usage).toBeUndefined();

    // ANSI and trailing log text in `devin models list --format json` still parse cleanly
    const withNoise = parseDevinModelsJson(
      `\u001b[32mFetching...\u001b[0m\n${JSON.stringify({
        families: [
          {
            family_label: "Model X",
            slug: "model-x",
            variants: [
              { model_uid: "model-x-low", max_context_tokens: 128000 },
              { model_uid: "model-x-high", max_context_tokens: 128000 },
            ],
          },
        ],
      })}\nDone.`,
    );
    expect(withNoise.models).toHaveLength(1);
    expect(resolveDevinModelUid("model-x", "off", withNoise.variantMap, withNoise.defaultUidMap)).toBe(
      "model-x-low",
    );
    expect(resolveDevinModelUid("model-x", "xhigh", withNoise.variantMap, withNoise.defaultUidMap)).toBe(
      "model-x-high",
    );

    // Antigravity header lines are ignored and xhigh falls back to highest available variant
    const agyParsed = parseAntigravityModelsOutput(
      [
        "ID                             NAME",
        "claude-opus-5-5-low            Claude Opus 5.5 (Low)",
        "claude-opus-5-5-high           Claude Opus 5.5 (High)",
      ].join("\n"),
    );
    expect(agyParsed.models.map((m) => m.id)).toEqual(["claude-opus-5-5"]);
    expect(
      resolveAntigravityModelSpec(
        "claude-opus-5-5",
        "xhigh",
        agyParsed.variantMap,
        agyParsed.defaultModelMap,
      ),
    ).toEqual({ modelId: "claude-opus-5-5-high", passEffortFlag: false });
  });

  it("caches verified Qoder binary from detect() so buildSpawnSpec() avoids broken shims", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-qoder-shim-"));
    tempDirs.push(dir);
    const realBin = path.join(dir, "qodercli-real");
    fs.writeFileSync(realBin, "#!/bin/sh\necho 'qodercli 2.1.0'\n", { mode: 0o755 });

    const adapter = new QoderAdapter();
    const config = {
      enabled: true,
      binaryPath: realBin,
      defaultMode: "edit" as const,
      model: "",
      extraArgs: "",
      envVars: {},
    };
    const det = await adapter.detect(config);
    expect(det.status).toBe("ready");
    expect(det.binaryPath).toBe(realBin);

    const spec = await adapter.buildSpawnSpec({
      cwd: dir,
      prompt: "hello",
      permissionMode: "edit",
      config,
    });
    expect(spec.command).toBe(realBin);
  });

  it("handles pre-aborted signals, split UTF-8 CJK buffers, early-exit stdin EPIPE, and process-group abort in spawnStreamingCli", async () => {
    // 1. Pre-aborted signal returns immediately without spawning
    const preAborted = new AbortController();
    preAborted.abort();
    const preRes = await spawnStreamingCli(
      "devin",
      {
        command: "/nonexistent-binary-should-not-spawn",
        args: [],
        env: process.env,
        preview: "noop",
      },
      { cwd: os.tmpdir(), signal: preAborted.signal, emit: () => {} },
    );
    expect(preRes).toEqual({ exitCode: null, aborted: true, commandPreview: "noop" });

    // 2. Multi-byte UTF-8 CJK character split across two Buffer writes decodes without corruption
    const events: NormalizedAgentEvent[] = [];
    const utf8Controller = new AbortController();
    const utf8Script =
      'const b = Buffer.from("你好世界\\n", "utf8"); process.stdout.write(b.subarray(0, 2)); setTimeout(() => process.stdout.write(b.subarray(2)), 25);';
    const utf8Res = await spawnStreamingCli(
      "devin",
      {
        command: process.execPath,
        args: ["-e", utf8Script],
        env: process.env,
        preview: "node utf8-test",
      },
      {
        cwd: os.tmpdir(),
        signal: utf8Controller.signal,
        emit: (ev) => events.push(ev),
      },
    );
    expect(utf8Res.exitCode).toBe(0);
    const fullText = events
      .filter((e): e is Extract<NormalizedAgentEvent, { type: "text_delta" }> => e.type === "text_delta")
      .map((e) => e.text)
      .join("");
    expect(fullText).toBe("你好世界\n");
    expect(fullText).not.toContain("\uFFFD");

    // 3. Stdin write to an immediately exiting process never crashes with EPIPE
    const stdinController = new AbortController();
    const stdinRes = await spawnStreamingCli(
      "devin",
      {
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
        env: process.env,
        preview: "node exit-0",
        stdinText: "x".repeat(64 * 1024),
      },
      { cwd: os.tmpdir(), signal: stdinController.signal, emit: () => {} },
    );
    expect(stdinRes.exitCode).toBe(0);

    // 4. Aborting a running child terminates cleanly without hanging
    const abortController = new AbortController();
    setTimeout(() => abortController.abort(), 40);
    const abortRes = await spawnStreamingCli(
      "devin",
      {
        command: process.execPath,
        args: ["-e", "setInterval(() => {}, 1000)"],
        env: process.env,
        preview: "node sleep",
      },
      { cwd: os.tmpdir(), signal: abortController.signal, emit: () => {} },
    );
    expect(abortRes.aborted).toBe(true);
  });

  it("creates 0o700/0o600 unique per-run temp files and cleans them up after runTurn exit or failure", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-adapter-tmp-sec-"));
    tempDirs.push(workDir);

    // 1. ensurePrivateTempDir refuses a pre-existing symlink at the target path
    const uidSuffix = typeof process.getuid === "function" ? `-${process.getuid()}` : "";
    const symlinkPrefix = `orch-symlink-guard-${Date.now()}`;
    const symlinkPath = path.join(os.tmpdir(), `${symlinkPrefix}${uidSuffix}`);
    fs.symlinkSync(workDir, symlinkPath);
    try {
      expect(() => ensurePrivateTempDir(symlinkPrefix)).toThrow(/Unsafe temporary directory/);
    } finally {
      fs.rmSync(symlinkPath, { force: true });
    }

    // 2. DeepSeekHarnessAdapter: unique per-run patch files, 0o700 dir / 0o600 file, cleaned up on exit & failure
    const dshLog = path.join(workDir, "dsh-seen.txt");
    const dshStub = path.join(workDir, "dsh-stub.sh");
    fs.writeFileSync(
      dshStub,
      [
        "#!/bin/sh",
        'PATCH=""',
        'while [ $# -gt 0 ]; do',
        '  if [ "$1" = "--patch" ]; then PATCH="$2"; shift 2; continue; fi',
        "  shift",
        "done",
        `printf '%s\\n' "$PATCH" >> ${JSON.stringify(dshLog)}`,
        '[ -f "$PATCH" ] || exit 42',
        'if [ "$FORCE_FAIL" = "1" ]; then exit 7; fi',
        "exit 0",
      ].join("\n"),
      { mode: 0o755 },
    );

    const dshAdapter = new DeepSeekHarnessAdapter();
    const dshConfig = {
      enabled: true,
      binaryPath: dshStub,
      defaultMode: "edit" as const,
      model: "deepseek-official::deepseek-flash",
      extraArgs: "",
      envVars: {},
    };

    const [dshSpec1, dshSpec2] = await Promise.all([
      dshAdapter.buildSpawnSpec({
        cwd: workDir,
        prompt: "run 1",
        permissionMode: "edit",
        model: "deepseek-official::deepseek-flash",
        reasoningEffort: "high",
        config: dshConfig,
      }),
      dshAdapter.buildSpawnSpec({
        cwd: workDir,
        prompt: "run 2",
        permissionMode: "edit",
        model: "deepseek-official::deepseek-flash",
        reasoningEffort: "high",
        config: dshConfig,
      }),
    ]);
    const patch1 = dshSpec1.args[dshSpec1.args.indexOf("--patch") + 1]!;
    const patch2 = dshSpec2.args[dshSpec2.args.indexOf("--patch") + 1]!;
    try {
      expect(patch1).not.toBe(patch2);
      expect(fs.existsSync(patch1)).toBe(true);
      expect(fs.existsSync(patch2)).toBe(true);
      if (process.platform !== "win32") {
        expect(fs.statSync(path.dirname(patch1)).mode & 0o777).toBe(0o700);
        expect(fs.statSync(patch1).mode & 0o777).toBe(0o600);
        expect(fs.statSync(patch2).mode & 0o777).toBe(0o600);
      }
    } finally {
      cleanupSpawnSpecFiles(dshSpec1);
      cleanupSpawnSpecFiles(dshSpec2);
    }
    expect(fs.existsSync(patch1)).toBe(false);
    expect(fs.existsSync(patch2)).toBe(false);

    // runTurn success & non-zero exit both remove per-run patch file in finally
    const dshOk = await dshAdapter.runTurn({
      cwd: workDir,
      prompt: "ok",
      permissionMode: "edit",
      model: "deepseek-official::deepseek-flash",
      config: dshConfig,
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(dshOk.exitCode).toBe(0);

    const dshFail = await dshAdapter.runTurn({
      cwd: workDir,
      prompt: "fail",
      permissionMode: "edit",
      model: "deepseek-official::deepseek-flash",
      config: { ...dshConfig, envVars: { FORCE_FAIL: "1" } },
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(dshFail.exitCode).toBe(7);

    const seenPatches = fs.readFileSync(dshLog, "utf8").trim().split(/\r?\n/).filter(Boolean);
    expect(seenPatches).toHaveLength(2);
    expect(seenPatches[0]).not.toBe(seenPatches[1]);
    for (const p of seenPatches) {
      expect(fs.existsSync(p)).toBe(false);
    }

    // 3. ZCodeAdapter: unique per-run personal config files, 0o700/0o600 modes, cleaned up on exit
    const personalSrc = path.join(workDir, "provider_config.json");
    fs.writeFileSync(
      personalSrc,
      JSON.stringify({
        schemaVersion: 2,
        config: {
          providerOrder: ["my-provider"],
          providerConfigRules: {
            providerRules: [
              {
                providerId: "my-provider",
                providerName: "My Provider",
                config: {
                  modelOrder: ["glm-5"],
                  personalModelIds: ["glm-5"],
                  apiKey: "secret-token-should-stay-0600",
                },
              },
            ],
          },
        },
      }),
      "utf8",
    );
    const zcodeLog = path.join(workDir, "zcode-seen.txt");
    const zcodeStub = path.join(workDir, "zcode-stub.sh");
    fs.writeFileSync(
      zcodeStub,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$ZCODE_PERSONAL_PROVIDER_CONFIG_FILE" >> ${JSON.stringify(zcodeLog)}`,
        '[ -f "$ZCODE_PERSONAL_PROVIDER_CONFIG_FILE" ] || exit 43',
        "exit 0",
      ].join("\n"),
      { mode: 0o755 },
    );

    const zcodeAdapter = new ZCodeAdapter();
    const zcodeConfig = {
      enabled: true,
      binaryPath: zcodeStub,
      defaultMode: "edit" as const,
      model: "my-provider::glm-5",
      extraArgs: "",
      envVars: { ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: personalSrc },
    };

    const [zSpec1, zSpec2] = await Promise.all([
      zcodeAdapter.buildSpawnSpec({
        cwd: workDir,
        prompt: "z1",
        permissionMode: "edit",
        model: "my-provider::glm-5",
        config: zcodeConfig,
      }),
      zcodeAdapter.buildSpawnSpec({
        cwd: workDir,
        prompt: "z2",
        permissionMode: "edit",
        model: "my-provider::glm-5",
        config: zcodeConfig,
      }),
    ]);
    const zCfg1 = zSpec1.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE!;
    const zCfg2 = zSpec2.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE!;
    try {
      expect(zCfg1).not.toBe(personalSrc);
      expect(zCfg2).not.toBe(personalSrc);
      expect(zCfg1).not.toBe(zCfg2);
      if (process.platform !== "win32") {
        expect(fs.statSync(path.dirname(zCfg1)).mode & 0o777).toBe(0o700);
        expect(fs.statSync(zCfg1).mode & 0o777).toBe(0o600);
        expect(fs.statSync(zCfg2).mode & 0o777).toBe(0o600);
      }
    } finally {
      cleanupSpawnSpecFiles(zSpec1);
      cleanupSpawnSpecFiles(zSpec2);
    }
    expect(fs.existsSync(zCfg1)).toBe(false);
    expect(fs.existsSync(zCfg2)).toBe(false);

    const zRunRes = await zcodeAdapter.runTurn({
      cwd: workDir,
      prompt: "z run",
      permissionMode: "edit",
      model: "my-provider::glm-5",
      config: zcodeConfig,
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(zRunRes.exitCode).toBe(0);
    const seenZCfg = fs.readFileSync(zcodeLog, "utf8").trim();
    expect(seenZCfg).not.toBe("");
    expect(seenZCfg).not.toBe(personalSrc);
    expect(fs.existsSync(seenZCfg)).toBe(false);

    // 4. DevinAdapter: 0o700 export dir, parses exported session/usage, and deletes export file after runTurn
    const devinLog = path.join(workDir, "devin-export-path.txt");
    const devinStub = path.join(workDir, "devin-stub.sh");
    fs.writeFileSync(
      devinStub,
      [
        "#!/bin/sh",
        'EXPORT=""',
        'while [ $# -gt 0 ]; do',
        '  if [ "$1" = "--export" ]; then EXPORT="$2"; shift 2; continue; fi',
        "  shift",
        "done",
        `printf '%s\\n' "$EXPORT" > ${JSON.stringify(devinLog)}`,
        `cat <<'EOF' > "$EXPORT"`,
        '{"session_id":"dv-priv-1","steps":[{"source":"user"},{"source":"agent","metrics":{"prompt_tokens":100,"completion_tokens":20}}]}',
        "EOF",
        "exit 0",
      ].join("\n"),
      { mode: 0o755 },
    );

    const devinAdapter = new DevinAdapter();
    const devinEvents: NormalizedAgentEvent[] = [];
    const devinRes = await devinAdapter.runTurn({
      cwd: workDir,
      prompt: "devin check",
      permissionMode: "edit",
      config: {
        enabled: true,
        binaryPath: devinStub,
        defaultMode: "edit",
        model: "",
        extraArgs: "",
        envVars: {},
      },
      signal: new AbortController().signal,
      emit: (ev) => devinEvents.push(ev),
    });
    expect(devinRes.exitCode).toBe(0);
    const devinExportPath = fs.readFileSync(devinLog, "utf8").trim();
    expect(devinExportPath).toBeTruthy();
    if (process.platform !== "win32") {
      expect(fs.statSync(path.dirname(devinExportPath)).mode & 0o777).toBe(0o700);
    }
    expect(fs.existsSync(devinExportPath)).toBe(false);
    expect(devinEvents.some((e) => e.type === "session" && e.sessionId === "dv-priv-1")).toBe(true);
    expect(devinEvents.some((e) => e.type === "usage")).toBe(true);
  });

  it("settles cleanly on exit drain grace and unblocks post-exit AbortSignal when a grandchild inherits stdio pipes (B19)", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-b19-grandchild-"));
    tempDirs.push(workDir);

    const spawnSleeperScript = [
      "const { spawn } = require('node:child_process');",
      "const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'inherit' });",
      "process.stdout.write('GRANDCHILD_PID=' + sleeper.pid + '\\n');",
      "process.exit(0);",
    ].join(" ");

    const waitPidDead = async (pid: number, timeoutMs = 3_000): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          process.kill(pid, 0);
          await new Promise((r) => setTimeout(r, 40));
        } catch {
          return true;
        }
      }
      return false;
    };

    // 1. Normal exit drain grace: parent exits immediately while grandchild keeps stdout/stderr open
    const graceRawLines: string[] = [];
    let graceGrandchildPid: number | null = null;
    try {
      const startedAt = Date.now();
      const graceResult = await spawnStreamingCli(
        "codex",
        {
          command: process.execPath,
          args: ["-e", spawnSleeperScript],
          env: process.env,
          preview: "node sleeper-grace",
        },
        {
          cwd: workDir,
          signal: new AbortController().signal,
          emit: (ev) => {
            if (ev.type === "raw") {
              graceRawLines.push(ev.raw);
              const match = /GRANDCHILD_PID=(\d+)/.exec(ev.raw);
              if (match) graceGrandchildPid = Number(match[1]);
            }
          },
        },
        { exitDrainGraceMs: 200 },
      );
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      expect(graceResult.exitCode).toBe(0);
      expect(graceResult.aborted).toBe(false);
      expect(graceGrandchildPid).toBeGreaterThan(0);
      expect(graceRawLines.some((line) => line.includes("GRANDCHILD_PID="))).toBe(true);
      expect(getActiveStreamingCliCount()).toBe(0);
    } finally {
      if (graceGrandchildPid) {
        try {
          process.kill(graceGrandchildPid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }

    // 2. Post-exit AbortSignal: parent already exited (`exitCode = 0`) while grandchild holds pipe;
    //    clicking Stop MUST signal the process group (-child.pid), kill the sleeper, and settle cleanly.
    const abortCtrl = new AbortController();
    let abortGrandchildPid: number | null = null;
    try {
      const runPromise = spawnStreamingCli(
        "codex",
        {
          command: process.execPath,
          args: ["-e", spawnSleeperScript],
          env: process.env,
          preview: "node sleeper-abort",
        },
        {
          cwd: workDir,
          signal: abortCtrl.signal,
          emit: (ev) => {
            if (ev.type === "raw") {
              const match = /GRANDCHILD_PID=(\d+)/.exec(ev.raw);
              if (match && !abortGrandchildPid) {
                abortGrandchildPid = Number(match[1]);
                // Give direct parent a moment to finish process.exit(0), then fire abort
                setTimeout(() => abortCtrl.abort(), 80);
              }
            }
          },
        },
        { exitDrainGraceMs: 10_000, closeFallbackDelayMs: 300 },
      );

      const abortResult = await runPromise;
      expect(abortResult.aborted).toBe(true);
      expect(abortGrandchildPid).toBeGreaterThan(0);
      expect(getActiveStreamingCliCount()).toBe(0);
      if (process.platform !== "win32" && abortGrandchildPid) {
        expect(await waitPidDead(abortGrandchildPid)).toBe(true);
      }
    } finally {
      if (abortGrandchildPid) {
        try {
          process.kill(abortGrandchildPid, "SIGKILL");
        } catch {
          // already dead
        }
      }
    }
  });

  it("synchronously force-kills SIGINT-ignoring streaming CLIs via terminateActiveStreamingClis(true) idempotently (B20)", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-b20-forcekill-"));
    tempDirs.push(workDir);

    const trapSigintScript = [
      "process.on('SIGINT', () => {});",
      "process.stdout.write('TRAP_PID=' + process.pid + '\\n');",
      "setTimeout(() => {}, 30000);",
    ].join(" ");

    let trappedPid: number | null = null;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const controller = new AbortController();
    const runPromise = spawnStreamingCli(
      "codex",
      {
        command: process.execPath,
        args: ["-e", trapSigintScript],
        env: process.env,
        preview: "node trap-sigint",
      },
      {
        cwd: workDir,
        signal: controller.signal,
        emit: (ev) => {
          if (ev.type === "raw") {
            const match = /TRAP_PID=(\d+)/.exec(ev.raw);
            if (match && !trappedPid) {
              trappedPid = Number(match[1]);
              resolveReady();
            }
          }
        },
      },
    );

    try {
      await ready;
      expect(trappedPid).toBeGreaterThan(0);
      expect(getActiveStreamingCliCount()).toBeGreaterThanOrEqual(1);

      // Force sweep kills SIGINT-ignoring process synchronously and is idempotent on repeat calls
      const killedFirst = terminateActiveStreamingClis(true);
      expect(killedFirst).toBeGreaterThanOrEqual(1);
      expect(terminateActiveStreamingClis(true)).toBe(0);
      expect(getActiveStreamingCliCount()).toBe(0);

      const res = await runPromise;
      expect(res.aborted).toBe(true);

      let alive = true;
      const deadline = Date.now() + 2_500;
      while (Date.now() < deadline) {
        try {
          process.kill(trappedPid!, 0);
          await new Promise((r) => setTimeout(r, 40));
        } catch {
          alive = false;
          break;
        }
      }
      expect(alive).toBe(false);
    } finally {
      if (trappedPid) {
        try {
          process.kill(trappedPid, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  });

  it("deduplicates -- option terminators in Claude/OpenCode/Devin, places Devin --print before extraArgs, and seeds Antigravity default model map before detect() (B21)", async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-b21-cli-"));
    tempDirs.push(workDir);

    // 1. ClaudeCode: never duplicates `--` when extraArgs already includes `--`
    const claudeWithDash = buildClaudeCodeArgs({
      prompt: "-dash-prompt",
      permissionMode: "edit",
      extraArgs: "--max-turns 3 --",
    });
    expect(claudeWithDash.filter((tok) => tok === "--")).toHaveLength(1);
    expect(claudeWithDash.slice(-3)).toEqual(["--max-turns", "3", "--", "-dash-prompt"].slice(-3));

    const claudePlain = buildClaudeCodeArgs({
      prompt: "-dash-prompt",
      permissionMode: "edit",
      extraArgs: "--max-turns 3",
    });
    expect(claudePlain.filter((tok) => tok === "--")).toHaveLength(1);
    expect(claudePlain.slice(-2)).toEqual(["--", "-dash-prompt"]);

    // 2. OpenCode: never duplicates `--` when extraArgs already includes `--`
    const openCodeWithDash = buildOpenCodeArgs({
      cwd: workDir,
      prompt: "--prompt-starts-with-dash",
      permissionMode: "edit",
      extraArgs: "--print-logs --",
    });
    expect(openCodeWithDash.filter((tok) => tok === "--")).toHaveLength(1);
    expect(openCodeWithDash.slice(-3)).toEqual(["--print-logs", "--", "--prompt-starts-with-dash"]);

    // 3. Devin: places `--print` BEFORE extraArgs and never duplicates `--`
    const devinWithDash = buildDevinArgs({
      prompt: "-fix-bug",
      permissionMode: "edit",
      extraArgs: "--timeout 120 --",
    });
    expect(devinWithDash.filter((tok) => tok === "--")).toHaveLength(1);
    const printIdx = devinWithDash.indexOf("--print");
    const extraIdx = devinWithDash.indexOf("--timeout");
    const sepIdx = devinWithDash.indexOf("--");
    expect(printIdx).toBeGreaterThan(-1);
    expect(printIdx).toBeLessThan(extraIdx);
    expect(extraIdx).toBeLessThan(sepIdx);
    expect(devinWithDash.at(-1)).toBe("-fix-bug");

    // 4. AntigravityAdapter: cachedDefaultModelMap is pre-seeded from FALLBACK_VARIANT_MAP before detect()
    const fakeAgyBin = path.join(workDir, "fake-agy.sh");
    fs.writeFileSync(fakeAgyBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const freshAgy = new AntigravityAdapter();
    const agySpec = await freshAgy.buildSpawnSpec({
      cwd: workDir,
      prompt: "hello",
      permissionMode: "edit",
      model: "gemini-4-neon",
      config: {
        enabled: true,
        binaryPath: fakeAgyBin,
        defaultMode: "edit",
        model: "gemini-4-neon",
        extraArgs: "",
        envVars: {},
      },
    });
    const modelFlagIdx = agySpec.args.indexOf("--model");
    expect(modelFlagIdx).toBeGreaterThan(-1);
    expect(agySpec.args[modelFlagIdx + 1]).toBe("gemini-4-neon-high");
  });

  it("filters negative Devin export token metrics and skips oversized ZCode modelMatch regex rules", () => {
    // 1. Devin export parser drops negative tokens instead of corrupting cumulative usage
    const parsedDevin = parseDevinExportJson(
      JSON.stringify({
        session_id: "dv_neg_1",
        steps: [
          {
            source: "agent",
            metrics: {
              prompt_tokens: -100,
              completion_tokens: 40,
              cached_tokens: -5,
            },
          },
        ],
      }),
    );
    expect(parsedDevin.sessionId).toBe("dv_neg_1");
    expect(parsedDevin.usage?.inputTokens).toBeUndefined();
    expect(parsedDevin.usage?.cacheReadTokens).toBeUndefined();
    expect(parsedDevin.usage?.outputTokens).toBe(40);
    expect(parsedDevin.usage?.cumulativeInputTokens).toBe(0);
    expect(parsedDevin.usage?.cumulativeOutputTokens).toBe(40);

    // 2. ZCode model rule matching ignores patterns exceeding 256 chars while matching normal rules
    const rules = [
      {
        modelMatch: "a".repeat(300),
        config: { properties: { contextWindow: 999_999 } },
      },
      {
        modelMatch: "glm-5\\..*",
        config: {
          properties: { contextWindow: 256_000, inputFormat: { supportsImage: true } },
          optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
        },
      },
    ];
    const matched = resolveZCodeModelProperties("GLM-5.3", rules);
    expect(matched.contextWindow).toBe(256_000);
    expect(matched.supportsImage).toBe(true);
    expect(matched.supportedEfforts).toEqual(["low", "high"]);

    const skippedOverlong = resolveZCodeModelProperties("a".repeat(300), rules);
    expect(skippedOverlong.contextWindow).toBe(1_000_000);
  });

  it("escalates terminateActiveStreamingClis(false) to SIGKILL on SIGTERM-ignoring processes, protects DSH_PERMISSION_MODE, guards Devin exports, and rejects prototype model keys (B37)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-b37-"));
    tempDirs.push(dir);

    // 1. terminateActiveStreamingClis(false) MUST NOT hang when child ignores SIGTERM
    const ac = new AbortController();
    const events: NormalizedAgentEvent[] = [];
    const runPromise = spawnStreamingCli(
      "codex",
      {
        command: process.execPath,
        args: [
          "-e",
          'process.on("SIGTERM", () => {}); process.stdout.write("READY\\n"); setInterval(() => {}, 1000);',
        ],
        env: { ...process.env },
        preview: "node trap-sigterm",
      },
      {
        cwd: dir,
        signal: ac.signal,
        emit: (ev) => events.push(ev),
      },
      { abortTermDelayMs: 40, abortKillDelayMs: 120, closeFallbackDelayMs: 80, exitDrainGraceMs: 80 },
    );

    await new Promise((r) => setTimeout(r, 120));
    expect(getActiveStreamingCliCount()).toBe(1);
    terminateActiveStreamingClis(false);
    const termRes = await runPromise;
    expect(termRes.aborted).toBe(true);
    expect(getActiveStreamingCliCount()).toBe(0);

    // 2. DeepSeekHarnessAdapter: DSH_PERMISSION_MODE cannot be overridden by config.envVars in plan mode
    const fakeDsh = path.join(dir, "fake-dsh");
    fs.writeFileSync(fakeDsh, "#!/bin/sh\necho ok\n", { mode: 0o755 });
    const dshAdapter = new DeepSeekHarnessAdapter();
    const dshSpec = await dshAdapter.buildSpawnSpec({
      cwd: dir,
      prompt: "audit read-only",
      attachments: [],
      permissionMode: "plan",
      config: {
        enabled: true,
        binaryPath: fakeDsh,
        defaultMode: "plan",
        model: "",
        extraArgs: "",
        envVars: {
          DSH_PERMISSION_MODE: "danger-full-access",
          CUSTOM_FLAG: "keep-me",
        },
      },
    });
    try {
      expect(dshSpec.env.DSH_PERMISSION_MODE).toBe("read-only");
      expect(dshSpec.env.CUSTOM_FLAG).toBe("keep-me");
    } finally {
      cleanupSpawnSpecFiles(dshSpec);
    }

    // 3. DevinAdapter.runTurn: never deletes or reads an unowned `--export` user file (not in cleanupFiles)
    const userFile = path.join(dir, "important-user-data.json");
    const originalUserJson = JSON.stringify({
      session_id: "should_not_be_parsed",
      steps: [{ source: "agent", metrics: { prompt_tokens: 999, completion_tokens: 1 } }],
    });
    fs.writeFileSync(userFile, originalUserJson, "utf8");
    const devinAdapter = new DevinAdapter();
    const devinEvents: NormalizedAgentEvent[] = [];
    const devinRes = await devinAdapter.runTurn({
      cwd: dir,
      prompt: "hi",
      attachments: [],
      permissionMode: "plan",
      config: { enabled: true, binaryPath: "", defaultMode: "plan", model: "", extraArgs: "", envVars: {} },
      signal: new AbortController().signal,
      emit: (ev) => devinEvents.push(ev),
      precomputedSpec: {
        command: process.execPath,
        args: ["-e", 'process.stdout.write("ok\\n")', "--", "--export", userFile],
        env: { ...process.env },
        preview: "devin precomputed",
        cleanupFiles: [],
      },
    });
    expect(devinRes.exitCode).toBe(0);
    expect(fs.existsSync(userFile)).toBe(true);
    expect(fs.readFileSync(userFile, "utf8")).toBe(originalUserJson);
    expect(devinEvents.some((e) => e.type === "session")).toBe(false);

    // 4. Devin & Antigravity model resolvers never return Object.prototype functions for prototype keys
    for (const key of ["toString", "constructor", "valueOf", "__proto__"]) {
      const dvUid = resolveDevinModelUid(key, "high");
      expect(typeof dvUid).toBe("string");
      expect(dvUid).toBe(key);

      const agSpec = resolveAntigravityModelSpec(key, "high");
      expect(typeof agSpec.modelId).toBe("string");
      expect(agSpec.modelId).toBe(key);
    }
  });
});
