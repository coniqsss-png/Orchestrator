import { useEffect, useState } from "react";
import {
  Check,
  FolderOpen,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal,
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

interface GitPanelProps {
  workspace: Workspace;
  thread: Thread;
  refreshSignal: number;
  embedded?: boolean;
  onClearSession: (agentId: AgentId, memberId?: string) => Promise<void>;
}

function renderDiffLines(diff: string) {
  const lines = diff.split(/\r?\n/);
  return lines.map((line, index) => {
    let styleClass = "border-l-2 border-l-transparent text-zinc-600";
    if (line.startsWith("+") && !line.startsWith("+++")) {
      styleClass = "border-l-2 border-l-zinc-900 bg-zinc-100/90 font-medium text-zinc-950";
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      styleClass = "border-l-2 border-l-zinc-300 bg-zinc-50 text-zinc-400";
    } else if (line.startsWith("@@")) {
      styleClass = "border-l-2 border-l-zinc-400 bg-zinc-100/60 font-medium text-zinc-500";
    }
    return (
      <div
        key={index}
        className={cn("px-2.5 font-mono text-[11px] leading-[1.6] whitespace-pre", styleClass)}
      >
        {line || " "}
      </div>
    );
  });
}

export function GitPanel({
  workspace,
  thread,
  refreshSignal,
  embedded = false,
  onClearSession,
}: GitPanelProps) {
  const [status, setStatus] = useState<GitStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{ path: string; staged: boolean } | null>(null);
  const [diffText, setDiffText] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [commitFeedback, setCommitFeedback] = useState<string | null>(null);

  const api = window.orchestrator;

  const loadStatus = async () => {
    if (!api) return;
    setLoading(true);
    try {
      const next = await api.getGitStatus(workspace.path);
      setStatus(next);
      if (selectedFile) {
        const stillExists = next.files.some((item) => item.path === selectedFile.path);
        if (!stillExists) {
          setSelectedFile(null);
          setDiffText("");
        } else {
          const nextDiff = await api.getGitDiff(workspace.path, selectedFile.path, selectedFile.staged);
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
    setCommitFeedback(null);
    void loadStatus();
  }, [workspace.path, refreshSignal]);

  const handleSelectFile = async (file: GitFileChange) => {
    if (!api) return;
    const useStaged = file.staged && !file.unstaged;
    setSelectedFile({ path: file.path, staged: useStaged });
    const diff = await api.getGitDiff(workspace.path, file.path, useStaged);
    setDiffText(diff);
  };

  const handleToggleStage = async (file: GitFileChange) => {
    if (!api) return;
    const next =
      file.staged && !file.unstaged
        ? await api.unstageFile(workspace.path, file.path)
        : await api.stageFile(workspace.path, file.path);
    setStatus(next);
  };

  const handleStageAll = async () => {
    if (!api) return;
    const next = await api.stageAll(workspace.path);
    setStatus(next);
  };

  const handleCommit = async () => {
    if (!api || !commitMessage.trim()) return;
    const result = await api.commitGit(workspace.path, commitMessage);
    if (result.ok) {
      setCommitMessage("");
      setCommitFeedback(`已提交 ${result.hash ?? ""}`);
      await loadStatus();
    } else {
      setCommitFeedback(result.error ?? "提交失败");
    }
  };

  const hasStagedFiles = Boolean(status?.files.some((file) => file.staged));

  const body = (
    <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
      {!embedded && (
        <div className="rounded-xl border border-zinc-200/90 bg-white p-3">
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
                          className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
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
                            className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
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

      {!status || !status.isGitRepo ? (
        <div className="rounded-xl border border-zinc-200/90 bg-white p-4 text-xs text-zinc-500">
          当前目录不是 Git 仓库。
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-zinc-200/90 bg-white p-3">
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
                    className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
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
                  className="text-[11px] font-medium text-zinc-600 transition hover:text-zinc-950"
                >
                  全部暂存
                </button>
              )}
            </div>

            {status.files.length === 0 ? (
              <div className="rounded-xl border border-zinc-200/80 bg-white px-3.5 py-3 text-xs text-zinc-400">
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
                        "flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-xs transition",
                        selected
                          ? "border-zinc-900 bg-white text-zinc-950 shadow-2xs"
                          : "border-zinc-200/80 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={file.path}>
                        {file.path}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-600">
                          {file.untracked ? "U" : `${file.indexStatus}${file.worktreeStatus}`.trim()}
                        </span>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleToggleStage(file);
                          }}
                          title={file.staged && !file.unstaged ? "取消暂存" : "暂存"}
                          className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900"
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
            <div className="overflow-hidden rounded-xl border border-zinc-200/90 bg-white">
              <div className="flex items-center justify-between border-b border-zinc-200/80 bg-[#fafafa] px-3 py-1.5 font-mono text-[11px] text-zinc-700">
                <span className="truncate">{selectedFile.path}</span>
                <span className="shrink-0 text-[10px] text-zinc-400">
                  {selectedFile.staged ? "已暂存" : "工作区"}
                </span>
              </div>
              <div className="max-h-96 overflow-auto py-2">
                {diffText ? (
                  renderDiffLines(diffText)
                ) : (
                  <div className="px-3 py-2 text-xs text-zinc-400">无差异内容</div>
                )}
              </div>
            </div>
          )}

          <div className="space-y-2 rounded-xl border border-zinc-200/90 bg-white p-3">
            <input
              type="text"
              value={commitMessage}
              onChange={(event) => setCommitMessage(event.target.value)}
              placeholder="输入提交信息…"
              className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] text-zinc-500">{commitFeedback ?? ""}</span>
              <button
                type="button"
                disabled={!hasStagedFiles || !commitMessage.trim()}
                onClick={() => void handleCommit()}
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-400"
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
    return <div className="flex min-h-0 flex-1 flex-col bg-[#fafafa]">{body}</div>;
  }

  return (
    <aside className="flex h-full w-88 shrink-0 flex-col border-l border-zinc-200/80 bg-[#fafafa]">
      <div className="flex h-11 items-center justify-between border-b border-zinc-200/80 px-3.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-700">
          <GitBranch className="h-3.5 w-3.5 text-zinc-500" />
          <span>工作区与 Git</span>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void api?.openInFinder(workspace.path)}
            title="在访达中打开"
            className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void api?.openInTerminal(workspace.path)}
            title="在终端中打开"
            className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900"
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void loadStatus()}
            title="刷新"
            className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>
      </div>
      {body}
    </aside>
  );
}
