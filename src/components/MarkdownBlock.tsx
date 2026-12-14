import { memo, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Check, Copy, CornerDownRight, ExternalLink } from "lucide-react";
import {
  splitMarkdownWithAskUserBlocks,
  type AskUserBlock,
} from "../../shared/askUserBlock";
import {
  extractHintPathsFromMarkdown,
  formatFileLinkLabel,
  parseInlineCodeFilePath,
  parseMarkdownLinkTarget,
  splitPathAndLine,
} from "../../shared/fileLinks";
import { parseReasoningEffortToken, REASONING_EFFORT_LABELS } from "../../shared/types";
import {
  isVisualFenceLanguage,
  parseVisualFenceBlock,
  type VisualArtifact,
} from "../../shared/visualBlocks";
import {
  buildAskUserSessionKey,
  type AskUserSessions,
} from "../lib/askUserSessions";
import { HIGHLIGHT_TOKEN_CLASSES, tokenizeCodeLine } from "../lib/syntaxHighlight";
import { copyToClipboard } from "../lib/utils";
import { AskUserCard } from "./AskUserCard";
import { VisualArtifactView } from "./VisualArtifactView";

export interface FileLinkClickPayload {
  path: string;
  label?: string;
  line?: number;
  endLine?: number;
  hintPaths?: string[];
  openExternal?: boolean;
}

interface InlineRenderContext {
  cwd?: string;
  hintPaths?: string[];
  onOpenFile?: (payload: FileLinkClickPayload) => void;
}

interface FenceBlock {
  type: "code" | "text";
  lang?: string;
  meta?: string;
  closed?: boolean;
  content: string;
}

function splitMarkdownBlocks(source: string): FenceBlock[] {
  const lines = source.split(/\r?\n/);
  const blocks: FenceBlock[] = [];
  let textLines: string[] = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceLang = "";
  let fenceMeta = "";
  let bodyLines: string[] = [];

  const flushText = () => {
    if (textLines.length === 0) return;
    const joined = textLines.join("\n");
    if (joined.length > 0) {
      blocks.push({ type: "text", content: joined });
    }
    textLines = [];
  };

  for (const line of lines) {
    if (!inFence) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2].trim();
        // Per CommonMark, backtick fence info strings cannot contain backticks
        if (!(marker[0] === "`" && info.includes("`"))) {
          flushText();
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          const parts = info.split(/\s+/).filter(Boolean);
          fenceLang = parts[0] ?? "";
          fenceMeta = parts.slice(1).join(" ");
          bodyLines = [];
          continue;
        }
      }
      textLines.push(line);
      continue;
    }

    const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
      blocks.push({
        type: "code",
        lang: fenceLang || undefined,
        meta: fenceMeta || undefined,
        closed: true,
        content: bodyLines.join("\n"),
      });
      inFence = false;
      fenceChar = "";
      fenceLen = 0;
      fenceLang = "";
      fenceMeta = "";
      bodyLines = [];
      continue;
    }

    bodyLines.push(line);
  }

  if (inFence) {
    // Support trailing unclosed code/visual fences cleanly during live streaming
    blocks.push({
      type: "code",
      lang: fenceLang || undefined,
      meta: fenceMeta || undefined,
      closed: false,
      content: bodyLines.join("\n"),
    });
  } else {
    flushText();
  }

  return blocks;
}

function formatLineBadge(line?: number, endLine?: number): string | null {
  if (!line) return null;
  if (endLine && endLine > line) return `L${line}-${endLine}`;
  return `:${line}`;
}

