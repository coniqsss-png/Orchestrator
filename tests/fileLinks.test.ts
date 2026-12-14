import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readAuthorizedLocalTarget,
  readLocalTarget,
  resolveLocalTargetPath,
  searchWithNodeFallback,
  searchWithRipgrep,
  writeLocalFile,
} from "../electron/files/localPathResolver";
import { writeWorkspaceAgentsMd } from "../electron/files/workspaceRules";
import { UserAuthorizedPathSet } from "../electron/security/workspaceAccess";
import {
  extractHintPathsFromMarkdown,
  formatFileLinkLabel,
  parseInlineCodeFilePath,
  parseMarkdownLinkTarget,
} from "../shared/fileLinks";
import { tokenizeCodeLine } from "../src/lib/syntaxHighlight";

describe("shared/fileLinks parsing", () => {
  it("parses markdown links for absolute paths, file:// URIs, relative paths, and external URLs", () => {
    expect(
      parseMarkdownLinkTarget("/Users/coniqs/Desktop/dev/huatian/huatian-web-vue/src/permission.js"),
    ).toEqual({
      kind: "file",
      target: {
        raw: "/Users/coniqs/Desktop/dev/huatian/huatian-web-vue/src/permission.js",
        path: "/Users/coniqs/Desktop/dev/huatian/huatian-web-vue/src/permission.js",
        line: undefined,
        endLine: undefined,
        isDirectoryHint: false,
      },
    });

    expect(
      parseMarkdownLinkTarget("file:///Users/coniqs/Desktop/dev/app/src/App.tsx#L12-L30"),
    ).toEqual({
      kind: "file",
      target: {
        raw: "file:///Users/coniqs/Desktop/dev/app/src/App.tsx#L12-L30",
        path: "/Users/coniqs/Desktop/dev/app/src/App.tsx",
        line: 12,
        endLine: 30,
        isDirectoryHint: false,
      },
    });

    expect(parseMarkdownLinkTarget("./src/router/index.js:42")).toEqual({
      kind: "file",
      target: {
        raw: "./src/router/index.js:42",
        path: "./src/router/index.js",
        line: 42,
        endLine: undefined,
        isDirectoryHint: false,
      },
    });

    expect(parseMarkdownLinkTarget("https://example.com/docs")).toEqual({
      kind: "external",
      url: "https://example.com/docs",
    });

    // Reject unsafe schemes
    expect(parseMarkdownLinkTarget("javascript:alert(1)")).toBeNull();
    expect(parseMarkdownLinkTarget("data:text/html,hi")).toBeNull();
  });

  it("detects inline code file and directory paths while rejecting non-path tokens", () => {
    expect(parseInlineCodeFilePath("src/main.js")).toMatchObject({
      path: "src/main.js",
      isDirectoryHint: false,
    });
    expect(parseInlineCodeFilePath("src/views")).toMatchObject({
      path: "src/views",
      isDirectoryHint: true,
    });
    expect(parseInlineCodeFilePath("src/api")).toMatchObject({
      path: "src/api",
      isDirectoryHint: true,
    });
    expect(parseInlineCodeFilePath("src/router/index.js")).toMatchObject({
      path: "src/router/index.js",
      isDirectoryHint: false,
    });
    expect(parseInlineCodeFilePath("~/.dsh/profiles/headless/cordis.yml")).toMatchObject({
      path: "~/.dsh/profiles/headless/cordis.yml",
      isDirectoryHint: false,
    });
    expect(parseInlineCodeFilePath("src/App.tsx:120-135")).toMatchObject({
      path: "src/App.tsx",
      line: 120,
      endLine: 135,
      isDirectoryHint: false,
    });
    expect(parseInlineCodeFilePath("package.json")).toMatchObject({
      path: "package.json",
      isDirectoryHint: false,
    });
    expect(parseInlineCodeFilePath("Dockerfile")).toMatchObject({
      path: "Dockerfile",
      isDirectoryHint: false,
    });

    // Must NOT misclassify non-file tokens
    expect(parseInlineCodeFilePath("CI/CD")).toBeNull();
    expect(parseInlineCodeFilePath("UI/UX")).toBeNull();
    expect(parseInlineCodeFilePath("GET/POST")).toBeNull();
    expect(parseInlineCodeFilePath("application/json")).toBeNull();
    expect(parseInlineCodeFilePath("console.log")).toBeNull();
    expect(parseInlineCodeFilePath("process.env")).toBeNull();
    expect(parseInlineCodeFilePath("window.orchestrator")).toBeNull();
    expect(parseInlineCodeFilePath("/api/orders")).toBeNull();
    expect(parseInlineCodeFilePath("npm run build")).toBeNull();
    expect(parseInlineCodeFilePath("@types/react")).toBeNull();
    expect(parseInlineCodeFilePath("edu_test")).toBeNull();
    expect(parseInlineCodeFilePath("Vuex")).toBeNull();
    expect(parseInlineCodeFilePath("2026/12/01")).toBeNull();
  });

  it("extracts sibling hint paths from markdown links and formats labels cleanly", () => {
    const md =
      "入口在 `src/main.js`，鉴权在 [src/permission.js](/Users/demo/repo/web-vue/src/permission.js) 和 [request](/Users/demo/repo/web-vue/src/utils/request.js)。";
    expect(extractHintPathsFromMarkdown(md)).toEqual([
      "/Users/demo/repo/web-vue/src/permission.js",
      "/Users/demo/repo/web-vue/src/utils/request.js",
    ]);
    expect(formatFileLinkLabel("`src/permission.js`", "/Users/demo/repo/web-vue/src/permission.js")).toBe(
      "src/permission.js",
    );
    expect(
      formatFileLinkLabel(
        "/Users/demo/repo/web-vue/src/permission.js",
        "/Users/demo/repo/web-vue/src/permission.js",
        "/Users/demo/repo",
      ),
    ).toBe("web-vue/src/permission.js");
  });
});

