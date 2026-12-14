# Orchestrator

参与开发或接手任务的 Agent 请先查看[开发要求与限制](docs/agent-requirements.md)，按任务核对权限、验收方法和交接基线。

> 纯本地 macOS 桌面多智能体工程工作台 —— 主打 **「一个模型规划 → 另一个模型在隔离分支实现与测试 → 人工审阅 Diff 决定是否合并」** 的多模型协同闭环，融合 **并行只读对比 / 每模型独立 Worktree 改代码**、**AI 群聊与可视画布**、**内置文件编辑与实时预览** 以及 **Git Checkpoint 回滚与估算用量熔断**。

![Platform](https://img.shields.io/badge/platform-macOS-1c1b19?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-35-47848F?style=flat-square)
![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=flat-square)

Orchestrator 不是简单的多模型聊天壳，也不依赖远程中转服务器或云端托管，而是**直接调用你本机已安装并登录的官方 CLI**。每个模型按参与者独立维护原生 Session、官方 KV 缓存与增量游标，在同一个工程上下文里完成**规划、隔离执行、测试验证与 Diff 验收**。

---

## 核心工作流：为什么不只是「开两个终端」

典型端到端协作闭环（已由 [`tests/workflowE2E.test.ts`](tests/workflowE2E.test.ts) 集成测试覆盖）：

1. **隔离分支启动**：在 Git 项目中一键创建 **Worktree 隔离会话**，主工作区保持干净不受干扰。
2. **模型 A 只读规划（`plan`）**：用擅长架构与拆解的模型（如 Codex）只读分析代码并输出修复/改造计划，在末尾 `@` 指定执行模型。
3. **人工确认交接（可切权限）**：开启「确认放行」后，交接前暂停给你把关——支持补充要求、更换接棒模型/思考强度，并一键将权限从 `仅规划` 切换为 `自动编辑 / 全自动`。
4. **模型 B 增量接棒实现与测试**：系统只同步增量上下文，保留各自原生 Session 与 KV 缓存；执行模型（如 DeepSeek）直接在隔离 Worktree 中改代码并跑通测试。
5. **按轮审阅 Diff，人工拍板合并或回滚**：每轮代码改动自动生成无侵入 **Git Checkpoint Diff**，确认无误后一键将隔离分支合并回主分支，不满意则一键回滚或丢弃分支。

---

## 核心特性

### 1. 多模型协作：顺序接力 / 安全并行对比 + 独立 AI 群聊
- **随时 `@` 跨模型增量交接**：在输入框使用 `@模型`（支持 `@模型:high` 临时指定思考强度）把进度交接给另一模型，系统仅同步未读增量消息并保留各自原生 Session 与 KV 缓存。
- **顺序接力与人工门禁**：支持「自动放行 / 确认放行 / 仅手动」三种交接策略；确认放行卡片支持临时修改接棒模型、思考强度与接棒权限（`仅规划 → 自动编辑`），并支持折叠中间过程突出最终汇报。
- **安全并行对比（默认只读 / 可选独立 Worktree）**：
  - **只读对比（默认）**：同时向 2+ 模型派发同题方案或分析时，默认以 `仅规划（plan）` 模式运行（沙箱只读或 CLI 规划模式，视具体 CLI 能力而定），避免多个模型同时改写同一目录；**不具备原生只读/规划模式的 CLI（如 Devin）已被禁止进入共享目录的只读对比**，需切到独立 Worktree 隔离运行。
  - **分 Worktree 改代码（显式开启）**：在干净的 Git 仓库中可一键切换为每模型从同一锁定提交 SHA 分配独立临时 Worktree 分支，各模型互不覆盖、各自记录独立 Checkpoint Diff；审阅后点「采纳并合入代码」仅合入并清理赢家分支，其余候选分支保留供参考或显式确认后再清理。
- **独立 AI 群聊**：
  - 最多同时拉入 6 位不同平台的 AI 成员，自定义群聊主题与成员角色分工（架构师、前端、后端、审查官等）。
  - 支持 **自由讨论**（群内自由 `@` 接力互聊）、**轮流发言**（按序接龙）、**全员齐答**（并行只读独立回复）三种模式。
  - 讨论过程中支持随时输入插话，或按 `⌘Enter` 立即打断当前发言并注入新指令。

---

### 2. 八大本地编码智能体统一适配
自动检测本机已安装的 CLI、可用模型列表、上下文窗口大小、视觉支持与思考强度（`off` / `low` / `medium` / `high` / `xhigh` / `max`），并支持在设置中一键启用/停用或覆盖路径、附加参数与环境变量。

| 智能体 | 默认自动检测位置 | 调用方式 | 原生多轮恢复 | `plan` 模式只读边界 |
| --- | --- | --- | --- | --- |
| **DeepSeek Harness** | `dsh`（PATH）或 `/Applications/DeepSeek Harness.app/.../dsh` | `dsh --profile headless --json` | `--session-id` | 沙箱只读（`--sandbox read-only`） |
| **ZCode** | `zcode`（PATH）或 `/Applications/ZCode.app/.../zcode.cjs` | `zcode -p <prompt> --json --cwd <dir> --mode <mode>` | `--resume` | CLI 规划模式（`--mode plan`） |
| **Codex** | `codex`（PATH / Homebrew / ChatGPT.app 内置） | `codex exec --json --cd <dir>` | `codex exec resume <id>` | 沙箱只读（`--sandbox read-only`） |
| **Claude Code** | `claude`（PATH / Homebrew / `~/.local/bin`） | `claude -p --output-format stream-json --verbose` | `--resume` | CLI 规划模式（`--permission-mode plan`） |
| **Antigravity** | `agy`（PATH / `~/.local/bin/agy` / `Antigravity.app`） | `agy -p <prompt> --output-format stream-json` | `--resume` | CLI 规划模式（`--mode plan`） |
| **OpenCode** | `opencode`（PATH / Homebrew） | `opencode run --format json --dir <dir> --thinking` | `--session` | CLI 规划代理（`--agent plan`） |
| **Qoder** | `qodercli`（PATH / `~/.local/bin/qodercli`） | `qodercli -p <prompt> --output-format stream-json` | `--resume` | CLI 规划模式（`--permission-mode plan`） |
| **Devin** | `devin`（PATH / `~/.local/bin/devin`） | `devin --print -- <prompt>` | `--resume` | **无原生只读 CLI 模式**（仅提示词约束；禁止进入共享目录只读对比，需使用独立 Worktree） |

> **合规说明**：所有适配器均通过各厂商公开的本地 CLI 及其自身认证状态运行，不绕过认证、不抓包、不中转凭证。若 CLI 安装在非默认位置，可在「工作台设置（`⌘,`）」中自定义路径与环境变量。

---

### 3. 交互式可视化图谱画布（思维导图 / 流程图 / 方案对比）
在做架构设计、需求拆解、流程梳理或技术选型时，智能体可自动生成结构化可视代码块，并在右侧「图谱」工作台主动展开渲染：
- **思维导图（`mindmap`）**：支持双向均衡 / 向右树状布局切换、分支折叠与隐藏数量提示、状态色标（已完成 / 进行中 / 注意 / 风险 / 重点）、节点路径高亮。
- **架构 / 流程图（`flowchart`）**：支持横向（`LR`）/ 纵向（`TD`）拓扑排布、`subgraph` 分层分组、矩形 / 菱形判断 / 数据库圆柱 / 胶囊起止节点与连线标签。
- **方案对比卡片（`compare`）**：多套方案指标、优缺点与推荐结论并排呈现，点击「采纳此方案」即可回填对话继续落地。
- **丝滑画布交互**：`requestAnimationFrame` 零重渲染拖拽平移、滚轮缩放、自适应居中、源码切换、一键导出高清 SVG；点击任意节点可直接触发「深入展开 / 按此实现 / 细化此步骤 / 分析风险」。

---

### 4. 一体化右侧工作台（6 大核心面板）
- **文件（`⌘⇧E` / `⌘⇧F`）**：项目文件树、语法高亮代码预览、在线编辑保存、未保存改动保护、文件内搜索（`⌘F`）、全仓库代码搜索（`⌘⇧F`），以及点击行号区间一键引用（`#path:L10-L25`）。
- **图谱（`⌘⇧M`）**：当前会话所有思维导图、流程图与方案对比卡片的全屏画布与横向切换栏。
- **预览（`⌘⇧P`）**：自动识别项目前端目录与启动/编译脚本，内置实时预览浏览器、桌面 / 平板 / 手机视口切换、服务与页面 Console 日志收集、一键截图附加到输入框、报错一键发给模型修复。
- **变更（`⌘⇧G`）**：实时 Git 状态、单文件/全部暂存、Diff 审阅与提交；支持 **Git Worktree 隔离分支会话**（一键合并回主分支或清理），以及每次助手改动后的 **Checkpoint Diff 审阅与一键回滚**。
- **终端（`⌘⇧T`）**：内置项目目录交互终端，支持将终端输出一键发回输入框请模型排查。
- **协作**：查看当前会话已建立的各模型独立 Session、即时调节思考强度，以及编辑并同步统一项目规范文件 `AGENTS.md`。

---

### 5. 估算用量预警、熔断与智能上下文压缩（Cost Guard）
- **低损耗原生上下文**：正常对话全程保留原生 Session 与官方 KV 缓存，实时展示上下文占比、最近缓存命中率与本地加权估算用量。
- **高水位自动压缩 & `/compact`**：当上下文接近当前模型真实窗口上限（默认 85%）或手动输入 `/compact [保留重点]` 时，由模型在热缓存中提炼结构化工程摘要并在干净新窗口无缝续接，避免上下文爆炸与超限报错。
- **失控熔断安全网**：支持配置单轮估算加权 Token 上限、极端 API 步数上限、死循环检测与单轮最长耗时兜底。

> **估算说明**：Cost Guard 使用本地固定权重折算估算用量（未缓存输入 `1x`、缓存读 `0.1x`、缓存写 `1.25x`、输出 `3x`），且部分 CLI（如 Codex / ZCode / Devin）仅在一轮结束后上报完整用量。它适合做长任务预警、死循环停机与上下文压缩，**不代表官方订阅剩余额度（如 5 小时窗口配额）或真实账单**。

---

### 6. 桌面原生质感与防掉帧体验
- 温润浅色编辑风界面（Newsreader + DM Sans + Fira Code + 官方模型品牌 Logo），支持会话搜索、消息编辑重发、重试回滚、会话分叉（Fork）与 Markdown 导出。
- 面向 60Hz / 120Hz 高刷屏的 GPU 合成动效体系：侧栏与工作台滑入滑出脱离文档流避免逐帧重排、分栏与 SVG 画布拖拽采用 `requestAnimationFrame` 直写 DOM、手风琴折叠自动卸载重型 Diff、历史长会话切换免单条动画风暴，并完整支持系统 `prefers-reduced-motion`。

---

## 内置快捷指令与输入语法

在输入框中可随时使用以下快捷交互：

- `@模型` / `@模型:high` / `@all`：点名指定模型、覆盖思考强度或在群聊中全员响应
- `#文件路径`：模糊检索并引用项目文件
- 图片支持：点击 `+` 选择、直接 `⌘V` 剪贴板粘贴、拖拽图片文件或从内置预览一键截图

| 快捷指令 | 说明 |
| --- | --- |
| `/review` | 指派第一模型改代码，完成后自动交由第二模型逐项 Code Review |
| `/compare` | 多模型同题并行给出架构/实现方案与利弊对比 |
| `/fix` | 定位根因、实施最小修复并跑通构建或测试验证 |
| `/diff` | 基于当前工作区 `git diff` 做全面代码审查与提交建议 |
| `/mindmap` | 生成交互式思维导图（自动展开右侧图谱画布） |
| `/flow` | 生成交互式系统架构 / 业务流程图 |
| `/plan-map` | 先输出多方案对比卡片，再拆解推荐方案的落地思维导图 |
| `/compact` | 手动触发当前模型的智能工程摘要压缩并切换干净窗口 |

> 可在「工作台设置（`⌘,`）→ 快捷指令配方」中自由新增或定制自己的 `/` 模板。

---

## 常用快捷键（macOS）

| 快捷键 | 功能 |
| --- | --- |
| `⌘B` | 折叠 / 展开左侧边栏 |
| `⌘\` | 展开 / 收起右侧工作台 |
| `⌘⇧E` | 打开 / 切换内置文件预览器 |
| `⌘⇧F` | 聚焦全仓库代码内容搜索 |
| `⌘⇧M` | 打开 / 切换可视化图谱画布 |
| `⌘⇧P` | 打开 / 切换内置预览浏览器 |
| `⌘⇧G` | 打开 / 切换 Git 代码变更面板 |
| `⌘⇧T` | 打开 / 切换内置交互终端 |
| `⌘N` | 在当前项目新建会话 |
| `⌘,` | 打开工作台设置 |

---

## 快速开始

### 环境要求
- **操作系统**：macOS（Apple Silicon / Intel）
- **Node.js**：20 及以上
- **编码智能体**：本机至少安装并登录上述 8 款官方 CLI 中的任意一款

### 安装与开发启动

```bash
git clone https://github.com/coniqsss-png/Orchestrator.git
cd Orchestrator
npm install
npm run dev
```

### 常用脚本

```bash
npm run dev          # 启动开发模式（自动准备 Electron 运行时并应用 macOS 名称与图标）
npm run typecheck    # 全量 TypeScript 类型检查（renderer + electron）
npm test             # 运行 Vitest 单元测试套件
npm run test:watch   # 监听模式运行测试
npm run build        # 构建主进程、Preload 与渲染进程生产产物
npm run package:mac  # 打包本地 macOS 应用至 release/Orchestrator.app
```

---

## 本地存储与隐私

Orchestrator 为纯本地桌面应用，不上传你的代码或对话记录到任何第三方中转服务（所有 AI 请求均直接由你本机已安装的官方 CLI 发出）：

- 会话历史、项目配置与偏好设置：`~/.orchestrator/state.json`（原子写入，含损坏备份保护，首次启动自动迁移旧版 `~/.onlyme/state.json`）
- 粘贴/截图图片附件：`~/.orchestrator/attachments/`
- Git Worktree 隔离分支目录：`~/.orchestrator/worktrees/`

---

## 目录结构

```text
shared/
  types.ts                        # 前后端共享契约、IPC 类型与默认快捷指令
  catalog.ts                      # 跨智能体 @handle 与模型目录构建
  dispatch.ts                     # 对话渲染分块、并行/接力模式推断
  fileLinks.ts                    # Markdown 文件路径与行号链接解析
  usage.ts                        # 上下文窗口估算、KV 缓存命中率与本地加权估算用量统计
  visualBlocks.ts                 # mindmap / flowchart / compare 可视化 DSL 解析器
electron/
  main.ts                         # Electron 主进程、窗口管理与全部 IPC 注册
  preload.ts                      # contextBridge 安全暴露 window.orchestrator
  store/LocalStore.ts             # ~/.orchestrator/state.json 原子持久化与迁移
  attachments/AttachmentStore.ts  # 本地图片附件落盘与清理
  files/LocalFileService.ts       # 本地文件树、读写、搜索与外部打开
  git/GitService.ts               # Git 状态、Diff、暂存提交、Checkpoint 回滚与 Worktree
  preview/PreviewService.ts       # 前端目标探测、开发服务/编译进程管理与静态服务兜底
  terminal/TerminalService.ts     # 内置交互终端会话管理
  agents/
    types.ts                      # AgentAdapter 统一抽象与流式子进程调度
    ndjson.ts                     # NDJSON / 多行 JSON 事件流解析与归一化
    deepseekHarnessAdapter.ts     # DeepSeek Harness (dsh) 适配器
    zcodeAdapter.ts               # ZCode (zcode.cjs) 适配器
    codexAdapter.ts               # Codex CLI 适配器
    claudeCodeAdapter.ts          # Claude Code CLI 适配器
    antigravityAdapter.ts         # Google Antigravity 官方 CLI (agy) 适配器
    openCodeAdapter.ts            # OpenCode CLI 适配器
    qoderAdapter.ts               # Qoder CLI 适配器
    devinAdapter.ts               # Cognition Devin CLI 适配器
    groupProtocol.ts              # 单聊接力、AI 群聊协议、增量上下文与可视化提示词
    registry.ts                   # 多模型编排核心（并发、中断、接力、群聊、Cost Guard 压缩）
src/
  App.tsx                         # 三栏主应用壳、全局快捷键与流式状态调度
  index.css                       # 编辑风设计令牌与 GPU 合成动效系统
  lib/
    motion.ts                     # useAnimatedPresence 双向进出场 Hook
    modelBrand.ts                 # 品牌模型 Logo 映射
    syntaxHighlight.ts            # 轻量多语言代码高亮器
    utils.ts                      # 通用格式化与剪贴板工具
  components/                     # Sidebar、Composer、MessageTurn、WorkbenchPanel、
                                  # FileViewerPanel、CanvasPanel、VisualArtifactView、
                                  # PreviewPanel、GitPanel、TerminalPane、设置与群聊弹窗
scripts/                          # Electron 运行时检查、macOS 图标/品牌注入与 .app 打包脚本
tests/                            # 覆盖核心端到端协作流程、并行 Worktree 隔离、适配器、群聊、Cost Guard 与 Git 的测试套件
```
