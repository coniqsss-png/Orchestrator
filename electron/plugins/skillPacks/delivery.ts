import { defineSkill } from "./defineSkill";

export const DELIVERY_SKILLS = [
  defineSkill({
    id: "code-review-toolkit",
    skillId: "code-review-standards",
    file: "rules/code-review.md",
    name: "代码审查工具箱",
    category: "review",
    description: "检查改动是否引入可复现的问题，标出位置、影响和验证缺口。",
    tags: ["code-review", "security", "quality"],
    keywords: [
      "code review", "review this diff", "review the diff", "review changes", "review these changes",
      "代码审查", "代码评审", "审查代码", "审查改动", "审查当前差异",
      "审查一下改动", "审查当前改动", "审查这次改动", "审查未提交", "review 一下这次改动",
      "审查一下当前未提交",
    ],
    aliases: ["diff", "pr-review"],
    commands: [
      ["security-audit", "安全审查", "沿外部输入到敏感操作核对权限、校验和信息暴露，提出防护与验证建议"],
    ],
    rules: [
      "默认只读审查当前差异，明确要求修改时再动代码。从调用方核实行为变化，优先检查回归、权限、兼容和资源释放。按严重程度给出文件位置、触发条件、影响和缺失的验证用例。没有发现时说明范围和未测项。",
    ],
  }),
  defineSkill({
    id: "architecture-adr-writer",
    skillId: "modular-architecture-principles",
    name: "架构决策与方案设计",
    category: "architecture",
    description: "对照约束比较备选方案，记录决策依据和回滚方式。",
    tags: ["adr", "architecture", "design-doc"],
    keywords: [
      "architecture adr", "system architecture", "c4 diagram", "architecture tradeoff", "架构决策记录",
      "系统架构图", "架构选型", "架构演进", "技术选型", "架构评审",
    ],
    commands: [
      ["adr", "架构决策记录", "整理背景、候选方案、决策依据、后果及重新评估条件"],
      ["design-doc", "技术方案", "基于当前仓库梳理模块边界、数据流、接口变更和最小可行交付计划"],
    ],
    rules: [
      "先核对现有接口、数据所有权和约束。比较保持现状、最小改造和替代方案，包含迁移、维护、采购或退出成本。",
      "保留取舍依据，未决定的问题标明负责人或判断条件。给出验证步骤、失败信号和回退点。",
    ],
  }),
  defineSkill({
    id: "release-changelog-assistant",
    skillId: "release-hygiene",
    name: "发布与变更日志",
    category: "release",
    description: "从真实差异提炼发布说明，核实测试、迁移和回滚条件。",
    tags: ["release", "changelog", "semver"],
    keywords: [
      "changelog", "release notes", "breaking change", "version bump", "变更日志",
      "发布说明", "语义化版本", "发版前检查", "上线检查",
    ],
    commands: [
      ["changelog", "变更日志", "按实际版本差异编写用户可读的发布说明和升级提示"],
      ["release-check", "发布检查", "按项目脚本检查工作树、类型、构建和关键测试，报告阻断项、回滚条件和未验证项"],
    ],
    rules: [
      "对照发布基线、提交和产物，按用户能感知的变化组织说明。标出破坏性变化、兼容范围与迁移步骤，内部实现按需附录。",
      "用可判定的冒烟测试检查安装、升级、关键操作和回退。区分已通过、失败和未验证。未经授权不打标签或发布。",
    ],
  }),
  defineSkill({
    id: "docker-cicd-navigator",
    name: "容器与 CI",
    category: "release",
    description: "检查构建的可复现性、发布条件和失败回滚。",
    tags: ["docker", "cicd", "github-actions", "containers", "deployment"],
    keywords: [
      "docker build", "dockerfile", "github actions", "gitlab ci", "ci/cd",
      "容器镜像", "多阶段构建", "部署回滚",
    ],
    commands: [
      ["dockerfile-audit", "检查 Dockerfile", "核对镜像分层、缓存、运行权限和构建密钥是否残留"],
      ["ci-pipeline", "编写 CI 流水线", "按项目脚本配置测试、缓存、并发取消、最小权限和制品发布"],
      ["deploy-checklist", "部署前检查", "核对配置、迁移顺序、健康检查、灰度指标和回滚条件"],
    ],
    rules: [
      "从现有工作流、锁文件和构建产物确认执行顺序。核对基础镜像、构建上下文、缓存失效条件、凭据边界和任务最小权限。",
      "检查取消中的重复部署与并发互斥。用干净环境验证构建和健康检查，分清配置评审、实际运行和发布授权。",
    ],
  }),
  defineSkill({
    id: "tech-docs-diagrammer",
    name: "工程文档与图解",
    category: "utility",
    description: "根据仓库中可核实的入口、配置和运行方式编写文档。",
    tags: ["docs", "readme", "runbook", "diagrams", "flowchart", "mindmap"],
    keywords: [
      "write a readme", "update readme", "runbook", "technical docs", "写 readme",
      "写一份 readme", "生成 readme", "完善 readme", "更新 readme", "技术文档",
      "运维手册", "排障文档", "架构图解", "流程图绘制", "架构图绘制",
    ],
    settingsSchema: [
      {
        key: "DOCS_LANGUAGE", label: "文档语言", type: "select",
        options: [
          { value: "zh-CN", label: "简体中文" },
          { value: "en-US", label: "English" },
          { value: "bilingual", label: "中英双语" },
        ],
      },
    ],
    commands: [
      ["readme-craft", "编写 README", "用已验证的命令写清项目用途、安装、配置和首次运行"],
      ["runbook-write", "编写排障手册", "按告警症状列出排查命令、预期结果、回滚和求助条件"],
      ["arch-diagram", "绘制架构图", "核对仓库入口和调用关系，用 flowchart 标出模块边界与数据流"],
    ],
    rules: [
      "先确定读者任务。入口、依赖、命令和输出与实际仓库一致。能执行的示例先在隔离环境验证，未执行的步骤明确标注。",
      "图解只保留能解释问题的节点。调用路径用 flowchart，层次用 mindmap，权衡用 compare。操作手册补充失败信号、回退和升级条件。",
    ],
  }),
  defineSkill({
    id: "shell-cli-automator",
    name: "Shell 与命令行工具",
    category: "utility",
    description: "检查脚本兼容性、错误传播及非交互执行。",
    tags: ["bash", "shell", "cli", "makefile", "automation", "posix"],
    keywords: [
      "bash script", "shell script", "bash 脚本", "zsh 脚本", "makefile",
      "posix shell", "shell 脚本", "shellcheck", "脚本安全", "命令行工具",
      "自动化脚本",
    ],
    settingsSchema: [
      {
        key: "SHELL_PORTABILITY", label: "新脚本兼容目标", type: "select",
        options: [
          { value: "bash-portable", label: "macOS 和 Linux 的 Bash" },
          { value: "posix-sh", label: "POSIX /bin/sh" },
          { value: "bash5", label: "Linux Bash 5+" },
        ],
      },
    ],
    commands: [
      ["bash-audit", "检查 Shell 脚本", "检查变量引用、管道错误、临时文件清理和跨平台差异"],
      ["cli-design", "定义命令行接口", "用示例说明参数优先级、退出码、预演和 JSON 输出"],
      ["makefile-craft", "整理 Makefile", "梳理目标依赖与变量覆盖，验证增量构建和失败退出"],
    ],
    rules: [
      "核对实际 shell、平台和工具版本，保留参数边界，覆盖空格、Unicode、连字符开头的路径和空输入。检查管道中途失败、取消与临时文件清理。",
      "区分 stdout 数据与 stderr 诊断，保持退出码和机器输出稳定。用无 TTY、管道、帮助信息和预演验证自动化调用不会卡住。",
    ],
  }),
  defineSkill({
    id: "vite-monorepo-builder",
    name: "Vite 与工作区构建",
    category: "release",
    description: "分析启动、热更新、循环依赖及构建缓存。",
    tags: ["vite", "monorepo", "pnpm", "turborepo", "build", "tree-shaking"],
    keywords: [
      "vite build", "vite 构建", "vite 启动", "monorepo", "turborepo",
      "tree-shaking", "circular dependency", "构建加速", "循环依赖", "依赖图",
      "工作区构建",
    ],
    commands: [
      ["mono-audit", "检查工作区依赖", "核对包依赖声明、版本冲突、任务顺序和缓存失效条件"],
      ["vite-speed", "诊断 Vite 性能", "实测启动、热更新和构建耗时，定位重复依赖与缓存失效"],
      ["dep-graph", "绘制依赖图", "用 flowchart 标出循环依赖和跨层引用，给出拆分建议"],
    ],
    rules: [
      "从项目实际包管理器、构建脚本与依赖图开始。单包项目跳过工作区专用建议。区分冷启动、缓存命中和热更新。",
      "定位高代价导入和无效重建，检查缓存键、环境变量和副作用声明。调整后比较同一入口的用时与产物，确认懒加载和生产启动正常。",
    ],
  }),
  defineSkill({
    id: "regex-ast-codemod-pro",
    name: "正则与批量代码迁移",
    category: "utility",
    description: "检查正则复杂度，编写可预览、可重复执行的语法树转换。",
    tags: ["regex", "redos", "ast", "codemod", "ts-morph", "migration"],
    keywords: [
      "regex", "redos", "codemod", "ts-morph", "jscodeshift",
      "正则表达式", "灾难回溯", "语法树迁移", "批量重构",
    ],
    commands: [
      ["regex-safe", "检查正则性能", "验证最坏输入的耗时，用等价测试核对替代写法"],
      ["codemod-plan", "规划批量迁移", "用正反样例明确 AST 匹配范围，列出分批验证和回退方式"],
      ["ast-rewrite", "编写 AST 转换", "保留注释和导入，支持 --dry-run，用样例验证重复执行结果"],
    ],
    rules: [
      "先用代表性样本定义匹配和排除条件，限制不可信输入和计算时间。跨语法结构的替换优先用解析器。",
      "先在夹具上预演，覆盖别名、注释、同名局部变量和非目标文件。第二次执行应无变化。按批审查差异并验证类型和测试。",
    ],
  }),
  defineSkill({
    id: "oss-maintainer-steward",
    name: "开源维护与版本兼容",
    category: "release",
    description: "核对公开 API、贡献流程和发版前检查项。",
    tags: ["open-source", "oss", "license", "governance", "security", "community"],
    keywords: [
      "open source", "security.md", "contributing", "deprecation", "开源治理",
      "开源协议", "贡献指南", "社区维护",
    ],
    commands: [
      ["oss-ready", "开源前检查", "检查历史敏感信息、许可证、漏洞反馈渠道、示例和 CI"],
      ["semver-check", "检查版本兼容", "比对公开接口、类型和默认行为，给出 SemVer 版本建议与迁移说明"],
      ["contrib-guide", "编写贡献指南", "用核实过的构建和测试命令编写 CONTRIBUTING 与提交清单"],
    ],
    rules: [
      "按实际发布范围比对导出、类型、默认参数、CLI 输出和落盘格式，在示例项目中验证升级。按影响说明兼容性和迁移步骤。",
      "从新贡献者视角复核安装、构建、测试和反馈渠道。只列出确有依据的许可和发布风险，缺少材料时标明。",
    ],
  }),
  defineSkill({
    id: "electron-packaging-updater",
    name: "Electron 打包与更新",
    category: "release",
    description: "核对实际产物、签名、更新恢复和冷启动。",
    tags: ["electron", "packaging", "codesign", "notarization", "auto-update", "asar"],
    keywords: [
      "codesign", "notarization", "electron-builder", "asar", "auto-updater",
      "应用签名", "公证打包", "自动更新", "冷启动优化", "打包签名",
      "mac 打包",
    ],
    commands: [
      ["mac-sign", "检查 macOS 签名", "按分发渠道核对应用签名、嵌套组件和公证结果"],
      ["auto-update", "检查自动更新", "验证更新来源与签名，检查任务中断和升级失败后的恢复"],
      ["app-size", "分析包体与启动", "测量包体和首窗耗时，定位冗余资源与同步阻塞"],
    ],
    rules: [
      "先读项目脚本，确认是自定义拷贝、Builder 还是 Forge。区分本地调试签名和正式分发要求，只在使用 ASAR 时检查解包。",
      "核对架构、原生模块和资源路径。先做只读验签。检查更新失败、活动任务、未保存草稿和回退场景。给出目标平台实际验证结果或缺口。",
    ],
  }),
  defineSkill({
    id: "supply-chain-sbom-guardian",
    name: "依赖与软件物料清单",
    category: "review",
    description: "核查锁文件、构建脚本和依赖升级的影响范围。",
    tags: ["supply-chain", "sbom", "lockfile", "cve", "typosquatting", "slsa"],
    keywords: [
      "sbom", "cyclonedx", "spdx", "lockfile audit", "typosquatting",
      "slsa", "供应链安全", "依赖漏洞", "锁文件审计", "投毒防护",
    ],
    settingsSchema: [
      {
        key: "SBOM_STANDARD_FORMAT", label: "软件物料清单格式", type: "select",
        options: [
          { value: "cyclonedx", label: "CycloneDX" },
          { value: "spdx", label: "SPDX" },
        ],
      },
    ],
    commands: [
      ["dep-audit", "审查依赖风险", "核对受影响版本和实际调用路径，给出最小升级与验证方法"],
      ["sbom-check", "检查软件物料清单", "按选定格式核对 SBOM、制品哈希、依赖来源和许可证"],
      ["lockfile-sec", "审查锁文件", "核查依赖来源、完整性、可疑包名和安装脚本变更"],
    ],
    rules: [
      "从锁文件与产物定位实际版本、依赖链、来源和构建阶段。区分打包依赖与开发期间的安装脚本，两者都要核实实际影响。",
      "比较最小升级差异，在隔离环境验证安装、测试和构建。物料清单关联对应产物与版本。未取得可靠公告时避免断定漏洞影响。",
    ],
  }),
];
