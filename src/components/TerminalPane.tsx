import { useEffect, useRef, useState } from "react";
import {
  CornerDownLeft,
  Play,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Trash2,
} from "lucide-react";

interface TerminalPaneProps {
  cwd: string;
  output: string;
  running: boolean;
  onStart: () => Promise<void>;
  onWrite: (data: string) => Promise<void>;
  onStop: () => Promise<void>;
  onClear: () => Promise<void>;
  onSendOutputToComposer: (prompt: string) => void;
}

const QUICK_COMMANDS = ["git status", "npm test", "npm run build", "ls -la"];

export function TerminalPane({
  cwd,
  output,
  running,
  onStart,
  onWrite,
  onStop,
  onClear,
  onSendOutputToComposer,
}: TerminalPaneProps) {
  const [commandInput, setCommandInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void onStart();
  }, [cwd]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
  }, [output.length]);

  const sendCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      await onWrite("\n");
      return;
    }
    setHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 40));
    setHistoryIndex(-1);
    setCommandInput("");
    await onWrite(`${trimmed}\n`);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      void onWrite("\x03");
      return;
    }
    if (event.key === "ArrowUp" && history.length > 0) {
      event.preventDefault();
      const next = Math.min(history.length - 1, historyIndex + 1);
      setHistoryIndex(next);
      setCommandInput(history[next] ?? "");
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (historyIndex <= 0) {
        setHistoryIndex(-1);
        setCommandInput("");
      } else {
        const next = historyIndex - 1;
        setHistoryIndex(next);
        setCommandInput(history[next] ?? "");
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void sendCommand(commandInput);
    }
  };

  const handleSendTail = () => {
    const lines = output.trim().split(/\r?\n/).slice(-45).join("\n");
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
          {output.trim().length > 0 && (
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
                onClick={() => void onWrite("\x03")}
                title="发送 Ctrl+C 中断当前前台命令"
                className="rounded-lg border border-zinc-200 bg-white px-2 py-1 font-mono text-[10.5px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
              >
                ^C
              </button>
              <button
                type="button"
                onClick={() => void onStop()}
                title="关闭终端进程"
                className="rounded-lg p-1 text-zinc-500 transition hover:bg-rose-50 hover:text-rose-600"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void onStart()}
              className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>启动终端</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void onClear()}
            title="清空屏幕输出"
            className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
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
              void sendCommand(cmd);
              inputRef.current?.focus();
            }}
            className="shrink-0 rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-[10.5px] text-zinc-600 transition hover:bg-brand-50 hover:text-brand-700"
          >
            {cmd}
          </button>
        ))}
      </div>

      {/* Live Output Viewport */}
      <div
        onClick={() => inputRef.current?.focus()}
        className="flex-1 overflow-y-auto bg-zinc-50/70 px-3.5 py-3 font-mono text-[12px] leading-[1.6] text-zinc-800 whitespace-pre-wrap break-all"
      >
        {output || <span className="text-zinc-400">正在等待终端输出…</span>}
        <div ref={endRef} />
      </div>

      {/* Interactive Command Line Input */}
      <div className="flex shrink-0 items-center gap-2 border-t border-zinc-100 bg-white px-3 py-2">
        <span className="font-mono text-xs font-semibold text-brand-500 select-none">$</span>
        <input
          ref={inputRef}
          type="text"
          value={commandInput}
          onChange={(event) => setCommandInput(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="输入命令按 Enter 执行（↑↓ 翻历史，Ctrl+C 中断）…"
          className="min-w-0 flex-1 bg-transparent font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void sendCommand(commandInput)}
          className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700"
        >
          <CornerDownLeft className="h-3 w-3" />
          <span>执行</span>
        </button>
      </div>
    </div>
  );
}
