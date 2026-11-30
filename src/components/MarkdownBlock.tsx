import { useState, type ReactNode } from "react";
import { Check, Copy, CornerDownRight } from "lucide-react";
import { parseReasoningEffortToken, REASONING_EFFORT_LABELS } from "../../shared/types";
import { copyToClipboard } from "../lib/utils";

interface FenceBlock {
  type: "code" | "text";
  lang?: string;
  content: string;
}

function splitMarkdownBlocks(source: string): FenceBlock[] {
  const blocks: FenceBlock[] = [];
  const regex = /```([a-zA-Z0-9_.+-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(source)) !== null) {
    if (match.index > lastIndex) {
      blocks.push({ type: "text", content: source.slice(lastIndex, match.index) });
    }
    blocks.push({
      type: "code",
      lang: match[1] || undefined,
      content: match[2].replace(/\r?\n$/, ""),
    });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < source.length) {
    const tail = source.slice(lastIndex);
    // Support unclosed code fences cleanly during live streaming
    const openFence = /(^|\r?\n)```([a-zA-Z0-9_.+-]*)[ \t]*\r?\n([\s\S]*)$/.exec(tail);
    if (openFence && openFence.index !== undefined) {
      const beforeFence = tail.slice(0, openFence.index);
      if (beforeFence) {
        blocks.push({ type: "text", content: beforeFence });
      }
      blocks.push({
        type: "code",
        lang: openFence[2] || undefined,
        content: openFence[3].replace(/\r?\n$/, ""),
      });
    } else {
      blocks.push({ type: "text", content: tail });
    }
  }
  return blocks;
}

