import type { AgentId } from "../../shared/types";

export type ModelBrandKey =
  | "openai"
  | "deepseek"
  | "claude"
  | "gemini"
  | "gemma"
  | "antigravity"
  | "zai"
  | "devin"
  | "opencode"
  | "qoder"
  | "qwen"
  | "kimi"
  | "grok"
  | "minimax"
  | "nvidia"
  | "meta"
  | "mistral"
  | "doubao"
  | "stepfun"
  | "hunyuan"
  | "cohere"
  | "perplexity"
  | "xiaomimimo"
  | "yi"
  | "nova"
  | "baichuan"
  | "generic";

export interface ModelBrandQuery {
  agentId?: AgentId;
  model?: string | null;
  handle?: string | null;
  badge?: string | null;
}

const AGENT_FALLBACK_BRAND: Record<AgentId, ModelBrandKey> = {
  codex: "openai",
  "deepseek-harness": "deepseek",
  zcode: "zai",
  "claude-code": "claude",
  devin: "devin",
  opencode: "opencode",
  qoder: "qoder",
  antigravity: "antigravity",
};

const MODEL_BRAND_RULES: Array<{ brand: ModelBrandKey; pattern: RegExp }> = [
  { brand: "deepseek", pattern: /deepseek|\bdsh\b/i },
  { brand: "claude", pattern: /claude|anthropic|(?:^|[^a-z])(?:opus|sonnet|haiku)(?:[-_.\s\d]|$)/i },
  {
    brand: "openai",
    pattern:
      /(?:^|[^a-z])(?:gpt|chatgpt|openai|codex)(?:[^a-z]|$)|(?:^|[/\s_.-])o[134](?:$|[-_.\s/])|o[134]-(?:mini|pro|preview|high)/i,
  },
  { brand: "gemini", pattern: /gemini/i },
  { brand: "gemma", pattern: /gemma/i },
  { brand: "zai", pattern: /(?:^|[^a-z])glm(?:[-_.\s\d]|$)|chatglm|zhipu|zcode|\bz\.?ai\b/i },
  { brand: "qwen", pattern: /qwen|(?:^|[^a-z])qwq(?:[^a-z]|$)/i },
  { brand: "kimi", pattern: /kimi|moonshot/i },
  { brand: "grok", pattern: /grok|(?:^|[^a-z])xai(?:[^a-z]|$)/i },
  { brand: "minimax", pattern: /minimax|(?:^|[^a-z])abab\d/i },
  { brand: "nvidia", pattern: /nemotron|nvidia/i },
  { brand: "meta", pattern: /llama|(?:^|[/\s_-])meta(?:[/\s_-]|$)/i },
  {
    brand: "mistral",
    pattern: /mistral|codestral|devstral|magistral|pixtral|mixtral|ministral/i,
  },
  { brand: "doubao", pattern: /doubao|bytedance|(?:^|[^a-z])seed[-_.\s]?\d/i },
  { brand: "stepfun", pattern: /stepfun|(?:^|[^a-z])step[-_.\s]?\d/i },
  { brand: "hunyuan", pattern: /hunyuan/i },
  { brand: "cohere", pattern: /cohere|(?:^|[^a-z])command[-_.\s]?(?:r|a)(?:[^a-z]|$)/i },
  { brand: "perplexity", pattern: /perplexity|(?:^|[^a-z])sonar(?:[-_.\s]|$)/i },
  { brand: "xiaomimimo", pattern: /xiaomimimo|(?:^|[^a-z])mimo(?:[-_.\s\d]|$)/i },
  {
    brand: "yi",
    pattern:
      /01[-_.]?ai|(?:^|[/\s_-])yi[-_.]?(?:large|medium|lightning|vision|coder|spark|34b|6b|\d)/i,
  },
  {
    brand: "nova",
    pattern: /amazon[/\s_-]nova|(?:^|[^a-z])nova[-_.\s]?(?:pro|lite|micro|premier)(?:[^a-z]|$)/i,
  },
  { brand: "baichuan", pattern: /baichuan/i },
  {
    brand: "devin",
    pattern: /devin|cognition|(?:^|[^a-z])swe[-_.\s]?\d|(?:^|[^a-z])adaptive(?:[^a-z]|$)/i,
  },
  { brand: "qoder", pattern: /qoder/i },
  { brand: "opencode", pattern: /opencode/i },
  { brand: "antigravity", pattern: /antigravity|\bagy\b/i },
];