function FileLinkChip({
  label,
  targetPath,
  line,
  endLine,
  isDirectory,
  ctx,
}: {
  label: string;
  targetPath: string;
  line?: number;
  endLine?: number;
  isDirectory: boolean;
  ctx?: InlineRenderContext;
}) {
  const displayLabel = formatFileLinkLabel(label, targetPath, ctx?.cwd);
  const lineBadge = formatLineBadge(line, endLine);
  const lineLabelAlreadyIncluded =
    Boolean(lineBadge) &&
    (displayLabel.endsWith(`:${line}`) ||
      displayLabel.includes(`#L${line}`) ||
      (endLine !== undefined && displayLabel.includes(`L${line}-L${endLine}`)));

  const tooltip = `${isDirectory ? "目录" : "文件"} · ${targetPath}${lineBadge ? ` (${lineBadge})` : ""}\n点击预览 · ⌘+点击在编辑器中打开`;

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const openExternal = event.metaKey || event.ctrlKey;
    if (ctx?.onOpenFile) {
      ctx.onOpenFile({
        path: targetPath,
        label: displayLabel,
        line,
        endLine,
        hintPaths: ctx.hintPaths,
        openExternal,
      });
      return;
    }
    void window.orchestrator
      ?.openLocalPath({
        targetPath,
        cwd: ctx?.cwd,
        hintPaths: ctx?.hintPaths,
        line,
        endLine,
      })
      .catch(() => {});
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      title={tooltip}
      className="no-press inline max-w-full cursor-pointer rounded px-0.5 font-mono text-[12.5px] leading-snug font-normal text-zinc-700 underline decoration-zinc-300/90 decoration-1 underline-offset-[3px] transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950 hover:decoration-zinc-500"
    >
      <span>{displayLabel}</span>
      {lineBadge && !lineLabelAlreadyIncluded && (
        <span className="text-zinc-400 tabular-nums">{lineBadge}</span>
      )}
    </button>
  );
}

