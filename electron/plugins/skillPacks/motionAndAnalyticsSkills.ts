import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const MOTION_AND_ANALYTICS_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "css-motion-microinteraction",
      name: "CSS 动效微交互与主题 Token 匠人",
      version: "1.0.0",
      description:
        "坚持仅动画化 GPU 合成属性、强制兼容 prefers-reduced-motion、以克制微交互反馈操作状态，并构建深浅色一致的语义主题 Token。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["css", "motion", "animation", "microinteraction", "tokens", "theming"],
      settingsSchema: [
        {
          key: "MOTION_BUDGET_PROFILE",
          label: "动效时长与克制基调",
          type: "select",
          description: "设定微交互过渡曲线与时长区间，避免拖沓迟滞或喧宾夺主",
          defaultValue: "crisp",
          options: [
            { value: "crisp", label: "干脆克制（120–200ms，工作台推荐）" },
            { value: "expressive", label: "柔和富有层次（180–280ms）" },
            { value: "instant", label: "极简瞬态（仅 100ms 内轻淡过渡）" },
          ],
        },
        {
          key: "COMPOSITOR_ONLY_STRICT",
          label: "严格限定仅合成层 GPU 属性动画",
          type: "boolean",
          description: "拦截对 width/height/top/left/margin/box-shadow 等触发布局重排或重绘的过渡动画",
          defaultValue: true,
        },
        {
          key: "ENFORCE_REDUCED_MOTION",
          label: "强制提供 prefers-reduced-motion 降级",
          type: "boolean",
          description: "每处位移/缩放动效必须配对减弱动效降级，尊重系统无障碍设置",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "motion-audit",
            label: "CSS 动效性能与合成层审计",
            description: "排查触发布局回流的动画属性、缺失 reduced-motion、滥用 will-change 与过渡中断抖动",
            template:
              "请对以下样式与组件动效执行性能与克制度审计：\n1. 标出动画化了非合成属性（`width`/`height`/`top`/`left`/`padding`/`border-width`/`box-shadow`/`transition: all`）的位置并改写为 `transform` / `opacity`\n2. 检查是否完整兼容 `@media (prefers-reduced-motion: reduce)` / `motion-reduce:*` 以及是否滥用常驻 `will-change` 导致显存膨胀\n3. 核查高频操作（弹窗开合、菜单切换、hover）是否存在过长动画阻塞或中途打断闪烁\n目标代码：\n",
          },
          {
            trigger: "micro-ux",
            label: "微交互反馈与状态过渡打磨",
            description: "为按钮按压、复制成功、列表展开、弹层进出与异步状态补齐克制直觉的微反馈",
            template:
              "请为以下交互场景设计克制、顺手且零干扰的微交互反馈：\n- 明确每个状态跃迁（idle -> hover -> active -> loading -> success/error）的视觉与轻动效反馈\n- 严格控制时长（入场 `ease-out` 150–200ms、退场 `ease-in` 100–150ms），保证随时可打断、不阻断连续键盘操作\n- 附对应的 CSS / Tailwind 实现与 `prefers-reduced-motion` 降级样式\n交互组件：\n",
          },
          {
            trigger: "theme-tokens",
            label: "深浅色语义主题 Token 体系治理",
            description: "梳理背景、表面层级、边框、文本与状态色语义 Token，消除硬编码与暗黑模式撕裂",
            template:
              "请审查并构建以下样式的语义化明暗主题 Token 体系：\n1. 建立清晰的两层 Token 结构（基础色板 Primitive -> 语义角色 Semantic：surface/elevated/border/fg-primary/fg-muted/accent/danger）\n2. 核查浅色与深色模式下文字对比度、阴影/描边层级替换策略与原生控件 `color-scheme` 同步\n3. 清理组件内硬编码色值与不一致的透明度阶梯\n目标样式：\n",
          },
        ],
        skills: [
          {
            id: "css-motion-microinteraction-rules",
            name: "GPU 合成动效、微交互克制与语义主题 Token 准则",
            description: "compositor-only 动画、prefers-reduced-motion 强制降级、克制时长曲线与明暗主题语义 Token 清单",
            file: "rules/css-motion-microinteraction.md",
            activation: "on-demand",
            keywords: [
              "css animation",
              "prefers-reduced-motion",
              "keyframe",
              "microinteraction",
              "dark mode",
              "微交互",
              "动效优化",
              "过渡动画",
              "深浅色主题",
              "语义变量",
            ],
            slashTriggers: ["motion-audit", "micro-ux", "theme-tokens"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/css-motion-microinteraction.md",
        content: [
          "# GPU 合成动效、微交互克制与语义主题 Token 准则",
          "",
          "## 1. 合成层优先（Compositor-Only）硬性约束",
          "- 开启「严格限定仅合成层 GPU 属性动画」时，常规交互动画**只允许作用于 `transform`、`opacity`（以及适度 `clip-path`）**；严禁对 `width`、`height`、`top`、`left`、`margin`、`padding`、`font-size`、`box-shadow` 或 `transition: all` 做高频过渡。",
          "- 谨慎使用 `will-change`：绝不全局或常驻给几十个列表项挂 `will-change: transform`，仅在确有合成掉帧实证的单个动画层按需启用并在结束后释放，避免显存飙升与文字发虚。",
          "",
          "## 2. `prefers-reduced-motion` 零妥协底线",
          "- 开启「强制提供 prefers-reduced-motion 降级」时，凡包含位移（`translate`）、缩放（`scale`）、旋转或持续循环的动效，必须配合 `@media (prefers-reduced-motion: reduce)`（或 Tailwind `motion-reduce:`）退化为瞬态切换或极轻 `opacity` 淡入淡出。",
          "- 任何关键状态传达（加载中、已复制、校验出错）都不得仅靠动画表达，关闭动效后仍须清晰可读。",
          "",
          "## 3. 克制的微交互节奏与可打断性",
          "- **动效服务于空间因果与确认感，绝不拖慢高频工具**：按压反馈 <= 100ms、弹层/菜单入场 140–200ms（`ease-out`）、退场更短 100–140ms（`ease-in`）；绝不让用户干等装饰动画结束才能点击或输入。",
          "- **无条件可打断**：优先用 CSS Transitions / 现代状态驱动过渡，确保快速反复开关弹窗或连续按方向键时平滑衔接而非队列积压抽搐；杜绝无意义的常驻弹跳、呼吸发光与流光渐变。",
          "",
          "## 4. 语义化明暗主题 Token 纪律",
          "- 采用**基础色板 + 语义角色**两层变量（如 `--bg-canvas`、`--bg-surface`、`--border-subtle`、`--fg-primary`、`--fg-muted`、`--accent`、`--danger`），组件只消费语义变量，彻底杜绝组件内散落 `#fff` / `rgba(0,0,0,0.5)` 等裸色值。",
          "- 深色模式不是简单反色：降低大面积纯黑/纯白刺眼反差，用**更亮的表面层级与微妙 1px 描边**替代浅色模式下的大面积投影，同时在根元素同步声明 `color-scheme: light dark` 以适配原生滚动条与表单控件。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "sql-analytics-modeler",
      name: "SQL 数据分析与指标建模专家",
      version: "1.0.0",
      description:
        "先用 ask-user 卡片对齐指标口径与统计粒度，再产出可复现的分层 CTE 分析 SQL，严防 NULL、时区偏移、Join 扇出放大与重复计数陷阱。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["sql", "analytics", "metrics", "funnel", "data-quality", "bi"],
      settingsSchema: [
        {
          key: "ANALYTICS_SQL_DIALECT",
          label: "目标分析 SQL 方言",
          type: "select",
          description: "按目标数仓/数据库方言选用精准的日期截断、窗口函数与去重语法",
          defaultValue: "postgres",
          options: [
            { value: "postgres", label: "PostgreSQL / DuckDB" },
            { value: "bigquery", label: "BigQuery Standard SQL" },
            { value: "snowflake", label: "Snowflake SQL" },
            { value: "clickhouse", label: "ClickHouse SQL" },
          ],
        },
        {
          key: "ALIGN_METRIC_WITH_ASK_USER",
          label: "口径不明确时先卡片对齐定义",
          type: "boolean",
          description: "写指标或漏斗 SQL 前若分子分母、去重实体、归因窗口或时区不清，先用 ask-user 卡片确认",
          defaultValue: true,
        },
        {
          key: "DEFAULT_REPORTING_TZ",
          label: "默认报表业务时区",
          type: "string",
          description: "按日/周/月聚合时间戳时显式转换的目标业务时区（数据库底层仍存 UTC）",
          defaultValue: "UTC",
          placeholder: "UTC / Asia/Shanghai",
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "sql-metric",
            label: "指标口径对齐与可复现分析 SQL",
            description: "先确认分子分母/粒度/时区/去重实体，再输出分层 CTE 与口径注释的分析 SQL",
            template:
              "请帮我设计以下业务指标的口径定义与可复现分析 SQL（若活跃/转化定义、去重主体 `user_id` vs `session_id`、统计时区或排除测试账号规则尚不明确，先用 `ask-user` 交互式卡片提出 2–3 个口径对齐问题）：\n1. 写清指标公式、结果表粒度（Grain）、时间窗口与过滤边界\n2. 使用语义清晰的分层 CTE（`base_events` -> `deduped` -> `aggregated`）编写防坑 SQL（含 `NULLIF` 防除零与显式时区转换）\n3. 附 2–3 条快速自检 SQL 核验总量与边界异常\n指标需求：\n",
          },
          {
            trigger: "funnel-analysis",
            label: "严格有序漏斗与留存分析建模",
            description: "构建含时间先后约束、转化窗口限制与按用户去重的漏斗/同期群留存 SQL",
            template:
              "请为以下用户旅程编写严谨的漏斗转化或同期群留存（Cohort Retention）分析 SQL（若转化窗口时长、是否要求严格先后顺序或入口去重规则不明，先用 `ask-user` 卡片确认）：\n- 严格保证步骤时间戳先后顺序与转化归因窗口（绝不简单 `COUNT(DISTINCT)` 各步总数拼接伪漏斗）\n- 区分首次转化与可重复转化，处理缺失日期补零与未满观察窗口的右删失（right-censoring）样本\n漏斗步骤与表结构：\n",
          },
          {
            trigger: "data-quality",
            label: "分析 SQL 与数仓表数据质量审计",
            description: "排查 Join 扇出通胀、NULL 三值逻辑、时区错位、迟到事件与重复主键风险",
            template:
              "请对以下分析 SQL 或数据模型执行数据质量与准确性审计：\n1. **Join 扇出（Fan-out）检查**：核实多对多或 1 对多关联前是否先聚合到同一粒度，排查金额/计数被静默乘倍放大\n2. **NULL 与边界陷阱**：排查 `NOT IN (subquery)` 遇 `NULL` 全空、`LEFT JOIN` 右表条件误写进 `WHERE` 变内联、`COUNT(*)` vs `COUNT(col)` 与整数除法截断\n3. **时间与去重**：排查混用 UTC 与本地时区、跨日边界遗漏以及幂等去重逻辑缺陷，并给出质量断言 SQL\n待审计 SQL / 表结构：\n",
          },
        ],
        skills: [
          {
            id: "sql-analytics-modeler-rules",
            name: "可复现分析 SQL、口径对齐与数据质量防坑准则",
            description: "ask-user 指标口径对齐、分层 CTE 显式粒度、NULL/时区/扇出/去重高频陷阱核查表",
            file: "rules/sql-analytics-modeler.md",
            activation: "on-demand",
            keywords: [
              "analytics sql",
              "funnel",
              "cohort",
              "cohort retention",
              "cte",
              "bigquery",
              "漏斗分析",
              "指标口径",
              "数据分析",
              "留存分析",
            ],
            slashTriggers: ["sql-metric", "funnel-analysis", "data-quality"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/sql-analytics-modeler.md",
        content: [
          "# 可复现分析 SQL、口径对齐与数据质量防坑准则",
          "",
          "## 1. 先对齐口径，再写第一行 SQL（`ask-user` 驱动）",
          "- 开启「口径不明确时先卡片对齐定义」时，凡业务指标存在以下任一歧义，必须先发 1 张 2–4 题的 `ask-user` 交互式卡片确认，**绝不自造口径产出误导决策的数字**：",
          "  - 统计主体与去重粒度（`user_id` / `device_id` / `order_id` / `session_id`）；",
          "  - 分子分母与归因窗口（当日转化还是 7 日内？退款/取消订单是否扣除？）；",
          "  - 业务时区边界（`UTC` 还是本地业务日切？）与内部测试/机器人流量过滤口径。",
          "",
          "## 2. 可复现的分层 CTE 结构纪律",
          "- 复杂分析 SQL 统一采用**单向分层 CTE**：`raw_filtered`（时间窗 + 基础过滤） -> `deduped`（显式声明粒度与主键去重） -> `joined_enriched`（同粒度关联） -> `final_metrics`。",
          "- 每个关键 CTE 顶部用一行注释写明**单行代表什么粒度（Grain）**；所有时间范围使用左闭右开区间 `ts >= start_ts AND ts < end_ts`，规避 `BETWEEN` 漏掉 `23:59:59.999` 或重复计入次日零点。",
          "",
          "## 3. 高频数据失真陷阱核查表",
          "- **Join 扇出通胀（Fan-out）**：两张 1:N 明细表直接 `JOIN` 再 `SUM(amount)` 会把金额成倍放大！必须先各自按关联键预聚合至唯一粒度后再关联。",
          "- **NULL 三值逻辑**：严禁对可能含 `NULL` 的子查询用 `NOT IN`（改用 `NOT EXISTS`）；`LEFT JOIN` 对右表的过滤条件留在 `ON`（写进 `WHERE` 会静默退化为 `INNER JOIN`）；分母一律包 `NULLIF(denom, 0)` 防除零，比率计算显式转浮点（`1.0 * num / NULLIF(denom, 0)`）防整数除法归零。",
          "- **去重与迟到事件**：事件流去重用确定性 `ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY ingested_at DESC)`（或方言 `QUALIFY`），明确并列排序键；计算留存或 N 日转化时剔除尚未满观察期的右删失（right-censored）近期队列。",
          "- **时区一致性**：底层存储保持 UTC，按业务日/周聚合时先显式转换至目标「默认报表业务时区」再 `DATE_TRUNC`；每次产出指标顺手附带总量对账与唯一键检查语句。",
        ].join("\n"),
      },
    ],
  },
];
