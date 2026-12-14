export type VisualArtifactKind = "mindmap" | "flowchart" | "compare";

export type VisualNodeTone = "default" | "highlight" | "done" | "wip" | "warn" | "risk";

export interface MindMapNode {
  id: string;
  label: string;
  note?: string;
  tone?: VisualNodeTone;
  children: MindMapNode[];
}

export interface MindMapData {
  title: string;
  root: MindMapNode;
  nodeCount: number;
  maxDepth: number;
}

export interface FlowchartNode {
  id: string;
  label: string;
  shape: "rect" | "round" | "diamond" | "pill" | "db";
  tone?: VisualNodeTone;
  group?: string;
}

export interface FlowchartEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface FlowchartData {
  title: string;
  direction: "LR" | "TD";
  nodes: FlowchartNode[];
  edges: FlowchartEdge[];
}

export interface CompareOption {
  id: string;
  title: string;
  subtitle?: string;
  recommended?: boolean;
  badge?: string;
  metrics?: Array<{ label: string; value: string }>;
  pros: string[];
  cons: string[];
  summary?: string;
}

export interface CompareData {
  title: string;
  options: CompareOption[];
}

export type VisualArtifactData =
  | { kind: "mindmap"; data: MindMapData }
  | { kind: "flowchart"; data: FlowchartData }
  | { kind: "compare"; data: CompareData };

export interface VisualArtifact {
  id: string;
  kind: VisualArtifactKind;
  title: string;
  lang: string;
  raw: string;
  closed: boolean;
  autoOpen: boolean;
  turnId?: string;
  memberHandle?: string;
  data: VisualArtifactData["data"];
}

const MINDMAP_LANGS = new Set(["mindmap", "mind-map", "xmind"]);
const FLOWCHART_LANGS = new Set(["flowchart", "flow", "architecture", "arch", "diagram"]);
const COMPARE_LANGS = new Set(["compare", "options", "decision", "tradeoffs"]);

const TONE_MAP: Record<string, VisualNodeTone> = {
  done: "done",
  已完成: "done",
  完成: "done",
  wip: "wip",
  进行中: "wip",
  开发中: "wip",
  warn: "warn",
  注意: "warn",
  警告: "warn",
  risk: "risk",
  风险: "risk",
  阻塞: "risk",
  highlight: "highlight",
  重点: "highlight",
  推荐: "highlight",
  核心: "highlight",
  default: "default",
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeTone(raw?: unknown): VisualNodeTone | undefined {
  if (typeof raw !== "string") return undefined;
  const mapped = TONE_MAP[raw.trim().toLowerCase()];
  return mapped && mapped !== "default" ? mapped : undefined;
}

function cleanLabelEdges(raw: string): string {
  let text = raw.trim();
  // Unwrap outer markdown bold wrapper `**Label**` when whole label is wrapped
  if (/^\*\*[^*]+\*\*$/.test(text)) {
    text = text.slice(2, -2).trim();
  }
  return text;
}

function extractToneTag(raw: string): { text: string; tone?: VisualNodeTone; rawTag?: string } {
  let tone: VisualNodeTone | undefined;
  let rawTag: string | undefined;
  const text = raw
    .replace(
      /\s*[\[【](done|已完成|完成|wip|进行中|开发中|warn|注意|警告|risk|风险|阻塞|highlight|重点|推荐|核心)[\]】]\s*/gi,
      (_match, tag: string) => {
        const mapped = normalizeTone(tag);
        if (mapped && !tone) {
          tone = mapped;
          rawTag = tag.trim();
        }
        return " ";
      },
    )
    .replace(/\s{2,}/g, " ")
    .trim();

  return { text, tone, rawTag };
}

function splitLabelAndNote(raw: string): { label: string; note?: string; tone?: VisualNodeTone } {
  // Check tone tags across whole string first so tags at end of note or label both work
  const { text: withoutTone, tone } = extractToneTag(raw);
  const separators = [" — ", " -- ", " :: ", " | ", "｜"];
  for (const sep of separators) {
    const idx = withoutTone.indexOf(sep);
    if (idx > 0) {
      const left = cleanLabelEdges(withoutTone.slice(0, idx));
      const right = withoutTone.slice(idx + sep.length).trim();
      if (left) {
        return {
          label: left,
          ...(right ? { note: right } : {}),
          ...(tone ? { tone } : {}),
        };
      }
    }
  }
  return {
    label: cleanLabelEdges(withoutTone),
    ...(tone ? { tone } : {}),
  };
}

function extractLeadingCommentTitle(raw: string): string | undefined {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^%%\s*title\s*[:：]\s*(.+)$/i.exec(trimmed);
    if (match && match[1].trim()) {
      return match[1].trim();
    }
    if (!trimmed.startsWith("%%")) break;
  }
  return undefined;
}

function getFirstSignificantLine(content?: string): string {
  if (!content) return "";
  const lines = content.split(/\r?\n/);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith("%%")) continue;
    return trimmed;
  }
  return "";
}

