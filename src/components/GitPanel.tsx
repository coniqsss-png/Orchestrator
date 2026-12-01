import { useEffect, useState } from "react";
import {
  Check,
  FileCode2,
  FolderOpen,
  GitBranch,
  GitMerge,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  AGENT_DESCRIPTORS,
  AGENT_ORDER,
  type AgentId,
  type GitFileChange,
  type GitStatusSnapshot,
  type Thread,
  type Workspace,
} from "../../shared/types";
import { cn } from "../lib/utils";

/** Small semantic tint for a git status code (presentation only). */
function statusCodeClass(code: string): string {
  if (code.includes("D")) return "bg-rose-50 text-rose-600";
  if (code.includes("U") || code.includes("A") || code.includes("?")) return "bg-emerald-50 text-emerald-600";
  if (code.includes("M") || code.includes("R")) return "bg-amber-50 text-amber-600";
  return "bg-zinc-100 text-zinc-600";
}

interface GitPanelProps {
  workspace: Workspace;
  thread: Thread;
  effectiveCwd?: string;
  refreshSignal: number;
  embedded?: boolean;
  onClearSession: (agentId: AgentId, memberId?: string) => Promise<void>;
  onQuoteDiff?: (prompt: string) => void;
  onOpenFile?: (filePath: string) => void;
  onMergeWorktree?: () => Promise<void>;
  onRemoveWorktree?: () => Promise<void>;
}

