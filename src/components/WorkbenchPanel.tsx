import { useCallback, useMemo, useState } from "react";
import {
  AtSign,
  FolderOpen,
  GitBranch,
  Globe,
  Layers,
  RotateCcw,
  Terminal,
  X,
} from "lucide-react";
import { buildMentionCatalog } from "../../shared/catalog";
import {
  AGENT_DESCRIPTORS,
  REASONING_EFFORT_LABELS,
  type AgentDetection,
  type AgentId,
  type ImageAttachment,
  type PreviewWorkspaceState,
  type ReasoningEffort,
  type Thread,
  type Workspace,
} from "../../shared/types";
import { cn, formatCompactTokens, getAgentMonogram } from "../lib/utils";
import { GitPanel } from "./GitPanel";
import { PreviewPanel } from "./PreviewPanel";

export type WorkbenchTab = "preview" | "changes" | "context";

interface WorkbenchPanelProps {
  activeTab: WorkbenchTab;
  workspace: Workspace;
  thread: Thread;
  detections: Record<AgentId, AgentDetection>;
  previewState: PreviewWorkspaceState | null;
  gitChangeCount: number;
  refreshSignal: number;
  onChangeTab: (tab: WorkbenchTab) => void;
  onUpdatePreviewState: (state: PreviewWorkspaceState) => void;
  onAttachScreenshot: (attachment: ImageAttachment) => void;
  onSendErrorToComposer: (prompt: string) => void;
  onMentionHandle: (handle: string) => void;
  onChangeMemberEffort: (participantKey: string, effort: ReasoningEffort) => Promise<void>;
  onClearSession: (agentId: AgentId, memberId?: string) => Promise<void>;
  onClose: () => void;
}

