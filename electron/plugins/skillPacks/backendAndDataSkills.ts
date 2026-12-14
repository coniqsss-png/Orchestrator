import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const BACKEND_AND_DATA_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "api-contract-architect",
      name: "API 与 IPC 契约架构师",
      version: "1.0.0",
      description:
        "规范 REST / RPC / Electron IPC 跨边界契约设计，强化运行时校验、结构化错误语义、写操作幂等性与向后兼容演进。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["api", "ipc", "contract", "schema", "idempotency", "compatibility"],
      settingsSchema: [
        {
          key: "API_STYLE",
          label: "目标接口协议风格",
          type: "select",
          description: "默认按仓库现有架构自适应，也可指定主要契约规范",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动适配项目现有协议" },
            { value: "rest-json", label: "RESTful JSON API" },
            { value: "electron-ipc", label: "Electron IPC / Preload 桥接" },
            { value: "rpc-typed", label: "强类型 RPC (tRPC / gRPC)" },
          ],
        },
        {
          key: "STRICT_BACKWARD_COMPAT",
          label: "强制保持向后兼容",
          type: "boolean",
          description: "优先采用增量可选扩展，禁止无过渡期破坏既有接口形状与持久化契约",
          defaultValue: true,
        },
        {
          key: "REQUIRE_IDEMPOTENCY",
          label: "写接口强制审查幂等性",
          type: "boolean",
          description: "所有创建、状态流转与异步任务提交必须明确防重与重试语义",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "api-design",
            label: "REST / RPC 接口契约设计",
            description: "设计资源路径、请求响应 Schema、分页、幂等键、错误码与限额边界",
            template:
              "请为以下业务能力设计清晰、向后兼容的 API 契约（先不直接改代码）：\n1. 接口路径/方法与请求/响应 TypeScript Schema\n2. 边界校验规则（必填项、长度/数量上限、枚举白名单）\n3. 幂等性策略、分页方式与结构化错误码表\n4. 演进兼容性与测试要点\n需求说明：\n",
          },
          {
            trigger: "ipc-contract",
            label: "Electron IPC 跨进程契约审查",
            description: "核查 shared 类型、preload 白名单、main 运行时入参校验与错误封装",
            template:
              "请审查以下 Electron IPC 通道的端到端契约（shared / preload / main / renderer）：\n- 检查 `preload` 是否只暴露最小具名白名单方法，是否存在过度透传\n- 核查 `ipcMain.handle` 入口是否做了完整运行时校验、路径/权限边界校验与安全错误脱敏\n- 确认返回结构与事件推送状态快照保持一致\n目标模块：\n",
          },
          {
            trigger: "compat-check",
            label: "契约向后兼容性核查",
            description: "识别字段删除/改名、类型收窄、枚举不兼容与旧持久化数据读取风险",
            template:
              "请对以下接口或数据结构改动执行向后兼容性核查：\n1. 列出所有破坏性或半破坏性变更（删除字段、类型收窄、新增必填参数、语义变化）\n2. 评估对旧客户端、已缓存状态或旧版持久化文件的影响\n3. 给出无痛增量过渡方案（Expand/Default/Fallback）\n改动范围：\n",
          },
        ],
        skills: [
          {
            id: "api-contract-architect-rules",
            name: "API 与 IPC 跨边界契约工程准则",
            description: "契约优先、零信任入参校验、结构化错误、幂等防重与增量兼容规范",
            file: "rules/api-contract-architect.md",
            activation: "on-demand",
            keywords: [
              "openapi",
              "rest api",
              "ipc contract",
              "api idempotency",
              "backward compat",
              "接口契约",
              "接口幂等",
              "向后兼容",
              "接口错误码",
              "入参校验",
            ],
            slashTriggers: ["api-design", "ipc-contract", "compat-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/api-contract-architect.md",
        content: [
          "# API 与 IPC 跨边界契约工程准则",
          "",
          "## 1. 契约优先与单一事实源",
          "- 所有跨进程/跨服务接口（HTTP、RPC、Electron IPC、插件协议）先在共享契约模块（如 `shared/`、OpenAPI/Schema）定义清晰请求与响应类型，再分别实现提供方与消费方，杜绝两边各自手写漂移类型。",
          "- 接口命名保持一致的动宾或资源语义，明确同步查询与带副作用写操作的边界。",
          "",
          "## 2. 边界零信任：运行时校验清单",
          "- TypeScript 类型在运行时会被擦除！凡跨网络、跨 Electron IPC、跨文件/环境变量进入主进程或服务端的参数，必须在入口做显式运行时校验：",
          "  - 校验原始类型、有限数值（`Number.isFinite`）、字符串长度上限、数组条数上限与枚举白名单；",
          "  - 过滤或拒绝原型污染键名（`__proto__`、`constructor`、`prototype`）；",
          "  - 涉及路径、工作区或资源 ID 时，服务端必须重新核验归属与权限边界，绝不轻信前端传来的路径或角色标志。",
          "",
          "## 3. 结构化错误与安全脱敏",
          "- 返回可判别的联合结构（如 `{ ok: true, ... } | { ok: false, error, code? }`）或规范 HTTP 状态码（区分 `400/422` 入参错、`401/403` 鉴权错、`404` 不存在、`409` 状态冲突、`429/503` 可重试过载）。",
          "- 错误信息面向调用方给出可执行指引，绝不向外部透出内部堆栈、敏感绝对路径、SQL 原文或密钥值。",
          "",
          "## 4. 幂等性、分页与载荷限额",
          "- 开启「写接口强制审查幂等性」时，所有创建、扣减、状态跃迁与异步派发接口都必须明确幂等机制（`Idempotency-Key`、唯一业务键、乐观锁版本号或状态机前置校验），防止超时重试产生重复副作用。",
          "- 列表查询必须具备显式分页（高频变更优先游标分页）与单页上限；批量操作与流式载荷必须设定字节和条数上限。",
          "",
          "## 5. 向后兼容演进规则",
          "- 开启「强制保持向后兼容」时遵守三不原则：不直接删除/改名既有响应字段、不把既有可选入参收窄为必填、不改变旧枚举值的既有语义；读取旧持久化数据须优雅补默认值。",
          "- 涉及协议形态、版本演进策略或破坏性切换窗口抉择时，先用 `ask-user` 提问卡片与用户对齐方案。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "database-migration-guard",
      name: "数据库建模与安全迁移护卫",
      version: "1.0.0",
      description:
        "护航生产级表结构建模、索引设计与零停机 Expand-and-Contract 数据迁移，规避长锁表、N+1 查询与不可逆数据损失。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["database", "sql", "migration", "indexing", "postgres", "sqlite"],
      settingsSchema: [
        {
          key: "DB_ENGINE",
          label: "目标数据库引擎",
          type: "select",
          description: "按目标数据库给出精准的锁级别、索引与 DDL 语法建议",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别项目数据库" },
            { value: "postgresql", label: "PostgreSQL" },
            { value: "mysql", label: "MySQL / MariaDB" },
            { value: "sqlite", label: "SQLite / LibSQL" },
          ],
        },
        {
          key: "ZERO_DOWNTIME_REQUIRED",
          label: "要求零停机安全迁移",
          type: "boolean",
          description: "默认要求新旧应用双版本兼容、避免长表锁并提供安全回滚路径",
          defaultValue: true,
        },
        {
          key: "REQUIRE_EXPLAIN_PLAN",
          label: "查询调优核对执行计划",
          type: "boolean",
          description: "分析慢查询或新增索引前，先评估选择性、索引前缀与回表代价",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "schema-review",
            label: "数据表建模与约束审查",
            description: "核查主键类型、外键级联、精度类型、唯一约束、软删除与索引设计",
            template:
              "请审查以下数据库 Schema / 模型定义，重点核查：\n1. 主键、外键、唯一约束与级联删除是否可能引发数据孤岛或级联雪崩\n2. 字段类型选择（金额精度、UTC 时间戳、状态枚举、JSONB/大文本拆分）\n3. 索引是否覆盖核心查询且无冗余前缀写放大\n待审查 Schema：\n",
          },
          {
            trigger: "zero-downtime-migration",
            label: "零停机 Expand-and-Contract 迁移方案",
            description: "把高危 DDL 拆解为安全多阶段迁移、分批回填与锁超时保护方案",
            template:
              "请为以下数据结构变更设计生产级零停机迁移方案（Expand -> Backfill -> Switch -> Contract）：\n- 明确每一阶段的 SQL / 迁移脚本、锁级别风险与 `lock_timeout` 防护\n- 给出大表分批幂等回填策略与每一阶段失败时的最小安全回滚方式\n变更目标：\n",
          },
          {
            trigger: "query-optimize",
            label: "慢查询与 N+1 性能诊断",
            description: "识别 ORM N+1 查询、索引失效、深分页扫描与批量写入锁竞争",
            template:
              "请诊断以下 SQL / ORM 数据访问代码的性能隐患：\n1. 定位 N+1 循环查询、无界全表扫描、深 `OFFSET` 分页与隐式类型转换\n2. 给出最优联合索引列顺序（等值在前、范围/排序在后）及预期扫描方式\n3. 评估索引增加对写入吞吐与存储的权衡\n目标查询/代码：\n",
          },
        ],
        skills: [
          {
            id: "database-migration-guard-rules",
            name: "数据库建模与零停机安全迁移准则",
            description: "Expand-and-Contract 分步迁移、锁安全清单、索引启发式与防 N+1 规范",
            file: "rules/database-migration-guard.md",
            activation: "on-demand",
            keywords: [
              "schema migration",
              "ddl",
              "sql index",
              "postgresql",
              "sqlite",
              "mysql",
              "数据库迁移",
              "零停机迁移",
              "慢查询",
              "数据库表结构",
            ],
            slashTriggers: ["schema-review", "zero-downtime-migration", "query-optimize"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/database-migration-guard.md",
        content: [
          "# 数据库建模与零停机安全迁移准则",
          "",
          "## 1. Expand-and-Contract 零停机迁移四步法",
          "- 开启「要求零停机安全迁移」时，任何上线中的 Schema 改动必须兼容“旧版代码 + 新版表结构”并行期：",
          "  1. **Expand（扩展）**：只新增可空列、新表或并发索引；应用代码兼容读写或双写。",
          "  2. **Backfill（分批回填）**：按主键区间小批次（如 1k–5k 行/批）幂等回填并限流，严禁单事务全表 `UPDATE` 撑爆 WAL/Undo 或长时间持锁。",
          "  3. **Switch（切换）**：发布代码切至新列/新表读取并核对一致性。",
          "  4. **Contract（收缩）**：在独立后续发布中再施加 `NOT NULL` 或清理废弃旧列/旧表。",
          "",
          "## 2. 高危 DDL 锁风险核查表",
          "- **绝对警惕**：线上大表禁止直接 `DROP COLUMN`、`RENAME COLUMN`、修改列类型触发全表重写，或在默认事务内阻塞建索引。",
          "- **PostgreSQL**：大表建索引使用 `CREATE INDEX CONCURRENTLY`（事务外执行）；添加 `CHECK` / 外键先用 `NOT VALID` 再单独 `VALIDATE CONSTRAINT`；所有迁移脚本设置 `lock_timeout`（如 `2s`）避免锁等待队列阻塞线上全部读写。",
          "- **MySQL**：核查 DDL 是否支持 `ALGORITHM=INPLACE, LOCK=NONE`，大表变更评估 `gh-ost` 等在线工具。",
          "- **SQLite**：开启 WAL 与合理 `busy_timeout`，注意表重建迁移时的写锁窗口及 `PRAGMA foreign_keys` 约束一致性。",
          "",
          "## 3. 索引与查询优化启发式",
          "- **联合索引顺序**：等值匹配列在前、范围/排序列在后、区分度高的列靠前；优先考虑覆盖索引减少回表，同时删除被更长索引完全覆盖的冗余前缀索引。",
          "- **常见索引失效反模式**：在索引列上包裹函数或算术表达式、字段与入参隐式类型转换、前导通配符 `LIKE '%x'`、大偏移量 `OFFSET`（改用游标 Keyset Pagination）。",
          "- **杜绝 N+1**：严禁在 `for`/`map` 循环内逐条查库，改用 `IN` 批量加载、JOIN 聚合或 DataLoader；大批量写入按分片合并为 batch upsert。",
          "",
          "## 4. 建模防坑准则",
          "- 金额/精确度量严禁使用 `FLOAT/DOUBLE`（用整数最小单位或 `DECIMAL/NUMERIC`）；时间统一存 UTC（`TIMESTAMPTZ` 或统一 epoch 毫秒）；软删除表配合唯一业务键时使用部分唯一索引（Partial Unique Index）避免删后无法重建。",
          "- 当停机窗口、历史数据归档策略或分表边界存在业务权衡时，用 `ask-user` 卡片请用户确认。",
        ].join("\n"),
      },
    ],
  },
];
