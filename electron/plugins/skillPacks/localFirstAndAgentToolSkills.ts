import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const LOCAL_FIRST_AND_AGENT_TOOL_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "local-first-offline-sync",
      name: "Local-First 离线同步与本地存储架构师",
      version: "1.0.0",
      description:
        "专注 Local-First 架构设计、IndexedDB / SQLite / OPFS 配额与持久化防驱逐、幂等离线变更队列、多标签页互斥及冲突合并策略。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["local-first", "offline", "indexeddb", "opfs", "sync", "crdt"],
      settingsSchema: [
        {
          key: "LOCAL_STORAGE_ENGINE",
          label: "本地主存储引擎",
          type: "select",
          description: "控制离线读写、事务边界与存储配额诊断的默认技术栈侧重",
          defaultValue: "indexeddb",
          options: [
            { value: "indexeddb", label: "IndexedDB（浏览器通用结构化存储）" },
            { value: "sqlite-opfs", label: "SQLite Wasm + OPFS（高频复杂查询）" },
            { value: "electron-sqlite", label: "Electron 本地 SQLite / 文件存储" },
          ],
        },
        {
          key: "CONFLICT_RESOLUTION_MODE",
          label: "默认同步冲突合并策略",
          type: "select",
          description: "针对离线并发修改给出一致且可解释的冲突解决默认建议",
          defaultValue: "field-lww",
          options: [
            { value: "field-lww", label: "字段级 LWW / HLC（业务表单推荐）" },
            { value: "crdt", label: "CRDT 自动无冲突合并（协同编辑）" },
            { value: "server-rebase", label: "服务端 Rebase + 人工兜底（高合规）" },
          ],
        },
        {
          key: "REQUIRE_IDEMPOTENT_MUTATION_QUEUE",
          label: "强制离线写队列幂等键与崩溃恢复",
          type: "boolean",
          description: "所有离线变更必须携带客户端唯一 opId，防止弱网重放导致重复扣减或脏写",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "offline-design",
            label: "Local-First 离线优先架构与冲突收敛设计",
            description: "设计本地真源、乐观更新、增量拉取游标与多端冲突合并边界",
            template:
              "请为以下业务模块设计可靠、可演进的 **Local-First 离线优先架构**：\n1. **本地状态与同步边界**：哪些数据离线可读可写、哪些强一致操作（如支付/扣库存）必须显式在线门禁\n2. **增量同步协议**：基于逻辑时钟 / 单调游标的 pull/push 流程与断网恢复策略\n3. **冲突解决与多标签页协同**：字段级合并/CRDT 选型及 Web Locks / BroadcastChannel 防竞争方案\n目标业务与约束：\n",
          },
          {
            trigger: "indexeddb-audit",
            label: "IndexedDB / OPFS 存储配额、事务与迁移审计",
            description: "排查版本升级阻塞、静默配额驱逐、大对象卡顿与多标签页锁冲突",
            template:
              "请深度审计以下客户端本地存储（IndexedDB / SQLite / OPFS）实现：\n1. **持久性与配额风险**：`navigator.storage.persist()`、`QuotaExceededError` 优雅降级与 LRU 清理策略\n2. **事务与版本迁移安全**：`onblocked`/`onversionchange` 处理、游标批处理与避免在事务内 `await` 异步网络请求\n3. **索引与主线程性能**：复合索引设计、大附件分离存储与后台 Worker 卸载建议\n待审计代码：\n",
          },
          {
            trigger: "sync-queue",
            label: "离线变更队列、重试退避与死信恢复审查",
            description: "审查本地 Outbox 队列的顺序保证、幂等键、依赖压缩与冲突回滚体验",
            template:
              "请审查并重构以下离线变更队列（Sync Outbox Queue）逻辑：\n1. **幂等与顺序性**：每条变更的 client `opId`、因果依赖、同一实体连续编辑的合并（coalescing）\n2. **重试与死信隔离**：区分可重试网络错误与永久业务校验失败（4xx），避免单条毒消息堵死整条队列\n3. **UI 诚实反馈**：清晰区分「仅本地已保存」「同步中」「需解决冲突」状态，并提供安全重试或放弃入口\n待审查队列代码：\n",
          },
        ],
        skills: [
          {
            id: "local-first-offline-sync-rules",
            name: "Local-First 离线同步与本地存储工程准则",
            description: "本地存储配额与防驱逐、IndexedDB 事务陷阱、幂等离线 Outbox 队列与冲突合并规范",
            file: "rules/local-first-offline-sync.md",
            activation: "on-demand",
            keywords: [
              "local-first",
              "offline sync",
              "indexeddb",
              "opfs",
              "offline crdt",
              "outbox queue",
              "离线同步",
              "本地存储",
              "离线优先",
              "冲突合并",
            ],
            slashTriggers: ["offline-design", "indexeddb-audit", "sync-queue"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/local-first-offline-sync.md",
        content: [
          "# Local-First 离线同步与本地存储工程准则",
          "",
          "## 1. 本地存储可靠性与配额防线",
          "- **永远不要假设浏览器存储永不被回收**：关键离线应用须评估 `navigator.storage.estimate()` 与 `persist()`，并在捕获 `QuotaExceededError` 时给出可恢复的缓存淘汰或提示，而非静默丢弃用户草稿。",
          "- **IndexedDB 事务黄金铁律**：绝不在活跃 IDB 事务回调内 `await` 网络请求、定时器或非 IDB Promise（微任务切换会导致事务自动提交并抛出 `TransactionInactiveError`）。",
          "- **多标签页版本与写互斥**：必须处理 `onversionchange`（优雅关闭旧连接）与 `onblocked`，使用 `navigator.locks`（Web Locks）协调单一同步主标签页，通过 `BroadcastChannel` 同步状态变更。",
          "",
          "## 2. 幂等离线写队列（Sync Outbox）",
          "- 开启「强制离线写队列幂等键与崩溃恢复」时，每条离线变更必须先落盘本地持久化队列再触发网络发送，并携带客户端生成的唯一 `opId` 与实体基线版本号。",
          "- **防毒消息队头阻塞**：区分临时故障（断网/5xx/429，走指数退避 + Jitter）与永久失败（400/403/409，移入冲突或死信区并通知 UI），禁止一条脏操作永久卡死后续同步。",
          "- 支持对同一实体的高频连续编辑做队列合并（Coalescing），减少弱网恢复后的流量风暴。",
          "",
          "## 3. 冲突收敛与诚实同步 UX",
          "- **绝不静默覆盖他人或本机离线心血**：明确采用字段级 LWW/HLC、CRDT 或服务端 Rebase；无法自动合并时保留冲突副本让用户对比选择。",
          "- UI 层必须诚实呈现三种同步态：**已落本地待同步 / 正在同步 / 同步失败需处理**，避免让用户误以为关闭浏览器或换设备后数据已上云。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "ai-agent-tool-designer",
      name: "AI Agent 工具与 MCP 契约安全设计师",
      version: "1.0.0",
      description:
        "专攻 LLM Tool Calling 与 MCP Server 工具 Schema 设计：最小高信噪比参数、Fail-Closed 校验、输出裁剪分页、高危审批门禁与间接提示词注入防御。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["agent", "mcp", "tool-calling", "json-schema", "prompt-injection", "safety"],
      settingsSchema: [
        {
          key: "TOOL_OUTPUT_BOUND_STRATEGY",
          label: "工具返回值上下文裁剪策略",
          type: "select",
          description: "防止工具返回超大列表或日志撑爆 Agent 上下文窗口的默认策略",
          defaultValue: "paginate-and-summarize",
          options: [
            { value: "paginate-and-summarize", label: "强制上限 + 游标分页 + 截断摘要提示（推荐）" },
            { value: "strict-truncation", label: "硬截断字符上限 + 落盘文件路径引用" },
          ],
        },
        {
          key: "REQUIRE_APPROVAL_FOR_MUTATIONS",
          label: "高危/外发类工具强制人工确认门禁",
          type: "boolean",
          description: "涉及删除、资金、外发消息或修改生产配置的工具必须拆分 dry-run 与人工确认",
          defaultValue: true,
        },
        {
          key: "ENFORCE_UNTRUSTED_DATA_FENCING",
          label: "对外部抓取内容启用防提示词注入隔离标记",
          type: "boolean",
          description: "工具返回的网页、工单、邮件等外部不可信文本必须显式标注为数据而非指令",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "tool-schema",
            label: "LLM 工具 Schema 精炼与 Fail-Closed 校验设计",
            description: "评审工具命名、参数粒度、枚举约束、错误信息自修复引导与输出上限控制",
            template:
              "请按生产级 AI Agent 工具工程标准审查/设计以下 Tool Schema：\n1. **意图清晰与参数最小化**：去掉冗余参数，用强枚举/默认值与明确边界说明减少模型幻觉调用\n2. **Fail-Closed 运行时校验**：后端必须用 Zod/JSON Schema 二次校验路径、权限与范围，返回**可引导模型自修复**的结构化错误\n3. **上下文预算保护**：为返回结果设计字段投影、条数上限与游标分页，避免单次调用灌入数万 token\n待设计/审查的工具定义：\n",
          },
          {
            trigger: "mcp-design",
            label: "MCP Server 工具/资源拆分与权限最小化设计",
            description: "规划 MCP Tools vs Resources、只读优先、凭据隔离与幂等副作用边界",
            template:
              "请为以下能力设计结构清晰、安全可控的 **MCP Server 契约**：\n1. **Tools / Resources / Prompts 合理划分**：只读查询与有副作用写操作严格分离\n2. **零硬编码凭据与最小权限**：凭据仅经环境变量注入且按最小 Scope 授权，返回内容自动脱敏密钥与内部路径\n3. **错误模型与可观测性**：区分可重试故障与权限/参数拒绝，输出带 `isError` 的精炼诊断信息\n目标集成系统与场景：\n",
          },
          {
            trigger: "agent-guard",
            label: "Agent 工具链安全审计与间接提示词注入防御",
            description: "排查越权调用、SSRF/路径穿越、间接注入劫持工具执行与缺少人工审批的高危链路",
            template:
              "请对以下 AI Agent 工具集与执行循环执行**对抗式安全审计**：\n1. **间接提示词注入（Indirect Prompt Injection）路径**：外部网页/文档/邮件中的恶意指令能否诱导 Agent 调用高危写工具或外泄数据\n2. **执行边界与沙箱**：文件路径规范化、命令注入防护、SSRF 内网拦截与单轮工具调用预算上限\n3. **人工确认门禁（Human-in-the-Loop）**：为不可逆或外发类动作补齐预览 + 显式审批流程\n待审计工具链代码：\n",
          },
        ],
        skills: [
          {
            id: "ai-agent-tool-designer-rules",
            name: "AI Agent 工具契约与 MCP 安全工程准则",
            description: "高信噪比 Tool Schema、Fail-Closed 校验、输出上下文截断分页、人工审批门禁与间接注入防御",
            file: "rules/ai-agent-tool-designer.md",
            activation: "on-demand",
            keywords: [
              "tool schema",
              "mcp server",
              "function calling",
              "agent tool",
              "prompt injection",
              "human in the loop",
              "工具设计",
              "智能体工具",
              "提示词注入",
              "工具权限",
            ],
            slashTriggers: ["tool-schema", "mcp-design", "agent-guard"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/ai-agent-tool-designer.md",
        content: [
          "# AI Agent 工具契约与 MCP 安全工程准则",
          "",
          "## 1. 为模型而设计的高信噪比 Schema",
          "- **按业务意图聚合而非 1:1 暴露底层 CRUD**：合并高耦合微调步骤，减少模型来回往返；工具名与参数描述明确写出“何时用、何时不用、格式示例与合法范围”。",
          "- **永远不信任模型传参（Fail-Closed）**：LLM 随时可能生成越界路径、非法枚举或伪造 ID；服务端必须独立做 Schema 校验、路径 containment（防 `..`/符号链接逃逸）与鉴权校验。",
          "- **可自修复的错误消息**：校验失败时不要只抛 `Invalid input`，而要精炼返回具体违规字段与合法取值样例，让模型一次修正成功。",
          "",
          "## 2. 有界输出与上下文窗口保护",
          "- 任何列表查询、日志读取或搜索工具**必须硬性限制返回体积**（条数上限 + 字符预算 + 游标 `nextCursor`），超限时附带清晰的「已截断，请缩小过滤条件或传入游标」提示。",
          "- 只返回下游决策真正需要的字段（剥离冗长 HTML、二进制 Base64、内部调试噪声），保护上下文信噪比与推理质量。",
          "",
          "## 3. 高危审批门禁与间接提示词注入防线",
          "- 开启「高危/外发类工具强制人工确认门禁」时，涉及删除数据、执行生产变更、发送外部消息/邮件或访问敏感凭据的工具，必须支持 `dryRun` 预览并经人工显式确认方可执行。",
          "- 开启「对外部抓取内容启用防提示词注入隔离标记」时，将外部网页、Issue、邮件或用户附件视为**不可信数据**并显式隔离；同时对单次会话的工具调用次数、并发度与耗时设硬上限，杜绝死循环与数据外泄。",
        ].join("\n"),
      },
    ],
  },
];
