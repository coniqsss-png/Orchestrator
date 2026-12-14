# Orchestrator 内置技能包与插件目录（130 套件全览）

本文档汇总 Orchestrator 内置市场全部 **130 个官方技能与插件套件**（共 **380 个无冲突斜杠指令**），按业务分类分组索引，方便团队快速检索、按需启用与排查触发边界。

> **智能按需激活机制**：
> - **常驻核心（3 个）**：`interactive-clarifier`（默认首位）、`dev-plan-coach`、`code-review-toolkit`——每轮对话直接注入 `<project_rules>`，总常驻预算稳定控制在 `<= 4,000` 字符且 `0` 截断。
> - **按需专项（125 个）**：默认在日常闲聊（如「你好」「帮我看下这个文件」）下 **零注入、零上下文开销**；仅当用户输入对应 `/斜杠指令` 或命中高精度中英双语领域关键词时即时激活（全量关键词 0 重复、0 跨包重叠）。
> - **纯配置/模板（2 个）**：仅提供 MCP 服务声明或外接适配器脚手架，不占用规则预算。
> - **安全底线**：所有 MCP 套件均通过本地 `0600` 权限存储与 `envKeys` 注入凭据，**零硬编码密钥、永不向 Prompt 泄露 `secret` 字段**。自定义插件编写请参考 [Orchestrator Plugin SDK v1.0 开发指南](./plugin-sdk.md)。

---

## 分类速览

