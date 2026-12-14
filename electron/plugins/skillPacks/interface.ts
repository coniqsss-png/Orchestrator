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
        key: "UI_DENSITY", label: "界面信息密度", type: "select",
        options: [
          { value: "airy", label: "宽松，增加留白" },
          { value: "comfortable", label: "适中" },
          { value: "compact", label: "紧凑，增加同屏内容" },
        ],
      },
      {
        key: "MOTION_DISCIPLINE", label: "界面动效", type: "select",
        options: [
          { value: "subtle", label: "轻微过渡" },
          { value: "minimal", label: "仅保留必要的状态切换" },
          { value: "reduced", label: "取消装饰性动效" },
        ],
      },
    ],
    commands: [
      ["ui-polish", "精简界面层级", "突出主要操作，合并重复提示，减少多余的边框和阴影"],
      ["design-tokens", "统一设计变量", "将重复的颜色、字号和间距归入项目已有的主题变量"],
      ["responsive-fix", "修复布局溢出", "在窄窗、分屏和缩放下复现并修复文字、弹窗与滚动越界"],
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
        key: "WCAG_LEVEL", label: "无障碍检查目标", type: "select",
        options: [
          { value: "wcag22-aa", label: "WCAG 2.2 AA" },
          { value: "wcag22-aaa", label: "WCAG 2.2 AAA" },
        ],
      },
      {
        key: "TARGET_LOCALES", label: "国际化测试重点", type: "select",
        options: [
          { value: "cjk-en", label: "中日韩文字与英文混排" },
          { value: "global-ltr", label: "长文本与复数变化" },
          { value: "global-rtl", label: "从右到左的文字和布局" },
        ],
      },
    ],
    commands: [
      ["i18n-audit", "检查文案国际化", "检查遗漏翻译、复数、日期格式和中文输入法误提交"],
      ["wcag-check", "检查键盘与无障碍", "按 WCAG 核对键盘路径、焦点恢复、读屏提示与色彩对比度"],
      ["rtl-layout", "适配从右向左布局", "使用 CSS 逻辑属性，逐项核对 RTL 下的间距和图标方向"],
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
    commands: [
      ["e2e-plan", "规划端到端测试", "围绕关键用户操作和失败恢复，列出断言、数据准备和隔离方式"],
      ["playwright-fix", "修复浏览器用例", "用稳定定位器和可观察状态替换固定等待，验证并行隔离"],
      ["flake-hunt", "排查偶发失败", "对照单独和并行运行的 trace，定位共享状态或时序差异"],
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
    commands: [
      ["cwv-audit", "诊断网页性能", "用时间线定位 LCP 加载延迟、INP 交互阻塞和 CLS 布局偏移"],
      ["heap-leak", "定位内存泄漏", "比较操作前后的堆快照，追踪未释放的 DOM、监听器与缓存"],
      ["cors-debug", "排查跨域请求", "按网络记录核对 CORS 预检、来源、凭据和 Cookie 限制"],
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
    commands: [
      ["canvas-perf", "优化画布渲染", "测量重绘与命中检测耗时，检查缩放清晰度和 GPU 资源回收"],
      ["svg-optimize", "精简 SVG", "减少重复路径和滤镜开销，核对缩放效果与无障碍描述"],
      ["chart-design", "检查图表表达", "核对图形选择、坐标刻度、颜色区分和空值展示"],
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
        key: "VALIDATION_TIMING", label: "表单校验反馈", type: "select",
        options: [
          { value: "blur-then-change", label: "首次失焦后提示，修改时重新校验" },
          { value: "on-submit", label: "提交时集中提示并聚焦首个错误" },
        ],
      },
    ],
    commands: [
      ["form-audit", "检查表单交互", "核对校验时机、中文输入、粘贴和提交失败后的内容保留"],
      ["schema-form", "统一表单校验", "复用字段约束，准确回填服务端错误并防止重复提交"],
      ["wizard-flow", "梳理多步表单", "逐步验证校验、返回、保存和中断后的草稿恢复"],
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
    commands: [
      ["table-perf", "分析表格性能", "用大数据集定位重复渲染、列宽抖动和排序阻塞"],
      ["virtual-list", "实现虚拟列表", "测量动态行高，验证快速滚动、定位和吸顶表头是否稳定"],
      ["filter-ux", "检查筛选与分页", "核对请求乱序、跨页选择、筛选状态恢复和空结果重置"],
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
    commands: [
      ["worker-offload", "迁移计算到线程", "比较主线程耗时与 Worker 通信成本，验证取消和清理"],
      ["sab-audit", "检查共享内存", "核查跨源隔离、Atomics 同步和 Wasm 内存的分配与释放"],
      ["perf-budget", "评估帧预算", "按目标刷新率测量长任务，比较分片与 Worker 的开销"],
    ],
    rules: [
      "分开测量计算、复制、排队与回传。只有收益覆盖通信成本时才卸载。帧预算按设备刷新率与实际工作量确定。",
      "协议包含任务标识、取消和丢弃迟到结果。验证线程退出、缓冲区所有权与共享内存不可用时的降级。比较同一输入下的延迟和峰值内存。",
    ],
  }),
];
