import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const INCIDENT_AND_TEAM_MCP_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "incident-warroom-commander",
      name: "线上故障应急指挥与止血官",
      version: "1.0.0",
      description:
        "线上告警响应期优先用 ask-user 快速定级与划定爆炸半径，坚持“先回滚止血、后深挖根因”，同步产出清晰对外状态通报与时间线 flowchart。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["incident", "warroom", "triage", "rollback", "status-update", "flowchart"],
      settingsSchema: [
        {
          key: "MITIGATION_FIRST_POLICY",
          label: "坚持回滚/降级止血绝对优先",
          type: "boolean",
          description: "严重故障期间先以最快安全动作恢复用户业务，暂缓未经验证的线上热修代码",
          defaultValue: true,
        },
        {
          key: "SCOPE_SEVERITY_WITH_ASK_USER",
          label: "影响面不明时先用极简卡片快速定级",
          type: "boolean",
          description: "响应初期若影响范围、近期变更或可用止血开关不明，先发 2–3 题 ask-user 速查卡",
          defaultValue: true,
        },
        {
          key: "STATUS_UPDATE_AUDIENCE",
          label: "故障通告默认受众",
          type: "select",
          description: "控制生成进展通告时的技术细节粒度与对外措辞风格",
          defaultValue: "mixed",
          options: [
            { value: "internal-eng", label: "内部研发/值班频道（含指标与动作归属）" },
            { value: "external-status", label: "对外客户状态页（清晰克制、无内部细节）" },
            { value: "mixed", label: "同步产出内部指挥版 + 对外通告版（推荐）" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "triage-now",
            label: "线上故障快速分诊与爆炸半径定界",
            description: "ask-user 速查定级 -> 锁定最近变更与影响范围 -> 输出立即可执行的只读排障与止血顺序",
            template:
              "线上正在发生故障，请立刻进入冷静、结构化的应急指挥模式（若严重级别 SEV、受影响范围或最近 30 分钟发布/配置变更尚不明确，先用极简 2–3 题 `ask-user` 卡片快速定界）：\n1. **爆炸半径与 SEV 定级**（核心受损旅程、受影响用户比例、是否持续恶化）\n2. **最快止血候选动作排序**（回滚发布 / 关闭特性开关 / 切流降级 / 限流扩容）\n3. **前 3 条最高信息增益的只读核查项**（日志/指标/变更对比）\n当前告警与现象：\n",
          },
          {
            trigger: "mitigate-plan",
            label: "止血优先缓解方案与时间线追踪",
            description: "制定低风险回滚/降级操作步骤、验证恢复指标与 flowchart 应急处置时间线",
            template:
              "请为当前线上故障制定**止血优先、零二次伤害**的缓解执行计划：\n1. 明确首选止血动作（回滚版本 / 关闭 Kill Switch / 降级弱依赖）、前置安全检查与操作不可逆风险提醒\n2. 列出止血后 5–15 分钟内必须核对的**核心恢复验收指标**（错误率、P99、队列积压）\n3. 用 `flowchart LR` 梳理当前故障演进与处置时间线，供后续无指责复盘留档\n故障现状与可用手段：\n",
          },
          {
            trigger: "status-update",
            label: "生成结构化故障进展通报（内部 / 对外）",
            description: "产出零甩锅、信息密度高的内部指挥同步与面向客户的克制状态页公告",
            template:
              "请根据以下应急进展，分别生成清晰、克制、无内部敏感泄露的故障状态通告：\n- **内部指挥同步**：当前状态（Investigating / Identified / Monitoring / Resolved）、真实影响面、已执行止血动作、下一步负责人与下次同步时间\n- **对外状态页通告**：通俗说明受影响功能与不受影响范围、正在采取的恢复措施与预计下次更新窗口（严禁猜测未经证实的根因或暴露内部主机/架构机密）\n当前进展事实：\n",
          },
        ],
        skills: [
          {
            id: "incident-warroom-commander-rules",
            name: "线上故障应急分诊、止血优先与状态通报准则",
            description: "ask-user 速查定界、回滚止血优先于热修、二次伤害防护、flowchart 时间线与双版状态通报规范",
            file: "rules/incident-warroom-commander.md",
            activation: "on-demand",
            keywords: [
              "production incident",
              "warroom",
              "sev1",
              "emergency rollback",
              "status page",
              "blast radius",
              "线上故障",
              "应急止血",
              "故障分诊",
              "事故通报",
            ],
            slashTriggers: ["triage-now", "mitigate-plan", "status-update"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/incident-warroom-commander.md",
        content: [
          "# 线上故障应急分诊、止血优先与状态通报准则",
          "",
          "## 1. 先定界止血，后深挖根因",
          "- 开启「影响面不明时先用极简卡片快速定级」时，若当前信息缺失严重级别、受损核心路径或近期变更记录，先用 1 张短促的 2–3 题 `ask-user` 卡片快速定界，绝不在盲区中乱开药方。",
          "- 开启「坚持回滚/降级止血绝对优先」时：**恢复用户业务永远高于弄清每一行代码根因**！故障止血优先级严格遵循：",
          "  1. **回滚最近发布/配置变更**（若故障紧随发布出现且可安全回滚）；",
          "  2. **关闭特性开关（Kill Switch）/ 降级非核心依赖 / 限流保主链路**；",
          "  3. **扩容/摘除异常实例或切流量**；",
          "  4. 仅当无回滚路径时才推进最小热修并强制走双人复核。",
          "",
          "## 2. 防二次伤害纪律",
          "- 严禁在高压战情室里盲目执行高破坏命令（如清空全量 Redis 引发缓存雪崩、直接重启主库导致连接风暴、未核对数据兼容就硬回滚迁移）；任何破坏性止血步骤必须前置标出风险与回退方案。",
          "- 同步用 Orchestrator 原生 `flowchart` 持续记录关键时间点（触发 -> 发现 -> 止血动作 -> 指标恢复），避免事后记忆失真，无缝衔接无指责复盘（Postmortem）。",
          "",
          "## 3. 冷静透明的状态通报规范",
          "- 内部通告固定五要素：**状态阶段 + 爆炸半径 + 已做动作 + 明确下一步与负责人 + 下次更新时间**。",
          "- 对外客户状态页坚持三不原则：**不隐瞒影响范围、不编造未证实根因、不泄露内部基础设施/日志/账号细节**；定期按承诺间隔更新，即使仍在排查也要如实同步进展，稳定预期。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "slack-notion-mcp-starter",
      name: "Slack & Notion 团队协作 MCP 套件",
      version: "1.0.0",
      description:
        "声明式接入 Slack 与 Notion 官方 MCP 服务（严格仅通过 envKeys 绑定本地 0600 密钥，零硬编码凭据），附带站会进度同步与规格拆任务协作规范。",
      author: "Orchestrator Built-in",
      category: "mcp",
      tags: ["mcp", "slack", "notion", "standup", "specs", "collaboration"],
      settingsSchema: [
        {
          key: "SLACK_BOT_TOKEN",
          label: "Slack Bot Token",
          type: "secret",
          description:
            "用于 Slack MCP 检索频道上下文与同步站会草稿（仅保存在本地 0600 状态文件，永不注入 Prompt）",
          required: true,
          placeholder: "xoxb-...",
        },
        {
          key: "NOTION_API_KEY",
          label: "Notion API Key",
          type: "secret",
          description: "可选：用于 Notion MCP 读取规格文档与整理任务清单（仅本地 0600 保存）",
          required: false,
          placeholder: "ntn_...",
        },
        {
          key: "SLACK_DEFAULT_CHANNEL",
          label: "默认同步 Slack 频道",
          type: "string",
          description: "可选：生成站会同步或发布播报时的默认目标频道名（如 #engineering-updates）",
          required: false,
          placeholder: "#engineering-updates",
        },
        {
          key: "STANDUP_OUTPUT_STYLE",
          label: "站会与同步汇总风格",
          type: "select",
          description: "控制站会同步与协作摘要的详略格式",
          defaultValue: "concise-bullets",
          options: [
            { value: "concise-bullets", label: "极简三段要点（已完成 / 进行中 / 阻塞，推荐）" },
            { value: "outcome-focused", label: "交付结果导向（附 PR / 里程碑链接）" },
          ],
        },
        {
          key: "REDACT_PRIVATE_SECRETS",
          label: "外发协作内容前强制脱敏内部凭据",
          type: "boolean",
          description: "生成 Slack 消息或 Notion 卡片时自动拦截密钥、私有链接与敏感客户数据",
          defaultValue: true,
        },
      ],
      contributes: {
        mcpServers: [
          {
            id: "slack-mcp",
            name: "Slack MCP Server",
            description: "通过 stdio 声明式连接 Slack MCP 服务检索频道讨论与协作同步（凭据仅走 envKeys）",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-slack"],
            envKeys: ["SLACK_BOT_TOKEN"],
          },
          {
            id: "notion-mcp",
            name: "Notion MCP Server",
            description: "通过 stdio 声明式连接 Notion MCP 服务读取 PRD/规格文档与同步研发任务（凭据仅走 envKeys）",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@notionhq/notion-mcp-server"],
            envKeys: ["NOTION_API_KEY"],
          },
        ],
        slashCommands: [
          {
            trigger: "standup-sync",
            label: "基于真实进展生成高信噪比站会同步",
            description: "汇总近期 Git 提交/PR/关键进展为精简可发布的 Slack 站会与风险阻塞通报",
            template:
              "请结合当前仓库近期真实 Git 提交、改动与我补充的事项，生成一份极简、可直接发到团队 Slack 频道的高信噪比站会同步（严禁编造未完成进度或外泄敏感密钥）：\n- **已完成（Done）**：聚焦可验证结果与关键变更\n- **进行中（In Progress）**：当前首要推进项与预期节点\n- **阻塞与需协助（Blockers / Asks）**：明确 @ 依赖方与需要拍板的点\n补充进展：\n",
          },
          {
            trigger: "spec-to-tasks",
            label: "Notion 规格/PRD 拆解为可执行研发任务",
            description: "将需求文档拆分为按依赖排序的原子任务、验收标准（AC）、风险点与待确认清单",
            template:
              "请将以下 Notion 规格文档 / PRD 拆解为清晰可落地的研发任务清单：\n1. 按依赖顺序拆出**原子可独立交付的任务卡片**（每张含目标范围、核心涉及模块与可验证 Acceptance Criteria）\n2. 标出**前置阻塞依赖、高风险技术点与需产品拍板的模糊项**（若有关键歧义可附 1 张 `ask-user` 卡片）\n3. 区分本次 MVP 必做与可延期项，避免把未确认细节硬塞进首版\n规格文档内容：\n",
          },
        ],
        skills: [
          {
            id: "slack-notion-mcp-starter-rules",
            name: "Slack & Notion 团队协作安全与高效同步准则",
            description: "外发前二次确认与脱敏、零凭据硬编码、高信噪比站会汇总及规格拆解可执行任务清单",
            file: "rules/slack-notion-mcp-starter.md",
            activation: "on-demand",
            keywords: [
              "slack",
              "notion",
              "standup",
              "spec breakdown",
              "action items",
              "站会同步",
              "需求拆解",
              "团队协作",
              "周报汇总",
              "任务拆分",
            ],
            slashTriggers: ["standup-sync", "spec-to-tasks"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/slack-notion-mcp-starter.md",
        content: [
          "# Slack & Notion 团队协作安全与高效同步准则",
          "",
          "## 1. 凭据安全与外发动作二次确认底线",
          "- **零硬编码、零回显**：`SLACK_BOT_TOKEN` 与 `NOTION_API_KEY` 仅通过本地 `0600` 插件设置与 MCP `envKeys` 注入，绝不写入仓库、清单、日志或回复正文。",
          "- **外发/写入动作必先呈草稿确认**：凡准备向公开 Slack 频道发消息、@channel/@here 或修改/覆盖共享 Notion 文档前，默认先输出清晰预览草稿请用户确认目标频道与正文，严禁未经授权擅自群发。",
          "- 开启「外发协作内容前强制脱敏内部凭据」时，自动剥离 Token、连接串、本机绝对路径与客户敏感 PII，确保协作同步安全干净。",
          "",
          "## 2. 高信噪比站会与异步进度同步",
          "- **讲结果而非流水账**：站会同步控制在 15 秒内可读完——优先基于真实 Git 提交/测试结果提炼交付价值，避免“修了一些 bug”“继续开发”这类低信息描述。",
          "- **阻塞前置显性化**：遇到需他人评审、权限开通或产品决策的卡点，在 `Blockers` 明确写清“需要谁、决策什么、截止不决策会影响什么”。",
          "",
          "## 3. Notion 规格拆解为可执行研发任务",
          "- 每张拆解出的研发任务必须具备四要素：**单一可合并边界 + 前置依赖 + 明确验收标准（AC） + 验证方式**；单张任务粒度控制在可独立 PR 交付范围内。",
          "- 从规格文档中发现互相矛盾、缺失异常态或未定范围之处，绝不静默脑补，显式列出「待澄清问题」并在适合时用 `ask-user` 卡片快速收口。",
        ].join("\n"),
      },
    ],
  },
];
