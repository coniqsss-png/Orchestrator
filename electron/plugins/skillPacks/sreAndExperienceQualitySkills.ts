import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const SRE_AND_EXPERIENCE_QUALITY_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "observability-sre-coach",
      name: "可观测性与 SRE 稳定性教练",
      version: "1.0.0",
      description:
        "建立面向用户体感指标的 SLI/SLO 与错误预算告警、结构化日志脱敏、OpenTelemetry 链路追踪与无指责故障复盘（附 flowchart 时间线）。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["sre", "observability", "slo", "otel", "postmortem", "logging"],
      settingsSchema: [
        {
          key: "TELEMETRY_STACK",
          label: "主要可观测性体系",
          type: "select",
          description: "优先按目标遥测协议与生态给出埋点、日志与告警规则建议",
          defaultValue: "otel",
          options: [
            { value: "otel", label: "OpenTelemetry 标准体系（推荐）" },
            { value: "prom-grafana", label: "Prometheus + Grafana + Loki" },
            { value: "cloud-native", label: "云厂商托管（CloudWatch / Datadog / Sentry）" },
          ],
        },
        {
          key: "ENFORCE_LOG_REDACTION",
          label: "严格审查日志敏感信息脱敏",
          type: "boolean",
          description: "强制拦截日志与 Span 属性中的密钥、Token、Cookie、口令与裸 PII 数据",
          defaultValue: true,
        },
        {
          key: "POSTMORTEM_TIMELINE_DIAGRAM",
          label: "复盘报告自动附 flowchart 时间线",
          type: "boolean",
          description: "撰写无指责复盘时用 flowchart 直观呈现故障触发、检测、定位、止血与恢复链路",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "slo-design",
            label: "SLI/SLO 与错误预算告警设计",
            description: "按用户关键旅程定义 SLI/SLO、多窗口燃烧率告警与告警降噪治理方案",
            template:
              "请为以下服务/核心链路设计高信噪比的 SLI / SLO 与告警策略：\n1. 从用户可见体验出发定义核心 SLI（可用率、P95/P99 延迟、正确性/新鲜度）与合理 SLO 周期目标\n2. 基于错误预算设计多窗口燃烧率（Multi-Window Burn Rate）分页告警 vs 工单级提醒，确保每条半夜告警均对应可执行 Runbook\n3. 清理仅反映症状噪音（如瞬时 CPU 尖刺）的无意义告警\n服务与流量特征：\n",
          },
          {
            trigger: "postmortem",
            label: "无指责故障复盘与时间线报告",
            description: "输出含 flowchart 故障时间线、根因与促成因素、检测盲区及可追踪改进项的复盘文档",
            template:
              "请根据以下故障经过撰写一份专业、**无指责（Blameless）**的事故复盘报告（Postmortem）：\n1. **影响面摘要**：起止时间、影响范围、错误预算消耗与止血手段\n2. **事件时间线**：使用 `flowchart LR` 或 `TD` 还原「变更/触发 -> 异常放大 -> 告警发现 -> 定位 -> 止血恢复」关键节点\n3. **根因与系统性促成因素**（聚焦系统防错缺口而非追究个人失误）\n4. **分优先级行动项**：区分短期防复发、检测提速与架构加固，明确验收标准\n故障信息：\n",
          },
          {
            trigger: "log-audit",
            label: "结构化日志脱敏与 OTel 链路审计",
            description: "排查敏感信息泄露、高基数标签爆炸、缺失 traceId 关联与过度噪声日志",
            template:
              "请审计以下日志记录、指标打点与 OpenTelemetry Tracing 代码：\n- **隐私与密钥安全**：拦截 Token / Authorization / Cookie / 密码 / 完整请求体与 PII 明文落盘或写入 Span Attributes\n- **可关联性**：检查日志是否为结构化 JSON、是否自动注入 `trace_id` / `span_id` / `request_id` 与清晰错误码\n- **成本与基数卫生**：排查把 `user_id` / `order_id` / 完整 URL 放进 Metric Label 导致时序库基数爆炸的问题\n目标模块：\n",
          },
        ],
        skills: [
          {
            id: "observability-sre-coach-rules",
            name: "SRE 可观测性、脱敏日志与无指责复盘准则",
            description: "用户视角 SLI/SLO、零密钥日志脱敏、OTel 上下文贯通、防高基数爆炸与 flowchart 复盘规范",
            file: "rules/observability-sre-coach.md",
            activation: "on-demand",
            keywords: [
              "slo",
              "sli",
              "opentelemetry",
              "otel",
              "postmortem",
              "prometheus",
              "可观测性",
              "故障复盘",
              "日志脱敏",
              "告警降噪",
            ],
            slashTriggers: ["slo-design", "postmortem", "log-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/observability-sre-coach.md",
        content: [
          "# SRE 可观测性、脱敏日志与无指责复盘准则",
          "",
          "## 1. 面向用户体感的 SLI/SLO 与告警卫生",
          "- **症状优先于原因**：半夜叫醒值班人员的 Pager 告警必须直接绑定**用户体验受损**或**错误预算快速燃烧**（多窗口燃烧率告警），而非孤立的 CPU/内存抖动。",
          "- **每条告警必有行动**：凡无法在 5 分钟内明确“人要做什么止血动作”的告警，要么降级为看板/日巡工单，要么直接删除；消除告警疲劳本身就是稳定性工程。",
          "- **指标基数红线**：严禁将无界高基数维度（`userId`、`requestId`、完整路径带参数、原始错误堆栈）写入 Metrics Label；高基数定位信息归属于结构化 Logs 与 Distributed Traces。",
          "",
          "## 2. 结构化日志与零泄露脱敏底线",
          "- 生产日志统一结构化输出（JSON），每条关键日志携带 `level`、`service`、`trace_id`、`span_id`、`duration_ms` 与规范错误码；杜绝在热点循环内刷屏 `INFO`/`DEBUG`。",
          "- 开启「严格审查日志敏感信息脱敏」时，必须在序列化边界统一脱敏/剔除 `Authorization`、`Cookie`、`Set-Cookie`、API Key、连接串密码、Session Token 与身份证/手机号等 PII；绝不整包打印未经清洗的请求头或环境变量。",
          "",
          "## 3. OpenTelemetry 分布式追踪纪律",
          "- 跨 HTTP/RPC/消息队列边界强制透传 W3C `traceparent` 上下文，在入口/出站调用、数据库查询与关键后台任务处建立清晰 Span，失败时记录 `SpanStatusCode.ERROR` 与脱敏异常事件。",
          "- 合理规划采样策略（高吞吐采用尾部采样保留 100% 错误与慢请求 + 低比例正常请求），避免可观测性开销拖垮业务。",
          "",
          "## 4. 无指责故障复盘（Blameless Postmortem）",
          "- 复盘坚持**对事不对人**：假设当事人当时做出了合理判断，深挖“为什么系统允许单个失误演变为线上事故、为何未能更早发现与自动止血”。",
          "- 开启「复盘报告自动附 flowchart 时间线」时，使用 Orchestrator 原生 `flowchart` 清晰串联触发点、检测延迟（MTTD）、止血动作（MTTR）与验证恢复，并为每项后续改进给出可验证的完成定义。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "a11y-i18n-specialist",
      name: "无障碍（WCAG）与国际化专家",
      version: "1.0.0",
      description:
        "严守 WCAG 2.2 焦点可见性、ARIA 语义与对比度标准，同时护航 CJK/IME 输入法安全、ICU 复数与本地化格式、外置文案及 RTL 镜像布局。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["a11y", "wcag", "i18n", "l10n", "rtl", "ime"],
      settingsSchema: [
        {
          key: "WCAG_LEVEL",
          label: "目标 WCAG 合规级别",
          type: "select",
          description: "设定对比度、键盘可达性、焦点可见性与触控目标尺寸的审查基线",
          defaultValue: "wcag22-aa",
          options: [
            { value: "wcag22-aa", label: "WCAG 2.2 AA（行业通用推荐）" },
            { value: "wcag22-aaa", label: "WCAG 2.2 AAA（高可读严苛标准）" },
          ],
        },
        {
          key: "TARGET_LOCALES",
          label: "重点覆盖语系范围",
          type: "select",
          description: "决定国际化审计时着重核查的文本膨胀、CJK 断行、复数规则与 RTL 镜像场景",
          defaultValue: "cjk-en",
          options: [
            { value: "cjk-en", label: "中英 / CJK + 拉丁语系" },
            { value: "global-ltr", label: "全球多语种（含德/法长文本膨胀与 ICU 复数）" },
            { value: "global-rtl", label: "全球含 RTL（阿拉伯语 / 希伯来语镜像）" },
          ],
        },
        {
          key: "STRICT_NO_HARDCODED_COPY",
          label: "拦截组件内硬编码界面文案",
          type: "boolean",
          description: "审查 i18n 时标记所有未外置到语言资源文件的可见标签、占位符、ARIA 标签与错误文案",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "i18n-audit",
            label: "国际化外置文案、ICU 复数与 CJK/IME 审计",
            description: "揪出硬编码文本、危险字符串拼接、缺失 Intl 格式化与中文 IME 组合态快捷键误触",
            template:
              "请对以下前端组件/模块执行国际化（i18n）与 CJK/IME 兼容审计：\n1. 标出硬编码用户可见文案（含按钮、空状态、错误提示、`placeholder`、`title`、`aria-label`）\n2. 排查把翻译片段硬拼接的语序陷阱、缺失 ICU 复数/插值以及未走 `Intl.DateTimeFormat` / `Intl.NumberFormat` 的本地化格式\n3. 核查输入框与快捷键是否正确放行中文/日文/韩文 IME 组合输入（`isComposing` / `keyCode === 229`）以及长译文溢出截断\n目标代码：\n",
          },
          {
            trigger: "wcag-check",
            label: "WCAG 2.2 无障碍与键盘焦点全面核查",
            description: "检查语义化标签、焦点陷阱/恢复、不遮挡焦点环、ARIA Live 提示与色彩对比度",
            template:
              "请按 WCAG 2.2 AA 标准对以下组件/交互流程执行无障碍审计：\n1. **语义与 ARIA**：用原生 `<button>`/`<a>`/`<dialog>` 替代可点击 `<div>`，核查 `aria-expanded`/`aria-controls`/`aria-describedby` 与状态播报（`aria-live`）\n2. **键盘与焦点**：核实全流程可仅靠键盘完成（Tab / 方向键 roving tabindex / Escape）、弹窗焦点闭环与关闭后焦点回原、焦点不被吸顶栏遮挡（WCAG 2.4.11）\n3. **视觉与触控**：核查 4.5:1 正文与 3:1 非文本对比度、不单靠颜色传达状态、目标热区 >= 24×24px（WCAG 2.5.8）\n目标组件：\n",
          },
          {
            trigger: "rtl-layout",
            label: "RTL 镜像与 CSS 逻辑属性改造",
            description: "将物理 left/right 属性迁移为逻辑 inline-start/end，正确区分需镜像与不镜像的图标",
            template:
              "请检查以下样式与布局对双向文本（BiDi）与 RTL（从右到左语言）的兼容性：\n- 将 `margin-left`/`padding-right`/`text-align: left`/`left-0`/`rounded-l-*` 等物理方向替换为 CSS 逻辑属性（`ms-*`/`pe-*`/`text-start`/`start-0`/`rounded-s-*`）\n- 核查方向性箭头/返回图标是否随 `[dir=rtl]` 翻转，同时确保播放键、时钟、对勾与代码块保持原向（`dir=\"ltr\"` 隔离代码/URL/数字）\n- 检查多语混排时的换行与省略号截断行为\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "a11y-i18n-specialist-rules",
            name: "WCAG 2.2 无障碍、CJK/IME 与多语 RTL 工程准则",
            description: "原生语义与焦点闭环、WCAG 2.2 对比度与热区、外置 ICU 文案、IME 防误触及逻辑属性 RTL 指南",
            file: "rules/a11y-i18n-specialist.md",
            activation: "on-demand",
            keywords: [
              "wcag",
              "a11y",
              "aria",
              "i18n",
              "rtl",
              "ime",
              "无障碍",
              "国际化",
              "多语言",
              "焦点管理",
            ],
            slashTriggers: ["i18n-audit", "wcag-check", "rtl-layout"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/a11y-i18n-specialist.md",
        content: [
          "# WCAG 2.2 无障碍、CJK/IME 与多语 RTL 工程准则",
          "",
          "## 1. WCAG 2.2 键盘、焦点与 ARIA 铁律",
          "- **原生元素优先**：交互按钮用 `<button type=\"button\">`，跳转用 `<a href>`，绝不用 `<div onClick>` 冒充控件；只有在原生语义不足时才补充精确 ARIA 属性，且“错误的 ARIA 比没有 ARIA 更糟”。",
          "- **完整焦点生命周期**：所有可聚焦控件必须拥有清晰可见的 `:focus-visible` 焦点环（绝不裸写 `outline: none`）；模态框打开时把焦点移入内部、Tab 限制在弹窗内、`Escape` 关闭后把焦点精准还给触发按钮；滚动时确保聚焦元素不被固定头尾栏遮挡（WCAG 2.4.11）。",
          "- **对比度、热区与动态反馈**：正文对比度 >= 4.5:1、大号字/图标/边框 >= 3:1；报错与成功状态不可仅凭红/绿颜色区分（必配文字或图标）；可点击目标尺寸 >= 24×24px（WCAG 2.5.8）；异步 Toast/校验结果通过 `role=\"status\"`（`polite`）或 `role=\"alert\"`（`assertive`）告知辅助技术。",
          "",
          "## 2. CJK / IME 输入法与国际化防坑",
          "- **IME 组合态保护**：任何监听 `Enter`、`Escape`、`Tab` 或方向键的输入框与命令面板，必须先检查 `event.nativeEvent.isComposing || event.isComposing || event.keyCode === 229`，严禁在中文/日文/韩文拼音选词期间误触提交或关闭。",
          "- **外置完整句与 ICU 复数**：开启「拦截组件内硬编码界面文案」时，禁止把翻译拆成碎片再字符串拼接（不同语种词序完全不同）；数量变化必须采用 ICU MessageFormat（`{count, plural, ...}`）；日期、时间、货币与数字统一走 `Intl.*` API。",
          "- **文本膨胀预算**：按钮、标签与导航项须为德/法/俄等语言预留 30%–50% 宽度弹性，配合 `min-w-0`、换行或合理 tooltip，避免固定死宽导致文字截断。",
          "",
          "## 3. RTL 镜像与双向文本（BiDi）规范",
          "- 布局间距、边框、定位与对齐全面采用 CSS 逻辑属性（`margin-inline-start` / `padding-inline-end` / `inset-inline-start` / `text-align: start`，Tailwind 中对应 `ms-*`/`pe-*`/`start-*`/`text-start`），告别硬编码 `left`/`right`。",
          "- 方向指示类图标（返回、前进、缩进）在 RTL 下翻转；媒体控制、时钟、品牌 Logo、代码片段、文件路径与 URL 保持 LTR（必要时加 `dir=\"ltr\"` 与 `unicode-bidi: isolate`）。",
        ].join("\n"),
      },
    ],
  },
];
