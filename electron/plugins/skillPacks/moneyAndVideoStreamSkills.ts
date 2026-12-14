import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const MONEY_AND_VIDEO_STREAM_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "currency-money-rounding-guard",
      name: "金融金额精度、多币种换算与舍入护卫",
      version: "1.0.0",
      description:
        "彻底消灭财务与交易代码中的精度漂移：禁用 IEEE-754 浮点算钱、兼容 0/2/3 位小数币种（JPY/USD/KWD）、精确分摊不丢 1 分钱（Penny Allocation）、汇率快照锁定及复式记账不变量。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["money", "decimal", "currency", "rounding", "fx", "double-entry"],
      settingsSchema: [
        {
          key: "MONEY_REPRESENTATION_STANDARD",
          label: "金额内部表示标准",
          type: "select",
          description: "决定代码审计与重构时推荐的零精度损失金额建模方式",
          defaultValue: "minor-unit-int-plus-currency",
          options: [
            { value: "minor-unit-int-plus-currency", label: "最小币种整数（BigInt/int64）+ ISO 4217 币种码（推荐）" },
            { value: "fixed-decimal-string", label: "高精度 Decimal 库 + 数据库 NUMERIC/DECIMAL 精确存储" },
          ],
        },
        {
          key: "ENFORCE_ZERO_CENT_ALLOCATION",
          label: "拆单/分账/折扣分摊强制守恒（不凭空多或少 1 分钱）",
          type: "boolean",
          description: "审查按比例分摊逻辑是否使用余数分配算法，确保各子项之和严格等于总额",
          defaultValue: true,
        },
        {
          key: "REJECT_IMPLICIT_CURRENCY_MIXING",
          label: "禁止不同币种未显式换算直接加减",
          type: "boolean",
          description: "要求 Money 值对象强制携带 currency 并在运算前断言同币种",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "money-audit",
            label: "交易、账单与金额计算浮点精度与守恒审计",
            description: "揪出 JS number 浮点算钱、跨币种误加、硬编码 *100（破坏 JPY/KWD）与对账不平",
            template:
              "请对以下涉及金额、价格、折扣、余额或账单的代码执行**零容忍财务精度审计**：\n1. **彻底禁用浮点算钱**：排查 `number`/`float`/`double` 直接加减乘除与 `toFixed(2)` 字符串拼接导致的 `0.1 + 0.2` 漂移\n2. **多币种小数位陷阱**：检查是否硬编码 `/ 100` 或 `* 100`（会直接把 0 位小数的 JPY/KRW 缩小 100 倍、把 3 位小数的 KWD/BHD 放大 10 倍！）\n3. **复式记账与不变量**：核查余额扣减并发竞态、负金额校验与借贷平衡（Double-Entry）约束\n待审计财务代码：\n",
          },
          {
            trigger: "fx-convert",
            label: "多币种汇率换算、快照锁定与汇兑损益处理设计",
            description: "设计显式汇率精度、下单瞬时汇率快照落盘与退款原币种/结算币种对齐方案",
            template:
              "请设计或审查以下**多币种与汇率换算（FX Conversion）逻辑**：\n1. **同币种断言**：确保所有 `Money` 对象自带 ISO-4217 币种码，跨币种运算必须显式传入带时间戳和来源的汇率对象\n2. **历史快照锁定**：订单、发票、结算单必须落盘成交瞬间的源金额、目标金额与精确汇率（切勿事后用当日实时汇率重算历史账单！）\n3. **跨币种退款与本地化展示**：明确退款遵循原支付币种还是结算币种，展示一律用 `Intl.NumberFormat(..., { style: 'currency' })`\n业务换算场景：\n",
          },
          {
            trigger: "tax-rounding",
            label: "税费、优惠券分摊与不丢 1 分钱（Penny Allocation）设计",
            description: "消除 100 分按 3 份分摊变成 99 分的漏洞，规范银行家舍入与明细/汇总计税口径",
            template:
              "请审查以下**折扣、税费与多方分账的舍入与分摊计算**：\n1. **分摊守恒算法（Penny Allocation）**：如 100 分按比例分给 3 个订单项或分账方，使用精确余数分配保证 `sum(parts) === total`，绝不凭空丢失或生出 1 分钱\n2. **计税与舍入口径一致**：明确税前折还是税后折、行级舍入还是整单汇总舍入，统一银行家舍入（Half-to-Even）或合规要求模式并写满边界单测\n3. **部分退款重算**：核对多次部分退款累计不超过实付总额且分摊优惠不超退\n待审查计费逻辑：\n",
          },
        ],
        skills: [
          {
            id: "currency-money-rounding-guard-rules",
            name: "金融金额精度、多币种换算与舍入准则",
            description: "禁浮点算钱与硬编码 *100、同币种断言与汇率快照锁定、Penny Allocation 守恒分摊及复式记账不变量",
            file: "rules/currency-money-rounding-guard.md",
            activation: "on-demand",
            keywords: [
              "minor units",
              "bankers rounding",
              "penny allocation",
              "double entry",
              "fx rate",
              "decimal math",
              "金额精度",
              "多币种换算",
              "分摊舍入",
              "复式记账",
            ],
            slashTriggers: ["money-audit", "fx-convert", "tax-rounding"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/currency-money-rounding-guard.md",
        content: [
          "# 金融金额精度、多币种换算与舍入准则",
          "",
          "## 1. 永远不要用 IEEE-754 浮点数计算和存储金额",
          "- **内部表示铁律**：用「最小币种整数（`int64`/`BigInt`）+ ISO-4217 币种码」或精确 `Decimal`（数据库用 `NUMERIC`/`DECIMAL` 或 `BIGINT`，严禁 `FLOAT`/`REAL`/`DOUBLE`）。",
          "- **严禁硬编码 `* 100` / `/ 100`**：不同币种最小单位指数不同——`USD`/`CNY` 是 2 位，`JPY`/`KRW` 是 **0 位**，`KWD`/`BHD` 是 **3 位**！必须查币种元数据表确定 minor unit exponent，前端展示一律交由 `Intl.NumberFormat` 处理符号与千分位。",
          "- 所有 `Money` 运算前强制校验同币种，跨币种换算必须显式通过带时间戳的汇率快照完成，且历史订单/发票永久固化成交汇率，永不事后回算。",
          "",
          "## 2. 拆单分摊守恒与明确舍入规则",
          "- **不丢也不多生 1 分钱**：按比例拆分折扣、运费或分账（如 100 分均分 3 份）必须采用 **Penny Allocation（最大余数或确定性余数分配）**，保证 `sum(allocated) === total` 永远成立。",
          "- 明确文档化并统一测试「先折后税 vs 先税后折」「行级舍入 vs 单级汇总舍入」与舍入模式（如 Half-Even / Half-Up），避免客户端预览价与服务端实扣价相差 1 分钱引发客诉。",
          "",
          "## 3. 复式记账思维与不可变流水",
          "- 涉及钱包余额、积分或平台分账时，拒绝只做 `UPDATE balance = balance - x` 的覆盖写；坚持**不可变分录流水（借贷平衡、全局和为零）**，方便随时全量重算对账与追踪每一分钱去向。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "image-video-streaming-hls",
      name: "HLS / DASH 自适应流媒体视频架构师",
      version: "1.0.0",
      description:
        "打造秒开不卡顿的现代点播与直播视频管线：HLS / CMAF 多码率转码阶梯、hls.js 与 Safari 原生播放统一封装、防抖起播缓冲策略及签名 URL / Token 盗链防护。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["hls", "dash", "cmaf", "abr", "video-streaming", "m3u8"],
      settingsSchema: [
        {
          key: "STREAM_CONTAINER_FORMAT",
          label: "推荐流媒体切片封装格式",
          type: "select",
          description: "平衡跨端兼容性（iOS Safari / Chrome / Android）与 CDN 存储成本",
          defaultValue: "cmaf-fmp4-hls",
          options: [
            { value: "cmaf-fmp4-hls", label: "CMAF fMP4（一套切片同时服务 HLS + DASH，推荐）" },
            { value: "legacy-ts-hls", label: "传统 MPEG-TS HLS（兼容极老旧终端）" },
          ],
        },
        {
          key: "ENFORCE_SIGNED_PLAYBACK_ACCESS",
          label: "私有视频必须启用短效签名播放令牌与切片保护",
          type: "boolean",
          description: "防止仅保护主清单 .m3u8 却把 .m4s/.ts 切片公开暴露导致被直接抓取",
          defaultValue: true,
        },
        {
          key: "OPTIMIZE_STARTUP_TIME",
          label: "优先优化首帧起播耗时（TTFF）与低带宽首切片策略",
          type: "boolean",
          description: "审查 GOP 对齐、首切片时长、预加载 poster 与合理起步码率",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "hls-design",
            label: "HLS / CMAF 点播与直播转码切片架构设计",
            description: "规划多码率转码阶梯、GOP 关键帧对齐、CDN 缓存头与私有视频签名防盗链",
            template:
              "请为以下点播/直播视频业务设计高流畅、省流量的 **HLS / CMAF 流媒体分发架构**：\n1. **转码阶梯与切片**：按内容形态设计分辨率/码率阶梯（含 H.264 基线 + 渐进 H.265/AV1）、关键帧（GOP）对齐与 2–6s 切片策略\n2. **CDN 缓存分治**：不可变切片（`.m4s`/`.ts`）配超长 `immutable` 缓存；直播动态 `.m3u8` 播放列表配极短 TTL\n3. **内容防盗链**：使用 CloudFront Signed Cookies / 路径前缀签名令牌同时保护主清单与全部媒体切片\n视频体量与终端分布：\n",
          },
          {
            trigger: "video-opt",
            label: "前端视频播放器（hls.js / Safari 原生）起播与内存审计",
            description: "排查 Safari 原生 vs hls.js 双分支坑、切换视频内存泄漏、自动播放静音与移动端全屏",
            template:
              "请深度审计以下前端视频播放组件实现：\n1. **跨端播放分支**：优先检测 `Hls.isSupported()`（支持精细 ABR 与缓冲控制），在 iOS Safari 无 MSE 环境下优雅回退原生 `application/vnd.apple.mpegurl`\n2. **起播与资源回收**：组件卸载或切源时是否完整调用 `hls.destroy()` + 清空 `video.src` + `load()` 防止后台持续拉流和解码器内存泄漏\n3. **体验细节**：`playsInline`（防 iOS 强制全屏）、自动播放必配 `muted`、网络错误与媒体解码错误分级自愈重连\n待审计播放器代码：\n",
          },
          {
            trigger: "adaptive-abr",
            label: "弱网防卡顿、多码率平滑切换（ABR）与 QoE 观测调优",
            description: "调优首帧起播耗时（TTFF）、卡顿率（Rebuffer Ratio）、缓冲区上下限与码率震荡",
            template:
              "请针对弱网缓冲卡顿或画质频繁跳变优化以下 **ABR（Adaptive Bitrate）配置与观测指标**：\n1. 调整 `startLevel` / `capLevelToPlayerSize`（严禁在小尺寸卡片里浪费带宽拉 4K 流！）\n2. 平衡 `maxBufferLength` / `maxMaxBufferLength` 防止移动端内存 OOM 或频繁 Rebuffer\n3. 设计核心视频 QoE 埋点：起播耗时（TTFF）、播放中卡顿次数/占比、起播失败率与码率降级分布\n当前播放器配置与卡顿现象：\n",
          },
        ],
        skills: [
          {
            id: "image-video-streaming-hls-rules",
            name: "HLS / DASH 自适应流媒体视频工程准则",
            description: "CMAF 切片与 GOP 对齐、hls.js 与 Safari 原生回退防泄漏、按视口封顶码率及全切片签名防盗链",
            file: "rules/image-video-streaming-hls.md",
            activation: "on-demand",
            keywords: [
              "hls.js",
              "m3u8",
              "cmaf",
              "mpeg-dash",
              "adaptive bitrate",
              "transcode ladder",
              "视频流媒体",
              "多码率切换",
              "切片点播",
              "防卡顿起播",
            ],
            slashTriggers: ["hls-design", "video-opt", "adaptive-abr"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/image-video-streaming-hls.md",
        content: [
          "# HLS / DASH 自适应流媒体视频工程准则",
          "",
          "## 1. 告别整文件 MP4 硬扛，采用 CMAF 分片与合理阶梯",
          "- 长视频或高并发播放严禁直接把几十 MB 整包 MP4 丢给 `<video>`：优先转码为 **CMAF（fMP4）切片**（一套媒体段同时兼容 HLS 与 DASH），所有码率档严格对齐关键帧（GOP），使弱网切码率时零花屏、零音画错位。",
          "- 不可变切片文件按版本路径配置 `Cache-Control: public, max-age=31536000, immutable`；动态直播播放列表 `.m3u8` 则设短 TTL，二者缓存策略必须彻底分离。",
          "",
          "## 2. 播放器跨端兼容、防带宽浪费与防泄漏",
          "- 桌面与 Android 优先用 `hls.js` 获得可控的 ABR 与缓冲行为，iOS Safari 无 MSE 时优雅回退原生 HLS 播放，并加上 `playsInline` 与显式 `poster` 封面防黑屏闪烁。",
          "- **务必开启 `capLevelToPlayerSize: true`**：绝不在 360px 宽的列表预览窗里白白下载 1080p/4K 切片烧毁用户流量与 CDN 账单。",
          "- 切源或组件卸载必须彻底调用 `hls.destroy()` 并卸载媒体源释放硬件解码器，防止多条视频列表滑过后触发浏览器解码器上限黑屏。",
          "",
          "## 3. 私有视频保护与 QoE 观测",
          "- 私有/付费视频不能只给主 `.m3u8` 鉴权——切片 `.m4s` 同样必须受前缀签名 Cookie/Token 保护（且有效期覆盖单次观看窗口并支持平滑续签），并持续监测起播耗时（TTFF）与卡顿率。",
        ].join("\n"),
      },
    ],
  },
];
