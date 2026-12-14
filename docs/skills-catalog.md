# Orchestrator 内置技能

优先按工作任务安装一组。仓库内置 16 个主力技能、32 个专项技能，另保留代码审查、架构决策、发布检查和两个扩展示例。安装按工作区或全局生效，目录调整不会卸载或覆盖本地副本。

新会话仅在安装并启用后加载需求澄清和代码审查两项常驻规则。其他技能按指令或关键词激活。恢复原生会话时只追加命中的按需技能。输入框选择指令后，只有另外填写的内容会触发其他关键词。详见 [插件 SDK](./plugin-sdk.md)。

例如排查一次切换会话后消息被覆盖的问题，先用 `/race-audit` 还原回调顺序，再用 `/repro-test` 写出复现用例并验证修复。可以在回合中查看实际激活的技能。

## 主力组合

### 需求与代码改造

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `interactive-clarifier` | AI 需求访谈与提问助手 | `/clarify` `/brainstorm` `/prd-interview` |
| `legacy-code-archaeologist` | 代码导读与调用链 | `/repo-tour` `/trace-flow` `/tech-debt-map` |
| `safe-refactoring-coach` | 渐进重构 | `/refactor-plan` `/extract-module` `/dead-code-clean` |
| `git-workflow-master` | Git 工作流 | `/commit-split` `/pr-summary` `/conflict-resolve` |

### 排错与回归测试

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `bug-detective` | 缺陷复现与修复 | `/debug` `/repro-test` `/perf-audit` |
| `test-craftsman` | 测试设计与边界用例 | `/gen-tests` `/edge-cases` `/test-audit` |
| `concurrency-reliability-auditor` | 并发与资源生命周期 | `/race-audit` `/leak-check` `/resilience-review` |
| `state-machine-modeler` | 状态机与任务恢复 | `/fsm-design` `/state-audit` `/transition-map` |

### 桌面与前端

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `electron-desktop-guardian` | Electron 安全与进程管理 | `/electron-sec` `/preload-audit` `/lifecycle-check` |
| `react-perf-specialist` | React 渲染性能 | `/perf-react` `/memo-audit` `/bundle-diet` |
| `markdown-richtext-editor` | Markdown 与输入编辑 | `/editor-ux` `/md-parser` `/paste-clean` |
| `typescript-strict-guru` | TypeScript 类型与边界 | `/type-narrow` `/zod-boundary` `/eliminate-any` |

### 接口与插件开发

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `api-contract-architect` | API 与 IPC 契约 | `/api-design` `/ipc-contract` `/compat-check` |
| `skill-plugin-author` | Orchestrator 插件开发 | `/create-skill` `/create-plugin` `/audit-plugin` |
| `ai-agent-tool-designer` | Agent 工具与权限 | `/tool-schema` `/mcp-design` `/agent-guard` |
| `privacy-pii-compliance` | 隐私与日志脱敏 | `/pii-audit` `/log-redact` `/privacy-check` |

## 专项技能

### 构建、交付与维护

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `docker-cicd-navigator` | 容器与 CI | `/dockerfile-audit` `/ci-pipeline` `/deploy-checklist` |
| `tech-docs-diagrammer` | 工程文档与图解 | `/readme-craft` `/runbook-write` `/arch-diagram` |
| `shell-cli-automator` | Shell 与命令行工具 | `/bash-audit` `/cli-design` `/makefile-craft` |
| `vite-monorepo-builder` | Vite 与工作区构建 | `/mono-audit` `/vite-speed` `/dep-graph` |
| `regex-ast-codemod-pro` | 正则与批量代码迁移 | `/regex-safe` `/codemod-plan` `/ast-rewrite` |
| `oss-maintainer-steward` | 开源维护与版本兼容 | `/oss-ready` `/semver-check` `/contrib-guide` |
| `electron-packaging-updater` | Electron 打包与更新 | `/mac-sign` `/auto-update` `/app-size` |
| `supply-chain-sbom-guardian` | 依赖与软件物料清单 | `/dep-audit` `/sbom-check` `/lockfile-sec` |

