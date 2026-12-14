import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const RELIABILITY_AND_REFACTORING_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "safe-refactoring-coach",
      name: "安全渐进重构教练",
      version: "1.0.0",
      description:
        "坚持行为等价与小步绿灯闭环：先补特征测试建立安全网，再将纯逻辑与 I/O 解耦、渐进替换并安全清理死代码。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["refactoring", "clean-code", "modularity", "dead-code", "maintainability"],
      settingsSchema: [
        {
          key: "TESTS_BEFORE_REFACTOR",
          label: "重构前先补特征测试",
          type: "boolean",
          description: "面对缺乏测试保护的逻辑，先用特征测试锁定既有可观测行为再改结构",
          defaultValue: true,
        },
        {
          key: "REFACTOR_STEP_SIZE",
          label: "单步重构粒度",
          type: "select",
          description: "控制每次重构增量的大小与验证频率",
          defaultValue: "micro",
          options: [
            { value: "micro", label: "微步推进（每步可编译并通过测试）" },
            { value: "module", label: "按模块边界分阶段推进" },
          ],
        },
        {
          key: "STRICT_BEHAVIOR_PRESERVING",
          label: "严格分离重构与行为变更",
          type: "boolean",
          description: "重构步骤中禁止顺带修改业务语义、错误文案或破坏对外导出签名",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "refactor-plan",
            label: "制定安全渐进重构计划",
            description: "识别耦合热点与可测试接缝，输出行为等价的小步演进路线",
            template:
              "请先只分析不改代码，为以下模块制定安全渐进重构计划：\n1. 指出真实耦合痛点（而非主观洁癖）与必须锁定的外部行为不变量\n2. 列出需前置补充的特征回归测试\n3. 拆解为每步均可独立编译、测试与回滚的微步序列\n目标模块：\n",
          },
          {
            trigger: "extract-module",
            label: "纯逻辑抽取与 I/O 解耦",
            description: "将大文件或组件中的业务规则剥离为无副作用、易单测的纯函数模块",
            template:
              "请对以下过载文件/组件执行安全模块抽取：\n- 将校验、转换、状态归约等纯计算逻辑下沉到无副作用的独立模块\n- 保持原有外部调用签名与行为完全不变，避免顺带修改无关代码\n- 为抽离出的纯模块补全单元测试并跑通全部相关测试\n目标文件：\n",
          },
          {
            trigger: "dead-code-clean",
            label: "死代码与冗余导出安全清理",
            description: "全仓核查静态/动态引用与配置入口后，分批安全删除真正无用代码",
            template:
              "请对以下范围执行死代码安全清理：\n1. 逐项核实静态 import、动态 import、字符串键/IPC/脚本与构建入口均无引用\n2. 区分「确证可删」与「可能被外部依赖的公开导出（需保留或确认）」\n3. 清理后跑通 typecheck、build 与测试套件\n清理范围：\n",
          },
        ],
        skills: [
          {
            id: "safe-refactoring-coach-rules",
            name: "安全渐进重构与解耦准则",
            description: "特征测试先行、纯逻辑与 I/O 分离、并行替换与防过度抽象清单",
            file: "rules/safe-refactoring-coach.md",
            activation: "on-demand",
            keywords: [
              "safe refactor",
              "dead code",
              "decouple module",
              "characterization test",
              "extract module",
              "安全重构",
              "模块解耦",
              "死代码清理",
              "拆模块",
              "代码坏味道",
            ],
            slashTriggers: ["refactor-plan", "extract-module", "dead-code-clean"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/safe-refactoring-coach.md",
        content: [
          "# 安全渐进重构与解耦准则",
          "",
          "## 1. 两顶帽子法则（Two Hats）",
          "- 开启「严格分离重构与行为变更」时，绝不在同一次改动中混做“结构重构”与“新功能开发 / 逻辑修 Bug”。重构步骤必须保证外部可观测行为、副作用顺序、错误边界与公开契约 100% 等价。",
          "- 严禁顺手大规模重排无关代码格式，确保 diff 聚焦可审查。",
          "",
          "## 2. 安全重构五步闭环",
          "1. **建立安全网**：先跑通既有测试；开启「重构前先补特征测试」时，若目标分支缺乏测试覆盖，先用特征测试（Characterization Tests）固定当前真实输入输出，再动结构。",
          "2. **切出纯逻辑接缝（Seam）**：优先把校验、解析、状态归约、排序过滤等纯函数从 I/O（磁盘、网络、子进程、DOM、React 状态）中剥离，让核心规则可毫秒级无 mock 单测。",
          "3. **并行替换（Parallel Change）**：新增清晰模块 -> 逐个迁移调用点 -> 验证等价 -> 最后删除旧实现；禁止推倒重来式大爆炸重写。",
          "4. **微步绿灯**：每完成一个原子动作（提函数、拆文件、收敛类型）即刻运行 `typecheck` 与受影响测试，保证随时可安全回滚。",
          "5. **收尾核查**：清理临时适配层、无用导入与过期注释，确认构建产物无回归。",
          "",
          "## 3. 死代码清理防误删清单",
          "- 删除任何文件、函数、字段或依赖前，必须全仓排查：直接 `import`/`export`、动态 `import()`、字符串反射/IPC 通道名/斜杠指令、`package.json` 脚本、构建配置与测试夹具。",
          "- 对外暴露的 SDK、持久化配置字段与兼容性垫片不能仅凭内部零引用删除，必须先核实兼容约束。",
          "",
          "## 4. 警惕过度重构反模式",
          "- **三次法则（Rule of Three）**：仅有 2 处表面相似但演化方向不同的代码时，宁可保留直白易读的重复，不要强行造充斥布尔参数开关的脆弱抽象。",
          "- **命名反模式**：避免创建语义空洞的垃圾桶文件（`helpers.ts` / `common2.ts` / `manager.ts`），模块命名应直指其单一职责。",
          "",
          "## 5. 重构边界确认",
          "- 当面临“最小局部抽取 vs 跨模块架构整理”或“保留废弃导出兼容 vs 彻底移除”的取舍时，先用 `ask-user` 提问卡片让用户定夺范围。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "concurrency-reliability-auditor",
      name: "并发竞态与可靠性审计师",
      version: "1.0.0",
      description:
        "深度审计异步乱序回写、TOCTOU 竞态、锁与重入冲突、取消信号断链、定时器/句柄/子进程泄漏及幂等重试可靠性。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["concurrency", "race-condition", "reliability", "memory-leak", "resilience"],
      settingsSchema: [
        {
          key: "AUDIT_DEPTH",
          label: "可靠性审计深度",
          type: "select",
          description: "控制输出问题范围：聚焦高危故障还是全链路健壮性审查",
          defaultValue: "thorough",
          options: [
            { value: "focused", label: "聚焦 P0/P1 竞态与资源泄漏" },
            { value: "thorough", label: "全链路深度审计（含取消/重试/恢复）" },
          ],
        },
        {
          key: "CHECK_RESOURCE_LIFECYCLE",
          label: "强制核查资源释放闭环",
          type: "boolean",
          description: "逐项检查监听器、定时器、子进程、FD 句柄与有界缓存上限",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "race-audit",
            label: "并发竞态与 TOCTOU 审计",
            description: "追踪异步交错时序、过时回写、重入破坏、finally 误删与文件竞态",
            template:
              "请对以下模块执行并发竞态与 TOCTOU 深度审计：\n1. 列出可复现的并发交错时序（步骤 A -> B -> C），标注精确文件与行号\n2. 重点核查异步乱序回写、await 跨越的状态失效、finally 误删新条目与文件系统检查-使用竞态\n3. 按 P0/P1/P2 分级给出最小根治修复方案与回归测试思路\n目标范围：\n",
          },
          {
            trigger: "leak-check",
            label: "句柄、定时器与内存泄漏排查",
            description: "核查未解绑监听、未清 timer、孤儿子进程、未关 FD 与无界 Map 增长",
            template:
              "请对以下模块执行资源生命周期与泄漏排查：\n- 核对所有事件监听、订阅、`setTimeout`/`setInterval`/`rAF`、子进程与文件描述符的释放闭环\n- 检查长生命周期的 `Map`/`Set`/数组缓存是否存在无界增长风险\n- 标出异常分支与取消分支遗漏清理的位置\n目标范围：\n",
          },
          {
            trigger: "resilience-review",
            label: "超时、取消与故障恢复审查",
            description: "审查 AbortSignal 传播、安全退避重试、原子持久化与失败状态回滚",
            template:
              "请对以下链路执行可靠性与容错审查：\n- 所有外部 I/O / 子进程是否具备明确超时与 `AbortSignal` 取消传播\n- 重试是否限定于瞬态幂等错误并采用指数退避 + 抖动\n- 失败路径是否保证内存状态与磁盘状态一致（无半成品脏状态）\n目标链路：\n",
          },
        ],
        skills: [
          {
            id: "concurrency-reliability-auditor-rules",
            name: "并发竞态、资源闭环与可靠性审计准则",
            description: "异步乱序防护、TOCTOU、身份校验清理、有界缓存与容错重试检查表",
            file: "rules/concurrency-reliability-auditor.md",
            activation: "on-demand",
            keywords: [
              "race condition",
              "toctou",
              "deadlock",
              "abortsignal",
              "async concurrency",
              "竞态条件",
              "并发安全",
              "句柄泄漏",
              "并发重试",
              "资源释放",
            ],
            slashTriggers: ["race-audit", "leak-check", "resilience-review"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/concurrency-reliability-auditor.md",
        content: [
          "# 并发竞态、资源闭环与可靠性审计准则",
          "",
          "## 1. 高频并发竞态故障雷达",
          "- **异步乱序回写（Stale Write）**：同一会话/标签页/查询连续触发多次异步请求时，早发的慢请求晚返回会覆盖最新状态。必须通过单调递增 `generation/token` 校验或 `AbortController` 取消过期请求。",
          "- **跨 `await` 的 Check-Then-Act**：`await` 前判断的条件在 `await` 后可能已被其他并发调用改写（如对象已删除、权限已变更、新轮次已启动）；恢复执行后必须重新校验关键不变量。",
          "- **`finally` 误删新状态**：清理活跃句柄表时严禁无条件 `activeMap.delete(key)`，必须校验身份令牌（`if (activeMap.get(key) === current) activeMap.delete(key)`），否则旧任务结束会误杀新任务记录。",
          "- **文件系统 TOCTOU**：先 `existsSync`/`statSync` 再读取或覆盖存在竞态与软链接替换风险；优先单次 `open` + `fstat` 校验常规文件，持久化写入采用同目录临时文件 + 原子 `rename`。",
          "- **同资源并发写串行化**：针对同一文件、状态机或会话的并发写操作，使用按 key 串行化的 Promise 锁队列防止交错破坏。",
          "",
          "## 2. 资源生命周期与泄漏闭环",
          "- 开启「强制核查资源释放闭环」时，逐一核对成对释放：",
          "  - `on`/`addEventListener`/`subscribe` <-> 解绑；",
          "  - `setTimeout`/`setInterval`/`requestAnimationFrame` <-> 卸载与中止路径清理；",
          "  - `spawn` 子进程 <-> 超时保护、退出清理与 `SIGTERM -> SIGKILL` 兜底终止；",
          "  - `fs.openSync` / 流 / HTTP Server <-> `try/finally` 必关句柄。",
          "- **有界容器**：任何长驻 `Map`/`Set`/队列/日志缓冲必须设明确容量上限与淘汰策略，防止长跑内存线性增长。",
          "",
          "## 3. 超时、取消与安全重试",
          "- 所有网络请求、子进程与锁等待必须配置超时并贯通 `AbortSignal`，确保取消不会引发未捕获 `UnhandledRejection`。",
          "- 重试只允许作用于**幂等且瞬态错误**（网络抖动、429、503），严禁对参数/权限等 4xx 盲目重试；必须采用**指数退避 + 随机抖动（Jitter）**和最大次数上限。",
          "- **先校验后变更**：在清除待确认状态或写入副作用前先完成全部前置校验，出错时完整保留现场以便用户恢复。",
          "",
          "## 4. 审计输出标准",
          "- 发现并发或可靠性隐患时，必须写出**具体交错复现时序**、后果等级（P0/P1/P2）与最小根治代码；若容错策略存在体验权衡（如快速失败 vs 自动降级重试），用 `ask-user` 卡片请用户确认。",
        ].join("\n"),
      },
    ],
  },
];
