import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const CHAOS_AND_CROSS_BROWSER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "chaos-load-perf-testing",
      name: "压测建模、长稳测试与混沌演练专家",
      version: "1.0.0",
      description:
        "用真实流量模型验证系统极限与韧性：k6 / Locust 开放到达率建模（消除协调遗漏失真）、长稳浸泡测泄漏、以及带爆炸半径护栏与自动中止闸门的安全混沌演练。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["load-testing", "k6", "locust", "soak-test", "chaos-engineering", "resilience"],
      settingsSchema: [
        {
          key: "LOAD_WORKLOAD_MODEL",
          label: "默认压测到达率模型",
          type: "select",
          description: "控制压测脚本默认使用恒定到达率（防协调遗漏）还是虚拟用户并发模式",
          defaultValue: "open-arrival-rate",
          options: [
            { value: "open-arrival-rate", label: "开放模型（constant-arrival-rate，防协调遗漏失真，推荐）" },
            { value: "closed-vu-ramp", label: "闭环并发用户阶梯爬坡（适合模拟有限坐席/批处理）" },
          ],
        },
        {
          key: "REQUIRE_CHAOS_ABORT_GUARDRAILS",
          label: "混沌故障注入必须先定义稳态假说与自动中止阈值",
          type: "boolean",
          description: "严禁在无监控、无一键停止开关或无明确爆炸半径边界的情况下注入线上故障",
          defaultValue: true,
        },
        {
          key: "TEST_DATA_REALISM_CHECK",
          label: "核查压测数据基数与防缓存作弊",
          type: "boolean",
          description: "避免所有请求重复打同一个热 ID 导致数据库/缓存命中率虚高掩盖真实瓶颈",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "load-plan",
            label: "真实流量画像、压测指标与瓶颈定位计划",
            description: "设计阶梯/峰值/浸泡压测模型、防缓存作弊测试数据与端到端观测看板",
            template:
              "请为以下服务或核心链路制定高保真的**性能压测与容量验证计划**：\n1. **流量模型**：区分日常基线、阶梯拐点（Breakpoint）、突发尖峰（Spike）与长稳浸泡（Soak，专查内存/连接池缓慢泄漏），并优先用开放到达率避免 Coordinated Omission 延迟失真\n2. **防作弊数据准备**：设计贴近生产的 Zipf/长尾参数分布、写读比例与预热阶段（Warm-up）\n3. **硬门槛（Thresholds）与观测**：绑定 P95/P99、错误率、CPU/GC、DB 连接池与队列积压指标，压完明确指出第一瓶颈\n目标接口与期望容量：\n",
          },
          {
            trigger: "k6-script",
            label: "编写生产级 k6 / Locust 压测脚本与门槛校验",
            description: "生成带恒定到达率、动态测试数据、检查断言与 CI 门禁阈值的干净压测脚本",
            template:
              "请为以下 API / 业务流程编写可直接运行的 **k6（或 Locust）压测脚本**：\n1. 使用 `constant-arrival-rate` / `ramping-arrival-rate` 准确施压，配置合理的 `preAllocatedVUs` 与 `maxVUs` 上限防止压测机自身成为瓶颈\n2. 使用 `SharedArray` 加载多样化测试数据并正确校验响应体业务状态（不只看 HTTP 200），凭据仅从环境变量读取，绝不硬编码\n3. 配置清晰 `thresholds`（如 `http_req_failed < 0.005`、`p(95) < 300ms`）便于 CI 自动化回归判定\n待压测场景与接口契约：\n",
          },
          {
            trigger: "chaos-drill",
            label: "设计可控爆炸半径的混沌工程演练方案（Game Day）",
            description: "围绕稳态假说、单点故障注入（延迟/丢包/依赖宕机）与秒级自动止损制定安全演练",
            template:
              "请为以下核心系统设计一次**安全可控的混沌工程演练（Chaos Game Day）**：\n1. **稳态假说（Steady State Hypothesis）**：先用可量化业务指标定义“系统正常表现是什么”\n2. **精准故障实验**：选 1–2 个高价值真实故障（下游慢响应 3s、缓存节点失联、主从切换、第三方 503），验证超时、熔断、降级与告警是否如预期生效\n3. **爆炸半径与自动中止闸门**：严格限定目标环境/单实例/灰度流量，明确一键回退命令与自动终止指标阈值\n目标架构与核心依赖：\n",
          },
        ],
        skills: [
          {
            id: "chaos-load-perf-testing-rules",
            name: "压测建模、长稳验证与安全混沌演练准则",
            description: "开放到达率防协调遗漏、Zipf 真实数据防缓存作弊、长稳浸泡查泄漏与带中止闸门的混沌演练",
            file: "rules/chaos-load-perf-testing.md",
            activation: "on-demand",
            keywords: [
              "k6",
              "locust",
              "load testing",
              "soak test",
              "chaos engineering",
              "coordinated omission",
              "压测脚本",
              "混沌工程",
              "故障注入",
              "长稳测试",
            ],
            slashTriggers: ["load-plan", "k6-script", "chaos-drill"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/chaos-load-perf-testing.md",
        content: [
          "# 压测建模、长稳验证与安全混沌演练准则",
          "",
          "## 1. 杜绝失真压测：消灭协调遗漏与缓存作弊",
          "- **警惕协调遗漏（Coordinated Omission）**：传统固定并发循环（上一个请求慢了才发下一个）会在系统卡顿时自动降速，严重低估真实 P99 延迟！面向公网服务的压测默认采用**开放到达率模型**（如 k6 `constant-arrival-rate` / `ramping-arrival-rate`），按目标 RPS 独立发压，同时监控压测机自身 CPU/端口避免发压端先打满。",
          "- **严防缓存作弊**：开启「核查压测数据基数与防缓存作弊」时，禁止所有请求重复查同一个用户/商品 ID；按贴近真实业务的长尾分布采样参数、复刻真实读写比例，并跳过冷启动预热期再统计稳态 P95/P99。",
          "- 任何压测都必须包含断言响应业务语义（不能因为返回 200 的报错 JSON 而误判“零错误”），且禁止在压测脚本中硬编码真实 Token 或向未授权生产环境施压。",
          "",
          "## 2. 四类压测各司其职",
          "- **基线压测**锁定当前容量、**阶梯压测**找到拐点与第一瓶颈、**尖峰压测**检验自动扩容与限流保护、**长稳浸泡（Soak Test）**持续施压数小时专抓内存缓慢泄漏、文件句柄未释放与连接池耗尽。",
          "",
          "## 3. 安全混沌演练四铁律",
          "- 开启「混沌故障注入必须先定义稳态假说与自动中止阈值」时，绝不为了破坏而搞破坏：先写清**稳态指标 -> 最小爆炸半径（先预发/单节点/金丝雀）-> 实时监控与秒级自动中止开关 -> 演练后立项修复暴露的超时、重试风暴或盲区告警**。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "chrome-safari-crossbrowser-fix",
      name: "跨浏览器与 Safari / 移动 WebKit 排雷专家",
      version: "1.0.0",
      description:
        "专治跨浏览器与 iOS Safari / WebKit 疑难杂症：100vh/dvh 动态地址栏跳动、软键盘遮挡（visualViewport）、层叠与毛玻璃渲染 Bug、ITP 隐私存储限制及 @supports 渐进增强。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["safari", "webkit", "cross-browser", "dvh", "visual-viewport", "compat"],
      settingsSchema: [
        {
          key: "SAFARI_SUPPORT_FLOOR",
          label: "目标 Safari / WebKit 最低兼容基线",
          type: "select",
          description: "决定是否可直接采用 dvh / :has() / Subgrid / CSS Nesting 或需补 @supports 回退",
          defaultValue: "baseline-widely",
          options: [
            { value: "baseline-widely", label: "Web Baseline Widely Available（Safari 16+，推荐）" },
            { value: "legacy-ios-15", label: "需兼顾老旧 iOS 15 / 企业内嵌 WebView" },
          ],
        },
        {
          key: "PREFER_FEATURE_DETECTION",
          label: "严格使用特性检测（@supports / API 检测）替代脆弱 UA 嗅探",
          type: "boolean",
          description: "避免基于 navigator.userAgent 字符串硬分支在浏览器升级或桌面模式切换后失效",
          defaultValue: true,
        },
        {
          key: "AUDIT_MOBILE_KEYBOARD_AND_SAFE_AREA",
          label: "移动端强制核查刘海安全区与虚拟键盘遮挡",
          type: "boolean",
          description: "检查 env(safe-area-inset-*)、100dvh 与输入框聚焦时底部固定栏遮挡问题",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "safari-fix",
            label: "iOS / macOS Safari 与 WebKit 专项渲染/交互排雷",
            description: "定位 Safari 专属 100vh 裁切、backdrop-filter 闪烁、overflow 圆角失效与日期/正则差异",
            template:
              "请针对以下在 Chrome 正常但 **Safari / iOS WebKit** 异常的现象执行精准排障与修复：\n1. **视口与滚动**：`100vh` 被底部工具栏遮挡（改用 `100dvh`/`svh` 渐进回退）、`position: fixed` 在软键盘弹起时漂移、`overscroll-behavior` 与橡皮筋穿透\n2. **WebKit 渲染坑**：`backdrop-filter` / `transform` 创建层叠上下文导致 `z-index` 错乱、`overflow: hidden` + `border-radius` 子元素动画溢出、16px 以下 `<input>` 触发自动放大\n3. **JS / 存储差异**：Safari ITP 7 天脚本可写存储回收、`new Date('YYYY-MM-DD HH:mm:ss')` 解析返回 `Invalid Date` 与非用户手势内剪贴板/音频受限\n当前故障现象与代码：\n",
          },
          {
            trigger: "compat-audit",
            label: "CSS / Web API 跨浏览器 Baseline 兼容性与渐进增强审计",
            description: "扫描低版本 Safari/Firefox 缺失特性，补齐 @supports 优雅回退并清除脆弱 UA 嗅探",
            template:
              "请对以下前端样式与 Web API 代码执行**跨浏览器 Baseline 兼容性审计**：\n1. 标出在 Safari / Firefox / 移动 WebView 存在支持缺口或行为分歧的 CSS 属性与 JS API\n2. 用 `@supports` 或运行时特性检测替换脆弱的 `navigator.userAgent` 字符串嗅探，并给出简洁的渐进增强回退\n3. 排查滚轮/触控板手势、滚动条占宽抖动（`scrollbar-gutter`）与打印/高对比度差异\n待审计代码：\n",
          },
          {
            trigger: "viewport-ux",
            label: "移动视口、安全区（Safe Area）与虚拟键盘适配优化",
            description: "打磨全屏聊天/编辑器/底部抽屉在 iOS/Android 软键盘弹出与旋转屏下的稳态布局",
            template:
              "请优化以下全屏面板 / 底部输入栏在移动端（iOS Safari & Android Chrome）的**视口与软键盘体验**：\n1. 合理选用 `svh` / `dvh` / `lvh`（附 `100vh` 兜底）并配置 `viewport-fit=cover` + `env(safe-area-inset-bottom)`\n2. 结合 `window.visualViewport` resize/scroll 监听防止底部操作栏被虚拟键盘遮挡或产生双层滚动条\n3. 确保移动端输入框字号 `>= 16px` 避免 iOS 聚焦意外缩放，并验证横竖屏切换布局稳定\n待优化布局代码：\n",
          },
        ],
        skills: [
          {
            id: "chrome-safari-crossbrowser-fix-rules",
            name: "跨浏览器与 Safari / WebKit 兼容性工程准则",
            description: "dvh/svh 与 visualViewport 软键盘适配、WebKit 层叠与日期/ITP 避坑及 @supports 特性检测规范",
            file: "rules/chrome-safari-crossbrowser-fix.md",
            activation: "on-demand",
            keywords: [
              "safari",
              "webkit",
              "100dvh",
              "visualviewport",
              "backdrop-filter",
              "browser compat",
              "跨浏览器兼容",
              "移动端适配",
              "视口高度",
              "虚拟键盘遮挡",
            ],
            slashTriggers: ["safari-fix", "compat-audit", "viewport-ux"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/chrome-safari-crossbrowser-fix.md",
        content: [
          "# 跨浏览器与 Safari / WebKit 兼容性工程准则",
          "",
          "## 1. 移动端视口、安全区与软键盘防遮挡",
          "- **告别裸写 `height: 100vh`**：移动端地址栏收放会导致 `100vh` 底部按钮被裁切！一律采用渐进增强：`height: 100vh; height: 100dvh;`（静态固定背景优先用 `svh` 防滚动抖动），底部操作栏叠加 `padding-bottom: max(12px, env(safe-area-inset-bottom))`。",
          "- **软键盘弹出稳态**：全屏聊天输入框/底部抽屉监听 `window.visualViewport` 变化（并妥善移除监听器），避免 iOS 键盘顶起 `position: fixed` 元素错位；移动端 `<input>` / `<textarea>` 计算字号保持 `>= 16px` 防止 iOS 聚焦时自动放大页面。",
          "",
          "## 2. Safari / WebKit 高频暗坑排查清单",
          "- **日期字符串必须严格 ISO-8601**：Safari 解析 `new Date('2026-05-01 12:00:00')` 会直接返回 `Invalid Date`，必须使用 `T` 分隔或显式拆分年月日。",
          "- **合成层与圆角裁切**：同时使用 `border-radius` + `overflow: hidden` + 子元素 `transform` 动画时，WebKit 常出现圆角溢出闪烁，可用 `overflow: clip` 或 `isolation: isolate` 收敛层叠上下文；`backdrop-filter` 务必配合 `-webkit-backdrop-filter` 并避免在滚动大列表每项上滥用造成掉帧。",
          "- **ITP 隐私存储与用户手势限制**：Safari ITP 会对 7 天未交互站点的脚本写入存储执行清理，关键会话优先服务端 `HttpOnly` Cookie；剪贴板写入与媒体播放必须在同步用户手势回调链内触发。",
          "",
          "## 3. 特性检测优先于 UA 嗅探",
          "- 严禁靠 `navigator.userAgent.includes('Safari')` 写脆弱补丁（Chrome/Edge/iPadOS 桌面模式都极易误判）；样式层统一使用 `@supports (...)` 渐进增强，脚本层检测目标 API 是否存在，并同步顾及 Firefox 滚动条占宽（`scrollbar-gutter: stable`）与行为一致性。",
        ].join("\n"),
      },
    ],
  },
];
