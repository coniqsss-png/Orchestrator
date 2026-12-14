import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const EMAIL_AND_RATE_LIMIT_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "email-deliverability-transactional",
      name: "事务邮件送达率与模板工程专家",
      version: "1.0.0",
      description:
        "保障高送达、零重复的事务邮件体系：SPF / DKIM / DMARC 对齐与子域隔离、RFC 8058 一键退订合规、幂等发信队列、深色模式与纯文本兜底。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["email", "spf", "dkim", "dmarc", "deliverability", "transactional", "mjml"],
      settingsSchema: [
        {
          key: "EMAIL_STREAM_ISOLATION",
          label: "发信子域与流量隔离策略",
          type: "select",
          description: "控制事务邮件与营销通知的发信域名与信誉隔离建议",
          defaultValue: "separate-subdomains",
          options: [
            { value: "separate-subdomains", label: "严格拆分事务子域与营销子域（推荐）" },
            { value: "single-transactional-only", label: "仅事务通知场景（单专用子域）" },
          ],
        },
        {
          key: "REQUIRE_IDEMPOTENT_SEND_KEY",
          label: "强制事务邮件幂等去重与退信抑制",
          type: "boolean",
          description: "要求发信队列携带业务去重键，并自动屏蔽硬退信（Hard Bounce）与垃圾投诉地址",
          defaultValue: true,
        },
        {
          key: "ENFORCE_DARK_MODE_AND_TEXT_FALLBACK",
          label: "要求所有 HTML 模板附带纯文本版与深色模式适配",
          type: "boolean",
          description: "同时输出 `text/plain` 兜底正文并检查 Apple Mail / Gmail / Outlook 深色模式可读性",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "email-audit",
            label: "事务发信链路、幂等与退信抑制全检",
            description: "审查发信重试重复发送、Webhook 退信/投诉处理、验证码防刷与日志脱敏",
            template:
              "请对以下事务邮件发送链路执行生产级审计：\n1. **幂等与防重发**：重试或并发触发是否可能向同一用户连发多封订单/账单邮件；是否记录发信状态机与唯一 `Idempotency-Key`\n2. **退信与投诉抑制（Suppression List）**：是否消费服务商 Webhook，对 Hard Bounce 与 Spam Complaint 自动停止后续投递以保护域名信誉\n3. **安全与隐私**：登录魔术链接/验证码是否短时效单次有效、且绝不在应用日志明文打印链接或完整邮箱\n待审计发信代码：\n",
          },
          {
            trigger: "spf-dkim",
            label: "SPF / DKIM / DMARC 域名认证与退订合规核查",
            description: "检查 DNS 认证对齐、10 次 SPF lookup 限制、DMARC 渐进上线与 RFC 8058 一键退订",
            template:
              "请核查以下发信域名 DNS 配置（SPF / DKIM / DMARC）与合规邮件头：\n1. **SPF 与 DKIM 对齐**：SPF DNS 查询次数是否 <= 10（防 PermError），DKIM 2048-bit 密钥轮换与 `From` 域对齐是否成立\n2. **DMARC 渐进收紧路径**：`p=none`（`rua` 监控）-> `p=quarantine` -> `p=reject` 的安全切换步骤，及事务/营销子域信誉隔离\n3. **Gmail / Yahoo 批量发信要求**：非强制安全通知是否配齐 `List-Unsubscribe` 与 `List-Unsubscribe-Post: List-Unsubscribe=One-Click`\n当前配置或域名需求：\n",
          },
          {
            trigger: "template-check",
            label: "跨客户端 HTML 邮件模板、深色模式与可达性审查",
            description: "排查 Outlook/Gmail 样式失效、深色模式反色看不清、断链图片与缺失纯文本兜底",
            template:
              "请审查以下 HTML 邮件模板（React Email / MJML / 原始 HTML）：\n1. **客户端兼容性**：避免依赖现代 Flex/Grid/外链样式表，检查关键按钮、600px 主容器与 Outlook MSO 兜底\n2. **深色模式与降级体验**：透明底深色 Logo 在深色模式下是否隐身、图片被拦截时 `alt` 与纯文本 `text/plain` 版本是否仍清晰完成核心动作\n3. **防注入与反垃圾分值**：动态变量是否严格 HTML 转义、预览摘要（preheader）是否得体、文本/图片比例是否健康\n待审查模板代码：\n",
          },
        ],
        skills: [
          {
            id: "email-deliverability-transactional-rules",
            name: "事务邮件送达率、合规与模板工程准则",
            description: "SPF/DKIM/DMARC 对齐与子域隔离、幂等发信与退信抑制、RFC 8058 一键退订及跨客户端深色模式",
            file: "rules/email-deliverability-transactional.md",
            activation: "on-demand",
            keywords: [
              "email deliverability",
              "spf",
              "dkim",
              "dmarc",
              "transactional email",
              "react email",
              "邮件送达率",
              "事务邮件",
              "邮件模板",
              "退信抑制",
            ],
            slashTriggers: ["email-audit", "spf-dkim", "template-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/email-deliverability-transactional.md",
        content: [
          "# 事务邮件送达率、合规与模板工程准则",
          "",
          "## 1. 域名信誉隔离与认证对齐（SPF / DKIM / DMARC）",
          "- **事务邮件与营销邮件必须分域发送**（例如 `auth.example.com` vs `news.example.com`），绝不让一次群发投诉连累登录验证码和账单邮件进垃圾箱。",
          "- **SPF 10 次 DNS 查询红线**：合并或精简 `include:` 防止超过 RFC 7208 上限引发 `PermError`；DKIM 优先 2048-bit 密钥并确保签名域与 `Header From` 对齐；DMARC 从 `p=none` + `rua` 观测起步，确认对齐率达标后再推进 `p=quarantine` -> `p=reject`。",
          "- 凡非纯安全/交易必需的订阅或产品通知，必须同时携带 `List-Unsubscribe` 与 `List-Unsubscribe-Post: List-Unsubscribe=One-Click`（RFC 8058），且退订接口须幂等生效、不要求用户重新登录。",
          "",
          "## 2. 异步幂等发信与退信抑制",
          "- 发信严禁阻塞核心 HTTP 请求：走异步队列投递，每封业务邮件绑定唯一幂等键防止重试连发；对验证码与重置密码邮件按「目标邮箱 + IP + 账号」实施速率限制，防邮件轰炸。",
          "- 必须接入服务商 Webhook，将 **Hard Bounce（永久退信）** 与 **Spam Complaint（垃圾投诉）** 自动写入抑制名单并停止后续发送，严禁反复向无效地址重试拉低域名信誉。",
          "",
          "## 3. 跨客户端模板、深色模式与安全转义",
          "- 始终发送 `multipart/alternative`（同时包含 `text/html` 与可读的 `text/plain` 纯文本版）；所有用户可控变量（用户名、标题）必须做严格 HTML 转义，防止模板注入与钓鱼链接篡改。",
          "- 检查深色模式高对比度（避免黑色透明 PNG Logo 直接贴在透明底上）与图片被客户端默认屏蔽时的 `alt` 兜底，关键链接保留可复制的纯文本降级指引。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "rate-limit-abuse-defense",
      name: "限流策略与反滥用防刷专家",
      version: "1.0.0",
      description:
        "设计高精度分布式限流与反滥用防线：Token Bucket / 滑动窗口 / GCRA 原子实现、多维可信 Key、防爆破防抓取及优雅 429 Retry-After 体验。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["rate-limit", "abuse", "bot-defense", "ddos", "redis", "429", "quota"],
      settingsSchema: [
        {
          key: "RATELIMIT_ALGORITHM_DEFAULT",
          label: "默认分布式限流算法",
          type: "select",
          description: "控制限流架构建议时的默认算法与突发流量容忍度",
          defaultValue: "token-bucket-gcra",
          options: [
            { value: "token-bucket-gcra", label: "Token Bucket / GCRA（允许受控突发，平滑速率）" },
            { value: "sliding-window", label: "滑动窗口计数（语义直观，低内存）" },
            { value: "concurrency-semaphore", label: "并发槽位限制（适合长耗时/LLM/导出接口）" },
          ],
        },
        {
          key: "TRUSTED_PROXY_HEADER_GUARD",
          label: "严禁盲信未校验的 X-Forwarded-For 请求头",
          type: "boolean",
          description: "审查客户端 IP 提取逻辑，防止攻击者伪造请求头绕过 IP 限流",
          defaultValue: true,
        },
        {
          key: "REQUIRE_RETRY_AFTER_HEADERS",
          label: "强制规范返回 429 与 Retry-After / RateLimit 响应头",
          type: "boolean",
          description: "要求限流拒绝响应给出清晰重试秒数与错误码，避免客户端无退避死循环",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ratelimit-design",
            label: "分层限流算法、维度 Key 与 Redis 原子实现设计",
            description: "设计网关/应用分层限流、原子计数与限流组件故障时的 Fail-Open/Fail-Closed 策略",
            template:
              "请为以下 API / 关键入口设计抗高并发、难绕过的**分层限流方案**：\n1. **限流算法与原子性**：在 Token Bucket / GCRA / 滑动窗口 / 并发信号量间选型，给出 Redis Lua 原子操作思路（杜绝读-改-写竞态）\n2. **多维 Key 策略**：区分匿名 IP、登录用户、API Key、租户与高开销端点，避免 NAT 出口误伤正常企业用户\n3. **降级与协议响应**：明确限流存储不可用时该 Fail-Open（普通读）还是 Fail-Closed（登录/发短信/AI 计费），并规范 `429` + `Retry-After` 响应头\n目标系统与流量特征：\n",
          },
          {
            trigger: "bot-defense",
            label: "防凭据撞库、防接口抓取与成本滥用安全审计",
            description: "排查登录爆破、账号枚举、验证码/AI 算力薅羊毛与伪造代理头绕过风险",
            template:
              "请对以下对外接口或认证流程执行**反滥用与防刷审计**：\n1. **认证与高成本入口**：登录、注册、短信/邮件验证码、搜索与 LLM 生成接口是否存在爆破、枚举或算力掏空风险\n2. **绕过路径排查**：检查 `X-Forwarded-For` 伪造、大小写/空格变体账号、并发竞态超领及换 IP 分布式撞库\n3. **分级摩擦措施**：按风险递增实施延迟、账号维度限速、锁定冷却与安全审计告警，尽量减少对正常用户的无谓打扰\n待审计接口与代码：\n",
          },
          {
            trigger: "quota-guard",
            label: "多级配额、突发预算与优雅 429 客户端退避审查",
            description: "区分瞬时限速与周期配额、设计按权重扣费及客户端指数退避体验",
            template:
              "请审查并完善以下速率限制与周期配额（Quota）机制：\n1. **速率限流 vs 周期配额解耦**：防瞬时打垮服务的 RPS 限速与按日/按月资源额度分离，支持按请求成本（Token/批量条数）加权扣减\n2. **优雅 429 契约**：统一返回 `429 Too Many Requests`、`Retry-After`、`RateLimit-*` 与可读中文提示\n3. **客户端友好退避**：给出 SDK / 前端尊重 `Retry-After` + Jitter 退避、暂停轮询与展示倒计时的建议\n待审查代码：\n",
          },
        ],
        skills: [
          {
            id: "rate-limit-abuse-defense-rules",
            name: "分布式限流与反滥用防刷工程准则",
            description: "原子限流算法、可信代理 IP 提取、多维防绕过策略、成本接口保护及优雅 429 Retry-After 契约",
            file: "rules/rate-limit-abuse-defense.md",
            activation: "on-demand",
            keywords: [
              "rate limit",
              "token bucket",
              "sliding window",
              "429 retry-after",
              "bot defense",
              "brute force",
              "接口限流",
              "防刷",
              "防爆破",
              "配额保护",
            ],
            slashTriggers: ["ratelimit-design", "bot-defense", "quota-guard"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/rate-limit-abuse-defense.md",
        content: [
          "# 分布式限流与反滥用防刷工程准则",
          "",
          "## 1. 算法原子性与分层降级策略",
          "- **杜绝非原子读改写**：分布式限流计数（Redis）必须采用单次原子 Lua 脚本或原子指令，防止并发请求瞬间击穿阈值；对导出、搜索、AI 推理等重接口叠加**并发槽位限制**与成本加权扣减。",
          "- **按业务风险决定 Fail-Open / Fail-Closed**：限流存储短暂故障时，普通只读页面可 Fail-Open + 本地兜底令牌桶防雪崩；但登录爆破、短信/邮件发送、计费 AI 端点应 Fail-Closed 或降级严格本地限速，绝不裸奔。",
          "",
          "## 2. 防绕过 Key 设计与反滥用纵深",
          "- **绝不盲信客户端请求头**：开启「严禁盲信未校验的 X-Forwarded-For 请求头」时，仅在显式配置受信任反向代理跳数（`trust proxy`）后提取真实源 IP，防止攻击者每次请求随机伪造 `X-Forwarded-For` 轻松绕过限流。",
          "- **多维度叠加**：登录与找回密码必须同时按「归一化账号标识（防爆破单账号）」+「源 IP / 网段（防撞库）」+「设备/会话」组合限速；同时消除「用户不存在 vs 密码错误」的响应文案与耗时差异，防止账号枚举。",
          "- 注意企业 NAT 共享公网 IP 场景：已认证请求优先按 `tenantId + userId / apiKey` 限流，避免误伤整栋办公楼正常用户。",
          "",
          "## 3. 优雅 429 响应与客户端退避契约",
          "- 限流拒绝统一返回 HTTP `429 Too Many Requests`，附带准确的 `Retry-After`（秒数）与标准 `RateLimit-Limit` / `RateLimit-Remaining` / `RateLimit-Reset` 响应头，并在错误体给出清晰错误码与恢复指引。",
          "- 客户端收到 `429` 时必须尊重 `Retry-After` 并加入随机 Jitter 退避，绝不原地高频重试放大雪崩。",
        ].join("\n"),
      },
    ],
  },
];
