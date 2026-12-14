export type HighlightTokenKind =
  | "plain"
  | "comment"
  | "string"
  | "keyword"
  | "number"
  | "type"
  | "function"
  | "property"
  | "tag"
  | "punctuation";

export interface HighlightToken {
  kind: HighlightTokenKind;
  text: string;
}

const CODE_KEYWORDS = new Set([
  // JS/TS
  "import",
  "export",
  "from",
  "default",
  "as",
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "switch",
  "case",
  "break",
  "continue",
  "for",
  "while",
  "do",
  "of",
  "in",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "typeof",
  "instanceof",
  "void",
  "delete",
  "async",
  "await",
  "yield",
  "class",
  "extends",
  "implements",
  "interface",
  "type",
  "enum",
  "namespace",
  "declare",
  "readonly",
  "private",
  "protected",
  "public",
  "static",
  "abstract",
  "override",
  "satisfies",
  "keyof",
  "infer",
  "true",
  "false",
  "null",
  "undefined",
  "this",
  "super",
  // Python / Go / Rust / Java / SQL / Shell
  "def",
  "elif",
  "pass",
  "lambda",
  "with",
  "None",
  "True",
  "False",
  "and",
  "or",
  "not",
  "is",
  "func",
  "package",
  "struct",
  "defer",
  "go",
  "chan",
  "select",
  "range",
  "map",
  "fn",
  "mut",
  "pub",
  "use",
  "mod",
  "impl",
  "trait",
  "match",
  "crate",
  "where",
  "final",
  "synchronized",
  "volatile",
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "INTO",
  "UPDATE",
  "DELETE",
  "JOIN",
  "LEFT",
  "RIGHT",
  "INNER",
  "ON",
  "GROUP",
  "ORDER",
  "BY",
  "LIMIT",
  "CREATE",
  "TABLE",
  "ALTER",
  "DROP",
  "INDEX",
  "AND",
  "OR",
  "NOT",
  "NULL",
  "AS",
  "VALUES",
  "SET",
  "fi",
  "then",
  "done",
  "esac",
  "local",
]);

const HASH_COMMENT_LANGS = new Set([
  "python",
  "yaml",
  "toml",
  "bash",
  "dockerfile",
  "env",
  "ini",
  "ruby",
]);

const SLASH_COMMENT_LANGS = new Set([
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "vue",
  "css",
  "json",
  "go",
  "rust",
  "java",
  "kotlin",
  "swift",
  "c",
  "cpp",
  "csharp",
  "php",
]);

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  pyi: "python",
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  yml: "yaml",
  rs: "rust",
  rb: "ruby",
  kt: "kotlin",
  kts: "kotlin",
  cs: "csharp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  h: "cpp",
  hpp: "cpp",
  scss: "css",
  less: "css",
  jsonc: "json",
  json5: "json",
};

const MAX_HIGHLIGHT_LINE_LENGTH = 1_000;

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isIdentStartCode(code: number): boolean {
  return isAsciiAlpha(code) || code === 95 || code === 36;
}

function isIdentPartCode(code: number): boolean {
  return isIdentStartCode(code) || isAsciiDigit(code);
}
const TAG_STICKY_RE = /<\/?([A-Za-z][A-Za-z0-9._:-]*)/y;
const NUMBER_STICKY_RE = /(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/y;

function nextNonSpaceChar(line: string, start: number): string {
  let k = start;
  const len = line.length;
  while (k < len && (line[k] === " " || line[k] === "\t")) {
    k += 1;
  }
  return k < len ? line[k] : "";
}

function pushToken(tokens: HighlightToken[], kind: HighlightTokenKind, text: string): void {
  if (!text) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.kind === kind) {
    prev.text += text;
    return;
  }
  tokens.push({ kind, text });
}

/**
 * Lightweight, zero-dependency line tokenizer for the built-in File Viewer & code fences.
 * Designed for warm editorial light themes and ultra-fast O(N) rendering on large files.
 */
