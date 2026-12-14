# Orchestrator Plugin SDK v1.0 开发指南

Orchestrator 提供声明式、默认安全（fail-closed）的插件体系，支持通过标准清单文件 `orchestrator.plugin.json` 扩展以下四大能力：

1. **`slashCommands`（斜杠指令）**：启用后实时出现在输入框 `/` 菜单中，与用户自定义指令隔离，停用/卸载即自动移除。
2. **`skills`（规则 / 技能包）**：支持内联文本或插件目录内的相对 `.md` / `.txt` 文件，启用后实时注入 `AgentOrchestrator` 的 `<project_rules>`（带 `[Plugin: <名称> · <技能名>]` 标注及长度上限，同名时仅保留一个名称）。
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
        "description": "从插件目录内加载的按需激活规则（命中关键词或斜杠指令时优先注入）",
        "file": "rules/code-review.md",
        "agents": ["codex", "claude-code"],
        "activation": "on-demand",
        "keywords": ["code review", "PR", "审查"],
        "slashTriggers": ["team-review"]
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
| `contributes.skills[].activation` | 可选，`"always"`（默认，常驻注入）或 `"on-demand"`（按需激活，仅命中当前提示词时优先注入且不占用常驻预算） |
| `contributes.skills[].keywords` | 可选，按需激活关键词数组（最多 16 项、每项 ≤ 40 字符，大小写不敏感匹配） |
| `contributes.skills[].slashTriggers` | 可选，最多 16 项合法 slug。省略时绑定本插件的 `slashCommands`。显式填写时可列出宿主指令及兼容别名，无需新增菜单项。 |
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

## 五、交互式提问卡片协议（`ask-user`）与非敏感偏好注入

### 1. 在插件中触发交互式提问卡片

任何内置或第三方插件都可以在 `skills` 规则或 `slashCommands` 模板中引导 AI 输出 ```` ```ask-user ````（别名 `ask_user`、`questions`）JSON 代码块。前端会将其渲染为可点选、可多选、支持自定义输入的交互卡片，用户提交后自动格式化为结构化中文回复（群聊中自动带 `@memberHandle`）发送给 AI：

````markdown
```ask-user
{
  "title": "确认核心方案细节",
  "subtitle": "勾选最贴合你预期的方向，或补充自定义想法",
  "submitLabel": "确认并继续",
  "questions": [
    {
      "id": "scope",
      "question": "本次优先实现哪种方案？",
      "description": "将决定改动范围与交付节奏",
      "multiSelect": false,
      "allowCustom": true,
      "customPlaceholder": "或输入你的具体想法…",
      "options": [
        { "id": "mvp", "label": "极简可用版本", "description": "先打通主闭环", "recommended": true },
        { "id": "full", "label": "完整进阶版本", "description": "一步到位含扩展能力" }
      ]
    }
  ]
}
```
````

- **安全与容错边界**：单张卡片最多 8 个问题、每题最多 8 个选项、总大小上限 32 KiB；禁止 `__proto__`/`constructor`/`prototype` 键名；流式生成未闭合时显示占位卡片，闭合后若 JSON 非法则自动退化为普通代码块。

### 2. 智能技能激活（`always` / `on-demand`）与非敏感设置项注入

- **常驻 vs 按需激活**：
  - `activation: "always"`（或省略）：在每个新会话首轮注入 `<project_rules>`，受单轮 6,000 字符总预算限制；插件库快照会通过 `ruleBudget`（`activeAlwaysChars` / `activeOnDemandCount` / `maxTotalChars` / `truncatedPluginIds`）与每项插件的 `ruleCharCount` / `hasOnDemandSkills` 实时展示预算占用。
  - `activation: "on-demand"`：**平时零常驻消耗**；当用户消息命中 `keywords`（大小写不敏感）、显式 `/trigger`（`slashTriggers`）或点击 `/` 菜单展开本插件斜杠指令模板时，优先于常驻规则进入本轮提示词（已恢复的原生会话也会通过 `<active_skills>` 按需补充）。未触发的按需插件不会泄露任何规则文本或偏好设置页脚。
- **匹配顺序**为显式指令、关键词、常驻规则。多条指令按输入顺序处理。用户自定义的同名指令优先，修改过模板的宿主指令也视为自定义指令。保留默认模板的 `/diff` 可激活声明了 `diff` 的审查规则。
- **模板匹配**取消息开头最长的完整宿主或插件模板，支持替换过 `{{first}}`、`{{second}}` 的模型名。模板正文和已识别的指令不参与关键词匹配。用户追加的文字仍可触发其他技能。发送前改写正文可能使其退回普通文本匹配。
- **排除与引用**适用于“别动状态机和单元测试”“不要用 /debug”等相邻短语，后文的肯定请求单独匹配。文档中引用指令时请用反引号。行内代码与围栏代码中的斜杠指令不会激活技能，报错正文仍可匹配关键词。路径片段、单纯查版本和部分命令示例会被忽略。
- **非敏感偏好注入**：当启用插件在 `settingsSchema` 中定义了 **非敏感配置项**（`type` 为 `boolean` / `select` / `string` / `number`）时，`PluginService.getActiveRuleBlocks` 会自动把当前生效的配置（含 `defaultValue` 或用户保存值，`boolean` 格式化为 `开启`/`关闭`，`select` 附带选项标签）附加到对应规则之后，用户在插件库修改配置后立即对下一轮对话生效。

> **安全红线**：`type: "secret"` 字段**永远不会**被注入到任何规则块或模型提示词中，仅保存在 `0600` 权限的本地 `state.json` 供主进程 MCP/外部桥接器按需读取。

---

## 六、安全边界

- **声明式扫描与重名目录防护**：扫描目录时只做有界 JSON 解析与 schema 校验，绝不执行 `eval` / `require` / 任意脚本；同作用域内若已有其他目录声明了相同 `manifest.id`，新建、导入或从市场安装时会直接拒绝，避免产生重名冲突。
- **一键创建与导入隔离**：通过 `pluginsCreateLocal`（`orchestrator:plugins-create-local`）创建本地自定义技能时，强制校验工作区授权、清单合法性、安全相对路径与文件大小上限，禁止资源文件覆盖 `orchestrator.plugin.json`，并通过临时 staging 目录原子替换落盘；本地目录导入拒绝所有符号链接、单文件 > 1 MiB、总大小 > 5 MiB 与超深嵌套；卸载与打开目录严格限制在受管全局/工作区插件目录内。
- **密钥保护**：`settingsSchema` 中 `type: "secret"` 的字段不允许在清单中设置默认值，配置后仅写入 `0600` 权限的 `state.json`，卸载全部作用域后自动清理。
