import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const BUILD_AND_STATE_MODELING_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "vite-monorepo-builder",
      name: "Vite 与 Monorepo 构建加速专家",
      version: "1.0.0",
      description:
        "治理 pnpm / Turborepo 工作区依赖图与循环依赖、消除 Barrel 文件导致的 Tree-Shaking 失效与冷启动缓慢，打造秒级缓存构建流水线。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["vite", "monorepo", "pnpm", "turborepo", "build", "tree-shaking"],
      settingsSchema: [
        {
          key: "MONOREPO_TOOLING",
          label: "工作区编排工具栈",
          type: "select",
          description: "优先按目标工具栈语法审查工作区依赖协议、任务拓扑与缓存声明",
          defaultValue: "pnpm-turbo",
          options: [
            { value: "pnpm-turbo", label: "pnpm + Turborepo（推荐）" },
            { value: "pnpm-workspaces", label: "纯 pnpm Workspaces" },
            { value: "nx-rush", label: "Nx / Rush / Yarn Workspaces" },
          ],
        },
        {
          key: "ENFORCE_NO_BARREL_BLOAT",
          label: "拦截重型 Barrel (index.ts) 全量重导出",
          type: "boolean",
          description: "识别拖慢 Vite HMR、单测启动与破坏 Tree-Shaking 的巨型聚合导出入口",
          defaultValue: true,
        },
        {
          key: "CHECK_PHANTOM_DEPS",
          label: "强检幽灵依赖与多版本分裂",
          type: "boolean",
          description: "核查未在自身 package.json 声明的隐式依赖及 React/TS 等核心包多实例冲突",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "mono-audit",
            label: "Monorepo 依赖卫生与任务缓存审计",
            description: "排查幽灵依赖、workspace:* 漏写、版本分裂、Turborepo 缓存失效与任务拓扑阻塞",
            template:
              "请审计当前 Monorepo 配置（`pnpm-workspace.yaml`、`turbo.json`、各子包 `package.json` 与 `tsconfig`）：\n1. **依赖边界**：排查幽灵依赖、漏用 `workspace:*`、重复多版本单例依赖（React / TypeScript / Zod 等）与 `peerDependencies` 缺失\n2. **任务缓存正确性**：检查 `turbo.json` 的 `dependsOn`、`outputs`、`inputs` 与 `env`/`passThroughEnv` 是否遗漏导致脏缓存或频繁未命中\n3. **类型与导出**：核查子包 `exports` 条件导出（ESM/CJS/types）与 TS Project References 增量编译配置\n目标范围：\n",
          },
          {
            trigger: "vite-speed",
            label: "Vite 开发启动、HMR 与构建产物加速",
            description: "定位重型 Barrel 入口、optimizeDeps 抖动、未开启 sideEffects 与 Rollup 拆包失衡",
            template:
              "请对以下 Vite / Vitest 配置与模块导入图执行构建与热更新性能诊断：\n1. 定位拖慢冷启动与 HMR 的巨型 `index.ts` Barrel 重导出、动态图标全量加载与冗余 PostCSS/Babel 插件\n2. 审查 `build.rollupOptions.output.manualChunks`、Tree-Shaking 阻断点（缺失 `\"sideEffects\": false` 或顶层副作用）及 sourcemap 体积\n3. 给出可实测前后对比（构建耗时 / 首包 KB）的最小优化方案\n目标配置或目录：\n",
          },
          {
            trigger: "dep-graph",
            label: "模块依赖图测绘与循环依赖解耦",
            description: "用 flowchart 绘出包/模块单向依赖层级，揪出循环引用与跨层逆向导入",
            template:
              "请基于实际代码（禁止猜测）梳理以下包或目录的模块依赖图：\n1. 用 `flowchart TD` 画出清晰的分层依赖拓扑，重点标出**循环依赖（A -> B -> A）**与底层反向引用上层的违规边\n2. 说明循环依赖对 Tree-Shaking、初始化顺序（TDZ 报错）与增量构建缓存的具体破坏\n3. 给出通过抽取共享契约层或依赖反转切断环路的最小改动顺序\n目标范围：\n",
          },
        ],
        skills: [
          {
            id: "vite-monorepo-builder-rules",
            name: "Vite 极速构建、Tree-Shaking 与 Monorepo 依赖图准则",
            description: "无环单向工作区依赖、防幽灵依赖与脏缓存、去 Barrel 膨胀与可实证 Vite 优化清单",
            file: "rules/vite-monorepo-builder.md",
            activation: "on-demand",
            keywords: [
              "vite",
              "monorepo",
              "pnpm",
              "turborepo",
              "tree-shaking",
              "circular dependency",
              "构建加速",
              "循环依赖",
              "依赖图",
              "工作区构建",
            ],
            slashTriggers: ["mono-audit", "vite-speed", "dep-graph"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/vite-monorepo-builder.md",
        content: [
          "# Vite 极速构建、Tree-Shaking 与 Monorepo 依赖图准则",
          "",
          "## 1. 工作区依赖图与单向分层铁律",
          "- **严格无环（DAG）**：包与模块依赖必须构成严格有向无环图（`apps/* -> features/* -> shared/*`），任何循环依赖都会破坏增量构建缓存、引发打包期 TDZ（Temporal Dead Zone）初始化异常并阻断 Tree-Shaking。",
          "- 开启「强检幽灵依赖与多版本分裂」时：每个子包用到的每个运行时依赖必须显式写在自身 `package.json`（内部包用 `workspace:*`），绝不侥幸依赖根目录提升；React/Vue/TypeScript/Zod 等核心库全仓锁定单一版本（善用 pnpm `catalog:`）。",
          "- 内部共享包显式声明标准 `exports` 映射与 `\"sideEffects\": false`（存在全局 CSS 导入时用数组白名单 `[\"*.css\"]`），确保消费方按需精准摇树。",
          "",
          "## 2. Turborepo / 任务编排缓存正确性",
          "- **缓存安全高于盲目加速**：凡影响构建产物的环境变量（如 `VITE_*`、`NEXT_PUBLIC_*`）必须在 `turbo.json` 的 `env` 中显式声明；`outputs` 必须完整覆盖所有生成物（如 `dist/**`、`out/**`、`*.tsbuildinfo`），防止漏缓存或跨环境污染。",
          "- 区分 `dependsOn: [\"^build\"]`（等待上游包构建）与本地并行的 `lint`/`typecheck`/`test`，缩短关键路径总耗时。",
          "",
          "## 3. Vite 冷启动、HMR 与产物瘦身检查表",
          "- 开启「拦截重型 Barrel (index.ts) 全量重导出」时，严禁在一个巨型 `components/index.ts` 里 `export *` 数十个重型组件或图标——这会让开发态访问 1 个页面就解析上千模块，单测启动变慢数倍！推荐直接按文件路径导入或窄作用域入口。",
          "- 避免在 `vite.config.ts` 中对 `optimizeDeps` 做破坏性关闭导致运行时二次重预构建整页重载；优化构建速度与拆包前先通过 `--profile` / `visualizer` 实测真实耗时占比与最大 Chunk 源头。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "state-machine-modeler",
      name: "有限状态机（FSM）与状态建模专家",
      version: "1.0.0",
      description:
        "用显式有限状态机与可判别联合彻底消灭布尔标志汤（Boolean Soup）与竞态状态撕裂，结合 flowchart 状态图锁定每一条合法跃迁不变量。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["fsm", "state-machine", "xstate", "modeling", "flowchart", "invariants"],
      settingsSchema: [
        {
          key: "FSM_IMPLEMENTATION_STYLE",
          label: "状态机落地实现风格",
          type: "select",
          description: "按项目复杂度与依赖约束选择最贴合的状态机代码形态",
          defaultValue: "discriminated-reducer",
          options: [
            { value: "discriminated-reducer", label: "零依赖可判别联合 + 纯函数 Reducer（推荐）" },
            { value: "table-driven", label: "显式跃迁表（Transition Table）" },
            { value: "xstate", label: "XState v5（复杂层次/并行状态机）" },
          ],
        },
        {
          key: "DRAW_STATE_FLOWCHART",
          label: "强制输出 flowchart 状态跃迁图",
          type: "boolean",
          description: "设计或审查状态流转时先用 flowchart 直观呈现全部状态、事件、守卫与终态",
          defaultValue: true,
        },
        {
          key: "REJECT_BOOLEAN_SOUP",
          label: "主动消除多布尔标志组合漏洞",
          type: "boolean",
          description: "拦截 3 个以上相互耦合的 isXxx/hasXxx 布尔标志，收敛为单一互斥阶段枚举",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "fsm-design",
            label: "有限状态机建模与纯函数跃迁设计",
            description: "输出 flowchart 状态图、互斥可判别联合类型、穷尽跃迁表与纯决策/副作用分离代码",
            template:
              "请为以下复杂流程设计严谨的有限状态机（FSM）：\n1. **状态图先行**：用 `flowchart LR` 或 `TD` 绘出全部显式状态、触发事件（`-->|EVENT [guard]|`）及终态边界\n2. **类型锁定不变量**：把每个阶段专属的数据字段绑定到对应的可判别联合分支（杜绝 `loading: true` 与 `error` 并存的非法状态）\n3. **纯函数跃迁**：写出 `(state, event) => { state, effects }` 穷尽转换函数，显式处理晚到/重复/取消等非法顺序事件\n流程需求：\n",
          },
          {
            trigger: "state-audit",
            label: "布尔标志汤与非法状态组合审计",
            description: "揪出相互冲突的 isLoading/isError/isDone 布尔组合、遗漏重置字段与竞态错乱",
            template:
              "请对以下组件、Store 或服务的状态变量执行状态机健康度审计：\n- 找出由多个独立布尔标志或可空字段拼凑而成的隐式状态机，列出当前代码实际可能落入的**非法半合法状态**（如同时 loading 且 success、取消后仍回写旧数据）\n- 检查状态重置路径是否漏清临时字段或残留旧回调副作用\n- 给出低侵入、可单测的显式状态机收敛重构方案\n目标代码：\n",
          },
          {
            trigger: "transition-map",
            label: "全量状态×事件跃迁矩阵与边界用例生成",
            description: "输出完整 State × Event 矩阵（含忽略/拒绝/容错语义）及确定性表格驱动单测",
            template:
              "请为以下状态机生成完整的 **State × Event 跃迁矩阵** 与测试覆盖方案：\n1. 逐格明确每个 `(当前状态, 输入事件)` 组合的预期结果：合法跳转目标、守卫条件、明确忽略（no-op）还是报错拒绝\n2. 重点标出高频翻车组合：重复点击/重发事件、异步超时后迟到成功回调、终态收到取消信号\n3. 基于该矩阵产出精简的纯函数表驱动单元测试用例\n目标状态机：\n",
          },
        ],
        skills: [
          {
            id: "state-machine-modeler-rules",
            name: "有限状态机建模、跃迁不变量与副作用解耦准则",
            description: "告别布尔标志汤、flowchart 状态图先行、纯函数跃迁穷尽检查与乱序/重复事件防坑清单",
            file: "rules/state-machine-modeler.md",
            activation: "on-demand",
            keywords: [
              "state machine",
              "fsm",
              "xstate",
              "state transition",
              "illegal state",
              "有限状态机",
              "状态跃迁",
              "状态建模",
              "状态爆炸",
              "非法状态",
            ],
            slashTriggers: ["fsm-design", "state-audit", "transition-map"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/state-machine-modeler.md",
        content: [
          "# 有限状态机建模、跃迁不变量与副作用解耦准则",
          "",
          "## 1. 终结“布尔标志汤（Boolean Soup）”",
          "- 开启「主动消除多布尔标志组合漏洞」时，凡出现 3 个以上互斥或强关联布尔/可空字段（如 `isLoading`、`isRetrying`、`isCancelled`、`error`、`data`），立即用单一显式 `status` 可判别联合建模，把阶段专属数据严格挂在对应分支内，让非法组合在编译期根本无法表达。",
          "- 区分**有限离散状态（State）**与**扩展上下文数据（Context）**：绝不把无界计数器、用户输入文本塞进状态名导致状态爆炸，只对真正改变“允许哪些事件/如何响应事件”的阶段建状态。",
          "",
          "## 2. `flowchart` 状态图先行 + 穷尽跃迁",
          "- 开启「强制输出 flowchart 状态跃迁图」时，写代码前先用 Orchestrator 原生 `flowchart` 清晰标出初始态、中间态、终态（不可逆）以及边上的 `EVENT [guard]` 守卫条件，确保团队与 AI 对边界达成 100% 共识。",
          "- 跃迁函数采用嵌套 `switch (state.status)` + `switch (event.type)`（配合 `never` 穷尽检查）或显式跃迁表：**每一个状态必须显式定义对意外事件的行为**（安全忽略 `return state` 或明确记录非法跃迁），绝不让未预期的回调静默篡改当前阶段。",
          "",
          "## 3. 纯决策与副作用彻底分离",
          "- 核心状态转移函数保持 **100% 纯函数**（无 `Date.now()`、无网络、无定时器、无直接写盘）：返回 `{ nextState, effects[] }`，由外层薄执行器统一派发副作用并把结果作为新 Event 喂回状态机。",
          "- 这样整条复杂异步生命周期（重试、取消、并发抢占、超时回滚）都能用毫秒级无 mock 单元测试验证所有 State × Event 组合。",
          "",
          "## 4. 异步竞态与终态保护铁律",
          "- 每次进入异步等待态附带单调 `runId` / `attempt` 令牌；异步结果事件回传时先比对令牌，不匹配立即丢弃，彻底根治“取消后旧请求晚返回覆盖新状态”；终态（`completed` / `aborted` / `refunded`）除显式允许的重试入口外一律拒绝逆向回滚。",
        ].join("\n"),
      },
    ],
  },
];