export function isVisualFenceLanguage(lang?: string, content?: string): VisualArtifactKind | null {
  const token = (lang ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (!token) return null;
  if (MINDMAP_LANGS.has(token)) return "mindmap";
  if (FLOWCHART_LANGS.has(token)) return "flowchart";
  if (COMPARE_LANGS.has(token)) return "compare";
  if (token === "mermaid") {
    const first = getFirstSignificantLine(content);
    if (/^mindmap\b/i.test(first)) return "mindmap";
    if (/^(?:flowchart|graph)\b/i.test(first)) return "flowchart";
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Mind Map Parser (Markdown outline, Mermaid mindmap, JSON)
// ---------------------------------------------------------------------------

function unwrapMermaidMindMapLabel(raw: string): string {
  const trimmed = raw.trim();
  const patterns: RegExp[] = [
    /^[A-Za-z0-9_-]*\(\((.+)\)\)$/,
    /^[A-Za-z0-9_-]*\(\[(.+)\]\)$/,
    /^[A-Za-z0-9_-]*\{\{(.+)\}\}$/,
    /^[A-Za-z0-9_-]*\[\((.+)\)\]$/,
    /^[A-Za-z0-9_-]*\[(.+)\]$/,
    /^[A-Za-z0-9_-]*\((.+)\)$/,
    /^[A-Za-z0-9_-]*\)\)(.+)\(\($/,
    /^[A-Za-z0-9_-]*\)(.+)\($/,
  ];
  for (const re of patterns) {
    const m = re.exec(trimmed);
    if (m && m[1].trim()) {
      return m[1].trim().replace(/^"(.*)"$/, "$1");
    }
  }
  return trimmed.replace(/^"(.*)"$/, "$1");
}

const MAX_VISUAL_RAW_CHARS = 64_000;
const MAX_MINDMAP_DEPTH = 12;
const MAX_MINDMAP_NODES = 250;
const MAX_FLOWCHART_NODES = 160;
const MAX_FLOWCHART_EDGES = 320;
const MAX_COMPARE_OPTIONS = 12;
const FORBIDDEN_METRIC_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const FLOW_EDGE_DASHED_INLINE_RE = /-\.\s+([^.\r\n]+?)\s+\.->/y;
const FLOW_EDGE_DASHED_ARROW_RE = /-\.+->(?:\s*\|([^|\r\n]*)\|)?/y;
const FLOW_EDGE_SOLID_INLINE_RE = /--\s+([^-\r\n][^\r\n]*?)\s+-+>/y;
const FLOW_EDGE_SOLID_ARROW_RE = /(?:--+>|==+>|->)(?:\s*\|([^|\r\n]*)\|)?/y;

function stripLeadingBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function finalizeMindMap(root: MindMapNode, titleOverride?: string): MindMapData {
  let nodeCount = 0;
  let maxDepth = 0;

  function assign(node: MindMapNode, id: string, depth: number): MindMapNode | null {
    if (nodeCount >= MAX_MINDMAP_NODES || depth > MAX_MINDMAP_DEPTH) return null;
    nodeCount += 1;
    if (depth > maxDepth) maxDepth = depth;
    const assignedChildren: MindMapNode[] = [];
    if (depth < MAX_MINDMAP_DEPTH) {
      for (let idx = 0; idx < node.children.length && nodeCount < MAX_MINDMAP_NODES; idx += 1) {
        const built = assign(node.children[idx], `${id}_${idx}`, depth + 1);
        if (built) assignedChildren.push(built);
      }
    }
    return {
      id,
      label: node.label,
      ...(node.note ? { note: node.note } : {}),
      ...(node.tone && node.tone !== "default" ? { tone: node.tone } : {}),
      children: assignedChildren,
    };
  }

  const finalRoot = assign(root, "mm_0", 0) ?? { id: "mm_0", label: root.label || "思维导图", children: [] };
  return {
    title: titleOverride?.trim() || finalRoot.label || "思维导图",
    root: finalRoot,
    nodeCount,
    maxDepth,
  };
}

function buildMindMapNodeFromJson(
  rawNode: unknown,
  depth = 0,
  budget: { remaining: number } = { remaining: MAX_MINDMAP_NODES },
): MindMapNode | null {
  if (depth > MAX_MINDMAP_DEPTH || budget.remaining <= 0) return null;
  if (typeof rawNode === "string") {
    const parsed = splitLabelAndNote(rawNode);
    if (!parsed.label) return null;
    budget.remaining -= 1;
    return {
      id: "",
      label: parsed.label,
      ...(parsed.note ? { note: parsed.note } : {}),
      ...(parsed.tone ? { tone: parsed.tone } : {}),
      children: [],
    };
  }
  if (!isPlainObject(rawNode)) return null;

  const rawLabel =
    typeof rawNode.label === "string"
      ? rawNode.label
      : typeof rawNode.title === "string"
        ? rawNode.title
        : typeof rawNode.name === "string"
          ? rawNode.name
          : typeof rawNode.text === "string"
            ? rawNode.text
            : "";

  const parsed = splitLabelAndNote(rawLabel);
  const explicitNote =
    typeof rawNode.note === "string"
      ? rawNode.note.trim()
      : typeof rawNode.description === "string"
        ? rawNode.description.trim()
        : undefined;
  const explicitTone = normalizeTone(rawNode.tone ?? rawNode.status);

  const rawChildren = Array.isArray(rawNode.children)
    ? rawNode.children
    : Array.isArray(rawNode.items)
      ? rawNode.items
      : [];

  // Reserve a slot for this node before recursing so deep/wide trees stay bounded.
  budget.remaining -= 1;
  const children: MindMapNode[] = [];
  if (depth < MAX_MINDMAP_DEPTH) {
    for (const child of rawChildren) {
      if (budget.remaining <= 0) break;
      const built = buildMindMapNodeFromJson(child, depth + 1, budget);
      if (built) children.push(built);
    }
  }

  const label = parsed.label || (children.length > 0 ? "思维导图" : "");
  if (!label) {
    budget.remaining += 1;
    return null;
  }

  const note = explicitNote || parsed.note;
  const tone = explicitTone ?? parsed.tone;
  return {
    id: "",
    label,
    ...(note ? { note } : {}),
    ...(tone ? { tone } : {}),
    children,
  };
}

function parseMermaidMindMap(raw: string, titleHint?: string): MindMapData | null {
  const lines = raw.split(/\r?\n/);
  const topNodes: MindMapNode[] = [];
  const stack: Array<{ indent: number; node: MindMapNode }> = [];
  let sawHeader = false;

  for (const rawLine of lines) {
    const expanded = rawLine.replace(/\t/g, "  ");
    const trimmed = expanded.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("%%")) continue;
    if (!sawHeader && /^mindmap\b/i.test(trimmed)) {
      sawHeader = true;
      continue;
    }
    if (trimmed.startsWith("::icon(") || trimmed.startsWith(":::")) continue;

    const indent = expanded.length - expanded.trimStart().length;
    const unwrapped = unwrapMermaidMindMapLabel(trimmed);
    const parsed = splitLabelAndNote(unwrapped);
    if (!parsed.label) continue;

    const node: MindMapNode = {
      id: "",
      label: parsed.label,
      ...(parsed.note ? { note: parsed.note } : {}),
      ...(parsed.tone ? { tone: parsed.tone } : {}),
      children: [],
    };

    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      topNodes.push(node);
    } else {
      stack[stack.length - 1].node.children.push(node);
    }
    stack.push({ indent, node });
  }

  if (topNodes.length === 0) return null;
  if (topNodes.length === 1) {
    return finalizeMindMap(topNodes[0], titleHint ?? topNodes[0].label);
  }
  return finalizeMindMap(
    {
      id: "",
      label: titleHint || "思维导图",
      children: topNodes,
    },
    titleHint || "思维导图",
  );
}

function parseMarkdownMindMap(raw: string, titleHint?: string): MindMapData | null {
  const lines = raw.split(/\r?\n/);
  const topNodes: MindMapNode[] = [];
  const headingStack: Array<{ level: number; node: MindMapNode }> = [];
  const listStack: Array<{ indent: number; node: MindMapNode }> = [];

  for (const rawLine of lines) {
    const expanded = rawLine.replace(/\t/g, "  ");
    const trimmed = expanded.trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const parsed = splitLabelAndNote(headingMatch[2]);
      if (!parsed.label) continue;

      const node: MindMapNode = {
        id: "",
        label: parsed.label,
        ...(parsed.note ? { note: parsed.note } : {}),
        ...(parsed.tone ? { tone: parsed.tone } : {}),
        children: [],
      };

      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      if (headingStack.length === 0) {
        topNodes.push(node);
      } else {
        headingStack[headingStack.length - 1].node.children.push(node);
      }
      headingStack.push({ level, node });
      listStack.length = 0;
      continue;
    }

    const indent = expanded.length - expanded.trimStart().length;
    const bulletMatch = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(trimmed);
    const content = bulletMatch ? bulletMatch[1] : trimmed;
    const parsed = splitLabelAndNote(content);
    if (!parsed.label) continue;

    const node: MindMapNode = {
      id: "",
      label: parsed.label,
      ...(parsed.note ? { note: parsed.note } : {}),
      ...(parsed.tone ? { tone: parsed.tone } : {}),
      children: [],
    };

    while (listStack.length > 0 && listStack[listStack.length - 1].indent >= indent) {
      listStack.pop();
    }
    if (listStack.length > 0) {
      listStack[listStack.length - 1].node.children.push(node);
    } else if (headingStack.length > 0) {
      headingStack[headingStack.length - 1].node.children.push(node);
    } else {
      topNodes.push(node);
    }
    listStack.push({ indent, node });
  }

  if (topNodes.length === 0) return null;
  if (topNodes.length === 1) {
    return finalizeMindMap(topNodes[0], titleHint ?? topNodes[0].label);
  }
  return finalizeMindMap(
    {
      id: "",
      label: titleHint || "思维导图",
      children: topNodes,
    },
    titleHint || "思维导图",
  );
}

