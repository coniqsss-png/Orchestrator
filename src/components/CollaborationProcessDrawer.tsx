import { memo, useEffect, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { AGENT_DESCRIPTORS, type AgentId, type Turn } from "../../shared/types";
import type { VisualArtifact } from "../../shared/visualBlocks";
import type { AskUserSessions } from "../lib/askUserSessions";
import { areCollaborationDrawerPropsEqual } from "../lib/renderMemo";
import { cn, formatDuration } from "../lib/utils";
import { CollapsibleSection } from "./CollapsibleSection";
import type { FileLinkClickPayload } from "./MarkdownBlock";
import { MessageTurn } from "./MessageTurn";

interface CollaborationProcessDrawerProps {
  turns: Turn[];
  threadId?: string;
  defaultExpanded?: boolean;
  effectiveCwd?: string;
  isGroupChat?: boolean;
  disabledActions?: boolean;
  hasSubsequentUserTurn?: boolean;
  askUserSessions?: AskUserSessions;
  onMentionHandle?: (handle: string) => void;
  onRollbackCheckpoint?: (turnId: string, threadId?: string) => Promise<void>;
  onQuoteText?: (text: string) => void;
  onOpenFile?: (payload: FileLinkClickPayload) => void;
  onOpenVisualArtifact?: (artifact: VisualArtifact) => void;
  onVisualPromptAction?: (prompt: string) => void;
  onSubmitAskUserReply?: (formattedPrompt: string) => Promise<boolean>;
  onFillAskUserReply?: (formattedPrompt: string) => void;
  onForkThread?: (turnId: string, threadId?: string) => Promise<void>;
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
  threadId,
  defaultExpanded = false,
  effectiveCwd,
  isGroupChat = false,
  disabledActions = false,
  hasSubsequentUserTurn = false,
  askUserSessions,
  onMentionHandle,
  onRollbackCheckpoint,
  onQuoteText,
  onOpenFile,
  onOpenVisualArtifact,
  onVisualPromptAction,
  onSubmitAskUserReply,
  onFillAskUserReply,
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
    <div className="mx-auto w-full max-w-[700px]">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="group flex w-full items-center justify-between gap-3 py-1 text-left text-[12px] text-zinc-400 transition-colors duration-150 hover:text-zinc-700"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-zinc-400/80 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:text-zinc-600",
              expanded && "rotate-90",
            )}
          />
          {isRunning && (
            <span className="animate-breathe h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
          )}
          <span className="truncate font-medium text-zinc-500 group-hover:text-zinc-800">
            {isRunning
              ? `协作执行中（${runningTurns.length} 运行中）`
              : `中间协作过程 · ${turns.length} 步`}
          </span>
          {participants.length > 0 && (
            <span className="hidden truncate text-[11.5px] text-zinc-400 @[560px]:inline">
              · {participants.slice(0, 3).map((p) => `@${p.handle}`).join("、")}
              {participants.length > 3 ? ` +${participants.length - 3}` : ""}
            </span>
          )}
          {changeTotals.files > 0 && (
            <span className="hidden shrink-0 font-mono text-[11px] text-zinc-400 tabular-nums @[660px]:inline">
              · {changeTotals.files} 文件
            </span>
          )}
        </div>

        {!isRunning && spanDurationMs > 0 && (
          <span className="shrink-0 font-mono text-[11px] text-zinc-400/80 tabular-nums">
            {formatDuration(spanDurationMs)}
          </span>
        )}
      </button>

      <CollapsibleSection open={expanded} unmountOnExit>
        <div className="mt-2.5 space-y-5 border-l border-zinc-200/75 pl-4">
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
                    threadId={threadId}
                    previousTurnRole={chunk.prevRole}
                    effectiveCwd={effectiveCwd}
                    compactParallel
                    suppressRelayBanner
                    isGroupChat={isGroupChat}
                    disabledActions={disabledActions}
                    hasSubsequentUserTurn={hasSubsequentUserTurn}
                    askUserSessions={askUserSessions}
                    onMentionHandle={onMentionHandle}
                    onRollbackCheckpoint={onRollbackCheckpoint}
                    onQuoteText={onQuoteText}
                    onOpenFile={onOpenFile}
                    onOpenVisualArtifact={onOpenVisualArtifact}
                    onVisualPromptAction={onVisualPromptAction}
                    onSubmitAskUserReply={onSubmitAskUserReply}
                    onFillAskUserReply={onFillAskUserReply}
                    onForkThread={onForkThread}
                  />
                ))}
              </div>
            ) : (
              <MessageTurn
                key={chunk.turn.id}
                turn={chunk.turn}
                threadId={threadId}
                previousTurnRole={chunk.prevRole}
                effectiveCwd={effectiveCwd}
                suppressRelayBanner
                isGroupChat={isGroupChat}
                disabledActions={disabledActions}
                hasSubsequentUserTurn={hasSubsequentUserTurn}
                askUserSessions={askUserSessions}
                onMentionHandle={onMentionHandle}
                onRollbackCheckpoint={onRollbackCheckpoint}
                onQuoteText={onQuoteText}
                onOpenFile={onOpenFile}
                onOpenVisualArtifact={onOpenVisualArtifact}
                onVisualPromptAction={onVisualPromptAction}
                onSubmitAskUserReply={onSubmitAskUserReply}
                onFillAskUserReply={onFillAskUserReply}
                onForkThread={onForkThread}
              />
            ),
          )}
        </div>
      </CollapsibleSection>
    </div>
  );
}, areCollaborationDrawerPropsEqual);
