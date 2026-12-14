# Orchestrator Plugin SDK v1.0 开发指南

Orchestrator 提供声明式、默认安全（fail-closed）的插件体系，支持通过标准清单文件 `orchestrator.plugin.json` 扩展以下四大能力：

1. **`slashCommands`（斜杠指令）**：启用后实时出现在输入框 `/` 菜单中，与用户自定义指令隔离，停用/卸载即自动移除。
2. **`skills`（规则 / 技能包）**：支持内联文本或插件目录内的相对 `.md` / `.txt` 文件，启用后实时注入 `AgentOrchestrator` 的 `<project_rules>`（带 `[Plugin: <名称> · <技能名>]` 标注及安全长度上限）。
3. **`mcpServers`（MCP 服务声明）**：声明 `stdio` / `http` / `sse` 类型的 MCP 服务，仅声明所需 `envKeys`，严禁在清单中硬编码密钥（真实密钥通过 `settingsSchema` 表单保存在本地 `0600` 权限的 `state.json` 中）。
4. **`agentAdapters`（外接 Agent 适配器预留接口）**：声明外部自定义智能体运行器（`cli-ndjson` / `http-bridge` / `mcp-agent`），并配套宿主编程接口 `ExternalPluginAdapterBridge` / `registerExternalAdapterFactory`，无需修改核心即可扩展外部运行器。

---

## 一、插件目录结构与加载优先级

Orchestrator 自动扫描以下两个受管目录中的 `*/orchestrator.plugin.json`：

- **全局目录**：`~/.orchestrator/plugins/<plugin-id>/`（若设置了 `ORCHESTRATOR_DATA_DIR`，则为 `<ORCHESTRATOR_DATA_DIR>/plugins/<plugin-id>/`）
- **工作区目录**：`<workspace>/.orchestrator/plugins/<plugin-id>/`

> **优先级规则**：若全局与当前工作区安装了相同 `id` 的插件，**工作区级插件优先生效**，并标记覆盖全局版本。

### 典型插件目录示例

```text
my-team-toolkit/
├── orchestrator.plugin.json
└── rules/
    └── code-review.md
```

---

## 二、`orchestrator.plugin.json` 清单规范

```json
{
  "sdkVersion": "1.0",
  "id": "my-team-toolkit",
  "name": "My Team Toolkit",
  "version": "1.0.0",
  "description": "团队代码审查指令、工程规范、MCP 服务与外接智能体声明。",
  "author": "Your Team",
  "homepage": "https://example.com/my-team-toolkit",
  "category": "workflow",
  "tags": ["review", "mcp", "rules"],
  "settingsSchema": [
    {
      "key": "GITHUB_TOKEN",
      "label": "GitHub Token",
      "type": "secret",
      "description": "仅保存在本地 0600 状态文件中，不会写入插件清单。",
      "required": true,
      "placeholder": "ghp_..."
    }
  ],
  "contributes": {
    "slashCommands": [
      {
        "trigger": "team-review",
        "label": "团队代码审查",
        "description": "按团队标准检查变更质量与边界安全",
        "template": "请按团队规范审查当前改动，按 P0/P1/P2 分级列出问题：\n"
      }
    ],
    "skills": [
      {
        "id": "review-rules",
        "name": "审查准则",
        "description": "从插件目录内加载的精简规则",
        "file": "rules/code-review.md",
        "agents": ["codex", "claude-code"]
      }
    ],
    "mcpServers": [
      {
        "id": "github-mcp",
        "name": "GitHub MCP",
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-github"],
        "envKeys": ["GITHUB_TOKEN"]
      }
    ],
    "agentAdapters": [
      {
        "id": "local-http-agent",
        "name": "Local HTTP Bridge Agent",
        "protocol": "http-bridge",
        "endpoint": "http://127.0.0.1:4310/v1/turn",
        "readOnlyEnforcement": "cli-plan",
        "models": [
          {
            "id": "custom-coder-v1",
            "name": "Custom Coder v1",
            "supportedEfforts": ["low", "medium", "high"],
            "defaultEffort": "medium",
            "contextWindow": 128000
          }
        ]
      }
    ]
  }
}
```

