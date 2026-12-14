import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Columns2,
  Copy,
  Download,
  Expand,
  Eye,
  GitFork,
  Loader2,
  Maximize2,
  Minus,
  Network,
  Play,
  Plus,
  RotateCcw,
  Scale,
  Shrink,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  CompareData,
  CompareOption,
  FlowchartData,
  FlowchartEdge,
  FlowchartNode,
  MindMapData,
  MindMapNode,
  VisualArtifact,
  VisualNodeTone,
} from "../../shared/visualBlocks";
import {
  buildStandaloneSvgMarkup,
  sanitizeSvgFilename,
  type SvgBounds,
} from "../lib/svgExport";
import { cn, copyToClipboard } from "../lib/utils";

export interface VisualArtifactViewProps {
  artifact: VisualArtifact;
  mode?: "inline" | "canvas";
  onOpenInCanvas?: (artifact: VisualArtifact) => void;
  onPromptAction?: (prompt: string) => void;
}

// ---------------------------------------------------------------------------
// Warm Editorial Light Palette & Shared Visual Helpers
// ---------------------------------------------------------------------------

interface BranchPalette {
  stroke: string;
  softBg: string;
  border: string;
  text: string;
  badgeBg: string;
}

const BRANCH_PALETTES: BranchPalette[] = [
  // Terracotta
  { stroke: "#d97757", softBg: "#fdf5f2", border: "#f3ccbd", text: "#8f432b", badgeBg: "#fae6de" },
  // Sage
  { stroke: "#5c8d73", softBg: "#f2f8f4", border: "#cde2d6", text: "#2f5742", badgeBg: "#e1f0e7" },
  // Slate-blue
  { stroke: "#5b7fa6", softBg: "#f2f6fa", border: "#cddcec", text: "#2f4e70", badgeBg: "#e0ecf7" },
  // Warm Amber
  { stroke: "#c48a3a", softBg: "#fdf8ef", border: "#efdcb8", text: "#7d5318", badgeBg: "#f8ecd4" },
  // Muted Plum
  { stroke: "#8f6b9a", softBg: "#f8f4fa", border: "#dfd1e6", text: "#583c63", badgeBg: "#ede3f2" },
  // Deep Teal
  { stroke: "#4c8b8d", softBg: "#f1f8f8", border: "#c7e1e2", text: "#28585a", badgeBg: "#dcefee" },
];

interface ToneMeta {
  label: string;
  bg: string;
  border: string;
  text: string;
  nodeBg: string;
  nodeBorder: string;
}

const TONE_STYLES: Record<Exclude<VisualNodeTone, "default">, ToneMeta> = {
  done: {
    label: "已完成",
    bg: "#ecfdf5",
    border: "#a7f3d0",
    text: "#047857",
    nodeBg: "#f4fbf7",
    nodeBorder: "#a7f3d0",
  },
  wip: {
    label: "进行中",
    bg: "#eff6ff",
    border: "#bfdbfe",
    text: "#1d4ed8",
    nodeBg: "#f5f9ff",
    nodeBorder: "#bfdbfe",
  },
  warn: {
    label: "注意",
    bg: "#fffbeb",
    border: "#fde68a",
    text: "#b45309",
    nodeBg: "#fffdf5",
    nodeBorder: "#fde68a",
  },
  risk: {
    label: "风险",
    bg: "#fff1f2",
    border: "#fecdd3",
    text: "#be123c",
    nodeBg: "#fff6f7",
    nodeBorder: "#fecdd3",
  },
  highlight: {
    label: "重点",
    bg: "#fdf5f2",
    border: "#f3ccbd",
    text: "#ad5133",
    nodeBg: "#fdf5f2",
    nodeBorder: "#e8a78f",
  },
};

const SVG_FONT_FAMILY =
  '"Anthropic Sans", "DM Sans", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif';

const CJK_CHAR_RE = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe6f\uff00-\uffef\u3000-\u303f]/;
const NARROW_CHAR_RE = /[ilI1.,:;!|'"()[\]/-]/;
const WIDE_CHAR_RE = /[MW@%&]/;

function charAdvance(ch: string, fontSize: number): number {
  if (ch.length > 1) return fontSize * 1.18; // surrogate pair / emoji
  if (ch === " ") return fontSize * 0.34;
  if (CJK_CHAR_RE.test(ch)) return fontSize * 1.04;
  if (WIDE_CHAR_RE.test(ch)) return fontSize * 0.78;
  if (NARROW_CHAR_RE.test(ch)) return fontSize * 0.38;
  if (ch >= "A" && ch <= "Z") return fontSize * 0.68;
  return fontSize * 0.58;
}

function measureTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    width += charAdvance(ch, fontSize);
  }
  return Math.ceil(width);
}

function wrapTextLines(
  text: string,
  maxWidthPx: number,
  fontSize: number,
  maxLines = 3,
): { lines: string[]; maxLineWidth: number } {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return { lines: [""], maxLineWidth: 0 };

  const chars = Array.from(cleaned);
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  let lastSpaceIdx = -1;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const adv = charAdvance(ch, fontSize);

    if (current.length > 0 && currentWidth + adv > maxWidthPx) {
      if (lines.length === maxLines - 1) {
        // Final allowed line: trim and append ellipsis
        let trimmed = current;
        while (trimmed.length > 1 && measureTextWidth(`${trimmed}…`, fontSize) > maxWidthPx) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(`${trimmed.trimEnd()}…`);
        current = "";
        currentWidth = 0;
        break;
      }

      if (lastSpaceIdx > 0 && !CJK_CHAR_RE.test(ch)) {
        const beforeSpace = current.slice(0, lastSpaceIdx).trimEnd();
        const afterSpace = current.slice(lastSpaceIdx + 1);
        if (beforeSpace) {
          lines.push(beforeSpace);
          current = afterSpace + ch;
          currentWidth = measureTextWidth(current, fontSize);
          lastSpaceIdx = current.lastIndexOf(" ");
          continue;
        }
      }

      lines.push(current.trimEnd());
      current = ch === " " ? "" : ch;
      currentWidth = ch === " " ? 0 : adv;
      lastSpaceIdx = -1;
      continue;
    }

    if (ch === " ") lastSpaceIdx = current.length;
    current += ch;
    currentWidth += adv;
  }

  if (current.trim()) {
    lines.push(current.trimEnd());
  }

  const finalLines = lines.length > 0 ? lines : [cleaned];
  let maxLineWidth = 0;
  for (const line of finalLines) {
    const w = measureTextWidth(line, fontSize);
    if (w > maxLineWidth) maxLineWidth = w;
  }
  return { lines: finalLines, maxLineWidth };
}

