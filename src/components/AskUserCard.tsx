import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  CornerDownLeft,
  HelpCircle,
  Loader2,
  Pencil,
  Send,
  X,
} from "lucide-react";
import {
  MAX_ASK_USER_CUSTOM_ANSWER_CHARS,
  createInitialAskUserAnswers,
  formatAskUserAnswers,
  getAskUserAnswerCompletion,
  type AskUserAnswerMap,
  type AskUserBlock,
  type AskUserQuestion,
} from "../../shared/askUserBlock";
import { isImeComposing } from "../lib/keyboard";
import { cn } from "../lib/utils";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasOwn(obj: object | null | undefined, key: string): boolean {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
}

export function resolveAskUserMentionHandle(
  isGroupChat?: boolean,
  memberHandle?: string,
): string | undefined {
  if (!isGroupChat || typeof memberHandle !== "string") return undefined;
  const cleaned = memberHandle.replace(/^@+/, "").trim();
  return cleaned || undefined;
}

/**
 * Pure state transition for toggling a single-select or multi-select option on a question.
 * - Never mutates `answers`.
 * - Single-select selects `[optionId]` (or deselects to `[]` if clicked again).
 * - Multi-select adds/removes `optionId` while keeping option order canonical.
 */
export function toggleAskUserOption(
  answers: AskUserAnswerMap,
  question: AskUserQuestion,
  optionId: string,
): AskUserAnswerMap {
  if (FORBIDDEN_KEYS.has(question.id) || FORBIDDEN_KEYS.has(optionId)) {
    return answers;
  }
  if (!question.options.some((opt) => opt.id === optionId)) {
    return answers;
  }

  const current = hasOwn(answers, question.id)
    ? answers[question.id]
    : { selectedOptionIds: [], customText: "" };
  const prevSelected = Array.isArray(current.selectedOptionIds)
    ? current.selectedOptionIds
    : [];

  let nextSelected: string[];
  if (question.multiSelect) {
    const selectedSet = new Set(prevSelected);
    if (selectedSet.has(optionId)) {
      selectedSet.delete(optionId);
    } else {
      selectedSet.add(optionId);
    }
    nextSelected = question.options
      .map((opt) => opt.id)
      .filter((id) => selectedSet.has(id));
  } else {
    nextSelected = prevSelected.length === 1 && prevSelected[0] === optionId ? [] : [optionId];
  }

  return {
    ...answers,
    [question.id]: {
      selectedOptionIds: nextSelected,
      customText: current.customText ?? "",
    },
  };
}

/**
 * Pure state transition for updating a question's custom free-text answer.
 */
export function updateAskUserCustomText(
  answers: AskUserAnswerMap,
  question: AskUserQuestion,
  customText: string,
): AskUserAnswerMap {
  if (FORBIDDEN_KEYS.has(question.id)) {
    return answers;
  }
  const allowCustom = question.allowCustom !== false || question.options.length === 0;
  if (!allowCustom) {
    return answers;
  }
  const current = hasOwn(answers, question.id)
    ? answers[question.id]
    : { selectedOptionIds: [], customText: "" };
  const bounded = customText.slice(0, MAX_ASK_USER_CUSTOM_ANSWER_CHARS);
  if ((current.customText ?? "") === bounded && hasOwn(answers, question.id)) {
    return answers;
  }
  return {
    ...answers,
    [question.id]: {
      selectedOptionIds: Array.isArray(current.selectedOptionIds)
        ? current.selectedOptionIds
        : [],
      customText: bounded,
    },
  };
}

/**
 * Reconciles prior user answers against an updated `AskUserBlock` (e.g. when streaming completes),
 * preserving valid selections and custom text for matching question IDs.
 */
