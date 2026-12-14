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
    always: true,
    commands: [
      ["pr-review", "代码审查", "只读审查当前差异，优先列出有证据的回归和缺失的保护用例"],
      ["security-audit", "安全审查", "沿外部输入到敏感操作核对权限、校验和信息暴露，提出防护与验证建议"],
    ],
    rules: [
      "审查时从实际差异和调用方定位行为变化，优先正确性、权限、兼容和资源释放。按严重程度给出文件位置、触发条件、影响和验证方式。没有发现时说明范围和未测项。",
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
      "docker", "dockerfile", "github actions", "gitlab ci", "ci/cd",
      "容器镜像", "CI/CD 流水线", "多阶段构建", "部署回滚",
    ],
    settingsSchema: [
      {
        key: "CI_PLATFORM", label: "主要 CI/CD 平台", type: "select",
        options: [
          { value: "github-actions", label: "GitHub Actions" },
          { value: "gitlab-ci", label: "GitLab CI" },
          { value: "generic", label: "通用容器与脚本流水线" },
        ],
      },
    ],
    commands: [
      ["dockerfile-audit", "Dockerfile 安全与镜像瘦身审计", "核查多阶段构建、非 root 用户、层缓存顺序、.dockerignore 与构建密钥泄露"],
      ["ci-pipeline", "设计可复现 CI/CD 流水线", "编写含并发取消、依赖缓存、最小权限 Token、质量门禁与制品发布的 CI 配置"],
      ["deploy-checklist", "生产部署与回滚就绪核查表", "检查健康探针、配置/密钥注入、迁移顺序、灰度观测指标与一键回滚门禁"],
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
      "readme", "runbook", "technical docs", "技术文档", "运维手册",
      "排障文档", "架构图解", "流程图绘制", "架构图绘制",
    ],
    settingsSchema: [
      {
        key: "DOCS_LANGUAGE", label: "文档目标语言", type: "select", defaultValue: "zh-CN",
        options: [
          { value: "zh-CN", label: "简体中文（技术术语保留英文）" },
          { value: "en-US", label: "English" },
          { value: "bilingual", label: "中英双语结构" },
        ],
      },
    ],
    commands: [
      ["readme-craft", "撰写高信噪比项目 README", "基于仓库实况提炼定位、3 分钟快速启动、架构图解、核心配置与开发命令"],
      ["runbook-write", "编写生产排障与应急 Runbook", "输出面向值班工程师的告警症状、分步排查命令、止血回滚与升级路径"],
      ["arch-diagram", "生成系统架构与方案对比图解", "用 Orchestrator 原生 flowchart / mindmap / compare 代码块清晰图解复杂设计"],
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
      "bash", "shell script", "zsh", "makefile", "posix shell", "shell 脚本",
      "shellcheck", "脚本安全", "命令行工具", "退出码", "自动化脚本",
    ],
    settingsSchema: [
      {
        key: "SHELL_PORTABILITY", label: "目标 Shell 兼容基线", type: "select",
        options: [
          { value: "bash-portable", label: "跨 macOS / Linux 兼容 Bash（推荐）" },
          { value: "posix-sh", label: "严格 POSIX /bin/sh（零 Bashism）" },
          { value: "bash5", label: "现代 Linux Bash 5+" },
        ],
      },
    ],
    commands: [
      ["bash-audit", "Bash / Shell 脚本安全与可移植性审计", "揪出未加引号变量拆词、命令注入、管道静默失败、GNU/BSD 差异与临时文件泄漏"],
      ["cli-design", "现代 CLI 命令行接口与体验设计", "设计直观子命令、参数/环境变量优先级、退出码语义、--dry-run 与 --json 管道友好性"],
      ["makefile-craft", "高质量 Makefile 自动化入口编写与重构", "规范 .PHONY、严格错误中止、自文档化 help 目标、变量覆盖与跨平台安全写法"],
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
      "vite", "monorepo", "turborepo", "tree-shaking", "circular dependency",
      "构建加速", "循环依赖", "依赖图", "工作区构建",
    ],
    settingsSchema: [
      {
        key: "MONOREPO_TOOLING", label: "工作区编排工具栈", type: "select",
        options: [
          { value: "pnpm-turbo", label: "pnpm + Turborepo（推荐）" },
          { value: "pnpm-workspaces", label: "纯 pnpm Workspaces" },
          { value: "nx-rush", label: "Nx / Rush / Yarn Workspaces" },
        ],
      },
    ],
    commands: [
      ["mono-audit", "Monorepo 依赖卫生与任务缓存审计", "排查幽灵依赖、workspace:* 漏写、版本分裂、Turborepo 缓存失效与任务拓扑阻塞"],
      ["vite-speed", "Vite 构建优化", "用同一入口测量启动、热更新和打包，定位重复依赖、导入开销及缓存失效"],
      ["dep-graph", "模块依赖图测绘与循环依赖解耦", "用 flowchart 绘出包/模块单向依赖层级，揪出循环引用与跨层逆向导入"],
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
    settingsSchema: [
      {
        key: "CODEMOD_ENGINE", label: "首选 AST 迁移工具", type: "select",
        options: [
          { value: "ts-morph", label: "ts-morph（TypeScript 类型感知重构，推荐）" },
          { value: "jscodeshift", label: "jscodeshift（JS/TS 大规模快速转换）" },
          { value: "ast-grep", label: "ast-grep (sg)（轻量跨语言结构搜索替换）" },
        ],
      },
    ],
    commands: [
      ["regex-safe", "正则审查", "核对输入上限与最坏耗时，给出行为等价且易验证的替代写法"],
      ["codemod-plan", "大规模代码迁移 AST Codemod 方案设计", "规划 AST 节点匹配规则、边界特例清单、幂等保证、分批回滚与验证门禁"],
      ["ast-rewrite", "编写幂等可测试的 AST 重写脚本", "产出保留注释格式、处理导入增删且支持 --dry-run 的可执行 AST 转换脚本与夹具测试"],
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
    settingsSchema: [
      {
        key: "OSS_GOVERNANCE_STAGE", label: "开源项目成熟度阶段", type: "select",
        options: [
          { value: "new-launch", label: "首次开源发布（轻量合规必备项）" },
          { value: "growing", label: "成长型开源项目（规范模板 + 稳定契约，推荐）" },
          { value: "mature-lts", label: "成熟生态库（严格 SemVer + 废弃过渡周期）" },
        ],
      },
    ],
    commands: [
      ["oss-ready", "开源仓库发布前全面就绪体检", "核查敏感历史清理、LICENSE、SECURITY.md、Issue/PR 模板、可运行示例与 CI 门禁"],
      ["semver-check", "公共 API 表面与 SemVer 破坏性变更核查", "比对公开导出、类型签名、CLI 参数与默认行为，判定 Major/Minor/Patch 并生成迁移指南"],
      ["contrib-guide", "撰写高信噪比 CONTRIBUTING 与社区模板", "基于仓库真实构建测试命令编写 5 分钟可上手的贡献指南、Issue 表单与 PR 核对清单"],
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
    settingsSchema: [
      {
        key: "TARGET_DESKTOP_OS", label: "目标分发桌面平台", type: "select",
        options: [
          { value: "macos-primary", label: "macOS 优先（DMG / ZIP + Hardened Runtime 公证）" },
          { value: "cross-desktop", label: "全平台（macOS + Windows + Linux）" },
        ],
      },
    ],
    commands: [
      ["mac-sign", "macOS 签名检查", "按实际打包方式核对签名范围、嵌套组件及分发渠道要求，区分调试与正式分发"],
      ["auto-update", "桌面端安全自动更新链路设计与审计", "保障 HTTPS 签名校验更新源、后台静默下载、不打断运行任务及失败安全回退"],
      ["app-size", "安装体积与启动", "检查包内多余资源、原生依赖和首窗前的同步工作，比较产物大小和启动时间"],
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
      "sbom", "cyclonedx", "spdx", "lockfile", "typosquatting",
      "slsa", "供应链安全", "依赖漏洞", "锁文件审计", "投毒防护",
    ],
    settingsSchema: [
      {
        key: "SBOM_STANDARD_FORMAT", label: "默认 SBOM 输出标准格式", type: "select", defaultValue: "cyclonedx",
        options: [
          { value: "cyclonedx", label: "CycloneDX（安全漏洞与 VEX 生态首选）" },
          { value: "spdx", label: "SPDX（ISO 开源许可合规首选）" },
        ],
      },
    ],
    commands: [
      ["dep-audit", "依赖审查", "核对依赖版本、使用路径与受影响阶段，给出最小升级和验证步骤"],
      ["sbom-check", "SBOM 物料清单、CI 溯源（SLSA）与开源协议核查", "设计自动化 CycloneDX/SPDX SBOM 产出、制品哈希校验与强传染协议告警"],
      ["lockfile-sec", "锁文件防篡改、投毒与安装脚本安全审查", "排查锁文件指向异常镜像/Git URL、仿冒包名（Typosquatting）与恶意 postinstall"],
    ],
    rules: [
      "从锁文件与产物定位实际版本、依赖链、来源和构建阶段。区分打包依赖与开发期间的安装脚本，两者都要核实实际影响。",
      "比较最小升级差异，在隔离环境验证安装、测试和构建。物料清单关联对应产物与版本。未取得可靠公告时避免断定漏洞影响。",
    ],
  }),
];
