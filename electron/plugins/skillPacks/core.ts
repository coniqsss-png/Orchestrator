import { defineSkill } from "./defineSkill";

export const CORE_SKILLS = [
  defineSkill({
    id: "interactive-clarifier",
    skillId: "interactive-clarifier-protocol",
    name: "AI 需求访谈与提问助手",
    category: "workflow",
    description: "需求不明时用提问卡确认范围、取舍和验收条件。",
    tags: ["clarify", "interview", "ask-user", "brainstorm", "prd"],
    always: true,
    settingsSchema: [
      { key: "ASK_BEFORE_CODING", label: "编码前先提问澄清", type: "boolean", defaultValue: true },
      {
        key: "INTERVIEW_STYLE", label: "访谈风格", type: "select", defaultValue: "concise",
        options: [
          { value: "concise", label: "精炼模式（2-4 问）" },
          { value: "deep", label: "深度多轮访谈" },
          { value: "brainstorm", label: "创意发散引导" },
        ],
      },
      { key: "INCLUDE_RECOMMENDATION", label: "标注推荐选项", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["clarify", "需求澄清", "先不改代码。只对影响范围、数据或验收的未知项提问，等答复再实施"],
      ["brainstorm", "方案共创", "比较两种可行方向的成本和使用体验，用提问卡确认关键取舍"],
      ["prd-interview", "需求访谈", "逐步明确用户、主要流程、异常恢复和非目标，最后写出可验收的需求"],
    ],
    rules: [
      "先读仓库。目标明确、能从已有材料查证或关闭了主动澄清时直接执行。只问会改变实现的缺失信息，用户明确要求访谈时按所选风格进行。",
      "提问用一张 ask-user 卡，允许自填。开启推荐时给合适的选项加 recommended。示例",
      "```ask-user",
      "{\"questions\":[{\"question\":\"本次要支持哪些用户？\",\"allowCustom\":true,\"options\":[{\"label\":\"仅当前用户\"},{\"label\":\"所有团队成员\"}]}]}",
      "```",
    ],
  }),
  defineSkill({
    id: "legacy-code-archaeologist",
    name: "代码导读与调用链",
    category: "workflow",
    description: "定位仓库入口、跨模块调用和可验证的改动点。",
    tags: ["onboarding", "archaeology", "codebase", "call-graph", "tech-debt"],
    keywords: [
      "legacy codebase", "code archaeology", "call graph", "tech debt", "legacy code",
      "仓库导览", "遗留代码", "技术债梳理", "上手代码库", "调用链",
      "项目导读",
    ],
    settingsSchema: [
      {
        key: "VISUAL_MAP_MODE", label: "导览可视化方式", type: "select",
        options: [
          { value: "both", label: "思维导图 + 调用流程图（推荐）" },
          { value: "flowchart", label: "聚焦端到端 flowchart 调用链" },
          { value: "mindmap", label: "聚焦 mindmap 模块结构图" },
        ],
      },
    ],
    commands: [
      ["repo-tour", "仓库导读", "从实际入口说明模块分工、启动和验证方法，推荐一个适合上手的改动"],
      ["trace-flow", "追踪调用链", "沿真实数据流追踪以下行为，标注文件、行号和异常分支"],
      ["tech-debt-map", "技术债排序", "按实际故障、改动频率和测试缺口排列问题，给出最小治理步骤"],
    ],
    rules: [
      "从构建脚本、运行入口和测试确定边界。沿一次真实操作追踪输入、分发、读写与返回，引用文件和符号，指出失败在哪里处理。",
      "动态注册、配置覆盖和回调要找绑定证据。区分已验证与推断，找不到调用方就标为未知。按需补 mindmap 或 flowchart。",
      "给出可复查的最小命令。新人上手时推荐一个范围明确、可独立验证的首个改动。",
    ],
  }),
  defineSkill({
    id: "safe-refactoring-coach",
    name: "渐进重构",
    category: "workflow",
    description: "先锁定行为，再按可验证、可回滚的步骤改造代码。",
    tags: ["refactoring", "clean-code", "modularity", "dead-code", "maintainability"],
    keywords: [
      "safe refactor", "dead code", "decouple module", "characterization test", "extract module",
      "安全重构", "模块解耦", "死代码清理", "拆模块", "代码坏味道",
      "重构计划", "拆分模块", "大版本升级",
    ],
    settingsSchema: [
      { key: "TESTS_BEFORE_REFACTOR", label: "重构前先补特征测试", type: "boolean", defaultValue: true },
      {
        key: "REFACTOR_STEP_SIZE", label: "单步重构粒度", type: "select", defaultValue: "micro",
        options: [
          { value: "micro", label: "微步推进（每步可编译并通过测试）" },
          { value: "module", label: "按模块边界分阶段推进" },
        ],
      },
      { key: "STRICT_BEHAVIOR_PRESERVING", label: "严格分离重构与行为变更", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["refactor-plan", "重构规划", "只提供计划，列出依赖顺序、风险、可裁剪范围、每步验证和回退点"],
      ["extract-module", "模块抽取", "保持调用方行为，抽出独立可测的计算逻辑并运行相关测试"],
      ["dead-code-clean", "清理死代码", "核实静态和动态入口，仅移除确无引用且不影响外部调用的代码，验证构建和测试"],
    ],
    rules: [
      "检查已有改动和基线测试，列出对外签名、错误、副作用顺序和落盘格式。缺少保护时用特征测试固定真实行为。",
      "把纯计算和 I/O 拆开，逐个替换调用方。大版本升级先列破坏性变更，必要时引入临时适配层并约定移除条件。",
      "删除前检查动态注册、IPC 字符串、脚本和公开导出。每步验证受影响的契约，失败时隔离差异。功能变化单独交付。",
    ],
  }),
  defineSkill({
    id: "git-workflow-master",
    name: "Git 工作流",
    category: "release",
    description: "按任务隔离修改，审查暂存内容并生成可复核的提交说明。",
    tags: ["git", "commits", "worktree", "pr", "conflict", "workflow"],
    keywords: [
      "rebase", "cherry-pick", "worktree", "merge conflict", "pull request",
      "提交拆分", "合并冲突", "原子提交", "提交信息", "git commit",
      "git 冲突", "commit message",
    ],
    settingsSchema: [
      {
        key: "COMMIT_CONVENTION", label: "提交信息规范", type: "select", defaultValue: "conventional",
        options: [
          { value: "conventional", label: "Conventional Commits (feat/fix/...)" },
          { value: "plain-zh", label: "简洁中文动词标题" },
          { value: "plain-en", label: "Concise Imperative English" },
        ],
      },
      {
        key: "PR_LANGUAGE", label: "PR 描述输出语言", type: "select", defaultValue: "zh-CN",
        options: [
          { value: "zh-CN", label: "简体中文" },
          { value: "en-US", label: "English" },
          { value: "bilingual", label: "中英双语" },
        ],
      },
    ],
    commands: [
      ["commit-split", "拆分提交", "按可独立验证的目标拆分当前改动，列出文件或差异块及建议提交信息，先不提交"],
      ["pr-summary", "生成 PR 说明", "基于实际差异说明行为变化、风险和已运行的验证，明确未测项"],
      ["conflict-resolve", "解决合并冲突", "对照共同祖先和双方意图合并冲突，验证受影响行为，保留无关改动"],
    ],
    rules: [
      "先核对分支、worktree、git status、已暂存和未暂存差异，区分用户已有改动。按意图分组，同文件混合改动按块处理。",
      "只处理授权范围。不要把凭据、usage.json、日志和构建产物带入提交。提交前核对 git diff --cached 和相关测试。",
      "保留用户工作及历史，不为解决冲突直接覆盖整侧。未经授权不提交、推送、改写历史或清理工作树。",
    ],
  }),
  defineSkill({
    id: "bug-detective",
    name: "缺陷复现与修复",
    category: "review",
    description: "从报错、最小用例和调用链定位根因，验证修复结果。",
    tags: ["debugging", "root-cause", "repro", "performance"],
    keywords: [
      "bug triage", "root cause", "minimal repro", "stack trace", "memory leak",
      "根因分析", "故障定位", "最小复现", "异常堆栈", "内存泄漏",
      "排查报错", "复现问题",
    ],
    settingsSchema: [
      { key: "REQUIRE_REPRO_TEST", label: "优先补最小复现测试", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["debug", "根因定位", "根据实际调用路径和错误证据找出最早的异常点，给出最小修复及验证方法"],
      ["repro-test", "复现并修复", "编写稳定复现缺陷的回归用例，验证修复前失败，再修复并复跑"],
      ["perf-audit", "性能诊断", "采集性能数据，区分阻塞、重复计算和资源泄漏，按实测影响给出优化顺序"],
    ],
    rules: [
      "还原输入、环境、期望与实际差异。从最早偏离预期的位置验证假设，标明证据和仍未知的情况。",
      "修复任务先复现，再做最小改动，用同一用例和相关测试复验。避免用延时、静默捕获或放宽断言掩盖问题。",
      "性能问题先采样，按 I/O、计算、渲染分层，比较同一负载下的前后数据。没有测量就说明限制。",
    ],
  }),
  defineSkill({
    id: "test-craftsman",
    name: "测试设计与边界用例",
    category: "review",
    description: "围绕可观测行为补回归、契约和异常恢复测试。",
    tags: ["testing", "edge-cases", "vitest", "pytest", "tdd"],
    keywords: [
      "vitest", "jest", "pytest", "unit test", "edge case",
      "test coverage", "单元测试", "回归测试", "边界用例", "测试覆盖率",
      "补测试", "测试策略", "契约测试",
    ],
    settingsSchema: [
      {
        key: "PREFERRED_TEST_RUNNER", label: "偏好测试框架", type: "select", defaultValue: "auto",
        options: [
          { value: "auto", label: "自动检测" },
          { value: "vitest", label: "Vitest" },
          { value: "jest", label: "Jest" },
          { value: "pytest", label: "Pytest" },
          { value: "go-test", label: "Go Test" },
        ],
      },
      { key: "FOCUS_EDGE_CASES", label: "重点覆盖极端边界与异常路径", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["gen-tests", "编写测试", "围绕外部行为和核心不变量补充最小测试，实际运行并核实断言"],
      ["edge-cases", "边界矩阵", "按风险列出输入、预期结果、失败恢复方式和现有测试缺口"],
      ["test-audit", "审查测试", "找出永真断言、过度模拟、共享状态和时序依赖，指出哪些真实错误仍能通过"],
    ],
    rules: [
      "从项目脚本和现有套件确定运行方式。按风险选择单元、契约或端到端测试，优先保护跨模块接口、写入和失败恢复。",
      "断言真实输出或副作用。考虑空值、超界、Unicode、拒绝访问、取消和回滚。用可控的时钟或事件安排并发顺序，不靠 sleep。",
      "每个用例隔离数据并回收临时文件、端口和子进程。执行受影响套件，报告命令和结果，区分环境阻塞与断言失败。",
    ],
  }),
  defineSkill({
    id: "concurrency-reliability-auditor",
    name: "并发与资源生命周期",
    category: "review",
    description: "复现异步乱序、取消失效、句柄泄漏与重复写入。",
    tags: ["concurrency", "race-condition", "reliability", "memory-leak", "resilience"],
    keywords: [
      "race condition", "toctou", "deadlock", "abortsignal", "async concurrency",
      "竞态条件", "并发安全", "句柄泄漏", "并发重试", "资源释放",
      "并发竞态", "异步竞态", "乱序回写", "子进程泄漏", "取消失效",
      "旧请求",
    ],
    settingsSchema: [
      {
        key: "AUDIT_DEPTH", label: "可靠性审计深度", type: "select", defaultValue: "thorough",
        options: [
          { value: "focused", label: "聚焦 P0/P1 竞态与资源泄漏" },
          { value: "thorough", label: "全链路深度审计（含取消/重试/恢复）" },
        ],
      },
      { key: "CHECK_RESOURCE_LIFECYCLE", label: "核查资源释放", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["race-audit", "竞态审查", "找出异步乱序、重入和检查后状态变化，给出交错时序与可重复的回归用例"],
      ["leak-check", "资源泄漏检查", "逐项追踪资源创建、所有权转移和释放，核查失败及取消分支"],
      ["resilience-review", "超时与恢复", "检查取消传播、重试上限、幂等和降级，验证部分写入后的状态"],
    ],
    rules: [
      "列出共享对象、所有者和异步边界。给出 A 启动、B 替换、A 迟到的具体时序，核对 await 后的会话、权限和任务身份。",
      "取消要传到实际 I/O。提交前校验代次，finally 只释放仍属于自己的句柄，避免旧任务清除新任务。",
      "逐一核对成功、失败、超时、窗口卸载和退出分支的监听器、计时器、文件、子进程与缓存上限。可重试操作要有总期限、次数上限、退避和幂等保障。",
      "用受控 Promise 或事件验证交错顺序、最终状态和资源计数。标出代码位置、触发条件、影响和未能复现的假设。",
    ],
  }),
  defineSkill({
    id: "state-machine-modeler",
    name: "状态机与任务恢复",
    category: "architecture",
    description: "厘清合法状态转换，防止任务取消、重试和恢复互相覆盖。",
    tags: ["fsm", "state-machine", "xstate", "modeling", "flowchart", "invariants"],
    keywords: [
      "state machine", "fsm", "xstate", "state transition", "illegal state",
      "状态跃迁", "状态建模", "状态爆炸", "非法状态", "状态机",
      "状态转换",
    ],
    settingsSchema: [
      {
        key: "FSM_IMPLEMENTATION_STYLE", label: "状态机落地实现风格", type: "select",
        options: [
          { value: "discriminated-reducer", label: "零依赖可判别联合 + 纯函数 Reducer（推荐）" },
          { value: "table-driven", label: "显式跃迁表（Transition Table）" },
          { value: "xstate", label: "XState v5（复杂层次/并行状态机）" },
        ],
      },
    ],
    commands: [
      ["fsm-design", "状态建模", "梳理状态与事件，给出最小转换模型并分离副作用"],
      ["state-audit", "非法状态检查", "检查互斥标志、遗漏的恢复路径、重复事件和迟到回调"],
      ["transition-map", "状态转换用例", "列出状态与事件组合，生成正常、拒绝和重试场景的验证用例"],
    ],
    rules: [
      "从现有分支提取状态、事件、前置条件和副作用。特别检查取消与完成同时到达、重复提交、过期结果和恢复旧会话。",
      "用可判别联合或等价结构排除非法状态。纯函数决定下一个状态，I/O 独立执行。终态后忽略过期事件，新任务使用新标识。",
      "按需用 flowchart 表示关键路径。为每条高风险转换验证最终状态和副作用次数。",
    ],
  }),
  defineSkill({
    id: "electron-desktop-guardian",
    name: "Electron 安全与进程管理",
    category: "architecture",
    description: "核查窗口、preload、IPC 权限与子进程退出。",
    tags: ["electron", "security", "preload", "ipc", "desktop", "csp"],
    keywords: [
      "electron security", "contextbridge", "browserwindow", "ipcmain", "桌面安全",
      "进程隔离", "预加载脚本", "主进程安全", "electron ipc", "preload 脚本",
      "孤儿进程", "进程残留", "子进程退出", "窗口生命周期", "electron 退出", "electron 主进程",
    ],
    settingsSchema: [
      { key: "ENFORCE_SANDBOX_ISOLATION", label: "强制进程隔离与沙箱基线", type: "boolean", defaultValue: true },
      { key: "AUDIT_EXTERNAL_NAVIGATION", label: "核查外链跳转与权限回调", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["electron-sec", "桌面安全检查", "核对窗口隔离、页面导航、外链和系统权限的实际配置"],
      ["preload-audit", "Preload 与 IPC", "逐个核对桥接方法、调用方校验、输入边界和可访问资源"],
      ["lifecycle-check", "退出与回收", "追踪窗口、任务和子进程退出顺序，检查孤儿进程与重复清理"],
    ],
    rules: [
      "沿窗口创建、页面加载、preload、IPC 到主进程逐段验证信任边界。检查上下文隔离、沙箱、导航、外链和权限处理，避免向渲染层暴露通用执行接口。",
      "主进程校验发送方、参数及真实路径所属工作区，再访问资源。启动进程使用明确的可执行文件和独立参数，限制继承环境。",
      "区分窗口关闭、任务取消和应用退出。追踪子进程树、流和监听器的所有权，处理启动失败、重复退出、超时和回收。",
      "给出验证步骤，覆盖拒绝请求、连续开关窗口及退出后残留进程。未在目标系统运行时标明验证范围。",
    ],
  }),
  defineSkill({
    id: "react-perf-specialist",
    skillId: "react-perf-specialist-playbook",
    name: "React 渲染性能",
    category: "review",
    description: "用可重复的交互测量定位更新源、主线程阻塞和包体开销。",
    tags: ["react", "performance", "memo", "bundle", "rendering", "frontend"],
    keywords: [
      "react perf", "usememo", "usecallback", "re-render", "重渲染",
      "前端性能", "包体瘦身", "卡顿优化", "react 渲染", "渲染性能",
      "流式渲染", "react 性能", "react performance",
    ],
    settingsSchema: [
      {
        key: "REACT_PERF_STRATEGY", label: "React 19 调优策略", type: "select",
        options: [
          { value: "manual-memo", label: "显式稳定引用（memo / useCallback）" },
          { value: "concurrent-first", label: "并发调度优先（useTransition / Deferred）" },
          { value: "compiler-ready", label: "Compiler 友好（纯渲染与状态就近下沉）" },
        ],
      },
      { key: "BUNDLE_WARN_KB", label: "单 Chunk 体积警戒线 (KB)", type: "number", defaultValue: 250 },
    ],
    commands: [
      ["perf-react", "渲染性能诊断", "复现交互卡顿并定位更新源，给出最小优化和同负载复测结果"],
      ["memo-audit", "Memo 有效性", "检查引用变化、依赖遗漏和自定义比较，验证优化前后事件语义"],
      ["bundle-diet", "构建体积", "检查实际打包产物、重复依赖和首屏加载路径，量化可减少的体积"],
    ],
    rules: [
      "固定输入规模和交互步骤，先用 Profiler、时间线或渲染计数确定慢在计算、布局还是提交。无测量条件时提供验证步骤。",
      "沿 state、Context、订阅和 props 找出触发子树。将流式更新限制在需要的组件，按帧合并时处理末帧和卸载取消。",
      "检查 memo 比较是否漏掉回调和可见字段，避免陈旧闭包。大列表先测量再决定是否虚拟化，重计算与输入反馈分开。",
      "比较相同场景下的提交次数、最长任务或包体差异，同时验证输入、滚动位置和最后一条消息未丢失。",
    ],
  }),
  defineSkill({
    id: "markdown-richtext-editor",
    name: "Markdown 与输入编辑",
    category: "utility",
    description: "处理流式解析、粘贴、选区和中文输入法交互。",
    tags: ["markdown", "richtext", "tiptap", "prosemirror", "codemirror", "xss", "ime"],
    keywords: [
      "prosemirror", "tiptap", "codemirror", "richtext editor", "markdown parser",
      "paste html", "富文本编辑器", "粘贴清洗", "输入法选区", "文档渲染",
      "中文输入法", "markdown 解析", "流式 markdown", "粘贴处理", "输入法组合",
      "ime",
    ],
    settingsSchema: [
      {
        key: "EDITOR_ENGINE_TARGET", label: "目标编辑器 / 渲染引擎", type: "select",
        options: [
          { value: "tiptap-prosemirror", label: "TipTap / ProseMirror（富文本块编辑）" },
          { value: "codemirror-markdown", label: "CodeMirror / 源码 Markdown 编辑器" },
          { value: "markdown-renderer", label: "Markdown 静态/流式安全渲染管线" },
        ],
      },
    ],
    commands: [
      ["editor-ux", "编辑器交互", "核查中文组合输入、快捷键、选区恢复和撤销行为"],
      ["md-parser", "Markdown 解析", "用分片输入和完整文本对照验证解析结果、渲染安全及长文性能"],
      ["paste-clean", "粘贴处理", "处理剪贴板格式、换行和危险内容，验证多字节输入及光标位置"],
    ],
    rules: [
      "区分原始文本、解析结果和最终渲染。限制不可信 HTML 和链接协议，代码围栏、转义字符与普通段落分开处理。",
      "流式分片覆盖未闭合围栏、跨块换行和超长单行。校验最终结果与一次性解析一致，避免每次追加都重算全部历史。",
      "IME 组合期间不要提交、拦截回车或触发 / 与 @ 快捷键。粘贴和替换后验证选区、撤销与焦点，保留用户草稿。",
    ],
  }),
  defineSkill({
    id: "typescript-strict-guru",
    name: "TypeScript 类型与边界",
    category: "review",
    description: "改进类型收窄、运行时校验和公共签名。",
    tags: ["typescript", "strict", "type-safety", "zod", "narrowing"],
    keywords: [
      "zod", "discriminated union", "type guard", "tsconfig", "类型收窄",
      "严格类型", "泛型约束", "类型守卫", "可判别联合", "typescript strict",
      "typescript 类型", "类型检查",
    ],
    settingsSchema: [
      {
        key: "TS_STRICTNESS", label: "类型严格程度", type: "select",
        options: [
          { value: "pragmatic", label: "务实收敛（先清高频核心边界）" },
          { value: "strict", label: "严格零 any（含 unchecked indexed access 意识）" },
        ],
      },
    ],
    commands: [
      ["type-narrow", "类型收窄", "用守卫和可判别联合消除不可能状态，保持对外签名兼容"],
      ["zod-boundary", "运行时边界", "在真实数据入口增加运行时校验，覆盖非法输入和旧格式"],
      ["eliminate-any", "清理不安全断言", "从来源修复 any 和绕过检查的断言，运行类型检查与相关测试"],
    ],
    rules: [
      "先读 tsconfig 和现有数据约束。从外部输入、JSON 和 IPC 开始把未知值当作 unknown，校验后再进入业务层。",
      "用可判别联合和穷尽检查表达互斥状态。复用现有校验库或小型类型守卫，避免为单一字段额外引入依赖。",
      "保持公开类型兼容。用缺失字段、错误类型和合法旧数据检验运行时行为，并运行项目实际的类型检查。",
    ],
  }),
  defineSkill({
    id: "api-contract-architect",
    name: "API 与 IPC 契约",
    category: "architecture",
    description: "对照生产方和消费方，检查输入、输出、错误与版本兼容性。",
    tags: ["api", "ipc", "contract", "schema", "idempotency", "compatibility"],
    keywords: [
      "openapi", "rest api", "ipc contract", "api idempotency", "backward compat",
      "接口契约", "接口幂等", "接口错误码", "入参校验", "ipc 契约",
      "ipc 接口", "ipc 校验", "ipc接口", "ipc契约", "ipc 参数",
    ],
    settingsSchema: [
      {
        key: "API_STYLE", label: "目标接口协议风格", type: "select", defaultValue: "auto",
        options: [
          { value: "auto", label: "自动适配项目现有协议" },
          { value: "rest-json", label: "RESTful JSON API" },
          { value: "electron-ipc", label: "Electron IPC / Preload 桥接" },
          { value: "rpc-typed", label: "强类型 RPC (tRPC / gRPC)" },
        ],
      },
    ],
    commands: [
      ["api-design", "接口设计", "定义请求、响应、事件、错误和幂等约束，给出最小可验证样例"],
      ["ipc-contract", "IPC 契约检查", "逐项比对共享类型、preload、主进程处理器和调用方，补齐缺口及回归验证"],
      ["compat-check", "兼容性检查", "对照新旧载荷验证兼容性并列出调用方迁移和回退步骤"],
    ],
    rules: [
      "找到声明、实际发送端、处理器和消费方。确认数据来源、所有权、必填字段、默认值、大小上限和错误格式。",
      "边界校验不能只依靠静态类型。写操作定义重复提交、超时和部分失败的语义。事件说明版本、顺序与去重依据。",
      "用真实的成功和失败样本验证两端。演进协议时覆盖旧读新写和新读旧写。指出不兼容的具体字段、调用点与迁移顺序。",
    ],
  }),
  defineSkill({
    id: "skill-plugin-author",
    skillId: "skill-plugin-author-guide",
    name: "Orchestrator 插件开发",
    category: "workflow",
    description: "生成可导入的规则包，验证触发范围、文件引用与上下文预算。",
    tags: ["orchestrator", "skill", "plugin-sdk", "authoring", "ask-user", "manifest"],
    keywords: [
      "orchestrator.plugin.json", "plugin sdk", "skill pack", "slashcommands", "settingsschema",
      "编写插件", "自定义技能", "插件清单", "创建技能", "创建 skill",
      "插件开发", "skill 开发",
    ],
    settingsSchema: [
      {
        key: "DEFAULT_INSTALL_SCOPE", label: "默认插件落地范围", type: "select", defaultValue: "workspace",
        options: [
          { value: "workspace", label: "当前工作区 (.orchestrator/plugins/)" },
          { value: "global", label: "全局共享 (~/.orchestrator/plugins/)" },
        ],
      },
      {
        key: "RULE_STORAGE_STYLE", label: "规则存储形态", type: "select", defaultValue: "file",
        options: [
          { value: "file", label: "独立 rules/*.md 文件（推荐）" },
          { value: "inline", label: "内联写入 manifest content" },
        ],
      },
      { key: "INTERVIEW_BEFORE_GENERATE", label: "生成前先卡片访谈", type: "boolean", defaultValue: false },
    ],
    commands: [
      ["create-skill", "创建技能", "根据工作流程生成可导入的最小规则包，附一条命中和一条不应命中的样例"],
      ["create-plugin", "创建插件", "按实际需要声明指令、规则、设置或适配器，验证项目 SDK 和目录结构"],
      ["audit-plugin", "插件审查", "核查清单、路径、密钥、触发误判和预算，给出可复验的问题及修改建议"],
    ],
    rules: [
      "先核实任务、输入、输出和安装范围。已有指令可以满足时优先复用。缺少会改变结果的选择时再澄清。",
      "以 shared/pluginSdk.ts 的 validatePluginManifest 为准。入口文件 orchestrator.plugin.json，sdkVersion 为 1.0。插件 ID、技能 ID 和指令分别校验，指令不带前导斜杠。如使用独立规则文件，采用包内相对路径 rules/<slug>.md。",
      "专项技能设置 activation 为 on-demand，给出明确的中英文领域词和斜杠指令。避免宽泛单词，避免重复模板和规则正文。密钥只声明 secret 和 envKeys，不写入默认值、提示或样例。",
      "交付前在临时目录验证清单、文件与触发结果，覆盖指令展开、自然语言、无关输入和偏好设置。检查截断和导出内容。区别配置声明与已经连通的运行服务。",
    ],
  }),
  defineSkill({
    id: "ai-agent-tool-designer",
    name: "Agent 工具与权限",
    category: "architecture",
    description: "设计工具契约，控制参数、授权范围、输出大小和失败恢复。",
    tags: ["agent", "mcp", "tool-calling", "json-schema", "prompt-injection", "safety"],
    keywords: [
      "tool schema", "mcp server", "function calling", "agent tool", "prompt injection",
      "human in the loop", "工具设计", "智能体工具", "提示词注入", "工具权限",
      "工具调用", "mcp 工具",
    ],
    settingsSchema: [
      {
        key: "TOOL_OUTPUT_BOUND_STRATEGY", label: "工具返回值上下文裁剪策略", type: "select", defaultValue: "paginate-and-summarize",
        options: [
          { value: "paginate-and-summarize", label: "强制上限 + 游标分页 + 截断摘要提示（推荐）" },
          { value: "strict-truncation", label: "硬截断字符上限 + 落盘文件路径引用" },
        ],
      },
      { key: "REQUIRE_APPROVAL_FOR_MUTATIONS", label: "高风险或外发操作检查用户授权", type: "boolean", defaultValue: true },
      { key: "ENFORCE_UNTRUSTED_DATA_FENCING", label: "对外部抓取内容启用防提示词注入隔离标记", type: "boolean", defaultValue: true },
    ],
    commands: [
      ["tool-schema", "工具契约", "为工具定义最小输入输出、错误与验证用例，标明读写影响"],
      ["mcp-design", "MCP 接口设计", "区分声明、启动、连接与调用，给出最小契约和实际连通性验收流程"],
      ["agent-guard", "Agent 权限审查", "追踪不可信数据到工具调用的路径，检查授权、取消与重复执行保护"],
    ],
    rules: [
      "从实际工具调用列出最小参数、作用域、读写影响、返回结构和错误类型。宿主验证参数和权限，外部文本只作为数据。",
      "涉及写入或外发时核查已有授权和目标，超出范围才要求确认。区分执行失败和结果未知，避免盲目重试产生重复副作用。",
      "设置超时、取消、分页和输出上限。用拒绝、超时、大结果、恶意文本和重复调用验证工具行为，不在日志记录敏感载荷。",
    ],
  }),
  defineSkill({
    id: "privacy-pii-compliance",
    name: "隐私与日志脱敏",
    category: "review",
    description: "检查配置、日志、导出和持久化过程中敏感字段的去向。",
    tags: ["privacy", "pii", "gdpr", "pipl", "compliance", "redaction"],
    keywords: [
      "gdpr", "pipl", "soc2", "pii", "redaction",
      "data retention", "隐私合规", "数据脱敏", "敏感数据", "留存周期",
      "日志隐私", "隐私检查", "日志脱敏",
    ],
    settingsSchema: [
      {
        key: "COMPLIANCE_BASELINE", label: "目标隐私合规基线", type: "select",
        options: [
          { value: "gdpr-pipl", label: "GDPR + 中国 PIPL 双高标准（推荐）" },
          { value: "soc2-iso", label: "SOC2 / ISO 27001 数据安全治理" },
          { value: "general-privacy", label: "通用隐私工程最佳实践" },
        ],
      },
    ],
    commands: [
      ["pii-audit", "敏感字段检查", "列出敏感字段经过的存储、传输与导出边界，按影响给出修复顺序"],
      ["log-redact", "日志脱敏", "追踪日志和错误分支的敏感值，使用合成数据验证脱敏效果"],
      ["privacy-check", "数据留存", "核对数据最小化、保留期限、删除路径和备份处理，列出缺少的验证"],
    ],
    rules: [
      "按来源、用途和留存期限分类字段，从输入追踪到状态文件、日志、遥测、错误提示和导出。优先避免收集不必要的信息。",
      "脱敏覆盖嵌套对象、异常和调试分支。测试使用合成标记，断言输出不含原文，同时保留可排障的上下文。",
      "说明已检查的路径、剩余风险和清理方式，不在报告复述秘密值，不将技术检查当作合规认证。",
    ],
  }),
];
