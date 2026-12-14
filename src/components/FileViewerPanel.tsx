import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AlertTriangle,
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
  Pencil,
  RefreshCw,
  Save,
  Search,
  WrapText,
  X,
} from "lucide-react";
import type {
  LocalFileEntry,
  WorkspaceSearchMatch,
} from "../../shared/types";
import {
  HIGHLIGHT_TOKEN_CLASSES,
  tokenizeCodeLine,
  type HighlightToken,
} from "../lib/syntaxHighlight";
import { tryBeginSingleFlight } from "../lib/asyncGuards";
import {
  MAX_AUTO_REFRESH_EXPANDED_DIRS,
  canMutateViewerTab,
  collectDirectoriesToRefresh,
  isViewerTabDirty,
  isViewerTabEditable,
  resolveFileEditorKeyAction,
  resolveFileViewerPanelKeyAction,
  resolveFileViewerRefreshEvent,
  shouldSilentRefreshTab,
  type DeferredPanelRefreshState,
  type FileEditorSessions,
  type ViewerTab,
} from "../lib/fileEditorSessions";
import { isImeComposing } from "../lib/keyboard";
import { cn, copyToClipboard } from "../lib/utils";
import { MarkdownBlock, type FileLinkClickPayload } from "./MarkdownBlock";

export interface FileViewerOpenCommand {
  id: number;
  cwd: string;
  payload: FileLinkClickPayload;
}

interface PendingUnsavedAction {
  kind: "close" | "discard" | "reload";
  tabId: string;
}

interface FileViewerPanelProps {
  effectiveCwd: string;
  workspaceName: string;
  editorSessions: FileEditorSessions;
  openCommand?: FileViewerOpenCommand | null;
  onOpenCommandConsumed: (id: number) => void;
  refreshSignal: number;
  searchFocusSignal?: number;
  active?: boolean;
  onQuoteFileRef: (text: string) => void;
  onFileSaved?: () => void;
  onDirtyCountChange?: (count: number) => void;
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

const MAX_OPEN_TABS = 12;
// Guard against O(N^2) tokenization freezes on minified single-line bundles/JSON
const MAX_HIGHLIGHT_LINE_LENGTH = 2000;
const MAX_HIGHLIGHT_LINES = 2500;
const MAX_LINE_DISPLAY_CHARS = 16_000;
const MAX_MARKS_PER_LINE = 40;
const LINE_CHUNK_SIZE = 100;

function formatFileSize(bytes?: number): string {
  if (bytes === undefined || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatFileError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "").trim();
  return cleaned || fallback;
}

function isPathWithinRoot(resolvedPath: string, root: string): boolean {
  const normRoot = root.replace(/\/+$/, "");
  if (!normRoot) return false;
  return resolvedPath === normRoot || resolvedPath.startsWith(`${normRoot}/`);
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

function renderTextWithMarks(text: string, needle: string, remainingBudget: { count: number }) {
  if (!needle || remainingBudget.count <= 0) return text;
  const lower = text.toLowerCase();
  let foundAt = lower.indexOf(needle);
  if (foundAt === -1) return text;

  const chunks: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  while (foundAt !== -1 && remainingBudget.count > 0) {
    if (foundAt > cursor) {
      chunks.push({ text: text.slice(cursor, foundAt), hit: false });
    }
    chunks.push({ text: text.slice(foundAt, foundAt + needle.length), hit: true });
    remainingBudget.count -= 1;
    cursor = foundAt + needle.length;
    foundAt = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) {
    chunks.push({ text: text.slice(cursor), hit: false });
  }
  return chunks.map((chunk, cIdx) =>
    chunk.hit ? (
      <mark key={cIdx} className="rounded-[2px] bg-amber-200/90 px-0.5 text-zinc-950">
        {chunk.text}
      </mark>
    ) : (
      <span key={cIdx}>{chunk.text}</span>
    ),
  );
}

function renderLineContent(
  lineText: string,
  tokens: HighlightToken[] | null,
  needle: string,
) {
  if (!lineText) return " ";
  const displayLine =
    lineText.length > MAX_LINE_DISPLAY_CHARS
      ? `${lineText.slice(0, MAX_LINE_DISPLAY_CHARS)} …（该行共 ${lineText.length} 字符，已截断展示）`
      : lineText;

  if (!tokens) {
    if (!needle) {
      return <span className={HIGHLIGHT_TOKEN_CLASSES.plain}>{displayLine}</span>;
    }
    const budget = { count: MAX_MARKS_PER_LINE };
    return (
      <span className={HIGHLIGHT_TOKEN_CLASSES.plain}>
        {renderTextWithMarks(displayLine, needle, budget)}
      </span>
    );
  }

  if (!needle) {
    return tokens.map((tok, idx) => (
      <span key={idx} className={HIGHLIGHT_TOKEN_CLASSES[tok.kind]}>
        {tok.text}
      </span>
    ));
  }

  const budget = { count: MAX_MARKS_PER_LINE };
  return tokens.map((tok, tokIdx) => (
    <span key={tokIdx} className={HIGHLIGHT_TOKEN_CLASSES[tok.kind]}>
      {renderTextWithMarks(tok.text, needle, budget)}
    </span>
  ));
}

interface CodeLineRowProps {
  lineNo: number;
  lineText: string;
  tokens: HighlightToken[] | null;
  searchNeedle: string;
  isSelected: boolean;
  isCurrentFindLine: boolean;
  wordWrap: boolean;
  onLineClick: (lineNo: number, shiftKey: boolean) => void;
  registerLineRef: (lineNo: number, node: HTMLDivElement | null) => void;
}

const CodeLineRow = memo(function CodeLineRow({
  lineNo,
  lineText,
  tokens,
  searchNeedle,
  isSelected,
  isCurrentFindLine,
  wordWrap,
  onLineClick,
  registerLineRef,
}: CodeLineRowProps) {
  return (
    <div
      ref={(node) => registerLineRef(lineNo, node)}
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
        onClick={(event) => onLineClick(lineNo, event.shiftKey)}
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
        {renderLineContent(lineText, tokens, searchNeedle)}
      </span>
    </div>
  );
});

export const FileViewerPanel = memo(function FileViewerPanel({
  effectiveCwd,
  workspaceName,
  editorSessions,
  openCommand,
  onOpenCommandConsumed,
  refreshSignal,
  searchFocusSignal = 0,
  active = true,
  onQuoteFileRef,
  onFileSaved,
  onDirtyCountChange,
}: FileViewerPanelProps) {
  const [treeOpen, setTreeOpen] = useState(true);
  const [leftMode, setLeftMode] = useState<"tree" | "search">("tree");
  const [treeSearch, setTreeSearch] = useState("");
  const [repoQuery, setRepoQuery] = useState("");
  const [repoCaseSensitive, setRepoCaseSensitive] = useState(false);
  const [repoMatches, setRepoMatches] = useState<WorkspaceSearchMatch[]>([]);
  const [repoSearching, setRepoSearching] = useState(false);
  const [repoTruncated, setRepoTruncated] = useState(false);
  const [repoSearchError, setRepoSearchError] = useState<string | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [treeEntriesByDir, setTreeEntriesByDir] = useState<Record<string, LocalFileEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});

  const subscribeEditor = useCallback(
    (update: () => void) => editorSessions.subscribe(effectiveCwd, update),
    [editorSessions, effectiveCwd],
  );
  const getEditorState = useCallback(
    () => editorSessions.get(effectiveCwd),
    [editorSessions, effectiveCwd],
  );
  const { tabs, activeTabId, viewModesByTabId, editingTabIds, draftsByTabId,
    savingTabIds, saveErrorsByTabId } = useSyncExternalStore(subscribeEditor, getEditorState);
  const { setActiveTabId, setViewModesByTabId, setEditingTabIds,
    setDraftsByTabId, setSavingTabIds, setSaveErrorsByTabId } = useMemo(() => ({
    setActiveTabId: editorSessions.setter(effectiveCwd, "activeTabId"),
    setViewModesByTabId: editorSessions.setter(effectiveCwd, "viewModesByTabId"),
    setEditingTabIds: editorSessions.setter(effectiveCwd, "editingTabIds"),
    setDraftsByTabId: editorSessions.setter(effectiveCwd, "draftsByTabId"),
    setSavingTabIds: editorSessions.setter(effectiveCwd, "savingTabIds"),
    setSaveErrorsByTabId: editorSessions.setter(effectiveCwd, "saveErrorsByTabId"),
  }), [editorSessions, effectiveCwd]);
  const [loadingTarget, setLoadingTarget] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [prettyJson, setPrettyJson] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [imageZoom, setImageZoom] = useState<"fit" | "actual">("fit");
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [scrollRequestTick, setScrollRequestTick] = useState(0);

  const [pendingUnsavedAction, setPendingUnsavedAction] = useState<PendingUnsavedAction | null>(null);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatchIdx, setFindMatchIdx] = useState(0);

  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [openFeedback, setOpenFeedback] = useState<string | null>(null);

