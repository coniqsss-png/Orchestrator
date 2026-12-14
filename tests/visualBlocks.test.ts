import { describe, expect, it } from "vitest";
import { createDefaultSlashCommands } from "../shared/types";
import {
  extractVisualArtifactsFromMarkdown,
  extractVisualArtifactsFromTurns,
  isVisualFenceLanguage,
  parseCompare,
  parseFlowchart,
  parseMindMap,
  parseVisualFenceBlock,
  shouldAutoPromptVisualHint,
  type CompareData,
  type FlowchartData,
  type MindMapData,
} from "../shared/visualBlocks";

describe("shared/visualBlocks language detection", () => {
  it("detects dedicated visual fence languages and mermaid mindmap/flowchart blocks", () => {
    expect(isVisualFenceLanguage("mindmap")).toBe("mindmap");
    expect(isVisualFenceLanguage("mind-map")).toBe("mindmap");
    expect(isVisualFenceLanguage("xmind")).toBe("mindmap");

    expect(isVisualFenceLanguage("flowchart")).toBe("flowchart");
    expect(isVisualFenceLanguage("flow")).toBe("flowchart");
    expect(isVisualFenceLanguage("architecture")).toBe("flowchart");
    expect(isVisualFenceLanguage("arch")).toBe("flowchart");
    expect(isVisualFenceLanguage("diagram")).toBe("flowchart");

    expect(isVisualFenceLanguage("compare")).toBe("compare");
    expect(isVisualFenceLanguage("options")).toBe("compare");
    expect(isVisualFenceLanguage("decision")).toBe("compare");
    expect(isVisualFenceLanguage("tradeoffs")).toBe("compare");

    expect(isVisualFenceLanguage("mermaid", "%% title: Plan\nmindmap\n  root((A))")).toBe(
      "mindmap",
    );
    expect(isVisualFenceLanguage("mermaid", "flowchart LR\n  A --> B")).toBe("flowchart");
    expect(isVisualFenceLanguage("mermaid", "graph TD\n  A --> B")).toBe("flowchart");
    expect(isVisualFenceLanguage("mermaid", "sequenceDiagram\n  A->>B: hi")).toBeNull();
    expect(isVisualFenceLanguage("typescript", "const x = 1;")).toBeNull();
    expect(isVisualFenceLanguage(undefined, "")).toBeNull();
  });
});

