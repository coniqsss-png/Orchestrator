import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalStore } from "../electron/store/LocalStore";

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
  });
});