  const lastCommandIdRef = useRef<number | null>(null);
  const workspaceEpochRef = useRef(0);
  const openRequestSeqRef = useRef(0);
  const repoSearchSeqRef = useRef(0);
  const activeRef = useRef(active);
  const deferredRefreshRef = useRef<DeferredPanelRefreshState>({
    needsWorkspaceLoad: false,
    needsSilentRefresh: false,
  });
  const confirmingPendingRef = useRef(false);
  const tabsRef = useRef(tabs);
  const activeTabIdRef = useRef(activeTabId);
  const treeEntriesRef = useRef(treeEntriesByDir);
  const expandedDirsRef = useRef(expandedDirs);
  const pendingScrollLineRef = useRef<number | null>(null);
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const findInputRef = useRef<HTMLInputElement>(null);
  const repoSearchInputRef = useRef<HTMLInputElement>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const copiedPathTimerRef = useRef<number | null>(null);
  const copiedCodeTimerRef = useRef<number | null>(null);
  const onDirtyCountChangeRef = useRef(onDirtyCountChange);
  const mountedRef = useRef(true);

  activeRef.current = active;
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;
  treeEntriesRef.current = treeEntriesByDir;
  expandedDirsRef.current = expandedDirs;
  onDirtyCountChangeRef.current = onDirtyCountChange;

