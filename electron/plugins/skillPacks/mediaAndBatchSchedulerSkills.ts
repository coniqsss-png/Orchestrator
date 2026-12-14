import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const MEDIA_AND_BATCH_SCHEDULER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "file-upload-media-pipeline",
      name: "文件上传与媒体处理安全架构师",
      version: "1.0.0",
      description:
        "设计直传签名 URL 与断点续传分片上传、严查魔数（Magic Bytes）真实 MIME、防范 Zip-Slip 路径穿越与 SVG XSS，并规范异步隔离媒体转码管线。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["upload", "media", "s3", "security", "zip-slip", "transcoding"],
      settingsSchema: [
        {
          key: "UPLOAD_TOPOLOGY",
          label: "默认文件上传架构",
          type: "select",
          description: "区分大文件对象存储直传与小附件受控应用层中转流式接收",
          defaultValue: "presigned-direct",
          options: [
            { value: "presigned-direct", label: "短效签名 URL 直传对象存储（推荐）" },
            { value: "chunked-resumable", label: "大文件分片上传 + 断点续传（Multipart / tus）" },
            { value: "streamed-backend", label: "后端流式限额接收（小附件/本地桌面）" },
          ],
        },
        {
          key: "ENFORCE_MAGIC_BYTE_CHECK",
          label: "强制文件头魔数（Magic Bytes）校验",
          type: "boolean",
          description: "绝不轻信客户端扩展名或 Content-Type，要求通过字节签名校验真实文件类型",
          defaultValue: true,
        },
        {
          key: "ISOLATE_MEDIA_PROCESSING",
          label: "媒体转码与压缩包解压强制沙箱异步隔离",
          type: "boolean",
          description: "防范像素炸弹、Zip Bomb 与 FFmpeg/ImageMagick 漏洞阻塞或攻陷主应用进程",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "upload-audit",
            label: "文件上传安全与大文件稳定性审计",
            description: "排查伪造 MIME、内存缓冲 OOM、路径穿越/Zip-Slip、越权下载与孤儿文件泄漏",
            template:
              "请对以下文件上传与下载模块执行全链路安全与稳定性审计（按 P0/P1/P2 分级）：\n1. **类型与大小防线**：检查是否仅信任扩展名/`req.file.mimetype`（需校验 Magic Bytes）、是否在流式读取前即强制大小上限防 OOM\n2. **文件名与路径安全**：核查是否用服务端生成 UUID 存储（绝不把原始文件名拼入磁盘路径）、压缩包解压是否拦截 `../` Zip-Slip 与软链接逃逸及解压总大小上限（Zip Bomb）\n3. **访问与清理**：核实下载鉴权、隔离域名/CSP 防 SVG/HTML 同源 XSS，及未完成分片的生命周期清理\n目标代码：\n",
          },
          {
            trigger: "media-opt",
            label: "图片、音视频转码与现代格式优化管线",
            description: "设计异步转码队列、EXIF 隐私剥离、WebP/AVIF 响应式变体与像素炸弹硬上限",
            template:
              "请为以下图片/视频/文档上传业务设计安全高效的异步媒体处理管线：\n- 入口严控分辨率/像素总量与时长上限（防 Decompression Bomb 撑爆内存），自动剥离 EXIF GPS 等隐私元数据\n- 异步队列隔离执行 `sharp` / `ffmpeg`（配进程超时、CPU/内存 cgroup 限额与幂等去重），按需生成 WebP/AVIF 缩略图与安全回退\n- 明确处理中/失败态 UI 兜底与 CDN 缓存键版本化\n业务需求：\n",
          },
          {
            trigger: "storage-sec",
            label: "对象存储（S3/R2/OSS）预签名与权限边界设计",
            description: "收敛短效 Presigned URL 约束条件、私有桶隔离、下载 Content-Disposition 与密钥卫生",
            template:
              "请审查或设计以下对象存储（S3 / R2 / OSS / GCS）读写与签名 URL 策略：\n- 上传预签名必须强绑定 `content-length-range`、允许的 `Content-Type`、唯一隔离前缀与极短有效期（如 5–10 分钟）\n- 私有桶严禁公网匿名读；用户上传文件若允许浏览器打开，必须放到独立隔离域名或强制 `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`\n- 配置未合并 Multipart Upload 自动中止（如 24h）与孤儿对象清理策略\n目标配置：\n",
          },
        ],
        skills: [
          {
            id: "file-upload-media-pipeline-rules",
            name: "文件上传安全、预签名直传与媒体处理隔离准则",
            description: "Magic Bytes 校验、UUID 落盘防路径穿越与 Zip-Slip、隔离域名防 XSS、EXIF 剥离与异步转码清单",
            file: "rules/file-upload-media-pipeline.md",
            activation: "on-demand",
            keywords: [
              "presigned url",
              "multipart upload",
              "zip slip",
              "magic bytes",
              "ffmpeg",
              "object storage",
              "文件上传",
              "分片上传",
              "媒体转码",
              "存储安全",
            ],
            slashTriggers: ["upload-audit", "media-opt", "storage-sec"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/file-upload-media-pipeline.md",
        content: [
          "# 文件上传安全、预签名直传与媒体处理隔离准则",
          "",
          "## 1. 零信任校验：文件头魔数与硬字节上限",
          "- 开启「强制文件头魔数校验」时，**绝不信任前端传入的 `filename` 扩展名或 `Content-Type`**：必须在服务端/处理 Worker 读取头部字节校验真实 Magic Bytes，并与业务允许白名单比对。",
          "- 所有上传通道（应用层流式接收与 S3/R2 Presigned POST/PUT Policy）必须强制设置精确字节上限与单次文件数上限，杜绝先完整读入内存再判断大小导致 OOM。",
          "",
          "## 2. 路径穿越、Zip-Slip 与同源 XSS 铁壁",
          "- **永不拿用户原始文件名拼路径**：存储对象键与磁盘文件名一律由服务端生成随机 UUID（原始文件名仅作元数据清洗后展示）；下载头设置 `X-Content-Type-Options: nosniff`。",
          "- **压缩包解压三重防线**：逐条校验解压目标 `realpath` 严格位于目标目录内（防 `../` Zip-Slip）、拒绝压缩包内符号链接、累计校验**解压后总字节数与文件数硬上限**（防 10KB 爆出 10GB 的 Zip Bomb）。",
          "- **防 SVG / HTML 同源脚本执行**：绝不在主站同源域内联渲染用户上传的不可信 SVG/HTML/PDF！强制托管在独立沙箱域或返回 `Content-Disposition: attachment` + 严格 `Content-Security-Policy: sandbox`。",
          "",
          "## 3. 媒体转码隔离与对象存储生命周期",
          "- 开启「媒体转码与压缩包解压强制沙箱异步隔离」时，图片缩放（`sharp`）与视频转码（`ffmpeg`）必须跑在带内存/CPU/超时硬限的异步 Worker 中，入口先查图像宽高上限防像素炸弹，并默认剥离照片 EXIF GPS/设备隐私元数据（保留必要色彩与朝向）。",
          "- 预签名上传 URL 保持短效（5–10 分钟）并验证服务端状态回执防“只传不提交”制造孤儿对象；对象存储必配未完成分片自动中止（AbortIncompleteMultipartUpload）规则。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "cron-scheduler-batch-pro",
      name: "定时任务与大规模批处理专家",
      version: "1.0.0",
      description:
        "护航分布式定时任务防重入锁、时区与夏令时（DST）零陷阱、带游标断点续跑与限流的幂等大表回填，以及静默漏跑监控告警。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["cron", "scheduler", "batch", "backfill", "distributed-lock", "timezone"],
      settingsSchema: [
        {
          key: "SCHEDULER_TIMEZONE_RULE",
          label: "调度基准时区约定",
          type: "select",
          description: "区分纯系统巡检（UTC）与面向用户本地自然日的定时触达策略",
          defaultValue: "utc-default",
          options: [
            { value: "utc-default", label: "系统作业统一 UTC，业务日切显式指定 IANA 时区（推荐）" },
            { value: "user-local-tz", label: "按用户 IANA 时区调度（重点防 DST 跳过/重复）" },
          ],
        },
        {
          key: "REQUIRE_CRON_CONCURRENCY_LOCK",
          label: "强制防重入与多实例单活锁",
          type: "boolean",
          description: "防止多副本同时触发或上一轮未跑完导致同一 Cron 并发重叠破坏数据",
          defaultValue: true,
        },
        {
          key: "REQUIRE_BACKFILL_CHECKPOINT",
          label: "批量回填强制分页游标与限流断点",
          type: "boolean",
          description: "任何万级以上数据回填必须可安全中断、从断点幂等续跑且不打爆主库",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "cron-audit",
            label: "分布式 Cron 防重入、时区与静默漏跑审计",
            description: "排查多副本重复执行、上一轮未完重叠、DST 夏令时跳点与失败无声死信监控盲区",
            template:
              "请对以下定时任务/调度作业执行可靠性审计（按 P0/P1/P2 分级）：\n1. **并发防重**：核查多副本部署是否会同一分钟重复执行（缺失分布式锁/数据库租约/调度器 `concurrencyPolicy: Forbid`），以及单次运行超周期引发的重叠写冲突\n2. **时区与边界**：核实 Cron 表达式时区显式声明、时间窗口使用左闭右开且防夏令时（DST）跳过/双跑与时钟漂移\n3. **可观测性**：排查任务静默未启动（Dead Man's Switch 心跳告警缺失）与异常吞错\n目标任务代码/配置：\n",
          },
          {
            trigger: "batch-design",
            label: "高吞吐有界批处理作业架构设计",
            description: "设计 Keyset 分批扫描、有界并发池、部分失败隔离、优雅停机断点落盘与吞吐限速",
            template:
              "请为以下批处理任务设计稳健、不拖垮在线流量的执行架构：\n- 使用主键/复合游标（Keyset Pagination，禁用大 `OFFSET`）按固定小批量读取，严格控制内存常驻上限\n- 明确单条失败隔离策略（记录失败项继续推进 vs 触发连续错误率熔断停止），绝不因 1 条脏数据反复重跑前面十万条\n- 支持 `SIGTERM` 优雅收尾保存最后成功游标，并附进度/耗时/错误率结构化日志\n批处理需求：\n",
          },
          {
            trigger: "backfill-plan",
            label: "生产大表安全幂等回填（Backfill）方案",
            description: "制定分批限流、复制延迟监控、Dry-Run 校验、断点续跑与安全回滚的回填操作手册",
            template:
              "请为以下生产历史数据回填/修复任务编写安全可执行的 Backfill 方案：\n1. **幂等与 Dry-Run**：确保对同一批数据重跑 N 次结果完全等价，先支持 `--dry-run` 与小范围灰度验证\n2. **保护线上库**：按主键区间小批次（如 500–2000 行/批）+ 批间休眠/动态观察主从复制延迟与 CPU 水位限流\n3. **断点续跑与核对**：持久化进度游标支持随时暂停与续跑，文末给出回填完成度校验 SQL\n回填背景：\n",
          },
        ],
        skills: [
          {
            id: "cron-scheduler-batch-pro-rules",
            name: "分布式定时任务、时区安全与幂等批处理准则",
            description: "防多副本重复与重叠执行、UTC/IANA DST 防坑、Keyset 游标断点续跑限流及漏跑监控清单",
            file: "rules/cron-scheduler-batch-pro.md",
            activation: "on-demand",
            keywords: [
              "cron",
              "scheduler",
              "backfill",
              "batch job",
              "distributed lock",
              "cron schedule",
              "定时任务",
              "数据回填",
              "批量回填",
              "断点续跑",
            ],
            slashTriggers: ["cron-audit", "batch-design", "backfill-plan"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/cron-scheduler-batch-pro.md",
        content: [
          "# 分布式定时任务、时区安全与幂等批处理准则",
          "",
          "## 1. 分布式防重入与单活护栏",
          "- 开启「强制防重入与多实例单活锁」时，多副本服务严禁每个实例各自裸跑内存 `setInterval`/`node-cron` 产生 N 倍重复副作用！必须满足至少两层防护：(1) 调度层单实例互斥锁（数据库唯一任务槽、带 TTL 续约的分布式锁或 K8s CronJob `concurrencyPolicy: Forbid`）；(2) 业务写操作本身基于逻辑窗口键（如 `(job_name, window_start)`）保持**严格幂等**。",
          "- 锁的 TTL 必须配心跳续约或显著大于任务硬超时上限，并携带唯一 owner token 防止释放他人的新锁。",
          "",
          "## 2. 时区、夏令时（DST）与时间窗口铁律",
          "- 所有内部调度优先使用 **UTC**；若必须按用户当地自然日运行，使用标准 IANA 时区名（如 `America/New_York`、`Asia/Shanghai`），避开 01:00–03:00 夏令时跳变盲区（否则一年可能漏跑一次或连跑两次！）。",
          "- **永远按逻辑窗口查询，不依赖“当前墙钟时间”**：任务接收显式 `[window_start, window_end)` 左闭右开参数，确保失败延迟 2 小时补跑时处理的仍是准确的历史数据切片，而非错拉“现在”的数据。",
          "",
          "## 3. 批处理与生产回填（Backfill）六条军规",
          "- 开启「批量回填强制分页游标与限流断点」时：",
          "  1. **严禁全表单事务更新或大 `OFFSET` 分页**，统一按主键/索引游标 `WHERE id > $cursor ORDER BY id LIMIT $batch` 小批推进；",
          "  2. **主动限流保护在线主库**：批次间休眠或按主从复制延迟（Replication Lag）动态降速，避开业务高峰；",
          "  3. **持久化 Checkpoint**：每批落盘最新成功游标，收到 `SIGTERM` 完成当前批即干净退出，重启无缝续跑；",
          "  4. **单条异常隔离 + 错误率熔断**：单条脏记录进死信表不阻断整批，但连续失败率超阈值（如 >5%）立即自动中止防误刷全库；",
          "  5. **防静默漏跑**：关键定时作业在成功结束时上报心跳（Dead Man's Switch），超出预期周期未报活即告警；",
          "  6. 先 `--dry-run` 与百行样本验收后再全量放开。",
        ].join("\n"),
      },
    ],
  },
];
