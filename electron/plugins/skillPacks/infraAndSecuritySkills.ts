import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const INFRA_AND_SECURITY_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "docker-cicd-navigator",
      name: "Docker 容器与 CI/CD 流水线专家",
      version: "1.0.0",
      description:
        "打造最小非 root 多阶段镜像、高命中层缓存、锁文件可复现构建、最小权限 CI 流水线与带健康检查的平滑回滚发布。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["docker", "cicd", "github-actions", "containers", "deployment"],
      settingsSchema: [
        {
          key: "CI_PLATFORM",
          label: "主要 CI/CD 平台",
          type: "select",
          description: "优先按目标平台语法与安全实践生成流水线配置",
          defaultValue: "github-actions",
          options: [
            { value: "github-actions", label: "GitHub Actions" },
            { value: "gitlab-ci", label: "GitLab CI" },
            { value: "generic", label: "通用容器与脚本流水线" },
          ],
        },
        {
          key: "REQUIRE_NON_ROOT_IMAGE",
          label: "镜像强制非 root 运行",
          type: "boolean",
          description: "生产容器运行阶段必须使用最小非 root 用户并精简运行时依赖",
          defaultValue: true,
        },
        {
          key: "PIN_BASE_AND_ACTIONS",
          label: "严格锁定基础镜像与 Action 版本",
          type: "boolean",
          description: "禁用 :latest 漂移标签，鼓励固定次版本/Digest 提升构建可复现性与供应链安全",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "dockerfile-audit",
            label: "Dockerfile 安全与镜像瘦身审计",
            description: "核查多阶段构建、非 root 用户、层缓存顺序、.dockerignore 与构建密钥泄露",
            template:
              "请审计以下 Dockerfile 与 `.dockerignore`，按优先级输出改进建议与精简改造方案：\n1. 多阶段构建分离编译期工具链与运行期最小镜像（并核查非 root `USER`）\n2. 依赖清单拷贝与源码拷贝顺序是否最大化命中构建缓存\n3. 是否存在 `ENV`/`ARG` 残留密钥、`latest` 标签、冗余构建层或缺失 `.dockerignore`\n目标文件：\n",
          },
          {
            trigger: "ci-pipeline",
            label: "设计可复现 CI/CD 流水线",
            description: "编写含并发取消、依赖缓存、最小权限 Token、质量门禁与制品发布的 CI 配置",
            template:
              "请为当前仓库设计清晰、快速且安全的 CI/CD 流水线：\n- 明确触发条件、`concurrency` 自动取消过时运行与最小 `permissions`\n- 使用锁文件严格安装（如 `npm ci` / `uv sync --frozen`）+ 精准依赖缓存\n- 串联 lint / typecheck / test / build 门禁与发布制品校验步骤\n补充要求：\n",
          },
          {
            trigger: "deploy-checklist",
            label: "生产部署与回滚就绪核查表",
            description: "检查健康探针、配置/密钥注入、迁移顺序、灰度观测指标与一键回滚门禁",
            template:
              "请为本次发布生成生产部署与回滚核查清单：\n1. 环境变量/密钥齐备性、配置向后兼容与数据库迁移执行顺序\n2. 存活/就绪健康检查（Healthcheck / Readiness）、优雅停机与资源限额\n3. 发布后关键观测指标、止血阈值与可立即执行的回滚步骤\n发布背景：\n",
          },
        ],
        skills: [
          {
            id: "docker-cicd-navigator-rules",
            name: "容器构建、CI 供应链安全与发布门禁准则",
            description: "多阶段非 root 镜像、层缓存纪律、最小权限 CI 与可回滚部署检查表",
            file: "rules/docker-cicd-navigator.md",
            activation: "on-demand",
            keywords: [
              "docker",
              "dockerfile",
              "github actions",
              "gitlab ci",
              "ci/cd",
              "container",
              "容器镜像",
              "CI/CD 流水线",
              "多阶段构建",
              "部署回滚",
            ],
            slashTriggers: ["dockerfile-audit", "ci-pipeline", "deploy-checklist"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/docker-cicd-navigator.md",
        content: [
          "# 容器构建、CI 供应链安全与发布门禁准则",
          "",
          "## 1. Dockerfile 多阶段与安全硬化清单",
          "- **多阶段最小镜像**：构建阶段安装编译器与 devDependencies，运行阶段仅拷贝最终产物与最小运行时依赖（优先 `slim` / `distroless` / 锁定版本基础镜像），避免把源码测试、git 历史与构建工具打进生产镜像。",
          "- **层缓存顺序**：先拷贝锁文件与清单（`package.json` + `package-lock.json` / `pyproject.toml` + lockfile）执行确定性安装（`npm ci` / `--frozen`），最后再 `COPY . .`，避免改一行代码触发全量重装。",
          "- **非 root 与密钥卫生**：开启「镜像强制非 root 运行」时，显式创建/切换低权限 `USER`；严禁将密钥写入 `ENV`/`ARG` 或普通 `COPY` 层（构建期凭证仅用 BuildKit `--mount=type=secret`）；维护 `.dockerignore` 排除 `.git`、`node_modules`、`.env*`、`usage.json` 与本地产物。",
          "- **信号与健康检查**：使用 JSON 数组 `CMD [\"node\", \"...\"]`（避免 shell 吞掉 `SIGTERM`），配置有意义的 `HEALTHCHECK` 与合理超时。",
          "",
          "## 2. CI/CD 流水线安全与效率规范",
          "- **最小权限原则**：GitHub Actions 顶层显式声明最小 `permissions: { contents: read }`，仅在需要的 job 按需授予写权限；禁止在 `pull_request_target` 中直接检出并执行外部 PR 不受信任代码。",
          "- **防命令注入**：严禁把 `${{ github.event.issue.title }}` 等不可信上下文直接内插进 `run:` shell 脚本，必须先通过 `env:` 传递再引用变量。",
          "- **版本锁定与并发收敛**：开启「严格锁定基础镜像与 Action 版本」时拒绝 `:latest`；第三方 Action 固定主版本或完整 commit SHA；PR 工作流配置 `concurrency` + `cancel-in-progress: true` 节省队列。",
          "",
          "## 3. 发布与回滚门禁",
          "- 生产部署必须做到：**构建一次、多环境复用同一不可变制品**；先完成向后兼容的数据库 Expand 迁移，再滚动发布应用；核验健康探针与关键错误率指标，确保回滚到上一镜像标签即可秒级恢复。",
          "- 涉及部署拓扑、蓝绿/金丝雀策略或发布审批流抉择时，先用 `ask-user` 卡片请用户确认。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "security-threat-modeler",
      name: "威胁建模与纵深防御专家",
      version: "1.0.0",
      description:
        "以 STRIDE 威胁建模、信任边界流程图与具体攻击路径梳理 SSRF、越权（IDOR/AuthZ）、注入与凭证泄露，优先给出最小纵深防御修复。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["security", "threat-modeling", "stride", "ssrf", "authz", "defense"],
      settingsSchema: [
        {
          key: "THREAT_FRAMEWORK",
          label: "威胁分析框架",
          type: "select",
          description: "控制威胁建模报告的分类维度与侧重点",
          defaultValue: "stride",
          options: [
            { value: "stride", label: "STRIDE 六维威胁建模（推荐）" },
            { value: "owasp", label: "OWASP Top 10 / API Security 映射" },
            { value: "attack-tree", label: "关键资产攻击路径树" },
          ],
        },
        {
          key: "DRAW_TRUST_BOUNDARY",
          label: "自动绘制信任边界架构图",
          type: "boolean",
          description: "输出威胁模型时附带 flowchart 信任边界图，直观标出不可信输入入口",
          defaultValue: true,
        },
        {
          key: "SCOPE_WITH_ASK_USER",
          label: "背景不明时先卡片定界",
          type: "boolean",
          description: "威胁建模前若资产等级、部署暴露面或租户模型不明确，先用 ask-user 卡片确认",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "threat-model",
            label: "STRIDE 威胁建模与信任边界分析",
            description: "识别核心资产、绘制 flowchart 信任边界图，并按风险排布可执行纵深防御清单",
            template:
              "请为以下系统/功能执行 STRIDE 威胁建模（若暴露面、资产敏感度或租户模型尚不明确，先用 `ask-user` 交互式卡片提出 2–3 个定界问题）：\n1. 用 `flowchart LR`（配合 `subgraph` 信任边界）标出入口、核心资产与特权执行区\n2. 按 STRIDE（欺骗/篡改/抵赖/信息泄露/拒绝服务/提权）列出真实可利用威胁与具体攻击路径\n3. 给出按 P0/P1/P2 排序的最小纵深防御措施与验证测试项\n目标系统：\n",
          },
          {
            trigger: "ssrf-check",
            label: "SSRF、重定向与外链请求安全审计",
            description: "排查用户可控 URL、内网回环/元数据地址访问、3xx 跳转绕过与 DNS 重绑定风险",
            template:
              "请审计以下网络请求 / Webhook / 远程注册表拉取逻辑的 SSRF 与出站安全：\n- 协议与凭据限制（仅 `https:` 或显式受控策略，禁用 `file:`/`gopher:` 及 URL 账密）\n- 私有网段/回环/云元数据 IP（169.254.169.254、127.0.0.0/8、10/8、fc00::/7）拦截与 DNS 重绑定防护\n- 手动校验每一跳 HTTP 3xx 重定向目标、响应体大小上限与超时中断\n目标代码：\n",
          },
          {
            trigger: "authz-review",
            label: "认证与对象级鉴权（AuthN / AuthZ）审查",
            description: "排查 IDOR 越权、默认放行、客户端角色信任与批处理/异步接口鉴权遗漏",
            template:
              "请对以下模块执行认证（AuthN）与授权（AuthZ）不变量审查：\n1. 核查每条读写/删除/批量操作是否均校验“当前主体对目标对象”的所有权或角色权限（防 IDOR/BOLA）\n2. 确认所有权限判断坚持 Fail-Closed（默认拒绝），绝不信任前端传入的 `userId`/`role`/`isAdmin`\n3. 核查密钥、Session、Webhook 验签（常量时间比较）与敏感操作审计日志\n审查范围：\n",
          },
        ],
        skills: [
          {
            id: "security-threat-modeler-rules",
            name: "STRIDE 威胁建模与纵深防御准则",
            description: "信任边界图示、Fail-Closed 鉴权、SSRF 逐跳防护、路径隔离与密钥卫生清单",
            file: "rules/security-threat-modeler.md",
            activation: "on-demand",
            keywords: [
              "stride",
              "ssrf",
              "idor",
              "authz",
              "owasp",
              "threat model",
              "威胁建模",
              "越权漏洞",
              "信任边界",
              "安全审计",
            ],
            slashTriggers: ["threat-model", "ssrf-check", "authz-review"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/security-threat-modeler.md",
        content: [
          "# STRIDE 威胁建模与纵深防御准则",
          "",
          "## 1. 先定界、再画信任边界",
          "- 开启「背景不明时先卡片定界」且系统的部署暴露面（纯本地桌面 / 内网 / 公网多租户）、关键资产与合规假设不明确时，先用 `ask-user` 提问卡片确认 2–3 个核心定界问题，不做脱离实际的泛泛安全八股。",
          "- 开启「自动绘制信任边界架构图」时，使用 Orchestrator 原生 `flowchart LR` + `subgraph` 分层清晰标注**不可信外部区 -> 边界校验层 -> 特权核心/数据区**，重点聚焦跨边界箭头。",
          "",
          "## 2. STRIDE 与高频高危缺陷核查",
          "- **AuthN vs AuthZ 不变量（防提权/越权）**：已登录 ≠ 有权访问！每条对象级读写/更新/删除/批量接口必须基于服务端会话主体校验对象归属（防 IDOR/BOLA），且全部采用 **Fail-Closed（默认拒绝）**。",
          "- **SSRF 与重定向防护**：凡服务端发起面向外部 URL 的请求，必须限制协议白名单、拒绝内网/回环/云元数据地址（如 `169.254.169.254`），禁用自动盲跟随重定向并对每一跳 `Location` 重复执行完整 URL 安全校验，同时限定最大跳转次数、响应字节上限与超时。",
          "- **注入与路径隔离**：SQL 强制参数化查询；子进程禁用 shell 字符串拼接；文件访问必须 `realpathSync` 校验 containment 防 `../` 与软链接逃逸；HTML/SVG 渲染严禁把不可信内容拼入 `innerHTML`。",
          "- **密钥与凭据卫生**：密钥永不硬编码进仓库/清单、永不进入 LLM Prompt、永不打印进日志或报错返回；令牌/HMAC 校验采用常量时间比较（`timingSafeEqual`）；本地凭证文件权限保持 `0600`。",
          "",
          "## 3. 纵深防御输出要求",
          "- 每条威胁必须给出**前提条件 + 具体利用步骤 + 影响资产 + 最小可落地修复 + 回归安全测试建议**，杜绝堆砌无法落地的理论清单。",
        ].join("\n"),
      },
    ],
  },
];
