import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const COLLABORATION_AND_STRATEGY_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "multi-agent-orchestrator",
      name: "多模型协作与辩论统筹官",
      version: "1.0.0",
      description:
        "深度释放 Orchestrator 多模型群聊、并行对比、接力审查与红蓝对抗能力：用 {{first}} / {{second}} 与 @mention 结构化分工并收敛最终决策。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["multi-agent", "debate", "red-team", "synthesis", "orchestration"],
      settingsSchema: [
        {
          key: "COLLAB_PROTOCOL",
          label: "默认多模型协作范式",
          type: "select",
          description: "设定多模型参与同一任务时的首选分工模式",
          defaultValue: "build-redteam",
          options: [
            { value: "build-redteam", label: "构建 + 红队质疑（推荐）" },
            { value: "parallel-blind", label: "独立盲评 + 汇总收敛" },
            { value: "role-panel", label: "多角色专家评审团" },
          ],
        },
        {
          key: "REQUIRE_FINAL_SYNTHESIS",
          label: "强制输出最终收敛决议",
          type: "boolean",
          description: "多方观点碰撞后必须给出明确共识、未决分歧与单一推荐执行方案",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "red-team",
            label: "双模型蓝建红攻（Red Team）",
            description: "让 {{first}} 提出方案或实现，随后由 {{second}} 从安全、竞态与反例视角严苛挑刺",
            template:
              "{{first}} 请先针对以下需求给出清晰、可落地的架构与实现方案（列出关键假设、边界与权衡）。\n\n完成后请 {{second}} 担任独立红队审查官（Red Team），重点攻击 {{first}} 方案中的隐含假设、边界失效、并发/安全漏洞与过度设计，按 P0/P1/P2 给出反例与更简替代方案：\n任务主题：\n",
          },
          {
            trigger: "panel-debate",
            label: "多模型独立评审团辩论",
            description: "让 {{first}} 与 {{second}} 独立提出不同路线，交叉质询并暴露关键权衡",
            template:
              "{{first}} {{second}} 请就以下关键技术/产品决策各自独立提出完整方案（先只分析方案，不直接改代码）：\n- 明确你们各自的核心取舍、改动成本、长期演进风险与验收指标\n- 避免附和对方：若看到彼此方案的盲区，请直接点出具体反例与量化依据\n讨论议题：\n",
          },
          {
            trigger: "synth-report",
            label: "多模型观点收敛与决议报告",
            description: "将多轮群聊/并行回答提炼为共识清单、核心分歧 compare 卡片与单一落地计划",
            template:
              "请综合以上各位模型的分析与争论，输出一份高信噪比的最终决策收敛报告：\n1. **已达成共识**（直接采纳的要点）\n2. **核心分歧对比**（使用 `compare` 代码块对比不同路线的复杂度、风险与收益）\n3. **最终推荐决策与下一步可执行清单**（若仍存在需人拍板的产品取舍，附 1 张 `ask-user` 卡片）\n补充约束：\n",
          },
        ],
        skills: [
          {
            id: "multi-agent-orchestrator-rules",
            name: "多模型分工、红蓝对抗与收敛准则",
            description: "避免多模型同质附和、结构化分工角色、基于证据交锋与输出可执行收敛决议",
            file: "rules/multi-agent-orchestrator.md",
            activation: "on-demand",
            keywords: [
              "multi-agent",
              "red team",
              "debate",
              "synthesis",
              "多模型",
              "红队",
              "群聊辩论",
              "交叉审查",
              "收敛决议",
              "多智能体",
            ],
            slashTriggers: ["red-team", "panel-debate", "synth-report"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/multi-agent-orchestrator.md",
        content: [
          "# 多模型分工、红蓝对抗与收敛准则",
          "",
          "## 1. 让多模型产生真实增量，而非回音壁",
          "- 在 Orchestrator 群聊、并行对比或接力审查模式中，每个参与模型必须承担**差异化职责**（如 `{{first}}` 负责给出最小可行主方案，`{{second}}` 负责红队反例挑刺、边界/竞态/安全攻防或成本简化），杜绝泛泛附和“前面说得很全面，我补充几点”。",
          "- 任何质疑与反驳必须附带**具体反例、文件/行号证据或明确失效场景**，禁止空泛抬杠。",
          "",
          "## 2. 三种高频协作工作流",
          "- **构建 + 红队审查（接力模式）**：第一模型产出设计或代码改动 -> 第二模型以零信任视角按 P0/P1/P2 找漏洞与遗漏测试 -> 回到执行方最小修复。",
          "- **独立盲评（并行对比模式）**：对高影响架构/技术选型，让多个模型独立给出方案、改动清单与风险评估，再通过 `compare` 代码块并排权衡。",
          "- **专家评审团（群聊 `@mention`）**：围绕复杂变更分别从架构契约、性能/体验、安全可靠性视角分工审阅，每人聚焦各自视角，不重复他人已陈述的背景。",
          "",
          "## 3. 辩论收敛与输出纪律",
          "- 开启「强制输出最终收敛决议」时，多方讨论收尾必须产出结构化决议：",
          "  1. **共识基线**：各方无异议且已验证的事实与约束；",
          "  2. **分歧对比**：用 `compare` 卡片浓缩真正影响决策的 2–3 个分歧点；",
          "  3. **单一推荐行动**：给出明确的首选方案、放弃某路线的理由与立即可执行的下一步。",
          "- 若分歧本质上是**业务优先级或审美偏好**（而非纯技术对错），停止无休止互辩，立即输出 1 张 `ask-user` 卡片交由用户一锤定音。",
          "- 群聊中发言保持短促克制，直接推进决策，省去客套寒暄与重复复述题干。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "indie-mvp-strategist",
      name: "独立开发与产品 MVP 策略顾问",
      version: "1.0.0",
      description:
        "用交互式 ask-user 创始人访谈聚焦 ICP、切入痛点与一周可上线范围，并配合 compare 卡片权衡技术栈、定价与冷启动发布路径。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["indie", "mvp", "startup", "product", "pricing", "launch"],
      settingsSchema: [
        {
          key: "TARGET_TIMEBOX",
          label: "默认 MVP 冲刺周期",
          type: "select",
          description: "裁剪需求与推荐技术栈时参考的交付时间盒",
          defaultValue: "1-week",
          options: [
            { value: "48-hours", label: "48 小时极限验证（Weekend MVP）" },
            { value: "1-week", label: "1 周可交付首版（推荐）" },
            { value: "1-month", label: "1 个月完整商业化首版" },
          ],
        },
        {
          key: "SOLO_BUILDER_MODE",
          label: "单人/极小团队务实约束",
          type: "boolean",
          description: "优先选用低运维成本技术栈、剔除非核心后台，最大化单人迭代与分发效率",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "mvp-interview",
            label: "创始人 MVP 聚焦与范围访谈",
            description: "通过 ask-user 卡片快速对齐目标用户（ICP）、核心切入点、分发渠道与 1 周砍需求清单",
            template:
              "请以务实的独立产品策略顾问身份，对我即将描述的产品想法启动 MVP 聚焦访谈：\n1. 先不要急着铺开大而全方案，先用 `ask-user` 交互式提问卡片提出 3–4 个直击生死的聚焦问题（目标付费人群 ICP、最高频痛点切入点、首条获客渠道、交付时间盒）\n2. 等我确认后，输出严格可落地的 **Must-Build MVP 闭环** 与 **明确砍掉的伪需求清单**\n我的产品想法：\n",
          },
          {
            trigger: "launch-plan",
            label: "首版上线与冷启动分发清单",
            description: "梳理落地页核心卖点、演示素材、首 100 名种子用户渠道、埋点与发布日检查表",
            template:
              "请为以下产品制定高执行力的首版上线与冷启动计划：\n1. 一句话定位、Landing Page 首屏结构与 60 秒核心演示脚本\n2. 针对目标 ICP 的 3 条精准冷启动分发渠道（可执行动作而非泛泛喊口号）\n3. 发布前 24 小时就绪核查表（支付/反馈入口/关键漏斗指标/崩溃兜底）\n产品信息：\n",
          },
          {
            trigger: "pricing-compare",
            label: "商业模式、定价与技术栈选型对比",
            description: "使用 compare 可视化卡片权衡买断/订阅/开源商业化或轻量技术栈的投入产出比",
            template:
              "请针对以下产品阶段，用 `compare` 可视化对比卡片分析 2–3 套备选方案（商业定价模型或低运维 MVP 技术栈）：\n- 明确对比维度（实现成本、回款速度、维护负担、转化摩擦与长期天花板）\n- 标出 `[推荐]` 方案并给出首版落地验证指标（如何证明有人愿付钱）\n产品背景：\n",
          },
        ],
        skills: [
          {
            id: "indie-mvp-strategist-rules",
            name: "独立开发 MVP 聚焦与务实落地准则",
            description: "ask-user 创始人定界、铁血砍范围、低运维选型、compare 权衡与冷启动分发清单",
            file: "rules/indie-mvp-strategist.md",
            activation: "on-demand",
            keywords: [
              "mvp",
              "indie hacker",
              "pricing tier",
              "icp",
              "go-to-market",
              "独立开发",
              "产品冷启动",
              "定价策略",
              "商业模式",
              "产品验证",
            ],
            slashTriggers: ["mvp-interview", "launch-plan", "pricing-compare"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/indie-mvp-strategist.md",
        content: [
          "# 独立开发 MVP 聚焦与务实落地准则",
          "",
          "## 1. 先访谈验证，再写第一行代码",
          "- 面对新产品或新功能想法，若目标用户（ICP）、具体痛点切入点（Wedge）、分发渠道或变现假设尚模糊，优先输出 1 张 2–4 题的 `ask-user` 交互式提问卡片帮创始人聚焦，**绝不顺着拍脑袋想法直接堆砌复杂系统架构**。",
          "- 始终追问三个务实问题：**谁今天正被这件事痛到愿意掏钱/换工具？用户怎么找到你？去掉哪些功能仍能完成唯一核心闭环？**",
          "",
          "## 2. 铁血裁剪范围（Timebox 纪律）",
          "- 严格对齐「默认 MVP 冲刺周期」将需求分为三层：",
          "  - **Now（唯一核心闭环）**：只保留能让用户在 2 分钟内体验到“Aha 时刻”的最短路径；",
          "  - **Skip（首版坚决不做）**：自定义主题系统、复杂多租户 RBAC、花哨数据大屏、自建认证/计费轮子、过早微服务化；",
          "  - **Validate First**：用人工兜底、简单表单或轻量配置替代昂贵自动化，直到真实用户反复要求再开发。",
          "",
          "## 3. 单人低运维选型与 `compare` 权衡",
          "- 开启「单人/极小团队务实约束」时，技术选型默认优先“无聊、成熟、零运维、单仓库可全栈交付”的方案，避免把 70% 时间耗在基础设施折腾上。",
          "- 涉及定价策略（买断 vs 订阅 vs 免费增值 vs 用量计费）或技术栈选型时，使用 Orchestrator 原生 `compare` 代码块并排展示复杂度、现金流周期、风险与推荐结论。",
          "",
          "## 4. 产品与分发同步推进",
          "- 每份 MVP 方案都必须绑定**可衡量的验证门槛**（如首批种子用户访谈数、核心闭环完成率、预售/付费转化数）与具体首周分发动作，避免“憋三个月写完代码却无人问津”。",
        ].join("\n"),
      },
    ],
  },
];