function downloadStandaloneSvg(
  svgContentGroup: SVGGElement | null,
  defsEl: SVGDefsElement | null,
  bounds: SvgBounds,
  filenameBase: string,
): boolean {
  if (!svgContentGroup) return false;
  try {
    const svgString = buildStandaloneSvgMarkup(svgContentGroup, defsEl, bounds, {
      fontFamily: SVG_FONT_FAMILY,
      backgroundColor: "#faf9f7",
      padding: 40,
    });

    const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const safeName = sanitizeSvgFilename(filenameBase);

    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeName}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Interactive SVG Pan / Zoom / Fit Canvas Shell
// ---------------------------------------------------------------------------

interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 2.5;

interface InteractiveSvgCanvasProps {
  mode: "inline" | "canvas";
  bounds: SvgBounds;
  autoFitKey: string;
  streaming: boolean;
  onBackgroundClick?: () => void;
  defs?: ReactNode;
  children: ReactNode;
  floatingBar?: ReactNode;
  toolbarLeft?: ReactNode;
  toolbarRightExtra?: ReactNode;
  exportFileName: string;
  showSource: boolean;
  onToggleSource: () => void;
  rawSource: string;
  onOpenInCanvas?: () => void;
}

function InteractiveSvgCanvas({
  mode,
  bounds,
  autoFitKey,
  streaming,
  onBackgroundClick,
  defs,
  children,
  floatingBar,
  toolbarLeft,
  toolbarRightExtra,
  exportFileName,
  showSource,
  onToggleSource,
  rawSource,
  onOpenInCanvas,
}: InteractiveSvgCanvasProps) {
  const [transform, setTransform] = useState<ViewportTransform>({ x: 0, y: 0, scale: 1 });
  const [panning, setPanning] = useState(false);
  const [exportedFlash, setExportedFlash] = useState(false);
  const [copiedSource, setCopiedSource] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const worldGroupRef = useRef<SVGGElement>(null);
  const defsRef = useRef<SVGDefsElement>(null);
  const transformRef = useRef(transform);
  const boundsRef = useRef(bounds);
  const userInteractedRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const dragMovedRef = useRef(false);
  const prevSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const exportTimerRef = useRef<number | null>(null);
  const copySourceTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  transformRef.current = transform;
  boundsRef.current = bounds;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
      if (copySourceTimerRef.current !== null) window.clearTimeout(copySourceTimerRef.current);
    };
  }, []);

  const computeFitTransform = useCallback((): ViewportTransform | null => {
    const el = viewportRef.current;
    if (!el) return null;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw <= 0 || ch <= 0) return null;

    const b = boundsRef.current;
    const pad = mode === "canvas" ? 48 : 28;
    const bw = Math.max(80, b.maxX - b.minX + pad * 2);
    const bh = Math.max(60, b.maxY - b.minY + pad * 2);

    const maxFitScale = mode === "canvas" ? 1.12 : 1.0;
    const scale = Math.max(MIN_SCALE, Math.min(maxFitScale, cw / bw, ch / bh));
    const centerX = (b.minX + b.maxX) / 2;
    const centerY = (b.minY + b.maxY) / 2;
    return {
      x: cw / 2 - centerX * scale,
      y: ch / 2 - centerY * scale,
      scale,
    };
  }, [mode]);

  const handleFitView = useCallback(() => {
    userInteractedRef.current = false;
    const next = computeFitTransform();
    if (next) setTransform(next);
  }, [computeFitTransform]);

  // Reset interaction flag, transient flashes, and refit whenever the artifact or layout mode changes
  useEffect(() => {
    userInteractedRef.current = false;
    if (exportTimerRef.current !== null) {
      window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = null;
    }
    if (copySourceTimerRef.current !== null) {
      window.clearTimeout(copySourceTimerRef.current);
      copySourceTimerRef.current = null;
    }
    setExportedFlash(false);
    setCopiedSource(false);
    if (showSource) return;
    const raf = requestAnimationFrame(() => {
      const next = computeFitTransform();
      if (next) setTransform(next);
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFitKey, computeFitTransform]);

  // Switching back from source view preserves user zoom/pan when already interacted
  useEffect(() => {
    if (showSource) {
      prevSizeRef.current = { w: 0, h: 0 };
      return;
    }
    if (userInteractedRef.current) return;
    const raf = requestAnimationFrame(() => {
      const next = computeFitTransform();
      if (next) setTransform(next);
    });
    return () => cancelAnimationFrame(raf);
  }, [showSource, computeFitTransform]);

  // Refit as bounds grow during live streaming or collapse toggles (unless user manually panned/zoomed)
  useEffect(() => {
    if (showSource || userInteractedRef.current) return;
    const raf = requestAnimationFrame(() => {
      const next = computeFitTransform();
      if (next) setTransform(next);
    });
    return () => cancelAnimationFrame(raf);
  }, [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, streaming, showSource, computeFitTransform]);

  // Auto-fit when container transitions from 0x0 (hidden tab) to visible or resizes before user interaction
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || showSource) return;
    let resizeRaf: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = entry.contentRect.width;
      const h = entry.contentRect.height;
      const wasHidden = prevSizeRef.current.w === 0 || prevSizeRef.current.h === 0;
      prevSizeRef.current = { w, h };
      if (w > 0 && h > 0 && (wasHidden || !userInteractedRef.current)) {
        if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null;
          const next = computeFitTransform();
          if (next) setTransform(next);
        });
      }
    });
    observer.observe(el);
    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      observer.disconnect();
    };
  }, [showSource, computeFitTransform]);

  const zoomAtPoint = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const anchorX = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const anchorY = clientY !== undefined ? clientY - rect.top : rect.height / 2;

    userInteractedRef.current = true;
    setTransform((prev) => {
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
      const ratio = nextScale / prev.scale;
      return {
        x: anchorX - (anchorX - prev.x) * ratio,
        y: anchorY - (anchorY - prev.y) * ratio,
        scale: nextScale,
      };
    });
  }, []);

  // Non-passive wheel listener: wheel zoom in canvas mode, Ctrl/Cmd+wheel zoom in inline mode
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || showSource) return;
    const onWheel = (event: WheelEvent) => {
      const shouldZoom = mode === "canvas" || event.ctrlKey || event.metaKey;
      if (!shouldZoom) return;
      event.preventDefault();
      const delta = -event.deltaY;
      const intensity = event.ctrlKey ? 0.008 : 0.0018;
      const factor = Math.exp(Math.max(-0.25, Math.min(0.25, delta * intensity)));
      zoomAtPoint(factor, event.clientX, event.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [mode, showSource, zoomAtPoint]);

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Do not start canvas pan when clicking buttons or interactive collapse pills
    if ((event.target as Element).closest("button, [data-visual-collapse]")) return;

    dragCleanupRef.current?.();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = transformRef.current.x;
    const originY = transformRef.current.y;
    let pendingClientX = startX;
    let pendingClientY = startY;
    let rafId: number | null = null;
    dragMovedRef.current = false;

    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    const applyPan = (clientX: number, clientY: number) => {
      const dx = clientX - startX;
      const dy = clientY - startY;
      const nextX = originX + dx;
      const nextY = originY + dy;
      const scale = transformRef.current.scale;
      transformRef.current = { x: nextX, y: nextY, scale };
      worldGroupRef.current?.setAttribute(
        "transform",
        `translate(${nextX.toFixed(2)}, ${nextY.toFixed(2)}) scale(${scale.toFixed(4)})`,
      );
    };

    const onMouseMove = (moveEvent: MouseEvent) => {
      pendingClientX = moveEvent.clientX;
      pendingClientY = moveEvent.clientY;
      const dx = pendingClientX - startX;
      const dy = pendingClientY - startY;
      if (!dragMovedRef.current && Math.hypot(dx, dy) > 4) {
        dragMovedRef.current = true;
        userInteractedRef.current = true;
        setPanning(true);
      }
      if (!dragMovedRef.current || rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        applyPan(pendingClientX, pendingClientY);
      });
    };

    const cleanup = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
        if (dragMovedRef.current) {
          applyPan(pendingClientX, pendingClientY);
        }
      }
      document.body.style.userSelect = prevUserSelect;
      if (mountedRef.current) {
        setPanning(false);
        if (dragMovedRef.current) {
          setTransform(transformRef.current);
        }
      }
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
  };

  const handleViewportClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (dragMovedRef.current) {
      dragMovedRef.current = false;
      return;
    }
    const target = event.target as Element;
    if (target.closest("[data-visual-node]") || target.closest("button")) return;
    onBackgroundClick?.();
  };

  const handleExportSvg = () => {
    const ok = downloadStandaloneSvg(worldGroupRef.current, defsRef.current, bounds, exportFileName);
    if (ok && mountedRef.current) {
      setExportedFlash(true);
      if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = window.setTimeout(() => {
        exportTimerRef.current = null;
        if (mountedRef.current) setExportedFlash(false);
      }, 1600);
    }
  };

  const handleCopySource = async () => {
    const ok = await copyToClipboard(rawSource);
    if (ok && mountedRef.current) {
      setCopiedSource(true);
      if (copySourceTimerRef.current !== null) window.clearTimeout(copySourceTimerRef.current);
      copySourceTimerRef.current = window.setTimeout(() => {
        copySourceTimerRef.current = null;
        if (mountedRef.current) setCopiedSource(false);
      }, 1500);
    }
  };

  const zoomPercent = Math.round(transform.scale * 100);

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden bg-white",
        mode === "inline"
          ? "animate-fade-in my-3 rounded-2xl border border-zinc-200/85 shadow-card"
          : "min-h-0 flex-1",
      )}
    >
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-200/70 bg-zinc-50/75 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">{toolbarLeft}</div>

        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {!showSource && toolbarRightExtra}

          {!showSource && (
            <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-white p-0.5 shadow-card">
              <button
                type="button"
                onClick={() => zoomAtPoint(0.84)}
                title="缩小"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <ZoomOut className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={handleFitView}
                title="重置并自适应居中"
                className="min-w-10 rounded-md px-1 py-0.5 text-center font-mono text-[10.5px] font-medium text-zinc-600 tabular-nums transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                {zoomPercent}%
              </button>
              <button
                type="button"
                onClick={() => zoomAtPoint(1.18)}
                title="放大"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <ZoomIn className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={handleFitView}
                title="自适应居中"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleSource}
            title={showSource ? "切换回交互图形" : "查看原始 DSL 源码"}
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition",
              showSource
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : "border-zinc-200/80 bg-white text-zinc-600 shadow-card hover:border-zinc-300 hover:text-zinc-900",
            )}
          >
            {showSource ? <Eye className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
            <span>{showSource ? "图形" : "源码"}</span>
          </button>

          {!showSource && (
            <button
              type="button"
              onClick={handleExportSvg}
              title="导出高清 SVG 文件"
              className={cn(
                "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition",
                exportedFlash
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-zinc-200/80 bg-white text-zinc-600 shadow-card hover:border-zinc-300 hover:text-zinc-900",
              )}
            >
              {exportedFlash ? <Check className="h-3 w-3" /> : <Download className="h-3 w-3" />}
              <span className="hidden sm:inline">{exportedFlash ? "已导出" : "SVG"}</span>
            </button>
          )}

          {mode === "inline" && onOpenInCanvas && (
            <button
              type="button"
              onClick={onOpenInCanvas}
              title="在右侧图谱画布全屏打开"
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-zinc-800"
            >
              <Maximize2 className="h-3 w-3" />
              <span>在画布打开</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content: Source View or Interactive SVG Canvas */}
      {showSource ? (
        <div
          className={cn(
            "animate-fade-in relative overflow-auto bg-zinc-50/70 p-3.5",
            mode === "inline" ? "max-h-[380px]" : "min-h-0 flex-1",
          )}
        >
          <button
            type="button"
            onClick={() => void handleCopySource()}
            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:text-zinc-900"
          >
            {copiedSource ? (
              <Check className="h-3 w-3 text-emerald-600" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copiedSource ? "已复制" : "复制源码"}</span>
          </button>
          <pre className="pr-20 font-mono text-[11.5px] leading-relaxed text-zinc-700 whitespace-pre-wrap">
            {rawSource}
          </pre>
        </div>
      ) : (
        <div
          ref={viewportRef}
          onMouseDown={handleMouseDown}
          onClickCapture={(event) => {
            if (dragMovedRef.current) {
              dragMovedRef.current = false;
              event.stopPropagation();
            }
          }}
          onClick={handleViewportClick}
          style={{
            backgroundImage: "radial-gradient(circle, rgba(28,27,25,0.075) 1px, transparent 1px)",
            backgroundSize: "18px 18px",
          }}
          className={cn(
            "contain-pane relative overflow-hidden bg-zinc-50/65 select-none",
            mode === "inline" ? "h-[380px] w-full" : "min-h-0 flex-1",
            panning ? "cursor-grabbing" : "cursor-grab",
          )}
        >
          <svg className="h-full w-full">
            <defs ref={defsRef}>{defs}</defs>
            <g
              ref={worldGroupRef}
              style={panning ? { willChange: "transform" } : undefined}
              transform={`translate(${transform.x.toFixed(2)}, ${transform.y.toFixed(2)}) scale(${transform.scale.toFixed(4)})`}
            >
              {children}
            </g>
          </svg>

          {/* Subtle interaction hint (bottom-left) */}
          <div className="pointer-events-none absolute bottom-2.5 left-3 hidden items-center gap-1.5 rounded-full bg-white/85 px-2.5 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-200/70 backdrop-blur-sm sm:inline-flex">
            <span>拖拽平移</span>
            <span>·</span>
            <span>{mode === "canvas" ? "滚轮缩放" : "⌘+滚轮缩放"}</span>
            <span>·</span>
            <span>点击节点操作</span>
          </div>

          {/* Floating Selection Action Bar */}
          {floatingBar}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1. Mind Map Layout & Interactive SVG Renderer
// ---------------------------------------------------------------------------

export type MindMapLayoutMode = "balanced" | "right";
type BranchSide = "root" | "left" | "right";

interface MeasuredMindNode {
  node: MindMapNode;
  depth: number;
  paletteIdx: number;
  labelLines: string[];
  noteLines: string[];
  width: number;
  height: number;
  labelFontSize: number;
  labelLineHeight: number;
  noteLineHeight: number;
  toneWidth: number;
  collapsed: boolean;
  hiddenDescendantCount: number;
  children: MeasuredMindNode[];
  subtreeHeight: number;
}

export interface PlacedMindNode {
  id: string;
  node: MindMapNode;
  depth: number;
  side: BranchSide;
  palette: BranchPalette;
  x: number;
  y: number;
  width: number;
  height: number;
  cy: number;
  labelLines: string[];
  noteLines: string[];
  labelFontSize: number;
  labelLineHeight: number;
  noteLineHeight: number;
  toneWidth: number;
  collapsed: boolean;
  hiddenDescendantCount: number;
  hasChildren: boolean;
}

export interface PlacedMindEdge {
  id: string;
  fromId: string;
  toId: string;
  path: string;
  stroke: string;
  strokeWidth: number;
}

const MM_ROOT_H_GAP = 66;
const MM_BRANCH_H_GAP = 54;
const MM_TOP_V_GAP = 22;
const MM_SUB_V_GAP = 14;

function countDescendants(node: MindMapNode): number {
  let count = 0;
  for (const child of node.children) {
    count += 1 + countDescendants(child);
  }
  return count;
}

function findAncestorChain(root: MindMapNode, targetId: string): MindMapNode[] | null {
  if (root.id === targetId) return [root];
  for (const child of root.children) {
    const chain = findAncestorChain(child, targetId);
    if (chain) return [root, ...chain];
  }
  return null;
}

function measureMindNodeBox(
  node: MindMapNode,
  depth: number,
  paletteIdx: number,
  collapsedIds: Set<string>,
): MeasuredMindNode {
  const isRoot = depth === 0;
  const isPrimary = depth === 1;

  const labelFontSize = isRoot ? 14 : isPrimary ? 13 : 12;
  const labelLineHeight = isRoot ? 20 : isPrimary ? 18 : 17;
  const noteFontSize = 10.5;
  const noteLineHeight = 14.5;

  const padX = isRoot ? 20 : isPrimary ? 14 : 11;
  const padY = isRoot ? 12 : isPrimary ? 9 : 7;
  const leadingAccentSpace = isRoot ? 8 : isPrimary ? 6 : 12; // dot / accent bar space
  const maxTextWidth = isRoot ? 220 : isPrimary ? 196 : 188;

  const toneMeta = node.tone && node.tone !== "default" ? TONE_STYLES[node.tone] : null;
  const toneWidth = toneMeta ? measureTextWidth(toneMeta.label, 9.5) + 14 : 0;

  const wrappedLabel = wrapTextLines(node.label, maxTextWidth, labelFontSize, 3);
  const wrappedNote = node.note
    ? wrapTextLines(node.note, maxTextWidth + 16, noteFontSize, 2)
    : { lines: [] as string[], maxLineWidth: 0 };

  const firstRowMinWidth =
    wrappedLabel.maxLineWidth + (toneWidth > 0 && wrappedLabel.lines.length === 1 ? toneWidth + 8 : 0);
  const contentWidth = Math.max(
    firstRowMinWidth,
    wrappedLabel.maxLineWidth,
    wrappedNote.maxLineWidth,
    toneWidth,
  );
  const minW = isRoot ? 120 : isPrimary ? 88 : 72;
  const width = Math.max(minW, Math.ceil(contentWidth + padX * 2 + leadingAccentSpace));

  const toneOnSeparateRow = Boolean(toneMeta && wrappedLabel.lines.length > 1);
  const labelBlockH = wrappedLabel.lines.length * labelLineHeight;
  const toneExtraH = toneOnSeparateRow ? 20 : 0;
  const noteExtraH = wrappedNote.lines.length > 0 ? 4 + wrappedNote.lines.length * noteLineHeight : 0;
  const height = Math.max(isRoot ? 44 : 32, Math.ceil(padY * 2 + labelBlockH + toneExtraH + noteExtraH));

  const collapsed = !isRoot && node.children.length > 0 && collapsedIds.has(node.id);
  const hiddenDescendantCount = collapsed ? countDescendants(node) : 0;

  const measuredChildren: MeasuredMindNode[] = collapsed
    ? []
    : node.children.map((child, idx) =>
        measureMindNodeBox(
          child,
          depth + 1,
          isRoot ? idx : paletteIdx,
          collapsedIds,
        ),
      );

  const vGap = depth === 0 ? MM_TOP_V_GAP : MM_SUB_V_GAP;
  let childrenBlockH = 0;
  for (let i = 0; i < measuredChildren.length; i += 1) {
    childrenBlockH += measuredChildren[i].subtreeHeight;
    if (i > 0) childrenBlockH += vGap;
  }

  return {
    node,
    depth,
    paletteIdx,
    labelLines: wrappedLabel.lines,
    noteLines: wrappedNote.lines,
    width,
    height,
    labelFontSize,
    labelLineHeight,
    noteLineHeight,
    toneWidth,
    collapsed,
    hiddenDescendantCount,
    children: measuredChildren,
    subtreeHeight: Math.max(height, childrenBlockH),
  };
}

export function buildMindMapLayout(
  data: MindMapData,
  layoutMode: MindMapLayoutMode,
  collapsedIds: Set<string>,
): { nodes: PlacedMindNode[]; edges: PlacedMindEdge[]; bounds: SvgBounds } {
  const rootMeasured = measureMindNodeBox(data.root, 0, 0, collapsedIds);

  // Reuse already-measured direct children in a single pass (side assignment is purely geometric)
  const measuredTopChildren = rootMeasured.children;
  let rightTop: MeasuredMindNode[];
  let leftTop: MeasuredMindNode[];

  if (layoutMode === "balanced" && measuredTopChildren.length >= 2) {
    let total = 0;
    for (let i = 0; i < measuredTopChildren.length; i += 1) {
      total += measuredTopChildren[i].subtreeHeight;
    }
    let bestSplit = Math.ceil(measuredTopChildren.length / 2);
    let bestDiff = Number.POSITIVE_INFINITY;
    let acc = 0;
    for (let i = 0; i < measuredTopChildren.length - 1; i += 1) {
      acc += measuredTopChildren[i].subtreeHeight;
      const diff = Math.abs(acc - (total - acc));
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSplit = i + 1;
      }
    }

    rightTop = measuredTopChildren.slice(0, bestSplit);
    leftTop = measuredTopChildren.slice(bestSplit);
  } else {
    rightTop = measuredTopChildren;
    leftTop = [];
  }

  const placedNodes: PlacedMindNode[] = [];
  const placedEdges: PlacedMindEdge[] = [];

  const rootX = -rootMeasured.width / 2;
  const rootY = -rootMeasured.height / 2;
  const rootPlaced: PlacedMindNode = {
    id: rootMeasured.node.id,
    node: rootMeasured.node,
    depth: 0,
    side: "root",
    palette: BRANCH_PALETTES[0],
    x: rootX,
    y: rootY,
    width: rootMeasured.width,
    height: rootMeasured.height,
    cy: 0,
    labelLines: rootMeasured.labelLines,
    noteLines: rootMeasured.noteLines,
    labelFontSize: rootMeasured.labelFontSize,
    labelLineHeight: rootMeasured.labelLineHeight,
    noteLineHeight: rootMeasured.noteLineHeight,
    toneWidth: rootMeasured.toneWidth,
    collapsed: false,
    hiddenDescendantCount: 0,
    hasChildren: measuredTopChildren.length > 0,
  };
  placedNodes.push(rootPlaced);

  const placeSubtree = (
    box: MeasuredMindNode,
    side: "left" | "right",
    anchorX: number,
    centerY: number,
    parentAnchor: { id: string; x: number; y: number; depth: number },
  ) => {
    const palette = BRANCH_PALETTES[box.paletteIdx % BRANCH_PALETTES.length];
    const x = side === "left" ? anchorX - box.width : anchorX;
    const y = centerY - box.height / 2;

    const placed: PlacedMindNode = {
      id: box.node.id,
      node: box.node,
      depth: box.depth,
      side,
      palette,
      x,
      y,
      width: box.width,
      height: box.height,
      cy: centerY,
      labelLines: box.labelLines,
      noteLines: box.noteLines,
      labelFontSize: box.labelFontSize,
      labelLineHeight: box.labelLineHeight,
      noteLineHeight: box.noteLineHeight,
      toneWidth: box.toneWidth,
      collapsed: box.collapsed,
      hiddenDescendantCount: box.hiddenDescendantCount,
      hasChildren: box.node.children.length > 0,
    };
    placedNodes.push(placed);

    const endX = side === "left" ? x + box.width : x;
    const endY = centerY;
    const midX = parentAnchor.x + (endX - parentAnchor.x) * 0.52;
    const path = `M ${parentAnchor.x.toFixed(1)} ${parentAnchor.y.toFixed(1)} C ${midX.toFixed(1)} ${parentAnchor.y.toFixed(1)}, ${midX.toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
    placedEdges.push({
      id: `me_${parentAnchor.id}_${box.node.id}`,
      fromId: parentAnchor.id,
      toId: box.node.id,
      path,
      stroke: palette.stroke,
      strokeWidth: parentAnchor.depth === 0 ? 2.2 : 1.6,
    });

    if (box.children.length === 0) return;

    const vGap = MM_SUB_V_GAP;
    let totalH = 0;
    for (let i = 0; i < box.children.length; i += 1) {
      totalH += box.children[i].subtreeHeight;
      if (i > 0) totalH += vGap;
    }

    const childAnchorX =
      side === "left" ? x - MM_BRANCH_H_GAP : x + box.width + MM_BRANCH_H_GAP;
    const outX = side === "left" ? x : x + box.width;

    let cursorY = centerY - totalH / 2;
    for (const child of box.children) {
      const childCenterY = cursorY + child.subtreeHeight / 2;
      placeSubtree(child, side, childAnchorX, childCenterY, {
        id: box.node.id,
        x: outX,
        y: centerY,
        depth: box.depth,
      });
      cursorY += child.subtreeHeight + vGap;
    }
  };

  const placeTopSide = (list: MeasuredMindNode[], side: "left" | "right") => {
    if (list.length === 0) return;
    let totalH = 0;
    for (let i = 0; i < list.length; i += 1) {
      totalH += list[i].subtreeHeight;
      if (i > 0) totalH += MM_TOP_V_GAP;
    }
    const anchorX =
      side === "right" ? rootX + rootMeasured.width + MM_ROOT_H_GAP : rootX - MM_ROOT_H_GAP;
    const rootOutX = side === "right" ? rootX + rootMeasured.width : rootX;

    let cursorY = -totalH / 2;
    for (const child of list) {
      const childCenterY = cursorY + child.subtreeHeight / 2;
      placeSubtree(child, side, anchorX, childCenterY, {
        id: rootMeasured.node.id,
        x: rootOutX,
        y: 0,
        depth: 0,
      });
      cursorY += child.subtreeHeight + MM_TOP_V_GAP;
    }
  };

  placeTopSide(rightTop, "right");
  placeTopSide(leftTop, "left");

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of placedNodes) {
    const extraLeft = n.side === "left" && n.hasChildren ? 28 : 4;
    const extraRight = n.side === "right" && n.hasChildren ? 28 : 4;
    if (n.x - extraLeft < minX) minX = n.x - extraLeft;
    if (n.y - 4 < minY) minY = n.y - 4;
    if (n.x + n.width + extraRight > maxX) maxX = n.x + n.width + extraRight;
    if (n.y + n.height + 4 > maxY) maxY = n.y + n.height + 4;
  }

  return {
    nodes: placedNodes,
    edges: placedEdges,
    bounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: -120, minY: -60, maxX: 120, maxY: 60 },
  };
}

interface MindMapRendererProps {
  artifact: VisualArtifact;
  data: MindMapData;
  mode: "inline" | "canvas";
  onOpenInCanvas?: (artifact: VisualArtifact) => void;
  onPromptAction?: (prompt: string) => void;
}

function MindMapRenderer({
  artifact,
  data,
  mode,
  onOpenInCanvas,
  onPromptAction,
}: MindMapRendererProps) {
  const [layoutMode, setLayoutMode] = useState<MindMapLayoutMode>("balanced");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Reset transient state when switching to a different artifact
  useEffect(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCollapsedIds(new Set());
    setSelectedNodeId(null);
    setShowSource(false);
    setCopiedPath(false);
  }, [artifact.id]);

  const layout = useMemo(
    () => buildMindMapLayout(data, layoutMode, collapsedIds),
    [data, layoutMode, collapsedIds],
  );

  const visibleNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const n of layout.nodes) set.add(n.id);
    return set;
  }, [layout.nodes]);

  const activeSelectedNodeId =
    selectedNodeId && visibleNodeIds.has(selectedNodeId) ? selectedNodeId : null;

  // Clear selection state when a collapsed ancestor hides the selected node
  useEffect(() => {
    if (selectedNodeId && !visibleNodeIds.has(selectedNodeId)) {
      setSelectedNodeId(null);
    }
  }, [selectedNodeId, visibleNodeIds]);

  const selectedChain = useMemo(
    () => (activeSelectedNodeId ? findAncestorChain(data.root, activeSelectedNodeId) : null),
    [data.root, activeSelectedNodeId],
  );

  const highlightedNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (selectedChain) {
      for (const n of selectedChain) set.add(n.id);
    }
    return set;
  }, [selectedChain]);

  const highlightedEdgeIds = useMemo(() => {
    const set = new Set<string>();
    if (selectedChain) {
      for (let i = 0; i < selectedChain.length - 1; i += 1) {
        set.add(`me_${selectedChain[i].id}_${selectedChain[i + 1].id}`);
      }
    }
    return set;
  }, [selectedChain]);

  const collapsibleLevel1Ids = useMemo(
    () => data.root.children.filter((c) => c.children.length > 0).map((c) => c.id),
    [data.root.children],
  );
  const anyCollapsed = collapsedIds.size > 0;

  const toggleNodeCollapse = (nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const handleToggleCollapseLevel2 = () => {
    if (anyCollapsed) {
      setCollapsedIds(new Set());
    } else {
      setCollapsedIds(new Set(collapsibleLevel1Ids));
    }
  };

  const selectedNode = selectedChain ? selectedChain[selectedChain.length - 1] : null;
  const selectedPathText = selectedChain ? selectedChain.map((n) => n.label).join(" › ") : "";

  const handleCopyPath = async () => {
    if (!selectedPathText) return;
    const ok = await copyToClipboard(selectedPathText);
    if (ok && mountedRef.current) {
      setCopiedPath(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopiedPath(false);
      }, 1500);
    }
  };

  const toolbarLeft = (
    <>
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-600 ring-1 ring-brand-100 ring-inset">
        <Network className="h-3 w-3" />
      </span>
      <span className="truncate font-semibold text-zinc-900" title={data.title}>
        {data.title}
      </span>
      <span className="shrink-0 rounded-md bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 tabular-nums">
        {data.nodeCount} 节点
      </span>
      {!artifact.closed && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-medium text-brand-700 ring-1 ring-brand-200/70 ring-inset">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          <span>生成中…</span>
        </span>
      )}
    </>
  );

  const toolbarRightExtra = (
    <>
      {/* Layout Switcher */}
      <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-white p-0.5 text-[10.5px] shadow-card">
        <button
          type="button"
          onClick={() => setLayoutMode("balanced")}
          title="双侧辐射布局"
          className={cn(
            "rounded-md px-1.5 py-0.5 font-medium transition",
            layoutMode === "balanced"
              ? "bg-zinc-900 text-white"
              : "text-zinc-500 hover:text-zinc-900",
          )}
        >
          辐射
        </button>
        <button
          type="button"
          onClick={() => setLayoutMode("right")}
          title="向右逻辑树布局"
          className={cn(
            "rounded-md px-1.5 py-0.5 font-medium transition",
            layoutMode === "right"
              ? "bg-zinc-900 text-white"
              : "text-zinc-500 hover:text-zinc-900",
          )}
        >
          逻辑树
        </button>
      </div>

      {collapsibleLevel1Ids.length > 0 && (
        <button
          type="button"
          onClick={handleToggleCollapseLevel2}
          title={anyCollapsed ? "展开全部节点" : "收起二级分支"}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:text-zinc-900"
        >
          {anyCollapsed ? <Expand className="h-3 w-3" /> : <Shrink className="h-3 w-3" />}
          <span className="hidden md:inline">{anyCollapsed ? "展开全部" : "收起二级"}</span>
        </button>
      )}
    </>
  );

  const floatingBar = selectedNode ? (
    <div className="absolute inset-x-3 bottom-3 z-20 flex justify-center pointer-events-none">
      <div className="pointer-events-auto flex max-w-full animate-pop-in flex-wrap items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-pop backdrop-blur-md">
        <span
          className="max-w-52 truncate font-medium text-zinc-800"
          title={selectedPathText}
        >
          {selectedNode.label}
        </span>
        <span className="h-3.5 w-px bg-zinc-200" />
        {onPromptAction && (
          <>
            <button
              type="button"
              onClick={() =>
                onPromptAction(
                  `请围绕思维导图《${data.title}》中的分支「${selectedPathText}」深入展开细节（拆解子步骤、关键设计点与边界条件），并用 \`\`\`mindmap 输出更新后的完整思维导图。`,
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
            >
              <Sparkles className="h-3 w-3" />
              <span>深入展开</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onPromptAction(
                  `请按思维导图《${data.title}》中的节点「${selectedPathText}」开始实施${selectedNode.note ? `（说明：${selectedNode.note}）` : ""}，先列出改动文件再逐步落实。`,
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
            >
              <Play className="h-3 w-3" />
              <span>按此实现</span>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => void handleCopyPath()}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
        >
          {copiedPath ? (
            <Check className="h-3 w-3 text-emerald-600" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
          <span>{copiedPath ? "已复制" : "复制路径"}</span>
        </button>
        <button
          type="button"
          onClick={() => setSelectedNodeId(null)}
          title="取消选中"
          className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  ) : null;

  return (
    <InteractiveSvgCanvas
      mode={mode}
      bounds={layout.bounds}
      autoFitKey={`${artifact.id}::${layoutMode}`}
      streaming={!artifact.closed}
      onBackgroundClick={() => setSelectedNodeId(null)}
      toolbarLeft={toolbarLeft}
      toolbarRightExtra={toolbarRightExtra}
      floatingBar={floatingBar}
      exportFileName={data.title}
      showSource={showSource}
      onToggleSource={() => setShowSource((prev) => !prev)}
      rawSource={artifact.raw}
      onOpenInCanvas={onOpenInCanvas ? () => onOpenInCanvas(artifact) : undefined}
    >
      {/* Edges */}
      <g>
        {layout.edges.map((edge) => {
          const isHighlighted = highlightedEdgeIds.has(edge.id);
          const dimmed = Boolean(activeSelectedNodeId && !isHighlighted);
          return (
            <path
              key={edge.id}
              d={edge.path}
              fill="none"
              stroke={isHighlighted ? "#d97757" : edge.stroke}
              strokeWidth={isHighlighted ? edge.strokeWidth + 1 : edge.strokeWidth}
              strokeOpacity={dimmed ? 0.28 : 0.85}
              strokeLinecap="round"
              style={{ transition: "stroke-opacity 160ms ease, stroke 160ms ease" }}
            />
          );
        })}
      </g>

      {/* Nodes */}
      <g>
        {layout.nodes.map((item) => {
          const isRoot = item.depth === 0;
          const isPrimary = item.depth === 1;
          const isSelected = activeSelectedNodeId === item.id;
          const isOnPath = highlightedNodeIds.has(item.id);
          const dimmed = Boolean(activeSelectedNodeId && !isOnPath);
          const toneMeta =
            item.node.tone && item.node.tone !== "default" ? TONE_STYLES[item.node.tone] : null;

          const fill = isRoot
            ? "#1c1b19"
            : isPrimary
              ? item.palette.softBg
              : toneMeta
                ? toneMeta.nodeBg
                : "#ffffff";
          const stroke = isSelected
            ? "#d97757"
            : isRoot
              ? "#3d3b37"
              : isPrimary
                ? item.palette.border
                : toneMeta
                  ? toneMeta.nodeBorder
                  : "#e5e4e0";
          const radius = isRoot ? 14 : isPrimary ? 11 : 9;
          const padX = isRoot ? 20 : isPrimary ? 14 : 11;
          const padY = isRoot ? 12 : isPrimary ? 9 : 7;
          const textStartX = item.x + padX + (isRoot ? 8 : isPrimary ? 6 : 12);
          const firstBaselineY = item.y + padY + item.labelFontSize * 0.86;
          const toneOnSeparateRow = Boolean(toneMeta && item.labelLines.length > 1);

          const collapseCx =
            item.side === "left" ? item.x - 11 : item.x + item.width + 11;
          const collapsePillWidth = item.collapsed
            ? Math.max(22, measureTextWidth(`+${item.hiddenDescendantCount}`, 9.5) + 10)
            : 16;

          return (
            <g
              key={item.id}
              data-visual-node={item.id}
              tabIndex={0}
              role="button"
              aria-label={item.node.note ? `${item.node.label}：${item.node.note}` : item.node.label}
              aria-pressed={isSelected}
              opacity={dimmed ? 0.56 : 1}
              style={{ cursor: "pointer", transition: "opacity 160ms ease" }}
              onClick={(event) => {
                event.stopPropagation();
                setSelectedNodeId((prev) => (prev === item.id ? null : item.id));
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  setSelectedNodeId((prev) => (prev === item.id ? null : item.id));
                } else if (event.key === "Escape" && isSelected) {
                  event.preventDefault();
                  event.stopPropagation();
                  setSelectedNodeId(null);
                }
              }}
            >
              {/* Selection outer halo */}
              {isSelected && (
                <rect
                  x={item.x - 3}
                  y={item.y - 3}
                  width={item.width + 6}
                  height={item.height + 6}
                  rx={radius + 2}
                  fill="none"
                  stroke="#d97757"
                  strokeOpacity={0.35}
                  strokeWidth={3}
                />
              )}

              {/* Card surface */}
              <rect
                x={item.x}
                y={item.y}
                width={item.width}
                height={item.height}
                rx={radius}
                fill={fill}
                stroke={stroke}
                strokeWidth={isSelected ? 2 : isPrimary ? 1.4 : 1.1}
              />

              {/* Left accent mark */}
              {isRoot ? (
                <rect
                  x={item.x + 11}
                  y={item.y + 10}
                  width={4}
                  height={Math.max(12, item.height - 20)}
                  rx={2}
                  fill="#d97757"
                />
              ) : isPrimary ? (
                <rect
                  x={item.x + 1.5}
                  y={item.y + 6}
                  width={3.5}
                  height={Math.max(12, item.height - 12)}
                  rx={1.75}
                  fill={item.palette.stroke}
                />
              ) : (
                <circle
                  cx={item.x + padX + 3.5}
                  cy={item.y + padY + item.labelFontSize * 0.55}
                  r={3}
                  fill={toneMeta ? toneMeta.text : item.palette.stroke}
                />
              )}

              {/* Label lines */}
              {item.labelLines.map((line, lIdx) => (
                <text
                  key={lIdx}
                  x={textStartX}
                  y={firstBaselineY + lIdx * item.labelLineHeight}
                  fontSize={item.labelFontSize}
                  fontWeight={isRoot ? 700 : isPrimary ? 600 : 500}
                  fill={isRoot ? "#ffffff" : isPrimary ? item.palette.text : "#292825"}
                >
                  {line}
                </text>
              ))}

              {/* Optional Tone Chip */}
              {toneMeta && (
                (() => {
                  const chipH = 16;
                  const chipX = toneOnSeparateRow
                    ? textStartX
                    : item.x + item.width - padX - item.toneWidth;
                  const chipY = toneOnSeparateRow
                    ? item.y + padY + item.labelLines.length * item.labelLineHeight + 2
                    : item.y + padY + (item.labelLineHeight - chipH) / 2;
                  return (
                    <g>
                      <rect
                        x={chipX}
                        y={chipY}
                        width={item.toneWidth}
                        height={chipH}
                        rx={5}
                        fill={isRoot ? "rgba(255,255,255,0.14)" : toneMeta.bg}
                        stroke={isRoot ? "rgba(255,255,255,0.22)" : toneMeta.border}
                        strokeWidth={0.9}
                      />
                      <text
                        x={chipX + item.toneWidth / 2}
                        y={chipY + 11.2}
                        textAnchor="middle"
                        fontSize={9.5}
                        fontWeight={600}
                        fill={isRoot ? "#faf9f7" : toneMeta.text}
                      >
                        {toneMeta.label}
                      </text>
                    </g>
                  );
                })()
              )}

              {/* Optional Note Sub-label */}
              {item.noteLines.map((noteLine, nIdx) => {
                const noteTop =
                  item.y +
                  padY +
                  item.labelLines.length * item.labelLineHeight +
                  (toneOnSeparateRow ? 20 : 0) +
                  4;
                return (
                  <text
                    key={nIdx}
                    x={textStartX}
                    y={noteTop + (nIdx + 1) * item.noteLineHeight - 3}
                    fontSize={10.5}
                    fill={isRoot ? "#d5d3cd" : "#706e68"}
                  >
                    {noteLine}
                  </text>
                );
              })}

              {/* Collapse / Expand Pill */}
              {!isRoot && item.hasChildren && (
                <g
                  data-visual-collapse={item.id}
                  tabIndex={0}
                  role="button"
                  aria-label={item.collapsed ? `展开 ${item.node.label}` : `折叠 ${item.node.label}`}
                  aria-expanded={!item.collapsed}
                  style={{ cursor: "pointer" }}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleNodeCollapse(item.id);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      event.stopPropagation();
                      toggleNodeCollapse(item.id);
                    }
                  }}
                >
                  <rect
                    x={collapseCx - collapsePillWidth / 2}
                    y={item.cy - 8}
                    width={collapsePillWidth}
                    height={16}
                    rx={8}
                    fill={item.collapsed ? item.palette.stroke : "#ffffff"}
                    stroke={item.palette.stroke}
                    strokeWidth={1.2}
                  />
                  <text
                    x={collapseCx}
                    y={item.cy + 3.2}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={700}
                    fill={item.collapsed ? "#ffffff" : item.palette.text}
                  >
                    {item.collapsed ? `+${item.hiddenDescendantCount}` : "−"}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </g>
    </InteractiveSvgCanvas>
  );
}

// ---------------------------------------------------------------------------
// 2. Flowchart Layered Topological Layout & Interactive SVG Renderer
// ---------------------------------------------------------------------------

interface PlacedFlowNode {
  node: FlowchartNode;
  rank: number;
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  labelLines: string[];
  lineHeight: number;
}

interface PlacedFlowEdge {
  edge: FlowchartEdge;
  path: string;
  labelX: number;
  labelY: number;
  labelWidth: number;
  isBackEdge: boolean;
}

interface PlacedFlowGroup {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const FLOW_RANK_GAP_LR = 76;
const FLOW_NODE_GAP_LR = 26;
const FLOW_RANK_GAP_TD = 66;
const FLOW_NODE_GAP_TD = 32;

function buildFlowchartLayout(
  data: FlowchartData,
  direction: "LR" | "TD",
): {
  nodes: PlacedFlowNode[];
  edges: PlacedFlowEdge[];
  groups: PlacedFlowGroup[];
  bounds: SvgBounds;
} {
  const nodeIndex = new Map<string, number>();
  data.nodes.forEach((n, idx) => nodeIndex.set(n.id, idx));

  const outMap = new Map<string, FlowchartEdge[]>();
  const inCount = new Map<string, number>();
  for (const n of data.nodes) {
    outMap.set(n.id, []);
    inCount.set(n.id, 0);
  }
  for (const e of data.edges) {
    if (!nodeIndex.has(e.from) || !nodeIndex.has(e.to)) continue;
    if (e.from === e.to) continue;
    outMap.get(e.from)!.push(e);
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
  }

  // Step 1: Identify back-edges via DFS so cycles never loop infinitely
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const backEdgeIds = new Set<string>();

  const dfs = (id: string) => {
    visited.add(id);
    onStack.add(id);
    for (const edge of outMap.get(id) ?? []) {
      if (!visited.has(edge.to)) {
        dfs(edge.to);
      } else if (onStack.has(edge.to)) {
        backEdgeIds.add(edge.id);
      }
    }
    onStack.delete(id);
  };

  // Start DFS from natural roots first, then any remaining cycle components
  for (const n of data.nodes) {
    if ((inCount.get(n.id) ?? 0) === 0 && !visited.has(n.id)) {
      dfs(n.id);
    }
  }
  for (const n of data.nodes) {
    if (!visited.has(n.id)) {
      dfs(n.id);
    }
  }

  // Step 2: Longest-path topological rank assignment on DAG (forward edges only)
  const forwardOut = new Map<string, string[]>();
  const forwardInDeg = new Map<string, number>();
  for (const n of data.nodes) {
    forwardOut.set(n.id, []);
    forwardInDeg.set(n.id, 0);
  }
  for (const e of data.edges) {
    if (e.from === e.to || backEdgeIds.has(e.id)) continue;
    if (!nodeIndex.has(e.from) || !nodeIndex.has(e.to)) continue;
    forwardOut.get(e.from)!.push(e.to);
    forwardInDeg.set(e.to, (forwardInDeg.get(e.to) ?? 0) + 1);
  }

  const rankMap = new Map<string, number>();
  const queue: string[] = [];
  for (const n of data.nodes) {
    if ((forwardInDeg.get(n.id) ?? 0) === 0) {
      rankMap.set(n.id, 0);
      queue.push(n.id);
    }
  }

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const currRank = rankMap.get(curr) ?? 0;
    for (const nextId of forwardOut.get(curr) ?? []) {
      const candidateRank = currRank + 1;
      if (candidateRank > (rankMap.get(nextId) ?? 0)) {
        rankMap.set(nextId, candidateRank);
      }
      const rem = (forwardInDeg.get(nextId) ?? 1) - 1;
      forwardInDeg.set(nextId, rem);
      if (rem === 0) {
        queue.push(nextId);
      }
    }
  }
  for (const n of data.nodes) {
    if (!rankMap.has(n.id)) rankMap.set(n.id, 0);
  }

  // Step 3: Measure every node accurately according to its shape
  const measuredMap = new Map<
    string,
    { width: number; height: number; labelLines: string[]; lineHeight: number }
  >();
  for (const n of data.nodes) {
    const fontSize = 12;
    const lineHeight = 17;
    const maxW = n.shape === "diamond" ? 136 : 176;
    const wrapped = wrapTextLines(n.label, maxW, fontSize, 3);
    const toneExtra = n.tone && n.tone !== "default" ? 18 : 0;

    let width = Math.max(92, wrapped.maxLineWidth + 28);
    let height = Math.max(40, wrapped.lines.length * lineHeight + 18 + toneExtra);

    if (n.shape === "diamond") {
      width = Math.max(122, Math.ceil(width * 1.36));
      height = Math.max(66, Math.ceil(height * 1.44));
    } else if (n.shape === "db") {
      width = Math.max(108, width + 8);
      height = Math.max(54, height + 16);
    } else if (n.shape === "pill") {
      width = Math.max(96, width + 14);
    }

    measuredMap.set(n.id, {
      width,
      height,
      labelLines: wrapped.lines,
      lineHeight,
    });
  }

  // Step 4: Group nodes by rank & order gently by predecessor barycenter + group affinity
  const ranks = new Map<number, FlowchartNode[]>();
  let maxRank = 0;
  for (const n of data.nodes) {
    const r = rankMap.get(n.id) ?? 0;
    if (r > maxRank) maxRank = r;
    const bucket = ranks.get(r);
    if (bucket) bucket.push(n);
    else ranks.set(r, [n]);
  }

  const orderInRank = new Map<string, number>();
  const forwardPreds = new Map<string, string[]>();
  for (const n of data.nodes) forwardPreds.set(n.id, []);
  for (const e of data.edges) {
    if (e.from === e.to || backEdgeIds.has(e.id)) continue;
    if (forwardPreds.has(e.to)) forwardPreds.get(e.to)!.push(e.from);
  }

  for (let r = 0; r <= maxRank; r += 1) {
    const bucket = ranks.get(r);
    if (!bucket) continue;
    if (r > 0) {
      bucket.sort((a, b) => {
        const avgPred = (id: string) => {
          const preds = forwardPreds.get(id) ?? [];
          if (preds.length === 0) return nodeIndex.get(id) ?? 0;
          const sum = preds.reduce((acc, p) => acc + (orderInRank.get(p) ?? 0), 0);
          return sum / preds.length;
        };
        const diff = avgPred(a.id) - avgPred(b.id);
        if (Math.abs(diff) > 0.01) return diff;
        return (nodeIndex.get(a.id) ?? 0) - (nodeIndex.get(b.id) ?? 0);
      });
    }
    bucket.forEach((n, idx) => orderInRank.set(n.id, idx));
  }

  // Step 5: Assign (x, y) coordinates along LR or TD axis
  const placedMap = new Map<string, PlacedFlowNode>();
  const placedNodes: PlacedFlowNode[] = [];

  if (direction === "LR") {
    let cursorX = 0;
    for (let r = 0; r <= maxRank; r += 1) {
      const bucket = ranks.get(r);
      if (!bucket || bucket.length === 0) continue;
      const colWidth = Math.max(...bucket.map((n) => measuredMap.get(n.id)!.width));
      const totalH =
        bucket.reduce((acc, n) => acc + measuredMap.get(n.id)!.height, 0) +
        FLOW_NODE_GAP_LR * (bucket.length - 1);

      let cursorY = -totalH / 2;
      for (const n of bucket) {
        const m = measuredMap.get(n.id)!;
        const x = cursorX + (colWidth - m.width) / 2;
        const y = cursorY;
        const placed: PlacedFlowNode = {
          node: n,
          rank: r,
          x,
          y,
          width: m.width,
          height: m.height,
          cx: x + m.width / 2,
          cy: y + m.height / 2,
          labelLines: m.labelLines,
          lineHeight: m.lineHeight,
        };
        placedMap.set(n.id, placed);
        placedNodes.push(placed);
        cursorY += m.height + FLOW_NODE_GAP_LR;
      }
      cursorX += colWidth + FLOW_RANK_GAP_LR;
    }
  } else {
    let cursorY = 0;
    for (let r = 0; r <= maxRank; r += 1) {
      const bucket = ranks.get(r);
      if (!bucket || bucket.length === 0) continue;
      const rowHeight = Math.max(...bucket.map((n) => measuredMap.get(n.id)!.height));
      const totalW =
        bucket.reduce((acc, n) => acc + measuredMap.get(n.id)!.width, 0) +
        FLOW_NODE_GAP_TD * (bucket.length - 1);

      let cursorX = -totalW / 2;
      for (const n of bucket) {
        const m = measuredMap.get(n.id)!;
        const x = cursorX;
        const y = cursorY + (rowHeight - m.height) / 2;
        const placed: PlacedFlowNode = {
          node: n,
          rank: r,
          x,
          y,
          width: m.width,
          height: m.height,
          cx: x + m.width / 2,
          cy: y + m.height / 2,
          labelLines: m.labelLines,
          lineHeight: m.lineHeight,
        };
        placedMap.set(n.id, placed);
        placedNodes.push(placed);
        cursorX += m.width + FLOW_NODE_GAP_TD;
      }
      cursorY += rowHeight + FLOW_RANK_GAP_TD;
    }
  }

  // Step 6: Compute subgraph soft group frames
  const groupBoundsMap = new Map<string, SvgBounds>();
  for (const p of placedNodes) {
    const g = p.node.group;
    if (!g) continue;
    const prev = groupBoundsMap.get(g);
    if (!prev) {
      groupBoundsMap.set(g, {
        minX: p.x,
        minY: p.y,
        maxX: p.x + p.width,
        maxY: p.y + p.height,
      });
    } else {
      prev.minX = Math.min(prev.minX, p.x);
      prev.minY = Math.min(prev.minY, p.y);
      prev.maxX = Math.max(prev.maxX, p.x + p.width);
      prev.maxY = Math.max(prev.maxY, p.y + p.height);
    }
  }

  const placedGroups: PlacedFlowGroup[] = Array.from(groupBoundsMap.entries()).map(([name, b]) => {
    const padX = 20;
    const padTop = 32;
    const padBottom = 18;
    const minLabelWidth = measureTextWidth(name, 10.5) + 32;
    const width = Math.max(minLabelWidth, b.maxX - b.minX + padX * 2);
    return {
      name,
      x: b.minX - padX,
      y: b.minY - padTop,
      width,
      height: b.maxY - b.minY + padTop + padBottom,
    };
  });

  // Compute node+group extent before routing back-edges cleanly around the perimeter
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of placedNodes) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.width);
    maxY = Math.max(maxY, p.y + p.height);
  }
  for (const g of placedGroups) {
    minX = Math.min(minX, g.x);
    minY = Math.min(minY, g.y);
    maxX = Math.max(maxX, g.x + g.width);
    maxY = Math.max(maxY, g.y + g.height);
  }

  // Step 7: Route edges cleanly (forward curves, parallel offsets, cycle back-edges, self-loops)
  const pairCount = new Map<string, number>();
  const pairSeen = new Map<string, number>();
  for (const e of data.edges) {
    const key = `${e.from}::${e.to}`;
    pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
  }

  const placedEdges: PlacedFlowEdge[] = [];
  let backEdgeCounter = 0;

  for (const e of data.edges) {
    const src = placedMap.get(e.from);
    const dst = placedMap.get(e.to);
    if (!src || !dst) continue;

    const labelWidth = e.label ? measureTextWidth(e.label, 10) + 14 : 0;

    if (e.from === e.to) {
      // Self-loop arc above node
      const startX = src.cx + 12;
      const startY = src.y;
      const endX = src.cx - 12;
      const endY = src.y;
      const topY = src.y - 42;
      const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${(startX + 26).toFixed(1)} ${topY.toFixed(1)}, ${(endX - 26).toFixed(1)} ${topY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
      minY = Math.min(minY, topY - 12);
      placedEdges.push({
        edge: e,
        path,
        labelX: src.cx,
        labelY: topY + 6,
        labelWidth,
        isBackEdge: true,
      });
      continue;
    }

    const pairKey = `${e.from}::${e.to}`;
    const totalParallel = pairCount.get(pairKey) ?? 1;
    const parallelIdx = pairSeen.get(pairKey) ?? 0;
    pairSeen.set(pairKey, parallelIdx + 1);
    const parallelOffset = (parallelIdx - (totalParallel - 1) / 2) * 24;

    const isBackEdge = backEdgeIds.has(e.id) || dst.rank <= src.rank;

    if (isBackEdge) {
      const slot = backEdgeCounter++;
      if (direction === "LR") {
        const startX = src.cx;
        const startY = src.y;
        const endX = dst.cx;
        const endY = dst.y;
        const arcY = Math.min(minY, startY, endY) - 34 - slot * 24;
        const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${startX.toFixed(1)} ${arcY.toFixed(1)}, ${endX.toFixed(1)} ${arcY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
        minY = Math.min(minY, arcY - 14);
        placedEdges.push({
          edge: e,
          path,
          labelX: (startX + endX) / 2,
          labelY: arcY + 10,
          labelWidth,
          isBackEdge: true,
        });
      } else {
        const startX = src.x + src.width;
        const startY = src.cy;
        const endX = dst.x + dst.width;
        const endY = dst.cy;
        const arcX = Math.max(maxX, startX, endX) + 38 + slot * 26;
        const path = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${arcX.toFixed(1)} ${startY.toFixed(1)}, ${arcX.toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
        maxX = Math.max(maxX, arcX + labelWidth / 2 + 12);
        placedEdges.push({
          edge: e,
          path,
          labelX: arcX - 8,
          labelY: (startY + endY) / 2,
          labelWidth,
          isBackEdge: true,
        });
      }
      continue;
    }

    // Standard forward Bezier edge
    if (direction === "LR") {
      const x1 = src.x + src.width;
      const y1 = src.cy + parallelOffset * 0.35;
      const x2 = dst.x;
      const y2 = dst.cy + parallelOffset * 0.35;
      const dx = Math.max(32, (x2 - x1) * 0.5);
      const c1x = x1 + dx;
      const c1y = y1 + parallelOffset;
      const c2x = x2 - dx;
      const c2y = y2 + parallelOffset;
      const path = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      // Exact cubic Bezier midpoint at t = 0.5
      const labelX = 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2;
      const labelY = 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2;
      placedEdges.push({ edge: e, path, labelX, labelY, labelWidth, isBackEdge: false });
    } else {
      const x1 = src.cx + parallelOffset * 0.35;
      const y1 = src.y + src.height;
      const x2 = dst.cx + parallelOffset * 0.35;
      const y2 = dst.y;
      const dy = Math.max(28, (y2 - y1) * 0.5);
      const c1x = x1 + parallelOffset;
      const c1y = y1 + dy;
      const c2x = x2 + parallelOffset;
      const c2y = y2 - dy;
      const path = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      const labelX = 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2;
      const labelY = 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2;
      placedEdges.push({ edge: e, path, labelX, labelY, labelWidth, isBackEdge: false });
    }
  }

  return {
    nodes: placedNodes,
    edges: placedEdges,
    groups: placedGroups,
    bounds: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: -120, minY: -60, maxX: 120, maxY: 60 },
  };
}

function renderFlowNodeShape(
  item: PlacedFlowNode,
  fill: string,
  stroke: string,
  strokeWidth: number,
) {
  const { x, y, width: w, height: h, cx, cy } = item;
  switch (item.node.shape) {
    case "diamond": {
      const points = `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`;
      return <polygon points={points} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />;
    }
    case "pill":
      return (
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={h / 2}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case "round":
      return (
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={14}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case "db": {
      const ry = 7;
      const rx = w / 2;
      const bodyTop = y + ry;
      const bodyBottom = y + h - ry;
      const bodyPath = [
        `M ${x} ${bodyTop}`,
        `L ${x} ${bodyBottom}`,
        `A ${rx} ${ry} 0 0 0 ${x + w} ${bodyBottom}`,
        `L ${x + w} ${bodyTop}`,
        `Z`,
      ].join(" ");
      return (
        <g>
          <path d={bodyPath} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
          <ellipse cx={cx} cy={bodyTop} rx={rx} ry={ry} fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
        </g>
      );
    }
    case "rect":
    default:
      return (
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={8}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
  }
}

interface FlowchartRendererProps {
  artifact: VisualArtifact;
  data: FlowchartData;
  mode: "inline" | "canvas";
  onOpenInCanvas?: (artifact: VisualArtifact) => void;
  onPromptAction?: (prompt: string) => void;
}

function FlowchartRenderer({
  artifact,
  data,
  mode,
  onOpenInCanvas,
  onPromptAction,
}: FlowchartRendererProps) {
  const [directionOverride, setDirectionOverride] = useState<"LR" | "TD" | null>(null);
  const direction = directionOverride ?? data.direction;
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copiedNode, setCopiedNode] = useState(false);

  const markerSeed = useId().replace(/:/g, "");
  const arrowNormalId = `flow-arrow-${markerSeed}`;
  const arrowActiveId = `flow-arrow-active-${markerSeed}`;

  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setDirectionOverride(null);
    setSelectedNodeId(null);
    setShowSource(false);
    setCopiedNode(false);
  }, [artifact.id]);

  const layout = useMemo(
    () => buildFlowchartLayout(data, direction),
    [data, direction],
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? data.nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [data.nodes, selectedNodeId],
  );

  const connectedNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (!selectedNodeId) return set;
    set.add(selectedNodeId);
    for (const e of data.edges) {
      if (e.from === selectedNodeId) set.add(e.to);
      if (e.to === selectedNodeId) set.add(e.from);
    }
    return set;
  }, [data.edges, selectedNodeId]);

  const handleCopyNode = async () => {
    if (!selectedNode) return;
    const text = selectedNode.group
      ? `${selectedNode.group} / ${selectedNode.label}`
      : selectedNode.label;
    const ok = await copyToClipboard(text);
    if (ok && mountedRef.current) {
      setCopiedNode(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopiedNode(false);
      }, 1500);
    }
  };

  const toolbarLeft = (
    <>
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-600 ring-1 ring-brand-100 ring-inset">
        <GitFork className="h-3 w-3" />
      </span>
      <span className="truncate font-semibold text-zinc-900" title={data.title}>
        {data.title}
      </span>
      <span className="shrink-0 rounded-md bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 tabular-nums">
        {data.nodes.length} 步 · {data.edges.length} 连线
      </span>
      {!artifact.closed && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-medium text-brand-700 ring-1 ring-brand-200/70 ring-inset">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          <span>生成中…</span>
        </span>
      )}
    </>
  );

  const toolbarRightExtra = (
    <div className="inline-flex items-center rounded-lg border border-zinc-200/80 bg-white p-0.5 text-[10.5px] shadow-card">
      <button
        type="button"
        onClick={() => setDirectionOverride("LR")}
        title="从左到右排列 (LR)"
        className={cn(
          "rounded-md px-1.5 py-0.5 font-medium transition",
          direction === "LR" ? "bg-zinc-900 text-white" : "text-zinc-500 hover:text-zinc-900",
        )}
      >
        横向
      </button>
      <button
        type="button"
        onClick={() => setDirectionOverride("TD")}
        title="从上到下排列 (TD)"
        className={cn(
          "rounded-md px-1.5 py-0.5 font-medium transition",
          direction === "TD" ? "bg-zinc-900 text-white" : "text-zinc-500 hover:text-zinc-900",
        )}
      >
        纵向
      </button>
    </div>
  );

  const floatingBar = selectedNode ? (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
      <div className="pointer-events-auto flex max-w-full animate-pop-in flex-wrap items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-white/95 px-2.5 py-1.5 text-[11px] shadow-pop backdrop-blur-md">
        <span className="max-w-52 truncate font-medium text-zinc-800" title={selectedNode.label}>
          {selectedNode.group ? `${selectedNode.group} · ${selectedNode.label}` : selectedNode.label}
        </span>
        <span className="h-3.5 w-px bg-zinc-200" />
        {onPromptAction && (
          <>
            <button
              type="button"
              onClick={() =>
                onPromptAction(
                  `请细化流程图《${data.title}》中的步骤「${selectedNode.label}」，拆解具体执行逻辑、关键接口与异常处理，并用 \`\`\`flowchart 输出细化后的子流程。`,
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
            >
              <Sparkles className="h-3 w-3" />
              <span>细化此步骤</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onPromptAction(
                  `请分析流程图《${data.title}》中「${selectedNode.label}」节点可能面临的边界情况、故障模式与性能风险，并给出防错建议。`,
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
            >
              <AlertTriangle className="h-3 w-3 text-amber-600" />
              <span>分析风险</span>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => void handleCopyNode()}
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
        >
          {copiedNode ? (
            <Check className="h-3 w-3 text-emerald-600" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
          <span>{copiedNode ? "已复制" : "复制"}</span>
        </button>
        <button
          type="button"
          onClick={() => setSelectedNodeId(null)}
          title="取消选中"
          className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  ) : null;

  const defs = (
    <>
      <marker
        id={arrowNormalId}
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="6.5"
        markerHeight="6.5"
        orient="auto-start-reverse"
      >
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#9b9992" />
      </marker>
      <marker
        id={arrowActiveId}
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="6.5"
        markerHeight="6.5"
        orient="auto-start-reverse"
      >
        <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="#d97757" />
      </marker>
    </>
  );

  return (
    <InteractiveSvgCanvas
      mode={mode}
      bounds={layout.bounds}
      autoFitKey={`${artifact.id}::${direction}`}
      streaming={!artifact.closed}
      onBackgroundClick={() => setSelectedNodeId(null)}
      defs={defs}
      toolbarLeft={toolbarLeft}
      toolbarRightExtra={toolbarRightExtra}
      floatingBar={floatingBar}
      exportFileName={data.title}
      showSource={showSource}
      onToggleSource={() => setShowSource((prev) => !prev)}
      rawSource={artifact.raw}
      onOpenInCanvas={onOpenInCanvas ? () => onOpenInCanvas(artifact) : undefined}
    >
      {/* Subgraph Group Frames */}
      <g>
        {layout.groups.map((grp) => (
          <g key={grp.name}>
            <rect
              x={grp.x}
              y={grp.y}
              width={grp.width}
              height={grp.height}
              rx={14}
              fill="#f3f2ef"
              fillOpacity={0.62}
              stroke="#d5d3cd"
              strokeWidth={1.1}
              strokeDasharray="5 4"
            />
            <text
              x={grp.x + 12}
              y={grp.y + 18}
              fontSize={10.5}
              fontWeight={600}
              fill="#706e68"
            >
              {grp.name}
            </text>
          </g>
        ))}
      </g>

      {/* Curved Edges & Label Pills */}
      <g>
        {layout.edges.map((item) => {
          const isConnected = Boolean(
            selectedNodeId && (item.edge.from === selectedNodeId || item.edge.to === selectedNodeId),
          );
          const dimmed = Boolean(selectedNodeId && !isConnected);
          return (
            <g
              key={item.edge.id}
              opacity={dimmed ? 0.25 : 1}
              style={{ transition: "opacity 160ms ease" }}
            >
              <path
                d={item.path}
                fill="none"
                stroke={isConnected ? "#d97757" : "#9b9992"}
                strokeWidth={isConnected ? 2.2 : 1.5}
                strokeDasharray={item.edge.dashed || item.isBackEdge ? "5 4" : undefined}
                markerEnd={`url(#${isConnected ? arrowActiveId : arrowNormalId})`}
              />
              {item.edge.label && (
                <g>
                  <rect
                    x={item.labelX - item.labelWidth / 2}
                    y={item.labelY - 9.5}
                    width={item.labelWidth}
                    height={19}
                    rx={6}
                    fill="#ffffff"
                    stroke={isConnected ? "#f3ccbd" : "#e5e4e0"}
                    strokeWidth={1}
                  />
                  <text
                    x={item.labelX}
                    y={item.labelY + 3.5}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={500}
                    fill={isConnected ? "#ad5133" : "#52504b"}
                  >
                    {item.edge.label}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </g>

      {/* Flowchart Nodes */}
      <g>
        {layout.nodes.map((item) => {
          const isSelected = selectedNodeId === item.node.id;
          const isConnected = connectedNodeIds.has(item.node.id);
          const dimmed = Boolean(selectedNodeId && !isConnected);
          const toneMeta =
            item.node.tone && item.node.tone !== "default" ? TONE_STYLES[item.node.tone] : null;

          const fill = toneMeta
            ? toneMeta.nodeBg
            : item.node.shape === "diamond"
              ? "#fdf8ef"
              : item.node.shape === "pill"
                ? "#f3f2ef"
                : "#ffffff";
          const stroke = isSelected
            ? "#d97757"
            : toneMeta
              ? toneMeta.nodeBorder
              : item.node.shape === "diamond"
                ? "#e7c98f"
                : "#d5d3cd";
          const textColor = toneMeta ? toneMeta.text : "#1c1b19";
          const totalTextH = item.labelLines.length * item.lineHeight;
          const toneOffset = toneMeta ? 8 : 0;
          const dbTopShift = item.node.shape === "db" ? 5 : 0;
          const startBaselineY =
            item.cy - totalTextH / 2 + item.lineHeight * 0.78 - toneOffset + dbTopShift;

          return (
            <g
              key={item.node.id}
              data-visual-node={item.node.id}
              tabIndex={0}
              role="button"
              aria-label={item.node.group ? `${item.node.group}：${item.node.label}` : item.node.label}
              aria-pressed={isSelected}
              opacity={dimmed ? 0.5 : 1}
              style={{ cursor: "pointer", transition: "opacity 160ms ease" }}
              onClick={(event) => {
                event.stopPropagation();
                setSelectedNodeId((prev) => (prev === item.node.id ? null : item.node.id));
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  setSelectedNodeId((prev) => (prev === item.node.id ? null : item.node.id));
                } else if (event.key === "Escape" && isSelected) {
                  event.preventDefault();
                  event.stopPropagation();
                  setSelectedNodeId(null);
                }
              }}
            >
              {isSelected &&
                (item.node.shape === "diamond" ? (
                  <polygon
                    points={`${item.cx},${item.y - 4} ${item.x + item.width + 5},${item.cy} ${item.cx},${item.y + item.height + 4} ${item.x - 5},${item.cy}`}
                    fill="none"
                    stroke="#d97757"
                    strokeOpacity={0.35}
                    strokeWidth={3}
                    strokeLinejoin="round"
                  />
                ) : (
                  <rect
                    x={item.x - 3}
                    y={item.y - 3}
                    width={item.width + 6}
                    height={item.height + 6}
                    rx={item.node.shape === "pill" ? item.height / 2 + 3 : 12}
                    fill="none"
                    stroke="#d97757"
                    strokeOpacity={0.35}
                    strokeWidth={3}
                  />
                ))}
              {renderFlowNodeShape(item, fill, stroke, isSelected ? 2 : 1.3)}

              {item.labelLines.map((line, lIdx) => (
                <text
                  key={lIdx}
                  x={item.cx}
                  y={startBaselineY + lIdx * item.lineHeight}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={600}
                  fill={textColor}
                >
                  {line}
                </text>
              ))}

              {toneMeta && (
                (() => {
                  const chipW = measureTextWidth(toneMeta.label, 9) + 12;
                  const chipY =
                    item.node.shape === "diamond"
                      ? item.y + item.height - 9
                      : item.y + item.height - 20;
                  return (
                    <g>
                      <rect
                        x={item.cx - chipW / 2}
                        y={chipY}
                        width={chipW}
                        height={14}
                        rx={4}
                        fill={toneMeta.bg}
                        stroke={toneMeta.border}
                        strokeWidth={0.8}
                      />
                      <text
                        x={item.cx}
                        y={chipY + 10}
                        textAnchor="middle"
                        fontSize={9}
                        fontWeight={600}
                        fill={toneMeta.text}
                      >
                        {toneMeta.label}
                      </text>
                    </g>
                  );
                })()
              )}
            </g>
          );
        })}
      </g>
    </InteractiveSvgCanvas>
  );
}

// ---------------------------------------------------------------------------
// 3. Editorial Scheme Comparison Cards Renderer
// ---------------------------------------------------------------------------

interface CompareRendererProps {
  artifact: VisualArtifact;
  data: CompareData;
  mode: "inline" | "canvas";
  onOpenInCanvas?: (artifact: VisualArtifact) => void;
  onPromptAction?: (prompt: string) => void;
}

function CompareRenderer({
  artifact,
  data,
  mode,
  onOpenInCanvas,
  onPromptAction,
}: CompareRendererProps) {
  const [showSource, setShowSource] = useState(false);
  const [copiedSource, setCopiedSource] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setShowSource(false);
    setCopiedSource(false);
  }, [artifact.id]);

  const handleCopySource = async () => {
    const ok = await copyToClipboard(artifact.raw);
    if (ok && mountedRef.current) {
      setCopiedSource(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopiedSource(false);
      }, 1500);
    }
  };

  const handleAdoptOption = (option: CompareOption) => {
    if (!onPromptAction) return;
    onPromptAction(
      `我决定采纳《${data.title}》中的「${option.title}」方案${option.subtitle ? `（${option.subtitle}）` : ""}。请基于此方案输出详细实现步骤并开始推进。`,
    );
  };

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden bg-white",
        mode === "inline"
          ? "animate-fade-in my-3 rounded-2xl border border-zinc-200/85 shadow-card"
          : "min-h-0 flex-1",
      )}
    >
      {/* Header Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-200/70 bg-zinc-50/75 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-brand-50 text-brand-600 ring-1 ring-brand-100 ring-inset">
            <Scale className="h-3 w-3" />
          </span>
          <span className="truncate font-semibold text-zinc-900" title={data.title}>
            {data.title}
          </span>
          <span className="shrink-0 rounded-md bg-zinc-200/60 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 tabular-nums">
            {data.options.length} 套方案
          </span>
          {!artifact.closed && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-medium text-brand-700 ring-1 ring-brand-200/70 ring-inset">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              <span>生成中…</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowSource((prev) => !prev)}
            title={showSource ? "切换回对比卡片" : "查看原始源码"}
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition",
              showSource
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : "border-zinc-200/80 bg-white text-zinc-600 shadow-card hover:border-zinc-300 hover:text-zinc-900",
            )}
          >
            {showSource ? <Columns2 className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
            <span>{showSource ? "卡片" : "源码"}</span>
          </button>

          {mode === "inline" && onOpenInCanvas && (
            <button
              type="button"
              onClick={() => onOpenInCanvas(artifact)}
              title="在右侧图谱画布查看"
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-zinc-800"
            >
              <Maximize2 className="h-3 w-3" />
              <span>在画布查看</span>
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {showSource ? (
        <div
          className={cn(
            "animate-fade-in relative overflow-auto bg-zinc-50/70 p-3.5",
            mode === "inline" ? "max-h-[400px]" : "min-h-0 flex-1",
          )}
        >
          <button
            type="button"
            onClick={() => void handleCopySource()}
            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-lg border border-zinc-200/80 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:text-zinc-900"
          >
            {copiedSource ? (
              <Check className="h-3 w-3 text-emerald-600" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copiedSource ? "已复制" : "复制源码"}</span>
          </button>
          <pre className="pr-20 font-mono text-[11.5px] leading-relaxed text-zinc-700 whitespace-pre-wrap">
            {artifact.raw}
          </pre>
        </div>
      ) : (
        <div
          className={cn(
            "@container bg-zinc-50/50 p-3.5",
            mode === "canvas" && "min-h-0 flex-1 overflow-y-auto",
          )}
        >
          <div
            className={cn(
              "grid gap-3",
              data.options.length === 1
                ? "grid-cols-1"
                : mode === "canvas" && data.options.length >= 3
                  ? "grid-cols-1 @[540px]:grid-cols-2 @[820px]:grid-cols-3"
                  : "grid-cols-1 @[520px]:grid-cols-2",
            )}
          >
            {data.options.map((option) => (
              <div
                key={option.id}
                className={cn(
                  "flex flex-col justify-between rounded-xl border bg-white p-3.5 shadow-card transition",
                  option.recommended
                    ? "border-brand-300/90 ring-1 ring-brand-200/60"
                    : "border-zinc-200/85 hover:border-zinc-300",
                )}
              >
                <div className="space-y-3">
                  {/* Option Title + Badge */}
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="text-[13px] font-semibold leading-snug text-zinc-900">
                        {option.title}
                      </h4>
                      {(option.recommended || option.badge) && (
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                            option.recommended
                              ? "bg-brand-50 text-brand-700 ring-1 ring-brand-200/80 ring-inset"
                              : "bg-zinc-100 text-zinc-600",
                          )}
                        >
                          {option.badge ?? "推荐"}
                        </span>
                      )}
                    </div>
                    {option.subtitle && (
                      <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                        {option.subtitle}
                      </p>
                    )}
                  </div>

                  {/* Metric Pills */}
                  {option.metrics && option.metrics.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {option.metrics.map((metric, mIdx) => (
                        <span
                          key={`${metric.label}-${mIdx}`}
                          className="inline-flex items-center gap-1 rounded-lg bg-zinc-100/85 px-2 py-0.5 text-[10.5px] text-zinc-600"
                        >
                          <span className="text-zinc-400">{metric.label}</span>
                          <span className="font-medium text-zinc-800">{metric.value}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Pros */}
                  {option.pros.length > 0 && (
                    <ul className="space-y-1.5">
                      {option.pros.map((pro, pIdx) => (
                        <li
                          key={pIdx}
                          className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-zinc-700"
                        >
                          <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                            <Plus className="h-2.5 w-2.5" />
                          </span>
                          <span>{pro}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Cons */}
                  {option.cons.length > 0 && (
                    <ul className="space-y-1.5">
                      {option.cons.map((con, cIdx) => (
                        <li
                          key={cIdx}
                          className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-zinc-600"
                        >
                          <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-600">
                            <Minus className="h-2.5 w-2.5" />
                          </span>
                          <span>{con}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Summary */}
                  {option.summary && (
                    <div className="rounded-lg border border-zinc-200/70 bg-zinc-50/80 px-2.5 py-2 text-[11px] leading-relaxed text-zinc-600">
                      {option.summary}
                    </div>
                  )}
                </div>

                {/* CTA Footer */}
                {onPromptAction && (
                  <div className="mt-3.5 border-t border-zinc-100 pt-2.5">
                    <button
                      type="button"
                      onClick={() => handleAdoptOption(option)}
                      className={cn(
                        "inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-medium transition",
                        option.recommended
                          ? "bg-brand-600 text-white shadow-card hover:bg-brand-700"
                          : "border border-zinc-200 bg-white text-zinc-700 shadow-card hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950",
                      )}
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>采纳此方案</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Public Entry Component
// ---------------------------------------------------------------------------

function isMindMapData(data: VisualArtifact["data"]): data is MindMapData {
  return typeof data === "object" && data !== null && "root" in data;
}

function isFlowchartData(data: VisualArtifact["data"]): data is FlowchartData {
  return typeof data === "object" && data !== null && "nodes" in data && "edges" in data;
}

function isCompareData(data: VisualArtifact["data"]): data is CompareData {
  return typeof data === "object" && data !== null && "options" in data;
}

export const VisualArtifactView = memo(function VisualArtifactView({
  artifact,
  mode = "inline",
  onOpenInCanvas,
  onPromptAction,
}: VisualArtifactViewProps) {
  if (artifact.kind === "mindmap" && isMindMapData(artifact.data)) {
    return (
      <MindMapRenderer
        artifact={artifact}
        data={artifact.data}
        mode={mode}
        onOpenInCanvas={onOpenInCanvas}
        onPromptAction={onPromptAction}
      />
    );
  }

  if (artifact.kind === "flowchart" && isFlowchartData(artifact.data)) {
    return (
      <FlowchartRenderer
        artifact={artifact}
        data={artifact.data}
        mode={mode}
        onOpenInCanvas={onOpenInCanvas}
        onPromptAction={onPromptAction}
      />
    );
  }

  if (artifact.kind === "compare" && isCompareData(artifact.data)) {
    return (
      <CompareRenderer
        artifact={artifact}
        data={artifact.data}
        mode={mode}
        onOpenInCanvas={onOpenInCanvas}
        onPromptAction={onPromptAction}
      />
    );
  }

  return null;
});