export function parseMindMap(raw: string): MindMapData | null {
  if (typeof raw !== "string" || raw.length > MAX_VISUAL_RAW_CHARS) return null;
  const trimmed = stripLeadingBom(raw).trim();
  if (!trimmed) return null;
  const titleHint = extractLeadingCommentTitle(trimmed);

  // 1. JSON format `{ title, children }` or `{ root }`
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) {
        const jsonTitle = typeof parsed.title === "string" ? parsed.title.trim() : undefined;
        const rootSource = isPlainObject(parsed.root) ? parsed.root : parsed;
        const rootNode = buildMindMapNodeFromJson(rootSource);
        if (rootNode) {
          return finalizeMindMap(rootNode, jsonTitle || rootNode.label);
        }
      }
    } catch {
      // Fall through to outline parser (handles partial streaming JSON or text)
    }
  }

  // 2. Mermaid mindmap syntax
  const firstSig = getFirstSignificantLine(trimmed);
  if (/^mindmap\b/i.test(firstSig)) {
    return parseMermaidMindMap(trimmed, titleHint);
  }

  // 3. Markdown headings / bullets / indented outline
  return parseMarkdownMindMap(trimmed, titleHint);
}

// ---------------------------------------------------------------------------
// 2. Flowchart Parser (Mermaid flowchart/graph + simple arrow chains)
// ---------------------------------------------------------------------------

type FlowchartShape = FlowchartNode["shape"];

interface ParsedFlowNodeToken {
  id: string;
  label: string;
  shape: FlowchartShape;
  explicitShape: boolean;
  tone?: VisualNodeTone;
}

interface FlowEdgeMatch {
  fromEnd: number;
  nextStart: number;
  label?: string;
  dashed: boolean;
}

function findMatchingCloser(text: string, openIdx: number, openStr: string, closeStr: string): number {
  let depth = 0;
  let i = openIdx + openStr.length;
  const innerOpen = openStr[openStr.length - 1];
  const innerClose = closeStr[0];
  while (i < text.length) {
    if (depth === 0 && text.startsWith(closeStr, i)) {
      return i;
    }
    if (text[i] === innerOpen) {
      depth += 1;
    } else if (text[i] === innerClose && depth > 0) {
      depth -= 1;
    }
    i += 1;
  }
  return -1;
}

