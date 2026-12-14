import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const PWA_AND_SUPPLY_CHAIN_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "browser-pwa-serviceworker",
      name: "PWA 与 Service Worker 缓存更新专家",
      version: "1.0.0",
      description:
        "专攻渐进式 Web 应用（PWA）与 Service Worker 生命周期：破解 skipWaiting/clients.claim 导致的资源错配白屏、Workbox 缓存策略、Manifest 安装体验与克制 Web Push 权限引导。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["pwa", "workbox", "manifest", "web-push", "offline-app", "cache-lifecycle"],
      settingsSchema: [
        {
          key: "SW_UPDATE_UX_POLICY",
          label: "新版本 Service Worker 激活策略",
          type: "select",
          description: "平衡用户及时获得新版代码与避免运行中懒加载分片 404 白屏的默认策略",
          defaultValue: "prompt-to-reload",
          options: [
            { value: "prompt-to-reload", label: "温和提示用户刷新后平滑切换（推荐，零分片错配）" },
            { value: "next-navigation", label: "等待所有旧标签页关闭后自然激活" },
            { value: "immediate-reload", label: "强制 skipWaiting 并协同触发安全重载" },
          ],
        },
        {
          key: "NEVER_CACHE_SENSITIVE_AUTH",
          label: "严禁缓存带鉴权/隐私敏感的 API 响应",
          type: "boolean",
          description: "审查 Cache Storage 规则，防止退出登录后仍向下一位共享设备用户回放私密数据",
          defaultValue: true,
        },
        {
          key: "REQUIRE_CONTEXTUAL_PUSH_PROMPT",
          label: "Web Push 通知权限必须由用户显式交互触发",
          type: "boolean",
          description: "禁止首屏冷启动直接弹窗索取 Notification 权限导致永久拉黑",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "pwa-audit",
            label: "PWA 清单、安装体验与离线回退全面审计",
            description: "核查 Web App Manifest、图标掩码、iOS Safari 独立模式适配与离线导航兜底",
            template:
              "请对以下 PWA 应用配置与安装体验进行全面审计：\n1. **Web App Manifest**：`start_url`、`scope`、`display`、`theme_color`、`maskable` 自适应图标及 iOS `apple-touch-icon` 补全\n2. **更新与逃生舱**：检查是否存在“旧缓存永远卡死无法更新”的风险，提供紧急注销旧 Worker（Kill-Switch）机制\n3. **离线导航体验**：断网刷新子路由时是否展示清晰有用的离线页而非浏览器恐龙报错\n待审计配置与代码：\n",
          },
          {
            trigger: "sw-cache",
            label: "Service Worker 生命周期与 Workbox 缓存策略审查",
            description: "排查 skipWaiting 引发的懒加载 Chunk 404、无界缓存膨胀与鉴权数据串漏",
            template:
              "请深度审查以下 Service Worker / Workbox 缓存与生命周期代码：\n1. **更新安全（避免白屏）**：`skipWaiting()` + `clients.claim()` 是否会导致已打开旧 HTML 去请求被清理的旧哈希 JS Chunk 报错\n2. **按资源分治策略**：HTML 导航（Network-First）、带内容哈希静态资源（Cache-First + 上限清理）、API 请求（默认不缓存敏感接口或登出必清 Cache）\n3. **缓存配额治理**：设置 `maxEntries` / `maxAgeSeconds` 与旧版本 Cache Name 清理，避免撑爆用户磁盘\n待审查 Worker 代码：\n",
          },
          {
            trigger: "web-push",
            label: "Web Push 通知订阅、VAPID 安全与退订体验设计",
            description: "规范上下文权限引导、VAPID 密钥保护、失效端点（410 Gone）清理与静默免打扰",
            template:
              "请设计或审查以下 **Web Push / Background Sync** 实现：\n1. **克制权限引导**：先用应用内引导卡片解释通知价值，仅在用户主动点击后调用 `Notification.requestPermission()`\n2. **推送可靠性与安全**：VAPID 私钥仅存服务端、正确处理 `404`/`410 Gone` 自动摘除失效订阅、严禁在未加密载荷塞入敏感明文\n3. **点击跳转与去重**：使用 `tag` 合并同类通知，`notificationclick` 优先聚焦已有窗口而非无限开新标签页\n待审查代码：\n",
          },
        ],
        skills: [
          {
            id: "browser-pwa-serviceworker-rules",
            name: "PWA 与 Service Worker 生命周期工程准则",
            description: "skipWaiting 懒加载分片错配防护、Workbox 分层缓存配额、登出清缓存与上下文 Web Push 规范",
            file: "rules/browser-pwa-serviceworker.md",
            activation: "on-demand",
            keywords: [
              "workbox",
              "web app manifest",
              "skipwaiting",
              "web push",
              "background sync",
              "pwa install",
              "离线应用",
              "缓存更新",
              "消息推送",
              "渐进式应用",
            ],
            slashTriggers: ["pwa-audit", "sw-cache", "web-push"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/browser-pwa-serviceworker.md",
        content: [
          "# PWA 与 Service Worker 生命周期工程准则",
          "",
          "## 1. 杜绝“永远卡在旧版”与“切换瞬间 Chunk 404 白屏”",
          "- **切勿无脑调用 `skipWaiting()` + `clients.claim()`**：正在运行旧版 HTML 的标签页被新版 Worker 接管并删掉旧预缓存后，用户一点懒加载路由立刻触发 Chunk 加载失败白屏！",
          "- 稳妥模式：新版进入 `waiting` 态后通过温和提示条邀请用户点击刷新（收到用户确认才 `postMessage({ type: 'SKIP_WAITING' })` 并监听 `controllerchange` 执行一次安全 reload），同时在 HTML 响应上保持 `Cache-Control: no-cache` 确保更新可被发现。",
          "- 永远为 `sw.js` 入口文件本身关闭长效强缓存（`no-cache`），并在部署紧急回退时保留“注销自毁型”空 Worker 逃生方案。",
          "",
          "## 2. 分层缓存与隐私零串漏",
          "- **严禁无脑缓存隐私/鉴权 API**：开启「严禁缓存带鉴权/隐私敏感的 API 响应」时，含 Cookie/Authorization 的私有接口默认走纯网络；如确需离线读缓存，退出登录或切换账号时**必须同步清空全部相关 Cache Storage 与 IndexedDB**。",
          "- 每条运行时缓存策略（Runtime Caching）必须配置 `maxEntries` 与过期清理，并在 `activate` 阶段删除过期版本的 Cache Name，防止长期累积触发浏览器配额驱逐。",
          "",
          "## 3. 克制的安装与 Web Push 体验",
          "- 禁止首屏一进页面就弹 `Notification.requestPermission()`——一旦用户点拒绝，浏览器将永久静音；必须在明确的业务上下文由用户主动点击触发。",
          "- 服务端发送 Web Push 遇到 `404` / `410 Gone` 必须立刻删除失效订阅记录，点击通知时优先 `clients.matchAll` 复用并聚焦已有应用窗口。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "supply-chain-sbom-guardian",
      name: "软件供应链安全、锁文件与 SBOM 护卫",
      version: "1.0.0",
      description:
        "守护开源依赖供应链防线：锁文件篡改与投毒（Typosquatting / postinstall 脚本）审查、可达性 CVE 精准分诊、CycloneDX/SPDX SBOM 生成及安全自动升级护栏。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["supply-chain", "sbom", "lockfile", "cve", "typosquatting", "slsa"],
      settingsSchema: [
        {
          key: "AUDIT_LIFECYCLE_SCRIPTS",
          label: "严格排查 npm/pip 安装期生命周期脚本风险",
          type: "boolean",
          description: "审查 postinstall/install 脚本与 CI 中是否开启 --ignore-scripts 白名单防护",
          defaultValue: true,
        },
        {
          key: "CVE_TRIAGE_BY_REACHABILITY",
          label: "按真实可达性分级处理传递依赖 CVE",
          type: "boolean",
          description: "区分生产运行时可达高危漏洞与仅构建/测试期噪声，避免盲目强升破坏主干",
          defaultValue: true,
        },
        {
          key: "SBOM_STANDARD_FORMAT",
          label: "默认 SBOM 输出标准格式",
          type: "select",
          description: "合规交付或安全扫描时首选的软件物料清单格式",
          defaultValue: "cyclonedx",
          options: [
            { value: "cyclonedx", label: "CycloneDX（安全漏洞与 VEX 生态首选）" },
            { value: "spdx", label: "SPDX（ISO 开源许可合规首选）" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "dep-audit",
            label: "依赖漏洞可达性分诊与最小安全升级方案",
            description: "区分真实可利用高危 CVE 与 devDependencies 噪声，给出锁文件定向修复方案",
            template:
              "请对以下依赖漏洞报告（`npm audit` / `pnpm audit` / Dependabot / Trivy）执行**可达性驱动的精准分诊**：\n1. **真风险 vs 噪声**：区分生产运行时暴露面（如公网输入直达解析器）与仅本地测试/构建期传递依赖\n2. **最小修复路径**：优先升级直接父依赖或定向使用 `overrides`/`resolutions`（并标注后续移除条件），避免 `--force` 盲升主版本炸毁构建\n3. **引入新包准入核查**：评估包维护者声誉、下载量异常、许可证合规与传递依赖膨胀度\n漏洞清单或依赖背景：\n",
          },
          {
            trigger: "sbom-check",
            label: "SBOM 物料清单、CI 溯源（SLSA）与开源协议核查",
            description: "设计自动化 CycloneDX/SPDX SBOM 产出、制品哈希校验与强传染协议告警",
            template:
              "请为以下仓库设计轻量化、可落地的 **SBOM 与构建供应链防护方案**：\n1. **自动化 SBOM 产出**：在发版 CI 中生成 CycloneDX / SPDX 清单并随 Release 归档\n2. **CI 制品完整性**：固定 GitHub Actions 第三方 Action 至完整 Commit SHA（禁止漂移 `@v3` 标签）、收紧 `GITHUB_TOKEN` 最小权限与启用 npm Provenance\n3. **许可证门禁**：识别 AGPL/GPL 等与商业分发冲突的传递依赖许可\n仓库技术栈与发布方式：\n",
          },
          {
            trigger: "lockfile-sec",
            label: "锁文件防篡改、投毒与安装脚本安全审查",
            description: "排查锁文件指向异常镜像/Git URL、仿冒包名（Typosquatting）与恶意 postinstall",
            template:
              "请对以下依赖变更 PR（`package.json` + 锁文件 diff）执行**供应链防投毒安全审查**：\n1. **锁文件异常**：检查 `resolved` 域名是否被偷换为陌生源、是否混入未固定 Commit SHA 的 Git 依赖或缺失 `integrity` SHA-512 校验\n2. **仿冒与劫持信号**：核查拼写相近包名（Typosquatting）、私有包名未加 `@scope` 导致的依赖混淆（Dependency Confusion）\n3. **安装期脚本最小化**：审查新增原生/安装脚本（`preinstall`/`postinstall`），评估 CI 中启用 `--frozen-lockfile` 与脚本白名单\n待审查依赖 diff：\n",
          },
        ],
        skills: [
          {
            id: "supply-chain-sbom-guardian-rules",
            name: "软件供应链安全、锁文件与 SBOM 工程准则",
            description: "锁文件完整性与防投毒审查、可达性 CVE 精准分诊、CI Action SHA 锁定及 CycloneDX/SPDX SBOM 规范",
            file: "rules/supply-chain-sbom-guardian.md",
            activation: "on-demand",
            keywords: [
              "sbom",
              "cyclonedx",
              "spdx",
              "lockfile",
              "typosquatting",
              "slsa",
              "供应链安全",
              "依赖漏洞",
              "锁文件审计",
              "投毒防护",
            ],
            slashTriggers: ["dep-audit", "sbom-check", "lockfile-sec"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/supply-chain-sbom-guardian.md",
        content: [
          "# 软件供应链安全、锁文件与 SBOM 工程准则",
          "",
          "## 1. 锁文件完整与防投毒红线",
          "- **CI 永远冻结锁文件**：构建流水线一律使用 `npm ci` / `pnpm install --frozen-lockfile` / `cargo build --locked`，绝不在 CI 中静默重写锁文件。",
          "- **审查依赖 PR 三必查**：① 核对包名拼写与官方作用域（防 Typosquatting 与内部包 Dependency Confusion）；② 确认锁文件 `resolved` 源一致且全部带 `integrity` 哈希；③ 开启「严格排查安装期生命周期脚本风险」时，警惕新增 `postinstall` 下载二进制或读取环境变量的可疑行为，并评估按包白名单控制脚本执行。",
          "",
          "## 2. 可达性驱动的 CVE 分诊纪律",
          "- 面对几十条扫描告警，**拒绝无脑执行 `npm audit fix --force`**（极易引入跨大版本破坏性回归）。",
          "- 按「生产暴露面 × 实际调用可达性 × 漏洞严重度」排序：优先根治公网可触发的运行时高危 CVE；对仅测试/构建工具链中的低危传递告警记录 VEX 豁免理由并在常规小版本窗口升级。",
          "",
          "## 3. 构建溯源、Action 锁定与 SBOM 合规",
          "- GitHub Actions 引用第三方 Action 必须锁定至**完整 40 位 Commit SHA**（附版本号注释），并将 `permissions` 显式收敛为最小只读。",
          "- 发版流水线自动产出 CycloneDX 或 SPDX 格式 SBOM，顺带校验开源许可证兼容性（重点拦截无意引入商业分发不兼容协议的传递依赖），并开启安全更新冷却期（如 3–7 天）避开零日投毒爆发窗。",
        ].join("\n"),
      },
    ],
  },
];
