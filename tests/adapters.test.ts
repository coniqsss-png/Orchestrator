import { describe, expect, it } from "vitest";
import { buildCodexArgs } from "../electron/agents/codexAdapter";
import {
  buildDeepSeekHarnessArgs,
  mapDeepSeekEffort,
  mapDeepSeekPermissionPreset,
  parseDesktopDshPatch,
} from "../electron/agents/deepseekHarnessAdapter";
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
  it("builds Codex new-turn and resume arguments including reasoning effort and images", () => {
    expect(
      buildCodexArgs({
        cwd: "/tmp/repo",
        prompt: "fix tests",
        attachments: [SAMPLE_IMAGE],
        permissionMode: "edit",
        model: "gpt-6.1-sol",
        reasoningEffort: "xhigh",
      }),
    ).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--cd",
      "/tmp/repo",
      "--sandbox",
      "workspace-write",
      "--model",
      "gpt-6.1-sol",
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
      'model_reasoning_effort="high"',
      "-i",
      "/tmp/orchestrator-att/shot.png",
      "thr_abc",
      "continue",
    ]);
  });

  it("builds DeepSeek Harness headless JSON arguments, patch, effort, and image --add-dir", () => {
    expect(mapDeepSeekPermissionPreset("plan")).toBe("read-only");
    expect(mapDeepSeekPermissionPreset("edit")).toBe("workspace-write");
    expect(mapDeepSeekPermissionPreset("full-auto")).toBe("danger-full-access");
    expect(mapDeepSeekEffort("off")).toBe("off");
    expect(mapDeepSeekEffort("low")).toBe("low");
    expect(mapDeepSeekEffort("high")).toBe("high");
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
        defaultEffort: "max",
        contextWindow: 1_000_000,
        supportsImage: true,
        badge: "workbuddy",
      },
    ]);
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
});
