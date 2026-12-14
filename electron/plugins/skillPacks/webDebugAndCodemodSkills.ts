import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const WEB_DEBUG_AND_CODEMOD_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "chrome-devtools-web-debugger",
      name: "Chrome DevTools 与 Web 性能排障专家",
      version: "1.0.0",
      description:
        "围绕 Core Web Vitals（LCP / INP / CLS）网络瀑布诊断、Heap Snapshot 定位 Detached DOM 内存泄漏及 CORS / Cookie / SameSite 疑难排错提供可操作排障指南。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["devtools", "cwv", "lcp", "inp", "memory-leak", "cors"],
      settingsSchema: [
        {
          key: "WEB_PERF_FOCUS",
          label: "Core Web Vitals 优先排查重点",
          type: "select",
          description: "控制性能诊断时优先深入的首屏加载、交互响应还是视觉稳定性维度",
          defaultValue: "all-cwv",
          options: [
            { value: "all-cwv", label: "LCP + INP + CLS 全面体检（推荐）" },
            { value: "lcp-loading", label: "首屏加载与关键资源瀑布（LCP / TTFB）" },
            { value: "inp-runtime", label: "主线程长任务与交互卡顿（INP）" },
          ],
        },
        {
          key: "CHECK_DETACHED_DOM",
          label: "重点核查 Detached DOM 与闭包保留链",
          type: "boolean",
          description: "排查前端内存持续增长时优先核验三快照差分与未释放观察者/监听引用",
          defaultValue: true,
        },
        {
          key: "VERIFY_CORS_CREDENTIALS",
          label: "严查 CORS 凭据与 SameSite 安全边界",
          type: "boolean",
          description: "排障跨域时坚决拒绝盲目放开通配或反射任意 Origin 导致安全洞开",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "cwv-audit",
            label: "Core Web Vitals (LCP / INP / CLS) 诊断优化",
            description: "分析网络瀑布阻塞、LCP 首图发现延迟、主线程长任务阻塞交互与布局跳动源头",
            template:
              "请对以下前端页面/组件执行 Core Web Vitals（LCP / INP / CLS）专业诊断与最小高收益改造：\n1. **LCP（<= 2.5s）**：检查首屏核心图/字体是否被 JS 延迟发现、是否缺少 `fetchpriority=\"high\"`/预加载、是否误给 LCP 首图加 `loading=\"lazy\"` 或被同步脚本阻塞\n2. **INP（<= 200ms）**：定位点击/输入路径中的 >50ms 主线程长任务、同步重排与超大 DOM 渲染，给出分片让出或状态隔离方案\n3. **CLS（<= 0.1）**：排查缺少 `width`/`height`/`aspect-ratio` 的媒体、动态顶部插入元素与字体切换闪跳\n目标页面/代码：\n",
          },
          {
            trigger: "heap-leak",
            label: "前端内存泄漏与 Detached DOM 排查指南",
            description: "用三快照对比法定位 Detached DOM、未清理 Observer/监听器、全局缓存与闭包滞留",
            template:
              "请帮我诊断以下前端模块的内存持续增长或标签页崩溃问题：\n1. 给出在 Chrome DevTools Memory 面板执行**三快照差分法**（基线 -> 重复操作 -> 回收后对比增量）与搜索 `Detached` 节点的操作步骤\n2. 结合目标代码精准定位滞留引用的根因（未解绑 `window`/`document` 监听、`ResizeObserver`/`IntersectionObserver`、闭包捕获大对象、未清理 `URL.createObjectURL` 或无界全局 Map）\n3. 给出最小修复方案与回归验证方法\n目标代码或现象：\n",
          },
          {
            trigger: "cors-debug",
            label: "CORS 跨域、预检与 Cookie/SameSite 排障",
            description: "区分简单请求与 OPTIONS 预检、精确 Origin 白名单、Vary: Origin 与凭据 Cookie 属性",
            template:
              "请帮我精准定位并安全修复以下 CORS / Cookie / 跨域请求故障（严禁通过无脑反射任意 Origin 或关安全校验敷衍）：\n1. 拆解是**浏览器预检（OPTIONS）失败**、**响应头缺失/冲突**（如 `credentials: \"include\"` 与 `Access-Control-Allow-Origin: *` 互斥）还是 **Cookie 被拦截**（`SameSite`/`Secure`/`Domain`/第三方策略）\n2. 检查服务端是否设置精确来源白名单 + `Vary: Origin` + `Access-Control-Allow-Credentials: true`\n3. 给出精确的前后端最小修复与 DevTools Network 核验清单\n报错信息与请求细节：\n",
          },
        ],
        skills: [
          {
            id: "chrome-devtools-web-debugger-rules",
            name: "Chrome DevTools、Core Web Vitals 与 Web 排障准则",
            description: "LCP/INP/CLS 实证诊断、Heap 三快照定位 Detached DOM 与安全精准 CORS/Cookie 排障清单",
            file: "rules/chrome-devtools-web-debugger.md",
            activation: "on-demand",
            keywords: [
              "devtools",
              "core web vitals",
              "lcp",
              "inp",
              "cls",
              "cors",
              "samesite",
              "detached dom",
              "内存快照",
              "跨域排查",
            ],
            slashTriggers: ["cwv-audit", "heap-leak", "cors-debug"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/chrome-devtools-web-debugger.md",
        content: [
          "# Chrome DevTools、Core Web Vitals 与 Web 排障准则",
          "",
          "## 1. Core Web Vitals 实证诊断清单",
          "- **LCP（目标 <= 2.5s）**：拆解为 TTFB + 资源发现延迟 + 资源下载 + 渲染延迟四段。首屏主图**严禁加 `loading=\"lazy\"`**，优先在初始 HTML 可直接发现并标注 `fetchpriority=\"high\"`；关键域尽早 `preconnect`；非首屏脚本使用 `defer`/动态导入避免阻塞首次绘制。",
          "- **INP（目标 <= 200ms）**：在 Performance 面板追踪交互事件的 Input Delay + Processing Duration + Presentation Delay。拆分 >50ms 长任务、把非紧急 UI 刷新延后到下一帧或 `useTransition`、压缩过大 DOM 节点数与昂贵选择器重计算。",
          "- **CLS（目标 <= 0.1）**：所有图片/视频/骨架占位必须预留确定尺寸或 `aspect-ratio`；严禁在用户已阅读内容的上方异步插入无预留高度的横幅；Web 字体合理配置 `font-display: swap` 与度量回退避免剧烈回流。",
          "",
          "## 2. Heap Snapshot 内存泄漏排查纪律",
          "- 开启「重点核查 Detached DOM 与闭包保留链」时，遵循 DevTools **三快照对比法**：打开目标页拍 Snapshot 1 -> 反复打开/关闭疑似页面 5 次 -> 手动触发 GC 拍 Snapshot 2 -> 再重复 5 次并 GC 拍 Snapshot 3，筛选“在快照 1 与 2 之间分配且在快照 3 仍存活”的对象，沿 **Retainers 保留树**追到根引用。",
          "- 高频真凶核查：`window`/`document` 监听未按同函数引用 `removeEventListener`、未 `disconnect()` 的 `MutationObserver`/`ResizeObserver`、未 `URL.revokeObjectURL()` 的 Blob URL、未清理的全局缓存与定时器闭包持有已卸载 DOM。",
          "",
          "## 3. CORS 与 Cookie / SameSite 安全排障底线",
          "- 开启「严查 CORS 凭据与 SameSite 安全边界」时：带凭据请求（`credentials: \"include\"`）下 `Access-Control-Allow-Origin` **绝不能是 `*`**，也**绝不能无校验直接把请求头 `Origin` 原样反射回去**（会造成严重跨站信息窃取！），必须匹配显式精确白名单并附带 `Vary: Origin`。",
          "- 预检 `OPTIONS` 路由必须放行且无需登录态拦截；跨站 Cookie 必须同时具备 `SameSite=None; Secure`，敏感会话 Cookie 强制 `HttpOnly`。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "regex-ast-codemod-pro",
      name: "安全正则（防 ReDoS）与 AST Codemod 专家",
      version: "1.0.0",
      description:
        "严查指数级灾难回溯（ReDoS）正则表达式，并在大范围 API/语法迁移时果断采用可回滚、幂等的 ts-morph / jscodeshift / ast-grep 语法树 Codemod。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["regex", "redos", "ast", "codemod", "ts-morph", "migration"],
      settingsSchema: [
        {
          key: "CODEMOD_ENGINE",
          label: "首选 AST 迁移工具",
          type: "select",
          description: "按迁移复杂度与是否需要类型信息推荐最合适的 AST 重写引擎",
          defaultValue: "ts-morph",
          options: [
            { value: "ts-morph", label: "ts-morph（TypeScript 类型感知重构，推荐）" },
            { value: "jscodeshift", label: "jscodeshift（JS/TS 大规模快速转换）" },
            { value: "ast-grep", label: "ast-grep (sg)（轻量跨语言结构搜索替换）" },
          ],
        },
        {
          key: "ENFORCE_REDOS_AUDIT",
          label: "强检不可信输入上的 ReDoS 回溯风险",
          type: "boolean",
          description: "拦截嵌套量词、重叠分支与无长度上限正则匹配，防止单次恶意输入冻住主线程",
          defaultValue: true,
        },
        {
          key: "REQUIRE_DRY_RUN_IDEMPOTENCY",
          label: "Codemod 强制幂等与 Dry-Run 预检",
          type: "boolean",
          description: "所有批量代码改写必须支持 --dry-run、二次执行零变更及夹具单测验证",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "regex-safe",
            label: "正则表达式 ReDoS 安全性与可读性审查",
            description: "识别灾难性回溯模式、构造对抗输入验证，给出线性时间安全改写或非正则替代",
            template:
              "请对以下正则表达式执行 ReDoS（灾难性回溯）安全与可读性审计：\n1. 检查是否存在嵌套量词（如 `(a+)+`、`(.*a){x}`）、重叠多选分支（如 `(\\w+|\\d+)+`）或未锚定贪婪回溯，并给出具体触发超线性耗时的对抗输入样例\n2. 给出等价的**线性时间安全改写**（否定字符类、互斥分支、显式输入长度上限）或更清晰的字符串/专用解析器替代方案\n3. 补充覆盖正常、边界、Unicode 与对抗长串的单元测试\n目标正则：\n",
          },
          {
            trigger: "codemod-plan",
            label: "大规模代码迁移 AST Codemod 方案设计",
            description: "规划 AST 节点匹配规则、边界特例清单、幂等保证、分批回滚与验证门禁",
            template:
              "请为以下跨仓库批量代码迁移制定安全可控的 AST Codemod 方案（绝不依赖脆弱的全局正则替换代码）：\n1. 选定最合适的 AST 引擎（`ts-morph` / `jscodeshift` / `ast-grep`）并说明是否依赖类型解析\n2. 列出全部目标语法形态（具名导入、重命名别名、命名空间导入、链式调用、泛型参数）与必须跳过的例外边界\n3. 设计 `--dry-run` 统计预览、幂等校验、夹具输入/输出测试与分目录小步落地计划\n迁移目标：\n",
          },
          {
            trigger: "ast-rewrite",
            label: "编写幂等可测试的 AST 重写脚本",
            description: "产出保留注释格式、处理导入增删且支持 --dry-run 的可执行 AST 转换脚本与夹具测试",
            template:
              "请编写一份干净、幂等（连续运行两次结果完全一致）的 AST Codemod 转换脚本：\n- 保留无关代码格式与注释，精准更新 `import` 声明且不引入未使用的冗余导入\n- 支持 `--dry-run` 仅输出受影响文件清单与统计，异常文件报错清晰不留半改写脏文件\n- 附 3–5 组涵盖常规与边界语法的输入/预期输出单元测试夹具\n转换需求：\n",
          },
        ],
        skills: [
          {
            id: "regex-ast-codemod-pro-rules",
            name: "线性安全正则与幂等 AST Codemod 工程准则",
            description: "防 ReDoS 回溯模式雷达、禁正则改代码、AST 类型感知重写与 Dry-Run 幂等交付清单",
            file: "rules/regex-ast-codemod-pro.md",
            activation: "on-demand",
            keywords: [
              "regex",
              "redos",
              "ast",
              "codemod",
              "ts-morph",
              "jscodeshift",
              "正则表达式",
              "灾难回溯",
              "语法树迁移",
              "批量重构",
            ],
            slashTriggers: ["regex-safe", "codemod-plan", "ast-rewrite"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/regex-ast-codemod-pro.md",
        content: [
          "# 线性安全正则与幂等 AST Codemod 工程准则",
          "",
          "## 1. 防 ReDoS（灾难性回溯）铁律",
          "- 开启「强检不可信输入上的 ReDoS 回溯风险」时，面向用户输入、日志、Markdown 或网络报文的正则严禁出现：",
          "  1. **嵌套可变长量词**：如 `(a+)+`、`([a-zA-Z]+)*`、`(\\s*\\w+)+`；",
          "  2. **相邻或分支重叠**：如 `(a|aa)+`、`.*.*foo`、`[a-z0-9_]+\\w+`；",
          "  3. **无界输入匹配**：执行正则前先对不可信输入设明确长度上限。",
          "- 优先用**精确否定字符类**（如 `[^\"\\\\]+` 替代 `.*?`）、明确锚点与线性字符串拆分；若任务是解析 HTML、JSON、URL、CSV 或嵌套括号源码，**立刻放弃正则**，改用正规解析器或 AST。",
          "",
          "## 2. 用 AST Codemod 取代脆弱的正则批量改代码",
          "- 修改超过 10 个文件的调用签名、导入路径或废弃 API 时，禁止靠全局文本/正则替换（极易误改注释、字符串字面量、同名局部变量或别名导入）。",
          "- 按场景精准选引擎：需要区分精确 TypeScript 类型/符号定义选 `ts-morph`；纯语法结构大规模高速改写选 `jscodeshift` 或 `ast-grep`。",
          "",
          "## 3. Codemod 安全落地四项门禁",
          "- **严格幂等（Idempotent）**：对同一代码库连续运行两遍转换脚本，第二遍必须产生 **0 行 diff**（`transform(transform(src)) === transform(src)`）。",
          "- **夹具单测先行**：编写涵盖别名导入（`import { foo as bar }`）、命名空间导入、多行参数、注释保留与“不应误改”负例的输入/输出测试夹具。",
          "- **Dry-Run 与最小噪音**：支持 `--dry-run` 预估变更半径，仅改写实际命中的节点，严禁顺带重排整个仓库的无关代码格式；落地后跑全量 `typecheck`、`build` 与测试闭环。",
        ].join("\n"),
      },
    ],
  },
];
