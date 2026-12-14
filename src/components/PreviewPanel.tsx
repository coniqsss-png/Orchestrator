import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  ChevronDown,
  Code2,
  ExternalLink,
  Globe,
  Hammer,
  Loader2,
  Monitor,
  Play,
  RotateCw,
  Settings2,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  ImageAttachment,
  PreviewLogEntry,
  PreviewWorkspaceState,
  Workspace,
} from "../../shared/types";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../lib/asyncGuards";
import {
  isPreviewStateForWorkspace,
  resolvePreviewAutoLoadTransition,
  shouldApplyPreviewAsyncOutcome,
  shouldAutoExpandPreviewLogs,
  shouldAutoReloadStaticPreview,
} from "../lib/previewAutoLoad";
import { cn } from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  loadURL(url: string): Promise<void>;
  reload(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getURL(): string;
  getWebContentsId(): number;
  isDevToolsOpened(): boolean;
  openDevTools(): void;
  closeDevTools(): void;
}

interface ConsoleEntry {
  id: string;
  level: "log" | "warn" | "error";
  message: string;
  source?: string;
  timestamp: string;
}

type ViewportMode = "desktop" | "tablet" | "mobile";

interface PreviewPanelProps {
  workspace: Workspace;
  previewState: PreviewWorkspaceState | null;
  refreshSignal: number;
  embedded?: boolean;
  externalResizing?: boolean;
  onUpdateState: (state: PreviewWorkspaceState) => void;
  onAttachScreenshot: (attachment: ImageAttachment) => void;
  onSendErrorToComposer: (prompt: string) => void;
  onClose?: () => void;
}

const MAX_CONSOLE_LOGS = 200;
const CONSOLE_FLUSH_MS = 80;
const LOGS_STICK_BOTTOM_PX = 40;
const EMPTY_SERVER_LOGS: PreviewLogEntry[] = [];

function formatPreviewError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
  return cleaned || fallback;
}

function normalizeAndValidateUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "请输入预览地址（如 http://localhost:5173）" };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: "预览地址不能包含空格，请检查后重试" };
  }

  let candidate: string;
  if (/^https?:\/\//i.test(trimmed)) {
    candidate = trimmed.replace(/:\/\/0\.0\.0\.0(?=(?::|\/|$))/i, "://localhost");
  } else if (/^:\d+(?:\/.*)?$/.test(trimmed)) {
    candidate = `http://localhost${trimmed}`;
  } else if (
    /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:\/.*)?$/i.test(
      trimmed,
    )
  ) {
    candidate = `http://${trimmed.replace(/^0\.0\.0\.0(?=(?::|\/|$))/i, "localhost")}`;
  } else if (/^[a-zA-Z0-9.-]+:\d+(?:\/.*)?$/.test(trimmed)) {
    candidate = `http://${trimmed}`;
  } else if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
    return { ok: false, error: "仅支持 http:// 或 https:// 协议的预览地址" };
  } else {
    candidate = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: "仅支持 http:// 或 https:// 协议的预览地址" };
    }
    if (!parsed.hostname) {
      return { ok: false, error: "无效的预览地址，缺少主机名" };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "无效的预览地址，请检查格式（如 http://localhost:5173）" };
  }
}

const ServerLogsList = memo(function ServerLogsList({ logs }: { logs: PreviewLogEntry[] }) {
  if (logs.length === 0) {
    return <div className="py-4 text-center text-zinc-400">暂无运行或编译日志</div>;
  }
  return (
    <>
      {logs.map((entry) => (
        <div
          key={entry.id}
          style={logs.length > 80 ? { contentVisibility: "auto", containIntrinsicSize: "auto 20px" } : undefined}
          className={cn(
            "break-all whitespace-pre-wrap",
            entry.stream === "stderr"
              ? "text-rose-600"
              : entry.stream === "system"
                ? "text-zinc-500"
                : "text-zinc-700",
          )}
        >
          <span className="mr-2 text-[10px] text-zinc-300 select-none">
            {entry.source === "build" ? "BUILD" : "DEV"}
          </span>
          <span>{entry.text}</span>
        </div>
      ))}
    </>
  );
});

const ConsoleLogsList = memo(function ConsoleLogsList({ logs }: { logs: ConsoleEntry[] }) {
  if (logs.length === 0) {
    return <div className="py-4 text-center text-zinc-400">暂无页面 Console 输出</div>;
  }
  return (
    <>
      {logs.map((entry) => (
        <div
          key={entry.id}
          style={logs.length > 80 ? { contentVisibility: "auto", containIntrinsicSize: "auto 24px" } : undefined}
          className={cn(
            "flex items-start gap-2 border-b border-zinc-100 py-1",
            entry.level === "error"
              ? "bg-rose-50/70 px-1.5 text-rose-700"
              : entry.level === "warn"
                ? "text-amber-700"
                : "text-zinc-600",
          )}
        >
          <span className="shrink-0 text-[10px] text-zinc-400">{entry.timestamp}</span>
          <span className="shrink-0 rounded bg-zinc-100 px-1 text-[9.5px] font-semibold uppercase text-zinc-600">
            {entry.level}
          </span>
          <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{entry.message}</span>
          {entry.source && (
            <span className="shrink-0 text-[10px] text-zinc-400">{entry.source}</span>
          )}
        </div>
      ))}
    </>
  );
});

