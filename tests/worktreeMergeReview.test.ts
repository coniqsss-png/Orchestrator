import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentOrchestrator } from "../electron/agents/registry";
import type { AgentAdapter, AgentRunInput, AgentRunResult } from "../electron/agents/types";
import { GitService } from "../electron/git/GitService";
import { LocalStore } from "../electron/store/LocalStore";
import { AGENT_ORDER, type AgentDetection, type AgentId } from "../shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTempRepo(prefix = "orch-merge-rev-"): string {
  const repo = makeTempDir(prefix);
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "merge@orchestrator.local"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Merge Review Test"], { cwd: repo, stdio: "ignore" });
  fs.writeFileSync(path.join(repo, "file.txt"), "line1\nline2\nline3\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return repo;
}

function makeDetections(): Record<AgentId, AgentDetection> {
  const out = {} as Record<AgentId, AgentDetection>;
  for (const id of AGENT_ORDER) {
    out[id] = {
      id,
      status: "missing",
      binaryPath: null,
      runnerCommand: null,
      version: null,
      detail: "missing",
      checkedAt: "",
      models: [],
    };
  }
  out.codex = {
    id: "codex",
    status: "ready",
    binaryPath: "/codex",
    runnerCommand: "/codex",
    version: "1.0.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "gpt-5",
        name: "GPT-5",
        agentId: "codex",
        supportedEfforts: ["medium"],
        defaultEffort: "medium",
        contextWindow: 200_000,
      },
    ],
  };
  return out;
}

