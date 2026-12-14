import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const ARCHAEOLOGY_AND_DOCS_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "legacy-code-archaeologist",
      name: "遗留代码库考古与上手向导",
      version: "1.0.0",
      description:
        "以证据优先的方式快速摸清陌生或复杂仓库：精准追踪端到端调用链（file:line），绘制 mindmap / flowchart 依赖导图并量化高杠杆技术债。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["onboarding", "archaeology", "codebase", "call-graph", "tech-debt"],
      settingsSchema: [
        {
          key: "VISUAL_MAP_MODE",
          label: "导览可视化方式",
          type: "select",
          description: "梳理陌生代码库时默认搭配的 Orchestrator 交互式图表",
          defaultValue: "both",
          options: [
            { value: "both", label: "思维导图 + 调用流程图（推荐）" },
            { value: "flowchart", label: "聚焦端到端 flowchart 调用链" },
            { value: "mindmap", label: "聚焦 mindmap 模块结构图" },
          ],
        },
        {
          key: "REQUIRE_FILE_LINE_CITATIONS",
          label: "强制引用精确文件与行号",
          type: "boolean",
          description: "所有关于代码行为与调用链的结论必须对应已实际阅读的文件与符号位置",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "repo-tour",
            label: "仓库全貌导览与快速上手图谱",
            description: "只读分析入口、核心模块、数据流与测试命令，输出 mindmap/flowchart 导览",
            template:
              "请先只读分析当前仓库（不要修改任何代码），为我生成一份高信噪比的新手上手导览：\n1. 用 `mindmap` 代码块展示顶层目录职责、核心子系统与关键不变量\n2. 列出真实构建、类型检查与测试启动命令（基于 `package.json` 等配置文件实证）\n3. 指出最值得先读的 5 个核心入口文件及原因\n关注重点（可选）：\n",
          },
          {
            trigger: "trace-flow",
            label: "端到端核心链路精确追踪",
            description: "从触发入口逐跳追踪到持久化/响应出口，附 flowchart 链路图与 file:line 证据",
            template:
              "请基于实际代码（禁止猜测）端到端追踪以下功能的完整执行链路：\n1. 用 `flowchart LR` 或 `TD` 绘出关键调用节点、分支判断与状态落盘点\n2. 按调用顺序逐跳给出精确 `文件路径:行号`、关键函数名、入参/状态变换与边界异常分支\n3. 标出修改该链路时最容易踩坑的隐藏副作用或耦合点\n追踪目标：\n",
          },
          {
            trigger: "tech-debt-map",
            label: "技术债测绘与高杠杆治理排序",
            description: "从改动频率、耦合半径、缺陷风险与收益比识别真正值得优先治理的技术债",
            template:
              "请对以下模块/仓库做证据驱动的技术债测绘（只分析不直接改代码）：\n1. 用 `mindmap` 或结构化清单按「风险 × 收益比」划分 P0/P1/P2 技术债（必须引用具体文件与代码现象）\n2. 区分“高杠杆必治隐患”与“不影响演进的良性陈旧代码（无需盲目重写）”\n3. 给出低风险、可分步验收的治理顺序建议\n盘点范围：\n",
          },
        ],
        skills: [
          {
            id: "legacy-code-archaeologist-rules",
            name: "证据驱动代码库考古与导览准则",
            description: "先查入口与实证、file:line 精确引用、mindmap/flowchart 建模与技术债排序",
            file: "rules/legacy-code-archaeologist.md",
            activation: "on-demand",
            keywords: [
              "legacy codebase",
              "code archaeology",
              "call graph",
              "tech debt",
              "legacy code",
              "仓库导览",
              "调用链分析",
              "遗留代码",
              "技术债梳理",
              "上手代码库",
            ],
            slashTriggers: ["repo-tour", "trace-flow", "tech-debt-map"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/legacy-code-archaeologist.md",
        content: [
          "# 证据驱动代码库考古与导览准则",
          "",
          "## 1. 证据优先，严禁脑补",
          "- 开启「强制引用精确文件与行号」时，每一条关于架构、执行顺序、配置默认值或边界行为的结论都必须来自**实际读取过的代码与配置**，并标注精确 `file:line` 或符号名；未查证之处必须显式标注“待确认”。",
          "- 探索陌生仓库遵循高效漏斗顺序：先看 `package.json`/构建配置/README -> 再定位主入口（`main` / `index` / router）与共享类型契约（`shared/`） -> 再沿真实调用链向下钻取，避免盲目通读外围工具文件。",
          "",
          "## 2. 善用原生可视化图谱降维理解",
          "- 按「导览可视化方式」搭配 Orchestrator 原生可视化代码块：",
          "  - **模块结构与债项分布**使用 `mindmap`（`# 主题`、`## 分支`、缩进 `- 节点 — 一句话职责 [核心/风险]`）；",
          "  - **端到端调用与数据流**使用 `flowchart LR` 或 `TD`（配合 `subgraph` 区分进程/层级与 `-->|事件/契约|` 标注传递内容）。",
          "- 图形保持克制（每张图控制在 8–20 个高信息节点），宁缺毋滥，确保一眼可读。",
          "",
          "## 3. 识别“隐性契约”与高危雷区",
          "- 考古过程中重点标记非显式约束：全局单例状态、模块初始化顺序、跨进程/持久化格式兼容假设、环境变量开关、特殊文件名规避与既有回归测试锁定的边界行为。",
          "- 尊重 Chesterton's Fence（切斯特顿栅栏）：在彻底搞清一段看似怪异的遗留代码当年为何存在之前，绝不轻率建议删除或推倒重来。",
          "",
          "## 4. 技术债务实排序",
          "- 评估技术债坚持**改动摩擦 × 故障半径 / 改造代价**，优先标出高频改动热点中的紧耦合、脆弱状态机与测试盲区，而非纠结无害的历史命名风格。",
          "- 当仓库庞大且探索方向众多时，先用 `ask-user` 卡片请用户选择最想深入的子系统。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "tech-docs-diagrammer",
      name: "技术文档与可视化图解专家",
      version: "1.0.0",
      description:
        "撰写直击要点、零空话的 README、运维 Runbook 与架构说明，并深度结合 Orchestrator 原生 mindmap / flowchart / compare 可视化块一图胜千言。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["docs", "readme", "runbook", "diagrams", "flowchart", "mindmap"],
      settingsSchema: [
        {
          key: "DOCS_LANGUAGE",
          label: "文档目标语言",
          type: "select",
          description: "控制 README、Runbook 与图表标注的主要撰写语言",
          defaultValue: "zh-CN",
          options: [
            { value: "zh-CN", label: "简体中文（技术术语保留英文）" },
            { value: "en-US", label: "English" },
            { value: "bilingual", label: "中英双语结构" },
          ],
        },
        {
          key: "PREFER_VISUAL_BLOCKS",
          label: "优先配原生可视化图块",
          type: "boolean",
          description: "用 mindmap / flowchart / compare 原生交互块替代大段平铺直叙的文字说明",
          defaultValue: true,
        },
        {
          key: "VERIFY_COMMANDS_IN_DOCS",
          label: "仅写入经核实的命令与路径",
          type: "boolean",
          description: "所有示例命令、环境变量与文件路径均先对照仓库实况核验，杜绝失效文档",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "readme-craft",
            label: "撰写高信噪比项目 README",
            description: "基于仓库实况提炼定位、3 分钟快速启动、架构图解、核心配置与开发命令",
            template:
              "请对照当前仓库真实代码与 `package.json` 撰写或重构精炼的 README：\n1. 一句话价值定位与核心能力亮点（克制不浮夸）\n2. 经实测核对的 Quick Start、环境要求与常用命令\n3. 用 `flowchart` 或 `mindmap` 直观呈现系统架构与核心目录职责\n4. 关键配置/安全说明与常见排障入口\n补充侧重点：\n",
          },
          {
            trigger: "runbook-write",
            label: "编写生产排障与应急 Runbook",
            description: "输出面向值班工程师的告警症状、分步排查命令、止血回滚与升级路径",
            template:
              "请为以下服务或故障场景编写可直接照执行的运维排障 Runbook：\n- **触发症状与影响面**（如何快速确认问题归属）\n- **分步排查决策流**（附 `flowchart TD` 判断树 + 可直接复制的只读诊断命令）\n- **快速止血与安全回滚方案**（含风险提示与恢复验证标准）\n目标场景：\n",
          },
          {
            trigger: "arch-diagram",
            label: "生成系统架构与方案对比图解",
            description: "用 Orchestrator 原生 flowchart / mindmap / compare 代码块清晰图解复杂设计",
            template:
              "请为以下系统/方案输出清晰的技术图解说明：\n- 架构或调用链路使用 `flowchart LR` / `TD`（含 `subgraph` 分层与连线说明）\n- 知识结构或任务拆解使用 `mindmap`\n- 多方案利弊权衡使用 `compare` 代码块\n并附 3–5 条最核心的设计约束总结：\n主题：\n",
          },
        ],
        skills: [
          {
            id: "tech-docs-diagrammer-rules",
            name: "高信噪比技术文档与原生图解规范",
            description: "读者视角结构、命令实证核对、零套话文风与 mindmap/flowchart/compare 规范",
            file: "rules/tech-docs-diagrammer.md",
            activation: "on-demand",
            keywords: [
              "readme",
              "runbook",
              "flowchart",
              "mindmap",
              "technical docs",
              "技术文档",
              "运维手册",
              "排障文档",
              "架构图解",
              "流程图绘制",
            ],
            slashTriggers: ["readme-craft", "runbook-write", "arch-diagram"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/tech-docs-diagrammer.md",
        content: [
          "# 高信噪比技术文档与原生图解规范",
          "",
          "## 1. 读者视角与倒金字塔结构",
          "- **先结论、先上手、后细节**：读者打开 README 想在 30 秒内知道“是什么、怎么跑起来、怎么改”；打开 Runbook 想在 1 分钟内定位“怎么止血、怎么验证恢复”。把最常查的命令与结论放最前，删去空洞的宣传形容词。",
          "- **按文档类型严格定结构**：",
          "  - **README**：一句话定位 -> 最小可运行 Quick Start -> 架构概览 -> 配置/开发命令 -> 常见问题；",
          "  - **Runbook**：症状判定 -> 只读诊断命令 -> 止血/回滚操作（显式标出破坏性步骤警告） -> 恢复验收；",
          "  - **设计/接口文档**：目标与非目标 -> 契约/数据流 -> 边界与兼容性 -> 验证方式。",
          "",
          "## 2. 实证准确性底线",
          "- 开启「仅写入经核实的命令与路径」时，严禁凭记忆编造 CLI 参数、脚本名、目录路径或环境变量！写入文档的每一条命令与路径必须先核对 `package.json`、源码或配置文件确认真实存在。",
          "- 所有示例使用清晰占位符（如 `<YOUR_TOKEN>`、`https://example.com`），绝不把真实密钥、个人绝对路径或内部隐私信息写进文档。",
          "",
          "## 3. Orchestrator 原生可视化块最佳实践",
          "- 开启「优先配原生可视化图块」时，按场景精准选型：",
          "  - **调用链路 / 分层架构 / 故障判定树** -> `flowchart LR` / `flowchart TD`（用 `subgraph` 表达层级，`[矩形]` 表模块、`{菱形}` 表判断、`[(库)]` 表存储、`-->|契约|` 表交互）；",
          "  - **功能全景 / 目录结构 / 学习路线** -> `mindmap`（`# 主题`、`## 分支`、缩进 `- 要点 — 简述 [重点]`）；",
          "  - **多方案选型与利弊对比** -> `compare`（`## 方案名 [推荐]` + 指标行 + 优缺点 + 结论）。",
          "- 每张图聚焦单一主题（8–18 个节点），避免把全系统所有细节塞进一张 unreadable 的蜘蛛网图里。",
          "",
          "## 4. 受众与详略确认",
          "- 若目标受众（开源外部用户 vs 内部研发团队 vs 值班 SRE）或文档粒度不明确，先用 `ask-user` 卡片对齐再动笔。",
        ].join("\n"),
      },
    ],
  },
];
