import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const AUTH_AND_REALTIME_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "auth-oauth-jwt-guardian",
      name: "OAuth2 / OIDC 与 JWT 认证安全护卫",
      version: "1.0.0",
      description:
        "严守 OAuth2/OIDC PKCE 握手安全（配 flowchart）、短生命周期 JWT 算法锁定与 Refresh 轮转检测、Cookie/CSRF 防护及 Fail-Closed RBAC/ABAC 鉴权。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["oauth2", "oidc", "jwt", "pkce", "csrf", "auth"],
      settingsSchema: [
        {
          key: "SESSION_ARCHITECTURE",
          label: "默认会话与令牌形态",
          type: "select",
          description: "按客户端类型（Web BFF / SPA / 移动原生 / 服务间）选用最稳妥的认证架构",
          defaultValue: "bff-cookie",
          options: [
            { value: "bff-cookie", label: "Web BFF + HttpOnly Cookie 会话（推荐）" },
            { value: "jwt-rotating", label: "短效 Access JWT + 轮转 Refresh Token" },
            { value: "m2m-oidc", label: "服务间 OAuth2 Client Credentials / OIDC" },
          ],
        },
        {
          key: "ENFORCE_PKCE_S256",
          label: "OAuth2 授权码流强制 PKCE (S256)",
          type: "boolean",
          description: "所有用户登录授权流均要求 PKCE S256、随机 state/nonce 与精确回调白名单",
          defaultValue: true,
        },
        {
          key: "DRAW_AUTH_FLOWCHART",
          label: "自动附带认证握手 flowchart 时序图",
          type: "boolean",
          description: "设计或审查登录/刷新/登出链路时用 flowchart 标出信任边界与校验点",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "auth-audit",
            label: "认证会话、Cookie 与 CSRF 安全全面审计",
            description: "核查密码哈希、会话固定、Cookie 安全属性、CSRF 防护与 RBAC/ABAC 越权边界",
            template:
              "请对以下认证与会话管理代码执行深度安全审计（按 P0/P1/P2 分级并标注精确文件路径与行号）：\n1. **会话与 Cookie 安全**：核实 `HttpOnly`、`Secure`、`SameSite` 属性、登录后重生成 Session ID（防 Session Fixation）、登出服务端吊销与限流防爆破\n2. **CSRF 与密码卫生**：检查跨站写接口 CSRF Token / Origin 校验，确认口令采用 Argon2id/bcrypt 且比较密钥使用常量时间\n3. **授权边界（RBAC / ABAC）**：验证每条敏感操作基于服务端主体做对象级权限判断（Fail-Closed）\n目标代码：\n",
          },
          {
            trigger: "oauth-flow",
            label: "OAuth2 / OIDC PKCE 握手流程设计与审查",
            description: "用 flowchart 设计安全授权码流，严防回调劫持、CSRF state 绕过与令牌泄漏",
            template:
              "请为以下登录/第三方授权场景设计或审查 OAuth2 / OIDC 握手流程：\n1. 使用 `flowchart LR` 绘出「客户端 -> 应用后端 -> IdP 授权/令牌端点」完整握手链路及各跳校验点\n2. 核实强制使用 Authorization Code + PKCE (`S256`)（禁用已弃用的 Implicit 流）、校验一次性 `state` 与 `nonce`、精确匹配 `redirect_uri` 白名单\n3. 核查账号绑定防账户接管（Pre-Account Takeover，如未验证邮箱自动合并）及令牌最小权限 `scope`\n场景说明：\n",
          },
          {
            trigger: "jwt-check",
            label: "JWT 签发、验签与 Refresh 轮转安全检查",
            description: "排查 alg:none/算法混淆、弱密钥、过长有效期、前端 localStorage 滞留与吊销盲区",
            template:
              "请审计以下 JWT 签发、验证与 Refresh Token 刷新代码：\n- 核实服务端验签**显式锁定允许算法白名单**（拒绝 `alg: none` 与 RS256/HS256 混淆），强制校验 `iss`、`aud`、`exp`、`nbf` 与受控 `kid`（防路径/SQL/JWKS 注入）\n- 检查 Access Token 是否足够短效（如 5–15 分钟）、Refresh Token 是否实现**单次轮转 + 重放盗用检测整链吊销**\n- 严查前端是否把长效令牌暴露在易受 XSS 窃取的 `localStorage` 或 URL Query 中\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "auth-oauth-jwt-guardian-rules",
            name: "OAuth2 / OIDC PKCE、JWT 轮转与会话安全准则",
            description: "PKCE 握手 flowchart、精确回调白名单、JWT 算法锁定与轮转吊销、Cookie/CSRF 及 Fail-Closed RBAC 清单",
            file: "rules/auth-oauth-jwt-guardian.md",
            activation: "on-demand",
            keywords: [
              "oauth2",
              "oidc",
              "pkce",
              "jwt",
              "csrf",
              "rbac",
              "鉴权会话",
              "令牌轮转",
              "登录安全",
              "单点登录",
            ],
            slashTriggers: ["auth-audit", "oauth-flow", "jwt-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/auth-oauth-jwt-guardian.md",
        content: [
          "# OAuth2 / OIDC PKCE、JWT 轮转与会话安全准则",
          "",
          "## 1. OAuth2 / OIDC 握手安全与 `flowchart` 建模",
          "- 开启「自动附带认证握手 flowchart 时序图」时，用 Orchestrator 原生 `flowchart` 清晰标注用户代理、应用后端（BFF）与身份提供方（IdP）之间的跨边界数据与校验点。",
          "- 开启「OAuth2 授权码流强制 PKCE (S256)」时：一律采用 Authorization Code + PKCE (`S256`)，**严禁使用已废弃的 Implicit Flow 或 ROPC 密码流**。",
          "- **回调防劫持三件套**：`redirect_uri` 必须采用**完全精确字符串白名单匹配**（禁止前缀/通配匹配防开放重定向）；每次登录生成高熵一次性 `state`（防登录 CSRF）与 OIDC `nonce`（防 ID Token 重放）并在回调后立即作废；绝不依据未验证的第三方 `email` 自动合并本地高权账号。",
          "",
          "## 2. JWT 验签与 Refresh Token 轮转铁律",
          "- **永不信任 JWT Header 声明**：验签代码必须显式传入允许的 `algorithms` 白名单（绝不接受 `none`，严防公钥被当 HMAC 密钥的算法混淆），绝不盲信不可信 `jku`/`x5u`/`kid` 去发起网络或文件查找；强制校验 `iss`、`aud`、`exp`。",
          "- Access Token 保持短效（5–15 分钟），载荷绝不塞敏感隐私或庞大权限列表；Refresh Token 仅存哈希值于服务端并执行**单次使用轮转（Rotation）**——一旦检测到已被消费的旧 Refresh Token 再次提交，立即吊销整个 Token Family 强制重新登录。",
          "",
          "## 3. 浏览器会话存储与 CSRF / 授权边界",
          "- 浏览器端优先走服务端 BFF + `HttpOnly; Secure; SameSite=Lax`（跨站按需 `None; Secure`）Cookie，避免在 `localStorage` 存放高权长效凭据暴露于 XSS；Cookie 认证下的状态变更接口必须配对 CSRF 防护（SameSite + Origin/Referer 校验或 CSRF Token）。",
          "- 登录后及提权后必须轮换 Session ID 防会话固定；RBAC/ABAC 授权严格坚持服务端 **Fail-Closed（默认拒绝）**，区分角色权限与对象归属校验。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "websocket-realtime-architect",
      name: "WebSocket 与实时协同同步架构师",
      version: "1.0.0",
      description:
        "合理选型 WebSocket 与 SSE、构建带抖动退避重连与心跳保活的韧性长连接、治理扇出背压与慢消费者，并设计可靠的乐观更新与同步冲突消解。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["websocket", "sse", "realtime", "sync", "backpressure", "optimistic-ui"],
      settingsSchema: [
        {
          key: "REALTIME_TRANSPORT",
          label: "首选实时通信协议",
          type: "select",
          description: "按单向推送还是双向低延迟协作推荐最简可靠的传输层",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "按场景选型（单向流优先 SSE，双向选 WS）" },
            { value: "sse", label: "Server-Sent Events (SSE)" },
            { value: "websocket", label: "WebSocket 双向长连接" },
          ],
        },
        {
          key: "ENFORCE_RECONNECT_JITTER",
          label: "强制断线重连指数退避 + 全抖动",
          type: "boolean",
          description: "防止服务端重启瞬间万级客户端同步重连引发惊群雪崩（Thundering Herd）",
          defaultValue: true,
        },
        {
          key: "GUARD_SLOW_CONSUMERS",
          label: "强制限制单连接发送缓冲与背压",
          type: "boolean",
          description: "严查无界内存队列，要求为慢客户端设置缓冲水位线与丢弃/断开保护",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ws-design",
            label: "WebSocket 实时网关、心跳与扇出架构设计",
            description: "设计安全握手鉴权、心跳断链检测、退避重连补洞、Redis Pub/Sub 横向扇出与慢连接隔离",
            template:
              "请为以下实时业务设计生产级 WebSocket（或评估更简 SSE）架构：\n1. **握手与鉴权**：禁止把长效 Token 放 URL Query（日志会泄露），设计短效一次性 Ticket / Cookie / 首帧鉴权与房间订阅权限校验\n2. **韧性连接**：设计心跳（ping/pong）超时摘除、指数退避 + 全抖动重连与基于单调游标（`seq`/`cursor`）的断线补消息机制\n3. **背压与扩展**：设计有界发送缓冲防慢客户端打爆内存，以及多实例水平扩展扇出方案\n实时场景：\n",
          },
          {
            trigger: "sse-audit",
            label: "SSE 流式推送与代理缓冲穿透审计",
            description: "核查断链 AbortSignal 清理、Last-Event-ID 续传、心跳保活与 Nginx/CDN 缓冲关闭",
            template:
              "请审计以下 SSE（`text/event-stream`）服务端推送与前端消费实现：\n- 检查响应头是否完整（`Content-Type: text/event-stream`、`Cache-Control: no-cache, no-transform`、`X-Accel-Buffering: no`）以防代理攒包卡死流式首字\n- 核查客户端断开（`req.on('close')` / `AbortSignal`）时是否立即停止上游 LLM/轮询并释放定时器与订阅\n- 核查空闲注释心跳（`: ping\\n\\n`）与 `Last-Event-ID` 断线续传语义\n目标代码：\n",
          },
          {
            trigger: "sync-conflict",
            label: "乐观更新与多端实时同步冲突消解",
            description: "设计乐观 UI 回滚、单调版本号/CAS、幂等操作日志与乱序事件收敛策略",
            template:
              "请为以下多端/协同编辑场景设计清晰的同步与冲突消解机制：\n1. 明确数据权威模型：服务端权威单调版本号（CAS / Optimistic Locking）、操作转换还是轻量 CRDT（结合 `compare` 权衡复杂度）\n2. 规范前端乐观更新（Optimistic UI）链路：本地临时 `clientMutationId` 幂等去重、服务端确认替换、失败精准回滚且不误伤后续并发编辑\n3. 处理断网重连后的增量拉取与全量快照降级边界\n协同场景：\n",
          },
        ],
        skills: [
          {
            id: "websocket-realtime-architect-rules",
            name: "WebSocket / SSE 实时推送、背压与同步冲突准则",
            description: "单向优先 SSE、安全握手鉴权、全抖动退避重连、有界慢消费者背压与乐观更新冲突收敛清单",
            file: "rules/websocket-realtime-architect.md",
            activation: "on-demand",
            keywords: [
              "websocket",
              "sse",
              "event-stream",
              "heartbeat",
              "reconnect",
              "realtime crdt",
              "实时推送",
              "断线重连",
              "乐观更新",
              "同步冲突",
            ],
            slashTriggers: ["ws-design", "sse-audit", "sync-conflict"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/websocket-realtime-architect.md",
        content: [
          "# WebSocket / SSE 实时推送、背压与同步冲突准则",
          "",
          "## 1. 协议克制选型与握手安全",
          "- **单向流优先 SSE**：AI 流式输出、进度播报、通知推送等服务端单向流优先使用标准 HTTP SSE（原生兼容负载均衡、压缩控制、自动重连与 `Last-Event-ID`），仅在高频低延迟双向交互时引入 WebSocket。",
          "- **鉴权不进 URL Query**：WebSocket 连接严禁在 `?token=xxx` 传递长效密钥（会明文落入代理/访问日志），改用同源 `HttpOnly` Cookie、短效单次握手 Ticket（TTL <= 30s）或建连首帧鉴权（超时未鉴权即断开）；订阅任意频道/房间前必校验对象级权限。",
          "",
          "## 2. 心跳、全抖动重连与断线补洞",
          "- **绝不假设 TCP 断开会立刻触发 `close`**：服务端周期发送 ping/心跳并在连续未响应时主动 `terminate()` 回收半开僵尸连接；SSE 需定期发送注释帧 `: keepalive\\n\\n` 防止中间代理空闲切断。",
          "- 开启「强制断线重连指数退避 + 全抖动」时，客户端重连延迟采用 `random(0, min(cap, base * 2^attempt))`，彻底消除服务端重启后的惊群风暴；每个推送事件附带单调递增 `seq` / `eventId`，重连后按游标补拉缺口（超出缓冲窗口则优雅回退全量快照刷新）。",
          "",
          "## 3. 慢消费者背压与资源释放闭环",
          "- 开启「强制限制单连接发送缓冲与背压」时，检查 `ws.bufferedAmount` 或有界队列上限：遇到网络极差消费跟不上的慢客户端，按语义执行**合并最新状态（conflate）/ 丢弃中间帧 / 主动断开让其重连拉快照**，严禁任由单个慢连接撑爆整台网关 OOM。",
          "- 连接关闭、客户端刷新或 `AbortSignal` 触发时，必须在 `finally` 同步解绑房间订阅、清理心跳定时器并中止上游流式任务。",
          "",
          "## 4. 乐观更新与冲突收敛",
          "- 乐观 UI 写操作必须携带唯一 `clientMutationId` 实现重试幂等，并保存变更前快照以在服务端拒绝时精准回滚；多端并发修改同一实体时强制带 `expectedVersion`（CAS）或明确字段级合并/CRDT 规则，杜绝静默覆盖他人编辑。",
        ].join("\n"),
      },
    ],
  },
];