export const PreviewPanel = memo(function PreviewPanel({
  workspace,
  previewState,
  refreshSignal,
  embedded = false,
  externalResizing = false,
  onUpdateState,
  onAttachScreenshot,
  onSendErrorToComposer,
  onClose,
}: PreviewPanelProps) {
  const [panelWidth, setPanelWidth] = useState(540);
  const [resizing, setResizing] = useState(false);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");

  // webviewSrc is the mount src for <webview>; currentUrl tracks live navigated URL
  const [webviewSrc, setWebviewSrc] = useState("");
  const [webviewMountNonce, setWebviewMountNonce] = useState(0);
  const [currentUrl, setCurrentUrl] = useState("");
  const [addressInput, setAddressInput] = useState("");
  const [pageTitle, setPageTitle] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [webviewReady, setWebviewReady] = useState(false);
  const [webviewEl, setWebviewEl] = useState<ElectronWebviewElement | null>(null);

  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [customCommand, setCustomCommand] = useState("");
  const [customCwd, setCustomCwd] = useState("");
  const [showCommandEditor, setShowCommandEditor] = useState(false);

  const [showLogs, setShowLogs] = useState(false);
  const [logTab, setLogTab] = useState<"server" | "console">("server");
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [logsScrolledUp, setLogsScrolledUp] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [captureFlash, setCaptureFlash] = useState(false);
  const [devActionBusy, setDevActionBusy] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);

  const asideRef = useRef<HTMLElement>(null);
  const livePanelWidthRef = useRef(panelWidth);
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const webviewReadyRef = useRef(false);
  const webviewSrcRef = useRef("");
  const currentUrlRef = useRef("");
  const logsViewportRef = useRef<HTMLDivElement>(null);
  const logsStickBottomRef = useRef(true);
  const logsScrollRafRef = useRef<number | null>(null);
  const lastAutoLoadedUrlRef = useRef<string | null>(null);
  const devActionBusyRef = useRef(false);
  const devActionSeqRef = useRef(0);
  const buildingRef = useRef(false);
  const buildSeqRef = useRef(0);
  const capturingRef = useRef(false);
  const captureSeqRef = useRef(0);
  const clearingLogsRef = useRef(false);
  const clearLogsSeqRef = useRef(0);
  const workspaceEpochRef = useRef(0);
  const navigationSeqRef = useRef(0);
  const workspacePathRef = useRef(workspace.path);
  const syncedTargetKeyRef = useRef<string>("");
  const pendingConsoleLogsRef = useRef<ConsoleEntry[]>([]);
  const consoleFlushTimerRef = useRef<number | null>(null);
  const captureFlashTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);

  livePanelWidthRef.current = panelWidth;
  webviewReadyRef.current = webviewReady;
  webviewSrcRef.current = webviewSrc;
  currentUrlRef.current = currentUrl;
  workspacePathRef.current = workspace.path;

  const api = typeof window !== "undefined" ? window.orchestrator : undefined;

  const targets = previewState?.targets ?? [];
  const activeTarget = useMemo(
    () =>
      targets.find((item) => item.id === selectedTargetId) ??
      targets.find((item) => item.id === previewState?.activeTargetId) ??
      targets[0] ??
      null,
    [targets, selectedTargetId, previewState?.activeTargetId],
  );

  const handleWebviewRef = useCallback((node: HTMLElement | null) => {
    const el = node as ElectronWebviewElement | null;
    webviewRef.current = el;
    setWebviewEl(el);
  }, []);

  // Cleanup pending timers, rAFs, and drag listeners on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      workspaceEpochRef.current += 1;
      navigationSeqRef.current += 1;
      devActionSeqRef.current += 1;
      devActionBusyRef.current = false;
      invalidateSingleFlightSeq(buildingRef, buildSeqRef);
      invalidateSingleFlightSeq(capturingRef, captureSeqRef);
      invalidateSingleFlightSeq(clearingLogsRef, clearLogsSeqRef);
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      if (consoleFlushTimerRef.current !== null) {
        window.clearTimeout(consoleFlushTimerRef.current);
        consoleFlushTimerRef.current = null;
      }
      if (captureFlashTimerRef.current !== null) {
        window.clearTimeout(captureFlashTimerRef.current);
        captureFlashTimerRef.current = null;
      }
      if (logsScrollRafRef.current !== null) {
        cancelAnimationFrame(logsScrollRafRef.current);
        logsScrollRafRef.current = null;
      }
    };
  }, []);

  // Clamp standalone panelWidth when window shrinks
  useEffect(() => {
    if (embedded) return;
    const clampWidth = () => {
      const maxWidth = Math.min(1040, Math.floor(window.innerWidth * 0.68));
      setPanelWidth((prev) => Math.max(360, Math.min(maxWidth, prev)));
    };
    window.addEventListener("resize", clampWidth);
    return () => window.removeEventListener("resize", clampWidth);
  }, [embedded]);

  const navigateToValidatedUrl = useCallback((url: string) => {
    const targetWorkspacePath = workspacePathRef.current;
    const epoch = workspaceEpochRef.current;
    const navSeq = ++navigationSeqRef.current;
    setLoadError(null);
    setAddressInput(url);
    setCurrentUrl(url);
    currentUrlRef.current = url;

    const el = webviewRef.current;
    if (!webviewSrcRef.current) {
      setWebviewSrc(url);
      webviewSrcRef.current = url;
      return;
    }

    if (el && webviewReadyRef.current) {
      let liveUrl = "";
      try {
        liveUrl = el.getURL();
      } catch {
        liveUrl = "";
      }
      if (liveUrl === url) {
        try {
          el.reload();
          return;
        } catch {
          // Fall through to clean remount
        }
      } else {
        try {
          void Promise.resolve(el.loadURL(url)).catch((error) => {
            const msg = error instanceof Error ? error.message : String(error ?? "");
            // Ignore ERR_ABORTED (-3) from superseded navigations
            if (/ERR_ABORTED|\(-3\)/i.test(msg)) return;
            if (
              shouldApplyPreviewAsyncOutcome({
                mounted: mountedRef.current,
                currentEpoch: workspaceEpochRef.current,
                requestEpoch: epoch,
                currentWorkspacePath: workspacePathRef.current,
                targetWorkspacePath,
                currentSeq: navigationSeqRef.current,
                requestSeq: navSeq,
              })
            ) {
              setLoadError(formatPreviewError(error, "加载页面失败"));
            }
          });
          return;
        } catch {
          // Fall through to clean remount
        }
      }
    }

    // Webview failed before dom-ready or detached: remount cleanly at the requested URL
    setWebviewReady(false);
    setWebviewSrc(url);
    webviewSrcRef.current = url;
    setWebviewMountNonce((n) => n + 1);
  }, []);

  // Reset browser & target state cleanly when switching workspace
  useEffect(() => {
    workspaceEpochRef.current += 1;
    navigationSeqRef.current += 1;
    if (consoleFlushTimerRef.current !== null) {
      window.clearTimeout(consoleFlushTimerRef.current);
      consoleFlushTimerRef.current = null;
    }
    pendingConsoleLogsRef.current = [];

    setWebviewSrc("");
    webviewSrcRef.current = "";
    setCurrentUrl("");
    currentUrlRef.current = "";
    setAddressInput("");
    setPageTitle("");
    setIsLoading(false);
    setCanGoBack(false);
    setCanGoForward(false);
    setWebviewReady(false);
    webviewReadyRef.current = false;
    setLoadError(null);
    setConsoleLogs([]);
    lastAutoLoadedUrlRef.current = null;
    devActionSeqRef.current += 1;
    devActionBusyRef.current = false;
    setDevActionBusy(false);
    invalidateSingleFlightSeq(buildingRef, buildSeqRef);
    invalidateSingleFlightSeq(capturingRef, captureSeqRef);
    setCapturing(false);
    invalidateSingleFlightSeq(clearingLogsRef, clearLogsSeqRef);
    setClearingLogs(false);
    syncedTargetKeyRef.current = "";
    setSelectedTargetId("");
    setCustomCommand("");
    setCustomCwd("");
    logsStickBottomRef.current = true;
    setLogsScrolledUp(false);
  }, [workspace.path]);

  // Sync default command/cwd ONLY when workspace or active target changes (so users can freely clear inputs)
  useEffect(() => {
    if (!isPreviewStateForWorkspace(previewState, workspace.path) || !previewState) {
      return;
    }
    if (!selectedTargetId && previewState.activeTargetId) {
      setSelectedTargetId(previewState.activeTargetId);
    }
    const targetKey = `${workspace.path}::${activeTarget?.id ?? ""}`;
    if (activeTarget && syncedTargetKeyRef.current !== targetKey) {
      syncedTargetKeyRef.current = targetKey;
      setCustomCommand(
        activeTarget.devCommand === "__builtin_static__" ? "" : activeTarget.devCommand,
      );
      setCustomCwd(activeTarget.cwd);
    }
  }, [workspace.path, previewState, activeTarget, selectedTargetId]);

  // Auto-load detected dev server URL when it starts up (and reset tracking on stop/idle/clear)
  useEffect(() => {
    if (previewState && !isPreviewStateForWorkspace(previewState, workspace.path)) {
      return;
    }
    const transition = resolvePreviewAutoLoadTransition(
      lastAutoLoadedUrlRef.current,
      previewState?.detectedUrl,
      previewState?.devStatus,
    );
    lastAutoLoadedUrlRef.current = transition.nextLastAutoLoadedUrl;
    if (!transition.urlToLoad) return;
    const validated = normalizeAndValidateUrl(transition.urlToLoad);
    if (validated.ok) {
      navigateToValidatedUrl(validated.url);
    } else {
      setLoadError(validated.error);
    }
  }, [
    workspace.path,
    previewState?.workspacePath,
    previewState?.detectedUrl,
    previewState?.devStatus,
    navigateToValidatedUrl,
  ]);

  // Open logs drawer automatically if dev server or build hits an error for the active workspace
  useEffect(() => {
    if (shouldAutoExpandPreviewLogs(previewState, workspace.path)) {
      setShowLogs(true);
      setLogTab("server");
    }
  }, [
    workspace.path,
    previewState?.workspacePath,
    previewState?.buildStatus,
    previewState?.devStatus,
  ]);

  // Auto-reload static preview after an agent turn finishes editing files in the active workspace
  useEffect(() => {
    if (
      webviewRef.current &&
      shouldAutoReloadStaticPreview({
        refreshSignal,
        webviewSrc,
        webviewReady,
        previewState,
        workspacePath: workspace.path,
      })
    ) {
      try {
        webviewRef.current.reload();
      } catch {
        // ignore if webview not ready
      }
    }
  }, [
    refreshSignal,
    webviewSrc,
    webviewReady,
    workspace.path,
    previewState?.workspacePath,
    previewState?.devCommand,
  ]);

  // Scroll logs to bottom only if user hasn't manually scrolled up
  const serverLogs = previewState?.logs ?? EMPTY_SERVER_LOGS;
  useEffect(() => {
    if (!showLogs || !logsStickBottomRef.current) return;
    if (logsScrollRafRef.current !== null) {
      cancelAnimationFrame(logsScrollRafRef.current);
    }
    logsScrollRafRef.current = requestAnimationFrame(() => {
      logsScrollRafRef.current = null;
      const el = logsViewportRef.current;
      if (el && logsStickBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }, [showLogs, logTab, serverLogs, consoleLogs]);

  const handleLogsScroll = useCallback(() => {
    const el = logsViewportRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= LOGS_STICK_BOTTOM_PX;
    logsStickBottomRef.current = nearBottom;
    setLogsScrolledUp(!nearBottom && el.scrollHeight > el.clientHeight + LOGS_STICK_BOTTOM_PX);
  }, []);

  const scrollLogsToBottom = useCallback(() => {
    const el = logsViewportRef.current;
    if (!el) return;
    logsStickBottomRef.current = true;
    setLogsScrolledUp(false);
    el.scrollTop = el.scrollHeight;
  }, []);

  // Attach native Electron <webview> listeners once per mounted element & clean up thoroughly
  useEffect(() => {
    const el = webviewEl;
    if (!el) {
      setWebviewReady(false);
      webviewReadyRef.current = false;
      return;
    }

    let disposed = false;

    const syncNav = () => {
      if (disposed) return;
      try {
        setCanGoBack(el.canGoBack());
        setCanGoForward(el.canGoForward());
        const liveUrl = el.getURL();
        if (liveUrl) {
          setCurrentUrl(liveUrl);
          currentUrlRef.current = liveUrl;
          setAddressInput(liveUrl);
        }
      } catch {
        // guest not attached yet
      }
    };

    const flushConsoleLogs = () => {
      consoleFlushTimerRef.current = null;
      if (disposed || pendingConsoleLogsRef.current.length === 0) return;
      const batch = pendingConsoleLogsRef.current;
      pendingConsoleLogsRef.current = [];
      setConsoleLogs((prev) => {
        const merged = prev.concat(batch);
        return merged.length > MAX_CONSOLE_LOGS ? merged.slice(-MAX_CONSOLE_LOGS) : merged;
      });
    };

    const onDomReady = () => {
      if (disposed) return;
      webviewReadyRef.current = true;
      setWebviewReady(true);
      syncNav();
    };
    const onStartLoading = () => {
      if (disposed) return;
      setIsLoading(true);
      setLoadError(null);
    };
    const onStopLoading = () => {
      if (disposed) return;
      setIsLoading(false);
      syncNav();
    };
    const onNavigate = (event: Event) => {
      if (disposed) return;
      const url = (event as Event & { url?: string }).url;
      if (url) {
        setCurrentUrl(url);
        currentUrlRef.current = url;
        setAddressInput(url);
      }
      syncNav();
    };
    const onTitleUpdated = (event: Event) => {
      if (disposed) return;
      const title = (event as Event & { title?: string }).title;
      if (title) setPageTitle(title);
    };
    const onFailLoad = (event: Event) => {
      if (disposed) return;
      const e = event as Event & {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      // -3 is ERR_ABORTED (normal on redirect / reload / superseded navigation)
      if (e.errorCode === -3 || e.isMainFrame === false) return;
      setIsLoading(false);
      setLoadError(e.errorDescription || `加载失败 (code ${e.errorCode ?? "unknown"})`);
    };
    const onGuestCrash = (event: Event) => {
      if (disposed) return;
      const e = event as Event & { details?: { reason?: string } };
      webviewReadyRef.current = false;
      setWebviewReady(false);
      setIsLoading(false);
      setLoadError(
        e.details?.reason
          ? `预览页面渲染进程异常退出（${e.details.reason}），请点击重试恢复`
          : "预览页面渲染进程已退出，请点击重试恢复",
      );
    };
    const onDestroyed = () => {
      if (disposed) return;
      webviewReadyRef.current = false;
      setWebviewReady(false);
      setIsLoading(false);
    };
    const onConsoleMessage = (event: Event) => {
      if (disposed) return;
      const e = event as Event & {
        level?: number;
        message?: string;
        sourceId?: string;
        line?: number;
      };
      const message = e.message?.trim();
      if (!message) return;
      const level: ConsoleEntry["level"] =
        e.level && e.level >= 3 ? "error" : e.level === 2 ? "warn" : "log";
      pendingConsoleLogsRef.current.push({
        id: `con_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        level,
        message,
        source: e.sourceId ? `${e.sourceId.split("/").pop()}:${e.line ?? 0}` : undefined,
        timestamp: new Date().toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
      });
      if (pendingConsoleLogsRef.current.length > MAX_CONSOLE_LOGS) {
        pendingConsoleLogsRef.current = pendingConsoleLogsRef.current.slice(-MAX_CONSOLE_LOGS);
      }
      if (consoleFlushTimerRef.current === null) {
        consoleFlushTimerRef.current = window.setTimeout(flushConsoleLogs, CONSOLE_FLUSH_MS);
      }
    };

    el.addEventListener("dom-ready", onDomReady);
    el.addEventListener("did-start-loading", onStartLoading);
    el.addEventListener("did-stop-loading", onStopLoading);
    el.addEventListener("did-navigate", onNavigate);
    el.addEventListener("did-navigate-in-page", onNavigate);
    el.addEventListener("page-title-updated", onTitleUpdated);
    el.addEventListener("did-fail-load", onFailLoad);
    el.addEventListener("console-message", onConsoleMessage);
    el.addEventListener("render-process-gone", onGuestCrash);
    el.addEventListener("crashed", onGuestCrash);
    el.addEventListener("destroyed", onDestroyed);

    return () => {
      disposed = true;
      el.removeEventListener("dom-ready", onDomReady);
      el.removeEventListener("did-start-loading", onStartLoading);
      el.removeEventListener("did-stop-loading", onStopLoading);
      el.removeEventListener("did-navigate", onNavigate);
      el.removeEventListener("did-navigate-in-page", onNavigate);
      el.removeEventListener("page-title-updated", onTitleUpdated);
      el.removeEventListener("did-fail-load", onFailLoad);
      el.removeEventListener("console-message", onConsoleMessage);
      el.removeEventListener("render-process-gone", onGuestCrash);
      el.removeEventListener("crashed", onGuestCrash);
      el.removeEventListener("destroyed", onDestroyed);
      if (consoleFlushTimerRef.current !== null) {
        window.clearTimeout(consoleFlushTimerRef.current);
        consoleFlushTimerRef.current = null;
      }
      pendingConsoleLogsRef.current = [];
    };
  }, [webviewEl]);

  // Smooth rAF-coalesced drag-resize splitter on left edge (zero React re-renders during drag)
  const handleStartResize = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    resizeCleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = livePanelWidthRef.current;
    let pendingClientX = startX;
    let rafId: number | null = null;

    setResizing(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const applyWidth = (clientX: number) => {
      const delta = startX - clientX;
      const maxWidth = Math.min(1040, Math.floor(window.innerWidth * 0.68));
      const next = Math.max(360, Math.min(maxWidth, startWidth + delta));
      livePanelWidthRef.current = next;
      if (asideRef.current) {
        asideRef.current.style.width = `${next}px`;
      }
    };

    const onMouseMove = (moveEvent: MouseEvent) => {
      pendingClientX = moveEvent.clientX;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        applyWidth(pendingClientX);
      });
    };

    const cleanup = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
        applyWidth(pendingClientX);
      }
      if (mountedRef.current) {
        setResizing(false);
        setPanelWidth(livePanelWidthRef.current);
      }
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
  }, []);

  const navigateTo = (raw: string) => {
    const validated = normalizeAndValidateUrl(raw);
    if (!validated.ok) {
      setLoadError(validated.error);
      return;
    }
    navigateToValidatedUrl(validated.url);
  };

  const handleRetryLoad = () => {
    navigationSeqRef.current += 1;
    const target = currentUrlRef.current || webviewSrcRef.current;
    setLoadError(null);
    if (!target) return;
    if (webviewRef.current && webviewReadyRef.current) {
      try {
        webviewRef.current.reload();
        return;
      } catch {
        // Fall back to clean remount
      }
    }
    setWebviewReady(false);
    setWebviewSrc(target);
    webviewSrcRef.current = target;
    setWebviewMountNonce((n) => n + 1);
  };

  const handleStartServer = async () => {
    if (!api || devActionBusyRef.current) return;
    const actionId = ++devActionSeqRef.current;
    devActionBusyRef.current = true;
    setDevActionBusy(true);
    setLoadError(null);
    setShowLogs(true);
    setLogTab("server");
    const chosenCommand = customCommand.trim() || activeTarget?.devCommand || "";
    const chosenCwd = customCwd.trim() || activeTarget?.cwd || workspace.path;
    try {
      const next = await api.startPreviewServer({
        workspacePath: workspace.path,
        targetId: activeTarget?.id,
        cwd: chosenCwd,
        command: chosenCommand,
      });
      if (mountedRef.current) {
        onUpdateState(next);
      }
    } catch (error) {
      if (mountedRef.current && devActionSeqRef.current === actionId) {
        setLoadError(formatPreviewError(error, "启动预览服务失败"));
      }
    } finally {
      if (devActionSeqRef.current === actionId) {
        devActionBusyRef.current = false;
        if (mountedRef.current) setDevActionBusy(false);
      }
    }
  };

  const handleStopServer = async () => {
    if (!api || devActionBusyRef.current) return;
    const actionId = ++devActionSeqRef.current;
    devActionBusyRef.current = true;
    setDevActionBusy(true);
    try {
      const next = await api.stopPreviewServer(workspace.path);
      if (devActionSeqRef.current === actionId) {
        lastAutoLoadedUrlRef.current = null;
      }
      if (mountedRef.current) {
        onUpdateState(next);
      }
    } catch (error) {
      if (mountedRef.current && devActionSeqRef.current === actionId) {
        setLoadError(formatPreviewError(error, "停止预览服务失败"));
      }
    } finally {
      if (devActionSeqRef.current === actionId) {
        devActionBusyRef.current = false;
        if (mountedRef.current) setDevActionBusy(false);
      }
    }
  };

  const handleRunBuild = async () => {
    if (!api) return;
    const seq = beginSingleFlightSeq(buildingRef, buildSeqRef);
    if (seq === null) return;
    const targetWorkspacePath = workspace.path;
    setLoadError(null);
    setShowLogs(true);
    setLogTab("server");
    try {
      const next = await api.runPreviewBuild({
        workspacePath: targetWorkspacePath,
        targetId: activeTarget?.id,
        cwd: activeTarget?.cwd || targetWorkspacePath,
        command: activeTarget?.buildCommand,
      });
      if (
        mountedRef.current &&
        buildSeqRef.current === seq &&
        workspacePathRef.current === targetWorkspacePath
      ) {
        onUpdateState(next);
      }
    } catch (error) {
      if (
        mountedRef.current &&
        buildSeqRef.current === seq &&
        workspacePathRef.current === targetWorkspacePath
      ) {
        setLoadError(formatPreviewError(error, "执行编译检查失败"));
      }
    } finally {
      finishSingleFlightSeq(buildingRef, buildSeqRef, seq);
    }
  };

  const handleCaptureToComposer = async () => {
    if (!api || !webviewRef.current || !webviewSrc || !webviewReady || capturing) return;
    const seq = beginSingleFlightSeq(capturingRef, captureSeqRef);
    if (seq === null) return;
    const targetWorkspacePath = workspace.path;
    setCapturing(true);
    setLoadError(null);
    try {
      const webContentsId = webviewRef.current.getWebContentsId();
      if (!Number.isFinite(webContentsId) || webContentsId <= 0) {
        throw new Error("预览页面尚未就绪，请稍后再试");
      }
      const attachment = await api.captureWebviewScreenshot(webContentsId);
      if (
        !mountedRef.current ||
        captureSeqRef.current !== seq ||
        workspacePathRef.current !== targetWorkspacePath
      ) {
        return;
      }
      onAttachScreenshot(attachment);
      setCaptureFlash(true);
      if (captureFlashTimerRef.current !== null) {
        window.clearTimeout(captureFlashTimerRef.current);
      }
      captureFlashTimerRef.current = window.setTimeout(() => {
        captureFlashTimerRef.current = null;
        if (mountedRef.current) setCaptureFlash(false);
      }, 1600);
    } catch (error) {
      if (
        mountedRef.current &&
        captureSeqRef.current === seq &&
        workspacePathRef.current === targetWorkspacePath
      ) {
        setLoadError(formatPreviewError(error, "截取预览画面失败，请确认页面已加载完成"));
      }
    } finally {
      if (finishSingleFlightSeq(capturingRef, captureSeqRef, seq) && mountedRef.current) {
        setCapturing(false);
      }
    }
  };

  const handleClearLogs = useCallback(async () => {
    logsStickBottomRef.current = true;
    setLogsScrolledUp(false);
    if (logTab !== "server") {
      pendingConsoleLogsRef.current = [];
      setConsoleLogs([]);
      return;
    }
    if (!api) return;
    const seq = beginSingleFlightSeq(clearingLogsRef, clearLogsSeqRef);
    if (seq === null) return;
    const targetWorkspacePath = workspace.path;
    const epoch = workspaceEpochRef.current;
    setClearingLogs(true);
    try {
      const next = await api.clearPreviewLogs(targetWorkspacePath);
      if (mountedRef.current) {
        onUpdateState(next);
      }
    } catch (error) {
      if (
        shouldApplyPreviewAsyncOutcome({
          mounted: mountedRef.current,
          currentEpoch: workspaceEpochRef.current,
          requestEpoch: epoch,
          currentWorkspacePath: workspacePathRef.current,
          targetWorkspacePath,
          currentSeq: clearLogsSeqRef.current,
          requestSeq: seq,
        })
      ) {
        setLoadError(formatPreviewError(error, "清空服务日志失败"));
      }
    } finally {
      if (finishSingleFlightSeq(clearingLogsRef, clearLogsSeqRef, seq) && mountedRef.current) {
        setClearingLogs(false);
      }
    }
  }, [api, logTab, onUpdateState, workspace.path]);

  const handleToggleDevTools = () => {
    const el = webviewRef.current;
    if (!el || !webviewReady) return;
    try {
      if (el.isDevToolsOpened()) el.closeDevTools();
      else el.openDevTools();
    } catch {
      // ignore if guest detached
    }
  };

  const handleSendErrorsToModel = () => {
    const recentConsoleErrors = consoleLogs
      .filter((item) => item.level === "error")
      .slice(-8)
      .map((item) => `- ${item.message}${item.source ? ` (${item.source})` : ""}`);

    const recentServerErrors = serverLogs
      .filter((item) => item.stream === "stderr" || item.source === "build")
      .slice(-24)
      .map((item) => item.text);

    const sections: string[] = [];
    if (recentConsoleErrors.length > 0) {
      sections.push(`浏览器控制台报错：\n${recentConsoleErrors.join("\n")}`);
    }
    if (recentServerErrors.length > 0) {
      sections.push(`编译/开发服务日志：\n\`\`\`\n${recentServerErrors.join("\n")}\n\`\`\``);
    }
    if (sections.length === 0) return;

    onSendErrorToComposer(`预览页面出现以下报错，请帮我定位并修复：\n\n${sections.join("\n\n")}`);
  };

  const devRunning =
    previewState?.devStatus === "running" || previewState?.devStatus === "starting";
  const isBuilding = previewState?.buildStatus === "building";
  const consoleErrorCount = useMemo(
    () => consoleLogs.reduce((acc, item) => (item.level === "error" ? acc + 1 : acc), 0),
    [consoleLogs],
  );
  const hasFixableErrors =
    consoleErrorCount > 0 ||
    previewState?.buildStatus === "error" ||
    previewState?.devStatus === "error";

  const effectiveResizing = resizing || externalResizing;
  const openExternalTarget = currentUrl || webviewSrc;

  const content = (
    <>
      {/* Row 1: Browser Chrome & Navigation Bar */}
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-zinc-100 bg-zinc-50/60 px-2.5">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={!canGoBack || !webviewSrc || !webviewReady}
            onClick={() => {
              try {
                webviewRef.current?.goBack();
              } catch {
                // ignore if guest not ready
              }
            }}
            title="后退"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canGoForward || !webviewSrc || !webviewReady}
            onClick={() => {
              try {
                webviewRef.current?.goForward();
              } catch {
                // ignore if guest not ready
              }
            }}
            title="前进"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!webviewSrc}
            onClick={() => {
              if (!webviewRef.current) return;
              if (isLoading) {
                try {
                  webviewRef.current.stop();
                } catch {
                  // ignore
                }
              } else {
                handleRetryLoad();
              }
            }}
            title={isLoading ? "停止加载" : "刷新页面"}
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            {isLoading ? (
              <X className="h-3.5 w-3.5" />
            ) : (
              <RotateCw className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {/* Editable URL Bar */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            navigateTo(addressInput);
          }}
          className="relative min-w-0 flex-1"
        >
          <Globe className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={addressInput}
            onChange={(event) => setAddressInput(event.target.value)}
            placeholder="输入预览地址，如 http://localhost:5173"
            className="field w-full py-1 pr-2.5 pl-8 font-mono text-[11.5px] text-zinc-800 placeholder:text-zinc-400"
          />
        </form>

        {/* Viewport Switcher */}
        <div className="hidden items-center gap-0.5 rounded-lg bg-zinc-100 p-0.5 sm:flex">
          {(
            [
              { id: "desktop", icon: Monitor, label: "桌面视图 (100%)" },
              { id: "tablet", icon: Tablet, label: "平板视图 (768px)" },
              { id: "mobile", icon: Smartphone, label: "手机视图 (390px)" },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = viewport === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setViewport(item.id)}
                title={item.label}
                className={cn(
                  "rounded-md p-1 transition",
                  active
                    ? "bg-white text-zinc-900 shadow-card"
                    : "text-zinc-400 hover:text-zinc-800",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>

        {/* Utility Actions */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={!webviewSrc || !webviewReady || capturing}
            onClick={() => void handleCaptureToComposer()}
            title="截取当前预览画面并添加到对话框图片"
            className={cn(
              "inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition disabled:opacity-35",
              captureFlash
                ? "bg-emerald-50 text-emerald-700"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900",
            )}
          >
            {capturing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : captureFlash ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Camera className="h-3.5 w-3.5" />
            )}
            <span className="hidden xl:inline">{captureFlash ? "已添加" : "截图"}</span>
          </button>

          <button
            type="button"
            disabled={!webviewSrc || !webviewReady}
            onClick={handleToggleDevTools}
            title="打开/关闭页面 DevTools"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!openExternalTarget}
            onClick={() => {
              if (!openExternalTarget) return;
              void api?.openExternalUrl(openExternalTarget).catch((error) => {
                if (mountedRef.current) {
                  setLoadError(formatPreviewError(error, "在外部浏览器打开失败"));
                }
              });
            }}
            title="在系统默认浏览器中打开"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>

          {!embedded && onClose && (
            <button
              type="button"
              onClick={onClose}
              title="关闭预览面板"
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Compile & Dev Server Controls */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-white px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          {targets.length > 1 ? (
            <select
              value={activeTarget?.id ?? ""}
              onChange={(event) => {
                const nextId = event.target.value;
                setSelectedTargetId(nextId);
                const found = targets.find((t) => t.id === nextId);
                if (found) {
                  syncedTargetKeyRef.current = `${workspace.path}::${found.id}`;
                  setCustomCommand(found.devCommand === "__builtin_static__" ? "" : found.devCommand);
                  setCustomCwd(found.cwd);
                }
              }}
              className="field max-w-36 truncate px-2 py-1 text-[11.5px] font-medium text-zinc-800"
            >
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label} ({target.framework})
                </option>
              ))}
            </select>
          ) : activeTarget ? (
            <span
              title={`${activeTarget.relativeCwd} · ${activeTarget.devCommand}`}
              className="inline-flex max-w-44 items-center gap-1.5 truncate rounded-lg bg-zinc-100 px-2 py-1 text-[11px] font-medium text-zinc-700"
            >
              <span className="truncate">{activeTarget.label}</span>
              <span className="shrink-0 text-zinc-400">{activeTarget.framework}</span>
            </span>
          ) : (
            <span className="text-[11px] text-zinc-400">未检测到前端脚本</span>
          )}

          {devRunning ? (
            <button
              type="button"
              disabled={devActionBusy}
              onClick={() => void handleStopServer()}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50"
            >
              {previewState?.devStatus === "starting" || devActionBusy ? (
                <Loader2 className="h-3 w-3 animate-spin text-brand-600" />
              ) : (
                <Square className="h-2.5 w-2.5 fill-current text-rose-500" />
              )}
              <span>{previewState?.devStatus === "starting" ? "启动中…" : "停止"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartServer()}
              disabled={devActionBusy || (!customCommand.trim() && !activeTarget?.devCommand)}
              className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11.5px] font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
            >
              {devActionBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Play className="h-3 w-3 fill-current" />
              )}
              <span>{devActionBusy ? "启动中…" : "启动预览"}</span>
            </button>
          )}

          {activeTarget?.buildCommand && (
            <button
              type="button"
              disabled={isBuilding}
              onClick={() => void handleRunBuild()}
              title={`执行编译检查：${activeTarget.buildCommand}`}
              className={cn(
                "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition disabled:opacity-60",
                previewState?.buildStatus === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : "border-zinc-200 bg-white text-zinc-700 shadow-card hover:border-zinc-300 hover:bg-zinc-50",
              )}
            >
              {isBuilding ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : previewState?.buildStatus === "success" ? (
                <Check className="h-3 w-3 text-emerald-600" />
              ) : (
                <Hammer className="h-3 w-3" />
              )}
              <span>
                {isBuilding
                  ? "编译中…"
                  : previewState?.buildStatus === "success" && previewState.buildDurationMs
                    ? `编译通过 ${(previewState.buildDurationMs / 1000).toFixed(1)}s`
                    : previewState?.buildStatus === "error"
                      ? "编译失败"
                      : "编译检查"}
              </span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCommandEditor((prev) => !prev)}
            title="自定义启动命令与目录"
            className={cn(
              "rounded-lg p-1.5 transition",
              showCommandEditor
                ? "bg-brand-50 text-brand-700"
                : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800",
            )}
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setShowLogs((prev) => !prev)}
            title="查看开发服务、编译输出与页面 Console 日志"
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] font-medium transition",
              showLogs
                ? "border-brand-200 bg-brand-50 text-brand-700"
                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
            )}
          >
            <Terminal className="h-3 w-3" />
            <span>日志</span>
            {consoleErrorCount > 0 && (
              <span
                className={cn(
                  "rounded-full px-1.5 font-mono text-[10px] font-semibold tabular-nums",
                  showLogs ? "bg-rose-100 text-rose-700" : "bg-rose-50 text-rose-600",
                )}
              >
                {consoleErrorCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Optional Custom Command Drawer */}
      <CollapsibleSection open={showCommandEditor} className="shrink-0">
        <div className="space-y-2 border-b border-zinc-100 bg-zinc-50/60 px-3 py-2.5 text-xs">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[10.5px] font-medium text-zinc-500">
                启动命令
              </label>
              <input
                type="text"
                value={customCommand}
                onChange={(event) => setCustomCommand(event.target.value)}
                placeholder="例如 npm run dev"
                className="field w-full px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10.5px] font-medium text-zinc-500">
                执行目录
              </label>
              <input
                type="text"
                value={customCwd}
                onChange={(event) => setCustomCwd(event.target.value)}
                placeholder={workspace.path}
                className="field w-full px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-900"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCommandEditor(false)}
              className="rounded-lg px-2.5 py-1 text-[11px] text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
            >
              收起
            </button>
            <button
              type="button"
              disabled={devActionBusy || (!customCommand.trim() && !activeTarget?.devCommand)}
              onClick={() => {
                setShowCommandEditor(false);
                void handleStartServer();
              }}
              className="rounded-lg bg-brand-600 px-3 py-1 text-[11px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:opacity-50"
            >
              用此命令启动
            </button>
          </div>
        </div>
      </CollapsibleSection>

      {/* Main Browser Viewport Area */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-zinc-50">
        {isLoading && (
          <div className="absolute top-0 right-0 left-0 z-20 h-0.5 overflow-hidden bg-brand-100">
            <div className="h-full w-1/3 animate-pulse bg-brand-500" />
          </div>
        )}

        {/* Transparent overlay while dragging splitter so <webview> does not eat mouse events */}
        {effectiveResizing && <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />}

        {webviewSrc ? (
          <div
            className={cn(
              "relative flex min-h-0 flex-1 justify-center overflow-auto",
              viewport === "desktop" ? "bg-white p-0" : "bg-zinc-100/70 p-4",
            )}
          >
            <div
              style={
                viewport === "mobile"
                  ? { width: "390px" }
                  : viewport === "tablet"
                    ? { width: "768px" }
                    : { width: "100%" }
              }
              className={cn(
                "relative flex h-full max-w-full flex-col overflow-hidden bg-white",
                viewport !== "desktop" && "rounded-2xl shadow-pop",
              )}
            >
              {viewport !== "desktop" && (
                <div className="flex shrink-0 items-center justify-between border-b border-zinc-100 bg-zinc-50 px-3 py-1 font-mono text-[10.5px] text-zinc-500">
                  <span className="truncate">{pageTitle || openExternalTarget}</span>
                  <span className="shrink-0">{viewport === "mobile" ? "390px" : "768px"}</span>
                </div>
              )}

              <webview
                key={`${workspace.path}::${webviewMountNonce}`}
                ref={handleWebviewRef}
                src={webviewSrc}
                partition="persist:orchestrator-preview"
                className="h-full w-full flex-1 bg-white"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center bg-white p-6">
            <div className="w-full max-w-sm space-y-5 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 shadow-card ring-1 ring-brand-100 ring-inset">
                <Globe className="h-5 w-5" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                  内置实时预览浏览器
                </h3>
                <p className="text-xs leading-relaxed text-zinc-500">
                  一键编译并启动前端开发服务，实时查看模型改动效果；支持一键截图发回对话框继续微调。
                </p>
              </div>

              {activeTarget && (
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3.5 py-3 text-left text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900">{activeTarget.label}</span>
                    <span className="rounded-md bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600 shadow-card ring-1 ring-zinc-200/70 ring-inset">
                      {activeTarget.framework}
                    </span>
                  </div>
                  <div className="mt-1.5 truncate font-mono text-[11px] text-zinc-500">
                    {activeTarget.devCommand === "__builtin_static__"
                      ? "内置静态 HTTP 服务"
                      : `$ ${activeTarget.devCommand}`}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-2">
                {activeTarget && (
                  <button
                    type="button"
                    onClick={() => void handleStartServer()}
                    disabled={devRunning || devActionBusy}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:opacity-60"
                  >
                    {devRunning || devActionBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5 fill-current" />
                    )}
                    <span>{devRunning || devActionBusy ? "正在启动服务…" : "启动开发预览"}</span>
                  </button>
                )}

                {activeTarget?.buildCommand && (
                  <button
                    type="button"
                    onClick={() => void handleRunBuild()}
                    disabled={isBuilding}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    <Hammer className="h-3.5 w-3.5" />
                    <span>{isBuilding ? "编译中…" : "编译检查"}</span>
                  </button>
                )}
              </div>

              <div className="border-t border-zinc-100 pt-4">
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    navigateTo(addressInput || "http://localhost:5173");
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={addressInput}
                    onChange={(event) => setAddressInput(event.target.value)}
                    placeholder="或直接打开已有地址，如 http://localhost:5173"
                    className="field min-w-0 flex-1 px-3 py-1.5 font-mono text-[11.5px] text-zinc-800 placeholder:text-zinc-400"
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded-[10px] border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
                  >
                    打开
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}

        {/* Floating Error & Recovery Banner (visible in both empty & active webview states) */}
        {loadError && (
          <div className="absolute inset-x-4 bottom-4 z-20 flex animate-pop-in items-center justify-between gap-3 rounded-xl border border-rose-100 bg-white/95 px-3.5 py-2.5 text-xs shadow-pop backdrop-blur-md">
            <div className="flex min-w-0 items-center gap-2 text-zinc-700">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
              <span className="truncate" title={loadError}>
                {loadError}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {webviewSrc && (
                <button
                  type="button"
                  onClick={handleRetryLoad}
                  className="rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
                >
                  重试
                </button>
              )}
              <button
                type="button"
                onClick={() => setLoadError(null)}
                title="关闭错误提示"
                className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Server / Build / Console Drawer */}
      {showLogs && (
        <div className="animate-fade-in flex h-52 shrink-0 flex-col border-t border-zinc-200/70 bg-zinc-50/70">
          <div className="flex items-center justify-between border-b border-zinc-100 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-0.5 rounded-lg bg-zinc-100 p-0.5">
              <button
                type="button"
                onClick={() => {
                  setLogTab("server");
                  logsStickBottomRef.current = true;
                  setLogsScrolledUp(false);
                }}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[11.5px] font-medium transition",
                  logTab === "server"
                    ? "bg-white text-zinc-900 shadow-card"
                    : "text-zinc-500 hover:text-zinc-900",
                )}
              >
                服务与编译 ({serverLogs.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setLogTab("console");
                  logsStickBottomRef.current = true;
                  setLogsScrolledUp(false);
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium transition",
                  logTab === "console"
                    ? "bg-white text-zinc-900 shadow-card"
                    : "text-zinc-500 hover:text-zinc-900",
                )}
              >
                <span>页面 Console</span>
                {consoleLogs.length > 0 && (
                  <span className="font-mono text-[10px] opacity-80">({consoleLogs.length})</span>
                )}
              </button>
            </div>

            <div className="flex items-center gap-1">
              {hasFixableErrors && (
                <button
                  type="button"
                  onClick={handleSendErrorsToModel}
                  className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-2 py-0.5 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>发给模型修复</span>
                </button>
              )}
              <button
                type="button"
                disabled={logTab === "server" && clearingLogs}
                onClick={() => void handleClearLogs()}
                title="清空日志"
                className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setShowLogs(false)}
                title="收起日志"
                className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="relative flex min-h-0 flex-1 flex-col bg-white">
            <div
              ref={logsViewportRef}
              onScroll={handleLogsScroll}
              className="flex-1 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed"
            >
              {logTab === "server" ? (
                <ServerLogsList logs={serverLogs} />
              ) : (
                <ConsoleLogsList logs={consoleLogs} />
              )}
            </div>
            {logsScrolledUp && (
              <button
                type="button"
                onClick={scrollLogsToBottom}
                title="滚动到最新日志"
                className="absolute right-3 bottom-2 inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/95 px-2 py-0.5 text-[10.5px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:text-zinc-900"
              >
                <ArrowDown className="h-2.5 w-2.5 text-brand-600" />
                <span>最新</span>
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );

  if (embedded) {
    return <div className="flex min-h-0 flex-1 flex-col bg-white">{content}</div>;
  }

  return (
    <aside
      ref={asideRef}
      style={{ width: `${panelWidth}px` }}
      className="contain-pane relative flex h-full shrink-0 flex-col overflow-hidden rounded-[14px] bg-white shadow-panel"
    >
      {/* Draggable Left Resize Splitter */}
      <div
        onMouseDown={handleStartResize}
        title="拖动调整预览宽度"
        className={cn(
          "absolute top-0 bottom-0 left-0 z-30 w-1.5 cursor-col-resize transition-colors duration-150",
          resizing ? "bg-brand-500/35" : "hover:bg-brand-500/25",
        )}
      />
      {content}
    </aside>
  );
});