  const api = window.orchestrator;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      workspaceEpochRef.current += 1;
      openRequestSeqRef.current += 1;
      repoSearchSeqRef.current += 1;
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      if (copiedPathTimerRef.current !== null) window.clearTimeout(copiedPathTimerRef.current);
      if (copiedCodeTimerRef.current !== null) window.clearTimeout(copiedCodeTimerRef.current);
      onDirtyCountChangeRef.current?.(0);
    };
  }, []);

  const showTimedFeedback = useCallback((message: string, durationMs = 1800) => {
    setOpenFeedback(message);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      if (mountedRef.current) setOpenFeedback(null);
    }, durationMs);
  }, []);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );

  const isTabDirty = useCallback(
    (tab: ViewerTab): boolean => isViewerTabDirty(draftsByTabId, tab),
    [draftsByTabId],
  );

  const dirtyTabCount = useMemo(
    () => tabs.reduce((acc, tab) => (isTabDirty(tab) ? acc + 1 : acc), 0),
    [tabs, isTabDirty],
  );

  useEffect(() => {
    onDirtyCountChange?.(dirtyTabCount);
  }, [dirtyTabCount, onDirtyCountChange]);

  // Load directory children lazily (guarded against workspace switches)
  const loadDirectoryEntries = useCallback(
    async (dirPath: string) => {
      if (!api || !dirPath) return;
      const epoch = workspaceEpochRef.current;
      const cwdSnapshot = effectiveCwd;
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const res = await api.readLocalPath({ targetPath: dirPath, cwd: cwdSnapshot });
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
        if (res.ok && res.kind === "directory" && res.entries) {
          setTreeEntriesByDir((prev) => ({ ...prev, [dirPath]: res.entries! }));
        }
      } catch {
        // ignore transient directory read error
      } finally {
        if (mountedRef.current && workspaceEpochRef.current === epoch) {
          setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
        }
      }
    },
    [api, effectiveCwd],
  );

  const loadWorkspaceInitialData = useCallback(() => {
    if (!api || !effectiveCwd) return;
    const epoch = workspaceEpochRef.current;
    void loadDirectoryEntries(effectiveCwd);
    void api
      .listWorkspaceFiles(effectiveCwd)
      .then((files) => {
        if (mountedRef.current && workspaceEpochRef.current === epoch) {
          setWorkspaceFiles(files);
        }
      })
      .catch(() => {
        // ignore
      });
  }, [api, effectiveCwd, loadDirectoryEntries]);

  // Reset transient views on workspace change; the editor session retains unsaved text.
  useEffect(() => {
    workspaceEpochRef.current += 1;
    openRequestSeqRef.current += 1;
    repoSearchSeqRef.current += 1;

    setTreeEntriesByDir({});
    setLoadingDirs({});
    setExpandedDirs(effectiveCwd ? { [effectiveCwd]: true } : {});
    setWorkspaceFiles([]);
    setTreeSearch("");
    setRepoQuery("");
    setRepoMatches([]);
    setRepoTruncated(false);
    setRepoSearchError(null);
    setRepoSearching(false);
    setLoadingTarget(null);
    setPendingUnsavedAction(null);
    setErrorBanner(null);
    setSelectedRange(null);
    pendingScrollLineRef.current = null;
    setFindOpen(false);
    setFindQuery("");
    setOpenFeedback(null);

    if (!api || !effectiveCwd) {
      deferredRefreshRef.current = { needsWorkspaceLoad: false, needsSilentRefresh: false };
      return;
    }

    const { next, action } = resolveFileViewerRefreshEvent(
      deferredRefreshRef.current,
      "workspace-change",
      activeRef.current,
    );
    deferredRefreshRef.current = next;
    if (action === "load-workspace") {
      loadWorkspaceInitialData();
    }
  }, [api, effectiveCwd, loadWorkspaceInitialData]);

  // Expand ancestor directories inside the tree when a file under cwd is opened
  const revealPathInTree = useCallback(
    (resolvedPath: string) => {
      if (!effectiveCwd || !isPathWithinRoot(resolvedPath, effectiveCwd)) return;
      const normRoot = effectiveCwd.replace(/\/+$/, "");
      const rel = resolvedPath.slice(normRoot.length).replace(/^\/+/, "");
      if (!rel) return;
      const parts = rel.split("/");
      const dirsToExpand: string[] = [normRoot];
      let acc = normRoot;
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
        if (!treeEntriesRef.current[d]) {
          void loadDirectoryEntries(d);
        }
      }
    },
    [effectiveCwd, loadDirectoryEntries],
  );

  // Open any file or directory target into a tab (sequence-guarded against stale async loads)
  const openTarget = useCallback(
    async (
      payload: FileLinkClickPayload,
      options?: { silent?: boolean; keepViewMode?: boolean; forceReplaceContent?: boolean },
    ) => {
      if (!api) return;
      const epoch = workspaceEpochRef.current;
      const reqSeq = options?.silent ? null : ++openRequestSeqRef.current;

      if (!options?.silent) {
        setLoadingTarget(payload.label || payload.path);
        setErrorBanner(null);
        setPendingUnsavedAction(null);
      }

      try {
        const res = await api.readLocalPath({
          targetPath: payload.path,
          cwd: effectiveCwd,
          hintPaths: payload.hintPaths,
          line: payload.line,
          endLine: payload.endLine,
        });

        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
        if (reqSeq !== null && openRequestSeqRef.current !== reqSeq) return;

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

        if (options?.silent) {
          editorSessions.applyLoadedTab(effectiveCwd, nextTab, { silent: true });
          if (kind === "directory" && res.entries) {
            setTreeEntriesByDir((prev) => ({ ...prev, [res.resolvedPath]: res.entries! }));
          }
          return;
        }

        editorSessions.applyLoadedTab(effectiveCwd, nextTab, {
          forceReplaceContent: options?.forceReplaceContent,
          maxOpenTabs: MAX_OPEN_TABS,
        });
        setErrorBanner(null);

        if (!options?.keepViewMode) {
          const defaultMode: "preview" | "source" =
            kind === "file" &&
            !payload.line &&
            (isMarkdownFile(res.resolvedPath, res.language) ||
              isSvgFile(res.resolvedPath, res.mimeType))
              ? "preview"
              : "source";
          setViewModesByTabId((prev) => ({ ...prev, [tabId]: defaultMode }));
          setPrettyJson(false);
          setImageZoom("fit");
        } else if (payload.line) {
          setViewModesByTabId((prev) => ({ ...prev, [tabId]: "source" }));
        }

        if (payload.line) {
          setSelectedRange({
            start: payload.line,
            end: payload.endLine ?? payload.line,
          });
          pendingScrollLineRef.current = payload.line;
          setScrollRequestTick((t) => t + 1);
        } else {
          pendingScrollLineRef.current = null;
          setSelectedRange(null);
        }

        revealPathInTree(res.resolvedPath);
        if (kind === "directory" && res.entries) {
          setTreeEntriesByDir((prev) => ({ ...prev, [res.resolvedPath]: res.entries! }));
          setExpandedDirs((prev) => ({ ...prev, [res.resolvedPath]: true }));
        }
      } catch (error) {
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
        if (reqSeq !== null && openRequestSeqRef.current !== reqSeq) return;
        if (!options?.silent) {
          setErrorBanner(formatFileError(error, `读取路径失败：${payload.path}`));
        }
      } finally {
        if (
          !options?.silent &&
          mountedRef.current &&
          workspaceEpochRef.current === epoch &&
          openRequestSeqRef.current === reqSeq
        ) {
          setLoadingTarget(null);
        }
      }
    },
    [api, editorSessions, effectiveCwd, revealPathInTree, setViewModesByTabId],
  );

  // React to incoming openCommand from Chat links / App
  useEffect(() => {
    if (!openCommand || openCommand.cwd !== effectiveCwd ||
        openCommand.id === lastCommandIdRef.current) return;
    lastCommandIdRef.current = openCommand.id;
    void openTarget(openCommand.payload);
    onOpenCommandConsumed(openCommand.id);
  }, [effectiveCwd, onOpenCommandConsumed, openCommand, openTarget]);

  // Focus full-repo search input when triggered via Cmd+Shift+F
  useEffect(() => {
    if (searchFocusSignal === 0) return;
    setTreeOpen(true);
    setLeftMode("search");
    const raf = requestAnimationFrame(() => {
      repoSearchInputRef.current?.focus();
      repoSearchInputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [searchFocusSignal]);

  // Debounced full-repo content search with strict stale-response cancellation
  useEffect(() => {
    if (leftMode !== "search" || !api || !effectiveCwd) {
      repoSearchSeqRef.current += 1;
      setRepoSearching(false);
      return;
    }

    const trimmed = repoQuery.trim();
    if (!trimmed) {
      repoSearchSeqRef.current += 1;
      setRepoMatches([]);
      setRepoTruncated(false);
      setRepoSearchError(null);
      setRepoSearching(false);
      return;
    }

    const seq = ++repoSearchSeqRef.current;
    const epoch = workspaceEpochRef.current;
    setRepoSearching(true);
    setRepoSearchError(null);

    const timer = window.setTimeout(() => {
      void api
        .searchWorkspaceContent({
          cwd: effectiveCwd,
          query: trimmed,
          caseSensitive: repoCaseSensitive,
          maxResults: 160,
        })
        .then((res) => {
          if (
            !mountedRef.current ||
            repoSearchSeqRef.current !== seq ||
            workspaceEpochRef.current !== epoch
          ) {
            return;
          }
          if (!res.ok) {
            setRepoMatches([]);
            setRepoSearchError(res.error ?? "搜索失败");
            setRepoTruncated(false);
          } else {
            setRepoMatches(res.matches);
            setRepoTruncated(Boolean(res.truncated));
            setRepoSearchError(null);
          }
        })
        .catch((error) => {
          if (
            !mountedRef.current ||
            repoSearchSeqRef.current !== seq ||
            workspaceEpochRef.current !== epoch
          ) {
            return;
          }
          setRepoMatches([]);
          setRepoTruncated(false);
          setRepoSearchError(formatFileError(error, "搜索失败"));
        })
        .finally(() => {
          if (
            mountedRef.current &&
            repoSearchSeqRef.current === seq &&
            workspaceEpochRef.current === epoch
          ) {
            setRepoSearching(false);
          }
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      repoSearchSeqRef.current += 1;
    };
  }, [api, effectiveCwd, leftMode, repoQuery, repoCaseSensitive]);

  const runSilentRefresh = useCallback(() => {
    if (!api || !effectiveCwd) return;
    const epoch = workspaceEpochRef.current;
    void api
      .listWorkspaceFiles(effectiveCwd)
      .then((files) => {
        if (mountedRef.current && workspaceEpochRef.current === epoch) {
          setWorkspaceFiles(files);
        }
      })
      .catch(() => {
        // ignore
      });

    const editorState = getEditorState();
    const currentActiveId = editorState.activeTabId;
    const currentTab = currentActiveId
      ? editorState.tabs.find((t) => t.id === currentActiveId) ?? null
      : null;
    if (currentTab && shouldSilentRefreshTab(editorState, currentTab)) {
      void openTarget(
        {
          path: currentTab.resolvedPath,
          line: currentTab.line,
          endLine: currentTab.endLine,
        },
        { silent: true, keepViewMode: true },
      );
    }
    const dirsToRefresh = collectDirectoriesToRefresh(
      effectiveCwd,
      expandedDirsRef.current,
      MAX_AUTO_REFRESH_EXPANDED_DIRS,
    );
    for (const dir of dirsToRefresh) {
      void loadDirectoryEntries(dir);
    }
  }, [api, effectiveCwd, getEditorState, openTarget, loadDirectoryEntries]);

  // Silently refresh active clean file + workspace files when an agent completes edits
  // (deferred while hidden to avoid background IPC and syntax-tokenization storms)
  useEffect(() => {
    if (refreshSignal === 0 || !api || !effectiveCwd) return;
    const { next, action } = resolveFileViewerRefreshEvent(
      deferredRefreshRef.current,
      "refresh-signal",
      activeRef.current,
    );
    deferredRefreshRef.current = next;
    if (action === "silent-refresh") {
      runSilentRefresh();
    }
  }, [refreshSignal, api, effectiveCwd, runSilentRefresh]);

  // Flush any deferred workspace load or silent refresh once the Files tab becomes visible
  useEffect(() => {
    if (!active || !api || !effectiveCwd) return;
    const { next, action } = resolveFileViewerRefreshEvent(
      deferredRefreshRef.current,
      "activate",
      active,
    );
    deferredRefreshRef.current = next;
    if (action === "silent-refresh") {
      runSilentRefresh();
    } else if (action === "load-workspace") {
      loadWorkspaceInitialData();
    }
  }, [active, api, effectiveCwd, runSilentRefresh, loadWorkspaceInitialData]);

  const isEditingActive = Boolean(activeTab && editingTabIds[activeTab.id]);
  const activeDraft = activeTab
    ? Object.prototype.hasOwnProperty.call(draftsByTabId, activeTab.id)
      ? draftsByTabId[activeTab.id]
      : (activeTab.data.content ?? "")
    : "";
  const isEditDirty = Boolean(activeTab && isTabDirty(activeTab));
  const savingActiveFile = Boolean(activeTab && savingTabIds[activeTab.id]);
  const activeSaveError = activeTab ? saveErrorsByTabId[activeTab.id] ?? null : null;

  const canEditActiveFile = Boolean(activeTab && isViewerTabEditable(activeTab));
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

  const activeViewMode: "preview" | "source" = activeTab
    ? viewModesByTabId[activeTab.id] ?? "source"
    : "source";

  const isSourceView = Boolean(
    activeTab &&
      activeTab.kind === "file" &&
      !activeTab.data.binary &&
      !isEditingActive &&
      !((canToggleMarkdownPreview || canToggleSvgPreview) && activeViewMode === "preview"),
  );

  const setActiveViewMode = useCallback(
    (mode: "preview" | "source") => {
      if (!activeTabIdRef.current) return;
      const tabId = activeTabIdRef.current;
      setViewModesByTabId((prev) => ({ ...prev, [tabId]: mode }));
    },
    [setViewModesByTabId],
  );

  // A pending save is scoped to the file's workspace, even if the panel is hidden mid-save.
  const handleSaveFile = useCallback(
    async (explicitTabId?: string): Promise<boolean> => {
      const current = getEditorState();
      const tabId = explicitTabId ?? current.activeTabId;
      if (!api || !tabId || current.savingTabIds[tabId]) return false;
      const target = current.tabs.find((tab) => tab.id === tabId);
      const expectedRevision = target?.data.revision;
      if (!target || target.kind !== "file" || !expectedRevision) return false;
      const content = current.draftsByTabId[tabId] ?? target.data.content ?? "";
      if (content === (target.data.content ?? "")) return true;

      setSavingTabIds((prev) => ({ ...prev, [tabId]: true }));
      setSaveErrorsByTabId((prev) => {
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      try {
        const res = await api.writeLocalFile({
          targetPath: target.resolvedPath,
          cwd: effectiveCwd,
          content,
          expectedRevision,
        });
        if (!res.ok || !res.revision) {
          const disk = res.conflict
            ? await api.readLocalPath({ targetPath: target.resolvedPath, cwd: effectiveCwd })
                .catch(() => undefined)
            : undefined;
          if (getEditorState().tabs.some((tab) => tab.id === tabId)) {
            setSaveErrorsByTabId((prev) => ({
              ...prev,
              [tabId]: {
                message: res.error ?? "保存文件失败",
                conflict: res.conflict,
                disk: disk?.ok ? disk : undefined,
              },
            }));
          }
          return false;
        }

        editorSessions.update(effectiveCwd, (state) => {
          if (!state.tabs.some((tab) => tab.id === tabId && tab.data.revision === expectedRevision)) {
            return state;
          }
          const drafts = { ...state.draftsByTabId };
          // New text typed while the save was in flight remains a draft over the new base.
          if (drafts[tabId] === content) delete drafts[tabId];
          return {
            ...state,
            draftsByTabId: drafts,
            tabs: state.tabs.map((tab) => tab.id !== tabId ? tab : {
              ...tab,
              data: {
                ...tab.data,
                content,
                revision: res.revision,
                sizeBytes: res.sizeBytes ?? tab.data.sizeBytes,
                lineCount: res.lineCount ?? tab.data.lineCount,
              },
            }),
          };
        });
        if (mountedRef.current) showTimedFeedback("已保存", 1800);
        onFileSaved?.();
        return true;
      } catch (error) {
        if (getEditorState().tabs.some((tab) => tab.id === tabId)) {
          setSaveErrorsByTabId((prev) => ({
            ...prev,
            [tabId]: { message: formatFileError(error, "保存文件失败") },
          }));
        }
        return false;
      } finally {
        setSavingTabIds((prev) => {
          const next = { ...prev };
          delete next[tabId];
          return next;
        });
        editorSessions.pruneIfUnused(effectiveCwd);
      }
    },
    [api, editorSessions, effectiveCwd, getEditorState, onFileSaved, setSaveErrorsByTabId,
      setSavingTabIds, showTimedFeedback],
  );

  // Panel keyboard shortcuts (Cmd+F for in-file search, Cmd+S for save anywhere in panel, Escape)
  useEffect(() => {
    if (!active) return;
    const el = panelRef.current;
    if (!el) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!el.contains(document.activeElement)) return;
      const action = resolveFileViewerPanelKeyAction(event, {
        isEditingActive,
        isSourceView,
        findOpen,
      });
      if (action === "save" && activeTabIdRef.current) {
        event.preventDefault();
        void handleSaveFile(activeTabIdRef.current);
      } else if (action === "open-find") {
        event.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => findInputRef.current?.focus());
      } else if (action === "close-find") {
        event.preventDefault();
        setFindOpen(false);
        setFindQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, findOpen, isEditingActive, isSourceView, handleSaveFile]);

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

  const activeLanguage = activeTab?.data.language;

  // Memoize syntax tokenization independently of selection & in-file search query,
  // skipping work when not in source view and enforcing safety caps for huge / minified lines.
  const tokenizedLines = useMemo(() => {
    if (!isSourceView) return [];
    return codeLines.map((lineText, idx) => {
      if (idx >= MAX_HIGHLIGHT_LINES || lineText.length > MAX_HIGHLIGHT_LINE_LENGTH) {
        return null;
      }
      return tokenizeCodeLine(lineText, activeLanguage);
    });
  }, [codeLines, activeLanguage, isSourceView]);

  const lineChunks = useMemo(() => {
    const chunks: Array<{ startIdx: number; endIdx: number }> = [];
    for (let i = 0; i < codeLines.length; i += LINE_CHUNK_SIZE) {
      chunks.push({ startIdx: i, endIdx: Math.min(i + LINE_CHUNK_SIZE, codeLines.length) });
    }
    return chunks;
  }, [codeLines.length]);

  const deferredFindQuery = useDeferredValue(findQuery);
  const effectiveFindNeedle = findOpen ? deferredFindQuery.trim().toLowerCase() : "";

  // In-file search matches (line numbers, 1-based)
  const findMatchedLines = useMemo(() => {
    if (!effectiveFindNeedle || codeLines.length === 0) return [];
    const hits: number[] = [];
    for (let i = 0; i < codeLines.length; i += 1) {
      if (codeLines[i].toLowerCase().includes(effectiveFindNeedle)) {
        hits.push(i + 1);
      }
    }
    return hits;
  }, [codeLines, effectiveFindNeedle]);

  useEffect(() => {
    setFindMatchIdx(0);
    if (!effectiveFindNeedle || findMatchedLines.length === 0 || !isSourceView) return;
    const firstLine = findMatchedLines[0];
    const raf = requestAnimationFrame(() => {
      const row = lineRefs.current.get(firstLine);
      row?.scrollIntoView({ block: "center", behavior: "auto" });
    });
    return () => cancelAnimationFrame(raf);
  }, [effectiveFindNeedle, activeTabId, findMatchedLines, isSourceView]);

  // Scroll to target line only on explicit line-jump requests (not normal line-click selection)
  useEffect(() => {
    const targetLine = pendingScrollLineRef.current;
    if (scrollRequestTick === 0 || !targetLine || !isSourceView) return;
    const raf = requestAnimationFrame(() => {
      if (pendingScrollLineRef.current === targetLine) {
        pendingScrollLineRef.current = null;
      }
      const row = lineRefs.current.get(targetLine);
      row?.scrollIntoView({ block: "center", behavior: "auto" });
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollRequestTick, activeTabId, isSourceView]);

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

  // Group full-repo search matches by relative file path
  const groupedRepoMatches = useMemo(() => {
    const map = new Map<string, WorkspaceSearchMatch[]>();
    for (const m of repoMatches) {
      const list = map.get(m.relativePath);
      if (list) list.push(m);
      else map.set(m.relativePath, [m]);
    }
    return Array.from(map.entries());
  }, [repoMatches]);

  const handleEnterEditMode = () => {
    if (!activeTab || !canEditActiveFile) return;
    const tabId = activeTab.id;
    setEditingTabIds((prev) => ({ ...prev, [tabId]: true }));
    setDraftsByTabId((prev) =>
      Object.prototype.hasOwnProperty.call(prev, tabId)
        ? prev
        : { ...prev, [tabId]: activeTab.data.content ?? "" },
    );
    setViewModesByTabId((prev) => ({ ...prev, [tabId]: "source" }));
    setPrettyJson(false);
    setFindOpen(false);
    setPendingUnsavedAction(null);
    setSaveErrorsByTabId((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, tabId)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    requestAnimationFrame(() => editorTextareaRef.current?.focus());
  };

  const forceExitEditMode = useCallback((tabId: string) => {
    if (!canMutateViewerTab(getEditorState().savingTabIds, tabId)) return;
    setEditingTabIds((prev) => {
      if (!prev[tabId]) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setDraftsByTabId((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, tabId)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setSaveErrorsByTabId((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, tabId)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setPendingUnsavedAction((prev) => (prev?.tabId === tabId ? null : prev));
  }, [getEditorState, setDraftsByTabId, setEditingTabIds, setSaveErrorsByTabId]);

  const handleRequestExitEditMode = () => {
    if (!activeTab || !canMutateViewerTab(getEditorState().savingTabIds, activeTab.id)) return;
    if (isTabDirty(activeTab)) {
      setPendingUnsavedAction({ kind: "discard", tabId: activeTab.id });
      return;
    }
    forceExitEditMode(activeTab.id);
  };

  const forceCloseTab = useCallback((tabId: string) => {
    if (!canMutateViewerTab(getEditorState().savingTabIds, tabId)) return;
    setEditingTabIds((prev) => {
      if (!prev[tabId]) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setDraftsByTabId((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, tabId)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setSaveErrorsByTabId((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, tabId)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setViewModesByTabId((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, tabId)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setPendingUnsavedAction((prev) => (prev?.tabId === tabId ? null : prev));

    editorSessions.update(effectiveCwd, (state) => {
      const idx = state.tabs.findIndex((tab) => tab.id === tabId);
      if (idx < 0) return state;
      const tabs = state.tabs.filter((tab) => tab.id !== tabId);
      return {
        ...state,
        tabs,
        activeTabId: state.activeTabId === tabId
          ? tabs[Math.min(idx, tabs.length - 1)]?.id ?? null
          : state.activeTabId,
      };
    });
  }, [editorSessions, effectiveCwd, getEditorState, setDraftsByTabId, setEditingTabIds,
    setSaveErrorsByTabId, setViewModesByTabId]);

  const handleRequestCloseTab = (tabId: string) => {
    if (!canMutateViewerTab(getEditorState().savingTabIds, tabId)) return;
    const target = tabs.find((t) => t.id === tabId);
    if (target && isTabDirty(target)) {
      setActiveTabId(tabId);
      setPendingUnsavedAction({ kind: "close", tabId });
      return;
    }
    forceCloseTab(tabId);
  };

  const handleRequestReloadActive = () => {
    if (!activeTab || !canMutateViewerTab(getEditorState().savingTabIds, activeTab.id)) return;
    if (isTabDirty(activeTab)) {
      setPendingUnsavedAction({ kind: "reload", tabId: activeTab.id });
      return;
    }
    void openTarget(
      {
        path: activeTab.resolvedPath,
        line: selectedRange?.start ?? activeTab.line,
        endLine: selectedRange?.end ?? activeTab.endLine,
      },
      { keepViewMode: true, forceReplaceContent: true },
    );
  };

  const handleConfirmPendingAction = async (saveFirst: boolean) => {
    if (!pendingUnsavedAction) return;
    const { kind, tabId } = pendingUnsavedAction;
    if (!canMutateViewerTab(getEditorState().savingTabIds, tabId)) return;
    if (!tryBeginSingleFlight(confirmingPendingRef)) return;
    const epoch = workspaceEpochRef.current;

    try {
      if (saveFirst) {
        const saved = await handleSaveFile(tabId);
        if (!mountedRef.current || workspaceEpochRef.current !== epoch) return;
        if (!saved) return; // keep banner & edit state open so user sees saveError
        const state = getEditorState();
        if (!canMutateViewerTab(state.savingTabIds, tabId)) return;
        const tab = state.tabs.find((item) => item.id === tabId);
        if (
          tab &&
          state.draftsByTabId[tabId] !== undefined &&
          state.draftsByTabId[tabId] !== (tab.data.content ?? "")
        ) {
          return;
        }
      }

      if (
        !mountedRef.current ||
        workspaceEpochRef.current !== epoch ||
        !canMutateViewerTab(getEditorState().savingTabIds, tabId)
      ) {
        return;
      }
      setPendingUnsavedAction(null);

      if (kind === "close") {
        forceCloseTab(tabId);
      } else if (kind === "discard") {
        forceExitEditMode(tabId);
      } else if (kind === "reload") {
        const target = tabsRef.current.find((t) => t.id === tabId);
        forceExitEditMode(tabId);
        if (target) {
          void openTarget(
            {
              path: target.resolvedPath,
              line: selectedRange?.start ?? target.line,
              endLine: selectedRange?.end ?? target.endLine,
            },
            { keepViewMode: true, forceReplaceContent: true },
          );
        }
      }
    } finally {
      confirmingPendingRef.current = false;
    }
  };

  const handleToggleDir = (dirPath: string) => {
    const nextExpanded = !expandedDirs[dirPath];
    setExpandedDirs((prev) => ({ ...prev, [dirPath]: nextExpanded }));
    if (nextExpanded && !treeEntriesByDir[dirPath]) {
      void loadDirectoryEntries(dirPath);
    }
  };

  const handleRefreshTree = () => {
    if (!api || !effectiveCwd) return;
    const epoch = workspaceEpochRef.current;
    const dirsToRefresh = collectDirectoriesToRefresh(
      effectiveCwd,
      expandedDirsRef.current,
      64,
    );
    for (const dir of dirsToRefresh) {
      void loadDirectoryEntries(dir);
    }
    void api
      .listWorkspaceFiles(effectiveCwd)
      .then((files) => {
        if (mountedRef.current && workspaceEpochRef.current === epoch) {
          setWorkspaceFiles(files);
        }
      })
      .catch(() => {
        // ignore
      });
  };

  const handleLineClick = useCallback((lineNo: number, shiftKey: boolean) => {
    setSelectedRange((prev) => {
      if (shiftKey && prev) {
        return {
          start: Math.min(prev.start, lineNo),
          end: Math.max(prev.start, lineNo),
        };
      }
      if (prev && prev.start === lineNo && prev.end === lineNo) {
        return null;
      }
      return { start: lineNo, end: lineNo };
    });
  }, []);

  const registerLineRef = useCallback((lineNo: number, node: HTMLDivElement | null) => {
    if (node) lineRefs.current.set(lineNo, node);
    else lineRefs.current.delete(lineNo);
  }, []);

  const handleCopyPath = async () => {
    if (!activeTab) return;
    const ok = await copyToClipboard(activeTab.resolvedPath);
    if (ok && mountedRef.current) {
      setCopiedPath(true);
      if (copiedPathTimerRef.current !== null) window.clearTimeout(copiedPathTimerRef.current);
      copiedPathTimerRef.current = window.setTimeout(() => {
        copiedPathTimerRef.current = null;
        if (mountedRef.current) setCopiedPath(false);
      }, 1500);
    }
  };

  const handleCopyCode = async () => {
    if (!displayCodeText) return;
    const ok = await copyToClipboard(displayCodeText);
    if (ok && mountedRef.current) {
      setCopiedCode(true);
      if (copiedCodeTimerRef.current !== null) window.clearTimeout(copiedCodeTimerRef.current);
      copiedCodeTimerRef.current = window.setTimeout(() => {
        copiedCodeTimerRef.current = null;
        if (mountedRef.current) setCopiedCode(false);
      }, 1500);
    }
  };

  const handleOpenExternal = async (revealInFinder = false) => {
    if (!api || !activeTab) return;
    try {
      const res = await api.openLocalPath({
        targetPath: activeTab.resolvedPath,
        cwd: effectiveCwd,
        line: selectedRange?.start ?? activeTab.line,
        endLine: selectedRange?.end ?? activeTab.endLine,
        revealInFinder,
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        showTimedFeedback(res.openedWith ? `已在 ${res.openedWith} 打开` : "已打开", 2000);
      } else {
        setErrorBanner(res.error ?? "打开文件失败");
      }
    } catch (error) {
      if (mountedRef.current) {
        setErrorBanner(formatFileError(error, "打开文件失败"));
      }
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
    if (!effectiveCwd || !isPathWithinRoot(activeTab.resolvedPath, effectiveCwd)) {
      return [{ label: activeTab.displayPath, path: activeTab.resolvedPath, isLast: true }];
    }
    const normRoot = effectiveCwd.replace(/\/+$/, "");
    const parts = rel.split("/").filter(Boolean);
    return parts.map((part, idx) => ({
      label: part,
      path: `${normRoot}/${parts.slice(0, idx + 1).join("/")}`,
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

  const pendingActionTab = pendingUnsavedAction
    ? tabs.find((t) => t.id === pendingUnsavedAction.tabId) ?? null
    : null;
  const currentFindLineNo =
    findMatchedLines.length > 0 ? findMatchedLines[findMatchIdx] ?? null : null;

  return (
    <div ref={panelRef} tabIndex={-1} className="flex min-h-0 flex-1 overflow-hidden bg-white outline-none">
      {/* Left Collapsible Workspace File Explorer / Full-Repo Content Search */}
      {treeOpen && (
        <div className="animate-panel-left-in flex w-[224px] shrink-0 flex-col border-r border-zinc-200/70 bg-zinc-50/55">
          <div className="flex items-center justify-between gap-1.5 border-b border-zinc-200/60 px-2 py-1.5">
            <div className="inline-flex items-center rounded-lg bg-zinc-200/55 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setLeftMode("tree")}
                className={cn(
                  "rounded-md px-2 py-0.5 font-medium transition",
                  leftMode === "tree"
                    ? "bg-white text-zinc-900 shadow-card"
                    : "text-zinc-500 hover:text-zinc-900",
                )}
              >
                文件
              </button>
              <button
                type="button"
                onClick={() => {
                  setLeftMode("search");
                  requestAnimationFrame(() => repoSearchInputRef.current?.focus());
                }}
                title="全仓库文本内容检索 (⌘⇧F)"
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition",
                  leftMode === "search"
                    ? "bg-white text-zinc-900 shadow-card"
                    : "text-zinc-500 hover:text-zinc-900",
                )}
              >
                <Search className="h-2.5 w-2.5" />
                <span>全文搜索</span>
              </button>
            </div>

            {leftMode === "tree" && (
              <button
                type="button"
                onClick={handleRefreshTree}
                title={`刷新 ${workspaceName} 文件树`}
                className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-200/60 hover:text-zinc-900"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            )}
          </div>

          {leftMode === "tree" ? (
            <>
              <div className="border-b border-zinc-200/50 px-2 py-1.5">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-400" />
                  <input
                    type="text"
                    value={treeSearch}
                    onChange={(event) => setTreeSearch(event.target.value)}
                    placeholder="快速检索文件名…"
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
                        const normRoot = effectiveCwd.replace(/\/+$/, "");
                        const full = normRoot ? `${normRoot}/${relPath}` : relPath;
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
            </>
          ) : (
            <>
              <div className="space-y-1.5 border-b border-zinc-200/50 px-2 py-1.5">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-400" />
                  <input
                    ref={repoSearchInputRef}
                    type="text"
                    value={repoQuery}
                    onChange={(event) => setRepoQuery(event.target.value)}
                    placeholder="搜索仓库代码内容… (⌘⇧F)"
                    className="h-7 w-full rounded-lg bg-white pr-12 pl-6 text-[11.5px] text-zinc-800 ring-1 ring-zinc-200/80 transition ring-inset placeholder:text-zinc-400 focus:ring-brand-400 focus:outline-none"
                  />
                  <div className="absolute right-1 flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => setRepoCaseSensitive((prev) => !prev)}
                      title="区分大小写"
                      className={cn(
                        "rounded px-1 py-0.5 font-mono text-[10px] font-semibold transition",
                        repoCaseSensitive
                          ? "bg-brand-100 text-brand-700"
                          : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700",
                      )}
                    >
                      Aa
                    </button>
                    {repoQuery && (
                      <button
                        type="button"
                        onClick={() => setRepoQuery("")}
                        className="rounded p-0.5 text-zinc-400 hover:text-zinc-700"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                {repoQuery.trim() && (
                  <div className="flex items-center justify-between px-0.5 text-[10.5px] text-zinc-400">
                    <span>
                      {repoSearching
                        ? "搜索中…"
                        : `${repoMatches.length} 处匹配 · ${groupedRepoMatches.length} 个文件${repoTruncated ? "（已截断）" : ""}`}
                    </span>
                  </div>
                )}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
                {repoSearchError ? (
                  <div className="px-2 py-4 text-center text-[11.5px] text-rose-500">
                    {repoSearchError}
                  </div>
                ) : !repoQuery.trim() ? (
                  <div className="px-2 py-8 text-center text-[11.5px] leading-relaxed text-zinc-400">
                    输入关键词搜索整个 <span className="font-medium text-zinc-600">{workspaceName}</span> 仓库内容，点击结果直接跳转定位到行号。
                  </div>
                ) : repoSearching && repoMatches.length === 0 ? (
                  <div className="flex items-center justify-center gap-1.5 py-8 text-[11.5px] text-zinc-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-500" />
                    <span>正在检索…</span>
                  </div>
                ) : groupedRepoMatches.length === 0 ? (
                  <div className="px-2 py-8 text-center text-[11.5px] text-zinc-400">
                    未找到包含「{repoQuery.trim()}」的代码
                  </div>
                ) : (
                  <div className="space-y-2">
                    {groupedRepoMatches.map(([relPath, fileMatches]) => {
                      const base = relPath.split("/").pop() ?? relPath;
                      const dir = relPath.includes("/")
                        ? relPath.slice(0, relPath.lastIndexOf("/"))
                        : "";
                      return (
                        <div key={relPath} className="space-y-0.5">
                          <div
                            title={relPath}
                            className="flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] font-semibold text-zinc-700"
                          >
                            {getFileIcon(base, false)}
                            <span className="truncate">{base}</span>
                            {dir && (
                              <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] font-normal text-zinc-400">
                                {dir}
                              </span>
                            )}
                            <span className="shrink-0 rounded-full bg-zinc-200/70 px-1.5 font-mono text-[9.5px] text-zinc-500 tabular-nums">
                              {fileMatches.length}
                            </span>
                          </div>
                          {fileMatches.map((m, idx) => (
                            <button
                              key={`${m.line}-${m.column}-${idx}`}
                              type="button"
                              onClick={() =>
                                void openTarget({
                                  path: m.filePath,
                                  label: m.relativePath,
                                  line: m.line,
                                })
                              }
                              className="flex w-full items-start gap-1.5 rounded-lg px-2 py-1 text-left transition hover:bg-zinc-200/50"
                            >
                              <span className="w-7 shrink-0 pt-0.5 text-right font-mono text-[10px] text-brand-600 tabular-nums">
                                L{m.line}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-600">
                                {m.preview.trim()}
                              </span>
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Right Main Preview Canvas */}
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-white">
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
                const dirty = isTabDirty(tab);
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
                        setPendingUnsavedAction(null);
                        setSelectedRange(
                          tab.line ? { start: tab.line, end: tab.endLine ?? tab.line } : null,
                        );
                      }}
                      title={dirty ? `${tab.displayPath}（有未保存改动）` : tab.displayPath}
                      className="flex min-w-0 items-center gap-1.5"
                    >
                      {getFileIcon(tab.name, tab.kind === "directory")}
                      <span className="truncate">{tab.name}</span>
                      {dirty && (
                        <span
                          title="有未保存改动"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(savingTabIds[tab.id])}
                      onClick={() => handleRequestCloseTab(tab.id)}
                      title={
                        savingTabIds[tab.id]
                          ? "正在保存文件，暂时无法关闭"
                          : dirty
                            ? "关闭标签（含未保存改动）"
                            : "关闭标签"
                      }
                      className="rounded p-0.5 text-zinc-400 opacity-60 transition hover:bg-zinc-100 hover:text-zinc-900 group-hover:opacity-100 disabled:pointer-events-none disabled:opacity-30"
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

              {canEditActiveFile && (
                isEditingActive ? (
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={savingActiveFile || !isEditDirty}
                      onClick={() => void handleSaveFile(activeTab.id)}
                      title="保存文件 (⌘S)"
                      className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white shadow-card transition hover:bg-zinc-800 disabled:opacity-45"
                    >
                      {savingActiveFile ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="h-3 w-3" />
                      )}
                      <span>{savingActiveFile ? "保存中" : "保存"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={savingActiveFile}
                      onClick={handleRequestExitEditMode}
                      className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-45"
                    >
                      {isEditDirty ? "放弃" : "完成"}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleEnterEditMode}
                    title="直接在工作台内编辑此文件 (支持 ⌘S 保存)"
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>编辑</span>
                  </button>
                )
              )}

              {(canToggleMarkdownPreview || canToggleSvgPreview) && !isEditingActive && (
                <div className="inline-flex items-center rounded-lg bg-zinc-100 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setActiveViewMode("preview")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition",
                      activeViewMode === "preview"
                        ? "bg-white text-zinc-900 shadow-card"
                        : "text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    <Eye className="h-3 w-3" />
                    <span>预览</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveViewMode("source")}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium transition",
                      activeViewMode === "source"
                        ? "bg-white text-zinc-900 shadow-card"
                        : "text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    <Code2 className="h-3 w-3" />
                    <span>源码</span>
                  </button>
                </div>
              )}

              {canToggleJsonPretty && !isEditingActive && (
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

              {isSourceView && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setFindOpen((prev) => {
                        const next = !prev;
                        if (next) requestAnimationFrame(() => findInputRef.current?.focus());
                        return next;
                      });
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
                disabled={savingActiveFile}
                onClick={handleRequestReloadActive}
                title="重新读取文件内容"
                className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-45"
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

        {/* Inline Non-Blocking Unsaved Changes Confirmation Banner */}
        {pendingUnsavedAction && pendingActionTab && (
          <div className="animate-fade-in flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-50/85 px-3 py-2 text-[11.5px] text-amber-900">
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span className="truncate">
                「{pendingActionTab.name}」有未保存的改动，
                {pendingUnsavedAction.kind === "close"
                  ? "关闭标签将丢失这些改动。"
                  : pendingUnsavedAction.kind === "reload"
                    ? "重新读取将覆盖当前编辑内容。"
                    : "确定要放弃未保存的改动吗？"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {pendingUnsavedAction.kind !== "reload" && (
                <button
                  type="button"
                  disabled={Boolean(savingTabIds[pendingUnsavedAction.tabId])}
                  onClick={() => void handleConfirmPendingAction(true)}
                  className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-white shadow-card transition hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Save className="h-3 w-3" />
                  <span>
                    {pendingUnsavedAction.kind === "close" ? "保存并关闭" : "保存并退出"}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={Boolean(savingTabIds[pendingUnsavedAction.tabId])}
                onClick={() => void handleConfirmPendingAction(false)}
                className="rounded-md border border-amber-300/80 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
              >
                {pendingUnsavedAction.kind === "close"
                  ? "放弃并关闭"
                  : pendingUnsavedAction.kind === "reload"
                    ? "放弃并重载"
                    : "放弃改动"}
              </button>
              <button
                type="button"
                onClick={() => setPendingUnsavedAction(null)}
                className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-amber-800 transition hover:bg-amber-100"
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* In-File Search Bar */}
        {findOpen && isSourceView && (
          <div className="animate-fade-in flex shrink-0 items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/70 px-3 py-1.5 text-xs">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              <input
                ref={findInputRef}
                type="text"
                value={findQuery}
                onChange={(event) => setFindQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) {
                    if (event.key === "Escape") event.stopPropagation();
                    return;
                  }
                  if (event.key === "Enter") {
                    event.preventDefault();
                    jumpToFindMatch(event.shiftKey ? findMatchIdx - 1 : findMatchIdx + 1);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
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
        <div className="contain-pane min-h-0 flex-1 overflow-auto bg-white">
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
              <div className="flex items-center gap-2">
                {activeTab && (
                  <button
                    type="button"
                    onClick={() => setErrorBanner(null)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-card transition hover:bg-zinc-50 hover:text-zinc-950"
                  >
                    返回当前文件
                  </button>
                )}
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
          ) : isRasterImage || (canToggleSvgPreview && activeViewMode === "preview") ? (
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
          ) : isEditingActive ? (
            <div className="flex h-full flex-col">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-100 bg-brand-50/40 px-3.5 py-1 text-[11px] text-zinc-600">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-brand-700">
                    编辑模式{isEditDirty ? " · 有未保存改动" : " · 已同步"}
                  </span>
                  <span className="text-zinc-400">⌘S 保存 · Tab 缩进 2 空格</span>
                </div>
              </div>
              {activeSaveError && (
                <div role="alert" className="shrink-0 border-b border-rose-100 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
                  <p>{activeSaveError.message}</p>
                  {activeSaveError.conflict && (
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      <button type="button" className="underline" onClick={() => {
                        void copyToClipboard(activeDraft).then((copied) => {
                          if (copied && mountedRef.current) showTimedFeedback("已复制草稿");
                        });
                      }}>复制草稿</button>
                      {activeSaveError.disk?.content !== undefined && (
                        <details className="w-full">
                          <summary className="cursor-pointer">查看当前磁盘版本</summary>
                          <pre className="my-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-white p-2">
                            {activeSaveError.disk.content}
                          </pre>
                          {activeSaveError.disk.truncated && <p>仅显示部分内容，请在外部编辑器中检查完整文件。</p>}
                          {activeSaveError.disk.revision && (
                            <button type="button" className="underline" title="不立即保存，保留草稿并改用上述版本检查下次保存"
                              onClick={() => {
                                const disk = activeSaveError.disk;
                                if (!disk?.revision) return;
                                editorSessions.update(effectiveCwd, (state) => {
                                  if (state.saveErrorsByTabId[activeTab.id]?.disk !== disk) return state;
                                  const errors = { ...state.saveErrorsByTabId };
                                  delete errors[activeTab.id];
                                  return {
                                    ...state,
                                    tabs: state.tabs.map((tab) => tab.id === activeTab.id ? { ...tab, data: disk } : tab),
                                    saveErrorsByTabId: errors,
                                  };
                                });
                              }}>
                              我已核对，用此磁盘版本作为保存基准（保留草稿）
                            </button>
                          )}
                        </details>
                      )}
                    </div>
                  )}
                </div>
              )}
              <textarea
                ref={editorTextareaRef}
                value={activeDraft}
                spellCheck={false}
                onChange={(event) => {
                  const val = event.target.value;
                  const tabId = activeTab.id;
                  setDraftsByTabId((prev) => ({ ...prev, [tabId]: val }));
                }}
                onKeyDown={(event) => {
                  const action = resolveFileEditorKeyAction(event, {
                    isDirty: isEditDirty,
                    isSaving: savingActiveFile,
                  });
                  if (action === "save") {
                    event.preventDefault();
                    event.stopPropagation();
                    void handleSaveFile(activeTab.id);
                  } else if (action === "indent") {
                    event.preventDefault();
                    const el = event.currentTarget;
                    const start = el.selectionStart;
                    const end = el.selectionEnd;
                    const nextVal = `${el.value.slice(0, start)}  ${el.value.slice(end)}`;
                    const tabId = activeTab.id;
                    setDraftsByTabId((prev) => ({ ...prev, [tabId]: nextVal }));
                    requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2;
                    });
                  } else if (action === "exit-edit") {
                    event.preventDefault();
                    forceExitEditMode(activeTab.id);
                  }
                }}
                className="min-h-0 flex-1 resize-none bg-white p-4 font-mono text-[12.5px] leading-[1.68] text-zinc-900 outline-none"
              />
            </div>
          ) : canToggleMarkdownPreview && activeViewMode === "preview" ? (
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
                {lineChunks.map((chunk) => (
                  <div
                    key={chunk.startIdx}
                    style={
                      lineChunks.length > 3
                        ? {
                            contentVisibility: "auto",
                            containIntrinsicSize: `auto ${(chunk.endIdx - chunk.startIdx) * 20}px`,
                          }
                        : undefined
                    }
                  >
                    {codeLines.slice(chunk.startIdx, chunk.endIdx).map((lineText, offset) => {
                      const idx = chunk.startIdx + offset;
                      const lineNo = idx + 1;
                      const isSelected = Boolean(
                        selectedRange &&
                          lineNo >= selectedRange.start &&
                          lineNo <= selectedRange.end,
                      );
                      const isCurrentFindLine = currentFindLineNo === lineNo;

                      return (
                        <CodeLineRow
                          key={lineNo}
                          lineNo={lineNo}
                          lineText={lineText}
                          tokens={tokenizedLines[idx] ?? null}
                          searchNeedle={effectiveFindNeedle}
                          isSelected={isSelected}
                          isCurrentFindLine={isCurrentFindLine}
                          wordWrap={wordWrap}
                          onLineClick={handleLineClick}
                          registerLineRef={registerLineRef}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