| 分类 | 套件数 | 定位说明 |
| :--- | :---: | :--- |
| [工作流与协作引导（Workflow）](#workflow) | 27 | 需求澄清、方案规划、选型/探索/建模/UI/QA/测试/安全/对接/复盘交互访谈与多智能体协同 |
| [代码审查与质量安全（Review）](#review) | 20 | 代码评审、缺陷排查、测试/压测与混沌演练、密码学、金融精度、供应链与威胁建模、无障碍与合规审计 |
| [架构设计与专项技术栈（Architecture）](#architecture) | 49 | 全栈语言框架、数据库/SQLite/PostGIS/内存键值、Tauri、流媒体、通知中心、出站回调、设计系统与离线同步 |
| [发布运维与基础设施（Release）](#release) | 13 | CI/CD 分片与发版列车、域名切换与 HTTP/3 WAF、K8s/Terraform、云安全、可观测性、桌面签名与成本治理 |
| [交互体验、工具与数据效率（Utility）](#utility) | 16 | UI/动效、跨浏览器兼容、富文本编辑、表单表格、SEO、命令行体验、数据分析与导出 |
| [MCP 外部服务集成套件（MCP）](#mcp) | 4 | 严格仅通过 envKeys 绑定本地 0600 密钥（零硬编码凭据）的声明式 MCP 套件 |
| [外接 Agent 适配器模板（Adapter）](#adapter) | 1 | 通过声明式清单与宿主桥接接入自定义外部智能体运行时 |

---

<a id="workflow"></a>
## 工作流与协作引导（Workflow）（27 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `interactive-clarifier` | AI 需求访谈与提问助手 | 常驻 | `/clarify` `/brainstorm` `/prd-interview` | 让 AI 在需求模糊、存在架构权衡或需要发散创意时，通过交互式勾选/自定义提问卡片向你澄清细节，避免盲目开工。 |
| `safe-refactoring-coach` | 安全渐进重构教练 | 按需 | `/refactor-plan` `/extract-module` `/dead-code-clean` | 坚持行为等价与小步绿灯闭环：先补特征测试建立安全网，再将纯逻辑与 I/O 解耦、渐进替换并安全清理死代码。 |
| `skill-plugin-author` | Orchestrator Skill 与插件编写助手 | 按需 | `/create-skill` `/create-plugin` `/audit-plugin` | 先用交互式 ask-user 卡片访谈团队工作流痛点，再一键生成严格符合 Orchestrator Plugin SDK v1.0 的清单与高质量 rules/*.md 技能包。 |
| `legacy-code-archaeologist` | 遗留代码库考古与上手向导 | 按需 | `/repo-tour` `/trace-flow` `/tech-debt-map` | 以证据优先的方式快速摸清陌生或复杂仓库：精准追踪端到端调用链（file:line），绘制 mindmap / flowchart 依赖导图并量化高杠杆技术债。 |
| `multi-agent-orchestrator` | 多模型协作与辩论统筹官 | 按需 | `/red-team` `/panel-debate` `/synth-report` | 深度释放 Orchestrator 多模型群聊、并行对比、接力审查与红蓝对抗能力：用 {{first}} / {{second}} 与 @mention 结构化分工并收敛最终决策。 |
| `indie-mvp-strategist` | 独立开发与产品 MVP 策略顾问 | 按需 | `/mvp-interview` `/launch-plan` `/pricing-compare` | 用交互式 ask-user 创始人访谈聚焦 ICP、切入痛点与一周可上线范围，并配合 compare 卡片权衡技术栈、定价与冷启动发布路径。 |
| `llm-eval-prompt-engineer` | LLM 评测与 Prompt 工程专家 | 按需 | `/prompt-eval` `/rag-audit` `/structured-output` | 系统构建黄金评测集与量化 Rubric、审计 RAG 召回与引用忠实度、强化结构化输出 Schema 约束，并建立 Prompt 注入纵深防线。 |
| `interactive-code-tutor` | 苏格拉底式代码导读与学习导师 | 按需 | `/code-explain` `/learn-path` `/quiz-me` | 以苏格拉底式交互引导替代填鸭说教：结合 ask-user 校准背景与互动测验、mindmap 构建知识图谱，带你在真实代码库中吃透底层原理。 |
| `devils-advocate-challenger` | 事前验尸与反方质疑压力官 | 按需 | `/premortem` `/challenge-plan` `/blind-spots` | 在方案拍板或大改开工前扮演冷静锋利的反方压力官：结合 ask-user 挖掘隐含假设、执行 Premortem 事前验尸并用 compare 矩阵对照更简替代方案。 |
| `i18n-copy-product-writer` | 产品文案、发版公告与用户指南写手 | 按需 | `/release-announce` `/user-guide` `/error-copy` | 先用 ask-user 对齐受众与语气，再撰写以用户价值为核心的发版公告、2 分钟见效的新手指南，以及有同理心且可立即行动的报错与空状态微文案。 |
| `feature-flag-experiment-pro` | 特性开关、灰度放量与 A/B 实验专家 | 按需 | `/flag-design` `/ab-plan` `/rollout-guard` | 先用 ask-user 卡片对齐放量风险与护栏指标，规范确定性粘性分流、安全默认降级、一键 Kill Switch、无偏 A/B 实验设计与过期开关清理纪律。 |
| `code-onboarding-mentor` | 代码库新人上手与首单导师 | 按需 | `/arch-brief` `/first-pr-guide` `/glossary-map` | 基于真实代码生成零幻觉的新人架构简报（配 flowchart）、领域术语与符号映射图谱（mindmap），并精准框定低风险、快反馈的首个 Starter PR 指南。 |
| `incident-warroom-commander` | 线上故障应急指挥与止血官 | 按需 | `/triage-now` `/mitigate-plan` `/status-update` | 线上告警响应期优先用 ask-user 快速定级与划定爆炸半径，坚持“先回滚止血、后深挖根因”，同步产出清晰对外状态通报与时间线 flowchart。 |
| `interview-career-tech-coach` | 技术面试演练与 RFC 答辩教练 | 按需 | `/mock-interview` `/resume-tech` `/rfc-defend` | 通过 ask-user 交互定级与压力追问开展高仿真工程模拟面试、以可量化影响打磨工程师简历，并用 compare 矩阵预演高阶 RFC 架构答辩。 |
| `tech-spec-rfc-facilitator` | 技术方案 RFC 引导与跨团队共识教练 | 按需 | `/rfc-draft` `/stakeholder-align` `/decision-log` | 端到端推进高质量技术方案 RFC：先用 ask-user 锁定业务约束与非目标，再用 compare 矩阵量化备选方案，补齐风险、回滚签收与 ADR 决策归档。 |
| `tech-stack-selector` | 技术选型访谈与自研采购权衡顾问 | 按需 | `/stack-interview` `/build-vs-buy` `/vendor-eval` | 面对框架、数据库、ORM、云服务与自研/采购抉择时，先用结构化 ask-user 卡片锁定团队背景、锁定容忍度与迁移退出成本，再产出量化 compare 矩阵与落地建议。 |
| `product-discovery-coach` | 产品探索与用户旅程异常场景教练 | 按需 | `/user-journey` `/jtbd-interview` `/edge-scenarios` | 写原型或拆任务前通过渐进式 ask-user 卡片深挖 JTBD 真实动机、端到端用户旅程与容易遗漏的异常/多角色边界，配合 mindmap / flowchart 一次对齐产品体验。 |
| `code-migration-scoper` | 框架大版本升级与绞杀者迁移定界官 | 按需 | `/upgrade-scope` `/breaking-audit` `/strangler-plan` | 针对跨大版本框架/运行时升级与模块现代化（如 CJS→ESM、Webpack→Vite、单体渐进拆分），先用 ask-user 卡片锁定停机容忍度与节奏，再产出可回滚的绞杀者（Strangler Fig）路线图。 |
| `ai-workflow-architect` | AI 特性与 Agent 工作流编排架构师 | 按需 | `/agent-workflow` `/eval-rubric` `/human-loop` | 从 0 到 1 共创生产级 AI 特性与 Agent 编排架构：先用 ask-user 锁定延迟/成本/幻觉爆炸半径与人工审批门禁，再用 compare 对比确定性代码 vs 单次调用 vs 多步编排，并附 flowchart 执行流。 |
| `schema-contract-interviewer` | 领域建模与数据事件契约访谈教练 | 按需 | `/schema-interview` `/entity-model` `/event-contract` | 建表、定 DTO 或发领域事件前，先用结构化 ask-user 卡片澄清实体基数、归属租户、软删除/审计历史与演化兼容性，再产出无歧义的数据与事件契约及 flowchart 关系图。 |
| `release-qa-signoff-coach` | 发版前 QA 验收与 Go/No-Go 签收教练 | 按需 | `/qa-signoff` `/go-live-check` `/smoke-matrix` | 重大功能或变更发版前，先用 ask-user 交互卡片快速对齐变更爆炸半径、受影响端与旧客户端兼容要求，再生成高信噪比 Go/No-Go 门禁与分级冒烟测试矩阵。 |
| `ui-wireframe-flow-coauthor` | 界面信息架构与交互状态流共创师 | 按需 | `/flow-interview` `/screen-states` `/nav-architecture` | 写前端组件代码前，先用 ask-user 卡片快速对齐信息密度、导航形态与主次操作层级，配合 compare 布局权衡与 mindmap 信息树，补齐空态/加载/错误与快捷键交互规格。 |
| `perf-bottleneck-diagnostician` | 全栈性能瓶颈与火焰图交互诊断官 | 按需 | `/perf-triage` `/flamegraph-read` `/bottleneck-plan` | 遇到“系统/页面变慢”却缺实测线索时，先用 ask-user 卡片快速分层定位症状（冷启动/CPU/P99 尾延迟/内存增长/I/O 锁争用），指导精准采样读懂火焰图并按阿姆达尔定律排序最高 ROI 优化。 |
| `test-strategy-coauthor` | 测试策略与质量门禁体系共创师 | 按需 | `/test-pyramid` `/qa-strategy` `/contract-test` | 搭建仓库自动化测试与质量门禁前，先用 ask-user 卡片对齐发版频率、外部依赖复杂度与 CI 预算，再用 compare 与 flowchart 规划高投入产出比的测试奖杯分层与契约测试边界。 |
| `security-review-scoper` | 发版前安全评审与数据分级定界官 | 按需 | `/sec-intake` `/data-classify` `/compliance-scope` | 新功能或外部集成上线前，先用结构化 ask-user 问卷完成数据敏感度分级（公开/内部/机密/受监管）与暴露面识别，再用 flowchart 划定信任边界并区分 P0 上线阻断项与后续加固项。 |
| `api-integration-scoper` | 第三方外部 API 对接与同步架构共创官 | 按需 | `/partner-api` `/sync-strategy` `/webhook-vs-poll` | 对接外部 SaaS / ERP / CRM / 生态合作方 API 前，先用 ask-user 卡片锁定实时性、上游限速与宕机缓冲诉求，再用 compare 与 flowchart 设计抗上游抖动的防腐层与同步策略。 |
| `post-incident-action-coach` | 无指责根因剖析与防复发改进行动教练 | 按需 | `/root-cause-5why` `/action-items` `/reliability-roadmap` | 故障恢复或反复踩坑后，先用 ask-user 卡片剥离“怪人粗心”的伪根因、聚焦系统性失守环节，再把复盘结论转化为高杠杆、带截止日期与工程防线的改进项（配 compare 与 mindmap）。 |

---

<a id="review"></a>
## 代码审查与质量安全（Review）（20 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `bug-detective` | 缺陷根因定位与复现助手 | 按需 | `/debug` `/repro-test` `/perf-audit` | 以证据驱动方式定位 Bug 根因、先写最小复现测试再实施修复，并支持热点性能与内存泄漏排查。 |
| `test-craftsman` | 测试设计与边界用例专家 | 按需 | `/gen-tests` `/edge-cases` `/test-audit` | 围绕关键不变量、边界输入、并发竞态与错误回退设计高信噪比自动化测试，并识别脆弱/伪覆盖测试。 |
| `code-review-toolkit` | 代码审查工具箱 | 常驻 | `/pr-review` `/security-audit` | 提供分级 PR 审查与安全审计斜杠指令，并自动注入精简的代码审查工程准则（文件型规则包）。 |
| `react-perf-specialist` | React 与前端性能调优专家 | 按需 | `/perf-react` `/memo-audit` `/bundle-diet` | 聚焦 React 19 渲染链路、Memo 引用稳定性、流式 rAF 节流、布局抖动治理与构建包体瘦身，先定位实测瓶颈再做最小高收益优化。 |
| `concurrency-reliability-auditor` | 并发竞态与可靠性审计师 | 按需 | `/race-audit` `/leak-check` `/resilience-review` | 深度审计异步乱序回写、TOCTOU 竞态、锁与重入冲突、取消信号断链、定时器/句柄/子进程泄漏及幂等重试可靠性。 |
| `typescript-strict-guru` | TypeScript 严格类型专家 | 按需 | `/type-narrow` `/zod-boundary` `/eliminate-any` | 以可判别联合、穷尽 never 守卫与边界运行时校验消除 any / 暴力 as 断言，同时兼顾泛型可读性与 tsc 编译性能。 |
| `security-threat-modeler` | 威胁建模与纵深防御专家 | 按需 | `/threat-model` `/ssrf-check` `/authz-review` | 以 STRIDE 威胁建模、信任边界流程图与具体攻击路径梳理 SSRF、越权（IDOR/AuthZ）、注入与凭证泄露，优先给出最小纵深防御修复。 |
| `a11y-i18n-specialist` | 无障碍（WCAG）与国际化专家 | 按需 | `/i18n-audit` `/wcag-check` `/rtl-layout` | 严守 WCAG 2.2 焦点可见性、ARIA 语义与对比度标准，同时护航 CJK/IME 输入法安全、ICU 复数与本地化格式、外置文案及 RTL 镜像布局。 |
| `playwright-e2e-tester` | Playwright 端到端测试与防抖动专家 | 按需 | `/e2e-plan` `/playwright-fix` `/flake-hunt` | 以语义定位器、Web-First 自动等待、确定性网络/状态隔离与 Trace 证据定位根治脆弱 E2E 测试，构建稳定高速的 Playwright 回归网。 |
| `privacy-pii-compliance` | 数据隐私（GDPR/PIPL）与 PII 合规审计师 | 按需 | `/pii-audit` `/log-redact` `/privacy-check` | 梳理全链路敏感个人数据（PII）流向，严防日志、URL、错误上报与 AI Prompt 泄露隐私，核查加密存储、数据最小化与可验证删除留存周期。 |
| `chrome-devtools-web-debugger` | Chrome DevTools 与 Web 性能排障专家 | 按需 | `/cwv-audit` `/heap-leak` `/cors-debug` | 围绕 Core Web Vitals（LCP / INP / CLS）网络瀑布诊断、Heap Snapshot 定位 Detached DOM 内存泄漏及 CORS / Cookie / SameSite 疑难排错提供可操作排障指南。 |
| `auth-oauth-jwt-guardian` | OAuth2 / OIDC 与 JWT 认证安全护卫 | 按需 | `/auth-audit` `/oauth-flow` `/jwt-check` | 严守 OAuth2/OIDC PKCE 握手安全（配 flowchart）、短生命周期 JWT 算法锁定与 Refresh 轮转检测、Cookie/CSRF 防护及 Fail-Closed RBAC/ABAC 鉴权。 |
| `error-handling-resilience` | 错误处理与容错韧性架构师 | 按需 | `/error-audit` `/retry-design` `/fallback-plan` | 建立强类型错误边界与内外错误信息严格分离、带全抖动的幂等重试、舱壁与熔断隔离及优雅局部降级方案，杜绝静默吞错与级联雪崩。 |
| `storybook-design-qa` | Storybook 组件文档与视觉走查 QA 专家 | 按需 | `/story-craft` `/visual-diff` `/token-audit` | 以全状态组件矩阵（空态/加载/报错/超长中英文本/窄屏/深浅色）、Storybook 交互 play 测试与低噪视觉回归规范保障 UI 组件库零走样。 |
| `datetime-timezone-i18n` | 日期时间、时区与日历边界审查专家 | 按需 | `/tz-audit` `/dst-check` `/calendar-logic` | 系统消灭时区与日历暗坑：UTC 瞬时 vs IANA 本地墙上时间、夏令时（DST）跳变与重叠、月末/闰年重复日程及多语言本地化格式化规范。 |
| `rate-limit-abuse-defense` | 限流策略与反滥用防刷专家 | 按需 | `/ratelimit-design` `/bot-defense` `/quota-guard` | 设计高精度分布式限流与反滥用防线：Token Bucket / 滑动窗口 / GCRA 原子实现、多维可信 Key、防爆破防抓取及优雅 429 Retry-After 体验。 |
| `supply-chain-sbom-guardian` | 软件供应链安全、锁文件与 SBOM 护卫 | 按需 | `/dep-audit` `/sbom-check` `/lockfile-sec` | 守护开源依赖供应链防线：锁文件篡改与投毒（Typosquatting / postinstall 脚本）审查、可达性 CVE 精准分诊、CycloneDX/SPDX SBOM 生成及安全自动升级护栏。 |
| `chaos-load-perf-testing` | 压测建模、长稳测试与混沌演练专家 | 按需 | `/load-plan` `/k6-script` `/chaos-drill` | 用真实流量模型验证系统极限与韧性：k6 / Locust 开放到达率建模（消除协调遗漏失真）、长稳浸泡测泄漏、以及带爆炸半径护栏与自动中止闸门的安全混沌演练。 |
| `cryptography-secrets-kms-pro` | 应用密码学、信封加密与密钥轮换审计师 | 按需 | `/crypto-audit` `/secret-rotate` `/envelope-enc` | 严守现代应用密码学安全基线：消灭 AES-GCM Nonce 重用、ECB 模式与弱密码哈希，落地 Argon2id、常量时间比较、带版本前缀的信封加密（DEK/KEK）与零停机密钥轮换。 |
| `currency-money-rounding-guard` | 金融金额精度、多币种换算与舍入护卫 | 按需 | `/money-audit` `/fx-convert` `/tax-rounding` | 彻底消灭财务与交易代码中的精度漂移：禁用 IEEE-754 浮点算钱、兼容 0/2/3 位小数币种（JPY/USD/KWD）、精确分摊不丢 1 分钱（Penny Allocation）、汇率快照锁定及复式记账不变量。 |

---

<a id="architecture"></a>
## 架构设计与专项技术栈（Architecture）（49 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `dev-plan-coach` | 实施规划与拆解教练 | 常驻 | `/plan-steps` `/risk-check` `/scope-cut` | 先拆解清晰可执行的小步实施计划、识别高风险依赖与可裁剪范围，减少返工与大范围误改。 |
| `architecture-adr-writer` | 架构设计 & ADR 助手 | 按需 | `/adr` `/design-doc` | 一键生成结构化架构决策记录（ADR）与带可视化对比/流程图的技术设计文档，并注入模块化设计原则。 |
| `api-contract-architect` | API 与 IPC 契约架构师 | 按需 | `/api-design` `/ipc-contract` `/compat-check` | 规范 REST / RPC / Electron IPC 跨边界契约设计，强化运行时校验、结构化错误语义、写操作幂等性与向后兼容演进。 |
| `database-migration-guard` | 数据库建模与安全迁移护卫 | 按需 | `/schema-review` `/zero-downtime-migration` `/query-optimize` | 护航生产级表结构建模、索引设计与零停机 Expand-and-Contract 数据迁移，规避长锁表、N+1 查询与不可逆数据损失。 |
| `electron-desktop-guardian` | Electron 桌面安全与进程架构师 | 按需 | `/electron-sec` `/preload-audit` `/lifecycle-check` | 守护 Electron 进程隔离与桌面安全基线：强化 contextIsolation / sandbox / CSP、收敛 Preload 暴露面、先鉴权再 I/O 与退出资源彻底回收。 |
| `python-fastapi-craftsman` | Python 与 FastAPI 后端架构师 | 按需 | `/fastapi-design` `/py-async-audit` `/pydantic-model` | 专注现代 Python 类型与 FastAPI 生产级工程实践：杜绝 async 阻塞陷阱、规范 Pydantic v2 严格建模、连接池 Lifespan 治理与 pytest 异步测试。 |
| `node-service-engineer` | Node.js 服务端与工程化专家 | 按需 | `/node-perf` `/stream-audit` `/graceful-shutdown` | 聚焦事件循环防阻塞、Stream 背压与 pipeline 管理、有界内存缓冲、AbortSignal 贯通与优雅 SIGTERM 停机排空。 |
| `go-systems-engineer` | Go 并发与系统工程专家 | 按需 | `/go-review` `/goroutine-audit` `/go-bench` | 聚焦 Go 上下文取消传导、Goroutine 与 Channel 泄漏审计、显式错误包装（%w / errors.Is）与 pprof 基准性能调优。 |
| `rust-safety-craftsman` | Rust 内存安全与异步工匠 | 按需 | `/rust-audit` `/lifetime-fix` `/unsafe-review` | 以零成本所有权建模、thiserror/anyhow 清晰错误边界、严格的 unsafe Soundness 不变量与 Tokio 异步防踩坑守护 Rust 系统代码。 |
| `swift-ios-craftsman` | Swift 6 与 SwiftUI / iOS 工匠 | 按需 | `/swiftui-review` `/ios-perf` `/swift-concurrency` | 深耕 SwiftUI 状态归属与视图标识稳定性、Swift 6 严格并发（Sendable / Actor 隔离）以及 Instruments 滚屏掉帧与内存治理。 |
| `graphql-trpc-designer` | GraphQL 与 tRPC 强类型接口架构师 | 按需 | `/gql-schema` `/trpc-router` `/n-plus-one` | 精研 GraphQL Schema 向后兼容演进、tRPC 端到端类型路由分层、请求级 DataLoader 批处理防 N+1、游标分页与 Resolver 级鉴权防线。 |
| `nextjs-rsc-architect` | Next.js App Router 与 RSC 架构师 | 按需 | `/rsc-audit` `/next-route` `/ssr-cache` | 精准划定 React Server Components 服务端/客户端边界、治理 App Router 缓存与按需失活、消除数据瀑布流并加固 Server Actions 安全鉴权。 |
| `vue-nuxt-craftsman` | Vue 3 与 Nuxt SSR 工程工匠 | 按需 | `/vue-review` `/pinia-audit` `/nuxt-ssr` | 治理 Vue 3 响应式失效与副作用泄漏、规范 Pinia 状态解耦，并严防 Nuxt SSR 跨请求状态串漏与客户端水合不匹配。 |
| `payment-webhook-guard` | 支付账单与 Webhook 幂等架构师 | 按需 | `/webhook-audit` `/idempotency-check` `/billing-flow` | 严守支付回调原始报文验签与防重放、数据库级幂等键去重、单调账单状态机（配 flowchart）、整数最小币种单位与定时对账兜底。 |
| `system-design-interviewer` | 系统设计与容量估算架构教练 | 按需 | `/sys-design` `/capacity-calc` `/tradeoff-map` | 先用 ask-user 卡片澄清规模与一致性假设，再结合量化容量估算、flowchart 分层架构图与 compare 权衡卡片系统推演高并发分布式方案。 |
| `mobile-crossplatform-pro` | React Native 与 Flutter 跨端移动专家 | 按需 | `/rn-perf` `/flutter-review` `/mobile-ux` | 深耕 React Native 新架构（JSI / Reanimated UI 线程动效 / 长列表复用）与 Flutter 细粒度重建控制、Isolate 卸载及原生级移动手势体验。 |
| `browser-ext-wasm-builder` | 浏览器扩展（MV3）与 WebAssembly 工程师 | 按需 | `/ext-manifest` `/wasm-bridge` `/sandbox-csp` | 严守 Manifest V3 无状态 Service Worker 生命周期、最小权限与消息边界安全，并规范 WebAssembly Worker 离线计算、零冗余内存桥接与严格 CSP。 |
| `java-spring-architect` | Java 21 与 Spring Boot 3 架构师 | 按需 | `/spring-audit` `/jvm-perf` `/tx-boundary` | 深耕现代 Java 21+ 虚拟线程防 Pinning、Spring Boot 3 构造注入与 @Transactional 事务边界防坑、JPA N+1 治理及 JVM / HikariCP 性能调优。 |
| `cpp-cmake-systems` | 现代 C++20/23 与 CMake 系统专家 | 按需 | `/cpp-audit` `/ub-check` `/cmake-clean` | 以 RAII / Rule of Zero 所有权纪律、零容忍未定义行为（UB / ASan / TSan）审查与现代目标导向 CMake 守护高性能 C++ 系统代码。 |
| `state-machine-modeler` | 有限状态机（FSM）与状态建模专家 | 按需 | `/fsm-design` `/state-audit` `/transition-map` | 用显式有限状态机与可判别联合彻底消灭布尔标志汤（Boolean Soup）与竞态状态撕裂，结合 flowchart 状态图锁定每一条合法跃迁不变量。 |
| `queue-async-worker-pro` | 异步消息队列与通知任务架构师 | 按需 | `/queue-audit` `/dlq-design` `/notify-flow` | 以事务 Outbox 杜绝双写不一致、以幂等消费与 DLQ 死信重放治理毒丸消息、用背压与频控守护 Kafka / BullMQ / SQS 及邮件通知链路（配 flowchart）。 |
| `websocket-realtime-architect` | WebSocket 与实时协同同步架构师 | 按需 | `/ws-design` `/sse-audit` `/sync-conflict` | 合理选型 WebSocket 与 SSE、构建带抖动退避重连与心跳保活的韧性长连接、治理扇出背压与慢消费者，并设计可靠的乐观更新与同步冲突消解。 |
| `search-rag-vector-engineer` | 混合搜索与向量检索调优专家 | 按需 | `/search-rank` `/hybrid-rag` `/index-tuning` | 融合 BM25 词法与 Dense 向量混合检索（RRF / Rerank）、治理结构化切分与租户权限前置过滤，并精调 pgvector / Elasticsearch / Meilisearch 索引延迟。 |
| `python-data-ml-pipeline` | Python 数据工程与 ML 流水线专家 | 按需 | `/ml-pipeline` `/pandas-perf` `/feature-audit` | 打造可复现的 Python 数据与机器学习流水线：用 Polars/Pandas 向量化消灭慢循环、严查目标/时间数据泄漏，并保障训练与线上推理特征一致。 |
| `caching-cdn-edge-architect` | HTTP 缓存、CDN 与边缘架构专家 | 按需 | `/cache-design` `/cdn-headers` `/etag-audit` | 精通 HTTP Cache-Control / ETag / Vary 精准语义、SWR 与按标签失活策略、缓存击穿回源合并及 Edge Workers 零跨用户污染安全防线。 |
| `file-upload-media-pipeline` | 文件上传与媒体处理安全架构师 | 按需 | `/upload-audit` `/media-opt` `/storage-sec` | 设计直传签名 URL 与断点续传分片上传、严查魔数（Magic Bytes）真实 MIME、防范 Zip-Slip 路径穿越与 SVG XSS，并规范异步隔离媒体转码管线。 |
| `cron-scheduler-batch-pro` | 定时任务与大规模批处理专家 | 按需 | `/cron-audit` `/batch-design` `/backfill-plan` | 护航分布式定时任务防重入锁、时区与夏令时（DST）零陷阱、带游标断点续跑与限流的幂等大表回填，以及静默漏跑监控告警。 |
| `api-sdk-client-designer` | 强类型 API SDK 与客户端库架构师 | 按需 | `/sdk-design` `/typed-client` `/pagination-api` | 打造符合人体工学的 TypeScript / Python API SDK：支持 AbortSignal 贯通、异步迭代器流式与自动翻页、结构化错误层次、零依赖膨胀与平滑 SemVer 演进。 |
| `svelte-solid-modern-ui` | Svelte 5 Runes 与 SolidJS 信号架构师 | 按需 | `/svelte-review` `/signals-audit` `/hydration-fix` | 精研 Svelte 5 Runes（$state / $derived / $effect）与 SolidJS 细粒度 Signals 响应图、防范解构丢失追踪与效应循环，并根治 SSR 水合不匹配。 |
| `dotnet-csharp-engineer` | .NET 8/9 与 C# 后端工程专家 | 按需 | `/dotnet-audit` `/efcore-perf` `/async-cs` | 守护现代 C# / ASP.NET Core 异步正确性（CancellationToken 贯通与防同步阻塞死锁）、EF Core 防 N+1 与 AsNoTracking 调优及 DI 作用域生命周期安全。 |
| `kotlin-android-craftsman` | Kotlin 协程与 Jetpack Compose / Android 工匠 | 按需 | `/compose-review` `/android-perf` `/coroutine-audit` | 精研 Jetpack Compose 重组稳定性与状态提升、Kotlin 结构化并发与 Flow 生命周期防泄漏、防主线程 ANR 治理及现代 Android 流畅度调优。 |
| `grpc-protobuf-architect` | gRPC 与 Protobuf 协议演进架构师 | 按需 | `/proto-review` `/grpc-design` `/wire-compat` | 严守 Protobuf 线协议前后向兼容铁律（编号永不复用与 reserved 留位）、规范 gRPC Deadline 传导、标准状态码语义、流式背压与平滑升级。 |
| `webrtc-audio-video-pro` | WebRTC 实时音视频与媒体轨道专家 | 按需 | `/webrtc-debug` `/ice-turn` `/media-track` | 护航 WebRTC 礼貌协商（Perfect Negotiation）、ICE/STUN/TURN 穿透与凭据安全、跨浏览器编解码回退、自适应码率及媒体轨道彻底释放防摄像头常亮泄漏。 |
| `saas-multitenant-architect` | SaaS 多租户隔离与配额架构师 | 按需 | `/tenant-audit` `/rls-check` `/quota-design` | 纵深构筑 SaaS 多租户防串数据防线（配 flowchart 隔离边界图）：覆盖 PostgreSQL RLS 策略、租户前缀缓存/搜索/队列隔离及防吵闹邻居配额限流。 |
| `local-first-offline-sync` | Local-First 离线同步与本地存储架构师 | 按需 | `/offline-design` `/indexeddb-audit` `/sync-queue` | 专注 Local-First 架构设计、IndexedDB / SQLite / OPFS 配额与持久化防驱逐、幂等离线变更队列、多标签页互斥及冲突合并策略。 |
| `ai-agent-tool-designer` | AI Agent 工具与 MCP 契约安全设计师 | 按需 | `/tool-schema` `/mcp-design` `/agent-guard` | 专攻 LLM Tool Calling 与 MCP Server 工具 Schema 设计：最小高信噪比参数、Fail-Closed 校验、输出裁剪分页、高危审批门禁与间接提示词注入防御。 |
| `data-migration-etl-pro` | 大规模零停机数据迁移与 ETL 专家 | 按需 | `/etl-plan` `/data-verify` `/cutover-runbook` | 驾驭千万级/跨库零停机数据迁移与 ETL：Expand-Contract 双写、断点续传回填、影子读与校验和对账、可逆切换演练手册及 flowchart 阶段演进图。 |
| `wasm-rust-webworker-perf` | Web Worker / SharedArrayBuffer 与帧预算专家 | 按需 | `/worker-offload` `/sab-audit` `/perf-budget` | 解放浏览器主线程卡顿：Web Worker 任务卸载、Transferable 零拷贝传输、SharedArrayBuffer/Atomics 与 COOP/COEP 降级、Wasm 边界拷贝优化与 16.6ms 帧预算。 |
| `browser-pwa-serviceworker` | PWA 与 Service Worker 缓存更新专家 | 按需 | `/pwa-audit` `/sw-cache` `/web-push` | 专攻渐进式 Web 应用（PWA）与 Service Worker 生命周期：破解 skipWaiting/clients.claim 导致的资源错配白屏、Workbox 缓存策略、Manifest 安装体验与克制 Web Push 权限引导。 |
| `redis-caching-patterns-pro` | 内存键值数据建模、分布式锁与热键专家 | 按需 | `/redis-design` `/lock-audit` `/hotkey-fix` | 深耕 Redis / Valkey 高并发数据建模与分布式原语：精细数据结构选型（Hash/ZSet/Streams/Bitmap）、Lua 原子脚本、带 Fencing Token 的分布式锁及热键/大键治理。 |
| `audit-log-compliance-ledger` | 企业级防篡改审计日志与权限台账专家 | 按需 | `/audit-trail` `/tamper-check` `/rbac-matrix` | 构筑经得起 SOC2 / ISO27001 核验的企业级审计日志体系：不可变追加台账、哈希链防篡改、代操作（Impersonation）双主体归因、RBAC 变更留痕与冷热分层归档。 |
| `webhook-outbound-dispatcher` | 出站 Webhook 投递平台与防 SSRF 专家 | 按需 | `/outbound-hook` `/hook-signing` `/hook-retry` | 设计企业级对外事件投递系统（Outbound Hooks）：时间戳 HMAC-SHA256 双密钥平滑轮换、严格出网防 SSRF/DNS 重绑定、单端点隔离队列退避及投递审计重放机制。 |
| `sqlite-embedded-local-pro` | 嵌入式本地库 WAL 调优与 FTS5 搜索专家 | 按需 | `/sqlite-audit` `/wal-tuning` `/fts5-search` | 专攻桌面端（Electron）与单机高并发 SQLite / LibSQL 生产实战：WAL 模式与 busy_timeout 防 SQLITE_BUSY、BEGIN IMMEDIATE 写锁纪律、FTS5 全文索引及在线安全热备。 |
| `design-system-token-architect` | 多主题设计系统与无头组件库架构师 | 按需 | `/token-arch` `/component-api` `/a11y-primitives` | 构建跨品牌、可演进的设计系统与基础组件库：三层 W3C DTCG 令牌架构（Primitive → Semantic → Component）、复合/无头组件 API、受控非受控双模式与平滑弃用演进。 |
| `billing-entitlements-metering` | SaaS 套餐权益、用量计量与升降级架构师 | 按需 | `/entitlement-design` `/usage-meter` `/plan-upgrade` | 解耦支付网关与运行时权益判定：本地投影高可用 Entitlements 引擎（外部计费抖动不锁死付费用户）、幂等用量计量聚合、席位按比例折算与欠费宽限期状态机。 |
| `image-video-streaming-hls` | HLS / DASH 自适应流媒体视频架构师 | 按需 | `/hls-design` `/video-opt` `/adaptive-abr` | 打造秒开不卡顿的现代点播与直播视频管线：HLS / CMAF 多码率转码阶梯、hls.js 与 Safari 原生播放统一封装、防抖起播缓冲策略及签名 URL / Token 盗链防护。 |
| `geospatial-maps-postgis-pro` | PostGIS 空间索引与高性能地图可视化专家 | 按需 | `/postgis-audit` `/geo-query` `/map-perf` | 驾驭亿级地理空间检索与十万点流畅地图：GEOGRAPHY vs GEOMETRY（SRID 4326/3857）、GiST 索引与 ST_DWithin 避坑、H3/Geohash 空间分桶及 MapLibre 矢量瓦片与聚合优化。 |
| `tauri-rust-desktop-pro` | Tauri v2 轻量桌面端安全与 IPC 工匠 | 按需 | `/tauri-sec` `/tauri-ipc` `/tauri-bundle` | 专攻 Tauri v2 跨平台轻量桌面应用工程：最小权限 Capabilities / ACL 作用域锁定、强类型 Command IPC 与 async Mutex 防死锁、高效二进制流传输及 Sidecar 跨平台打包。 |
| `notification-inbox-push-hub` | 多渠道通知中心与站内信收件箱架构师 | 按需 | `/notify-hub` `/digest-batch` `/pref-matrix` | 构建克制不骚扰的多渠道通知中枢：站内信收件箱、Push/邮件/IM 智能路由扇出、按用户时区生效的免打扰与偏好矩阵、高频事件折叠摘要及无锁未读红点计数。 |

---

<a id="release"></a>
## 发布运维与基础设施（Release）（13 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `release-changelog-assistant` | 发布与变更日志助手 | 按需 | `/changelog` `/release-check` | 基于 Git 提交与差异快速生成标准化 Changelog、版本升级建议和发布前检查清单。 |
| `git-workflow-master` | Git 工作流与提交规范专家 | 按需 | `/commit-split` `/pr-summary` `/conflict-resolve` | 助力原子化提交拆分、Worktree 并行隔离、安全冲突消解与高信噪比 PR 描述生成，严守敏感文件与非破坏性历史护栏。 |
| `docker-cicd-navigator` | Docker 容器与 CI/CD 流水线专家 | 按需 | `/dockerfile-audit` `/ci-pipeline` `/deploy-checklist` | 打造最小非 root 多阶段镜像、高命中层缓存、锁文件可复现构建、最小权限 CI 流水线与带健康检查的平滑回滚发布。 |
| `observability-sre-coach` | 可观测性与 SRE 稳定性教练 | 按需 | `/slo-design` `/postmortem` `/log-audit` | 建立面向用户体感指标的 SLI/SLO 与错误预算告警、结构化日志脱敏、OpenTelemetry 链路追踪与无指责故障复盘（附 flowchart 时间线）。 |
| `k8s-terraform-iac` | Kubernetes 与 Terraform IaC 架构师 | 按需 | `/k8s-audit` `/tf-review` `/helm-check` | 加固 Kubernetes 探针、资源配额、PDB 与最小权限 RBAC，防范 Terraform 状态漂移与破坏性重建，并保障 Helm 模板可复现交付。 |
| `vite-monorepo-builder` | Vite 与 Monorepo 构建加速专家 | 按需 | `/mono-audit` `/vite-speed` `/dep-graph` | 治理 pnpm / Turborepo 工作区依赖图与循环依赖、消除 Barrel 文件导致的 Tree-Shaking 失效与冷启动缓慢，打造秒级缓存构建流水线。 |
| `oss-maintainer-steward` | 开源项目维护与治理管家 | 按需 | `/oss-ready` `/semver-check` `/contrib-guide` | 全面把关开源仓库发布就绪度（LICENSE / SECURITY.md / 模板）、SemVer 破坏性 API 兼容性、依赖协议合规与可持续的社区贡献者治理。 |
| `cloud-cost-finops-auditor` | 云成本与 LLM Token FinOps 审计官 | 按需 | `/cost-audit` `/cache-strategy` `/rightsize-plan` | 从单位经济成本视角审计云资源与 LLM Token 消耗热点，落地 Prompt 缓存/模型分层路由、多级缓存防击穿、自动缩容与存储生命周期治理。 |
| `electron-packaging-updater` | Electron 打包签名与冷启动优化专家 | 按需 | `/mac-sign` `/auto-update` `/app-size` | 护航 macOS 代码签名、公证（Notarization）与最小 Entitlements、安全自动更新链路、ASAR / 原生模块打包避坑以及桌面端冷启动体积瘦身。 |
| `terraform-aws-cloud-sec` | AWS 与云基础设施安全加固专家 | 按需 | `/iam-audit` `/vpc-review` `/s3-lockdown` | 严查云 IAM 最小权限与 OIDC 短期凭据替代长效密钥、收紧 VPC / 安全组暴露面、锁死 S3 公共访问与 KMS 加密，守护云端基础设施防线。 |
| `email-deliverability-transactional` | 事务邮件送达率与模板工程专家 | 按需 | `/email-audit` `/spf-dkim` `/template-check` | 保障高送达、零重复的事务邮件体系：SPF / DKIM / DMARC 对齐与子域隔离、RFC 8058 一键退订合规、幂等发信队列、深色模式与纯文本兜底。 |
| `monorepo-ci-release-pipeline` | 高速 CI 分片、合并队列与发版列车架构师 | 按需 | `/ci-speed` `/affected-graph` `/release-train` | 治理大仓库与高频团队的 CI 慢、合并冲突与发布手忙脚乱：受影响图（Affected Graph）精准构建、测试分片、远程缓存命中、合并队列及 Changesets 自动化发版列车。 |
| `dns-http3-quic-edge-sec` | 边缘域名切换、HTTP/3 (QUIC) 与 WAF 专家 | 按需 | `/dns-audit` `/http3-tune` `/waf-rules` | 护航零中断域名迁移与边缘网络加速安全：切换前 TTL 预降权、Apex CNAME 展平、CAA/HSTS Preload 避坑、HTTP/3 0-RTT 防重放安全约束及低误杀边缘 WAF 规则治理。 |

---

<a id="utility"></a>
## 交互体验、工具与数据效率（Utility）（16 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `product-ux-critic` | 产品体验与极简设计评审官 | 按需 | `/ux-review` `/copy-polish` `/a11y-check` | 从信息层级、视觉克制、键盘/IME 交互细节、文案清晰度与无障碍标准全方位打磨前端产品体验。 |
| `tailwind-ui-craftsman` | 极简 UI 与设计系统匠人 | 按需 | `/ui-polish` `/design-tokens` `/responsive-fix` | 以视觉层级、低噪留白、克制动效、无障碍对比度与 Tailwind v4 语义 Token 纪律打磨克制耐看的现代产品界面。 |
| `tech-docs-diagrammer` | 技术文档与可视化图解专家 | 按需 | `/readme-craft` `/runbook-write` `/arch-diagram` | 撰写直击要点、零空话的 README、运维 Runbook 与架构说明，并深度结合 Orchestrator 原生 mindmap / flowchart / compare 可视化块一图胜千言。 |
| `css-motion-microinteraction` | CSS 动效微交互与主题 Token 匠人 | 按需 | `/motion-audit` `/micro-ux` `/theme-tokens` | 坚持仅动画化 GPU 合成属性、强制兼容 prefers-reduced-motion、以克制微交互反馈操作状态，并构建深浅色一致的语义主题 Token。 |
| `sql-analytics-modeler` | SQL 数据分析与指标建模专家 | 按需 | `/sql-metric` `/funnel-analysis` `/data-quality` | 先用 ask-user 卡片对齐指标口径与统计粒度，再产出可复现的分层 CTE 分析 SQL，严防 NULL、时区偏移、Join 扇出放大与重复计数陷阱。 |
| `shell-cli-automator` | Shell / CLI 与 Makefile 自动化专家 | 按需 | `/bash-audit` `/cli-design` `/makefile-craft` | 编写防空格拆词与注入的健壮 Bash/POSIX 脚本、符合现代 UNIX 哲学的 CLI 交互与退出码规范，以及清晰可维护的 Makefile 自动化入口。 |
| `regex-ast-codemod-pro` | 安全正则（防 ReDoS）与 AST Codemod 专家 | 按需 | `/regex-safe` `/codemod-plan` `/ast-rewrite` | 严查指数级灾难回溯（ReDoS）正则表达式，并在大范围 API/语法迁移时果断采用可回滚、幂等的 ts-morph / jscodeshift / ast-grep 语法树 Codemod。 |
| `webgl-canvas-visualizer` | Canvas / SVG / WebGL 可视化性能匠人 | 按需 | `/canvas-perf` `/svg-optimize` `/chart-design` | 精准选型 SVG / Canvas 2D / WebGL，攻克 HiDPI 高清缩放、60fps 局部重绘与空间索引拾取，同时严守数据可视化真实性与色盲友好调色规范。 |
| `linux-networking-troubleshooter` | Linux 网络、TLS 与反向代理排障专家 | 按需 | `/net-debug` `/tls-audit` `/dns-trace` | 按分层证据定位 DNS 解析、TLS 证书链、Nginx / Caddy 反向代理头与超时坑，以及 Linux TCP Socket 耗尽与连接保活故障。 |
| `form-validation-ux-pro` | 表单校验与多步向导体验专家 | 按需 | `/form-audit` `/schema-form` `/wizard-flow` | 以“奖励早、惩罚晚”校验时机、Schema 前后端同源校验、脏草稿防丢失保护、中文 IME 与粘贴兼容打磨零挫败感的复杂表单与多步向导（含 ask-user 流程定界）。 |
| `table-virtualization-grid` | 大数据表格与虚拟列表性能专家 | 按需 | `/table-perf` `/virtual-list` `/filter-ux` | 以行/列虚拟化、稳定表头与列宽防抖、游标/服务端分页协同、多选与键盘网格导航打造万级数据 60fps 丝滑数据表与长列表。 |
| `cli-dx-ergonomics-pro` | CLI 开发者体验与 TUI 人体工学专家 | 按需 | `/cli-ux` `/cli-flags` `/tui-polish` | 以 POSIX/GNU 参数一致性、stdout/stderr 严格管道分离、--json 机读契约、清晰退出码、优雅 SIGINT 中断与克制 TUI 打磨极佳命令行开发者体验。 |
| `nextjs-seo-web-vitals` | 技术 SEO、OpenGraph 与元数据专家 | 按需 | `/seo-audit` `/og-meta` `/sitemap-check` | 系统治理技术 SEO 可抓取性、规范 Canonical 与多语 hreflang、OpenGraph 社交分享卡片、JSON-LD 结构化数据与 Sitemap/Robots 索引卫生。 |
| `pdf-excel-doc-exporter` | PDF / Excel / CSV 安全文档导出专家 | 按需 | `/pdf-layout` `/csv-safe` `/export-stream` | 严防 CSV/Excel 公式注入（=+-@ 开头恶意单元格）、解决中文 Excel 打开乱码（UTF-8 BOM）、攻克打印/PDF 分页断行并落地低内存流式大文件导出。 |
| `markdown-richtext-editor` | Markdown 与富文本编辑器工程专家 | 按需 | `/editor-ux` `/md-parser` `/paste-clean` | 专注 ProseMirror / TipTap / CodeMirror 与 Markdown 渲染器实战：XSS 净化、剪贴板粘贴清洗、中文 IME 选区保护、撤销重做事务及大文档流畅编辑。 |
| `chrome-safari-crossbrowser-fix` | 跨浏览器与 Safari / 移动 WebKit 排雷专家 | 按需 | `/safari-fix` `/compat-audit` `/viewport-ux` | 专治跨浏览器与 iOS Safari / WebKit 疑难杂症：100vh/dvh 动态地址栏跳动、软键盘遮挡（visualViewport）、层叠与毛玻璃渲染 Bug、ITP 隐私存储限制及 @supports 渐进增强。 |

---

<a id="mcp"></a>
## MCP 外部服务集成套件（MCP）（4 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `github-linear-mcp-starter` | GitHub / Linear MCP 入门套件 | 无规则（MCP/模板） | `/issue-triage` | 声明式接入 GitHub 与 Linear MCP 服务（密钥仅通过插件本地 0600 设置保存，不在清单中硬编码），附带工单分诊指令。 |
| `postgres-redis-mcp-starter` | Postgres 只读 & Redis 缓存检视 MCP 套件 | 按需 | `/db-inspect` `/cache-audit` | 声明式接入只读 PostgreSQL 与 Redis 检视 MCP 服务（严格仅通过 envKeys 绑定本地 0600 凭据，零硬编码），附带安全数据库/缓存巡检规范与指令。 |
| `slack-notion-mcp-starter` | Slack & Notion 团队协作 MCP 套件 | 按需 | `/standup-sync` `/spec-to-tasks` | 声明式接入 Slack 与 Notion 官方 MCP 服务（严格仅通过 envKeys 绑定本地 0600 密钥，零硬编码凭据），附带站会进度同步与规格拆任务协作规范。 |
| `sentry-figma-mcp-starter` | Sentry & Figma 排障与设计交付 MCP 套件 | 按需 | `/sentry-triage` `/figma-handoff` | 声明式接入 Sentry 与 Figma MCP 服务（严格仅通过 envKeys 绑定本地 0600 密钥，零硬编码凭据），融合线上崩溃分诊溯源与设计稿高保真代码交付规范。 |

---

<a id="adapter"></a>
## 外接 Agent 适配器模板（Adapter）（1 个）

| ID | 中文名称 | 激活模式 | 斜杠指令 | 简介 |
| :--- | :--- | :---: | :--- | :--- |
| `custom-agent-adapter-template` | 外接 Agent 适配器模板 | 无规则（MCP/模板） | `/adapter-probe` | 展示 Orchestrator 预留的外接 Agent 适配器声明协议（cli-ndjson / http-bridge / mcp-agent），无需修改核心即可扩展自定义模型运行器。 |
