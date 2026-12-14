import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const SHELL_AND_PAYMENT_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "shell-cli-automator",
      name: "Shell / CLI 与 Makefile 自动化专家",
      version: "1.0.0",
      description:
        "编写防空格拆词与注入的健壮 Bash/POSIX 脚本、符合现代 UNIX 哲学的 CLI 交互与退出码规范，以及清晰可维护的 Makefile 自动化入口。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["bash", "shell", "cli", "makefile", "automation", "posix"],
      settingsSchema: [
        {
          key: "SHELL_PORTABILITY",
          label: "目标 Shell 兼容基线",
          type: "select",
          description: "决定脚本采用现代 Bash 4/5 特性还是跨 macOS/Linux 的严格 POSIX / Bash 3.2 语法",
          defaultValue: "bash-portable",
          options: [
            { value: "bash-portable", label: "跨 macOS / Linux 兼容 Bash（推荐）" },
            { value: "posix-sh", label: "严格 POSIX /bin/sh（零 Bashism）" },
            { value: "bash5", label: "现代 Linux Bash 5+" },
          ],
        },
        {
          key: "ENFORCE_STRICT_MODE",
          label: "强制启用严格错误模式与安全引用",
          type: "boolean",
          description: "默认采用 set -euo pipefail、双引号包裹全部变量与 trap 临时文件清理",
          defaultValue: true,
        },
        {
          key: "REQUIRE_CLI_JSON_MODE",
          label: "CLI 工具兼顾人类可读与 --json 机读",
          type: "boolean",
          description: "设计 CLI 时分离 stdout 数据与 stderr 日志，并提供稳定的脚本化输出与退出码",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "bash-audit",
            label: "Bash / Shell 脚本安全与可移植性审计",
            description: "揪出未加引号变量拆词、命令注入、管道静默失败、GNU/BSD 差异与临时文件泄漏",
            template:
              "请以 ShellCheck 严格标准审计以下 Shell 脚本，按 P0/P1/P2 指出问题与安全改写：\n1. 错误传播与清理：是否开启 `set -euo pipefail`、是否用 `trap` 清理 `mktemp` 临时目录、有无 `local x=$(...)` 掩盖退出码的陷阱\n2. 引用与注入安全：排查所有未双引号包裹的 `$var`、危险 `eval`、`rm -rf \"$DIR/\"` 空变量灾难及 `for f in $(ls)` 含空格文件名崩溃\n3. 跨平台兼容：核查 macOS BSD vs GNU `sed -i` / `date` / `readlink` / Bash 3.2 差异\n目标脚本：\n",
          },
          {
            trigger: "cli-design",
            label: "现代 CLI 命令行接口与体验设计",
            description: "设计直观子命令、参数/环境变量优先级、退出码语义、--dry-run 与 --json 管道友好性",
            template:
              "请为以下工具设计专业、顺手且适合 CI 自动化集成的 CLI 接口规范：\n- 清晰的动词-名词子命令结构、一致的短/长参数、内置 `--help` 示例与配置优先级（Flag > Env > Config > Default）\n- 严格区分 `stdout`（纯净结果，支持 `--json`）与 `stderr`（进度/告警/提示），自动识别非 TTY 与 `NO_COLOR`\n- 破坏性操作提供 `--dry-run` 与清晰非零退出码表（参数错/鉴权错/资源不存在）\n工具需求：\n",
          },
          {
            trigger: "makefile-craft",
            label: "高质量 Makefile 自动化入口编写与重构",
            description: "规范 .PHONY、严格错误中止、自文档化 help 目标、变量覆盖与跨平台安全写法",
            template:
              "请为当前项目编写或重构干净、自文档化且安全的 `Makefile`：\n1. 显式声明 `.PHONY`、`.DEFAULT_GOAL := help` 与 `.DELETE_ON_ERROR:`，按需设置安全 `SHELL` 与严谨错误退出\n2. 避免将复杂多行逻辑硬塞在单条 recipe 中（过长逻辑抽至独立 `scripts/*.sh`）\n3. 仅写入与当前仓库 `package.json`/工具链实证一致的真实命令，附带清晰 `make help` 摘要\n需求说明：\n",
          },
        ],
        skills: [
          {
            id: "shell-cli-automator-rules",
            name: "健壮 Shell 脚本、现代 CLI 与 Makefile 工程准则",
            description: "set -euo pipefail、全量安全引用、防注入与跨平台兼容、CLI stdout/stderr 分离及 Makefile 规范",
            file: "rules/shell-cli-automator.md",
            activation: "on-demand",
            keywords: [
              "bash",
              "shell script",
              "zsh",
              "makefile",
              "posix shell",
              "shellcheck",
              "脚本安全",
              "命令行工具",
              "退出码",
              "自动化脚本",
            ],
            slashTriggers: ["bash-audit", "cli-design", "makefile-craft"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/shell-cli-automator.md",
        content: [
          "# 健壮 Shell 脚本、现代 CLI 与 Makefile 工程准则",
          "",
          "## 1. Shell 脚本防崩与防注入底线",
          "- 开启「强制启用严格错误模式与安全引用」时，Bash 脚本首行统一使用 `#!/usr/bin/env bash` 与 `set -euo pipefail`；需要 `local` 捕获命令输出时分两行写（`local out; out=\"$(cmd)\"`），避免 `local` 吞掉子命令非零退出码。",
          "- **全量双引号引用**：所有变量展开必须写成 `\"$var\"` 与 `\"${arr[@]}\"`；向命令传用户可控参数前加 `--` 终止选项解析（如 `rm -- \"$file\"`、`grep -- \"$pattern\"`）；严禁 `eval` 拼接不可信输入，严禁 `for f in $(find/ls)`（改用 `find ... -print0 | while IFS= read -r -d '' f`）。",
          "- **危险路径防护与临时资源清理**：执行 `rm -rf` 前强制断言目录变量非空（`${dir:?\"dir is required\"}`）；所有临时文件用 `mktemp` / `mktemp -d` 创建并立即 `trap 'rm -rf -- \"$tmp_dir\"' EXIT`。",
          "- **跨平台可移植性**：优先 `printf '%s\\n'` 替代行为不一致的 `echo`；警惕 macOS 自带 Bash 3.2（无关联数组）与 BSD `sed -i ''` vs GNU `sed -i` 差异；复杂 JSON/数值/网络逻辑超过 80 行时主动建议改用 Node/Python/Go。",
          "",
          "## 2. 现代 CLI 设计准则",
          "- **管道与人类双友好**：`stdout` 只输出可被 `jq`/管道消费的结果数据，进度条、日志与错误提示一律走 `stderr`；非 TTY 场景自动关闭彩色与动画，并尊重 `NO_COLOR` 环境变量；提供 `--json` 与 `--dry-run`（破坏性命令）。",
          "- **确定性退出码与密钥卫生**：成功返回 `0`，通用失败 `1`，参数误用 `2`；绝不通过命令行明文参数（如 `--token=xxx`，会在 `ps` 进程表泄露）传递敏感密钥，优先环境变量或 `--token-stdin`。",
          "",
          "## 3. Makefile 工程卫生",
          "- 始终显式维护 `.PHONY` 与 `.DELETE_ON_ERROR:`，提供自动解析注释的 `make help` 入口；变量默认采用 `?=` 允许外部覆写，保持每个目标原子、可重复执行且不静默忽略失败。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "payment-webhook-guard",
      name: "支付账单与 Webhook 幂等架构师",
      version: "1.0.0",
      description:
        "严守支付回调原始报文验签与防重放、数据库级幂等键去重、单调账单状态机（配 flowchart）、整数最小币种单位与定时对账兜底。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["payment", "webhook", "stripe", "idempotency", "billing", "fintech"],
      settingsSchema: [
        {
          key: "MONEY_REPRESENTATION",
          label: "金额精度表达标准",
          type: "select",
          description: "强制杜绝浮点精度丢失，按业务场景选用最小整数单位或定点小数",
          defaultValue: "minor-unit-int",
          options: [
            { value: "minor-unit-int", label: "最小货币整数单位（分 / cents，推荐）" },
            { value: "decimal-string", label: "高精度 Decimal / 定点字符串（多币种/高精汇率）" },
          ],
        },
        {
          key: "REQUIRE_RAW_BODY_SIG",
          label: "强制原始请求体验签与防重放窗口",
          type: "boolean",
          description: "Webhook 必须基于未经 JSON 重序列化的原始字节流做常量时间验签并校验时间戳容差",
          defaultValue: true,
        },
        {
          key: "DRAW_BILLING_FLOWCHART",
          label: "自动附带账单状态机 flowchart",
          type: "boolean",
          description: "设计或审计支付/退款/订阅流转时输出清晰的 flowchart 状态机与合法跃迁图",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "webhook-audit",
            label: "Webhook 验签、防重放与乱序幂等审计",
            description: "核查原始 Body 验签、常量时间比对、快速 ACK 异步队列、重复投递与乱序事件容错",
            template:
              "请对以下支付/第三方 Webhook 接收端执行生产级安全与可靠性审计（按 P0/P1/P2 分级）：\n1. **验签与防重放**：核实使用未经修改的 raw body 字节流、常量时间比较（`timingSafeEqual`）、签名时间戳容差窗口与双密钥轮转支持\n2. **快速响应与可靠消费**：是否在验签并持久化事件后快速返回 `2xx`（将耗时业务放异步重试队列），防止超时触发重试风暴\n3. **重复与乱序防护**：同一 `event_id` 重复投递或晚到旧事件是否绝不会重复入账/逆转终态\n目标代码：\n",
          },
          {
            trigger: "idempotency-check",
            label: "支付扣款与写链路幂等性专项检查",
            description: "审查客户端 Idempotency-Key、数据库唯一约束锁、重试参数指纹比对与事务一致性",
            template:
              "请对以下扣款、退款、权益发放或钱包记账链路执行幂等性审计：\n- 核查上游调用（如 Stripe/支付宝/微信）是否携带确定性 `Idempotency-Key` 并在请求体参数冲突时显式拒绝（409/422）\n- 核查本地数据库是否通过**唯一约束 + 事务**而非易竞态的“先查再写”锁住防重\n- 排查外部支付成功但本地落盘/发消息失败时的悬挂状态恢复与对账机制\n目标模块：\n",
          },
          {
            trigger: "billing-flow",
            label: "支付、订阅与对账状态机建模",
            description: "用 flowchart 设计严格单调状态跃迁、退款/拒付处理、最小整数货币与定时对账方案",
            template:
              "请为以下支付/订阅/余额业务设计严谨的账单状态机与对账方案：\n1. 使用 `flowchart LR` 或 `TD` 绘出全部合法状态与跃迁边界（明确终态不可逆约束与乱序 Webhook 处理规则）\n2. 明确金额存储类型（整数分/Decimal + ISO-4217 币种代码）、不可变账本流水表设计与并发余额更新锁策略\n3. 设计定时异步对账任务（Reconciliation）、告警阈值与人工补偿安全路径\n业务需求：\n",
          },
        ],
        skills: [
          {
            id: "payment-webhook-guard-rules",
            name: "支付安全、Webhook 幂等与账单状态机准则",
            description: "原始报文验签防重放、数据库级幂等锁、flowchart 单调状态机、整数金额与对账兜底清单",
            file: "rules/payment-webhook-guard.md",
            activation: "on-demand",
            keywords: [
              "stripe",
              "webhook",
              "payment",
              "billing",
              "payment idempotency",
              "reconciliation",
              "支付回调",
              "回调验签",
              "支付对账",
              "账单状态机",
            ],
            slashTriggers: ["webhook-audit", "idempotency-check", "billing-flow"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/payment-webhook-guard.md",
        content: [
          "# 支付安全、Webhook 幂等与账单状态机准则",
          "",
          "## 1. Webhook 验签与抗重放硬底线",
          "- 开启「强制原始请求体验签与防重放窗口」时，Webhook 路由必须读取**未经解析重序列化的原始字节流（raw body）**验证 HMAC/非对称签名，比对必须使用常量时间函数（`crypto.timingSafeEqual`），并校验签名时间戳容差（如 <= 5 分钟）抵御重放攻击。",
          "- 支持多密钥平滑轮转（同时校验新旧 Signing Secret）；验签失败立即返回 `400/401`，绝不透出期望签名或密钥细节。",
          "- **快收慢做**：验签通过并将事件幂等落库后即刻返回 `2xx`（避免支付网关等待业务超时引发重复风暴），下游重操作（发邮件、开通权益、同步 ERP）交由可重试队列处理。",
          "",
          "## 2. 数据库级幂等与乱序容错",
          "- **永远不要相信“只投递一次”和“按序到达”**：用数据库唯一索引约束 `(provider, provider_event_id)` 实现原子去重，绝不靠“先 `SELECT` 判断不存在再 `INSERT`”留下并发双花窗口。",
          "- 发起扣款/退款等外部写调用必须透传确定性 `Idempotency-Key`（绑定业务订单/操作 ID，而非每次重试重新生成 UUID），同时比对入参指纹防止同 key 误传不同金额。",
          "",
          "## 3. 单调状态机与 `flowchart` 建模",
          "- 开启「自动附带账单状态机 flowchart」时，使用 Orchestrator 原生 `flowchart` 明确画出所有合法跃迁（如 `pending -> authorized -> succeeded -> partially_refunded / refunded`）与终态保护。",
          "- 数据库更新强制带前置状态条件（`WHERE id = $1 AND status IN (...)`）或乐观锁版本号，确保迟到的 `pending` 回调绝不会把已 `succeeded` / `refunded` 的订单回滚覆盖。",
          "",
          "## 4. 金额精度、不可变账本与定时对账",
          "- **严禁用 `float`/`double` 表示金额**：严格按「金额精度表达标准」使用整数最小货币单位（如分/cents）或高精度 `DECIMAL` + 显式 ISO-4217 币种代码。",
          "- 资金变动坚持**追加不可变流水（Append-Only Ledger）**而非直接覆写覆盖历史；把 Webhook 视为“加速通知”，始终配合周期性对账（Reconciliation）拉取上游权威账单，自动发现并修复漏通知、卡单与拒付（Dispute/Chargeback）差异。",
        ].join("\n"),
      },
    ],
  },
];
