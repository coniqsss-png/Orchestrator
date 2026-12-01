import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Hash,
  Loader2,
  PanelLeft,
  RefreshCw,
  Search,
  WrapText,
  X,
} from "lucide-react";
import type { LocalFileEntry, LocalFilePreviewResult } from "../../shared/types";
import { HIGHLIGHT_TOKEN_CLASSES, tokenizeCodeLine } from "../lib/syntaxHighlight";
import { cn, copyToClipboard } from "../lib/utils";
import { MarkdownBlock, type FileLinkClickPayload } from "./MarkdownBlock";

export interface FileViewerOpenCommand {
  id: number;
  payload: FileLinkClickPayload;
}

interface ViewerTab {
  id: string;
  resolvedPath: string;
  displayPath: string;
  name: string;
  kind: "file" | "directory";
  data: LocalFilePreviewResult;
  line?: number;
  endLine?: number;
}

interface FileViewerPanelProps {
  effectiveCwd: string;
  workspaceName: string;
  openCommand?: FileViewerOpenCommand | null;
  refreshSignal: number;
  onQuoteFileRef: (text: string) => void;
}

const HIDDEN_TREE_NAMES = new Set([
  ".git",
  "node_modules",
  ".DS_Store",
  ".next",
  ".nuxt",
  ".turbo",
  "__pycache__",
]);