describe("parseMindMap", () => {
  it("parses Markdown headings, nested bullets, notes, and status tags with stable IDs", () => {
    const md = [
      "# 认证系统重构",
      "## 核心目标 [重点]",
      "- 统一 JWT 签发 — 支持 Access/Refresh 双令牌 [进行中]",
      "  - 短周期 Access Token [已完成]",
      "  - Refresh Token 轮换 :: 防重放攻击 [注意]",
      "- 清理旧 Session 耦合 | 需兼容老客户端 [风险]",
      "## 落地阶段",
      "### Phase 1",
      "- 新增 TokenService [done]",
    ].join("\n");

    const parsed = parseMindMap(md);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("认证系统重构");
    expect(parsed!.root.id).toBe("mm_0");
    expect(parsed!.root.children).toHaveLength(2);
    expect(parsed!.root.children[0].id).toBe("mm_0_0");
    expect(parsed!.root.children[0].label).toBe("核心目标");
    expect(parsed!.root.children[0].tone).toBe("highlight");

    const jwtNode = parsed!.root.children[0].children[0];
    expect(jwtNode.id).toBe("mm_0_0_0");
    expect(jwtNode.label).toBe("统一 JWT 签发");
    expect(jwtNode.note).toBe("支持 Access/Refresh 双令牌");
    expect(jwtNode.tone).toBe("wip");
    expect(jwtNode.children[0]).toMatchObject({
      id: "mm_0_0_0_0",
      label: "短周期 Access Token",
      tone: "done",
    });
    expect(jwtNode.children[1]).toMatchObject({
      id: "mm_0_0_0_1",
      label: "Refresh Token 轮换",
      note: "防重放攻击",
      tone: "warn",
    });

    const sessionNode = parsed!.root.children[0].children[1];
    expect(sessionNode).toMatchObject({
      label: "清理旧 Session 耦合",
      note: "需兼容老客户端",
      tone: "risk",
    });

    expect(parsed!.nodeCount).toBe(9);
    expect(parsed!.maxDepth).toBe(3);
  });

  it("parses Mermaid mindmap indented trees and JSON mindmaps cleanly", () => {
    const mermaid = [
      "mindmap",
      "  root((Orchestrator 架构))",
      "    前端层 [highlight]",
      "      ::icon(fa fa-code)",
      "      React 19 渲染层(Vite)",
      "      Workbench[右侧工作台 — 预览/Git/终端]",
      "    main(主进程)",
      "      LocalStore[本地持久化 [done]]",
    ].join("\n");

    const parsedMermaid = parseMindMap(mermaid);
    expect(parsedMermaid).not.toBeNull();
    expect(parsedMermaid!.title).toBe("Orchestrator 架构");
    expect(parsedMermaid!.root.children.map((c) => c.label)).toEqual(["前端层", "主进程"]);
    expect(parsedMermaid!.root.children[0].tone).toBe("highlight");
    expect(parsedMermaid!.root.children[0].children[0].label).toBe("React 19 渲染层(Vite)");
    expect(parsedMermaid!.root.children[0].children[1]).toMatchObject({
      label: "右侧工作台",
      note: "预览/Git/终端",
    });
    expect(parsedMermaid!.root.children[1].children[0]).toMatchObject({
      label: "本地持久化",
      tone: "done",
    });

    const json = JSON.stringify({
      title: "发布清单",
      children: [
        { label: "构建校验 [done]", note: "typecheck + vitest" },
        { label: "打包签名", tone: "wip", children: ["生成 icns", "ad-hoc codesign"] },
      ],
    });
    const parsedJson = parseMindMap(json);
    expect(parsedJson).not.toBeNull();
    expect(parsedJson!.title).toBe("发布清单");
    expect(parsedJson!.nodeCount).toBe(5);
    expect(parsedJson!.maxDepth).toBe(2);
    expect(parsedJson!.root.children[0]).toMatchObject({
      id: "mm_0_0",
      label: "构建校验",
      note: "typecheck + vitest",
      tone: "done",
    });
    expect(parsedJson!.root.children[1].children[1].id).toBe("mm_0_1_1");

    expect(parseMindMap("   \n%% only comment\n")).toBeNull();
  });
});

