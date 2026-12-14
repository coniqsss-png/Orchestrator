import {
  getPluginExtensionPoints,
  inferPluginCategory,
  PLUGIN_SDK_VERSION,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginMarketplaceFile,
} from "../../shared/pluginSdk";

interface BuiltinMarketplaceSeed {
  manifest: PluginManifest;
  files?: PluginMarketplaceFile[];
}

const BUILTIN_SEEDS: BuiltinMarketplaceSeed[] = [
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
