import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const EDGE_DNS_QUIC_AND_NOTIFY_HUB_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "dns-http3-quic-edge-sec",
      name: "边缘域名切换、HTTP/3 (QUIC) 与 WAF 专家",
      version: "1.0.0",
      description:
        "护航零中断域名迁移与边缘网络加速安全：切换前 TTL 预降权、Apex CNAME 展平、CAA/HSTS Preload 避坑、HTTP/3 0-RTT 防重放安全约束及低误杀边缘 WAF 规则治理。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["http3", "quic", "0-rtt", "hsts", "caa", "waf", "domain-cutover"],
      settingsSchema: [
        {
          key: "PREFER_WAF_LOG_BEFORE_BLOCK",
          label: "新增 WAF 拦截规则必须先经观察（Log/Simulate）阶段再切阻断",
          type: "boolean",
          description: "防止激进正则或地区规则在上线瞬间大面积误杀正常客户与合作方 Webhook",
          defaultValue: true,
        },
        {
          key: "BLOCK_NON_IDEMPOTENT_0RTT",
          label: "启用 HTTP/3 0-RTT 时严格限制仅允许幂等安全请求",
          type: "boolean",
          description: "禁止 POST/PUT/DELETE 或支付/状态变更请求在 0-RTT Early Data 中执行以防重放攻击",
          defaultValue: true,
        },
        {
          key: "HSTS_ROLLOUT_STAGE",
          label: "HSTS 策略默认推进阶段",
          type: "select",
          description: "控制全站 HTTPS 强制策略的渐进收紧节奏，避免误锁未就绪子域",
          defaultValue: "gradual-short-ttl",
          options: [
            { value: "gradual-short-ttl", label: "渐进加长 max-age（300s -> 1周 -> 1年，确认后再 preload，推荐）" },
            { value: "strict-preload-ready", label: "全子域已验证 HTTPS，可启用 includeSubDomains + preload" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "dns-audit",
            label: "零停机域名迁移、TTL 预降权与 CAA / HSTS 安全核查",
            description: "规划域名切流时间表、Apex 记录展平、CAA 签发限制与防锁死 HSTS 渐进上线",
            template:
              "请为以下域名配置或零停机切流迁移执行全面审计与计划制定：\n1. **零中断切换顺序**：切流前至少提前 1 个旧 TTL 周期将目标记录 TTL 降至 60s -> 新旧后端双活并保持旧端观测 -> 切解析 -> 验证全球递归缓存收敛后再恢复常规 TTL\n2. **安全记录补齐**：Apex 裸域采用 ALIAS/CNAME Flattening（禁非法裸域 CNAME）、补齐 `CAA` 锁定允许签发证书的 CA、`DNSSEC` 切换顺序核对\n3. **HSTS 避坑**：严禁未核清所有历史子域就一步加上 `includeSubDomains; preload` 导致内部子域不可逆失联\n当前域名记录与迁移目标：\n",
          },
          {
            trigger: "http3-tune",
            label: "HTTP/3 (QUIC) 加速、UDP 443 回退与 0-RTT 防重放审查",
            description: "核查 Alt-Svc 宣告、企业防火墙阻断 UDP 时平滑降级 H2 及 0-RTT 幂等安全门禁",
            template:
              "请审查并调优以下 **HTTP/3 (QUIC)** 边缘与网关配置：\n1. **协议宣告与无感回退**：正确下发 `Alt-Svc: h3=\":443\"; ma=86400` 并确认 UDP 443 被企业网络封禁时浏览器可毫秒级无感回退 HTTP/2\n2. **0-RTT Early Data 安全底线**：核查是否对携带 `Early-Data: 1` 的非幂等请求返回 `425 Too Early` 或仅对只读 GET 放行，彻底杜绝网络重放引发重复提交\n3. **拥塞与连接迁移**：验证弱网切 Wi-Fi/5G 场景下的连接保持与 MTU 探测配置\n当前边缘/网关配置：\n",
          },
          {
            trigger: "waf-rules",
            label: "边缘 WAF 规则编写、误杀治理与源站隐匿加固",
            description: "设计分层 WAF 规则、先观察后阻断上线法及锁死源站防绕过直连攻击",
            template:
              "请审查或设计以下**边缘 WAF 与源站防护策略**：\n1. **防绕过直连源站**：源站安全组/mTLS 仅允许 CDN/边缘网段访问，防止攻击者查历史解析 IP 绕过 WAF 直打源站\n2. **低误杀上线纪律**：新规则先挂 `Log`/`Simulate` 跑 24–72 小时排查对富文本 JSON、合作方回调与移动端 SDK 的误拦截，再切 `Challenge`/`Block`\n3. **精准放行与观测**：按规则 ID 记录命中采样日志并配备清晰错误参考码，方便快速定位误封\n防护目标与流量特征：\n",
          },
        ],
        skills: [
          {
            id: "dns-http3-quic-edge-sec-rules",
            name: "边缘域名切换、HTTP/3 (QUIC) 与 WAF 工程准则",
            description: "TTL 预降权零中断切换、CAA 与渐进 HSTS、HTTP/3 0-RTT 防重放（425 Too Early）及源站隐匿低误杀 WAF",
            file: "rules/dns-http3-quic-edge-sec.md",
            activation: "on-demand",
            keywords: [
              "http/3",
              "quic",
              "0-rtt",
              "hsts policy",
              "caa record",
              "waf ruleset",
              "域名切换",
              "边缘防火墙",
              "零往返重放",
              "解析预降权",
            ],
            slashTriggers: ["dns-audit", "http3-tune", "waf-rules"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/dns-http3-quic-edge-sec.md",
        content: [
          "# 边缘域名切换、HTTP/3 (QUIC) 与 WAF 工程准则",
          "",
          "## 1. 零中断域名切换与 HSTS / CAA 避坑",
          "- **切流前必须提前降 TTL**：若旧记录 TTL 为 3600s，至少提前 1–2 小时先降至 `60s`，待全网缓存过期再切换目标地址；切换后保持旧集群运行至旧解析流量归零再下线，严禁秒停旧源站。",
          "- **HSTS Preload 是一条极难反悔的单行道**：必须从短 `max-age=300` 起步逐级验证所有子域均支持 HTTPS，确认无遗漏后再启用 `includeSubDomains` 与 `preload`；同时配置 `CAA` 记录限制合法证书颁发机构。",
          "",
          "## 2. HTTP/3 (QUIC) 加速与 0-RTT 防重放底线",
          "- 启用 HTTP/3 时确保 TCP 443（HTTP/2）与 UDP 443 同时健康可用，以便在封锁 UDP 的公司内网环境自动无感回退。",
          "- **严格管住 0-RTT Early Data**：0-RTT 数据包天然可被中间网络重放！开启「严格限制仅允许幂等安全请求」时，对任何带 `Early-Data: 1` 的非幂等写入请求一律拒收并返回 `425 Too Early`，严禁用于下单、转账或状态变更。",
          "",
          "## 3. 锁死源站与低误杀 WAF 治理",
          "- **不能只给边缘上 WAF 却把源站公网 IP 裸露在外**：通过源站防火墙白名单或 Authenticated Origin Pulls（mTLS）彻底封堵绕过边缘的直连攻击。",
          "- 新增自定义 WAF 规则一律先走 `Log / Simulate` 观察真实误杀（重点盯富文本编辑接口、GraphQL 查询体与合作方回调），确认零误伤再切阻断并附带可追踪 Ray/Request ID。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "notification-inbox-push-hub",
      name: "多渠道通知中心与站内信收件箱架构师",
      version: "1.0.0",
      description:
        "构建克制不骚扰的多渠道通知中枢：站内信收件箱、Push/邮件/IM 智能路由扇出、按用户时区生效的免打扰与偏好矩阵、高频事件折叠摘要及无锁未读红点计数。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["notifications", "inbox", "digest", "quiet-hours", "unread-badge", "fanout"],
      settingsSchema: [
        {
          key: "NOTIFICATION_ROUTING_POLICY",
          label: "多渠道路由默认防打扰策略",
          type: "select",
          description: "控制同一事件是否同时轰炸所有渠道，还是按在线状态智能降噪",
          defaultValue: "presence-aware-cascade",
          options: [
            { value: "presence-aware-cascade", label: "在线优先站内信，离线再延迟补发 Push/邮件（推荐）" },
            { value: "explicit-channel-prefs", label: "严格按用户分类偏好矩阵独立并行投递" },
          ],
        },
        {
          key: "ENABLE_DIGEST_COLLAPSING",
          label: "对高频同类事件默认启用窗口折叠与摘要合并",
          type: "boolean",
          description: "将 5 分钟内同一对象上的多次评论/点赞合并为 1 条高信噪比摘要，防止通知轰炸",
          defaultValue: true,
        },
        {
          key: "RESPECT_USER_QUIET_HOURS",
          label: "非紧急安全类通知强制尊重用户本地时区免打扰时段",
          type: "boolean",
          description: "安全告警始终直达，常规协作通知在用户夜间静音或延至次日早晨汇总",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "notify-hub",
            label: "多渠道通知中心（站内信 / Push / 邮件）扇出架构设计",
            description: "设计统一事件触发、在线感知降噪路由、幂等去重与跨端已读状态同步",
            template:
              "请为以下产品设计高扩展、低打扰的**多渠道通知中心架构**：\n1. **统一事件到多渠道路由**：业务只发领域事件，由通知中枢根据用户偏好、在线状态（Presence）与免打扰时段决定投递站内信、移动 Push、邮件或 Slack\n2. **防骚扰与去重**：用 `(recipientId, collapseKey, window)` 防止重复推送；用户已在站内打开读完后，自动取消待发的延迟邮件/Push\n3. **高性能未读红点与跨端同步**：设计无热点锁争用的未读计数与「全部标为已读」游标水位线，支持多标签页/多端秒级清红点\n产品协作场景与渠道列表：\n",
          },
          {
            trigger: "digest-batch",
            label: "高频通知折叠（Collapsing）与定时摘要（Digest）设计",
            description: "将连续评论/提及合并为清晰摘要（如“张敏等 3 人评论了 PR #42”），兼顾时效与降噪",
            template:
              "请为以下高频互动场景设计**通知窗口折叠与摘要合并（Digest Batching）机制**：\n1. **分桶键与滑动/固定窗口**：按 `(userId, topic/entityId, category)` 聚合同类动态，避免 10 秒连弹 15 条推送把用户逼到关闭全部通知\n2. **动态更新而非重复堆叠**：在站内信中就地更新同一聚合卡片的参与者列表与最新时间；在移动端推送用统一 `collapseId` 覆盖旧横幅\n3. **紧急通道直通**：明确 `@mention`、安全登录告警、审批阻塞等即时事件绕过摘要延迟\n高频通知场景描述：\n",
          },
          {
            trigger: "pref-matrix",
            label: "用户通知偏好矩阵、时区免打扰与合规退订建模",
            description: "设计简洁不令人困惑的分类×渠道偏好模型、安全必达白名单与跨时区静音窗口",
            template:
              "请设计清晰易懂、易于演进的**用户通知偏好矩阵（Preference Matrix）**：\n1. **分层偏好继承**：全局总开关 / 免打扰时段（基于用户 IANA 时区） -> 业务分类（安全必达 / 提及回复 / 系统动态 / 周期摘要） -> 渠道（站内 / Push / 邮件）\n2. **稀疏存储与优雅默认值**：仅持久化用户显式改过的覆写项，方便新增通知类别时平滑下发合理默认配置\n3. **权限校验与取消订阅**：取消关注某个主题或被移出项目时立即停止该对象全部后续通知（防离职/退群后继续泄漏私密标题）\n产品通知类别清单：\n",
          },
        ],
        skills: [
          {
            id: "notification-inbox-push-hub-rules",
            name: "多渠道通知中心与站内信收件箱准则",
            description: "在线感知防轰炸路由、窗口折叠与摘要合并、基于用户时区免打扰、权限撤回即停推及水位线未读计数",
            file: "rules/notification-inbox-push-hub.md",
            activation: "on-demand",
            keywords: [
              "notification inbox",
              "quiet hours",
              "digest batching",
              "unread counter",
              "channel fanout",
              "preference matrix",
              "消息中心",
              "免打扰时段",
              "通知合并",
              "未读红点",
            ],
            slashTriggers: ["notify-hub", "digest-batch", "pref-matrix"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/notification-inbox-push-hub.md",
        content: [
          "# 多渠道通知中心与站内信收件箱准则",
          "",
          "## 1. 把用户的注意力当稀缺资源：在线感知与窗口折叠",
          "- **绝不同步轰炸所有渠道**：业务层只发语义通知事件；若用户此刻正在应用内活跃且已读该会话，自动抑制后续延迟 Push 与邮件，避免用户电脑和手机同时连响。",
          "- **高频事件必做折叠摘要**：按 `(recipientId, entityId, category)` 设短聚合窗，把连发动态合并为「张敏等 3 人评论了文档」，站内信就地更新聚合项、推送端用 `collapseId` 覆盖旧通知，仅对安全/紧急审批走即时直通。",
          "",
          "## 2. 偏好矩阵、时区免打扰与权限同步撤回",
          "- 通知偏好按「业务类别 × 渠道」稀疏存储用户覆写，**明确区分不可关闭的安全/账单必达通知与可自由关闭的协作/营销通知**；非紧急渠道严格按用户 IANA 时区执行 Quiet Hours 静音或顺延次晨汇总。",
          "- **防退群/降权后泄密**：发件扇出前（以及点击打开前）必须复核接收者是否仍拥有目标对象的读权限，杜绝成员离职或被移出私有项目后依然收到带正文摘要的邮件/推送。",
          "",
          "## 3. 高性能未读红点与「一键全读」",
          "- 严禁每次页面刷新都 `SELECT COUNT(*) FROM notifications WHERE read = false` 扫全表！使用独立有界未读计数（如显示 `99+`）配合 `markedAllReadBefore` 时间水位线实现 O(1) 「全部标为已读」，并通过长连接/事件同步多设备瞬间消红点。",
        ].join("\n"),
      },
    ],
  },
];