### 核心校验约束

| 字段 | 约束 |
| --- | --- |
| `sdkVersion` | 必须为 `"1.0"` |
| `id` | 严格 slug：`^[a-z0-9][a-z0-9._-]{1,63}$`，禁止包含 `..` |
| `version` | SemVer 字符串，如 `1.0.0`、`1.2.0-beta.1` |
| `contributes.skills[].file` | 仅允许插件目录内的安全相对 `.md` / `.txt` 路径；拒绝 `..`、绝对路径及指向外部的软链接 |
| `contributes.mcpServers[]` | 禁止出现 `env` 硬编码对象；仅通过 `envKeys` 声明所需键名，值由用户在插件设置中配置 |
| `contributes.agentAdapters[]` | `protocol` 为 `"cli-ndjson" \| "http-bridge" \| "mcp-agent"`；`http-bridge` 需提供 `https://` 或回环 `http://` 端点 |

---

## 三、远程 Registry JSON 协议

在插件库中可添加自定义远程插件源 URL（仅允许 `https://` 或本地调试用的 `http://127.0.0.1` / `http://localhost`；超时 8 秒、响应上限 2 MiB、离线或异常时优雅回退且不阻塞本地插件）。

远程 JSON 返回结构如下：

```json
{
  "sdkVersion": "1.0",
  "name": "Team Plugin Registry",
  "plugins": [
    {
      "manifest": {
        "sdkVersion": "1.0",
        "id": "team-release-kit",
        "name": "Team Release Kit",
        "version": "1.0.0",
        "description": "发布检查与变更日志模板",
        "contributes": {
          "slashCommands": [
            {
              "trigger": "ship",
              "label": "发布前检查",
              "description": "核查构建、测试与变更日志",
              "template": "请检查当前分支的发布就绪度：\n"
            }
          ],
          "skills": [
            {
              "id": "ship-checklist",
              "name": "发布清单",
              "file": "rules/ship.md"
            }
          ]
        }
      },
      "files": [
        {
          "relativePath": "rules/ship.md",
          "content": "- 确认类型检查、构建与测试全部通过。\n"
        }
      ]
    }
  ]
}
```

---

## 四、外接 Agent 适配器宿主接口（预留 SDK）

`shared/pluginSdk.ts`、`electron/plugins/PluginService.ts` 与 `electron/agents/registry.ts` 已预留完整的外接适配器接口：

- `ExternalPluginHostContext`：向外部适配器提供只读的插件元信息、安装目录、当前作用域与用户设置。
- `ExternalPluginAdapterBridge`：标准 `detect(context)` / `runTurn(context, input)` / `dispose?()` 生命周期接口。
- `orchestrator.registerExternalAdapterFactory(protocolOrKey, factory)`：按 `"<pluginId>:<adapterId>"` 或协议名（如 `"http-bridge"`）注册运行器工厂。
- `orchestrator.getDeclaredExternalAdapters(workspacePath?)` 与 `orchestrator.resolveExternalAdapterBridge(pluginId, adapterId, workspacePath?)`：枚举已启用插件声明的外接适配器并实例化桥接器。

---

## 五、安全边界

- **声明式扫描**：扫描目录时只做有界 JSON 解析与 schema 校验，绝不执行 `eval` / `require` / 任意脚本。
- **导入与卸载隔离**：本地目录导入拒绝所有符号链接、单文件 > 1 MiB、总大小 > 5 MiB 与超深嵌套；卸载与打开目录严格限制在受管全局/工作区插件目录内。
- **密钥保护**：`settingsSchema` 中 `type: "secret"` 的字段不允许在清单中设置默认值，配置后仅写入 `0600` 权限的 `state.json`，卸载全部作用域后自动清理。
