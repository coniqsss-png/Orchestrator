import { memo, useEffect, useMemo, useState } from "react";
import { ChevronRight, FileDiff, GitMerge, Loader2 } from "lucide-react";
import { AGENT_DESCRIPTORS, type AgentId, type Turn } from "../../shared/types";
import type { VisualArtifact } from "../../shared/visualBlocks";
import { cn, formatDuration } from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";
import type { FileLinkClickPayload } from "./MarkdownBlock";
import { MessageTurn } from "./MessageTurn";
import { ModelLogoIcon } from "./ModelLogo";

interface CollaborationProcessDrawerProps {
  turns: Turn[];
  defaultExpanded?: boolean;
  effectiveCwd?: string;
  disabledActions?: boolean;
  onMentionHandle?: (handle: string) => void;
  onRollbackCheckpoint?: (turnId: string, targetTree: string) => Promise<void>;
  onQuoteText?: (text: string) => void;
  onOpenFile?: (payload: FileLinkClickPayload) => void;
  onOpenVisualArtifact?: (artifact: VisualArtifact) => void;
  onVisualPromptAction?: (prompt: string) => void;
  onForkThread?: (turnId: string) => Promise<void>;
}

type DrawerChunk =
  | { kind: "single"; turn: Turn; prevRole?: Turn["role"] }
  | { kind: "parallel"; groupId: string; turns: Turn[]; prevRole?: Turn["role"] };

function groupDrawerTurns(turns: Turn[]): DrawerChunk[] {
  const chunks: DrawerChunk[] = [];
  let i = 0;
  while (i < turns.length) {
    const turn = turns[i];
    const prevRole = i > 0 ? turns[i - 1]?.role : "user";
    if (turn.parallelGroupId) {
      const groupId = turn.parallelGroupId;
      const group: Turn[] = [turn];
      let j = i + 1;
      while (j < turns.length && turns[j].parallelGroupId === groupId) {
        group.push(turns[j]);
        j += 1;
      }
      if (group.length >= 2) {
        chunks.push({ kind: "parallel", groupId, turns: group, prevRole });
        i = j;
        continue;
      }
    }
    chunks.push({ kind: "single", turn, prevRole });
    i += 1;
  }
  return chunks;
}

