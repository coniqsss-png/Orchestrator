import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const SQLITE_AND_DESIGN_SYSTEM_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "sqlite-embedded-local-pro",
      name: "嵌入式本地库 WAL 调优与 FTS5 搜索专家",
      version: "1.0.0",
      description:
        "专攻桌面端（Electron）与单机高并发 SQLite / LibSQL 生产实战：WAL 模式与 busy_timeout 防 SQLITE_BUSY、BEGIN IMMEDIATE 写锁纪律、FTS5 全文索引及在线安全热备。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["wal", "fts5", "better-sqlite3", "libsql", "embedded-db", "backup"],
      settingsSchema: [
        {
          key: "SQLITE_CONCURRENCY_PROFILE",
          label: "嵌入式库默认并发调优基线",
          type: "select",
          description: "控制 PRAGMA 组合与读写连接拆分建议的默认场景",
          defaultValue: "wal-normal-single-writer",
          options: [
            { value: "wal-normal-single-writer", label: "WAL + synchronous=NORMAL + 单写队列（高吞吐推荐）" },
            { value: "wal-full-durability", label: "WAL + synchronous=FULL（极致断电防丢）" },
          ],
        },
        {
          key: "ENFORCE_FOREIGN_KEYS_AND_STRICT",
          label: "每个连接初始化强制开启 foreign_keys=ON 与 STRICT 表",
          type: "boolean",
          description: "防范 SQLite 默认不校验外键与动态弱类型静默存入非法值",
          defaultValue: true,
        },
        {
          key: "SAFE_ONLINE_BACKUP_ONLY",
          label: "严禁直接 cp 活跃 WAL 数据库文件，强制 VACUUM INTO / Backup API",
          type: "boolean",
          description: "避免热拷贝漏掉 -wal/-shm 日志造成备份损坏或事务撕裂",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "sqlite-audit",
            label: "嵌入式数据库 PRAGMA、事务锁与损坏防护全检",
            description: "排查 SQLITE_BUSY、忘记 foreign_keys=ON、事务包裹缺失与不安全文件复制",
            template:
              "请对以下嵌入式 SQLite / LibSQL / `better-sqlite3` 数据层代码执行生产级审计：\n1. **必选连接 PRAGMA**：检查是否逐连接开启 `journal_mode=WAL`、`busy_timeout=5000`、`foreign_keys=ON`、`synchronous=NORMAL` 与合理 `cache_size`/`temp_store`\n2. **防 `SQLITE_BUSY` 写锁死锁**：需要读后写的事务是否使用 `BEGIN IMMEDIATE`（杜绝默认 `DEFERRED` 事务升级写锁时直接忽略 `busy_timeout` 抛错）\n3. **批量写与安全备份**：循环插入是否合入显式事务、备份是否用 `VACUUM INTO` / Backup API 而非直接复制 `.db` 文件\n待审计代码：\n",
          },
          {
            trigger: "wal-tuning",
            label: "WAL 检查点膨胀、并发读写与单写队列调优",
            description: "定位 -wal 文件无限增长、长只读事务阻塞 Checkpoint 与读写连接池拆分优化",
            template:
              "请诊断并优化以下嵌入式本地库的 **WAL 与读写并发性能**：\n1. **WAL 膨胀治理**：排查长生命周期只读游标或未释放 Statement 阻止 WAL Checkpoint 回收的问题，制定合理的 `wal_autocheckpoint` 与空闲期 `PRAGMA wal_checkpoint(TRUNCATE)` 策略\n2. **读写隔离**：评估单写连接（或序列化写队列）+ 只读连接并发读，防止写事务饥饿\n3. **慢查询与 `STRICT` 表**：核查复合覆盖索引、`EXPLAIN QUERY PLAN` 与 `INTEGER PRIMARY KEY` 行号优化\n当前读写模式与代码：\n",
          },
          {
            trigger: "fts5-search",
            label: "FTS5 本地全文搜索、中文分词与外部内容同步设计",
            description: "设计高性能 FTS5 外部内容表、触发器增量同步、BM25 排序与防查询语法注入",
            template:
              "请为以下本地搜索需求设计高速、防注入的 **FTS5 全文检索方案**：\n1. **表设计与同步**：使用外部内容表（`content='...'`）避免正文双份存储膨胀，并配齐 `INSERT`/`UPDATE`/`DELETE` 触发器保持 FTS 索引严格一致\n2. **中文与前缀检索**：根据场景选型 `trigram` / `unicode61` 或应用层分词，配合 `bm25()` 权重与 `snippet()` 高亮\n3. **安全转义查询词**：严格转义用户输入中的 FTS5 操作符（`\"`、`*`、`NEAR`、`OR`、`NOT`、`-`），防止用户输入连字符直接抛语法错\n搜索对象与表结构：\n",
          },
        ],
        skills: [
          {
            id: "sqlite-embedded-local-pro-rules",
            name: "嵌入式本地库 WAL 调优与 FTS5 工程准则",
            description: "WAL+busy_timeout+BEGIN IMMEDIATE 防锁错、foreign_keys/STRICT 约束、安全热备及 FTS5 防注入检索",
            file: "rules/sqlite-embedded-local-pro.md",
            activation: "on-demand",
            keywords: [
              "wal mode",
              "fts5",
              "better-sqlite3",
              "busy_timeout",
              "libsql",
              "vacuum into",
              "本地数据库",
              "全文索引",
              "写入锁争用",
              "嵌入式库",
            ],
            slashTriggers: ["sqlite-audit", "wal-tuning", "fts5-search"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/sqlite-embedded-local-pro.md",
        content: [
          "# 嵌入式本地库 WAL 调优与 FTS5 工程准则",
          "",
          "## 1. 连接初始化黄金 PRAGMA 与写锁铁律",
          "- 每个新打开的数据库连接必须显式执行基础基线：`PRAGMA journal_mode = WAL;`、`PRAGMA busy_timeout = 5000;`、`PRAGMA foreign_keys = ON;`（注意 `foreign_keys` 是**连接级**而非库级，漏开会导致外键形同虚设！）、`PRAGMA synchronous = NORMAL;`。",
          "- **杜绝 `DEFERRED` 事务升级死锁**：任何可能执行写入的事务必须用 **`BEGIN IMMEDIATE`**，避免两个并发 `DEFERRED` 事务同时尝试从读锁升级为写锁时无视 `busy_timeout` 直接抛出 `SQLITE_BUSY`。",
          "- 批量写入一律包裹进单个显式事务（配合预处理 Prepared Statement），否则每条语句触发一次磁盘 fsync，吞吐暴跌两个数量级；同时避免把大 Blob 二进制塞进高频扫描主表。",
          "",
          "## 2. WAL 膨胀与在线热备防损坏",
          "- **绝不对运行中的 WAL 数据库直接执行文件复制（`fs.copyFile` / `cp`）**：缺失 `-wal`/`-shm` 或拷贝中途发生 Checkpoint 会产生损坏备份；在线备份一律使用 `VACUUM INTO 'backup.db'` 或官方 Backup API。",
          "- 严禁打开只读事务/未关闭游标长时间挂起，否则 WAL 无法回收导致 `-wal` 文件膨胀至数 GB；应用退出前显式关闭 Statement 与连接。",
          "",
          "## 3. FTS5 全文搜索与查询防注入",
          "- 大文本检索优先采用 FTS5 外部内容表（`content='table', content_rowid='id'`）+ 触发器同步，节省一倍存储。",
          "- **永远不要把用户原始输入直接拼进 `MATCH ?`**：连字符（`foo-bar`）、引号或 `OR`/`NEAR` 会被当成 FTS5 语法导致报错或非预期查询，必须按词元安全加引号转义。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "design-system-token-architect",
      name: "多主题设计系统与无头组件库架构师",
      version: "1.0.0",
      description:
        "构建跨品牌、可演进的设计系统与基础组件库：三层 W3C DTCG 令牌架构（Primitive → Semantic → Component）、复合/无头组件 API、受控非受控双模式与平滑弃用演进。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["design-system", "dtcg", "headless-ui", "component-api", "compound-components", "radix"],
      settingsSchema: [
        {
          key: "TOKEN_ARCHITECTURE_TIERS",
          label: "设计令牌分层架构规范",
          type: "select",
          description: "控制设计令牌命名体系与多品牌/深浅色切换约束",
          defaultValue: "three-tier-semantic",
          options: [
            { value: "three-tier-semantic", label: "三层令牌（Primitive → Semantic → Component，推荐）" },
            { value: "two-tier-lean", label: "轻量两层（Primitive → Semantic，适合中小产品）" },
          ],
        },
        {
          key: "PREFER_COMPOSITION_OVER_PROP_EXPLOSION",
          label: "优先组合式子组件（Compound / Slot）而非布尔 Prop 爆炸",
          type: "boolean",
          description: "审查基础组件 API，避免出现 25 个互相冲突的 boolean / renderXxx props",
          defaultValue: true,
        },
        {
          key: "REQUIRE_REF_AND_CLASSNAME_FORWARDING",
          label: "所有基础原语强制透传 ref、className 与原生 HTML/ARIA 属性",
          type: "boolean",
          description: "确保组件库可组合、可测试且不阻断焦点管理与无障碍标注",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "token-arch",
            label: "三层 W3C DTCG 设计令牌与多主题切换架构设计",
            description: "划清原始色阶、语义用途与组件覆盖层，消灭硬编码色值与深浅色失调",
            template:
              "请为以下产品或组件库设计清晰可扩展的**分层设计令牌（Design Token）架构**：\n1. **严格分层**：Primitive（色板/字号刻度）-> Semantic（`surface`/`text-muted`/`border-subtle`/`accent-solid`）-> Component 覆盖层；组件代码严禁直接引用裸色阶\n2. **多主题与高对比度**：通过 CSS 变量作用域切换 Light / Dark / 品牌主题，保持对比度不变量\n3. **命名与演进**：采用 W3C DTCG 风格稳定语义命名（按用途而非颜色名命名，如 `status-danger` 而非 `red-500`）\n当前主题与样式现状：\n",
          },
          {
            trigger: "component-api",
            label: "基础组件 API 评审：消灭 Prop 爆炸与受控状态陷阱",
            description: "用组合式子组件、asChild/Slot 与 useControllableState 打造经久耐用的组件契约",
            template:
              "请对以下基础组件（Button / Dialog / Select / Tabs / Popover 等）的对外 API 执行架构评审：\n1. **组合胜于配置**：把臃肿的 `headerIcon`/`showFooter`/`extraActions` 拆为清晰可组合的 Compound Components（如 `Dialog.Root/Trigger/Content/Title`）\n2. **受控与非受控双支持**：同时支持 `value`/`onValueChange` 与 `defaultValue`（单一真相源，防模式切换告警）\n3. **逃生舱与类型安全**：透传原生元素属性、`ref` 与安全 `className` 合并，使用可判别联合收敛互斥 Prop\n待评审组件代码：\n",
          },
          {
            trigger: "a11y-primitives",
            label: "无头交互原语（Headless Primitives）焦点、浮层与键盘架构",
            description: "设计无样式交互原语的 Roving Tabindex、Focus Trap、Portal 层叠与受控关闭契约",
            template:
              "请设计或审查以下**无头交互原语（Headless UI Primitive）**的底层行为契约：\n1. **键盘与焦点**：Roving Tabindex / Typeahead 搜索 / 弹窗 Focus Trap 与关闭后精确焦点归还（Focus Restore）\n2. **浮层与嵌套关闭**：Portal 定位、嵌套 Popover/Dialog 按 `Esc` 仅关闭最顶层、外部点击与滚动锁定安全释放\n3. **包体与 Tree-Shaking**：确保按需导入零副作用（`sideEffects: false`），避免引入单个按钮拉进整套组件库\n目标组件原语：\n",
          },
        ],
        skills: [
          {
            id: "design-system-token-architect-rules",
            name: "多主题设计系统与无头组件库架构准则",
            description: "三层语义令牌防硬编码、组合式 Compound/Slot API 遏制 Prop 爆炸、受控非受控双模式与无头原语规范",
            file: "rules/design-system-token-architect.md",
            activation: "on-demand",
            keywords: [
              "dtcg tokens",
              "headless ui",
              "aschild",
              "compound component",
              "radix primitives",
              "polymorphic prop",
              "组件库架构",
              "无头组件",
              "三层令牌",
              "组件接口设计",
            ],
            slashTriggers: ["token-arch", "component-api", "a11y-primitives"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/design-system-token-architect.md",
        content: [
          "# 多主题设计系统与无头组件库架构准则",
          "",
          "## 1. 三层设计令牌纪律：按语义命名，不按外观命名",
          "- **严格区分三层**：Primitive（原始刻度如 `slate-900`）仅作为内部调色板；组件代码只能消费 Semantic 令牌（如 `--bg-surface`、`--fg-muted`、`--border-focus`、`--status-danger`）；极少数特殊组件才定义 Component 级覆盖变量。",
          "- 主题切换（浅色/深色/多品牌）只在 Semantic 层重映射变量值，确保**零条件判断代码即可全局换肤**且不破坏无障碍对比度。",
          "",
          "## 2. 组合优于布尔 Prop 爆炸",
          "- 一旦一个通用组件积累超过 10 个展示类 `showXxx`/`renderXxx` props，立刻说明抽象走偏！优先采用 **Compound Components（复合子组件）** 与 `asChild`/Slot 组合，让调用方自由排布内部结构而无需反复改组件源码。",
          "- 交互状态组件必须干净支持**受控（`value` + `onChange`）与非受控（`defaultValue`）**双模式，并始终透传 `ref`、`className` 与全部原生 HTML/ARIA 属性；互斥 props 用 TypeScript 可判别联合在编译期拦截非法组合。",
          "",
          "## 3. 无头原语与零副作用演进",
          "- 把复杂交互（Focus Trap、焦点归还、嵌套 `Esc` 栈、Roving Tabindex、IME 守卫）下沉到无样式 Headless 原语中集中测试，视觉层保持薄且易替换。",
          "- 组件库发布坚守 `sideEffects: false` 可 Tree-Shake 边界，废弃旧 API 时提供 `@deprecated` 注释、兼容期过渡与清晰迁移指引，绝不静默破坏业务消费方。",
        ].join("\n"),
      },
    ],
  },
];
