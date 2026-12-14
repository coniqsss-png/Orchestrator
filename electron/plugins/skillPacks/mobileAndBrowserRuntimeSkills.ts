import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const MOBILE_AND_BROWSER_RUNTIME_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "mobile-crossplatform-pro",
      name: "React Native 与 Flutter 跨端移动专家",
      version: "1.0.0",
      description:
        "深耕 React Native 新架构（JSI / Reanimated UI 线程动效 / 长列表复用）与 Flutter 细粒度重建控制、Isolate 卸载及原生级移动手势体验。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["react-native", "flutter", "mobile", "reanimated", "performance", "ux"],
      settingsSchema: [
        {
          key: "MOBILE_FRAMEWORK",
          label: "目标跨端移动框架",
          type: "select",
          description: "默认按仓库配置自动识别，也可固定聚焦 React Native 或 Flutter 最佳实践",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（React Native / Flutter）" },
            { value: "react-native", label: "React Native / Expo（新架构优先）" },
            { value: "flutter", label: "Flutter / Dart" },
          ],
        },
        {
          key: "GUARD_UI_THREAD_BUDGET",
          label: "严守 60/120fps 帧预算与主线程隔离",
          type: "boolean",
          description: "拦截滚动与手势热路径中的 JS 线程通信阻塞、整树重建与主线程重计算",
          defaultValue: true,
        },
        {
          key: "AUDIT_GESTURE_AND_SAFEAREA",
          label: "强检刘海安全区、键盘避让与触控热区",
          type: "boolean",
          description: "同步核查 SafeArea、软键盘遮挡、44pt/48dp 最小触控尺寸与弱网容错",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "rn-perf",
            label: "React Native 列表、JSI 与动效性能优化",
            description: "排查 FlatList/FlashList 掉帧、JS 线程阻塞、非 UI 线程动画、大图内存与冷启动耗时",
            template:
              "请对以下 React Native / Expo 页面或组件执行性能与流畅度审计：\n1. **长列表与重渲染**：核查是否误用 `ScrollView` 渲染大列表、`FlatList`/`FlashList` 的 `keyExtractor`、内联 `renderItem` 回调与 `memo` 失效\n2. **UI 线程动效与手势**：排查在 JS 线程驱动高频手势/滚动动画的问题（改用 Reanimated worklet + Gesture Handler 留在 UI 线程）\n3. **启动与原生桥接**：检查同步重计算、高频跨桥通信、未缓存/未下采样大图及生产遗留 `console.log`\n目标代码：\n",
          },
          {
            trigger: "flutter-review",
            label: "Flutter 重建作用域、Isolate 与内存审查",
            description: "排查整页 setState/Provider 过宽监听、遗漏 const、Build 内副作用、Isolate 阻塞与控制器泄漏",
            template:
              "请审查以下 Flutter / Dart Widget 树与状态管理代码：\n1. **重建范围控制**：定位顶层 `setState` 或过宽 `Provider`/`Riverpod`/`Bloc` 订阅引发的级联重建，改用局部 `select` / `ValueListenableBuilder` / `const` 子树与独立小 Widget\n2. **帧率与并发**：排查 `build()` 内执行排序/IO/创建 Controller、主 Isolate 重 JSON/加解密（应下沉 `Isolate.run`）及滥用 `Opacity`/`saveLayer` 离屏开销\n3. **生命周期清理**：核实所有 `AnimationController`、`TextEditingController`、`FocusNode` 与 `StreamSubscription` 均在 `dispose()` 正确释放\n目标代码：\n",
          },
          {
            trigger: "mobile-ux",
            label: "移动端原生手感、安全区与弱网体验评审",
            description: "核查手势冲突、安全区/软键盘避让、触控热区、触觉反馈与离线/慢网容错",
            template:
              "请从原生级移动端产品体验视角评审以下页面与交互：\n- 安全区（刘海/灵动岛/底部手势条）、软键盘弹出避让与滚动收起键盘细节\n- 最小触控热区（iOS >= 44×44pt / Android >= 48×48dp）、按压反馈、侧滑返回与嵌套滚动手势冲突\n- 弱网/断网骨架屏、重试与防连点提交保护\n目标页面：\n",
          },
        ],
        skills: [
          {
            id: "mobile-crossplatform-pro-rules",
            name: "React Native 与 Flutter 跨端流畅度及移动体验准则",
            description: "RN UI 线程 worklet/列表复用、Flutter 局部重建/Isolate/dispose 闭环与原生移动手势安全区清单",
            file: "rules/mobile-crossplatform-pro.md",
            activation: "on-demand",
            keywords: [
              "react native",
              "flutter",
              "reanimated",
              "jsi",
              "dart",
              "expo",
              "跨端性能",
              "列表掉帧",
              "移动手势",
              "组件重建",
            ],
            slashTriggers: ["rn-perf", "flutter-review", "mobile-ux"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/mobile-crossplatform-pro.md",
        content: [
          "# React Native 与 Flutter 跨端流畅度及移动体验准则",
          "",
          "## 1. React Native 帧率与新架构纪律",
          "- **动效与手势留驻 UI 线程**：高频手势拖拽、吸顶折叠与滚动联动动画统一使用 `react-native-reanimated` worklet 与 `react-native-gesture-handler`，杜绝在每帧滚动回调里把事件跨线程发回 JS 再 `setState`。",
          "- **长列表优化**：严禁用 `ScrollView` 渲染无界列表；`FlatList` / `FlashList` 必须提供稳定 `keyExtractor`、缓存 `renderItem`、拆分轻量纯展示项组件，并在异构列表中使用 `getItemType` 提升复用命中。",
          "- **图片与内存卫生**：使用带磁盘缓存与尺寸降采样的现代图片组件，避免把原图全尺寸解码进内存；及时解绑原生事件订阅、清理定时器并移除热路径调试日志。",
          "",
          "## 2. Flutter 重建收敛与 Isolate 并发规范",
          "- **把状态监听下沉到最小叶子**：拒绝在页面根部宽泛 `watch` 整个状态对象；使用 `select`、`Consumer`、`ValueListenableBuilder` 与 `const` 构造函数锁定不变子树；拆分独立 `StatelessWidget` 类替代返回巨型 Widget 的辅助方法。",
          "- **守护 UI Isolate**：`build()` 必须保持纯快无副作用；重型 JSON 解析、压缩、加解密或图像处理使用 `Isolate.run(...)` 卸载到后台 Isolate；长列表始终用 `ListView.builder` / `SliverList`，谨慎使用触发 `saveLayer` 的 `Opacity`（单图片改用 `AnimatedOpacity` / 颜色透明通道）与过度 `BackdropFilter`。",
          "- **资源释放零遗漏**：凡在 `State` 中创建的 `AnimationController`、`ScrollController`、`TextEditingController`、`FocusNode`、`Timer` 与 `StreamSubscription`，必须在 `dispose()` 中成对释放，异步回调恢复前必查 `if (!mounted) return;`。",
          "",
          "## 3. 原生级移动体验底线",
          "- 开启「强检刘海安全区、键盘避让与触控热区」时，全页面正确适配 `SafeArea`、软键盘避让与点击空白收起键盘；所有可点元素热区 >= 44pt/48dp（图标外扩 `hitSlop`）；关键写按钮内置防连点锁、弱网超时与优雅重试反馈。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "browser-ext-wasm-builder",
      name: "浏览器扩展（MV3）与 WebAssembly 工程师",
      version: "1.0.0",
      description:
        "严守 Manifest V3 无状态 Service Worker 生命周期、最小权限与消息边界安全，并规范 WebAssembly Worker 离线计算、零冗余内存桥接与严格 CSP。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["chrome-extension", "mv3", "wasm", "webassembly", "csp", "worker"],
      settingsSchema: [
        {
          key: "EXTENSION_TARGET",
          label: "目标浏览器运行时范围",
          type: "select",
          description: "决定是否兼顾 Chrome/Edge 与 Firefox/Safari 的 WebExtension API 差异",
          defaultValue: "chromium-mv3",
          options: [
            { value: "chromium-mv3", label: "Chromium Manifest V3（Chrome / Edge）" },
            { value: "cross-browser-mv3", label: "跨浏览器 WebExtension MV3（含 Firefox / Safari）" },
          ],
        },
        {
          key: "MINIMAL_HOST_PERMISSIONS",
          label: "强制最小权限与零宽泛通配",
          type: "boolean",
          description: "优先 activeTab 与按需可选权限，严查不必要的 <all_urls> 与敏感权限申请",
          defaultValue: true,
        },
        {
          key: "OFFLOAD_WASM_TO_WORKER",
          label: "重型 Wasm 计算强制下沉 Worker",
          type: "boolean",
          description: "避免大模块编译或 CPU 密集型 Wasm 调用阻塞浏览器主线程与 UI 交互",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ext-manifest",
            label: "Manifest V3 清单、权限与 Service Worker 审计",
            description: "核查最小权限声明、Service Worker 休眠状态丢失、顶层事件注册与跨脚本消息鉴权",
            template:
              "请对以下浏览器扩展 `manifest.json`、Service Worker 与 Content Script 执行 MV3 架构与安全审计：\n1. **权限收敛**：识别过度宽泛的 `permissions` / `host_permissions`（如 `<all_urls>`、`tabs`），给出 `activeTab` / `optional_host_permissions` 最小替代方案\n2. **SW 生命周期可靠性**：排查依赖内存全局变量、`setTimeout` 长定时或异步注册监听器导致 SW 休眠唤醒后丢失事件/状态的隐患\n3. **消息边界安全**：核实 `onMessage` / `onMessageExternal` 是否校验 `sender.id`/`sender.origin` 并采用严格运行时 Schema 校验\n目标代码：\n",
          },
          {
            trigger: "wasm-bridge",
            label: "WebAssembly Worker 桥接与内存生命周期审计",
            description: "优化流式编译、Worker 卸载、Transferable 零拷贝传递与线性内存显式释放防泄漏",
            template:
              "请审计以下 JS/TS 与 WebAssembly（Rust wasm-bindgen / Emscripten / AssemblyScript）互操作代码：\n1. **加载与线程隔离**：是否采用 `WebAssembly.instantiateStreaming` 并把重计算放入 Web Worker，避免主线程卡顿\n2. **边界拷贝与内存安全**：排查循环内高频跨 JS<->Wasm 边界调用、冗余数组拷贝（优先 `Transferable` / 批量共享缓冲区）及忘记释放手管内存/句柄导致的线性内存泄漏\n3. **异常与特性降级**：核实 Wasm trap 错误边界捕获及 `SharedArrayBuffer` 所需 COOP/COEP 响应头约束\n目标代码：\n",
          },
          {
            trigger: "sandbox-csp",
            label: "扩展 CSP、沙箱页与 DOM 注入安全加固",
            description: "排查 XSS/innerHTML 注入、远程代码违规、web_accessible_resources 暴露与 Shadow DOM 隔离",
            template:
              "请对以下浏览器扩展或 WebAssembly 沙箱页面的安全策略执行加固审查：\n- 核查 `content_security_policy`（严禁远程托管脚本与 `unsafe-eval`，Wasm 仅按需最小放行 `wasm-unsafe-eval`）\n- 检查 Content Script 向宿主页面注入 UI 是否通过 Shadow DOM 隔离、是否严禁把不可信页面数据拼入 `innerHTML`\n- 收敛 `web_accessible_resources` 的 `matches` 范围，防范指纹探测与跨站滥用\n目标文件：\n",
          },
        ],
        skills: [
          {
            id: "browser-ext-wasm-builder-rules",
            name: "Manifest V3 浏览器扩展与 WebAssembly 工程安全准则",
            description: "MV3 无状态 SW 与最小权限、消息边界零信任、Wasm Worker 卸载与线性内存零泄漏清单",
            file: "rules/browser-ext-wasm-builder.md",
            activation: "on-demand",
            keywords: [
              "manifest v3",
              "chrome extension",
              "webassembly",
              "wasm bridge",
              "service worker",
              "content script",
              "浏览器扩展",
              "沙箱隔离",
              "内存桥接",
              "内容安全策略",
            ],
            slashTriggers: ["ext-manifest", "wasm-bridge", "sandbox-csp"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/browser-ext-wasm-builder.md",
        content: [
          "# Manifest V3 浏览器扩展与 WebAssembly 工程安全准则",
          "",
          "## 1. Manifest V3 Service Worker 瞬态生命周期铁律",
          "- **永远假设 Service Worker 30 秒后就会被回收**：严禁把业务状态、会话缓存或定时器句柄仅存于模块全局变量中！必须持久化至 `chrome.storage.session` / `chrome.storage.local`（或 IndexedDB），定时任务一律用 `chrome.alarms` 替代 `setTimeout`/`setInterval`。",
          "- **顶层同步注册监听**：所有 `chrome.*.addListener` 必须在脚本顶层同步注册，切忌在 `async` 回调后再绑定，否则冷启动唤醒事件会直接丢失。",
          "",
          "## 2. 最小权限与不可信宿主页面隔离",
          "- 开启「强制最小权限与零宽泛通配」时，能用 `activeTab`、`scripting` 或 `optional_host_permissions` 按需授权就绝不申请 `<all_urls>`；`web_accessible_resources` 严格限定具体域名白名单，严防网页探测扩展指纹。",
          "- **零信任消息边界**：Content Script 处在与第三方网页共享 DOM 的弱信任环境；Background/SW 处理消息必须校验 `sender` 来源并对 payload 做运行时 Schema 校验；向宿主网页注入 UI 一律使用 Shadow DOM 样式隔离且禁止将不可信文本写入 `innerHTML`。",
          "- 严禁加载或执行任何远程托管 JS 代码（MV3 商店红线），CSP 禁止 `unsafe-eval`，仅在真实运行 Wasm 时最小化声明 `wasm-unsafe-eval`。",
          "",
          "## 3. WebAssembly 性能与线性内存安全",
          "- 开启「重型 Wasm 计算强制下沉 Worker」时，使用 `WebAssembly.instantiateStreaming` 加载并把解析/编译/重计算放入独立 Web Worker，主线程通过消息 + `ArrayBuffer` Transferable 零拷贝交换大块二进制数据。",
          "- **粗粒度批处理跨越边界**：减少循环内逐元素高频跨越 JS <-> Wasm 调用，改为批量读写线性内存视图；警惕 Wasm 内存扩容（`memory.grow`）会使既有 `Uint8Array` 视图立即 detached 失效。",
          "- **显式释放防泄漏**：使用 `wasm-bindgen` / 手动堆分配对象时在 `try/finally` 中显式调用 `.free()` 清理；涉及多线程 `SharedArrayBuffer` 时核实服务端已正确配置 `COOP` + `COEP` 跨源隔离头并提供单线程降级路径。",
        ].join("\n"),
      },
    ],
  },
];
