import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentOrchestrator, resolveEffectiveProjectRules } from "../electron/agents/registry";
import {
  resolveLocalTargetPath,
  writeLocalFile,
  readLocalTarget,
} from "../electron/files/localPathResolver";
import {
  readWorkspaceRulesFile,
  writeWorkspaceAgentsMd,
} from "../electron/files/workspaceRules";
import {
  isAuthorizedLocalTarget,
  UserAuthorizedPathSet,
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
});
