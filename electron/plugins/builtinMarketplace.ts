import {
  getPluginExtensionPoints,
  inferPluginCategory,
  PLUGIN_SDK_VERSION,
  type PluginMarketplaceEntry,
} from "../../shared/pluginSdk";
import {
  ENGINEERING_SKILL_PACK_SEEDS,
  type BuiltinMarketplaceSeed,
} from "./skillPacks";

const CORE_BUILTIN_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "interactive-clarifier",
      name: "AI 需求访谈与提问助手",
      version: "1.0.0",
      description:
        "让 AI 在需求模糊、存在架构权衡或需要发散创意时，通过交互式勾选/自定义提问卡片向你澄清细节，避免盲目开工。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["clarify", "interview", "ask-user", "brainstorm", "prd"],
      settingsSchema: [
        {
          key: "ASK_BEFORE_CODING",
          label: "编码前先提问澄清",
          type: "boolean",
          description: "遇到模糊需求或多种方案权衡时，先输出交互式提问卡片确认后再动代码",
          defaultValue: true,
        },
        {
          key: "INTERVIEW_STYLE",
          label: "访谈风格",
          type: "select",
          description: "控制 AI 每轮提问的数量、深度与引导方式",
          defaultValue: "concise",
          options: [
            { value: "concise", label: "精炼模式（2-4 问）" },
            { value: "deep", label: "深度多轮访谈" },
            { value: "brainstorm", label: "创意发散引导" },
          ],
        },
        {
          key: "INCLUDE_RECOMMENDATION",
          label: "标注推荐选项",
          type: "boolean",
          description: "在每个问题的选项中用 recommended 标出最稳妥的推荐方案",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "clarify",
            label: "项目细节澄清访谈",
            description: "先不写代码，用交互式提问卡片快速澄清目标、边界与关键方案选择",
            template:
              "先不要直接修改代码。请阅读我接下来的需求，针对模糊点、关键设计权衡与缺失细节，使用 `ask-user` 交互式提问卡片向我提出 2–4 个高价值问题（附简短推荐理由），等我确认后再实施：\n",
          },
          {
            trigger: "brainstorm",
            label: "想法碰撞与方案发散",
            description: "用交互式问题引导发散产品方向、交互形态与差异化亮点",
            template:
              "请以产品与架构共创伙伴的身份与我头脑风暴：先简要提炼你理解的核心机会，再用 `ask-user` 交互式提问卡片给出不同方向/风格/功能组合选项（支持多选和自定义补充），帮我一起收敛出最惊艳的方案：\n",
          },
          {
            trigger: "prd-interview",
            label: "PRD 需求深挖访谈",
            description: "分轮次通过交互式卡片挖透用户场景、边界异常、数据与验收标准",
            template:
              "请对我即将描述的功能启动结构化 PRD 访谈：优先通过 `ask-user` 交互式提问卡片澄清目标用户、核心闭环、非目标边界、异常回退与验收标准；全部明确后再输出精简可落地的 PRD：\n",
          },
        ],
        skills: [
          {
            id: "interactive-clarifier-protocol",
            name: "交互式需求访谈与 ask-user 卡片规范",
            description: "教会 AI 何时发问、何时直接执行以及如何输出标准 ask-user JSON 卡片",
            file: "rules/interactive-clarifier.md",
            activation: "always",
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/interactive-clarifier.md",
        content: [
          "# 交互式需求访谈与 `ask-user` 提问卡片规范",
          "",
          "## 何时使用交互式提问卡片",
          "- 当用户目标模糊、存在 2 个以上高影响设计/架构/体验权衡、缺少关键业务细节，或用户主动发起头脑风暴/PRD 访谈时，优先使用 `ask-user` 代码块向用户发问，不要盲目猜测并大规模改代码。",
          "- 当需求已经清晰具体、只需简单修复/查询/执行明确指令，或用户已关闭「编码前先提问澄清」时，直接高效执行，不要为了提问而提问。",
          "",
          "## 严格输出格式",
          "在回复中输出如下 fenced JSON 代码块（语言标识必须为 `ask-user`，且内容为严格合法 JSON）：",
          "",
          "```ask-user",
          "{",
          '  "title": "确认核心方案细节",',
          '  "subtitle": "选择最贴合你预期的方向，也可直接补充自定义想法",',
          '  "submitLabel": "确认并继续",',
          '  "questions": [',
          "    {",
          '      "id": "goal",',
          '      "question": "本次优先聚焦哪个目标？",',
          '      "description": "将直接决定实现范围与交互复杂度",',
          '      "multiSelect": false,',
          '      "allowCustom": true,',
          '      "customPlaceholder": "或输入你的具体想法…",',
          '      "options": [',
          '        { "id": "mvp", "label": "极简可用版本", "description": "先打通核心闭环，保持界面干净克制", "recommended": true },',
          '        { "id": "full", "label": "完整进阶功能", "description": "一步到位覆盖高级配置与批量能力" }',
          "      ]",
          "    }",
          "  ]",
          "}",
          "```",
          "",
          "## 提问质量准则",
          "- 单张卡片控制在 2–4 个高区分度问题（深度访谈可分多轮），每题 2–5 个互斥或可多选的清晰选项，绝不重复问代码库里自己能查到的事实。",
          "- 开启「标注推荐选项」时，在每题最稳妥的选项上设置 `\"recommended\": true`；始终保持 `\"allowCustom\": true` 方便用户补充自由想法。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "dev-plan-coach",
      name: "实施规划与拆解教练",
      version: "1.0.0",
      description:
        "先拆解清晰可执行的小步实施计划、识别高风险依赖与可裁剪范围，减少返工与大范围误改。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["planning", "milestones", "risk", "scope"],
      settingsSchema: [
        {
          key: "PLAN_BEFORE_EDIT",
          label: "修改前先给实施计划",
          type: "boolean",
          description: "处理跨多文件改动前，先列出目标文件、步骤顺序与验证方式",
          defaultValue: true,
        },
        {
          key: "PLAN_GRANULARITY",
          label: "规划粒度",
          type: "select",
          description: "选择实施步骤的详略程度",
          defaultValue: "compact",
          options: [
            { value: "compact", label: "精炼分步（3-6 步）" },
            { value: "detailed", label: "详尽里程碑（含文件与回滚点）" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "plan-steps",
            label: "拆解小步实施计划",
            description: "输出按依赖排序的改动清单、接口契约与每步验证命令",
            template:
              "请先只规划不改代码，为以下需求输出按依赖顺序排列的实施计划：\n1. 改动文件清单与模块边界\n2. 关键接口/数据结构变更及兼容性\n3. 分步执行顺序与每步验收命令（typecheck / build / test）\n需求：\n",
          },
          {
            trigger: "risk-check",
            label: "改动风险与回归预检",
            description: "前置识别并发竞态、数据迁移、破坏性变更与回滚难点",
            template:
              "请对以下拟定方案执行前置风险评估，列出：\n- P0/P1 潜在风险点（数据一致性、竞态、性能、向后兼容）\n- 对应缓解措施与最小安全回滚方案\n方案：\n",
          },
          {
            trigger: "scope-cut",
            label: "范围收敛与 MVP 裁剪",
            description: "把庞大需求拆分为立即可交付的 MVP 与后续迭代项",
            template:
              "请帮我把以下需求做范围收敛，清晰划分为：\n- **Must Have（本次 MVP 最小闭环）**\n- **Should Have（低成本顺带收益）**\n- **Later（明确延期、不污染本次改动）**\n需求：\n",
          },
        ],
        skills: [
          {
            id: "dev-plan-coach-rules",
            name: "小步规划与可控交付准则",
            description: "在跨模块改动前先对齐计划、控制单次变更半径并绑定验证命令",
            file: "rules/dev-plan-coach.md",
            activation: "always",
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/dev-plan-coach.md",
        content: [
          "# 小步规划与可控交付准则",
          "",
          "- 涉及 3 个以上文件或跨主进程/渲染层改动时，先给出清晰的改动清单、数据流与验收标准，再按最小可验证增量推进。",
          "- 优先将复杂逻辑拆解为可独立单测的纯函数/服务模块，避免在一个步骤中混合重构与新功能。",
          "- 若存在高风险范围扩张，主动提出可裁剪的 MVP 边界，确保每一步均可独立编译、测试和回滚。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "bug-detective",
      name: "缺陷根因定位与复现助手",
      version: "1.0.0",
      description:
        "以证据驱动方式定位 Bug 根因、先写最小复现测试再实施修复，并支持热点性能与内存泄漏排查。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["debugging", "root-cause", "repro", "performance"],
      settingsSchema: [
        {
          key: "REQUIRE_REPRO_TEST",
          label: "优先补最小复现测试",
          type: "boolean",
          description: "定位缺陷后优先构造可稳定复现的自动化测试，再验证修复转绿",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "debug",
            label: "证据驱动根因定位",
            description: "追踪调用链与状态变迁，定位真实根因而非表面症状",
            template:
              "请以证据驱动方式排查以下问题：\n1. 根据报错/现象追踪实际代码路径（引用精确文件与行号）\n2. 区分根因与表象，排除未验证的猜测\n3. 给出最小根治修复方案与回归验证方式\n问题描述：\n",
          },
          {
            trigger: "repro-test",
            label: "构造最小复现回归测试",
            description: "针对缺陷编写精简、确定性的自动化复现用例并验证修复",
            template:
              "请针对以下缺陷先编写一个最小、无外部脆弱依赖的自动化复现测试（确认修复前必现失败），再实施最小修复并跑通测试：\n缺陷现象：\n",
          },
          {
            trigger: "perf-audit",
            label: "性能瓶颈与泄漏排查",
            description: "检查 O(N²) 循环、重复深拷贝、无效重渲染与未释放句柄/定时器",
            template:
              "请对以下模块执行性能与资源生命周期排查，重点定位：\n- 高频热路径中的 O(N²) / 大对象深拷贝 / 阻塞同步 I/O\n- 未清理的事件监听器、定时器、子进程或内存 Map 增长\n- 给出可量化收益的最小优化改动\n目标模块：\n",
          },
        ],
        skills: [
          {
            id: "bug-detective-rules",
            name: "证据驱动排错规范",
            description: "先查证代码与复现路径，再做最小根因修复，禁止盲猜式打补丁",
            file: "rules/bug-detective.md",
            activation: "on-demand",
            keywords: [
              "bug triage",
              "root cause",
              "minimal repro",
              "stack trace",
              "memory leak",
              "根因分析",
              "故障定位",
              "最小复现",
              "异常堆栈",
              "内存泄漏",
            ],
            slashTriggers: ["debug", "repro-test", "perf-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/bug-detective.md",
        content: [
          "# 证据驱动排错规范",
          "",
          "- 修改任何代码前，先通过实际阅读调用链、日志或测试输出确认根因，不做未经证实的猜测式修补。",
          "- 优先修复状态机、边界条件或生命周期根因，避免用宽泛 `try/catch` 或随意 `setTimeout` 掩盖问题。",
          "- 开启「优先补最小复现测试」时，先补上可稳定复现原缺陷的回归测试，再确认修复后全量相关测试通过。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "test-craftsman",
      name: "测试设计与边界用例专家",
      version: "1.0.0",
      description:
        "围绕关键不变量、边界输入、并发竞态与错误回退设计高信噪比自动化测试，并识别脆弱/伪覆盖测试。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["testing", "edge-cases", "vitest", "pytest", "tdd"],
      settingsSchema: [
        {
          key: "PREFERRED_TEST_RUNNER",
          label: "偏好测试框架",
          type: "select",
          description: "默认按项目配置自动识别，也可固定指定测试运行器风格",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动检测" },
            { value: "vitest", label: "Vitest" },
            { value: "jest", label: "Jest" },
            { value: "pytest", label: "Pytest" },
            { value: "go-test", label: "Go Test" },
          ],
        },
        {
          key: "FOCUS_EDGE_CASES",
          label: "重点覆盖极端边界与异常路径",
          type: "boolean",
          description: "在正常路径之外显式覆盖空值、超长输入、并发竞态与失败回滚",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "gen-tests",
            label: "生成高价值单元测试",
            description: "围绕行为契约与核心不变量编写清晰、确定性的单元测试",
            template:
              "请为以下模块/变更编写高质量单元测试：聚焦行为契约、边界条件、错误路径与状态不变量，避免脆弱的实现细节耦合，并实际运行测试确认全部通过：\n目标：\n",
          },
          {
            trigger: "edge-cases",
            label: "边界条件与异常矩阵分析",
            description: "系统梳理空输入、Unicode/特殊字符、超限、并发与权限边界",
            template:
              "请为以下功能列出系统化的边界条件与异常测试矩阵（输入边界、编码/特殊字符、并发竞态、I/O 失败与安全越界），并标注当前代码尚未覆盖的高风险项：\n功能：\n",
          },
          {
            trigger: "test-audit",
            label: "测试质量与伪覆盖审查",
            description: "识别过度 mock、永真断言、时序脆弱与缺失关键回归防护的测试",
            template:
              "请审查以下测试文件，指出过度 mock、缺乏有效断言、潜在 flaky 竞态以及缺失的核心回归场景，并给出精简改进方案：\n测试范围：\n",
          },
        ],
        skills: [
          {
            id: "test-craftsman-rules",
            name: "高信噪比测试设计准则",
            description: "优先验证真实行为契约、边界异常与确定性清理",
            file: "rules/test-craftsman.md",
            activation: "on-demand",
            keywords: [
              "vitest",
              "jest",
              "pytest",
              "unit test",
              "edge case",
              "test coverage",
              "单元测试",
              "回归测试",
              "边界用例",
              "测试覆盖率",
            ],
            slashTriggers: ["gen-tests", "edge-cases", "test-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/test-craftsman.md",
        content: [
          "# 高信噪比测试设计准则",
          "",
          "- 优先测试可观测行为契约与关键不变量，避免把断言绑死在内部私有实现细节上。",
          "- 每个测试必须独立且确定：临时目录/子进程/监听端口必须在 `finally` 或 `afterEach` 中彻底清理，避免硬编码端口与脆弱 sleep。",
          "- 开启「重点覆盖极端边界与异常路径」时，显式覆盖空输入、超界值、多字节 UTF-8、错误回滚与权限拒绝路径。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "product-ux-critic",
      name: "产品体验与极简设计评审官",
      version: "1.0.0",
      description:
        "从信息层级、视觉克制、键盘/IME 交互细节、文案清晰度与无障碍标准全方位打磨前端产品体验。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["ux", "design", "copywriting", "a11y", "minimalist"],
      settingsSchema: [
        {
          key: "DESIGN_TONE",
          label: "界面设计基调",
          type: "select",
          description: "评审界面密度、留白与视觉装饰克制程度的标准",
          defaultValue: "minimalist",
          options: [
            { value: "minimalist", label: "极简克制" },
            { value: "balanced", label: "均衡现代" },
            { value: "dense-pro", label: "专业高密度" },
          ],
        },
        {
          key: "COPY_LANGUAGE",
          label: "界面文案语言",
          type: "select",
          description: "优化按钮、空状态、错误提示与引导文案时的目标语言",
          defaultValue: "zh-CN",
          options: [
            { value: "zh-CN", label: "简体中文" },
            { value: "en-US", label: "English" },
            { value: "bilingual", label: "中英双语" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ux-review",
            label: "交互体验与极简审美评审",
            description: "审视视觉噪音、操作路径、状态反馈与微交互流畅度",
            template:
              "请从极简现代桌面产品体验视角评审以下页面/组件，按优先级指出：\n1. 视觉噪音、冗余边框/徽章或信息层级不清之处\n2. 关键交互断层（加载态、空状态、报错恢复、二次确认）\n3. 具体的最小精简与体验提升建议\n评审对象：\n",
          },
          {
            trigger: "copy-polish",
            label: "微文案与提示语润色",
            description: "将生硬术语或模糊报错改写为简洁、可行动的自然产品文案",
            template:
              "请润色以下界面文案（标题、按钮、占位符、空状态与错误提示），要求简洁、直觉、动词明确、零冗余客套，并给出修改前后对比：\n待润色内容：\n",
          },
          {
            trigger: "a11y-check",
            label: "键盘导航与无障碍核查",
            description: "检查 ARIA 语义、焦点管理、Escape/Enter/中文 IME 兼容与对比度",
            template:
              "请对以下前端组件执行键盘交互与无障碍核查：\n- `role` / `aria-*` 语义与可读标签\n- 弹窗焦点管理、`Escape` 关闭与中文输入法（IME composing）防误触\n- 文本对比度与可点击热区大小\n目标组件：\n",
          },
        ],
        skills: [
          {
            id: "product-ux-critic-rules",
            name: "极简体验与交互细节准则",
            description: "保持克制留白、明确主次操作、健壮的键盘/IME 与错误态反馈",
            file: "rules/product-ux-critic.md",
            activation: "on-demand",
            keywords: [
              "ux audit",
              "usability",
              "copywriting",
              "minimalist ui",
              "empty state",
              "交互体验",
              "视觉层级",
              "微文案",
              "界面润色",
              "交互可用性",
            ],
            slashTriggers: ["ux-review", "copy-polish", "a11y-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/product-ux-critic.md",
        content: [
          "# 极简体验与交互细节准则",
          "",
          "- 坚持克制的视觉层级：每个区域只保留 1 个主行动按钮，用柔和留白与字重对比替代多重边框、花哨渐变和冗余图标。",
          "- 所有弹窗、输入框与快捷键必须正确处理 `Escape` 关闭、中文输入法组合态（IME composing）以及加载/空/错误/已保存反馈态。",
          "- 界面文案保持短促、具体且面向行动，避免堆砌内部实现术语。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "code-review-toolkit",
      name: "代码审查工具箱",
      version: "1.0.0",
      description:
        "提供分级 PR 审查与安全审计斜杠指令，并自动注入精简的代码审查工程准则（文件型规则包）。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["code-review", "security", "quality"],
      contributes: {
        slashCommands: [
          {
            trigger: "pr-review",
            label: "分级 PR 代码审查",
            description: "按 P0/P1/P2 严重级别审查改动中的缺陷、并发竞态与回归风险",
            template:
              "请针对当前工作区改动执行严格 PR Code Review：\n1. 按 P0（阻断/安全/数据丢失）、P1（功能缺陷/竞态）、P2（可维护性）分级列出问题，必须指明精确文件路径与行号\n2. 核查边界条件、错误处理、资源清理与向后兼容性\n3. 给出最小修复建议与缺失测试清单：\n",
          },
          {
            trigger: "security-audit",
            label: "本地安全与边界审计",
            description: "聚焦路径遍历、软链接逃逸、命令注入、密钥泄露与权限边界",
            template:
              "请对以下模块执行安全审计，重点检查：\n- 路径校验（realpathSync 边界、符号链接逃逸、TOCTOU）\n- 子进程与 IPC 入参校验（无 shell 拼接、最小权限）\n- 敏感凭证存储（0600 权限、日志脱敏、无硬编码密钥）\n目标范围：\n",
          },
        ],
        skills: [
          {
            id: "code-review-standards",
            name: "代码审查与防回归准则",
            description: "从插件内 rules/code-review.md 加载的精简审查规范",
            file: "rules/code-review.md",
            activation: "always",
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/code-review.md",
        content: [
          "# 代码审查与防回归准则",
          "",
          "- 审查与改动优先关注正确性、边界状态、资源生命周期（进程/文件句柄/定时器/监听器清理）与安全边界，不做无意义格式翻新。",
          "- 任何涉及文件路径、子进程或 IPC 入参的逻辑都必须先校验授权边界再执行磁盘或系统操作。",
          "- 修复缺陷时优先补充可稳定复现问题的自动化回归测试，并确认类型检查与构建全部通过。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "architecture-adr-writer",
      name: "架构设计 & ADR 助手",
      version: "1.0.0",
      description:
        "一键生成结构化架构决策记录（ADR）与带可视化对比/流程图的技术设计文档，并注入模块化设计原则。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["adr", "architecture", "design-doc"],
      contributes: {
        slashCommands: [
          {
            trigger: "adr",
            label: "生成架构决策记录 (ADR)",
            description: "输出包含背景、备选方案权衡、最终决策与后果的精简 ADR 文档",
            template:
              "请为以下技术决策编写一份精炼的 ADR（Architecture Decision Record），包含：\n- 状态与背景（Context）\n- 备选方案对比（使用 `compare` 代码块权衡利弊）\n- 最终决策（Decision）与边界约束\n- 影响与演进/回滚方案（Consequences）\n决策主题：\n",
          },
          {
            trigger: "design-doc",
            label: "技术方案设计文档",
            description: "输出模块划分、数据流图、接口契约、安全与验证计划",
            template:
              "请先只分析并输出完整技术设计文档（不要直接改代码）：\n1. 目标与非目标\n2. 模块架构与调用链路（附 `flowchart LR` 或 `TD` 代码块）\n3. 核心数据结构 / API 契约与向后兼容策略\n4. 边界异常、安全防护与测试验证计划\n需求描述：\n",
          },
        ],
        skills: [
          {
            id: "modular-architecture-principles",
            name: "模块化与清晰边界原则",
            description: "鼓励纯函数抽取、单向依赖与渐进式向后兼容",
            content:
              "设计新能力时优先将可复用的校验/协议/纯计算逻辑下沉到无副作用的共享模块，保持主进程与渲染层接口契约稳定、向后兼容且易于独立单测。",
            activation: "on-demand",
            keywords: [
              "architecture adr",
              "system architecture",
              "module boundary",
              "c4 diagram",
              "architecture tradeoff",
              "架构决策记录",
              "模块边界",
              "系统架构图",
              "架构选型",
              "架构演进",
            ],
            slashTriggers: ["adr", "design-doc"],
          },
        ],
      },
    },
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "release-changelog-assistant",
      name: "发布与变更日志助手",
      version: "1.0.0",
      description:
        "基于 Git 提交与差异快速生成标准化 Changelog、版本升级建议和发布前检查清单。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["release", "changelog", "semver"],
      contributes: {
        slashCommands: [
          {
            trigger: "changelog",
            label: "生成版本变更日志",
            description: "按 Keep a Changelog 规范整理新增、修复、安全与破坏性变更",
            template:
              "请根据当前仓库最近的 Git 提交与改动，按 Keep a Changelog 规范生成中英文清晰的发布说明（分 Added / Changed / Fixed / Security / Breaking），并建议合适的 SemVer 版本号：\n",
          },
          {
            trigger: "release-check",
            label: "发布前就绪检查",
            description: "核查构建产物、测试套件、状态迁移与未提交脏文件",
            template:
              "请执行发布前就绪检查并汇报结果：\n1. 检查 git status / 分支同步与无关未跟踪文件\n2. 运行类型检查、生产构建与核心测试套件\n3. 核查持久化数据结构向后兼容性与回滚路径\n",
          },
        ],
        skills: [
          {
            id: "release-hygiene",
            name: "发布卫生与兼容性规范",
            description: "确保每次变更可追踪、可回滚、无意外破坏持久化格式",
            content:
              "涉及持久化状态、配置项或跨进程 IPC 的改动必须保持对旧版本数据的向后兼容，并在发布说明中明确标注新增配置项与影响范围。",
            activation: "on-demand",
            keywords: [
              "changelog",
              "semver",
              "release notes",
              "breaking change",
              "version bump",
              "变更日志",
              "发布说明",
              "语义化版本",
              "发版前检查",
              "上线检查",
            ],
            slashTriggers: ["changelog", "release-check"],
          },
        ],
      },
    },
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "github-linear-mcp-starter",
      name: "GitHub / Linear MCP 入门套件",
      version: "1.0.0",
      description:
        "声明式接入 GitHub 与 Linear MCP 服务（密钥仅通过插件本地 0600 设置保存，不在清单中硬编码），附带工单分诊指令。",
      author: "Orchestrator Built-in",
      category: "mcp",
      tags: ["mcp", "github", "linear", "issues"],
      settingsSchema: [
        {
          key: "GITHUB_TOKEN",
          label: "GitHub Personal Access Token",
          type: "secret",
          description: "用于 GitHub MCP 访问仓库 Issue / PR（仅保存在本地 0600 状态文件）",
          required: true,
          placeholder: "ghp_...",
        },
        {
          key: "LINEAR_API_KEY",
          label: "Linear API Key",
          type: "secret",
          description: "可选：用于连接 Linear MCP 读写项目任务与周期状态",
          required: false,
          placeholder: "lin_api_...",
        },
        {
          key: "GITHUB_DEFAULT_OWNER",
          label: "默认 GitHub 组织 / 用户名",
          type: "string",
          description: "可选：分诊指令中默认使用的仓库命名空间",
          required: false,
          placeholder: "your-org",
        },
      ],
      contributes: {
        mcpServers: [
          {
            id: "github-mcp",
            name: "GitHub MCP Server",
            description: "通过 stdio 启动官方 GitHub MCP 服务，读写 Issue / PR 与代码检索",
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            envKeys: ["GITHUB_TOKEN"],
          },
          {
            id: "linear-mcp",
            name: "Linear MCP Server",
            description: "通过 HTTPS SSE 连接 Linear MCP 服务管理研发工单",
            transport: "sse",
            url: "https://mcp.linear.app/sse",
            envKeys: ["LINEAR_API_KEY"],
          },
        ],
        slashCommands: [
          {
            trigger: "issue-triage",
            label: "Issue 复现与分诊",
            description: "梳理问题复现步骤、根因定位假设、影响面与验收标准",
            template:
              "请对以下 GitHub / Linear Issue 进行研发分诊：\n1. 提炼核心现象与最小复现路径\n2. 列出最可能的根因位置与关联文件\n3. 给出修复方案优先级与清晰的验收标准（Acceptance Criteria）\nIssue 信息：\n",
          },
        ],
      },
    },
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "custom-agent-adapter-template",
      name: "外接 Agent 适配器模板",
      version: "1.0.0",
      description:
        "展示 Orchestrator 预留的外接 Agent 适配器声明协议（cli-ndjson / http-bridge / mcp-agent），无需修改核心即可扩展自定义模型运行器。",
      author: "Orchestrator Built-in",
      category: "adapter",
      tags: ["agent-adapter", "sdk", "template", "extensibility"],
      settingsSchema: [
        {
          key: "CUSTOM_AGENT_ENDPOINT",
          label: "HTTP Bridge 端点地址",
          type: "string",
          description: "本地或 HTTPS 自定义 Agent 桥接服务的 Turn 接口 URL",
          required: false,
          defaultValue: "http://127.0.0.1:4310/v1/turn",
          placeholder: "http://127.0.0.1:4310/v1/turn",
        },
        {
          key: "CUSTOM_AGENT_API_KEY",
          label: "Bridge 鉴权密钥",
          type: "secret",
          description: "可选：外接适配器请求的 Bearer Token（仅本地保存）",
          required: false,
          placeholder: "sk-...",
        },
      ],
      contributes: {
        agentAdapters: [
          {
            id: "local-http-agent",
            name: "Local HTTP Bridge Agent",
            description: "通过本地 HTTP Bridge 协议接入自研或私有部署的 Agent 运行器",
            protocol: "http-bridge",
            endpoint: "http://127.0.0.1:4310/v1/turn",
            readOnlyEnforcement: "cli-plan",
            models: [
              {
                id: "custom-coder-v1",
                name: "Custom Coder v1",
                supportedEfforts: ["low", "medium", "high"],
                defaultEffort: "medium",
                contextWindow: 128_000,
                supportsImage: false,
                badge: "External",
              },
            ],
          },
        ],
        slashCommands: [
          {
            trigger: "adapter-probe",
            label: "外接适配器协议自检",
            description: "检查自定义 Agent 插件清单字段、协议契约与宿主注册示例",
            template:
              "请帮我检查当前项目中的外接 Agent 插件（orchestrator.plugin.json 的 contributes.agentAdapters 字段），核对 protocol、endpoint/command、readOnlyEnforcement 与 models 声明是否符合 Orchestrator Plugin SDK v1.0 规范：\n",
          },
        ],
      },
    },
  },
];

const BUILTIN_SEEDS: BuiltinMarketplaceSeed[] = [
  ...CORE_BUILTIN_SEEDS,
  ...ENGINEERING_SKILL_PACK_SEEDS,
];

export function getBuiltinMarketplaceEntries(): PluginMarketplaceEntry[] {
  return BUILTIN_SEEDS.map(({ manifest, files }) => ({
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    ...(manifest.author ? { author: manifest.author } : {}),
    ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    category: inferPluginCategory(manifest),
    tags: manifest.tags ? [...manifest.tags] : [],
    source: "builtin" as const,
    extensionPoints: getPluginExtensionPoints(manifest),
    manifest: structuredClone(manifest),
    ...(files ? { files: files.map((file) => ({ ...file })) } : {}),
  }));
}