function formatFileSize(bytes?: number): string {
  if (bytes === undefined || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileIcon(name: string, isDirectory: boolean, expanded = false) {
  if (isDirectory) {
    return expanded ? (
      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-brand-500" />
    ) : (
      <Folder className="h-3.5 w-3.5 shrink-0 text-brand-500/85" />
    );
  }
  const lower = name.toLowerCase();
  if (/\.(?:png|jpe?g|webp|gif|svg|ico|bmp)$/.test(lower)) {
    return <FileImage className="h-3.5 w-3.5 shrink-0 text-emerald-600/80" />;
  }
  if (/\.(?:json|jsonc|json5)$/.test(lower)) {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-amber-600/80" />;
  }
  if (/\.(?:md|mdx|txt|rst)$/.test(lower)) {
    return <FileText className="h-3.5 w-3.5 shrink-0 text-sky-600/80" />;
  }
  return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />;
}

function isMarkdownFile(filePath: string, language?: string): boolean {
  return language === "markdown" || /\.(?:md|mdx)$/i.test(filePath);
}

function isSvgFile(filePath: string, mimeType?: string): boolean {
  return mimeType === "image/svg+xml" || /\.svg$/i.test(filePath);
}

function isJsonFile(filePath: string, language?: string): boolean {
  return language === "json" || /\.json$/i.test(filePath);
}

function renderLineWithSearchHighlight(
  lineText: string,
  language: string | undefined,
  query: string,
) {
  if (!lineText) return " ";
  const tokens = tokenizeCodeLine(lineText, language);
  const needle = query.trim().toLowerCase();

  if (!needle) {
    return tokens.map((tok, idx) => (
      <span key={idx} className={HIGHLIGHT_TOKEN_CLASSES[tok.kind]}>
        {tok.text}
      </span>
    ));
  }

  return tokens.map((tok, tokIdx) => {
    const lower = tok.text.toLowerCase();
    if (!lower.includes(needle)) {
      return (
        <span key={tokIdx} className={HIGHLIGHT_TOKEN_CLASSES[tok.kind]}>
          {tok.text}
        </span>
      );
    }
    const chunks: Array<{ text: string; hit: boolean }> = [];
    let cursor = 0;
    let foundAt = lower.indexOf(needle, cursor);
    while (foundAt !== -1) {
      if (foundAt > cursor) {
        chunks.push({ text: tok.text.slice(cursor, foundAt), hit: false });
      }
      chunks.push({ text: tok.text.slice(foundAt, foundAt + needle.length), hit: true });
      cursor = foundAt + needle.length;
      foundAt = lower.indexOf(needle, cursor);
    }
    if (cursor < tok.text.length) {
      chunks.push({ text: tok.text.slice(cursor), hit: false });
    }
    return (
      <span key={tokIdx} className={HIGHLIGHT_TOKEN_CLASSES[tok.kind]}>
        {chunks.map((chunk, cIdx) =>
          chunk.hit ? (
            <mark
              key={cIdx}
              className="rounded-[2px] bg-amber-200/90 px-0.5 text-zinc-950"
            >
              {chunk.text}
            </mark>
          ) : (
            <span key={cIdx}>{chunk.text}</span>
          ),
        )}
      </span>
    );
  });
}

export function FileViewerPanel({
  effectiveCwd,
  workspaceName,
  openCommand,
  refreshSignal,
  onQuoteFileRef,
}: FileViewerPanelProps) {
  const [treeOpen, setTreeOpen] = useState(true);
  const [treeSearch, setTreeSearch] = useState("");
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [treeEntriesByDir, setTreeEntriesByDir] = useState<Record<string, LocalFileEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  const [tabs, setTabs] = useState<ViewerTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [loadingTarget, setLoadingTarget] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<"preview" | "source">("source");
  const [prettyJson, setPrettyJson] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [imageZoom, setImageZoom] = useState<"fit" | "actual">("fit");
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [scrollRequestTick, setScrollRequestTick] = useState(0);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatchIdx, setFindMatchIdx] = useState(0);

  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [openFeedback, setOpenFeedback] = useState<string | null>(null);

  const lastCommandIdRef = useRef<number | null>(null);
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const findInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const api = window.orchestrator;

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );

  // Load directory children lazily
  const loadDirectoryEntries = useCallback(
    async (dirPath: string) => {
      if (!api || !dirPath) return;
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const res = await api.readLocalPath({ targetPath: dirPath, cwd: effectiveCwd });
        if (res.ok && res.kind === "directory" && res.entries) {
          setTreeEntriesByDir((prev) => ({ ...prev, [dirPath]: res.entries! }));
        }
      } finally {
        setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
      }
    },
    [api, effectiveCwd],
  );

  // Reset tree & reload root whenever workspace changes
  useEffect(() => {
    setTreeEntriesByDir({});
    setExpandedDirs(effectiveCwd ? { [effectiveCwd]: true } : {});
    setWorkspaceFiles([]);
    setTreeSearch("");
    setTabs([]);
    setActiveTabId(null);
    setErrorBanner(null);
    setSelectedRange(null);
    if (!api || !effectiveCwd) return;
    void loadDirectoryEntries(effectiveCwd);
    void api.listWorkspaceFiles(effectiveCwd).then((files) => {
      setWorkspaceFiles(files);
    });
  }, [api, effectiveCwd, loadDirectoryEntries]);

  // Expand ancestor directories inside the tree when a file under cwd is opened
  const revealPathInTree = useCallback(
    (resolvedPath: string) => {
      if (!effectiveCwd || !resolvedPath.startsWith(effectiveCwd)) return;
      const rel = resolvedPath.slice(effectiveCwd.length).replace(/^\/+/, "");
      if (!rel) return;
      const parts = rel.split("/");
      const dirsToExpand: string[] = [effectiveCwd];
      let acc = effectiveCwd;
      // Expand all parent folders (and the folder itself if last part is a dir)
      for (let i = 0; i < parts.length - 1; i += 1) {
        acc = `${acc}/${parts[i]}`;
        dirsToExpand.push(acc);
      }
      setExpandedDirs((prev) => {
        const next = { ...prev };
        for (const d of dirsToExpand) next[d] = true;
        return next;
      });
      for (const d of dirsToExpand) {
        if (!treeEntriesByDir[d]) {
          void loadDirectoryEntries(d);
        }
      }
    },
    [effectiveCwd, treeEntriesByDir, loadDirectoryEntries],
  );

  // Open any file or directory target into a tab
  const openTarget = useCallback(
    async (
      payload: FileLinkClickPayload,
      options?: { silent?: boolean; keepViewMode?: boolean },
    ) => {
      if (!api) return;
      if (!options?.silent) {
        setLoadingTarget(payload.label || payload.path);
        setErrorBanner(null);
      }
      try {
        const res = await api.readLocalPath({
          targetPath: payload.path,
          cwd: effectiveCwd,
          hintPaths: payload.hintPaths,
          line: payload.line,
          endLine: payload.endLine,
        });

        if (!res.ok) {
          if (!options?.silent) {
            setErrorBanner(res.error ?? `未找到路径：${payload.path}`);
          }
          return;
        }

        const kind = res.kind ?? "file";
        const name = res.displayPath.split("/").pop() || res.resolvedPath;
        const tabId = res.resolvedPath;

        const nextTab: ViewerTab = {
          id: tabId,
          resolvedPath: res.resolvedPath,
          displayPath: res.displayPath,
          name,
          kind,
          data: res,
          line: payload.line,
          endLine: payload.endLine,
        };

        setTabs((prev) => {
          const exists = prev.some((t) => t.id === tabId);
          if (exists) {
            return prev.map((t) => (t.id === tabId ? nextTab : t));
          }
          // Cap open tabs to 12 to keep the tab strip clean
          const trimmed = prev.length >= 12 ? prev.slice(prev.length - 11) : prev;
          return [...trimmed, nextTab];
        });
        setActiveTabId(tabId);
        setErrorBanner(null);

        if (!options?.keepViewMode) {
          if (kind === "file" && (isMarkdownFile(res.resolvedPath, res.language) || isSvgFile(res.resolvedPath, res.mimeType))) {
            // Default to rendered preview for Markdown & SVG unless jumping to a specific line
            setViewMode(payload.line ? "source" : "preview");
          } else {
            setViewMode("source");
          }
          setPrettyJson(false);
          setImageZoom("fit");
        }

        if (payload.line) {
          setSelectedRange({
            start: payload.line,
            end: payload.endLine ?? payload.line,
          });
          setScrollRequestTick((t) => t + 1);
        } else if (!options?.silent) {
          setSelectedRange(null);
        }

        revealPathInTree(res.resolvedPath);
        if (kind === "directory" && res.entries) {
          setTreeEntriesByDir((prev) => ({ ...prev, [res.resolvedPath]: res.entries! }));
          setExpandedDirs((prev) => ({ ...prev, [res.resolvedPath]: true }));
        }
      } finally {
        if (!options?.silent) {
          setLoadingTarget(null);
        }
      }
    },
    [api, effectiveCwd, revealPathInTree],
  );

  // React to incoming openCommand from Chat links / App
  useEffect(() => {
    if (!openCommand || openCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = openCommand.id;
    void openTarget(openCommand.payload);
  }, [openCommand, openTarget]);

  // Silently refresh active file + workspace files when an agent completes edits
  useEffect(() => {
    if (refreshSignal === 0 || !api || !effectiveCwd) return;
    void api.listWorkspaceFiles(effectiveCwd).then((files) => {
      setWorkspaceFiles(files);
    });
    if (activeTab) {
      void openTarget(
        {
          path: activeTab.resolvedPath,
          line: activeTab.line,
          endLine: activeTab.endLine,
        },
        { silent: true, keepViewMode: true },
      );
    }
    void loadDirectoryEntries(effectiveCwd);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  // Cmd+F inside File Viewer triggers in-file search
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        if (el.contains(document.activeElement)) {
          event.preventDefault();
          setFindOpen(true);
          requestAnimationFrame(() => findInputRef.current?.focus());
        }
      } else if (event.key === "Escape" && findOpen) {
        setFindOpen(false);
        setFindQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [findOpen]);

  // Effective displayed text (supporting optional JSON pretty-print)
  const displayCodeText = useMemo(() => {
    if (!activeTab || activeTab.kind !== "file" || activeTab.data.binary) return "";
    const raw = activeTab.data.content ?? "";
    if (prettyJson && isJsonFile(activeTab.resolvedPath, activeTab.data.language)) {
      try {
        return JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        return raw;
      }
    }
    return raw;
  }, [activeTab, prettyJson]);

  const codeLines = useMemo(
    () => (displayCodeText ? displayCodeText.split(/\r?\n/) : []),
    [displayCodeText],
  );

  // In-file search matches (line numbers, 1-based)
  const findMatchedLines = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q || codeLines.length === 0) return [];
    const hits: number[] = [];
    for (let i = 0; i < codeLines.length; i += 1) {
      if (codeLines[i].toLowerCase().includes(q)) {
        hits.push(i + 1);
      }
    }
    return hits;
  }, [codeLines, findQuery]);

  useEffect(() => {
    setFindMatchIdx(0);
  }, [findQuery, activeTabId]);

  // Scroll to target line on openCommand or find navigation
  useEffect(() => {
    const targetLine = selectedRange?.start;
    if (!targetLine || viewMode !== "source") return;
    requestAnimationFrame(() => {
      const row = lineRefs.current.get(targetLine);
      row?.scrollIntoView({ block: "center", behavior: "auto" });
    });
  }, [scrollRequestTick, activeTabId, viewMode, selectedRange?.start]);

  const jumpToFindMatch = (nextIdx: number) => {
    if (findMatchedLines.length === 0) return;
    const wrapped = (nextIdx + findMatchedLines.length) % findMatchedLines.length;
    setFindMatchIdx(wrapped);
    const lineNo = findMatchedLines[wrapped];
    const row = lineRefs.current.get(lineNo);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  // Workspace fuzzy file search results
  const searchResults = useMemo(() => {
    const q = treeSearch.trim().toLowerCase();
    if (!q) return [];
    const scored: Array<{ file: string; score: number }> = [];
    for (const file of workspaceFiles) {
      const lower = file.toLowerCase();
      const base = lower.split("/").pop() ?? lower;
      if (base.startsWith(q)) scored.push({ file, score: 0 });
      else if (base.includes(q)) scored.push({ file, score: 1 });
      else if (lower.includes(q)) scored.push({ file, score: 2 });
    }
    scored.sort((a, b) => a.score - b.score || a.file.length - b.file.length);
    return scored.slice(0, 60).map((s) => s.file);
  }, [treeSearch, workspaceFiles]);

  const handleToggleDir = (dirPath: string) => {
    const nextExpanded = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: nextExpanded }));
    if (nextExpanded && !treeEntriesByDir[dirPath]) {
      void loadDirectoryEntries(dirPath);
    }
  };

  const handleCloseTab = (tabId: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        const fallback = next[Math.min(idx, next.length - 1)] ?? null;
        setActiveTabId(fallback ? fallback.id : null);
      }
      return next;
    });
  };

  const handleLineClick = (lineNo: number, shiftKey: boolean) => {
    if (shiftKey && selectedRange) {
      setSelectedRange({
        start: Math.min(selectedRange.start, lineNo),
        end: Math.max(selectedRange.start, lineNo),
      });
    } else if (selectedRange && selectedRange.start === lineNo && selectedRange.end === lineNo) {
      setSelectedRange(null);
    } else {
      setSelectedRange({ start: lineNo, end: lineNo });
    }
  };

  const handleCopyPath = async () => {
    if (!activeTab) return;
    const ok = await copyToClipboard(activeTab.resolvedPath);
    if (ok) {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    }
  };

  const handleCopyCode = async () => {
    if (!displayCodeText) return;
    const ok = await copyToClipboard(displayCodeText);
    if (ok) {
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1500);
    }
  };

  const handleOpenExternal = async (revealInFinder = false) => {
    if (!api || !activeTab) return;
    const res = await api.openLocalPath({
      targetPath: activeTab.resolvedPath,
      cwd: effectiveCwd,
      line: selectedRange?.start ?? activeTab.line,
      endLine: selectedRange?.end ?? activeTab.endLine,
      revealInFinder,
    });
    if (res.ok) {
      setOpenFeedback(res.openedWith ? `已在 ${res.openedWith} 打开` : "已打开");
      setTimeout(() => setOpenFeedback(null), 2000);
    }
  };

  const handleQuoteActive = () => {
    if (!activeTab) return;
    const baseRef = `#${activeTab.displayPath}`;
    if (selectedRange && activeTab.kind === "file") {
      const suffix =
        selectedRange.end > selectedRange.start
          ? `:${selectedRange.start}-${selectedRange.end}`
          : `:${selectedRange.start}`;
      onQuoteFileRef(`${baseRef}${suffix}`);
    } else {
      onQuoteFileRef(baseRef);
    }
  };

  // Breadcrumb segments relative to effectiveCwd
  const breadcrumbSegments = useMemo(() => {
    if (!activeTab) return [];
    const rel = activeTab.displayPath;
    if (!effectiveCwd || !activeTab.resolvedPath.startsWith(effectiveCwd)) {
      return [{ label: activeTab.displayPath, path: activeTab.resolvedPath, isLast: true }];
    }
    const parts = rel.split("/").filter(Boolean);
    return parts.map((part, idx) => ({
      label: part,
      path: `${effectiveCwd}/${parts.slice(0, idx + 1).join("/")}`,
      isLast: idx === parts.length - 1,
    }));
  }, [activeTab, effectiveCwd]);

  const renderTreeNodes = (dirPath: string, depth: number) => {
    const rawEntries = treeEntriesByDir[dirPath];
    if (!rawEntries) {
      if (loadingDirs[dirPath]) {
        return (
          <div
            style={{ paddingLeft: `${depth * 12 + 12}px` }}
            className="flex items-center gap-1.5 py-1 text-[11px] text-zinc-400"
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            <span>加载中…</span>
          </div>
        );
      }
      return null;
    }

    const visibleEntries = rawEntries.filter((entry) => !HIDDEN_TREE_NAMES.has(entry.name));
    if (visibleEntries.length === 0) {
      return (
        <div
          style={{ paddingLeft: `${depth * 12 + 18}px` }}
          className="py-1 text-[11px] text-zinc-400"
        >
          空目录
        </div>
      );
    }

    return visibleEntries.map((entry) => {
      const isExpanded = Boolean(expandedDirs[entry.path]);
      const isActive = activeTab?.resolvedPath === entry.path;

      return (
        <div key={entry.path}>
          <button
            type="button"
            onClick={() => {
              if (entry.isDirectory) {
                handleToggleDir(entry.path);
              } else {
                void openTarget({ path: entry.path, label: entry.name });
              }
            }}
            onDoubleClick={() => {
              if (entry.isDirectory) {
                void openTarget({ path: entry.path, label: entry.name });
              }
            }}
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            title={entry.path}
            className={cn(
              "flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-[12px] transition",
              isActive
                ? "bg-brand-50/90 font-semibold text-brand-700"
                : "text-zinc-700 hover:bg-zinc-100/80 hover:text-zinc-950",
            )}
          >
            {entry.isDirectory ? (
              isExpanded ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-zinc-400" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-zinc-400" />
              )
            ) : (
              <span className="w-3 shrink-0" />
            )}
            {getFileIcon(entry.name, entry.isDirectory, isExpanded)}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </button>

          {entry.isDirectory && isExpanded && renderTreeNodes(entry.path, depth + 1)}
        </div>
      );
    });
  };

  const canToggleMarkdownPreview = Boolean(
    activeTab &&
      activeTab.kind === "file" &&
      !activeTab.data.binary &&
      isMarkdownFile(activeTab.resolvedPath, activeTab.data.language),
  );
  const canToggleSvgPreview = Boolean(
    activeTab &&
      activeTab.kind === "file" &&
      activeTab.data.imageDataUrl &&
      isSvgFile(activeTab.resolvedPath, activeTab.data.mimeType),
  );
  const canToggleJsonPretty = Boolean(
    activeTab &&
      activeTab.kind === "file" &&
      !activeTab.data.binary &&
      isJsonFile(activeTab.resolvedPath, activeTab.data.language),
  );
  const isRasterImage = Boolean(
    activeTab &&
      activeTab.kind === "file" &&
      activeTab.data.binary &&
      activeTab.data.imageDataUrl,
  );

  return (
    <div ref={panelRef} tabIndex={-1} className="flex min-h-0 flex-1 overflow-hidden bg-white outline-none">
      {/* Left Collapsible Workspace File Explorer */}
      {treeOpen && (
        <div className="flex w-[205px] shrink-0 flex-col border-r border-zinc-200/70 bg-zinc-50/55">
          <div className="flex items-center justify-between gap-1.5 border-b border-zinc-200/60 px-2.5 py-2">
            <span className="truncate text-[11.5px] font-semibold text-zinc-700" title={effectiveCwd}>
              {workspaceName}
            </span>
            <button
              type="button"
              onClick={() => {
                void loadDirectoryEntries(effectiveCwd);
                if (api && effectiveCwd) {
                  void api.listWorkspaceFiles(effectiveCwd).then(setWorkspaceFiles);
                }
              }}
              title="刷新文件树"
              className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>

          <div className="border-b border-zinc-200/50 px-2 py-1.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-400" />
              <input
                type="text"
                value={treeSearch}
                onChange={(event) => setTreeSearch(event.target.value)}
                placeholder="快速检索文件…"
                className="h-6.5 w-full rounded-lg bg-white pr-5 pl-6 text-[11.5px] text-zinc-800 ring-1 ring-zinc-200/80 transition ring-inset placeholder:text-zinc-400 focus:ring-brand-400 focus:outline-none"
              />
              {treeSearch && (
                <button
                  type="button"
                  onClick={() => setTreeSearch("")}
                  className="absolute right-1.5 text-zinc-400 hover:text-zinc-700"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
            {treeSearch.trim() ? (
              searchResults.length === 0 ? (
                <div className="px-2 py-6 text-center text-[11.5px] text-zinc-400">
                  未找到匹配文件
                </div>
              ) : (
                <div className="space-y-0.5">
                  {searchResults.map((relPath) => {
                    const base = relPath.split("/").pop() ?? relPath;
                    const dir = relPath.includes("/")
                      ? relPath.slice(0, relPath.lastIndexOf("/"))
                      : "";
                    const full = effectiveCwd ? `${effectiveCwd}/${relPath}` : relPath;
                    const isActive = activeTab?.resolvedPath === full;
                    return (
                      <button
                        key={relPath}
                        type="button"
                        onClick={() => void openTarget({ path: relPath, label: relPath })}
                        title={relPath}
                        className={cn(
                          "flex w-full items-start gap-1.5 rounded-lg px-2 py-1.5 text-left transition",
                          isActive
                            ? "bg-brand-50/90 text-brand-700"
                            : "text-zinc-700 hover:bg-zinc-100/80 hover:text-zinc-950",
                        )}
                      >
                        <span className="mt-0.5">{getFileIcon(base, false)}</span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px] font-medium">{base}</div>
                          {dir && (
                            <div className="truncate font-mono text-[10px] text-zinc-400">
                              {dir}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )
            ) : effectiveCwd ? (
              renderTreeNodes(effectiveCwd, 0)
            ) : null}
          </div>
        </div>
      )}

      {/* Right Main Preview Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        {/* Multi-File Tabs + Explorer Toggle Bar */}
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-zinc-200/70 bg-zinc-50/60 px-2">
          <button
            type="button"
            onClick={() => setTreeOpen((prev) => !prev)}
            title={treeOpen ? "收起项目文件树" : "展开项目文件树"}
            className={cn(
              "inline-flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-md transition",
              treeOpen
                ? "bg-white text-zinc-800 shadow-card"
                : "text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900",
            )}
          >
            <PanelLeft className="h-3.5 w-3.5" />
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.length === 0 ? (
              <span className="px-1.5 text-[11.5px] text-zinc-400">内置文件预览器</span>
            ) : (
              tabs.map((tab) => {
                const isActive = tab.id === activeTabId;
                return (
                  <div
                    key={tab.id}
                    className={cn(
                      "group inline-flex max-w-[180px] shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-[11.5px] transition",
                      isActive
                        ? "border-zinc-200/90 bg-white font-semibold text-zinc-900 shadow-card"
                        : "border-transparent text-zinc-500 hover:bg-zinc-200/50 hover:text-zinc-800",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTabId(tab.id);
                        setErrorBanner(null);
                        setSelectedRange(
                          tab.line ? { start: tab.line, end: tab.endLine ?? tab.line } : null,
                        );
                      }}
                      title={tab.displayPath}
                      className="flex min-w-0 items-center gap-1.5"
                    >
                      {getFileIcon(tab.name, tab.kind === "directory")}
                      <span className="truncate">{tab.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCloseTab(tab.id)}
                      title="关闭标签"
                      className="rounded p-0.5 text-zinc-400 opacity-60 transition hover:bg-zinc-100 hover:text-zinc-900 group-hover:opacity-100"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Active File Action Toolbar + Breadcrumbs */}
        {activeTab && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-white px-3 py-1.5">
            {/* Breadcrumb Path */}
            <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-[11.5px]">
              {breadcrumbSegments.map((seg, idx) => (
                <div key={seg.path} className="flex min-w-0 items-center gap-0.5">
                  {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-zinc-300" />}
                  <button
                    type="button"
                    onClick={() => void openTarget({ path: seg.path, label: seg.label })}
                    title={seg.path}
                    className={cn(
                      "truncate rounded px-1 py-0.5 transition hover:bg-zinc-100",
                      seg.isLast
                        ? "font-mono font-semibold text-zinc-900"
                        : "font-mono text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    {seg.label}
                  </button>
                </div>
              ))}
              {activeTab.kind === "file" && activeTab.data.sizeBytes !== undefined && (
                <span className="ml-1.5 hidden shrink-0 text-[10.5px] text-zinc-400 tabular-nums @[460px]:inline">
                  {activeTab.data.lineCount !== undefined
                    ? `${activeTab.data.lineCount} 行 · `
                    : ""}
                  {formatFileSize(activeTab.data.sizeBytes)}
                </span>
              )}
            </div>

            {/* Right Controls */}
            <div className="flex shrink-0 items-center gap-1">
              {openFeedback && (
                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
                  {openFeedback}
                </span>
              )}

              {(canToggleMarkdownPreview || canToggleSvgPreview) && (
                <div className="inline-flex items-center rounded-lg bg-zinc-100 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setViewMode("preview")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition",
                      viewMode === "preview"
                        ? "bg-white text-zinc-900 shadow-card"
                        : "text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    <Eye className="h-3 w-3" />
                    <span>预览</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("source")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition",
                      viewMode === "source"
                        ? "bg-white text-zinc-900 shadow-card"
                        : "text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    <Code2 className="h-3 w-3" />
                    <span>源码</span>
                  </button>
                </div>
              )}

              {canToggleJsonPretty && (
                <button
                  type="button"
                  onClick={() => setPrettyJson((prev) => !prev)}
                  title="格式化 JSON"
                  className={cn(
                    "rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                    prettyJson
                      ? "bg-brand-50 text-brand-700"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900",
                  )}
                >
                  格式化
                </button>
              )}

              {activeTab.kind === "file" && !activeTab.data.binary && viewMode === "source" && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setFindOpen((prev) => !prev);
                      if (!findOpen) requestAnimationFrame(() => findInputRef.current?.focus());
                    }}
                    title="文件内搜索 (⌘F)"
                    className={cn(
                      "rounded-md p-1 transition",
                      findOpen
                        ? "bg-zinc-100 text-zinc-900"
                        : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900",
                    )}
                  >
                    <Search className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setWordWrap((prev) => !prev)}
                    title={wordWrap ? "关闭自动换行" : "开启自动换行"}
                    className={cn(
                      "rounded-md p-1 transition",
                      wordWrap
                        ? "bg-zinc-100 text-zinc-900"
                        : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900",
                    )}
                  >
                    <WrapText className="h-3.5 w-3.5" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={handleQuoteActive}
                title={
                  selectedRange
                    ? `引用选中行 (#${activeTab.displayPath}:${selectedRange.start}${
                        selectedRange.end > selectedRange.start ? `-${selectedRange.end}` : ""
                      })`
                    : `在输入框引用 #${activeTab.displayPath}`
                }
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition",
                  selectedRange
                    ? "bg-brand-50 text-brand-700 ring-1 ring-brand-200/70 ring-inset hover:bg-brand-100/80"
                    : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900",
                )}
              >
                <Hash className="h-3 w-3" />
                <span>
                  {selectedRange
                    ? selectedRange.end > selectedRange.start
                      ? `引用 L${selectedRange.start}-${selectedRange.end}`
                      : `引用 L${selectedRange.start}`
                    : "引用"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyPath()}
                title="复制完整路径"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                {copiedPath ? (
                  <Check className="h-3.5 w-3.5 text-brand-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  void openTarget(
                    {
                      path: activeTab.resolvedPath,
                      line: selectedRange?.start ?? activeTab.line,
                      endLine: selectedRange?.end ?? activeTab.endLine,
                    },
                    { keepViewMode: true },
                  )
                }
                title="重新读取文件内容"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => void handleOpenExternal(true)}
                title="在访达中显示"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => void handleOpenExternal(false)}
                title="在外部代码编辑器 / 默认应用中打开"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200/80 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 shadow-card transition hover:border-zinc-300 hover:text-zinc-950"
              >
                <ExternalLink className="h-3 w-3" />
                <span>外部打开</span>
              </button>
            </div>
          </div>
        )}

        {/* In-File Search Bar */}
        {findOpen && activeTab?.kind === "file" && !activeTab.data.binary && viewMode === "source" && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/70 px-3 py-1.5 text-xs">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <input
                ref={findInputRef}
                type="text"
                value={findQuery}
                onChange={(event) => setFindQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    jumpToFindMatch(event.shiftKey ? findMatchIdx - 1 : findMatchIdx + 1);
                  } else if (event.key === "Escape") {
                    setFindOpen(false);
                    setFindQuery("");
                  }
                }}
                placeholder="在当前文件中查找… (Enter 下一个 / Shift+Enter 上一个)"
                className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-800 placeholder:text-zinc-400 focus:outline-none"
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {findQuery.trim() && (
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                  {findMatchedLines.length > 0
                    ? `${findMatchIdx + 1}/${findMatchedLines.length} 行`
                    : "0 匹配"}
                </span>
              )}
              <button
                type="button"
                disabled={findMatchedLines.length === 0}
                onClick={() => jumpToFindMatch(findMatchIdx - 1)}
                title="上一个匹配"
                className="rounded p-0.5 text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-40"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={findMatchedLines.length === 0}
                onClick={() => jumpToFindMatch(findMatchIdx + 1)}
                title="下一个匹配"
                className="rounded p-0.5 text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-40"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setFindOpen(false);
                  setFindQuery("");
                }}
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Main Viewer Body */}
        <div className="min-h-0 flex-1 overflow-auto bg-white">
          {loadingTarget ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin text-brand-500" />
              <span>正在读取 {loadingTarget}…</span>
            </div>
          ) : errorBanner ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="max-w-sm rounded-xl border border-amber-200/80 bg-amber-50/70 px-4 py-3 text-xs leading-relaxed text-amber-800">
                {errorBanner}
              </div>
              {effectiveCwd && (
                <button
                  type="button"
                  onClick={() => void api?.openInFinder(effectiveCwd)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-card transition hover:bg-zinc-50 hover:text-zinc-950"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>在访达中打开当前工作区</span>
                </button>
              )}
            </div>
          ) : !activeTab ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-zinc-200/80 bg-zinc-50 text-zinc-400 shadow-card">
                <FileCode2 className="h-5 w-5" />
              </span>
              <div className="space-y-1">
                <div className="text-[13.5px] font-semibold text-zinc-800">内置文件预览器</div>
                <p className="max-w-xs text-[12px] leading-relaxed text-zinc-400">
                  点击左侧项目文件树浏览源码，或直接点击对话中的任意文件/目录芯片即可在此并排预览与定位行号。
                </p>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-zinc-400">
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">代码高亮</span>
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">Markdown / 图片预览</span>
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">点击行号引用</span>
                <span className="rounded-md bg-zinc-100 px-2 py-0.5">⌘+点击外部打开</span>
              </div>
            </div>
          ) : activeTab.kind === "directory" ? (
            <div className="divide-y divide-zinc-100 p-2.5">
              {(activeTab.data.entries ?? []).length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-400">该目录为空</div>
              ) : (
                (activeTab.data.entries ?? []).map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => void openTarget({ path: entry.path, label: entry.name })}
                    className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-zinc-50"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      {getFileIcon(entry.name, entry.isDirectory)}
                      <span
                        className={cn(
                          "truncate font-mono text-[12.5px]",
                          entry.isDirectory
                            ? "font-semibold text-zinc-900"
                            : "font-medium text-zinc-700",
                        )}
                      >
                        {entry.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-400">
                      {!entry.isDirectory && entry.sizeBytes !== undefined && (
                        <span className="tabular-nums">{formatFileSize(entry.sizeBytes)}</span>
                      )}
                      <ChevronRight className="h-3.5 w-3.5 text-zinc-300" />
                    </div>
                  </button>
                ))
              )}
              {activeTab.data.truncated && (
                <div className="px-3 py-2 text-center text-[11px] text-zinc-400">
                  仅展示前 250 项，可点击右上角在访达中查看全部。
                </div>
              )}
            </div>
          ) : isRasterImage || (canToggleSvgPreview && viewMode === "preview") ? (
            <div className="flex min-h-full flex-col">
              <div className="flex items-center justify-between border-b border-zinc-100 bg-zinc-50/60 px-4 py-1.5 text-[11px] text-zinc-500">
                <span>
                  {activeTab.data.mimeType ?? "图片"} · {formatFileSize(activeTab.data.sizeBytes)}
                </span>
                <button
                  type="button"
                  onClick={() => setImageZoom((z) => (z === "fit" ? "actual" : "fit"))}
                  className="rounded-md bg-white px-2 py-0.5 font-medium text-zinc-600 shadow-card ring-1 ring-zinc-200/80 transition ring-inset hover:text-zinc-950"
                >
                  {imageZoom === "fit" ? "原始尺寸 (100%)" : "适应窗口"}
                </button>
              </div>
              <div
                className="flex flex-1 items-center justify-center overflow-auto p-6"
                style={{
                  backgroundImage:
                    "radial-gradient(circle, rgba(24,24,27,0.06) 1px, transparent 1px)",
                  backgroundSize: "16px 16px",
                }}
              >
                <img
                  src={activeTab.data.imageDataUrl}
                  alt={activeTab.name}
                  className={cn(
                    "rounded-lg border border-zinc-200/70 bg-white shadow-card",
                    imageZoom === "fit" ? "max-h-[70vh] max-w-full object-contain" : "max-w-none",
                  )}
                />
              </div>
            </div>
          ) : activeTab.data.binary ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="text-xs text-zinc-500">
                该文件为二进制文件（{formatFileSize(activeTab.data.sizeBytes)}），暂不支持文本预览。
              </div>
              <button
                type="button"
                onClick={() => void handleOpenExternal(false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-card transition hover:bg-brand-700"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>使用默认应用打开</span>
              </button>
            </div>
          ) : canToggleMarkdownPreview && viewMode === "preview" ? (
            <div className="mx-auto max-w-[720px] px-6 py-5">
              <MarkdownBlock
                content={activeTab.data.content ?? ""}
                cwd={effectiveCwd}
                onOpenFile={(payload) => {
                  if (payload.openExternal) {
                    void api?.openLocalPath({
                      targetPath: payload.path,
                      cwd: effectiveCwd,
                      hintPaths: [activeTab.resolvedPath, ...(payload.hintPaths ?? [])],
                      line: payload.line,
                      endLine: payload.endLine,
                    });
                    return;
                  }
                  void openTarget({
                    ...payload,
                    hintPaths: [activeTab.resolvedPath, ...(payload.hintPaths ?? [])],
                  });
                }}
              />
            </div>
          ) : (
            <div className="flex min-h-full flex-col">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-zinc-100 bg-zinc-50/90 px-3.5 py-1 text-[10.5px] text-zinc-500 backdrop-blur-sm">
                <span>
                  {activeTab.data.truncated
                    ? `文件较大，已展示前 ${codeLines.length} 行`
                    : "点击行号可选中行（Shift+点击多行），再点击右上角「引用」发给模型"}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyCode()}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium text-zinc-600 transition hover:bg-white hover:text-zinc-950 hover:shadow-card"
                >
                  {copiedCode ? (
                    <Check className="h-3 w-3 text-brand-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedCode ? "已复制" : "复制代码"}</span>
                </button>
              </div>

              <div className="py-2 font-mono text-[12px] leading-[1.68]">
                {codeLines.map((lineText, idx) => {
                  const lineNo = idx + 1;
                  const isSelected = Boolean(
                    selectedRange &&
                      lineNo >= selectedRange.start &&
                      lineNo <= selectedRange.end,
                  );
                  const isCurrentFindLine =
                    findMatchedLines.length > 0 && findMatchedLines[findMatchIdx] === lineNo;

                  return (
                    <div
                      key={lineNo}
                      ref={(node) => {
                        if (node) lineRefs.current.set(lineNo, node);
                        else lineRefs.current.delete(lineNo);
                      }}
                      className={cn(
                        "flex pr-4",
                        !wordWrap && "min-w-max",
                        isSelected
                          ? "border-l-2 border-l-brand-500 bg-brand-50/75"
                          : isCurrentFindLine
                            ? "border-l-2 border-l-amber-400 bg-amber-50/70"
                            : "border-l-2 border-l-transparent hover:bg-zinc-50/80",
                      )}
                    >
                      <button
                        type="button"
                        onClick={(event) => handleLineClick(lineNo, event.shiftKey)}
                        title="点击选中此行（按住 Shift 选中多行）"
                        className={cn(
                          "w-11 shrink-0 pr-3 text-right text-[11px] tabular-nums select-none transition hover:text-brand-600",
                          isSelected ? "font-semibold text-brand-600" : "text-zinc-300",
                        )}
                      >
                        {lineNo}
                      </button>
                      <span
                        className={cn(
                          "flex-1",
                          wordWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre",
                        )}
                      >
                        {renderLineWithSearchHighlight(
                          lineText,
                          activeTab.data.language,
                          findOpen ? findQuery : "",
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
