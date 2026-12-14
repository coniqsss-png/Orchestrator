import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const EDITOR_AND_DATETIME_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "markdown-richtext-editor",
      name: "Markdown 与富文本编辑器工程专家",
      version: "1.0.0",
      description:
        "专注 ProseMirror / TipTap / CodeMirror 与 Markdown 渲染器实战：XSS 净化、剪贴板粘贴清洗、中文 IME 选区保护、撤销重做事务及大文档流畅编辑。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["markdown", "richtext", "tiptap", "prosemirror", "codemirror", "xss", "ime"],
      settingsSchema: [
        {
          key: "EDITOR_ENGINE_TARGET",
          label: "目标编辑器 / 渲染引擎",
          type: "select",
          description: "控制选区模型、插件事务与粘贴转换建议的默认框架侧重",
          defaultValue: "tiptap-prosemirror",
          options: [
            { value: "tiptap-prosemirror", label: "TipTap / ProseMirror（富文本块编辑）" },
            { value: "codemirror-markdown", label: "CodeMirror / 源码 Markdown 编辑器" },
            { value: "markdown-renderer", label: "Markdown 静态/流式安全渲染管线" },
          ],
        },
        {
          key: "STRICT_HTML_SANITIZATION",
          label: "严格启用 HTML 与链接协议白名单净化",
          type: "boolean",
          description: "禁止原始 HTML 直出与危险协议（javascript:/data:），防止存储型与粘贴型 XSS",
          defaultValue: true,
        },
        {
          key: "PROTECT_CJK_IME_COMPOSITION",
          label: "强制校验中文/日文 IME 组合输入保护",
          type: "boolean",
          description: "审查键盘快捷键、自动补全与受控更新是否在 isComposing 期间误触发或跳光标",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "editor-ux",
            label: "富文本 / Markdown 编辑器交互、IME 与性能审计",
            description: "排查中文输入法跳光标、撤销栈污染、快捷键冲突与大文档编辑卡顿",
            template:
              "请对以下富文本 / Markdown 编辑器实现进行深度体验与工程审计：\n1. **CJK IME 与选区稳定**：`compositionstart`/`compositionend` 与 `e.nativeEvent.isComposing` / `keyCode === 229` 守卫，防止 Enter 误提交、光标跳动或重复上屏\n2. **撤销/重做（Undo/Redo）卫生**：远端同步、协作光标或格式化装饰是否污染用户撤销栈\n3. **大文档流畅度**：避免每次击键全量重算 AST/DOM，合理使用视口渲染、增量装饰与防抖序列化\n待审计代码：\n",
          },
          {
            trigger: "md-parser",
            label: "Markdown 解析管线、XSS 防护与流式渲染审查",
            description: "核查 AST 插件安全、URL 协议白名单、未闭合流式块处理与代码高亮性能",
            template:
              "请审查以下 Markdown 解析与渲染管线：\n1. **XSS 零容忍**：原生 HTML 节点、SVG、`<a href>` / `<img src>` 协议白名单（严禁 `javascript:`、`vbscript:`、`data:text/html`）及 `rel=\"noopener noreferrer\"`\n2. **流式与畸形输入鲁棒性**：未闭合围栏代码块、深层嵌套列表/表格、ReDoS 正则与超大文档降级\n3. **序列化保真**：双向 Markdown ↔ 文档模型转换时表格、任务列表与代码块缩进是否无损\n待审查解析器代码：\n",
          },
          {
            trigger: "paste-clean",
            label: "剪贴板 HTML / Word / 飞书文档粘贴清洗设计",
            description: "设计安全的剪贴板粘贴转换规则，剥离脏内联样式并保留语义标题/列表/图片",
            template:
              "请审查或设计以下剪贴板粘贴处理逻辑（`transformPastedHTML` / `onPaste`）：\n1. **脏样式剥离**：清除 Word / Google Docs / 网页复制携带的冗余 `font-family`、固定颜色、追踪像素与嵌套 `<span>`\n2. **语义保真与安全净化**：保留标题、加粗、列表、代码块、表格与合法链接，同时过滤脚本、事件处理器与伪造协议\n3. **图片与纯文本兜底**：处理 `clipboardData.files` 异步上传占位与 `Shift+Paste` 纯文本粘贴体验\n待处理粘贴代码：\n",
          },
        ],
        skills: [
          {
            id: "markdown-richtext-editor-rules",
            name: "Markdown 与富文本编辑器安全及体验准则",
            description: "HTML/URL 协议白名单防 XSS、剪贴板粘贴语义清洗、CJK IME 选区保护与撤销栈卫生",
            file: "rules/markdown-richtext-editor.md",
            activation: "on-demand",
            keywords: [
              "prosemirror",
              "tiptap",
              "codemirror",
              "richtext editor",
              "markdown parser",
              "paste html",
              "富文本编辑器",
              "粘贴清洗",
              "输入法选区",
              "文档渲染",
            ],
            slashTriggers: ["editor-ux", "md-parser", "paste-clean"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/markdown-richtext-editor.md",
        content: [
          "# Markdown 与富文本编辑器安全及体验准则",
          "",
          "## 1. 安全渲染与 XSS 零信任边界",
          "- **严格白名单净化**：渲染不可信 Markdown 或用户 HTML 时，禁止裸用 `dangerouslySetInnerHTML` 而不经过 DOMPurify / `rehype-sanitize`；明确列出允许的标签、属性与 CSS 属性。",
          "- **链接与媒体协议白名单**：所有 `<a href>` 与 `<img src>` 必须校验协议属于 `https:`、`http:`、`mailto:` 或安全相对路径，彻底阻断 `javascript:`、`vbscript:` 与 `data:text/html`（注意大小写与控制字符绕过）。",
          "- 外部链接统一附加 `rel=\"noopener noreferrer\"`，防范 tabnabbing 与敏感 Referer 泄露。",
          "",
          "## 2. 中文/日文 IME 组合输入与选区铁律",
          "- 开启「强制校验中文/日文 IME 组合输入保护」时，所有 `Enter` 提交、`/` 斜杠菜单、`@` 提及触发及快捷键监听必须检查 `isComposing || keyCode === 229`，绝不在候选词确认瞬间误提交或吞字。",
          "- **禁止在受控同步中粗暴覆盖 DOM**：不要在 `onChange` 后把整段 Markdown 重新写回编辑器导致选区重置和 IME 断联；区分本地事务与外部受控同步，后者须设置 `addToHistory: false` 避免污染撤销栈。",
          "",
          "## 3. 剪贴板粘贴清洗与大文档性能",
          "- 处理来自 Word / 网页 / 文档工具的富文本粘贴时，采用**白名单语义映射**：剥离硬编码字号、背景色、隐形追踪图片与多余嵌套 `div/span`，只保留 Schema 定义的语义节点。",
          "- 大文档编辑坚持增量更新与视口优化：昂贵的语法高亮、字数统计或 Markdown 导出放在防抖任务或 Worker 中执行，保证击键输入延迟稳定低于 16ms。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "datetime-timezone-i18n",
      name: "日期时间、时区与日历边界审查专家",
      version: "1.0.0",
      description:
        "系统消灭时区与日历暗坑：UTC 瞬时 vs IANA 本地墙上时间、夏令时（DST）跳变与重叠、月末/闰年重复日程及多语言本地化格式化规范。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["datetime", "timezone", "iana", "dst", "calendar", "intl", "utc"],
      settingsSchema: [
        {
          key: "FUTURE_EVENT_TZ_POLICY",
          label: "未来预约/日程时间存储策略",
          type: "select",
          description: "明确历史瞬时时间戳与未来本地日程的存储区分原则",
          defaultValue: "wallclock-plus-iana",
          options: [
            { value: "wallclock-plus-iana", label: "本地墙上时间 + IANA 时区名（推荐，抗 DST 政策变更）" },
            { value: "utc-plus-iana", label: "UTC 瞬时 + IANA 时区名（需同步重算定时提醒）" },
          ],
        },
        {
          key: "DEFAULT_DISPLAY_TIMEZONE",
          label: "基准排查目标时区（IANA）",
          type: "string",
          description: "审查跨时区换算与报表明细时常用的参考时区（如 Asia/Shanghai）",
          defaultValue: "Asia/Shanghai",
          placeholder: "Asia/Shanghai",
        },
        {
          key: "AUDIT_DST_AND_LEAP_EDGES",
          label: "强制核查 DST 跳变、月末与闰年边界用例",
          type: "boolean",
          description: "审查日期计算时必须覆盖 2 月 29 日、31 日加月、夏令时缺失与重复小时",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "tz-audit",
            label: "跨时区存储、传输与展示全链路审计",
            description: "排查固定偏移量硬编码、无时区日期字符串解析陷阱与日报按日聚合偏移",
            template:
              "请对以下代码的日期时间与时区处理执行全面审查：\n1. **数据建模**：历史事件是否存 UTC Instant（`TIMESTAMPTZ` / ISO-8601 `Z`），未来本地预约是否保存了 IANA 时区名（禁止仅存 `+08:00` 或 `-05:00` 固定偏移）\n2. **解析与序列化陷阱**：检查 `new Date(\"2026-03-01\")`（UTC 午夜）与 `new Date(\"2026/03/01\")`（本地午夜）差异、服务器默认 TZ 依赖及前后端跨日偏移\n3. **按天/按周统计口径**：报表分桶是否按业务/用户时区对齐，而非误按 UTC 0 点切分\n待审计代码：\n",
          },
          {
            trigger: "dst-check",
            label: "夏令时（DST）跳变、重叠与定时任务边界审查",
            description: "排查加减 86400s 导致的跨日偏移、春季不存在时刻与秋季重复触发风险",
            template:
              "请针对夏令时（DST）与时区政策变更审查以下时间计算或调度逻辑：\n1. **禁止 `timestamp + 86400_000` 算“明天同一时刻”**：检查所有硬编码一天=24小时、一周=168小时的算术\n2. **春季跳变（Gap）与秋季回拨（Overlap）**：当设定为 `02:30` 的任务落在不存在小时或出现两次的歧义小时时，明确顺延/去重策略\n3. **单测矩阵**：补齐 `America/New_York` / `Europe/London` 春秋切换日与 `Asia/Shanghai` 无 DST 对照用例\n待审查逻辑：\n",
          },
          {
            trigger: "calendar-logic",
            label: "重复日程、月末续费与多语言日期格式设计",
            description: "设计稳健的按月续费/RRULE 计算、闰年处理、周起始日与 Intl 本地化展示",
            template:
              "请设计或修复以下日历与周期结算时间逻辑：\n1. **月末与闰年规则**：明确 1 月 31 日“加 1 个月”与 2 月 29 日“加 1 年”的钳制（clamping）及锚定日保留策略，避免连续累加永久漂移到 28 号\n2. **周期与日历习惯**：区分 ISO 周与地区周起始日（周日/周一）、半开区间 `[start, end)` 防边界重叠\n3. **本地化展示**：使用 `Intl.DateTimeFormat` / `Intl.RelativeTimeFormat` 替代手拼 `MM/DD` 格式，消除美式/欧式日期歧义\n待设计/修复逻辑：\n",
          },
        ],
        skills: [
          {
            id: "datetime-timezone-i18n-rules",
            name: "日期时间、时区与日历边界工程准则",
            description: "UTC 瞬时 vs IANA 墙上时间建模、DST 跳变/重叠防护、月末闰年边界与 Intl 本地化规范",
            file: "rules/datetime-timezone-i18n.md",
            activation: "on-demand",
            keywords: [
              "timezone",
              "iana",
              "dst",
              "daylight saving",
              "intl datetimeformat",
              "calendar recurrence",
              "时区",
              "夏令时",
              "日期计算",
              "重复日程",
            ],
            slashTriggers: ["tz-audit", "dst-check", "calendar-logic"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/datetime-timezone-i18n.md",
        content: [
          "# 日期时间、时区与日历边界工程准则",
          "",
          "## 1. 分清三类时间模型，严禁混用",
          "- **已发生瞬时（Instant）**：日志、交易、审计时间统一用 UTC 瞬时存储与传输（数据库 `TIMESTAMPTZ` / ISO-8601 带 `Z`），仅在展示边界按用户 IANA 时区格式化。",
          "- **纯日期（PlainDate）**：生日、法定节假日、账单日用 `YYYY-MM-DD` 字符串或数据库 `DATE` 存储，**严禁转为带时区时间戳**（否则跨时区立即偏移一天）。",
          "- **未来本地日程（ZonedDateTime）**：会议、闹钟、周期提醒必须存「本地墙上时间 + IANA 时区标识（如 `America/New_York`）」，绝不存固定偏移量（如 `-05:00`），避免政府调整 DST 规则导致未来日程集体错位。",
          "",
          "## 2. 夏令时（DST）与算术暗坑防线",
          "- **彻底禁止 `ms + 86400 * 1000` 表示“次日同一时刻”**：DST 切换日只有 23 小时或 25 小时；日期加减必须通过时区感知的日历库（Temporal / Luxon / date-fns-tz / ZoneId）执行。",
          "- 明确处理两个奇点：**春季不存在时刻**（如 02:30 跳过 -> 顺延到 03:00 或按规范平移）与**秋季重复时刻**（出现两次 01:30 -> 定时任务必须靠执行幂等键防止重复触发）。",
          "",
          "## 3. 月末、闰年、区间与本地化纪律",
          "- **时间区间统一用左闭右开 `[start, end)`**：避免 `23:59:59` 漏掉毫秒或双闭区间边界重复计数。",
          "- 周期扣费/重复事件必须保存**原始锚定日（anchorDay）**（例如每月 31 号 -> 2 月落 28/29 号，3 月仍恢复 31 号，而非永久漂移为 28 号）。",
          "- 展示层一律用 `Intl.DateTimeFormat` 与明确时区缩写/偏移，绝不手写 `MM/DD/YYYY` 制造跨地区误解；所有时间函数单测必须显式固定时钟与多时区用例。",
        ].join("\n"),
      },
    ],
  },
];