const MENTION_OR_FILE_PATTERN =
  /(@[A-Za-z0-9][A-Za-z0-9._/-]{1,60}(?:[:#](?:off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?|#[A-Za-z0-9._/-]+\.[A-Za-z0-9]{1,10})/gi;

export function renderTextWithMentions(
  text: string,
  keyPrefix: string,
  variant: "inline" | "handoff" | "user" = "inline",
): ReactNode[] {
  const parts = text.split(MENTION_OR_FILE_PATTERN);
  return parts.map((part, idx) => {
    if (part.startsWith("#") && part.length > 3 && part.includes(".")) {
      const prev = parts[idx - 1] ?? "";
      if (/[A-Za-z0-9._%+-]$/.test(prev)) {
        return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
      }
      return (
        <span
          key={`${keyPrefix}-${idx}`}
          className="mx-0.5 inline-flex items-center rounded-md bg-white px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-zinc-700 ring-1 ring-zinc-200/80 ring-inset"
        >
          {part}
        </span>
      );
    }

    if (part.startsWith("@") && part.length > 2) {
      const prev = parts[idx - 1] ?? "";
      if (/[A-Za-z0-9._%+-]$/.test(prev)) {
        return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
      }

      const effortMatch = /^(@[A-Za-z0-9][A-Za-z0-9._/-]{1,60})[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max)$/i.exec(
        part,
      );
      const handleText = effortMatch ? effortMatch[1] : part;
      const effort = effortMatch ? parseReasoningEffortToken(effortMatch[2]) : undefined;

      const badgeClass =
        variant === "handoff"
          ? "mr-1.5 inline-flex items-center gap-1 rounded-md bg-brand-600 px-2 py-0.5 font-mono text-[12px] font-semibold text-white shadow-card"
          : variant === "user"
            ? "mx-0.5 inline-flex items-center gap-1 rounded-md bg-white px-1.5 py-0.5 font-mono text-[12px] font-semibold text-brand-700 shadow-card ring-1 ring-brand-100 ring-inset"
            : "mx-0.5 inline-flex items-center gap-1 rounded-md bg-brand-50 px-1.5 py-0.5 font-mono text-[12px] font-semibold text-brand-700 ring-1 ring-brand-100 ring-inset";
      return (
        <span key={`${keyPrefix}-${idx}`} className={badgeClass}>
          <span>{handleText}</span>
          {effort && (
            <span
              className={
                variant === "handoff"
                  ? "rounded bg-white/20 px-1 py-0 font-sans text-[10px] font-medium text-white/90"
                  : "rounded bg-brand-100/70 px-1 py-0 font-sans text-[10px] font-medium text-brand-600"
              }
            >
              {REASONING_EFFORT_LABELS[effort].shortLabel}
            </span>
          )}
        </span>
      );
    }
    return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
  });
}

const INLINE_TOKEN_PATTERN =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|(?<!\*)\*(?!\s)[^*\n]+(?<!\s)\*(?!\*))/g;

function renderInline(text: string, mentionVariant: "inline" | "handoff" = "inline"): ReactNode[] {
  const tokens = text.split(INLINE_TOKEN_PATTERN);
  return tokens.map((token, idx) => {
    if (!token) return null;

    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      return (
        <code
          key={idx}
          className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[12.5px] text-zinc-800 ring-1 ring-zinc-200/60 ring-inset"
        >
          {token.slice(1, -1)}
        </code>
      );
    }

    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-zinc-950">
          {renderTextWithMentions(token.slice(2, -2), `b-${idx}`, mentionVariant)}
        </strong>
      );
    }

    if (token.startsWith("~~") && token.endsWith("~~") && token.length > 4) {
      return (
        <del key={idx} className="text-zinc-400 line-through">
          {renderTextWithMentions(token.slice(2, -2), `s-${idx}`, mentionVariant)}
        </del>
      );
    }

    if (token.startsWith("[") && token.includes("](") && token.endsWith(")")) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        return (
          <a
            key={idx}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-brand-600 underline decoration-brand-200 underline-offset-3 transition hover:text-brand-700 hover:decoration-brand-500"
          >
            {linkMatch[1]}
          </a>
        );
      }
    }

    if (token.startsWith("*") && token.endsWith("*") && token.length > 2) {
      return (
        <em key={idx} className="italic text-zinc-700">
          {renderTextWithMentions(token.slice(1, -1), `i-${idx}`, mentionVariant)}
        </em>
      );
    }

    return <span key={idx}>{renderTextWithMentions(token, `t-${idx}`, mentionVariant)}</span>;
  });
}