export function reconcileAskUserAnswers(
  block: AskUserBlock,
  prev: AskUserAnswerMap | null | undefined,
): AskUserAnswerMap {
  const next = createInitialAskUserAnswers(block);
  if (!prev) return next;

  for (const question of block.questions) {
    if (FORBIDDEN_KEYS.has(question.id) || !hasOwn(prev, question.id)) continue;
    const prevEntry = prev[question.id];
    if (!prevEntry || typeof prevEntry !== "object") continue;

    const validOptionIds = new Set(question.options.map((opt) => opt.id));
    const filtered = (Array.isArray(prevEntry.selectedOptionIds)
      ? prevEntry.selectedOptionIds
      : []
    ).filter((id) => typeof id === "string" && validOptionIds.has(id));
    const selectedOptionIds = question.multiSelect ? filtered : filtered.slice(0, 1);

    const allowCustom = question.allowCustom !== false || question.options.length === 0;
    const customText =
      allowCustom && typeof prevEntry.customText === "string"
        ? prevEntry.customText.slice(0, MAX_ASK_USER_CUSTOM_ANSWER_CHARS)
        : "";

    next[question.id] = { selectedOptionIds, customText };
  }

  return next;
}

function summarizeQuestionAnswer(
  question: AskUserQuestion,
  answers: AskUserAnswerMap,
): string | null {
  if (FORBIDDEN_KEYS.has(question.id) || !hasOwn(answers, question.id)) return null;
  const entry = answers[question.id];
  if (!entry) return null;

  const selectedSet = new Set(entry.selectedOptionIds ?? []);
  const labels = question.options
    .filter((opt) => selectedSet.has(opt.id))
    .map((opt) => opt.label);
  const effectiveLabels = question.multiSelect ? labels : labels.slice(0, 1);
  const allowCustom = question.allowCustom !== false || question.options.length === 0;
  const custom = allowCustom ? (entry.customText ?? "").trim() : "";

  if (effectiveLabels.length > 0 && custom) {
    return `${effectiveLabels.join("、")}（补充：${custom}）`;
  }
  if (effectiveLabels.length > 0) {
    return effectiveLabels.join("、");
  }
  return custom || null;
}

export interface AskUserCardProps {
  block: AskUserBlock;
  isGroupChat?: boolean;
  memberHandle?: string;
  disabledActions?: boolean;
  onSubmitReply?: (formattedPrompt: string) => Promise<boolean>;
  onFillReply?: (formattedPrompt: string) => void;
}

