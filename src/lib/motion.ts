import { useEffect, useState } from "react";

export type PresenceStage = "enter" | "exit";

/**
 * Lightweight zero-dependency presence hook for GPU-composited enter & exit animations.
 * - Mounts immediately when `open` becomes `true` (`stage = "enter"`).
 * - When `open` becomes `false`, switches `stage = "exit"` and unmounts after `exitDurationMs`
 *   (or immediately when the user prefers reduced motion).
 */
export function useAnimatedPresence(
  open: boolean,
  exitDurationMs = 160,
): { mounted: boolean; stage: PresenceStage } {
  const [mounted, setMounted] = useState(open);
  const [stage, setStage] = useState<PresenceStage>(open ? "enter" : "exit");

  useEffect(() => {
    if (open) {
      setMounted(true);
      setStage("enter");
      return;
    }

    if (!mounted) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced || exitDurationMs <= 0) {
      setMounted(false);
      return;
    }

    setStage("exit");
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, exitDurationMs);

    return () => window.clearTimeout(timer);
  }, [open, exitDurationMs, mounted]);

  return {
    mounted: open || mounted,
    stage: open ? "enter" : stage,
  };
}
