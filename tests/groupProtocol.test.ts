import { describe, expect, it } from "vitest";
import { buildMentionCatalog } from "../shared/catalog";
import {
  buildCollabPrompt,
  extractAutoRelayTarget,
  extractHandoffNote,
  findMentionedModelsInOrder,
} from "../electron/agents/groupProtocol";
import type { AgentDetection, AgentId, Turn } from "../shared/types";

const MOCK_DETECTIONS: Record<AgentId, AgentDetection> = {
  "deepseek-harness": {
    id: "deepseek-harness",
    status: "ready",
    binaryPath: "/dsh",
    runnerCommand: "/dsh",
    version: "0.2.3",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "deepseek-flash",
        name: "DeepSeek-V4.1-Flash",
        agentId: "deepseek-harness",
        supportedEfforts: ["off", "low", "high", "max"],
        defaultEffort: "high",
      },
      {
        id: "deepseek-v4-pro",
        name: "DeepSeek-V4-Pro",
        agentId: "deepseek-harness",
        supportedEfforts: ["off", "low", "high", "max"],
        defaultEffort: "high",
      },
    ],
  },
  zcode: {
    id: "zcode",
    status: "ready",
    binaryPath: "/zcode",
    runnerCommand: "/zcode",
    version: "0.18.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "new-provider::glm-5.3",
        name: "glm-5.3",
        agentId: "zcode",
        supportedEfforts: [],
      },
      {
        id: "new-provider::deepseek-v4.1-flash",
        name: "deepseek-v4.1-flash",
        agentId: "zcode",
        supportedEfforts: [],
      },
    ],
  },
  codex: {
    id: "codex",
    status: "ready",
    binaryPath: "/codex",
    runnerCommand: "/codex",
    version: "0.171.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "gpt-6.1-sol",
        name: "GPT-6.1-Sol",
        agentId: "codex",
        supportedEfforts: ["low", "medium", "high", "xhigh"],
        defaultEffort: "high",
      },
    ],
  },
};

