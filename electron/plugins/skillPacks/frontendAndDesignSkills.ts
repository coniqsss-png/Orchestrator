import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const FRONTEND_AND_DESIGN_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "react-perf-specialist",
      name: "React 与前端性能调优专家",
      version: "1.0.0",
      description:
        "聚焦 React 19 渲染链路、Memo 引用稳定性、流式 rAF 节流、布局抖动治理与构建包体瘦身，先定位实测瓶颈再做最小高收益优化。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["react", "performance", "memo", "bundle", "rendering", "frontend"],
      settingsSchema: [
        {
          key: "PERF_PROFILE_FIRST",
          label: "先定位瓶颈再优化",
          type: "boolean",
          description: "优先追溯真实重渲染源、帧耗时或包体构成，禁止无依据地到处套 memo",
          defaultValue: true,
        },
        {
          key: "REACT_PERF_STRATEGY",
          label: "React 19 调优策略",
          type: "select",
          description: "指定团队偏好的渲染优化与引用稳定性风格",
          defaultValue: "manual-memo",
          options: [
            { value: "manual-memo", label: "显式稳定引用（memo / useCallback）" },
            { value: "concurrent-first", label: "并发调度优先（useTransition / Deferred）" },
            { value: "compiler-ready", label: "Compiler 友好（纯渲染与状态就近下沉）" },
          ],
        },
        {
          key: "BUNDLE_WARN_KB",
          label: "单 Chunk 体积警戒线 (KB)",
          type: "number",
          description: "分析构建产物时，超过该阈值主动给出拆包或依赖瘦身方案",
          defaultValue: 250,
          placeholder: "250",
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "perf-react",
            label: "React 渲染与交互性能诊断",
            description: "追踪高频重渲染源、长列表卡顿、流式更新抖动与布局回流瓶颈",
            template:
              "请对以下 React 组件/页面执行渲染与交互性能诊断：\n1. 追踪状态变更触发源与级联重渲染子树（指明精确文件与行号）\n2. 识别流式高频更新、同步布局回流（layout thrash）或阻塞主线程的重计算\n3. 按收益/改动比排序，给出最小可验证优化方案与验证方式\n目标范围：\n",
          },
          {
            trigger: "memo-audit",
            label: "Memo 稳定性与引用失效审计",
            description: "定位 React.memo 失效根因（内联回调/对象、过宽 Context、派生新数组）",
            template:
              "请审计以下组件树的 Memo 与引用稳定性：\n- 找出看似包裹了 `React.memo` 却因不稳定 props（内联对象/函数/派生数组/children）每次都失效的节点\n- 检查自定义 comparator 是否有漏比字段导致陈旧闭包或视图不同步风险\n- 标出可安全删除的冗余 `useMemo` / `useCallback`\n目标文件：\n",
          },
          {
            trigger: "bundle-diet",
            label: "前端构建产物与包体瘦身",
            description: "分析重型依赖、未拆分的懒加载弹框、冗余字体/图标与 Tree-shaking 阻断点",
            template:
              "请对当前前端构建配置与产物执行包体瘦身审计：\n1. 列出体积最大的 JS/CSS/字体/静态资源与引入源头\n2. 识别可按需 `React.lazy` 拆分、可替换轻量实现或存在全量导入的依赖\n3. 给出不破坏体验的最小瘦身改动与预期节省体积\n关注区域：\n",
          },
        ],
        skills: [
          {
            id: "react-perf-specialist-playbook",
            name: "React 19 渲染与前端性能调优准则",
            description: "状态就近下沉、稳定引用、rAF 流式合并、防布局抖动与包体瘦身清单",
            file: "rules/react-perf-specialist.md",
            activation: "on-demand",
            keywords: [
              "react perf",
              "usememo",
              "usecallback",
              "re-render",
              "bundle size",
              "virtualization",
              "重渲染",
              "前端性能",
              "包体瘦身",
              "卡顿优化",
            ],
            slashTriggers: ["perf-react", "memo-audit", "bundle-diet"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/react-perf-specialist.md",
        content: [
          "# React 19 与前端性能调优准则",
          "",
          "## 1. 核心原则：先证瓶颈，后动结构",
          "- 开启「先定位瓶颈再优化」时，先追踪触发链（哪个 state/Context/store 更新引起了哪棵子树重渲染、哪段代码占据帧预算或包体），再实施最小定向优化；禁止不加区分地给每个表达式套 `useMemo` / `useCallback`。",
          "- 优化必须保持功能语义、无障碍交互与渲染结果完全等价；任何自定义 `React.memo` 比较函数必须显式覆盖所有参与渲染或事件回调的 props，严禁漏比导致陈旧闭包。",
          "",
          "## 2. React 19 渲染与状态隔离清单",
          "- **状态下沉（Colocate）**：将高频变化状态（输入内容、hover、滚动位置、流式输出）隔离在叶子组件或独立订阅中，避免触发父容器和兄弟列表整树重渲染。",
          "- **并发优先级切分**：把输入/点击等紧急交互与大列表过滤、复杂 Markdown/图表解析拆分，使用 `useTransition` 或 `useDeferredValue` 保持输入零卡顿。",
          "- **流式输出 rAF 合并**：高频事件（IPC token 流、scroll、resize、pointermove）先写入 ref 缓冲，通过 `requestAnimationFrame` 每帧最多提交一次状态，组件卸载时必调用 `cancelAnimationFrame`。",
          "- **Context 读写分离**：不要把高频变化的 state 与稳定回调打包在同一个未缓存 Context value 中；将稳定 actions 与易变状态拆分为不同 Context 或使用选择器订阅。",
          "",
          "## 3. 高频反模式与排查重点",
          "- **无效 Memo**：子组件包了 `memo`，父组件却传入 `style={{ ... }}`、`onSelect={(id) => ...}`、`items.filter(...)` 或内联 JSX `children`，导致浅比较每帧必败。",
          "- **Effect 驱动派生状态**：本可在渲染期直接计算或 `useMemo` 派生的值被放进 `useState + useEffect`，制造无谓的二次渲染与视觉闪烁。",
          "- **布局抖动（Layout Thrash）**：在循环或高频回调中交替读取几何属性（`getBoundingClientRect` / `scrollHeight` / `offsetTop`）与写入样式。坚持先批量读、再批量写，动画仅作用于 `transform` 与 `opacity`。",
          "- **长列表无界渲染**：超过百条高复杂度节点优先评估虚拟化、`content-visibility: auto` 或分页折叠，严禁使用数组下标作为可增删排序列表的 `key`。",
          "",
          "## 4. 包体与资源治理",
          "- 核对「单 Chunk 体积警戒线 (KB)」：重型弹窗、可视化渲染器、编辑器等非首屏模块优先使用 `React.lazy` 动态拆包；检查字体子集（仅保留所需字重与 `.woff2`）、全量图标/工具库导入与重复 polyfill。",
          "",
          "## 5. 架构取舍沟通",
          "- 当优化方案涉及产品体验权衡（例如虚拟滚动 vs 折叠分页、延后首屏非核心模块加载、简化动效换取帧率）时，优先使用 `ask-user` 交互式提问卡片列出 2–3 个方案与收益对比，由用户确认后再改。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "tailwind-ui-craftsman",
      name: "极简 UI 与设计系统匠人",
      version: "1.0.0",
      description:
        "以视觉层级、低噪留白、克制动效、无障碍对比度与 Tailwind v4 语义 Token 纪律打磨克制耐看的现代产品界面。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["tailwind", "ui", "design-system", "tokens", "responsive", "a11y"],
      settingsSchema: [
        {
          key: "UI_DENSITY",
          label: "界面信息密度",
          type: "select",
          description: "控制留白节奏、内边距与控件高度的基准偏好",
          defaultValue: "comfortable",
          options: [
            { value: "airy", label: "舒展留白（阅读与创作优先）" },
            { value: "comfortable", label: "均衡克制（现代桌面应用）" },
            { value: "compact", label: "紧凑专业（高频研发工作台）" },
          ],
        },
        {
          key: "MOTION_DISCIPLINE",
          label: "动效克制等级",
          type: "select",
          description: "控制页面与弹窗过渡动画的节奏与克制程度",
          defaultValue: "subtle",
          options: [
            { value: "subtle", label: "克制微动效（150–220ms ease-out）" },
            { value: "minimal", label: "极简瞬态（仅必要状态切换）" },
            { value: "reduced", label: "零装饰动效（始终尊重 reduced-motion）" },
          ],
        },
        {
          key: "STRICT_DESIGN_TOKENS",
          label: "严格复用语义 Token",
          type: "boolean",
          description: "禁止散落硬编码色值与随意魔法像素，统一复用主题变量与间距阶梯",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ui-polish",
            label: "界面降噪与视觉层级打磨",
            description: "去除多余边框、重阴影与视觉噪音，强化留白秩序与主次操作对比",
            template:
              "请以极简现代产品设计标准打磨以下组件/页面：\n1. 削减多余边框、卡片嵌套、花哨渐变和无意义徽章\n2. 通过字重、色彩透明度、留白分组建立清晰视觉层级，每区只保留 1 个主操作\n3. 完善 hover / focus-visible / disabled / loading / empty 状态并保持改动克制\n目标组件：\n",
          },
          {
            trigger: "design-tokens",
            label: "设计 Token 与样式体系规范化",
            description: "收敛硬编码颜色、字号、圆角、阴影与 Tailwind v4 主题变量",
            template:
              "请审查并收敛以下样式与组件中的 Design Tokens：\n- 找出硬编码色值、不一致的圆角/间距/字号阶梯与重复样式片段\n- 对齐项目现有的 CSS 变量 / Tailwind v4 `@theme` 语义 Token（兼顾深浅色与对比度）\n- 给出清晰可复用的命名与最小重构方案\n目标范围：\n",
          },
          {
            trigger: "responsive-fix",
            label: "响应式与容器溢出修复",
            description: "排查窄窗/分屏下的文本溢出、Flex 挤压、嵌套滚动条与弹窗越界",
            template:
              "请对以下布局执行响应式与极端内容压力排查：\n- 检查 Flex/Grid 子项是否遗漏 `min-w-0` / `min-h-0` / `shrink-0`\n- 验证超长无空格文本、中英混排标题、高缩放比与窄窗口下的换行/截断与滚动边界\n- 修复双层滚动条或固定底栏遮挡问题\n目标组件：\n",
          },
        ],
        skills: [
          {
            id: "tailwind-ui-craftsman-rules",
            name: "极简 UI 与 Tailwind v4 设计系统规范",
            description: "视觉降噪、间距阶梯、动效克制、无障碍对比度与响应式防溢出指南",
            file: "rules/tailwind-ui-craftsman.md",
            activation: "on-demand",
            keywords: [
              "tailwind",
              "design tokens",
              "responsive layout",
              "grid layout",
              "tailwind css",
              "样式优化",
              "响应式布局",
              "界面打磨",
              "视觉留白",
              "溢出修复",
            ],
            slashTriggers: ["ui-polish", "design-tokens", "responsive-fix"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/tailwind-ui-craftsman.md",
        content: [
          "# 极简 UI 与 Tailwind v4 设计系统规范",
          "",
          "## 1. 视觉层级与降噪原则",
          "- **先减法后加法**：优先通过字号/字重/文字透明度对比、8px 阶梯留白与微妙的表面色差区分信息层级，避免“卡片套卡片 + 四周描边 + 彩色徽章堆叠”的高噪设计。",
          "- **单一主焦点**：每个面板或弹窗底部只保留 1 个 Primary 按钮，其余操作降级为次级或幽灵态；高风险破坏性操作与主按钮拉开距离并给明确确认态。",
          "- **亲密性法则（内紧外松）**：标签与控件间距（`gap-1.5` / `gap-2`）必须小于区块之间的间距（`gap-4` / `gap-6`），让用户无需分割线也能一眼读懂分组关系。",
          "",
          "## 2. Tailwind v4 与语义 Token 纪律",
          "- 开启「严格复用语义 Token」时，优先复用项目 CSS 变量与 `@theme` 语义色（背景、表面、分隔线、主次文本、状态色），禁止在组件内散落写死裸色值（如 `text-[#666]`）导致深浅色主题撕裂。",
          "- **严禁动态拼接类名**：绝对不要写 ``bg-${tone}-500`` 导致 Tailwind 静态扫描漏生成样式；必须用完整静态字符串映射对象（`Record<Tone, string>`）。",
          "- **现代布局习惯**：优先使用 `flex`/`grid` + `gap-*` 而非 `space-y-*` 叠外边距；使用逻辑对齐与等宽数字 `tabular-nums` 渲染计时、token 数、文件大小与计数徽章，防止数值跳动引起抖动。",
          "",
          "## 3. 响应式、溢出与滚动安全检查",
          "- Flex/Grid 文本容器必加 `min-w-0` 才能让 `truncate` / `break-words` 生效；图标与固定宽度徽章必加 `shrink-0` 防止被挤压变形。",
          "- 滚动容器坚持单层滚动：外层 `flex flex-col overflow-hidden`，可滚主体 `min-h-0 flex-1 overflow-y-auto`；弹窗始终限制最大高度（如 `max-h-[85vh]`）并固定头尾操作区。",
          "",
          "## 4. 动效克制与无障碍（A11y）底线",
          "- 仅动画化 `transform` 与 `opacity`，过渡时长 150–220ms `ease-out`，并遵循 `motion-reduce:transition-none` / `prefers-reduced-motion`。",
          "- 正文对比度 >= 4.5:1，次要说明与边框保持清晰可辨；所有可交互元素必须有可见 `:focus-visible` 焦点环（绝不单独写 `outline-none`）与合理点击热区，输入框/快捷键正确兼容中文 IME 组合态与 `Escape` 关闭。",
          "",
          "## 5. 审美与布局分支确认",
          "- 当页面存在多种合理布局或视觉密度取向（例如右侧抽屉 vs 居中模态框、双栏目录 vs 顶部标签切换）时，使用 `ask-user` 交互式提问卡片列出利弊与推荐方案，待用户确认后再实现。",
        ].join("\n"),
      },
    ],
  },
];