describe("localPathResolver monorepo resolution & preview", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves monorepo relative paths via sibling hint paths and subdirectory scan", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-file-links-"));
    tempDirs.push(root);

    const webSrc = path.join(root, "huatian-web-vue", "src");
    const appSrc = path.join(root, "huatian-app", "src");
    fs.mkdirSync(path.join(webSrc, "views"), { recursive: true });
    fs.mkdirSync(path.join(webSrc, "api"), { recursive: true });
    fs.mkdirSync(appSrc, { recursive: true });

    const webMain = path.join(webSrc, "main.js");
    const appMain = path.join(appSrc, "main.js");
    const webPerm = path.join(webSrc, "permission.js");
    fs.writeFileSync(webMain, "import Vue from 'vue'\nnew Vue()\n", "utf8");
    fs.writeFileSync(appMain, "// uni-app entry\n", "utf8");
    fs.writeFileSync(webPerm, "export function guard() {}\n", "utf8");

    // Sibling hint disambiguates `src/main.js` into `huatian-web-vue` instead of `huatian-app`
    expect(resolveLocalTargetPath("src/main.js", root, [webPerm])).toBe(webMain);

    // Subdirectory scan resolves directory paths like `src/views` even without hints
    expect(resolveLocalTargetPath("src/views", root)).toBe(path.join(webSrc, "views"));

    // Previewing a file returns content and line metadata
    const filePreview = readLocalTarget({
      targetPath: "src/main.js",
      cwd: root,
      hintPaths: [webPerm],
      line: 2,
    });
    expect(filePreview.ok).toBe(true);
    expect(filePreview.kind).toBe("file");
    expect(filePreview.line).toBe(2);
    expect(filePreview.content).toContain("new Vue()");

    // Previewing a directory returns sorted entries
    const dirPreview = readLocalTarget({ targetPath: "src", cwd: root, hintPaths: [webPerm] });
    expect(dirPreview.ok).toBe(true);
    expect(dirPreview.kind).toBe("directory");
    expect(dirPreview.entries?.map((e) => e.name)).toEqual(["api", "views", "main.js", "permission.js"]);

    // SVG files return both text content and data URL for rendered preview
    const svgPath = path.join(webSrc, "logo.svg");
    fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf8");
    const svgPreview = readLocalTarget({ targetPath: svgPath, cwd: root });
    expect(svgPreview.ok).toBe(true);
    expect(svgPreview.mimeType).toBe("image/svg+xml");
    expect(svgPreview.imageDataUrl?.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(svgPreview.content).toContain("<svg");

    // Raster PNG files return base64 data URL directly
    const pngPath = path.join(webSrc, "dot.png");
    fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const pngPreview = readLocalTarget({ targetPath: pngPath, cwd: root });
    expect(pngPreview.ok).toBe(true);
    expect(pngPreview.binary).toBe(true);
    expect(pngPreview.mimeType).toBe("image/png");
    expect(pngPreview.imageDataUrl?.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("blocks relative path traversal outside cwd, resolves directory symlinks, and preserves UTF-8 boundaries on truncation", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "orch-file-sec-"));
    tempDirs.push(parent);
    const workspace = path.join(parent, "workspace");
    fs.mkdirSync(path.join(workspace, "sub"), { recursive: true });
    const outsideSecret = path.join(parent, "outside.txt");
    fs.writeFileSync(outsideSecret, "secret", "utf8");

    // Relative traversal outside cwd must be blocked
    expect(resolveLocalTargetPath("../outside.txt", workspace)).toBeNull();
    expect(resolveLocalTargetPath("../../outside.txt", workspace)).toBeNull();

    // Symlinked directory inside workspace reports isDirectory: true in directory listing
    fs.symlinkSync(path.join(workspace, "sub"), path.join(workspace, "sub-link"));
    const dirRes = readLocalTarget({ targetPath: workspace, cwd: workspace });
    expect(dirRes.ok).toBe(true);
    const linkEntry = dirRes.entries?.find((e) => e.name === "sub-link");
    expect(linkEntry?.isDirectory).toBe(true);

    // Large UTF-8 CJK file truncated at 256KB must not emit a broken trailing replacement char
    const bigUtf8 = path.join(workspace, "big-cjk.txt");
    // 1 byte ASCII prefix + 90,000 3-byte Chinese characters -> byte 262144 cuts mid-character
    fs.writeFileSync(bigUtf8, `a${"中".repeat(90_000)}`, "utf8");
    const bigPreview = readLocalTarget({ targetPath: "big-cjk.txt", cwd: workspace });
    expect(bigPreview.ok).toBe(true);
    expect(bigPreview.truncated).toBe(true);
    expect(bigPreview.binary).toBe(false);
    expect(bigPreview.content?.endsWith("\uFFFD")).toBe(false);
  });

  it("keeps searching remaining workspace files after a single file hits the 20-match cap in searchWithNodeFallback and escalates SIGKILL in searchWithRipgrep (B11)", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "orch-search-b11-"));
    tempDirs.push(workspace);
    fs.mkdirSync(path.join(workspace, "sub"), { recursive: true });

    // File 1 has 25 matching lines (exceeds per-file cap of 20)
    fs.writeFileSync(
      path.join(workspace, "a-noisy.log"),
      Array.from({ length: 25 }, (_, i) => `line ${i + 1}: TARGET_TOKEN_B11`).join("\n"),
      "utf8",
    );
    // Subsequent files in root and nested directory MUST still be searched
    fs.writeFileSync(
      path.join(workspace, "z-important.ts"),
      "const first = 'TARGET_TOKEN_B11';\nconst second = 'TARGET_TOKEN_B11';\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(workspace, "sub", "nested.ts"),
      "export const nested = 'TARGET_TOKEN_B11';\n",
      "utf8",
    );
    // Exact-match-count boundary check (2 matches with maxResults=2 must NOT falsely report truncated)
    fs.writeFileSync(
      path.join(workspace, "exact.ts"),
      "EXACT_TWO_B11\nEXACT_TWO_B11\n",
      "utf8",
    );

    const fallbackRes = await searchWithNodeFallback(workspace, "TARGET_TOKEN_B11", true, 100);
    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.engine).toBe("node");
    expect(fallbackRes.truncated).toBe(true);
    expect(fallbackRes.matches.filter((m) => m.relativePath === "a-noisy.log")).toHaveLength(20);
    expect(fallbackRes.matches.filter((m) => m.relativePath === "z-important.ts")).toHaveLength(2);
    expect(fallbackRes.matches.filter((m) => m.relativePath === "sub/nested.ts")).toHaveLength(1);
    expect(fallbackRes.matches).toHaveLength(23);

    const exactRes = await searchWithNodeFallback(workspace, "EXACT_TWO_B11", true, 2);
    expect(exactRes.ok).toBe(true);
    expect(exactRes.matches).toHaveLength(2);
    expect(exactRes.truncated).toBe(false);

    // Stub ripgrep binary that traps & ignores SIGTERM must still settle quickly via SIGKILL escalation
    if (process.platform !== "win32") {
      const stubBin = path.join(workspace, "stub-rg.sh");
      fs.writeFileSync(stubBin, "#!/bin/sh\ntrap '' TERM\nsleep 30\n", "utf8");
      fs.chmodSync(stubBin, 0o755);

      const startedAt = Date.now();
      const rgRes = await searchWithRipgrep(workspace, "TARGET_TOKEN_B11", true, 10, {
        candidates: [stubBin],
        timeoutMs: 120,
        killGraceMs: 80,
      });
      const elapsedMs = Date.now() - startedAt;
      expect(rgRes).not.toBeNull();
      expect(rgRes?.ok).toBe(true);
      expect(rgRes?.truncated).toBe(true);
      expect(rgRes?.engine).toBe("rg");
      expect(elapsedMs).toBeLessThan(3_000);
    }
  });

  it("blocks pre-auth write oracles, fuzzy subdir overwrites, symlink metadata leaks in dir listings, and invalid AGENTS.md writes", () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "orch-file-b26-"));
    tempDirs.push(parent);
    const workspace = path.join(parent, "workspace");
    const outsideDir = path.join(parent, "outside-secret");
    fs.mkdirSync(path.join(workspace, "nested"), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const nestedSameName = path.join(workspace, "nested", "target.txt");
    fs.writeFileSync(nestedSameName, "keep-me\n", "utf8");
    const outsideExisting = path.join(outsideDir, "exists.txt");
    fs.writeFileSync(outsideExisting, "secret-data-12345\n", "utf8");
    const outsideMissing = path.join(outsideDir, "does-not-exist.txt");

    // 1. Outside writes must return identical security error BEFORE probing existence (no oracle)
    const writeExistingOutside = writeLocalFile({
      cwd: workspace,
      targetPath: outsideExisting,
      content: "pwned",
      expectedRevision: "dummy-rev",
    });
    const writeMissingOutside = writeLocalFile({
      cwd: workspace,
      targetPath: outsideMissing,
      content: "pwned",
      expectedRevision: "dummy-rev",
    });
    expect(writeExistingOutside.ok).toBe(false);
    expect(writeMissingOutside.ok).toBe(false);
    expect(writeExistingOutside.error).toBe(writeMissingOutside.error);
    expect(writeExistingOutside.error).toContain("安全限制");

    // 2. Fuzzy subdirectory lookup must NEVER overwrite `nested/target.txt` when writing `target.txt`
    const fuzzyWrite = writeLocalFile({
      cwd: workspace,
      targetPath: "target.txt",
      content: "overwritten",
      expectedRevision: "dummy-rev",
    });
    expect(fuzzyWrite.ok).toBe(false);
    expect(fs.readFileSync(nestedSameName, "utf8")).toBe("keep-me\n");

    // 3. Directory listing must not leak sizeBytes or isDirectory of escaping symlinks
    fs.symlinkSync(outsideExisting, path.join(workspace, "escape-file-link"));
    fs.symlinkSync(outsideDir, path.join(workspace, "escape-dir-link"));
    const dirListing = readAuthorizedLocalTarget(
      { targetPath: workspace, cwd: workspace },
      { authorizedRoots: [workspace], userAuthorizedPaths: new UserAuthorizedPathSet() },
    );
    expect(dirListing.ok).toBe(true);
    const fileLinkEntry = dirListing.entries?.find((e) => e.name === "escape-file-link");
    const dirLinkEntry = dirListing.entries?.find((e) => e.name === "escape-dir-link");
    expect(fileLinkEntry?.isDirectory).toBe(false);
    expect(fileLinkEntry?.sizeBytes).toBeUndefined();
    expect(dirLinkEntry?.isDirectory).toBe(false);
    expect(dirLinkEntry?.sizeBytes).toBeUndefined();

    // 4. writeWorkspaceAgentsMd enforces NUL rejection and 1 MiB cap matching read limits
    expect(() => writeWorkspaceAgentsMd(workspace, "good\0bad")).toThrow(/NUL/);
    expect(() => writeWorkspaceAgentsMd(workspace, "a".repeat(1024 * 1024 + 32))).toThrow(/上限/);
  });
});

