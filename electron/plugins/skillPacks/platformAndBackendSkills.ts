import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const PLATFORM_AND_BACKEND_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "electron-desktop-guardian",
      name: "Electron 桌面安全与进程架构师",
      version: "1.0.0",
      description:
        "守护 Electron 进程隔离与桌面安全基线：强化 contextIsolation / sandbox / CSP、收敛 Preload 暴露面、先鉴权再 I/O 与退出资源彻底回收。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["electron", "security", "preload", "ipc", "desktop", "csp"],
      settingsSchema: [
        {
          key: "ENFORCE_SANDBOX_ISOLATION",
          label: "强制进程隔离与沙箱基线",
          type: "boolean",
          description: "要求所有 BrowserWindow 保持 nodeIntegration: false、contextIsolation: true 与 sandbox: true",
          defaultValue: true,
        },
        {
          key: "AUDIT_EXTERNAL_NAVIGATION",
          label: "强检外链跳转与权限回调",
          type: "boolean",
          description: "审查 will-navigate、setWindowOpenHandler、shell.openExternal 协议白名单与 CSP",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "electron-sec",
            label: "Electron 安全基线与攻击面审计",
            description: "核查 webPreferences、CSP、导航/弹窗拦截、openExternal 白名单与路径越界",
            template:
              "请对当前 Electron 应用执行桌面安全基线审计（引用精确文件与行号）：\n1. `BrowserWindow` / `webview` 的 `contextIsolation`、`sandbox`、`nodeIntegration`、`webSecurity` 与 CSP 策略\n2. `will-navigate`、`setWindowOpenHandler`、`shell.openExternal` 是否限制 `https:`/`http:` 安全协议\n3. 主进程文件/子进程/终端操作是否坚持先校验工作区与权限边界（防软链接逃逸与命令注入）\n重点范围：\n",
          },
          {
            trigger: "preload-audit",
            label: "Preload 暴露面与 IPC 隔离审查",
            description: "检查 contextBridge 最小暴露原则、IPC 参数校验与事件监听解绑闭环",
            template:
              "请审查 `electron/preload.ts` 与 `electron/main.ts` 的 IPC 边界：\n- 核查是否仅通过 `contextBridge.exposeInMainWorld` 暴露具名最小方法（绝不透传裸 `ipcRenderer`）\n- 检查每个 `ipcMain.handle`/`on` 是否校验 `event.senderFrame` 与参数合法性\n- 核查渲染层订阅事件是否均返回可安全调用的清理函数，防止窗口重载泄漏监听器\n审查范围：\n",
          },
          {
            trigger: "lifecycle-check",
            label: "窗口、子进程与退出生命周期核查",
            description: "排查应用退出与窗口销毁时的孤儿子进程、PTY、预览服务器、Watcher 与监听泄漏",
            template:
              "请核查当前 Electron 主进程与窗口生命周期管理：\n- 检查 `before-quit` / `window-all-closed` / `closed` 是否彻底终止子进程、PTY 终端、本地预览 Server 与文件监听器\n- 确认向渲染层发送 `webContents.send` 前均守卫 `!win.isDestroyed()`\n- 排查 macOS `activate` 重建窗口时是否会重复注册 `ipcMain.handle` 或残留旧引用\n目标文件：\n",
          },
        ],
        skills: [
          {
            id: "electron-desktop-guardian-rules",
            name: "Electron 桌面安全隔离与生命周期准则",
            description: "进程沙箱基线、最小 Preload、IPC 先鉴权后 I/O 与全资源退出清理清单",
            file: "rules/electron-desktop-guardian.md",
            activation: "on-demand",
            keywords: [
              "electron security",
              "preload",
              "contextbridge",
              "browserwindow",
              "ipcmain",
              "csp",
              "桌面安全",
              "进程隔离",
              "预加载脚本",
              "主进程安全",
            ],
            slashTriggers: ["electron-sec", "preload-audit", "lifecycle-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/electron-desktop-guardian.md",
        content: [
          "# Electron 桌面安全隔离与生命周期准则",
          "",
          "## 1. BrowserWindow 与内容安全基线",
          "- 开启「强制进程隔离与沙箱基线」时，所有 `BrowserWindow` 必须显式配置：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`，严禁为图方便在渲染层开启 Node 能力或关闭同源策略。",
          "- 生产环境配置严格 Content-Security-Policy（禁用 `unsafe-eval`，收敛 `script-src` / `connect-src` / `frame-src`）；限制远程脚本与不受信任内嵌网页。",
          "- 开启「强检外链跳转与权限回调」时，所有窗口必须拦截 `will-navigate` 与 `setWindowOpenHandler`，调用 `shell.openExternal` 前只放行 `https:` / 明确受控的 loopback `http:`，严禁直接传入 `file:` / `javascript:` / `smb:` URL。",
          "",
          "## 2. Preload 最小表面与 IPC 零信任",
          "- `preload` 只通过 `contextBridge.exposeInMainWorld` 暴露**具名、窄作用域**的业务方法；**严禁**暴露 `ipcRenderer` 本体、通用 `invoke(channel, ...args)` 或任何 Node 模块。",
          "- 渲染层被视作不可信边界：每个 `ipcMain.handle` 必须先校验入参类型/上限，并由主进程使用 `realpathSync` 重新校验路径归属（已授权工作区或受管数据目录内），先鉴权再执行任何磁盘、Git 或子进程操作。",
          "- 所有 `ipcRenderer.on` 订阅桥接函数必须返回精确解绑函数（`() => ipcRenderer.removeListener(...)`），防止热更新或组件卸载导致监听堆积。",
          "",
          "## 3. 子进程与命令执行防注入",
          "- 启动外部 CLI / 工具统一使用 `spawn(bin, args, { shell: false })` 参数数组形式，严禁把用户输入拼接进 shell 命令字符串；敏感环境变量与凭证文件使用 `0600` 权限，不在日志或错误弹窗中明文回显。",
          "",
          "## 4. 窗口与退出生命周期彻底清理",
          "- 主进程推送事件前必检查 `!win.isDestroyed() && !win.webContents.isDestroyed()`；`ipcMain.handle` 只在应用初始化时注册一次，绝不随 `createWindow()` 重复绑定。",
          "- 在 `before-quit` / `will-quit` 中统一中止运行中的 Agent 子进程、PTY 终端、本地 HTTP 预览服务、定时器与 `fs.watch` 句柄，杜绝退出后残留孤儿进程。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "python-fastapi-craftsman",
      name: "Python 与 FastAPI 后端架构师",
      version: "1.0.0",
      description:
        "专注现代 Python 类型与 FastAPI 生产级工程实践：杜绝 async 阻塞陷阱、规范 Pydantic v2 严格建模、连接池 Lifespan 治理与 pytest 异步测试。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["python", "fastapi", "pydantic", "async", "pytest", "backend"],
      settingsSchema: [
        {
          key: "PY_VERSION_TARGET",
          label: "Python 版本基线",
          type: "select",
          description: "控制类型语法风格（如 `X | None`、`list[str]`）与标准库特性选择",
          defaultValue: "py312",
          options: [
            { value: "py311", label: "Python 3.11" },
            { value: "py312", label: "Python 3.12+（推荐）" },
            { value: "py310", label: "Python 3.10 兼容" },
          ],
        },
        {
          key: "PYDANTIC_STRICT_IO",
          label: "严格区分读写 Schema 模型",
          type: "boolean",
          description: "强制拆分 Request / Response / ORM 模型，避免内部字段或密码哈希意外透出",
          defaultValue: true,
        },
        {
          key: "ENFORCE_TYPING_RUFF",
          label: "保持 mypy / ruff 严格合规",
          type: "boolean",
          description: "要求公共函数具备完整类型标注、拒绝裸 except 与可变默认参数",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "fastapi-design",
            label: "FastAPI 路由、依赖注入与分层设计",
            description: "设计清晰 Router / Dependency / Service 分层、Lifespan 资源与结构化响应模型",
            template:
              "请为以下业务能力设计生产级 FastAPI 接口与模块分层：\n1. Router 路径、显式 `response_model`、HTTP 状态码与依赖注入（`Depends` / `Annotated`）\n2. Pydantic v2 请求与响应 Schema（含边界约束与严格脱敏）\n3. Lifespan 资源生命周期（数据库会话、异步 HTTP 客户端）与异常处理器映射\n需求说明：\n",
          },
          {
            trigger: "py-async-audit",
            label: "Python Async 阻塞与并发隐患审计",
            description: "排查 async def 中混用同步阻塞 I/O、遗漏超时、后台任务未保留引用与会话跨协程共享",
            template:
              "请对以下 Python / FastAPI 异步代码执行并发与事件循环审计：\n- 找出 `async def` 路由或协程中调用的同步阻塞 I/O（`requests`、`time.sleep`、同步 ORM/文件读写）\n- 检查 `asyncio.create_task` 是否妥善保存强引用与异常回收、外部请求是否配置超时\n- 核查异步数据库连接会话是否错误地跨并发任务共享\n目标文件：\n",
          },
          {
            trigger: "pydantic-model",
            label: "Pydantic v2 数据契约建模与校验",
            description: "设计高内聚 Pydantic v2 BaseModel、Field 约束、校验器与 ORM 转换边界",
            template:
              "请为以下领域对象设计清晰的 Pydantic v2 数据模型体系：\n- 拆分 Create / Update / PublicResponse 模型，明确 `extra=\"forbid\"` 与字段长度/范围约束\n- 避免已废弃的 Pydantic v1 写法（优先 `model_config = ConfigDict(...)`、`@field_validator`、`model_validate`）\n- 给出关键非法输入与边界用例的 `pytest` 校验测试\n对象说明：\n",
          },
        ],
        skills: [
          {
            id: "python-fastapi-craftsman-rules",
            name: "Python 与 FastAPI 生产工程准则",
            description: "async 防阻塞、Pydantic v2 分层建模、Lifespan 连接池治理与 pytest/mypy 纪律",
            file: "rules/python-fastapi-craftsman.md",
            activation: "on-demand",
            keywords: [
              "python",
              "fastapi",
              "pydantic",
              "asyncio",
              "uvicorn",
              "mypy",
              "异步阻塞",
              "FastAPI 依赖注入",
              "Pydantic 模型",
              "接口校验",
            ],
            slashTriggers: ["fastapi-design", "py-async-audit", "pydantic-model"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/python-fastapi-craftsman.md",
        content: [
          "# Python 与 FastAPI 生产工程准则",
          "",
          "## 1. Async 事件循环防阻塞铁律",
          "- **绝对警惕 `async def` 里藏同步阻塞**：在 `async def` 路由或协程内调用 `requests`、`time.sleep`、同步驱动查库或大文件同步读写会直接冻住整个 uvicorn worker 事件循环！",
          "  - 同步阻塞逻辑要么换用真正异步驱动（`httpx.AsyncClient`、asyncpg/SQLAlchemy async），要么改为普通 `def` 路由让 FastAPI 自动调度到线程池，或显式用 `asyncio.to_thread()` / `anyio.to_thread.run_sync()` 隔离。",
          "- **不要裸丢后台任务**：使用 `asyncio.create_task` 必须保留强引用集合并在回调中消费异常，避免任务被 GC 静默回收或未观测异常丢失。",
          "- **异步会话不共享**：每个请求/协程使用独立数据库 Session，严禁把同一个 `AsyncSession` 并发传入 `asyncio.gather`。",
          "",
          "## 2. Pydantic v2 与接口边界纪律",
          "- 开启「严格区分读写 Schema 模型」时，每个端点显式声明 `response_model` 并分离 `Create/Update/Response` 与 ORM 表模型，严禁直接把 ORM 实体或 `dict` 原样返回导致敏感字段泄露。",
          "- 使用 Pydantic v2 惯用写法：`ConfigDict(from_attributes=True, extra=\"forbid\")`、`Field(min_length=..., max_length=..., ge=...)`、`Annotated[T, ...]` 与 `model_validate` / `model_dump`，避免混入已弃用的 v1 API。",
          "",
          "## 3. Lifespan 资源与依赖注入规范",
          "- 使用 `@asynccontextmanager async def lifespan(app)` 统一初始化并释放长生命周期资源（`httpx.AsyncClient`、数据库连接池、Redis 客户端），替代已废弃的 `on_event(\"startup\"/\"shutdown\")`；禁止在每次请求里新建并泄漏连接池。",
          "- 用 `Annotated[DepType, Depends(get_dep)]` 复用鉴权、分页、事务会话，保持路由函数薄、业务规则下沉至纯 Python Service 层便于单测。",
          "",
          "## 4. Python 工程质量与 `pytest` 测试标准",
          "- 开启「保持 mypy / ruff 严格合规」时：杜绝可变默认参数（`def f(items=[])`）、杜绝裸 `except:`（至少捕获具体异常并保留异常链 `raise ... from exc`）、公共接口补全现代类型标注（`list[str]`、`T | None`）。",
          "- 异步测试使用 `pytest` + `httpx.AsyncClient(transport=ASGITransport(app=app))` 并通过 `app.dependency_overrides` 隔离外部依赖，测试结束后必清理 overrides 与临时状态。",
        ].join("\n"),
      },
    ],
  },
];