const MENTION_OR_FILE_PATTERN =
  /(@[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,59}[A-Za-z0-9_])?(?:[:#](?:off|none|low|medium|med|high|xhigh|extra-high|extra_high|max))?|#[A-Za-z0-9._/-]+\.[A-Za-z0-9]{1,10}(?::\d+(?:-\d+)?)?)/gi;

export function renderTextWithMentions(
  text: string,
  keyPrefix: string,
  variant: "inline" | "handoff" | "user" = "inline",
  ctx?: InlineRenderContext,
): ReactNode[] {
  const parts = text.split(MENTION_OR_FILE_PATTERN);
  return parts.map((part, idx) => {
    if (part.startsWith("#") && part.length > 3 && part.includes(".")) {
      const prev = parts[idx - 1] ?? "";
      if (/[A-Za-z0-9._%+-]$/.test(prev)) {
        return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
      }
      const { cleanPath, line, endLine } = splitPathAndLine(part.slice(1));
      if (
        /^v?\d+(?:\.\d+)*$/i.test(cleanPath) ||
        (!cleanPath.includes("/") && !parseInlineCodeFilePath(cleanPath))
      ) {
        return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
      }
      if (ctx?.onOpenFile || variant !== "user") {
        return (
          <FileLinkChip
            key={`${keyPrefix}-${idx}`}
            label={part}
            targetPath={cleanPath}
            line={line}
            endLine={endLine}
            isDirectory={false}
            ctx={ctx}
          />
        );
      }
      return (
        <span
          key={`${keyPrefix}-${idx}`}
          className="font-mono text-[12.5px] text-zinc-700 underline decoration-zinc-300 underline-offset-[3px]"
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

      const effortMatch =
        /^(@[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,59}[A-Za-z0-9_])?)[:#](off|none|low|medium|med|high|xhigh|extra-high|extra_high|max)$/i.exec(
          part,
        );
      const handleText = effortMatch ? effortMatch[1] : part;
      const effort = effortMatch ? parseReasoningEffortToken(effortMatch[2]) : undefined;

      const mentionClass =
        variant === "handoff"
          ? "mr-1 inline-flex items-baseline gap-1 font-medium text-brand-600"
          : variant === "user"
            ? "inline-flex items-baseline gap-1 font-medium text-brand-700"
            : "inline-flex items-baseline gap-1 font-medium text-brand-600";
      return (
        <span key={`${keyPrefix}-${idx}`} className={mentionClass}>
          <span>{handleText}</span>
          {effort && (
            <span className="text-[11px] font-normal text-zinc-400">
              · {REASONING_EFFORT_LABELS[effort].shortLabel}
            </span>
          )}
        </span>
      );
    }
    return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
  });
}

/**
 * Matches markdown links (http/https/mailto, file://, absolute /Users/..., ~/..., ./..., relative paths),
 * inline code spans, bold (`**...**`), strikethrough (`~~...~~`), and italic (`*...*`).
 */
const INLINE_TOKEN_PATTERN =
  /(\[[^\]\n]+\]\((?:<[^>\n]+>|(?:file:\/\/|\/|~\/|\.\.?\/)[^)\n]+|(?:https?:\/\/|mailto:)[^)\s\n]+|[^)\s\n]+(?:\s+["'][^"'\n]*["'])?)\)|`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|(?<!\*)\*(?!\s)[^*\n]+(?<!\s)\*(?!\*))/g;

const MARKDOWN_LINK_EXTRACT_RE = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/;

function renderInline(
  text: string,
  mentionVariant: "inline" | "handoff" = "inline",
  ctx?: InlineRenderContext,
  depth = 0,
): ReactNode[] {
  if (depth > 3) {
    return [<span key="max-depth">{text}</span>];
  }
  const tokens = text.split(INLINE_TOKEN_PATTERN);
  return tokens.map((token, idx) => {
    if (!token) return null;

    // 1. Markdown links: external URLs OR local file/directory links
    if (token.startsWith("[") && token.includes("](") && token.endsWith(")")) {
      const linkMatch = MARKDOWN_LINK_EXTRACT_RE.exec(token);
      if (linkMatch) {
        const parsed = parseMarkdownLinkTarget(linkMatch[2]);
        if (parsed?.kind === "external") {
          const cleanLabel = linkMatch[1].replace(/^`([^`]+)`$/, "$1");
          return (
            <a
              key={idx}
              href={parsed.url}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                if (window.orchestrator) {
                  event.preventDefault();
                  void window.orchestrator.openExternalUrl(parsed.url).catch(() => {});
                }
              }}
              className="inline-flex items-baseline gap-0.5 font-medium text-zinc-900 underline decoration-zinc-300 underline-offset-[3px] transition-colors hover:decoration-zinc-600"
            >
              <span>{cleanLabel}</span>
              <ExternalLink className="inline h-3 w-3 shrink-0 self-center text-zinc-400" />
            </a>
          );
        }
        if (parsed?.kind === "file") {
          return (
            <FileLinkChip
              key={idx}
              label={linkMatch[1]}
              targetPath={parsed.target.path}
              line={parsed.target.line}
              endLine={parsed.target.endLine}
              isDirectory={parsed.target.isDirectoryHint}
              ctx={ctx}
            />
          );
        }
      }
    }

    // 2. Inline code: clickable bold file/folder chip when path-like, otherwise bold technical pill
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      const rawCode = token.slice(1, -1);
      const fileCandidate = parseInlineCodeFilePath(rawCode);
      if (fileCandidate) {
        return (
          <FileLinkChip
            key={idx}
            label={rawCode}
            targetPath={fileCandidate.path}
            line={fileCandidate.line}
            endLine={fileCandidate.endLine}
            isDirectory={fileCandidate.isDirectoryHint}
            ctx={ctx}
          />
        );
      }
      return (
        <code
          key={idx}
          className="mx-0.5 rounded bg-zinc-100/85 px-1.5 py-[1px] font-mono text-[12.5px] font-normal text-zinc-800"
        >
          {rawCode}
        </code>
      );
    }

    // 3. Bold key information (supports nested inline code & clickable file links)
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-zinc-950">
          {renderInline(token.slice(2, -2), mentionVariant, ctx, depth + 1)}
        </strong>
      );
    }

    // 4. Strikethrough
    if (token.startsWith("~~") && token.endsWith("~~") && token.length > 4) {
      return (
        <del key={idx} className="text-zinc-400 line-through">
          {renderInline(token.slice(2, -2), mentionVariant, ctx, depth + 1)}
        </del>
      );
    }

    // 5. Italic
    if (token.startsWith("*") && token.endsWith("*") && token.length > 2) {
      return (
        <em key={idx} className="italic text-zinc-700">
          {renderInline(token.slice(1, -1), mentionVariant, ctx, depth + 1)}
        </em>
      );
    }

    return (
      <span key={idx}>{renderTextWithMentions(token, `t-${idx}`, mentionVariant, ctx)}</span>
    );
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
  const inner = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").trim());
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

