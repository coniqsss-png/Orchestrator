import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const FORMS_AND_DATA_GRID_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "form-validation-ux-pro",
      name: "表单校验与多步向导体验专家",
      version: "1.0.0",
      description:
        "以“奖励早、惩罚晚”校验时机、Schema 前后端同源校验、脏草稿防丢失保护、中文 IME 与粘贴兼容打磨零挫败感的复杂表单与多步向导（含 ask-user 流程定界）。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["forms", "validation", "ux", "wizard", "schema", "ime"],
      settingsSchema: [
        {
          key: "VALIDATION_TIMING",
          label: "默认实时校验时机",
          type: "select",
          description: "控制何时展示字段报错与何时清除报错，减少边打字边飘红的干扰",
          defaultValue: "blur-then-change",
          options: [
            { value: "blur-then-change", label: "首次失焦/提交报红，修改即刻消红（推荐）" },
            { value: "on-submit", label: "提交时集中校验并聚焦首个错项" },
          ],
        },
        {
          key: "PROTECT_DIRTY_DRAFT",
          label: "强制脏表单防误关与草稿留存",
          type: "boolean",
          description: "长表单或弹窗内有未保存修改时防止误触关闭/刷新直接丢稿",
          defaultValue: true,
        },
        {
          key: "SCOPE_WIZARD_WITH_ASK_USER",
          label: "复杂多步表单先用卡片对齐步骤边界",
          type: "boolean",
          description: "设计分步向导前若分支逻辑、暂存草稿或回退规则不明，先用 ask-user 卡片确认",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "form-audit",
            label: "表单交互摩擦、校验时机与 IME 体验审计",
            description: "排查过早报红、提交禁点黑盒、粘贴截断、中文 IME 误提交与失败丢表单输入问题",
            template:
              "请从零挫败感产品体验视角审计以下表单组件：\n1. **校验节奏**：排查用户刚敲 1 个字就标红、错误修正后不及时消红、或无理由 `disabled` 提交按钮却不告知缺哪一项的反模式\n2. **输入与粘贴人体工学**：核查中文/CJK IME 组合态防误触提交、粘贴带首尾空格/连字符（手机号、卡号、Token）自动宽容归一化、失败提交保留用户输入绝不清空\n3. **无障碍与焦点**：检查 `<label htmlFor>`、`aria-invalid`、`aria-describedby` 及提交报错自动聚焦首个出错字段\n目标表单：\n",
          },
          {
            trigger: "schema-form",
            label: "前后端同源 Schema 表单与提交防重设计",
            description: "基于 Zod/标准 Schema 统一前后端字段校验、服务端字段错精准回填与防连点提交锁",
            template:
              "请为以下业务表单设计前后端同源校验与健壮提交链路：\n- 抽离共享校验 Schema（含跨字段联动校验、长度/数值边界与 trim 归一化），前端即时提示 + 服务端零信任重验\n- 映射服务端返回的结构化字段错误（`fieldErrors`）到对应输入框，区分字段级错误与顶层网络错误\n- 补齐同步 `submittingRef` 防双击重复提交与乐观/保存反馈状态\n表单字段与业务规则：\n",
          },
          {
            trigger: "wizard-flow",
            label: "多步表单向导与分支草稿流设计",
            description: "先用 ask-user 对齐步骤切分与保存策略，再设计每步校验、自由回退与草稿恢复架构",
            template:
              "请为以下复杂录入/配置流程设计清晰的多步向导（Wizard）（若步骤划分、是否允许跳步/暂存草稿或条件分支逻辑尚不明确，先用 `ask-user` 卡片确认 2–3 个问题）：\n1. 每步职责边界、单步独立 Schema 校验与进度反馈\n2. 返回上一步保留已填数据、条件分支切走时的字段清理策略与离开页面脏草稿提醒\n3. 最终汇总核对页与幂等提交防重\n流程需求：\n",
          },
        ],
        skills: [
          {
            id: "form-validation-ux-pro-rules",
            name: "高可用表单校验、多步向导与 IME 体验准则",
            description: "晚报红早消红、宽容粘贴、IME 防误触、脏草稿保护、服务端错精准回填与 ask-user 流程定界清单",
            file: "rules/form-validation-ux-pro.md",
            activation: "on-demand",
            keywords: [
              "react-hook-form",
              "form validation",
              "multi-step form",
              "dirty state",
              "wizard",
              "表单校验",
              "多步表单",
              "草稿保护",
              "输入法粘贴",
              "失焦校验",
            ],
            slashTriggers: ["form-audit", "schema-form", "wizard-flow"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/form-validation-ux-pro.md",
        content: [
          "# 高可用表单校验、多步向导与 IME 体验准则",
          "",
          "## 1. “晚报红、早消红”校验黄金法则",
          "- **别在用户还没打完时打断他**：首次输入过程中不在每个 `onChange` 立刻弹红字报错（如刚输 `a` 就提示“邮箱格式错误”）；首次报错发生在**失焦（`onBlur`）或点击提交**时，一旦某字段进入出错态，随后 `onChange` 只要修正合法就**立刻消除红框**给正向反馈。",
          "- **少用黑盒禁用提交按钮**：除提交进行中防重入外，避免把主提交按钮悄悄置灰却不告诉用户缺了哪个必填项；允许点击提交并把焦点与视口平滑滚到首个出错字段。",
          "",
          "## 2. 宽容输入、IME 与提交防丢稿铁律",
          "- **宽容粘贴与自动归一化**：对邮箱、URL、数字、代码标识在校验前优雅 `trim()`，允许用户粘贴带空格/连字符的编号并自动清洗，严禁阻止粘贴（`onPaste` 拦截是高危体验灾难）。",
          "- **中文 IME 安全**：监听 `Enter` 提交或快捷键前必判 `isComposing || keyCode === 229`，绝不在拼音选词确认瞬间误提交表单。",
          "- **绝不因报错清空用户输入**：网络超时或后端校验失败时完整保留当前输入并精准把 `fieldErrors` 绑定到对应控件下方；同步使用 `submittingRef` 防止双击连发两次写请求。",
          "- 开启「强制脏表单防误关与草稿留存」时，多字段表单/弹窗在 `isDirty === true` 时防止误点遮罩层或关闭弹窗瞬间丢弃用户辛苦填写的内容。",
          "",
          "## 3. 多步向导与无障碍语义",
          "- 开启「复杂多步表单先用卡片对齐步骤边界」时，涉及条件分支、草稿暂存或分步持久化取舍，先用 `ask-user` 卡片与用户确认。",
          "- 每个输入框必须有可见 `<label>`（不用 `placeholder` 充当唯一标签，打字后会消失）、错误文案通过 `aria-invalid` + `aria-describedby` 关联，并声明合适 `inputMode` / `autoComplete` 提升移动端与密码管理器体验。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "table-virtualization-grid",
      name: "大数据表格与虚拟列表性能专家",
      version: "1.0.0",
      description:
        "以行/列虚拟化、稳定表头与列宽防抖、游标/服务端分页协同、多选与键盘网格导航打造万级数据 60fps 丝滑数据表与长列表。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["table", "virtualization", "datagrid", "pagination", "performance", "keyboard"],
      settingsSchema: [
        {
          key: "VIRTUALIZE_THRESHOLD",
          label: "启用虚拟滚动的条目阈值",
          type: "number",
          description: "超过该行数的复杂列表/表格默认评估窗口虚拟化或服务端分页",
          defaultValue: 150,
          placeholder: "150",
        },
        {
          key: "PREFER_SERVER_SORT_FILTER",
          label: "大数据集优先服务端排序与筛选",
          type: "boolean",
          description: "数据总量超出单页加载能力时将筛选/排序/分页下沉服务端并同步 URL 查询态",
          defaultValue: true,
        },
        {
          key: "REQUIRE_KEYBOARD_GRID_NAV",
          label: "强制核查键盘行导航与焦点保持",
          type: "boolean",
          description: "保障上下方向键、Enter/Space 选择及虚拟滚动切换时焦点不莫名丢失",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "table-perf",
            label: "大数据表格渲染卡顿与重排诊断",
            description: "排查整表重渲染、单元格内联闭包、无固定列宽抖动与主线程全量排序阻塞",
            template:
              "请对以下数据表格/列表组件执行 60fps 渲染性能诊断（引用精确文件与行号）：\n1. 定位全量 DOM 渲染、行勾选/悬浮导致整表重渲染、`columns` 每次渲染重建导致表头状态丢失的问题\n2. 核查数值列是否使用 `tabular-nums`、长文本单元格是否加 `min-w-0 truncate` 防撑破列宽与触发布局抖动\n3. 给出最小高收益优化方案（单元格 memo 隔离、虚拟化或分页下沉）\n目标组件：\n",
          },
          {
            trigger: "virtual-list",
            label: "虚拟滚动（定高 / 动态行高）方案设计",
            description: "设计无跳动虚拟列表、动态高度测量缓存、overscan 调优与吸顶分组/表头对齐",
            template:
              "请为以下长列表/大数据表设计丝滑无跳动的虚拟滚动实现：\n- 明确采用定高虚拟化还是动态行高测量（`ResizeObserver` + 高度估计缓存 + 向上追加消息时的滚动锚定防跳动）\n- 核查 `overscan` 缓冲条数、稳定业务 `key`（绝不用虚拟窗索引作 React key）、吸顶表头横纵联动滚动对齐\n- 保障屏幕阅读器 `aria-rowcount` / `aria-rowindex` 与打印/查找降级体验\n列表特征：\n",
          },
          {
            trigger: "filter-ux",
            label: "表格筛选、排序、批量勾选与服务端分页设计",
            description: "处理筛选防抖防乱序回写、跨页全选语义、URL 状态同步与空结果快速重置",
            template:
              "请为以下数据表设计稳健的筛选、搜索、排序与分页交互：\n1. 搜索/筛选输入防抖 + `AbortController` / 请求序号防慢查询乱序覆盖新结果，切筛选时重置游标/页码\n2. 明确“当前页全选 vs 跨页符合条件全选”的清晰语义，绝不让用户误批量删除未看见的数据\n3. 将筛选与排序状态优雅同步到 URL（刷新/分享不丢失），并设计高对比度的筛选激活标签与一键清空\n目标表格场景：\n",
          },
        ],
        skills: [
          {
            id: "table-virtualization-grid-rules",
            name: "万级数据表格、虚拟滚动与筛选分页工程准则",
            description: "虚拟滚动防跳动、吸顶表头与固定列宽、防乱序服务端分页筛选、批量安全语义及键盘导航清单",
            file: "rules/table-virtualization-grid.md",
            activation: "on-demand",
            keywords: [
              "tanstack table",
              "virtual list",
              "data grid",
              "sticky header",
              "server pagination",
              "虚拟列表",
              "表格性能",
              "大数据表格",
              "吸顶表头",
              "键盘导航",
            ],
            slashTriggers: ["table-perf", "virtual-list", "filter-ux"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/table-virtualization-grid.md",
        content: [
          "# 万级数据表格、虚拟滚动与筛选分页工程准则",
          "",
          "## 1. 虚拟化与零整表重渲染纪律",
          "- **超越阈值果断虚拟化**：复杂行节点数超过「启用虚拟滚动的条目阈值」时，采用窗口虚拟化（如 `@tanstack/react-virtual`）只挂载视口 + 合理 `overscan`（5–10 行）的 DOM；动态行高必须缓存实测高度并在列表顶部插入数据时锚定 `scrollTop` 防止画面跳动。",
          "- **严禁把状态变化扩散到整张表**：`columns` 定义放在组件外或稳定 `useMemo`；将行选中态（`selectedIdSet.has(row.id)` 传布尔 `isSelected` 而非把整个 `Set` 传给每行）与稳定行回调隔离开，确保勾选 1 行只重渲染该行。",
          "- **稳定业务 `key`**：虚拟化与可排序表格严禁使用数组下标或虚拟池索引作为 React `key`，避免行复用时残留输入态或错位勾选。",
          "",
          "## 2. 视觉秩序、吸顶表头与防抖动排版",
          "- 表格采用显式列宽或 `table-layout: fixed`，数字/金额/时间列**右对齐 + `tabular-nums`**，文本列左对齐 + `min-w-0 truncate` 防止长词撑爆横向滚动；吸顶表头（`position: sticky; top: 0`）配实色不透明背景与细底边避免内容穿透。",
          "- 加载下一页或排序刷新时**保留旧表体并展示轻态顶部加载条**（避免整表闪白塌陷再撑开导致严重视觉跳动）。",
          "",
          "## 3. 服务端筛选、分页与安全批量操作",
          "- 筛选/搜索变更触发异步拉取时，必须配合 `AbortController` 或单调请求序号拦截过期慢响应，同时将页码/游标重置回第一页；高变动数据优先游标分页防止翻页漏项或重复行。",
          "- **跨页批量操作绝不玩文字游戏**：点击全选默认仅勾选**当前页可见行**；若支持跨页全选必须额外弹出显式横幅确认“已选当前页 50 项，是否改选全部 2,340 项匹配结果？”。",
          "- 开启「强制核查键盘行导航与焦点保持」时，支持上下方向键/Roving Tabindex 浏览与 `Space`/`Enter` 操作，并补齐 `aria-sort`、`aria-rowcount` 与 `aria-rowindex`。",
        ].join("\n"),
      },
    ],
  },
];