export function GitPanel({
  workspace,
  thread,
  effectiveCwd,
  refreshSignal,
  embedded = false,
  onClearSession,
  onQuoteDiff,
  onOpenFile,
  onMergeWorktree,
  onRemoveWorktree,
}: GitPanelProps) {
  const [status, setStatus] = useState<GitStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{ path: string; staged: boolean } | null>(null);
  const [diffText, setDiffText] = useState("");
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [commitFeedback, setCommitFeedback] = useState<string | null>(null);
  const [worktreeBusy, setWorktreeBusy] = useState(false);

  const api = window.orchestrator;
  const cwd = effectiveCwd || thread.worktreePath || workspace.path;

  const loadStatus = async () => {
    if (!api) return;
    setLoading(true);
    try {
      const next = await api.getGitStatus(cwd);
      setStatus(next);
      if (selectedFile) {
        const stillExists = next.files.some((item) => item.path === selectedFile.path);
        if (!stillExists) {
          setSelectedFile(null);
          setDiffText("");
          setSelectedRange(null);
        } else {
          const nextDiff = await api.getGitDiff(cwd, selectedFile.path, selectedFile.staged);
          setDiffText(nextDiff);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelectedFile(null);
    setDiffText("");
    setSelectedRange(null);
    setCommitFeedback(null);
    void loadStatus();
  }, [cwd, refreshSignal]);

  const handleSelectFile = async (file: GitFileChange) => {
    if (!api) return;
    const useStaged = file.staged && !file.unstaged;
    setSelectedFile({ path: file.path, staged: useStaged });
    setSelectedRange(null);
    const diff = await api.getGitDiff(cwd, file.path, useStaged);
    setDiffText(diff);
  };

  const handleToggleStage = async (file: GitFileChange) => {
    if (!api) return;
    const next =
      file.staged && !file.unstaged
        ? await api.unstageFile(cwd, file.path)
        : await api.stageFile(cwd, file.path);
    setStatus(next);
  };

  const handleStageAll = async () => {
    if (!api) return;
    const next = await api.stageAll(cwd);
    setStatus(next);
  };

  const handleCommit = async () => {
    if (!api || !commitMessage.trim()) return;
    const result = await api.commitGit(cwd, commitMessage);
    if (result.ok) {
      setCommitMessage("");
      setCommitFeedback(`已提交 ${result.hash ?? ""}`);
      await loadStatus();
    } else {
      setCommitFeedback(result.error ?? "提交失败");
    }
  };

  const diffLines = diffText ? diffText.split(/\r?\n/) : [];

  const handleLineClick = (index: number, shiftKey: boolean) => {
    if (!onQuoteDiff) return;
    if (shiftKey && selectedRange) {
      setSelectedRange({
        start: Math.min(selectedRange.start, index),
        end: Math.max(selectedRange.end, index),
      });
    } else if (selectedRange && selectedRange.start === index && selectedRange.end === index) {
      setSelectedRange(null);
    } else {
      setSelectedRange({ start: index, end: index });
    }
  };

  const handleQuoteCurrentDiff = () => {
    if (!onQuoteDiff || !selectedFile || !diffText) return;
    const snippet = selectedRange
      ? diffLines.slice(selectedRange.start, selectedRange.end + 1).join("\n")
      : diffText.slice(0, 3000);
    onQuoteDiff(
      `关于 #${selectedFile.path} 的以下改动：\n\`\`\`diff\n${snippet}\n\`\`\`\n请帮我检查并调整：`,
    );
  };

  const hasStagedFiles = Boolean(status?.files.some((file) => file.staged));

  const body = (
    <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
      {!embedded && (
        <div className="rounded-xl border border-zinc-200/80 bg-white p-3 shadow-card">
          <div className="mb-2 text-[11px] font-medium text-zinc-400">独立会话上下文</div>
          <div className="space-y-1.5">
            {thread.memberSessionIds && Object.keys(thread.memberSessionIds).length > 0
              ? Object.entries(thread.memberSessionIds).map(([participantKey, sid]) => {
                  const agentPart = participantKey.split("::")[0] as AgentId;
                  const modelPart = participantKey.split("::").slice(1).join("::");
                  const cleanModel = modelPart.includes("::")
                    ? modelPart.split("::").slice(1).join("::")
                    : modelPart;
                  const label = cleanModel || AGENT_DESCRIPTORS[agentPart]?.shortName || participantKey;
                  return (
                    <div
                      key={participantKey}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate font-mono text-zinc-700" title={participantKey}>
                        @{label}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="max-w-28 truncate font-mono text-[10px] text-zinc-400" title={sid}>
                          {sid}
                        </span>
                        <button
                          type="button"
                          onClick={() => void onClearSession(agentPart, participantKey)}
                          title="重置此模型上下文"
                          className="rounded-md p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              : AGENT_ORDER.map((agentId) => {
                  const desc = AGENT_DESCRIPTORS[agentId];
                  const sid = thread.providerSessionIds[agentId];
                  return (
                    <div key={agentId} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-zinc-700">{desc.shortName}</span>
                      {sid ? (
                        <div className="flex items-center gap-1.5">
                          <span className="max-w-32 truncate font-mono text-[10px] text-zinc-400" title={sid}>
                            {sid}
                          </span>
                          <button
                            type="button"
                            onClick={() => void onClearSession(agentId)}
                            title="重置上下文"
                            className="rounded-md p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-zinc-300">未建立</span>
                      )}
                    </div>
                  );
                })}
          </div>
        </div>
      )}

      {thread.worktreeBranch && (
        <div className="rounded-xl border border-brand-100 bg-brand-50/40 p-3 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <GitMerge className="h-3.5 w-3.5 shrink-0 text-brand-600" />
              <span className="truncate font-mono text-xs font-semibold text-zinc-900">
                Worktree: {thread.worktreeBranch}
              </span>
            </div>
            <span className="shrink-0 rounded-full bg-brand-100/70 px-2 py-0.5 text-[10px] font-medium text-brand-700">
              隔离分支
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
            本会话的修改在独立目录执行，不影响主工作区。提交改动后可一键合并回主分支。
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {onMergeWorktree && (
              <button
                type="button"
                disabled={worktreeBusy}
                onClick={async () => {
                  setWorktreeBusy(true);
                  try {
                    await onMergeWorktree();
                  } finally {
                    setWorktreeBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-medium text-white shadow-card transition hover:bg-brand-700 disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
              >
                <GitMerge className="h-3 w-3" />
                <span>合并回主分支</span>
              </button>
            )}
            {onRemoveWorktree && (
              <button
                type="button"
                disabled={worktreeBusy}
                onClick={async () => {
                  setWorktreeBusy(true);
                  try {
                    await onRemoveWorktree();
                  } finally {
                    setWorktreeBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 shadow-card transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" />
                <span>清理 Worktree</span>
              </button>
            )}
          </div>
        </div>
      )}

      {!status || !status.isGitRepo ? (
        <div className="rounded-xl border border-zinc-200/80 bg-white p-4 text-xs text-zinc-500 shadow-card">
          当前目录不是 Git 仓库。
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-zinc-200/80 bg-white p-3 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch className="h-3.5 w-3.5 text-zinc-500" />
                <span className="font-mono text-xs font-semibold text-zinc-900">{status.branch}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-zinc-400">{status.files.length} 个变更</span>
                {embedded && (
                  <button
                    type="button"
                    onClick={() => void loadStatus()}
                    title="刷新 Git 状态"
                    className="rounded-lg p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
                  </button>
                )}
              </div>
            </div>
            {status.headSummary && (
              <div className="mt-1 truncate font-mono text-[11px] text-zinc-400" title={status.headSummary}>
                {status.headSummary}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[11px] font-medium text-zinc-500">变更文件</span>
              {status.files.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleStageAll()}
                  className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-600 transition hover:bg-brand-50 hover:text-brand-700"
                >
                  全部暂存
                </button>
              )}
            </div>

            {status.files.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-200 bg-white/70 px-3.5 py-3 text-xs text-zinc-400">
                工作区干净，暂无未提交改动。
              </div>
            ) : (
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {status.files.map((file) => {
                  const selected = selectedFile?.path === file.path;
                  return (
                    <div
                      key={file.path}
                      onClick={() => void handleSelectFile(file)}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition",
                        selected
                          ? "border-brand-200 bg-brand-50/70 text-zinc-900 shadow-card"
                          : "border-zinc-200/70 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50/60 hover:text-zinc-900",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={file.path}>
                        {file.path}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold",
                            statusCodeClass(
                              file.untracked ? "U" : `${file.indexStatus}${file.worktreeStatus}`.trim(),
                            ),
                          )}
                        >
                          {file.untracked ? "U" : `${file.indexStatus}${file.worktreeStatus}`.trim()}
                        </span>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleToggleStage(file);
                          }}
                          title={file.staged && !file.unstaged ? "取消暂存" : "暂存"}
                          className="rounded-md p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
                        >
                          {file.staged && !file.unstaged ? (
                            <Minus className="h-3.5 w-3.5" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {selectedFile && (
            <div className="overflow-hidden rounded-xl border border-zinc-200/80 bg-white shadow-card">
              <div className="flex items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/60 px-3 py-1.5 text-[11px] text-zinc-700">
                <span className="min-w-0 truncate font-mono">{selectedFile.path}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {onOpenFile && (
                    <button
                      type="button"
                      onClick={() => onOpenFile(selectedFile.path)}
                      title="在内置文件预览器中打开完整文件"
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-white px-2 py-0.5 text-[10.5px] font-medium text-zinc-600 transition hover:border-zinc-300 hover:text-zinc-950"
                    >
                      <FileCode2 className="h-2.5 w-2.5" />
                      <span>查看文件</span>
                    </button>
                  )}
                  {onQuoteDiff && diffText && (
                    <button
                      type="button"
                      onClick={handleQuoteCurrentDiff}
                      title="点击或 Shift+点击选中 Diff 行，发送到输入框提问"
                      className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-0.5 text-[10.5px] font-medium text-brand-700 ring-1 ring-inset ring-brand-100 transition hover:bg-brand-100"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      <span>
                        {selectedRange
                          ? `引用选中 ${selectedRange.end - selectedRange.start + 1} 行`
                          : "引用 Diff 提问"}
                      </span>
                    </button>
                  )}
                  <span className="text-[10px] text-zinc-400">
                    {selectedFile.staged ? "已暂存" : "工作区"}
                  </span>
                </div>
              </div>
              <div className="max-h-96 overflow-auto py-2">
                {diffLines.length > 0 ? (
                  diffLines.map((line, index) => {
                    const isSelected =
                      selectedRange !== null &&
                      index >= selectedRange.start &&
                      index <= selectedRange.end;
                    let styleClass = "border-l-2 border-l-transparent text-zinc-600";
                    if (line.startsWith("+") && !line.startsWith("+++")) {
                      styleClass = "border-l-2 border-l-emerald-400 bg-emerald-50 text-emerald-800";
                    } else if (line.startsWith("-") && !line.startsWith("---")) {
                      styleClass = "border-l-2 border-l-rose-300 bg-rose-50 text-rose-700";
                    } else if (line.startsWith("@@")) {
                      styleClass =
                        "border-l-2 border-l-brand-200 bg-brand-50/60 font-medium text-brand-700";
                    }
                    return (
                      <div
                        key={index}
                        onClick={(event) => handleLineClick(index, event.shiftKey)}
                        className={cn(
                          "cursor-pointer px-2.5 font-mono text-[11px] leading-[1.6] whitespace-pre transition select-none",
                          isSelected
                            ? "border-l-2 border-l-brand-500 bg-brand-100/80 text-brand-900"
                            : styleClass,
                        )}
                      >
                        {line || " "}
                      </div>
                    );
                  })
                ) : (
                  <div className="px-3 py-2 text-xs text-zinc-400">无差异内容</div>
                )}
              </div>
            </div>
          )}

          <div className="space-y-2 rounded-xl border border-zinc-200/80 bg-white p-3 shadow-card">
            <input
              type="text"
              value={commitMessage}
              onChange={(event) => setCommitMessage(event.target.value)}
              placeholder="输入提交信息…"
              className="field w-full px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] text-zinc-500">{commitFeedback ?? ""}</span>
              <button
                type="button"
                disabled={!hasStagedFiles || !commitMessage.trim()}
                onClick={() => void handleCommit()}
                className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 disabled:shadow-none"
              >
                <Check className="h-3.5 w-3.5" />
                <span>提交</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );

  if (embedded) {
    return <div className="flex min-h-0 flex-1 flex-col bg-zinc-50/60">{body}</div>;
  }

  return (
    <aside className="flex h-full w-88 shrink-0 flex-col overflow-hidden rounded-[14px] bg-zinc-50/60 shadow-panel">
      <div className="flex h-11 items-center justify-between border-b border-zinc-100 bg-white px-3.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-700">
          <GitBranch className="h-3.5 w-3.5 text-zinc-500" />
          <span>工作区与 Git</span>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void api?.openInFinder(workspace.path)}
            title="在访达中打开"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void api?.openInTerminal(workspace.path)}
            title="在终端中打开"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void loadStatus()}
            title="刷新"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>
      {body}
    </aside>
  );
}