describe("dynamic @mention catalog & collaboration", () => {
  const catalog = buildMentionCatalog(MOCK_DETECTIONS);

  it("disambiguates identical model names across different agents and supports short aliases", () => {
    const handles = catalog.map((c) => c.handle);
    expect(handles).toContain("DeepSeek/DeepSeek-V4.1-Flash");
    expect(handles).toContain("ZCode/deepseek-v4.1-flash");
    expect(handles).toContain("GPT-6.1-Sol");
    expect(handles).toContain("glm-5.3");

    const ordered = findMentionedModelsInOrder(
      "@deepseek 修改登录校验，改完后 @gpt 帮我审查",
      catalog,
    );
    expect(ordered.map((m) => m.handle)).toEqual(["DeepSeek/DeepSeek-V4.1-Flash", "GPT-6.1-Sol"]);

    const explicitZcode = findMentionedModelsInOrder("@ZCode/deepseek-v4.1-flash 看下日志", catalog);
    expect(explicitZcode[0]?.agentId).toBe("zcode");
  });

  it("triggers auto-relay on trailing @handle handoff lines and rework requests", () => {
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const gpt = catalog.find((c) => c.agentId === "codex")!;

    const reviewTarget = extractAutoRelayTarget(
      "我已经修改了 login.ts 的空值校验。\n\n@GPT-6.1-Sol 请审查我刚改的代码",
      catalog,
      ds.participantKey,
    );
    expect(reviewTarget?.participantKey).toBe(gpt.participantKey);

    const reworkTarget = extractAutoRelayTarget(
      "发现 1 个边界问题：token 为空字符串时未拦截。\n请 @DeepSeek/DeepSeek-V4.1-Flash 修复后再复查。",
      catalog,
      gpt.participantKey,
    );
    expect(reworkTarget?.participantKey).toBe(ds.participantKey);
  });

  it("does NOT falsely trigger relay on code blocks or passive approval summaries", () => {
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const gpt = catalog.find((c) => c.agentId === "codex")!;

    expect(
      extractAutoRelayTarget(
        "示例：\n```ts\n// @GPT-6.1-Sol test\n```\n已完成修改，向您汇报。",
        catalog,
        ds.participantKey,
      ),
    ).toBeUndefined();

    expect(
      extractAutoRelayTarget(
        "我审查了 @DeepSeek/DeepSeek-V4.1-Flash 的改动，逻辑完整，没有发现问题，可以直接合并。",
        catalog,
        gpt.participantKey,
      ),
    ).toBeUndefined();

    expect(
      extractAutoRelayTarget("审查通过，无问题。\n@我 可以直接合并。", catalog, gpt.participantKey),
    ).toBeUndefined();
  });

  it("sends full protocol only on first session turn and delta-only on subsequent turns", () => {
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const delta: Turn[] = [
      {
        id: "t2",
        role: "assistant",
        agentId: "codex",
        memberId: "codex::gpt-6.1-sol",
        memberHandle: "GPT-6.1-Sol",
        content: "第 14 行缺少空值判断，@DeepSeek/DeepSeek-V4.1-Flash 请修复。",
        status: "completed",
        startedAt: new Date().toISOString(),
      },
    ];

    const firstPrompt = buildCollabPrompt({
      target: ds,
      peers: catalog,
      isFirstSessionTurn: true,
      deltaTurns: delta,
    });
    expect(firstPrompt).toContain("<orchestrator_collab>");
    expect(firstPrompt).toContain("@GPT-6.1-Sol");

    const resumedPrompt = buildCollabPrompt({
      target: ds,
      peers: catalog,
      isFirstSessionTurn: false,
      deltaTurns: delta,
      triggeredByHandle: "GPT-6.1-Sol",
    });
    expect(resumedPrompt).not.toContain("<orchestrator_collab>");
    expect(resumedPrompt).toContain("增量同步");
    expect(resumedPrompt).toContain("第 14 行缺少空值判断");
  });

  it("parses explicit @handle:effort overrides cleanly without conflicting with punctuation", () => {
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;

    const mentioned = findMentionedModelsInOrder(
      "@DeepSeek/DeepSeek-V4.1-Flash:low 改一下配色，完成后让 @GPT-6.1-Sol:xhigh 深度审查，@glm-5.3: 顺便看下文档",
      catalog,
    );
    expect(mentioned.map((m) => m.handle)).toEqual([
      "DeepSeek/DeepSeek-V4.1-Flash",
      "GPT-6.1-Sol",
      "glm-5.3",
    ]);
    expect(mentioned[0]?.reasoningEffort).toBe("low");
    expect(mentioned[0]?.explicitEffort).toBe(true);
    expect(mentioned[1]?.reasoningEffort).toBe("xhigh");
    expect(mentioned[1]?.explicitEffort).toBe(true);
    expect(mentioned[2]?.reasoningEffort).toBeUndefined();
    expect(mentioned[2]?.explicitEffort).toBeUndefined();

    const relayWithEffort = extractAutoRelayTarget(
      "修改完成。\n\n@GPT-6.1-Sol:xhigh 请做深度审查",
      catalog,
      ds.participantKey,
    );
    expect(relayWithEffort?.handle).toBe("GPT-6.1-Sol");
    expect(relayWithEffort?.reasoningEffort).toBe("xhigh");
    expect(relayWithEffort?.explicitEffort).toBe(true);
  });

  it("injects projectRules, parallel comparison guardrails, and user relay notes properly", () => {
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const gpt = catalog.find((c) => c.agentId === "codex")!;
    const userTurn: Turn = {
      id: "u1",
      role: "user",
      content: "@DeepSeek/DeepSeek-V4.1-Flash @GPT-6.1-Sol 给出重构方案",
      status: "completed",
      startedAt: new Date().toISOString(),
    };

    const parallelPrompt = buildCollabPrompt({
      target: ds,
      peers: catalog,
      isFirstSessionTurn: true,
      deltaTurns: [userTurn],
      projectRules: "使用纯白黑白极简风格，严禁引入多余第三方依赖。",
      parallelPeers: [ds, gpt],
    });
    expect(parallelPrompt).toContain("<project_rules>");
    expect(parallelPrompt).toContain("使用纯白黑白极简风格");
    expect(parallelPrompt).toContain("<orchestrator_parallel>");
    expect(parallelPrompt).toContain("@GPT-6.1-Sol");

    const confirmRelayPrompt = buildCollabPrompt({
      target: gpt,
      peers: catalog,
      isFirstSessionTurn: false,
      deltaTurns: [userTurn],
      triggeredByHandle: "DeepSeek/DeepSeek-V4.1-Flash",
      extraRelayNote: "重点核对并发竞态与错误边界",
    });
    expect(confirmRelayPrompt).toContain("重点核对并发竞态与错误边界");

    const handoffNote = extractHandoffNote(
      "已完成重构并跑完单测。\n\n@GPT-6.1-Sol 请重点审查边界条件与性能。",
    );
    expect(handoffNote).toContain("@GPT-6.1-Sol");
    expect(handoffNote).toContain("边界条件");
  });
});
