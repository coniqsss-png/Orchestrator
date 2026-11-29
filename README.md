# Orchestrator

纯本地 macOS 桌面多智能体统筹工作台（Electron + React + TypeScript + Tailwind CSS）。  
完全去掉远程服务器、浏览器配对与手机端复杂度，专注**在本机统一调度你已安装的编码智能体、多模型 `@` 自动接力与内置预览**。

## 首批接入智能体

| 智能体 | 自动检测位置 | 调用方式 | 原生多轮恢复 |
| --- | --- | --- | --- |
| **DeepSeek Harness** | `dsh`（PATH）或 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` | `dsh --profile headless --json` | `--session-id` |
| **ZCode** | `zcode`（PATH）或 `/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs` | `zcode -p <prompt> --json --cwd <dir> --mode <mode>` | `--resume` |
| **Codex** | `codex`（PATH / Homebrew / ChatGPT.app 内置等） | `codex exec --json --cd <dir>` | `codex exec resume <id>` |

> 如果某个 CLI 不在默认路径，可在界面左下角「智能体设置」中直接填写自定义二进制路径、附加参数或环境变量。

## 核心能力

- **多项目 / 多会话管理**：原生 macOS 目录选择器导入本地仓库，所有记录持久化于 `~/.orchestrator/state.json`（首次启动自动无缝迁移旧版 `~/.onlyme/state.json`）。
- **随时 `@` 多模型自动接力**：每个模型独立保留原生 Session ID、增量游标与独立思考强度（支持 `@模型:强度`），自动识别交接指令并增量同步，减少重复 Token 消耗。
- **内置实时预览浏览器**：自动识别项目前端目录与脚本，一键启动开发服务、执行编译检查、切换桌面/平板/手机视口、查看页面 Console 日志，并支持一键截图发回对话框。
- **内置 Git 面板**：查看当前分支、文件变更、Diff、单文件/全部暂存、以及直接提交。

## 启动与开发

```bash
npm install
npm run dev
```

常用命令：

```bash
npm run typecheck   # TypeScript 全量类型检查（renderer + electron）
npm test            # 运行单元测试
npm run build       # 构建主进程、Preload 与渲染进程产物
```

## 目录结构

```text
shared/
  types.ts                        # 前后端共享契约与 IPC 类型
  catalog.ts                      # 跨智能体 @handle 与模型目录构建
electron/
  main.ts                         # Electron 主进程与 IPC 注册
  preload.ts                      # 安全 contextBridge 暴露 window.orchestrator
  store/LocalStore.ts             # ~/.orchestrator/state.json 原子持久化
  attachments/AttachmentStore.ts  # ~/.orchestrator/attachments 图片附件存储
  git/GitService.ts               # 本地 Git 状态、Diff、暂存与提交
  preview/PreviewService.ts       # 前端目标检测、开发服务与编译检查
  agents/
    types.ts                      # AgentAdapter 统一接口与子进程流式调度
    ndjson.ts                     # NDJSON / 多行 JSON 解析与归一化
    codexAdapter.ts               # Codex CLI 适配器
    deepseekHarnessAdapter.ts     # DeepSeek Harness (dsh) 适配器
    zcodeAdapter.ts               # ZCode (zcode.cjs) 适配器
    groupProtocol.ts              # 多模型 @ 接力协议与增量上下文拼装
    registry.ts                   # 编排器（并发保护、中止与自动接力）
src/
  App.tsx                         # Antigravity 风格三栏主应用壳
  components/                     # 侧边栏、对话流、发送栏、工作台（预览/Git/协作）、设置弹窗
tests/                            # 单元测试
```
