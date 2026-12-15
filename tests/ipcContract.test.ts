import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitCommitReviewToken, OrchestratorApi, StreamEvent } from "../shared/types";

const ROOT_DIR = path.resolve(__dirname, "..");

function splitTopLevelArgs(argList: string): string[] {
  const trimmed = argList.trim();
  if (!trimmed) return [];
  const items: string[] = [];
  let current = "";
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let depthAngle = 0;
  let quote: '"' | "'" | "`" | null = null;
  let escaping = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === "\\") escaping = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "{") depthBrace += 1;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === "[") depthBracket += 1;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "<") depthAngle += 1;
    else if (ch === ">" && trimmed[i - 1] !== "=") depthAngle = Math.max(0, depthAngle - 1);

    if (
      ch === "," &&
      depthParen === 0 &&
      depthBrace === 0 &&
      depthBracket === 0 &&
      depthAngle === 0
    ) {
      if (current.trim()) items.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function extractBalancedCallArgs(source: string, openParenIdx: number): string {
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  let escaping = false;
  for (let i = openParenIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (escaping) {
      escaping = false;
      continue;
    }
    if (quote) {
      if (ch === "\\") escaping = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openParenIdx + 1, i);
      }
    }
  }
  return "";
}

function extractPreloadInvokeSignatures(source: string): Map<string, number> {
  const map = new Map<string, number>();
  const re = /ipcRenderer\.invoke\(/g;
  for (const match of source.matchAll(re)) {
    const openIdx = (match.index ?? 0) + "ipcRenderer.invoke".length;
    const rawArgs = extractBalancedCallArgs(source, openIdx);
    const args = splitTopLevelArgs(rawArgs);
    const channelMatch = /^["'](orchestrator:[^"']+)["']$/.exec(args[0] ?? "");
    if (!channelMatch) continue;
    const channel = channelMatch[1];
    expect(map.has(channel), `Duplicate preload channel: ${channel}`).toBe(false);
    map.set(channel, args.length - 1);
  }
  return map;
}

function extractMainHandleSignatures(source: string): Map<string, number> {
  const map = new Map<string, number>();
  const re = /ipcMain\.handle\(\s*["'](orchestrator:[^"']+)["']\s*,\s*(?:async\s*)?\(/g;
  for (const match of source.matchAll(re)) {
    const channel = match[1];
    const openIdx = (match.index ?? 0) + match[0].length - 1;
    const rawParams = extractBalancedCallArgs(source, openIdx);
    const params = splitTopLevelArgs(rawParams);
    expect(map.has(channel), `Duplicate main handler channel: ${channel}`).toBe(false);
    // Subtract leading `_event` parameter
    map.set(channel, Math.max(0, params.length - 1));
  }
  return map;
}

describe("IPC and StreamEvent preload/main contract (Stage 0)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unmock("electron");
  });

  it("maintains exact 1-to-1 channel and parameter-count parity across all 75 preload/main IPC pairs", () => {
    const preloadSrc = fs.readFileSync(path.join(ROOT_DIR, "electron", "preload.ts"), "utf8");
    const mainSrc = fs.readFileSync(path.join(ROOT_DIR, "electron", "main.ts"), "utf8");

    const preloadSigs = extractPreloadInvokeSignatures(preloadSrc);
    const mainSigs = extractMainHandleSignatures(mainSrc);

    const preloadChannels = Array.from(preloadSigs.keys()).sort();
    const mainChannels = Array.from(mainSigs.keys()).sort();
    expect(preloadChannels).toEqual(mainChannels);
    expect(preloadChannels.length).toBe(78);

    // Every channel's handler parameter count MUST cover the arguments forwarded by preload
    for (const channel of preloadChannels) {
      expect(
        mainSigs.get(channel),
        `Parameter count mismatch on IPC channel ${channel}`,
      ).toBe(preloadSigs.get(channel));
    }
  });

  it("exposes OrchestratorApi via contextBridge, forwards arguments & return values in order, and supports all 10 StreamEvent types with idempotent unsubscribe", async () => {
    const exposed: Record<string, unknown> = {};
    const invokeMock = vi.fn(async (channel: string, ...args: unknown[]) => ({
      channel,
      args,
    }));
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

    vi.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: (key: string, value: unknown) => {
          exposed[key] = value;
        },
      },
      ipcRenderer: {
        invoke: invokeMock,
        on: (channel: string, fn: (...args: unknown[]) => void) => {
          if (!listeners.has(channel)) listeners.set(channel, new Set());
          listeners.get(channel)!.add(fn);
        },
        removeListener: (channel: string, fn: (...args: unknown[]) => void) => {
          listeners.get(channel)?.delete(fn);
        },
      },
    }));

    await import("../electron/preload");
    const api = exposed.orchestrator as OrchestratorApi;
    expect(api).toBeDefined();

    // Verify Git & Checkpoint IPC parameter ordering and return passthrough
    expect(await api.getGitStatus("/repo/app")).toEqual({
      channel: "orchestrator:git-status",
      args: ["/repo/app"],
    });
    expect(await api.getGitDiff("/repo/app", " note.txt", true)).toEqual({
      channel: "orchestrator:git-diff",
      args: ["/repo/app", " note.txt", true],
    });
    expect(await api.stageFile("/repo/app", "[id].ts")).toEqual({
      channel: "orchestrator:git-stage-file",
      args: ["/repo/app", "[id].ts"],
    });
    expect(await api.unstageFile("/repo/app", "[id].ts")).toEqual({
      channel: "orchestrator:git-unstage-file",
      args: ["/repo/app", "[id].ts"],
    });
    expect(await api.stageAll("/repo/app")).toEqual({
      channel: "orchestrator:git-stage-all",
      args: ["/repo/app"],
    });

    const sampleReview: GitCommitReviewToken = {
      worktreeRoot: "/repo",
      branch: "refs/heads/main",
      headSha: "a".repeat(40),
      baseTreeSha: "c".repeat(40),
      indexTreeSha: "b".repeat(40),
      scopePrefix: "app/",
      stagedPaths: ["app/in.txt"],
      outsideStagedPaths: [],
    };
    expect(await api.commitGit("/repo/app", "feat: scoped commit", sampleReview)).toEqual({
      channel: "orchestrator:git-commit",
      args: ["/repo/app", "feat: scoped commit", sampleReview],
    });
    expect(await api.getCheckpointDiff("/repo/app", "a".repeat(40), "b".repeat(40))).toEqual({
      channel: "orchestrator:get-checkpoint-diff",
      args: ["/repo/app", "a".repeat(40), "b".repeat(40)],
    });
    expect(await api.rollbackToCheckpoint("thread-1", "turn-2")).toEqual({
      channel: "orchestrator:rollback-checkpoint",
      args: ["thread-1", "turn-2"],
    });

    // Verify all 10 StreamEvent discriminants deliver cleanly and stop after unsubscribe
    const received: StreamEvent["type"][] = [];
    const unsubscribe = api.onStreamEvent((event) => {
      received.push(event.type);
    });
    expect(listeners.get("orchestrator:stream-event")?.size).toBe(1);

    const sampleEvents: StreamEvent[] = [
      { type: "turn-started", threadId: "t1", turn: { id: "u1", role: "user", content: "hi", status: "completed", startedAt: "" } },
      { type: "turn-updated", threadId: "t1", turn: { id: "a1", role: "assistant", content: "ok", status: "running", startedAt: "" } },
      {
        type: "turn-finished",
        threadId: "t1",
        turn: { id: "a1", role: "assistant", content: "ok", status: "completed", startedAt: "" },
        thread: {
          id: "t1",
          workspaceId: "w1",
          title: "demo",
          agentId: "codex",
          permissionMode: "edit",
          model: "gpt-5",
          providerSessionIds: {},
          turns: [],
          createdAt: "",
          updatedAt: "",
        },
      },
      {
        type: "thread-updated",
        thread: {
          id: "t1",
          workspaceId: "w1",
          title: "demo",
          agentId: "codex",
          permissionMode: "edit",
          model: "gpt-5",
          providerSessionIds: {},
          turns: [],
          createdAt: "",
          updatedAt: "",
        },
      },
      { type: "detections-updated", detections: {} as never },
      {
        type: "preview-updated",
        state: {
          workspacePath: "/repo",
          targets: [],
          activeTargetId: null,
          devStatus: "idle",
          devCommand: "",
          devCwd: "/repo",
          detectedUrl: null,
          buildStatus: "idle",
          logs: [],
        },
      },
      { type: "terminal-output", workspacePath: "/repo", data: "ready\n" },
      { type: "terminal-exit", workspacePath: "/repo", code: 0 },
      { type: "plugins-updated", workspacePath: null },
      { type: "focus-thread", threadId: "t1" },
      { type: "worktree-waiter-updated", waiterId: "wtw_1", threadId: "t1", status: "queued" },
    ];

    const streamSet = listeners.get("orchestrator:stream-event")!;
    for (const ev of sampleEvents) {
      for (const fn of streamSet) fn({}, ev);
    }
    expect(received).toEqual(sampleEvents.map((e) => e.type));
    expect(received).toHaveLength(11);

    // Unsubscribe is idempotent and detaches listener cleanly
    unsubscribe();
    unsubscribe();
    expect(listeners.get("orchestrator:stream-event")?.size).toBe(0);
    for (const fn of listeners.get("orchestrator:stream-event") ?? []) {
      fn({}, { type: "focus-thread", threadId: "late" });
    }
    expect(received).toHaveLength(11);
  });
});
