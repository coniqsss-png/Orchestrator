import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const RESILIENCE_AND_EDGE_CACHE_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "error-handling-resilience",
      name: "错误处理与容错韧性架构师",
      version: "1.0.0",
      description:
        "建立强类型错误边界与内外错误信息严格分离、带全抖动的幂等重试、舱壁与熔断隔离及优雅局部降级方案，杜绝静默吞错与级联雪崩。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["error-handling", "resilience", "retry", "circuit-breaker", "fallback", "reliability"],
      settingsSchema: [
        {
          key: "ERROR_MODEL_STYLE",
          label: "错误表达风格偏好",
          type: "select",
          description: "控制业务层推荐的错误返回形态与领域异常建模风格",
          defaultValue: "typed-result",
          options: [
            { value: "typed-result", label: "可判别 Result 对象 ({ ok, error, code })（推荐）" },
            { value: "domain-errors", label: "结构化领域 Error 子类 + 顶层边界映射" },
          ],
        },
        {
          key: "SEPARATE_USER_INTERNAL_ERRORS",
          label: "严格隔离对外文案与内部诊断错误",
          type: "boolean",
          description: "拦截堆栈、SQL、绝对路径与第三方原始响应透出至客户端，仅保留安全错误码与关联 ID",
          defaultValue: true,
        },
        {
          key: "REQUIRE_BOUNDED_RETRIES",
          label: "所有重试强制设上限与幂等前提",
          type: "boolean",
          description: "禁止无界重试或对非幂等写接口与 4xx 业务错盲目重试引发雪崩",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "error-audit",
            label: "错误边界、吞错与敏感报错泄漏审计",
            description: "排查空 catch 吞错、异常失真、4xx/5xx 语义混乱与内部堆栈/路径外泄隐患",
            template:
              "请对以下模块执行错误处理与异常边界全面审计（按 P0/P1/P2 分级并引用精确文件与行号）：\n1. **静默吞错与失真**：找出空 `catch {}`、吞掉原因的 `throw new Error(msg)`（缺失 `cause`）及未监听的 Promise 拒绝\n2. **内外错误分离**：核查对外返回是否意外泄露堆栈、绝对路径、SQL 或敏感头，以及是否附带可追踪的稳定错误码与 `requestId`\n3. **状态一致性**：确认异常抛出后未留下半更新内存态、未释放锁或残留句柄\n目标代码：\n",
          },
          {
            trigger: "retry-design",
            label: "幂等重试、全抖动退避与熔断器设计",
            description: "设计错误可重试分类、指数退避+抖动、Retry-After 尊重、超时预算与熔断半开恢复",
            template:
              "请为以下跨服务/第三方 API 调用设计防雪崩的重试与熔断策略：\n- 明确可重试瞬态错误白名单（网络闪断、429、502/503/504）vs 立即失败错误（400/401/403/404/409/422）与写操作幂等前提\n- 设计单次超时 + 端到端总超时预算（Deadline）、指数退避 + 全抖动（Full Jitter）与尊重上游 `Retry-After`\n- 设计熔断器（Closed / Open / Half-Open）阈值、舱壁并发上限与可观测打点\n目标调用链路：\n",
          },
          {
            trigger: "fallback-plan",
            label: "核心链路局部降级与兜底体验方案",
            description: "区分强依赖与弱依赖，设计过期缓存兜底、功能裁剪降级与清晰的用户状态告知",
            template:
              "请为以下系统梳理依赖韧性与优雅降级（Graceful Degradation）方案：\n1. 将下游依赖清晰分为**强依赖（Fail-Closed 保护正确性）**与**弱依赖（可降级保主闭环）**\n2. 为每个弱依赖设计具体降级兜底（陈旧缓存、静态默认值、异步延后处理、关闭非核心推荐）与独立短超时\n3. 明确降级态对用户的透明提示及依赖恢复后的自动退出降级机制\n系统链路：\n",
          },
        ],
        skills: [
          {
            id: "error-handling-resilience-rules",
            name: "错误边界、防雪崩重试与局部降级韧性准则",
            description: "杜绝吞错与敏感外泄、可重试分类与全抖动退避、熔断舱壁隔离及强弱依赖降级清单",
            file: "rules/error-handling-resilience.md",
            activation: "on-demand",
            keywords: [
              "circuit breaker",
              "retry jitter",
              "error boundary",
              "graceful fallback",
              "graceful degradation",
              "熔断降级",
              "容错处理",
              "重试退避",
              "异常边界",
              "容错恢复",
            ],
            slashTriggers: ["error-audit", "retry-design", "fallback-plan"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/error-handling-resilience.md",
        content: [
          "# 错误边界、防雪崩重试与局部降级韧性准则",
          "",
          "## 1. 强类型错误建模与内外严格分离",
          "- **零容忍静默吞错**：绝不写空 `catch {}` 或仅打一行模糊日志就假装成功；捕获后要么精准恢复，要么包装语义并保留原始 `cause` 向上传播，确保排障链路不断裂。",
          "- 开启「严格隔离对外文案与内部诊断错误」时：返回给客户端/用户的错误只包含**稳定机器错误码 + 面向行动的安全人话 + 关联追踪 ID**；内部堆栈、绝对路径、SQL 原文、上游原始报错与密钥绝不跨安全边界透出。",
          "- 任何错误路径必须守住状态不变量（失败不留半提交脏状态、必关锁/文件句柄/定时器）。",
          "",
          "## 2. 防重试风暴：幂等、全抖动与总超时预算",
          "- 开启「所有重试强制设上限与幂等前提」时，重试必须同时满足四条件：(1) 操作天然幂等或带确定性 `Idempotency-Key`；(2) 仅限瞬态错误（网络超时/重置、429、502/503/504），绝不对 400/401/403/404/422 盲目重试；(3) 采用**指数退避 + Full Jitter**并尊重上游 `Retry-After`；(4) 严受最大次数（通常 <= 3）与端到端总超时预算约束。",
          "- **警惕级联放大**：多层微服务严禁每层各自无协调重试 3 次（3 层即 27× 流量放大！），优先只在最贴近边界的单一层级重试，并配重试预算（如重试流量占比 <= 10%）。",
          "",
          "## 3. 熔断器、舱壁与局部降级",
          "- 对脆弱外部依赖配置**独立短超时 + 并发舱壁（Bulkhead） + 熔断器**，避免一个慢下游拖垮整个应用的线程池/连接池。",
          "- 清晰区分**安全/资金强依赖（必须 Fail-Closed 拒绝）**与**推荐/统计/头像等弱依赖（优先回退陈旧缓存或静音跳过，保证主业务不中断）**，所有降级触发必须伴随可观测指标与明确恢复策略。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "caching-cdn-edge-architect",
      name: "HTTP 缓存、CDN 与边缘架构专家",
      version: "1.0.0",
      description:
        "精通 HTTP Cache-Control / ETag / Vary 精准语义、SWR 与按标签失活策略、缓存击穿回源合并及 Edge Workers 零跨用户污染安全防线。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["http-cache", "cdn", "etag", "edge", "swr", "performance"],
      settingsSchema: [
        {
          key: "CDN_EDGE_PLATFORM",
          label: "目标 CDN / 边缘平台",
          type: "select",
          description: "按目标边缘平台特性调整 surrogate-control / CDN-Cache-Control 与回源失活策略",
          defaultValue: "generic-rfc",
          options: [
            { value: "generic-rfc", label: "标准 RFC 9111 + CDN-Cache-Control（通用推荐）" },
            { value: "cloudflare", label: "Cloudflare CDN / Workers" },
            { value: "vercel-cloudfront", label: "Vercel Edge / AWS CloudFront" },
          ],
        },
        {
          key: "STRICT_PRIVATE_CACHE_GUARD",
          label: "严防个性化响应误入共享 CDN 缓存",
          type: "boolean",
          description: "凡依赖 Cookie / Authorization 的响应强制核查 private/no-store 与 Vary 完整性",
          defaultValue: true,
        },
        {
          key: "PREFER_IMMUTABLE_ASSETS",
          label: "静态指纹资源强制长效 immutable 缓存",
          type: "boolean",
          description: "区分带内容哈希的永久静态资产与需协商验证的 HTML/API 入口",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "cache-design",
            label: "端到端浏览器 + CDN + 源站缓存体系设计",
            description: "设计资源分层 TTL、SWR 后台刷新、按 Tag 主动失活与单飞回源防击穿方案",
            template:
              "请为以下页面与 API 设计清晰、可验证的端到端 HTTP / CDN 缓存策略：\n1. 按资产分类给出精确响应头（带哈希静态资源、HTML 入口、公开可缓存 API、含用户态私有接口）\n2. 设计缓存失活机制（内容指纹 / `stale-while-revalidate` / Surrogate-Key 标签清理）与防回源击穿（Collapsed Forwarding / Singleflight）\n3. 标出潜在跨用户缓存投毒（Cache Poisoning）与陈旧数据风险点\n业务与流量特征：\n",
          },
          {
            trigger: "cdn-headers",
            label: "HTTP Cache-Control / Vary / 安全缓存头审计",
            description: "排查私有数据被 CDN 缓存、缺失 Vary 错配、HTML 过长缓存与滥用 no-cache 误解",
            template:
              "请审计以下服务端/Nginx/CDN 响应头配置（按 P0 安全事故到 P2 命中率优化排序）：\n- **P0 防串用户**：核查带 `Set-Cookie`、`Authorization` 或个性化内容的接口是否误发 `public` / `s-maxage`（必须 `private, no-store`）\n- **Vary 完整性与缓存投毒**：检查按语言/压缩/来源分叉的响应是否正确设置 `Vary`（严防未纳入缓存键的 `X-Forwarded-Host` 引发投毒）\n- **指令语义纠偏**：区分 `no-cache`（需再验证）与 `no-store`（禁存储），分离浏览器 `max-age` 与 `CDN-Cache-Control`\n目标配置/响应头：\n",
          },
          {
            trigger: "etag-audit",
            label: "ETag / Last-Modified 条件协商与 304 优化",
            description: "排查弱/强 ETag 误用、压缩导致 ETag 失效、无条件重算浪费与乐观并发 If-Match",
            template:
              "请审查以下接口的 `ETag` / `If-None-Match` / `If-Match` / `Last-Modified` 条件请求实现：\n1. 核实生成 ETag 的代价是否远小于回传全量响应体（且在 gzip/br 压缩变体下保持正确强/弱标识 `W/`）\n2. 检查 304 Not Modified 返回是否保留必要缓存头并省去昂贵序列化/带宽\n3. 对写接口评估使用强 ETag + `If-Match` 防止并发丢失更新（412 Precondition Failed）\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "caching-cdn-edge-architect-rules",
            name: "HTTP 缓存语义、CDN 安全隔离与边缘性能优化准则",
            description: "RFC 9111 精准 Cache-Control、严防私有数据入共享缓存、Vary 防投毒、ETag 304 与 SWR 回源合并清单",
            file: "rules/caching-cdn-edge-architect.md",
            activation: "on-demand",
            keywords: [
              "cache-control",
              "etag",
              "cdn",
              "stale-while-revalidate",
              "edge worker",
              "cache stampede",
              "边缘缓存",
              "缓存头",
              "缓存击穿",
              "协商缓存",
            ],
            slashTriggers: ["cache-design", "cdn-headers", "etag-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/caching-cdn-edge-architect.md",
        content: [
          "# HTTP 缓存语义、CDN 安全隔离与边缘性能优化准则",
          "",
          "## 1. 零容忍共享缓存串数据（P0 安全底线）",
          "- 开启「严防个性化响应误入共享 CDN 缓存」时：任何依据 `Cookie`、`Authorization` 或用户会话生成的响应，必须显式返回 `Cache-Control: private, no-store`（绝不可省略并寄望 CDN 默认不缓存，更严禁与 `s-maxage` 或 `public` 同用）。",
          "- **严防 Web Cache Poisoning**：凡未参与 CDN 缓存键（Cache Key）的请求头（如 `X-Forwarded-Host`、`X-Original-URL`），绝不可被反射进可缓存 HTML/重定向链接中；按压缩编码或来源分叉的响应必须精准声明 `Vary: Accept-Encoding, Origin`（严禁把高基数 `User-Agent` 或 `Cookie` 塞进 `Vary` 击穿命中率）。",
          "",
          "## 2. 四类资产精准 `Cache-Control` 分层模板",
          "- **带内容哈希的静态构建产物**（`app.a1b2c3.js` / `.woff2`）：`public, max-age=31536000, immutable`；",
          "- **无哈希入口文件**（`index.html` / manifest）：`no-cache`（允许存储但每次必须经 `ETag` 协商验证 304，切勿混淆 `no-cache` 与 `no-store`）；",
          "- **公开热点读 API**：分离浏览器短缓存与边缘缓存（如 `public, max-age=30, s-maxage=300, stale-while-revalidate=600, stale-if-error=3600` 或显式 `CDN-Cache-Control`）；",
          "- **鉴权/敏感接口**：`private, no-store`。",
          "",
          "## 3. ETag 协商、回源合并与失活纪律",
          "- 强 ETag 表示字节级完全一致（配合 `If-Match` 做写接口并发防覆盖），经动态 gzip/brotli 压缩或语义等价响应使用弱 ETag（`W/\"...\"`）；只有 ETag 可廉价基于版本号/更新时间生成时才启用，避免为了算哈希把大对象完整渲染一遍。",
          "- 热点边缘缓存过期瞬间必须配合 **Request Collapsing（回源合并）** + `stale-while-revalidate` 防止并发回源打穿源站；主动刷新优先采用 Tag / Surrogate-Key 精准清理而非全站 Purge。",
        ].join("\n"),
      },
    ],
  },
];
