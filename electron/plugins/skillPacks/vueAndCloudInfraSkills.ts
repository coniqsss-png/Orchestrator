import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const VUE_AND_CLOUD_INFRA_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "vue-nuxt-craftsman",
      name: "Vue 3 与 Nuxt SSR 工程工匠",
      version: "1.0.0",
      description:
        "治理 Vue 3 响应式失效与副作用泄漏、规范 Pinia 状态解耦，并严防 Nuxt SSR 跨请求状态串漏与客户端水合不匹配。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["vue", "vue3", "pinia", "nuxt", "ssr", "composables"],
      settingsSchema: [
        {
          key: "VUE_STACK_MODE",
          label: "Vue 工程形态",
          type: "select",
          description: "区分纯 SPA Vue 3 项目与全栈 SSR Nuxt 3/4 项目审查重点",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（Vue 3 / Nuxt）" },
            { value: "vue-spa", label: "Vue 3 + Vite + Pinia SPA" },
            { value: "nuxt-ssr", label: "Nuxt 3/4 SSR 全栈应用" },
          ],
        },
        {
          key: "STRICT_SCRIPT_SETUP_TS",
          label: "坚持 <script setup lang=\"ts\"> 类型契约",
          type: "boolean",
          description: "要求使用泛型 defineProps / defineEmits / defineModel 并避免破坏响应式解构",
          defaultValue: true,
        },
        {
          key: "CHECK_SSR_CROSS_REQUEST_LEAK",
          label: "强检 SSR 跨请求状态串漏",
          type: "boolean",
          description: "拦截模块顶层可变单例 ref / reactive 在 SSR 多用户请求间共享数据的高危隐患",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "vue-review",
            label: "Vue 3 响应式、Composable 与性能审查",
            description: "排查解构断响应、滥用 watch 替代 computed、深层 reactive 监听开销与卸载清理遗漏",
            template:
              "请以资深 Vue 3 架构师视角审查以下 SFC 组件与 Composables（附精确文件与行号）：\n1. 响应式正确性：排查解构 `reactive`/Props 丢失响应、大只读列表未用 `shallowRef`、滥用 `watch` 同步派生状态（应改 `computed`）\n2. 生命周期与内存安全：核查 `watch`/`watchEffect`/事件监听/定时器是否在 `onUnmounted` 或 `onScopeDispose` 释放\n3. 模板与类型质量：检查 `v-for` 稳定 `:key`、避免 `v-if` 与 `v-for` 同节点混用及 TypeScript `defineProps`/`defineEmits` 契约完整性\n目标代码：\n",
          },
          {
            trigger: "pinia-audit",
            label: "Pinia Store 架构与状态边界审计",
            description: "排查 storeToRefs 遗漏、巨型上帝 Store、循环依赖、异步竞态覆盖与 SSR 状态隔离",
            template:
              "请审计以下 Pinia Store 定义与消费代码：\n- 检查组件解构 state/getters 是否正确使用 `storeToRefs(store)`（而 actions 直接解构）\n- 识别职责过载的巨型 Store、Store 间循环调用以及异步 action 连续触发的乱序回写竞态\n- 核查 SSR 场景下是否在请求外提前调用 `useXxxStore()` 导致跨请求状态污染\n目标 Store：\n",
          },
          {
            trigger: "nuxt-ssr",
            label: "Nuxt SSR 数据拉取、水合与安全诊断",
            description: "排查 useAsyncData/useFetch 重复请求、Hydration Mismatch、顶层单例串数据与 server/api 边界",
            template:
              "请对以下 Nuxt 页面、插件或 `server/api` 接口执行 SSR 健壮性审计：\n1. 核查全局模块级 `ref` / 缓存对象是否存在跨用户 SSR 状态污染（应改用 `useState` 或请求级作用域）\n2. 检查 `useAsyncData` / `useFetch` 是否具备稳定唯一 key、正确 `pick`/`transform` 精简 payload、避免在客户端二次重复请求\n3. 定位 Hydration Mismatch 根因，并核实 `runtimeConfig` 私有密钥绝未暴露进 `runtimeConfig.public`\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "vue-nuxt-craftsman-rules",
            name: "Vue 3 响应式纪律、Pinia 分层与 Nuxt SSR 安全准则",
            description: "防解构断响应、computed 优先、onScopeDispose 清理、Pinia 边界与 Nuxt 零跨请求泄漏清单",
            file: "rules/vue-nuxt-craftsman.md",
            activation: "on-demand",
            keywords: [
              "vue",
              "vue3",
              "pinia",
              "nuxt",
              "composables",
              "hydration",
              "响应式泄漏",
              "组合式函数",
              "状态管理",
              "水合不匹配",
            ],
            slashTriggers: ["vue-review", "pinia-audit", "nuxt-ssr"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/vue-nuxt-craftsman.md",
        content: [
          "# Vue 3 响应式纪律、Pinia 分层与 Nuxt SSR 安全准则",
          "",
          "## 1. 响应式正确性与性能防坑",
          "- **保护响应式链路**：严禁直接解构 `reactive()` 对象或 Pinia store 的 state/getters（必须用 `toRefs()` / `storeToRefs()`）；默认优先 `ref()` 明确 `.value` 语义，避免整个 `reactive` 对象被重新赋值后断开追踪。",
          "- **`computed` 优先于 `watch`**：凡可由现有状态纯计算派生的值，一律用 `computed`（绝不写 `watch` 手动同步另一份 `ref` 制造冗余更新与时序错乱）；`watch` 仅用于真正副作用，并避免无必要 `deep: true` 遍历大树。",
          "- **大对象优化**：只读大数据集、第三方实例（地图/图表/编辑器）使用 `shallowRef` / `markRaw`，避免 Vue 深度递归 Proxy 化拖慢首帧与内存。",
          "",
          "## 2. Composable 与副作用生命周期闭环",
          "- 可复用 Composable 必须遵循单一职责并清理自身副作用：在 `onScopeDispose` / `onUnmounted` 中注销 DOM 监听、定时器、`ResizeObserver` 与进行中的 `AbortController`；切忌在 `await` 之后调用生命周期钩子（会丢失当前组件实例上下文）。",
          "- 模板严格遵守：`v-for` 必配稳定领域 `:key`、不与 `v-if` 同写在一个元素上、避免在模板内直接创建重型内联对象或高频过滤大数组。",
          "",
          "## 3. Pinia 模块化与 SSR 零串漏铁律",
          "- 推荐 Setup Store 语法（`defineStore('id', () => { ... })`）保持与 Composable 一致的类型推导；按领域拆分 Store，异步加载动作增加请求序号或取消令牌防乱序回写。",
          "- 开启「强检 SSR 跨请求状态串漏」时：**严禁在模块顶层声明跨请求可变的 `ref()` / `Map` / 全局单例**（在 Nuxt SSR 中会直接把用户 A 的隐私串给用户 B！）；请求内共享状态统一用 `useState('stable-key', () => ...)` 或 Pinia 请求实例。",
          "",
          "## 4. Nuxt SSR 数据与密钥边界",
          "- 服务端数据获取统一走 `useAsyncData` / `useFetch` 并提供确定性 key 与精简 `pick`/`transform`，减小序列化到 HTML 的 payload；私有 API 密钥只能放在 `runtimeConfig` 顶层并在 `server/` 目录消费，绝不放入 `runtimeConfig.public`。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "k8s-terraform-iac",
      name: "Kubernetes 与 Terraform IaC 架构师",
      version: "1.0.0",
      description:
        "加固 Kubernetes 探针、资源配额、PDB 与最小权限 RBAC，防范 Terraform 状态漂移与破坏性重建，并保障 Helm 模板可复现交付。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["kubernetes", "k8s", "terraform", "helm", "iac", "devops"],
      settingsSchema: [
        {
          key: "IAC_SAFETY_TIER",
          label: "基础设施变更安全等级",
          type: "select",
          description: "控制对生产集群变更、销毁保护与最小权限策略的审查严格度",
          defaultValue: "production",
          options: [
            { value: "production", label: "生产严格级（零停机 + 销毁防护，推荐）" },
            { value: "staging", label: "预发均衡级（安全基线 + 快速迭代）" },
          ],
        },
        {
          key: "REQUIRE_POD_HARDENING",
          label: "强制审查 Pod 安全上下文与探针",
          type: "boolean",
          description: "核查非 root 运行、只读根文件系统、能力裁剪、requests/limits 与优雅摘流",
          defaultValue: true,
        },
        {
          key: "REQUIRE_TF_PLAN_DIFF",
          label: "Terraform 改动必核 Plan 替换风险",
          type: "boolean",
          description: "显式标出可能触发 ForceNew（先删后建）的资源属性与状态迁移步骤",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "k8s-audit",
            label: "Kubernetes Manifest 可靠性与安全审计",
            description: "核查探针、优雅摘流、requests/limits、PDB/反亲和、RBAC 与 Pod SecurityContext",
            template:
              "请对以下 Kubernetes YAML 清单执行生产可靠性与安全基线审计（按 P0/P1/P2 分级）：\n1. **可用性与发布**：核查 `readinessProbe` / `livenessProbe` / `startupProbe`、`preStop` + `terminationGracePeriodSeconds`、多副本 `PodDisruptionBudget` 与拓扑分散\n2. **资源与稳定性**：核查合理的 CPU/Memory `requests` 与 `limits`、镜像标签锁定（禁用 `:latest`）\n3. **安全加固**：检查 `runAsNonRoot`、`allowPrivilegeEscalation: false`、`readOnlyRootFilesystem`、Capabilities `drop: [ALL]`、最小权限 RBAC 与 `NetworkPolicy`\n目标清单：\n",
          },
          {
            trigger: "tf-review",
            label: "Terraform 模块、状态漂移与变更风险审查",
            description: "识别破坏性 ForceNew 替换、状态锁与版本锁定缺失、宽泛 IAM 权限与敏感值暴露",
            template:
              "请审查以下 Terraform 代码或 `terraform plan` 输出：\n1. 标出所有会触发销毁重建（`forces replacement` / destroy）的有状态资源，评估是否需要 `lifecycle { create_before_destroy / prevent_destroy }` 或 `moved` 块无损重构\n2. 核查 Provider 与 Module 版本约束、远程状态锁定（Remote Backend Locking）以及避免在 `.tf` / `tfvars` 中硬编码凭据\n3. 审查 IAM / 安全组最小权限（拦截 `0.0.0.0/0` 管理端口与 `*` 宽泛动作）\n目标代码或 Plan：\n",
          },
          {
            trigger: "helm-check",
            label: "Helm Chart 模板卫生与多环境 Values 审计",
            description: "核查模板空值容错、校验和滚动触发、values.schema.json 约束与跨环境漂移",
            template:
              "请审计以下 Helm Chart 模板与 `values.yaml`：\n- 检查模板渲染是否防空值崩溃、是否正确引用标签/注解助手、ConfigMap/Secret 变更是否通过 `sha256sum` 注解触发安全滚动\n- 核查 `values.yaml` 是否清晰分离安全默认值与环境覆盖项、避免把明文密钥提交进 Git（应接入 External Secrets / KMS）\n- 给出 `helm lint` 与 `helm template --debug` 本地核验命令\n目标 Chart：\n",
          },
        ],
        skills: [
          {
            id: "k8s-terraform-iac-rules",
            name: "Kubernetes 韧性加固与 Terraform / Helm IaC 安全准则",
            description: "Pod 安全上下文与优雅摘流、最小 RBAC、Terraform 零意外销毁与 Helm 确定性交付清单",
            file: "rules/k8s-terraform-iac.md",
            activation: "on-demand",
            keywords: [
              "kubernetes",
              "k8s",
              "terraform",
              "helm",
              "kubectl",
              "iac",
              "探针配置",
              "状态漂移",
              "容器编排",
              "基础设施即代码",
            ],
            slashTriggers: ["k8s-audit", "tf-review", "helm-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/k8s-terraform-iac.md",
        content: [
          "# Kubernetes 韧性加固与 Terraform / Helm IaC 安全准则",
          "",
          "## 1. Kubernetes 零停机与韧性基线",
          "- **三探针各司其职**：`readinessProbe` 控制是否接入 Service 流量，`livenessProbe` 仅检测进程真正死锁（切忌把外部 DB 故障挂到 liveness 引发级联重启雪崩！），慢启动应用必配 `startupProbe`。",
          "- **优雅摘流**：滚动发布时 Pod 摘除与 kube-proxy 规则同步存在毫秒级竞态，生产服务配 `lifecycle.preStop` 短等待（如 5s）+ 合理 `terminationGracePeriodSeconds` + 应用内 `SIGTERM` 排空。",
          "- **配额与高可用**：每个容器必须明确 `requests`（内存 `requests == limits` 降低 OOM 不可预期驱逐风险）；多副本关键服务必须配置 `PodDisruptionBudget`（`minAvailable`/`maxUnavailable`）与 `topologySpreadConstraints`。",
          "",
          "## 2. Pod 与集群安全加固清单",
          "- 开启「强制审查 Pod 安全上下文与探针」时，默认执行：`runAsNonRoot: true`、`allowPrivilegeEscalation: false`、`readOnlyRootFilesystem: true`、`capabilities: { drop: [\"ALL\"] }`、`automountServiceAccountToken: false`（无需调 K8s API 时）。",
          "- 严禁使用 `:latest` 镜像标签；RBAC 严禁通配 `verbs: [\"*\"]` / `resources: [\"*\"]`；生产敏感凭据绝不明文写入 Git，统一通过 External Secrets / KMS 注入。",
          "",
          "## 3. Terraform 安全演进与防漂移纪律",
          "- 开启「Terraform 改动必核 Plan 替换风险」时，任何修改前必须核对 `terraform plan` 中的 destroy/replace 项；重构模块路径或资源名必须使用 `moved {}` 块而非任其销毁重建；数据库/存储桶等有状态核心资源必加 `lifecycle { prevent_destroy = true }`。",
          "- 强制锁定 `required_version`、Provider 版本区间与远端模块固定 Tag/Commit；启用带锁的 Remote Backend；敏感输出标记 `sensitive = true` 且绝不把密钥明文塞进普通变量文件。",
          "",
          "## 4. Helm 模板确定性交付",
          "- 保持 Chart 无副作用、幂等可重复渲染：变更前用 `helm lint` + `helm template` 核验最终生成的 YAML；用 `values.schema.json` 校验必填参数，杜绝环境配置隐式漂移。",
        ].join("\n"),
      },
    ],
  },
];