export const CollaborationProcessDrawer = memo(function CollaborationProcessDrawer({
  turns,
  defaultExpanded = false,
  effectiveCwd,
  disabledActions = false,
  onMentionHandle,
  onRollbackCheckpoint,
  onQuoteText,
  onOpenFile,
  onOpenVisualArtifact,
  onVisualPromptAction,
  onForkThread,
}: CollaborationProcessDrawerProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    setExpanded(defaultExpanded);
  }, [defaultExpanded]);

  const runningTurns = useMemo(
    () => turns.filter((item) => item.status === "running"),
    [turns],
  );
  const isRunning = runningTurns.length > 0;

  const participants = useMemo(() => {
    const map = new Map<
      string,
      { handle: string; agentId?: AgentId; model?: string; running: boolean }
    >();
    for (const turn of turns) {
      const handle =
        turn.memberHandle ||
        (turn.agentId ? AGENT_DESCRIPTORS[turn.agentId].shortName : "模型");
      const existing = map.get(handle);
      map.set(handle, {
        handle,
        agentId: turn.agentId,
        model: turn.model ?? existing?.model,
        running: Boolean(existing?.running || turn.status === "running"),
      });
    }
    return Array.from(map.values());
  }, [turns]);

  const changeTotals = useMemo(() => {
    let files = 0;
    let insertions = 0;
    let deletions = 0;
    for (const turn of turns) {
      if (turn.checkpoint && turn.checkpoint.changedFiles > 0) {
        files += turn.checkpoint.changedFiles;
        insertions += turn.checkpoint.insertions;
        deletions += turn.checkpoint.deletions;
      }
    }
    return { files, insertions, deletions };
  }, [turns]);

  const spanDurationMs = useMemo(() => {
    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = Number.NEGATIVE_INFINITY;
    for (const t of turns) {
      const s = new Date(t.startedAt).getTime();
      if (Number.isFinite(s) && s < minStart) minStart = s;
      if (t.finishedAt) {
        const e = new Date(t.finishedAt).getTime();
        if (Number.isFinite(e) && e > maxEnd) maxEnd = e;
      }
    }
    if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd)) return 0;
    return Math.max(0, maxEnd - minStart);
  }, [turns]);

  const chunks = useMemo(() => groupDrawerTurns(turns), [turns]);

  if (turns.length === 0) return null;

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className={cn(
          "flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-left transition",
          isRunning
            ? "border-brand-200/80 bg-brand-50/50 hover:bg-brand-50/80"
            : expanded
              ? "border-zinc-200 bg-zinc-100/70 text-zinc-900"
              : "border-zinc-200/70 bg-zinc-50/70 text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-500" />
          ) : (
            <GitMerge className="h-3.5 w-3.5 shrink-0 text-brand-500" />
          )}

          <span className="shrink-0 text-xs font-medium text-zinc-800">
            {isRunning
              ? `多模型协作执行中（${runningTurns.length} 运行中）`
              : `中间协作过程（${turns.length} 项汇报）`}
          </span>

          <div className="hidden min-w-0 items-center gap-1 overflow-hidden @[560px]:flex">
            {participants.slice(0, 3).map((item) => (
              <span
                key={item.handle}
                className="inline-flex max-w-36 items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-600 ring-1 ring-zinc-200/80 ring-inset"
              >
                <ModelLogoIcon
                  agentId={item.agentId}
                  model={item.model}
                  handle={item.handle}
                  className="h-3 w-3"
                />
                <span className="truncate">@{item.handle}</span>
                {item.running && (
                  <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand-500" />
                )}
              </span>
            ))}
            {participants.length > 3 && (
              <span className="text-[10.5px] text-zinc-400">+{participants.length - 3}</span>
            )}
          </div>

          {changeTotals.files > 0 && (
            <span className="hidden shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 font-mono text-[10.5px] text-zinc-600 ring-1 ring-zinc-200/80 ring-inset @[680px]:inline-flex">
              <FileDiff className="h-3 w-3 text-brand-500" />
              <span>{changeTotals.files} 文件</span>
              <span className="text-emerald-600">+{changeTotals.insertions}</span>
              <span className="text-rose-500">-{changeTotals.deletions}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11.5px] text-zinc-500">
          {!isRunning && spanDurationMs > 0 && (
            <span className="hidden font-mono text-[10.5px] text-zinc-400 tabular-nums sm:inline">
              {formatDuration(spanDurationMs)}
            </span>
          )}
          <span className="font-medium text-zinc-600">
            {expanded ? "收起过程" : "查看中间汇报"}
          </span>
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
              expanded && "rotate-90",
            )}
          />
        </div>
      </button>

      <CollapsibleSection open={expanded} unmountOnExit>
        <div className="mt-2.5 space-y-4 rounded-2xl border border-zinc-200/70 bg-zinc-50/60 p-4">
          {chunks.map((chunk) =>
            chunk.kind === "parallel" ? (
              <div
                key={chunk.groupId}
                className="grid grid-cols-1 gap-3.5 xl:grid-cols-2"
              >
                {chunk.turns.map((turn) => (
                  <MessageTurn
                    key={turn.id}
                    turn={turn}
                    previousTurnRole={chunk.prevRole}
                    effectiveCwd={effectiveCwd}
                    compactParallel
                    suppressRelayBanner
                    disabledActions={disabledActions}
                    onMentionHandle={onMentionHandle}
                    onRollbackCheckpoint={onRollbackCheckpoint}
                    onQuoteText={onQuoteText}
                    onOpenFile={onOpenFile}
                    onOpenVisualArtifact={onOpenVisualArtifact}
                    onVisualPromptAction={onVisualPromptAction}
                    onForkThread={onForkThread}
                  />
                ))}
              </div>
            ) : (
              <MessageTurn
                key={chunk.turn.id}
                turn={chunk.turn}
                previousTurnRole={chunk.prevRole}
                effectiveCwd={effectiveCwd}
                suppressRelayBanner
                disabledActions={disabledActions}
                onMentionHandle={onMentionHandle}
                onRollbackCheckpoint={onRollbackCheckpoint}
                onQuoteText={onQuoteText}
                onOpenFile={onOpenFile}
                onOpenVisualArtifact={onOpenVisualArtifact}
                onVisualPromptAction={onVisualPromptAction}
                onForkThread={onForkThread}
              />
            ),
          )}
        </div>
      </CollapsibleSection>
    </div>
  );
});