function parseMermaidNodeExpr(
  rawToken: string,
  labelToId: Map<string, string>,
  nextAutoId: () => string,
): ParsedFlowNodeToken | null {
  let token = rawToken.trim().replace(/;+$/, "").trim();
  if (!token) return null;
  // Strip optional Mermaid `:::className` suffix
  token = token.replace(/:::[A-Za-z0-9_-]+$/, "").trim();
  if (!token) return null;

  const idPrefixMatch = /^([A-Za-z0-9_.-]+)\s*(.*)$/.exec(token);
  if (idPrefixMatch && idPrefixMatch[2]) {
    const id = idPrefixMatch[1];
    const rest = idPrefixMatch[2].trim();
    const shapeSpecs: Array<{ open: string; close: string; shape: FlowchartShape }> = [
      { open: "[(", close: ")]", shape: "db" },
      { open: "([", close: "])", shape: "pill" },
      { open: "((", close: "))", shape: "round" },
      { open: "{{", close: "}}", shape: "diamond" },
      { open: "[", close: "]", shape: "rect" },
      { open: "{", close: "}", shape: "diamond" },
      { open: "(", close: ")", shape: "round" },
    ];
    for (const spec of shapeSpecs) {
      if (rest.startsWith(spec.open)) {
        const closeIdx = findMatchingCloser(rest, 0, spec.open, spec.close);
        if (closeIdx > 0 && closeIdx + spec.close.length === rest.length) {
          const inner = rest
            .slice(spec.open.length, closeIdx)
            .trim()
            .replace(/^"(.*)"$/, "$1");
          const { text, tone } = extractToneTag(inner);
          const label = cleanLabelEdges(text) || id;
          return {
            id,
            label,
            shape: spec.shape,
            explicitShape: true,
            ...(tone ? { tone } : {}),
          };
        }
      }
    }
  }

  // Pure identifier (e.g. `A` or `AuthService`) without spaces or brackets
  if (/^[A-Za-z0-9_.-]+$/.test(token)) {
    return {
      id: token,
      label: token,
      shape: "rect",
      explicitShape: false,
    };
  }

  // Fallback for plain natural-language node label in simple arrow chain (`步骤 1 [done]`)
  const { text, tone } = extractToneTag(token.replace(/^"(.*)"$/, "$1"));
  const label = cleanLabelEdges(text);
  if (!label) return null;
  const existingId = labelToId.get(label);
  const id = existingId ?? nextAutoId();
  if (!existingId) {
    labelToId.set(label, id);
  }
  return {
    id,
    label,
    shape: "rect",
    explicitShape: true,
    ...(tone ? { tone } : {}),
  };
}

/**
 * Finds the next flowchart arrow operator outside brackets/quotes, supporting:
 * `-->`, `--->`, `->`, `==>`, `-.->`, `-..->`, `-->|label|`, `-.->|label|`,
 * `-- label -->`, and `-. label .->`.
 */
function findNextFlowEdge(line: string, startPos: number): FlowEdgeMatch | null {
  let bracketDepth = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let inQuote = false;

  for (let i = startPos; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== "\\") {
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (ch === "[") {
      bracketDepth += 1;
      continue;
    }
    if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      continue;
    }
    if (ch === "}" && braceDepth > 0) {
      braceDepth -= 1;
      continue;
    }
    if (bracketDepth > 0 || parenDepth > 0 || braceDepth > 0) continue;
    if (ch !== "-" && ch !== "=") continue;

    // 1. Dashed inline label: `-. label .->`
    if (ch === "-") {
      FLOW_EDGE_DASHED_INLINE_RE.lastIndex = i;
      const dashedInline = FLOW_EDGE_DASHED_INLINE_RE.exec(line);
      if (dashedInline) {
        return {
          fromEnd: i,
          nextStart: i + dashedInline[0].length,
          label: dashedInline[1].trim(),
          dashed: true,
        };
      }

      // 2. Dashed arrow with optional `|label|`: `-.->|Yes|` / `-.->` / `-..->`
      FLOW_EDGE_DASHED_ARROW_RE.lastIndex = i;
      const dashedArrow = FLOW_EDGE_DASHED_ARROW_RE.exec(line);
      if (dashedArrow) {
        return {
          fromEnd: i,
          nextStart: i + dashedArrow[0].length,
          label: dashedArrow[1]?.trim() || undefined,
          dashed: true,
        };
      }

      // 3. Solid inline label: `-- Yes -->` / `-- Yes ->`
      FLOW_EDGE_SOLID_INLINE_RE.lastIndex = i;
      const solidInline = FLOW_EDGE_SOLID_INLINE_RE.exec(line);
      if (solidInline) {
        return {
          fromEnd: i,
          nextStart: i + solidInline[0].length,
          label: solidInline[1].trim(),
          dashed: false,
        };
      }
    }

    // 4. Solid arrow with optional `|label|`: `-->|Yes|`, `--->`, `==>`, `->`
    FLOW_EDGE_SOLID_ARROW_RE.lastIndex = i;
    const solidArrow = FLOW_EDGE_SOLID_ARROW_RE.exec(line);
    if (solidArrow) {
      // Avoid splitting hyphenated words like `foo-bar` (requires `->` or `-->`)
      return {
        fromEnd: i,
        nextStart: i + solidArrow[0].length,
        label: solidArrow[1]?.trim() || undefined,
        dashed: false,
      };
    }
  }

  return null;
}