const BADGE_BRAND_MAP: Record<string, ModelBrandKey> = {
  openai: "openai",
  anthropic: "claude",
  claude: "claude",
  google: "gemini",
  gemini: "gemini",
  antigravity: "antigravity",
  deepseek: "deepseek",
  zhipu: "zai",
  "z.ai": "zai",
  moonshot: "kimi",
  kimi: "kimi",
  qwen: "qwen",
  alibaba: "qwen",
  xai: "grok",
  grok: "grok",
  nvidia: "nvidia",
  meta: "meta",
  mistral: "mistral",
  minimax: "minimax",
  cognition: "devin",
  devin: "devin",
  bytedance: "doubao",
  doubao: "doubao",
  cohere: "cohere",
  perplexity: "perplexity",
};

function stripProviderPrefix(model: string): string {
  const idx = model.indexOf("::");
  if (idx > 0 && idx < model.length - 2) {
    return model.slice(idx + 2);
  }
  return model;
}

function stripAgentHandlePrefix(handle: string): string {
  const cleaned = handle.trim().replace(/^@/, "");
  const slashIdx = cleaned.indexOf("/");
  if (slashIdx > 0 && slashIdx < cleaned.length - 1) {
    return cleaned.slice(slashIdx + 1);
  }
  return cleaned;
}

function matchModelText(text: string): ModelBrandKey | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  for (const rule of MODEL_BRAND_RULES) {
    if (rule.pattern.test(trimmed)) {
      return rule.brand;
    }
  }
  return null;
}

/**
 * Resolves the official AI model/provider brand logo key.
 * Priority:
 * 1. Explicit `model` identifier (model suffix after `provider::` first, then full string)
 *    or stripped `handle` (after any `<Agent>/` prefix), so mixed-vendor harnesses
 *    (Devin, OpenCode, ZCode, Antigravity) show the actual model's brand logo
 *    (e.g. `@ZCode/DeepSeek-V4.1-Flash` -> DeepSeek, `openai-compat::glm-5` -> Z.ai).
 * 2. Provider `badge` hint (e.g. "Google" -> Gemini, "Anthropic" -> Claude).
 * 3. Underlying `agentId` fallback (used by Settings / Sidebar / Onboarding agent rows).
 */
export function resolveModelBrand({
  agentId,
  model,
  handle,
  badge,
}: ModelBrandQuery): ModelBrandKey {
  if (model) {
    const strippedModel = stripProviderPrefix(model);
    if (strippedModel !== model) {
      const matchedStrippedModel = matchModelText(strippedModel);
      if (matchedStrippedModel) return matchedStrippedModel;
    }
    const matched = matchModelText(model);
    if (matched) return matched;
  }

  if (handle) {
    const stripped = stripAgentHandlePrefix(handle);
    const matchedStripped = matchModelText(stripped);
    if (matchedStripped) return matchedStripped;
  }

  if (badge) {
    const normalizedBadge = badge.trim().toLowerCase();
    const mapped = BADGE_BRAND_MAP[normalizedBadge];
    if (mapped) return mapped;
    const matchedBadge = matchModelText(badge);
    if (matchedBadge) return matchedBadge;
  }

  if (agentId && AGENT_FALLBACK_BRAND[agentId]) {
    return AGENT_FALLBACK_BRAND[agentId];
  }

  if (handle) {
    const matchedFull = matchModelText(handle);
    if (matchedFull) return matchedFull;
  }

  return "generic";
}

export const MODEL_BRAND_LABELS: Record<ModelBrandKey, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  claude: "Claude",
  gemini: "Gemini",
  gemma: "Gemma",
  antigravity: "Antigravity",
  zai: "Z.ai / GLM",
  devin: "Devin",
  opencode: "OpenCode",
  qoder: "Qoder",
  qwen: "Qwen",
  kimi: "Kimi",
  grok: "Grok",
  minimax: "MiniMax",
  nvidia: "NVIDIA",
  meta: "Meta",
  mistral: "Mistral",
  doubao: "Doubao",
  stepfun: "StepFun",
  hunyuan: "Hunyuan",
  cohere: "Cohere",
  perplexity: "Perplexity",
  xiaomimimo: "Xiaomi MiMo",
  yi: "Yi",
  nova: "Amazon Nova",
  baichuan: "Baichuan",
  generic: "AI",
};
