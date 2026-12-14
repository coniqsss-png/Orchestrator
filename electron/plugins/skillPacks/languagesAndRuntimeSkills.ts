import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const LANGUAGES_AND_RUNTIME_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "typescript-strict-guru",
      name: "TypeScript 严格类型专家",
      version: "1.0.0",
      description:
        "以可判别联合、穷尽 never 守卫与边界运行时校验消除 any / 暴力 as 断言，同时兼顾泛型可读性与 tsc 编译性能。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["typescript", "strict", "type-safety", "zod", "narrowing"],
      settingsSchema: [
        {
          key: "TS_STRICTNESS",
          label: "类型严格程度",
          type: "select",
          description: "控制审查与改造时的类型收敛力度",
          defaultValue: "strict",
          options: [
            { value: "pragmatic", label: "务实收敛（先清高频核心边界）" },
            { value: "strict", label: "严格零 any（含 unchecked indexed access 意识）" },
          ],
        },
        {
          key: "PREFER_RUNTIME_GUARD",
          label: "外部边界优先补运行时守卫",
          type: "boolean",
          description: "对 JSON.parse、HTTP/IPC 载荷与环境变量用类型守卫或 Schema 替代 `as` 强转",
          defaultValue: true,
        },
        {
          key: "AVOID_TYPE_GYMNASTICS",
          label: "禁止过度类型体操",
          type: "boolean",
          description: "优先选择直白可读、编译快且报错清晰的类型建模，避免深层递归条件类型",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "type-narrow",
            label: "类型收窄与可判别联合重构",
            description: "用 discriminated union、类型谓词与 exhaustive never 守卫消除隐式分支漏洞",
            template:
              "请审查并优化以下 TypeScript 状态/分支建模：\n1. 将松散的可选字段组合重构为可判别联合类型（Discriminated Union）\n2. 在 `switch` / 条件分支末尾补全 `never` 穷尽检查，确保新增枚举值必在编译期暴露遗漏\n3. 避免破坏既有调用签名并运行 typecheck 验证\n目标代码：\n",
          },
          {
            trigger: "zod-boundary",
            label: "外部边界运行时 Schema / 守卫加固",
            description: "为 API / IPC / JSON 解析入口建立编译期与运行时同源的类型校验边界",
            template:
              "请为以下外部数据入口（API / IPC / 文件读取 / 环境变量）加固类型边界：\n- 找出直接 `JSON.parse(...) as Foo` 或信任未经校验入参的位置\n- 使用项目现有校验方式（Zod / 纯函数 Type Guard）先校验再产出收窄类型，确保单源真相\n- 覆盖非法字段、超限值与原型污染键的异常路径\n目标模块：\n",
          },
          {
            trigger: "eliminate-any",
            label: "安全清除 any 与不安全 as 断言",
            description: "按风险优先级替换显式/隐式 any、双重断言 `as unknown as` 与非空 `!` 断言",
            template:
              "请扫描并安全清理以下文件中的 `any`、`as unknown as` 与高危非空断言 `!`：\n1. 区分“可直接收窄为 `unknown` + 守卫”与“需补齐泛型/联合契约”的位置\n2. 严禁用机械的 `@ts-expect-error` 掩盖真实类型缺陷\n3. 修改后跑通 `typecheck` 与相关单测\n目标文件：\n",
          },
        ],
        skills: [
          {
            id: "typescript-strict-guru-rules",
            name: "TypeScript 严格类型建模与边界守卫准则",
            description: "可判别联合、never 穷尽检查、零信任边界解析与 tsc 性能纪律",
            file: "rules/typescript-strict-guru.md",
            activation: "on-demand",
            keywords: [
              "typescript",
              "zod",
              "discriminated union",
              "type guard",
              "tsconfig",
              "类型收窄",
              "严格类型",
              "泛型约束",
              "类型守卫",
              "可判别联合",
            ],
            slashTriggers: ["type-narrow", "zod-boundary", "eliminate-any"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/typescript-strict-guru.md",
        content: [
          "# TypeScript 严格类型建模与边界守卫准则",
          "",
          "## 1. 用类型表达不可能状态",
          "- **可判别联合优先**：不要用 `{ loading?: boolean; data?: T; error?: string }` 允许半合法状态并存，改用 `{ status: \"loading\" } | { status: \"ready\"; data: T } | { status: \"error\"; error: string }`。",
          "- **穷尽性守卫（Exhaustive Check）**：对联合类型分支在 `default` 处使用 `const _exhaustive: never = value;`（或封装 `assertNever`），让未来新增分支成员在编译期立即暴露所有遗漏处。",
          "- **收紧只读与字面量**：对外暴露的常量映射表优先 `as const satisfies Record<...>`，既保留字面量推理又不丢失契约校验；入参集合尽量标注 `readonly` 防止隐式原地修改。",
          "",
          "## 2. 边界零信任：告别欺骗性 `as`",
          "- 开启「外部边界优先补运行时守卫」时，严禁对 `JSON.parse`、`fetch().json()`、IPC 入参、localStorage 或环境变量直接使用 `as TargetType` 强转。",
          "- 统一先接收为 `unknown`，通过运行时 Schema（如 Zod）或精简纯函数 Type Predicate（`x is TargetType`）校验后再进入业务层，且绝不在类型谓词内部撒谎（守卫逻辑必须真正检查每个声明字段）。",
          "- 禁止引入 `any` 与 `as unknown as T`；遇到数组索引访问或 `Map.get()` 时，显式处理 `undefined` 而非随手加 `!` 非空断言。",
          "",
          "## 3. 泛型可读性与 `tsc` 编译性能",
          "- 开启「禁止过度类型体操」时，拒绝超过 3 层嵌套的递归条件类型、大笛卡尔积模板字面量联合与巨型交叉类型（`A & B & C...`）；对象扩展优先 `interface extends` 提升编辑器响应与 `tsc` 缓存命中。",
          "- 导出函数与公共 API 显式标注返回类型，防止内部实现微调导致调用方报错漂移或 `.d.ts` 推导膨胀。",
          "",
          "## 4. 渐进迁移策略",
          "- 改造大型遗留文件遇到“严格模式改动面过大”时，先用 `ask-user` 卡片确认按单模块逐步收敛还是一次性重构公共契约。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "node-service-engineer",
      name: "Node.js 服务端与工程化专家",
      version: "1.0.0",
      description:
        "聚焦事件循环防阻塞、Stream 背压与 pipeline 管理、有界内存缓冲、AbortSignal 贯通与优雅 SIGTERM 停机排空。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["nodejs", "backend", "streams", "event-loop", "graceful-shutdown"],
      settingsSchema: [
        {
          key: "NODE_RUNTIME_TARGET",
          label: "目标 Node.js 版本基线",
          type: "select",
          description: "优先采用目标 LTS 原生内置 API（fetch / AbortSignal.timeout / stream.pipeline）",
          defaultValue: "node22",
          options: [
            { value: "node20", label: "Node.js 20 LTS" },
            { value: "node22", label: "Node.js 22 LTS（推荐）" },
            { value: "node18", label: "Node.js 18 兼容" },
          ],
        },
        {
          key: "STRICT_NO_SYNC_IO",
          label: "请求热路径禁用同步 I/O",
          type: "boolean",
          description: "拦截运行期热路径中的 fs.*Sync、同步加密/压缩与灾难性回溯正则",
          defaultValue: true,
        },
        {
          key: "SHUTDOWN_TIMEOUT_MS",
          label: "优雅停机排空超时 (ms)",
          type: "number",
          description: "设计 SIGTERM/SIGINT 优雅退出时的默认连接与任务排空窗口",
          defaultValue: 10000,
          placeholder: "10000",
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "node-perf",
            label: "Node.js 事件循环与热路径诊断",
            description: "排查同步 I/O、CPU 密集阻塞、大 JSON 序列化、ReDoS 正则与 GC 压力",
            template:
              "请对以下 Node.js 服务/模块执行事件循环与性能审计：\n1. 找出请求或高并发热路径中的同步 I/O（`fs.*Sync` / `execSync`）、重计算阻塞与潜在 ReDoS 正则\n2. 识别大对象反复 `JSON.stringify`/Buffer 拷贝或高频小对象分配引起的 GC 抖动\n3. 给出最小高收益优化方案（异步化 / Worker / 流式处理 / 有界缓存）\n目标模块：\n",
          },
          {
            trigger: "stream-audit",
            label: "Stream 背压与缓冲安全审计",
            description: "核查 `.pipe()` 漏错处理、无背压 `write()`、无界内存累积与文件描述符泄漏",
            template:
              "请审计以下 Node.js 流（Readable / Writable / Transform / HTTP Body / ChildProcess stdio）处理逻辑：\n- 检查是否正确使用 `stream/promises` 的 `pipeline` 替代易泄漏的 `.pipe()`\n- 核实背压（`drain`）处理、单次读取字节上限（防 OOM）与异常销毁清理\n- 修复错误未监听导致的进程崩溃或 FD 泄漏风险\n目标代码：\n",
          },
          {
            trigger: "graceful-shutdown",
            label: "优雅停机与信号排空设计",
            description: "设计 SIGTERM/SIGINT 处理：停接新流量、排空在途任务、关闭连接池与兜底退出",
            template:
              "请为当前 Node.js 服务审查或补全优雅停机（Graceful Shutdown）链路：\n1. 监听 `SIGTERM` / `SIGINT` 且防重复触发（幂等关闭标志）\n2. 停止接收新请求并设置健康检查下线态，排空在途请求与子进程（受超时上限保护）\n3. 依次关闭 HTTP Server、数据库/Redis 连接池、定时器与文件流，确保进程可干净退出\n服务入口：\n",
          },
        ],
        skills: [
          {
            id: "node-service-engineer-rules",
            name: "Node.js 事件循环、流背压与优雅停机规范",
            description: "防阻塞热路径、pipeline 背压、有界缓冲、AbortSignal 与 SIGTERM 排空准则",
            file: "rules/node-service-engineer.md",
            activation: "on-demand",
            keywords: [
              "node.js",
              "nodejs",
              "event loop",
              "node stream",
              "backpressure",
              "sigterm",
              "事件循环",
              "流背压",
              "优雅停机",
              "同步阻塞",
            ],
            slashTriggers: ["node-perf", "stream-audit", "graceful-shutdown"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/node-service-engineer.md",
        content: [
          "# Node.js 事件循环、流背压与优雅停机规范",
          "",
          "## 1. 守护事件循环（Event Loop Hygiene）",
          "- 开启「请求热路径禁用同步 I/O」时，严禁在服务启动完成后的请求/事件热路径调用 `fs.readFileSync`、`execSync`、`zlib.*Sync` 或 `crypto.pbkdf2Sync`；仅允许在启动期配置加载或独立 CLI 脚本中审慎使用。",
          "- 警惕 CPU 密集操作（超大 JSON 解析、复杂 AST/压缩、嵌套量词导致的 ReDoS 正则）长时间独占主线程；必要时做分片让出（`setImmediate`）、限制输入大小或下沉至 `worker_threads`。",
          "",
          "## 2. Stream 背压与有界缓冲铁律",
          "- **优先 `stream/promises` 的 `pipeline()`**：绝不裸连 `src.pipe(dst)`（上游出错时不会自动销毁下游，极易泄漏 FD 与未捕获 `error` 事件）。",
          "- **绝不无界拼接请求体/子进程输出**：读取 HTTP body、文件流或 `stdout`/`stderr` 时必须维护累计字节计数与硬上限，超限立即 `destroy()` 并返回明确拒绝错误，防止单请求打爆堆内存（OOM）。",
          "- 手写写入循环时尊重 `writable.write()` 返回的 `false` 背压信号，等待 `drain`（并联合监听 `error`/`close` 防永久悬挂）。",
          "",
          "## 3. 原生超时、取消与错误边界",
          "- 优先使用 Node 内置 `AbortController` / `AbortSignal.timeout(ms)` / `AbortSignal.any(...)` 贯通 `fetch`、`timers/promises`、`child_process` 与数据库查询，避免引入冗余第三方包装。",
          "- 严禁吞掉 `Promise` 拒绝或遗漏 `EventEmitter` 的 `error` 监听；结构化日志记录错误上下文（含 `requestId`、耗时与错误码），并严格脱敏 Token/Cookie/Authorization 头。",
          "",
          "## 4. 优雅停机（Graceful Shutdown）清单",
          "- 收到 `SIGTERM` / `SIGINT` 后按序执行且保持幂等防重入：",
          "  1. 标记就绪探针为不健康，停止接受新连接（`server.close`）；",
          "  2. 通过共享 `AbortController` 通知后台轮询与长连接有序收尾；",
          "  3. 在「优雅停机排空超时」内等待在途请求完成并关闭连接池/子进程；",
          "  4. 超时兜底强制释放活跃连接（`server.closeAllConnections?.()`）并以明确退出码退出，记得给兜底 timer 调 `.unref()`。",
        ].join("\n"),
      },
    ],
  },
];
