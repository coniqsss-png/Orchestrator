import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const CLI_DX_AND_SDK_CLIENT_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "cli-dx-ergonomics-pro",
      name: "CLI 开发者体验与 TUI 人体工学专家",
      version: "1.0.0",
      description:
        "以 POSIX/GNU 参数一致性、stdout/stderr 严格管道分离、--json 机读契约、清晰退出码、优雅 SIGINT 中断与克制 TUI 打磨极佳命令行开发者体验。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["cli", "dx", "tui", "posix", "terminal", "ux"],
      settingsSchema: [
        {
          key: "CLI_AUDIENCE_MODE",
          label: "CLI 核心使用形态",
          type: "select",
          description: "平衡终端人工交互美观度与 CI / Agent 自动化管道脚本集成体验",
          defaultValue: "hybrid-dx",
          options: [
            { value: "hybrid-dx", label: "人类交互 + CI 管道双友好（推荐）" },
            { value: "automation-first", label: "自动化与脚本编排优先（严格 JSON/非交互）" },
            { value: "interactive-tui", label: "交互式终端工作台 / TUI 优先" },
          ],
        },
        {
          key: "RESPECT_TTY_AND_NO_COLOR",
          label: "严格尊重非 TTY 与 NO_COLOR 规范",
          type: "boolean",
          description: "检测到输出重定向或 NO_COLOR 时自动关闭 ANSI 颜色、动画与交互提示",
          defaultValue: true,
        },
        {
          key: "REQUIRE_CLEAN_SIGINT",
          label: "强制 SIGINT 优雅清理与光标恢复",
          type: "boolean",
          description: "按 Ctrl+C 中断时恢复隐藏光标、清理子进程与临时文件并返回规范退出码 130",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "cli-ux",
            label: "CLI 开发者体验、帮助文档与管道友好审计",
            description: "核查 --help 示例清晰度、stdout/stderr 分离、非交互 CI 降级与报错可行动指引",
            template:
              "请按顶级 CLI 开发者体验标准（clig.dev / UNIX 规范）评审以下命令行工具：\n1. **首见即懂**：核查 `--help` 是否直给高频可复制示例、参数分组清晰、未知命令提供拼写纠错建议\n2. **管道与 CI 友好**：验证 `stdout` 纯净输出数据（支持 `--json`）、进度/告警全走 `stderr`、非 TTY 时绝不卡死等待交互输入（提供 `--yes` / `--non-interactive`）\n3. **安全与报错**：报错写清修复命令，敏感密钥绝不鼓励明文放命令行参数\n目标 CLI：\n",
          },
          {
            trigger: "cli-flags",
            label: "POSIX / GNU 命令行参数、子命令与退出码规范",
            description: "统一动宾子命令、标准短长选项、-- 终止符、配置优先级与确定性退出码表",
            template:
              "请设计或重构以下 CLI 的命令树、选项参数（Flags）与退出码契约：\n- 遵守行业直觉约定（`-h/--help`、`-v/--version`、`-q/--quiet`、`-f/--force`、`--json`、`--dry-run`、支持 `--` 终止选项解析）\n- 明确配置覆盖优先级：`CLI Flag > 环境变量 > 项目配置 > 用户全局配置 > 安全默认值`\n- 定义清晰稳定的退出码表（`0` 成功、`1` 运行失败、`2` 参数用法错、`130` SIGINT）并保证向后兼容\n命令设计需求：\n",
          },
          {
            trigger: "tui-polish",
            label: "终端 TUI 渲染流畅度、色彩与中断恢复打磨",
            description: "消除终端闪屏错位、尊重 NO_COLOR 与窄终端折行、完善 Ctrl+C 光标/终端模式恢复",
            template:
              "请打磨以下终端交互 UI（TUI / Spinner / 进度条 / 表格输出）：\n- 排查窄终端（80 列）换行错乱、宽字符 CJK 对齐偏移与高频刷新闪屏\n- 核实 `NO_COLOR`、`TERM=dumb` 与非 TTY 重定向下自动降级为干净纯文本行\n- 确认异常退出与 `SIGINT`/`SIGTERM` 时必定恢复原始终端模式与光标显示（绝不把用户终端搞花）\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "cli-dx-ergonomics-pro-rules",
            name: "CLI 开发者体验、POSIX 规范与 TUI 人体工学准则",
            description: "stdout/stderr 严格分离、标准选项与退出码、非 TTY/NO_COLOR 降级、--dry-run 与 SIGINT 终端恢复清单",
            file: "rules/cli-dx-ergonomics-pro.md",
            activation: "on-demand",
            keywords: [
              "tui",
              "sigint",
              "no_color",
              "posix flags",
              "stdout stderr",
              "help text",
              "终端交互",
              "参数规范",
              "命令行体验",
              "信号中断",
            ],
            slashTriggers: ["cli-ux", "cli-flags", "tui-polish"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/cli-dx-ergonomics-pro.md",
        content: [
          "# CLI 开发者体验、POSIX 规范与 TUI 人体工学准则",
          "",
          "## 1. 管道纯净性与非交互安全（`stdout` vs `stderr`）",
          "- **铁律分离**：`stdout` 永远只输出主结果数据（尤其是 `--json` / NDJSON 模式下绝不允许混入任何提示语、更新通知或彩色控制符）；日志、进度条、警告与提示全部输出到 `stderr`。",
          "- 开启「严格尊重非 TTY 与 NO_COLOR 规范」时：当 `!process.stdout.isTTY`、环境变量存在 `NO_COLOR` 或 `CI=true` 时，自动禁用 ANSI 色彩、旋转动画与阻塞式交互询问（缺少必填确认时直接以明确非零退出码报错并告知可传 `--yes`）。",
          "",
          "## 2. 符合直觉的参数、子命令与帮助体验",
          "- 遵守 POSIX/GNU 通用直觉：保留 `-h/--help`、`-V/--version`、`-q/--quiet`、`--json`、`--dry-run`、支持 `--` 终止选项解析（保护 `-` 开头文件名或提示词）；避免把常见短参数赋予反直觉含义。",
          "- `--help` 首屏直给 3–5 条最常复制的实战示例；参数拼错时给出近似选项提示；高危破坏性操作默认提供 `--dry-run` 预览。",
          "- 绝不设计仅靠明文参数（如 `--api-key=xxx`）传递密钥的接口，必须支持环境变量或 `--stdin` 读取。",
          "",
          "## 3. 优雅 `SIGINT` 中断与克制 TUI",
          "- 开启「强制 SIGINT 优雅清理与光标恢复」时：监听 `SIGINT`/`SIGTERM`，按第一次 `Ctrl+C` 干净中止子进程、恢复终端原始模式（raw mode）与显示光标并以退出码 `130` 退出；第二次 `Ctrl+C` 立即强退，绝不让用户终端卡死或丢失回显。",
          "- 终端表格与对齐需正确计算全角 CJK 字符视觉宽度（2 列）与 80 列窄窗折行；视觉保持克制，用留白与轻度语义色（成功/告警/错误）替代刺眼彩虹刷屏。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "api-sdk-client-designer",
      name: "强类型 API SDK 与客户端库架构师",
      version: "1.0.0",
      description:
        "打造符合人体工学的 TypeScript / Python API SDK：支持 AbortSignal 贯通、异步迭代器流式与自动翻页、结构化错误层次、零依赖膨胀与平滑 SemVer 演进。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["sdk", "client", "typescript", "python", "streaming", "pagination"],
      settingsSchema: [
        {
          key: "SDK_TARGET_LANGUAGE",
          label: "主要 SDK 目标语言",
          type: "select",
          description: "按目标语言生态（Web Fetch / AsyncIterable / httpx）产出最地道的客户端 API",
          defaultValue: "typescript",
          options: [
            { value: "typescript", label: "TypeScript / ESM（标准 Fetch，跨 Node/Edge/Browser）" },
            { value: "python", label: "Python 3.11+（同步 + Async 双客户端 + Pydantic）" },
            { value: "multi-lang", label: "多语言统一 OpenAPI 契约生成" },
          ],
        },
        {
          key: "ZERO_HEAVY_DEPS",
          label: "坚持零重型第三方运行依赖",
          type: "boolean",
          description: "优先基于原生 fetch / AbortSignal / ReadableStream 构建，保持包体极简与跨运行时兼容",
          defaultValue: true,
        },
        {
          key: "REQUIRE_TYPED_ERRORS_AND_RETRIES",
          label: "内置分级错误类与幂等自动重试",
          type: "boolean",
          description: "提供精确状态码错误层次、requestId 透传、每请求超时覆盖与安全退避重试",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "sdk-design",
            label: "API SDK 人体工学与公共契约设计",
            description: "设计资源命名空间、初始化配置、单次请求覆写（超时/AbortSignal/幂等键）与错误层次",
            template:
              "请为以下服务端 API 设计现代、顺手且易长期演进的客户端 SDK 公共接口（先输出接口契约与使用示例）：\n1. 简洁的客户端构造（默认读取标准环境变量、支持注入自定义 `fetch` 便于单测）与按资源组织的调用方法\n2. 统一每请求配置项（`signal?: AbortSignal`、`timeoutMs`、`idempotencyKey`、`maxRetries`、`headers`）\n3. 清晰的错误类继承树（`ApiError` -> `AuthError` / `RateLimitError` / `ValidationError`，均挂载 `status`、`code`、`requestId`）与 SemVer 兼容边界\n目标 API：\n",
          },
          {
            trigger: "typed-client",
            label: "强类型流式响应与原生 Fetch 客户端实现",
            description: "实现跨运行时流式 AsyncIterable、安全 Abort 释放、超时合成与零泄漏解析",
            template:
              "请审查或编写强类型客户端核心传输层与流式接口：\n- 优先使用原生 `fetch` + `AbortSignal.any([userSignal, AbortSignal.timeout(ms)])`，在流读取结束/异常/`break` 提前跳出时正确 `cancel()` / 释放 `ReadableStream` 锁\n- 解析 SSE / NDJSON 流为强类型 `AsyncIterable<Event>`，处理跨 chunk 半截 UTF-8/JSON 行缓冲与缓冲上限保护\n- 严禁把 API Key 写入报错消息、序列化对象或默认调试日志\n目标代码：\n",
          },
          {
            trigger: "pagination-api",
            label: "强类型自动翻页（AsyncIterable）与游标封装",
            description: "同时提供单页元数据访问与 for-await 自动续页迭代器，防范死循环与并发漂移",
            template:
              "请为以下列表接口设计直观可靠的 SDK 分页抽象：\n1. 支持按单页手动翻页（返回 `{ data, nextCursor, hasMore, nextPage() }`）与 `for await (const item of client.items.list(...))` 惰性自动迭代\n2. 内置游标停滞检测（防服务端异常返回相同 cursor 引发无限循环请求）与 `AbortSignal` 中断传播\n3. 给出边界测试夹具（空页、单页、多页中断、中途限流重试）\n分页接口契约：\n",
          },
        ],
        skills: [
          {
            id: "api-sdk-client-designer-rules",
            name: "现代强类型 API SDK 与流式客户端架构准则",
            description: "跨运行时零重依赖、AbortSignal 与流式 AsyncIterable 安全释放、自动翻页防死循环及分层错误清单",
            file: "rules/api-sdk-client-designer.md",
            activation: "on-demand",
            keywords: [
              "sdk design",
              "typed client",
              "async iterator",
              "auto pagination",
              "client library",
              "客户端sdk",
              "流式迭代",
              "分页封装",
              "取消信号",
              "版本兼容",
            ],
            slashTriggers: ["sdk-design", "typed-client", "pagination-api"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/api-sdk-client-designer.md",
        content: [
          "# 现代强类型 API SDK 与流式客户端架构准则",
          "",
          "## 1. 开发者人体工学与最小依赖表面",
          "- **5 行代码跑通首个请求**：客户端提供清晰单入口（如 `new Client({ apiKey })`），按领域资源组织命名空间（`client.projects.create(...)`），所有写方法统一接收具名选项对象（禁止 4 个以上位置参数，方便未来无破坏加可选字段）。",
          "- 开启「坚持零重型第三方运行依赖」时，TS SDK 基于标准 Web `fetch`、`AbortSignal`、`ReadableStream` 与 `TextDecoder` 实现，天然兼容 Node 20+、Cloudflare Workers、Deno 与浏览器，并支持注入自定义 `fetch` 让消费方零痛苦单测。",
          "- 导出纯 ESM（必要时双格式 `exports` 清晰声明 `types`），标注 `\"sideEffects\": false` 保证消费方按需 Tree-Shaking。",
          "",
          "## 2. `AbortSignal`、流式与自动翻页安全纪律",
          "- **每个异步方法必须透传 `AbortSignal` 与超时**：使用 `AbortSignal.any` 合成调用方取消信号与单次请求超时，取消时立即中断连接并释放底层流锁。",
          "- **流式 SSE / NDJSON 解析健壮性**：正确处理多字节 UTF-8 与跨 TCP chunk 断行缓冲（`TextDecoder(..., { stream: true })`）；在 `AsyncGenerator` 的 `finally` 中必调 `reader.cancel()` + `reader.releaseLock()`，确保调用方中途 `break` 绝不泄漏连接。",
          "- **自动翻页防死循环**：同时暴露单页对象与 `AsyncIterable` 自动翻页；若下一页返回空游标或与当前游标完全相同，立即终止迭代防止无限刷接口。",
          "",
          "## 3. 分层错误、安全重试与凭据卫生",
          "- 开启「内置分级错误类与幂等自动重试」时，提供清晰可 `instanceof` 判断的错误树（挂载 `status`、`code`、`requestId`、`retryAfterMs`），写操作自动附带或支持透传 `Idempotency-Key`，仅对瞬态 429/5xx 执行有上限的全抖动重试。",
          "- **严防凭据外泄**：API Key 绝不挂在可枚举/可 `console.log` 打印的公开属性上，也绝不拼进报错信息或默认日志；公共类型契约严格遵守 SemVer，新增枚举值时给调用方留出前向兼容余地。",
        ].join("\n"),
      },
    ],
  },
];
