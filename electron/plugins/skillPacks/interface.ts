import { defineSkill } from "./defineSkill";

export const INTERFACE_SKILLS = [
  defineSkill({
    id: "tailwind-ui-craftsman",
    name: "界面布局与动效",
    category: "utility",
    description: "检查界面层级、响应式布局、反馈状态和主题变量。",
    tags: ["tailwind", "ui", "design-system", "tokens", "responsive", "a11y"],
    keywords: [
      "tailwind", "design tokens", "responsive layout", "grid layout", "tailwind css",
      "样式优化", "响应式布局", "界面打磨", "视觉留白", "溢出修复",
      "动效优化", "界面评审",
    ],
    settingsSchema: [
      {
        key: "UI_DENSITY", label: "界面信息密度", type: "select", defaultValue: "comfortable",
        options: [
          { value: "airy", label: "舒展留白（阅读与创作优先）" },
          { value: "comfortable", label: "均衡克制（现代桌面应用）" },
          { value: "compact", label: "紧凑专业（高频研发工作台）" },
        ],
      },
      {
        key: "MOTION_DISCIPLINE", label: "动效克制等级", type: "select", defaultValue: "subtle",
        options: [
          { value: "subtle", label: "克制微动效（150–220ms ease-out）" },
          { value: "minimal", label: "极简瞬态（仅必要状态切换）" },
          { value: "reduced", label: "零装饰动效（始终尊重 reduced-motion）" },
        ],
      },
    ],
    commands: [
      ["ui-polish", "界面降噪与视觉层级打磨", "去除多余边框、重阴影与视觉噪音，强化留白秩序与主次操作对比"],
      ["design-tokens", "设计 Token 与样式体系规范化", "收敛硬编码颜色、字号、圆角、阴影与 Tailwind v4 主题变量"],
      ["responsive-fix", "响应式与容器溢出修复", "排查窄窗/分屏下的文本溢出、Flex 挤压、嵌套滚动条与弹窗越界"],
    ],
    rules: [
      "沿用户主操作检查加载、空结果、错误、重试和成功反馈。行动文案说明后果。复用现有设计变量和布局约束，避免局部重写主题。",
      "验证窄窗、分屏、长文本、缩放和键盘焦点。动画可中断、卸载可清理并尊重减少动态效果的偏好。保留前后对照或说明未验证视口。",
    ],
  }),
  defineSkill({
    id: "a11y-i18n-specialist",
    name: "无障碍与国际化",
    category: "review",
    description: "验证键盘路径、焦点恢复、输入法与多语言显示。",
    tags: ["a11y", "wcag", "i18n", "l10n", "rtl", "ime"],
    keywords: [
      "wcag", "a11y", "aria", "i18n", "rtl",
      "无障碍", "国际化", "多语言", "焦点管理", "键盘焦点",
    ],
    settingsSchema: [
      {
        key: "WCAG_LEVEL", label: "目标 WCAG 合规级别", type: "select", defaultValue: "wcag22-aa",
        options: [
          { value: "wcag22-aa", label: "WCAG 2.2 AA（行业通用推荐）" },
          { value: "wcag22-aaa", label: "WCAG 2.2 AAA（高可读严苛标准）" },
        ],
      },
      {
        key: "TARGET_LOCALES", label: "重点覆盖语系范围", type: "select", defaultValue: "cjk-en",
        options: [
          { value: "cjk-en", label: "中英 / CJK + 拉丁语系" },
          { value: "global-ltr", label: "全球多语种（含德/法长文本膨胀与 ICU 复数）" },
          { value: "global-rtl", label: "全球含 RTL（阿拉伯语 / 希伯来语镜像）" },
        ],
      },
    ],
    commands: [
      ["i18n-audit", "国际化外置文案、ICU 复数与 CJK/IME 审计", "揪出硬编码文本、危险字符串拼接、缺失 Intl 格式化与中文 IME 组合态快捷键误触"],
      ["wcag-check", "WCAG 2.2 无障碍与键盘焦点全面核查", "检查语义化标签、焦点陷阱/恢复、不遮挡焦点环、ARIA Live 提示与色彩对比度"],
      ["rtl-layout", "RTL 镜像与 CSS 逻辑属性改造", "将物理 left/right 属性迁移为逻辑 inline-start/end，正确区分需镜像与不镜像的图标"],
    ],
    rules: [
      "按 Tab、方向键、Enter、Escape 实际走完流程，核对语义、焦点顺序、弹窗退出后的焦点恢复和错误提示。检查加载与空状态是否可感知。",
      "中文输入法组合期间不提交。用长文本、复数、从右向左布局和缩放验证。自动扫描结果与人工检查分开报告。",
    ],
  }),
  defineSkill({
    id: "playwright-e2e-tester",
    name: "Playwright 端到端测试",
    category: "review",
    description: "为关键交互建立稳定的浏览器回归用例。",
    tags: ["playwright", "e2e", "testing", "flaky", "browser", "qa"],
    keywords: [
      "playwright", "e2e", "flaky test", "trace viewer", "page object",
      "端到端测试", "脆弱测试", "网络拦截",
    ],
    settingsSchema: [
      {
        key: "E2E_RETRY_POLICY", label: "CI 重试与 Trace 采集策略", type: "select", defaultValue: "on-first-retry",
        options: [
          { value: "on-first-retry", label: "首次重试采集 Trace（推荐）" },
          { value: "retain-on-failure", label: "每次失败保留 Trace / 截图" },
          { value: "off-local", label: "本地极速模式（仅报错截图）" },
        ],
      },
    ],
    commands: [
      ["e2e-plan", "核心用户旅程 E2E 测试规划", "划分冒烟/关键闭环/异常恢复场景，明确测试数据隔离、鉴权复用与并行分片策略"],
      ["playwright-fix", "Playwright 用例重构与脆弱点修复", "替换脆弱选择器与硬等待，补齐网络拦截、状态同步与隔离清理"],
      ["flake-hunt", "Flaky E2E 偶发失败根因定位", "分析并行共享状态、动画/水合竞态、时钟漂移与外部依赖抖动并给出复现与根治方案"],
    ],
    rules: [
      "从真实用户路径和可观察结果设计断言。优先语义定位器和可等待状态，替代固定 sleep。用例间隔离数据、身份、时间和网络依赖。",
      "偶发失败先收集 trace、截图和请求顺序，在单独与并行运行时对照。重试用于采证，不能掩盖失败。报告实际浏览器与运行结果。",
    ],
  }),
  defineSkill({
    id: "chrome-devtools-web-debugger",
    name: "浏览器性能诊断",
    category: "review",
    description: "使用时间线、堆快照和网络记录定位浏览器问题。",
    tags: ["devtools", "cwv", "lcp", "inp", "memory-leak", "cors"],
    keywords: [
      "devtools", "core web vitals", "lcp", "inp", "cls",
      "cors", "samesite", "detached dom", "内存快照", "跨域排查",
    ],
    settingsSchema: [
      {
        key: "WEB_PERF_FOCUS", label: "Core Web Vitals 优先排查重点", type: "select", defaultValue: "all-cwv",
        options: [
          { value: "all-cwv", label: "LCP + INP + CLS 全面体检（推荐）" },
          { value: "lcp-loading", label: "首屏加载与关键资源瀑布（LCP / TTFB）" },
          { value: "inp-runtime", label: "主线程长任务与交互卡顿（INP）" },
        ],
      },
    ],
    commands: [
      ["cwv-audit", "Core Web Vitals (LCP / INP / CLS) 诊断优化", "分析网络瀑布阻塞、LCP 首图发现延迟、主线程长任务阻塞交互与布局跳动源头"],
      ["heap-leak", "前端内存泄漏与 Detached DOM 排查指南", "用三快照对比法定位 Detached DOM、未清理 Observer/监听器、全局缓存与闭包滞留"],
      ["cors-debug", "CORS 跨域、预检与 Cookie/SameSite 排障", "区分简单请求与 OPTIONS 预检、精确 Origin 白名单、Vary: Origin 与凭据 Cookie 属性"],
    ],
    rules: [
      "固定视口、环境和操作顺序。按时间线把加载、交互和布局变化对应到请求与调用栈。没有录制文件时说明需要的最小采样。",
      "内存问题比较操作前、重复操作后和释放后的保留链，区分缓存和持续增长。网络问题分开核查预检、响应、凭据与浏览器提示。",
    ],
  }),
  defineSkill({
    id: "webgl-canvas-visualizer",
    name: "图形渲染与 SVG",
    category: "utility",
    description: "优化画布、交互命中和图形导出。",
    tags: ["canvas", "svg", "webgl", "dataviz", "graphics", "performance"],
    keywords: [
      "webgl", "dataviz", "echarts", "d3", "图形渲染",
      "高清缩放", "图表设计", "拾取命中", "svg 导出", "canvas 绘制",
    ],
    settingsSchema: [
      {
        key: "GRAPHICS_RENDER_TIER", label: "默认图形渲染后端策略", type: "select", defaultValue: "adaptive",
        options: [
          { value: "adaptive", label: "按规模自适应（<500 SVG / 中等 Canvas / 万级 WebGL）" },
          { value: "svg-first", label: "SVG 优先（矢量锐利 + 原生 DOM 无障碍）" },
          { value: "canvas-webgl", label: "Canvas / WebGL 高密度高性能优先" },
        ],
      },
    ],
    commands: [
      ["canvas-perf", "Canvas / WebGL 60fps 渲染与拾取性能优化", "解决模糊发虚、高频重绘卡顿、O(N) 鼠标命中扫描、离屏缓存与 GPU 资源泄漏"],
      ["svg-optimize", "SVG DOM 瘦身、动画性能与无障碍审查", "治理海量 SVG 节点卡顿、昂贵滤镜/阴影、精简路径精度与补齐可访问语义"],
      ["chart-design", "数据可视化选型、层级降噪与诚实表达评审", "去除图表噪音、校准坐标轴诚信、选用色盲友好色板与清晰空态/极值呈现"],
    ],
    rules: [
      "根据节点规模、更新频率和交互选择实际测量点。检查坐标变换、像素比、可见范围、每帧重绘和资源回收。",
      "用缩放、拖动、窗口变化和大数据量检验。核对 SVG 导出边界、文字、转义和独立打开效果。图表保留单位、可读标签和非颜色提示。",
    ],
  }),
  defineSkill({
    id: "form-validation-ux-pro",
    name: "表单与多步向导",
    category: "utility",
    description: "验证字段校验、草稿保护和失败后的恢复路径。",
    tags: ["forms", "validation", "ux", "wizard", "schema", "ime"],
    keywords: [
      "react-hook-form", "form validation", "multi-step form", "dirty state", "表单校验",
      "多步表单", "草稿保护", "输入法粘贴", "失焦校验",
    ],
    settingsSchema: [
      {
        key: "VALIDATION_TIMING", label: "默认实时校验时机", type: "select", defaultValue: "blur-then-change",
        options: [
          { value: "blur-then-change", label: "首次失焦/提交报红，修改即刻消红（推荐）" },
          { value: "on-submit", label: "提交时集中校验并聚焦首个错项" },
        ],
      },
    ],
    commands: [
      ["form-audit", "表单交互摩擦、校验时机与 IME 体验审计", "排查过早报红、提交禁点黑盒、粘贴截断、中文 IME 误提交与失败丢表单输入问题"],
      ["schema-form", "前后端同源 Schema 表单与提交防重设计", "基于 Zod/标准 Schema 统一前后端字段校验、服务端字段错精准回填与防连点提交锁"],
      ["wizard-flow", "向导流程", "列出每步输入、校验、返回和保存条件，验证中断后的草稿恢复"],
    ],
    rules: [
      "区分编辑中、提交中和已保存状态。检查组合输入、粘贴、服务端字段错误、重复提交和迟到的校验结果。",
      "向导前进、返回、关闭和重新打开时核对草稿所属对象。失败保留非敏感输入并聚焦错误，保存成功才清除对应草稿。",
    ],
  }),
  defineSkill({
    id: "table-virtualization-grid",
    name: "表格与虚拟列表",
    category: "utility",
    description: "检查大列表渲染、筛选、选择状态和键盘导航。",
    tags: ["table", "virtualization", "datagrid", "pagination", "performance", "keyboard"],
    keywords: [
      "tanstack table", "virtual list", "data grid", "sticky header", "server pagination",
      "虚拟列表", "表格性能", "大数据表格", "吸顶表头", "键盘导航",
    ],
    settingsSchema: [
      { key: "VIRTUALIZE_THRESHOLD", label: "启用虚拟滚动的条目阈值", type: "number", defaultValue: 150 },
    ],
    commands: [
      ["table-perf", "大数据表格渲染卡顿与重排诊断", "排查整表重渲染、单元格内联闭包、无固定列宽抖动与主线程全量排序阻塞"],
      ["virtual-list", "虚拟滚动（定高 / 动态行高）方案设计", "设计无跳动虚拟列表、动态高度测量缓存、overscan 调优与吸顶分组/表头对齐"],
      ["filter-ux", "表格筛选、排序、批量勾选与服务端分页设计", "处理筛选防抖防乱序回写、跨页全选语义、URL 状态同步与空结果快速重置"],
    ],
    rules: [
      "先测量典型与极端数据量下的渲染、排序和滚动成本。用稳定标识保持选择和焦点，动态行高变化后校准测量与滚动锚点。",
      "检查查询乱序、空结果、跨页全选和筛选变更。对照虚拟化前后的长帧、挂载行数和键盘可达性。",
    ],
  }),
  defineSkill({
    id: "wasm-rust-webworker-perf",
    name: "Worker 与主线程性能",
    category: "architecture",
    description: "比较任务切片和 Worker 的实际成本，控制界面卡顿。",
    tags: ["web-worker", "sharedarraybuffer", "wasm", "transferable", "inp", "performance"],
    keywords: [
      "web worker", "sharedarraybuffer", "atomics", "transferable", "wasm memory",
      "long task", "主线程卡顿", "帧预算", "零拷贝", "多线程卸载",
    ],
    settingsSchema: [
      { key: "MAIN_THREAD_FRAME_BUDGET_MS", label: "主线程单任务预算上限（ms）", type: "number", defaultValue: 16 },
    ],
    commands: [
      ["worker-offload", "Web Worker / Worker 池卸载与通信开销优化", "识别应卸载的重计算、消除 postMessage 克隆瓶颈并设计可取消的 Worker 协议"],
      ["sab-audit", "SharedArrayBuffer、Atomics 与 Wasm 内存边界审计", "排查跨源隔离头缺失、数据竞争、主线程 Atomics.wait 崩溃与 Wasm 线性内存泄漏"],
      ["perf-budget", "主线程帧预算", "结合目标刷新率拆分长任务，比较分片与 Worker 处理的实际开销"],
    ],
    rules: [
      "分开测量计算、复制、排队与回传。只有收益覆盖通信成本时才卸载。帧预算按设备刷新率与实际工作量确定。",
      "协议包含任务标识、取消和丢弃迟到结果。验证线程退出、缓冲区所有权与共享内存不可用时的降级。比较同一输入下的延迟和峰值内存。",
    ],
  }),
];
