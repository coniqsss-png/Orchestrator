import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const ASYNC_QUEUE_AND_PRIVACY_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "queue-async-worker-pro",
      name: "异步消息队列与通知任务架构师",
      version: "1.0.0",
      description:
        "以事务 Outbox 杜绝双写不一致、以幂等消费与 DLQ 死信重放治理毒丸消息、用背压与频控守护 Kafka / BullMQ / SQS 及邮件通知链路（配 flowchart）。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["queue", "kafka", "bullmq", "sqs", "dlq", "outbox"],
      settingsSchema: [
        {
          key: "QUEUE_BROKER_TARGET",
          label: "目标消息中间件栈",
          type: "select",
          description: "默认按项目依赖自适应，也可固定聚焦目标队列语义（分区顺序/可见性超时/任务锁）",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（Kafka / BullMQ / SQS / RabbitMQ）" },
            { value: "bullmq-redis", label: "BullMQ / Redis 作业队列" },
            { value: "kafka", label: "Kafka 事件流（分区顺序与消费者组）" },
            { value: "sqs-rabbitmq", label: "SQS / RabbitMQ 任务队列" },
          ],
        },
        {
          key: "REQUIRE_OUTBOX_PATTERN",
          label: "跨库发消息强制核查 Outbox / 原子性",
          type: "boolean",
          description: "拦截“写完数据库再直接发 MQ”双写断链隐患，确保至少一次可靠投递",
          defaultValue: true,
        },
        {
          key: "DRAW_QUEUE_FLOWCHART",
          label: "自动附带 Outbox 与 DLQ 拓扑 flowchart",
          type: "boolean",
          description: "设计队列、重试与通知链路时绘出清晰的数据流、重试分流与死信重放图",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "queue-audit",
            label: "异步队列可靠性、幂等与背压审计",
            description: "排查双写丢消息、非幂等重消费、可见性超时短于任务耗时、毒丸阻塞与无界并发",
            template:
              "请对以下异步队列生产者与 Worker 消费者代码执行可靠性审计（按 P0/P1/P2 分级）：\n1. **投递可靠性**：排查“先写 DB 后直连发 MQ”在进程崩溃或网络闪断时丢消息/发幽灵消息的风险（是否需 Transactional Outbox）\n2. **消费幂等与超时**：核查重复投递（At-Least-Once）下的幂等去重键、Handler 超时与 Broker 可见性超时/心跳续约的匹配关系\n3. **背压与优雅退出**：检查并发上限、预取数（prefetch）、毒丸消息防无限重试及收到 `SIGTERM` 时排空在途任务\n目标代码：\n",
          },
          {
            trigger: "dlq-design",
            label: "重试分级、死信队列（DLQ）与安全重放设计",
            description: "区分瞬态可重试与永久性毒丸错误，用 flowchart 设计指数退避、DLQ 隔离与人工回放流程",
            template:
              "请为以下异步作业/消息链路设计完整的重试分级与死信队列（DLQ）治理方案：\n1. 使用 `flowchart LR` 绘出「业务事务 + Outbox -> 主队列 -> Worker 分级判定 -> 退避重试队列 / DLQ -> 审计重放」完整拓扑\n2. 明确分类可重试瞬态错误（网络/429/503，指数退避 + 抖动 + 最大次数）与不可重试永久错误（Schema 损坏/4xx，直接进 DLQ）\n3. 设计带限流、幂等保护与告警阈值的 DLQ 排查与重放（Replay）工具规范\n目标场景：\n",
          },
          {
            trigger: "notify-flow",
            label: "邮件、短信与站内通知防重防轰炸设计",
            description: "设计去重幂等、多通道降级、用户频控/免打扰时段与退信/退订合规处理",
            template:
              "请设计或审查以下邮件/短信/Push/Webhook 通知发送链路：\n- 确保单次业务事件绝不因任务重试向用户连发多封重复通知（确定性 `notification_dedup_key`）\n- 覆盖发送频控（Rate Limit）、用户偏好/免打扰窗口、供应商限流背压与主备通道降级\n- 核查模板变量防注入、敏感信息不进通知正文以及退信（Bounce）/退订事件闭环\n通知场景：\n",
          },
        ],
        skills: [
          {
            id: "queue-async-worker-pro-rules",
            name: "异步队列、Outbox 事务投递与 DLQ 容错准则",
            description: "Transactional Outbox 防双写、At-Least-Once 幂等、退避与 DLQ 隔离、背压及 flowchart 拓扑规范",
            file: "rules/queue-async-worker-pro.md",
            activation: "on-demand",
            keywords: [
              "kafka",
              "bullmq",
              "sqs",
              "rabbitmq",
              "dlq",
              "transactional outbox",
              "消息队列",
              "死信队列",
              "异步任务",
              "背压限流",
            ],
            slashTriggers: ["queue-audit", "dlq-design", "notify-flow"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/queue-async-worker-pro.md",
        content: [
          "# 异步队列、Outbox 事务投递与 DLQ 容错准则",
          "",
          "## 1. 杜绝双写不一致（Transactional Outbox）",
          "- 开启「跨库发消息强制核查 Outbox / 原子性」时，绝不接受“先提交数据库事务，再在应用内存里直接 `queue.publish()`”的脆弱双写（提交后进程崩溃或 MQ 闪断会永久丢事件；提前发 MQ 而事务回滚会产生幽灵事件）。",
          "- 关键业务事件统一在**同一数据库事务**内写入 `outbox_events` 表，再由独立 Relay 轮询器或 CDC 异步投递并标记状态，保证“状态落库”与“事件发出”最终原子一致。",
          "",
          "## 2. 拥抱 At-Least-Once：消费端强制幂等",
          "- 默认所有消息队列均为**至少一次投递**且可能乱序：每条消息携带全局唯一 `eventId` / 确定性业务去重键，消费者在持久化层通过唯一索引或幂等状态前置条件防止重复扣款、重复发货与重复发邮件。",
          "- 严禁把巨型二进制或敏感完整用户信息塞进消息体（采用 Claim-Check 模式仅传实体 ID 与必要元数据，消费时按最新权限拉取），且消息 Schema 必须向后兼容演进。",
          "",
          "## 3. 错误分级、DLQ 死信隔离与 `flowchart` 拓扑",
          "- 开启「自动附带 Outbox 与 DLQ 拓扑 flowchart」时，用 Orchestrator 原生 `flowchart` 清楚画出生产、重试、DLQ 分流与安全回放闭环。",
          "- **拒绝毒丸阻塞**：明确区分瞬态错误（网络超时、429、503 -> 指数退避 + 随机抖动 + 上限次数）与永久错误（反序列化失败、业务参数非法 -> 立即路由 DLQ，绝不原地死循环卡死分区！）。",
          "- DLQ 绝不是黑洞：必须配积压告警、保留失败原因/堆栈摘要（脱敏）以及带速率限制和幂等校验的安全重放机制。",
          "",
          "## 4. 超时对齐、背压与通知防轰炸",
          "- Broker 的锁/可见性超时（Visibility Timeout / `lockDuration`）必须显著大于 Worker 任务硬超时（或定时续约 heartbeat），避免长任务未完就被另一 Worker 并发重复拉取。",
          "- 设定显式 `concurrency` 与 `prefetch` 保护下游数据库与第三方 API；通知类 Worker 必须额外落地单事件去重、用户频控与免打扰窗口，收到 `SIGTERM` 先停止拉新消息并排空在途作业再退出。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "privacy-pii-compliance",
      name: "数据隐私（GDPR/PIPL）与 PII 合规审计师",
      version: "1.0.0",
      description:
        "梳理全链路敏感个人数据（PII）流向，严防日志、URL、错误上报与 AI Prompt 泄露隐私，核查加密存储、数据最小化与可验证删除留存周期。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["privacy", "pii", "gdpr", "pipl", "compliance", "redaction"],
      settingsSchema: [
        {
          key: "COMPLIANCE_BASELINE",
          label: "目标隐私合规基线",
          type: "select",
          description: "按目标业务区域侧重核查对应法规要求与最小必要性原则",
          defaultValue: "gdpr-pipl",
          options: [
            { value: "gdpr-pipl", label: "GDPR + 中国 PIPL 双高标准（推荐）" },
            { value: "soc2-iso", label: "SOC2 / ISO 27001 数据安全治理" },
            { value: "general-privacy", label: "通用隐私工程最佳实践" },
          ],
        },
        {
          key: "ZERO_PII_IN_LOGS_AND_URLS",
          label: "零容忍日志、URL 与遥测明文 PII",
          type: "boolean",
          description: "严格拦截邮箱、手机号、证件号、IP、Token 流入 URL Query、日志或第三方监控",
          defaultValue: true,
        },
        {
          key: "ENFORCE_RETENTION_DELETION",
          label: "强制核查数据留存周期与注销彻底清理",
          type: "boolean",
          description: "审查每类 PII 存储是否具备明确 TTL 与覆盖主库/缓存/搜索/第三方的删除方案",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "pii-audit",
            label: "全链路 PII 个人数据流与泄露面审计",
            description: "测绘收集、存储、出站与 AI/第三方传输路径，识别过度收集与明文暴露风险",
            template:
              "请对以下模块/系统执行个人敏感信息（PII）全链路隐私审计（引用精确文件路径与行号）：\n1. **识别与分类**：盘点涉及的直接/间接 PII（姓名、邮箱、手机号、地址、证件、精准定位、IP/设备指纹、凭据）及是否存在超出业务必需的过度收集\n2. **泄露通道排查**：检查 URL 查询参数、错误响应、分析埋点、缓存键、LLM Prompt 与第三方 SDK 是否明文携带 PII\n3. **保护措施**：按 P0/P1/P2 给出最小落地修复（脱敏、加密、字段剔除与访问审计）\n审计范围：\n",
          },
          {
            trigger: "log-redact",
            label: "日志、异常与遥测脱敏加固",
            description: "设计集中式白名单/脱敏序列化器，拦截密钥、Cookie 与个人隐私落盘或上报 Sentry",
            template:
              "请审查并加固以下日志、错误上报（Sentry/OTel）与审计记录代码：\n- 找出直接序列化 `req`/`res`/`user`/`error.config` 导致 Token、Cookie、密码、邮箱或手机号明文落盘的位置\n- 设计集中式脱敏/白名单字段过滤器（默认拒绝透出未知敏感键，配合结构化掩码工具如 `a***@example.com`）\n- 补充防止回归的脱敏单元测试用例\n目标代码：\n",
          },
          {
            trigger: "privacy-check",
            label: "GDPR / PIPL 留存周期与注销删除合规核查",
            description: "核查用户注销（被遗忘权）、数据导出、最小留存 TTL、授权同意与跨境/第三方清单",
            template:
              "请对照 GDPR / PIPL 隐私工程要求核查以下业务的数据生命周期设计：\n1. **留存与清理（Retention）**：每张含 PII 的表/对象存储/日志是否具备明确保留期限与自动过期清理任务\n2. **注销与导出（DSAR）**：用户申请注销账号时，主库、只读副本、Redis 缓存、搜索索引与第三方 SaaS（邮件/客服/支付）如何可靠删除或不可逆匿名化（同时兼顾财务法定留存义务）\n3. **知情同意与子处理者**：核查敏感数据出站至外部服务/LLM API 前的授权边界与脱敏机制\n业务说明：\n",
          },
        ],
        skills: [
          {
            id: "privacy-pii-compliance-rules",
            name: "隐私工程、PII 零泄露脱敏与数据生命周期准则",
            description: "数据最小化、日志/URL/Prompt 零明文 PII、静态加密与可验证留存/注销删除清单",
            file: "rules/privacy-pii-compliance.md",
            activation: "on-demand",
            keywords: [
              "gdpr",
              "pipl",
              "soc2",
              "pii",
              "redaction",
              "data retention",
              "隐私合规",
              "数据脱敏",
              "敏感数据",
              "留存周期",
            ],
            slashTriggers: ["pii-audit", "log-redact", "privacy-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/privacy-pii-compliance.md",
        content: [
          "# 隐私工程、PII 零泄露脱敏与数据生命周期准则",
          "",
          "## 1. 数据最小化与分类边界",
          "- **不收集最安全**：审查任何新表字段、表单项或埋点属性时，先追问是否真正必要；能用匿名内部 `user_id` 关联的地方，绝不四处冗余复制明文邮箱、手机号与真实姓名。",
          "- 严格区分一般个人信息与**高敏信息**（身份证/护照、银行卡、生物特征、精确位置、健康/未成年人数据、认证凭据），高敏字段必须最小权限隔离访问并记录审计日志。",
          "",
          "## 2. 零明文 PII 泄露红线",
          "- 开启「零容忍日志、URL 与遥测明文 PII」时，严守四大禁区：",
          "  1. **URL Query / Path 禁放 PII**：URL 会被代理、CDN、浏览器历史与 Referer 明文记录，邮箱、手机号、重置 Token 必须走 POST Body 或安全 Header；",
          "  2. **日志与崩溃上报默认脱敏**：建立集中式字段脱敏器，默认过滤 `authorization`/`cookie`/`password`/`token`/`secret`/`email`/`phone`/`ssn` 等键，严禁整包 `JSON.stringify(req)` 或把原始 SQL 参数打印进报错；",
          "  3. **分析埋点与第三方 SDK**：发往 BI/统计平台的事件仅携带不可逆哈希或匿名 ID，严禁透传明文用户资料；",
          "  4. **AI / LLM 出站守卫**：向外部模型发送业务上下文前先剥离或占位替换真实 PII 与密钥。",
          "",
          "## 3. 传输加密、落盘保护与可验证删除",
          "- 全链路强制 TLS 加密；高敏字段采用应用层/KMS 加密落盘（密码仅存 Argon2id / bcrypt 加盐慢哈希），本地敏感状态文件保持 `0600` 权限。",
          "- 开启「强制核查数据留存周期与注销彻底清理」时：每类 PII 必须写明保留期限（TTL）与自动清理任务；用户注销（被遗忘权）必须形成覆盖主库、缓存、搜索索引、对象存储与外部子处理者的完整清理清单；因税务/风控法规必须保留的订单记录则执行**不可逆去标识化/匿名化**并与用户主体解绑。",
        ].join("\n"),
      },
    ],
  },
];
