import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentOrchestrator, resolveEffectiveProjectRules } from "../electron/agents/registry";
import {
  readAuthorizedLocalTarget,
  resolveAuthorizedLocalTarget,
  resolveLocalTargetPath,
  writeLocalFile,
  readLocalTarget,
} from "../electron/files/localPathResolver";
import {
  readWorkspaceRulesFile,
  writeWorkspaceAgentsMd,
} from "../electron/files/workspaceRules";
import {
  filterAuthorizedImageImportPaths,
  isAuthorizedLocalTarget,
  isAuthorizedWorkspaceAddition,
  isAuthorizedWorkspaceDirectory,
  isOwnedWebviewGuest,
  sanitizeCaptureFileName,
  UserAuthorizedPathSet,
  writeFileAtomically,
} from "../electron/security/workspaceAccess";
import { LocalStore, LocalStoreConflictError } from "../electron/store/LocalStore";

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

describe("review fixes: file mode, mutation lock, path auth, store lock", () => {
  it("preserves exact mode bits including group-writable after writeLocalFile", () => {
    const ws = makeTempDir("orch-mode-");
    const file = path.join(ws, "notes.txt");
    fs.writeFileSync(file, "one\n");
    fs.chmodSync(file, 0o664);
    const beforeMode = fs.statSync(file).mode & 0o777;
    expect(beforeMode).toBe(0o664);

    const res = writeLocalFile({
      cwd: ws,
      targetPath: "notes.txt",
      content: "two\n",
      expectedRevision: readLocalTarget({ cwd: ws, targetPath: "notes.txt" }).revision!,
    });
    expect(res.ok).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o664);
  });

  it("does not resolve relative paths via outside hint ancestors when cwd is set", () => {
    const parent = makeTempDir("orch-hint-");
    const ws = path.join(parent, "repo");
    const outside = path.join(parent, "outside");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.mkdirSync(path.join(outside, "src"), { recursive: true });
    fs.writeFileSync(path.join(ws, "src", "in.ts"), "inside\n");
    fs.writeFileSync(path.join(outside, "src", "secret.ts"), "secret\n");

    const escaped = resolveLocalTargetPath("secret.ts", ws, [
      path.join(outside, "src", "other.ts"),
    ]);
    expect(escaped).toBeNull();

    const inside = resolveLocalTargetPath("in.ts", ws, [path.join(ws, "src", "other.ts")]);
    expect(inside).toBe(path.join(ws, "src", "in.ts"));
  });

  it("rejects outside paths unless the user explicitly authorized them", () => {
    const parent = makeTempDir("orch-auth-");
    const ws = path.join(parent, "repo");
    const outsideFile = path.join(parent, "outside.txt");
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, "ok.txt"), "ok\n");
    fs.writeFileSync(outsideFile, "nope\n");

    const picked = new UserAuthorizedPathSet();
    expect(isAuthorizedLocalTarget(outsideFile, [ws], picked)).toBe(false);
    expect(isAuthorizedLocalTarget(path.join(ws, "ok.txt"), [ws], picked)).toBe(true);

    picked.add(outsideFile);
    expect(isAuthorizedLocalTarget(outsideFile, [ws], picked)).toBe(true);
  });

  it("refuses a second mutation while the per-thread mutation lock is held", async () => {
    const dir = makeTempDir("orch-mut-");
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(path.join(dir, "repo"));
    fs.mkdirSync(ws.path, { recursive: true });
    const thread = store.createThread(ws.id, "codex");
    const orchestrator = new AgentOrchestrator(store);

    expect(orchestrator.isThreadMutationPending(thread.id)).toBe(false);
    expect(orchestrator.tryBeginThreadMutation(thread.id)).toBe(true);
    expect(orchestrator.isThreadMutationPending(thread.id)).toBe(true);
    expect(orchestrator.tryBeginThreadMutation(thread.id)).toBe(false);

    const blocked = await orchestrator.mergeWorktreeThread(thread.id);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/整理状态|合并/);

    const blockedRollback = await orchestrator.rollbackToCheckpoint(thread.id, "missing");
    expect(blockedRollback.ok).toBe(false);

    orchestrator.endThreadMutation(thread.id);
    expect(orchestrator.isThreadMutationPending(thread.id)).toBe(false);
    expect(orchestrator.tryBeginThreadMutation(thread.id)).toBe(true);
    orchestrator.endThreadMutation(thread.id);
  });

  it("does not steal a write lock from a still-living owner just because mtime is old", () => {
    const dir = makeTempDir("orch-lock-");
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    store.addWorkspace(path.join(dir, "seed"));

    const lockPath = `${filePath}.write.lock`;
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, acquiredAt: Date.now() - 60_000 }),
      "utf8",
    );
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, past, past);

    expect(() => store.addWorkspace(path.join(dir, "other"))).toThrow(LocalStoreConflictError);
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockPath, "utf8")).pid).toBe(process.pid);

    fs.rmSync(lockPath, { force: true });
  });

  it("recovers a lock only when the recorded owner pid is dead", () => {
    const dir = makeTempDir("orch-lock-dead-");
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    store.addWorkspace(path.join(dir, "seed"));

    const lockPath = `${filePath}.write.lock`;
    // Extremely high pid is vanishingly unlikely to be alive on this host.
    const deadPid = 2_147_483_646;
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, acquiredAt: Date.now() }),
      "utf8",
    );

    expect(() => store.addWorkspace(path.join(dir, "recovered"))).not.toThrow();
    expect(fs.existsSync(lockPath)).toBe(false);
    const reopened = new LocalStore(filePath);
    expect(reopened.getData().workspaces.some((w) => w.path.endsWith("recovered"))).toBe(true);
  });

  it("recovers an expired lock whose contents are not valid JSON", () => {
    const dir = makeTempDir("orch-lock-corrupt-");
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    store.addWorkspace(path.join(dir, "seed"));

    const lockPath = `${filePath}.write.lock`;
    fs.writeFileSync(lockPath, "not json {{{", "utf8");
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, past, past);

    expect(() => store.addWorkspace(path.join(dir, "recovered-corrupt"))).not.toThrow();
    expect(fs.existsSync(lockPath)).toBe(false);
    const reopened = new LocalStore(filePath);
    expect(reopened.getData().workspaces.some((w) => w.path.endsWith("recovered-corrupt"))).toBe(true);
  });

  it("recovers an expired empty lock file", () => {
    const dir = makeTempDir("orch-lock-empty-");
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    store.addWorkspace(path.join(dir, "seed"));

    const lockPath = `${filePath}.write.lock`;
    fs.writeFileSync(lockPath, "", "utf8");
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, past, past);

    expect(() => store.addWorkspace(path.join(dir, "recovered-empty"))).not.toThrow();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it("does not recover a fresh corrupt lock that may still be written", () => {
    const dir = makeTempDir("orch-lock-fresh-corrupt-");
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    store.addWorkspace(path.join(dir, "seed"));

    const lockPath = `${filePath}.write.lock`;
    fs.writeFileSync(lockPath, "not json {{{", "utf8");

    expect(() => store.addWorkspace(path.join(dir, "other"))).toThrow(LocalStoreConflictError);
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(fs.readFileSync(lockPath, "utf8")).toBe("not json {{{");

    fs.rmSync(lockPath, { force: true });
  });

  it("blocks symlink escapes when reading or writing workspace rules files and resolving prompt rules", () => {
    const parent = makeTempDir("orch-rules-sec-");
    const ws = path.join(parent, "repo");
    const outside = path.join(parent, "outside");
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    const outsideSecret = path.join(outside, "secret.md");
    fs.writeFileSync(outsideSecret, "TOP_SECRET_CREDENTIAL\n", "utf8");

    // 1. Symlinked AGENTS.md pointing outside workspace must be skipped; valid CLAUDE.md inside workspace still loads
    fs.symlinkSync(outsideSecret, path.join(ws, "AGENTS.md"));
    fs.writeFileSync(path.join(ws, "CLAUDE.md"), "Inside workspace rules\n", "utf8");

    const readFallback = readWorkspaceRulesFile(ws);
    expect(readFallback.source).toBe("CLAUDE.md");
    expect(readFallback.content).toBe("Inside workspace rules\n");
    expect(readFallback.content).not.toContain("TOP_SECRET_CREDENTIAL");

    // Prompt injection helper must also refuse outside-workspace symlinks
    expect(resolveEffectiveProjectRules(ws, undefined, "codex")).toBe("Inside workspace rules");

    // writeWorkspaceAgentsMd refuses writing through an external symlink
    expect(() => writeWorkspaceAgentsMd(ws, "new rules")).toThrow(/外部路径/);
    expect(fs.readFileSync(outsideSecret, "utf8")).toBe("TOP_SECRET_CREDENTIAL\n");

    // 2. Symlinked .orchestrator directory pointing outside workspace must also be blocked
    fs.rmSync(path.join(ws, "AGENTS.md"));
    fs.rmSync(path.join(ws, "CLAUDE.md"));
    fs.writeFileSync(path.join(outside, "rules.md"), "ESCAPED_DIR_SECRET\n", "utf8");
    fs.symlinkSync(outside, path.join(ws, ".orchestrator"));
    fs.symlinkSync(outsideSecret, path.join(ws, "CLAUDE.md"));

    expect(readWorkspaceRulesFile(ws)).toEqual({ content: "", source: null });
    expect(resolveEffectiveProjectRules(ws, undefined, "codex")).toBe("");

    // 3. Dangling symlink for AGENTS.md is rejected on write and skipped on read
    fs.symlinkSync(path.join(outside, "dangling-target.md"), path.join(ws, "AGENTS.md"));
    expect(() => writeWorkspaceAgentsMd(ws, "should not write")).toThrow(/失效软链接/);
    expect(fs.existsSync(path.join(outside, "dangling-target.md"))).toBe(false);

    // 4. Symlink strictly inside the same workspace is allowed for both read and write
    fs.rmSync(path.join(ws, "AGENTS.md"));
    fs.mkdirSync(path.join(ws, "docs"), { recursive: true });
    const internalDoc = path.join(ws, "docs", "RULES.md");
    fs.writeFileSync(internalDoc, "Internal rule v1\n", "utf8");
    fs.symlinkSync(internalDoc, path.join(ws, "AGENTS.md"));

    expect(readWorkspaceRulesFile(ws)).toEqual({
      content: "Internal rule v1\n",
      source: "AGENTS.md",
    });
    writeWorkspaceAgentsMd(ws, "Internal rule v2");
    expect(fs.readFileSync(internalDoc, "utf8")).toBe("Internal rule v2\n");
    expect(fs.lstatSync(path.join(ws, "AGENTS.md")).isSymbolicLink()).toBe(true);
  });

  it("authorizes local-path read/open BEFORE disk I/O, avoids existence/path leaks, and skips content reads on open", () => {
    const parent = makeTempDir("orch-local-auth-");
    const ws = path.join(parent, "repo");
    const subWeb = path.join(ws, "web-vue", "src");
    const outside = path.join(parent, "outside");
    fs.mkdirSync(subWeb, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    const insideFile = path.join(ws, "hello.txt");
    const monorepoTarget = path.join(subWeb, "main.js");
    const monorepoHint = path.join(subWeb, "permission.js");
    const largeBinary = path.join(ws, "big-artifact.bin");
    const outsideSecret = path.join(outside, "secret.txt");
    const outsideMissing = path.join(outside, "does-not-exist.txt");
    const outsidePicked = path.join(outside, "picked.png");

    fs.writeFileSync(insideFile, "hello workspace\n", "utf8");
    fs.writeFileSync(monorepoTarget, "export const main = true;\n", "utf8");
    fs.writeFileSync(monorepoHint, "export const perm = true;\n", "utf8");
    // > 8 MiB sparse/binary file to verify open-local-path never reads file bytes
    const fd = fs.openSync(largeBinary, "w");
    try {
      fs.ftruncateSync(fd, 9 * 1024 * 1024);
    } finally {
      fs.closeSync(fd);
    }
    fs.writeFileSync(outsideSecret, "TOP_SECRET_DATA\n", "utf8");
    fs.writeFileSync(outsidePicked, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    // Symlinks inside workspace pointing outside (both file and directory)
    const escapingFileLink = path.join(ws, "escape.txt");
    const escapingDirLink = path.join(ws, "escape-dir");
    const internalLink = path.join(ws, "internal-link.txt");
    fs.symlinkSync(outsideSecret, escapingFileLink);
    fs.symlinkSync(outside, escapingDirLink);
    fs.symlinkSync(insideFile, internalLink);

    const userAuthorizedPaths = new UserAuthorizedPathSet();
    const policy = { authorizedRoots: [ws], userAuthorizedPaths };

    const openSpy = vi.spyOn(fs, "openSync");
    const readFileSpy = vi.spyOn(fs, "readFileSync");
    const accessSpy = vi.spyOn(fs, "accessSync");
    const readdirSpy = vi.spyOn(fs, "readdirSync");
    try {
      // 1. Unauthorized absolute existing vs missing paths: zero disk probes/reads, identical error, no leaked resolvedPath
      const existingRead = readAuthorizedLocalTarget({ targetPath: outsideSecret, cwd: ws }, policy);
      const missingRead = readAuthorizedLocalTarget({ targetPath: outsideMissing, cwd: ws }, policy);
      expect(existingRead).toEqual(missingRead);
      expect(existingRead.ok).toBe(false);
      expect(existingRead.resolvedPath).toBe("");
      expect(existingRead.displayPath).toBe("");
      expect(existingRead.error).toContain("安全限制");

      const existingOpen = resolveAuthorizedLocalTarget({ targetPath: outsideSecret, cwd: ws }, policy, "open");
      const missingOpen = resolveAuthorizedLocalTarget({ targetPath: outsideMissing, cwd: ws }, policy, "open");
      expect(existingOpen).toEqual(missingOpen);
      expect(existingOpen.ok).toBe(false);

      // Relative traversal & unauthorized hintPaths without cwd must also never probe/read outside disk
      const traversalRes = readAuthorizedLocalTarget({ targetPath: "../outside/secret.txt", cwd: ws }, policy);
      expect(traversalRes.ok).toBe(false);
      expect(traversalRes.resolvedPath).toBe("");
      expect(traversalRes.error).toContain("安全限制");

      const outsideHintRes = readAuthorizedLocalTarget(
        { targetPath: "secret.txt", hintPaths: [path.join(outside, "other.txt")] },
        policy,
      );
      expect(outsideHintRes.ok).toBe(false);
      expect(outsideHintRes.resolvedPath).toBe("");

      // Unauthorized cwd rejected before touching disk
      const badCwdRes = readAuthorizedLocalTarget({ targetPath: "secret.txt", cwd: outside }, policy);
      expect(badCwdRes.ok).toBe(false);
      expect(badCwdRes.resolvedPath).toBe("");
      expect(badCwdRes.error).toContain("安全限制");

      expect(openSpy).not.toHaveBeenCalled();
      expect(readFileSpy).not.toHaveBeenCalled();
      expect(accessSpy).not.toHaveBeenCalled();
      expect(readdirSpy).not.toHaveBeenCalled();

      // 2. Symlink escapes inside workspace (both direct file symlink and symlinked dir) never read bytes or leak path/existence
      const escapeFileRead = readAuthorizedLocalTarget({ targetPath: "escape.txt", cwd: ws }, policy);
      expect(escapeFileRead.ok).toBe(false);
      expect(escapeFileRead.resolvedPath).toBe("");
      expect(escapeFileRead.displayPath).toBe("");
      expect(escapeFileRead.error).toContain("安全限制");

      const escapeDirExisting = readAuthorizedLocalTarget({ targetPath: "escape-dir/secret.txt", cwd: ws }, policy);
      const escapeDirMissing = readAuthorizedLocalTarget({ targetPath: "escape-dir/does-not-exist.txt", cwd: ws }, policy);
      expect(escapeDirExisting).toEqual(escapeDirMissing);
      expect(escapeDirExisting.ok).toBe(false);
      expect(escapeDirExisting.resolvedPath).toBe("");
      expect(escapeDirExisting.error).toContain("安全限制");

      expect(openSpy).not.toHaveBeenCalled();
      expect(readFileSpy).not.toHaveBeenCalled();

      // 3. Authorized open-local-path resolution works on >8 MiB binary, hintPaths, internal symlink, and user-picked file WITHOUT reading file content
      const openLarge = resolveAuthorizedLocalTarget({ targetPath: "big-artifact.bin", cwd: ws }, policy, "open");
      expect(openLarge.ok).toBe(true);
      if (openLarge.ok) {
        expect(openLarge.realPath).toBe(fs.realpathSync(largeBinary));
      }

      const openViaHint = resolveAuthorizedLocalTarget(
        { targetPath: "src/main.js", cwd: ws, hintPaths: [monorepoHint, path.join(outside, "ignored.js")] },
        policy,
        "open",
      );
      expect(openViaHint.ok).toBe(true);
      if (openViaHint.ok) {
        expect(openViaHint.realPath).toBe(fs.realpathSync(monorepoTarget));
      }

      const openInternalLink = resolveAuthorizedLocalTarget({ targetPath: "internal-link.txt", cwd: ws }, policy, "open");
      expect(openInternalLink.ok).toBe(true);
      if (openInternalLink.ok) {
        expect(openInternalLink.realPath).toBe(fs.realpathSync(insideFile));
      }

      // User-picked external file becomes authorized without authorizing sibling outside files
      userAuthorizedPaths.add(outsidePicked);
      const openPicked = resolveAuthorizedLocalTarget({ targetPath: outsidePicked }, policy, "open");
      expect(openPicked.ok).toBe(true);
      const stillBlockedSibling = resolveAuthorizedLocalTarget({ targetPath: outsideSecret }, policy, "open");
      expect(stillBlockedSibling.ok).toBe(false);

      // Zero file-content reads across every open-local-path resolution above!
      expect(openSpy).not.toHaveBeenCalled();
      expect(readFileSpy).not.toHaveBeenCalled();

      // 4. Authorized read-local-path reads valid workspace file cleanly
      const readOk = readAuthorizedLocalTarget({ targetPath: "hello.txt", cwd: ws }, policy);
      expect(readOk.ok).toBe(true);
      expect(readOk.content).toBe("hello workspace\n");

      // 5. isAuthorizedWorkspaceDirectory allows workspace dirs & rejects outside dirs / regular files / symlink escapes
      expect(isAuthorizedWorkspaceDirectory(ws, [ws])).toBe(true);
      expect(isAuthorizedWorkspaceDirectory(subWeb, [ws])).toBe(true);
      expect(isAuthorizedWorkspaceDirectory(outside, [ws])).toBe(false);
      expect(isAuthorizedWorkspaceDirectory(insideFile, [ws])).toBe(false);
      expect(isAuthorizedWorkspaceDirectory(escapingDirLink, [ws])).toBe(false);
    } finally {
      openSpy.mockRestore();
      readFileSpy.mockRestore();
      accessSpy.mockRestore();
      readdirSpy.mockRestore();
    }
  });

  it("enforces IPC workspace addition, image import authorization, webview host ownership, and atomic export", () => {
    const parent = makeTempDir("orch-ipc-sec-");
    const ws = path.join(parent, "repo");
    const unpicked = path.join(parent, "secret-dir");
    const pickedDir = path.join(parent, "picked-dir");
    const pickedFile = path.join(parent, "not-a-dir.txt");
    const insideImg = path.join(ws, "a.png");
    const outsideImg = path.join(unpicked, "secret.png");
    const pickedImg = path.join(parent, "user-picked.png");

    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(unpicked, { recursive: true });
    fs.mkdirSync(pickedDir, { recursive: true });
    fs.writeFileSync(pickedFile, "file\n");
    fs.writeFileSync(insideImg, "img\n");
    fs.writeFileSync(outsideImg, "secret\n");
    fs.writeFileSync(pickedImg, "picked\n");

    const userPicked = new UserAuthorizedPathSet();

    // 1. add-workspace must reject unpicked directories (including `/` or arbitrary outside dirs)
    expect(isAuthorizedWorkspaceAddition(unpicked, [ws], userPicked)).toBe(false);
    expect(isAuthorizedWorkspaceAddition("/", [ws], userPicked)).toBe(false);
    expect(isAuthorizedWorkspaceAddition(`${ws}\0bad`, [ws], userPicked)).toBe(false);
    // Re-adding an already registered workspace directory is allowed
    expect(isAuthorizedWorkspaceAddition(ws, [ws], userPicked)).toBe(true);
    // Subdirectories of a workspace are not automatically registered workspaces unless picked
    expect(isAuthorizedWorkspaceAddition(pickedDir, [ws], userPicked)).toBe(false);
    userPicked.add(pickedDir);
    expect(isAuthorizedWorkspaceAddition(pickedDir, [ws], userPicked)).toBe(true);
    // Picking a regular file must still be rejected as a workspace directory
    userPicked.add(pickedFile);
    expect(isAuthorizedWorkspaceAddition(pickedFile, [ws], userPicked)).toBe(false);

    // 2. import-image-paths must drop unauthorized outside paths & NUL/relative paths
    userPicked.add(pickedImg);
    const allowedImages = filterAuthorizedImageImportPaths(
      [outsideImg, "relative.png", `${insideImg}\0x`, insideImg, pickedImg],
      [ws],
      userPicked,
      12,
    );
    expect(allowedImages).toEqual([insideImg, pickedImg]);

    // 3. capture-webview host ownership & filename sanitization
    const owner = { id: 1 };
    const other = { id: 2 };
    expect(
      isOwnedWebviewGuest(
        { isDestroyed: () => false, getType: () => "webview", hostWebContents: owner },
        owner,
      ),
    ).toBe(true);
    expect(
      isOwnedWebviewGuest(
        { isDestroyed: () => false, getType: () => "webview", hostWebContents: other },
        owner,
      ),
    ).toBe(false);
    expect(
      isOwnedWebviewGuest(
        { isDestroyed: () => false, getType: () => "window", hostWebContents: owner },
        owner,
      ),
    ).toBe(false);
    expect(
      isOwnedWebviewGuest(
        { isDestroyed: () => true, getType: () => "webview", hostWebContents: owner },
        owner,
      ),
    ).toBe(false);

    expect(sanitizeCaptureFileName("../../etc/passwd", "fallback.png")).toBe("-..-etc-passwd");
    expect(sanitizeCaptureFileName("...   ", "fallback.png")).toBe("fallback.png");
    expect(sanitizeCaptureFileName("preview\0name\n.png", "fallback.png")).toBe("preview-name-.png");
    expect(sanitizeCaptureFileName("a".repeat(200), "fallback.png").length).toBe(120);

    // 4. Atomic export writes final content cleanly and leaves no temp files behind
    const exportPath = path.join(ws, "export.md");
    writeFileAtomically(exportPath, "# Title\n\nContent\n");
    expect(fs.readFileSync(exportPath, "utf8")).toBe("# Title\n\nContent\n");
    const leftovers = fs.readdirSync(ws).filter((name) => name.includes(".tmp"));
    expect(leftovers).toEqual([]);
  });

  it("blocks destructive thread/worktree/workspace removal locks while a thread is actively running or compacting (B32)", async () => {
    const dir = makeTempDir("orch-active-del-");
    const repoDir = path.join(dir, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(repoDir);
    const idleThread = store.createThread(ws.id, "codex");
    const runningThread = store.createThread(ws.id, "codex");
    const orchestrator = new AgentOrchestrator(store);

    const internals = orchestrator as unknown as {
      activeControllers: Map<string, AbortController>;
      compactingThreads: Set<string>;
    };

    // 1. Active run controller blocks single-thread, worktree, and multi-thread workspace removal
    internals.activeControllers.set(runningThread.id, new AbortController());
    expect(orchestrator.isThreadActive(runningThread.id)).toBe(true);
    expect(orchestrator.tryBeginThreadMutation(runningThread.id)).toBe(false);

    const blockedThread = orchestrator.tryAcquireThreadsForRemoval([runningThread.id], "thread");
    expect(blockedThread.ok).toBe(false);
    if (!blockedThread.ok) expect(blockedThread.error).toMatch(/正在执行|停止运行/);

    const blockedWt = orchestrator.tryAcquireThreadsForRemoval([runningThread.id], "worktree");
    expect(blockedWt.ok).toBe(false);
    if (!blockedWt.ok) expect(blockedWt.error).toMatch(/正在执行|停止运行/);

    // Workspace removal with one idle + one active thread MUST fail and leave idle thread unlocked
    const blockedWs = orchestrator.tryAcquireThreadsForRemoval(
      [idleThread.id, runningThread.id],
      "workspace",
    );
    expect(blockedWs.ok).toBe(false);
    expect(orchestrator.isThreadMutationPending(idleThread.id)).toBe(false);
    expect(orchestrator.isThreadMutationPending(runningThread.id)).toBe(false);

    // 2. Active compaction also blocks removal locks
    internals.activeControllers.delete(runningThread.id);
    internals.compactingThreads.add(runningThread.id);
    expect(orchestrator.isThreadActive(runningThread.id)).toBe(true);
    const blockedCompacting = orchestrator.tryAcquireThreadsForRemoval([runningThread.id], "thread");
    expect(blockedCompacting.ok).toBe(false);

    // 3. Once idle, removal lock succeeds for all threads and releases cleanly
    internals.compactingThreads.delete(runningThread.id);
    expect(orchestrator.isThreadActive(runningThread.id)).toBe(false);
    const acquired = orchestrator.tryAcquireThreadsForRemoval(
      [idleThread.id, runningThread.id],
      "workspace",
    );
    expect(acquired.ok).toBe(true);
    if (acquired.ok) {
      expect(acquired.lockedThreadIds).toEqual([idleThread.id, runningThread.id]);
      for (const id of acquired.lockedThreadIds) {
        orchestrator.endThreadMutation(id);
      }
    }
    expect(orchestrator.isThreadMutationPending(idleThread.id)).toBe(false);
    expect(orchestrator.isThreadMutationPending(runningThread.id)).toBe(false);
  });

  it("closes lock FD and unlinks orphan .write.lock immediately if fs.writeSync throws while acquiring write lock (B35)", () => {
    const dir = makeTempDir("orch-lock-enospc-");
    const filePath = path.join(dir, "state.json");
    const lockPath = `${filePath}.write.lock`;
    const store = new LocalStore(filePath);
    const ws = store.addWorkspace(path.join(dir, "seed"));

    const writeSpy = vi.spyOn(fs, "writeSync").mockImplementationOnce(() => {
      const err = new Error("ENOSPC: no space left on device") as NodeJS.ErrnoException;
      err.code = "ENOSPC";
      throw err;
    });

    try {
      expect(() => store.updateWorkspaceRules(ws.id, "should fail")).toThrow(/ENOSPC/);
    } finally {
      writeSpy.mockRestore();
    }

    // Orphan 0-byte lock file MUST be gone and in-memory rules rolled back
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(store.getWorkspace(ws.id)?.rules).toBeUndefined();

    // Immediate next save succeeds cleanly without waiting 10s for stale lock expiry!
    store.updateWorkspaceRules(ws.id, "recovered ok");
    expect(store.getWorkspace(ws.id)?.rules).toBe("recovered ok");
  });
});
