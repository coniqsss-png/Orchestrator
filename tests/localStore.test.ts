import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalStore, LocalStoreConflictError } from "../electron/store/LocalStore";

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
});
