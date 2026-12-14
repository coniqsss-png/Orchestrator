import { defineSkill } from "./defineSkill";

export const RUNTIME_SKILLS = [
  defineSkill({
    id: "node-service-engineer",
    name: "Node.js 运行时",
    category: "architecture",
    description: "定位事件循环阻塞、流背压和进程退出问题。",
    tags: ["nodejs", "backend", "streams", "event-loop", "graceful-shutdown"],
    keywords: [
      "node.js", "nodejs", "node stream", "backpressure", "sigterm",
      "流背压", "优雅停机", "同步阻塞", "node 事件循环", "流式背压",
    ],
    settingsSchema: [
      {
        key: "NODE_RUNTIME_TARGET", label: "目标 Node.js 版本基线", type: "select",
        options: [
          { value: "node20", label: "Node.js 20 LTS" },
          { value: "node22", label: "Node.js 22 LTS（推荐）" },
          { value: "node18", label: "Node.js 18 兼容" },
        ],
      },
      { key: "SHUTDOWN_TIMEOUT_MS", label: "关停等待上限 (ms)", type: "number", defaultValue: 10000 },
    ],
    commands: [
      ["node-perf", "Node.js 事件循环与热路径诊断", "排查同步 I/O、CPU 密集阻塞、大 JSON 序列化、ReDoS 正则与 GC 压力"],
      ["stream-audit", "Stream 背压与缓冲安全审计", "核查 `.pipe()` 漏错处理、无背压 `write()`、无界内存累积与文件描述符泄漏"],
      ["graceful-shutdown", "优雅停机与信号排空设计", "设计 SIGTERM/SIGINT 处理：停接新流量、排空在途任务、关闭连接池与兜底退出"],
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
        key: "THREAT_FRAMEWORK", label: "威胁分析框架", type: "select", defaultValue: "stride",
        options: [
          { value: "stride", label: "STRIDE 六维威胁建模（推荐）" },
          { value: "owasp", label: "OWASP Top 10 / API Security 映射" },
          { value: "attack-tree", label: "关键资产攻击路径树" },
        ],
      },
    ],
    commands: [
      ["threat-model", "STRIDE 威胁建模与信任边界分析", "识别核心资产、绘制 flowchart 信任边界图，并按风险排布可执行纵深防御清单"],
      ["ssrf-check", "SSRF、重定向与外链请求安全审计", "排查用户可控 URL、内网回环/元数据地址访问、3xx 跳转绕过与 DNS 重绑定风险"],
      ["authz-review", "认证与对象级鉴权（AuthN / AuthZ）审查", "排查 IDOR 越权、默认放行、客户端角色信任与批处理/异步接口鉴权遗漏"],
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
    settingsSchema: [
      {
        key: "COLLAB_PROTOCOL", label: "默认多模型协作范式", type: "select", defaultValue: "build-redteam",
        options: [
          { value: "build-redteam", label: "构建 + 红队质疑（推荐）" },
          { value: "parallel-blind", label: "独立盲评 + 汇总收敛" },
          { value: "role-panel", label: "多角色专家评审团" },
        ],
      },
    ],
    commands: [
      ["red-team", "方案反例审查", "{{first}} 请先提出方案和关键假设，完成后请 {{second}} 独立检查反例、风险及更简单的替代方案"],
      ["synth-report", "汇总与决策", "核对已有回答和证据，给出共识、未决分歧、建议及验证步骤"],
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
        key: "EVAL_JUDGE_STRATEGY", label: "默认评测判定方式", type: "select", defaultValue: "hybrid",
        options: [
          { value: "deterministic", label: "纯确定性断言优先（Schema/正则/执行验证）" },
          { value: "hybrid", label: "确定性断言 + 校准型 Judge 混合（推荐）" },
          { value: "rubric-judge", label: "细粒度 Rubric 裁判为主（开放生成任务）" },
        ],
      },
    ],
    commands: [
      ["prompt-eval", "Prompt 评测 Rubric 与黄金数据集设计", "先定界质量/延迟/成本目标，构建覆盖常规、边界与对抗样本的离线 Eval 体系"],
      ["rag-audit", "RAG 检索召回与引用忠实度审计", "拆分检索阶段与生成阶段故障，治理切分失真、上下文污染与无依据幻觉"],
      ["structured-output", "结构化输出 Schema 与容错解析设计", "设计紧凑强约束 JSON Schema、字段描述与运行时校验/修复降级链路"],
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
    settingsSchema: [
      {
        key: "TELEMETRY_STACK", label: "主要可观测性体系", type: "select",
        options: [
          { value: "otel", label: "OpenTelemetry 标准体系（推荐）" },
          { value: "prom-grafana", label: "Prometheus + Grafana + Loki" },
          { value: "cloud-native", label: "云厂商托管（CloudWatch / Datadog / Sentry）" },
        ],
      },
    ],
    commands: [
      ["slo-design", "SLI/SLO 与错误预算告警设计", "按用户关键旅程定义 SLI/SLO、多窗口燃烧率告警与告警降噪治理方案"],
      ["postmortem", "无指责故障复盘与时间线报告", "输出含 flowchart 故障时间线、根因与促成因素、检测盲区及可追踪改进项的复盘文档"],
      ["log-audit", "结构化日志脱敏与 OTel 链路审计", "排查敏感信息泄露、高基数标签爆炸、缺失 traceId 关联与过度噪声日志"],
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
    settingsSchema: [
      {
        key: "FINOPS_FOCUS_AREA", label: "成本治理重点领域", type: "select", defaultValue: "fullstack",
        options: [
          { value: "fullstack", label: "云设施 + LLM Token 全栈 FinOps（推荐）" },
          { value: "llm-tokens", label: "聚焦 LLM Token / Prompt 缓存与路由降本" },
          { value: "cloud-infra", label: "聚焦云算力、数据库、跨区流量与存储治理" },
        ],
      },
    ],
    commands: [
      ["cost-audit", "云账单与 LLM Token 成本热点审计", "定位算力闲置、跨区流量、日志存储膨胀与 LLM 上下文重复计费的高杠杆优化项"],
      ["cache-strategy", "多级缓存与精准失活降本架构设计", "统筹 CDN/应用内存/Redis/语义缓存分层，计算命中率收益并规避脏读与击穿风险"],
      ["rightsize-plan", "资源规格校准、弹性缩容与生命周期治理", "制定数据库/容器 Rightsizing、非生产定时启停、弹性扩缩容与存储冷热分层计划"],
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
    settingsSchema: [
      {
        key: "SDK_TARGET_LANGUAGE", label: "主要 SDK 目标语言", type: "select",
        options: [
          { value: "typescript", label: "TypeScript / ESM（标准 Fetch，跨 Node/Edge/Browser）" },
          { value: "python", label: "Python 3.11+（同步 + Async 双客户端 + Pydantic）" },
          { value: "multi-lang", label: "多语言统一 OpenAPI 契约生成" },
        ],
      },
    ],
    commands: [
      ["sdk-design", "API SDK 人体工学与公共契约设计", "设计资源命名空间、初始化配置、单次请求覆写（超时/AbortSignal/幂等键）与错误层次"],
      ["typed-client", "强类型流式响应与原生 Fetch 客户端实现", "实现跨运行时流式 AsyncIterable、安全 Abort 释放、超时合成与零泄漏解析"],
      ["pagination-api", "强类型自动翻页（AsyncIterable）与游标封装", "同时提供单页元数据访问与 for-await 自动续页迭代器，防范死循环与并发漂移"],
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
        key: "STATUS_UPDATE_AUDIENCE", label: "故障通告默认受众", type: "select", defaultValue: "mixed",
        options: [
          { value: "internal-eng", label: "内部研发/值班频道（含指标与动作归属）" },
          { value: "external-status", label: "对外客户状态页（清晰克制、无内部细节）" },
          { value: "mixed", label: "同步产出内部指挥版 + 对外通告版（推荐）" },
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
    settingsSchema: [
      {
        key: "DEFAULT_FAILURE_FALLBACK", label: "AI 输出异常或超时时的默认兜底策略", type: "select", defaultValue: "graceful-deterministic",
        options: [
          { value: "graceful-deterministic", label: "有限重试 + 降级至确定性规则/清晰人工接管（推荐）" },
          { value: "strict-abort", label: "高合规场景立即 Fail-Closed 中止并提示人工处理" },
        ],
      },
    ],
    commands: [
      ["agent-workflow", "设计工作流", "按目标和约束列出最小可运行流程，明确工具权限、预算、停止与恢复条件"],
      ["eval-rubric", "制定验收标准", "给出可观察的成功条件、阻断项及故障样例，说明如何与基线对比"],
      ["human-loop", "人工接管", "按影响和已有授权标出需要人工决策的步骤，设计确认、拒绝和中断恢复"],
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
    settingsSchema: [
      {
        key: "PASSWORD_HASH_ALGORITHM", label: "用户密码哈希推荐算法", type: "select",
        options: [
          { value: "argon2id", label: "Argon2id（OWASP 首选）" },
          { value: "scrypt", label: "scrypt（Node.js 内置零外部依赖）" },
        ],
      },
    ],
    commands: [
      ["crypto-audit", "应用密码学实现、随机数与哈希安全深度审计", "揪出 AES-GCM IV 复用、ECB/无认证 CBC、Math.random、弱哈希与非恒定时间比较"],
      ["secret-rotate", "零停机密钥与凭据轮换方案设计", "设计签发/验签双密钥窗、带 kid/版本前缀密文与自动化轮换演练步骤"],
      ["envelope-enc", "数据库敏感字段信封加密（DEK / KEK）与盲索引设计", "设计主密钥托管、数据密钥信封封装、AAD 绑定防替换与可检索加密策略"],
    ],
    rules: [
      "先画出密钥生命周期和读写边界。使用项目批准的成熟库，区分认证、口令存储和可逆加密，核查版本标识、随机数来源和错误处理。",
      "用合成数据演练新写旧读、撤销与失败恢复。报告不包含密钥、明文或可复用凭据。未经授权不要操作真实密钥。",
    ],
  }),
];
