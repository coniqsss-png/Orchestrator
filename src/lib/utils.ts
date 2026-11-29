import type { AgentId } from "../../shared/types";

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function formatRelativeTime(isoString: string): string {
  const diffMs = Date.now() - new Date(isoString).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return "刚刚";
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}天`;
  return new Date(isoString).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function formatDuration(durationMs?: number): string {
  if (!durationMs || durationMs < 0) return "";
  if (durationMs < 1000) return `${durationMs}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${minutes}m ${rem}s`;
}

export function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return Number.isInteger(millions) || Math.abs(millions - 1) < 0.06
      ? `${Math.round(millions)}M`
      : `${millions.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    return thousands >= 100 || Number.isInteger(thousands)
      ? `${Math.round(thousands)}K`
      : `${thousands.toFixed(1)}K`;
  }
  return String(value);
}

export function getAgentMonogram(agentId?: AgentId): string {
  if (agentId === "deepseek-harness") return "DS";
  if (agentId === "zcode") return "ZC";
  if (agentId === "codex") return "CX";
  return "AI";
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