export function tokenizeCodeLine(line: string, language?: string): HighlightToken[] {
  if (!line) return [];
  if (line.length > MAX_HIGHLIGHT_LINE_LENGTH) {
    return [{ kind: "plain", text: line }];
  }
  const rawLang = (language ?? "").trim().toLowerCase();
  const lang = LANGUAGE_ALIASES[rawLang] ?? rawLang;

  // Diff files
  if (lang === "diff") {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      return [{ kind: "string", text: line }];
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      return [{ kind: "tag", text: line }];
    }
    if (line.startsWith("@@") || line.startsWith("diff ")) {
      return [{ kind: "keyword", text: line }];
    }
    return [{ kind: "plain", text: line }];
  }

  // YAML / INI / ENV key: value fast path
  if (lang === "yaml" || lang === "ini" || lang === "env" || lang === "toml") {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#") || (lang === "ini" && trimmed.startsWith(";"))) {
      return [{ kind: "comment", text: line }];
    }
    const kv = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(line);
    if (kv) {
      const tokens: HighlightToken[] = [];
      if (kv[1]) pushToken(tokens, "punctuation", kv[1]);
      pushToken(tokens, "property", kv[2]);
      pushToken(tokens, "punctuation", kv[3]);
      const rest = kv[4];
      if (rest) {
        if (/^(?:true|false|null|~)$/i.test(rest.trim())) {
          pushToken(tokens, "keyword", rest);
        } else if (/^-?\d+(?:\.\d+)?$/.test(rest.trim())) {
          pushToken(tokens, "number", rest);
        } else if (/^["'].*["']$/.test(rest.trim())) {
          pushToken(tokens, "string", rest);
        } else {
          pushToken(tokens, "plain", rest);
        }
      }
      return tokens;
    }
  }

  const tokens: HighlightToken[] = [];
  const allowSlashComments = !lang || SLASH_COMMENT_LANGS.has(lang);
  const allowHashComments = HASH_COMMENT_LANGS.has(lang);
  const allowSqlComments = lang === "sql";
  const allowHtmlTags =
    lang === "html" || lang === "xml" || lang === "vue" || lang === "tsx" || lang === "jsx";

  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i];
    const next = line[i + 1];

    // Comments
    if (allowSlashComments && ch === "/" && next === "/") {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }
    if (allowSlashComments && ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end === -1) {
        pushToken(tokens, "comment", line.slice(i));
        break;
      }
      pushToken(tokens, "comment", line.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if (allowHashComments && ch === "#") {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }
    if (allowSqlComments && ch === "-" && next === "-") {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }
    if (allowHtmlTags && line.startsWith("<!--", i)) {
      const end = line.indexOf("-->", i + 4);
      if (end === -1) {
        pushToken(tokens, "comment", line.slice(i));
        break;
      }
      pushToken(tokens, "comment", line.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    // Quoted strings (single, double, template backtick)
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < len) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      const slice = line.slice(i, j);
      // In JSON, quoted keys before `:` get property highlight
      if (lang === "json" && ch === '"' && nextNonSpaceChar(line, j) === ":") {
        pushToken(tokens, "property", slice);
      } else {
        pushToken(tokens, "string", slice);
      }
      i = j;
      continue;
    }

    const code = line.charCodeAt(i);
    // HTML/JSX/Vue tags: `<div`, `</template`, `<MyComp`
    if (
      allowHtmlTags &&
      ch === "<" &&
      (next === "/" || (next !== undefined && isAsciiAlpha(line.charCodeAt(i + 1))))
    ) {
      TAG_STICKY_RE.lastIndex = i;
      const tagMatch = TAG_STICKY_RE.exec(line);
      if (tagMatch) {
        const prefixLen = line[i + 1] === "/" ? 2 : 1;
        pushToken(tokens, "punctuation", line.slice(i, i + prefixLen));
        pushToken(tokens, "tag", tagMatch[1]);
        i += tagMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (isAsciiDigit(code) && (i === 0 || !isIdentPartCode(line.charCodeAt(i - 1)))) {
      NUMBER_STICKY_RE.lastIndex = i;
      const numMatch = NUMBER_STICKY_RE.exec(line);
      if (numMatch) {
        pushToken(tokens, "number", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, functions
    if (isIdentStartCode(code)) {
      let j = i + 1;
      const allowHyphen = lang === "css" || allowHtmlTags;
      while (j < len) {
        const jc = line.charCodeAt(j);
        if (isIdentPartCode(jc)) {
          j += 1;
          continue;
        }
        if (allowHyphen && jc === 45) {
          j += 1;
          continue;
        }
        break;
      }
      const word = line.slice(i, j);
      const afterChar = nextNonSpaceChar(line, j);

      if (CODE_KEYWORDS.has(word)) {
        pushToken(tokens, "keyword", word);
      } else if (afterChar === "(") {
        pushToken(tokens, "function", word);
      } else if (code >= 65 && code <= 90 && word.length > 1 && /^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        pushToken(tokens, "type", word);
      } else if (afterChar === ":" && (lang === "css" || lang === "typescript" || lang === "tsx")) {
        pushToken(tokens, "property", word);
      } else {
        pushToken(tokens, "plain", word);
      }
      i = j;
      continue;
    }

    pushToken(tokens, "plain", ch);
    i += 1;
  }

  return tokens;
}

/** Warm editorial light-theme token colors matching Orchestrator's stone/terracotta aesthetic. */
export const HIGHLIGHT_TOKEN_CLASSES: Record<HighlightTokenKind, string> = {
  plain: "text-zinc-800",
  comment: "text-zinc-400 italic",
  string: "text-emerald-700",
  keyword: "font-medium text-[#b5472a]",
  number: "text-amber-700",
  type: "text-sky-700",
  function: "text-indigo-700",
  property: "text-violet-700",
  tag: "font-medium text-rose-700",
  punctuation: "text-zinc-400",
};
