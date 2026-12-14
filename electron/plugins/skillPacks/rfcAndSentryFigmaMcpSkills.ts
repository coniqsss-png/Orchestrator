import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const RFC_AND_SENTRY_FIGMA_MCP_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "tech-spec-rfc-facilitator",
      name: "技术方案 RFC 引导与跨团队共识教练",
      version: "1.0.0",
      description:
        "端到端推进高质量技术方案 RFC：先用 ask-user 锁定业务约束与非目标，再用 compare 矩阵量化备选方案，补齐风险、回滚签收与 ADR 决策归档。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["rfc", "tech-spec", "adr", "ask-user", "compare", "alignment"],
      settingsSchema: [
        {
          key: "CLARIFY_CONSTRAINTS_WITH_ASK_USER",
          label: "起草前先用 ask-user 对齐边界与非目标",
          type: "boolean",
          description: "当问题规模、SLO、截止时间或明确不做的范围模糊时，先发极简提问卡定界",
          defaultValue: true,
        },
        {
          key: "REQUIRE_COMPARE_OPTIONS_MATRIX",
          label: "强制使用 compare 卡片对比至少 2 套备选方案",
          type: "boolean",
          description: "杜绝“只有唯一预设答案的伪评审”，要求量化对比推荐方案与替代方案的取舍",
          defaultValue: true,
        },
        {
          key: "RFC_DEPTH_LEVEL",
          label: "默认技术文档深度",
          type: "select",
          description: "控制输出 RFC 的篇幅与评审严格度",
          defaultValue: "standard-rfc",
          options: [
            { value: "one-pager", label: "轻量 1-Pager（小中型变更快速对齐）" },
            { value: "standard-rfc", label: "标准跨团队 RFC（含灰度、安全与回滚签收）" },
            { value: "high-risk-adr", label: "高风险架构 RFC（附压测、迁移与多方会签清单）" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "rfc-draft",
            label: "引导起草高信噪比技术方案 RFC",
            description: "ask-user 收口约束与 Non-Goals -> compare 备选方案 -> 输出完整可评审 RFC",
            template:
              "请帮我起草一份经得起跨团队挑刺的**技术方案 RFC**（若当前背景缺少核心指标目标、时间约束或明确的非目标范围，请先发 1 张 2–4 题的 `ask-user` 卡片快速对齐，再产出全文）：\n1. **问题定义、成功指标与显式非目标（Non-Goals）**\n2. **备选方案对比**：用 `compare` 块客观对比至少 2–3 套方案（含「保持现状/最小改动」基线）\n3. **详细设计、安全/迁移风险、灰度验证与可逆回滚签收标准**\n需求背景与初步想法：\n",
          },
          {
            trigger: "stakeholder-align",
            label: "跨团队评审异议梳理与会前共识加速",
            description: "识别各方隐含诉求与未决分歧，产出结构化权衡说明与会签待拍板清单",
            template:
              "请协助我推进这份技术方案的**跨团队对齐与评审收口**：\n1. **识别核心干系人关切**（产品交付节奏、运维稳定性、安全合规、前端/移动端适配成本）\n2. **分歧收敛**：把模糊争论拆解为具体的决策选项与可验证数据前提（必要时用 `compare` 直观呈现取舍，并用 `ask-user` 收集关键拍板）\n3. **会签待确认清单（Open Questions）**：每项绑定明确决策人、默认备选方案与截止日期，防止无限期扯皮\n当前方案与争议点：\n",
          },
          {
            trigger: "decision-log",
            label: "沉淀不可篡改的架构决策记录（ADR）",
            description: "将拍板结果提炼为简洁可检索的 ADR，写清上下文、放弃的方案与复议触发条件",
            template:
              "请将以下技术讨论与最终拍板沉淀为标准 **ADR（Architecture Decision Record）**：\n1. **背景与硬约束**：当时面对的真实限制（工期、团队栈、吞吐量、合规）\n2. **最终决策与放弃的备选**：简洁说明选型理由，并诚实写明放弃方案的原因与代价\n3. **已知后果与复议触发条件（Revisit Triggers）**：明确未来哪项指标/条件变化时需要重新评估该决策\n讨论结论与背景：\n",
          },
        ],
        skills: [
          {
            id: "tech-spec-rfc-facilitator-rules",
            name: "技术方案 RFC 引导、方案权衡与 ADR 沉淀准则",
            description: "ask-user 约束与非目标定界、compare 备选方案量化矩阵、回滚签收与 ADR 复议触发条件",
            file: "rules/tech-spec-rfc-facilitator.md",
            activation: "on-demand",
            keywords: [
              "rfc draft",
              "tech spec",
              "design doc",
              "stakeholder alignment",
              "non-goals",
              "decision log",
              "技术方案评审",
              "评审对齐",
              "方案对比",
              "决策归档",
            ],
            slashTriggers: ["rfc-draft", "stakeholder-align", "decision-log"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/tech-spec-rfc-facilitator.md",
        content: [
          "# 技术方案 RFC 引导、方案权衡与 ADR 沉淀准则",
          "",
          "## 1. 先对齐边界与 Non-Goals，再写一万字方案",
          "- 开启「起草前先用 ask-user 对齐边界与非目标」时，如果用户给出的需求缺少**量化成功指标、吞吐/延迟边界、时间窗口或明确不做的范围（Non-Goals）**，先发 1 张 2–4 题的 Orchestrator 原生 `ask-user` 卡片快速定界，绝不在模糊前提下硬凑细节。",
          "- **显式写出 Non-Goals 是高水平 RFC 的分水岭**：明确声明本次故意不解决的问题与延期原因，可提前消除评审会上 70% 的范围蔓延争论。",
          "",
          "## 2. 拒绝“伪评审”：强制量化备选对比",
          "- 开启「强制使用 compare 卡片对比至少 2 套备选方案」时，必须用 Orchestrator 原生 `compare` 块客观比较至少 2–3 条可行路径（包含「不重构/最小改动」对照基线），从**交付周期、长期维护、运维风险、可扩展性与可逆性**五个维度诚实写出推荐方案的短板与代价。",
          "- 所有待决事项（Open Questions）必须拆成可执行条目：**问题描述 + 默认推进方案 + 决策拍板人 + 截止时间**，避免会议结束无人认领。",
          "",
          "## 3. 可观测、可回滚与 ADR 长期资产",
          "- 任何进入开发阶段的技术方案都必须补齐**发布灰度策略、关键监控告警指标、权限/安全边界与一键回滚方案**；无法轻松回滚的变更必须标为高危并提前安排数据备份与演练。",
          "- 拍板完成后用 ADR 锁定“当时为何如此权衡”以及**复议触发条件（Revisit Triggers）**，让半年后的新成员看懂历史决策背景而非盲目推倒重来。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "sentry-figma-mcp-starter",
      name: "Sentry & Figma 排障与设计交付 MCP 套件",
      version: "1.0.0",
      description:
        "声明式接入 Sentry 与 Figma MCP 服务（严格仅通过 envKeys 绑定本地 0600 密钥，零硬编码凭据），融合线上崩溃分诊溯源与设计稿高保真代码交付规范。",
      author: "Orchestrator Built-in",
      category: "mcp",
      tags: ["mcp", "sentry", "figma", "crash-triage", "design-handoff", "tokens"],
      settingsSchema: [
        {
          key: "SENTRY_AUTH_TOKEN",
          label: "Sentry Auth Token",
          type: "secret",
          description:
            "用于 Sentry MCP 只读拉取 Issue、堆栈与 Release 上下文（仅保存于本地 0600 文件，永不注入 Prompt）",
          required: true,
          placeholder: "sntrys_...",
        },
        {
          key: "FIGMA_ACCESS_TOKEN",
          label: "Figma Personal Access Token",
          type: "secret",
          description:
            "可选：用于 Figma MCP 读取节点层级、样式 Token 与组件规格（仅本地 0600 保存，永不入 Prompt）",
          required: false,
          placeholder: "figd_...",
        },
        {
          key: "SENTRY_ORG",
          label: "默认 Sentry 组织标识（Org Slug）",
          type: "string",
          description: "可选：查询 Sentry Issue 时默认使用的组织 slug（非敏感配置）",
          required: false,
          placeholder: "my-org",
        },
        {
          key: "TRIAGE_SEVERITY_FOCUS",
          label: "线上异常分诊默认优先级口径",
          type: "select",
          description: "排序 Sentry Issue 与崩溃修复任务时的首要权衡维度",
          defaultValue: "user-impact",
          options: [
            { value: "user-impact", label: "受影响用户数与核心路径阻断优先（推荐）" },
            { value: "new-regression", label: "最新 Release 新引入回归优先" },
          ],
        },
        {
          key: "STRIP_PII_FROM_ERROR_REPORTS",
          label: "分析堆栈与回帖前强制剥离用户敏感 PII",
          type: "boolean",
          description: "严禁在代码注释、PR 描述或讨论结论中复制 Sentry 事件里的邮箱、Token 或 Cookie",
          defaultValue: true,
        },
      ],
      contributes: {
        mcpServers: [
          {
            id: "sentry-mcp",
            name: "Sentry MCP Server",
            description: "通过 stdio 声明式连接 Sentry MCP 查询线上异常堆栈、Release 与影响面（凭据仅走 envKeys）",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@sentry/mcp-server"],
            envKeys: ["SENTRY_AUTH_TOKEN", "SENTRY_ORG"],
          },
          {
            id: "figma-mcp",
            name: "Figma MCP Server",
            description: "通过 stdio 声明式连接 Figma MCP 读取设计稿布局、组件变量与交付规格（凭据仅走 envKeys）",
            transport: "stdio",
            command: "npx",
            args: ["-y", "figma-developer-mcp", "--stdio"],
            envKeys: ["FIGMA_ACCESS_TOKEN"],
          },
        ],
        slashCommands: [
          {
            trigger: "sentry-triage",
            label: "Sentry 线上崩溃分诊、回归定位与最小修复计划",
            description: "核对堆栈与 Release 回归、脱敏 PII、先补最小复现测试再落地根因修复",
            template:
              "请按高信噪比线上排障标准对以下 Sentry Issue / 堆栈进行分诊与根因定位（严禁在输出中泄露用户 PII、Cookie 或任何 Token）：\n1. **影响面与回归判断**：受影响用户/事件趋势、是否绑定特定 Release/浏览器/OS 或 Source Map 映射缺失\n2. **真实根因假设排序**：区分偶发网络噪声与真实代码缺陷，定位到具体源码文件与状态边界\n3. **最小复现与修复计划**：先写出可稳定复现该异常的单测用例，再给出最小侵入修复与防御性观测埋点\nIssue 信息或堆栈：\n",
          },
          {
            trigger: "figma-handoff",
            label: "Figma 设计稿到生产级组件代码的精准交付审查",
            description: "映射语义设计 Token、补齐缺失交互/异常态、校验响应式断点与可访问性对比度",
            template:
              "请将以下 Figma 设计稿规格转化为高还原、可维护的生产级前端实现计划（若设计稿缺失加载态、空状态、报错态或移动端折行规范，先用简明 `ask-user` 卡片确认）：\n1. **设计 Token 与现有组件复用**：优先映射项目现有语义色彩/间距/字号 Token 与基础组件，避免硬编码魔法像素与重复造轮子\n2. **状态完整性清单**：逐一核对 Default / Hover / Focus-Visible / Disabled / Loading / Empty / Error 与超长文本截断策略\n3. **响应式与可访问性**：检查键盘导航、ARIA 语义、深浅色对比度与图像资源格式优化\nFigma 节点规格或链接上下文：\n",
          },
        ],
        skills: [
          {
            id: "sentry-figma-mcp-starter-rules",
            name: "Sentry 崩溃分诊与 Figma 设计交付安全准则",
            description: "零凭据硬编码与 PII 脱敏、Release 回归与复现测试先行、语义 Token 映射与完整 UI 状态核对",
            file: "rules/sentry-figma-mcp-starter.md",
            activation: "on-demand",
            keywords: [
              "sentry",
              "figma",
              "crash triage",
              "sentry stacktrace",
              "source map",
              "design handoff",
              "崩溃排查",
              "线上报错",
              "设计稿还原",
              "设计交付",
            ],
            slashTriggers: ["sentry-triage", "figma-handoff"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/sentry-figma-mcp-starter.md",
        content: [
          "# Sentry 崩溃分诊与 Figma 设计交付安全准则",
          "",
          "## 1. 凭据零泄漏与堆栈 PII 脱敏底线",
          "- **零硬编码、零回显**：`SENTRY_AUTH_TOKEN` 与 `FIGMA_ACCESS_TOKEN` 仅通过本地 `0600` 插件设置与 MCP `envKeys` 注入，绝不写入仓库、配置模板、日志或对话回复。",
          "- 开启「分析堆栈与回帖前强制剥离用户敏感 PII」时，引用 Sentry 报错上下文前必须清洗用户邮箱、手机号、Session Cookie、Authorization 头与私有请求体。",
          "",
          "## 2. Sentry 线上崩溃分诊铁律",
          "- **先看影响面与 Release 回归，再修代码**：核查异常是否在某个 Release 后陡增、Source Map 是否正确上传、以及是真实逻辑 Bug 还是第三方脚本/断网噪声；避免在错误层面加空 `try/catch` 吞掉真正故障。",
          "- **复现单测先行**：任何确认为代码缺陷的线上崩溃，先在本地补齐可稳定触发同款异常的回归测试，验证失败后再实施最小根因修复，避免“盲修上线反复复发”。",
          "",
          "## 3. Figma 设计稿高保真工程交付",
          "- **语义 Token 优先于硬编码像素**：将 Figma 里的颜色、字号、圆角与间距映射到仓库既有 Design Tokens 与复用组件，不把绝对定位坐标直接抄进响应式布局。",
          "- **补齐静态稿常漏的动态状态**：落地前主动核对加载态、空状态、错误态、超长中英文混排折行、键盘 `focus-visible` 与无障碍对比度；关键交互未定义时用 `ask-user` 卡片一次对齐，避免返工。",
        ].join("\n"),
      },
    ],
  },
];