export function WorkbenchPanel({
  activeTab,
  workspace,
  thread,
  detections,
  previewState,
  gitChangeCount,
  refreshSignal,
  onChangeTab,
  onUpdatePreviewState,
  onAttachScreenshot,
  onSendErrorToComposer,
  onMentionHandle,
  onChangeMemberEffort,
  onClearSession,
  onClose,
}: WorkbenchPanelProps) {
  const [width, setWidth] = useState(540);
  const [resizing, setResizing] = useState(false);

  const api = window.orchestrator;
  const previewRunning =
    previewState?.devStatus === "running" || previewState?.devStatus === "starting";

  const catalog = useMemo(() => buildMentionCatalog(detections), [detections]);

  const handleStartResize = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = width;
      setResizing(true);

      const onMouseMove = (moveEvent: MouseEvent) => {
        const delta = startX - moveEvent.clientX;
        const maxWidth = Math.min(1040, Math.floor(window.innerWidth * 0.68));
        setWidth(Math.max(380, Math.min(maxWidth, startWidth + delta)));
      };

      const onMouseUp = () => {
        setResizing(false);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    },
    [width],
  );

  const sessionRows = useMemo(() => {
    const memberMap = thread.memberSessionIds ?? {};
    const keys = Object.keys(memberMap);
    return keys.map((participantKey) => {
      const match = catalog.find((item) => item.participantKey === participantKey);
      const agentId = (match?.agentId ?? participantKey.split("::")[0]) as AgentId;
      const fallbackModel = participantKey.split("::").slice(1).join("::");
      const cleanModel = fallbackModel.includes("::")
        ? fallbackModel.split("::").slice(1).join("::")
        : fallbackModel;
      const handle = match?.handle ?? (cleanModel || AGENT_DESCRIPTORS[agentId]?.shortName || participantKey);
      const supportedEfforts = match?.supportedEfforts ?? [];
      const currentEffort =
        thread.memberEfforts?.[participantKey] ?? match?.reasoningEffort ?? supportedEfforts[0];
      return {
        participantKey,
        agentId,
        handle,
        sessionId: memberMap[participantKey],
        contextWindow: match?.contextWindow,
        supportedEfforts,
        currentEffort,
      };
    });
  }, [thread.memberSessionIds, thread.memberEfforts, catalog]);

  return (
    <aside
      style={{ width: `${width}px` }}
      className="relative flex h-full shrink-0 flex-col border-l border-zinc-200/80 bg-white"
    >
      {/* Smooth Left Edge Splitter */}
      <div
        onMouseDown={handleStartResize}
        title="拖动调整工作区宽度"
        className="absolute top-0 bottom-0 -left-1 z-30 w-2 cursor-col-resize transition hover:bg-zinc-900/15"
      />

      {/* Unified h-11 Antigravity Workbench Tab Bar */}
      <div className="drag-region flex h-11 shrink-0 items-center justify-between gap-2 border-b border-zinc-200/80 bg-[#fafafa] px-2.5">
        <div className="no-drag flex items-center gap-0.5 rounded-xl bg-zinc-200/55 p-0.5">
          <button
            type="button"
            onClick={() => onChangeTab("preview")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition",
              activeTab === "preview"
                ? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            {previewRunning && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-900" />
            )}
            <Globe className="h-3.5 w-3.5" />
            <span>预览</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTab("changes")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition",
              activeTab === "changes"
                ? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            <GitBranch className="h-3.5 w-3.5" />
            <span>变更</span>
            {gitChangeCount > 0 && (
              <span className="rounded-full bg-zinc-900 px-1.5 font-mono text-[10px] font-semibold text-white tabular-nums">
                {gitChangeCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onChangeTab("context")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition",
              activeTab === "context"
                ? "bg-white text-zinc-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                : "text-zinc-500 hover:text-zinc-900",
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>协作</span>
            {sessionRows.length > 0 && (
              <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                {sessionRows.length}
              </span>
            )}
          </button>
        </div>

        <div className="no-drag flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void api?.openInFinder(workspace.path)}
            title="在访达中打开项目目录"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-900"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void api?.openInTerminal(workspace.path)}
            title="在终端中打开项目目录"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-900"
          >
            <Terminal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起右侧工作台"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-900"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Tab Contents (keep Preview mounted when switched away so live page/state stays intact!) */}
      <div className={cn("min-h-0 flex-1 flex-col", activeTab === "preview" ? "flex" : "hidden")}>
        <PreviewPanel
          workspace={workspace}
          previewState={previewState}
          refreshSignal={refreshSignal}
          embedded
          externalResizing={resizing}
          onUpdateState={onUpdatePreviewState}
          onAttachScreenshot={onAttachScreenshot}
          onSendErrorToComposer={onSendErrorToComposer}
        />
      </div>

      {activeTab === "changes" && (
        <GitPanel
          workspace={workspace}
          thread={thread}
          refreshSignal={refreshSignal}
          embedded
          onClearSession={onClearSession}
        />
      )}

      {activeTab === "context" && (
        <div className="flex-1 space-y-4 overflow-y-auto bg-[#fafafa] p-4">
          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-zinc-900">当前会话已建立的独立上下文</h3>
              <span className="font-mono text-[11px] text-zinc-400">
                {sessionRows.length} 个模型
              </span>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
              每个模型保持自己的原生 CLI Session，互不覆盖；交接时仅同步未读增量消息。
            </p>

            {sessionRows.length === 0 ? (
              <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-[#fafafa] px-3.5 py-4 text-center text-xs text-zinc-400">
                发送消息后将自动建立独立模型上下文
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {sessionRows.map((row) => (
                  <div
                    key={row.participantKey}
                    className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/85 bg-[#fafafa] px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-900 font-mono text-[9.5px] font-bold text-white">
                        {getAgentMonogram(row.agentId)}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-semibold text-zinc-900">
                          @{row.handle}
                        </div>
                        <div className="truncate font-mono text-[10px] text-zinc-400" title={row.sessionId}>
                          {row.sessionId}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {row.supportedEfforts.length > 0 && row.currentEffort && (
                        <select
                          value={row.currentEffort}
                          onChange={(event) =>
                            void onChangeMemberEffort(
                              row.participantKey,
                              event.target.value as ReasoningEffort,
                            )
                          }
                          title={`调整 @${row.handle} 在本会话的思考强度`}
                          className="rounded-lg border border-zinc-200 bg-white px-1.5 py-1 text-[10.5px] font-medium text-zinc-700 focus:border-zinc-400 focus:outline-none"
                        >
                          {row.supportedEfforts.map((eff) => (
                            <option key={eff} value={eff}>
                              {REASONING_EFFORT_LABELS[eff].shortLabel}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={() => onMentionHandle(row.handle)}
                        title={`在输入框插入 @${row.handle}`}
                        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 transition hover:border-zinc-400 hover:text-zinc-950"
                      >
                        <AtSign className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void onClearSession(row.agentId, row.participantKey)}
                        title="重置此模型原生上下文"
                        className="rounded-lg border border-zinc-200 bg-white p-1 text-zinc-400 transition hover:border-zinc-400 hover:text-zinc-900"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-zinc-200/90 bg-white p-4">
            <h3 className="text-xs font-semibold text-zinc-900">本机可随时 @ 呼唤的模型</h3>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {catalog
                .filter((item) => item.ready)
                .map((item) => (
                  <button
                    key={item.participantKey}
                    type="button"
                    onClick={() => onMentionHandle(item.handle)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200/90 bg-[#fafafa] px-2.5 py-1.5 text-xs transition hover:border-zinc-400 hover:bg-white"
                  >
                    <span className="font-mono text-[9.5px] font-bold text-zinc-400">
                      {getAgentMonogram(item.agentId)}
                    </span>
                    <span className="font-mono text-[11.5px] font-medium text-zinc-900">
                      @{item.handle}
                    </span>
                    {item.contextWindow && (
                      <span className="font-mono text-[10px] text-zinc-400">
                        {formatCompactTokens(item.contextWindow)}
                      </span>
                    )}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
