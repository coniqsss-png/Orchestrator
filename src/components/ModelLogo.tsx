import { Sparkles } from "lucide-react";
import antigravityIcon from "@lobehub/icons-static-svg/icons/antigravity-color.svg";
import baichuanIcon from "@lobehub/icons-static-svg/icons/baichuan-color.svg";
import claudeIcon from "@lobehub/icons-static-svg/icons/claude-color.svg";
import cohereIcon from "@lobehub/icons-static-svg/icons/cohere-color.svg";
import deepseekIcon from "@lobehub/icons-static-svg/icons/deepseek-color.svg";
import devinIcon from "@lobehub/icons-static-svg/icons/devin-color.svg";
import doubaoIcon from "@lobehub/icons-static-svg/icons/doubao-color.svg";
import geminiIcon from "@lobehub/icons-static-svg/icons/gemini-color.svg";
import gemmaIcon from "@lobehub/icons-static-svg/icons/gemma-color.svg";
import grokIcon from "@lobehub/icons-static-svg/icons/grok.svg";
import hunyuanIcon from "@lobehub/icons-static-svg/icons/hunyuan-color.svg";
import kimiIcon from "@lobehub/icons-static-svg/icons/kimi-color.svg";
import metaIcon from "@lobehub/icons-static-svg/icons/meta-color.svg";
import minimaxIcon from "@lobehub/icons-static-svg/icons/minimax-color.svg";
import mistralIcon from "@lobehub/icons-static-svg/icons/mistral-color.svg";
import novaIcon from "@lobehub/icons-static-svg/icons/nova-color.svg";
import nvidiaIcon from "@lobehub/icons-static-svg/icons/nvidia-color.svg";
import openaiIcon from "@lobehub/icons-static-svg/icons/openai.svg";
import opencodeIcon from "@lobehub/icons-static-svg/icons/opencode.svg";
import perplexityIcon from "@lobehub/icons-static-svg/icons/perplexity-color.svg";
import qoderIcon from "@lobehub/icons-static-svg/icons/qoder-color.svg";
import qwenIcon from "@lobehub/icons-static-svg/icons/qwen-color.svg";
import stepfunIcon from "@lobehub/icons-static-svg/icons/stepfun-color.svg";
import xiaomimimoIcon from "@lobehub/icons-static-svg/icons/xiaomimimo.svg";
import yiIcon from "@lobehub/icons-static-svg/icons/yi-color.svg";
import zaiIcon from "@lobehub/icons-static-svg/icons/zai.svg";
import type { AgentId } from "../../shared/types";
import { MODEL_BRAND_LABELS, resolveModelBrand, type ModelBrandKey } from "../lib/modelBrand";
import { cn } from "../lib/utils";

const BRAND_ICON_SRC: Partial<Record<ModelBrandKey, string>> = {
  openai: openaiIcon,
  deepseek: deepseekIcon,
  claude: claudeIcon,
  gemini: geminiIcon,
  gemma: gemmaIcon,
  antigravity: antigravityIcon,
  zai: zaiIcon,
  devin: devinIcon,
  opencode: opencodeIcon,
  qoder: qoderIcon,
  qwen: qwenIcon,
  kimi: kimiIcon,
  grok: grokIcon,
  minimax: minimaxIcon,
  nvidia: nvidiaIcon,
  meta: metaIcon,
  mistral: mistralIcon,
  doubao: doubaoIcon,
  stepfun: stepfunIcon,
  hunyuan: hunyuanIcon,
  cohere: cohereIcon,
  perplexity: perplexityIcon,
  xiaomimimo: xiaomimimoIcon,
  yi: yiIcon,
  nova: novaIcon,
  baichuan: baichuanIcon,
};

export interface ModelLogoIconProps {
  agentId?: AgentId;
  model?: string | null;
  handle?: string | null;
  badge?: string | null;
  muted?: boolean;
  className?: string;
  title?: string;
}

/**
 * Bare official AI model/provider SVG logo without a background container.
 * Ideal for compact pills, model picker rows, and inline indicators.
 */
export function ModelLogoIcon({
  agentId,
  model,
  handle,
  badge,
  muted = false,
  className,
  title,
}: ModelLogoIconProps) {
  const brand = resolveModelBrand({ agentId, model, handle, badge });
  const src = BRAND_ICON_SRC[brand];
  const label = MODEL_BRAND_LABELS[brand];

  if (!src) {
    return (
      <Sparkles
        aria-label={label}
        className={cn(
          "h-4 w-4 shrink-0 text-brand-500",
          muted && "opacity-45 grayscale",
          className,
        )}
      />
    );
  }

  return (
    <img
      src={src}
      alt={label}
      title={title}
      draggable={false}
      className={cn(
        "h-4 w-4 shrink-0 object-contain select-none",
        muted && "opacity-45 grayscale",
        className,
      )}
    />
  );
}

export type ModelLogoAvatarSize = "xs" | "sm" | "md" | "lg";

const AVATAR_SIZE_MAP: Record<
  ModelLogoAvatarSize,
  { box: string; rounded: string; icon: string }
> = {
  xs: { box: "h-4 w-4", rounded: "rounded-[5px]", icon: "h-2.5 w-2.5" },
  sm: { box: "h-5 w-5", rounded: "rounded-md", icon: "h-3.5 w-3.5" },
  md: { box: "h-6 w-6", rounded: "rounded-lg", icon: "h-4 w-4" },
  lg: { box: "h-8 w-8", rounded: "rounded-[10px]", icon: "h-5 w-5" },
};

export interface ModelLogoAvatarProps extends ModelLogoIconProps {
  size?: ModelLogoAvatarSize;
  shape?: "rounded" | "circle";
}

/**
 * Framed official AI model/provider logo tile (clean crisp white surface with
 * hairline border) matching Orchestrator's minimalist desktop aesthetic.
 */
export function ModelLogoAvatar({
  agentId,
  model,
  handle,
  badge,
  size = "md",
  shape = "rounded",
  muted = false,
  className,
  title,
}: ModelLogoAvatarProps) {
  const dims = AVATAR_SIZE_MAP[size];
  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border shadow-card select-none",
        muted ? "border-zinc-200/70 bg-zinc-50" : "border-zinc-200/90 bg-white",
        dims.box,
        shape === "circle" ? "rounded-full" : dims.rounded,
        className,
      )}
    >
      <ModelLogoIcon
        agentId={agentId}
        model={model}
        handle={handle}
        badge={badge}
        muted={muted}
        className={dims.icon}
      />
    </span>
  );
}
