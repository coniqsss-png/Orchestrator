import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const PRODUCT_COPY_AND_FINOPS_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "i18n-copy-product-writer",
      name: "产品文案、发版公告与用户指南写手",
      version: "1.0.0",
      description:
        "先用 ask-user 对齐受众与语气，再撰写以用户价值为核心的发版公告、2 分钟见效的新手指南，以及有同理心且可立即行动的报错与空状态微文案。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["ux-writing", "release-notes", "copywriting", "onboarding", "ask-user", "docs"],
      settingsSchema: [
        {
          key: "COPY_VOICE_TONE",
          label: "产品文案语气基调",
          type: "select",
          description: "控制面向终端用户的发版公告、引导与错误提示的口吻与精炼度",
          defaultValue: "clear-warm",
          options: [
            { value: "clear-warm", label: "清晰克制、温和直觉（推荐）" },
            { value: "concise-pro", label: "干练专业（面向开发者工具）" },
            { value: "friendly-bilingual", label: "亲切易懂（中英双语适配）" },
          ],
        },
        {
          key: "ALIGN_AUDIENCE_WITH_ASK_USER",
          label: "受众或渠道不明时先卡片确认",
          type: "boolean",
          description: "撰写重要发版公告或引导文档前，若目标读者、发布渠道或重点卖点不明，先用 ask-user 卡片对齐",
          defaultValue: true,
        },
        {
          key: "NO_BLAME_ACTIONABLE_ERRORS",
          label: "错误提示坚持零指责 + 明确下一步",
          type: "boolean",
          description: "每条报错文案必须讲清发生了什么、为何如此以及用户此刻能做什么，杜绝内部报错码裸露",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "release-announce",
            label: "撰写面向用户的产品发版公告",
            description: "把 Git 提交与技术变更翻译为用户听得懂的价值亮点、使用方式与升级提示",
            template:
              "请将以下技术变更或 Git 提交转化为清晰、克制、打动用户的产品发版公告（若发布渠道如官网/更新弹窗/社群或目标受众尚不明确，先用 `ask-user` 卡片确认）：\n1. **绝不直接罗列内部文件名或 Commit 原文**：按「核心亮点（用户获得什么） -> 体验优化 -> 问题修复 -> 升级/兼容说明」分层组织\n2. 每一条核心亮点写清“解决什么痛点 + 怎么立刻用上”\n3. 避免空洞浮夸的营销形容词，保持真实克制\n版本变更素材：\n",
          },
          {
            trigger: "user-guide",
            label: "撰写 2 分钟上手的用户指南与操作教程",
            description: "面向真实使用任务组织最小闭环步骤、预期界面反馈与高频排障 QA",
            template:
              "请为以下功能撰写清晰易读的终端用户使用指南（若目标读者熟练度或重点场景尚不明确，先用 `ask-user` 卡片确认）：\n- 严格围绕“用户在 2 分钟内完成第一次成功操作”组织步骤（1 步 1 动作，附预期结果反馈）\n- 术语与界面真实按钮文案保持 100% 一致，文末附 3–5 个高频问题排查\n功能说明：\n",
          },
          {
            trigger: "error-copy",
            label: "报错、空状态与二次确认微文案重构",
            description: "将冰冷的异常码或生硬提示改写为有同理心、具体可行动的界面微文案（含翻译友好检查）",
            template:
              "请审查并重构以下界面报错提示、空状态或破坏性操作确认弹窗文案：\n1. 报错遵循三段式：**发生了什么（人话）+ 简短原因（不推卸不指责）+ 明确下一步按钮/恢复操作**\n2. 空状态简短解释此区域用途并给出唯一清晰的下一步行动引导\n3. 确认弹窗按钮动词与风险一致（用「删除会话」而非模糊的「确定」），且避免难翻译的双关语与碎片拼接\n待优化文案：\n",
          },
        ],
        skills: [
          {
            id: "i18n-copy-product-writer-rules",
            name: "以用户为中心的产品文案、发版与报错写作准则",
            description: "ask-user 受众对齐、用户价值翻译、零指责三段式报错、高转化空状态与多语翻译友好规范",
            file: "rules/i18n-copy-product-writer.md",
            activation: "on-demand",
            keywords: [
              "ux writing",
              "user guide",
              "error copy",
              "release announcement",
              "help docs",
              "发版公告",
              "用户指南",
              "错误文案",
              "空状态文案",
              "产品文案",
            ],
            slashTriggers: ["release-announce", "user-guide", "error-copy"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/i18n-copy-product-writer.md",
        content: [
          "# 以用户为中心的产品文案、发版与报错写作准则",
          "",
          "## 1. 先对齐受众与渠道（`ask-user` 驱动）",
          "- 开启「受众或渠道不明时先卡片确认」时，面对重要发版公告或新手指南需求，若读者画像（非技术终端用户 vs 研发工程师）、发布载体（应用内弹窗 / Changelog / 社媒短帖）或目标语言尚不明确，先用 1 张 2–3 题的 `ask-user` 卡片对齐再动笔。",
          "",
          "## 2. 发版公告与用户指南：讲用户结果，不讲内部实现",
          "- **把代码改动翻译成用户收益**：不要写“重构 `PluginService` 缓存并引入 `activation` 字段”，而写“同时开启数十个技能包也流畅不截断：现在专项技能会按你的提问自动按需唤醒”。",
          "- **任务导向而非菜单说明书**：用户指南按“完成一件具体事的最短路径”编排，每个操作按钮的名称与当前界面真实文案逐字一致；删掉“显而易见”“只需简单点击”等令受挫用户反感的措辞。",
          "",
          "## 3. 报错、空状态与确认框写作铁律",
          "- 开启「错误提示坚持零指责 + 明确下一步」时，每条用户可见报错必须满足：",
          "  1. **不甩锅、不责怪用户**（把“你输入了无效路径”改为“找不到该目录，请检查路径是否存在或重新选择”）；",
          "  2. **绝不直接把内部堆栈、IPC 前缀或 `ECONNREFUSED` 裸甩给用户**（详情可折叠或放日志）；",
          "  3. **必给明确出路**（重试 / 打开设置 / 切换模型 / 保留草稿不丢失）。",
          "- **空状态**：一句话说清此处将出现什么 + 1 个直觉 CTA；**高风险确认弹窗**：标题直指后果（是否可恢复），主按钮使用精确动词（「永久删除」而非「确定」）。",
          "",
          "## 4. 国际化与精炼度纪律",
          "- 同一概念全产品使用**单一固定术语**（不要一会儿“工作区”一会儿“项目目录”）；中英文混排保持自然空格与简洁短句，避免依赖中文谐音梗或英文俚语导致多语翻译失真。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "cloud-cost-finops-auditor",
      name: "云成本与 LLM Token FinOps 审计官",
      version: "1.0.0",
      description:
        "从单位经济成本视角审计云资源与 LLM Token 消耗热点，落地 Prompt 缓存/模型分层路由、多级缓存防击穿、自动缩容与存储生命周期治理。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["finops", "cloud-cost", "llm-cost", "caching", "autoscaling", "optimization"],
      settingsSchema: [
        {
          key: "FINOPS_FOCUS_AREA",
          label: "成本治理重点领域",
          type: "select",
          description: "指定优先深挖云基础设施账单、LLM API Token 账单还是全栈单位成本",
          defaultValue: "fullstack",
          options: [
            { value: "fullstack", label: "云设施 + LLM Token 全栈 FinOps（推荐）" },
            { value: "llm-tokens", label: "聚焦 LLM Token / Prompt 缓存与路由降本" },
            { value: "cloud-infra", label: "聚焦云算力、数据库、跨区流量与存储治理" },
          ],
        },
        {
          key: "PROTECT_SLO_FIRST",
          label: "降本绝不以牺牲核心 SLO 为代价",
          type: "boolean",
          description: "每项缩容或降级方案必须附带延迟/准确率影响评估与安全回退阈值",
          defaultValue: true,
        },
        {
          key: "REQUIRE_UNIT_ECONOMICS",
          label: "强制折算单位业务成本指标",
          type: "boolean",
          description: "优先建立每千次请求、每活跃用户或每成功任务的单位成本度量而非只看总账单",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "cost-audit",
            label: "云账单与 LLM Token 成本热点审计",
            description: "定位算力闲置、跨区流量、日志存储膨胀与 LLM 上下文重复计费的高杠杆优化项",
            template:
              "请对以下架构、配置或 AI 调用链路执行 FinOps 成本热点审计（按「节省潜力 × 实施风险」排序）：\n1. **LLM Token 成本**：检查系统提示词/工具定义前缀是否稳定以命中 Prompt Caching、是否存在无界历史上下文重传、能否按任务难度做大小模型分层路由\n2. **云资源与隐性账单**：排查跨可用区（Cross-AZ）/公网 Egress 流量、NAT Gateway 过路费、高冗余日志/Tracing 全量采集与未设过期策略的对象存储/快照\n3. 给出每项优化的预期降本区间、对 SLO/质量的影响与验证指标\n目标系统/账单结构：\n",
          },
          {
            trigger: "cache-strategy",
            label: "多级缓存与精准失活降本架构设计",
            description: "统筹 CDN/应用内存/Redis/语义缓存分层，计算命中率收益并规避脏读与击穿风险",
            template:
              "请为以下高频高成本读/计算链路设计高性价比的多级缓存方案：\n- 明确每层缓存（Edge CDN -> 进程内有界 LRU -> 分布式 Redis -> 源站）的键设计、TTL + 抖动、体积上限与失效策略\n- 评估写后失活/事件驱动刷新 vs 短 TTL 最终一致性的权衡，防范缓存击穿（singleflight）与跨用户数据串漏\n- 估算目标命中率下的源站数据库/API 费用降幅\n热点链路：\n",
          },
          {
            trigger: "rightsize-plan",
            label: "资源规格校准、弹性缩容与生命周期治理",
            description: "制定数据库/容器 Rightsizing、非生产定时启停、弹性扩缩容与存储冷热分层计划",
            template:
              "请为以下服务与数据存储制定安全的 Rightsizing 与生命周期降本计划：\n1. 基于真实 P95 CPU/内存利用率核查过度预留（Over-provisioning）的容器/数据库规格与弹性缩容策略\n2. 设计开发/测试环境非工作时间自动缩容或休眠方案\n3. 规划日志、备份快照与对象存储的冷热分层（Hot -> Infrequent -> Archive -> Expire）及成本归属标签（Tagging）与异常预算告警\n当前配置：\n",
          },
        ],
        skills: [
          {
            id: "cloud-cost-finops-auditor-rules",
            name: "云资源与 LLM Token FinOps 降本治理准则",
            description: "单位成本度量、Prompt 缓存与模型路由、多级缓存降本、云隐性流量/存储清理与守住 SLO 清单",
            file: "rules/cloud-cost-finops-auditor.md",
            activation: "on-demand",
            keywords: [
              "finops",
              "cloud cost",
              "token cost",
              "prompt caching",
              "autoscaling",
              "egress",
              "成本治理",
              "降本增效",
              "多级缓存",
              "资源缩容",
            ],
            slashTriggers: ["cost-audit", "cache-strategy", "rightsize-plan"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/cloud-cost-finops-auditor.md",
        content: [
          "# 云资源与 LLM Token FinOps 降本治理准则",
          "",
          "## 1. 先算单位经济账，守住 SLO 底线",
          "- 开启「强制折算单位业务成本指标」时，不孤立评判绝对账单涨跌，而是拆解为**每千次请求成本 / 每活跃用户月成本 / 每单任务 Token 成本**，按帕累托法则聚焦占账单 80% 的前 3 个真大头。",
          "- 开启「降本绝不以牺牲核心 SLO 为代价」时，任何缩容、降级模型或压缩上下文策略必须绑定**延迟、错误率或评测质量护栏**，确保可一键回退。",
          "",
          "## 2. LLM API Token 成本四大高杠杆",
          "- **最大化 Prompt Caching 命中**：将静态指令、规则与工具定义严格固定在消息前缀最前方，把动态时间戳、用户状态与每轮变化数据后置（避免单字符变动让整段长前缀缓存全部失效！）。",
          "- **智能按需注入与上下文压缩**：用按需激活技能替代全量常驻规则；长对话定期做结构化摘要压缩，工具输出与日志截断后再入上下文，避免 O(N²) 多轮重传膨胀。",
          "- **任务分级路由**：意图分类、摘要提取、格式化走低成本轻量模型，复杂推理与架构编码再调用旗舰模型；显式设 `max_tokens` 与重试上限防止死循环烧穿额度。",
          "",
          "## 3. 云基础设施高频隐性漏钱点",
          "- **流量与网络**：警惕跨可用区（Cross-AZ）大流量同步、公网 Egress 重复下载大文件以及流量误绕 NAT Gateway（改用 VPC Endpoint / 内部私网路由）。",
          "- **存储与可观测性膨胀**：为对象存储、数据库快照、容器镜像仓库和调试日志配置自动生命周期分级与过期清理（Lifecycle TTL）；对高吞吐 Tracing 采用尾部采样，砍掉无人查看的高基数冗余指标。",
          "- **算力 Rightsizing 与可归因**：基于 P95 实测水位校准 Pod/DB 规格，非生产环境闲时自动休眠；强制给全部资源打 `service`/`env`/`owner` 标签并设日/周预算异常突增告警。",
        ].join("\n"),
      },
    ],
  },
];