export function parseFlowchart(raw: string): FlowchartData | null {
  if (typeof raw !== "string" || raw.length > MAX_VISUAL_RAW_CHARS) return null;
  const cleaned = stripLeadingBom(raw);
  if (!cleaned.trim()) return null;

  const lines = cleaned.split(/\r?\n/);
  let title = extractLeadingCommentTitle(cleaned) ?? "";
  let direction: "LR" | "TD" = "LR";
  let directionExplicit = false;

  const nodeMap = new Map<string, FlowchartNode>();
  const nodeOrder: string[] = [];
  const labelToId = new Map<string, string>();
  const edges: FlowchartEdge[] = [];
  const groupStack: string[] = [];
  let autoIdCounter = 0;

  const nextAutoId = () => {
    autoIdCounter += 1;
    return `n_${autoIdCounter}`;
  };

  const upsertNode = (parsed: ParsedFlowNodeToken): FlowchartNode | null => {
    const currentGroup = groupStack.length > 0 ? groupStack[groupStack.length - 1] : undefined;
    const existing = nodeMap.get(parsed.id);
    if (existing) {
      if (parsed.explicitShape) {
        existing.label = parsed.label;
        existing.shape = parsed.shape;
      }
      if (parsed.tone) {
        existing.tone = parsed.tone;
      }
      if (!existing.group && currentGroup) {
        existing.group = currentGroup;
      }
      return existing;
    }
    if (nodeOrder.length >= MAX_FLOWCHART_NODES) return null;
    const created: FlowchartNode = {
      id: parsed.id,
      label: parsed.label,
      shape: parsed.shape,
      ...(parsed.tone ? { tone: parsed.tone } : {}),
      ...(currentGroup ? { group: currentGroup } : {}),
    };
    nodeMap.set(parsed.id, created);
    nodeOrder.push(parsed.id);
    return created;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("%%")) {
      const commentTitle = /^%%\s*title\s*[:：]\s*(.+)$/i.exec(trimmed);
      if (commentTitle && !title) {
        title = commentTitle[1].trim();
      }
      continue;
    }

    const headingTitle = /^#\s+(.+)$/.exec(trimmed);
    if (headingTitle) {
      if (!title) title = cleanLabelEdges(headingTitle[1]);
      continue;
    }

    const inlineTitle = /^title\s*[:：]\s*(.+)$/i.exec(trimmed);
    if (inlineTitle) {
      if (!title) title = cleanLabelEdges(inlineTitle[1]);
      continue;
    }

    const headerMatch = /^(?:flowchart|graph)\s+(LR|RL|TD|TB)\b/i.exec(trimmed);
    if (headerMatch) {
      const dir = headerMatch[1].toUpperCase();
      direction = dir === "TD" || dir === "TB" ? "TD" : "LR";
      directionExplicit = true;
      continue;
    }
    if (/^(?:flowchart|graph)$/i.test(trimmed)) {
      continue;
    }

    const subgraphMatch = /^subgraph\s+(.+)$/i.exec(trimmed);
    if (subgraphMatch) {
      let groupName = subgraphMatch[1].trim();
      const bracketGroup = /^[A-Za-z0-9_.-]+\s*\[(.+)\]$/.exec(groupName);
      if (bracketGroup) {
        groupName = bracketGroup[1].trim();
      }
      groupName = groupName.replace(/^"(.*)"$/, "$1").trim();
      if (groupName) groupStack.push(groupName);
      continue;
    }

    if (/^end$/i.test(trimmed)) {
      if (groupStack.length > 0) groupStack.pop();
      continue;
    }

    // Ignore Mermaid visual styling directives
    if (/^(?:style|classDef|class|linkStyle|click|direction)\b/i.test(trimmed)) {
      const dirDirective = /^direction\s+(LR|RL|TD|TB)\b/i.exec(trimmed);
      if (dirDirective && !directionExplicit) {
        const dir = dirDirective[1].toUpperCase();
        direction = dir === "TD" || dir === "TB" ? "TD" : "LR";
        directionExplicit = true;
      }
      continue;
    }

    // Parse chained edges on the line: `A[Start] --> B{Check} -->|Yes| C([End])`
    const firstEdge = findNextFlowEdge(trimmed, 0);
    if (firstEdge) {
      let cursor = 0;
      let edge: FlowEdgeMatch | null = firstEdge;
      let prevNode: FlowchartNode | null = null;

      while (edge) {
        const leftRaw = trimmed.slice(cursor, edge.fromEnd).trim();
        if (leftRaw) {
          const parsedLeft = parseMermaidNodeExpr(leftRaw, labelToId, nextAutoId);
          if (parsedLeft) {
            prevNode = upsertNode(parsedLeft);
          }
        }
        const edgeMeta = edge;
        cursor = edge.nextStart;
        const nextEdge = findNextFlowEdge(trimmed, cursor);
        const rightRaw = trimmed.slice(cursor, nextEdge ? nextEdge.fromEnd : trimmed.length).trim();

        if (rightRaw) {
          // Support Mermaid `&` fan-out shorthand (`A --> B & C`)
          const rightTargets = rightRaw.includes(" & ") ? rightRaw.split(" & ") : [rightRaw];
          let lastRight: FlowchartNode | null = null;
          for (const targetRaw of rightTargets) {
            const parsedRight = parseMermaidNodeExpr(targetRaw, labelToId, nextAutoId);
            if (!parsedRight) continue;
            const rightNode = upsertNode(parsedRight);
            if (prevNode && rightNode && edges.length < MAX_FLOWCHART_EDGES) {
              edges.push({
                id: `e_${edges.length}`,
                from: prevNode.id,
                to: rightNode.id,
                ...(edgeMeta.label ? { label: edgeMeta.label } : {}),
                ...(edgeMeta.dashed ? { dashed: true } : {}),
              });
            }
            if (rightNode) lastRight = rightNode;
          }
          if (lastRight) {
            prevNode = lastRight;
          }
        }

        if (!nextEdge) break;
        cursor = nextEdge.fromEnd;
        edge = nextEdge;
      }
      continue;
    }

    // Standalone node declaration line (`A[API Gateway]`, `B[(DB)]`)
    const standalone = parseMermaidNodeExpr(trimmed, labelToId, nextAutoId);
    if (standalone && standalone.explicitShape) {
      upsertNode(standalone);
    }
  }

  if (nodeOrder.length === 0) return null;

  const nodes = nodeOrder.map((id) => nodeMap.get(id)!);
  return {
    title: title || "流程图",
    direction,
    nodes,
    edges,
  };
}