### 运行时、Agent 与服务

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `node-service-engineer` | Node.js 运行时 | `/node-perf` `/stream-audit` `/graceful-shutdown` |
| `security-threat-modeler` | 威胁建模与权限检查 | `/threat-model` `/ssrf-check` `/authz-review` |
| `multi-agent-orchestrator` | 多模型协作与结论汇总 | `/red-team` `/synth-report` |
| `llm-eval-prompt-engineer` | 模型评测与结构化输出 | `/prompt-eval` `/rag-audit` `/structured-output` |
| `observability-sre-coach` | 可观测性与故障复盘 | `/slo-design` `/postmortem` `/log-audit` |
| `cloud-cost-finops-auditor` | 云成本与模型用量 | `/cost-audit` `/cache-strategy` `/rightsize-plan` |
| `api-sdk-client-designer` | API 客户端与第三方对接 | `/sdk-design` `/typed-client` `/pagination-api` |
| `incident-warroom-commander` | 线上故障响应 | `/triage-now` `/mitigate-plan` `/status-update` |
| `ai-workflow-architect` | Agent 工作流设计 | `/agent-workflow` `/eval-rubric` `/human-loop` |
| `cryptography-secrets-kms-pro` | 密钥管理与轮换 | `/crypto-audit` `/secret-rotate` `/envelope-enc` |

### 界面与浏览器

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `tailwind-ui-craftsman` | 界面布局与动效 | `/ui-polish` `/design-tokens` `/responsive-fix` |
| `a11y-i18n-specialist` | 无障碍与国际化 | `/i18n-audit` `/wcag-check` `/rtl-layout` |
| `playwright-e2e-tester` | Playwright 端到端测试 | `/e2e-plan` `/playwright-fix` `/flake-hunt` |
| `chrome-devtools-web-debugger` | 浏览器性能诊断 | `/cwv-audit` `/heap-leak` `/cors-debug` |
| `webgl-canvas-visualizer` | 图形渲染与 SVG | `/canvas-perf` `/svg-optimize` `/chart-design` |
| `form-validation-ux-pro` | 表单与多步向导 | `/form-audit` `/schema-form` `/wizard-flow` |
| `table-virtualization-grid` | 表格与虚拟列表 | `/table-perf` `/virtual-list` `/filter-ux` |
| `wasm-rust-webworker-perf` | Worker 与主线程性能 | `/worker-offload` `/sab-audit` `/perf-budget` |

### 数据与存储

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `database-migration-guard` | 数据库迁移与查询 | `/schema-review` `/zero-downtime-migration` `/query-optimize` |
| `sql-analytics-modeler` | SQL 分析与指标口径 | `/sql-metric` `/funnel-analysis` `/data-quality` |
| `file-upload-media-pipeline` | 附件与媒体处理 | `/upload-audit` `/media-opt` `/storage-sec` |
| `pdf-excel-doc-exporter` | 文档与表格导出 | `/pdf-layout` `/csv-safe` `/export-stream` |
| `local-first-offline-sync` | 本地存储与离线同步 | `/offline-design` `/indexeddb-audit` `/sync-queue` |
| `datetime-timezone-i18n` | 日期与时区 | `/tz-audit` `/dst-check` `/calendar-logic` |

## 通用审查与发布

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `code-review-toolkit` | 代码审查工具箱 | `/pr-review` `/security-audit` |
| `architecture-adr-writer` | 架构决策与方案设计 | `/adr` `/design-doc` |
| `release-changelog-assistant` | 发布与变更日志 | `/changelog` `/release-check` |

## 扩展示例

这两个包提供配置声明和指令模板。连接 MCP 服务需要宿主实现，运行外接 Agent 需要先注册适配器工厂。

| 插件 ID | 用途 | 指令 |
| --- | --- | --- |
| `github-linear-mcp-starter` | GitHub / Linear MCP 配置示例 | `/issue-triage` |
| `custom-agent-adapter-template` | 外接 Agent 适配器模板 | `/adapter-probe` |