function isStandaloneHandoffLine(trimmed: string): boolean {
  return /^(?:(?:→|->)\s*)?(?:\*\*|__)?@[A-Za-z0-9][A-Za-z0-9._/-]{1,60}(?:[:#](?:off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?(?:\*\*|__)?(?:$|[\s，。！？、；：:])/i.test(
    trimmed,
  );
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
  return cells.length >= 2 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function parseTableAlignments(separatorLine: string): Array<"left" | "center" | "right"> {
  return parseTableRow(separatorLine).map((cell) => {
    const starts = cell.startsWith(":");
    const ends = cell.endsWith(":");
    if (starts && ends) return "center";
    if (ends) return "right";
    return "left";
  });
}

function CodeFence({ lang, content }: { lang?: string; content: string }) {
  const [copied, setCopied] = useState(false);
  const lineCount = content ? content.split(/\r?\n/).length : 0;

  const handleCopy = async () => {
    const ok = await copyToClipboard(content);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="group/code my-3 overflow-hidden rounded-xl border border-zinc-200/70 bg-zinc-50/80 font-sans">
      <div className="flex items-center justify-between border-b border-zinc-200/60 bg-zinc-100/60 px-3.5 py-1.5 text-[11px] text-zinc-500">
        <div className="flex items-center gap-2">
          <span className="font-mono font-medium text-zinc-600">{lang || "code"}</span>
          {lineCount > 1 && (
            <span className="text-[10.5px] text-zinc-400 tabular-nums">{lineCount} 行</span>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-zinc-500 transition hover:bg-white hover:text-zinc-900 hover:shadow-card"
        >
          {copied ? <Check className="h-3 w-3 text-brand-600" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3 text-[12.5px] leading-[1.65] text-zinc-800">
        <code>{content}</code>
      </pre>
    </div>
  );
}

function renderTextSection(content: string, sectionKey: number): ReactNode[] {
  const lines = content.split(/\r?\n/);
  const elements: ReactNode[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      elements.push(<div key={`${sectionKey}-sp-${i}`} className="h-1.5" />);
      continue;
    }

    // Markdown table detection
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = parseTableRow(line);
      const alignments = parseTableAlignments(lines[i + 1]);
      const rows: string[][] = [];
      let cursor = i + 2;
      while (cursor < lines.length && lines[cursor].trim().includes("|")) {
        rows.push(parseTableRow(lines[cursor]));
        cursor += 1;
      }

      const alignClass = (idx: number) => {
        const align = alignments[idx] ?? "left";
        if (align === "center") return "text-center";
        if (align === "right") return "text-right";
        return "text-left";
      };

      elements.push(
        <div
          key={`${sectionKey}-tbl-${i}`}
          className="my-3 overflow-x-auto rounded-xl border border-zinc-200/70 bg-white"
        >
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-zinc-200/70 bg-zinc-50/80">
                {headers.map((header, cellIdx) => (
                  <th
                    key={cellIdx}
                    className={`px-3.5 py-2 text-[12.5px] font-semibold text-zinc-700 ${alignClass(cellIdx)}`}
                  >
                    {renderInline(header)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="transition hover:bg-zinc-50/70">
                  {headers.map((_, cellIdx) => (
                    <td
                      key={cellIdx}
                      className={`px-3.5 py-2 text-zinc-700 ${alignClass(cellIdx)}`}
                    >
                      {renderInline(row[cellIdx] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      i = cursor - 1;
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      elements.push(
        <hr key={`${sectionKey}-hr-${i}`} className="my-4 border-t border-zinc-200/70" />,
      );
      continue;
    }

    if (trimmed.startsWith("#### ")) {
      elements.push(
        <h5
          key={`${sectionKey}-h4-${i}`}
          className="pt-2 text-[14.5px] font-semibold tracking-[-0.012em] text-zinc-900"
        >
          {renderInline(trimmed.slice(5))}
        </h5>,
      );
      continue;
    }
    if (trimmed.startsWith("### ")) {
      elements.push(
        <h4
          key={`${sectionKey}-h3-${i}`}
          className="pt-2.5 text-[15.5px] font-semibold tracking-[-0.015em] text-zinc-900"
        >
          {renderInline(trimmed.slice(4))}
        </h4>,
      );
      continue;
    }
    if (trimmed.startsWith("## ")) {
      elements.push(
        <h3
          key={`${sectionKey}-h2-${i}`}
          className="pt-3 text-[17px] font-semibold tracking-[-0.018em] text-zinc-950"
        >
          {renderInline(trimmed.slice(3))}
        </h3>,
      );
      continue;
    }
    if (trimmed.startsWith("# ")) {
      elements.push(
        <h2
          key={`${sectionKey}-h1-${i}`}
          className="pt-3 text-[19px] font-semibold tracking-[-0.02em] text-zinc-950"
        >
          {renderInline(trimmed.slice(2))}
        </h2>,
      );
      continue;
    }

    if (trimmed.startsWith("> ")) {
      elements.push(
        <blockquote
          key={`${sectionKey}-bq-${i}`}
          className="rounded-r-lg border-l-2 border-brand-200 bg-zinc-50/70 py-1.5 pr-3 pl-3.5 text-zinc-600"
        >
          {renderInline(trimmed.slice(2))}
        </blockquote>,
      );
      continue;
    }

    // Task checkbox list item: - [x] / - [ ]
    const taskMatch = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (taskMatch) {
      const checked = taskMatch[2].toLowerCase() === "x";
      const indentLevel = Math.min(3, Math.floor(taskMatch[1].length / 2));
      elements.push(
        <div
          key={`${sectionKey}-task-${i}`}
          style={{ paddingLeft: `${indentLevel * 16 + 2}px` }}
          className="flex items-start gap-2.5"
        >
          <span
            className={`mt-1.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
              checked
                ? "border-brand-600 bg-brand-600 text-white"
                : "border-zinc-300 bg-white text-transparent"
            }`}
          >
            <Check className="h-2.5 w-2.5 stroke-[2.75]" />
          </span>
          <span className={`flex-1 break-words ${checked ? "text-zinc-500" : "text-zinc-800"}`}>
            {renderInline(taskMatch[3])}
          </span>
        </div>,
      );
      continue;
    }

    // Unordered list item with indentation support
    const ulMatch = /^(\s*)[-*•]\s+(.*)$/.exec(line);
    if (ulMatch) {
      const indentLevel = Math.min(3, Math.floor(ulMatch[1].length / 2));
      elements.push(
        <div
          key={`${sectionKey}-ul-${i}`}
          style={{ paddingLeft: `${indentLevel * 16 + 4}px` }}
          className="flex items-start gap-2.5"
        >
          <span
            className={`mt-[10px] shrink-0 rounded-full ${
              indentLevel === 0 ? "h-1.5 w-1.5 bg-zinc-300" : "h-1 w-1 border border-zinc-400"
            }`}
          />
          <span className="flex-1 break-words">{renderInline(ulMatch[2])}</span>
        </div>,
      );
      continue;
    }

    // Ordered list item with indentation support
    const olMatch = /^(\s*)(\d+\.)\s+(.*)$/.exec(line);
    if (olMatch) {
      const indentLevel = Math.min(3, Math.floor(olMatch[1].length / 2));
      elements.push(
        <div
          key={`${sectionKey}-ol-${i}`}
          style={{ paddingLeft: `${indentLevel * 16 + 2}px` }}
          className="flex items-start gap-2"
        >
          <span className="mt-0.5 shrink-0 font-mono text-[12px] font-medium text-zinc-400 tabular-nums">
            {olMatch[2]}
          </span>
          <span className="flex-1 break-words">{renderInline(olMatch[3])}</span>
        </div>,
      );
      continue;
    }

    if (isStandaloneHandoffLine(trimmed)) {
      elements.push(
        <div
          key={`${sectionKey}-ho-${i}`}
          className="mt-4 overflow-hidden rounded-xl border border-brand-200/70 bg-brand-50/30 font-sans shadow-card"
        >
          <div className="flex items-center gap-1.5 border-b border-brand-100 bg-brand-50/70 px-3.5 py-1.5 text-[11px] font-semibold tracking-wide text-brand-700">
            <CornerDownRight className="h-3.5 w-3.5 text-brand-500" />
            <span>交接指令</span>
          </div>
          <div className="px-4 py-3 text-[14px] font-medium leading-[1.68] text-zinc-900 whitespace-pre-wrap break-words">
            {renderInline(trimmed, "handoff")}
          </div>
        </div>,
      );
      continue;
    }

    elements.push(
      <p key={`${sectionKey}-p-${i}`} className="whitespace-pre-wrap break-words">
        {renderInline(line)}
      </p>,
    );
  }

  return elements;
}

export function MarkdownBlock({ content }: { content: string }) {
  const blocks = splitMarkdownBlocks(content);

  return (
    <div className="claude-prose space-y-2.5 text-[15px] leading-[1.78] text-zinc-800">
      {blocks.map((block, index) => {
        if (block.type === "code") {
          return <CodeFence key={index} lang={block.lang} content={block.content} />;
        }
        return (
          <div key={index} className="space-y-1.5">
            {renderTextSection(block.content, index)}
          </div>
        );
      })}
    </div>
  );
}
