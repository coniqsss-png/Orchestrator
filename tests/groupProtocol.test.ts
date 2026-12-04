import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildMentionCatalog } from "../shared/catalog";
import {
  buildConversationRenderBlocks,
  detectDesignatedReporter,
  inferSmartDispatchMode,
  isCoordinatedOrDelegatedPrompt,
} from "../shared/dispatch";
import {
  buildCollabPrompt,
  buildCompactContextDigest,
  buildVisualCanvasHint,
  extractAutoRelayTarget,
  extractAutoRelayTargets,
  extractHandoffNote,
  findMentionedModelsInOrder,
  stripCodeBlocks,
} from "../electron/agents/groupProtocol";
import { AgentOrchestrator } from "../electron/agents/registry";
import type { AgentAdapter, AgentRunInput, AgentRunResult } from "../electron/agents/types";
import { LocalStore } from "../electron/store/LocalStore";
import type { AgentDetection, AgentId, Turn } from "../shared/types";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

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
  "claude-code": {
    id: "claude-code",
    status: "ready",
    binaryPath: "/claude",
    runnerCommand: "/claude",
    version: "2.1.252",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "opus",
        name: "Claude Opus",
        agentId: "claude-code",
        supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
        defaultEffort: "high",
      },
    ],
  },
  opencode: {
    id: "opencode",
    status: "ready",
    binaryPath: "/opencode",
    runnerCommand: "/opencode",
    version: "1.18.30",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "local/grok-4.6",
        name: "grok-4.6",
        agentId: "opencode",
        supportedEfforts: ["low", "medium", "high", "max"],
        defaultEffort: "high",
      },
    ],
  },
  qoder: {
    id: "qoder",
    status: "ready",
    binaryPath: "/qodercli",
    runnerCommand: "/qodercli",
    version: "1.0.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "performance",
        name: "Qoder Performance",
        agentId: "qoder",
        supportedEfforts: ["low", "medium", "high"],
        defaultEffort: "high",
      },
    ],
  },
  devin: {
    id: "devin",
    status: "ready",
    binaryPath: "/devin",
    runnerCommand: "/devin",
    version: "1.0.0",
    detail: "ok",
    checkedAt: "",
    models: [
      {
        id: "swe-2.1",
        name: "SWE-2.1",
        agentId: "devin",
        supportedEfforts: ["low", "medium", "high", "xhigh", "max"],
        defaultEffort: "high",
      },
      {
        id: "swe-2",
        name: "SWE-2",
        agentId: "devin",
        supportedEfforts: ["medium", "high", "max"],
        defaultEffort: "high",
      },
    ],
  },
  antigravity: {
    id: "antigravity",
    status: "missing",
    binaryPath: null,
    runnerCommand: null,
    version: null,
    detail: "missing",
    checkedAt: "",
    models: [],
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

    const multiPlatform = findMentionedModelsInOrder(
      "@qoder:high 实现接口，@devin 写单测，@claude:xhigh 审查，@oc 跑基准",
      catalog,
    );
    expect(multiPlatform.map((m) => m.agentId)).toEqual([
      "qoder",
      "devin",
      "claude-code",
      "opencode",
    ]);
    expect(multiPlatform[0]?.reasoningEffort).toBe("high");
    expect(multiPlatform[2]?.reasoningEffort).toBe("xhigh");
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

  it("omits disabled agents from the @mention catalog completely", () => {
    const withDisabled: Record<AgentId, AgentDetection> = {
      ...MOCK_DETECTIONS,
      devin: {
        ...MOCK_DETECTIONS.devin,
        status: "disabled",
        models: [],
      },
    };
    const filtered = buildMentionCatalog(withDisabled);
    expect(filtered.some((item) => item.agentId === "devin")).toBe(false);
    expect(findMentionedModelsInOrder("@devin 请处理", filtered)).toEqual([]);
  });

  it("extracts multiple delegated targets for parallel fan-out when a coordinator splits tasks", () => {
    const glm = catalog.find((c) => c.handle === "glm-5.3")!;
    const reply = [
      "我已把本次审计拆分为两条并行任务，请同时开展：",
      "@DeepSeek/DeepSeek-V4.1-Flash:max 负责排查后端 SQL 注入与权限越权",
      "@GPT-6.1-Sol:xhigh 负责排查前端支付回调与依赖漏洞",
    ].join("\n");

    const targets = extractAutoRelayTargets(reply, catalog, glm.participantKey);
    expect(targets.map((t) => t.handle)).toEqual([
      "DeepSeek/DeepSeek-V4.1-Flash",
      "GPT-6.1-Sol",
    ]);
    expect(targets[0]?.reasoningEffort).toBe("max");
    expect(targets[1]?.reasoningEffort).toBe("xhigh");
  });

  it("does not split dotted model version handles like @SWE-2.1:max into @SWE-2", () => {
    const mentioned = findMentionedModelsInOrder(
      "首先由 @SWE-2.1:max 来设计效果，再交给 @GPT-6.1-Sol 审查。",
      catalog,
    );
    expect(mentioned.map((m) => m.handle)).toEqual(["SWE-2.1", "GPT-6.1-Sol"]);
    expect(mentioned[0]?.reasoningEffort).toBe("max");
  });

  it("builds compact context digests and preserves head+tail handoff instructions in long deltas", () => {
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const longMiddle = "中间细节日志。".repeat(600);
    const turns: Turn[] = [
      {
        id: "u1",
        role: "user",
        content: "重构教师排课系统前端界面并修复排课周次偏移 Bug。",
        status: "completed",
        startedAt: new Date().toISOString(),
      },
      {
        id: "a1",
        role: "assistant",
        agentId: "devin",
        memberHandle: "SWE-2",
        content: `已完成样式底座重构。\n${longMiddle}\n请 @DeepSeek/DeepSeek-V4.1-Flash 继续重构课表组件。`,
        checkpoint: {
          beforeTree: "a",
          afterTree: "b",
          changedFiles: 4,
          insertions: 210,
          deletions: 45,
          changedPaths: ["src/styles/theme.css (+120/-20)", "src/components/Timetable.vue (+90/-25)"],
        },
        status: "completed",
        startedAt: new Date().toISOString(),
      },
    ];

    const digest = buildCompactContextDigest(turns);
    expect(digest).toContain("[原始目标]");
    expect(digest).toContain("重构教师排课系统前端界面");
    expect(digest).toContain("改动 4 文件 +210/-45");
    expect(digest).toContain("src/styles/theme.css");
    expect(digest.length).toBeLessThanOrEqual(2400);

    const prompt = buildCollabPrompt({
      target: ds,
      peers: catalog.slice(0, 3),
      isFirstSessionTurn: true,
      deltaTurns: [turns[1]],
      compactedSummary: digest,
    });
    expect(prompt).toContain("<compacted_context>");
    expect(prompt).toContain("成本与效率纪律");
    expect(prompt).toContain("已压缩中间");
    expect(prompt).toContain("本轮改动文件清单");
    expect(prompt).toContain("src/components/Timetable.vue (+90/-25)");
    // Trailing handoff instruction must survive head+tail clipping!
    expect(prompt).toContain("继续重构课表组件");
  });

  it("routes coordinator delegation and designated reporter prompts to relay mode and identifies the reporter", () => {
    const swe21 = catalog.find((c) => c.handle === "SWE-2.1")!;
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const swe2 = catalog.find((c) => c.handle === "SWE-2")!;

    const delegatedPrompt =
      "@SWE-2.1:max 我有三个数学题分别是 1+1=? 2+2=? 1+1+2+3=? 你做第三个，剩下两个你分给 @DeepSeek/DeepSeek-V4.1-Flash:max 和 @SWE-2:max 来做，最后由你给我汇报所有结果";
    expect(inferSmartDispatchMode(delegatedPrompt)).toBe("relay");
    expect(isCoordinatedOrDelegatedPrompt(delegatedPrompt)).toBe(true);
    expect(detectDesignatedReporter(delegatedPrompt, [swe21, ds, swe2])?.handle).toBe("SWE-2.1");

    const explicitReporterPrompt =
      "@DeepSeek/DeepSeek-V4.1-Flash 做前端，@SWE-2 做后端，最后由 @SWE-2.1 统一汇报结果";
    expect(inferSmartDispatchMode(explicitReporterPrompt)).toBe("relay");
    expect(detectDesignatedReporter(explicitReporterPrompt, [ds, swe2, swe21])?.handle).toBe(
      "SWE-2.1",
    );

    const singleWorkerCommandPrompt =
      "@GPT-6.1-Sol 我需要阅读一下后端中的支付模块，请你指挥 @DeepSeek/DeepSeek-V4.1-Flash 来完成这个任务，最后完成后由 @GPT-6.1-Sol 来向我汇报";
    const gpt = catalog.find((c) => c.agentId === "codex")!;
    expect(inferSmartDispatchMode(singleWorkerCommandPrompt)).toBe("relay");
    expect(isCoordinatedOrDelegatedPrompt(singleWorkerCommandPrompt)).toBe(true);
    expect(detectDesignatedReporter(singleWorkerCommandPrompt, [gpt, ds])?.handle).toBe(
      "GPT-6.1-Sol",
    );

    const comparePrompt =
      "@DeepSeek/DeepSeek-V4.1-Flash @SWE-2.1 请各自独立给出登录重构方案对比";
    expect(inferSmartDispatchMode(comparePrompt)).toBe("parallel");
    expect(isCoordinatedOrDelegatedPrompt(comparePrompt)).toBe(false);
    expect(detectDesignatedReporter(comparePrompt, [ds, swe21])).toBeUndefined();
  });

  it("folds intermediate worker turns into a collapsible collab-process block and promotes only the final reporter", () => {
    const now = new Date().toISOString();

    // Case 1: Existing 3-way parallel batch where prompt designated @SWE-2.1 as final reporter
    const parallelDesignatedBlocks = buildConversationRenderBlocks([
      {
        id: "u1",
        role: "user",
        content:
          "@SWE-2.1:max 你做第三题，剩下两题分给 @DeepSeek/DeepSeek-V4.1-Flash 和 @SWE-2-Flash，最后由你给我汇报所有结果",
        status: "completed",
        startedAt: now,
      },
      {
        id: "a1",
        role: "assistant",
        agentId: "devin",
        memberHandle: "SWE-2.1",
        parallelGroupId: "pg_1",
        content: "最终结果汇总：2, 4, 7。",
        status: "completed",
        startedAt: now,
      },
      {
        id: "a2",
        role: "assistant",
        agentId: "deepseek-harness",
        memberHandle: "DeepSeek/DeepSeek-V4.1-Flash",
        parallelGroupId: "pg_1",
        content: "1+1 = 2",
        status: "completed",
        startedAt: now,
      },
      {
        id: "a3",
        role: "assistant",
        agentId: "devin",
        memberHandle: "SWE-2-Flash",
        parallelGroupId: "pg_1",
        content: "2+2 = 4",
        status: "completed",
        startedAt: now,
      },
    ]);
    expect(parallelDesignatedBlocks.map((b) => b.kind)).toEqual([
      "single",
      "collab-process",
      "single",
    ]);
    const procBlock = parallelDesignatedBlocks[1];
    const finalBlock = parallelDesignatedBlocks[2];
    expect(procBlock?.kind === "collab-process" && procBlock.turns.map((t) => t.memberHandle)).toEqual([
      "DeepSeek/DeepSeek-V4.1-Flash",
      "SWE-2-Flash",
    ]);
    expect(finalBlock?.kind === "single" && finalBlock.turn.memberHandle).toBe("SWE-2.1");
    expect(finalBlock?.kind === "single" && finalBlock.isFinalReport).toBe(true);

    // Case 2: Multi-step coordinator -> parallel workers -> coordinator fan-in final report
    const fanInBlocks = buildConversationRenderBlocks([
      { id: "u2", role: "user", content: "@SWE-2.1 统筹重构", status: "completed", startedAt: now },
      { id: "p1", role: "assistant", memberHandle: "SWE-2.1", content: "分工如下", status: "completed", startedAt: now },
      { id: "w1", role: "assistant", memberHandle: "DeepSeek", parallelGroupId: "pg_2", triggeredByHandle: "SWE-2.1", content: "前端完成", status: "completed", startedAt: now },
      { id: "w2", role: "assistant", memberHandle: "SWE-2-Flash", parallelGroupId: "pg_2", triggeredByHandle: "SWE-2.1", content: "后端完成", status: "completed", startedAt: now },
      { id: "f1", role: "assistant", memberHandle: "SWE-2.1", triggeredByHandle: "DeepSeek / SWE-2-Flash", content: "全部完成，最终汇总如下", status: "completed", startedAt: now },
    ]);
    expect(fanInBlocks.map((b) => b.kind)).toEqual(["single", "collab-process", "single"]);
    expect(fanInBlocks[1]?.kind === "collab-process" && fanInBlocks[1].turns.length).toBe(3);
    expect(fanInBlocks[2]?.kind === "single" && fanInBlocks[2].turn.id).toBe("f1");

    // Case 3: Genuine parallel proposal comparison stays side-by-side with allowAdopt = true
    const compareBlocks = buildConversationRenderBlocks([
      { id: "u3", role: "user", content: "@SWE-2.1 @DeepSeek 各自独立给出重构方案对比", status: "completed", startedAt: now },
      { id: "c1", role: "assistant", memberHandle: "SWE-2.1", parallelGroupId: "pg_3", content: "方案A", status: "completed", startedAt: now },
      { id: "c2", role: "assistant", memberHandle: "DeepSeek", parallelGroupId: "pg_3", content: "方案B", status: "completed", startedAt: now },
    ]);
    expect(compareBlocks.map((b) => b.kind)).toEqual(["single", "parallel-compare"]);
    expect(compareBlocks[1]?.kind === "parallel-compare" && compareBlocks[1].allowAdopt).toBe(true);

    // Case 4: Interrupted / Cost-Guard-paused worker before designated reporter summarizes
    // must NOT fold the coordinator's earlier report into collab-process or promote the paused worker!
    const interruptedBlocks = buildConversationRenderBlocks([
      {
        id: "u4",
        role: "user",
        content:
          "@DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API:max 我需要你读取项目结构。你负责前端 把后端分给 @SWE-2-Flash:max 最后由你统一汇报",
        status: "completed",
        startedAt: now,
      },
      {
        id: "d1",
        role: "assistant",
        agentId: "deepseek-harness",
        memberId: "deepseek-harness::deepseek-official::deepseek-flash",
        memberHandle: "DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API",
        content: "前端结构梳理完成，后端交接给 @SWE-2-Flash",
        status: "completed",
        startedAt: now,
      },
      {
        id: "s1",
        role: "assistant",
        agentId: "devin",
        memberId: "devin::swe-2-flash",
        memberHandle: "SWE-2-Flash",
        triggeredByHandle: "DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API",
        content: "后端审查阶段性结果...",
        status: "aborted",
        guardTriggered: true,
        error: "保护暂停",
        startedAt: now,
      },
    ]);
    expect(interruptedBlocks.map((b) => b.kind)).toEqual(["single", "single", "single"]);
    expect(interruptedBlocks[1]?.kind === "single" && interruptedBlocks[1].turn.id).toBe("d1");
    expect(interruptedBlocks[2]?.kind === "single" && interruptedBlocks[2].isFinalReport).toBe(false);
  });

  it("prioritizes active thread peers for short aliases (@DeepSeek) over uninvolved default profiles", () => {
    const multiProfileDetections: Record<AgentId, AgentDetection> = {
      ...MOCK_DETECTIONS,
      "deepseek-harness": {
        ...MOCK_DETECTIONS["deepseek-harness"],
        models: [
          {
            id: "deepseek-account::deepseek-flash",
            name: "DeepSeek-V4.1-Flash",
            agentId: "deepseek-harness",
            badge: "官方账号",
            supportedEfforts: ["off", "low", "high", "max"],
            defaultEffort: "high",
          },
          {
            id: "deepseek-official::deepseek-flash",
            name: "DeepSeek-V4.1-Flash",
            agentId: "deepseek-harness",
            badge: "DeepSeek API",
            supportedEfforts: ["off", "low", "high", "max"],
            defaultEffort: "high",
          },
        ],
      },
    };
    const multiCatalog = buildMentionCatalog(multiProfileDetections);
    const dsApi = multiCatalog.find((m) => m.model === "deepseek-official::deepseek-flash")!;
    const swe = multiCatalog.find((m) => m.handle === "SWE-2.1")!;

    // Worker writes short `@DeepSeek` instead of `@DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API`
    const targets = extractAutoRelayTargets(
      "后端审查完成。\n@DeepSeek 请汇总最终报告。",
      multiCatalog,
      swe.participantKey,
      [dsApi, swe],
    );
    expect(targets[0]?.participantKey).toBe(dsApi.participantKey);

    // Designated reporter detection also handles both "最后由你统一汇报" and short "@DeepSeek"
    const prompt1 =
      "@DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API:max 我需要你读取项目结构。你负责前端 把后端分给 @SWE-2.1:max 最后由你统一汇报";
    expect(detectDesignatedReporter(prompt1, [dsApi, swe])?.participantKey).toBe(
      dsApi.participantKey,
    );
    const prompt2 =
      "@DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API:max 负责前端，@SWE-2.1 负责后端，最后由 deepseek 给我统一汇报";
    expect(detectDesignatedReporter(prompt2, [dsApi, swe])?.participantKey).toBe(
      dsApi.participantKey,
    );
    // Genuine parallel "你总结前端，你总结后端" without finality cue must NOT false-match a designated reporter
    expect(
      detectDesignatedReporter("@DeepSeek/DeepSeek-V4.1-Flash-DeepSeek-API 你总结前端，@SWE-2.1 你总结后端", [
        dsApi,
        swe,
      ]),
    ).toBeUndefined();
  });

  it("interpolates coordinator handle in collab prompt, preserves parallel extra notes, and guards mention boundaries", () => {
    const gpt = catalog.find((c) => c.agentId === "codex")!;
    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const userTurn: Turn = {
      id: "u_interp",
      role: "user",
      content: "@GPT-6.1-Sol 统筹检查",
      status: "completed",
      startedAt: new Date().toISOString(),
    };

    const collabPrompt = buildCollabPrompt({
      target: gpt,
      peers: catalog.slice(0, 3),
      isFirstSessionTurn: true,
      deltaTurns: [userTurn],
    });
    expect(collabPrompt).toContain(`@${gpt.handle}`);
    expect(collabPrompt).not.toContain("${target.handle}");

    const parallelWithNote = buildCollabPrompt({
      target: ds,
      peers: catalog.slice(0, 3),
      isFirstSessionTurn: true,
      deltaTurns: [userTurn],
      parallelPeers: [ds, gpt],
      extraRelayNote: "只检查并发安全边界",
    });
    expect(parallelWithNote).toContain("只检查并发安全边界");

    // Stray single backtick on an earlier line must not swallow @mentions on later lines
    const stripped = stripCodeBlocks("注意 `unclosed\n\n@GPT-6.1-Sol 请审查\n~~~ts\n// @deepseek\n~~~");
    expect(stripped).toContain("@GPT-6.1-Sol");
    expect(stripped).not.toContain("@deepseek");

    // Non-boundary mentions like `@deepseekfix` or `user@claude check` must not falsely trigger relay
    expect(
      extractAutoRelayTargets(
        "检查完成，参考 @deepseekfix 和 user@claude check 的日志。",
        catalog,
        gpt.participantKey,
      ),
    ).toEqual([]);

    // Valid English space-separated handoff still matches cleanly
    const validEng = extractAutoRelayTargets(
      "Please @claude review the patch.",
      catalog,
      gpt.participantKey,
    );
    expect(validEng.map((m) => m.agentId)).toEqual(["claude-code"]);
  });

  it("injects concise visual canvas hint ONLY on planning/diagram/comparison prompts or plan mode", async () => {
    const hint = buildVisualCanvasHint();
    expect(hint).toContain("<visual_canvas_hint>");
    expect(hint).toContain("mindmap");
    expect(hint).toContain("flowchart");
    expect(hint).toContain("compare");
    expect(hint.length).toBeLessThan(420);

    const ds = catalog.find((c) => c.agentId === "deepseek-harness")!;
    const gpt = catalog.find((c) => c.agentId === "codex")!;
    const now = new Date().toISOString();

    const bugfixTurn: Turn = {
      id: "u_bugfix",
      role: "user",
      content: "修复登录按钮样式",
      status: "completed",
      startedAt: now,
    };
    const archTurn: Turn = {
      id: "u_arch",
      role: "user",
      content: "帮我出一套缓存架构方案",
      status: "completed",
      startedAt: now,
    };
    const mindmapTurn: Turn = {
      id: "u_mindmap",
      role: "user",
      content: "画一个思维导图梳理模块职责",
      status: "completed",
      startedAt: now,
    };

    // Collab prompt: omitted on trivial bug-fix in edit mode, injected on planning/mindmap/plan mode
    expect(
      buildCollabPrompt({
        target: ds,
        peers: [ds, gpt],
        isFirstSessionTurn: true,
        deltaTurns: [bugfixTurn],
        permissionMode: "edit",
      }),
    ).not.toContain("<visual_canvas_hint>");

    expect(
      buildCollabPrompt({
        target: ds,
        peers: [ds, gpt],
        isFirstSessionTurn: true,
        deltaTurns: [archTurn],
        permissionMode: "edit",
      }),
    ).toContain("<visual_canvas_hint>");

    expect(
      buildCollabPrompt({
        target: ds,
        peers: [ds, gpt],
        isFirstSessionTurn: false,
        deltaTurns: [mindmapTurn],
        permissionMode: "edit",
      }),
    ).toContain("<visual_canvas_hint>");

    expect(
      buildCollabPrompt({
        target: ds,
        peers: [ds, gpt],
        isFirstSessionTurn: true,
        deltaTurns: [bugfixTurn],
        permissionMode: "plan",
      }),
    ).toContain("<visual_canvas_hint>");

    // End-to-end single-agent fresh & resumed prompt wiring in AgentOrchestrator
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orch-visual-hint-"));
    tempDirs.push(dir);
    const store = new LocalStore(path.join(dir, "state.json"));
    const ws = store.addWorkspace(dir);
    const thread = store.createThread(ws.id, "codex");
    const orchestrator = new AgentOrchestrator(store);

    const receivedPrompts: string[] = [];
    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, AgentAdapter>;
      detections: Record<AgentId, AgentDetection>;
    };
    internals.detections = structuredClone(MOCK_DETECTIONS);
    internals.adapters.codex = {
      id: "codex",
      detect: async () => MOCK_DETECTIONS.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input: AgentRunInput): Promise<AgentRunResult> => {
        receivedPrompts.push(input.prompt);
        input.emit({ type: "session", sessionId: "codex_sess_vis" });
        input.emit({ type: "text_replace", text: "ok" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };

    const runAndWait = async (prompt: string, permissionMode: "edit" | "plan") => {
      const done = new Promise<void>((resolve) => {
        const unsub = orchestrator.subscribe((ev) => {
          if (ev.type === "turn-finished" && ev.threadId === thread.id) {
            unsub();
            resolve();
          }
        });
      });
      await orchestrator.sendMessage({
        threadId: thread.id,
        prompt,
        agentId: "codex",
        model: "gpt-6.1-sol",
        permissionMode,
      });
      await done;
    };

    // 1. Fresh trivial prompt in edit mode -> zero extra tokens
    await runAndWait("修复登录按钮样式", "edit");
    expect(receivedPrompts[0]).toBe("修复登录按钮样式");

    // 2. Resumed architecture planning prompt in edit mode -> visual hint injected
    await runAndWait("帮我出一套缓存架构方案", "edit");
    expect(receivedPrompts[1]).toContain("<visual_canvas_hint>");
    expect(receivedPrompts[1]).toContain("帮我出一套缓存架构方案");

    // 3. Resumed trivial prompt in edit mode -> back to zero extra tokens
    await runAndWait("把间距改成 8px", "edit");
    expect(receivedPrompts[2]).toBe("把间距改成 8px");

    // 4. Resumed trivial prompt in plan mode -> visual hint injected
    await runAndWait("修复登录按钮样式", "plan");
    expect(receivedPrompts[3]).toContain("<visual_canvas_hint>");
  });
});