export const AskUserCard = memo(function AskUserCard({
  block,
  isGroupChat = false,
  memberHandle,
  disabledActions = false,
  onSubmitReply,
  onFillReply,
}: AskUserCardProps) {
  const [answers, setAnswers] = useState<AskUserAnswerMap>(() =>
    createInitialAskUserAnswers(block),
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const structureKey = useMemo(
    () =>
      block.questions
        .map(
          (q) =>
            `${q.id}:${q.multiSelect ? "m" : "s"}:${q.allowCustom === false ? "0" : "1"}:${q.options
              .map((o) => o.id)
              .join(",")}`,
        )
        .join("|"),
    [block.questions],
  );
  const prevStructureKeyRef = useRef(structureKey);

  useEffect(() => {
    if (prevStructureKeyRef.current === structureKey) return;
    prevStructureKeyRef.current = structureKey;
    setAnswers((prev) => reconcileAskUserAnswers(block, prev));
  }, [structureKey, block]);

  const effectiveMentionHandle = resolveAskUserMentionHandle(isGroupChat, memberHandle);
  const completion = useMemo(
    () => getAskUserAnswerCompletion(block, answers),
    [block, answers],
  );

  // Streaming state: quiet placeholder without raw partial JSON flicker
  if (!block.closed) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="my-3 flex items-center gap-2.5 rounded-2xl border border-zinc-200/80 bg-zinc-50/80 px-4 py-3 font-sans text-[12.5px] text-zinc-600 shadow-card"
      >
        <span className="animate-breathe h-2 w-2 shrink-0 rounded-full bg-brand-500" />
        <HelpCircle className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span className="font-medium text-zinc-700">AI 正在整理提问卡片…</span>
        {block.title && (
          <span className="min-w-0 truncate text-zinc-400">· {block.title}</span>
        )}
      </div>
    );
  }

  const cardTitle = block.title || "需要确认几个细节";
  const submitButtonLabel = block.submitLabel || "发送回答";

  const buildFormattedReply = (): string =>
    formatAskUserAnswers(block, answers, { mentionHandle: effectiveMentionHandle });

  const handleSubmit = async () => {
    if (busyRef.current || disabledActions || !onSubmitReply) return;
    const formatted = buildFormattedReply();
    if (!formatted) return;

    busyRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const ok = await onSubmitReply(formatted);
      if (!mountedRef.current) return;
      if (ok) {
        setSubmitted(true);
      } else {
        setSubmitError("发送回答失败，请稍后重试或先填入输入框。");
      }
    } catch {
      if (!mountedRef.current) return;
      setSubmitError("发送回答失败，请稍后重试或先填入输入框。");
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleFill = () => {
    if (!onFillReply) return;
    const formatted = buildFormattedReply();
    if (!formatted) return;
    setSubmitError(null);
    onFillReply(formatted);
  };

  // Compact submitted summary state with "修改并重答"
  if (submitted) {
    const answeredItems = block.questions
      .map((question, idx) => ({
        idx,
        question,
        summary: summarizeQuestionAnswer(question, answers),
      }))
      .filter((item): item is { idx: number; question: AskUserQuestion; summary: string } =>
        Boolean(item.summary),
      );

    return (
      <div className="my-3 rounded-2xl border border-emerald-200/75 bg-emerald-50/40 px-4 py-3 font-sans shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="truncate text-[13px] font-semibold text-zinc-900">{cardTitle}</span>
            <span className="rounded-full bg-emerald-100/80 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 tabular-nums">
              已发送 · {completion.answeredCount}/{completion.totalCount}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setSubmitted(false);
              setSubmitError(null);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-200/90 bg-white px-2.5 py-1 text-[11.5px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900"
          >
            <Pencil className="h-3 w-3" />
            <span>修改并重答</span>
          </button>
        </div>

        {answeredItems.length > 0 && (
          <div className="mt-2.5 space-y-1 border-t border-emerald-200/50 pt-2 text-[12px] text-zinc-600">
            {answeredItems.map(({ idx, question, summary }) => (
              <div key={question.id} className="flex items-baseline gap-1.5 leading-snug">
                <span className="shrink-0 font-mono text-[11px] text-zinc-400">{idx + 1}.</span>
                <span className="min-w-0">
                  <span className="font-medium text-zinc-700">{question.question}：</span>
                  <span>{summary}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label={cardTitle}
      className="@container my-3 rounded-2xl border border-zinc-200/85 bg-zinc-50/60 p-4 font-sans shadow-card"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-brand-600 ring-1 ring-zinc-200/80 ring-inset">
            <HelpCircle className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <h4 className="text-[13.5px] leading-snug font-semibold tracking-[-0.01em] text-zinc-900">
              {cardTitle}
            </h4>
            {block.subtitle && (
              <p className="mt-0.5 text-[12px] leading-relaxed text-zinc-500">{block.subtitle}</p>
            )}
          </div>
        </div>

        <span
          className={cn(
            "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium tabular-nums",
            completion.allAnswered
              ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 ring-inset"
              : "bg-white text-zinc-500 ring-1 ring-zinc-200/80 ring-inset",
          )}
        >
          已答 {completion.answeredCount} / {completion.totalCount}
        </span>
      </div>

      {/* Question Sections */}
      <div className="mt-3.5 space-y-3">
        {block.questions.map((question, qIndex) => {
          const entry = hasOwn(answers, question.id)
            ? answers[question.id]
            : { selectedOptionIds: [], customText: "" };
          const selectedSet = new Set(entry.selectedOptionIds ?? []);
          const customValue = entry.customText ?? "";
          const showCustomInput =
            question.allowCustom !== false || question.options.length === 0;
          const isMulti = Boolean(question.multiSelect);

          return (
            <div
              key={question.id}
              className="rounded-xl border border-zinc-200/75 bg-white p-3.5"
            >
              <div className="flex items-start gap-2">
                <span className="mt-0.5 inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-md bg-zinc-100 px-1 font-mono text-[10.5px] font-medium text-zinc-600 tabular-nums">
                  {qIndex + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] leading-snug font-medium text-zinc-900">
                      {question.question}
                    </span>
                    {isMulti && (
                      <span className="rounded bg-zinc-100 px-1.5 py-0 text-[10px] font-medium text-zinc-500">
                        多选
                      </span>
                    )}
                  </div>
                  {question.description && (
                    <p className="mt-0.5 text-[11.5px] leading-relaxed text-zinc-500">
                      {question.description}
                    </p>
                  )}
                </div>
              </div>

              {question.options.length > 0 && (
                <div
                  role={isMulti ? "group" : "radiogroup"}
                  aria-label={question.question}
                  className="mt-2.5 grid grid-cols-1 gap-1.5 @[460px]:grid-cols-2"
                >
                  {question.options.map((option) => {
                    const selected = selectedSet.has(option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role={isMulti ? "checkbox" : "radio"}
                        aria-checked={selected}
                        disabled={submitting}
                        onClick={() => {
                          setSubmitError(null);
                          setAnswers((prev) => toggleAskUserOption(prev, question, option.id));
                        }}
                        className={cn(
                          "group flex items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors duration-150 disabled:opacity-60",
                          selected
                            ? "border-brand-400/90 bg-brand-50/45 shadow-[0_0_0_1px_rgba(217,119,87,0.12)]"
                            : "border-zinc-200/80 bg-zinc-50/40 hover:border-zinc-300 hover:bg-white",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border transition-colors",
                            isMulti ? "rounded-[5px]" : "rounded-full",
                            selected
                              ? "border-brand-600 bg-brand-600 text-white"
                              : "border-zinc-300 bg-white group-hover:border-zinc-400",
                          )}
                        >
                          {selected &&
                            (isMulti ? (
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            ) : (
                              <span className="h-1.5 w-1.5 rounded-full bg-white" />
                            ))}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={cn(
                                "text-[12.5px] leading-snug font-medium",
                                selected ? "text-zinc-950" : "text-zinc-800",
                              )}
                            >
                              {option.label}
                            </span>
                            {option.recommended && (
                              <span className="rounded bg-brand-50 px-1.5 py-0 text-[10px] font-medium text-brand-700 ring-1 ring-brand-200/70 ring-inset">
                                推荐
                              </span>
                            )}
                          </div>
                          {option.description && (
                            <div className="mt-0.5 text-[11.5px] leading-snug text-zinc-500">
                              {option.description}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {showCustomInput && (
                <div className="mt-2.5">
                  <input
                    type="text"
                    value={customValue}
                    disabled={submitting}
                    maxLength={MAX_ASK_USER_CUSTOM_ANSWER_CHARS}
                    placeholder={question.customPlaceholder || "补充你的想法或自定义回答…"}
                    aria-label={`${question.question} 自定义补充`}
                    onChange={(event) => {
                      setSubmitError(null);
                      setAnswers((prev) =>
                        updateAskUserCustomText(prev, question, event.target.value),
                      );
                    }}
                    onKeyDown={(event) => {
                      if (isImeComposing(event)) return;
                      if (
                        (event.metaKey || event.ctrlKey) &&
                        event.key === "Enter" &&
                        !disabledActions &&
                        !submitting &&
                        completion.hasAnyAnswer &&
                        onSubmitReply
                      ) {
                        event.preventDefault();
                        void handleSubmit();
                      }
                    }}
                    className="field h-8.5 w-full bg-zinc-50/60 px-2.5 text-[12px] text-zinc-900 placeholder:text-zinc-400 focus:bg-white disabled:opacity-60"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Inline Submit Error */}
      {submitError && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-rose-200/80 bg-rose-50/90 px-3 py-2 text-[12px] text-rose-700"
        >
          <span>{submitError}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            onClick={() => setSubmitError(null)}
            className="rounded p-0.5 text-rose-500 hover:bg-rose-100 hover:text-rose-800"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Footer Actions */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 pt-3">
        <span className="text-[11px] text-zinc-400">
          {effectiveMentionHandle
            ? `回答将自动 @${effectiveMentionHandle}`
            : disabledActions
              ? "当前模型运行中，可先填入输入框"
              : "支持单选、多选或直接补充自定义想法 · ⌘↵ 快速发送"}
        </span>

        <div className="flex items-center gap-2">
          {onFillReply && (
            <button
              type="button"
              disabled={!completion.hasAnyAnswer}
              onClick={handleFill}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200/90 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950 disabled:opacity-45"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
              <span>填入输入框</span>
            </button>
          )}

          {onSubmitReply && (
            <button
              type="button"
              disabled={disabledActions || submitting || !completion.hasAnyAnswer}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-card transition-colors hover:bg-brand-700 disabled:bg-zinc-200 disabled:text-zinc-400 disabled:shadow-none"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>{submitting ? "发送中…" : submitButtonLabel}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
});
