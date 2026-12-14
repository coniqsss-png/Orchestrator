import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const REDIS_AND_AUDIT_LEDGER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "redis-caching-patterns-pro",
      name: "内存键值数据建模、分布式锁与热键专家",
      version: "1.0.0",
      description:
        "深耕 Redis / Valkey 高并发数据建模与分布式原语：精细数据结构选型（Hash/ZSet/Streams/Bitmap）、Lua 原子脚本、带 Fencing Token 的分布式锁及热键/大键治理。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["valkey", "redlock", "fencing-token", "lua-script", "hotkey", "zset"],
      settingsSchema: [
        {
          key: "LOCK_CORRECTNESS_TIER",
          label: "分布式锁正确性要求级别",
          type: "select",
          description: "区分“防重复计算的效率锁”与“强一致防资金/数据损坏的正确性锁”",
          defaultValue: "fencing-token-for-critical",
          options: [
            { value: "fencing-token-for-critical", label: "关键写入强制单调 Fencing Token / 数据库条件锁（推荐）" },
            { value: "efficiency-best-effort", label: "普通防重计算（SET NX PX + 令牌校验 Lua 释放）" },
          ],
        },
        {
          key: "REQUIRE_ATOMIC_LUA_FOR_MULTI_STEP",
          label: "多步读改写强制收敛为单次原子 Lua 脚本",
          type: "boolean",
          description: "消除 GET + 判断 + SET 之间的并发竞态，并核查 Cluster Hash Tag 槽位对齐",
          defaultValue: true,
        },
        {
          key: "ENFORCE_TTL_AND_KEY_BOUNDING",
          label: "强制全键 TTL 抖动与大集合体积上限",
          type: "boolean",
          description: "防止无界 Hash/List/ZSet 演变为阻塞单线程的 Big Key",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "redis-design",
            label: "内存键值数据结构选型、原子脚本与 Cluster 槽位设计",
            description: "在 Hash/ZSet/Streams/HyperLogLog 间选型，确保键前缀、Hash Tag 与 Lua 原子性",
            template:
              "请为以下高并发场景设计高效、低内存、无竞态的 **Redis / Valkey 数据结构与操作契约**：\n1. **数据结构与编码优化**：在 String / Hash / ZSet / Streams / Bitmap / HyperLogLog 间给出最优解，估算单条与总量内存占用\n2. **原子性与 Cluster 兼容**：将多步读-改-写收敛为原子 Lua 脚本（所有键经 `KEYS[]` 传入），多键原子操作使用 `{hash_tag}` 对齐同一槽位\n3. **TTL 与淘汰策略**：配置带随机抖动的过期时间及匹配业务的 `maxmemory-policy`\n业务读写模式与数据规模：\n",
          },
          {
            trigger: "lock-audit",
            label: "分布式锁安全性、续期与 Fencing Token 深度审计",
            description: "排查误删他人锁、GC 停顿锁过期并发写入、主从异步复制丢锁等经典致命陷阱",
            template:
              "请深度审计以下分布式锁实现是否存在并发安全漏洞：\n1. **加锁与释放原子性**：是否使用 `SET key uniqueToken NX PX ttl` 加锁，并用原子 Lua 脚本比对 `uniqueToken` 后才 `DEL`（严禁直接 `DEL` 误删他人锁）\n2. **锁过期与 Fencing Token**：如果持有者发生 GC 停顿或网络卡顿导致锁提前过期，下游数据库写入是否靠单调递增 Fencing Token 或版本条件更新（CAS）兜底\n3. **效率锁 vs 正确性锁**：清晰指出该场景是否应直接使用数据库唯一约束 / 乐观锁替代内存锁\n待审计锁代码：\n",
          },
          {
            trigger: "hotkey-fix",
            label: "热键（Hot Key）与大键（Big Key）定位与无痛拆分",
            description: "设计热点键多级本地缓存/分片副本、大集合分桶拆分及非阻塞 UNLINK 清理方案",
            template:
              "请为以下热键（Hot Key）或大键（Big Key）瓶颈制定**不停机治理方案**：\n1. **热键打散**：评估短 TTL 进程内本地缓存（带 Singleflight 回源）、随机后缀读写分片与读副本分流\n2. **大键拆分与安全删除**：将超万级成员的 Hash/Set/ZSet 按时间或哈希分桶拆分，历史大键使用 `UNLINK`（异步回收）或 `HSCAN`/`ZSCAN` 分批清理，严禁 `DEL` / `HGETALL` 阻塞主线程\n3. **Pipeline 与连接池**：合并零碎往返请求并限制单批 Pipeline 大小防内存飙升\n热点或大键现象：\n",
          },
        ],
        skills: [
          {
            id: "redis-caching-patterns-pro-rules",
            name: "高并发内存键值建模、分布式锁与热键治理准则",
            description: "数据结构与内存选型、Lua 原子脚本与 Cluster Hash Tag、Fencing Token 锁正确性及热键/大键非阻塞治理",
            file: "rules/redis-caching-patterns-pro.md",
            activation: "on-demand",
            keywords: [
              "valkey",
              "redlock",
              "fencing token",
              "lua atomic",
              "hotkey mitigation",
              "sorted set",
              "分布式锁",
              "热键治理",
              "大键拆分",
              "原子脚本",
            ],
            slashTriggers: ["redis-design", "lock-audit", "hotkey-fix"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/redis-caching-patterns-pro.md",
        content: [
          "# 高并发内存键值建模、分布式锁与热键治理准则",
          "",
          "## 1. 数据结构精准选型与 Cluster 槽位纪律",
          "- **用对数据结构，内存与延迟同时降一个数量级**：排行榜/延迟队列用 `ZSet`、对象多字段高频部分更新用 `Hash`、海量去重统计用 `HyperLogLog`、活跃标记用 `Bitmap`、消费组事件流用 `Streams`；避免把几百 KB 大 JSON 塞进单个 `String` 反复整串覆盖。",
          "- **多步读改写一律原子化**：禁止应用层 `GET` 后再 `SET` 留下并发竞态；封装为 Lua 脚本（所有键名必须通过 `KEYS[]` 传参而非脚本内硬拼），在 Cluster 模式下用 `{entityId}` Hash Tag 确保多键落在同一槽位，同时严禁在 Lua 中写 `O(N)` 扫描阻塞单线程。",
          "",
          "## 2. 分布式锁底线：分清效率锁与正确性锁",
          "- **加锁必须单指令原子**（`SET key token NX PX ms`），**解锁必须 Lua 校验 token 匹配再删**，杜绝 A 客户端锁超时后误删 B 客户端的锁。",
          "- **内存锁不能单靠 TTL 保证强一致正确性**：进程停顿或主从异步故障切换都会打破互斥！涉及扣款、库存或状态机推进的关键写入，必须配合单调递增 **Fencing Token** 或数据库条件更新/唯一索引做最终仲裁。",
          "",
          "## 3. 热键（Hot Key）与大键（Big Key）无痛治理",
          "- 严禁对超大集合执行 `HGETALL`/`SMEMBERS`/`LRANGE 0 -1` 或同步 `DEL`；所有大集合必须按时间/哈希分桶控制单键元素上限，淘汰清理一律用 `UNLINK` 或分批 `SCAN` 删除。",
          "- 面对超高 QPS 热点键，优先在应用层叠加极短 TTL（如 1–5s）本地缓存 + Singleflight 合并回源，或采用多副本后缀分片打散单分片 CPU 热点。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "audit-log-compliance-ledger",
      name: "企业级防篡改审计日志与权限台账专家",
      version: "1.0.0",
      description:
        "构筑经得起 SOC2 / ISO27001 核验的企业级审计日志体系：不可变追加台账、哈希链防篡改、代操作（Impersonation）双主体归因、RBAC 变更留痕与冷热分层归档。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["audit-log", "tamper-evident", "hash-chain", "impersonation", "rbac", "compliance"],
      settingsSchema: [
        {
          key: "AUDIT_INTEGRITY_MODE",
          label: "审计台账完整性保护级别",
          type: "select",
          description: "控制审计记录防篡改与归档校验的技术强度",
          defaultValue: "append-only-hash-chain",
          options: [
            { value: "append-only-hash-chain", label: "只追加库权限 + 按租户/分区哈希链校验（推荐）" },
            { value: "worm-archive", label: "只追加 + 定时同步 WORM（Object Lock）防删归档" },
          ],
        },
        {
          key: "REQUIRE_IMPERSONATION_ATTRIBUTION",
          label: "强制记录真实操作人与被代管主体双归因",
          type: "boolean",
          description: "客服/管理员代操作时必须同时记录 actorId 与 onBehalfOf/impersonatorId",
          defaultValue: true,
        },
        {
          key: "REDACT_AUDIT_SECRETS",
          label: "严禁审计差异（Before/After）落盘明文密钥与敏感凭据",
          type: "boolean",
          description: "审计变更 diff 必须脱敏密码、Token、完整银行卡号与私钥字段",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "audit-trail",
            label: "企业级审计日志 Schema、双主体归因与写入链路设计",
            description: "设计标准化 Who/What/When/Where/Result/Diff 模型与防丢失写入边界",
            template:
              "请为以下企业级系统设计高可靠、可检索的**审计日志（Audit Trail）架构**：\n1. **标准事件模型**：`eventId`、UTC 精确时间、`tenantId`、双主体归因（`actorId`/`actorType`/`impersonatorId`）、标准化动作码（`resource.verb`）、目标对象、脱敏前后快照（`before`/`after`）、结果与 `requestId`/来源 IP\n2. **可靠性边界**：区分高危安全变更（同事务 Outbox 保证不丢）与高频只读访问（异步批量落盘防拖慢主链路）\n3. **分区与检索**：按月分区 + 冷热归档 + 合规导出流式接口设计\n目标业务与高敏动作清单：\n",
          },
          {
            trigger: "tamper-check",
            label: "审计台账防篡改、权限最小化与哈希链验证审查",
            description: "核查数据库只追加权限、应用账号无 UPDATE/DELETE 能力、哈希链与 WORM 归档校验",
            template:
              "请审查以下审计日志存储与归档方案的**防篡改（Tamper-Evident）强度**：\n1. **最小数据库权限**：业务应用账号是否仅拥有 `INSERT`/`SELECT`，彻底剥夺对审计表的 `UPDATE`/`DELETE`/`TRUNCATE` 权限\n2. **防篡改证明**：设计按分区/序列号的确定性规范化 JSON + SHA-256 哈希链（或外部 WORM Object Lock 周期锚定）及独立离线验真脚本\n3. **时间与顺序可信**：使用服务端单调序列与受控 UTC 时钟，绝不信任客户端传来的时间戳\n当前审计存储架构：\n",
          },
          {
            trigger: "rbac-matrix",
            label: "权限变更审计、最小权限矩阵与敏感操作留痕审查",
            description: "梳理角色授权、API Key 签发、导出下载与代操作等必审事件，消灭审计盲区",
            template:
              "请围绕**权限治理与高敏动作可追溯性**审查以下系统：\n1. **必审高危事件清单**：登录/MFA 变更、角色/权限授予与回收、API Key/Webhook 创建、批量数据导出、账单变更与管理员代登录（Impersonation）\n2. **权限矩阵审查**：检查是否存在隐式超管旁路、越权修改他人租户角色或未留痕的后台直连脚本\n3. **敏感字段脱敏**：确保 `before`/`after` 变更对比清晰可见谁改了什么，同时绝对不把新旧密钥或密码原文写入审计表\n待审查权限模块：\n",
          },
        ],
        skills: [
          {
            id: "audit-log-compliance-ledger-rules",
            name: "企业级防篡改审计台账与权限留痕准则",
            description: "只追加与哈希链防篡改、双主体代操作归因、脱敏 Before/After 差异与高危事件零盲区规范",
            file: "rules/audit-log-compliance-ledger.md",
            activation: "on-demand",
            keywords: [
              "audit trail",
              "hash chain",
              "tamper evident",
              "impersonation log",
              "append only",
              "compliance evidence",
              "审计日志",
              "防篡改链",
              "操作留痕",
              "权限变更记录",
            ],
            slashTriggers: ["audit-trail", "tamper-check", "rbac-matrix"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/audit-log-compliance-ledger.md",
        content: [
          "# 企业级防篡改审计台账与权限留痕准则",
          "",
          "## 1. 审计事件结构化六要素与双主体归因",
          "- 审计日志面向安全取证与客户合规，**绝不是混在普通调试文本里的 `console.log`**！每条记录必须结构化包含：**Who（操作主体）、On-Behalf-Of（代管归因）、What（规范化 `resource.action` 与对象 ID）、When（服务端 UTC 时间）、Where（租户、来源 IP、UA、TraceId）与 Outcome（成功/拒绝原因 + 脱敏 `before`/`after` 变更摘要）**。",
          "- 开启「强制记录真实操作人与被代管主体双归因」时，任何客服/运维代操作或 API Token 调用必须同时记录真实操作人身份与目标账号，禁止伪装成普通用户操作掩盖痕迹。",
          "",
          "## 2. 不可变存储、哈希链防篡改与零密钥落盘",
          "- **只追加权限隔离**：业务应用写入审计表仅授予 `INSERT`/`SELECT`，从数据库角色层剥夺 `UPDATE`/`DELETE`；高合规场景叠加按分区序列号的确定性 SHA-256 哈希链，并定期将只读摘要归档至 WORM（Object Lock）存储以抵御内部提权篡改。",
          "- **绝不把明文秘密写进审计 Diff**：字段级 `before`/`after` 必须经过显式脱敏白名单，密码、API Secret、私有令牌只记“已轮换/已更新”，永不落盘明文。",
          "",
          "## 3. 高敏事件零盲区与冷热分层",
          "- 凡涉及认证与 MFA 变更、角色与权限调整、密钥签发、租户设置修改及批量数据导出的动作，必须与业务状态同事务落盘审计事件（或事务 Outbox），绝不因异步队列丢弃造成合规断档。",
          "- 审计表按时间分区并提前规划租户级保留周期与流式导出能力，避免单表膨胀拖慢核心交易库。",
        ].join("\n"),
      },
    ],
  },
];