function waitForTurnFinished(orchestrator: AgentOrchestrator, threadId: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const unsub = orchestrator.subscribe((ev) => {
      if (ev.type === "turn-finished" && ev.threadId === threadId) {
        unsub();
        resolve();
      }
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Frozen merge review & dual-lock adoption re-check (PR 2)", () => {
  it("fails closed when review token is missing and blocks dirty targets without auto-stash or overwrite", async () => {
    const repo = createTempRepo();
    const wtBase = makeTempDir("orch-mr-wt-");
    const git = new GitService(wtBase);
    const created = await git.createWorktree(repo, "cand-1");
    expect(created.ok).toBe(true);
    fs.writeFileSync(path.join(created.worktreePath!, "feature.txt"), "v1\n", "utf8");
    const mainHeadBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const candHeadBefore = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: created.worktreePath!,
      encoding: "utf8",
    }).trim();

    // 1. Missing token MUST be rejected without creating any checkpoint commit in candidate
    const noToken = await git.mergeWorktree(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
    });
    expect(noToken.ok).toBe(false);
    expect(noToken.error).toContain("审阅快照令牌");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      mainHeadBefore,
    );
    expect(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: created.worktreePath!, encoding: "utf8" }).trim(),
    ).toBe(candHeadBefore);

    // 2. Clean review prepared, then target gets an uncommitted edit -> MUST reject with target_dirty & preserve edit
    const bundle = await git.prepareWorktreeMergeReview(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
    });
    expect(bundle.ok).toBe(true);
    expect(bundle.status).toBe("ready");
    expect(bundle.review?.candidateDirty).toBe(true);
    expect(bundle.diff).toContain("feature.txt");

    fs.writeFileSync(path.join(repo, "local-wip.txt"), "do-not-stash\n", "utf8");
    const dirtyRes = await git.mergeWorktree(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
      review: bundle.review,
    });
    expect(dirtyRes.ok).toBe(false);
    expect(dirtyRes.staleReason).toBe("target_dirty");
    expect(dirtyRes.targetDirtyPaths).toContain("local-wip.txt");
    expect(fs.readFileSync(path.join(repo, "local-wip.txt"), "utf8")).toBe("do-not-stash\n");
    expect(execFileSync("git", ["stash", "list"], { cwd: repo, encoding: "utf8" }).trim()).toBe("");
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      mainHeadBefore,
    );
  });

  it("Scenario 4: refuses silent merge when candidate is edited after review, returns refreshed review, and merges exact reviewed snapshot on re-confirm", async () => {
    const repo = createTempRepo();
    const wtBase = makeTempDir("orch-mr-s4-wt-");
    const git = new GitService(wtBase);
    const created = await git.createWorktree(repo, "cand-s4");
    expect(created.ok).toBe(true);
    const candDir = created.worktreePath!;
    const candBranch = created.branch!;

    fs.writeFileSync(path.join(candDir, "file.txt"), "line1\nreviewed-v1\nline3\n", "utf8");
    const review1 = await git.prepareWorktreeMergeReview(repo, candBranch, candDir, {
      expectedBaseBranch: "main",
    });
    expect(review1.ok && review1.status === "ready").toBe(true);
    expect(review1.diff).toContain("+reviewed-v1");

    const mainHeadBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const candHeadBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: candDir, encoding: "utf8" }).trim();

    // Candidate is modified AFTER review1 (including a brand new untracked file!)
    fs.writeFileSync(path.join(candDir, "file.txt"), "line1\nsneaky-v2\nline3\n", "utf8");
    fs.writeFileSync(path.join(candDir, "extra.txt"), "unreviewed\n", "utf8");

    const staleAttempt = await git.mergeWorktree(repo, candBranch, candDir, {
      expectedBaseBranch: "main",
      review: review1.review,
    });
    expect(staleAttempt.ok).toBe(false);
    expect(staleAttempt.staleReason).toBe("candidate_changed");
    expect(staleAttempt.refreshedReview?.review?.candidateTreeSha).not.toBe(
      review1.review?.candidateTreeSha,
    );
    expect(staleAttempt.refreshedReview?.diff).toContain("+sneaky-v2");
    expect(staleAttempt.refreshedReview?.diff).toContain("extra.txt");
    // Target HEAD and candidate HEAD remain untouched (no stray checkpoint commit!)
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      mainHeadBefore,
    );
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: candDir, encoding: "utf8" }).trim()).toBe(
      candHeadBefore,
    );

    // Re-confirming with the refreshed token merges the exact v2 + extra.txt cleanly and syncs candidate
    const okAttempt = await git.mergeWorktree(repo, candBranch, candDir, {
      expectedBaseBranch: "main",
      review: staleAttempt.refreshedReview!.review,
    });
    expect(okAttempt.ok, okAttempt.error).toBe(true);
    expect(fs.readFileSync(path.join(repo, "file.txt"), "utf8")).toContain("sneaky-v2");
    expect(fs.readFileSync(path.join(repo, "extra.txt"), "utf8")).toBe("unreviewed\n");
    // Candidate worktree was cleanly CAS-synced to the merged checkpoint without leaving uncommitted files
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: candDir, encoding: "utf8" }).trim()).toBe(
      "",
    );
    const removed = await git.removeWorktree(repo, candDir, candBranch, { baseBranch: "main" });
    expect(removed.ok, removed.error).toBe(true);
  });

  it("leaves both target and candidate completely clean and unmodified on merge conflict", async () => {
    const repo = createTempRepo();
    const wtBase = makeTempDir("orch-mr-conflict-wt-");
    const git = new GitService(wtBase);
    const created = await git.createWorktree(repo, "cand-conflict");
    expect(created.ok).toBe(true);
    const candDir = created.worktreePath!;
    const candBranch = created.branch!;

    // Both target and candidate modify line 2 differently
    fs.writeFileSync(path.join(candDir, "file.txt"), "line1\ncandidate-edit\nline3\n", "utf8");
    fs.writeFileSync(path.join(repo, "file.txt"), "line1\nmain-edit\nline3\n", "utf8");
    execFileSync("git", ["add", "file.txt"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "main edit"], { cwd: repo, stdio: "ignore" });

    const mainHeadBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const candHeadBefore = execFileSync("git", ["rev-parse", "HEAD"], { cwd: candDir, encoding: "utf8" }).trim();

    const bundle = await git.prepareWorktreeMergeReview(repo, candBranch, candDir, {
      expectedBaseBranch: "main",
    });
    expect(bundle.ok && bundle.status === "ready").toBe(true);
    expect(bundle.review?.targetAheadCount).toBe(1);

    const mergeRes = await git.mergeWorktree(repo, candBranch, candDir, {
      expectedBaseBranch: "main",
      review: bundle.review,
    });
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.staleReason).toBe("merge_conflict");
    expect(mergeRes.conflictPaths).toContain("file.txt");

    // Target has NO MERGE_HEAD, unchanged HEAD, and clean working tree (no conflict markers!)
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      mainHeadBefore,
    );
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).trim()).toBe(
      "",
    );
    expect(fs.readFileSync(path.join(repo, "file.txt"), "utf8")).not.toContain("<<<<<<<");
    // Candidate branch HEAD was NOT mutated with an unwanted checkpoint commit
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: candDir, encoding: "utf8" }).trim()).toBe(
      candHeadBefore,
    );
    expect(fs.readFileSync(path.join(candDir, "file.txt"), "utf8")).toContain("candidate-edit");
  });

  it("Scenario 5: serializes two simultaneous adopt clicks so the second re-checks against the advanced target HEAD and refuses silent merge", async () => {
    const repo = createTempRepo();
    const wtBase = makeTempDir("orch-mr-s5-wt-");
    const store = new LocalStore(path.join(makeTempDir("orch-mr-s5-store-"), "state.json"));
    const git = new GitService(wtBase);
    const orchestrator = new AgentOrchestrator(store, git);
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = makeDetections();
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        const name = input.prompt.includes("first") ? "one.txt" : "two.txt";
        fs.writeFileSync(path.join(input.cwd, name), `${name}-content\n`, "utf8");
        input.emit({ type: "text_replace", text: `wrote ${name}` });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const ws = store.addWorkspace(repo);
    const headRef = await git.getHeadRef(repo);
    const wt1 = await git.createWorktree(repo, "parallel-1");
    const wt2 = await git.createWorktree(repo, "parallel-2");
    expect(wt1.ok && wt2.ok).toBe(true);

    const t1 = store.createThread(ws.id, "codex", {
      path: wt1.worktreePath!,
      branch: wt1.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });
    const t2 = store.createThread(ws.id, "codex", {
      path: wt2.worktreePath!,
      branch: wt2.branch!,
      baseBranch: headRef.branch ?? undefined,
      baseHead: headRef.headSha ?? undefined,
    });

    const d1 = waitForTurnFinished(orchestrator, t1.id);
    const d2 = waitForTurnFinished(orchestrator, t2.id);
    await Promise.all([
      orchestrator.sendMessage({ threadId: t1.id, prompt: "first", agentId: "codex", model: "gpt-5", permissionMode: "edit" }),
      orchestrator.sendMessage({ threadId: t2.id, prompt: "second", agentId: "codex", model: "gpt-5", permissionMode: "edit" }),
    ]);
    await Promise.all([d1, d2]);

    // Both users prepare frozen reviews against the SAME initial main HEAD (even touching disjoint files!)
    const [rev1, rev2] = await Promise.all([
      orchestrator.prepareWorktreeMergeReview(t1.id),
      orchestrator.prepareWorktreeMergeReview(t2.id),
    ]);
    expect(rev1.ok && rev1.status === "ready").toBe(true);
    expect(rev2.ok && rev2.status === "ready").toBe(true);
    expect(rev1.review?.targetHeadSha).toBe(rev2.review?.targetHeadSha);

    // Click merge simultaneously on both threads!
    const [res1, res2] = await Promise.all([
      orchestrator.mergeWorktreeThread(t1.id, rev1.review),
      orchestrator.mergeWorktreeThread(t2.id, rev2.review),
    ]);

    const winners = [res1, res2].filter((r) => r.ok);
    const losers = [res1, res2].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    const newMainHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    expect(losers[0].staleReason).toBe("target_advanced");
    expect(losers[0].refreshedReview?.review?.targetHeadSha).toBe(newMainHead);
    expect(losers[0].refreshedReview?.review?.targetAheadCount).toBeGreaterThanOrEqual(1);

    // Only the winning file is in main so far; the loser was NOT silently merged!
    const hasOne = fs.existsSync(path.join(repo, "one.txt"));
    const hasTwo = fs.existsSync(path.join(repo, "two.txt"));
    expect(hasOne !== hasTwo).toBe(true);

    // Re-confirming the second merge with its refreshedReview token succeeds cleanly
    const loserThreadId = res1.ok ? t2.id : t1.id;
    const secondOk = await orchestrator.mergeWorktreeThread(
      loserThreadId,
      losers[0].refreshedReview!.review,
    );
    expect(secondOk.ok, secondOk.error).toBe(true);
    expect(fs.existsSync(path.join(repo, "one.txt"))).toBe(true);
    expect(fs.existsSync(path.join(repo, "two.txt"))).toBe(true);
  });

  it("Scenario 5b: serializes two simultaneous adoptParallelWorktree clicks within the same thread", async () => {
    const repo = createTempRepo("orch-mr-s5b-");
    const wtBase = makeTempDir("orch-mr-s5b-wt-");
    const store = new LocalStore(path.join(makeTempDir("orch-mr-s5b-store-"), "state.json"));
    const git = new GitService(wtBase);
    const orchestrator = new AgentOrchestrator(store, git);
    const ws = store.addWorkspace(repo);
    const thread = store.createThread(ws.id, "codex");
    const headRef = await git.getHeadRef(repo);

    const wt1 = await git.createWorktree(repo, "sib-1");
    const wt2 = await git.createWorktree(repo, "sib-2");
    expect(wt1.ok && wt2.ok).toBe(true);
    fs.writeFileSync(path.join(wt1.worktreePath!, "sib1.txt"), "s1\n", "utf8");
    fs.writeFileSync(path.join(wt2.worktreePath!, "sib2.txt"), "s2\n", "utf8");

    store.appendTurn(thread.id, {
      id: "u_s5b",
      role: "user",
      content: "compare",
      status: "completed",
      startedAt: "2026-12-15T00:00:00Z",
      finishedAt: "2026-12-15T00:00:00Z",
    });
    store.appendTurn(thread.id, {
      id: "a_s5b_1",
      role: "assistant",
      agentId: "codex",
      parallelGroupId: "pg_1",
      parallelWorktree: {
        path: wt1.worktreePath!,
        branch: wt1.branch!,
        baseCwd: repo,
        baseBranch: headRef.branch ?? undefined,
        baseHead: headRef.headSha ?? undefined,
        status: "active",
      },
      content: "c1",
      status: "completed",
      startedAt: "2026-12-15T00:00:01Z",
      finishedAt: "2026-12-15T00:00:02Z",
    });
    store.appendTurn(thread.id, {
      id: "a_s5b_2",
      role: "assistant",
      agentId: "codex",
      parallelGroupId: "pg_1",
      parallelWorktree: {
        path: wt2.worktreePath!,
        branch: wt2.branch!,
        baseCwd: repo,
        baseBranch: headRef.branch ?? undefined,
        baseHead: headRef.headSha ?? undefined,
        status: "active",
      },
      content: "c2",
      status: "completed",
      startedAt: "2026-12-15T00:00:01Z",
      finishedAt: "2026-12-15T00:00:02Z",
    });

    const [r1, r2] = await Promise.all([
      orchestrator.prepareParallelAdoptionReview(thread.id, "a_s5b_1"),
      orchestrator.prepareParallelAdoptionReview(thread.id, "a_s5b_2"),
    ]);
    expect(r1.ok && r1.status === "ready").toBe(true);
    expect(r2.ok && r2.status === "ready").toBe(true);

    const [res1, res2] = await Promise.all([
      orchestrator.adoptParallelWorktree(thread.id, "a_s5b_1", r1.review),
      orchestrator.adoptParallelWorktree(thread.id, "a_s5b_2", r2.review),
    ]);
    const winners = [res1, res2].filter((r) => r.ok);
    const losers = [res1, res2].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].staleReason).toBe("target_advanced");
    expect(losers[0].refreshedReview?.review?.targetHeadSha).toBe(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    );
  });

  it("rejects mergeWorktree when an external commit advances target right before git merge", async () => {
    const repo = createTempRepo("orch-mr-toctou-");
    const wtBase = makeTempDir("orch-mr-toctou-wt-");
    const git = new GitService(wtBase);
    const created = await git.createWorktree(repo, "cand-toctou");
    expect(created.ok).toBe(true);
    fs.writeFileSync(path.join(created.worktreePath!, "cand.txt"), "ok\n", "utf8");

    const bundle = await git.prepareWorktreeMergeReview(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
    });
    expect(bundle.ok && bundle.status === "ready").toBe(true);

    // Inject an external commit onto main right after precheckMergeConflicts (before `git merge --no-ff`)
    const gitAny = git as unknown as {
      precheckMergeConflicts: (
        root: string,
        head: string,
        src: string,
      ) => Promise<{ supported: boolean; conflicted: boolean; conflictPaths: string[] }>;
    };
    const origPrecheck = gitAny.precheckMergeConflicts.bind(git);
    gitAny.precheckMergeConflicts = async (root, head, src) => {
      const res = await origPrecheck(root, head, src);
      fs.writeFileSync(path.join(repo, "external.txt"), "raced\n", "utf8");
      execFileSync("git", ["add", "external.txt"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "external advance"], { cwd: repo, stdio: "ignore" });
      return res;
    };

    const mergeRes = await git.mergeWorktree(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
      review: bundle.review,
    });
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.staleReason).toBe("target_advanced");
    expect(fs.existsSync(path.join(repo, "cand.txt"))).toBe(false);
    expect(mergeRes.refreshedReview?.review?.targetHeadSha).toBe(
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
    );
  });

  it("preserves verbatim CJK and space conflict filenames via NUL-delimited merge-tree precheck", async () => {
    const repo = createTempRepo("orch-mr-cjk-");
    const cjkName = "中文 文件.txt";
    fs.writeFileSync(path.join(repo, cjkName), "base\n", "utf8");
    execFileSync("git", ["add", cjkName], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "add cjk"], { cwd: repo, stdio: "ignore" });

    const wtBase = makeTempDir("orch-mr-cjk-wt-");
    const git = new GitService(wtBase);
    const created = await git.createWorktree(repo, "cand-cjk");
    expect(created.ok).toBe(true);
    fs.writeFileSync(path.join(created.worktreePath!, cjkName), "candidate\n", "utf8");
    fs.writeFileSync(path.join(repo, cjkName), "main\n", "utf8");
    execFileSync("git", ["add", cjkName], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "main cjk"], { cwd: repo, stdio: "ignore" });

    const bundle = await git.prepareWorktreeMergeReview(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
    });
    expect(bundle.ok && bundle.status === "ready").toBe(true);
    const mergeRes = await git.mergeWorktree(repo, created.branch!, created.worktreePath!, {
      expectedBaseBranch: "main",
      review: bundle.review,
    });
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.staleReason).toBe("merge_conflict");
    expect(mergeRes.conflictPaths).toContain(cjkName);
  });
});
