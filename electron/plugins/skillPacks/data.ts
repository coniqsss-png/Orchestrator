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
    commands: [
      ["schema-review", "审查数据表", "核对主外键、数值精度、唯一约束、软删除和索引"],
      ["zero-downtime-migration", "规划零停机迁移", "将 DDL 拆成兼容变更、限速回填和切换，明确锁超时与回退条件"],
      ["query-optimize", "定位慢查询", "根据执行计划检查 N+1、索引失效、深分页与锁竞争"],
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
      { key: "DEFAULT_REPORTING_TZ", label: "报表统计时区（IANA）", type: "string", placeholder: "Asia/Shanghai" },
    ],
    commands: [
      ["sql-metric", "编写指标 SQL", "明确分子、分母、粒度、去重和时区，给出可核对的 SQL"],
      ["funnel-analysis", "分析转化与留存", "按事件顺序、时间窗口和用户去重规则编写漏斗或留存 SQL"],
      ["data-quality", "检查数据质量", "核对关联前后的行数、重复主键、空值、迟到数据与日期边界"],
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
    commands: [
      ["upload-audit", "检查上传与下载", "核对文件类型、大小、路径和下载权限，验证失败清理"],
      ["media-opt", "优化媒体转码", "规划异步转码、分辨率上限、格式选择和隐私元数据清理"],
      ["storage-sec", "检查对象存储权限", "核对存储桶访问范围、预签名链接期限和下载响应头"],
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
      "csv 编码", "formula injection", "分页打印", "公式注入", "表格导出",
      "流式导出", "pdf 导出", "csv 导出", "excel 导出", "csv export",
    ],
    settingsSchema: [
      {
        key: "CSV_EXCEL_COMPAT", label: "CSV 文件编码", type: "select",
        options: [
          { value: "utf8-bom", label: "UTF-8，带 BOM" },
          { value: "utf8-plain", label: "UTF-8，不带 BOM" },
        ],
      },
    ],
    commands: [
      ["pdf-layout", "修复 PDF 排版", "用长表格验证跨页、表头、中文字体和页码"],
      ["csv-safe", "检查表格导出", "按读取器核对 CSV 编码、引号转义、公式注入防护和长编号"],
      ["export-stream", "实现流式导出", "用游标分页和背压限制内存，验证中断与超时后的清理"],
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
    commands: [
      ["offline-design", "规划离线读写", "明确本地写入、增量同步和多端冲突时的数据保留规则"],
      ["indexeddb-audit", "检查本地存储", "核对 IndexedDB 和 OPFS 的升级阻塞、配额与多标签页冲突"],
      ["sync-queue", "检查同步队列", "验证断网重启后的顺序、幂等重试和冲突恢复"],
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
      "timezone conversion", "iana timezone", "dst", "daylight saving", "intl datetimeformat",
      "calendar recurrence", "时区转换", "跨时区", "时区偏移", "时区计算",
      "夏令时", "日期计算", "重复日程",
    ],
    settingsSchema: [
      { key: "DEFAULT_DISPLAY_TIMEZONE", label: "日期测试时区（IANA）", type: "string", placeholder: "Asia/Shanghai" },
    ],
    commands: [
      ["tz-audit", "检查时区转换", "核对解析、存储、展示和日报统计是否使用一致的时区边界"],
      ["dst-check", "验证夏令时", "用 DST 切换日验证缺失和重复时刻是否造成漏跑或重跑"],
      ["calendar-logic", "验证重复日程", "用月末、闰日和不同周起始日检查重复规则与本地化展示"],
    ],
    rules: [
      "区分绝对时刻、纯日期和按当地时间重复的日程。明确输入时区、存储和显示规则，按日历边界算自然日，不假设每天固定 24 小时。",
      "用固定时钟覆盖跨日、夏令时缺失和重复时刻、闰日与月末。核对序列化往返结果以及统计区间是否重复或遗漏。",
    ],
  }),
];
