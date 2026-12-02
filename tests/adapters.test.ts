import fs from "node:fs";
import { describe, expect, it } from "vitest";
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
  parseDevinExportJson,
  parseDevinModelsJson,
  resolveDevinModelUid,
} from "../electron/agents/devinAdapter";
import {
  buildOpenCodeArgs,
  parseOpenCodeModelsOutput,
} from "../electron/agents/openCodeAdapter";
import { buildQoderArgs, parseQoderModelsOutput } from "../electron/agents/qoderAdapter";
import {
  buildZCodeArgs,
  decodeZCodeModelKey,
  encodeZCodeModelKey,
  mapZCodeReasoningLevels,
  resolveZCodeReasoningLevelValue,
} from "../electron/agents/zcodeAdapter";
import { splitExtraArgs } from "../electron/agents/types";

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
      "thr_abc",
      "continue",
    ]);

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
    ]);
    expect(args[args.length - 1]).toContain("read_image");
    expect(args[args.length - 1]).toContain("/tmp/orchestrator-att/shot.png");
    expect(args[args.length - 1]).toContain("describe screenshot");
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
    const patchContent = fs.readFileSync(patchPath, "utf8");
    expect(patchContent).toContain("id: credentials");
    expect(patchContent).toContain("disabled: false");
    expect(patchContent).toContain("provider: deepseek-official");
    expect(patchContent).not.toContain("provider: deepseek-account");
    expect(patchContent).toContain("model: deepseek-flash");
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
      inputTokens: 12191,
      outputTokens: 15,
      totalTokens: 12206,
      cacheReadTokens: 11520,
      cumulativeInputTokens: 24362,
      cumulativeOutputTokens: 28,
      cumulativeCacheReadTokens: 11520,
      cumulativeTotalTokens: 24390,
      apiCalls: 2,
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
});