// ---------------------------------------------------------------------------
// 3. Option Comparison Parser (Markdown option blocks + JSON)
// ---------------------------------------------------------------------------

function normalizeMetricsFromJson(rawMetrics: unknown): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [];
  if (Array.isArray(rawMetrics)) {
    for (const item of rawMetrics) {
      if (isPlainObject(item) && typeof item.label === "string" && item.value !== undefined) {
        const label = item.label.trim();
        const value = String(item.value).trim();
        if (label && value) out.push({ label, value });
      }
    }
  } else if (isPlainObject(rawMetrics)) {
    for (const [k, v] of Object.entries(rawMetrics)) {
      if (FORBIDDEN_METRIC_KEYS.has(k)) continue;
      const label = k.trim();
      const value = v !== undefined && v !== null ? String(v).trim() : "";
      if (label && value) out.push({ label, value });
    }
  }
  return out;
}

function parseCompareJson(raw: string, minOptions: number): CompareData | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed) || !Array.isArray(parsed.options)) return null;

    const options: CompareOption[] = [];
    for (let i = 0; i < parsed.options.length && options.length < MAX_COMPARE_OPTIONS; i += 1) {
      const item = parsed.options[i];
      if (!isPlainObject(item)) continue;
      const rawTitle =
        typeof item.title === "string"
          ? item.title.trim()
          : typeof item.name === "string"
            ? item.name.trim()
            : "";
      if (!rawTitle) continue;

      const pros = Array.isArray(item.pros)
        ? item.pros.map((v) => String(v).trim()).filter(Boolean)
        : [];
      const cons = Array.isArray(item.cons)
        ? item.cons.map((v) => String(v).trim()).filter(Boolean)
        : [];
      const metrics = normalizeMetricsFromJson(item.metrics);
      const recommended = Boolean(item.recommended);
      const badge =
        typeof item.badge === "string" && item.badge.trim()
          ? item.badge.trim()
          : recommended
            ? "推荐"
            : undefined;
      const subtitle =
        typeof item.subtitle === "string" && item.subtitle.trim()
          ? item.subtitle.trim()
          : undefined;
      const summary =
        typeof item.summary === "string" && item.summary.trim() ? item.summary.trim() : undefined;

      options.push({
        id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `opt_${i}`,
        title: rawTitle,
        ...(subtitle ? { subtitle } : {}),
        ...(recommended ? { recommended: true } : {}),
        ...(badge ? { badge } : {}),
        ...(metrics.length > 0 ? { metrics } : {}),
        pros,
        cons,
        ...(summary ? { summary } : {}),
      });
    }

    if (options.length < minOptions) return null;
    const title =
      typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "方案对比";
    return { title, options };
  } catch {
    return null;
  }
}

function parseInlineMetricsLine(line: string): Array<{ label: string; value: string }> | null {
  const cleaned = line.replace(/^[-*•]\s+/, "").trim();
  const segments = cleaned.split(/\s*[|｜]\s*/).filter(Boolean);
  if (segments.length === 0) return null;

  const results: Array<{ label: string; value: string }> = [];
  for (const seg of segments) {
    const m = /^([^:：|｜]{1,16})\s*[:：]\s*(.+)$/.exec(seg.trim());
    if (!m) return null;
    const label = cleanLabelEdges(m[1]);
    const value = cleanLabelEdges(m[2]);
    if (!label || !value) return null;
    // Do not hijack pros/cons/summary labels as metrics
    if (/^(?:优点|优势|pros?|缺点|劣势|不足|cons?|总结|结论|建议|适用场景|summary)$/i.test(label)) {
      return null;
    }
    // Single-segment metric should look concise (multi-segment pipe lines are always metrics)
    if (segments.length === 1 && (label.length > 12 || value.length > 40)) {
      return null;
    }
    results.push({ label, value });
  }
  return results.length > 0 ? results : null;
}

function parseOptionHeader(rawHeader: string, index: number): CompareOption {
  let text = rawHeader.trim();
  let recommended = false;
  let badge: string | undefined;

  text = text
    .replace(
      /\s*[\[【(（](推荐|recommended|首选|最佳|折中|备选|轻量|激进|保守|稳妥)[\]】)）]\s*/gi,
      (_match, tag: string) => {
        const cleanTag = tag.trim();
        if (/^(?:推荐|recommended|首选|最佳)$/i.test(cleanTag)) {
          recommended = true;
          badge = /^recommended$/i.test(cleanTag) ? "推荐" : cleanTag;
        } else if (!badge) {
          badge = cleanTag;
        }
        return " ";
      },
    )
    .replace(/⭐/g, () => {
      recommended = true;
      badge = badge ?? "推荐";
      return "";
    })
    .replace(/\s{2,}/g, " ")
    .trim();

  let title = cleanLabelEdges(text);
  let subtitle: string | undefined;
  const subSep = title.indexOf(" — ");
  if (subSep > 0) {
    subtitle = title.slice(subSep + 3).trim() || undefined;
    title = cleanLabelEdges(title.slice(0, subSep));
  }

  return {
    id: `opt_${index}`,
    title: title || `方案 ${index + 1}`,
    ...(subtitle ? { subtitle } : {}),
    ...(recommended ? { recommended: true } : {}),
    ...(badge ? { badge } : {}),
    pros: [],
    cons: [],
  };
}

