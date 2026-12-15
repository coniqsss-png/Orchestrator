import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentOrchestrator } from "../electron/agents/registry";
import type { AgentAdapter, AgentRunInput, AgentRunResult } from "../electron/agents/types";
import { AttachmentStore } from "../electron/attachments/AttachmentStore";
import {
  LocalStore,
  LocalStoreConflictError,
  MAX_AGENT_ENV_VARS,
  MAX_SLASH_COMMANDS,
  sanitizeTurnForStorage,
} from "../electron/store/LocalStore";
import { AGENT_DESCRIPTORS, type ActivatedSkillRecord, type AgentDetection, type AgentId, type Turn } from "../shared/types";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalStore", () => {
  it("persists workspaces, threads, turns, and recovers interrupted runs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-store-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");

    const store1 = new LocalStore(filePath);
    const ws = store1.addWorkspace("/tmp/demo-project");
    const thread = store1.createThread(ws.id, "zcode");

    store1.appendTurn(thread.id, {
      id: "turn_user",
      role: "user",
      content: "帮我检查一下启动脚本",
      status: "completed",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });
    store1.appendTurn(thread.id, {
      id: "turn_ai",
      role: "assistant",
      agentId: "zcode",
      content: "正在检查…",
      toolCalls: [{ id: "tc_run", name: "bash", status: "running", summary: "npm test" }],
      status: "running",
      startedAt: new Date().toISOString(),
    });
    store1.setProviderSessionId(thread.id, "zcode", "sess_z_42");

    const store2 = new LocalStore(filePath);
    const reloaded = store2.getThread(thread.id);
    expect(reloaded).toBeDefined();
    expect(reloaded?.title).toBe("帮我检查一下启动脚本");
    expect(reloaded?.providerSessionIds.zcode).toBe("sess_z_42");
    expect(reloaded?.turns[1]?.status).toBe("aborted");
    expect(reloaded?.turns[1]?.toolCalls?.[0]?.status).toBe("error");
    // Atomic save must not leave stale .tmp files behind
    expect(fs.readdirSync(dir).some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("backs up corrupt or non-object state.json before falling back to defaults", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-corrupt-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");
    fs.writeFileSync(filePath, "{not valid json", "utf8");

    const store = new LocalStore(filePath);
    expect(store.getData().workspaces).toEqual([]);
    const backups = fs.readdirSync(dir).filter((name) => name.includes(".corrupt-"));
    expect(backups.length).toBe(1);
    expect(fs.readFileSync(path.join(dir, backups[0]!), "utf8")).toBe("{not valid json");

    // Non-object JSON (e.g. `null`) is also backed up instead of crashing
    const nullFile = path.join(dir, "null-state.json");
    fs.writeFileSync(nullFile, "null", "utf8");
    const storeNull = new LocalStore(nullFile);
    expect(storeNull.getData().threads).toEqual([]);
    expect(
      fs.readdirSync(dir).some((name) => name.startsWith("null-state.json.corrupt-")),
    ).toBe(true);
  });

  it("guards thread/agent mutations against invalid inputs and clears all member session keys", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-mutations-"));
    tempDirs.push(dir);
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws1 = store.addWorkspace(path.join(dir, "ws1"));
    const ws2 = store.addWorkspace(path.join(dir, "ws2"));

    // getWorkspace returns a defensive clone
    const wsCopy = store.getWorkspace(ws1.id)!;
    wsCopy.name = "MUTATED";
    expect(store.getWorkspace(ws1.id)?.name).not.toBe("MUTATED");

    const group = store.createGroupThread({
      workspaceId: ws1.id,
      title: "测试群",
      groupMaxRounds: Number.NaN,
      members: [
        {
          id: "codex::gpt-5",
          agentId: "codex",
          model: "gpt-5",
          handle: "Codex/GPT-5",
          role: "主程",
          reasoningEffort: "high",
        },
        {
          id: "codex::o3",
          agentId: "codex",
          model: "o3",
          handle: "Codex/o3",
          role: "评审",
          reasoningEffort: "medium",
        },
      ],
    });
    expect(group.groupMaxRounds).toBe(6);

    // Invalid agentId and NaN numbers must not crash or write NaN
    store.updateThreadSettings(group.id, {
      agentId: "non-existent-agent" as never,
      groupMaxRounds: Number.NaN,
      maxAutoRelays: Number.POSITIVE_INFINITY,
    });
    expect(store.getThread(group.id)?.agentId).toBe("codex");
    expect(store.getThread(group.id)?.groupMaxRounds).toBe(6);

    // Removing a member cleans up stale memberEfforts too
    store.updateThreadSettings(group.id, {
      members: [group.members![0]!],
    });
    expect(store.getThread(group.id)?.memberEfforts?.["codex::o3"]).toBeUndefined();
    expect(store.getThread(group.id)?.memberEfforts?.["codex::gpt-5"]).toBe("high");

    // Switching workspaceId clears pendingRelay as well as sessions
    store.setPendingRelay(group.id, {
      fromHandle: "Codex/GPT-5",
      toParticipantKey: "codex::gpt-5",
      toHandle: "Codex/GPT-5",
      toAgentId: "codex",
      toModel: "gpt-5",
      supportedEfforts: ["high"],
      note: "handoff",
      createdAt: new Date().toISOString(),
    });
    store.updateThreadSettings(group.id, { workspaceId: ws2.id });
    expect(store.getThread(group.id)?.pendingRelay).toBeUndefined();

    // clearThreadSession without memberId clears both providerSessionIds and memberSessionIds for that agent
    store.setProviderSessionId(group.id, "codex", "sess_main");
    store.setProviderSessionId(group.id, "codex", "sess_m1", "codex::gpt-5");
    store.setProviderSessionId(group.id, "codex", "sess_m2", "codex::o3");
    // Clearing or compacting a secondary member preserves primary providerSessionIds
    store.compactThreadSession(group.id, "codex", "codex::o3", "summary for o3");
    expect(store.getThread(group.id)?.memberSessionIds?.["codex::o3"]).toBeUndefined();
    expect(store.getThread(group.id)?.providerSessionIds.codex).toBe("sess_main");
    store.clearThreadSession(group.id, "codex", "codex::o3");
    expect(store.getThread(group.id)?.memberSessionIds?.["codex::o3"]).toBeUndefined();
    expect(store.getThread(group.id)?.providerSessionIds.codex).toBe("sess_main");
    // Clearing without memberId clears all codex session keys
    store.clearThreadSession(group.id, "codex");
    expect(store.getThread(group.id)?.providerSessionIds.codex).toBeUndefined();
    expect(store.getThread(group.id)?.memberSessionIds?.["codex::gpt-5"]).toBeUndefined();

    // Forking while a turn is running marks cloned turn aborted instead of stuck running
    store.appendTurn(group.id, {
      id: "turn_live",
      role: "assistant",
      agentId: "codex",
      content: "streaming...",
      toolCalls: [{ id: "tc_live", name: "bash", status: "running" }],
      status: "running",
      startedAt: new Date().toISOString(),
    });
    const forked = store.forkThread(group.id, "turn_live");
    expect(forked?.turns[0]?.status).toBe("aborted");
    expect(forked?.turns[0]?.toolCalls?.[0]?.status).toBe("error");

    // Unknown agentId in updateAgentConfig throws a clean error
    expect(() => store.updateAgentConfig("bad-agent" as never, { model: "x" })).toThrow();
  });

  it("non-destructively merges missing built-in slash commands while preserving user edits and custom commands", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-slash-merge-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");

    // Seed an older state.json with only 2 legacy built-ins (one edited by user) + 1 custom command
    const legacyState = {
      version: 1,
      workspaces: [],
      threads: [],
      slashCommands: [
        {
          id: "cmd_review",
          trigger: "review",
          label: "自定义审查标题",
          description: "用户修改过的描述",
          template: "用户自定义审查模板：\n",
          builtin: true,
        },
        {
          id: "cmd_custom_1",
          trigger: "deploy",
          label: "发布检查",
          description: "团队自定义指令",
          template: "执行发布前检查清单：\n",
          builtin: false,
        },
      ],
    };
    fs.writeFileSync(filePath, JSON.stringify(legacyState), "utf8");

    const store = new LocalStore(filePath);
    const commands = store.getData().slashCommands;
    const byId = new Map(commands.map((c) => [c.id, c]));

    // Preserves user's edited built-in and custom command verbatim
    expect(byId.get("cmd_review")?.label).toBe("自定义审查标题");
    expect(byId.get("cmd_review")?.template).toBe("用户自定义审查模板：\n");
    expect(byId.get("cmd_custom_1")?.trigger).toBe("deploy");

    // Appends missing built-in commands (including new visual commands)
    expect(byId.get("cmd_mindmap")?.trigger).toBe("mindmap");
    expect(byId.get("cmd_flow")?.trigger).toBe("flow");
    expect(byId.get("cmd_plan_map")?.trigger).toBe("plan-map");
    expect(byId.get("cmd_fix")?.trigger).toBe("fix");

    // Reloading confirms merged built-ins were persisted without duplication
    const reloaded = new LocalStore(filePath).getData().slashCommands;
    expect(reloaded.length).toBe(commands.length);
    expect(reloaded.filter((c) => c.id === "cmd_review")).toHaveLength(1);
    expect(reloaded.filter((c) => c.id === "cmd_mindmap")).toHaveLength(1);
  });

  it("blocks concurrent dual-instance overwrites of state.json while allowing sequential reloads", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-conflict-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");

    // Two concurrent LocalStore instances load the same state file
    const storeA = new LocalStore(filePath);
    const storeB = new LocalStore(filePath);

    // Instance A writes first -> succeeds
    const wsA = storeA.addWorkspace(path.join(dir, "project-a"));
    expect(wsA.path).toBe(path.join(dir, "project-a"));

    // Instance B has a stale view and attempts to write -> MUST throw LocalStoreConflictError
    // instead of silently overwriting Instance A's workspace!
    expect(() => storeB.addWorkspace(path.join(dir, "project-b"))).toThrow(LocalStoreConflictError);

    // Re-opening from disk confirms Instance A's data is 100% intact (never clobbered by B)
    const reopened = new LocalStore(filePath);
    expect(reopened.getData().workspaces.map((w) => w.path)).toEqual([path.join(dir, "project-a")]);

    // Sequential write from the freshly reloaded store succeeds cleanly
    reopened.addWorkspace(path.join(dir, "project-c"));
    const finalCheck = new LocalStore(filePath);
    expect(finalCheck.getData().workspaces.map((w) => w.path)).toEqual([
      path.join(dir, "project-c"),
      path.join(dir, "project-a"),
    ]);
    // Write lock file must be cleaned up
    expect(fs.existsSync(`${filePath}.write.lock`)).toBe(false);
  });

  it("clears worktree-bound CLI sessions, cursors, and usage snapshots on clearThreadWorktree while preserving chat turns", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-wt-unbind-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");

    const store = new LocalStore(filePath);
    const ws = store.addWorkspace(path.join(dir, "main-repo"));
    const wtPath = path.join(dir, "wt-branch");
    const thread = store.createThread(ws.id, "codex", {
      path: wtPath,
      branch: "orch/fix-1",
      baseBranch: "main",
      baseHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });

    store.appendTurn(thread.id, {
      id: "t_user_1",
      role: "user",
      content: "修复问题",
      status: "completed",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });
    store.setProviderSessionId(thread.id, "codex", "sess_wt_provider", undefined, wtPath);
    store.setProviderSessionId(thread.id, "codex", "sess_wt_member", "codex::gpt-5", wtPath);
    store.setMemberCursor(thread.id, "codex::gpt-5", 1);
    store.recordMemberActivity(thread.id, "codex::gpt-5", 12_000);
    store.setMemberSessionUsageSnapshot(thread.id, "codex::gpt-5", {
      sessionId: "sess_wt_member",
      cwd: wtPath,
      inputTokens: 10_000,
      outputTokens: 500,
    });

    store.clearThreadWorktree(thread.id);

    const reloaded = new LocalStore(filePath).getThread(thread.id)!;
    // Chat history MUST remain intact
    expect(reloaded.turns).toHaveLength(1);
    expect(reloaded.turns[0].content).toBe("修复问题");
    // Worktree metadata & all old CLI session bindings MUST be cleared
    expect(reloaded.worktreePath).toBeUndefined();
    expect(reloaded.worktreeBranch).toBeUndefined();
    expect(reloaded.worktreeBaseBranch).toBeUndefined();
    expect(reloaded.worktreeBaseHead).toBeUndefined();
    expect(reloaded.providerSessionIds).toEqual({});
    expect(reloaded.providerSessionCwds).toBeUndefined();
    expect(reloaded.memberSessionIds).toBeUndefined();
    expect(reloaded.memberSessionCwds).toBeUndefined();
    expect(reloaded.memberCursors).toBeUndefined();
    expect(reloaded.memberContextTokens).toBeUndefined();
    expect(reloaded.memberSessionUsageSnapshots).toBeUndefined();
  });

  it("strips previewDataUrl blobs from state.json on disk while safely rehydrating valid in-root attachments", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-att-rehydrate-"));
    tempDirs.push(dir);
    const dataDir = path.join(dir, "data");
    const attDir = path.join(dataDir, "attachments");
    const siblingEvilDir = path.join(dataDir, "attachments-evil");
    const outsideDir = path.join(dir, "outside");
    fs.mkdirSync(siblingEvilDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const stateFile = path.join(dataDir, "state.json");
    const attStore = new AttachmentStore(attDir);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
    const expectedDataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
    const savedAtt = await attStore.saveDataUrl(expectedDataUrl, "screen.png");
    expect(savedAtt.previewDataUrl).toBe(expectedDataUrl);

    // Prepare attack & edge-case targets
    const outsidePng = path.join(outsideDir, "secret.png");
    const siblingPng = path.join(siblingEvilDir, "sibling.png");
    fs.writeFileSync(outsidePng, pngBytes);
    fs.writeFileSync(siblingPng, pngBytes);
    const escapedLink = path.join(attDir, "escape.png");
    fs.symlinkSync(outsidePng, escapedLink);
    const nonImageInside = path.join(attDir, "note.txt");
    fs.writeFileSync(nonImageInside, "secret text", "utf8");
    const dirAsPng = path.join(attDir, "folder.png");
    fs.mkdirSync(dirAsPng, { recursive: true });
    const oversizedPng = path.join(attDir, "huge.png");
    fs.writeFileSync(oversizedPng, Buffer.alloc(128, 0x41));
    const missingPng = path.join(attDir, "deleted.png");

    const store = new LocalStore(stateFile, {
      attachmentsDir: attDir,
      maxAttachmentPreviewBytes: 64,
    });
    const ws = store.addWorkspace(path.join(dir, "repo"));
    const thread = store.createThread(ws.id, "codex");

    const appended = store.appendTurn(thread.id, {
      id: "turn_img",
      role: "user",
      content: "看看这些图片",
      attachments: [
        // Valid attachment inside attachmentsDir (even with forged mimeType, extension dictates MIME)
        { ...savedAtt, mimeType: "text/html" },
        // Missing file inside attachmentsDir
        { id: "att_missing", name: "deleted.png", path: missingPng, mimeType: "image/png", previewDataUrl: "data:image/png;base64,AAAA" },
        // Direct out-of-root path
        { id: "att_outside", name: "secret.png", path: outsidePng, mimeType: "image/png", previewDataUrl: "data:image/png;base64,BBBB" },
        // Parent traversal path
        { id: "att_traversal", name: "trav.png", path: path.join(attDir, "..", "..", "outside", "secret.png"), mimeType: "image/png" },
        // Sibling prefix directory path
        { id: "att_sibling", name: "sibling.png", path: siblingPng, mimeType: "image/png" },
        // Symlink inside attachmentsDir escaping outside
        { id: "att_symlink", name: "escape.png", path: escapedLink, mimeType: "image/png" },
        // Non-image file inside attachmentsDir
        { id: "att_nonimg", name: "note.txt", path: nonImageInside, mimeType: "image/png" },
        // Directory disguised with .png extension
        { id: "att_dir", name: "folder.png", path: dirAsPng, mimeType: "image/png" },
        // Oversized image exceeding maxAttachmentPreviewBytes
        { id: "att_big", name: "huge.png", path: oversizedPng, mimeType: "image/png" },
      ],
      status: "completed",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });

    // Disk state.json MUST NOT persist any previewDataUrl or base64 blobs
    const rawDiskJson = fs.readFileSync(stateFile, "utf8");
    expect(rawDiskJson).not.toContain("previewDataUrl");
    expect(rawDiskJson).not.toContain("data:image/");

    // Valid attachment rehydrates immediately on appendTurn return, using safe extension-derived MIME
    const checkTurnAttachments = (atts: typeof appended.attachments) => {
      expect(atts).toBeDefined();
      expect(atts![0].path).toBe(savedAtt.path);
      expect(atts![0].previewDataUrl).toBe(expectedDataUrl);
      for (let i = 1; i < atts!.length; i += 1) {
        expect(atts![i].previewDataUrl).toBeUndefined();
      }
    };
    checkTurnAttachments(appended.attachments);

    // Reloading into a fresh LocalStore rehydrates from disk on getThread / getData / forkThread
    const reloadedStore = new LocalStore(stateFile, {
      attachmentsDir: attDir,
      maxAttachmentPreviewBytes: 64,
    });
    checkTurnAttachments(reloadedStore.getThread(thread.id)?.turns[0]?.attachments);
    checkTurnAttachments(reloadedStore.getData().threads[0]?.turns[0]?.attachments);
    // Opt-out snapshot skips attachment rehydration
    expect(
      reloadedStore.getData({ includeAttachmentPreviews: false }).threads[0]?.turns[0]
        ?.attachments?.[0]?.previewDataUrl,
    ).toBeUndefined();

    const forked = reloadedStore.forkThread(thread.id, "turn_img");
    checkTurnAttachments(forked?.turns[0]?.attachments);

    // commitUserMessage also strips previewDataUrl on disk and returns rehydrated attachments
    const beforeCommit = reloadedStore.getThread(thread.id)!;
    const committed = reloadedStore.commitUserMessage(
      thread.id,
      {
        id: "turn_img_2",
        role: "user",
        content: "再发一张",
        attachments: [{ ...savedAtt }],
        status: "completed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
      },
      {
        expectedUpdatedAt: beforeCommit.updatedAt,
        settings: {},
      },
    );
    expect(committed?.turns[1]?.attachments?.[0]?.previewDataUrl).toBe(expectedDataUrl);
    expect(fs.readFileSync(stateFile, "utf8")).not.toContain("previewDataUrl");

    // Deleting the attachment file on disk evicts the cached preview and degrades gracefully
    fs.rmSync(savedAtt.path);
    expect(reloadedStore.getThread(thread.id)?.turns[0]?.attachments?.[0]?.previewDataUrl).toBeUndefined();
    expect(reloadedStore.getThread(thread.id)?.turns[0]?.attachments?.[0]?.path).toBe(savedAtt.path);
  });

  it("auto-strips legacy previewDataUrl blobs from pre-existing state.json on startup", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-att-legacy-"));
    tempDirs.push(dir);
    const stateFile = path.join(dir, "state.json");
    const attDir = path.join(dir, "attachments");
    const attStore = new AttachmentStore(attDir);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x05]);
    const validDataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
    const saved = await attStore.saveDataUrl(validDataUrl, "legacy.png");

    const seed = new LocalStore(stateFile);
    const ws = seed.addWorkspace(path.join(dir, "repo"));
    const thread = seed.createThread(ws.id, "codex");
    const legacySnapshot = seed.getData();
    legacySnapshot.threads[0].turns.push({
      id: "turn_legacy",
      role: "user",
      content: "旧版本附件",
      attachments: [{ ...saved, previewDataUrl: `data:image/png;base64,${"A".repeat(4096)}` }],
      status: "completed",
      startedAt: new Date().toISOString(),
    });
    fs.writeFileSync(stateFile, JSON.stringify(legacySnapshot), "utf8");
    expect(fs.readFileSync(stateFile, "utf8")).toContain("previewDataUrl");

    // Reloading must strip legacy previewDataUrl from state.json on disk and rehydrate from att.path
    const upgraded = new LocalStore(stateFile);
    expect(fs.readFileSync(stateFile, "utf8")).not.toContain("previewDataUrl");
    expect(upgraded.getThread(thread.id)?.turns[0]?.attachments?.[0]?.previewDataUrl).toBe(validDataUrl);
  });

  it("refuses workspaceId switches on worktree-bound, parallel-worktree-active, or running threads without losing metadata", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-ws-switch-guard-"));
    tempDirs.push(dir);
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws1 = store.addWorkspace(path.join(dir, "repo-1"));
    const ws2 = store.addWorkspace(path.join(dir, "repo-2"));

    // 1. Thread bound to a Git Worktree refuses workspaceId switch and keeps all worktree metadata intact
    const wtThread = store.createThread(ws1.id, "codex", {
      path: path.join(dir, "wt-1"),
      branch: "orch/feature-a",
      baseBranch: "main",
      baseHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    const originalTitle = wtThread.title;

    expect(() =>
      store.updateThreadSettings(wtThread.id, { workspaceId: ws2.id, title: "Should Not Apply" }),
    ).toThrow(/Worktree/);

    const afterRejectedWt = store.getThread(wtThread.id)!;
    expect(afterRejectedWt.workspaceId).toBe(ws1.id);
    expect(afterRejectedWt.title).toBe(originalTitle);
    expect(afterRejectedWt.worktreePath).toBe(path.join(dir, "wt-1"));
    expect(afterRejectedWt.worktreeBranch).toBe("orch/feature-a");
    expect(afterRejectedWt.worktreeBaseBranch).toBe("main");
    expect(afterRejectedWt.worktreeBaseHead).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");

    // Non-workspace updates (including passing the unchanged workspaceId as GroupChatModal does) still succeed
    store.updateThreadSettings(wtThread.id, {
      workspaceId: ws1.id,
      title: "Same Workspace Rename",
      permissionMode: "edit",
    });
    expect(store.getThread(wtThread.id)?.title).toBe("Same Workspace Rename");
    expect(store.getThread(wtThread.id)?.worktreePath).toBe(path.join(dir, "wt-1"));

    // Once the worktree is explicitly cleared, switching workspaceId succeeds cleanly
    store.clearThreadWorktree(wtThread.id);
    store.updateThreadSettings(wtThread.id, { workspaceId: ws2.id });
    expect(store.getThread(wtThread.id)?.workspaceId).toBe(ws2.id);

    // 2. Thread with an active parallel compare worktree refuses workspaceId switch until adopted/discarded
    const parallelThread = store.createThread(ws1.id, "codex");
    store.appendTurn(parallelThread.id, {
      id: "turn_par_1",
      role: "assistant",
      agentId: "codex",
      content: "candidate",
      parallelGroupId: "pg_1",
      parallelWorktree: {
        path: path.join(dir, "par-wt-1"),
        branch: "orch/par-1",
        baseCwd: ws1.path,
        status: "active",
      },
      status: "completed",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });
    expect(() => store.updateThreadSettings(parallelThread.id, { workspaceId: ws2.id })).toThrow(
      /并行对比 Worktree/,
    );
    expect(store.getThread(parallelThread.id)?.workspaceId).toBe(ws1.id);

    store.updateTurn(parallelThread.id, "turn_par_1", (t) => {
      if (t.parallelWorktree) t.parallelWorktree.status = "discarded";
    });
    store.updateThreadSettings(parallelThread.id, { workspaceId: ws2.id });
    expect(store.getThread(parallelThread.id)?.workspaceId).toBe(ws2.id);

    // 3. Thread with a running turn refuses workspaceId switch until turn completes
    const runningThread = store.createThread(ws1.id, "codex");
    store.appendTurn(runningThread.id, {
      id: "turn_run_1",
      role: "assistant",
      agentId: "codex",
      content: "working...",
      status: "running",
      startedAt: new Date().toISOString(),
    });
    expect(() => store.updateThreadSettings(runningThread.id, { workspaceId: ws2.id })).toThrow(
      /执行中/,
    );
    expect(store.getThread(runningThread.id)?.workspaceId).toBe(ws1.id);

    store.updateTurn(runningThread.id, "turn_run_1", (t) => {
      t.status = "completed";
      t.finishedAt = new Date().toISOString();
    });
    store.updateThreadSettings(runningThread.id, { workspaceId: ws2.id });
    expect(store.getThread(runningThread.id)?.workspaceId).toBe(ws2.id);
  });

  it("supports non-cloning live turn mutations, isolated getTurn snapshots, and throttled streaming clones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-live-turn-"));
    tempDirs.push(dir);
    const stateFile = path.join(dir, "state.json");
    const attDir = path.join(dir, "attachments");
    const attStore = new AttachmentStore(attDir);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x07]);
    const savedAtt = await attStore.saveDataUrl(
      `data:image/png;base64,${pngBytes.toString("base64")}`,
      "live.png",
    );

    const store = new LocalStore(stateFile, { attachmentsDir: attDir });
    const repoDir = path.join(dir, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const ws = store.addWorkspace(repoDir);
    const thread = store.createThread(ws.id, "codex");

    store.appendTurn(thread.id, {
      id: "turn_stream",
      role: "assistant",
      agentId: "codex",
      content: "",
      attachments: [savedAtt],
      status: "running",
      startedAt: new Date().toISOString(),
    });

    const diskBefore = fs.readFileSync(stateFile, "utf8");
    expect(store.mutateTurnLive("missing-thread", "turn_stream", () => {})).toBe(false);
    expect(store.mutateTurnLive(thread.id, "missing-turn", () => {})).toBe(false);

    // mutateTurnLive updates in-memory state without touching disk or persisting previewDataUrl
    expect(
      store.mutateTurnLive(thread.id, "turn_stream", (turn) => {
        turn.content += "chunk-1 ";
        turn.thinking = "plan-1";
        turn.toolCalls = [{ id: "tc_1", name: "read_file", status: "done" }];
      }),
    ).toBe(true);
    expect(fs.readFileSync(stateFile, "utf8")).toBe(diskBefore);

    // getTurn returns an isolated clone (with rehydrated attachment preview)
    const snap1 = store.getTurn(thread.id, "turn_stream");
    expect(snap1?.content).toBe("chunk-1 ");
    expect(snap1?.thinking).toBe("plan-1");
    expect(snap1?.attachments?.[0]?.previewDataUrl).toBe(savedAtt.previewDataUrl);
    snap1!.content = "MUTATED_OUTSIDE";
    snap1!.toolCalls![0].name = "MUTATED_TOOL";

    const snap2 = store.getTurn(thread.id, "turn_stream");
    expect(snap2?.content).toBe("chunk-1 ");
    expect(snap2?.toolCalls?.[0]?.name).toBe("read_file");

    // End-to-end streaming burst: 60 synchronous text_delta chunks must NOT call updateTurn(false)
    // or getTurn per token — only on throttled flush / completion!
    const orch = new AgentOrchestrator(store);
    const detections = Object.fromEntries(
      Object.values(AGENT_DESCRIPTORS).map((d) => [
        d.id,
        {
          id: d.id,
          status: "ready" as const,
          binaryPath: `/usr/local/bin/${d.id}`,
          runnerCommand: d.id,
          version: "1.0.0",
          detail: "ready",
          checkedAt: new Date().toISOString(),
          models: [
            {
              id: "gpt-6.1-sol",
              name: "GPT-6.1",
              agentId: d.id,
              supportedEfforts: ["medium", "high"],
            },
          ],
        } satisfies AgentDetection,
      ]),
    ) as Record<AgentId, AgentDetection>;

    const internals = orch as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = detections;
    internals.adapters.codex = {
      id: "codex",
      readOnlyEnforcement: "sandbox",
      detect: async () => detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        for (let i = 0; i < 60; i += 1) {
          input.emit({ type: "text_delta", text: `tok${i} ` });
        }
        input.emit({ type: "thinking_delta", text: "thought" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const mutateSpy = vi.spyOn(store, "mutateTurnLive");
    const getTurnSpy = vi.spyOn(store, "getTurn");
    const updateTurnSpy = vi.spyOn(store, "updateTurn");
    const streamedContents: string[] = [];

    const finished = new Promise<void>((resolve) => {
      const unsub = orch.subscribe((ev) => {
        if (ev.type === "turn-updated") {
          streamedContents.push(ev.turn.content);
        }
        if (ev.type === "turn-finished" && ev.threadId === thread.id) {
          unsub();
          resolve();
        }
      });
    });

    await orch.sendMessage({
      threadId: thread.id,
      prompt: "流式性能检查",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await finished;

    // 61 live delta mutations happened via mutateTurnLive (zero per-token structuredClone)
    expect(mutateSpy).toHaveBeenCalledTimes(61);
    // Cloned snapshot read occurred only on flush (<= 2), NOT 61 times!
    expect(getTurnSpy.mock.calls.length).toBeLessThanOrEqual(2);
    // updateTurn was only called for commandPreview + final persist (NOT for each delta)
    expect(updateTurnSpy.mock.calls.length).toBeLessThanOrEqual(3);

    const lastTurn = store.getThread(thread.id)!.turns.at(-1)!;
    expect(lastTurn.status).toBe("completed");
    expect(lastTurn.content).toContain("tok0 ");
    expect(lastTurn.content).toContain("tok59 ");
    expect(lastTurn.thinking).toBe("thought");
    expect(streamedContents.at(-1)).toBe(lastTurn.content);
  });

  it("sanitizes, deduplicates, and bounds turn.activatedSkills in sanitizeTurnForStorage and LocalStore persistence", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-activated-skills-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    const ws = store.addWorkspace(path.join(dir, "repo"));
    const thread = store.createThread(ws.id, "codex");

    // 1. Clean activatedSkills does NOT trigger unnecessary mutation
    const cleanTurn: Turn = {
      id: "turn_clean",
      role: "assistant",
      agentId: "codex",
      content: "done",
      status: "completed",
      startedAt: new Date().toISOString(),
      activatedSkills: [
        {
          pluginId: "code-review-toolkit",
          pluginName: "代码审查工具箱",
          skillId: "code-review",
          skillName: "代码审查规范",
          activation: "always",
          matchedBy: "always",
        },
        {
          pluginId: "db-guard",
          pluginName: "DB Guard",
          skillId: "ddl",
          skillName: "零停机迁移",
          activation: "on-demand",
          matchedBy: "slash",
          matchedToken: "/ddl-check",
        },
      ],
    };
    expect(sanitizeTurnForStorage(cleanTurn)).toBe(false);
    expect(cleanTurn.activatedSkills).toHaveLength(2);

    // 2. Deduplicates, drops malformed items, strips extra keys, truncates >80 chars, and caps at 24
    const oversizedSkills: unknown[] = [
      null,
      { pluginId: "bad", pluginName: "Bad", skillId: "s", skillName: "S", activation: "invalid", matchedBy: "always" },
      {
        pluginId: "  dup-plugin  ",
        pluginName: "N".repeat(120),
        skillId: "dup-skill",
        skillName: "S".repeat(120),
        activation: "on-demand",
        matchedBy: "keyword",
        matchedToken: "  " + "K".repeat(120),
        extraSecret: "should-be-stripped",
      },
      // Duplicate of dup-plugin:dup-skill must be dropped
      {
        pluginId: "dup-plugin",
        pluginName: "Dup",
        skillId: "dup-skill",
        skillName: "Dup Skill",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "/dup",
      },
      ...Array.from({ length: 30 }, (_, i) => ({
        pluginId: `pack-${i}`,
        pluginName: `Pack ${i}`,
        skillId: `skill-${i}`,
        skillName: `Skill ${i}`,
        activation: "always" as const,
        matchedBy: "always" as const,
      })),
    ];

    const noisyTurn: Turn = {
      id: "turn_noisy",
      role: "assistant",
      agentId: "codex",
      content: "ok",
      status: "completed",
      startedAt: new Date().toISOString(),
      activatedSkills: oversizedSkills as ActivatedSkillRecord[],
    };
    expect(sanitizeTurnForStorage(noisyTurn)).toBe(true);
    expect(noisyTurn.activatedSkills).toHaveLength(24);
    expect(noisyTurn.activatedSkills![0]).toEqual({
      pluginId: "dup-plugin",
      pluginName: "N".repeat(80),
      skillId: "dup-skill",
      skillName: "S".repeat(80),
      activation: "on-demand",
      matchedBy: "keyword",
      matchedToken: "K".repeat(80),
    });
    expect("extraSecret" in noisyTurn.activatedSkills![0]!).toBe(false);

    // Empty / non-array activatedSkills is removed cleanly
    const emptyTurn: Turn = {
      id: "turn_empty",
      role: "assistant",
      agentId: "codex",
      content: "ok",
      status: "completed",
      startedAt: new Date().toISOString(),
      activatedSkills: [],
    };
    expect(sanitizeTurnForStorage(emptyTurn)).toBe(true);
    expect(emptyTurn.activatedSkills).toBeUndefined();

    // Persists and reloads cleanly through LocalStore
    store.appendTurn(thread.id, cleanTurn);
    const reloaded = new LocalStore(filePath);
    expect(reloaded.getThread(thread.id)?.turns[0]?.activatedSkills).toEqual(
      cleanTurn.activatedSkills,
    );
  });

  it("prunes orphaned managed attachments past grace period while protecting referenced, fresh draft, symlink, and non-managed files, and evicts previewCache on deleteThread/removeWorkspace/commitUserMessage (B14)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-att-prune-b14-"));
    tempDirs.push(dir);
    const dataDir = path.join(dir, "data");
    const attDir = path.join(dataDir, "attachments");
    const outsideDir = path.join(dir, "outside");
    fs.mkdirSync(outsideDir, { recursive: true });

    const attStore = new AttachmentStore(attDir);
    const makePng = (tag: number) =>
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag]);

    const attKeep = await attStore.saveDataUrl(
      `data:image/png;base64,${makePng(1).toString("base64")}`,
      "keep.png",
    );
    const attThreadDel = await attStore.saveDataUrl(
      `data:image/png;base64,${makePng(2).toString("base64")}`,
      "thread-del.png",
    );
    const attEditTrunc = await attStore.saveDataUrl(
      `data:image/png;base64,${makePng(3).toString("base64")}`,
      "edit-trunc.png",
    );
    const attWsDel = await attStore.saveDataUrl(
      `data:image/png;base64,${makePng(4).toString("base64")}`,
      "ws-del.png",
    );
    const attFreshDraft = await attStore.saveDataUrl(
      `data:image/png;base64,${makePng(5).toString("base64")}`,
      "fresh-draft.png",
    );

    // Non-managed user file & symlink inside attachments dir MUST NEVER be deleted
    const nonManagedFile = path.join(attDir, "user-note.png");
    fs.writeFileSync(nonManagedFile, makePng(9));
    const outsideTarget = path.join(outsideDir, "important.png");
    fs.writeFileSync(outsideTarget, makePng(8));
    const managedSymlink = path.join(attDir, "img_deadbeef-0.png");
    fs.symlinkSync(outsideTarget, managedSymlink);

    // Backdate everything except attFreshDraft by 10 minutes (> default 5 min grace period)
    const oldDate = new Date(Date.now() - 10 * 60_000);
    for (const filePath of [
      attKeep.path,
      attThreadDel.path,
      attEditTrunc.path,
      attWsDel.path,
      nonManagedFile,
    ]) {
      fs.utimesSync(filePath, oldDate, oldDate);
    }

    const stateFile = path.join(dataDir, "state.json");
    const store = new LocalStore(stateFile, {
      attachmentsDir: attDir,
      attachmentStore: attStore,
    });
    const ws1 = store.addWorkspace(path.join(dir, "repo-1"));
    const ws2 = store.addWorkspace(path.join(dir, "repo-2"));

    const tKeep = store.createThread(ws1.id, "codex");
    const tDel = store.createThread(ws1.id, "codex");
    const tWs2 = store.createThread(ws2.id, "codex");

    const now = new Date().toISOString();
    store.appendTurn(tKeep.id, {
      id: "u_keep",
      role: "user",
      content: "keep this image",
      attachments: [attKeep],
      status: "completed",
      startedAt: now,
    });
    store.appendTurn(tKeep.id, {
      id: "u_edit",
      role: "user",
      content: "will be truncated",
      attachments: [attEditTrunc],
      status: "completed",
      startedAt: now,
    });
    store.appendTurn(tDel.id, {
      id: "u_del",
      role: "user",
      content: "thread to delete",
      attachments: [attThreadDel],
      status: "completed",
      startedAt: now,
    });
    store.appendTurn(tWs2.id, {
      id: "u_ws2",
      role: "user",
      content: "workspace to remove",
      attachments: [attWsDel],
      status: "completed",
      startedAt: now,
    });

    // Hydrate all 4 referenced attachments into previewCache
    store.getData();
    expect(store.getPreviewCacheSize()).toBe(4);

    // 1. deleteThread evicts attThreadDel from previewCache immediately and deletes orphaned file past grace period
    store.deleteThread(tDel.id);
    expect(store.getPreviewCacheSize()).toBe(3);
    const afterThreadDel = await store.pruneUnreferencedAttachments();
    expect(fs.existsSync(attThreadDel.path)).toBe(false);
    expect(fs.existsSync(attKeep.path)).toBe(true);
    expect(fs.existsSync(attFreshDraft.path)).toBe(true); // Protected by 5-min grace period!
    expect(fs.existsSync(nonManagedFile)).toBe(true); // Non-img_* file protected!
    expect(fs.lstatSync(managedSymlink).isSymbolicLink()).toBe(true); // Symlink never deleted!
    expect(fs.existsSync(outsideTarget)).toBe(true); // Symlink target untouched!
    expect(afterThreadDel.deletedPaths.length).toBeGreaterThanOrEqual(0);

    // 2. commitUserMessage replacing/truncating turns evicts attEditTrunc from previewCache and prunes it on disk
    const latestKeepThread = store.getThread(tKeep.id)!;
    const committed = store.commitUserMessage(
      tKeep.id,
      {
        id: "u_edit_v2",
        role: "user",
        content: "edited without attachment",
        status: "completed",
        startedAt: new Date().toISOString(),
      },
      {
        expectedUpdatedAt: latestKeepThread.updatedAt,
        replaceFromUserTurnId: "u_edit",
        settings: {},
      },
    );
    expect(committed).not.toBeNull();
    expect(store.getPreviewCacheSize()).toBe(2);
    await store.pruneUnreferencedAttachments();
    expect(fs.existsSync(attEditTrunc.path)).toBe(false);
    expect(fs.existsSync(attKeep.path)).toBe(true);

    // 3. removeWorkspace evicts attWsDel from previewCache and prunes it on disk while keeping attKeep
    store.removeWorkspace(ws2.id);
    expect(store.getPreviewCacheSize()).toBe(1);
    await store.pruneUnreferencedAttachments();
    expect(fs.existsSync(attWsDel.path)).toBe(false);
    expect(fs.existsSync(attKeep.path)).toBe(true);
    expect(fs.existsSync(attFreshDraft.path)).toBe(true);

    // 4. Once minAgeMs passes (simulated via nowMs), attFreshDraft is pruned cleanly while attKeep stays intact
    const agedPrune = await attStore.pruneUnreferencedFiles(store.getReferencedAttachmentPaths(), {
      minAgeMs: 5 * 60_000,
      nowMs: Date.now() + 6 * 60_000,
    });
    expect(agedPrune.deletedPaths.some((p) => p.endsWith(path.basename(attFreshDraft.path)))).toBe(
      true,
    );
    expect(fs.existsSync(attFreshDraft.path)).toBe(false);
    expect(fs.existsSync(attKeep.path)).toBe(true);
    expect(fs.existsSync(nonManagedFile)).toBe(true);
    expect(fs.lstatSync(managedSymlink).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(outsideTarget)).toBe(true);
  });

  it("hardens updatePreferences and saveSlashCommands against prototype pollution, unknown keys, NaN, and unbounded payloads (B17)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-store-b17-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    const initialPrefs = store.getData().preferences;

    // 1. updatePreferences ignores non-plain objects, strips unknown/prototype keys, ignores NaN, and clamps numeric ranges
    store.updatePreferences(null as unknown as Record<string, unknown>);
    store.updatePreferences([] as unknown as Record<string, unknown>);

    const maliciousPatch = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":"bad","extraKey":"drop","costGuardVersion":1,"desktopNotifications":false,"maxStepsPerTurn":999999,"autoCompactWindowPercent":-15,"maxTurnDurationMinutes":5000,"staleCacheMinutes":45.6,"maxCumulativeTokensPerTurn":250000000,"autoCompactThresholdTokens":-100}',
    );
    maliciousPatch.maxTurnDurationMinutes = Number.NaN; // verify NaN is ignored rather than persisted
    store.updatePreferences(maliciousPatch);

    const updated = store.getData().preferences;
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(updated, "extraKey")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(updated, "constructor")).toBe(false);
    expect(updated.costGuardVersion).toBe(initialPrefs.costGuardVersion);
    expect(updated.desktopNotifications).toBe(false);
    expect(updated.maxStepsPerTurn).toBe(10_000);
    expect(updated.autoCompactWindowPercent).toBe(0);
    expect(updated.maxTurnDurationMinutes).toBe(initialPrefs.maxTurnDurationMinutes);
    expect(updated.staleCacheMinutes).toBe(46);
    expect(updated.maxCumulativeTokensPerTurn).toBe(100_000_000);
    expect(updated.autoCompactThresholdTokens).toBe(0);

    // Clamp upper bound for autoCompactWindowPercent and maxTurnDurationMinutes
    store.updatePreferences({
      autoCompactWindowPercent: 180,
      maxTurnDurationMinutes: 9_999,
      staleCacheMinutes: 9_999,
    });
    const upperClamped = store.getData().preferences;
    expect(upperClamped.autoCompactWindowPercent).toBe(100);
    expect(upperClamped.maxTurnDurationMinutes).toBe(1_440);
    expect(upperClamped.staleCacheMinutes).toBe(1_440);

    // Verify clean persistence on disk
    const persistedRaw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      preferences: Record<string, unknown>;
    };
    expect(persistedRaw.preferences.extraKey).toBeUndefined();
    expect(persistedRaw.preferences.maxStepsPerTurn).toBe(10_000);

    // 2. saveSlashCommands strips unknown/prototype keys, sanitizes IDs/control chars, bounds lengths, and caps at MAX_SLASH_COMMANDS
    const pollutedCmd = JSON.parse(
      '{"id":"__proto__","trigger":"///deploy\\u0000\\u0007","label":"  发布\\u0007 ","description":"说明","template":"运行发布\\u0000流程","extraProp":"evil","__proto__":{"cmdPolluted":true}}',
    );
    const oversizedList: unknown[] = [
      pollutedCmd,
      {
        id: "dup-id",
        trigger: "dup-1",
        label: "A",
        description: "d",
        template: "x".repeat(20_000),
        builtin: true,
      },
      {
        id: "dup-id",
        trigger: "dup-2",
        label: "B",
        description: "d",
        template: "valid template",
        builtin: "yes" as unknown as boolean,
      },
    ];
    for (let i = 0; i < MAX_SLASH_COMMANDS + 25; i += 1) {
      oversizedList.push({
        id: `bulk-${i}`,
        trigger: `bulk-${i}`,
        label: `Bulk ${i}`,
        description: "",
        template: `template ${i}`,
      });
    }

    store.saveSlashCommands(oversizedList as never);
    const savedCmds = store.getData().slashCommands;
    expect((Object.prototype as Record<string, unknown>).cmdPolluted).toBeUndefined();
    expect(savedCmds).toHaveLength(MAX_SLASH_COMMANDS);

    const firstCmd = savedCmds[0] as unknown as Record<string, unknown>;
    expect(firstCmd.id).not.toBe("__proto__");
    expect(firstCmd.trigger).toBe("deploy");
    expect(firstCmd.label).toBe("发布");
    expect(firstCmd.template).toBe("运行发布流程");
    expect(Object.prototype.hasOwnProperty.call(firstCmd, "extraProp")).toBe(false);

    expect(savedCmds[1].id).toBe("dup-id");
    expect(savedCmds[1].builtin).toBe(true);
    expect(savedCmds[1].template.length).toBe(16_000);

    expect(savedCmds[2].id).not.toBe("dup-id");
    expect(savedCmds[2].builtin).toBeUndefined();
  });

  it("hardens updateAgentConfig, cleans memberSessionCwds on member removal, and validates thread enums and efforts (B23)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-store-b23-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");
    const store = new LocalStore(filePath);
    const initialCodex = store.getAgentConfig("codex");

    // 1. updateAgentConfig allowlists fields, validates enums, filters prototype/invalid env vars, and caps count
    const maliciousCfg = JSON.parse(
      '{"__proto__":{"cfgPolluted":true},"unknownField":"drop","enabled":false,"binaryPath":"/usr/local/bin/codex\\u0000evil","defaultMode":"invalid-mode","defaultEffort":"ultra","model":"gpt-6.1-sol","extraArgs":"--ok\\u0000bad","envVars":{"VALID_KEY":"hello","BAD-KEY":"drop","123INVALID":"drop","__proto__":{"envPolluted":true},"NUL_VAL":"a\\u0000b","NUM_VAL":123}}',
    );
    const updatedCfg = store.updateAgentConfig("codex", maliciousCfg);
    expect((Object.prototype as Record<string, unknown>).cfgPolluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).envPolluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(updatedCfg, "unknownField")).toBe(false);
    expect(updatedCfg.enabled).toBe(false);
    expect(updatedCfg.binaryPath).toBe("/usr/local/bin/codexevil");
    expect(updatedCfg.defaultMode).toBe(initialCodex.defaultMode);
    expect(updatedCfg.defaultEffort).toBe(initialCodex.defaultEffort);
    expect(updatedCfg.model).toBe("gpt-6.1-sol");
    expect(updatedCfg.extraArgs).toBe("--okbad");
    expect(updatedCfg.envVars).toEqual({ VALID_KEY: "hello" });

    // Valid mode/effort updates succeed and envVars cap at MAX_AGENT_ENV_VARS
    const manyEnv: Record<string, string> = {};
    for (let i = 0; i < MAX_AGENT_ENV_VARS + 10; i += 1) {
      manyEnv[`ENV_KEY_${i}`] = `val_${i}`;
    }
    const cappedCfg = store.updateAgentConfig("codex", {
      defaultMode: "plan",
      defaultEffort: "xhigh",
      envVars: manyEnv,
    });
    expect(cappedCfg.defaultMode).toBe("plan");
    expect(cappedCfg.defaultEffort).toBe("xhigh");
    expect(Object.keys(cappedCfg.envVars)).toHaveLength(MAX_AGENT_ENV_VARS);

    // 2. updateThreadSettings cleans memberSessionCwds on member removal & rejects invalid enums/efforts/prototype keys
    const ws = store.addWorkspace(path.join(dir, "repo"));
    const groupThread = store.createGroupThread({
      workspaceId: ws.id,
      title: "B23 Group",
      members: [
        { id: "m1", handle: "codex-1", role: "Lead", agentId: "codex", model: "gpt-6.1-sol" },
        { id: "m2", handle: "claude-1", role: "Reviewer", agentId: "claude-code", model: "claude-sonnet-5-5" },
      ],
    });
    store.setProviderSessionId(groupThread.id, "codex", "sess-m1", "m1", path.join(dir, "repo"));
    store.setProviderSessionId(groupThread.id, "claude-code", "sess-m2", "m2", path.join(dir, "repo"));
    expect(store.getThread(groupThread.id)?.memberSessionCwds).toEqual({
      m1: path.resolve(path.join(dir, "repo")),
      m2: path.resolve(path.join(dir, "repo")),
    });

    // Remove m2 and pass invalid enum strings + polluted memberEfforts
    const badMemberEfforts = JSON.parse(
      '{"__proto__":{"effPolluted":true},"m1":"invalid-effort","valid_key":"high"}',
    );
    store.updateThreadSettings(groupThread.id, {
      mode: "invalid-mode" as never,
      groupMode: "invalid-group" as never,
      permissionMode: "root" as never,
      reasoningEffort: "mega" as never,
      relayMode: "turbo" as never,
      members: [
        { id: "m1", handle: "codex-1", role: "Lead", agentId: "codex", model: "gpt-6.1-sol" },
        { id: "__proto__", handle: "bad", role: "", agentId: "codex", model: "x" },
        { id: "bad-agent", handle: "bad2", role: "", agentId: "unknown" as never, model: "x" },
      ],
      memberEfforts: badMemberEfforts,
    });
    expect((Object.prototype as Record<string, unknown>).effPolluted).toBeUndefined();
    const afterUpdate = store.getThread(groupThread.id)!;
    expect(afterUpdate.mode).toBe("group");
    expect(afterUpdate.groupMode).toBe("free");
    expect(afterUpdate.permissionMode).not.toBe("root");
    expect(afterUpdate.reasoningEffort).not.toBe("mega");
    expect(afterUpdate.members?.map((m) => m.id)).toEqual(["m1"]);
    expect(afterUpdate.memberSessionIds).toEqual({ m1: "sess-m1" });
    expect(afterUpdate.memberSessionCwds).toEqual({
      m1: path.resolve(path.join(dir, "repo")),
    });
    expect(afterUpdate.memberEfforts).toEqual({ valid_key: "high" });

    // 3. setMemberEffort rejects prototype keys and invalid efforts while accepting valid ones
    store.setMemberEffort(groupThread.id, "__proto__", "high");
    store.setMemberEffort(groupThread.id, "m1", "ultra" as never);
    expect(store.getThread(groupThread.id)?.memberEfforts).toEqual({ valid_key: "high" });

    store.setMemberEffort(groupThread.id, "m1", "medium");
    expect(store.getThread(groupThread.id)?.memberEfforts).toEqual({
      valid_key: "high",
      m1: "medium",
    });
  });

  it("calls buildSpawnSpec only once per turn/retry via precomputedSpec, cleans up temp files, and settles running toolCalls + auxiliaryOverhead when adapter.runTurn throws (B24)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-b24-"));
    tempDirs.push(dir);
    const repoDir = path.join(dir, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(repoDir);
    const thread = store.createThread(ws.id, "codex");

    // Stub GitService so overflow retry can positively confirm clean working tree + origin
    const cleanGitStub = {
      captureCheckpointTree: async () => "tree-clean-sha",
      getCheckpointOrigin: async () => ({
        worktreeRoot: repoDir,
        gitDir: path.join(repoDir, ".git"),
        branch: "main",
        headSha: "a".repeat(40),
        scopePrefix: "",
      }),
      computeCheckpointStats: async () => ({
        changedFiles: 0,
        insertions: 0,
        deletions: 0,
        changedPaths: [],
      }),
    };
    const orchestrator = new AgentOrchestrator(store, cleanGitStub as never);

    let buildSpecCount = 0;
    let runTurnCount = 0;
    const allocatedTempFiles: string[] = [];
    let mode: "normal" | "overflow-then-throw" = "normal";

    const fakeAdapter: AgentAdapter = {
      id: "codex",
      detect: async () => ({
        id: "codex",
        status: "ready",
        binaryPath: "/usr/bin/codex",
        runnerCommand: "/usr/bin/codex",
        version: "1.0.0",
        detail: "ok",
        checkedAt: new Date().toISOString(),
        models: [
          {
            id: "gpt-6.1-sol",
            name: "GPT 6.1",
            agentId: "codex",
            supportedEfforts: ["medium", "high"],
            defaultEffort: "high",
            contextWindow: 200_000,
          },
        ],
      }),
      buildSpawnSpec: async (input) => {
        buildSpecCount += 1;
        const tempFile = path.join(dir, `ephemeral-spec-${buildSpecCount}.tmp`);
        fs.writeFileSync(tempFile, input.prompt, "utf8");
        allocatedTempFiles.push(tempFile);
        return {
          command: "codex",
          args: ["--spec-seq", String(buildSpecCount)],
          env: {},
          preview: `codex --spec-seq ${buildSpecCount}`,
          cleanupFiles: [tempFile],
        };
      },
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        runTurnCount += 1;
        // Must receive precomputedSpec rather than forcing a second buildSpawnSpec call
        expect(input.precomputedSpec).toBeDefined();
        expect(input.precomputedSpec?.cleanupFiles?.[0]).toBeTruthy();
        expect(fs.existsSync(input.precomputedSpec!.cleanupFiles![0]!)).toBe(true);

        if (mode === "normal") {
          input.emit({ type: "session", sessionId: "sess-b24" });
          input.emit({ type: "text_delta", text: "normal ok" });
          return { exitCode: 0, aborted: false, commandPreview: input.precomputedSpec!.preview };
        }

        if (runTurnCount === 2) {
          // Overflow on resumed turn with read-only usage so orchestrator retries cleanly
          input.emit({
            type: "usage",
            usage: { scope: "request", inputTokens: 1200, outputTokens: 300, totalTokens: 1500 },
          });
          input.emit({ type: "error", message: "maximum context length exceeded" });
          return { exitCode: 1, aborted: false, commandPreview: input.precomputedSpec!.preview };
        }

        // On retry (runTurnCount === 3): emit a running tool call, then throw an unexpected exception!
        input.emit({
          type: "tool_call",
          toolCall: {
            id: "tc_stuck",
            name: "read_file",
            summary: "reading file",
            status: "running",
          },
        });
        throw new Error("adapter crashed mid-retry");
      },
    };

    const internal = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internal.adapters.codex = fakeAdapter;
    internal.detections.codex = await fakeAdapter.detect(store.getAgentConfig("codex"));

    // 1. Normal turn calls buildSpawnSpec strictly once and cleans up its ephemeral file
    const waitTurnDone = () =>
      new Promise<void>((resolve) => {
        const unsub = orchestrator.subscribe((event) => {
          if (event.type === "turn-finished" && event.threadId === thread.id) {
            unsub();
            resolve();
          }
        });
      });

    const firstDone = waitTurnDone();
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "first turn",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await firstDone;

    expect(buildSpecCount).toBe(1);
    expect(runTurnCount).toBe(1);
    expect(fs.existsSync(allocatedTempFiles[0]!)).toBe(false);

    // 2. Overflow + retry throw: buildSpawnSpec called once for attempt + once for retry (total 3, not 6),
    //    all ephemeral files cleaned up, running toolCall settled to "error", and auxiliaryOverhead preserved!
    mode = "overflow-then-throw";
    const secondDone = waitTurnDone();
    await orchestrator.sendMessage({
      threadId: thread.id,
      prompt: "trigger overflow then throw",
      agentId: "codex",
      model: "gpt-6.1-sol",
    });
    await secondDone;

    expect(buildSpecCount).toBe(3);
    expect(runTurnCount).toBe(3);
    for (const f of allocatedTempFiles) {
      expect(fs.existsSync(f)).toBe(false);
    }

    const lastTurn = store.getThread(thread.id)!.turns.at(-1)!;
    expect(lastTurn.status).toBe("error");
    expect(lastTurn.error).toContain("adapter crashed mid-retry");
    expect(lastTurn.toolCalls?.find((tc) => tc.id === "tc_stuck")?.status).toBe("error");
    expect(lastTurn.usage?.auxiliaryTotalTokens).toBe(1500);
    expect(lastTurn.usage?.auxiliaryBillableTokens).toBeGreaterThan(0);
  });

  it("loads UTF-8 BOM-prefixed state.json without false corruption backup and rolls back in-memory mutations on save conflicts (B35)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-b35-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "state.json");

    // 1. UTF-8 BOM-prefixed state.json loads cleanly with zero .corrupt-*.bak files & preserves disk hash
    const writer = new LocalStore(filePath);
    const ws1 = writer.addWorkspace(path.join(dir, "ws1"));
    const th1 = writer.createThread(ws1.id, "codex");
    writer.appendTurn(th1.id, {
      id: "turn_seed_1",
      role: "user",
      content: "seed prompt",
      status: "completed",
      startedAt: "2026-12-14T10:00:00.000Z",
      finishedAt: "2026-12-14T10:00:00.000Z",
    });
    writer.upsertPluginState("demo-plugin", { enabled: true, settings: { mode: "fast" } });
    const rawJson = fs.readFileSync(filePath, "utf8");
    fs.writeFileSync(filePath, `\uFEFF${rawJson}`, "utf8");

    const bomReader = new LocalStore(filePath);
    expect(bomReader.getWorkspace(ws1.id)?.path).toBe(ws1.path);
    expect(bomReader.getThread(th1.id)?.turns).toHaveLength(1);
    const corruptBackups = fs.readdirSync(dir).filter((f) => f.includes(".corrupt-"));
    expect(corruptBackups).toEqual([]);
    // Subsequent save succeeds without false LocalStoreConflictError because hash matched raw BOM bytes
    bomReader.renameThread(th1.id, "BOM Loaded OK");
    expect(bomReader.getThread(th1.id)?.title).toBe("BOM Loaded OK");

    // 2. External modification triggers LocalStoreConflictError AND EVERY mutator rolls back in-memory state cleanly
    const stale = new LocalStore(filePath);
    const concurrent = new LocalStore(filePath);
    concurrent.renameThread(th1.id, "External Writer Wins");

    const beforeData = stale.getData({ includeAttachmentPreviews: false });
    const beforePluginVersion = stale.getPluginStateVersion();

    expect(() => stale.addWorkspace(path.join(dir, "ws-phantom"))).toThrow(LocalStoreConflictError);
    expect(() => stale.removeWorkspace(ws1.id)).toThrow(LocalStoreConflictError);
    expect(() => stale.createThread(ws1.id, "codex")).toThrow(LocalStoreConflictError);
    expect(() =>
      stale.createGroupThread({ workspaceId: ws1.id, title: "Ghost Group", members: [] }),
    ).toThrow(LocalStoreConflictError);
    expect(() => stale.updatePreferences({ costGuardEnabled: false })).toThrow(LocalStoreConflictError);
    expect(() => stale.saveSlashCommands([])).toThrow(LocalStoreConflictError);
    expect(() => stale.upsertPluginState("phantom-plugin", { enabled: true })).toThrow(
      LocalStoreConflictError,
    );
    expect(() => stale.removePluginState("demo-plugin")).toThrow(LocalStoreConflictError);
    expect(() =>
      stale.savePluginRegistries([
        {
          id: "reg_ghost",
          name: "Ghost",
          url: "https://ghost.example.com/r.json",
          enabled: true,
          addedAt: "2026-12-14T10:00:00.000Z",
        },
      ]),
    ).toThrow(LocalStoreConflictError);
    expect(() => stale.updateThreadSettings(th1.id, { permissionMode: "plan" })).toThrow(
      LocalStoreConflictError,
    );
    expect(() => stale.renameThread(th1.id, "Phantom Title")).toThrow(LocalStoreConflictError);
    expect(() => stale.setMemberEffort(th1.id, "codex::gpt-6.1-sol", "xhigh")).toThrow(
      LocalStoreConflictError,
    );
    expect(() => stale.deleteThread(th1.id)).toThrow(LocalStoreConflictError);
    expect(() => stale.clearThreadSession(th1.id, "codex")).toThrow(LocalStoreConflictError);
    expect(() => stale.compactThreadSession(th1.id, "codex", undefined, "summary")).toThrow(
      LocalStoreConflictError,
    );
    expect(() =>
      stale.appendTurn(th1.id, {
        id: "turn_phantom",
        role: "assistant",
        content: "ghost",
        status: "completed",
        startedAt: "2026-12-14T10:05:00.000Z",
      }),
    ).toThrow(LocalStoreConflictError);
    expect(() =>
      stale.updateTurn(th1.id, "turn_seed_1", (t) => {
        t.content = "mutated phantom";
      }),
    ).toThrow(LocalStoreConflictError);
    expect(() => stale.truncateThreadFromIndex(th1.id, 0)).toThrow(LocalStoreConflictError);
    expect(() => stale.forkThread(th1.id, "turn_seed_1")).toThrow(LocalStoreConflictError);
    expect(() => stale.updateAgentConfig("codex", { binaryPath: "/phantom/codex" })).toThrow(
      LocalStoreConflictError,
    );

    // Memory state and pluginStateVersion MUST be 100% identical to before the failed mutations!
    expect(stale.getData({ includeAttachmentPreviews: false })).toEqual(beforeData);
    expect(stale.getPluginStateVersion()).toBe(beforePluginVersion);
  });
});
