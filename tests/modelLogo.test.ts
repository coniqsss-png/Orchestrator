import { describe, expect, it } from "vitest";
import { resolveModelBrand } from "../src/lib/modelBrand";

describe("resolveModelBrand", () => {
  it("resolves model-first logos even inside multi-vendor harnesses", () => {
    expect(
      resolveModelBrand({
        agentId: "codex",
        model: "gpt-6-luna",
        handle: "Codex/GPT-6-Luna",
      }),
    ).toBe("openai");

    expect(
      resolveModelBrand({
        agentId: "zcode",
        model: "provider::deepseek-v4.1-flash",
        handle: "ZCode/DeepSeek-V4.1-Flash",
      }),
    ).toBe("deepseek");

    expect(
      resolveModelBrand({
        agentId: "devin",
        model: "claude-opus-4-6",
        handle: "Claude-Opus-4.6",
      }),
    ).toBe("claude");

    expect(
      resolveModelBrand({
        agentId: "devin",
        model: "gemini-3-pro",
        handle: "Gemini-3-Pro",
      }),
    ).toBe("gemini");

    expect(
      resolveModelBrand({
        agentId: "devin",
        model: "swe-2-flash",
        handle: "SWE-2-Flash",
      }),
    ).toBe("devin");

    expect(
      resolveModelBrand({
        agentId: "devin",
        model: "glm-5",
        handle: "GLM-5",
      }),
    ).toBe("zai");
  });

  it("matches major model families cleanly without false positives", () => {
    expect(resolveModelBrand({ model: "o3-pro" })).toBe("openai");
    expect(resolveModelBrand({ model: "openai/o4-mini" })).toBe("openai");
    expect(resolveModelBrand({ model: "kimi-k2-thinking" })).toBe("kimi");
    expect(resolveModelBrand({ model: "qwen3-coder-480b" })).toBe("qwen");
    expect(resolveModelBrand({ model: "grok-4" })).toBe("grok");
    expect(resolveModelBrand({ model: "minimax-m2" })).toBe("minimax");
    expect(resolveModelBrand({ model: "nvidia/nemotron-ultra" })).toBe("nvidia");
    expect(resolveModelBrand({ model: "meta-llama/llama-4-maverick" })).toBe("meta");
    expect(resolveModelBrand({ model: "devstral-small" })).toBe("mistral");
    expect(resolveModelBrand({ model: "doubao-seed-code" })).toBe("doubao");
    expect(resolveModelBrand({ model: "step-3" })).toBe("stepfun");
    expect(resolveModelBrand({ model: "hunyuan-turbos" })).toBe("hunyuan");
    expect(resolveModelBrand({ model: "command-a" })).toBe("cohere");
    expect(resolveModelBrand({ model: "sonar-pro" })).toBe("perplexity");
    expect(resolveModelBrand({ model: "mimo-v2-flash" })).toBe("xiaomimimo");
    expect(resolveModelBrand({ model: "yi-lightning" })).toBe("yi");
    expect(resolveModelBrand({ model: "nova-pro" })).toBe("nova");
    expect(resolveModelBrand({ model: "gemma-3-27b" })).toBe("gemma");

    // Avoid false positives on arbitrary substrings
    expect(resolveModelBrand({ model: "foo3-custom", agentId: "opencode" })).toBe("opencode");
    expect(resolveModelBrand({ model: "step-by-step", agentId: "opencode" })).toBe("opencode");
  });

  it("falls back cleanly to underlying agent brand when no model is specified", () => {
    expect(resolveModelBrand({ agentId: "codex" })).toBe("openai");
    expect(resolveModelBrand({ agentId: "deepseek-harness" })).toBe("deepseek");
    expect(resolveModelBrand({ agentId: "zcode" })).toBe("zai");
    expect(resolveModelBrand({ agentId: "claude-code" })).toBe("claude");
    expect(resolveModelBrand({ agentId: "devin" })).toBe("devin");
    expect(resolveModelBrand({ agentId: "opencode" })).toBe("opencode");
    expect(resolveModelBrand({ agentId: "qoder" })).toBe("qoder");
    expect(resolveModelBrand({})).toBe("generic");
  });

  it("respects provider badge hints when model name is opaque", () => {
    expect(resolveModelBrand({ model: "custom-fast", badge: "Google", agentId: "devin" })).toBe(
      "gemini",
    );
    expect(
      resolveModelBrand({ model: "custom-fast", badge: "Anthropic", agentId: "devin" }),
    ).toBe("claude");
  });
});