describe("syntaxHighlight tokenizeCodeLine", () => {
  it("highlights TypeScript keywords, strings, functions, types, numbers, and comments", () => {
    const tokens = tokenizeCodeLine(
      'export const count: MyType = compute(42, "ok") // done',
      "typescript",
    );
    expect(tokens.some((t) => t.kind === "keyword" && t.text === "export")).toBe(true);
    expect(tokens.some((t) => t.kind === "keyword" && t.text === "const")).toBe(true);
    expect(tokens.some((t) => t.kind === "type" && t.text === "MyType")).toBe(true);
    expect(tokens.some((t) => t.kind === "function" && t.text === "compute")).toBe(true);
    expect(tokens.some((t) => t.kind === "number" && t.text === "42")).toBe(true);
    expect(tokens.some((t) => t.kind === "string" && t.text === '"ok"')).toBe(true);
    expect(tokens.some((t) => t.kind === "comment" && t.text === "// done")).toBe(true);
  });

  it("highlights JSON properties and YAML key-value pairs cleanly", () => {
    const jsonTokens = tokenizeCodeLine('  "name": "orchestrator",', "json");
    expect(jsonTokens.some((t) => t.kind === "property" && t.text === '"name"')).toBe(true);
    expect(jsonTokens.some((t) => t.kind === "string" && t.text === '"orchestrator"')).toBe(true);

    const yamlTokens = tokenizeCodeLine("enabled: true", "yaml");
    expect(yamlTokens.some((t) => t.kind === "property" && t.text === "enabled")).toBe(true);
    expect(yamlTokens.some((t) => t.kind === "keyword" && t.text === "true")).toBe(true);
  });
});
