import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const DESKTOP_RELEASE_AND_STORYBOOK_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "electron-packaging-updater",
      name: "Electron 打包签名与冷启动优化专家",
      version: "1.0.0",
      description:
        "护航 macOS 代码签名、公证（Notarization）与最小 Entitlements、安全自动更新链路、ASAR / 原生模块打包避坑以及桌面端冷启动体积瘦身。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["electron", "packaging", "codesign", "notarization", "auto-update", "asar"],
      settingsSchema: [
        {
          key: "TARGET_DESKTOP_OS",
          label: "目标分发桌面平台",
          type: "select",
          description: "决定重点覆盖 macOS 签名公证、Windows Authenticode 还是全平台构建矩阵",
          defaultValue: "macos-primary",
          options: [
            { value: "macos-primary", label: "macOS 优先（DMG / ZIP + Hardened Runtime 公证）" },
            { value: "cross-desktop", label: "全平台（macOS + Windows + Linux）" },
          ],
        },
        {
          key: "ENFORCE_MINIMAL_ENTITLEMENTS",
          label: "严控 macOS 最小权限 Entitlements",
          type: "boolean",
          description: "审查 hardenedRuntime 与 entitlements.plist，拦截不必要的调试或禁用库校验放宽",
          defaultValue: true,
        },
        {
          key: "AUDIT_COLD_START_AND_ASAR",
          label: "强检 ASAR 解包与主进程冷启动耗时",
          type: "boolean",
          description: "排查原生 `.node` 模块打包失效、无效大依赖打入安装包与首窗前同步重活",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "mac-sign",
            label: "macOS 代码签名、公证与 Entitlements 审计",
            description: "核查 Hardened Runtime、最小 entitlements.plist、通用/arm64 架构、公证凭据安全与 Gatekeeper 验签",
            template:
              "请审计当前 Electron 应用的 macOS 打包、代码签名与公证配置（`electron-builder` / `electron-forge`）：\n1. 核查 `hardenedRuntime: true`、`entitlements.plist` 最小化原则及第三方二进制/helper/原生 `.node` 模块的嵌套签名完整性\n2. 核实公证采用现代 `notarytool`（CI 密钥严格走环境变量/Keychain，零硬编码）及 `stapler` 装订步骤\n3. 给出本地打包后验证 Gatekeeper 通过的只读验签命令（`codesign --verify --deep --strict` / `spctl -a -vv`）\n目标配置或报错：\n",
          },
          {
            trigger: "auto-update",
            label: "桌面端安全自动更新链路设计与审计",
            description: "保障 HTTPS 签名校验更新源、后台静默下载、不打断运行任务及失败安全回退",
            template:
              "请审查或设计当前 Electron 应用的自动更新链路（`electron-updater` / Squirrel）：\n- 核查更新清单与安装包是否强制 HTTPS + 数字签名校验（防降级与中间人篡改）\n- 检查是否区分后台下载与用户确认重启安装（绝不在用户有活跃 Agent 任务或未保存编辑时强行重启丢状态）\n- 核实 macOS 需 ZIP 载荷配合 Squirrel.Mac、断网/校验失败静默优雅降级与灰度发布通道\n目标代码：\n",
          },
          {
            trigger: "app-size",
            label: "Electron 安装包瘦身与冷启动加速审计",
            description: "排查 devDependencies/测试/map 混入 ASAR、原生模块 unpack 与首窗前同步阻塞",
            template:
              "请对当前 Electron 构建产物与启动链路执行体积瘦身与冷启动提速诊断：\n1. **安装包瘦身**：核查 `files` 白名单是否误把 `tests/`、`docs/`、`.map`、多语 locales、`usage.json` 或冗余构建产物打进 `app.asar`；正确配置 `asarUnpack` 仅放必需原生二进制\n2. **冷启动提速**：追踪 `electron/main.ts` 首窗 `BrowserWindow` 出现前的所有同步 `fs` 读取、重型模块顶层 `import` 与外部 CLI 探测，改为懒加载或首帧后异步执行\n目标配置/入口：\n",
          },
        ],
        skills: [
          {
            id: "electron-packaging-updater-rules",
            name: "Electron 打包签名、安全更新与冷启动优化准则",
            description: "macOS 最小 Entitlements 与公证验签、签名安全自动更新、ASAR 白名单瘦身与首窗冷启动加速清单",
            file: "rules/electron-packaging-updater.md",
            activation: "on-demand",
            keywords: [
              "codesign",
              "notarization",
              "electron-builder",
              "asar",
              "auto-updater",
              "entitlements",
              "应用签名",
              "公证打包",
              "自动更新",
              "冷启动优化",
            ],
            slashTriggers: ["mac-sign", "auto-update", "app-size"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/electron-packaging-updater.md",
        content: [
          "# Electron 打包签名、安全更新与冷启动优化准则",
          "",
          "## 1. macOS 签名、公证与最小 Entitlements 纪律",
          "- 开启「严控 macOS 最小权限 Entitlements」时，启用 `hardenedRuntime: true`，仅声明 Electron 与真实业务确实所需的最小权限（如 V8 JIT），绝不盲目复制开启 `disable-library-validation` 或 `get-task-allow`（会直接导致公证被拒或被动态库注入）。",
          "- 公证一律使用 Apple 现代 `notarytool` 并执行 `xcrun stapler staple` 装订票据；签名证书密码、App Store Connect API Key 等全部通过 CI Secret 注入，严禁进入仓库或构建日志。",
          "- 每次发布前必须实测验签：`codesign --verify --deep --strict --verbose=2` 与 `spctl --assess --type execute -vv`，确保嵌入式辅助二进制、原生 `.node` 模块与 `arm64`/`x64` 架构匹配无误。",
          "",
          "## 2. 安全自动更新与状态守护",
          "- 自动更新源强制 `https://` 且必须校验安装包代码签名（严禁禁用签名核验）；macOS `Squirrel.Mac` 更新必须发布配套 `.zip` 制品，不能只产出 `.dmg`。",
          "- **永不粗暴打断用户工作**：后台下载完成后先轻提示「新版本已就绪，重启更新」，在执行 `quitAndInstall` 前确认无正在运行的子进程/未保存草稿，且在离线或下载损坏时保持旧版本完好可用。",
          "",
          "## 3. ASAR 打包白名单与冷启动极速首窗",
          "- 开启「强检 ASAR 解包与主进程冷启动耗时」时，在打包配置中使用**严格 `files` 白名单**只包含 `out/**` 与必需运行时资源，明确排除 `tests/**`、`docs/**`、`*.map`、`usage.json` 与未用依赖；仅对子进程可执行文件或原生 `.node` 模块精确配置 `asarUnpack`。",
          "- **缩短首窗呈现时间（Time-to-First-Window）**：主进程入口先创建窗口框架与关键 IPC，再把非首帧必需的 CLI 环境探测、插件远端刷新与重型依赖延后至窗口 `ready-to-show` 之后异步懒加载。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "storybook-design-qa",
      name: "Storybook 组件文档与视觉走查 QA 专家",
      version: "1.0.0",
      description:
        "以全状态组件矩阵（空态/加载/报错/超长中英文本/窄屏/深浅色）、Storybook 交互 play 测试与低噪视觉回归规范保障 UI 组件库零走样。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["storybook", "design-qa", "visual-regression", "ui-components", "tokens", "testing"],
      settingsSchema: [
        {
          key: "STORY_CSF_STYLE",
          label: "Storybook 编写规范",
          type: "select",
          description: "控制生成 Story 时采用的 CSF3 + TypeScript satisfies 写法与交互测试粒度",
          defaultValue: "csf3-play",
          options: [
            { value: "csf3-play", label: "CSF3 TypeScript + play 交互验证（推荐）" },
            { value: "csf3-docs", label: "CSF3 轻量状态矩阵与文档优先" },
          ],
        },
        {
          key: "REQUIRE_EDGE_STATE_STORIES",
          label: "强制覆盖极端文案、窄屏与异常态",
          type: "boolean",
          description: "除理想态外必须覆盖空态、加载态、报错态、超长 CJK/URL 文本与深浅色主题",
          defaultValue: true,
        },
        {
          key: "GUARD_VISUAL_FLAKINESS",
          label: "视觉回归快照强制锁定确定性输入",
          type: "boolean",
          description: "禁用随机数据、动态当前时间与不稳定异步动画，防止像素对比频繁误报",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "story-craft",
            label: "编写全状态矩阵 Storybook (CSF3) 与 play 测试",
            description: "覆盖默认/交互/空态/加载/报错/极端长文本/深浅色，附确定性交互断言",
            template:
              "请为以下 UI 组件编写高质量 CSF3 TypeScript Story 文件：\n1. 覆盖完整状态矩阵：`Default`、`Loading`、`Empty`、`Error`、`LongCjkAndUrlOverflow`（压力测试换行与截断）、`NarrowViewport` 及 `Disabled`/`ReadOnly`\n2. 使用 `Meta<typeof Component>` + `StoryObj` 严格类型，零随机值/零 `new Date()` 确保快照确定\n3. 为核心交互（打开/键盘操作/提交反馈）编写干净的 `play` 交互验证\n目标组件：\n",
          },
          {
            trigger: "visual-diff",
            label: "视觉回归防误报与设计还原走查",
            description: "排查快照抖动源（字体/动画/时间/网络），并核对间距、对齐、截断与深浅色一致性",
            template:
              "请对以下组件或视觉回归配置执行设计走查与防抖动审计：\n- 定位导致视觉快照（Chromatic / Playwright Screenshot）频繁误报的根因：未锁定时间、随机头像、无限旋转 spinner、Web 字体加载竞态与亚像素滚动条差异\n- 逐项走查视觉还原细节：基线对齐、内紧外松间距、hover/focus-visible 态、深浅色对比度与极端内容溢出\n目标范围：\n",
          },
          {
            trigger: "token-audit",
            label: "组件库 Design Token 覆盖率与变体一致性审计",
            description: "核查 Props 变体命名一致、颜色/字号/圆角/间距是否 100% 消费语义 Token 而无魔法值",
            template:
              "请对以下 UI 组件目录执行 Design Token 一致性与 API 卫生审计：\n1. 揪出散落硬编码色值、不一致的圆角/边框透明度、随意魔法像素间距与破坏深浅色切换的局部覆写\n2. 核查同类组件的变体 Props 命名是否一致（`size`、`variant`、`disabled`、`loading`），消除重复造轮子组件\n3. 给出低风险收敛重构顺序\n组件范围：\n",
          },
        ],
        skills: [
          {
            id: "storybook-design-qa-rules",
            name: "Storybook 状态矩阵、视觉回归与设计走查准则",
            description: "极端状态全覆盖、CSF3 + play 交互验证、零抖动确定性快照与语义 Token 走查清单",
            file: "rules/storybook-design-qa.md",
            activation: "on-demand",
            keywords: [
              "storybook",
              "chromatic",
              "visual regression",
              "play function",
              "component states",
              "组件文档",
              "视觉回归",
              "状态矩阵",
              "设计走查",
              "组件验收",
            ],
            slashTriggers: ["story-craft", "visual-diff", "token-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/storybook-design-qa.md",
        content: [
          "# Storybook 状态矩阵、视觉回归与设计走查准则",
          "",
          "## 1. 超越“理想图”：完整组件状态矩阵",
          "- 开启「强制覆盖极端文案、窄屏与异常态」时，任何共享业务组件验收或 Story 必须覆盖真实生产中最易崩坏的 6 种状态：",
          "  1. **Default**（真实典型数据）；",
          "  2. **Empty**（零数据空态与清晰行动引导）；",
          "  3. **Loading / Streaming**（骨架屏或渐进态无布局跳动）；",
          "  4. **Error / Disabled**（报错文案可读、禁用态对比度辨识清晰）；",
          "  5. **Extreme Content**（超长中英混排标题、无空格超长文件路径/URL、100+ 列表项）；",
          "  6. **Viewport & Theme**（窄分屏容器 + 浅色/深色双主题）。",
          "",
          "## 2. 确定性视觉回归防抖动纪律",
          "- 开启「视觉回归快照强制锁定确定性输入」时，Story 夹具数据**严禁使用 `Math.random()`、未固定的 `new Date()`、外部不可控图片 URL 或依赖实时网络响应**。",
          "- 截图前确保 Web 字体就绪（`document.fonts.ready`）、关闭或暂停无限循环动画（配合 `prefers-reduced-motion: reduce`），避免把 1px 字体渲染抖动变成人人忽略的噪音告警。",
          "",
          "## 3. CSF3、`play` 交互验证与 Token 卫生",
          "- 采用现代 CSF3 + TypeScript（`satisfies Meta<typeof Comp>`）保持 Props 自动同步；在 `play` 函数中使用语义定位器（`within(canvasElement).getByRole(...)`）验证键盘可达性、`Escape` 关闭与关键状态跃迁。",
          "- 设计走查坚持核对三点：全部颜色/边框/圆角消费语义 Token 无散落魔法值、同类控件高度与内边距对齐统一阶梯、所有可聚焦控件具备清晰 `:focus-visible` 焦点环。",
        ].join("\n"),
      },
    ],
  },
];
