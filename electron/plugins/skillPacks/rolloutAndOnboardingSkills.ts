import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const ROLLOUT_AND_ONBOARDING_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "feature-flag-experiment-pro",
      name: "特性开关、灰度放量与 A/B 实验专家",
      version: "1.0.0",
      description:
        "先用 ask-user 卡片对齐放量风险与护栏指标，规范确定性粘性分流、安全默认降级、一键 Kill Switch、无偏 A/B 实验设计与过期开关清理纪律。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["feature-flags", "ab-testing", "rollout", "canary", "experiment", "ask-user"],
      settingsSchema: [
        {
          key: "ROLLOUT_CADENCE",
          label: "默认灰度放量节奏",
          type: "select",
          description: "设定新功能从内部验证到全量放量的标准阶段划分",
          defaultValue: "progressive",
          options: [
            { value: "progressive", label: "渐进式（内部 -> 1% -> 10% -> 50% -> 100%，推荐）" },
            { value: "conservative", label: "保守高敏（金丝雀 + 人工审批 + 24h 观察窗）" },
            { value: "fast-iterate", label: "快速迭代（内部 -> 20% -> 100%）" },
          ],
        },
        {
          key: "SCOPE_WITH_ASK_USER",
          label: "放量策略不明时先卡片定界",
          type: "boolean",
          description: "设计开关或实验前若受众分流单位、核心指标或回滚底线不清，先用 ask-user 卡片确认",
          defaultValue: true,
        },
        {
          key: "REQUIRE_FLAG_EXPIRY",
          label: "临时发布开关强制登记过期清理计划",
          type: "boolean",
          description: "每个短期 Release Flag 必须绑定负责人、过期日期与全量后的代码清扫任务",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "flag-design",
            label: "特性开关架构、安全降级与清理方案设计",
            description: "划分开关类型、确定性分流哈希、离线安全默认值、单一判断点与过期回收规范",
            template:
              "请为以下功能设计干净、安全、低技术债的特性开关（Feature Flag）方案（若目标受众、多端一致性或失效降级策略不明，先用 `ask-user` 卡片确认）：\n1. 明确开关分类（短期 Release / 运维 Kill Switch / A/B Experiment / 长期权限 Entitlement）与唯一归属负责人及过期清理日期\n2. 设计确定性粘性分流（`hash(flagKey + subjectId)` 防刷新闪烁）、SDK 断连时的安全默认值，以及将分支收敛在少数清晰接缝点（绝不在 20 个文件散落 `if (flag)`）\n3. 给出双路径自动化测试与全量后安全清扫旧分支清单\n功能背景：\n",
          },
          {
            trigger: "ab-plan",
            label: "严谨 A/B 实验设计与防偏差检查",
            description: "对齐假设、分流单位、核心/护栏指标、样本量与防 SRM / 提前偷看偏差",
            template:
              "请为以下产品改动设计严谨可信的 A/B 实验方案（若核心成功指标、最小可检测效应 MDE 或分流主体尚不明确，先用 `ask-user` 卡片对齐）：\n- 明确可证伪假设、唯一主成功指标（OEC）、必守护栏指标（错误率/延迟/核心留存）与分流单位（`user_id` vs `org_id` 防网络效应串扰）\n- 明确固定实验周期（覆盖完整周周期）、最小样本量估算及防提前偷看（Peeking）与样本比例失衡（SRM）检查\n- 明确实验曝光埋点时机（只在真正触达差异分支时记录 Exposure，避免稀释效应）\n实验想法：\n",
          },
          {
            trigger: "rollout-guard",
            label: "渐进灰度放量、止血熔断与回滚门禁",
            description: "设计分阶段放量阶梯、自动止血阈值、Kill Switch 演练与数据双向兼容验证",
            template:
              "请为以下高风险变更制定渐进式灰度放量与止血护栏方案：\n1. 按阶梯（内部员工 -> 1% -> 10% -> 50% -> 100%）列出每阶段的观察时长、关键观测指标与自动/手动止血阈值\n2. 核查“瞬间关闭 Kill Switch 回退旧路径”时数据库与缓存格式是否完全向后兼容（绝不出现关开关后新数据把旧逻辑搞崩）\n3. 给出灰度验证清单与全量稳定后的开关下线清理步骤\n发布功能：\n",
          },
        ],
        skills: [
          {
            id: "feature-flag-experiment-pro-rules",
            name: "特性开关工程、渐进灰度与无偏 A/B 实验准则",
            description: "ask-user 放量定界、确定性粘性分流、安全默认降级、Kill Switch 双向兼容与过期开关清扫清单",
            file: "rules/feature-flag-experiment-pro.md",
            activation: "on-demand",
            keywords: [
              "feature flag",
              "ab test",
              "canary",
              "kill switch",
              "experimentation",
              "灰度发布",
              "特性开关",
              "实验分流",
              "熔断开关",
              "放量护栏",
            ],
            slashTriggers: ["flag-design", "ab-plan", "rollout-guard"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/feature-flag-experiment-pro.md",
        content: [
          "# 特性开关工程、渐进灰度与无偏 A/B 实验准则",
          "",
          "## 1. 先对齐放量边界（`ask-user` 驱动）",
          "- 开启「放量策略不明时先卡片定界」时，若分流主体（用户 / 团队租户 / 设备）、放量节奏、核心成功指标或容灾回退预期尚不明确，先用 1 张 2–3 题的 `ask-user` 卡片与团队对齐，避免给不需要灰度的普通修改盲目叠开关。",
          "",
          "## 2. 特性开关工程纪律（防开关债失控）",
          "- **严格分类**：区分短期发布开关（Release，全量后必删）、运维熔断开关（Kill Switch，降级重依赖）、实验开关（Experiment）与长期商业权限（Entitlement，不应混写成临时灰度开关）。",
          "- **收敛接缝，杜绝漫山遍野 `if (flag)`**：把开关判定集中在最外层工厂/路由/策略入口（1–2 处），切忌在几十个文件里嵌套判断多个开关制造 $2^N$ 无法测试的组合爆炸。",
          "- **确定性分流与安全默认**：灰度百分比基于稳定哈希 `hash(flagKey + subjectId) % 100` 保证同一用户刷新不闪烁、放量只增不减；远端配置中心不可达时必须无缝回落到静态安全的默认值（Fail-Safe）。",
          "- 开启「临时发布开关强制登记过期清理计划」时，每个短期 Release Flag 必须绑定创建人、目标移除日期并在全量稳定后彻底清理旧代码分支与开关定义。",
          "",
          "## 3. Kill Switch 双向兼容与无偏实验底线",
          "- **演练关开关**：灰度期间若新路径写入了新格式持久化数据，旧路径必须能容错读取（或忽略未知字段），否则紧急关掉 Kill Switch 反倒触发二次故障！",
          "- **可信 A/B 实验三要素**：(1) 仅在用户真正触发差异代码路径时记录曝光（Exposure），避免未触达流量稀释结果；(2) 先验样本比例失衡（SRM）再看转化差异；(3) 预设固定周期（至少覆盖 1–2 个完整自然周）+ 主指标与错误率/延迟护栏指标，杜绝看一眼偶然显著就提前停实验（Peeking Bias）。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "code-onboarding-mentor",
      name: "代码库新人上手与首单导师",
      version: "1.0.0",
      description:
        "基于真实代码生成零幻觉的新人架构简报（配 flowchart）、领域术语与符号映射图谱（mindmap），并精准框定低风险、快反馈的首个 Starter PR 指南。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["onboarding", "mentoring", "glossary", "mindmap", "flowchart", "first-pr"],
      settingsSchema: [
        {
          key: "ONBOARDING_ROLE_FOCUS",
          label: "新成员角色侧重",
          type: "select",
          description: "按新同事的主要职责裁剪上手导览与首单推荐范围",
          defaultValue: "fullstack",
          options: [
            { value: "fullstack", label: "全栈研发（前后端全貌，推荐）" },
            { value: "frontend", label: "前端 / 桌面 UI 方向" },
            { value: "backend", label: "后端 / 主进程 / 数据方向" },
          ],
        },
        {
          key: "INCLUDE_VISUAL_MAPS",
          label: "强制配 mindmap 术语图与 flowchart 链路图",
          type: "boolean",
          description: "用可视化图块大幅降低新成员建立代码库心智模型的认知负荷",
          defaultValue: true,
        },
        {
          key: "VERIFY_ALL_COMMANDS",
          label: "所有命令与路径必须对照仓库实证",
          type: "boolean",
          description: "严禁凭记忆编写启动/测试命令或不存在的文件路径，确保照着文档一定跑得通",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "arch-brief",
            label: "生成一页纸代码库新人架构简报",
            description: "只读核验仓库入口、核心链路 flowchart、关键不变量与经核实的本地开发测试命令",
            template:
              "请先只读核验当前仓库真实文件（严禁修改代码或凭空编造路径），为刚加入团队的新工程师撰写一份高信噪比的「一页纸架构简报」：\n1. **系统定位与核心链路**：用 `flowchart LR` + `subgraph` 绘出从用户交互/外部请求到核心服务与持久化的主数据流\n2. **必读 5 个入口文件**（标注精确路径与各自职责边界）与 3–5 条全仓不可违背的**核心工程不变量**（安全/并发/渲染性能/提交规范）\n3. **经 `package.json` 实证核对的本地运行、类型检查、构建与测试命令**\n重点关注子系统（可选）：\n",
          },
          {
            trigger: "first-pr-guide",
            label: "框定安全可落地的首个 Starter PR 指南",
            description: "为新人拆解改动半径小、单测闭环快的首单任务清单、避坑提示与 PR 自检表",
            template:
              "请结合当前仓库结构与需求，为新成员整理一份稳妥、有成就感的首个 Starter PR 实战指南：\n1. 明确**精确改动文件范围**与**严禁顺手触碰的高危禁区**（如共享状态机、敏感数据文件、无测试核心锁逻辑）\n2. 列出可参照学习的 1–2 个仓库内高质量范例文件（精确路径）\n3. 给出分步实现顺序、对应的最小回归测试编写位置与提交前自检命令\n首单任务主题：\n",
          },
          {
            trigger: "glossary-map",
            label: "生成领域术语与代码符号映射图谱",
            description: "用 mindmap 打通业务术语、核心数据模型与源码目录/类型名的对应关系",
            template:
              "请只读分析当前仓库的核心类型定义与关键模块，为新成员构建一份**领域术语与代码符号映射表**：\n- 使用 `mindmap` 按核心领域分组呈现业务概念、对应的 TypeScript/代码类型名及所在文件\n- 重点澄清最容易混淆的近义术语边界（例如 Thread vs Session、Global vs Workspace、Skill vs SlashCommand 等）\n聚焦领域（可选）：\n",
          },
        ],
        skills: [
          {
            id: "code-onboarding-mentor-rules",
            name: "实证代码库新人上手、术语图谱与首单辅导准则",
            description: "零幻觉路径命令核验、flowchart 主链路、mindmap 领域术语映射与安全首单 PR 框定指南",
            file: "rules/code-onboarding-mentor.md",
            activation: "on-demand",
            keywords: [
              "new hire",
              "first pr",
              "domain glossary",
              "codebase walkthrough",
              "architecture brief",
              "新人上手",
              "首单任务",
              "领域术语表",
              "架构简报",
              "入职导览",
            ],
            slashTriggers: ["arch-brief", "first-pr-guide", "glossary-map"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/code-onboarding-mentor.md",
        content: [
          "# 实证代码库新人上手、术语图谱与首单辅导准则",
          "",
          "## 1. 零幻觉实证铁律",
          "- 开启「所有命令与路径必须对照仓库实证」时，写给新成员的每一条启动/构建/测试命令、每一个目录路径与类型符号名称，必须先实际读取 `package.json`、入口文件与共享类型模块核实，**绝不凭猜测写失效指令浪费新人半天排错**。",
          "- 同步显式提醒本地易踩坑事项（Node/工具链版本要求、不要提交本地数据/密钥文件、需要特别注意的沙箱或测试前置条件）。",
          "",
          "## 2. 用 `mindmap` 与 `flowchart` 速建心智模型",
          "- 开启「强制配 mindmap 术语图与 flowchart 链路图」时：",
          "  - **领域术语与模块版图**用 `mindmap` 清晰打通“业务叫法 <-> 代码里的精确类型/服务名 <-> 所在目录”，并主动点破最易混淆的近义概念；",
          "  - **核心端到端数据流**用 `flowchart LR` + `subgraph` 分层呈现主路径（控制在 10–18 个高信息节点），让新人在 5 分钟内看懂一次操作如何跨越前后端与持久化层。",
          "",
          "## 3. 框定高成功率、低风险的 Starter PR",
          "- 好的新人首单必须具备三特征：**变更半径小（1–3 个文件）、有现成同类高质量代码可照猫画虎、具备秒级自动化单测反馈**。",
          "- 明确划出“本次可改范围”与“暂不触碰的高危耦合区”，附上清晰的 PR 提交前自检清单（类型检查、构建、单测、规范提交信息与干净 `git status`）。",
          "- 若新成员想切入的方向不明确（先看整体架构、先熟悉测试还是直接领首单），先用 1 张精简 `ask-user` 卡片对齐诉求再展开导览。",
        ].join("\n"),
      },
    ],
  },
];
