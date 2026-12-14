import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const GRPC_AND_AWS_SECURITY_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "grpc-protobuf-architect",
      name: "gRPC 与 Protobuf 协议演进架构师",
      version: "1.0.0",
      description:
        "严守 Protobuf 线协议前后向兼容铁律（编号永不复用与 reserved 留位）、规范 gRPC Deadline 传导、标准状态码语义、流式背压与平滑升级。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["grpc", "protobuf", "proto3", "rpc", "buf", "compatibility"],
      settingsSchema: [
        {
          key: "PROTO_STYLE_GUIDE",
          label: "Protobuf 风格与校验基线",
          type: "select",
          description: "按团队规范遵循 Buf Standard 或 Google AIP 资源接口规范",
          defaultValue: "buf-standard",
          options: [
            { value: "buf-standard", label: "Buf Standard + 严格 Breaking Check（推荐）" },
            { value: "google-aip", label: "Google AIP 严格资源模型规范" },
          ],
        },
        {
          key: "ENFORCE_RESERVED_NUMBERS",
          label: "删除字段强制声明 reserved 编号与名称",
          type: "boolean",
          description: "彻底防止废弃字段编号在未来被复用导致跨版本静默数据错乱",
          defaultValue: true,
        },
        {
          key: "REQUIRE_DEADLINE_PROPAGATION",
          label: "所有 gRPC 调用强制显式 Deadline 超时",
          type: "boolean",
          description: "拦截无截止时间的 RPC 调用与未检查取消状态的流式循环",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "proto-review",
            label: "Protobuf Schema 建模与命名规范审查",
            description: "核查版本化 package、专属 Request/Response 包装、枚举 UNSPECIFIED=0、optional 与精度类型",
            template:
              "请按 Buf / Google AIP 工程标准审查以下 `.proto` 文件：\n1. **可演进性**：是否使用版本化包名（如 `acme.billing.v1`）、每个 RPC 是否拥有独立专属 `XxxRequest`/`XxxResponse`（不复用共享实体作顶层入参）、枚举 0 值是否为 `*_UNSPECIFIED`\n2. **字段精度与语义**：排查金额/高精度数误用 `float`/`double`、时间戳未用 `google.protobuf.Timestamp`、需要区分“未传 vs 零值”时是否正确使用 `optional` 或 `FieldMask`\n3. **性能与规范**：高频字段分配 `1–15` 单字节 tag，检查命名风格与注释完整度\n目标 `.proto`：\n",
          },
          {
            trigger: "grpc-design",
            label: "gRPC 服务契约、流式背压与错误语义设计",
            description: "设计 Unary vs Streaming 选型、Deadline 传导、标准 Status Code、重试策略与拦截器鉴权",
            template:
              "请为以下服务间通信场景设计生产级 gRPC 接口与运维护栏：\n- 明确 Unary / Server-Streaming / Bidi-Streaming 选型理由、单消息大小上限与流式背压/心跳保活\n- 映射业务异常到精确 gRPC 状态码（`INVALID_ARGUMENT` / `NOT_FOUND` / `ALREADY_EXISTS` / `FAILED_PRECONDITION` / `UNAVAILABLE` / `DEADLINE_EXCEEDED`）与结构化 `ErrorInfo` 详情\n- 明确端到端 Deadline 传导、Service Config 可重试策略（仅限幂等 + `UNAVAILABLE`）与 mTLS/Metadata 鉴权\n服务需求：\n",
          },
          {
            trigger: "wire-compat",
            label: "Protobuf 线协议前后向兼容性专项核查",
            description: "拦截编号复用、不兼容类型变更、repeated/map 切换与缺失 reserved 导致的线上反序列化灾难",
            template:
              "请对比以下 `.proto` 变更，执行严格的前后向线协议兼容性（Wire & JSON Compatibility）审计：\n1. 标出所有破坏线协议兼容的修改：更改字段编号、不兼容字段类型转换（如 `int32 <-> sint32` 或 `string <-> bytes`）、复用已删编号、修改 `oneof` 成员归属或变更枚举 0 值含义\n2. 核查删除字段是否同时 `reserved <number>` 与 `reserved \"<name>\"`（同时保护二进制与 JSON 映射）\n3. 对必须演进的字段给出零停机双字段过渡迁移方案\n变更内容：\n",
          },
        ],
        skills: [
          {
            id: "grpc-protobuf-architect-rules",
            name: "Protobuf 线协议兼容与 gRPC 生产工程准则",
            description: "reserved 防编号复用、专属请求响应包装、精确状态码、Deadline 贯通与流式背压清单",
            file: "rules/grpc-protobuf-architect.md",
            activation: "on-demand",
            keywords: [
              "grpc",
              "protobuf",
              "proto3",
              "buf",
              "rpc deadline",
              "wire format",
              "协议演进",
              "保留字段",
              "流式rpc",
              "线协议兼容",
            ],
            slashTriggers: ["proto-review", "grpc-design", "wire-compat"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/grpc-protobuf-architect.md",
        content: [
          "# Protobuf 线协议兼容与 gRPC 生产工程准则",
          "",
          "## 1. Protobuf 线协议兼容不可逾越的红线",
          "- **字段编号神圣不可变**：线上已发布字段的 Tag 编号**永不修改、永不复用**；开启「删除字段强制声明 reserved 编号与名称」时，删除任何字段或枚举值必须同时写入 `reserved 4, 7;` 与 `reserved \"old_field\";`（同时护住二进制线格式与 ProtoJSON 序列化）。",
          "- **警惕隐蔽线型不兼容**：`int32` 与 `sint32`（ZigZag 编码不同）、`fixed32` 与 `int32`、`string` 与非 UTF-8 `bytes` 均**不兼容**；把已有字段移入/移出 `oneof` 也会破坏语义兼容。",
          "- **可扩展建模习惯**：包名必带主版本号（`package foo.bar.v1;`）；每个 RPC 使用独立 `FooRequest` / `FooResponse`（避免未来加一个分页/追踪字段牵连其他方法）；每个 `enum` 的 `0` 值必须是 `*_UNSPECIFIED` 作为未知前向兼容默认值；局部更新明确使用 `google.protobuf.FieldMask`。",
          "",
          "## 2. gRPC Deadline、状态码与安全重试",
          "- 开启「所有 gRPC 调用强制显式 Deadline 超时」时，严禁发起无截止时间的 RPC；下游调用默认继承上游剩余 Deadline（自动传导超时预算），服务端长耗时循环定期检查 `ctx.Err()` 及时止损。",
          "- **精准状态码语义**：绝不把一切错误都抛成 `UNKNOWN` 或 `INTERNAL`！参数错用 `INVALID_ARGUMENT`，缺失用 `NOT_FOUND`，状态不允许用 `FAILED_PRECONDITION`，鉴权/权限严格区分 `UNAUTHENTICATED` 与 `PERMISSION_DENIED`，仅可重试瞬态故障用 `UNAVAILABLE`。",
          "- 重试只允许作用于幂等方法 + 明确瞬态码并配全抖动退避与次数上限；敏感认证凭据走加密传输（TLS/mTLS）下的 Metadata，绝不打印进拦截器访问日志。",
          "",
          "## 3. 流式 RPC 与载荷限额",
          "- 明确限制单条消息最大字节（默认 4MB，大文件拆块走流式而非盲目把上限调到几百 MB 引发 OOM）；流式服务必须处理慢消费者背压、空闲 Keepalive 与正常关闭收尾。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "terraform-aws-cloud-sec",
      name: "AWS 与云基础设施安全加固专家",
      version: "1.0.0",
      description:
        "严查云 IAM 最小权限与 OIDC 短期凭据替代长效密钥、收紧 VPC / 安全组暴露面、锁死 S3 公共访问与 KMS 加密，守护云端基础设施防线。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["aws", "iam", "vpc", "s3", "kms", "cloud-security"],
      settingsSchema: [
        {
          key: "CLOUD_SECURITY_POSTURE",
          label: "云安全加固基线级别",
          type: "select",
          description: "控制对多账号隔离、私有子网、KMS 独立密钥与审计日志的严格要求",
          defaultValue: "strict-prod",
          options: [
            { value: "strict-prod", label: "生产零信任加固（推荐）" },
            { value: "startup-lean", label: "轻量务实（先堵 P0 公网与宽权限高危口）" },
          ],
        },
        {
          key: "FORBID_STATIC_CLOUD_KEYS",
          label: "禁用长效静态 IAM Access Key",
          type: "boolean",
          description: "优先 IAM Role、IRSA / Pod Identity 与 GitHub OIDC 短期临时凭据",
          defaultValue: true,
        },
        {
          key: "ENFORCE_ENCRYPTION_AND_PRIVATE",
          label: "默认强制加密落盘与禁止公网裸露数据层",
          type: "boolean",
          description: "审查 S3/RDS/Redis/EBS 默认加密、Block Public Access 与私有子网隔离",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "iam-audit",
            label: "云 IAM 最小权限与提权路径审计",
            description: "揪出 Action/Resource 通配 *、危险 iam:PassRole 提权链、宽泛信任策略与静态长效密钥",
            template:
              "请对以下 AWS IAM Policy / Trust Policy / Terraform IAM 配置执行最小权限安全审计（按 P0/P1/P2 分级）：\n1. **宽权限与提权链**：拦截 `\"Action\": \"*\"`、`\"Resource\": \"*\"` 及无资源/条件约束的 `iam:PassRole`、`sts:AssumeRole`、`iam:Put*Policy` 提权路径\n2. **信任边界与 OIDC**：核查 OIDC Role 的 `Condition` 是否严格锁定精确 `sub`（仓库+分支/环境，绝不通配整个 org 或任意仓库）与防混淆代理人（`aws:SourceAccount` / `ExternalId`）\n3. **零长效密钥**：将静态 `aws_iam_access_key` 替换为 Role / OIDC 短期凭据\n目标策略：\n",
          },
          {
            trigger: "vpc-review",
            label: "VPC 子网隔离、安全组与出站边界审查",
            description: "拦截数据库/管理口对 0.0.0.0/0 开放、公私子网混布、IMDSv1 漏洞与内网暴露面",
            template:
              "请审计以下 VPC、子网、安全组（Security Group）与网关配置：\n1. 拦截对 `0.0.0.0/0` 或 `::/0` 开放 SSH(22)/RDP(3389)/数据库(5432/3306/6379)/内部管理端口的入站规则\n2. 核实数据库、缓存与业务计算实例部署在**无公网 IP 的私有子网**，安全组采用“按源安全组 ID 引用”而非宽泛 CIDR，EC2 强制仅启用 `IMDSv2`（`http_tokens = \"required\"`）\n3. 审查出站放行范围、VPC Endpoints 与 VPC Flow Logs / CloudTrail 审计开启状态\n目标配置：\n",
          },
          {
            trigger: "s3-lockdown",
            label: "S3 存储桶、KMS 加密与 Secrets Manager 加固",
            description: "强制 Block Public Access、仅 TLS 访问、KMS 加密、防误删版本控制与凭据轮转",
            template:
              "请对以下 S3 存储桶、KMS 密钥与密钥管理配置执行安全锁死审查：\n- 核实全部非静态公开桶启用全四项 `BlockPublicAcls / IgnorePublicAcls / BlockPublicPolicy / RestrictPublicBuckets = true`，并附 Bucket Policy 强制 `aws:SecureTransport = true`（拒绝明文 HTTP）\n- 检查服务器端加密（SSE-KMS / SSE-S3）、KMS Key Policy 最小权限与自动轮转、关键桶开启 Versioning 防勒索误删\n- 确认密钥存储于 Secrets Manager / SSM SecureString（严禁明文写入 Terraform state/UserData/环境变量清单）\n目标配置：\n",
          },
        ],
        skills: [
          {
            id: "terraform-aws-cloud-sec-rules",
            name: "AWS 云 IAM 最小权限、VPC 隔离与 S3/KMS 加固准则",
            description: "零静态长效密钥、防 PassRole/OIDC 提权、私有子网与 IMDSv2、S3 全锁与 TLS/KMS 强制清单",
            file: "rules/terraform-aws-cloud-sec.md",
            activation: "on-demand",
            keywords: [
              "aws",
              "iam",
              "vpc",
              "kms",
              "s3 bucket",
              "secrets manager",
              "云安全",
              "最小权限",
              "安全组",
              "存储桶加固",
            ],
            slashTriggers: ["iam-audit", "vpc-review", "s3-lockdown"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/terraform-aws-cloud-sec.md",
        content: [
          "# AWS 云 IAM 最小权限、VPC 隔离与 S3/KMS 加固准则",
          "",
          "## 1. IAM 零静态密钥与最小权限防线",
          "- 开启「禁用长效静态 IAM Access Key」时，CI/CD（GitHub Actions 等）一律通过 **OIDC Federation** 换取短期临时 STS 凭据，计算工作负载一律走 Instance Profile / ECS Task Role / EKS Pod Identity，杜绝长期有效的 `AKIA...` 静态密钥。",
          "- **死盯高危提权组合**：绝不允许业务角色拥有无约束的 `\"Action\": \"*\"` / `\"Resource\": \"*\"`；对 `iam:PassRole`、`sts:AssumeRole` 必须限定精确目标 ARN；GitHub OIDC Trust Policy 的 `token.actions.githubusercontent.com:sub` 必须锁定精确仓库与分支/环境（如 `repo:org/app:ref:refs/heads/main`），绝不写 `repo:org/*`！",
          "- 跨账号信任策略强制校验 `aws:SourceAccount` / `ExternalId` 防止混淆代理人（Confused Deputy）攻击。",
          "",
          "## 2. VPC 网络微隔离与计算基线",
          "- **数据层绝对不上公网**：RDS、Redis、Elasticsearch 与内部微服务部署于私有子网且关闭 `publicly_accessible`；安全组严禁向 `0.0.0.0/0` 暴露 SSH(22)、RDP(3389) 或数据库端口（运维接入改走 SSM Session Manager / 跳板隧道），服务间互访优先引用**上游安全组 ID** 而非整个子网 CIDR。",
          "- 所有 EC2 / 启动模板强制 `http_tokens = \"required\"`（**仅允许 IMDSv2**），彻底堵死 SSRF 窃取实例临时凭据通道。",
          "",
          "## 3. S3 锁死、KMS 加密与密钥托管",
          "- 开启「默认强制加密落盘与禁止公网裸露数据层」时：所有 S3 存储桶默认开启全部 4 项 `PublicAccessBlock`、默认服务器端加密（优先 SSE-KMS + Bucket Key）、Bucket Policy 显式拒绝 `aws:SecureTransport == false` 的非 HTTPS 请求，公网静态分发一律经 CloudFront OAC 而非直接公开桶。",
          "- 应用密钥统一托管于 AWS Secrets Manager 或 SSM Parameter Store（`SecureString`）并按资源 ARN 授权最小读取，严禁明文塞进 Terraform 变量、Lambda 控制台快照或 EC2 UserData。",
        ].join("\n"),
      },
    ],
  },
];
