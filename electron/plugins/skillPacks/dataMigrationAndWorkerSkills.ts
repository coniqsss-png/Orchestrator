import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const DATA_MIGRATION_AND_WORKER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "data-migration-etl-pro",
      name: "大规模零停机数据迁移与 ETL 专家",
      version: "1.0.0",
      description:
        "驾驭千万级/跨库零停机数据迁移与 ETL：Expand-Contract 双写、断点续传回填、影子读与校验和对账、可逆切换演练手册及 flowchart 阶段演进图。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["etl", "data-migration", "zero-downtime", "dual-write", "checksum", "flowchart"],
      settingsSchema: [
        {
          key: "MIGRATION_CUTOVER_STRATEGY",
          label: "默认数据切换策略",
          type: "select",
          description: "控制大规模跨表/跨库迁移方案的默认切换模式",
          defaultValue: "dual-write-shadow-read",
          options: [
            { value: "dual-write-shadow-read", label: "双写 + 回填 + 影子读对账后切流（零停机推荐）" },
            { value: "cdc-stream-cutover", label: "CDC 增量同步 + 校验和核对 + 短暂停写切流" },
            { value: "maintenance-window", label: "可控维护窗口批量迁移 + 秒级回退快照" },
          ],
        },
        {
          key: "REQUIRE_CHECKSUM_VERIFICATION",
          label: "切换前强制行级/分桶校验和对账",
          type: "boolean",
          description: "禁止仅凭“任务返回 0 报错”就宣布迁移完成，必须提供行数、聚合与哈希对账",
          defaultValue: true,
        },
        {
          key: "INCLUDE_FLOWCHART_RUNBOOK",
          label: "迁移方案默认附带 flowchart 阶段与回滚图",
          type: "boolean",
          description: "用 Orchestrator 原生 flowchart 直观呈现双写、对账、灰度切流与回滚闸门",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "etl-plan",
            label: "零停机数据迁移与可断点续传 ETL 方案设计",
            description: "产出双写/CDC、限速游标回填、幂等 Upsert 与 flowchart 阶段演进图",
            template:
              "请为以下大规模数据迁移 / ETL 需求设计**零停机、可断点续传、可安全回滚**的实施方案：\n1. **阶段演进图**：用 `flowchart LR` 画出 Expand -> 双写/CDC -> 历史回填 -> 影子读对账 -> 切换主写 -> 清理旧结构 的完整路径与每个阶段的回滚分支\n2. **安全回填引擎**：基于主键游标的分批节流（严禁大表 `OFFSET` 与单事务全表更新）、幂等 Upsert、断点 Checkpoint 落盘与主从复制延迟监控自动降速\n3. **变更捕获边界**：妥善处理回填期间的并发更新与硬/软删除（防旧数据覆盖新写入）\n迁移源目标与数据规模：\n",
          },
          {
            trigger: "data-verify",
            label: "迁移数据一致性对账、校验和与影子读设计",
            description: "设计行数、关键聚合、分桶哈希对账与只读影子流量 Diff 采样方案",
            template:
              "请为当前数据迁移设计严密的**数据一致性验证与对账体系**：\n1. **多层校验指标**：总行数、关键业务金额/计数汇总、按主键分桶的确定性字段哈希（Checklist 覆盖 NULL、时区、精度与字符集差异）\n2. **影子读（Shadow Read）对账**：非阻塞异步比对新旧库查询结果，记录结构化 Diff 日志且绝不影响线上响应延时\n3. **差异修复闭环**：区分瞬时复制延迟与真实逻辑缺陷，给出可重复执行的差异定向修补脚本设计\n当前表结构与关键字段：\n",
          },
          {
            trigger: "cutover-runbook",
            label: "编写数据迁移切流与应急回滚执行手册",
            description: "产出带 Go/No-Go 门禁指标、时间窗口、反向双写与一键回切步骤的 Runbook",
            template:
              "请编写一份可直接用于变更评审与值班执行的**数据迁移切流 Runbook**：\n1. **前置 Go / No-Go 验收门禁**：复制延迟、对账差异率、新库慢查询/连接池压测与备份快照核验\n2. **分步切流命令与观察窗**：灰度切读 -> 切主写（配反向双写保留安全退路）-> 持续观测关键业务与数据库指标\n3. **明确回滚触发阈值与步骤**：精确定义什么指标异常立即回退、如何保证回退后切流窗口内的新增数据不丢失\n迁移背景与变更窗口：\n",
          },
        ],
        skills: [
          {
            id: "data-migration-etl-pro-rules",
            name: "零停机数据迁移与 ETL 一致性工程准则",
            description: "双写/CDC 防旧覆盖新、主键游标断点续传回填、分桶校验和对账、反向双写可逆回滚与 flowchart",
            file: "rules/data-migration-etl-pro.md",
            activation: "on-demand",
            keywords: [
              "etl",
              "data migration",
              "dual write",
              "shadow read",
              "checksum",
              "cutover",
              "数据迁移",
              "双写",
              "数据对账",
              "平滑切流",
            ],
            slashTriggers: ["etl-plan", "data-verify", "cutover-runbook"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/data-migration-etl-pro.md",
        content: [
          "# 零停机数据迁移与 ETL 一致性工程准则",
          "",
          "## 1. Expand-Contract 渐进架构与可视化闸门",
          "- 大表或跨引擎迁移严禁一步到位破坏旧结构；坚持 **Expand（扩展新结构）-> 双写/CDC -> 历史回填 -> 对账与影子读 -> 灰度切读 -> 切主写（保留反向双写）-> 观察后 Contract 清理**。",
          "- 开启「迁移方案默认附带 flowchart 阶段与回滚图」时，先用 Orchestrator 原生 `flowchart` 清晰标注每步入口条件与回滚箭头，确保团队对不可逆节点达成共识。",
          "",
          "## 2. 限速、幂等、防旧覆新的回填引擎",
          "- **严禁大表 `OFFSET` 翻页与超大单事务**：回填一律按有序主键游标分批推进（如 500–2000 行/批），每批落盘 Checkpoint 支持随时暂停与断点续传，并联动数据库 CPU / 主从复制延迟自动限速。",
          "- **防回填旧值覆盖线上新写**：回填写入必须用条件 Upsert（比较 `updated_at` / 版本号或 `ON CONFLICT DO NOTHING` 配合增量流重放），并显式处理迁移期间的删除事件（墓碑/CDC Delete），绝不让已删记录“复活”。",
          "",
          "## 3. 校验和对账与可逆切流底线",
          "- **没有独立对账，绝不切流**：开启「切换前强制行级/分桶校验和对账」时，切流前必须跑通总量、关键财务/统计聚合及主键分桶哈希对账，并核查 NULL、浮点精度、字符编码与时区一致性。",
          "- **切流必须可逆**：切主写初期保留反向双写或可回放变更日志，在 Runbook 中预先写清回滚阈值与回切校验动作，杜绝「切过去就回不来」的高危单行道。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "wasm-rust-webworker-perf",
      name: "Web Worker / SharedArrayBuffer 与帧预算专家",
      version: "1.0.0",
      description:
        "解放浏览器主线程卡顿：Web Worker 任务卸载、Transferable 零拷贝传输、SharedArrayBuffer/Atomics 与 COOP/COEP 降级、Wasm 边界拷贝优化与 16.6ms 帧预算。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["web-worker", "sharedarraybuffer", "wasm", "transferable", "inp", "performance"],
      settingsSchema: [
        {
          key: "MAIN_THREAD_FRAME_BUDGET_MS",
          label: "主线程单任务预算上限（ms）",
          type: "number",
          description: "超过该毫秒数的同步计算优先评估卸载至 Worker 或切片让出主线程",
          defaultValue: 16,
        },
        {
          key: "PREFER_TRANSFERABLE_BUFFERS",
          label: "大二进制通信优先使用 Transferable 零拷贝",
          type: "boolean",
          description: "审查 postMessage 是否反复结构化克隆大数组/大对象导致主线程卡顿与内存翻倍",
          defaultValue: true,
        },
        {
          key: "REQUIRE_COOP_COEP_FALLBACK",
          label: "使用 SharedArrayBuffer 时强制检查跨源隔离与降级路径",
          type: "boolean",
          description: "要求检查 self.crossOriginIsolated 及缺失 COOP/COEP 时的安全降级实现",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "worker-offload",
            label: "Web Worker / Worker 池卸载与通信开销优化",
            description: "识别应卸载的重计算、消除 postMessage 克隆瓶颈并设计可取消的 Worker 协议",
            template:
              "请评估并设计以下重计算任务向 **Web Worker / Worker 池** 卸载的方案：\n1. **收益核算**：对比主线程计算耗时与 `postMessage` 序列化开销，避免把极小高频任务搬进 Worker 反而变慢\n2. **零拷贝与批量协议**：用 `ArrayBuffer` Transferable / TypedArray 替代大 JSON 对象反复深拷贝，设计请求 ID、取消信号（Abort）与 Worker 池复用\n3. **错误与生命周期**：处理 `onerror`/`messageerror`、超时清理与组件卸载时的 Worker 终止防泄漏\n待优化计算模块：\n",
          },
          {
            trigger: "sab-audit",
            label: "SharedArrayBuffer、Atomics 与 Wasm 内存边界审计",
            description: "排查跨源隔离头缺失、数据竞争、主线程 Atomics.wait 崩溃与 Wasm 线性内存泄漏",
            template:
              "请深度审计以下 `SharedArrayBuffer` / `Atomics` / Rust Wasm 并发通信代码：\n1. **跨源隔离与降级**：核查 `COOP: same-origin` + `COEP: require-corp/credentialless`、`crossOriginIsolated` 检测及不支持时的优雅降级\n2. **并发正确性**：检查主线程误调用 `Atomics.wait`（规范禁止会直接抛错，应使用 `Atomics.waitAsync`）、内存序与环形缓冲区边界\n3. **Wasm 边界拷贝**：减少 JS ↔ Wasm 高频小调用与 UTF-8 字符串反复编解码，核查手动分配缓冲区的释放防泄漏\n待审计代码：\n",
          },
          {
            trigger: "perf-budget",
            label: "主线程 16.6ms 帧预算、长任务拆解与 INP 优化",
            description: "定位 >50ms Long Tasks，制定 Worker 卸载、任务切片让步与渲染调度优化计划",
            template:
              "请结合主线程帧预算（16.6ms）与 INP（Interaction to Next Paint）目标审计以下卡顿场景：\n1. **长任务归因**：拆解同步解析、大列表排序过滤、布局抖动（Forced Reflow）与高频回调引起的阻塞点\n2. **分治优化策略**：划分「移入 Worker」「`scheduler.yield()` / 时间切片让步」「缓存/增量计算」三类落地改造\n3. **量化验证**：给出基于 Performance Timeline / Long Animation Frames（LoAF）的改造前后对比基准\n卡顿代码或现象：\n",
          },
        ],
        skills: [
          {
            id: "wasm-rust-webworker-perf-rules",
            name: "Web Worker、SharedArrayBuffer 与帧预算工程准则",
            description: "Transferable 零拷贝、SharedArrayBuffer/COOP-COEP 降级、Wasm 跨边界降噪与 16.6ms 帧预算控制",
            file: "rules/wasm-rust-webworker-perf.md",
            activation: "on-demand",
            keywords: [
              "web worker",
              "sharedarraybuffer",
              "atomics",
              "transferable",
              "wasm memory",
              "long task",
              "主线程卡顿",
              "帧预算",
              "零拷贝",
              "多线程卸载",
            ],
            slashTriggers: ["worker-offload", "sab-audit", "perf-budget"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/wasm-rust-webworker-perf.md",
        content: [
          "# Web Worker、SharedArrayBuffer 与帧预算工程准则",
          "",
          "## 1. 先算通信账，再做 Worker 卸载",
          "- **警惕 `postMessage` 结构化克隆陷阱**：向 Worker 传递巨型嵌套 JS 对象可能比计算本身更卡主线程！开启「大二进制通信优先使用 Transferable 零拷贝」时，优先打包为紧凑 `TypedArray`/`ArrayBuffer` 并经 `transfer` 列表移交所有权（注意移交后发送方 buffer 长度变为 0，切勿再读）。",
          "- **复用 Worker 池并支持取消**：不要每次点击都 `new Worker()`（启动与脚本编译耗时显著）；复用常驻池，按 `navigator.hardwareConcurrency` 设合理上限，并为过时任务提供版本号丢弃或中断机制，防止旧结果覆盖新状态。",
          "",
          "## 2. SharedArrayBuffer、Atomics 与 Wasm 边界铁律",
          "- **跨源隔离与安全降级**：`SharedArrayBuffer` 依赖 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`（或 `credentialless`）。务必在运行时检查 `self.crossOriginIsolated`，缺失时自动回退到 Transferable 模式，避免第三方嵌入或旧环境直接白屏。",
          "- **主线程绝对禁止 `Atomics.wait`**：主线程阻塞等待会直接抛异常；主线程应使用异步 `Atomics.waitAsync` 或消息唤醒，阻塞等待仅限 Worker 内。",
          "- **压扁 JS ↔ Wasm 跨边界频率**：合并批量操作为单次 Wasm 调用，直接读写线性内存视图而非逐条序列化字符串；显式追踪手动 `alloc/free` 缓冲区并在 `try/finally` 释放，杜绝内存泄漏。",
          "",
          "## 3. 守住 16.6ms 帧预算与 INP",
          "- 超过 50ms 的同步计算即构成 Long Task，直接劣化 INP 交互响应；无法迁入 Worker 的 DOM 协作逻辑采用增量批处理或让出事件循环，先让用户交互反馈上屏，再消化次要计算。",
        ].join("\n"),
      },
    ],
  },
];