export function parseCompare(
  raw: string,
  parseOptions?: { streaming?: boolean },
): CompareData | null {
  if (typeof raw !== "string" || raw.length > MAX_VISUAL_RAW_CHARS) return null;
  const trimmed = stripLeadingBom(raw).trim();
  if (!trimmed) return null;
  const minOptions = parseOptions?.streaming ? 1 : 2;

  if (trimmed.startsWith("{")) {
    const jsonResult = parseCompareJson(trimmed, minOptions);
    if (jsonResult) return jsonResult;
  }

  const lines = trimmed.split(/\r?\n/);
  let title = extractLeadingCommentTitle(trimmed) ?? "";
  const options: CompareOption[] = [];
  let current: CompareOption | null = null;
  let sectionMode: "none" | "pros" | "cons" = "none";

  const pushMetric = (opt: CompareOption, items: Array<{ label: string; value: string }>) => {
    if (!opt.metrics) opt.metrics = [];
    opt.metrics.push(...items);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("%%")) continue;
    if (/^[-*_]{3,}$/.test(line)) continue;

    // Document-level `# Title`
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1) {
      if (!title) title = cleanLabelEdges(h1[1]);
      continue;
    }

    // Sub-section headers inside an option (`### 优点`, `### 缺点`, `**优点**`)
    if (current) {
      const subHeading = /^(?:#{3,4}\s+|\*\*)?(优点|优势|pros?|缺点|劣势|不足|风险|cons?)(?:\*\*)?\s*[:：]?$/i.exec(
        line,
      );
      if (subHeading) {
        sectionMode = /^(?:优点|优势|pros?)$/i.test(subHeading[1]) ? "pros" : "cons";
        continue;
      }
    }

    // Option heading (`## Option A` or `### Option A` when not a pros/cons subheader)
    const optHeader = /^#{2,3}\s+(.+)$/.exec(line);
    if (optHeader) {
      if (options.length >= MAX_COMPARE_OPTIONS) {
        current = null;
        sectionMode = "none";
        continue;
      }
      current = parseOptionHeader(optHeader[1], options.length);
      options.push(current);
      sectionMode = "none";
      continue;
    }

    if (!current) {
      // Top-level title line before first option
      const titleLine = /^title\s*[:：]\s*(.+)$/i.exec(line);
      if (titleLine && !title) {
        title = cleanLabelEdges(titleLine[1]);
      }
      continue;
    }

    // Explicit pros line: `- 优点：...`, `优点: ...`, `+ ...`, `✅ ...`
    const explicitPro = /^(?:[-*•]\s+)?(?:(?:\*\*)?(?:优点|优势|pros?)(?:\*\*)?\s*[:：]\s*|(?:\+|✅)\s+)(.+)$/i.exec(
      line,
    );
    if (explicitPro) {
      const val = cleanLabelEdges(explicitPro[1]);
      if (val) current.pros.push(val);
      continue;
    }

    // Explicit cons line: `- 缺点：...`, `缺点: ...`, `⚠️ ...`, `❌ ...`
    // Note: short rating values under `风险：低/中/高` are parsed as metrics instead of cons.
    const riskMetricMatch = /^(?:[-*•]\s+)?(?:\*\*)?(风险)(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(line);
    if (riskMetricMatch) {
      const val = cleanLabelEdges(riskMetricMatch[2]);
      if (val) {
        if (/^(?:极低|很低|低|较低|中|中等|中低|中高|较高|高|很高|极高|可控|无|none|low|medium|med|high)$/i.test(val)) {
          pushMetric(current, [{ label: "风险", value: val }]);
        } else {
          current.cons.push(val);
        }
      }
      continue;
    }

    const explicitCon = /^(?:[-*•]\s+)?(?:(?:\*\*)?(?:缺点|劣势|不足|cons?)(?:\*\*)?\s*[:：]\s*|(?:⚠️|❌|✕)\s+)(.+)$/i.exec(
      line,
    );
    if (explicitCon) {
      const val = cleanLabelEdges(explicitCon[1]);
      if (val) current.cons.push(val);
      continue;
    }

    // Explicit summary / verdict line
    const summaryMatch = /^(?:[-*•>]\s+)?(?:\*\*)?(?:总结|结论|适用场景|适用|建议|点评|summary)(?:\*\*)?\s*[:：]\s*(.+)$/i.exec(
      line,
    );
    if (summaryMatch) {
      const val = cleanLabelEdges(summaryMatch[1]);
      if (val) {
        current.summary = current.summary ? `${current.summary} ${val}` : val;
      }
      continue;
    }

    // Blockquote summary (`> 适合中小团队快速落地`)
    const quoteMatch = /^>\s+(.+)$/.exec(line);
    if (quoteMatch) {
      const val = cleanLabelEdges(quoteMatch[1]);
      if (val) {
        current.summary = current.summary ? `${current.summary} ${val}` : val;
      }
      continue;
    }

    // Inline or bulleted metrics (`复杂度: 低 | 风险: 中` or `- 复杂度：低`)
    const metrics = parseInlineMetricsLine(line);
    if (metrics) {
      pushMetric(current, metrics);
      continue;
    }

    // Generic bullet item `- ...` / `* ...`
    const bullet = /^([-*•])\s+(.+)$/.exec(line);
    if (bullet) {
      const val = cleanLabelEdges(bullet[2]);
      if (!val) continue;
      if (sectionMode === "pros") {
        current.pros.push(val);
      } else if (sectionMode === "cons") {
        current.cons.push(val);
      } else if (bullet[1] === "-" && current.pros.length > 0) {
        // Common shorthand: `+ Pro item` followed by `- Con item`
        current.cons.push(val);
      } else {
        current.pros.push(val);
      }
      continue;
    }

    // Plain text line: first short line before details becomes subtitle, else summary
    const plain = cleanLabelEdges(line);
    if (!plain) continue;
    if (
      !current.subtitle &&
      current.pros.length === 0 &&
      current.cons.length === 0 &&
      !current.metrics?.length &&
      plain.length <= 80
    ) {
      current.subtitle = plain;
    } else {
      current.summary = current.summary ? `${current.summary} ${plain}` : plain;
    }
  }

  if (options.length < minOptions) return null;
  return {
    title: title || "方案对比",
    options,
  };
}