const PLAIN_CODE_LANGS = new Set(["", "text", "plaintext", "txt", "log", "output", "console"]);
const MAX_HIGHLIGHT_FENCE_LINES = 400;
const MAX_HIGHLIGHT_FENCE_CHARS = 25_000;

const CodeFence = memo(function CodeFence({
  lang,
  content,
  closed = true,
}: {
  lang?: string;
  content: string;
  closed?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const isClosed = closed !== false;
  const lines = useMemo(
    () => (isClosed && content ? content.split(/\r?\n/) : []),
    [isClosed, content],
  );
  const lineCount = useMemo(() => {
    if (!content) return 0;
    if (isClosed) return lines.length;
    let count = 1;
    for (let i = 0; i < content.length; i += 1) {
      if (content.charCodeAt(i) === 10) count += 1;
    }
    return count;
  }, [isClosed, content, lines]);
  const normalizedLang = (lang ?? "").trim().toLowerCase();
  const shouldHighlight =
    isClosed &&
    Boolean(normalizedLang) &&
    !PLAIN_CODE_LANGS.has(normalizedLang) &&
    lineCount > 0 &&
    lineCount <= MAX_HIGHLIGHT_FENCE_LINES &&
    content.length <= MAX_HIGHLIGHT_FENCE_CHARS;

  const highlightedLines = useMemo(() => {
    if (!shouldHighlight) return null;
    return lines.map((line) => tokenizeCodeLine(line, normalizedLang));
  }, [shouldHighlight, lines, normalizedLang]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(content);
    if (!ok || !mountedRef.current) return;
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current) {
        setCopied(false);
      }
    }, 1600);
  };

  return (
    <div className="group/code my-3 overflow-hidden rounded-xl border border-zinc-200/60 bg-[#fafaf9] font-sans">
      <div className="flex items-center justify-between border-b border-zinc-200/45 px-3.5 py-1.5 text-[11px] text-zinc-400">
        <div className="flex items-center gap-2">
          <span className="font-mono font-medium text-zinc-500">{lang || "code"}</span>
          {lineCount > 1 && (
            <span className="text-[10.5px] text-zinc-400/80 tabular-nums">{lineCount} 行</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-zinc-400 transition-[opacity,color,background-color] duration-150 hover:bg-zinc-200/50 hover:text-zinc-900 ${
            copied ? "opacity-100 text-brand-600" : "opacity-0 focus:opacity-100 group-hover/code:opacity-100"
          }`}
        >
          {copied ? <Check className="h-3 w-3 text-brand-600" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3 text-[12.5px] leading-[1.65] text-zinc-800">
        <code>
          {highlightedLines
            ? highlightedLines.map((tokens, lineIdx) => (
                <span key={lineIdx}>
                  {tokens.map((token, tokIdx) => (
                    <span key={tokIdx} className={HIGHLIGHT_TOKEN_CLASSES[token.kind]}>
                      {token.text}
                    </span>
                  ))}
                  {lineIdx < highlightedLines.length - 1 ? "\n" : null}
                </span>
              ))
            : content}
        </code>
      </pre>
    </div>
  );
});

function renderTextSection(
  content: string,
  sectionKey: number,
  ctx?: InlineRenderContext,
): ReactNode[] {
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
          className="my-3 overflow-x-auto rounded-xl border border-zinc-200/60 bg-white"
        >
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-zinc-200/60 bg-zinc-50/60">
                {headers.map((header, cellIdx) => (
                  <th
                    key={cellIdx}
                    className={`px-3.5 py-2 text-[12px] font-semibold text-zinc-700 ${alignClass(cellIdx)}`}
                  >
                    {renderInline(header, "inline", ctx)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100/90">
              {rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="transition-colors hover:bg-zinc-50/60">
                  {headers.map((_, cellIdx) => (
                    <td
                      key={cellIdx}
                      className={`px-3.5 py-2 text-zinc-700 ${alignClass(cellIdx)}`}
                    >
                      {renderInline(row[cellIdx] ?? "", "inline", ctx)}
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

    if (trimmed.startsWith("###### ")) {
      elements.push(
        <h6
          key={`${sectionKey}-h6-${i}`}
          className="pt-2 text-[13.5px] font-semibold tracking-[-0.01em] text-zinc-800"
        >
          {renderInline(trimmed.slice(7), "inline", ctx)}
        </h6>,
      );
      continue;
    }
    if (trimmed.startsWith("##### ")) {
      elements.push(
        <h6
          key={`${sectionKey}-h5-${i}`}
          className="pt-2 text-[14px] font-semibold tracking-[-0.01em] text-zinc-900"
        >
          {renderInline(trimmed.slice(6), "inline", ctx)}
        </h6>,
      );
      continue;
    }
    if (trimmed.startsWith("#### ")) {
      elements.push(
        <h5
          key={`${sectionKey}-h4-${i}`}
          className="pt-2.5 text-[14.5px] font-semibold tracking-[-0.012em] text-zinc-950"
        >
          {renderInline(trimmed.slice(5), "inline", ctx)}
        </h5>,
      );
      continue;
    }
    if (trimmed.startsWith("### ")) {
      elements.push(
        <h4
          key={`${sectionKey}-h3-${i}`}
          className="pt-3 text-[15px] font-semibold tracking-[-0.015em] text-zinc-950"
        >
          {renderInline(trimmed.slice(4), "inline", ctx)}
        </h4>,
      );
      continue;
    }
    if (trimmed.startsWith("## ")) {
      elements.push(
        <h3
          key={`${sectionKey}-h2-${i}`}
          className="pt-3.5 text-[16px] font-semibold tracking-[-0.018em] text-zinc-950"
        >
          {renderInline(trimmed.slice(3), "inline", ctx)}
        </h3>,
      );
      continue;
    }
    if (trimmed.startsWith("# ")) {
      elements.push(
        <h2
          key={`${sectionKey}-h1-${i}`}
          className="pt-3.5 text-[18px] font-semibold tracking-[-0.02em] text-zinc-950"
        >
          {renderInline(trimmed.slice(2), "inline", ctx)}
        </h2>,
      );
      continue;
    }

    if (trimmed.startsWith("> ")) {
      elements.push(
        <blockquote
          key={`${sectionKey}-bq-${i}`}
          className="border-l-2 border-zinc-200 py-0.5 pl-3.5 text-zinc-500"
        >
          {renderInline(trimmed.slice(2), "inline", ctx)}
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
            {renderInline(taskMatch[3], "inline", ctx)}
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
          <span className="flex-1 break-words">{renderInline(ulMatch[2], "inline", ctx)}</span>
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
          <span className="flex-1 break-words">{renderInline(olMatch[3], "inline", ctx)}</span>
        </div>,
      );
      continue;
    }

    if (isStandaloneHandoffLine(trimmed)) {
      elements.push(
        <div
          key={`${sectionKey}-ho-${i}`}
          className="mt-3 flex items-start gap-2 border-l-2 border-zinc-200/90 py-0.5 pl-3 text-[13.5px] leading-relaxed text-zinc-600"
        >
          <CornerDownRight className="mt-1 h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {renderInline(trimmed, "handoff", ctx)}
          </span>
        </div>,
      );
      continue;
    }

    elements.push(
      <p key={`${sectionKey}-p-${i}`} className="whitespace-pre-wrap break-words">
        {renderInline(line, "inline", ctx)}
      </p>,
    );
  }

  return elements;
}

const MarkdownTextSection = memo(function MarkdownTextSection({
  content,
  sectionKey,
  ctx,
}: {
  content: string;
  sectionKey: number;
  ctx: InlineRenderContext;
}) {
  const rendered = useMemo(
    () => renderTextSection(content, sectionKey, ctx),
    [content, sectionKey, ctx],
  );
  return <div className="space-y-1.5">{rendered}</div>;
});

function arraysShallowEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export type ResolvedBlock =
  | { type: "text"; content: string }
  | { type: "code"; lang?: string; content: string; closed?: boolean }
  | { type: "visual"; artifact: VisualArtifact }
  | { type: "ask-user"; key: string; sessionKey?: string; block: AskUserBlock };

export interface ResolvedMarkdownPlan {
  blocks: ResolvedBlock[];
  visualMap: Map<string, VisualArtifact>;
  askMap: Map<string, AskUserBlock>;
}

/**
 * Pure render-plan builder reusing unchanged VisualArtifact / AskUserBlock object
 * identities from previously committed maps without mutating any caller-owned Map.
 */
export function resolveMarkdownRenderPlan(
  askSegments: ReturnType<typeof splitMarkdownWithAskUserBlocks>,
  options: {
    threadId?: string;
    turnId?: string;
    memberHandle?: string;
    prevVisualMap?: ReadonlyMap<string, VisualArtifact>;
    prevAskMap?: ReadonlyMap<string, AskUserBlock>;
  },
): ResolvedMarkdownPlan {
  const { threadId, turnId, memberHandle, prevVisualMap, prevAskMap } = options;
  const idPrefix = turnId ?? "doc";
  let visualIdx = 0;
  let askIdx = 0;
  const seenAskBlockIds = new Set<string>();
  const nextVisualMap = new Map<string, VisualArtifact>();
  const nextAskMap = new Map<string, AskUserBlock>();
  const result: ResolvedBlock[] = [];

  for (const segment of askSegments) {
    if (segment.type === "ask-user") {
      const askKey = `${idPrefix}::ask_${askIdx}`;
      askIdx += 1;
      const prev = prevAskMap?.get(askKey);
      const stableBlock =
        prev &&
        prev.raw === segment.block.raw &&
        prev.closed === segment.block.closed &&
        prev.id === segment.block.id
          ? prev
          : segment.block;
      nextAskMap.set(askKey, stableBlock);
      let uniqueBlockId = stableBlock.id;
      if (seenAskBlockIds.has(uniqueBlockId)) {
        let suffix = 2;
        while (seenAskBlockIds.has(`${stableBlock.id}_${suffix}`)) {
          suffix += 1;
        }
        uniqueBlockId = `${stableBlock.id}_${suffix}`;
      }
      seenAskBlockIds.add(uniqueBlockId);
      const sessionKey =
        threadId && turnId
          ? buildAskUserSessionKey(threadId, turnId, uniqueBlockId)
          : undefined;
      result.push({ type: "ask-user", key: askKey, sessionKey, block: stableBlock });
      continue;
    }

    const blocks = splitMarkdownBlocks(segment.content);
    for (const block of blocks) {
      if (block.type === "text") {
        result.push({ type: "text", content: block.content });
        continue;
      }
      if (isVisualFenceLanguage(block.lang, block.content)) {
        const artifactId = `${idPrefix}::vis_${visualIdx}`;
        const parsed = parseVisualFenceBlock(block.lang, block.content, {
          id: artifactId,
          closed: block.closed ?? true,
          meta: block.meta,
          turnId,
          memberHandle,
        });
        if (parsed) {
          visualIdx += 1;
          const prev = prevVisualMap?.get(artifactId);
          const stableArtifact =
            prev &&
            prev.raw === parsed.raw &&
            prev.closed === parsed.closed &&
            prev.lang === parsed.lang &&
            prev.autoOpen === parsed.autoOpen &&
            prev.memberHandle === parsed.memberHandle
              ? prev
              : parsed;
          nextVisualMap.set(artifactId, stableArtifact);
          result.push({ type: "visual", artifact: stableArtifact });
          continue;
        }
      }
      result.push({
        type: "code",
        lang: block.lang,
        content: block.content,
        closed: block.closed,
      });
    }
  }

  return {
    blocks: result,
    visualMap: nextVisualMap,
    askMap: nextAskMap,
  };
}

export const MarkdownBlock = memo(function MarkdownBlock({
  content,
  cwd,
  threadId,
  turnId,
  memberHandle,
  isGroupChat = false,
  disabledActions = false,
  hasSubsequentUserTurn = false,
  askUserSessions,
  onOpenFile,
  onOpenVisualArtifact,
  onVisualPromptAction,
  onSubmitAskUserReply,
  onFillAskUserReply,
}: {
  content: string;
  cwd?: string;
  threadId?: string;
  turnId?: string;
  memberHandle?: string;
  isGroupChat?: boolean;
  disabledActions?: boolean;
  hasSubsequentUserTurn?: boolean;
  askUserSessions?: AskUserSessions;
  onOpenFile?: (payload: FileLinkClickPayload) => void;
  onOpenVisualArtifact?: (artifact: VisualArtifact) => void;
  onVisualPromptAction?: (prompt: string) => void;
  onSubmitAskUserReply?: (formattedPrompt: string) => Promise<boolean>;
  onFillAskUserReply?: (formattedPrompt: string) => void;
}) {
  const askSegments = useMemo(() => splitMarkdownWithAskUserBlocks(content), [content]);
  const prevHintsRef = useRef<string[]>([]);
  const hintPaths = useMemo(() => {
    const next = extractHintPathsFromMarkdown(content);
    return arraysShallowEqual(prevHintsRef.current, next) ? prevHintsRef.current : next;
  }, [content]);

  useEffect(() => {
    prevHintsRef.current = hintPaths;
  }, [hintPaths]);

  const ctx = useMemo<InlineRenderContext>(
    () => ({ cwd, hintPaths, onOpenFile }),
    [cwd, hintPaths, onOpenFile],
  );

  const prevVisualMapRef = useRef<Map<string, VisualArtifact>>(new Map());
  const prevAskMapRef = useRef<Map<string, AskUserBlock>>(new Map());
  const resolvedPlan = useMemo(
    () =>
      resolveMarkdownRenderPlan(askSegments, {
        threadId,
        turnId,
        memberHandle,
        prevVisualMap: prevVisualMapRef.current,
        prevAskMap: prevAskMapRef.current,
      }),
    [askSegments, threadId, turnId, memberHandle],
  );

  useEffect(() => {
    prevVisualMapRef.current = resolvedPlan.visualMap;
    prevAskMapRef.current = resolvedPlan.askMap;
  }, [resolvedPlan]);

  const resolvedBlocks = resolvedPlan.blocks;

  return (
    <div className="claude-prose space-y-2.5 text-[14.5px] leading-[1.75] text-zinc-800">
      {resolvedBlocks.map((block, index) => {
        if (block.type === "ask-user") {
          return (
            <AskUserCard
              key={block.key}
              block={block.block}
              sessionKey={block.sessionKey}
              sessionStore={askUserSessions}
              hasSubsequentUserTurn={hasSubsequentUserTurn}
              isGroupChat={isGroupChat}
              memberHandle={memberHandle}
              disabledActions={disabledActions}
              onSubmitReply={onSubmitAskUserReply}
              onFillReply={onFillAskUserReply}
            />
          );
        }
        if (block.type === "visual") {
          return (
            <div key={block.artifact.id} className="my-3 font-sans">
              <VisualArtifactView
                artifact={block.artifact}
                mode="inline"
                onOpenInCanvas={onOpenVisualArtifact}
                onPromptAction={onVisualPromptAction}
              />
            </div>
          );
        }
        if (block.type === "code") {
          return (
            <CodeFence
              key={index}
              lang={block.lang}
              content={block.content}
              closed={block.closed}
            />
          );
        }
        return (
          <MarkdownTextSection
            key={index}
            content={block.content}
            sectionKey={index}
            ctx={ctx}
          />
        );
      })}
    </div>
  );
});
