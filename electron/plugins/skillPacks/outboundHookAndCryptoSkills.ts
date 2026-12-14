import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const OUTBOUND_HOOK_AND_CRYPTO_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "webhook-outbound-dispatcher",
      name: "出站 Webhook 投递平台与防 SSRF 专家",
      version: "1.0.0",
      description:
        "设计企业级对外事件投递系统（Outbound Hooks）：时间戳 HMAC-SHA256 双密钥平滑轮换、严格出网防 SSRF/DNS 重绑定、单端点隔离队列退避及投递审计重放机制。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["outbound-webhook", "hmac", "ssrf-egress", "retry-queue", "dispatch", "delivery-log"],
      settingsSchema: [
        {
          key: "ENFORCE_EGRESS_SSRF_FIREWALL",
          label: "出站投递强制校验解析 IP 防 SSRF 与 DNS 重绑定",
          type: "boolean",
          description: "拦截客户填报内网/回环/云元数据（169.254.169.254）地址与 302 跳转逃逸",
          defaultValue: true,
        },
        {
          key: "SIGNATURE_ROTATION_MODE",
          label: "签名密钥轮换策略",
          type: "select",
          description: "设计客户侧无停机更换签名密钥的默认响应头契约",
          defaultValue: "dual-secret-window",
          options: [
            { value: "dual-secret-window", label: "24h 双密钥并存签名头（零停机轮换，推荐）" },
            { value: "single-active-secret", label: "单密钥立即替换（仅限内部可信集成）" },
          ],
        },
        {
          key: "DISABLE_REDIRECT_FOLLOWING",
          label: "出站投递严禁自动跟随 HTTP 3xx 重定向",
          type: "boolean",
          description: "将 3xx 视为投递失败或重定向拒收，彻底阻断跳转至内网的 SSRF 绕过",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "outbound-hook",
            label: "出站事件投递平台架构与隔离调度设计",
            description: "设计按客户端点隔离的异步队列、防慢消费者拖垮全局与投递日志重放体验",
            template:
              "请为以下开放平台/SaaS 设计高可靠、高安全的**出站事件投递系统（Outbound Hooks Dispatcher）**：\n1. **租户与端点隔离**：单个客户慢端点（超时/500）绝不能阻塞其他客户的投递队列；严格限制单请求超时（如 5–10s）与响应体截断上限\n2. **出网 SSRF 纵深防御**：仅允许 HTTPS，连接前校验真实解析 IP 拒绝私网/回环/云元数据，禁用 3xx 自动跟随\n3. **可观测与自助重放**：保留可检索的投递记录、失败原因摘要与幂等单条/区间重放能力，连续多日失败自动熔断禁用并邮件通知客户\n业务事件规模与要求：\n",
          },
          {
            trigger: "hook-signing",
            label: "HMAC-SHA256 防重放签名规范与双密钥无痛轮换",
            description: "设计时间戳绑定签名头、原始字节校验文档与 24 小时双密钥平滑切换机制",
            template:
              "请设计或审查以下**出站回调签名与密钥轮换方案**：\n1. **防重放签名构造**：将 `timestamp` + `.` + `rawBody` 作为 HMAC-SHA256 输入，配合唯一 `deliveryId` 与 5 分钟时间窗容差\n2. **零停机双密钥轮换**：支持在过渡窗内同时在签名头附带新旧两把密钥的签名（`v1=sigNew,v1=sigOld`），让客户无痛切换而不丢事件\n3. **客户接入 SDK / 验签示例**：写出常量时间比较（`timingSafeEqual`）的标准验签示例，避免客户踩坑\n当前协议草案：\n",
          },
          {
            trigger: "hook-retry",
            label: "出站投递重试退避、熔断降级与死信通知审查",
            description: "区分 2xx/4xx/429/5xx 处置语义、带抖动指数退避与端点健康度自动熔断",
            template:
              "请审查以下出站回调的重试与熔断策略：\n1. **状态码精确分流**：2xx 判成功；3xx 禁跟随防 SSRF；429 尊重 `Retry-After`；5xx/超时走指数退避 + Jitter（如 10s -> 1m -> 5m -> 30m -> 2h）；410 Gone 直接标记失效\n2. **端点级熔断与半开探测**：对持续不可达端点降频隔离，连续失败超过阈值自动暂停并向租户管理员发送告警\n3. **事件幂等**：每次重试保持相同 `eventId` / `deliveryId`，确保客户侧去重安全\n待审查重试代码：\n",
          },
        ],
        skills: [
          {
            id: "webhook-outbound-dispatcher-rules",
            name: "出站事件投递平台与防 SSRF 工程准则",
            description: "出网防 SSRF/DNS 重绑定与禁 3xx、HMAC 时间戳双密钥轮换、单端点隔离退避与健康熔断规范",
            file: "rules/webhook-outbound-dispatcher.md",
            activation: "on-demand",
            keywords: [
              "outbound hooks",
              "hmac signature",
              "delivery log",
              "endpoint circuit",
              "callback firewall",
              "event dispatch",
              "出站回调",
              "签名轮换",
              "回调投递",
              "出网隔离",
            ],
            slashTriggers: ["outbound-hook", "hook-signing", "hook-retry"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/webhook-outbound-dispatcher.md",
        content: [
          "# 出站事件投递平台与防 SSRF 工程准则",
          "",
          "## 1. 出网防 SSRF 是第一安全红线",
          "- 用户可自由填写回调 URL 意味着**服务器端主动替不可信用户输入发起 HTTP 请求**！必须落实四层防护：① 仅允许 `https://`（本地开发显式白名单除外）；② 在底层 socket 连接前校验真实解析 IP，彻底封禁 `127.0.0.0/8`、RFC-1918 私网、`169.254.169.254` 云元数据、IPv6 `::1`/`fc00::/7`/`fe80::/10` 及 IPv4-mapped IPv6（防 DNS 重绑定）；③ **禁用 3xx 自动重定向**；④ 对目标响应体设硬性字节上限（如 16 KiB）并立刻关闭流，防恶意 tarpit 内存打爆。",
          "",
          "## 2. 防重放签名与双密钥无痛轮换",
          "- 签名必须覆盖 `timestamp + \".\" + rawPayloadBytes`（使用 HMAC-SHA256），响应头附带唯一 `eventId` 与 `deliveryId` 方便接收方幂等去重与 5 分钟防重放窗口校验。",
          "- 支持**双密钥过渡期**（轮换时在签名头同时下发新旧签名，过期后自动撤销旧密钥），绝不强迫客户在“漏事件”与“全站停机换密钥”之间二选一。",
          "",
          "## 3. 单端点隔离调度与健康熔断",
          "- **防止单个坏客户拖垮全平台**：按端点设置并发上限、短连接超时（5–10s）与独立退避队列；区分 429（尊重上限内 `Retry-After`）、5xx（指数退避 + 全抖动）与长期失效端点（自动暂停投递并触发管理员告警，同时保留可自助重放的投递审计日志）。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "cryptography-secrets-kms-pro",
      name: "应用密码学、信封加密与密钥轮换审计师",
      version: "1.0.0",
      description:
        "严守现代应用密码学安全基线：消灭 AES-GCM Nonce 重用、ECB 模式与弱密码哈希，落地 Argon2id、常量时间比较、带版本前缀的信封加密（DEK/KEK）与零停机密钥轮换。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["cryptography", "aes-gcm", "argon2id", "envelope-encryption", "key-rotation", "csprng"],
      settingsSchema: [
        {
          key: "PASSWORD_HASH_ALGORITHM",
          label: "用户密码哈希推荐算法",
          type: "select",
          description: "审查认证存储时强制要求的抗暴力破解内存困难哈希算法",
          defaultValue: "argon2id",
          options: [
            { value: "argon2id", label: "Argon2id（OWASP 首选）" },
            { value: "scrypt", label: "scrypt（Node.js 内置零外部依赖）" },
          ],
        },
        {
          key: "REQUIRE_KEY_VERSION_PREFIX",
          label: "所有密文必须携带 keyVersion 与算法版本元数据",
          type: "boolean",
          description: "确保未来更换主密钥或升级加密算法时可无缝平滑解密与后台渐进重加密",
          defaultValue: true,
        },
        {
          key: "ENFORCE_CONSTANT_TIME_COMPARE",
          label: "所有令牌/签名/哈希比对强制常量时间比较",
          type: "boolean",
          description: "严禁使用 === 比较 HMAC、API Key 摘要或邀请令牌，杜绝时序侧信道攻击",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "crypto-audit",
            label: "应用密码学实现、随机数与哈希安全深度审计",
            description: "揪出 AES-GCM IV 复用、ECB/无认证 CBC、Math.random、弱哈希与非恒定时间比较",
            template:
              "请对以下加密、签名、密码哈希或令牌生成代码执行**零妥协密码学安全审计**：\n1. **对称加密与认证**：是否采用 AEAD（AES-256-GCM / ChaCha20-Poly1305）、每次加密是否由 CSPRNG 生成唯一 96-bit Nonce（严禁固定/复用 IV）、是否校验 AuthTag 并绑定 AAD（如 `tenantId`/`recordId` 防密文跨行调包）\n2. **密码与随机源**：用户密码是否用 Argon2id/scrypt（严禁 MD5/SHA-256/无盐哈希）；令牌/验证码是否用 `crypto.randomBytes` 而非 `Math.random()`\n3. **时序侧信道**：HMAC/API Key 哈希比对是否采用 `crypto.timingSafeEqual`（先校验等长缓冲）\n待审计代码：\n",
          },
          {
            trigger: "secret-rotate",
            label: "零停机密钥与凭据轮换方案设计",
            description: "设计签发/验签双密钥窗、带 kid/版本前缀密文与自动化轮换演练步骤",
            template:
              "请为以下密钥（JWT 签名密钥 / Webhook 签名密钥 / 数据加密主密钥 / API Secret）设计**零停机轮换与应急吊销方案**：\n1. **多版本共存契约**：通过 `kid` 或密文前缀标识密钥版本——写入永远用最新 Active 密钥，读取兼容 `[Active, Previous]` 窗口\n2. **平滑切换与清理**：上线新密钥 -> 切换签发 -> 等待旧令牌过期或后台渐进重加密 -> 吊销旧密钥并审计零残留\n3. **泄露应急路径**：区分常规轮换与疑似泄露时的立即吊销止血流程\n待设计密钥场景：\n",
          },
          {
            trigger: "envelope-enc",
            label: "数据库敏感字段信封加密（DEK / KEK）与盲索引设计",
            description: "设计主密钥托管、数据密钥信封封装、AAD 绑定防替换与可检索加密策略",
            template:
              "请为以下敏感数据存储需求设计生产级**信封加密（Envelope Encryption）架构**：\n1. **DEK / KEK 分层**：云托管主密钥（KEK）仅用于加解密数据密钥（DEK），本地高性能用 DEK + AES-256-GCM 加密业务字段，降低外网调用延迟与主密钥暴露面\n2. **防密文调包（AAD）**：将 `tenantId + entityId + fieldName` 绑入 AAD，防止攻击者将 A 租户密文复制到 B 租户解密\n3. **精确检索需求**：如需按邮箱/手机号精确查询，设计独立密钥 HMAC 盲索引（Blind Index）并说明隐私权衡\n目标字段与合规需求：\n",
          },
        ],
        skills: [
          {
            id: "cryptography-secrets-kms-pro-rules",
            name: "应用密码学、信封加密与密钥轮换工程准则",
            description: "AEAD 与唯一 Nonce、AAD 防密文调包、Argon2id 与 CSPRNG、常量时间比较及带版本信封加密轮换",
            file: "rules/cryptography-secrets-kms-pro.md",
            activation: "on-demand",
            keywords: [
              "aes-gcm",
              "argon2id",
              "envelope encryption",
              "timingsafeequal",
              "key rotation",
              "csprng",
              "信封加密",
              "密钥轮换",
              "密码哈希",
              "常量时间比较",
            ],
            slashTriggers: ["crypto-audit", "secret-rotate", "envelope-enc"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/cryptography-secrets-kms-pro.md",
        content: [
          "# 应用密码学、信封加密与密钥轮换工程准则",
          "",
          "## 1. 绝不自造密码原语，严守现代 AEAD 基线",
          "- **对称加密一律使用 AEAD**（AES-256-GCM 或 XChaCha20-Poly1305），严禁使用 ECB 模式或不带认证标签的裸 CBC（易受 Padding Oracle 攻击）。",
          "- **Nonce/IV 永不复用**：AES-256-GCM 同一密钥下哪怕仅复用一次 96-bit Nonce 即可直接导致明文与认证密钥彻底崩塌！每次加密必须由系统 CSPRNG（如 `crypto.randomBytes(12)`）新生成随机 Nonce，并将 `tenantId`/`recordId`/`fieldName` 写入 **AAD** 防止数据库行间密文调包。",
          "- 严禁使用 `Math.random()` 生成令牌、重置码或盐值；密码存储一律使用 **Argon2id**（或 scrypt），绝不允许 MD5/SHA-1/快速 SHA-256 直接存用户密码。",
          "",
          "## 2. 常量时间比较与零日志泄密",
          "- 任何签名、API Key 摘要、CSRF Token 与重置口令的校验**必须采用常量时间比较**（如 `crypto.timingSafeEqual`，长度不同时先安全分支或先对双方做固定长度 HMAC），杜绝 `===` 时序侧信道。",
          "- 明文密钥、DEK、盐值与解密后敏感字段严禁进入异常栈、指标标签或调试日志。",
          "",
          "## 3. 信封加密与带版本前缀的零停机轮换",
          "- 所有落盘密文必须自带结构化版本头（如 `v1:<keyId>:<nonce>:<ciphertext>:<tag>`），采用 DEK/KEK 信封加密分层隔离主密钥。",
          "- 轮换始终走双版本过渡：先加载新密钥参与解密 -> 切换新写入使用新密钥 -> 后台分批重加密历史数据 -> 确认旧版本读计数归零后安全退役旧密钥。",
        ].join("\n"),
      },
    ],
  },
];
