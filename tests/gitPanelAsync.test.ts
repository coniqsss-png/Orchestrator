import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitService } from "../electron/git/GitService";
import type { GitStatusSnapshot, OrchestratorApi, Thread, Workspace } from "../shared/types";

type HookEntry =
  | { kind: "state"; value: unknown }
  | { kind: "ref"; current: unknown }
  | { kind: "memo"; deps: unknown[] | undefined; value: unknown }
  | { kind: "effect"; deps: unknown[] | undefined; cleanup?: () => void };

const hookRuntime = {
  hooks: [] as HookEntry[],
  cursor: 0,
  pendingEffects: [] as Array<{ idx: number; fn: () => void | (() => void) }>,
  onStateChange: null as (() => void) | null,
};

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    memo: <T,>(component: T) => component,
    useState: <T,>(initial: T | (() => T)) => {
      const idx = hookRuntime.cursor++;
      if (!hookRuntime.hooks[idx]) {
        const value = typeof initial === "function" ? (initial as () => T)() : initial;
        hookRuntime.hooks[idx] = { kind: "state", value };
      }
      const entry = hookRuntime.hooks[idx] as { kind: "state"; value: T };
      const setState = (next: T | ((prev: T) => T)) => {
        const resolved = typeof next === "function" ? (next as (prev: T) => T)(entry.value) : next;
        if (!Object.is(entry.value, resolved)) {
          entry.value = resolved;
          hookRuntime.onStateChange?.();
        }
      };
      return [entry.value, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      const idx = hookRuntime.cursor++;
      if (!hookRuntime.hooks[idx]) {
        hookRuntime.hooks[idx] = { kind: "ref", current: initial };
      }
      return hookRuntime.hooks[idx] as { current: T };
    },
    useMemo: <T,>(factory: () => T, deps?: unknown[]) => {
      const idx = hookRuntime.cursor++;
      const prev = hookRuntime.hooks[idx] as { kind: "memo"; deps?: unknown[]; value: T } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory();
        hookRuntime.hooks[idx] = { kind: "memo", deps, value };
        return value;
      }
      return prev.value;
    },
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps?: unknown[]) => {
      const idx = hookRuntime.cursor++;
      const prev = hookRuntime.hooks[idx] as { kind: "memo"; deps?: unknown[]; value: T } | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        hookRuntime.hooks[idx] = { kind: "memo", deps, value: fn };
        return fn;
      }
      return prev.value;
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const idx = hookRuntime.cursor++;
      const prev = hookRuntime.hooks[idx] as
        | { kind: "effect"; deps?: unknown[]; cleanup?: () => void }
        | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        hookRuntime.hooks[idx] = { kind: "effect", deps, cleanup: prev?.cleanup };
        hookRuntime.pendingEffects.push({ idx, fn });
      }
    },
  };
});

import { GitPanel, type GitPanelProps } from "../src/components/GitPanel";

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-gitpanel-async-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "panel@orchestrator.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Panel Async"], { cwd: dir, stdio: "ignore" });
  return dir;
}

function collectNodes(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out);
    return out;
  }
  const el = node as ReactElement<{ children?: unknown }>;
  if ("type" in el && "props" in el) {
    out.push(el);
    if (el.props?.children !== undefined) {
      collectNodes(el.props.children, out);
    }
  }
  return out;
}

function extractText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(extractText).join("");
  const el = node as ReactElement<{ children?: unknown }>;
  return el.props?.children !== undefined ? extractText(el.props.children) : "";
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for GitPanel async state");
}

function mountGitPanel(props: GitPanelProps) {
  hookRuntime.hooks = [];
  hookRuntime.cursor = 0;
  hookRuntime.pendingEffects = [];
  let currentProps = props;
  let tree: ReactElement | null = null;
  let dirty = false;

  const renderCycle = () => {
    let safety = 0;
    do {
      dirty = false;
      hookRuntime.cursor = 0;
      hookRuntime.pendingEffects = [];
      tree = (GitPanel as unknown as (p: GitPanelProps) => ReactElement)(currentProps);
      const effects = hookRuntime.pendingEffects.splice(0);
      for (const eff of effects) {
        const entry = hookRuntime.hooks[eff.idx] as {
          kind: "effect";
          deps?: unknown[];
          cleanup?: () => void;
        };
        entry.cleanup?.();
        const nextCleanup = eff.fn();
        entry.cleanup = typeof nextCleanup === "function" ? nextCleanup : undefined;
      }
      safety += 1;
    } while (dirty && safety < 25);
  };

  hookRuntime.onStateChange = () => {
    dirty = true;
    queueMicrotask(() => {
      if (dirty) renderCycle();
    });
  };

  renderCycle();

  return {
    getTree: () => {
      if (dirty) renderCycle();
      return tree!;
    },
    rerender: (nextProps: GitPanelProps) => {
      currentProps = nextProps;
      renderCycle();
    },
    unmount: () => {
      hookRuntime.onStateChange = null;
      for (const entry of hookRuntime.hooks) {
        if (entry.kind === "effect") {
          entry.cleanup?.();
        }
      }
      hookRuntime.hooks = [];
    },
  };
}

