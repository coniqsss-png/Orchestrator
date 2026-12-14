import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  CornerDownLeft,
  Play,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";

import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
} from "../lib/asyncGuards";
import { isImeComposing } from "../lib/keyboard";

export interface TerminalPaneProps {
  cwd: string;
  output: string;
  running: boolean;
  active?: boolean;
  onStart: () => Promise<void>;
  onWrite: (data: string) => Promise<void>;
  onStop: () => Promise<void>;
  onClear: () => Promise<void>;
  onSendOutputToComposer: (prompt: string) => void;
}

const QUICK_COMMANDS = ["git status", "npm test", "npm run build", "ls -la"];
const MAX_HISTORY_PER_CWD = 40;
const MAX_HISTORY_WORKSPACES = 20;
const OUTPUT_CHUNK_LINES = 100;
const MAX_RENDER_LINES = 2500;
const STICK_BOTTOM_THRESHOLD_PX = 48;

// Defensive cleanup for split ANSI CSI/OSC sequences or stray control characters
// eslint-disable-next-line no-control-regex
const RESIDUAL_OSC_RE = /\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\|$)/g;
const RESIDUAL_ANSI_RE =
  // eslint-disable-next-line no-control-regex
  /[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
// eslint-disable-next-line no-control-regex
const STRAY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function sanitizeDisplayOutput(raw: string): string {
  if (!raw) return "";
  // Fast path when no ESC / CR / control characters exist
  // eslint-disable-next-line no-control-regex
  if (!/[\u0000-\u0008\u000b-\u001f\u007f\u009b]/.test(raw)) {
    return raw;
  }
  return raw
    .replace(RESIDUAL_OSC_RE, "")
    .replace(RESIDUAL_ANSI_RE, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(STRAY_CONTROL_RE, "");
}

export function buildTerminalOutputChunks(
  output: string,
  maxRenderLines = MAX_RENDER_LINES,
  chunkLines = OUTPUT_CHUNK_LINES,
): { chunks: string[]; omittedLines: number } {
  const cleaned = sanitizeDisplayOutput(output);
  if (!cleaned) {
    return { chunks: [], omittedLines: 0 };
  }
  const safeMaxLines = Math.max(1, maxRenderLines);
  const safeChunkLines = Math.max(1, chunkLines);
  const allLines = cleaned.split("\n");
  const omitted = allLines.length > safeMaxLines ? allLines.length - safeMaxLines : 0;
  const visibleLines = omitted > 0 ? allLines.slice(-safeMaxLines) : allLines;
  const grouped: string[] = [];
  for (let i = 0; i < visibleLines.length; i += safeChunkLines) {
    grouped.push(visibleLines.slice(i, i + safeChunkLines).join("\n"));
  }
  return { chunks: grouped, omittedLines: omitted };
}

export interface TerminalInputDraftState {
  commandInput: string;
  historyIndex: number;
  draftBeforeHistory: string;
}

export function shouldClearTerminalInputAfterSend(options?: { clearInput?: boolean }): boolean {
  return options?.clearInput !== false;
}

export function resolvePostSendTerminalInputState(
  current: TerminalInputDraftState,
  options?: { clearInput?: boolean },
): TerminalInputDraftState {
  if (!shouldClearTerminalInputAfterSend(options)) {
    return current;
  }
  return {
    commandInput: "",
    historyIndex: -1,
    draftBeforeHistory: "",
  };
}

export function appendCommandHistoryEntry(
  prev: readonly string[],
  entry: string,
  maxEntries = MAX_HISTORY_PER_CWD,
): string[] {
  return [entry, ...prev.filter((item) => item !== entry)].slice(0, maxEntries);
}

export function updateWorkspaceCommandHistory(
  historyByCwd: Map<string, string[]>,
  cwd: string,
  entry: string,
  maxEntriesPerCwd = MAX_HISTORY_PER_CWD,
  maxWorkspaces = MAX_HISTORY_WORKSPACES,
): string[] {
  const prev = historyByCwd.get(cwd) ?? [];
  const next = appendCommandHistoryEntry(prev, entry, maxEntriesPerCwd);
  historyByCwd.delete(cwd);
  historyByCwd.set(cwd, next);
  while (historyByCwd.size > maxWorkspaces) {
    const oldestKey = historyByCwd.keys().next().value;
    if (oldestKey === undefined) break;
    historyByCwd.delete(oldestKey);
  }
  return next;
}

export function areTerminalPanePropsEqual(
  prev: TerminalPaneProps,
  next: TerminalPaneProps,
): boolean {
  const prevActive = prev.active ?? true;
  const nextActive = next.active ?? true;
  if (prevActive !== nextActive) return false;
  if (
    prev.cwd !== next.cwd ||
    prev.running !== next.running ||
    prev.onStart !== next.onStart ||
    prev.onWrite !== next.onWrite ||
    prev.onStop !== next.onStop ||
    prev.onClear !== next.onClear ||
    prev.onSendOutputToComposer !== next.onSendOutputToComposer
  ) {
    return false;
  }
  // Freeze hidden background terminal rendering until the tab becomes visible again
  if (!nextActive) return true;
  return prev.output === next.output;
}

function formatTerminalError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
  return cleaned || fallback;
}

interface TerminalOutputViewProps {
  output: string;
}

const TerminalOutputView = memo(function TerminalOutputView({ output }: TerminalOutputViewProps) {
  const { chunks, omittedLines } = useMemo(() => buildTerminalOutputChunks(output), [output]);

  if (chunks.length === 0) {
    return <span className="text-zinc-400">正在等待终端输出…</span>;
  }

  return (
    <>
      {omittedLines > 0 && (
        <div className="mb-2 rounded-md bg-zinc-100/90 px-2 py-1 text-[10.5px] text-zinc-500 select-none">
          已省略较早的 {omittedLines} 行输出（仅展示最近 {MAX_RENDER_LINES} 行以保持流畅）
        </div>
      )}
      {chunks.map((chunk, idx) => (
        <div
          key={idx}
          style={
            chunks.length > 2
              ? { contentVisibility: "auto", containIntrinsicSize: "auto 1920px" }
              : undefined
          }
          className="whitespace-pre-wrap break-all"
        >
          {chunk}
        </div>
      ))}
    </>
  );
});

export const TerminalPane = memo(function TerminalPane({
  cwd,
  output,
  running,
  active = true,
  onStart,
  onWrite,
  onStop,
  onClear,
  onSendOutputToComposer,
}: TerminalPaneProps) {
  const [commandInput, setCommandInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [frozenOutput, setFrozenOutput] = useState("");
  const [prevActive, setPrevActive] = useState(active);
  const [prevCwd, setPrevCwd] = useState(cwd);

  if (prevActive !== active || prevCwd !== cwd) {
    setPrevActive(active);
    setPrevCwd(cwd);
    if (!active) {
      setFrozenOutput(prevCwd === cwd ? output : "");
    } else if (frozenOutput) {
      setFrozenOutput("");
    }
  }

  const displayOutput = active ? output : frozenOutput;

  const viewportRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottomRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const draftBeforeHistoryRef = useRef("");
  const historyRef = useRef<string[]>(history);
  const historyByCwdRef = useRef<Map<string, string[]>>(new Map());
  const startedCwdRef = useRef<string | null>(null);
  const activeRef = useRef(active);
  const cwdEpochRef = useRef(0);
  const lifecycleBusyRef = useRef(false);
  const lifecycleSeqRef = useRef(0);
  const onStartRef = useRef(onStart);
  const mountedRef = useRef(true);

  activeRef.current = active;
  historyRef.current = history;
  onStartRef.current = onStart;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cwdEpochRef.current += 1;
      invalidateSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  // Auto-size textarea cleanly up to 4 lines when visible (avoid collapsing to 0px while hidden)
  useEffect(() => {
    if (!active) return;
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 88)}px`;
    }
  }, [commandInput, active]);

  const scrollToBottom = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setIsScrolledUp(false);
    el.scrollTop = el.scrollHeight;
  }, []);

  // Reset per-workspace input/scroll state and start shell once per cwd switch
  useEffect(() => {
    cwdEpochRef.current += 1;
    invalidateSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
    setLifecycleBusy(false);
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    setCommandInput("");
    setHistoryIndex(-1);
    draftBeforeHistoryRef.current = "";
    setTerminalError(null);
    stickToBottomRef.current = true;
    setIsScrolledUp(false);

    if (!cwd) {
      historyRef.current = [];
      setHistory([]);
      startedCwdRef.current = null;
      return;
    }

    const restored = historyByCwdRef.current.get(cwd) ?? [];
    historyRef.current = restored;
    setHistory(restored);

    if (startedCwdRef.current === cwd) return;
    startedCwdRef.current = cwd;
    const targetCwd = cwd;
    void Promise.resolve()
      .then(() => onStartRef.current())
      .catch((error) => {
        if (!mountedRef.current || startedCwdRef.current !== targetCwd) return;
        setTerminalError(formatTerminalError(error, "启动终端失败"));
      });
  }, [cwd]);

  // Focus input smoothly when Terminal tab becomes visible or cwd switches while visible
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      if (stickToBottomRef.current && viewportRef.current) {
        viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
      }
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active, cwd]);

  // Auto-scroll when visible output changes (tracks string identity, not length, so 80KB cap still scrolls)
  useEffect(() => {
    if (!active) {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      return;
    }
    if (!stickToBottomRef.current) return;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = viewportRef.current;
      if (el && stickToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }, [active, displayOutput]);

  const handleViewportScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceToBottom <= STICK_BOTTOM_THRESHOLD_PX;
    stickToBottomRef.current = nearBottom;
    setIsScrolledUp(!nearBottom && el.scrollHeight > el.clientHeight + STICK_BOTTOM_THRESHOLD_PX);
  }, []);

  const hasOutput = useMemo(
    () => displayOutput.length > 0 && /\S/.test(displayOutput),
    [displayOutput],
  );

  const recordHistory = useCallback(
    (entry: string) => {
      if (cwd) {
        const next = updateWorkspaceCommandHistory(historyByCwdRef.current, cwd, entry);
        historyRef.current = next;
        setHistory(next);
        return;
      }
      const next = appendCommandHistoryEntry(historyRef.current, entry);
      historyRef.current = next;
      setHistory(next);
    },
    [cwd],
  );

  const safeWrite = useCallback(
    async (data: string): Promise<boolean> => {
      const epoch = cwdEpochRef.current;
      setTerminalError(null);
      try {
        await onWrite(data);
        return mountedRef.current && cwdEpochRef.current === epoch;
      } catch (error) {
        if (mountedRef.current && cwdEpochRef.current === epoch) {
          setTerminalError(formatTerminalError(error, "写入终端命令失败"));
        }
        return false;
      }
    },
    [onWrite],
  );

  const handleManualStart = useCallback(async () => {
    const seq = beginSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
    if (seq === null) return;
    const epoch = cwdEpochRef.current;
    setLifecycleBusy(true);
    setTerminalError(null);
    try {
      await onStart();
    } catch (error) {
      if (
        mountedRef.current &&
        lifecycleSeqRef.current === seq &&
        cwdEpochRef.current === epoch
      ) {
        setTerminalError(formatTerminalError(error, "启动终端失败"));
      }
    } finally {
      if (finishSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef, seq) && mountedRef.current) {
        setLifecycleBusy(false);
      }
    }
  }, [onStart]);

  const handleStop = useCallback(async () => {
    const seq = beginSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
    if (seq === null) return;
    const epoch = cwdEpochRef.current;
    setLifecycleBusy(true);
    setTerminalError(null);
    try {
      await onStop();
    } catch (error) {
      if (
        mountedRef.current &&
        lifecycleSeqRef.current === seq &&
        cwdEpochRef.current === epoch
      ) {
        setTerminalError(formatTerminalError(error, "停止终端失败"));
      }
    } finally {
      if (finishSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef, seq) && mountedRef.current) {
        setLifecycleBusy(false);
      }
    }
  }, [onStop]);

  const handleClear = useCallback(async () => {
    const seq = beginSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef);
    if (seq === null) return;
    const epoch = cwdEpochRef.current;
    setLifecycleBusy(true);
    setTerminalError(null);
    stickToBottomRef.current = true;
    setIsScrolledUp(false);
    try {
      await onClear();
    } catch (error) {
      if (
        mountedRef.current &&
        lifecycleSeqRef.current === seq &&
        cwdEpochRef.current === epoch
      ) {
        setTerminalError(formatTerminalError(error, "清空终端输出失败"));
      }
    } finally {
      if (finishSingleFlightSeq(lifecycleBusyRef, lifecycleSeqRef, seq) && mountedRef.current) {
        setLifecycleBusy(false);
      }
    }
  }, [onClear]);

  const sendCommand = useCallback(
    async (raw: string, options?: { clearInput?: boolean }) => {
      const epoch = cwdEpochRef.current;
      const trimmed = raw.trim();
      stickToBottomRef.current = true;
      setIsScrolledUp(false);
      if (!trimmed) {
        await safeWrite("\n");
        return;
      }
      const normalizedPayload = raw.replace(/\r\n/g, "\n").replace(/\n+$/, "");
      const ok = await safeWrite(`${normalizedPayload}\n`);
      if (!ok || !mountedRef.current || cwdEpochRef.current !== epoch) return;
      recordHistory(trimmed);
      if (shouldClearTerminalInputAfterSend(options)) {
        setHistoryIndex(-1);
        draftBeforeHistoryRef.current = "";
        setCommandInput("");
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (activeRef.current) {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null;
          if (
            mountedRef.current &&
            activeRef.current &&
            viewportRef.current &&
            stickToBottomRef.current
          ) {
            viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
          }
        });
      }
    },
    [recordHistory, safeWrite],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Do not hijack Enter / navigation while composing CJK IME input
    if (isImeComposing(event)) return;

    const lowerKey = event.key.toLowerCase();

    if (event.ctrlKey && !event.metaKey && !event.altKey) {
      if (lowerKey === "c") {
        event.preventDefault();
        void safeWrite("\x03");
        return;
      }
      if (lowerKey === "l") {
        event.preventDefault();
        void handleClear();
        return;
      }
      if (lowerKey === "u") {
        event.preventDefault();
        setCommandInput("");
        setHistoryIndex(-1);
        draftBeforeHistoryRef.current = "";
        return;
      }
    }

    const el = event.currentTarget;
    const isMultiLine = commandInput.includes("\n");

    if (event.key === "ArrowUp" && history.length > 0) {
      const cursorOnFirstLine = !isMultiLine || !commandInput.slice(0, el.selectionStart).includes("\n");
      if (cursorOnFirstLine) {
        event.preventDefault();
        if (historyIndex === -1) {
          draftBeforeHistoryRef.current = commandInput;
        }
        const next = Math.min(history.length - 1, historyIndex + 1);
        setHistoryIndex(next);
        setCommandInput(history[next] ?? "");
        return;
      }
    }

    if (event.key === "ArrowDown" && historyIndex >= 0) {
      const cursorOnLastLine = !isMultiLine || !commandInput.slice(el.selectionEnd).includes("\n");
      if (cursorOnLastLine) {
        event.preventDefault();
        if (historyIndex <= 0) {
          setHistoryIndex(-1);
          setCommandInput(draftBeforeHistoryRef.current);
        } else {
          const next = historyIndex - 1;
          setHistoryIndex(next);
          setCommandInput(history[next] ?? "");
        }
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendCommand(commandInput);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = event.clipboardData.getData("text/plain");
    if (!pasted || (!pasted.includes("\n") && !pasted.includes("\r"))) {
      return;
    }
    event.preventDefault();
    // Normalize line endings and strip trailing newlines so pasted commands are reviewed before executing
    const cleaned = pasted.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+$/, "");
    const el = event.currentTarget;
    const start = el.selectionStart ?? commandInput.length;
    const end = el.selectionEnd ?? commandInput.length;
    const nextValue = `${el.value.slice(0, start)}${cleaned}${el.value.slice(end)}`;
    setCommandInput(nextValue);
    setHistoryIndex(-1);
    requestAnimationFrame(() => {
      if (mountedRef.current && inputRef.current) {
        const cursor = start + cleaned.length;
        inputRef.current.selectionStart = cursor;
        inputRef.current.selectionEnd = cursor;
      }
    });
  };

  const handleViewportClick = () => {
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) {
      return;
    }
    inputRef.current?.focus();
  };

  const handleSendTail = () => {
    const cleaned = sanitizeDisplayOutput(output).trim();
    const lines = cleaned ? cleaned.split(/\r?\n/).slice(-45).join("\n") : "";
    if (!lines) return;
    onSendOutputToComposer(
      `终端运行输出如下，请帮我分析结果或排查问题：\n\`\`\`\n${lines}\n\`\`\`\n`,
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-white">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/60 px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              running ? "animate-pulse bg-brand-500" : "bg-zinc-300"
            }`}
          />
          <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span className="max-w-44 truncate font-mono text-[11px] text-zinc-600" title={cwd}>
            {cwd.split("/").pop() || cwd}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {hasOutput && (
            <button
              type="button"
              onClick={handleSendTail}
              title="将最近终端输出发送到输入框让模型分析"
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
            >
              <Sparkles className="h-3 w-3" />
              <span>发给模型</span>
            </button>
          )}

          {running ? (
            <>
              <button
                type="button"
                disabled={lifecycleBusy}
                onClick={() => {
                  if (lifecycleBusyRef.current) return;
                  void safeWrite("\x03");
                }}
                title="发送 Ctrl+C 中断当前前台命令"
                className="rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[10.5px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-40"
              >
                ^C
              </button>
              <button
                type="button"
                disabled={lifecycleBusy}
                onClick={() => void handleStop()}
                title="关闭终端进程"
                className="rounded-lg p-1 text-zinc-500 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={lifecycleBusy}
              onClick={() => void handleManualStart()}
              className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700 disabled:opacity-50"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>启动终端</span>
            </button>
          )}

          <button
            type="button"
            disabled={lifecycleBusy}
            onClick={() => void handleClear()}
            title="清空屏幕输出 (Ctrl+L)"
            className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Command Chips */}
      <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-zinc-100 bg-white px-3 py-1.5">
        {QUICK_COMMANDS.map((cmd) => (
          <button
            key={cmd}
            type="button"
            onClick={() => {
              void sendCommand(cmd, { clearInput: false });
              inputRef.current?.focus();
            }}
            className="shrink-0 rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[10.5px] text-zinc-600 transition hover:bg-brand-50 hover:text-brand-700"
          >
            {cmd}
          </button>
        ))}
      </div>

      {terminalError && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-100 bg-rose-50/80 px-3 py-1.5 text-[11px] text-rose-700">
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
            <span className="truncate" title={terminalError}>
              {terminalError}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setTerminalError(null)}
            className="shrink-0 rounded p-0.5 text-rose-400 transition hover:bg-rose-100 hover:text-rose-700"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Live Output Viewport */}
      <div className="relative flex min-h-0 flex-1 flex-col bg-zinc-50/70">
        <div
          ref={viewportRef}
          onScroll={handleViewportScroll}
          onClick={handleViewportClick}
          className="flex-1 overflow-y-auto px-3.5 py-3 font-mono text-[12px] leading-[1.6] text-zinc-800"
        >
          <TerminalOutputView output={displayOutput} />
        </div>

        {isScrolledUp && (
          <button
            type="button"
            onClick={scrollToBottom}
            title="滚动到最新输出并恢复自动跟随"
            className="absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-pop backdrop-blur-sm transition hover:border-zinc-300 hover:bg-white hover:text-zinc-950"
          >
            <ArrowDown className="h-3 w-3 text-brand-600" />
            <span>回到底部</span>
          </button>
        )}
      </div>

      {/* Interactive Command Line Input */}
      <div className="flex shrink-0 items-end gap-2 border-t border-zinc-100 bg-white px-3 py-2">
        <span className="pb-1 font-mono text-xs font-semibold text-brand-500 select-none">$</span>
        <textarea
          ref={inputRef}
          rows={1}
          value={commandInput}
          onChange={(event) => {
            setCommandInput(event.target.value);
            if (historyIndex !== -1) setHistoryIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          spellCheck={false}
          placeholder="输入命令按 Enter 执行（↑↓ 翻历史，Ctrl+C 中断）…"
          className="max-h-22 min-w-0 flex-1 resize-none bg-transparent py-0.5 font-mono text-xs leading-5 text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void sendCommand(commandInput)}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
        >
          <CornerDownLeft className="h-3 w-3" />
          <span>执行</span>
        </button>
      </div>
    </div>
  );
}, areTerminalPanePropsEqual);
