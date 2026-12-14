import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const SYSTEMS_LANGUAGES_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "go-systems-engineer",
      name: "Go 并发与系统工程专家",
      version: "1.0.0",
      description:
        "聚焦 Go 上下文取消传导、Goroutine 与 Channel 泄漏审计、显式错误包装（%w / errors.Is）与 pprof 基准性能调优。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["go", "golang", "concurrency", "goroutine", "pprof", "systems"],
      settingsSchema: [
        {
          key: "GO_TOOLCHAIN_TARGET",
          label: "目标 Go 版本基线",
          type: "select",
          description: "优先选用对应版本的标准库能力（如 slices / maps / errors.Join / slog / loopvar）",
          defaultValue: "go1.23",
          options: [
            { value: "go1.22", label: "Go 1.22+" },
            { value: "go1.23", label: "Go 1.23+（推荐）" },
            { value: "go1.21", label: "Go 1.21 兼容" },
          ],
        },
        {
          key: "REQUIRE_RACE_AND_CONTEXT",
          label: "强制核查 Context 取消与 Race 检测",
          type: "boolean",
          description: "审查并发代码时必须核实每个 goroutine 的退出路径与 `go test -race` 可验证性",
          defaultValue: true,
        },
        {
          key: "BENCH_CHECK_ALLOCS",
          label: "基准优化优先关注堆分配 (allocs/op)",
          type: "boolean",
          description: "性能分析时重点排查逃逸分配、切片扩容与高频字符串/接口装箱开销",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "go-review",
            label: "Go 惯用法与工程质量审查",
            description: "审查错误处理（%w）、接口抽象边界、零值可用性、并发安全与资源释放",
            template:
              "请以资深 Go 系统工程师标准审查以下代码，按 P0/P1/P2 分级指出问题（附精确文件路径与行号）：\n1. 错误处理是否保留错误链（`%w` / `errors.Is` / `errors.As`），有无吞错或滥用 `panic`\n2. `context.Context` 是否作为首参贯通 I/O 与后台调用，接口是否定义在消费方而非过早抽象\n3. 资源关闭（`defer Close()` 错误处理、HTTP `resp.Body` 排空关闭、锁粒度与数据竞争）\n目标代码：\n",
          },
          {
            trigger: "goroutine-audit",
            label: "Goroutine 与 Channel 泄漏审计",
            description: "追踪孤儿 goroutine、无缓冲阻塞发送、未关闭 ticker 与 errgroup 取消路径",
            template:
              "请对以下 Go 并发模块执行 Goroutine / Channel 生命周期与竞态审计：\n- 核实每个 `go func(...)` 是否都有确定且受 `ctx.Done()` 约束的退出条件（绝不启动无法回收的孤儿 goroutine）\n- 检查 channel 发送/接收在超时或取消分支下是否会永久阻塞、是否由发送方安全关闭\n- 核查 `time.Ticker` 释放、`sync.WaitGroup` 计数时机、`errgroup.WithContext` 传播与 `go test -race` 复现用例\n目标模块：\n",
          },
          {
            trigger: "go-bench",
            label: "Go Benchmark 与 pprof 热点优化",
            description: "设计无编译消除陷阱的 Benchmark，结合 -benchmem 与 pprof 定位 CPU/堆分配瓶颈",
            template:
              "请为以下 Go 热路径编写可靠的微基准测试或执行 pprof 性能诊断：\n1. 写出避免编译器死代码消除的 `BenchmarkXxx(b *testing.B)`，并给出 `go test -bench=. -benchmem -cpuprofile / -memprofile` 验证命令\n2. 分析堆逃逸（`go build -gcflags='-m'`）、高频分配、切片/Map 预分配、锁争用与 `sync.Pool` 适用边界\n3. 给出可读且收益可量化的最小优化改动\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "go-systems-engineer-rules",
            name: "Go 并发安全、错误处理与 pprof 性能准则",
            description: "Context 取消传导、Goroutine 退出保证、错误链包装与基于剖析的基准优化清单",
            file: "rules/go-systems-engineer.md",
            activation: "on-demand",
            keywords: [
              "golang",
              "goroutine",
              "pprof",
              "errgroup",
              "go.mod",
              "go test",
              "Goroutine 泄漏",
              "上下文取消",
              "基准测试",
              "通道阻塞",
            ],
            slashTriggers: ["go-review", "goroutine-audit", "go-bench"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/go-systems-engineer.md",
        content: [
          "# Go 并发安全、错误处理与 pprof 性能准则",
          "",
          "## 1. Goroutine 生命周期与 Context 取消铁律",
          "- **永远明确谁负责停止**：启动任何 `go` 协程前，必须能一眼回答“它何时退出、异常时如何被取消”。无退出机制的 fire-and-forget goroutine 属于 P0 泄漏隐患。",
          "- **`context.Context` 贯通调用链**：所有网络、数据库、子进程与阻塞等待必须将 `ctx` 作为第一个显式参数传递（不放进 struct 长期持有）；创建 `WithCancel` / `WithTimeout` 后立即 `defer cancel()`。",
          "- **防 Channel 永久阻塞**：在可能被取消的分支中用 `select { case ch <- v: case <-ctx.Done(): return ctx.Err() }` 或提供足够缓冲容量；只由发送方关闭 channel，绝不重复 `close`。",
          "- 多任务扇出优先使用 `golang.org/x/sync/errgroup`（配合 `SetLimit` 控并发度）替代裸 `WaitGroup` + 共享错误变量。",
          "",
          "## 2. 显式错误包装与惯用抽象",
          "- **保留可判断的错误链**：向调用方传播错误时使用 `fmt.Errorf(\"load config %s: %w\", name, err)` 补充上下文；分支判断统一使用 `errors.Is` / `errors.As`，禁止靠字符串匹配判断错误类型；多错聚合用 `errors.Join`。",
          "- **禁止用 `panic` 代替业务错误**：`panic` 仅限真正不可恢复的编程不变量破坏，库代码不得让未捕获 `panic` 穿透边界。",
          "- **接收接口、返回具体类型**：接口定义在消费方且保持小巧（1–3 个方法）；谨慎处理带类型 `nil` 接口陷阱；HTTP 客户端必须设置超时，并始终 `defer resp.Body.Close()` 且在复用连接时读尽响应体。",
          "",
          "## 3. 锁纪律与 `-race` 验证",
          "- 严禁在持有 `sync.Mutex` / `RWMutex` 期间执行网络/磁盘 I/O 或回调外部函数；结构体若含 `Mutex`/`WaitGroup` 不得按值拷贝；并发改动后务必给出 `go test -race ./...` 验证命令。",
          "",
          "## 4. 基于证据的 Benchmark 与 `pprof` 调优",
          "- 开启「基准优化优先关注堆分配」时，先用 `go test -bench=. -benchmem`、`go tool pprof` 与 `go build -gcflags='-m'` 实测瓶颈，再定向优化：预分配 slice/map 容量、减少热路径字符串拼接（`strings.Builder`）与无谓 `[]byte`/`string` 互转；仅在实测高分配且对象生命周期清晰时谨慎引入 `sync.Pool`。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "rust-safety-craftsman",
      name: "Rust 内存安全与异步工匠",
      version: "1.0.0",
      description:
        "以零成本所有权建模、thiserror/anyhow 清晰错误边界、严格的 unsafe Soundness 不变量与 Tokio 异步防踩坑守护 Rust 系统代码。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["rust", "ownership", "lifetimes", "unsafe", "tokio", "systems"],
      settingsSchema: [
        {
          key: "RUST_CRATE_ROLE",
          label: "当前 Crate 角色",
          type: "select",
          description: "区分通用库 crate（强调稳定错误枚举与零假设）和应用二进制（偏重上下文链与易用性）",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（lib / bin）" },
            { value: "library", label: "Library Crate（优先 thiserror 与最小依赖）" },
            { value: "application", label: "Application / Service（优先 anyhow 与 Tokio）" },
          ],
        },
        {
          key: "FORBID_PRODUCTION_UNWRAP",
          label: "生产路径严控 unwrap / expect",
          type: "boolean",
          description: "非测试代码优先通过 ? 与结构化错误传播，仅允许带明确不变量说明的 expect",
          defaultValue: true,
        },
        {
          key: "REQUIRE_SAFETY_COMMENTS",
          label: "每处 unsafe 强制附 // SAFETY: 证明",
          type: "boolean",
          description: "任何 unsafe 块与 unsafe fn 都必须显式写清前置不变量与调用方契约",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "rust-audit",
            label: "Rust 所有权、错误边界与异步审查",
            description: "排查多余 clone、生产 unwrap/panic、类型状态漏洞与 Tokio 阻塞/取消陷阱",
            template:
              "请以资深 Rust 工程师视角审查以下代码，按 P0/P1/P2 分级列出问题并引用精确位置：\n1. 所有权与借用惯用法（无谓 `.clone()` / `Arc<Mutex<...>>` 泛滥、切片 `&[T]` / `&str` / `Cow` 替代拥有型参数）\n2. 错误建模（库用 `thiserror`、应用用 `anyhow`，排查生产路径高危 `unwrap()` / 切片越界索引 / 整数溢出）\n3. Tokio 异步正确性（跨 `.await` 持锁、执行器阻塞、取消安全与任务泄漏）\n目标代码：\n",
          },
          {
            trigger: "lifetime-fix",
            label: "生命周期报错拆解与所有权解耦",
            description: "定位借用检查器冲突根因，用清晰的数据归属而非硬凑 'static/过度 Arc 修复",
            template:
              "请帮我诊断并优雅解决以下 Rust 借用检查 / 生命周期（lifetime）问题：\n1. 讲清编译器报错背后的真实别名（aliasing）或悬垂引用风险\n2. 优先通过拆分结构体字段、缩小可变借用作用域、借用索引或合理所有权转移消除冲突，避免无脑 `.clone()` 或泄漏 `'static`\n3. 给出修复后代码及 `cargo check` / `cargo clippy` 验证要点\n报错与代码：\n",
          },
          {
            trigger: "unsafe-review",
            label: "Unsafe Soundness 不变量专项审计",
            description: "核查指针有效性、对齐、可变别名 UB、Send/Sync 实现与 FFI 边界安全",
            template:
              "请对以下 `unsafe` 代码块 / FFI 边界执行严格 Soundness 审计：\n- 逐条核对解引用有效性、内存对齐、生命周期约束、Stacked/Tree Borrows 可变别名独占性及未初始化内存读取\n- 核查异常/panic 展开（unwind safety）时是否留下半损坏不变量，以及 `unsafe impl Send / Sync` 是否成立\n- 检查是否能完全改写为安全 Rust；若必须保留，补齐严格的 `// SAFETY:` 契约并建议 Miri / 边界单测\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "rust-safety-craftsman-rules",
            name: "Rust 所有权建模、Unsafe 完备性与 Tokio 异步准则",
            description: "零成本借用、thiserror/anyhow 分层、unsafe Soundness 清单与 Tokio 取消安全规范",
            file: "rules/rust-safety-craftsman.md",
            activation: "on-demand",
            keywords: [
              "rust",
              "cargo",
              "tokio",
              "lifetime",
              "unsafe",
              "thiserror",
              "anyhow",
              "Rust 所有权",
              "Rust 生命周期",
              "借用检查",
            ],
            slashTriggers: ["rust-audit", "lifetime-fix", "unsafe-review"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/rust-safety-craftsman.md",
        content: [
          "# Rust 所有权建模、Unsafe 完备性与 Tokio 异步准则",
          "",
          "## 1. 所有权与类型驱动设计",
          "- **借用优先于拥有**：函数入参优先接受 `&str`、`&[T]`、`&Path` 或 `impl AsRef<Path>` 而非 `&String` / `&Vec<T>`；仅在确实需要所有权或跨线程转移时接收拥有型值；热路径条件修改优先 `Cow<'_, str>`。",
          "- **用类型消除非法状态**：用 `enum` 状态机、Newtype（如 `UserId(u64)`）与 `NonZeroUsize` 在编译期锁定不变量，减少运行时防御性分支。",
          "- **拒绝盲目 `.clone()` 与 `Arc<Mutex<T>>`**：先理清数据归属与单向流动，借用冲突优先通过缩小借用作用域或拆解结构体字段解决。",
          "",
          "## 2. 错误处理分层纪律",
          "- **Library 用 `thiserror`，Binary/CLI 用 `anyhow`**：公共库暴露语义清晰、可匹配的 `enum Error`；应用顶层用 `anyhow::Context` 串联可读排障链。",
          "- 开启「生产路径严控 unwrap / expect」时，非测试代码禁止裸 `.unwrap()` 与未经检查的下标索引 `slice[i]`（改用 `.get(i)`、`?` 或 `ok_or_else`）；仅在数学上必然成立的不变量处允许 `.expect(\"具体不变量说明\")`。",
          "",
          "## 3. `unsafe` Soundness 零容忍检查表",
          "- 能用安全 Rust + 零开销抽象表达的逻辑绝不写 `unsafe`。",
          "- 开启「每处 unsafe 强制附 // SAFETY: 证明」时，每处 `unsafe {}` 必须用 `// SAFETY:` 逐条论证：指针非空/已对齐/在有效分配内、不违反 `&mut` 独占别名规则、无未初始化读、Drop/panic 展开安全；FFI 边界严禁跨 `extern \"C\"` 传播 panic。",
          "- 凡涉及原始指针、自定义集合或手动 `Send`/`Sync`，强烈建议通过 `cargo +nightly miri test` 与 `cargo clippy --all-targets` 验证。",
          "",
          "## 4. Tokio 与异步 Rust 高频陷阱",
          "- **绝不跨 `.await` 持有 `std::sync::MutexGuard`**：需要跨挂起点持锁时改用无锁/消息通道（`mpsc`/`watch`）或审慎使用 `tokio::sync::Mutex`；同步锁临界区必须极短且纯内存。",
          "- **绝不阻塞异步工作线程**：同步文件/CPU 重计算/阻塞 FFI 必须下沉至 `tokio::task::spawn_blocking`。",
          "- **审查取消安全（Cancellation Safety）**：在 `tokio::select!` 循环中只组合取消安全的 Future，避免中途丢弃已读一半的缓冲或半提交状态；后台 `tokio::spawn` 任务必须跟踪 `JoinHandle` / `CancellationToken` 确保有序停机。",
        ].join("\n"),
      },
    ],
  },
];
