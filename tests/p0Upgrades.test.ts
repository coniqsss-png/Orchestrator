import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AttachmentPreviewCache,
  AttachmentStore,
  detectImageMimeFromMagicBytes,
  MAX_ATTACHMENT_IMPORT_BATCH,
} from "../electron/attachments/AttachmentStore";
import { readLocalTarget, searchWorkspaceContent, writeLocalFile } from "../electron/files/localPathResolver";
import {
  formatThreadAsMarkdown,
  LocalStore,
  sanitizeTurnForStorage,
} from "../electron/store/LocalStore";
import type { Turn } from "../shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("P0 Storage Slimming & Sanitization", () => {
  it("strips rawEvents and truncates oversized tool payloads and thinking", () => {
    const turn: Turn = {
      id: "turn_1",
      role: "assistant",
      agentId: "codex",
      content: "Done.",
      thinking: "x".repeat(30_000),
      toolCalls: [
        {
          id: "tc_1",
          name: "read_file",
          status: "done",
          input: "i".repeat(5_000),
          output: "o".repeat(12_000),
        },
      ],
      attachments: [
        {
          id: "img_1",
          name: "demo.png",
          path: "/tmp/attachments/img_1.png",
          mimeType: "image/png",
          previewDataUrl: "data:image/png;base64,AAAA",
        },
      ],
      rawEvents: [
        { timestamp: "2026-12-02T00:00:00Z", stream: "stdout", raw: "huge raw payload" },
      ],
      status: "completed",
      startedAt: "2026-12-02T00:00:00Z",
    };

    const mutated = sanitizeTurnForStorage(turn);
    expect(mutated).toBe(true);
    expect(turn.rawEvents).toBeUndefined();
    expect(turn.attachments?.[0].path).toBe("/tmp/attachments/img_1.png");
    expect(turn.attachments?.[0].previewDataUrl).toBeUndefined();
    expect(turn.thinking!.length).toBeLessThan(24_200);
    expect(turn.thinking).toContain("已截断");
    expect(turn.toolCalls![0].input!.length).toBeLessThan(2_600);
    expect(turn.toolCalls![0].output!.length).toBeLessThan(4_200);
  });

  it("auto-compacts legacy pretty-printed bloated state.json on startup", () => {
    const dir = makeTempDir("orch-store-slim-");
    const stateFile = path.join(dir, "state.json");

    // Seed a legacy pretty-printed store with huge rawEvents + tool outputs
    const initialStore = new LocalStore(stateFile);
    const ws = initialStore.addWorkspace(dir);
    const thread = initialStore.createThread(ws.id, "codex");

    const rawData = initialStore.getData();
    const t = rawData.threads.find((item) => item.id === thread.id)!;
    t.turns.push({
      id: "turn_bloated",
      role: "assistant",
      agentId: "codex",
      content: "hello",
      toolCalls: [
        {
          id: "tc_big",
          name: "bash",
          status: "done",
          output: "line\n".repeat(10_000),
        },
      ],
      rawEvents: Array.from({ length: 80 }, (_, idx) => ({
        timestamp: "2026-12-02T00:00:00Z",
        stream: "stdout" as const,
        raw: `raw-${idx}-${"a".repeat(500)}`,
      })),
      status: "completed",
      startedAt: "2026-12-02T00:00:00Z",
    });

    // Write as legacy pretty-printed JSON
    fs.writeFileSync(stateFile, `${JSON.stringify(rawData, null, 2)}\n`, "utf8");
    const legacyBytes = fs.statSync(stateFile).size;
    expect(legacyBytes).toBeGreaterThan(80_000);

    // Reloading should sanitize and rewrite compact JSON automatically
    const reloaded = new LocalStore(stateFile);
    const slimBytes = fs.statSync(stateFile).size;
    const savedRaw = fs.readFileSync(stateFile, "utf8");

    expect(slimBytes).toBeLessThan(legacyBytes * 0.25);
    expect(savedRaw.includes('\n  "version"')).toBe(false);
    const reloadedTurn = reloaded.getThread(thread.id)!.turns[0];
    expect(reloadedTurn.rawEvents).toBeUndefined();
    expect(reloadedTurn.toolCalls![0].output!.length).toBeLessThan(4_200);
  });
});