describe("parseFlowchart", () => {
  it("parses Mermaid flowcharts with subgraphs, shapes, dashed edges, tones, and chained edges", () => {
    const raw = [
      "%% title: 请求处理链路",
      "flowchart TD",
      "  subgraph 接入层",
      "    A([用户请求]) --> B{鉴权校验 [highlight]}",
      "  end",
      "  B -->|通过| C[业务服务 [done]] --> D[(PostgreSQL)]",
      "  B -.->|拒绝| E((返回 401 [risk]))",
      "  C -. 异步日志 .-> F[审计队列 [warn]]",
    ].join("\n");

    const parsed = parseFlowchart(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("请求处理链路");
    expect(parsed!.direction).toBe("TD");
    expect(parsed!.nodes).toHaveLength(6);

    const byId = new Map(parsed!.nodes.map((n) => [n.id, n]));
    expect(byId.get("A")).toMatchObject({ label: "用户请求", shape: "pill", group: "接入层" });
    expect(byId.get("B")).toMatchObject({
      label: "鉴权校验",
      shape: "diamond",
      tone: "highlight",
      group: "接入层",
    });
    expect(byId.get("C")).toMatchObject({ label: "业务服务", shape: "rect", tone: "done" });
    expect(byId.get("D")).toMatchObject({ label: "PostgreSQL", shape: "db" });
    expect(byId.get("E")).toMatchObject({ label: "返回 401", shape: "round", tone: "risk" });
    expect(byId.get("F")).toMatchObject({ label: "审计队列", shape: "rect", tone: "warn" });

    expect(parsed!.edges).toEqual([
      { id: "e_0", from: "A", to: "B" },
      { id: "e_1", from: "B", to: "C", label: "通过" },
      { id: "e_2", from: "C", to: "D" },
      { id: "e_3", from: "B", to: "E", label: "拒绝", dashed: true },
      { id: "e_4", from: "C", to: "F", label: "异步日志", dashed: true },
    ]);
  });

  it("falls back gracefully on simple natural-language arrow chains", () => {
    const raw = "# 发布流程\n需求评审 [done] -> 方案设计 [wip] -> 灰度上线 -> 全量发布";
    const parsed = parseFlowchart(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("发布流程");
    expect(parsed!.direction).toBe("LR");
    expect(parsed!.nodes.map((n) => n.label)).toEqual([
      "需求评审",
      "方案设计",
      "灰度上线",
      "全量发布",
    ]);
    expect(parsed!.nodes[0].tone).toBe("done");
    expect(parsed!.nodes[1].tone).toBe("wip");
    expect(parsed!.edges).toHaveLength(3);
    expect(parseFlowchart("   ")).toBeNull();
  });
});

describe("parseCompare", () => {
  it("parses Markdown option blocks with badges, metrics, pros/cons, and summaries", () => {
    const raw = [
      "# 缓存架构选型",
      "## 方案 A：Redis 集群 [推荐]",
      "高吞吐分布式缓存",
      "复杂度: 中 | 风险: 低 | 成本: 中",
      "- 优点：支持跨节点共享与丰富数据结构",
      "+ 生态成熟，故障转移完善",
      "- 缺点：需要独立维护 Redis 实例",
      "- 结论：推荐用于多实例生产环境",
      "## 方案 B：进程内 LRU 缓存 [轻量]",
      "- 复杂度：低",
      "- 风险：中",
      "- 优点：零外部依赖，延迟最低",
      "- 缺点：多实例间数据不一致，重启即失",
      "> 仅适合单机或静态配置缓存",
    ].join("\n");

    const parsed = parseCompare(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("缓存架构选型");
    expect(parsed!.options).toHaveLength(2);
    expect(parsed!.options[0]).toMatchObject({
      id: "opt_0",
      title: "方案 A：Redis 集群",
      subtitle: "高吞吐分布式缓存",
      recommended: true,
      badge: "推荐",
      metrics: [
        { label: "复杂度", value: "中" },
        { label: "风险", value: "低" },
        { label: "成本", value: "中" },
      ],
      pros: ["支持跨节点共享与丰富数据结构", "生态成熟，故障转移完善"],
      cons: ["需要独立维护 Redis 实例"],
      summary: "推荐用于多实例生产环境",
    });
    expect(parsed!.options[1]).toMatchObject({
      id: "opt_1",
      title: "方案 B：进程内 LRU 缓存",
      badge: "轻量",
      metrics: [
        { label: "复杂度", value: "低" },
        { label: "风险", value: "中" },
      ],
      pros: ["零外部依赖，延迟最低"],
      cons: ["多实例间数据不一致，重启即失"],
      summary: "仅适合单机或静态配置缓存",
    });
  });

  it("parses JSON compare blocks and enforces >=2 options when closed (>=1 while streaming)", () => {
    const singleOption = "## 方案 A：SQLite [推荐]\n- 优点：零部署\n- 缺点：并发写弱";
    expect(parseCompare(singleOption)).toBeNull();
    expect(parseCompare(singleOption, { streaming: true })?.options).toHaveLength(1);

    const json = JSON.stringify({
      title: "状态管理对比",
      options: [
        {
          title: "Zustand",
          recommended: true,
          metrics: { 体积: "1.2KB", 学习成本: "低" },
          pros: ["轻量无模板代码"],
          cons: ["规范需团队约定"],
        },
        {
          title: "Redux Toolkit",
          metrics: [{ label: "体积", value: "12KB" }],
          pros: ["DevTools 强大"],
          cons: ["样板代码相对多"],
        },
      ],
    });
    const parsed = parseCompare(json);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe("状态管理对比");
    expect(parsed!.options[0].recommended).toBe(true);
    expect(parsed!.options[0].metrics).toEqual([
      { label: "体积", value: "1.2KB" },
      { label: "学习成本", value: "低" },
    ]);
  });
});

describe("extractVisualArtifactsFromMarkdown, turns & shouldAutoPromptVisualHint", () => {
  it("extracts closed and trailing streaming artifacts with deterministic IDs and autoOpen flags", () => {
    const markdown = [
      "下面是完整设计方案：",
      "```mindmap",
      "# 重构路线",
      "## 阶段一",
      "- 数据层解耦",
      "```",
      "",
      "```ts",
      "export const ignored = true;",
      "```",
      "",
      "```flowchart no-auto",
      "flowchart LR",
      "  A[入口] --> B[核心]",
      "```",
      "",
      "```compare",
      "## 方案 A [推荐]",
      "- 优点：稳妥",
    ].join("\n");

    const artifacts = extractVisualArtifactsFromMarkdown(markdown, {
      turnId: "turn_9",
      memberHandle: "Codex/GPT-5",
    });

    expect(artifacts).toHaveLength(3);
    expect(artifacts[0]).toMatchObject({
      id: "turn_9::vis_0",
      kind: "mindmap",
      title: "重构路线",
      closed: true,
      autoOpen: true,
      turnId: "turn_9",
      memberHandle: "Codex/GPT-5",
    });
    expect((artifacts[0].data as MindMapData).nodeCount).toBe(3);

    expect(artifacts[1]).toMatchObject({
      id: "turn_9::vis_1",
      kind: "flowchart",
      closed: true,
      autoOpen: false,
    });
    expect((artifacts[1].data as FlowchartData).edges).toHaveLength(1);

    // Trailing unclosed compare block renders live with 1 option while streaming
    expect(artifacts[2]).toMatchObject({
      id: "turn_9::vis_2",
      kind: "compare",
      closed: false,
      autoOpen: true,
    });
    expect((artifacts[2].data as CompareData).options).toHaveLength(1);

    // Inline meta disables autoOpen directly in parseVisualFenceBlock
    const inlineBlock = parseVisualFenceBlock("mindmap inline", "# A\n- B");
    expect(inlineBlock?.autoOpen).toBe(false);
  });

  it("extracts artifacts only from assistant turns and detects planning/architecture prompts", () => {
    const artifacts = extractVisualArtifactsFromTurns([
      {
        id: "u1",
        role: "user",
        content: "```mindmap\n# 用户示例不应被提取\n- item\n```",
      },
      {
        id: "a1",
        role: "assistant",
        memberHandle: "Claude",
        content: "```mermaid\nflowchart LR\n  Start --> Finish\n```",
      },
    ]);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0].id).toBe("a1::vis_0");
    expect(artifacts[0].memberHandle).toBe("Claude");

    expect(shouldAutoPromptVisualHint("修一个 typo", "plan")).toBe(true);
    expect(shouldAutoPromptVisualHint("请帮我设计权限系统的架构方案")).toBe(true);
    expect(shouldAutoPromptVisualHint("对比一下 Redis 和 Memcached 的选型")).toBe(true);
    expect(shouldAutoPromptVisualHint("Give me a roadmap and trade-offs for migrating")).toBe(true);
    expect(shouldAutoPromptVisualHint("画一个登录流程的思维导图")).toBe(true);
    expect(shouldAutoPromptVisualHint("把第 12 行的变量名改成 count")).toBe(false);
    expect(shouldAutoPromptVisualHint("explain what this planet variable means")).toBe(false);
  });

  it.each([
    "记录最小复现步骤",
    "列出升级和验证步骤",
    "检查页面色彩对比度",
    "用三快照对比法定位内存泄漏",
    "修复设计稿里的颜色",
  ])("skips incidental visual terms in edit mode for %s", (prompt) => {
    expect(shouldAutoPromptVisualHint(prompt, "edit")).toBe(false);
    expect(shouldAutoPromptVisualHint(prompt, "plan")).toBe(true);
  });

  it.each([
    "画一个安装步骤图",
    "把验证步骤画成流程图",
    "对比两个版本的色彩对比度",
    "设计权限系统",
    "解释服务架构",
    "提出迁移方案",
  ])("keeps visual and planning prompts in edit mode for %s", (prompt) => {
    expect(shouldAutoPromptVisualHint(prompt, "edit")).toBe(true);
  });

  it("registers /mindmap, /flow, and /plan-map built-in slash commands", () => {
    const defaults = createDefaultSlashCommands();
    const byId = new Map(defaults.map((c) => [c.id, c]));
    expect(byId.get("cmd_mindmap")).toMatchObject({
      trigger: "mindmap",
      label: "生成交互式思维导图",
      builtin: true,
    });
    expect(byId.get("cmd_flow")).toMatchObject({
      trigger: "flow",
      label: "生成架构 / 流程图",
      builtin: true,
    });
    expect(byId.get("cmd_plan_map")).toMatchObject({
      trigger: "plan-map",
      label: "可视化方案对比与落地导图",
      builtin: true,
    });
  });

  it("enforces size/depth/count limits, strips UTF-8 BOM, and blocks prototype keys in visual block parsers", () => {
    // 1. Oversized raw payloads fail closed
    expect(parseMindMap(`# Root\n${"- item\n".repeat(12_000)}`)).toBeNull();
    expect(parseFlowchart(`flowchart LR\n${"A --> B\n".repeat(12_000)}`)).toBeNull();
    expect(parseCompare(`## A\n- 优点：x\n${"x".repeat(65_000)}`)).toBeNull();

    // 2. Deeply nested JSON mindmap is capped cleanly without stack overflow
    let deepNode: Record<string, unknown> = { label: "Leaf" };
    for (let i = 0; i < 40; i += 1) {
      deepNode = { label: `Level ${i}`, children: [deepNode] };
    }
    const parsedDeep = parseMindMap(JSON.stringify(deepNode));
    expect(parsedDeep).not.toBeNull();
    expect(parsedDeep!.maxDepth).toBeLessThanOrEqual(12);
    expect(parsedDeep!.nodeCount).toBeLessThanOrEqual(250);

    // 3. UTF-8 BOM JSON mindmap & compare parse cleanly, prototype keys are filtered, and options are capped
    const bomMindMap = parseMindMap(`\uFEFF${JSON.stringify({ title: "BOM 导图", children: ["节点 A"] })}`);
    expect(bomMindMap?.title).toBe("BOM 导图");

    const bomCompareRaw =
      '\uFEFF{"title":"BOM 对比","options":[' +
      '{"title":"方案 1","metrics":{"__proto__":"bad","constructor":"bad","延迟":"10ms"},"pros":["快"]},' +
      '{"title":"方案 2","pros":["稳"]}' +
      "]}";
    const parsedCompare = parseCompare(bomCompareRaw);
    expect(parsedCompare?.title).toBe("BOM 对比");
    expect(parsedCompare?.options[0]?.metrics).toEqual([{ label: "延迟", value: "10ms" }]);

    const manyOptions = Array.from({ length: 20 }, (_, idx) => `## 方案 ${idx + 1}\n- 优点：ok`).join("\n");
    expect(parseCompare(manyOptions)?.options).toHaveLength(12);
  });
});
