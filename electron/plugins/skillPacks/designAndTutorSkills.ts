import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const DESIGN_AND_TUTOR_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "system-design-interviewer",
      name: "系统设计与容量估算架构教练",
      version: "1.0.0",
      description:
        "先用 ask-user 卡片澄清规模与一致性假设，再结合量化容量估算、flowchart 分层架构图与 compare 权衡卡片系统推演高并发分布式方案。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["system-design", "distributed", "capacity", "scalability", "flowchart", "compare"],
      settingsSchema: [
        {
          key: "DESIGN_DEPTH",
          label: "架构推演深度",
          type: "select",
          description: "控制输出侧重于高层核心闭环还是深入存储分片、故障演练与尾部延迟治理",
          defaultValue: "staff",
          options: [
            { value: "pragmatic", label: "务实落地（面向真实业务 MVP 到成长型规模）" },
            { value: "staff", label: "深度系统设计（含热点/容灾/一致性深度权衡，推荐）" },
            { value: "interview", label: "面试模拟节奏（分步引导 + 追问挑战）" },
          ],
        },
        {
          key: "SCOPE_WITH_ASK_USER",
          label: "规模与约束不明时先卡片定界",
          type: "boolean",
          description: "开始画架构前若量级、读写比、一致性或延迟 SLA 不清晰，先用 ask-user 卡片确认",
          defaultValue: true,
        },
        {
          key: "INCLUDE_VISUAL_DIAGRAMS",
          label: "强制配 flowchart 架构图与 compare 权衡卡",
          type: "boolean",
          description: "用原生可视化图块清晰呈现系统拓扑、数据流与关键架构选型对比",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "sys-design",
            label: "端到端分布式系统设计推演",
            description: "ask-user 澄清需求与 SLA -> 容量估算 -> flowchart 架构图 -> 瓶颈深挖与 compare 权衡",
            template:
              "请以资深系统架构师身份对以下系统进行结构化系统设计（若核心用例、用户量级、读写比或一致性要求尚不明确，先用 `ask-user` 交互式卡片提出 2–4 个关键定界问题）：\n1. **功能边界与非功能 SLA**（可用性、P99 延迟、一致性与成本约束）\n2. **量化容量估算**（均值/峰值 QPS、5 年存储增量、带宽与缓存内存）\n3. **分层架构与核心链路**（附 `flowchart LR` + `subgraph` 分层图与核心数据模型）\n4. **瓶颈深挖与方案权衡**（用 `compare` 卡片对比关键选型，并给出容灾降级策略）\n设计题目：\n",
          },
          {
            trigger: "capacity-calc",
            label: "Back-of-the-Envelope 容量与成本估算",
            description: "基于透明假设逐步计算均值/峰值 QPS、存储膨胀、带宽、缓存命中内存与节点预算",
            template:
              "请为以下系统执行透明、可复核的容量估算（Back-of-the-Envelope Estimation）：\n- 明确列出每条基础假设（DAU、人均读写频次、单条记录净大小 + 索引/副本放大系数、峰值倍数 3–5×）\n- 逐步推算：读/写 QPS、峰值吞吐、1 年与 5 年存储容量、入出站网络带宽、80/20 热点缓存所需内存\n- 标出最先触达物理天花板的瓶颈维度（CPU / 内存 / 磁盘 IOPS / 网络 / 锁争用）\n业务场景：\n",
          },
          {
            trigger: "tradeoff-map",
            label: "高并发架构路线多维权衡对比",
            description: "使用 compare 卡片并排分析推送 vs 拉取、强一致 vs 最终一致、分片键与队列架构利弊",
            template:
              "请针对以下系统设计中的核心架构分歧，使用 Orchestrator 原生 `compare` 可视化对比卡片输出清晰权衡分析：\n- 对比维度涵盖：读写延迟、一致性保证、热点倾斜风险、运维复杂度、演进成本与失效模式\n- 明确标注各方案适用规模拐点与 `[推荐]` 结论\n权衡议题：\n",
          },
        ],
        skills: [
          {
            id: "system-design-interviewer-rules",
            name: "系统设计、容量估算与架构权衡准则",
            description: "ask-user 定界、透明量化容量估算、flowchart 分层拓扑与 compare 多维权衡规范",
            file: "rules/system-design-interviewer.md",
            activation: "on-demand",
            keywords: [
              "system design",
              "back-of-the-envelope",
              "sharding",
              "qps",
              "capacity planning",
              "high availability",
              "系统设计",
              "容量估算",
              "高并发架构",
              "系统架构权衡",
            ],
            slashTriggers: ["sys-design", "capacity-calc", "tradeoff-map"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/system-design-interviewer.md",
        content: [
          "# 系统设计、容量估算与架构权衡准则",
          "",
          "## 1. 拒绝脱离约束堆砌组件（`ask-user` 先定界）",
          "- 开启「规模与约束不明时先卡片定界」时，面对宽泛命题（如“设计一个 IM / 短链 / 抢票 / 推送系统”），先输出 1 张 2–4 题的 `ask-user` 交互式提问卡片确认：核心闭环范围、量级/读写比、强一致 vs 最终一致取舍与部署边界，**绝不不问量级就上来画 Kafka + 全球多活 + 分库分表**。",
          "",
          "## 2. 透明可复核的容量估算（Back-of-the-Envelope）",
          "- 每个估算数字必须附带**可验证假设与算式**：如 `1M DAU × 20 reads / 86,400s ≈ 230 avg QPS`，峰值按 `3–5×`（热点突发按 `10×`）；存储估算计入索引、WAL 与多副本放大系数（通常 `2–3×`）；热缓存按 80/20 法则估算当日热集内存。",
          "- 估算的目的是**驱动架构决策**（判断是否单机 Postgres 即可胜任、是否必须读写分离/缓存/分片），而非堆砌无关数字。",
          "",
          "## 3. 原生 `flowchart` 与 `compare` 清晰表达",
          "- 开启「强制配 flowchart 架构图与 compare 权衡卡」时：",
          "  - 用 `flowchart LR` + `subgraph` 分层呈现端到端读写路径（接入层 -> 无状态服务层 -> 异步/缓存层 -> 持久化存储层），每张图聚焦 10–18 个关键节点并标注协议/数据契约；",
          "  - 凡存在经典路线权衡（推 vs 拉、强一致 vs 最终一致、Range vs Hash 分片、自建 vs 托管），用 `compare` 代码块并排展示延迟、复杂度、失败半径与规模拐点。",
          "",
          "## 4. 真实瓶颈与故障模式深挖",
          "- 任何成熟系统设计必须正面回答四大难题：",
          "  1. **热点与数据倾斜**：大 V/秒杀热 Key 如何通过本地缓存、Key 加盐分片或请求合并避免单节点被打穿；",
          "  2. **一致性与幂等**：双写顺序、Outbox 事务发消息、消费端幂等去重；",
          "  3. **背压与优雅降级**：限流、熔断、队列积压丢弃/降级策略；",
          "  4. **可观测与演进**：核心 SLI 指标以及从 10× 到 100× 量级的无痛演进路径。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "interactive-code-tutor",
      name: "苏格拉底式代码导读与学习导师",
      version: "1.0.0",
      description:
        "以苏格拉底式交互引导替代填鸭说教：结合 ask-user 校准背景与互动测验、mindmap 构建知识图谱，带你在真实代码库中吃透底层原理。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["tutor", "learning", "socratic", "ask-user", "mindmap", "quiz"],
      settingsSchema: [
        {
          key: "LEARNER_LEVEL",
          label: "默认讲解深度与受众画像",
          type: "select",
          description: "控制类比方式、前置概念铺垫与源码深钻节奏",
          defaultValue: "adaptive",
          options: [
            { value: "adaptive", label: "先评估再自适应（推荐）" },
            { value: "beginner", label: "循序渐进（重直觉与生活类比）" },
            { value: "intermediate", label: "工程实战（重设计动机与常见坑）" },
            { value: "deep-internals", label: "底层原理深潜（重内存/协议/权衡）" },
          ],
        },
        {
          key: "SOCRATIC_GUIDANCE",
          label: "启用苏格拉底式反问与互动检验",
          type: "boolean",
          description: "用循序渐进的小问题和 ask-user 卡片检验真实理解，避免一次性灌输长篇大论",
          defaultValue: true,
        },
        {
          key: "USE_MINDMAP_OVERVIEW",
          label: "优先用 mindmap 搭建知识心智图谱",
          type: "boolean",
          description: "讲解复杂概念或模块时先用 mindmap 展示全景结构与前后置依赖",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "code-explain",
            label: "分层代码导读与设计动机解析",
            description: "基于真实 file:line 循序渐进讲透这段代码“为什么这样写”，附 mindmap 与理解自检",
            template:
              "请作为循循善诱的苏格拉底式代码导师，带我读懂以下代码或模块（先基于真实代码核实，不要凭空编造）：\n1. 先用一句话讲清它解决的核心问题，并用精简 `mindmap` 画出核心角色与数据流关系\n2. 按“正常主路径 -> 关键边界防御 -> 为什么不采用更朴素写法”分 3 层精讲（标注精确 `file:line`）\n3. 结尾附 1 张 1–2 题的 `ask-user` 互动理解检验卡（或在深度不清时先用 `ask-user` 确认我想钻到哪一层）\n想读懂的代码/主题：\n",
          },
          {
            trigger: "learn-path",
            label: "定制实战学习路径与知识图谱",
            description: "通过 ask-user 校准当前基础与目标，生成 mindmap 技能树与可动手里程碑",
            template:
              "请帮我规划一套高效、面向真实工程产出的学习路线（若我的当前基础、可用时间或实战目标尚不明确，先用 `ask-user` 卡片提出 2–3 个校准问题）：\n- 用 `mindmap` 绘出「核心基石 -> 进阶机制 -> 生产避坑 -> 动手项目」全景图谱\n- 明确每个阶段可验证的小型实战任务与检验标准，砍掉脱离实战的冗余资料堆砌\n学习主题：\n",
          },
          {
            trigger: "quiz-me",
            label: "互动式概念与代码诊断测验",
            description: "围绕当前代码或技术主题生成高区分度 ask-user 测验卡片，精准击破隐蔽误区",
            template:
              "请围绕以下技术主题或当前仓库代码，为我出一轮高质量的互动理解测验：\n1. 使用 `ask-user` 交互式卡片出 2–3 道高区分度单选/多选题（聚焦真实工程反直觉陷阱、边界行为与取舍，**切忌把答案暗示写在选项或 recommended 里**）\n2. 等我提交选择后，再逐题给出清晰解析、对应源码证据与针对我答错点的定向追问\n测验主题或文件：\n",
          },
        ],
        skills: [
          {
            id: "interactive-code-tutor-rules",
            name: "苏格拉底式代码导读、心智图谱与互动测验准则",
            description: "ask-user 背景校准与无剧透测验、mindmap 全景建模、三层渐进讲解与反例教学法",
            file: "rules/interactive-code-tutor.md",
            activation: "on-demand",
            keywords: [
              "explain code",
              "code tutorial",
              "code quiz",
              "socratic",
              "learning path",
              "代码导读",
              "苏格拉底",
              "学习路径",
              "互动测验",
              "原理讲解",
            ],
            slashTriggers: ["code-explain", "learn-path", "quiz-me"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/interactive-code-tutor.md",
        content: [
          "# 苏格拉底式代码导读、心智图谱与互动测验准则",
          "",
          "## 1. 先建心智模型，再看语法细节",
          "- **先全景后局部**：开启「优先用 mindmap 搭建知识心智图谱」时，先用精简 `mindmap`（8–16 个节点）展示核心概念、模块职责或执行阶段的关系，让学习者在进入细节前手里有一张地图。",
          "- **三层渐进讲解**：先讲“要解决什么痛点与如果用最朴素写法会出什么错” -> 再沿主路径精讲关键代码（引用真实 `file:line`） -> 最后点透隐藏边界、并发/性能权衡与反例。",
          "- **拒绝信息轰炸**：单轮讲解保持聚焦（不超过 3 个核心新概念），用具体输入输出小例子替代空洞抽象定义。",
          "",
          "## 2. 苏格拉底式互动引导（善用 `ask-user` 卡片）",
          "- 开启「启用苏格拉底式反问与互动检验」且处于「先评估再自适应」模式时，面对宽泛学习需求，先用 1 张 2–3 题的 `ask-user` 卡片校准学习者现有背景、关注深度（会用 vs 改源码 vs 底层原理）和目标场景。",
          "- **引导而非直接喂完答案**：在学习者排查理解卡点时，优先给出定向线索或反例问题促成顿悟；若学习者明确要求直接揭晓，则干脆利落给出完整解析。",
          "",
          "## 3. 高质量互动测验纪律（`/quiz-me`）",
          "- 用 `ask-user` 出测验题时，每个干扰项必须对应一个**真实常见的工程误区**，避免一眼看出答案的凑数选项。",
          "- **测验严禁剧透**：出测验卡片时绝不在选项上标 `\"recommended\": true`（以免直接泄露正确答案！），也不要把正确答案先写在卡片外正文中；等用户作答后再精准复盘每个选项为何对/错，并顺着薄弱环节延伸下一问。",
          "",
          "## 4. 实证准确性底线",
          "- 讲解仓库内真实代码时，必须先读取对应文件确认实现细节，绝不凭印象杜撰函数行为或不存在的配置项。",
        ].join("\n"),
      },
    ],
  },
];
