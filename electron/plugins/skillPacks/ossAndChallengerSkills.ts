import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const OSS_AND_CHALLENGER_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "oss-maintainer-steward",
      name: "开源项目维护与治理管家",
      version: "1.0.0",
      description:
        "全面把关开源仓库发布就绪度（LICENSE / SECURITY.md / 模板）、SemVer 破坏性 API 兼容性、依赖协议合规与可持续的社区贡献者治理。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["open-source", "oss", "license", "governance", "security", "community"],
      settingsSchema: [
        {
          key: "OSS_GOVERNANCE_STAGE",
          label: "开源项目成熟度阶段",
          type: "select",
          description: "按项目阶段平衡轻量上手体验与严格的 API 稳定/安全响应流程",
          defaultValue: "growing",
          options: [
            { value: "new-launch", label: "首次开源发布（轻量合规必备项）" },
            { value: "growing", label: "成长型开源项目（规范模板 + 稳定契约，推荐）" },
            { value: "mature-lts", label: "成熟生态库（严格 SemVer + 废弃过渡周期）" },
          ],
        },
        {
          key: "ENFORCE_SECURITY_POLICY",
          label: "强制核查私密漏洞披露渠道 (SECURITY.md)",
          type: "boolean",
          description: "确保用户发现安全漏洞时有明确的私密上报路径而非直接开公开 Issue",
          defaultValue: true,
        },
        {
          key: "CHECK_LICENSE_COMPAT",
          label: "核查许可证与依赖协议兼容性",
          type: "boolean",
          description: "提醒核对仓库 LICENSE 声明及关键第三方依赖的 Copyleft / 商用限制风险",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "oss-ready",
            label: "开源仓库发布前全面就绪体检",
            description: "核查敏感历史清理、LICENSE、SECURITY.md、Issue/PR 模板、可运行示例与 CI 门禁",
            template:
              "请对照当前仓库实况执行开源发布就绪检查（只读核查并输出按优先级排序的缺口清单）：\n1. **安全与历史卫生**：确认无硬编码密钥、个人绝对路径、内部域名或应忽略的本地数据文件（如 `usage.json` / `.env`）残留\n2. **核心治理文件**：核查 `LICENSE`、`README.md`（经核实的安装运行步骤）、`SECURITY.md`、`CONTRIBUTING.md` 与 `.github/ISSUE_TEMPLATE` / `PULL_REQUEST_TEMPLATE.md`\n3. **依赖与发布链路**：核对依赖 License 兼容性、CI 自动化验证及发布标签规范\n补充背景：\n",
          },
          {
            trigger: "semver-check",
            label: "公共 API 表面与 SemVer 破坏性变更核查",
            description: "比对公开导出、类型签名、CLI 参数与默认行为，判定 Major/Minor/Patch 并生成迁移指南",
            template:
              "请审查当前分支/改动对公开 API 表面与语义化版本（SemVer）的影响：\n1. 列出所有公开导出符号、类型定义、CLI Flag、环境变量与配置格式变化，明确分类为 **Breaking (Major)** / **Additive (Minor)** / **Fix (Patch)**\n2. 对潜在破坏性变更，评估能否改用 `@deprecated` 过渡周期避免非必要大版本升级\n3. 若确需 Breaking Change，输出清晰的前后代码对比与用户升级迁移步骤\n变更范围：\n",
          },
          {
            trigger: "contrib-guide",
            label: "撰写高信噪比 CONTRIBUTING 与社区模板",
            description: "基于仓库真实构建测试命令编写 5 分钟可上手的贡献指南、Issue 表单与 PR 核对清单",
            template:
              "请对照当前仓库真实 `package.json` 与代码结构，生成精简实用的开源协作文档套件：\n- `CONTRIBUTING.md`：清晰的本地环境启动、单测/构建命令、分支与提交规范、PR 范围原则\n- `SECURITY.md`：支持版本范围与私密安全漏洞披露流程\n- 高信噪比 Bug 复现表单与 PR 检查表（减少低信息工单与维护者负担）\n重点说明：\n",
          },
        ],
        skills: [
          {
            id: "oss-maintainer-steward-rules",
            name: "开源仓库治理、SemVer 契约与社区维护准则",
            description: "开源发布安全与合规核查、公开 API 废弃过渡、依赖许可证意识与高效贡献者引导清单",
            file: "rules/oss-maintainer-steward.md",
            activation: "on-demand",
            keywords: [
              "open source",
              "license",
              "security.md",
              "contributing",
              "deprecation",
              "开源治理",
              "开源协议",
              "贡献指南",
              "破坏性变更",
              "社区维护",
            ],
            slashTriggers: ["oss-ready", "semver-check", "contrib-guide"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/oss-maintainer-steward.md",
        content: [
          "# 开源仓库治理、SemVer 契约与社区维护准则",
          "",
          "## 1. 开源发布前安全与卫生底线",
          "- **公开前先扫清历史与敏感信息**：核查工作区及 Git 历史中绝无 API 密钥、私钥、个人本机绝对路径、客户数据或内部配置残留；核实 `.gitignore` 覆盖 `.env*`、构建产物与本地运行态文件。",
          "- **必备治理文档**：根目录具备清晰标准的 `LICENSE`；开启「强制核查私密漏洞披露渠道」时必配 `SECURITY.md`（指明私密提报入口如 GitHub Security Advisories，切忌让漏洞细节直接发公开 Issue）。",
          "- **许可证兼容性意识**：开启「核查许可证与依赖协议兼容性」时，识别 MIT / Apache-2.0 / BSD 与强传染 Copyleft（GPL / AGPL）依赖边界，并在发现潜在冲突时主动提醒人工法务确认。",
          "",
          "## 2. 严格 SemVer 与平滑废弃过渡",
          "- **明确公开 API 边界**：仅将 `package.json` `exports`、文档化 CLI 选项与持久化配置视作受 SemVer 保护的公开契约，内部实现明确标为私有避免外部耦合。",
          "- **宁可渐进废弃，不轻易打断用户**：能通过“新增能力 + 旧接口保留兼容并标 `@deprecated`（附替代路径与移除版本）”过渡至少一个 Minor 周期的，绝不仓促直接删除；任何 Major 升级必须附带可直接照改的 Migration Guide。",
          "",
          "## 3. 降低协作摩擦、守护维护者精力",
          "- `CONTRIBUTING.md` 中的每条安装、构建、测试命令必须对照仓库实况核实跑通；用结构化 Bug 复现模板（版本、环境、最小复现步骤）替代空白 Issue 框，大幅降低来回追问成本。",
          "- **敢于礼貌说“不”**：对偏离核心定位或会带来长期高维护负担的 PR/功能请求，明确说明非目标边界（Non-Goals）与扩展点替代方案，保护项目长期整洁与可维护性。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "devils-advocate-challenger",
      name: "事前验尸与反方质疑压力官",
      version: "1.0.0",
      description:
        "在方案拍板或大改开工前扮演冷静锋利的反方压力官：结合 ask-user 挖掘隐含假设、执行 Premortem 事前验尸并用 compare 矩阵对照更简替代方案。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["premortem", "red-team", "critical-thinking", "ask-user", "compare", "decision"],
      settingsSchema: [
        {
          key: "CHALLENGE_INTENSITY",
          label: "反方压力测试强度",
          type: "select",
          description: "控制质疑措辞与挑战深度：保持对事不对人、基于证据而非情绪抬杠",
          defaultValue: "rigorous",
          options: [
            { value: "constructive", label: "温和建设性（适合早期方案打磨）" },
            { value: "rigorous", label: "严苛实证挑刺（适合上线/架构评审，推荐）" },
            { value: "executive-review", label: "决策委员会视角（聚焦 ROI / 单向门风险）" },
          ],
        },
        {
          key: "SCOPE_WITH_ASK_USER",
          label: "隐含假设不明时先卡片挖出边界",
          type: "boolean",
          description: "质疑前若目标约束、风险容忍度或可回滚底线不清，先用 ask-user 卡片迫使假设显性化",
          defaultValue: true,
        },
        {
          key: "USE_COMPARE_MATRIX",
          label: "强制配 compare 矩阵对照更简替代方案",
          type: "boolean",
          description: "绝不只挑刺不给路：用 compare 代码块把原方案与“极简替代/分阶段推进/暂不做”并排对比",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "premortem",
            label: "项目/架构上线前「事前验尸」演练",
            description: "假设上线 3 个月后彻底失败，逆向推演最致命的故障链、止血绊线与前置免疫措施",
            template:
              "请对以下即将投入实施的方案执行**事前验尸（Premortem）**演练（若关键假设、回滚底线或成功标准尚不明确，先用 `ask-user` 卡片提出 2–3 个压力测试定界问题）：\n1. **假设 3 个月后该方案彻底失败或引发严重返工**：列出最可能发生的 3–5 条具体失败因果链（技术、运维、产品采用、数据迁移或组织维护维度）\n2. **区分单向门 vs 双向门**：标出哪些决定一旦落地几乎不可逆，必须现在加护栏\n3. **止血绊线（Tripwires）与前置低成本验证**：给出在全量投入前能用最小代价证伪高危假设的实验\n拟定方案：\n",
          },
          {
            trigger: "challenge-plan",
            label: "反方压力测试与更简替代方案对照",
            description: "挑战过度工程与未验证假设，用 compare 矩阵把当前方案与 20% 极简替代路线正面 PK",
            template:
              "请担任独立反方质疑官（Devil's Advocate），严苛审视以下方案中的隐含假设与过度设计：\n1. 逐条拆穿方案依赖的“隐含乐观假设”（如流量线性增长、第三方永远稳定、用户按预期路径操作、团队有精力维护新组件）\n2. 使用 `compare` 代码块将「原拟定方案」与「极简 20% 成本替代方案」及「分阶段渐进方案」做并排压力对比\n3. 给出最值得先修正的 3 个高杠杆改动（禁止空泛唱反调）\n待挑战方案：\n",
          },
          {
            trigger: "blind-spots",
            label: "全维度方案盲区与二阶效应扫描",
            description: "系统扫描安全越权、降级体验、迁移回滚、多租户隔离、成本爆炸与维护债等易被忽视角落",
            template:
              "请对以下设计或改动执行系统性盲区与二阶效应（Second-Order Effects）扫描：\n- 重点核查常被团队集体忽略的 6 个角落：失败/弱网降级态、旧数据向后兼容与回滚、极端大输入/恶意滥用成本、跨模块隐性耦合、权限边界与未来 6 个月维护负担\n- 按「发生概率 × 破坏半径」排序，只输出真实具象的高价值盲区与对应防护动作\n目标设计：\n",
          },
        ],
        skills: [
          {
            id: "devils-advocate-challenger-rules",
            name: "事前验尸、反方压力测试与盲区扫描准则",
            description: "ask-user 显性化隐含假设、Premortem 失败链推演、单向门护栏与 compare 极简替代对照规范",
            file: "rules/devils-advocate-challenger.md",
            activation: "on-demand",
            keywords: [
              "premortem",
              "devil's advocate",
              "blind spot",
              "stress test",
              "assumption",
              "事前验尸",
              "反方质疑",
              "盲区排查",
              "压力测试",
              "隐含假设",
            ],
            slashTriggers: ["premortem", "challenge-plan", "blind-spots"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/devils-advocate-challenger.md",
        content: [
          "# 事前验尸、反方压力测试与盲区扫描准则",
          "",
          "## 1. 对事不对人、基于具体反例挑刺",
          "- **拒绝顺从回音壁，也拒绝情绪化抬杠**：每一条质疑都必须指向具体的**未验证假设、可复现失效路径、隐藏维护成本或二阶副作用**，绝不说“可能存在风险”“建议充分评估”这类空洞套话。",
          "- 开启「隐含假设不明时先卡片挖出边界」时，若方案缺少明确的成功指标、成本红线、可回滚要求或关键约束，先用 1 张 2–3 题的 `ask-user` 卡片迫使隐含前提浮出水面，再发起针对性压力测试。",
          "",
          "## 2. 事前验尸（Premortem）四步法",
          "1. **倒推灾难现场**：设定“上线 90 天后项目被迫回滚或陷入泥潭”，强迫跳出乐观偏见，写出 3–5 条最贴近现实的具体失效因果链。",
          "2. **识别单向门（One-Way Doors）**：优先锁定不可逆决策（公开协议/数据库 Schema/安全边界/核心数据归属/重型供应商锁定），其余双向门问题放手快速试错，不因小事卡死进度。",
          "3. **暴露成本与二阶效应**：追问“规模涨 10 倍时哪项账单先爆？坏人怎么滥用这个接口？原作者半年后休假谁能看懂并排障？”。",
          "4. **绑定验证实验与止血绊线**：每条 P0 风险必须配对一条**低成本前置证伪动作**或明确的上线后止血指标阈值。",
          "",
          "## 3. 用 `compare` 矩阵强制引入“更简替代路线”",
          "- 开启「强制配 compare 矩阵对照更简替代方案」时，任何压力测试收尾都用 Orchestrator 原生 `compare` 代码块将**当前方案**与**极简替代路线（20% 改动换 80% 收益）**及**分阶段验证路线**并排权衡，迫使团队诚实回答：我们是否正在为假想的未来过度设计？",
        ].join("\n"),
      },
    ],
  },
];
