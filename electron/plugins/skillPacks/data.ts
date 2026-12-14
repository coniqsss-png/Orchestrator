import { defineSkill } from "./defineSkill";

export const DATA_SKILLS = [
  defineSkill({
    id: "database-migration-guard",
    name: "数据库迁移与查询",
    category: "architecture",
    description: "规划兼容旧版本的迁移，检查索引、回填和数据一致性。",
    tags: ["database", "sql", "migration", "indexing", "postgres", "sqlite"],
    keywords: [
      "schema migration", "ddl", "sql index", "数据库迁移", "零停机迁移",
      "慢查询", "数据库表结构", "数据回填", "执行计划分析",
    ],
    settingsSchema: [
      {
        key: "DB_ENGINE", label: "目标数据库引擎", type: "select", defaultValue: "auto",
        options: [
          { value: "auto", label: "自动识别项目数据库" },
          { value: "postgresql", label: "PostgreSQL" },
          { value: "mysql", label: "MySQL / MariaDB" },
          { value: "sqlite", label: "SQLite / LibSQL" },
        ],
      },
    ],
    commands: [
      ["schema-review", "数据表建模与约束审查", "核查主键类型、外键级联、精度类型、唯一约束、软删除与索引设计"],
      ["zero-downtime-migration", "零停机 Expand-and-Contract 迁移方案", "把高危 DDL 拆解为安全多阶段迁移、分批回填与锁超时保护方案"],
      ["query-optimize", "慢查询与 N+1 性能诊断", "识别 ORM N+1 查询、索引失效、深分页扫描与批量写入锁竞争"],
    ],
    rules: [
      "核对引擎、表规模、现有约束与锁影响。优先扩展结构、兼容读写、限速分批回填、校验后切换，最后再考虑清理。",
      "回填支持断点和重复执行，防止覆盖更新的数据。列出对账、停机或回退条件。查询调优依据实际执行计划。未授权不改生产数据。",
    ],
  }),
  defineSkill({
    id: "sql-analytics-modeler",
    name: "SQL 分析与指标口径",
    category: "utility",
    description: "明确统计粒度和时间范围，验证查询结果。",
    tags: ["sql", "analytics", "metrics", "funnel", "data-quality", "bi"],
    keywords: [
      "analytics sql", "funnel", "cohort", "cohort retention", "cte",
      "bigquery", "漏斗分析", "指标口径", "留存分析",
    ],
    settingsSchema: [
      {
        key: "ANALYTICS_SQL_DIALECT", label: "目标分析 SQL 方言", type: "select",
        options: [
          { value: "postgres", label: "PostgreSQL / DuckDB" },
          { value: "bigquery", label: "BigQuery Standard SQL" },
          { value: "snowflake", label: "Snowflake SQL" },
          { value: "clickhouse", label: "ClickHouse SQL" },
        ],
      },
      { key: "DEFAULT_REPORTING_TZ", label: "默认报表业务时区", type: "string" },
    ],
    commands: [
      ["sql-metric", "指标口径对齐与可复现分析 SQL", "先确认分子分母/粒度/时区/去重实体，再输出分层 CTE 与口径注释的分析 SQL"],
      ["funnel-analysis", "严格有序漏斗与留存分析建模", "构建含时间先后约束、转化窗口限制与按用户去重的漏斗/同期群留存 SQL"],
      ["data-quality", "分析 SQL 与数仓表数据质量审计", "排查 Join 扇出通胀、NULL 三值逻辑、时区错位、迟到事件与重复主键风险"],
    ],
    rules: [
      "先明确分子、分母、实体、去重规则、时区和区间边界。仅在口径差异会改变结果时询问。按实际引擎编写只读查询。",
      "按步骤核对行数与唯一键，检查连接放大、空值、迟到数据和漏斗顺序。用少量可手算样本对照，区分推算与真实查询结果。",
    ],
  }),
  defineSkill({
    id: "file-upload-media-pipeline",
    name: "附件与媒体处理",
    category: "architecture",
    description: "检查文件类型、资源上限、访问范围和临时文件清理。",
    tags: ["upload", "media", "s3", "security", "zip-slip", "transcoding"],
    keywords: [
      "presigned url", "multipart upload", "zip slip", "magic bytes", "ffmpeg",
      "object storage", "文件上传", "分片上传", "媒体转码", "存储安全",
    ],
    settingsSchema: [
      {
        key: "UPLOAD_TOPOLOGY", label: "默认文件上传架构", type: "select",
        options: [
          { value: "presigned-direct", label: "短效签名 URL 直传对象存储（推荐）" },
          { value: "chunked-resumable", label: "大文件分片上传 + 断点续传（Multipart / tus）" },
          { value: "streamed-backend", label: "后端流式限额接收（小附件/本地桌面）" },
        ],
      },
    ],
    commands: [
      ["upload-audit", "文件上传安全与大文件稳定性审计", "排查伪造 MIME、内存缓冲 OOM、路径穿越/Zip-Slip、越权下载与孤儿文件泄漏"],
      ["media-opt", "图片、音视频转码与现代格式优化管线", "设计异步转码队列、EXIF 隐私剥离、WebP/AVIF 响应式变体与像素炸弹硬上限"],
      ["storage-sec", "对象存储（S3/R2/OSS）预签名与权限边界设计", "收敛短效 Presigned URL 约束条件、私有桶隔离、下载 Content-Disposition 与密钥卫生"],
    ],
    rules: [
      "沿选择、读取、预览、落盘、导出及删除核实所有权和真实路径。扩展名、声明类型和内容交叉验证，限制输入、解码和解压后的资源占用。",
      "验证空文件、截断、异常退出和取消的临时文件清理，不误删仍被其他会话引用的附件。使用隔离夹具，保留原始文件。",
    ],
  }),
  defineSkill({
    id: "pdf-excel-doc-exporter",
    name: "文档与表格导出",
    category: "utility",
    description: "验证 PDF 排版、CSV 转义和大文件流式导出。",
    tags: ["pdf", "csv", "excel", "export", "streaming", "security"],
    keywords: [
      "utf-8 bom", "formula injection", "分页打印", "公式注入", "表格导出",
      "流式导出", "pdf 导出", "csv 导出", "excel 导出", "csv export",
    ],
    settingsSchema: [
      {
        key: "CSV_EXCEL_COMPAT", label: "CSV 中文 Excel 兼容策略", type: "select", defaultValue: "utf8-bom",
        options: [
          { value: "utf8-bom", label: "前置 UTF-8 BOM (\\uFEFF) 兼容中文 Excel（推荐）" },
          { value: "utf8-plain", label: "纯 UTF-8 无 BOM（仅面向程序/数仓消费）" },
        ],
      },
    ],
    commands: [
      ["pdf-layout", "打印样式与 HTML-to-PDF 分页排版调优", "解决表格跨页腰斩、孤寡标题、中文字体缺失豆腐块、页眉页脚页码与无头浏览器并发内存控制"],
      ["csv-safe", "CSV / XLSX 安全转义、防公式注入与中文防乱码审计", "严格 RFC 4180 引号转义、防御 =+-@ 公式注入、UTF-8 BOM 中文兼容与长数字防科学计数法"],
      ["export-stream", "大数据集低内存流式导出与异步任务设计", "用游标分页 + Node Stream/AsyncGenerator 背压写出大导出，防止服务端内存爆涨与 HTTP 超时"],
    ],
    rules: [
      "按目标读取器验证中文、引号、换行、长编号、公式样式文本与数值类型。区分 CSV 结构转义和电子表格公式处理，避免破坏真实负数。",
      "PDF 确认字体、分页和长表头。大文件用稳定游标和背压，限制内存并在失败时回收半成品。抽样重新打开核对行数和关键字段。",
    ],
  }),
  defineSkill({
    id: "local-first-offline-sync",
    name: "本地存储与离线同步",
    category: "architecture",
    description: "检查崩溃恢复、离线队列和数据冲突。",
    tags: ["local-first", "offline", "indexeddb", "opfs", "sync", "crdt"],
    keywords: [
      "local-first", "offline sync", "indexeddb", "opfs", "offline crdt",
      "outbox queue", "离线同步", "离线优先", "冲突合并",
    ],
    settingsSchema: [
      {
        key: "LOCAL_STORAGE_ENGINE", label: "本地主存储引擎", type: "select",
        options: [
          { value: "indexeddb", label: "IndexedDB（浏览器通用结构化存储）" },
          { value: "sqlite-opfs", label: "SQLite Wasm + OPFS（高频复杂查询）" },
          { value: "electron-sqlite", label: "Electron 本地 SQLite / 文件存储" },
        ],
      },
      {
        key: "CONFLICT_RESOLUTION_MODE", label: "默认同步冲突合并策略", type: "select",
        options: [
          { value: "field-lww", label: "字段级 LWW / HLC（业务表单推荐）" },
          { value: "crdt", label: "CRDT 自动无冲突合并（协同编辑）" },
          { value: "server-rebase", label: "服务端 Rebase + 人工兜底（高合规）" },
        ],
      },
    ],
    commands: [
      ["offline-design", "Local-First 离线优先架构与冲突收敛设计", "设计本地真源、乐观更新、增量拉取游标与多端冲突合并边界"],
      ["indexeddb-audit", "IndexedDB / OPFS 存储配额、事务与迁移审计", "排查版本升级阻塞、静默配额驱逐、大对象卡顿与多标签页锁冲突"],
      ["sync-queue", "离线变更队列、重试退避与死信恢复审查", "审查本地 Outbox 队列的顺序保证、幂等键、依赖压缩与冲突回滚体验"],
    ],
    rules: [
      "核实真实持久化介质、写入顺序和恢复入口。覆盖写入中断、损坏、版本变更、配额不足与并发访问。升级先在旧数据副本验证。",
      "同步队列保留幂等标识和进度，区分本地已存与服务端已确认。模拟重复投递、乱序、冲突和断网重启，验证未同步修改不丢失。",
    ],
  }),
  defineSkill({
    id: "datetime-timezone-i18n",
    name: "日期与时区",
    category: "review",
    description: "检查展示时区、自然日统计和日程边界。",
    tags: ["datetime", "timezone", "iana", "dst", "calendar", "intl", "utc"],
    keywords: [
      "timezone", "iana", "dst", "daylight saving", "intl datetimeformat",
      "calendar recurrence", "时区", "夏令时", "日期计算", "重复日程",
    ],
    settingsSchema: [
      {
        key: "FUTURE_EVENT_TZ_POLICY", label: "未来预约/日程时间存储策略", type: "select", defaultValue: "wallclock-plus-iana",
        options: [
          { value: "wallclock-plus-iana", label: "本地墙上时间 + IANA 时区名（推荐，抗 DST 政策变更）" },
          { value: "utc-plus-iana", label: "UTC 瞬时 + IANA 时区名（需同步重算定时提醒）" },
        ],
      },
      { key: "DEFAULT_DISPLAY_TIMEZONE", label: "基准排查目标时区（IANA）", type: "string" },
    ],
    commands: [
      ["tz-audit", "跨时区存储、传输与展示全链路审计", "排查固定偏移量硬编码、无时区日期字符串解析陷阱与日报按日聚合偏移"],
      ["dst-check", "夏令时（DST）跳变、重叠与定时任务边界审查", "排查加减 86400s 导致的跨日偏移、春季不存在时刻与秋季重复触发风险"],
      ["calendar-logic", "重复日程、月末续费与多语言日期格式设计", "设计稳健的按月续费/RRULE 计算、闰年处理、周起始日与 Intl 本地化展示"],
    ],
    rules: [
      "区分绝对时刻、纯日期和按当地时间重复的日程。明确输入时区、存储和显示规则，按日历边界算自然日，不假设每天固定 24 小时。",
      "用固定时钟覆盖跨日、夏令时缺失和重复时刻、闰日与月末。核对序列化往返结果以及统计区间是否重复或遗漏。",
    ],
  }),
];
