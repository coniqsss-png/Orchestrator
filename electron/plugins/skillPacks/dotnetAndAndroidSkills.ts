import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const DOTNET_AND_ANDROID_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "dotnet-csharp-engineer",
      name: ".NET 8/9 与 C# 后端工程专家",
      version: "1.0.0",
      description:
        "守护现代 C# / ASP.NET Core 异步正确性（CancellationToken 贯通与防同步阻塞死锁）、EF Core 防 N+1 与 AsNoTracking 调优及 DI 作用域生命周期安全。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["dotnet", "csharp", "efcore", "aspnet", "async", "backend"],
      settingsSchema: [
        {
          key: "DOTNET_TARGET_TFM",
          label: "目标 .NET 版本基线",
          type: "select",
          description: "优先选用对应版本的现代 C# 语法（主构造、集合表达式、PeriodicTimer、TimeProvider）",
          defaultValue: "net9",
          options: [
            { value: "net8", label: ".NET 8 LTS" },
            { value: "net9", label: ".NET 9+（推荐）" },
          ],
        },
        {
          key: "FORBID_SYNC_OVER_ASYNC",
          label: "严禁 .Result / .Wait() 同步阻塞异步",
          type: "boolean",
          description: "拦截异步链路中引发线程池饥饿与死锁的 sync-over-async 反模式及裸 async void",
          defaultValue: true,
        },
        {
          key: "EFCORE_NO_TRACKING_READS",
          label: "只读查询默认检查 AsNoTracking 与投影",
          type: "boolean",
          description: "避免 EF Core 无谓变更追踪内存开销与整实体过度查询",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "dotnet-audit",
            label: "ASP.NET Core 架构、DI 生命周期与资源安全审查",
            description: "排查 Captive Dependency（Singleton 注入 Scoped）、HttpClient 套接字耗尽与可空/释放漏洞",
            template:
              "请以资深 .NET 后端架构师标准审查以下 C# / ASP.NET Core 代码（按 P0/P1/P2 分级并标注精确位置）：\n1. **DI 生命周期安全**：排查 Singleton 服务错误捕获 Scoped 服务（如 `DbContext`）导致的 Captive Dependency 与并发崩溃\n2. **网络与资源释放**：拦截每次请求 `new HttpClient()` 引发的端口耗尽（改用 `IHttpClientFactory`）、遗漏 `await using`/`IDisposable` 释放及未启用可空引用守卫\n3. **安全与契约**：核查输入验证、DTO 隔离（不直接暴露 EF 实体）及鉴权策略 Fail-Closed\n目标代码：\n",
          },
          {
            trigger: "efcore-perf",
            label: "EF Core N+1、变更追踪与查询计划调优",
            description: "排查客户端求值、N+1 循环查库、笛卡尔积爆炸（AsSplitQuery）、缺失 AsNoTracking 与批更新",
            template:
              "请对以下 EF Core 数据访问代码执行性能与并发一致性审计：\n- 定位循环内查询（N+1）、无谓全实体加载（改用 `.Select(...)` 精准投影）、只读接口遗漏 `.AsNoTracking()`\n- 核查多个集合 `.Include()` 引发的笛卡尔积行爆炸（按需 `.AsSplitQuery()`），以及在内存里先 `.ToList()` 再 `.Where()` 的致命错误\n- 评估大批量更新/删除采用 `ExecuteUpdateAsync` / `ExecuteDeleteAsync` 绕过逐行加载，并检查并发令牌（RowVersion）\n目标查询：\n",
          },
          {
            trigger: "async-cs",
            label: "C# Async/Await、CancellationToken 与防死锁审计",
            description: "揪出 .Result/.Wait() 线程池饥饿、async void 崩溃进程、CancellationToken 断链与未观测异常",
            template:
              "请审计以下 C# 异步与并发代码：\n1. 拦截 `.Result`、`.Wait()`、`.GetAwaiter().GetResult()`（sync-over-async）与非事件处理器的 `async void`（未捕获异常直接炸掉整个进程）\n2. 核查 `CancellationToken` 是否端到端透传到所有 EF Core / `HttpClient` / 后台任务调用，以及优雅停机 `BackgroundService` 是否正确响应停止令牌\n3. 核查高频热路径与库代码 `ValueTask` 不可重复 await 契约及 `Channel<T>` 有界背压\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "dotnet-csharp-engineer-rules",
            name: ".NET 8/9 异步安全、EF Core 性能与 DI 架构准则",
            description: "CancellationToken 贯通、严禁 sync-over-async/async void、EF Core 投影/AsNoTracking 与 DI 防捕获清单",
            file: "rules/dotnet-csharp-engineer.md",
            activation: "on-demand",
            keywords: [
              "dotnet",
              "csharp",
              "efcore",
              "asp.net",
              "cancellationtoken",
              "linq",
              "实体框架",
              "异步死锁",
              "ASP.NET 依赖注入",
              "作用域泄漏",
            ],
            slashTriggers: ["dotnet-audit", "efcore-perf", "async-cs"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/dotnet-csharp-engineer.md",
        content: [
          "# .NET 8/9 异步安全、EF Core 性能与 DI 架构准则",
          "",
          "## 1. Async/Await 与 `CancellationToken` 铁律",
          "- 开启「严禁 .Result / .Wait() 同步阻塞异步」时，全链贯彻 **Async All The Way**：严禁调用 `.Result`、`.Wait()` 或 `.GetAwaiter().GetResult()`（在高并发下极易触发线程池饥饿或死锁）；严禁编写 `async void`（除 UI 顶层事件外），统一返回 `Task` / `Task<T>`。",
          "- 所有 I/O 与端点方法接收并向下透传 `CancellationToken ct = default`（贯穿 `HttpClient`、EF Core、`Task.Delay`、`PeriodicTimer`），确保客户端断连或停机信号能立刻释放数据库与算力。",
          "- 若使用 `ValueTask<T>`，严守“只可 `await` 一次、不可并发 `await`、不可强调 `.Result`”契约。",
          "",
          "## 2. EF Core 高性能与数据安全检查表",
          "- 开启「只读查询默认检查 AsNoTracking 与投影」时：所有只读接口优先用 `.AsNoTracking().Select(x => new Dto(...))` 精准投影所需列，严禁把追踪中的完整 `@Entity` 实体直接暴露为 HTTP 响应。",
          "- **消灭三大 EF Core 杀手**：(1) 循环内逐条 `await db.FindAsync` 造成 N+1；(2) 先 `ToListAsync()` 拉全表进内存再 LINQ 过滤；(3) 多对多/一对多连续多个 `.Include()` 引发笛卡尔积爆炸（合理使用 `.AsSplitQuery()` 或独立投影）。",
          "- 批量原地更新/清理优先 `ExecuteUpdateAsync` / `ExecuteDeleteAsync`；严禁把同一个非线程安全的 `DbContext` 实例并发传入 `Task.WhenAll`。",
          "",
          "## 3. 依赖注入（DI）与资源生命周期护栏",
          "- **严防 Captive Dependency**：Singleton 服务绝不能直接注入 Scoped 服务（如 `DbContext`），后台 `BackgroundService` 需按次通过 `IServiceScopeFactory.CreateAsyncScope()` 创建独立作用域；在开发环境开启 `ValidateScopes = true` 与 `ValidateOnBuild = true`。",
          "- 外部 HTTP 调用一律走 `IHttpClientFactory` / Typed Client（绝不每次 `using new HttpClient()` 耗尽套接字）；所有 `IDisposable`/`IAsyncDisposable` 使用 `using` / `await using` 及时释放；时间依赖优先注入 .NET 8+ `TimeProvider` 便于确定性单测。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "kotlin-android-craftsman",
      name: "Kotlin 协程与 Jetpack Compose / Android 工匠",
      version: "1.0.0",
      description:
        "精研 Jetpack Compose 重组稳定性与状态提升、Kotlin 结构化并发与 Flow 生命周期防泄漏、防主线程 ANR 治理及现代 Android 流畅度调优。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["kotlin", "android", "jetpack-compose", "coroutines", "flow", "mobile"],
      settingsSchema: [
        {
          key: "ANDROID_UI_STACK",
          label: "Android 界面技术栈",
          type: "select",
          description: "聚焦纯 Jetpack Compose 还是 Compose + 遗留 View 混合工程审查",
          defaultValue: "compose-first",
          options: [
            { value: "compose-first", label: "Jetpack Compose + Material 3（推荐）" },
            { value: "hybrid-views", label: "Compose + XML View 混合渐进迁移" },
          ],
        },
        {
          key: "STRICT_STRUCTURED_CONCURRENCY",
          label: "强制结构化并发与防泄漏 Flow 收集",
          type: "boolean",
          description: "拦截 GlobalScope、吞掉 CancellationException 与未绑定生命周期的 Flow 订阅",
          defaultValue: true,
        },
        {
          key: "GUARD_MAIN_THREAD_ANR",
          label: "严防主线程阻塞与 ANR 卡顿",
          type: "boolean",
          description: "核查磁盘/数据库/JSON/大图操作是否安全切至 Dispatchers.IO / Default",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "compose-review",
            label: "Jetpack Compose 重组稳定性与状态管理审查",
            description: "排查不稳定参数导致整树重组、缺失 LazyColumn key、副作用错放与状态读取过早",
            template:
              "请审查以下 Jetpack Compose UI 与 ViewModel 状态代码（引用精确文件与行号）：\n1. **重组收敛**：识别导致可跳过性失效的不稳定参数（`List`/`Map`/外部可变类）、在 Composable 体直接执行重计算（缺 `remember`/`derivedStateOf`）以及高频动画状态在高层过早读取（应下推到 Lambda `Modifier.offset {}` / `drawBehind`）\n2. **列表与副作用**：检查 `LazyColumn`/`LazyRow` 稳定 `key` 与 `contentType`，审查 `LaunchedEffect`/`DisposableEffect` 键稳定性与资源释放\n3. **单向数据流**：验证状态提升清晰、UI 仅通过 `collectAsStateWithLifecycle()` 收集不可变 UiState\n目标代码：\n",
          },
          {
            trigger: "android-perf",
            label: "Android 掉帧、ANR 与冷启动性能优化",
            description: "排查主线程 I/O、内存/Context 泄漏、大图未降采样、Baseline Profiles 与掉帧热点",
            template:
              "请对以下 Android 模块执行流畅度、内存与防 ANR 审计：\n- 找出主线程同步读写 `SharedPreferences`/Room/文件、重 JSON 解析、同步锁等待或冷启动 `Application.onCreate` 同步初始化阻塞\n- 排查 `Activity`/`View` Context 泄漏（长生命周期单例或协程强引用）、图片加载尺寸不匹配与无界缓存\n- 给出 Macrobenchmark / Perfetto / Compose Compiler Metrics 实证验证步骤\n目标模块：\n",
          },
          {
            trigger: "coroutine-audit",
            label: "Kotlin 协程结构化并发与 Flow 泄漏审计",
            description: "拦截 GlobalScope、catch 吞 CancellationException、错误 Dispatcher 注入与共享流背压",
            template:
              "请按 Kotlin 结构化并发规范审计以下协程与 Flow 代码：\n1. 拦截 `GlobalScope.launch` 与裸新建无生命周期 `CoroutineScope`；确保绑定 `viewModelScope` / `lifecycleScope` 或注入受管作用域\n2. **严查吞掉 `CancellationException`**：检查宽泛 `catch (e: Exception)` 是否把协程取消异常误吞掉导致任务永不取消\n3. 核实 `StateFlow`/`SharedFlow` 上游是否用 `SharingStarted.WhileSubscribed(5_000)` 避免后台空耗、Dispatcher 可注入便于 `runTest` 确定性单测\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "kotlin-android-craftsman-rules",
            name: "Kotlin 结构化并发与 Jetpack Compose 性能准则",
            description: "Compose 重组稳定性与推迟状态读、绝不吞 CancellationException、生命周期安全 Flow 及防 ANR 清单",
            file: "rules/kotlin-android-craftsman.md",
            activation: "on-demand",
            keywords: [
              "kotlin",
              "android",
              "jetpack compose",
              "coroutines",
              "stateflow",
              "anr",
              "重组优化",
              "Kotlin 协程泄漏",
              "安卓性能",
              "Android 生命周期",
            ],
            slashTriggers: ["compose-review", "android-perf", "coroutine-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/kotlin-android-craftsman.md",
        content: [
          "# Kotlin 结构化并发与 Jetpack Compose 性能准则",
          "",
          "## 1. Jetpack Compose 重组纪律与状态推迟",
          "- **不可变状态与稳定参数**：UiState 统一建模为不可变 `data class` + 稳定集合（`ImmutableList` 或启用 Strong Skipping 模式），绝不向子 Composable 传可变对象或未记忆化的重型计算结果；频繁变化但结果低频改变的值用 `remember { derivedStateOf { ... } }` 隔离。",
          "- **推迟状态读取到 Layout/Draw 阶段**：滚动偏移、动画进度等每帧变化值严禁在顶层 Composable 直接读入并传参给子树，改用 Lambda 形式（`Modifier.offset { ... }`、`Modifier.graphicsLayer { ... }`）跳过 Composition 阶段。",
          "- **`LazyColumn` 必配稳定 `key` 与 `contentType`**；副作用严格归位（一次性事件/异步任务进 `LaunchedEffect`、监听注册进 `DisposableEffect` 并在 `onDispose` 解绑、切忌直接在 Composable 函数体里修改外部可变状态）。",
          "",
          "## 2. Kotlin 结构化并发与 Flow 零泄漏铁律",
          "- 开启「强制结构化并发与防泄漏 Flow 收集」时：**彻底禁用 `GlobalScope`**，所有任务归属 `viewModelScope`、`lifecycleScope` 或注入的应用级受管 `CoroutineScope`。",
          "- **绝不吞掉 `CancellationException`**：任何 `try { ... } catch (e: Exception)`（或 `runCatching`）若可能捕获协程取消信号，必须显式 `if (e is CancellationException) throw e` 重新抛出，否则会破坏结构化取消并泄漏资源！",
          "- UI 层收集 Flow 统一使用 `collectAsStateWithLifecycle()`（或 `repeatOnLifecycle(STARTED)`），绝不在后台退栈后继续白白消费位置/传感器/网络流；ViewModel 暴露 `StateFlow` 推荐 `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)`。",
          "",
          "## 3. 防 ANR、主线程卫生与可测试性",
          "- 开启「严防主线程阻塞与 ANR 卡顿」时：所有磁盘、数据库、加解密、压缩与重型解析必须在挂起函数内部显式通过注入的 `Dispatcher`（`Dispatchers.IO` / `Dispatchers.Default`）切换，保证**调用方主线程安全（Main-Safety）**。",
          "- 绝不把 `Activity` / `View` 引用存入长生命周期单例或 ViewModel 导致内存泄漏；协程逻辑通过构造注入 `CoroutineDispatcher` 配合 `kotlinx-coroutines-test`（`runTest`）实现毫秒级无真机确定性单测。",
        ].join("\n"),
      },
    ],
  },
];