// ---------------------------------------------------------------------------
// 4. Unified Fence & Markdown Extraction + Auto-Prompt Heuristic
// ---------------------------------------------------------------------------

export function parseVisualFenceBlock(
  lang: string | undefined,
  raw: string,
  options?: {
    id?: string;
    closed?: boolean;
    meta?: string;
    turnId?: string;
    memberHandle?: string;
  },
): VisualArtifact | null {
  const infoParts = (lang ?? "").trim().split(/\s+/).filter(Boolean);
  const fenceLang = infoParts[0] ?? "";
  const combinedMeta = [...infoParts.slice(1), options?.meta ?? ""].join(" ").trim();

  const kind = isVisualFenceLanguage(fenceLang, raw);
  if (!kind) return null;

  const closed = options?.closed ?? true;
  let data: VisualArtifactData["data"] | null = null;
  if (kind === "mindmap") {
    data = parseMindMap(raw);
  } else if (kind === "flowchart") {
    data = parseFlowchart(raw);
  } else {
    data = parseCompare(raw, { streaming: !closed });
  }

  if (!data) return null;

  const autoOpen = !/\b(?:no-auto|inline)\b/i.test(combinedMeta);
  const id = options?.id ?? `${options?.turnId ?? "doc"}::vis_0`;

  return {
    id,
    kind,
    title: data.title,
    lang: fenceLang.toLowerCase() || kind,
    raw,
    closed,
    autoOpen,
    ...(options?.turnId !== undefined ? { turnId: options.turnId } : {}),
    ...(options?.memberHandle !== undefined ? { memberHandle: options.memberHandle } : {}),
    data,
  };
}

export function extractVisualArtifactsFromMarkdown(
  markdown: string,
  options?: { turnId?: string; memberHandle?: string },
): VisualArtifact[] {
  if (typeof markdown !== "string" || !markdown.trim()) return [];

  const lines = markdown.split(/\r?\n/);
  const artifacts: VisualArtifact[] = [];
  const idPrefix = options?.turnId ?? "doc";

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceLang = "";
  let fenceMeta = "";
  let bodyLines: string[] = [];

  for (const line of lines) {
    if (!inFence) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2].trim();
        // Per CommonMark, backtick fence info strings cannot contain backticks
        if (marker[0] === "`" && info.includes("`")) {
          continue;
        }
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        const parts = info.split(/\s+/).filter(Boolean);
        fenceLang = parts[0] ?? "";
        fenceMeta = parts.slice(1).join(" ");
        bodyLines = [];
      }
      continue;
    }

    const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
      const raw = bodyLines.join("\n");
      const artifact = parseVisualFenceBlock(fenceLang, raw, {
        id: `${idPrefix}::vis_${artifacts.length}`,
        closed: true,
        meta: fenceMeta,
        turnId: options?.turnId,
        memberHandle: options?.memberHandle,
      });
      if (artifact) {
        artifacts.push(artifact);
      }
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

  // Handle trailing unclosed fence during live streaming
  if (inFence && bodyLines.length > 0) {
    const raw = bodyLines.join("\n");
    const artifact = parseVisualFenceBlock(fenceLang, raw, {
      id: `${idPrefix}::vis_${artifacts.length}`,
      closed: false,
      meta: fenceMeta,
      turnId: options?.turnId,
      memberHandle: options?.memberHandle,
    });
    if (artifact) {
      artifacts.push(artifact);
    }
  }

  return artifacts;
}

export function extractVisualArtifactsFromTurns(
  turns: Array<{ id: string; role: string; content: string; memberHandle?: string }>,
): VisualArtifact[] {
  if (!Array.isArray(turns) || turns.length === 0) return [];
  const results: VisualArtifact[] = [];
  for (const turn of turns) {
    if (!turn || turn.role !== "assistant" || typeof turn.content !== "string") continue;
    const found = extractVisualArtifactsFromMarkdown(turn.content, {
      turnId: turn.id,
      memberHandle: turn.memberHandle,
    });
    if (found.length > 0) {
      results.push(...found);
    }
  }
  return results;
}

const VISUAL_HINT_PATTERN =
  /(?:方案|架构|设计(?!稿)|规划|拆解|对比(?![度法])|选型|思维导图|脑图|流程图|步骤图|路线图|\broadmap\b|\barchitecture\b|\bdesign\b|\bplan(?:ning)?\b|\bmind[\s-]?map\b|\bflow[\s-]?chart\b|\bdiagram\b|\bworkflow\b|\bcompar(?:e|ison)\b|\btrade-?offs?\b)/i;

export function shouldAutoPromptVisualHint(prompt: string, permissionMode?: string): boolean {
  if (permissionMode === "plan") return true;
  if (typeof prompt !== "string" || !prompt.trim()) return false;
  return VISUAL_HINT_PATTERN.test(prompt);
}
