import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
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
  PreviewWorkspaceState,
  Workspace,
} from "../../shared/types";
import { cn } from "../lib/utils";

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

function normalizeAddressInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(?:localhost|127\.0\.0\.1|\[::1\]|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^:\d+/.test(trimmed)) {
    return `http://localhost${trimmed}`;
  }
  return `https://${trimmed}`;
}

export function PreviewPanel({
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

  const [activeUrl, setActiveUrl] = useState("");
  const [addressInput, setAddressInput] = useState("");
  const [pageTitle, setPageTitle] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [webviewReady, setWebviewReady] = useState(false);

  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [customCommand, setCustomCommand] = useState("");
  const [customCwd, setCustomCwd] = useState("");
  const [showCommandEditor, setShowCommandEditor] = useState(false);

  const [showLogs, setShowLogs] = useState(false);
  const [logTab, setLogTab] = useState<"server" | "console">("server");
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [captureFlash, setCaptureFlash] = useState(false);

  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const lastAutoLoadedUrlRef = useRef<string | null>(null);

  const api = window.orchestrator;

  const targets = previewState?.targets ?? [];
  const activeTarget = useMemo(
    () =>
      targets.find((item) => item.id === selectedTargetId) ??
      targets.find((item) => item.id === previewState?.activeTargetId) ??
      targets[0] ??
      null,
    [targets, selectedTargetId, previewState?.activeTargetId],
  );

  // Sync target defaults when switching workspace or when detection arrives
  useEffect(() => {
    setActiveUrl("");
    setAddressInput("");
    setPageTitle("");
    setLoadError(null);
    setConsoleLogs([]);
    lastAutoLoadedUrlRef.current = null;
    setSelectedTargetId("");
    setCustomCommand("");
    setCustomCwd("");
  }, [workspace.path]);

  useEffect(() => {
    if (!previewState) return;
    if (!selectedTargetId && previewState.activeTargetId) {
      setSelectedTargetId(previewState.activeTargetId);
    }
    if (!customCommand && activeTarget?.devCommand) {
      setCustomCommand(
        activeTarget.devCommand === "__builtin_static__" ? "" : activeTarget.devCommand,
      );
    }
    if (!customCwd && activeTarget?.cwd) {
      setCustomCwd(activeTarget.cwd);
    }
  }, [previewState, activeTarget, selectedTargetId, customCommand, customCwd]);

  // Auto-load detected dev server URL when it starts up
  useEffect(() => {
    const detected = previewState?.detectedUrl;
    if (!detected) return;
    if (lastAutoLoadedUrlRef.current !== detected) {
      lastAutoLoadedUrlRef.current = detected;
      setActiveUrl(detected);
      setAddressInput(detected);
      setLoadError(null);
    }
  }, [previewState?.detectedUrl]);

  // Open logs drawer automatically if dev server or build hits an error
  useEffect(() => {
    if (previewState?.buildStatus === "error" || previewState?.devStatus === "error") {
      setShowLogs(true);
      setLogTab("server");
    }
  }, [previewState?.buildStatus, previewState?.devStatus]);

  // Auto-reload static preview after an agent turn finishes editing files
  useEffect(() => {
    if (
      refreshSignal > 0 &&
      activeUrl &&
      previewState?.devCommand === "__builtin_static__" &&
      webviewRef.current &&
      webviewReady
    ) {
      try {
        webviewRef.current.reload();
      } catch {
        // ignore if webview not mounted
      }
    }
  }, [refreshSignal, activeUrl, previewState?.devCommand, webviewReady]);

  // Scroll logs to bottom when drawer is open
  useEffect(() => {
    if (showLogs) {
      logsEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
    }
  }, [showLogs, logTab, previewState?.logs.length, consoleLogs.length]);

  // Attach native Electron <webview> listeners
  useEffect(() => {
    const el = webviewRef.current;
    if (!el || !activeUrl) {
      setWebviewReady(false);
      return;
    }

    const syncNav = () => {
      try {
        setCanGoBack(el.canGoBack());
        setCanGoForward(el.canGoForward());
        const currentUrl = el.getURL();
        if (currentUrl) setAddressInput(currentUrl);
      } catch {
        // guest not ready yet
      }
    };

    const onDomReady = () => {
      setWebviewReady(true);
      syncNav();
    };
    const onStartLoading = () => {
      setIsLoading(true);
      setLoadError(null);
    };
    const onStopLoading = () => {
      setIsLoading(false);
      syncNav();
    };
    const onNavigate = (event: Event) => {
      const url = (event as Event & { url?: string }).url;
      if (url) setAddressInput(url);
      syncNav();
    };
    const onTitleUpdated = (event: Event) => {
      const title = (event as Event & { title?: string }).title;
      if (title) setPageTitle(title);
    };
    const onFailLoad = (event: Event) => {
      const e = event as Event & {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      // -3 is ERR_ABORTED (normal on redirect / reload)
      if (e.errorCode === -3 || e.isMainFrame === false) return;
      setIsLoading(false);
      setLoadError(e.errorDescription || `加载失败 (code ${e.errorCode ?? "unknown"})`);
    };
    const onConsoleMessage = (event: Event) => {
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
      setConsoleLogs((prev) => [
        ...prev.slice(-199),
        {
          id: `con_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          level,
          message,
          source: e.sourceId ? `${e.sourceId.split("/").pop()}:${e.line ?? 0}` : undefined,
          timestamp: new Date().toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }),
        },
      ]);
    };

    el.addEventListener("dom-ready", onDomReady);
    el.addEventListener("did-start-loading", onStartLoading);
    el.addEventListener("did-stop-loading", onStopLoading);
    el.addEventListener("did-navigate", onNavigate);
    el.addEventListener("did-navigate-in-page", onNavigate);
    el.addEventListener("page-title-updated", onTitleUpdated);
    el.addEventListener("did-fail-load", onFailLoad);
    el.addEventListener("console-message", onConsoleMessage);

    return () => {
      el.removeEventListener("dom-ready", onDomReady);
      el.removeEventListener("did-start-loading", onStartLoading);
      el.removeEventListener("did-stop-loading", onStopLoading);
      el.removeEventListener("did-navigate", onNavigate);
      el.removeEventListener("did-navigate-in-page", onNavigate);
      el.removeEventListener("page-title-updated", onTitleUpdated);
      el.removeEventListener("did-fail-load", onFailLoad);
      el.removeEventListener("console-message", onConsoleMessage);
    };
  }, [activeUrl]);

  // Smooth drag-resize splitter on left edge
  const handleStartResize = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = panelWidth;
    setResizing(true);

    const onMouseMove = (moveEvent: MouseEvent) => {
      const delta = startX - moveEvent.clientX;
      const maxWidth = Math.min(1040, Math.floor(window.innerWidth * 0.68));
      const next = Math.max(380, Math.min(maxWidth, startWidth + delta));
      setPanelWidth(next);
    };

    const onMouseUp = () => {
      setResizing(false);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  }, [panelWidth]);

  const navigateTo = (raw: string) => {
    const normalized = normalizeAddressInput(raw);
    if (!normalized) return;
    setLoadError(null);
    setAddressInput(normalized);
    if (activeUrl && webviewRef.current && webviewReady) {
      if (normalized === activeUrl) {
        webviewRef.current.reload();
      } else {
        setActiveUrl(normalized);
        void webviewRef.current.loadURL(normalized);
      }
    } else {
      setActiveUrl(normalized);
    }
  };

  const handleStartServer = async () => {
    if (!api) return;
    setShowLogs(true);
    setLogTab("server");
    const chosenCommand =
      customCommand.trim() || activeTarget?.devCommand || "";
    const chosenCwd = customCwd.trim() || activeTarget?.cwd || workspace.path;
    const next = await api.startPreviewServer({
      workspacePath: workspace.path,
      targetId: activeTarget?.id,
      cwd: chosenCwd,
      command: chosenCommand,
    });
    onUpdateState(next);
  };

  const handleStopServer = async () => {
    if (!api) return;
    const next = await api.stopPreviewServer(workspace.path);
    onUpdateState(next);
  };

  const handleRunBuild = async () => {
    if (!api) return;
    setShowLogs(true);
    setLogTab("server");
    const next = await api.runPreviewBuild({
      workspacePath: workspace.path,
      targetId: activeTarget?.id,
      cwd: activeTarget?.cwd || workspace.path,
      command: activeTarget?.buildCommand,
    });
    onUpdateState(next);
  };

  const handleCaptureToComposer = async () => {
    if (!api || !webviewRef.current || !activeUrl || capturing) return;
    setCapturing(true);
    try {
      const webContentsId = webviewRef.current.getWebContentsId();
      const attachment = await api.captureWebviewScreenshot(webContentsId);
      onAttachScreenshot(attachment);
      setCaptureFlash(true);
      setTimeout(() => setCaptureFlash(false), 1600);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "截图失败");
    } finally {
      setCapturing(false);
    }
  };

  const handleToggleDevTools = () => {
    const el = webviewRef.current;
    if (!el || !webviewReady) return;
    try {
      if (el.isDevToolsOpened()) el.closeDevTools();
      else el.openDevTools();
    } catch {
      // ignore
    }
  };

  const handleSendErrorsToModel = () => {
    const recentConsoleErrors = consoleLogs
      .filter((item) => item.level === "error")
      .slice(-8)
      .map((item) => `- ${item.message}${item.source ? ` (${item.source})` : ""}`);

    const recentServerErrors = (previewState?.logs ?? [])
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
  const consoleErrorCount = consoleLogs.filter((item) => item.level === "error").length;
  const hasFixableErrors =
    consoleErrorCount > 0 ||
    previewState?.buildStatus === "error" ||
    previewState?.devStatus === "error";

  const effectiveResizing = resizing || externalResizing;

  const content = (
    <>
      {/* Row 1: Browser Chrome & Navigation Bar */}
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-zinc-200/80 bg-[#fafafa] px-2.5">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={!canGoBack || !activeUrl}
            onClick={() => webviewRef.current?.goBack()}
            title="后退"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canGoForward || !activeUrl}
            onClick={() => webviewRef.current?.goForward()}
            title="前进"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30"
          >
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!activeUrl}
            onClick={() => {
              if (!webviewRef.current) return;
              if (isLoading) webviewRef.current.stop();
              else webviewRef.current.reload();
            }}
            title={isLoading ? "停止加载" : "刷新页面"}
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30"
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
            className="w-full rounded-lg border border-zinc-200/90 bg-white py-1 pr-2.5 pl-8 font-mono text-[11.5px] text-zinc-800 placeholder:text-zinc-400 transition focus:border-zinc-400 focus:outline-none"
          />
        </form>

        {/* Viewport Switcher */}
        <div className="hidden items-center rounded-lg border border-zinc-200/90 bg-white p-0.5 sm:flex">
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
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800",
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
            disabled={!activeUrl || !webviewReady || capturing}
            onClick={() => void handleCaptureToComposer()}
            title="截取当前预览画面并添加到对话框图片"
            className={cn(
              "inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition disabled:opacity-35",
              captureFlash
                ? "bg-zinc-900 text-white"
                : "text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-950",
            )}
          >
            {captureFlash ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Camera className="h-3.5 w-3.5" />
            )}
            <span className="hidden xl:inline">{captureFlash ? "已添加" : "截图"}</span>
          </button>

          <button
            type="button"
            disabled={!activeUrl || !webviewReady}
            onClick={handleToggleDevTools}
            title="打开/关闭页面 DevTools"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30"
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!activeUrl}
            onClick={() => activeUrl && void api?.openExternalUrl(activeUrl)}
            title="在系统默认浏览器中打开"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-30"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>

          {!embedded && onClose && (
            <button
              type="button"
              onClick={onClose}
              title="关闭预览面板"
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Compile & Dev Server Controls */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 bg-white px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          {targets.length > 1 ? (
            <select
              value={activeTarget?.id ?? ""}
              onChange={(event) => {
                const nextId = event.target.value;
                setSelectedTargetId(nextId);
                const found = targets.find((t) => t.id === nextId);
                if (found) {
                  setCustomCommand(found.devCommand === "__builtin_static__" ? "" : found.devCommand);
                  setCustomCwd(found.cwd);
                }
              }}
              className="max-w-36 truncate rounded-lg border border-zinc-200 bg-[#fafafa] px-2 py-1 text-[11.5px] font-medium text-zinc-800 focus:border-zinc-400 focus:outline-none"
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
              className="inline-flex max-w-44 items-center gap-1.5 truncate rounded-lg border border-zinc-200/85 bg-[#fafafa] px-2 py-1 text-[11px] font-medium text-zinc-700"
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
              onClick={() => void handleStopServer()}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-800 transition hover:bg-zinc-100"
            >
              {previewState?.devStatus === "starting" ? (
                <Loader2 className="h-3 w-3 animate-spin text-zinc-900" />
              ) : (
                <Square className="h-2.5 w-2.5 fill-current text-zinc-900" />
              )}
              <span>{previewState?.devStatus === "starting" ? "启动中…" : "停止"}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartServer()}
              disabled={!customCommand.trim() && !activeTarget?.devCommand}
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white transition hover:bg-zinc-700 disabled:bg-zinc-200 disabled:text-zinc-400"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>启动预览</span>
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
                  ? "border-zinc-900 bg-zinc-900 text-white"
                  : "border-zinc-200/90 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50",
              )}
            >
              {isBuilding ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : previewState?.buildStatus === "success" ? (
                <Check className="h-3 w-3 text-zinc-900" />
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
                ? "bg-zinc-900 text-white"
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
                ? "border-zinc-900 bg-zinc-900 text-white"
                : "border-zinc-200/85 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
            )}
          >
            <Terminal className="h-3 w-3" />
            <span>日志</span>
            {consoleErrorCount > 0 && (
              <span
                className={cn(
                  "rounded-full px-1.5 font-mono text-[10px] font-semibold tabular-nums",
                  showLogs ? "bg-white/20 text-white" : "bg-zinc-900 text-white",
                )}
              >
                {consoleErrorCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Optional Custom Command Drawer */}
      {showCommandEditor && (
        <div className="space-y-2 border-b border-zinc-200/80 bg-[#fafafa] px-3 py-2.5 text-xs">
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
                className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-900 focus:border-zinc-400 focus:outline-none"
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
                className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-900 focus:border-zinc-400 focus:outline-none"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCommandEditor(false)}
              className="rounded-lg px-2.5 py-1 text-[11px] text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900"
            >
              收起
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCommandEditor(false);
                void handleStartServer();
              }}
              className="rounded-lg bg-zinc-900 px-3 py-1 text-[11px] font-medium text-white hover:bg-zinc-700"
            >
              用此命令启动
            </button>
          </div>
        </div>
      )}

      {/* Main Browser Viewport Area */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#f4f4f5]">
        {isLoading && (
          <div className="absolute top-0 right-0 left-0 z-20 h-0.5 overflow-hidden bg-zinc-200">
            <div className="h-full w-1/3 animate-pulse bg-zinc-900" />
          </div>
        )}

        {/* Transparent overlay while dragging splitter so <webview> does not eat mouse events */}
        {effectiveResizing && <div className="absolute inset-0 z-30 cursor-col-resize bg-transparent" />}

        {activeUrl ? (
          <div
            className={cn(
              "relative flex min-h-0 flex-1 justify-center overflow-auto",
              viewport === "desktop" ? "bg-white p-0" : "p-4",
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
                viewport !== "desktop" &&
                  "rounded-2xl border border-zinc-300/90 shadow-[0_10px_34px_rgba(0,0,0,0.08)]",
              )}
            >
              {viewport !== "desktop" && (
                <div className="flex shrink-0 items-center justify-between border-b border-zinc-200/80 bg-[#fafafa] px-3 py-1 font-mono text-[10.5px] text-zinc-500">
                  <span className="truncate">{pageTitle || activeUrl}</span>
                  <span className="shrink-0">{viewport === "mobile" ? "390px" : "768px"}</span>
                </div>
              )}

              <webview
                ref={(node) => {
                  webviewRef.current = node as ElectronWebviewElement | null;
                }}
                src={activeUrl}
                partition="persist:orchestrator-preview"
                className="h-full w-full flex-1 bg-white"
              />

              {loadError && (
                <div className="absolute inset-x-4 bottom-4 z-20 flex items-center justify-between gap-3 rounded-xl border border-zinc-300 bg-white/95 px-3.5 py-2.5 text-xs shadow-lg backdrop-blur-md">
                  <div className="flex min-w-0 items-center gap-2 text-zinc-700">
                    <AlertCircle className="h-4 w-4 shrink-0 text-zinc-900" />
                    <span className="truncate">{loadError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setLoadError(null);
                      webviewRef.current?.reload();
                    }}
                    className="shrink-0 rounded-lg bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-zinc-700"
                  >
                    重试
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center bg-white p-6">
            <div className="w-full max-w-sm space-y-5 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl border border-zinc-200/90 bg-[#fafafa] text-zinc-900 shadow-2xs">
                <Globe className="h-5 w-5" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-[15px] font-semibold tracking-tight text-zinc-950">
                  内置实时预览浏览器
                </h3>
                <p className="text-xs leading-relaxed text-zinc-500">
                  一键编译并启动前端开发服务，实时查看模型改动效果；支持一键截图发回对话框继续微调。
                </p>
              </div>

              {activeTarget && (
                <div className="rounded-xl border border-zinc-200/90 bg-[#fafafa] px-3.5 py-3 text-left text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900">{activeTarget.label}</span>
                    <span className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600">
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
                    disabled={devRunning}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-4 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {devRunning ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5 fill-current" />
                    )}
                    <span>{devRunning ? "正在启动服务…" : "启动开发预览"}</span>
                  </button>
                )}

                {activeTarget?.buildCommand && (
                  <button
                    type="button"
                    onClick={() => void handleRunBuild()}
                    disabled={isBuilding}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-50"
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
                    className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 font-mono text-[11.5px] text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded-xl border border-zinc-200 bg-[#fafafa] px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950"
                  >
                    打开
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Server / Build / Console Drawer */}
      {showLogs && (
        <div className="flex h-52 shrink-0 flex-col border-t border-zinc-200/90 bg-[#fafafa]">
          <div className="flex items-center justify-between border-b border-zinc-200/80 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setLogTab("server")}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[11.5px] font-medium transition",
                  logTab === "server"
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900",
                )}
              >
                服务与编译 ({previewState?.logs.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setLogTab("console")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium transition",
                  logTab === "console"
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900",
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
                  className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-zinc-700"
                >
                  <Sparkles className="h-3 w-3" />
                  <span>发给模型修复</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (logTab === "server") {
                    void api?.clearPreviewLogs(workspace.path).then(onUpdateState);
                  } else {
                    setConsoleLogs([]);
                  }
                }}
                title="清空日志"
                className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900"
              >
                <Trash2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setShowLogs(false)}
                title="收起日志"
                className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto bg-white px-3 py-2 font-mono text-[11px] leading-relaxed">
            {logTab === "server" ? (
              previewState && previewState.logs.length > 0 ? (
                previewState.logs.map((entry) => (
                  <div
                    key={entry.id}
                    className={cn(
                      "break-all whitespace-pre-wrap",
                      entry.stream === "stderr"
                        ? "font-medium text-zinc-900"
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
                ))
              ) : (
                <div className="py-4 text-center text-zinc-400">暂无运行或编译日志</div>
              )
            ) : consoleLogs.length > 0 ? (
              consoleLogs.map((entry) => (
                <div
                  key={entry.id}
                  className={cn(
                    "flex items-start gap-2 border-b border-zinc-100 py-1",
                    entry.level === "error"
                      ? "bg-zinc-100/80 px-1.5 font-medium text-zinc-950"
                      : entry.level === "warn"
                        ? "text-zinc-700"
                        : "text-zinc-600",
                  )}
                >
                  <span className="shrink-0 text-[10px] text-zinc-400">{entry.timestamp}</span>
                  <span className="shrink-0 rounded bg-zinc-200/70 px-1 text-[9.5px] font-semibold uppercase text-zinc-700">
                    {entry.level}
                  </span>
                  <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">
                    {entry.message}
                  </span>
                  {entry.source && (
                    <span className="shrink-0 text-[10px] text-zinc-400">{entry.source}</span>
                  )}
                </div>
              ))
            ) : (
              <div className="py-4 text-center text-zinc-400">暂无页面 Console 输出</div>
            )}
            <div ref={logsEndRef} />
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
      style={{ width: `${panelWidth}px` }}
      className="relative flex h-full shrink-0 flex-col border-l border-zinc-200/85 bg-white"
    >
      {/* Draggable Left Resize Splitter */}
      <div
        onMouseDown={handleStartResize}
        title="拖动调整预览宽度"
        className="absolute top-0 bottom-0 -left-1 z-30 w-2 cursor-col-resize transition hover:bg-zinc-900/15"
      />
      {content}
    </aside>
  );
}
