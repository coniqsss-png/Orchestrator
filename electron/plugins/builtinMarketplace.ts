import {
  getPluginExtensionPoints,
  inferPluginCategory,
  PLUGIN_SDK_VERSION,
  type PluginMarketplaceEntry,
} from "../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./skillPacks/defineSkill";
import { CORE_SKILLS } from "./skillPacks/core";
import { DELIVERY_SKILLS } from "./skillPacks/delivery";
import { RUNTIME_SKILLS } from "./skillPacks/runtime";
import { INTERFACE_SKILLS } from "./skillPacks/interface";
import { DATA_SKILLS } from "./skillPacks/data";

const BUILTIN_SEEDS: BuiltinMarketplaceSeed[] = [
  ...CORE_SKILLS,
  ...DELIVERY_SKILLS,
  ...RUNTIME_SKILLS,
  ...INTERFACE_SKILLS,
  ...DATA_SKILLS,
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "github-linear-mcp-starter",
      name: "GitHub / Linear MCP 配置示例",
      version: "1.0.0",
      description:
        "展示服务与凭据声明。安装后可整理手动提供的工单，连接服务需宿主另行实现。",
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
        "展示 HTTP Bridge 的声明方式。运行外接模型需另行注册适配器工厂。",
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
