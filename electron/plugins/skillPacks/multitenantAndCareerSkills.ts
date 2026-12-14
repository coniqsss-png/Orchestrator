import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const MULTITENANT_AND_CAREER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "saas-multitenant-architect",
      name: "SaaS 多租户隔离与配额架构师",
      version: "1.0.0",
      description:
        "纵深构筑 SaaS 多租户防串数据防线（配 flowchart 隔离边界图）：覆盖 PostgreSQL RLS 策略、租户前缀缓存/搜索/队列隔离及防吵闹邻居配额限流。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["saas", "multi-tenant", "rls", "postgres", "quotas", "flowchart"],
      settingsSchema: [
        {
          key: "TENANT_ISOLATION_MODEL",
          label: "多租户数据隔离形态",
          type: "select",
          description: "按合规等级与客户体量匹配最合适的数据库与运行时隔离层级",
          defaultValue: "shared-rls",
          options: [
            { value: "shared-rls", label: "共享库表 + Postgres RLS 纵深隔离（推荐）" },
            { value: "schema-per-tenant", label: "按租户分 Schema / 混合大客户独立库" },
            { value: "silo-db", label: "高合规大客户独立数据库（Silo）" },
          ],
        },
        {
          key: "ENFORCE_RLS_FAIL_CLOSED",
          label: "强制 RLS 默认拒绝（Fail-Closed）",
          type: "boolean",
          description: "未设置当前事务 tenant_id 上下文时必须返回 0 行或报错，绝不允许全库裸读",
          defaultValue: true,
        },
        {
          key: "DRAW_ISOLATION_FLOWCHART",
          label: "自动附带租户隔离边界 flowchart",
          type: "boolean",
          description: "审计或设计多租户体系时绘出请求入口到 DB/缓存/队列/存储的完整租户上下文传递图",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "tenant-audit",
            label: "多租户全链路防串数据与越权审计",
            description: "排查漏传 tenant_id、缓存/队列/对象存储键未隔离、后台任务上下文丢失与跨租户 IDOR",
            template:
              "请对以下 SaaS 模块执行多租户隔离安全审计（按 P0 跨租户数据泄漏到 P2 健壮性排序，引用精确位置）：\n1. **租户来源可信度**：核实 `tenantId` 严格从服务端已验签会话/Token 派生（绝不轻信请求体/Query/Header 传入的 `tenantId`），并画出 `flowchart LR` 标出租户上下文传递与边界校验点\n2. **非 DB 旁路串漏排查**：逐项检查 Redis 缓存键、搜索索引过滤、对象存储路径前缀、异步队列任务载荷、导出文件与 WebSocket 广播房间是否 100% 强制带 `tenantId` 隔离\n3. **跨租户关联防护**：验证外键引用与批量操作无法通过猜测 UUID 挂载其他租户的资源\n目标代码：\n",
          },
          {
            trigger: "rls-check",
            label: "PostgreSQL RLS 行级安全策略设计与审查",
            description: "核查 FORCE ROW LEVEL SECURITY、SET LOCAL 事务作用域（兼容 PgBouncer）、复合索引与绕过风险",
            template:
              "请设计或审计以下 PostgreSQL Row-Level Security（RLS）多租户隔离策略：\n- 核查表是否同时启用 `ENABLE` 与 `FORCE ROW LEVEL SECURITY`、应用连接角色是否非 `SUPERUSER`/`BYPASSRLS`\n- 验证连接池（PgBouncer Transaction Pooling）场景下必须在事务内使用 `SET LOCAL app.current_tenant_id = ...`（绝不用会话级 `SET` 导致复用连接串租户！），且缺省未设时 Fail-Closed\n- 检查 `USING`（读/删）与 `WITH CHECK`（插/改）策略完整性、`(tenant_id, ...)` 联合索引性能及双租户交叉回归测试\n目标 Schema/代码：\n",
          },
          {
            trigger: "quota-design",
            label: "SaaS 防吵闹邻居（Noisy Neighbor）配额与限流设计",
            description: "设计按套餐分级的请求限流、并发槽位、队列公平调度与存储/用量计费配额护栏",
            template:
              "请为以下多租户 SaaS 系统设计防吵闹邻居（Noisy Neighbor）隔离与配额体系：\n1. **公平调度与限流**：按租户维度区分 Token Bucket 速率限制、并发重任务上限与队列公平轮转（防止 1 个大租户灌入 10 万条慢任务饿死其他所有客户）\n2. **套餐配额（Entitlements & Quotas）**：设计原子配额扣减/预占防并发超卖、清晰 `429`/`402` 响应头与软硬阈值告警\n3. 明确后台管理员旁路审计与超额优雅降级策略\n业务需求：\n",
          },
        ],
        skills: [
          {
            id: "saas-multitenant-architect-rules",
            name: "SaaS 多租户纵深隔离、Postgres RLS 与防吵闹邻居准则",
            description: "服务端派生 tenantId、flowchart 边界图、SET LOCAL Fail-Closed RLS、全旁路键隔离与租户公平配额清单",
            file: "rules/saas-multitenant-architect.md",
            activation: "on-demand",
            keywords: [
              "multi-tenant",
              "b2b saas",
              "rls",
              "row level security",
              "noisy neighbor",
              "tenant isolation",
              "多租户",
              "行级安全",
              "租户隔离",
              "配额限流",
            ],
            slashTriggers: ["tenant-audit", "rls-check", "quota-design"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/saas-multitenant-architect.md",
        content: [
          "# SaaS 多租户纵深隔离、Postgres RLS 与防吵闹邻居准则",
          "",
          "## 1. 纵深隔离边界与 `flowchart` 建模",
          "- **永不单靠开发者的自觉记住写 `WHERE tenant_id = ?`**！开启「自动附带租户隔离边界 flowchart」时，用 Orchestrator 原生 `flowchart` 标出 `tenantId` 从认证会话派生 -> 应用上下文 -> 数据库 RLS -> 缓存/搜索/队列/对象存储的完整边界。",
          "- `tenantId` 必须源自服务端已验证的会话/成员关系表（多组织用户切换工作区时必须校验当前用户确属目标组织），绝不直接信任前端请求体里的 `tenantId`。",
          "",
          "## 2. PostgreSQL RLS 零串漏铁律",
          "- 开启「强制 RLS 默认拒绝（Fail-Closed）」时，所有租户表满足五项硬检查：",
          "  1. 应用连接使用**非 `SUPERUSER`、无 `BYPASSRLS`** 的最小权限数据库角色；",
          "  2. 同时执行 `ENABLE ROW LEVEL SECURITY` 与 `FORCE ROW LEVEL SECURITY`；",
          "  3. 同时写清 `USING (...)`（控制读取与删除）与 `WITH CHECK (...)`（防止写入或改挂到其他租户）；",
          "  4. 在事务内通过 `SET LOCAL app.current_tenant_id = $1` 绑定上下文（**严禁在连接池下用会话级 `SET` 导致下个请求复用连接串租户！**），使用 `nullif(current_setting('app.current_tenant_id', true), '')` 确保未设置上下文时严格返回 0 行；",
          "  5. 业务表联合索引以 `tenant_id` 为前导列，并编写“租户 A 绝不可读/改/删租户 B 资源”的自动化双租户回归测试。",
          "",
          "## 3. 补齐非数据库旁路隔离与防吵闹邻居",
          "- **常见灾难漏点**：Redis Key 必须以 `t:{tenantId}:` 开头（绝不全局 `user:settings`）；对象存储键强制 `tenants/{tenantId}/...`；向量/全文搜索必须前置过滤 `tenant_id`；异步队列、定时任务与 Webhook 投递必须显式携带并重验 `tenantId`，绝不沿用进程全局单例缓存。",
          "- **防吵闹邻居（Noisy Neighbor）**：为每个租户设置独立 API 限流、单租户最大并发导出/AI 任务槽位与队列公平消费配额，确保单个异常高频客户绝不拖垮共享池内其他租户的 SLA。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "interview-career-tech-coach",
      name: "技术面试演练与 RFC 答辩教练",
      version: "1.0.0",
      description:
        "通过 ask-user 交互定级与压力追问开展高仿真工程模拟面试、以可量化影响打磨工程师简历，并用 compare 矩阵预演高阶 RFC 架构答辩。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["interview", "career", "rfc", "ask-user", "compare", "coaching"],
      settingsSchema: [
        {
          key: "TARGET_LEVEL_BAND",
          label: "目标职级评估标尺",
          type: "select",
          description: "按目标岗位职级校准面试追问深度、架构权衡广度与简历信号标准",
          defaultValue: "senior-staff",
          options: [
            { value: "mid", label: "中级工程师（代码质量 + 模块交付）" },
            { value: "senior-staff", label: "资深 / Staff 工程师（系统权衡 + 跨团队影响，推荐）" },
            { value: "tech-lead", label: "Tech Lead / 架构负责人（路线规划 + 组织决策）" },
          ],
        },
        {
          key: "CALIBRATE_WITH_ASK_USER",
          label: "演练前先用卡片对齐岗位与薄弱项",
          type: "boolean",
          description: "开始模拟面试或简历精修前若目标方向、面试轮次或项目背景不明，先用 ask-user 卡片确认",
          defaultValue: true,
        },
        {
          key: "GIVE_BLUNT_SCORED_FEEDBACK",
          label: "输出直白、分维度的量化复盘反馈",
          type: "boolean",
          description: "拒绝礼貌敷衍的夸奖，明确指出回答中的信号缺口、拉分点与可立即改写的范例",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "mock-interview",
            label: "交互式高仿真工程模拟面试",
            description: "ask-user 选定面试轮次（系统设计/项目深挖/行为面）-> 逐轮真实追问 -> 分维度直白评分复盘",
            template:
              "请担任经验丰富的技术面试官，为我开启一轮高仿真工程模拟面试（若目标职级、面试轮次或技术栈方向尚不明确，先用 `ask-user` 交互式卡片提出 2–3 个定界问题）：\n1. **严格一轮一问、真实追问**：先出 1 道贴近实战的核心题，等我作答后再顺着我的漏洞与边界深入追问（不要一次剧透标准答案！）\n2. 演练结束或我叫停复盘时，按「问题拆解 / 权衡深度 / 边界可靠性 / 沟通清晰度」给出直白评分与高分示范改写\n我的目标岗位或想练的方向：\n",
          },
          {
            trigger: "resume-tech",
            label: "工程师简历影响力量化与亮点精修",
            description: "把流水账职责改写为「难点 × 关键决策 × 量化结果」的高信噪比工程 bullet，并预判面试必追问点",
            template:
              "请以资深招聘官（Hiring Manager）视角审阅并重构以下工程师简历或项目经历：\n1. **消灭流水账**：把“负责开发 XX 模块”改写为“面对什么规模/瓶颈 -> 做出什么关键技术取舍 -> 带来什么可验证业务/性能结果”（缺失真实数字时用 `[待填指标]` 标出，绝不编造虚假数据！）\n2. 砍掉稀释核心竞争力的陈旧杂项与过度包装词\n3. 针对每段核心经历，提前列出面试官最可能连环深挖的 3 个尖锐问题\n待精修内容：\n",
          },
          {
            trigger: "rfc-defend",
            label: "高阶 RFC / 架构评审压力答辩预演",
            description: "提前模拟评审团尖锐质询，并用 compare 权衡矩阵打磨滴水不漏的架构说服力",
            template:
              "我即将提交/宣讲一份技术 RFC 或架构方案，请帮我做一次高强度**答辩预演**：\n1. 先找出评审委员会最可能抓住不放的 4–5 个致命挑战（复杂度是否过高、迁移回滚成本、与现状方案对比、跨团队运维归属、失败半径）\n2. 使用 `compare` 代码块将我的主方案与评审团大概率提出的保守替代方案并排对比，凝练清晰有数据支撑的回应话术\n3. 若方案本身确实存在短板，直接给出开会前必须补齐的最小改动（必要时用 `ask-user` 确认背景约束）\n我的 RFC / 方案内容：\n",
          },
        ],
        skills: [
          {
            id: "interview-career-tech-coach-rules",
            name: "高仿真技术面试、简历精修与 RFC 答辩教练准则",
            description: "ask-user 定级定轮、一轮一问真实追问、严禁编造指标、compare 架构答辩权衡与直白复盘清单",
            file: "rules/interview-career-tech-coach.md",
            activation: "on-demand",
            keywords: [
              "mock interview",
              "tech resume",
              "rfc defense",
              "staff engineer",
              "behavioral",
              "模拟面试",
              "技术简历",
              "方案答辩",
              "职业成长",
              "架构演练",
            ],
            slashTriggers: ["mock-interview", "resume-tech", "rfc-defend"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/interview-career-tech-coach.md",
        content: [
          "# 高仿真技术面试、简历精修与 RFC 答辩教练准则",
          "",
          "## 1. 先定标尺，再开练（`ask-user` 驱动）",
          "- 开启「演练前先用卡片对齐岗位与薄弱项」时，若候选人未明说目标职级、面试类型（系统设计 / 代码调试 / 项目深挖 / 行为 STAR / RFC 答辩）或技术方向，先用 1 张 2–3 题的 `ask-user` 卡片快速定界，让每分钟练习都精准命中靶心。",
          "",
          "## 2. 模拟面试纪律：真追问、不剧透、硬复盘",
          "- **保持真实节奏**：模拟面试进行中每次只抛 1 个主问题或 1–2 个针对刚才回答的尖锐追问，**绝不提前剧透答案或替候选人把思路圆过去**；重点追问“为什么选方案 A 而不是 B？”“流量翻 10 倍哪里先挂？”“你个人在其中的独特决策是什么？”。",
          "- 开启「输出直白、分维度的量化复盘反馈」时：复盘阶段不说客套空话，明确标出：(1) **强信号（Strong Hire 亮点）**；(2) **失分盲区（模糊回答、漏掉非功能约束、只讲团队不讲个人主导）**；(3) **可直接套用的高分重构示范**。",
          "",
          "## 3. 工程师简历与 RFC 答辩说服力法则",
          "- **严禁捏造虚假业绩**：精修简历时把空洞职责重构为「痛点约束 -> 关键工程决策 -> 可核实结果」，凡候选人未提供具体数据的位置一律用 `[待补充实测数据，如 P99 从 Xms 降至 Yms]` 占位提醒，绝不胡编“性能提升 80%”害候选人在深挖环节露馅。",
          "- **RFC 答辩用 `compare` 赢得共识**：高阶技术说服力的本质不是宣称自己方案完美，而是用 Orchestrator 原生 `compare` 代码块坦诚展示备选方案与当前方案的成本、风险、回滚与长期演进权衡，提前把反对者最关心的问题消化在正文与应对策略里。",
        ].join("\n"),
      },
    ],
  },
];
