import { defineSkill } from "./defineSkill";

export const RUNTIME_SKILLS = [
  defineSkill({
    id: "node-service-engineer",
    name: "Node.js 运行时",
    category: "architecture",
    description: "定位事件循环阻塞、流背压和进程退出问题。",
    tags: ["nodejs", "backend", "streams", "event-loop", "graceful-shutdown"],
    keywords: [
      "node performance", "node stream", "node.js stream", "node.js 性能", "node.js 事件循环",
      "node 事件循环", "backpressure", "sigterm", "流背压", "优雅停机",
      "同步阻塞", "流式背压", "事件循环阻塞",
    ],
    commands: [
      ["node-perf", "定位 Node.js 阻塞", "采样事件循环，区分同步 I/O、计算、序列化和垃圾回收开销"],
      ["stream-audit", "检查流与背压", "核对读写背压、错误传递、缓冲上限和取消后的资源释放"],
      ["graceful-shutdown", "验证优雅停机", "检查收到退出信号后停止接单、处理在途请求和超时清理的顺序"],
    ],
    rules: [
      "核对实际 Node 版本。用相同输入对比事件循环延迟、吞吐和峰值内存，区分同步 I/O、序列化和计算。",
      "流式读写遵守背压，限制半包和缓冲，覆盖断流、解码和取消。关停时停止接收、限时排空、释放连接和句柄，验证重复信号不会重复提交。",
    ],
  }),
  defineSkill({
    id: "security-threat-modeler",
    name: "威胁建模与权限检查",
    category: "review",
    description: "追踪不可信输入，检查服务端校验及授权范围。",
    tags: ["security", "threat-modeling", "stride", "ssrf", "authz", "defense"],
    keywords: [
      "stride", "ssrf", "idor", "authz", "owasp",
      "threat model", "威胁建模", "越权漏洞", "信任边界", "安全审计",
    ],
    settingsSchema: [
      {
        key: "THREAT_FRAMEWORK", label: "威胁建模报告结构", type: "select",
        options: [
          { value: "stride", label: "按 STRIDE 分类" },
          { value: "owasp", label: "映射到 OWASP 风险类别" },
          { value: "attack-tree", label: "按关键资产整理威胁树" },
        ],
      },
    ],
    commands: [
      ["threat-model", "绘制信任边界", "用 flowchart 标明资产与信任边界，按影响列出防护和验证方法"],
      ["ssrf-check", "检查外链访问", "核对服务端 URL 校验、解析与重定向时的访问限制"],
      ["authz-review", "检查对象权限", "逐项核对身份、对象归属和拒绝路径，覆盖批量及异步操作"],
    ],
    rules: [
      "先列出实际数据类别、信任边界、调用方和敏感操作。对照代码确认身份、租户、资源归属及拒绝路径，含批处理和异步任务。",
      "检查外部请求的目标约束与跳转处理。每项注明影响、已验证的防护、修复位置和最小回归用例。不要把假设写成已证实的问题。",
    ],
  }),
  defineSkill({
    id: "multi-agent-orchestrator",
    name: "多模型协作与结论汇总",
    category: "workflow",
    description: "分开方案提出与独立验证，按证据解决分歧。",
    tags: ["multi-agent", "debate", "red-team", "synthesis", "orchestration"],
    keywords: [
      "multi-agent", "red team", "红队", "群聊辩论", "交叉审查",
      "收敛决议", "多模型协作", "多模型对比",
    ],
    commands: [
      ["red-team", "复核方案假设", "{{first}} 列出方案和假设，请 {{second}} 用反例独立复核并提出简化建议"],
      ["synth-report", "汇总结论", "核对各方证据，区分共识与分歧，列出待验证项"],
    ],
    rules: [
      "根据真实可用的模型和权限分配工作。并行改动隔离写入范围，明确负责整合的人。需要独立只读对比时使用应用的 /compare。",
      "让评审方给出会推翻结论的反例或更简单方案。以代码和测试重新核实分歧。明确未收到的结果，不替其他模型编造结论。",
    ],
  }),
  defineSkill({
    id: "llm-eval-prompt-engineer",
    name: "模型评测与结构化输出",
    category: "workflow",
    description: "用固定样本比较提示词、检索和结构化输出的质量。",
    tags: ["llm", "evals", "prompt", "rag", "structured-output", "security"],
    keywords: [
      "llm eval", "prompt eval", "rag eval", "eval rubric", "structured output",
      "golden dataset", "评测集", "提示词评测", "结构化输出", "检索增强",
      "模型评测", "prompt 评测",
    ],
    settingsSchema: [
      {
        key: "EVAL_JUDGE_STRATEGY", label: "评测判定方式", type: "select",
        options: [
          { value: "deterministic", label: "使用可重复执行的断言" },
          { value: "hybrid", label: "结合断言和校准后的评分" },
          { value: "rubric-judge", label: "对开放式答案按评分标准逐项打分" },
        ],
      },
    ],
    commands: [
      ["prompt-eval", "评测提示词", "用固定样本比较提示词版本的成功率、延迟与用量，列出退化案例"],
      ["rag-audit", "排查检索与引用", "逐条核对召回片段和回答依据，区分检索遗漏与生成错误"],
      ["structured-output", "验证结构化输出", "定义 JSON Schema，验证缺失字段、解析失败和重试上限"],
    ],
    rules: [
      "固定样本、预期结果、模型版本和预算。区分开发集与留出集，覆盖常见、边界、拒绝和工具失败。能自动判断的条件优先使用明确断言。",
      "同题比较基线与改动，记录错误实例、通过率分母、重试、延迟和用量。检索漏召与引用不实分开归因。只有方案时不要声称得到实测收益。",
    ],
  }),
  defineSkill({
    id: "observability-sre-coach",
    name: "可观测性与故障复盘",
    category: "release",
    description: "定义告警信号，重建故障时间线并制定可验收的改进项。",
    tags: ["sre", "observability", "slo", "otel", "postmortem", "logging"],
    keywords: [
      "slo", "sli", "opentelemetry", "otel", "postmortem",
      "prometheus", "可观测性", "故障复盘", "告警降噪",
    ],
    commands: [
      ["slo-design", "制定服务目标", "按关键操作定义 SLI、SLO、错误预算和告警阈值"],
      ["postmortem", "编写故障复盘", "按时间线核对影响、根因、发现延迟和可验证的改进项"],
      ["log-audit", "检查日志链路", "按 traceId 追踪一次请求，找出缺失记录、重复日志和高基数标签"],
    ],
    rules: [
      "从用户影响确定统计窗口、样本范围与服务指标。日志和追踪用关联标识串联，控制敏感字段和标签基数。",
      "复盘区分事实、假设与未知，按时间梳理触发、发现、缓解和恢复。分别检查预防、检测、恢复缺口，每个行动项写明验收标准，负责人或期限未知时标待定。",
    ],
  }),
  defineSkill({
    id: "cloud-cost-finops-auditor",
    name: "云成本与模型用量",
    category: "release",
    description: "核对用量、缓存和成本估算的计算依据。",
    tags: ["finops", "cloud-cost", "llm-cost", "caching", "autoscaling", "optimization"],
    keywords: [
      "finops", "cloud cost", "token cost", "prompt caching", "autoscaling",
      "egress", "成本治理", "降本增效", "资源缩容",
    ],
    commands: [
      ["cost-audit", "分析成本来源", "按成功任务核算资源与 Token 消耗，定位重复计费和闲置成本"],
      ["cache-strategy", "评估缓存收益", "按命中率和失效成本估算收益，验证过期数据与并发回源风险"],
      ["rightsize-plan", "调整资源配额", "按负载峰值估算缩容空间，列出监测指标和恢复条件"],
    ],
    rules: [
      "确认样本时段、单位和数据来源，区分累计值与单轮增量、输入与缓存命中、真实账单与本地权重估算。缺少单价时只报告用量。",
      "按成功任务计算单位成本，比较高分位延迟和错误率。明确估算假设与收益区间，任何资源变更先列出回滚条件。",
    ],
  }),
  defineSkill({
    id: "api-sdk-client-designer",
    name: "API 客户端与第三方对接",
    category: "architecture",
    description: "设计请求、分页、重试和外部服务失败时的行为。",
    tags: ["sdk", "client", "typescript", "python", "streaming", "pagination"],
    keywords: [
      "sdk design", "typed client", "async iterator", "auto pagination", "client library",
      "客户端sdk", "流式迭代", "分页封装", "第三方对接", "sdk 客户端",
    ],
    commands: [
      ["sdk-design", "定义 SDK 接口", "用调用示例说明初始化、请求配置、超时、幂等和错误处理"],
      ["typed-client", "实现流式客户端", "用 Fetch 实现类型安全的异步迭代，验证取消、超时和资源释放"],
      ["pagination-api", "实现自动分页", "保留单页接口，用异步迭代验证游标重复、空页和中途取消"],
    ],
    rules: [
      "先查上游契约、限额和同步延迟要求，比较轮询与回调。隔离外部数据格式，区分鉴权、限流、网络、解析和业务错误。",
      "总期限覆盖重试，仅重试可安全重复的请求。处理取消、重复游标、部分结果和流关闭。在本地替身或授权测试环境验证契约。",
    ],
  }),
  defineSkill({
    id: "incident-warroom-commander",
    name: "线上故障响应",
    category: "workflow",
    description: "从已知影响和最近变更制定止损、恢复与沟通方案。",
    tags: ["incident", "warroom", "triage", "rollback", "status-update", "flowchart"],
    keywords: [
      "production incident", "warroom", "sev1", "emergency rollback", "status page",
      "blast radius", "线上故障", "应急止血", "故障分诊", "事故通报",
    ],
    settingsSchema: [
      {
        key: "STATUS_UPDATE_AUDIENCE", label: "故障通报草稿受众", type: "select",
        options: [
          { value: "internal-eng", label: "内部值班人员，附关键指标和分工" },
          { value: "external-status", label: "客户状态页，说明影响和恢复进度" },
          { value: "mixed", label: "分别起草内部和客户通报" },
        ],
      },
    ],
    commands: [
      ["triage-now", "故障分诊", "核对最近变更和影响范围，按优先级列出只读排查与可逆处置方案"],
      ["mitigate-plan", "恢复方案", "比较回滚和降级的风险，列出执行前提、恢复指标和停止条件"],
      ["status-update", "状态通报", "根据已核实的影响和处理进展起草受众适用的通报，标明待确认项"],
    ],
    rules: [
      "先记录受影响用户、发生时间、范围和证据。分清事实与推断，优先只读排查。紧急情况先给可逆选项，避免等待完整根因。",
      "写明变更授权、停止条件、恢复指标和回退步骤。通报只包含已核实事实、影响、正在采取的措施和下次更新时间，不擅自外发。",
    ],
  }),
  defineSkill({
    id: "ai-workflow-architect",
    name: "Agent 工作流设计",
    category: "workflow",
    description: "设计可取消、可恢复、能验证结果的工具调用流程。",
    tags: ["ai-workflow", "agentic", "human-in-the-loop", "ask-user", "compare", "flowchart"],
    keywords: [
      "agentic workflow", "llm routing", "orchestrator worker", "ai latency budget", "hallucination guard",
      "approval gate", "智能体工作流", "大模型编排", "人工审批", "幻觉防护",
      "agent 工作流", "任务编排", "harness 设计",
    ],
    commands: [
      ["agent-workflow", "编排 Agent 任务", "从单步基线出发，明确每步权限、预算、验收、停止和恢复条件"],
      ["eval-rubric", "制定任务验收标准", "为每个交付物列出通过条件、阻断项和可复现的失败样例"],
      ["human-loop", "安排人工接管", "依据已有授权标出人工决策点，说明拒绝和中断后的恢复方式"],
    ],
    rules: [
      "以单步流程为基线，只有独立子任务或复核需求才拆分。每步写清输入、工具权限、交付物和成功条件。",
      "给出总时间与用量上限、取消传播、重试条件和接管点。跨会话恢复先校验任务与已完成动作，避免重放写入。用超时、拒绝和部分成功验证最终状态。",
    ],
  }),
  defineSkill({
    id: "cryptography-secrets-kms-pro",
    name: "密钥管理与轮换",
    category: "review",
    description: "检查密钥存储、轮换流程和迁移兼容性。",
    tags: ["cryptography", "aes-gcm", "argon2id", "envelope-encryption", "key-rotation", "csprng"],
    keywords: [
      "aes-gcm", "argon2id", "envelope encryption", "timingsafeequal", "key rotation",
      "csprng", "信封加密", "密钥轮换", "密码哈希", "常量时间比较",
    ],
    commands: [
      ["crypto-audit", "检查密码库用法", "核对加密库、随机数、参数复用、密码哈希与错误处理"],
      ["secret-rotate", "演练密钥轮换", "用测试密钥验证新旧版本并存、切换、撤销与回退"],
      ["envelope-enc", "规划信封加密", "明确主密钥和数据密钥的职责，核对字段绑定、轮换和迁移"],
    ],
    rules: [
      "先画出密钥生命周期和读写边界。使用项目批准的成熟库，区分认证、口令存储和可逆加密，核查版本标识、随机数来源和错误处理。",
      "用合成数据演练新写旧读、撤销与失败恢复。报告不包含密钥、明文或可复用凭据。未经授权不要操作真实密钥。",
    ],
  }),
];