function makeFixtureProps(repoPath: string): GitPanelProps {
  const workspace: Workspace = {
    id: "ws-async",
    name: "AsyncRepo",
    path: repoPath,
    createdAt: "2026-12-15T00:00:00Z",
    lastOpenedAt: "2026-12-15T00:00:00Z",
  };
  const thread: Thread = {
    id: "thr-async",
    workspaceId: "ws-async",
    title: "Async GitPanel",
    agentId: "codex",
    permissionMode: "edit",
    model: "gpt-5",
    providerSessionIds: {},
    turns: [],
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
  };
  return {
    workspace,
    thread,
    effectiveCwd: repoPath,
    refreshSignal: 0,
    embedded: false,
    active: true,
    onClearSession: async () => {},
  };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("GitPanel live async refresh & commit review binding (P0-1)", () => {
  it("re-syncs staged preview after external soft reset keeping identical indexTreeSha (soft scenario)", async () => {
    const repo = createTempRepo();
    fs.writeFileSync(path.join(repo, "test.txt"), "v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "c1"], { cwd: repo, stdio: "ignore" });

    fs.writeFileSync(path.join(repo, "test.txt"), "v2\n", "utf8");
    fs.writeFileSync(path.join(repo, "other.txt"), "extra\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "c2"], { cwd: repo, stdio: "ignore" });

    // Stage deleting other.txt -> index has { test.txt: v2 }; diff vs c2 is deleting other.txt only
    execFileSync("git", ["rm", "-q", "other.txt"], { cwd: repo, stdio: "ignore" });
    const indexTreeBeforeSoft = execFileSync("git", ["write-tree"], { cwd: repo, encoding: "utf8" }).trim();

    const git = new GitService(path.join(repo, ".wt"));
    const committedTokens: Array<unknown> = [];
    const mockApi: Partial<OrchestratorApi> = {
      getGitStatus: (cwd) => git.getStatus(cwd),
      getGitDiff: (cwd, filePath, staged) => git.getDiff(cwd, filePath, staged),
      getCheckpointDiff: (cwd, beforeTree, afterTree) => git.getCheckpointDiff(cwd, beforeTree, afterTree),
      stageFile: (cwd, filePath) => git.stageFile(cwd, filePath),
      unstageFile: (cwd, filePath) => git.unstageFile(cwd, filePath),
      stageAll: (cwd) => git.stageAll(cwd),
      commitGit: async (cwd, msg, review) => {
        const res = await git.commit(cwd, msg, review);
        committedTokens.push(review);
        return res;
      },
      openInFinder: async () => {},
      openInTerminal: async () => {},
    };
    (globalThis as { window?: unknown }).window = {
      orchestrator: mockApi,
      setTimeout,
      clearTimeout,
    };

    const mounted = mountGitPanel(makeFixtureProps(repo));
    await waitUntil(() => collectNodes(mounted.getTree()).some((el) => el.type === "pre"));

    // Preview initially shows deleting other.txt
    const initialPres = collectNodes(mounted.getTree()).filter((el) => el.type === "pre");
    expect(initialPres).toHaveLength(1);
    const initialDiffText = extractText(initialPres[0]);
    expect(initialDiffText).toContain("other.txt");
    expect(initialDiffText).not.toContain("test.txt");

    // External soft reset keeps the EXACT same indexTreeSha & stagedCount (1) while switching HEAD to c1!
    execFileSync("git", ["reset", "--soft", "HEAD~1"], { cwd: repo, stdio: "ignore" });
    expect(execFileSync("git", ["write-tree"], { cwd: repo, encoding: "utf8" }).trim()).toBe(indexTreeBeforeSoft);

    // Trigger Refresh button and wait until preview switches to test.txt
    const refreshBtn = collectNodes(mounted.getTree()).find(
      (el) => el.type === "button" && (el.props as { title?: string }).title === "刷新",
    )!;
    expect(refreshBtn).toBeDefined();
    (refreshBtn.props as { onClick: () => void }).onClick();
    await waitUntil(() => {
      const pres = collectNodes(mounted.getTree()).filter((el) => el.type === "pre");
      return pres.length === 1 && extractText(pres[0]).includes("test.txt");
    });

    // Rendered preview MUST now show test.txt and MUST NOT show stale other.txt deletion
    const updatedPres = collectNodes(mounted.getTree()).filter((el) => el.type === "pre");
    expect(updatedPres).toHaveLength(1);
    const updatedDiffText = extractText(updatedPres[0]);
    expect(updatedDiffText).toContain("test.txt");
    expect(updatedDiffText).not.toContain("other.txt");

    // Fill commit message and click Commit
    const msgInput = collectNodes(mounted.getTree()).find(
      (el) => el.type === "input" && (el.props as { placeholder?: string }).placeholder === "输入提交信息…",
    )!;
    (msgInput.props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: "feat: verified soft reset commit" },
    });
    await waitUntil(() => {
      const btn = collectNodes(mounted.getTree()).find(
        (el) => el.type === "button" && extractText(el).includes("提交") && !extractText(el).includes("全部"),
      );
      return Boolean(btn && (btn.props as { disabled?: boolean }).disabled === false);
    });

    const commitBtn = collectNodes(mounted.getTree()).find(
      (el) => el.type === "button" && extractText(el).includes("提交") && !extractText(el).includes("全部"),
    )!;
    expect((commitBtn.props as { disabled?: boolean }).disabled).toBe(false);
    await (commitBtn.props as { onClick: () => Promise<void> | void }).onClick();
    await waitUntil(() => committedTokens.length === 1);

    expect(committedTokens).toHaveLength(1);
    const committedFiles = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(committedFiles).toEqual(["test.txt"]);

    mounted.unmount();
  });

  it("disables button, Enter, and commit handler while fallback diff is delayed or failed, and commits only after displayed preview matches (delayed scenario)", async () => {
    const repo = createTempRepo();
    fs.writeFileSync(path.join(repo, "a.txt"), "a-v1\n", "utf8");
    fs.writeFileSync(path.join(repo, "b.txt"), "b-v1\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

    // Stage A first
    fs.writeFileSync(path.join(repo, "a.txt"), "a-v2\n", "utf8");
    execFileSync("git", ["add", "a.txt"], { cwd: repo, stdio: "ignore" });

    const git = new GitService(path.join(repo, ".wt"));
    let deferDiff = false;
    let failDiff = false;
    let resolveDeferredDiff: ((diff: string) => void) | null = null;
    let commitCallCount = 0;
    let commitCompletedCount = 0;

    // Strip inline commitStagedDiff to exercise async fallback diff loading (getCheckpointDiff)
    const stripInlineDiff = (snap: GitStatusSnapshot): GitStatusSnapshot => ({
      ...snap,
      commitStagedDiff: undefined,
    });

    const mockApi: Partial<OrchestratorApi> = {
      getGitStatus: async (cwd) => stripInlineDiff(await git.getStatus(cwd)),
      getGitDiff: (cwd, filePath, staged) => git.getDiff(cwd, filePath, staged),
      getCheckpointDiff: async (cwd, beforeTree, afterTree) => {
        if (failDiff) {
          throw new Error("simulated diff IPC timeout");
        }
        const realDiff = await git.getCheckpointDiff(cwd, beforeTree, afterTree);
        if (deferDiff) {
          return new Promise<string>((resolve) => {
            resolveDeferredDiff = () => resolve(realDiff);
          });
        }
        return realDiff;
      },
      stageFile: async (cwd, filePath) => stripInlineDiff(await git.stageFile(cwd, filePath)),
      unstageFile: async (cwd, filePath) => stripInlineDiff(await git.unstageFile(cwd, filePath)),
      stageAll: async (cwd) => stripInlineDiff(await git.stageAll(cwd)),
      commitGit: async (cwd, msg, review) => {
        commitCallCount += 1;
        const res = await git.commit(cwd, msg, review);
        commitCompletedCount += 1;
        return res;
      },
      openInFinder: async () => {},
      openInTerminal: async () => {},
    };
    (globalThis as { window?: unknown }).window = {
      orchestrator: mockApi,
      setTimeout,
      clearTimeout,
    };

    const mounted = mountGitPanel(makeFixtureProps(repo));
    await waitUntil(() => collectNodes(mounted.getTree()).some((el) => el.type === "pre"));

    // Preview A is loaded and displayed
    const preA = collectNodes(mounted.getTree()).find((el) => el.type === "pre")!;
    expect(extractText(preA)).toContain("a-v2");

    // Enter commit message
    const getInput = () =>
      collectNodes(mounted.getTree()).find(
        (el) => el.type === "input" && (el.props as { placeholder?: string }).placeholder === "输入提交信息…",
      )!;
    const getCommitBtn = () =>
      collectNodes(mounted.getTree()).find(
        (el) => el.type === "button" && extractText(el).includes("提交") && !extractText(el).includes("全部"),
      )!;

    (getInput().props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: "feat: delayed review test" },
    });
    await waitUntil(() => (getCommitBtn().props as { disabled?: boolean }).disabled === false);
    expect((getCommitBtn().props as { disabled?: boolean }).disabled).toBe(false);

    // Stage B externally and delay B's diff fetch
    fs.writeFileSync(path.join(repo, "b.txt"), "b-v2\n", "utf8");
    execFileSync("git", ["add", "b.txt"], { cwd: repo, stdio: "ignore" });
    deferDiff = true;

    const refreshBtn = collectNodes(mounted.getTree()).find(
      (el) => el.type === "button" && (el.props as { title?: string }).title === "刷新",
    )!;
    (refreshBtn.props as { onClick: () => void }).onClick();
    await waitUntil(() => resolveDeferredDiff !== null);

    // While B's preview is still loading: stale A preview MUST be invalidated, button disabled, Enter & direct click blocked!
    expect(collectNodes(mounted.getTree()).filter((el) => el.type === "pre")).toHaveLength(0);
    expect(extractText(mounted.getTree())).toContain("正在同步即将提交的暂存差异");
    expect((getCommitBtn().props as { disabled?: boolean }).disabled).toBe(true);

    (getInput().props as { onKeyDown: (e: { key: string; preventDefault: () => void }) => void }).onKeyDown({
      key: "Enter",
      preventDefault: () => {},
    });
    await (getCommitBtn().props as { onClick: () => Promise<void> | void }).onClick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(commitCallCount).toBe(0);

    // Now resolve B's delayed diff -> preview shows BOTH a-v2 and b-v2, button re-enables!
    expect(resolveDeferredDiff).not.toBeNull();
    resolveDeferredDiff!("");
    deferDiff = false;
    await waitUntil(() => {
      const pre = collectNodes(mounted.getTree()).find((el) => el.type === "pre");
      return Boolean(pre && extractText(pre).includes("b-v2"));
    });

    const preB = collectNodes(mounted.getTree()).find((el) => el.type === "pre")!;
    expect(extractText(preB)).toContain("b-v2");
    expect((getCommitBtn().props as { disabled?: boolean }).disabled).toBe(false);

    // Also test diff failure -> button disabled, error surfaced, direct click & Enter blocked!
    fs.writeFileSync(path.join(repo, "b.txt"), "b-v3\n", "utf8");
    execFileSync("git", ["add", "b.txt"], { cwd: repo, stdio: "ignore" });
    failDiff = true;
    (refreshBtn.props as { onClick: () => void }).onClick();
    await waitUntil(() => extractText(mounted.getTree()).includes("暂存差异加载失败"));

    expect(extractText(mounted.getTree())).toContain("暂存差异加载失败");
    expect((getCommitBtn().props as { disabled?: boolean }).disabled).toBe(true);
    (getInput().props as { onKeyDown: (e: { key: string; preventDefault: () => void }) => void }).onKeyDown({
      key: "Enter",
      preventDefault: () => {},
    });
    await (getCommitBtn().props as { onClick: () => Promise<void> | void }).onClick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(commitCallCount).toBe(0);

    // Recover diff fetch -> refresh -> commit succeeds with exact displayed B-v3 preview
    failDiff = false;
    (refreshBtn.props as { onClick: () => void }).onClick();
    await waitUntil(() => {
      const pre = collectNodes(mounted.getTree()).find((el) => el.type === "pre");
      return Boolean(pre && extractText(pre).includes("b-v3"));
    });
    expect(extractText(collectNodes(mounted.getTree()).find((el) => el.type === "pre")!)).toContain("b-v3");
    expect((getCommitBtn().props as { disabled?: boolean }).disabled).toBe(false);

    await (getCommitBtn().props as { onClick: () => Promise<void> | void }).onClick();
    await waitUntil(() => commitCompletedCount === 1);
    expect(commitCallCount).toBe(1);
    expect(execFileSync("git", ["show", "HEAD:b.txt"], { cwd: repo, encoding: "utf8" })).toBe("b-v3\n");

    mounted.unmount();
  });
});
