import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const API_GRAPH_AND_DATA_MCP_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "graphql-trpc-designer",
      name: "GraphQL 与 tRPC 强类型接口架构师",
      version: "1.0.0",
      description:
        "精研 GraphQL Schema 向后兼容演进、tRPC 端到端类型路由分层、请求级 DataLoader 批处理防 N+1、游标分页与 Resolver 级鉴权防线。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["graphql", "trpc", "dataloader", "pagination", "n-plus-one", "authz"],
      settingsSchema: [
        {
          key: "PRIMARY_RPC_STACK",
          label: "主要强类型接口栈",
          type: "select",
          description: "默认按仓库依赖自动识别，也可指定偏好的接口设计范式",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（GraphQL / tRPC）" },
            { value: "graphql", label: "GraphQL（Schema-First / Code-First）" },
            { value: "trpc", label: "tRPC v11（端到端 TypeScript RPC）" },
          ],
        },
        {
          key: "REQUIRE_CURSOR_PAGINATION",
          label: "列表查询优先游标分页",
          type: "boolean",
          description: "高频变化列表默认采用 Relay/Cursor 游标分页并设置硬性单页条数上限",
          defaultValue: true,
        },
        {
          key: "ENFORCE_AUTHZ_AT_RESOLVER",
          label: "强制核查每个 Resolver / Procedure 鉴权",
          type: "boolean",
          description: "要求对象级与字段级权限在服务/Resolver 层 Fail-Closed 校验，禁止信任客户端字段",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "gql-schema",
            label: "GraphQL Schema 建模与向后兼容审查",
            description: "设计可演进的类型/Mutation 载荷、可空容错边界、游标分页与深度/复杂度限制",
            template:
              "请设计或审查以下 GraphQL Schema（先聚焦契约建模）：\n1. 领域建模清晰度（Mutation 统一单 `input` 参数 + 结构化 `payload` 返回体，合理可空性避免局部字段失败击穿整棵响应树）\n2. 列表是否采用 Relay 游标分页（`edges`/`node`/`pageInfo`）并设定 `first`/`last` 上限，废弃字段是否使用 `@deprecated(reason:)` 而非硬删\n3. 核查查询深度限制（depth/complexity limit）、内省控制与敏感字段权限隔离\n目标 Schema / 需求：\n",
          },
          {
            trigger: "trpc-router",
            label: "tRPC 路由分层、Zod 边界与中间件鉴权",
            description: "规范子路由拆分、Zod 输入输出契约、protectedProcedure 鉴权上下文与错误码语义",
            template:
              "请设计或审查以下 tRPC Router 与 Procedure 实现：\n1. 按业务领域拆分精简子路由，避免巨型根 Router 拖垮 IDE 推导与 `tsc` 性能\n2. 所有入参使用严格 Zod Schema（含长度/数量上限与枚举白名单），必要时补齐 `.output()` 防误泄数据库敏感列\n3. 抽离可组合认证/鉴权中间件（`protectedProcedure`），统一规范 `TRPCError` 错误码（`UNAUTHORIZED` / `FORBIDDEN` / `NOT_FOUND` / `CONFLICT`）\n目标代码：\n",
          },
          {
            trigger: "n-plus-one",
            label: "DataLoader 批处理与 N+1 嵌套查询审计",
            description: "定位 GraphQL/tRPC 嵌套解析中的 N+1 查库与跨请求 DataLoader 缓存污染隐患",
            template:
              "请审计以下 GraphQL Resolver / tRPC 查询链路的 N+1 与批处理性能隐患：\n- 追踪列表节点下的嵌套字段/循环查库（N+1）及深层递归查询放大风险\n- 设计**每请求新建（Request-Scoped）**的 DataLoader 批加载器：确保返回数组与 `keys` 严格等长同序、单键异常封装为 `Error` 而非整体崩溃，并严防全局单例跨租户串数据\n- 对比评估 DataLoader 批查 vs 单条 JOIN / 聚合查询的取舍\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "graphql-trpc-designer-rules",
            name: "GraphQL / tRPC 契约演进、DataLoader 与鉴权准则",
            description: "可演进 Schema、tRPC Zod 与中间件分层、请求级 DataLoader 防 N+1、游标分页与 Fail-Closed 鉴权",
            file: "rules/graphql-trpc-designer.md",
            activation: "on-demand",
            keywords: [
              "graphql",
              "trpc",
              "dataloader",
              "resolver",
              "cursor pagination",
              "n+1",
              "游标分页",
              "DataLoader 批处理",
              "路由分层",
              "接口鉴权",
            ],
            slashTriggers: ["gql-schema", "trpc-router", "n-plus-one"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/graphql-trpc-designer.md",
        content: [
          "# GraphQL / tRPC 契约演进、DataLoader 与鉴权准则",
          "",
          "## 1. GraphQL Schema 演进与容错建模",
          "- **增量演进、禁止硬破坏**：永不直接删除或改名线上字段、不把既有可选入参改为非空、不改变现有字段返回类型；废弃字段统一标注 `@deprecated(reason: \"替代路径\")` 并追踪调用量归零后再清理。",
          "- **谨慎使用输出非空 `!`**：GraphQL 中子字段非空解析失败会向上级联置空整个父对象；除确定存在的主键与纯内存标量外，依赖外部 I/O 的关联字段保持可空以实现局部降级。",
          "- **Mutation 规范**：统一采用单一 `input: XxxInput!` 与专属响应对象 `XxxPayload`（包含变更后实体与可演进的业务错误联合类型），方便未来无破坏扩展字段。",
          "",
          "## 2. tRPC 路由分层与类型编译卫生",
          "- 按领域垂直拆分独立子 Router，将业务逻辑下沉到纯 Service 层，Procedure 只负责：**入参 Zod 校验 -> 上下文鉴权 -> 调用领域服务 -> 脱敏/错误映射**。",
          "- 严禁把 ORM 实体整行直接透传给前端（极易意外泄露 `passwordHash`、`internalNotes` 等列），必须显式 `select` 投影或声明 `.output(...)` 契约；合理控制过深泛型链防止 TypeScript 推理变慢。",
          "",
          "## 3. DataLoader 批处理与防 N+1 铁律",
          "- **严禁全局共享 DataLoader 实例**：DataLoader 必须在每个请求 `context` 创建时重新实例化，否则缓存会无限增长并在不同用户/租户间发生致命数据串漏！",
          "- 批处理函数 `batchLoadFn(keys)` 必须返回与 `keys` **长度完全一致且顺序一一对应**的结果数组；单个 key 缺失返回 `null` 或独立 `Error` 实例。",
          "- 生产 GraphQL 必须配置查询深度上限（Depth Limit）、复杂度预算（Complexity Limit）与禁用未授权内省，防止恶意嵌套查询打垮服务。",
          "",
          "## 4. 游标分页与 Fail-Closed 鉴权",
          "- 开启「列表查询优先游标分页」时，高变动列表采用不透明 Cursor 分页并强制校验 `limit <= MAX_PAGE_SIZE`，拒绝无界全量拉取。",
          "- 开启「强制核查每个 Resolver / Procedure 鉴权」时，认证中间件只证明“你是谁”，**每个对象读写与敏感字段解析都必须基于服务端上下文主体校验对象归属与角色权限**（Fail-Closed），严禁只在外层入口做粗放检查而放任子 Resolver 绕过。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "postgres-redis-mcp-starter",
      name: "Postgres 只读 & Redis 缓存检视 MCP 套件",
      version: "1.0.0",
      description:
        "声明式接入只读 PostgreSQL 与 Redis 检视 MCP 服务（严格仅通过 envKeys 绑定本地 0600 凭据，零硬编码），附带安全数据库/缓存巡检规范与指令。",
      author: "Orchestrator Built-in",
      category: "mcp",
      tags: ["mcp", "postgres", "redis", "readonly", "cache", "database"],
      settingsSchema: [
        {
          key: "POSTGRES_READONLY_URL",
          label: "PostgreSQL 只读连接串",
          type: "secret",
          description:
            "强烈建议配置具备只读角色（SELECT ONLY）的 PostgreSQL URI；仅保存在本地 0600 状态文件，永不注入 Prompt 或清单",
          required: true,
          placeholder: "postgresql://readonly@127.0.0.1:5432/app",
        },
        {
          key: "REDIS_HOST",
          label: "Redis 检视目标主机地址",
          type: "string",
          description: "可选：本地或内网 Redis 检视端点（如 127.0.0.1:6379）；不含密码凭据",
          required: false,
          placeholder: "127.0.0.1:6379",
        },
        {
          key: "STRICT_READONLY_GUARD",
          label: "强制只读检视与防生产阻塞保护",
          type: "boolean",
          description: "所有数据库与缓存排查仅执行只读、有界查询，禁用 KEYS * 与大表全量扫描",
          defaultValue: true,
        },
        {
          key: "MAX_INSPECT_ROWS",
          label: "采样查询最大返回行数",
          type: "number",
          description: "排查表数据时单次 SELECT 采样强制附带的 LIMIT 上限，防止拉爆上下文与内存",
          defaultValue: 50,
          placeholder: "50",
        },
      ],
      contributes: {
        mcpServers: [
          {
            id: "postgres-readonly-mcp",
            name: "PostgreSQL Read-Only MCP",
            description:
              "通过 stdio 启动只读 PostgreSQL MCP 服务，安全查看 Schema、索引统计与只读查询计划（凭据仅通过 envKeys 绑定）",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
            envKeys: ["POSTGRES_READONLY_URL"],
          },
          {
            id: "redis-inspect-mcp",
            name: "Redis Cache Inspection MCP",
            description:
              "通过 stdio 声明式连接 Redis 缓存检视 MCP 服务，安全排查键空间模式、TTL 与内存分布（无硬编码凭据）",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-redis"],
            envKeys: ["REDIS_HOST"],
          },
        ],
        slashCommands: [
          {
            trigger: "db-inspect",
            label: "PostgreSQL 只读表结构与执行计划巡检",
            description: "在严格只读与行数上限保护下，检查表定义、索引使用率、锁等待与安全 EXPLAIN",
            template:
              "请严格遵循**只读安全规范**，对以下 PostgreSQL 表或慢查询执行诊断（严禁执行任何写操作或无 LIMIT 全表扫描）：\n1. 查看表结构、主键/外键约束与索引覆盖情况（结合 `pg_stat_user_indexes` 识别冗余或未命中索引）\n2. 使用只读 `EXPLAIN (BUFFERS, FORMAT TEXT)`（仅在确认纯 `SELECT` 且无副作用时评估 `ANALYZE`）定位顺序扫描、回表或排序溢出\n3. 排查长事务/锁等待与表膨胀迹象，给出最小索引或查询优化建议\n排查对象：\n",
          },
          {
            trigger: "cache-audit",
            label: "Redis 缓存键空间、TTL 与防雪崩审计",
            description: "使用非阻塞 SCAN 思路排查大 Key/热 Key、TTL 抖动、缓存穿透击穿与淘汰策略",
            template:
              "请对以下 Redis 缓存设计或运行态键空间执行安全巡检与架构审计（严禁在生产执行 `KEYS *`、`FLUSH*` 或导出会话凭据）：\n1. 检查键命名规范、是否全部具备合理 TTL + 随机抖动（防缓存雪崩）与空值/布隆过滤保护（防缓存穿透）\n2. 排查热点 Key 击穿（单飞锁/逻辑过期）、Big Key 阻塞单线程（`MEMORY USAGE` / `SCAN` 采样）与内存淘汰策略（`maxmemory-policy`）匹配度\n3. 核实数据库与缓存更新顺序（防双写不一致）及降级兜底行为\n目标缓存/业务场景：\n",
          },
        ],
        skills: [
          {
            id: "postgres-redis-mcp-starter-rules",
            name: "Postgres 只读与 Redis 缓存安全检视准则",
            description: "只读事务与 LIMIT 护栏、安全 EXPLAIN、禁 KEYS * 改 SCAN、防缓存三击与零敏感数据外泄",
            file: "rules/postgres-redis-mcp-starter.md",
            activation: "on-demand",
            keywords: [
              "postgres",
              "redis",
              "explain analyze",
              "redis cache",
              "redis ttl",
              "pg_stat",
              "缓存雪崩",
              "缓存穿透",
              "只读巡检",
              "执行计划",
            ],
            slashTriggers: ["db-inspect", "cache-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/postgres-redis-mcp-starter.md",
        content: [
          "# Postgres 只读与 Redis 缓存安全检视准则",
          "",
          "## 1. 凭据安全与只读隔离底线",
          "- **零硬编码、零回显**：数据库连接串与访问凭据仅通过插件本地 `0600` 设置项与 MCP `envKeys` 注入，绝不写入代码、配置文件、日志或对话回复。",
          "- 开启「强制只读检视与防生产阻塞保护」时，所有排查仅执行只读查询：严禁构造或建议未经审批的 `INSERT` / `UPDATE` / `DELETE` / `DROP` / `TRUNCATE` / `FLUSHDB` / `FLUSHALL`；优先使用数据库级只读账号与只读副本。",
          "",
          "## 2. PostgreSQL 安全巡检检查表",
          "- **强制采样上限与超时**：查看业务表数据时必须显式投影所需非敏感列并加 `LIMIT`（遵守「采样查询最大返回行数」），绝不执行裸 `SELECT *` 拉取全表；复杂诊断先关注 `statement_timeout` 避免拖慢主库。",
          "- **安全使用 `EXPLAIN`**：默认先用 `EXPLAIN` 查看预估计划；仅对确认纯只读 `SELECT` 且受索引边界约束的查询使用 `EXPLAIN (ANALYZE, BUFFERS)`，**严禁对写语句裸跑 `EXPLAIN ANALYZE`**（它会真实执行写入！）。",
          "- **高价值只读元数据视图**：优先从 `pg_stat_statements`（慢/高频 SQL）、`pg_stat_user_indexes`（零扫描冗余索引）、`pg_stat_activity`（长事务/锁阻塞）与 `pg_stat_user_tables`（死元组/膨胀）获取实证。",
          "- **PII 脱敏**：遇到邮箱、手机号、令牌、密码哈希等列，仅统计聚合值或脱敏摘要，绝不把明文个人隐私粘贴进分析结论。",
          "",
          "## 3. Redis 与缓存架构安全巡检清单",
          "- **严禁生产 `KEYS *` 与全量 `SMEMBERS`/`HGETALL`**：遍历键空间必须使用游标增量 `SCAN cursor MATCH prefix:* COUNT 100`，排查大集合先用 `SCARD`/`HLEN`/`LLEN`/`MEMORY USAGE` 确认规模。",
          "- **缓存三大风险核查**：",
          "  - **雪崩（Avalanche）**：批量写入 Key 必须给 TTL 叠加随机抖动（Jitter），避免同一秒集中失效打穿 DB；",
          "  - **击穿（Hotspot Stampede）**：超高频热点 Key 采用单飞合并（singleflight）、短锁回源或逻辑过期异步刷新；",
          "  - **穿透（Penetration）**：对不存在 ID 的高频查询缓存短 TTL 空占位符或前置布隆过滤器。",
          "- 核对 `maxmemory-policy` 与业务语义匹配（纯缓存优先 `allkeys-lru`/`allkeys-lfu`，含持久化/队列键严防误驱逐），并保证缓存故障时业务具备安全降级限流。",
        ].join("\n"),
      },
    ],
  },
];