describe("P0 Thread Fork, Truncate & Markdown Export", () => {
  it("forks a thread up to a specific turn with fresh IDs and cleared CLI sessions", () => {
    const dir = makeTempDir("orch-fork-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "codex");

    store.appendTurn(thread.id, {
      id: "u1",
      role: "user",
      content: "第一步需求",
      status: "completed",
      startedAt: "2026-12-02T10:00:00Z",
    });
    store.appendTurn(thread.id, {
      id: "a1",
      role: "assistant",
      agentId: "codex",
      memberId: "codex::gpt-5",
      memberHandle: "Codex/GPT-5",
      providerSessionId: "sess_abc",
      content: "第一步方案",
      status: "completed",
      startedAt: "2026-12-02T10:00:05Z",
    });
    store.appendTurn(thread.id, {
      id: "u2",
      role: "user",
      content: "第二步追问",
      status: "completed",
      startedAt: "2026-12-02T10:01:00Z",
    });
    store.setProviderSessionId(thread.id, "codex", "sess_abc", "codex::gpt-5");
    store.setMemberCursor(thread.id, "codex::gpt-5", 3);

    const forked = store.forkThread(thread.id, "a1");
    expect(forked).not.toBeNull();
    expect(forked!.id).not.toBe(thread.id);
    expect(forked!.title).toMatch(/· 分叉$/);
    expect(forked!.turns).toHaveLength(2);
    expect(forked!.turns[0].id).not.toBe("u1");
    expect(forked!.turns[1].id).not.toBe("a1");
    expect(forked!.turns[1].providerSessionId).toBeUndefined();
    expect(forked!.providerSessionIds).toEqual({});
    expect(forked!.memberSessionIds).toEqual({});
    expect(forked!.memberCursors).toEqual({});

    // Re-forking should not stack "· 分叉 · 分叉"
    const forkedAgain = store.forkThread(forked!.id, forked!.turns[1].id);
    expect(forkedAgain!.title.endsWith("· 分叉 · 分叉")).toBe(false);

    // Original thread remains completely intact
    const original = store.getThread(thread.id)!;
    expect(original.turns).toHaveLength(3);
    expect(original.memberSessionIds?.["codex::gpt-5"]).toBe("sess_abc");
  });

  it("truncates turns from a given index and resets stale CLI sessions", () => {
    const dir = makeTempDir("orch-truncate-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "deepseek-harness");

    store.appendTurn(thread.id, {
      id: "u1",
      role: "user",
      content: "Q1",
      status: "completed",
      startedAt: "2026-12-02T10:00:00Z",
    });
    store.appendTurn(thread.id, {
      id: "a1",
      role: "assistant",
      agentId: "deepseek-harness",
      content: "A1",
      status: "completed",
      startedAt: "2026-12-02T10:00:02Z",
    });
    store.appendTurn(thread.id, {
      id: "u2",
      role: "user",
      content: "Q2",
      status: "completed",
      startedAt: "2026-12-02T10:01:00Z",
    });
    store.appendTurn(thread.id, {
      id: "a2",
      role: "assistant",
      agentId: "deepseek-harness",
      content: "A2",
      status: "completed",
      startedAt: "2026-12-02T10:01:02Z",
    });
    store.setProviderSessionId(thread.id, "deepseek-harness", "sess_dsh", "deepseek-harness::v4");
    store.setMemberCursor(thread.id, "deepseek-harness::v4", 4);

    const truncated = store.truncateThreadFromIndex(thread.id, 2);
    expect(truncated).not.toBeNull();
    expect(truncated!.removedTurns.map((t) => t.id)).toEqual(["u2", "a2"]);
    expect(truncated!.thread.turns.map((t) => t.id)).toEqual(["u1", "a1"]);
    expect(truncated!.thread.providerSessionIds).toEqual({});
    expect(truncated!.thread.memberSessionIds).toEqual({});
    expect(truncated!.thread.memberCursors).toEqual({});
  });

  it("formats group and single threads cleanly as Markdown", () => {
    const dir = makeTempDir("orch-md-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const group = store.createGroupThread({
      workspaceId: ws.id,
      title: "架构评审群",
      groupTopic: "重构数据层",
      members: [
        {
          id: "codex::gpt-5",
          agentId: "codex",
          model: "gpt-5",
          handle: "Codex/GPT-5",
          role: "架构师",
        },
      ],
    });
    store.appendTurn(group.id, {
      id: "u1",
      role: "user",
      content: "请给出重构方案",
      status: "completed",
      startedAt: "2026-12-02T12:00:00Z",
    });
    store.appendTurn(group.id, {
      id: "a1",
      role: "assistant",
      agentId: "codex",
      memberHandle: "Codex/GPT-5",
      memberRole: "架构师",
      triggeredByHandle: "DeepSeek",
      content: "建议拆分为存储层与视图层。",
      toolCalls: [{ id: "t1", name: "read_file", status: "done", summary: "src/App.tsx" }],
      durationMs: 2400,
      status: "completed",
      startedAt: "2026-12-02T12:00:03Z",
    });

    const md = formatThreadAsMarkdown(store.getThread(group.id)!, "my-repo");
    expect(md).toContain("# 架构评审群");
    expect(md).toContain("- **工作区**: my-repo");
    expect(md).toContain("- **模式**: AI 群聊");
    expect(md).toContain("- **议题**: 重构数据层");
    expect(md).toContain("## 用户");
    expect(md).toContain("请给出重构方案");
    expect(md).toContain("## @Codex/GPT-5 (架构师 · 2.4s");
    expect(md).toContain("> ↩ 回复 @DeepSeek");
    expect(md).toContain("工具调用记录（1 项）");
  });
});

describe("P0 Local File Editing & Full-Repo Content Search", () => {
  it("writes UTF-8 file changes atomically and rejects directories", () => {
    const dir = makeTempDir("orch-write-");
    const target = path.join(dir, "demo.ts");
    fs.writeFileSync(target, "export const count = 1;\n", "utf8");

    const okRes = writeLocalFile({
      targetPath: "demo.ts",
      cwd: dir,
      expectedRevision: readLocalTarget({ targetPath: "demo.ts", cwd: dir }).revision!,
      content: "export const count = 42;\nexport const label = '中文';\n",
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.lineCount).toBe(3);
    expect(fs.readFileSync(target, "utf8")).toContain("export const count = 42;");
    expect(fs.readFileSync(target, "utf8")).toContain("中文");

    const dirRes = writeLocalFile({
      targetPath: dir,
      cwd: dir,
      expectedRevision: "0".repeat(64),
      content: "nope",
    });
    expect(dirRes.ok).toBe(false);
    expect(dirRes.error).toContain("目录");
  });

  it("searches workspace content across nested files while skipping node_modules and binaries", async () => {
    const dir = makeTempDir("orch-search-");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".git"), { recursive: true });

    fs.writeFileSync(
      path.join(dir, "src", "alpha.ts"),
      "const foo = 1;\nexport function OrchestratorNeedle() {\n  return 'orchestratorneedle';\n}\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "node_modules", "pkg", "ignored.js"),
      "const OrchestratorNeedle = true;\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, ".git", "HEAD"),
      "OrchestratorNeedle\n",
      "utf8",
    );
    // Binary file containing NUL byte + matching ASCII text
    fs.writeFileSync(
      path.join(dir, "src", "bin.dat"),
      Buffer.from([0x00, 0x01, ...Buffer.from("OrchestratorNeedle")]),
    );

    const insensitive = await searchWorkspaceContent({
      cwd: dir,
      query: "orchestratorneedle",
      caseSensitive: false,
    });
    expect(insensitive.ok).toBe(true);
    expect(insensitive.matches).toHaveLength(2);
    expect(insensitive.matches.every((m) => m.relativePath === "src/alpha.ts")).toBe(true);
    expect(insensitive.matches.map((m) => m.line)).toEqual([2, 3]);

    const sensitive = await searchWorkspaceContent({
      cwd: dir,
      query: "OrchestratorNeedle",
      caseSensitive: true,
    });
    expect(sensitive.ok).toBe(true);
    expect(sensitive.matches).toHaveLength(1);
    expect(sensitive.matches[0].line).toBe(2);
  });

  it("enforces workspace containment, symlink safety, binary protection, and file mode preservation on writeLocalFile", () => {
    const parent = makeTempDir("orch-write-sec-");
    const ws = path.join(parent, "repo");
    fs.mkdirSync(ws, { recursive: true });
    const outsideFile = path.join(parent, "outside.txt");
    fs.writeFileSync(outsideFile, "untouched\n", "utf8");

    // 1. Reject missing cwd
    expect(writeLocalFile({ targetPath: outsideFile, content: "pwn", expectedRevision: "0".repeat(64) }).ok).toBe(false);

    // 2. Reject absolute & relative traversal outside cwd
    expect(writeLocalFile({ targetPath: outsideFile, cwd: ws, content: "pwn", expectedRevision: "0".repeat(64) }).ok).toBe(false);
    expect(writeLocalFile({ targetPath: "../outside.txt", cwd: ws, content: "pwn", expectedRevision: "0".repeat(64) }).ok).toBe(false);
    expect(fs.readFileSync(outsideFile, "utf8")).toBe("untouched\n");

    // 3. Reject symlink inside workspace pointing outside workspace
    const escapeLink = path.join(ws, "escape.txt");
    fs.symlinkSync(outsideFile, escapeLink);
    expect(writeLocalFile({ targetPath: "escape.txt", cwd: ws, content: "pwn", expectedRevision: "0".repeat(64) }).ok).toBe(false);
    expect(fs.readFileSync(outsideFile, "utf8")).toBe("untouched\n");

    // 4. Preserve symlink when target stays inside workspace
    const realInside = path.join(ws, "real.txt");
    const insideLink = path.join(ws, "alias.txt");
    fs.writeFileSync(realInside, "v1\n", "utf8");
    fs.symlinkSync(realInside, insideLink);
    const linkWrite = writeLocalFile({
      targetPath: "alias.txt", cwd: ws, content: "v2\n",
      expectedRevision: readLocalTarget({ targetPath: "alias.txt", cwd: ws }).revision!,
    });
    expect(linkWrite.ok).toBe(true);
    expect(fs.lstatSync(insideLink).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(realInside, "utf8")).toBe("v2\n");

    // 5. Refuse to overwrite binary files or write NUL bytes
    const binFile = path.join(ws, "blob.dat");
    fs.writeFileSync(binFile, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    expect(writeLocalFile({ targetPath: "blob.dat", cwd: ws, content: "text", expectedRevision: "0".repeat(64) }).ok).toBe(false);
    expect(writeLocalFile({ targetPath: "real.txt", cwd: ws, content: "bad\0nul", expectedRevision: "0".repeat(64) }).ok).toBe(false);

    // 6. Preserve full permission bits on atomic write (umask must not strip group bits)
    const scriptFile = path.join(ws, "run.sh");
    fs.writeFileSync(scriptFile, "#!/bin/sh\necho 1\n");
    fs.chmodSync(scriptFile, 0o755);
    const modeRes = writeLocalFile({
      targetPath: "run.sh",
      cwd: ws,
      expectedRevision: readLocalTarget({ targetPath: "run.sh", cwd: ws }).revision!,
      content: "#!/bin/sh\necho 2\n",
    });
    expect(modeRes.ok).toBe(true);
    expect(fs.statSync(scriptFile).mode & 0o777).toBe(0o755);

    const groupWritable = path.join(ws, "shared.txt");
    fs.writeFileSync(groupWritable, "v1\n");
    fs.chmodSync(groupWritable, 0o664);
    const gwRes = writeLocalFile({
      targetPath: "shared.txt",
      cwd: ws,
      expectedRevision: readLocalTarget({ targetPath: "shared.txt", cwd: ws }).revision!,
      content: "v2\n",
    });
    expect(gwRes.ok).toBe(true);
    expect(fs.statSync(groupWritable).mode & 0o777).toBe(0o664);
    expect(fs.readFileSync(groupWritable, "utf8")).toBe("v2\n");
  });

  it("rejects an outdated workbench draft and accepts a deliberate merge against the latest revision", () => {
    const cwd = makeTempDir("orch-editor-revision-");
    const file = path.join(cwd, "shared.txt");
    fs.writeFileSync(file, "alpha\n");
    const original = readLocalTarget({ cwd, targetPath: "shared.txt" });
    expect(original.revision).toMatch(/^[a-f0-9]{64}$/);

    // A second editor changed the same file, with the same byte length.
    fs.writeFileSync(file, "bravo\n");
    const conflicted = writeLocalFile({
      cwd, targetPath: "shared.txt", content: "user edit\n", expectedRevision: original.revision!,
    });
    expect(conflicted).toMatchObject({ ok: false, conflict: true });
    expect(fs.readFileSync(file, "utf8")).toBe("bravo\n");
    expect(fs.readdirSync(cwd)).toEqual(["shared.txt"]);

    const latest = readLocalTarget({ cwd, targetPath: "shared.txt" });
    const merged = writeLocalFile({
      cwd, targetPath: "shared.txt", content: "bravo\nuser edit\n", expectedRevision: latest.revision!,
    });
    expect(merged.ok).toBe(true);
    expect(merged.revision).toBe(readLocalTarget({ cwd, targetPath: "shared.txt" }).revision);
    const tooLarge = path.join(cwd, "large.txt");
    fs.writeFileSync(tooLarge, "x".repeat(256 * 1024 + 1));
    expect(readLocalTarget({ cwd, targetPath: "large.txt" })).toMatchObject({ truncated: true });
    expect(readLocalTarget({ cwd, targetPath: "large.txt" }).revision).toBeUndefined();
  });

  it("handles CJK search columns, maxResults early truncation, and AttachmentStore validation", async () => {
    const dir = makeTempDir("orch-search-cjk-");
    fs.writeFileSync(
      path.join(dir, "cjk.ts"),
      "const 标题 = 'FIND_ME';\nconst b = 'FIND_ME';\nconst c = 'FIND_ME';\n",
      "utf8",
    );

    const res = await searchWorkspaceContent({
      cwd: dir,
      query: "FIND_ME",
      caseSensitive: true,
      maxResults: 2,
    });
    expect(res.ok).toBe(true);
    expect(res.matches).toHaveLength(2);
    expect(res.truncated).toBe(true);
    // "const 标题 = '" has 12 UTF-16 chars, so FIND_ME starts at 1-based column 13
    expect(res.matches[0].column).toBe(13);

    // Reject file path passed as cwd
    const fileAsCwd = await searchWorkspaceContent({
      cwd: path.join(dir, "cjk.ts"),
      query: "FIND_ME",
    });
    expect(fileAsCwd.ok).toBe(false);

    // AttachmentStore validation & sanitization
    const attRoot = path.join(dir, "attachments");
    const attStore = new AttachmentStore(attRoot);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const validPng = path.join(dir, "ok.png");
    const txtFile = path.join(dir, "skip.txt");
    fs.writeFileSync(validPng, pngBytes);
    fs.writeFileSync(txtFile, "not image");

    const imported = await attStore.importFiles([validPng, txtFile, path.join(dir, "missing.png")]);
    expect(imported).toHaveLength(1);
    expect(imported[0].mimeType).toBe("image/png");
    expect(fs.existsSync(imported[0].path)).toBe(true);

    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const saved = await attStore.saveDataUrl(
      `data:image/jpg;base64,${jpegBytes.toString("base64")}`,
      "../../evil/shot.jpg",
    );
    expect(saved.mimeType).toBe("image/jpeg");
    expect(saved.name).toBe("shot.jpg");

    await expect(attStore.saveDataUrl("data:image/png;base64,!!!invalid!!!")).rejects.toThrow();
    await expect(attStore.saveDataUrl("data:text/html;base64,PGgxPg==")).rejects.toThrow();
  });

  it("enforces binary magic-byte validation for PNG/JPEG/GIF/WebP in importFiles and saveDataUrl without writing invalid blobs to disk (B15)", async () => {
    const dir = makeTempDir("orch-att-magic-b15-");
    const attRoot = path.join(dir, "attachments");
    const attStore = new AttachmentStore(attRoot);

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x18]);
    const gif87Bytes = Buffer.from("GIF87a\x01\x00\x01\x00", "ascii");
    const gif89Bytes = Buffer.from("GIF89a\x01\x00\x01\x00", "ascii");
    const webpBytes = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "ascii");
    const wavBytes = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "ascii");
    const htmlDisguised = Buffer.from("<html><body>not a png</body></html>", "utf8");
    const truncatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const truncatedJpeg = Buffer.from([0xff, 0xd8]);

    // 1. Direct magic-byte detector accuracy
    expect(detectImageMimeFromMagicBytes(pngBytes)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(jpegBytes)).toBe("image/jpeg");
    expect(detectImageMimeFromMagicBytes(gif87Bytes)).toBe("image/gif");
    expect(detectImageMimeFromMagicBytes(gif89Bytes)).toBe("image/gif");
    expect(detectImageMimeFromMagicBytes(webpBytes)).toBe("image/webp");
    expect(detectImageMimeFromMagicBytes(wavBytes)).toBeNull();
    expect(detectImageMimeFromMagicBytes(htmlDisguised)).toBeNull();
    expect(detectImageMimeFromMagicBytes(truncatedPng)).toBeNull();
    expect(detectImageMimeFromMagicBytes(truncatedJpeg)).toBeNull();

    // 2. importFiles accepts all 4 real formats and silently rejects disguised HTML, truncated headers, WAV-as-webp, and mismatched extensions
    const validPngPath = path.join(dir, "ok.png");
    const validJpgPath = path.join(dir, "ok.jpeg");
    const validGifPath = path.join(dir, "ok.gif");
    const validWebpPath = path.join(dir, "ok.webp");
    const disguisedPngPath = path.join(dir, "disguised.png");
    const truncatedPngPath = path.join(dir, "truncated.png");
    const wavAsWebpPath = path.join(dir, "fake.webp");
    const pngAsJpgPath = path.join(dir, "wrong-ext.jpg");

    fs.writeFileSync(validPngPath, pngBytes);
    fs.writeFileSync(validJpgPath, jpegBytes);
    fs.writeFileSync(validGifPath, gif89Bytes);
    fs.writeFileSync(validWebpPath, webpBytes);
    fs.writeFileSync(disguisedPngPath, htmlDisguised);
    fs.writeFileSync(truncatedPngPath, truncatedPng);
    fs.writeFileSync(wavAsWebpPath, wavBytes);
    fs.writeFileSync(pngAsJpgPath, pngBytes);

    const imported = await attStore.importFiles([
      validPngPath,
      validJpgPath,
      validGifPath,
      validWebpPath,
      disguisedPngPath,
      truncatedPngPath,
      wavAsWebpPath,
      pngAsJpgPath,
    ]);
    expect(imported.map((item) => item.mimeType)).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
    ]);
    expect(fs.readdirSync(attRoot)).toHaveLength(4);

    // 3. saveDataUrl accepts all 4 real formats and rejects disguised/truncated/mismatched payloads without creating files on disk
    const savedGif = await attStore.saveDataUrl(
      `data:image/gif;base64,${gif87Bytes.toString("base64")}`,
      "anim.gif",
    );
    expect(savedGif.mimeType).toBe("image/gif");
    const savedWebp = await attStore.saveDataUrl(
      `data:image/webp;base64,${webpBytes.toString("base64")}`,
      "photo.webp",
    );
    expect(savedWebp.mimeType).toBe("image/webp");
    const countBeforeRejects = fs.readdirSync(attRoot).length;

    await expect(
      attStore.saveDataUrl(`data:image/png;base64,${htmlDisguised.toString("base64")}`, "bad.png"),
    ).rejects.toThrow("文件头");
    await expect(
      attStore.saveDataUrl(`data:image/png;base64,${truncatedPng.toString("base64")}`, "trunc.png"),
    ).rejects.toThrow("文件头");
    await expect(
      attStore.saveDataUrl(`data:image/webp;base64,${wavBytes.toString("base64")}`, "wav.webp"),
    ).rejects.toThrow("文件头");
    await expect(
      attStore.saveDataUrl(`data:image/jpeg;base64,${pngBytes.toString("base64")}`, "mismatch.jpg"),
    ).rejects.toThrow("不匹配");

    // Zero stray files created by any rejected saveDataUrl call
    expect(fs.readdirSync(attRoot)).toHaveLength(countBeforeRejects);
  });

  it("caps importFiles batch size, blocks symlinks via lstat, and rejects relative or NUL-byte paths (B17)", async () => {
    const dir = makeTempDir("orch-att-b17-");
    const attRoot = path.join(dir, "attachments");
    const attStore = new AttachmentStore(attRoot);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x05, 0x06]);

    // 1. Rejects relative paths, NUL-byte paths, and symlinks without creating attachments dir or files
    const targetPng = path.join(dir, "real-target.png");
    fs.writeFileSync(targetPng, pngBytes);
    const symlinkPng = path.join(dir, "symlinked.png");
    fs.symlinkSync(targetPng, symlinkPng);

    const rejected = await attStore.importFiles([
      "relative-image.png",
      `${targetPng}\0.png`,
      symlinkPng,
    ]);
    expect(rejected).toEqual([]);
    expect(fs.existsSync(attRoot)).toBe(false);

    // 2. Caps batch size strictly at MAX_ATTACHMENT_IMPORT_BATCH (12)
    const manyPaths: string[] = [];
    for (let i = 0; i < MAX_ATTACHMENT_IMPORT_BATCH + 4; i += 1) {
      const p = path.join(dir, `batch-${i}.png`);
      fs.writeFileSync(p, pngBytes);
      manyPaths.push(p);
    }
    const importedBatch = await attStore.importFiles(manyPaths);
    expect(importedBatch).toHaveLength(MAX_ATTACHMENT_IMPORT_BATCH);
    expect(fs.readdirSync(attRoot)).toHaveLength(MAX_ATTACHMENT_IMPORT_BATCH);
  });

  it("isolates AttachmentStore under ORCHESTRATOR_DATA_DIR and bounds AttachmentPreviewCache LRU eviction", async () => {
    const dir = makeTempDir("orch-att-isolation-");
    const customDataDir = path.join(dir, "isolated-data");
    const prevEnv = process.env.ORCHESTRATOR_DATA_DIR;
    process.env.ORCHESTRATOR_DATA_DIR = customDataDir;
    try {
      const envAttStore = new AttachmentStore();
      expect(envAttStore.rootDir).toBe(path.join(path.resolve(customDataDir), "attachments"));

      const png1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
      const png2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02]);
      const png3 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x03]);
      const a1 = await envAttStore.saveDataUrl(`data:image/png;base64,${png1.toString("base64")}`, "1.png");
      const a2 = await envAttStore.saveDataUrl(`data:image/png;base64,${png2.toString("base64")}`, "2.png");
      const a3 = await envAttStore.saveDataUrl(`data:image/png;base64,${png3.toString("base64")}`, "3.png");

      expect(path.dirname(a1.path)).toBe(path.join(path.resolve(customDataDir), "attachments"));

      // LocalStore without explicit customFilePath also resolves both state.json and attachments under ORCHESTRATOR_DATA_DIR
      const envStore = new LocalStore();
      const ws = envStore.addWorkspace(path.join(dir, "proj"));
      const th = envStore.createThread(ws.id, "codex");
      envStore.appendTurn(th.id, {
        id: "t1",
        role: "user",
        content: "img",
        attachments: [a1],
        status: "completed",
        startedAt: new Date().toISOString(),
      });
      const persistedRaw = fs.readFileSync(path.join(customDataDir, "state.json"), "utf8");
      expect(persistedRaw).not.toContain("previewDataUrl");
      expect(envStore.getThread(th.id)?.turns[0]?.attachments?.[0]?.previewDataUrl).toBe(a1.previewDataUrl);

      // AttachmentPreviewCache respects maxEntries LRU bound and refreshes when a file updates
      const cache = new AttachmentPreviewCache({ maxEntries: 2 });
      expect(cache.getPreviewDataUrl(a1.path, envAttStore.rootDir)).toBe(a1.previewDataUrl);
      expect(cache.getPreviewDataUrl(a2.path, envAttStore.rootDir)).toBe(a2.previewDataUrl);
      expect(cache.size).toBe(2);
      expect(cache.getPreviewDataUrl(a3.path, envAttStore.rootDir)).toBe(a3.previewDataUrl);
      expect(cache.size).toBe(2);

      // Updating file contents invalidates cache and returns fresh data URL
      const updatedPng3 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x99, 0x99]);
      fs.writeFileSync(a3.path, updatedPng3);
      expect(cache.getPreviewDataUrl(a3.path, envAttStore.rootDir)).toBe(
        `data:image/png;base64,${updatedPng3.toString("base64")}`,
      );
    } finally {
      if (prevEnv === undefined) {
        delete process.env.ORCHESTRATOR_DATA_DIR;
      } else {
        process.env.ORCHESTRATOR_DATA_DIR = prevEnv;
      }
    }
  });

  it("enforces symlink-free rootDir, 0700/0600 permissions, and preview magic-byte verification in AttachmentStore (B36)", async () => {
    const dir = makeTempDir("orch-b36-att-");
    const realTargetDir = path.join(dir, "real-target");
    fs.mkdirSync(realTargetDir, { recursive: true });
    const symlinkRoot = path.join(dir, "symlink-root");
    fs.symlinkSync(realTargetDir, symlinkRoot);

    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const validPngUrl = `data:image/png;base64,${validPng.toString("base64")}`;
    const srcPng = path.join(dir, "source.png");
    fs.writeFileSync(srcPng, validPng);

    // 1. Symlinked rootDir MUST be rejected by saveDataUrl and importFiles
    const symlinkStore = new AttachmentStore(symlinkRoot);
    await expect(symlinkStore.saveDataUrl(validPngUrl, "shot.png")).rejects.toThrow(/符号链接/);
    await expect(symlinkStore.importFiles([srcPng])).rejects.toThrow(/符号链接/);

    // 2. Normal AttachmentStore creates rootDir with 0700 and attachment files with 0600 (POSIX)
    const normalRoot = path.join(dir, "attachments");
    const store = new AttachmentStore(normalRoot);
    const saved = await store.saveDataUrl(validPngUrl, "shot.png");
    const imported = await store.importFiles([srcPng]);
    expect(imported).toHaveLength(1);
    if (process.platform !== "win32") {
      expect(fs.statSync(normalRoot).mode & 0o777).toBe(0o700);
      expect(fs.statSync(saved.path).mode & 0o777).toBe(0o600);
      expect(fs.statSync(imported[0].path).mode & 0o777).toBe(0o600);
    }

    // 3. AttachmentPreviewCache rejects symlinked rootDir, symlinked file, and tampered non-PNG magic bytes
    const cache = new AttachmentPreviewCache();
    expect(cache.getPreviewDataUrl(saved.path, normalRoot)).toBe(saved.previewDataUrl);

    const symlinkInRoot = path.join(normalRoot, "alias.png");
    fs.symlinkSync(saved.path, symlinkInRoot);
    expect(cache.getPreviewDataUrl(symlinkInRoot, normalRoot)).toBeUndefined();

    // Tamper saved PNG on disk into fake HTML payload -> magic-byte mismatch MUST refuse serving
    fs.writeFileSync(saved.path, "<html>not a png</html>", "utf8");
    expect(cache.getPreviewDataUrl(saved.path, normalRoot)).toBeUndefined();

    // Symlinked rootDir passed to preview cache MUST also be refused
    const symlinkToNormal = path.join(dir, "root-alias");
    fs.symlinkSync(normalRoot, symlinkToNormal);
    expect(cache.getPreviewDataUrl(imported[0].path, symlinkToNormal)).toBeUndefined();
  });
});
