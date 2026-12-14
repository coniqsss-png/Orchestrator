import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const CI_RELEASE_AND_BILLING_METER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "monorepo-ci-release-pipeline",
      name: "高速 CI 分片、合并队列与发版列车架构师",
      version: "1.0.0",
      description:
        "治理大仓库与高频团队的 CI 慢、合并冲突与发布手忙脚乱：受影响图（Affected Graph）精准构建、测试分片、远程缓存命中、合并队列及 Changesets 自动化发版列车。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["ci-speed", "test-sharding", "merge-queue", "changesets", "release-train", "remote-cache"],
      settingsSchema: [
        {
          key: "TARGET_PR_CI_P90_MINUTES",
          label: "PR CI 门禁 P90 目标时长（分钟）",
          type: "number",
          description: "超过该阈值时优先拆分受影响图、并行分片与优化远程缓存命中率",
          defaultValue: 8,
        },
        {
          key: "FLAKY_TEST_POLICY",
          label: "CI 中抖动测试（Flaky Test）治理策略",
          type: "select",
          description: "平衡主干合入顺畅度与根治脆弱测试的默认纪律",
          defaultValue: "quarantine-with-sla",
          options: [
            { value: "quarantine-with-sla", label: "短期隔离观察队列 + 自动建单限期根治（推荐）" },
            { value: "strict-zero-retry", label: "零重试严格拦截（高安全关键库）" },
          ],
        },
        {
          key: "REQUIRE_CONCURRENCY_CANCEL",
          label: "PR 新推提交自动取消同分支过时 CI 运行",
          type: "boolean",
          description: "启用 concurrency cancel-in-progress 节省算力并缩短排队等待",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ci-speed",
            label: "CI 耗时解剖、测试分片与远程缓存命中率优化",
            description: "揪出低效串行步骤、缓存失效元凶并落地并行分片与 fail-fast 快速反馈",
            template:
              "请诊断并加速以下 CI 流水线（目标把 PR 反馈压到 5–8 分钟内）：\n1. **关键路径剖析**：拆解依赖安装、类型检查、构建与测试各阶段耗时，把秒级 Lint/Typecheck 与慢速 E2E 拆为并行 Job\n2. **测试分片（Sharding）**：按历史单文件耗时均衡切分矩阵分片（而非按文件数均分导致长尾拖慢），并开启 PR `concurrency: cancel-in-progress`\n3. **远程缓存卫生**：排查导致 Turbo/Nx/Actions Cache 频繁 Miss 的隐式环境变量、绝对路径或时间戳污染\n当前 CI 配置与耗时现状：\n",
          },
          {
            trigger: "affected-graph",
            label: "Monorepo 受影响任务图（Affected Graph）与门禁边界设计",
            description: "精准划分 PR 增量验证 vs 主干全量验证，防止漏测共享配置与根依赖变更",
            template:
              "请为以下 Monorepo 设计既快又不漏网的**受影响范围（Affected）CI 门禁策略**：\n1. **精准依赖追踪**：仅构建和测试受改动包及其上游/下游依赖者\n2. **全局触发兜底**：明确哪些根文件改动（锁文件、`tsconfig`、CI 脚本、核心构建配置）必须自动触发全量回归\n3. **合并队列（Merge Queue）**：解决“两个独立绿灯 PR 合并到 main 后出现语义冲突红灯”的高频团队痛点\n仓库包结构与规模：\n",
          },
          {
            trigger: "release-train",
            label: "自动化发版列车（Changesets / Canary / Nightly）设计",
            description: "建立零手工版本号、自动生成发版 PR、金丝雀通道与一键回退的发布节奏",
            template:
              "请为团队设计低摩擦、可预测的**自动化发版列车（Release Train）**：\n1. **自动化版本与发版 PR**：接入 Changesets / Release-Please，由合并变更自动聚合版本号与发布说明，消灭手工改 `package.json` 冲突\n2. **发布通道分级**：规划 `canary`/`next` 预发通道与 `latest` 稳定通道，明确分支保护与发版权限最小化\n3. **失败恢复**：发版中途部分包发布失败时的幂等续发与 `npm deprecate`/Tag 回退步骤\n当前发布痛点与频率：\n",
          },
        ],
        skills: [
          {
            id: "monorepo-ci-release-pipeline-rules",
            name: "高速 CI 分片、合并队列与发版列车准则",
            description: "关键路径并行与均衡分片、远程缓存防污染、受影响图根文件兜底、合并队列及 Changesets 自动发版",
            file: "rules/monorepo-ci-release-pipeline.md",
            activation: "on-demand",
            keywords: [
              "ci matrix shard",
              "merge queue",
              "changesets",
              "release train",
              "remote cache",
              "affected graph",
              "测试分片",
              "合并队列",
              "发版列车",
              "远程构建缓存",
            ],
            slashTriggers: ["ci-speed", "affected-graph", "release-train"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/monorepo-ci-release-pipeline.md",
        content: [
          "# 高速 CI 分片、合并队列与发版列车准则",
          "",
          "## 1. 以关键路径思维压缩 PR 反馈时长",
          "- **先快后慢、并行拆层**：把 15 秒级 Lint/Typecheck 与慢速构建/E2E 解耦并行，PR 每次推送必须启用 `concurrency` 自动取消旧提交的过时 CI（注意 `main` 分支部署 Job 绝不能取消，避免中断发布）。",
          "- **按耗时均衡测试分片**：大测试集按历史单文件执行时长做均衡分片，避免 1 个巨型测试文件拖住整组矩阵；将依赖缓存键严格绑定锁文件哈希与 OS/架构，排查并剔除污染远程缓存命中的时间戳或未声明环境变量。",
          "",
          "## 2. 受影响图安全兜底与合并队列",
          "- 增量 Affected 门禁必须显式配置**全局兜底文件列表**（根锁文件、共享 `tsconfig`/构建配置、CI 工作流自身）：一旦命中即强制全量验证，绝不因追求快而放过隐蔽破坏。",
          "- 高频合入团队（>15 PR/天）应启用 **Merge Queue**（合前基于最新主干批量预合并验证），彻底消除“PR 全绿，一合进 main 就红”的语义冲突灾难。",
          "",
          "## 3. 抖动测试隔离与自动化发版列车",
          "- 切勿靠“无脑加 3 次全局重试”掩盖 Flaky 测试——那只会把真实回归和慢 CI 越拖越惨；建立带时限的隔离观察清单并附 Trace 证据限期根治。",
          "- 用 Changesets / Release-Please 自动化管理版本号、Tag 与多包拓扑发布顺序，做到**“发版只需合并一条自动生成的 Release PR”**，且中途失败可安全幂等重跑。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "billing-entitlements-metering",
      name: "SaaS 套餐权益、用量计量与升降级架构师",
      version: "1.0.0",
      description:
        "解耦支付网关与运行时权益判定：本地投影高可用 Entitlements 引擎（外部计费抖动不锁死付费用户）、幂等用量计量聚合、席位按比例折算与欠费宽限期状态机。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["entitlements", "metering", "proration", "subscription", "saas-plans", "grace-period"],
      settingsSchema: [
        {
          key: "ENTITLEMENT_EVALUATION_SOURCE",
          label: "运行时功能权益判定数据源",
          type: "select",
          description: "控制业务接口校验套餐权限时是否允许同步直连第三方支付网关",
          defaultValue: "local-projected-cache",
          options: [
            { value: "local-projected-cache", label: "本地数据库投影 + 短 TTL 缓存（零网关强依赖，推荐）" },
            { value: "signed-claim-plus-db", label: "短效签名权益令牌 + 关键写操作回源本地投影" },
          ],
        },
        {
          key: "REQUIRE_IDEMPOTENT_METERING",
          label: "所有用量计量事件强制唯一 idempotencyKey 去重",
          type: "boolean",
          description: "确保 AI Token / API 调用 / 存储计量在重试重放时绝不向客户重复多扣费",
          defaultValue: true,
        },
        {
          key: "GRACE_PERIOD_FOR_PAST_DUE",
          label: "续费失败（past_due）启用宽限期而非立即停服",
          type: "boolean",
          description: "信用卡临时拒付时给客户 3–7 天自助更新卡片窗口，降低无谓流失",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "entitlement-design",
            label: "SaaS 套餐权益模型与运行时高可用鉴权设计",
            description: "解耦计费网关与功能开关，设计支持套餐模板 + 客户特批覆盖的本地权益引擎",
            template:
              "请为以下 SaaS 产品设计清晰、解耦、高可用的**套餐权益（Entitlements）引擎**：\n1. **零直连支付网关**：绝不在业务热路径同步请求外部支付 API 判断用户能否使用功能；通过本地权益投影表实时同步订阅状态与过期时间\n2. **特性键值优于硬编码套餐名**：业务代码一律检查 `hasFeature('sso')` / `getLimit('seats')`，严禁散落 `if (plan === 'pro' || plan === 'enterprise')`\n3. **企业定制覆盖（Overrides）**：支持在不新建一堆临时套餐的前提下，对大客户单独覆写特定额度与到期时间\n产品套餐与权益矩阵：\n",
          },
          {
            trigger: "usage-meter",
            label: "高并发用量计量（Token / 调用量 / 席位）与账单聚合设计",
            description: "设计幂等事件去重、预扣/软硬上限、异步聚合上报与防漏算多算对账",
            template:
              "请设计或审查以下**按量计费与额度计量（Usage Metering）链路**：\n1. **精确去重**：每笔消费事件携带不可变 `usageEventId`，确保网络重试绝不重复计费，同时支持高并发异步批聚合防打垮主库\n2. **配额边界与并发超发**：区分硬拦截额度（如免费版额度耗尽）与超额按量计费，处理并发请求的预占/结算差额\n3. **透明用量看板**：让客户随时看清当前计费周期已用/剩余额度与明细对账，避免账单惊吓\n计费维度与并发量：\n",
          },
          {
            trigger: "plan-upgrade",
            label: "套餐升降级、席位折算（Proration）与欠费宽限状态机",
            description: "梳理试用转正、周期中升级生效、降级超限处理与续费失败宽限期闭环",
            template:
              "请梳理以下订阅生命周期中的复杂边界并给出健壮状态机方案：\n1. **立即升级 vs 期末降级**：升级立刻解锁新权益并按比例折算（Proration）；降级在当前计费期末生效，并明确降级后“现有成员/项目超出新套餐上限”的只读保护策略（绝不静默删客户数据！）\n2. **欠费宽限期（`past_due`）**：自动重试扣款期间向管理员展示清晰横幅提示，宽限期满后才平滑降级至只读/基础档\n3. **试用期与重复订阅防护**：防同一租户并发创建双订阅，试用结束优雅保留数据等待续费\n当前订阅规则与痛点：\n",
          },
        ],
        skills: [
          {
            id: "billing-entitlements-metering-rules",
            name: "SaaS 套餐权益、用量计量与订阅生命周期准则",
            description: "特性键解耦与本地权益投影、幂等用量计量防重扣、降级超限只读保护与欠费宽限期状态机",
            file: "rules/billing-entitlements-metering.md",
            activation: "on-demand",
            keywords: [
              "plan entitlement",
              "usage metering",
              "seat proration",
              "past_due",
              "plan tier",
              "trial expiry",
              "权益控制",
              "用量计量",
              "席位按比例折算",
              "套餐升降级",
            ],
            slashTriggers: ["entitlement-design", "usage-meter", "plan-upgrade"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/billing-entitlements-metering.md",
        content: [
          "# SaaS 套餐权益、用量计量与订阅生命周期准则",
          "",
          "## 1. 权益判定解耦：检查能力键，永不硬编码套餐名",
          "- **彻底隔离业务热路径与第三方支付网关**：支付网关延迟或抖动绝不能导致已付费客户被锁在系统门外！将订阅态投影到本地数据库（附短 TTL 缓存与变更即失效），由统一 `EntitlementService` 对外提供能力与额度查询。",
          "- 业务代码只判断具体能力键（如 `canUse('audit_log')`、`quota('max_seats')`），绝不写死 `if (plan === 'pro')`——这样调整定价阶梯、赠送大客户特批额度（Overrides）或开展限时体验时无需满仓改业务判断。",
          "",
          "## 2. 幂等用量计量：宁可延迟汇总，绝不多扣一分钱",
          "- 按量计费（AI Token、API 次数、活跃席位）每条原始消耗事件必须绑定唯一 `eventId` 做幂等去重，上游重放绝不重复扣减；高频消耗先落轻量追加表或流式聚合再按窗口对账上报计费引擎。",
          "- 面向客户展示与扣费同源的实时用量进度与预警阈值（如 80%/100% 提醒），杜绝月底天价账单纠纷。",
          "",
          "## 3. 升降级与欠费宽限期的体面体验",
          "- **降级超限绝不静默删数据**：当客户从 20 席位降到 5 席位时，将超额资源转为只读或引导管理员主动裁剪，严禁后台自动抹除用户项目。",
          "- **欠费（`past_due`）必设宽限期**：信用卡到期或银行临时风控极常见，续费失败后保留 3–7 天宽限期并持续提醒更新卡片，期满仍未支付再平滑降级，兼顾营收回收与客户口碑。",
        ].join("\n"),
      },
    ],
  },
];
