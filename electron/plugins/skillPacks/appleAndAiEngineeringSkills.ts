import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const APPLE_AND_AI_ENGINEERING_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "swift-ios-craftsman",
      name: "Swift 6 与 SwiftUI / iOS 工匠",
      version: "1.0.0",
      description:
        "深耕 SwiftUI 状态归属与视图标识稳定性、Swift 6 严格并发（Sendable / Actor 隔离）以及 Instruments 滚屏掉帧与内存治理。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["swift", "swiftui", "ios", "concurrency", "instruments", "mobile"],
      settingsSchema: [
        {
          key: "IOS_MIN_DEPLOYMENT",
          label: "最低 iOS 部署版本",
          type: "select",
          description: "决定是否优先采用 Observation (@Observable)、NavigationStack 与现代 SwiftUI API",
          defaultValue: "ios17",
          options: [
            { value: "ios16", label: "iOS 16+（兼容 ObservableObject）" },
            { value: "ios17", label: "iOS 17+（推荐：@Observable）" },
            { value: "ios18", label: "iOS 18+（最新特性优先）" },
          ],
        },
        {
          key: "SWIFT6_STRICT_CONCURRENCY",
          label: "按 Swift 6 严格并发模式审查",
          type: "boolean",
          description: "严查跨隔离域 Sendable 契约、@MainActor 边界与 Actor 重入竞态，禁止滥用 @unchecked Sendable",
          defaultValue: true,
        },
        {
          key: "TARGET_FRAME_RATE",
          label: "滚动流畅度目标帧率",
          type: "select",
          description: "按目标刷新率（16.6ms / 8.3ms 帧预算）严格审视主线程耗时与离屏渲染",
          defaultValue: "120hz",
          options: [
            { value: "60hz", label: "60fps（16.6ms 帧预算）" },
            { value: "120hz", label: "ProMotion 120fps（8.3ms 帧预算）" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "swiftui-review",
            label: "SwiftUI 状态归属与视图标识审查",
            description: "排查 @State/@Observable 误用、unstable ForEach ID、body 重计算与导航状态泄漏",
            template:
              "请审查以下 SwiftUI 视图与状态模型代码，按优先级指出问题与最小修复方案：\n1. 状态所有权是否正确（`@State` / `@Observable` / `@Bindable` / `@ObservedObject` 生命周期与重复初始化陷阱）\n2. 视图身份稳定性（`ForEach` 是否误用下标或每次重建的 `UUID()`、条件分支 `AnyView` 破坏 diff 与动画）\n3. `body` 内是否存在重型对象创建、同步格式化/排序或 `.task` 取消处理缺失\n目标代码：\n",
          },
          {
            trigger: "ios-perf",
            label: "iOS 滚屏掉帧与 Instruments 性能诊断",
            description: "定位主线程卡顿、大图主线程解码、过度布局重算、内存峰值与离屏渲染",
            template:
              "请对以下 iOS / SwiftUI 页面执行流畅度与内存性能诊断：\n1. 排查列表滚动热路径中的同步图片解码、未下采样原图、非懒加载容器（`VStack` vs `LazyVStack`）与高频无效重绘\n2. 识别主线程磁盘/JSON/CoreData 阻塞、隐式动画叠加与离屏渲染（过度 `shadow`/`mask`/`blur`）\n3. 给出对应的 Instruments 采样验证路径（Time Profiler / SwiftUI / Animation Hitches / Allocations）\n目标模块：\n",
          },
          {
            trigger: "swift-concurrency",
            label: "Swift 6 严格并发与 Actor 隔离审计",
            description: "核查 Sendable 完备性、@MainActor 归属、Actor 重入竞态与结构化 Task 取消",
            template:
              "请按 Swift 6 严格并发规范审计以下异步与并发代码：\n- 检查跨隔离域传递的数据是否满足真实 `Sendable` 契约，拦截掩耳盗铃式的 `@unchecked Sendable` / `nonisolated(unsafe)`\n- 排查 `actor` 在 `await` 挂起点后的重入状态失效（reentrancy bug）与 `Task.detached` 失去取消/优先级继承的问题\n- 核查长生命周期 `AsyncStream` / `Task` 在视图消失或对象释放时是否正确取消、有无强引用环\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "swift-ios-craftsman-rules",
            name: "Swift 6 严格并发、SwiftUI 状态与 iOS 流畅度准则",
            description: "SwiftUI 状态与身份稳定、Swift 6 Sendable/Actor 重入防护与 Instruments 帧预算清单",
            file: "rules/swift-ios-craftsman.md",
            activation: "on-demand",
            keywords: [
              "swift",
              "swiftui",
              "ios",
              "sendable",
              "mainactor",
              "instruments",
              "滚屏掉帧",
              "并发隔离",
              "视图状态",
              "内存分析",
            ],
            slashTriggers: ["swiftui-review", "ios-perf", "swift-concurrency"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/swift-ios-craftsman.md",
        content: [
          "# Swift 6 严格并发、SwiftUI 状态与 iOS 流畅度准则",
          "",
          "## 1. SwiftUI 状态所有权与视图标识（Identity）",
          "- **唯一数据源与所有权清晰**：iOS 17+ 优先采用 `@Observable` + `@State` 持有视图自有模型，子视图需要双向绑定时用 `@Bindable`；iOS 16 兼容场景下视图自建对象必须用 `@StateObject`（严禁在 `body` 或 `init` 中用 `@ObservedObject` 创建实例导致每次重绘重置状态）。",
          "- **保护结构化身份**：`ForEach` 必须使用稳定且唯一的领域 ID，严禁以数组下标（可增删列表）或渲染期临时 `UUID()` 作 `id`；避免无故包装 `AnyView` 或滥用动态 `.id(...)` 强制销毁重建整棵子树。",
          "- **保持 `body` 纯粹轻快**：绝不在 `body` 中执行网络/磁盘访问、正则编译、`DateFormatter` 初始化或大数组排序；副作用放入 `.task(id:)` 并随视图销毁自动取消。",
          "",
          "## 2. Swift 6 严格并发与 Actor 安全",
          "- 开启「按 Swift 6 严格并发模式审查」时，UI 模型与视图控制逻辑显式隔离在 `@MainActor`，后台重计算放入独立 `actor` 或 `nonisolated` 纯函数。",
          "- **警惕 Actor 重入（Reentrancy）**：在 `actor` 内跨越 `await` 后，先前检查的缓存或状态可能已被其他调用改写！必须采用“先登记 in-flight `Task` 再 `await`”等模式防重复请求与状态覆盖。",
          "- **结构化并发优先**：优先 `async let` 与 `withThrowingTaskGroup`；谨慎使用 `Task.detached`（会丢失优先级与取消传导）；长循环或流处理必须响应 `Task.checkCancellation()` 并防止 `self` 循环引用。",
          "- 严禁用 `@unchecked Sendable` 敷衍编译器报错，除非底层确实由显式锁保护并写清不变量。",
          "",
          "## 3. 帧预算与 Instruments 实证调优",
          "- 围绕目标刷新率（60fps 16.6ms / 120fps 8.3ms）治理滚动卡顿：长列表使用 `LazyVStack`/`List`、大图按目标展示尺寸异步下采样（`CGImageSourceCreateThumbnailAtIndex` / `preparingThumbnail`）后再上主线程展示。",
          "- 任何性能结论优先绑定 Instruments 工具验证（Animation Hitches、Time Profiler、SwiftUI View Body、Allocations/Leaks），拒绝凭直觉做无益的微调。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "llm-eval-prompt-engineer",
      name: "LLM 评测与 Prompt 工程专家",
      version: "1.0.0",
      description:
        "系统构建黄金评测集与量化 Rubric、审计 RAG 召回与引用忠实度、强化结构化输出 Schema 约束，并建立 Prompt 注入纵深防线。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["llm", "evals", "prompt", "rag", "structured-output", "security"],
      settingsSchema: [
        {
          key: "EVAL_JUDGE_STRATEGY",
          label: "默认评测判定方式",
          type: "select",
          description: "优先选择确定性代码断言还是混合 LLM-as-a-Judge 评分体系",
          defaultValue: "hybrid",
          options: [
            { value: "deterministic", label: "纯确定性断言优先（Schema/正则/执行验证）" },
            { value: "hybrid", label: "确定性断言 + 校准型 Judge 混合（推荐）" },
            { value: "rubric-judge", label: "细粒度 Rubric 裁判为主（开放生成任务）" },
          ],
        },
        {
          key: "SCOPE_WITH_ASK_USER",
          label: "评测目标模糊时先卡片对齐",
          type: "boolean",
          description: "设计 Prompt/Eval/RAG 方案前若质量维度、延迟或成本预算不明，先用 ask-user 卡片定界",
          defaultValue: true,
        },
        {
          key: "ENFORCE_INJECTION_DEFENSE",
          label: "强制核查 Prompt 注入与工具边界",
          type: "boolean",
          description: "凡接入不可信用户输入、检索文档或外部工具调用时，均检查指令隔离与越权防护",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "prompt-eval",
            label: "Prompt 评测 Rubric 与黄金数据集设计",
            description: "先定界质量/延迟/成本目标，构建覆盖常规、边界与对抗样本的离线 Eval 体系",
            template:
              "请为以下 LLM 功能/Prompt 设计严谨可复现的评测（Eval）体系（若核心成功标准、延迟/成本约束或失败容忍度尚不明确，先用 `ask-user` 交互式卡片提出 2–3 个定界问题）：\n1. 拆解可量化评测维度（优先确定性断言，再补细粒度 0/1 或 1–5 分 Rubric，杜绝模糊好坏评价）\n2. 设计 Golden Dataset 分层样本结构（高频核心 / 边界缺省 / 拒答场景 / 对抗注入）\n3. 给出版本回归对比门禁与 Prompt 迭代防退化流程\n目标场景：\n",
          },
          {
            trigger: "rag-audit",
            label: "RAG 检索召回与引用忠实度审计",
            description: "拆分检索阶段与生成阶段故障，治理切分失真、上下文污染与无依据幻觉",
            template:
              "请对以下 RAG（检索增强生成）链路执行端到端诊断与加固：\n1. **检索层**：评估文档切分（Chunking）边界、元数据过滤、混合检索（BM25 + Dense）与 Rerank 召回率（Recall@K）\n2. **生成层**：检查引用来源溯源（Grounding / Citation）、证据不足时的显式拒答机制与上下文截断优先级\n3. **安全层**：排查检索文档携带间接 Prompt 注入指令污染系统角色的风险\n链路描述或代码：\n",
          },
          {
            trigger: "structured-output",
            label: "结构化输出 Schema 与容错解析设计",
            description: "设计紧凑强约束 JSON Schema、字段描述与运行时校验/修复降级链路",
            template:
              "请为以下 LLM 结构化输出任务设计高通过率的 Schema 与解析防护：\n- 设计最小化、无歧义的 JSON Schema / Zod 契约（显式枚举、长度/数组上限、必填项与清晰字段说明）\n- 规避深度嵌套与模糊自由文本字段，需要推理时明确区分推理字段与最终决策字段\n- 给出运行时强校验、有限次修复重试（带具体错误反馈）及失败安全降级策略\n任务需求：\n",
          },
        ],
        skills: [
          {
            id: "llm-eval-prompt-engineer-rules",
            name: "LLM 评测、RAG 忠实度与 Prompt 安全工程准则",
            description: "ask-user 定界、黄金数据集与确定性 Eval、RAG 检索/生成解耦诊断与 Prompt 注入纵深防线",
            file: "rules/llm-eval-prompt-engineer.md",
            activation: "on-demand",
            keywords: [
              "llm eval",
              "prompt eval",
              "rag eval",
              "eval rubric",
              "structured output",
              "golden dataset",
              "评测集",
              "提示词评测",
              "结构化输出",
              "检索增强",
            ],
            slashTriggers: ["prompt-eval", "rag-audit", "structured-output"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/llm-eval-prompt-engineer.md",
        content: [
          "# LLM 评测、RAG 忠实度与 Prompt 安全工程准则",
          "",
          "## 1. 先定界再调 Prompt（`ask-user` 卡片驱动）",
          "- 开启「评测目标模糊时先卡片对齐」且业务成功指标、延迟预算、Token 成本或误报/漏报偏好不明确时，先输出 1 张 2–4 题的 `ask-user` 交互式提问卡片对齐边界，**绝不凭感觉盲改几句形容词**。",
          "- 涉及模型选型、检索方案或评测架构权衡时，善用 `compare` 卡片并排对比准确率、延迟与成本。",
          "",
          "## 2. 没有 Eval 就不算迭代（评测纪律）",
          "- **确定性优先**：凡能用 JSON Schema 校验、类型检查、单元测试、正则/关键字约束、工具调用参数匹配判定的指标，绝不用高方差 LLM 裁判替代。",
          "- **LLM-as-a-Judge 校准**：仅用于语义忠实度与风格等主观维度；必须采用二元/窄刻度具体 Rubric、附正反基准样例、要求先写判据再打分，并与人工标注抽样核对一致性。",
          "- **Golden Dataset 分层**：至少覆盖核心高频样本、模糊/缺信息需拒答样本、多语言/长文本边界样本与对抗注入样本；每次改 Prompt 跑全量回归，严防“修一处崩一片”。",
          "",
          "## 3. RAG 检索与生成解耦审计",
          "- 永远分开度量**检索质量**（Recall@K / MRR：正确证据进了上下文吗？）与**生成忠实度**（Faithfulness：回答的每个论断是否都有检索片段支撑？）。",
          "- 强制要求信息不足时诚实声明“依据不足”，严禁编造引用编号或静默脑补；chunk 切分保留章节标题上下文，避免断章取义。",
          "",
          "## 4. 结构化输出与 Prompt 注入纵深防线",
          "- 结构化输出严格走 Provider 原生 Structured Outputs / Schema 约束 + 应用层运行时强校验（如 Zod），并限定最大重试次数与明确失败回退。",
          "- 开启「强制核查 Prompt 注入与工具边界」时，坚持**指令与不可信数据严格隔离**：用户输入、网页与 RAG 检索文档一律视为不可信数据（加明确定界符并声明仅作数据解析）；高危工具调用必须在代码层执行参数白名单、对象级鉴权与人工确认，永不单靠 System Prompt 祈祷模型守规矩。",
        ].join("\n"),
      },
    ],
  },
];
