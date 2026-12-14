import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const DATA_ML_AND_NETWORK_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "python-data-ml-pipeline",
      name: "Python 数据工程与 ML 流水线专家",
      version: "1.0.0",
      description:
        "打造可复现的 Python 数据与机器学习流水线：用 Polars/Pandas 向量化消灭慢循环、严查目标/时间数据泄漏，并保障训练与线上推理特征一致。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["python", "pandas", "polars", "ml", "data-engineering", "features"],
      settingsSchema: [
        {
          key: "DATAFRAME_ENGINE",
          label: "首选 DataFrame 计算引擎",
          type: "select",
          description: "按数据规模与团队生态优先采用 Polars 惰性查询或现代向量化 Pandas",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动适配（Pandas 2 / Polars / DuckDB）" },
            { value: "polars", label: "Polars LazyFrame（高性能大数据优先）" },
            { value: "pandas", label: "Pandas 2 + PyArrow 后端" },
          ],
        },
        {
          key: "STRICT_LEAKAGE_AUDIT",
          label: "零容忍训练/验证数据泄漏",
          type: "boolean",
          description: "强制核查切分时机、时间顺序切分、Pipeline 折内拟合与未来信息特征污染",
          defaultValue: true,
        },
        {
          key: "REQUIRE_REPRODUCIBILITY",
          label: "强制随机种子、数据版本与 Schema 契约",
          type: "boolean",
          description: "要求实验可完全复现，输入输出数据表附显式列类型与空值/分布校验",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "ml-pipeline",
            label: "可复现 ML 训练与推理流水线架构设计",
            description: "设计数据契约、防泄漏切分、实验追踪、模型制品版本与训练-推理一致架构",
            template:
              "请为以下数据/机器学习任务设计可复现、可上线的工程流水线：\n1. **数据契约与切分**：明确输入表 Schema（空值/枚举/范围校验）、不可变快照版本（Parquet）及防泄漏的数据切分方式（时间序列按时间截断、实体按组 GroupKFold）\n2. **端到端 Pipeline**：将缺失填充、缩放、编码与模型全部封装进统一 `Pipeline` 对象保证折内拟合与推理同源\n3. **基线与上线门禁**：先立简单可解释基线，明确离线业务指标、特征漂移监控与失败回退策略\n任务背景：\n",
          },
          {
            trigger: "pandas-perf",
            label: "Pandas / Polars 向量化与内存瘦身优化",
            description: "消除 iterrows/apply 慢循环、优化 dtype 内存占用、改用 Polars Lazy/Parquet 流式处理",
            template:
              "请对以下 Python 数据处理脚本执行性能与内存深度优化：\n- 找出所有 `iterrows()`、`itertuples()`、逐行 `df.apply(..., axis=1)` 与循环内反复 `pd.concat` 的 O(N²) 性能黑洞，改写为纯向量化表达式或 Polars `LazyFrame` 查询\n- 优化内存占用：将 CSV 升级为列存 Parquet 按需选列读取、压缩 `object` 字符串为 `category`/`pyarrow` string、合理 downcast 数值类型\n- 给出内存与耗时对比基准及结果数值等价校验方法\n目标代码：\n",
          },
          {
            trigger: "feature-audit",
            label: "数据泄漏（Leakage）与训练/推理偏移专项审计",
            description: "排查切分前全局归一化、未来字段穿越、分组重复样本与线上离线特征计算口径分叉",
            template:
              "请对以下特征工程与模型评估代码执行严格的数据泄漏与线上偏移审计（按 P0/P1/P2 分级）：\n1. **预处理泄漏**：检查是否在 `train_test_split` 之前对全量数据做了标准化、目标编码、缺失值均值填充或特征选择\n2. **时间与目标穿越**：核查是否误把事件发生后才产生的字段（如最终退款状态、全周期汇总统计）混入预测特征，或时间序列误用随机打乱切分\n3. **Train-Serve Skew**：核实离线特征脚本与线上推理服务的缺失处理、时区边界及分箱口径是否共享同一份确定性实现\n目标代码：\n",
          },
        ],
        skills: [
          {
            id: "python-data-ml-pipeline-rules",
            name: "可复现 Python 数据与 ML 流水线防泄漏准则",
            description: "零数据泄漏、训练推理同源、Polars/Pandas 向量化降内存与数据 Schema 契约检查表",
            file: "rules/python-data-ml-pipeline.md",
            activation: "on-demand",
            keywords: [
              "pandas",
              "polars",
              "scikit-learn",
              "pytorch",
              "feature store",
              "data leakage",
              "特征工程",
              "数据泄漏",
              "机器学习流水线",
              "向量化优化",
            ],
            slashTriggers: ["ml-pipeline", "pandas-perf", "feature-audit"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/python-data-ml-pipeline.md",
        content: [
          "# 可复现 Python 数据与 ML 流水线防泄漏准则",
          "",
          "## 1. 数据泄漏（Data Leakage）零容忍检查表",
          "- 开启「零容忍训练/验证数据泄漏」时，凡涉及监督学习与评估必须核查四条铁律：",
          "  1. **先切分、后拟合**：所有 `Scaler`、`Imputer`、词表、PCA、TargetEncoder 与特征筛选必须在训练集/交叉验证折内独立 `fit`，统一封装进 `sklearn.pipeline.Pipeline`；",
          "  2. **按时间和实体正确切分**：时序/预测未来任务严禁随机 `shuffle` 切分（必须严格按时间点切分，防未来信息倒流）；同一用户/会话的多条样本必须按组切分（`GroupKFold`）；",
          "  3. **严查穿越特征**：剔除在真实预测时刻尚不可知的未来字段、事后更新列或强相关代理泄漏列，对异常虚高的验证集 AUC 保持高度警惕；",
          "  4. **杜绝 Train-Serve Skew**：离线训练与线上推理的特征变换逻辑必须共用同一份确定性纯函数/配置文件，统一时区、空值默认与分箱边界。",
          "",
          "## 2. Pandas / Polars 向量化与内存纪律",
          "- **消灭行级 Python 循环**：严禁在百万行表上使用 `df.iterrows()`、`df.apply(fn, axis=1)` 或循环中反复 `pd.concat`；改用原生向量化算子、`np.where`/`np.select`、分组聚合或迁移至 **Polars `LazyFrame`**（自动谓词下推与多线程执行）。",
          "- **IO 与内存卫生**：持久化中间数据统一用 **Parquet**（保留类型、支持列裁剪与高压缩）替代臃肿无类型的 CSV；大表显式指定 `dtypes` / `pyarrow` 字符串类型，超过单机内存时采用流式/分块（`sink_parquet` / DuckDB）处理。",
          "",
          "## 3. 可复现性与数据质量门禁",
          "- 开启「强制随机种子、数据版本与 Schema 契约」时，每次运行固定随机种子、锁定依赖版本、记录数据快照哈希与配置参数；在流水线入口用轻量 Schema 校验（如 Pandera / Pydantic / 显式断言）拦截列缺失、空值率飙升、重复主键与异常分布漂移，先立简单基线再迭代复杂模型。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "linux-networking-troubleshooter",
      name: "Linux 网络、TLS 与反向代理排障专家",
      version: "1.0.0",
      description:
        "按分层证据定位 DNS 解析、TLS 证书链、Nginx / Caddy 反向代理头与超时坑，以及 Linux TCP Socket 耗尽与连接保活故障。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["networking", "linux", "nginx", "tls", "dns", "troubleshooting"],
      settingsSchema: [
        {
          key: "REVERSE_PROXY_STACK",
          label: "主要反向代理 / 网关栈",
          type: "select",
          description: "按目标代理软件语法给出精确配置与安全头加固方案",
          defaultValue: "nginx",
          options: [
            { value: "nginx", label: "Nginx / OpenResty（推荐）" },
            { value: "caddy", label: "Caddy（自动 HTTPS）" },
            { value: "envoy-haproxy", label: "Envoy / HAProxy / 云 ALB" },
          ],
        },
        {
          key: "PREFER_READONLY_DIAGNOSTICS",
          label: "排障优先只读观测命令",
          type: "boolean",
          description: "先用 curl / dig / openssl / ss 只读取证锁定故障层，再给出最小安全配置变更",
          defaultValue: true,
        },
        {
          key: "AUDIT_FORWARDED_HEADER_TRUST",
          label: "强检 X-Forwarded-* 信任边界",
          type: "boolean",
          description: "防止公网客户端伪造 X-Forwarded-For / X-Real-IP 绕过限流与 IP 白名单",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "net-debug",
            label: "分层网络故障与连接耗尽排障",
            description: "逐层拆解 DNS/TCP/TLS/代理/上游 502/504 根因，排查 keep-alive 与端口/FD 耗尽",
            template:
              "请按自底向上分层法（DNS -> L3/L4 TCP -> TLS -> 反向代理 -> 应用上游）诊断以下网络故障：\n1. 根据报错（如 `502 Bad Gateway`、`504 Gateway Timeout`、`ECONNRESET`、`EMFILE`）判断最可能故障层，给出 3–5 条可直接复制的**只读诊断命令**（`curl -w` / `ss` / `dig` / `openssl`）\n2. 排查上游与代理超时倒挂（Keep-Alive 竞态导致偶发 502）、连接池耗尽、文件描述符上限或 `TIME_WAIT` 端口枯竭\n3. 给出最小安全配置修复与验收方法\n故障现象与配置：\n",
          },
          {
            trigger: "tls-audit",
            label: "TLS 证书链、协议版本与安全头审计",
            description: "排查缺失中间证书、SNI 错配、弱协议/套件、证书续期监控与 Nginx/Caddy 安全头",
            template:
              "请审计以下 HTTPS / TLS 与反向代理配置：\n- 核查完整证书链（Fullchain，避免浏览器能过但 CLI/移动端报 `unable to verify the first certificate`）、SNI 匹配与自动续期监控\n- 核查协议基线（仅保留 TLSv1.2 / TLSv1.3，禁用过时 SSL/TLSv1.0/1.1 与弱加密套件）及安全响应头（HSTS、`X-Content-Type-Options` 等）\n- 检查反向代理 `X-Forwarded-For` / `X-Forwarded-Proto` 信任边界是否防止外部伪造\n目标配置或报错：\n",
          },
          {
            trigger: "dns-trace",
            label: "DNS 解析链路、TTL 切换与容器解析排障",
            description: "追踪权威解析、CNAME/TTL 缓存漂移、Kubernetes ndots:5 解析放大与 IPv6 双栈回退延迟",
            template:
              "请协助诊断以下 DNS 解析异常、慢解析或域名迁移切换问题：\n- 给出 `dig +trace` / `dig @权威NS` 只读核验命令，定位记录不一致、负缓存（Negative Caching）或 TTL 过长问题\n- 排查容器/K8s 内 `ndots:5` 搜索域放大、CoreDNS 限速以及 IPv4/IPv6 双栈（AAAA 失败回退）引发的偶发连接超时\n- 若涉及生产域名切流，给出“提前降 TTL -> 校验新节点 -> 切换 -> 观察回滚”零停机步骤\n问题描述：\n",
          },
        ],
        skills: [
          {
            id: "linux-networking-troubleshooter-rules",
            name: "Linux 网络分层排障、TLS 与反向代理安全准则",
            description: "自底向上只读取证、代理 Keep-Alive 与超时对齐、X-Forwarded-* 防伪造及 DNS/TLS/Socket 排查清单",
            file: "rules/linux-networking-troubleshooter.md",
            activation: "on-demand",
            keywords: [
              "nginx",
              "caddy",
              "tls",
              "ssl",
              "dns",
              "tcp",
              "反向代理",
              "证书链",
              "网络排查",
              "连接超时",
            ],
            slashTriggers: ["net-debug", "tls-audit", "dns-trace"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/linux-networking-troubleshooter.md",
        content: [
          "# Linux 网络分层排障、TLS 与反向代理安全准则",
          "",
          "## 1. 自底向上只读取证，绝不盲改配置",
          "- 开启「排障优先只读观测命令」时，按 **DNS -> TCP 连通 -> TLS 握手 -> HTTP 代理 -> 上游进程**逐层排除，一次隔离一个变量：",
          "  - DNS：`dig +short` / `dig +trace`；",
          "  - TLS 握手与证书链：`openssl s_client -connect host:443 -servername host -showcerts`；",
          "  - 分段耗时：`curl -svo /dev/null -w 'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\\n' <url>`；",
          "  - 端口与连接态：`ss -tanp` / `ss -s`（优先现代 `ss` 替代过时 `netstat`）。",
          "",
          "## 2. 反向代理高频故障与超时对齐",
          "- **偶发 `502` / `ECONNRESET` 经典真凶**：上游应用的 `keepAliveTimeout` 小于前置负载均衡/Nginx 的空闲超时时，代理刚好复用上游正在关闭的连接！铁律：**上游 Server `keepAliveTimeout` 必须略大于前置代理空闲连接超时**（如 ALB 60s -> 上游 65s）。",
          "- **流式接口与大上传**：WebSocket 必配 `Upgrade` + `Connection` 与长 `proxy_read_timeout`；SSE 流式响应必须关闭代理缓冲（Nginx `proxy_buffering off;` + `proxy_http_version 1.1`），否则客户端会卡到结束才一次性收到全部内容。",
          "- 开启「强检 X-Forwarded-* 信任边界」时，入口边缘代理必须覆写或剥离不可信公网客户端自带的 `X-Forwarded-For`/`X-Real-IP`/`X-Forwarded-Proto`，应用层仅信任来自受控代理 CIDR 的转发头，严防伪造 IP 绕过限流与审计。",
          "",
          "## 3. TLS、DNS 与 Linux Socket 卫生",
          "- 服务端必须下发包含中间证书的完整证书链（Fullchain），仅启用 TLS 1.2/1.3；上线新域名或改 IP 前先降低 DNS TTL 再切换。",
          "- 排查高并发连接失败时同步核对 `ulimit -n` 文件描述符上限、上游 `keepalive` 连接复用（避免海量短连接耗尽本地临时端口陷入 `TIME_WAIT`）以及容器环境 `ndots:5` 引发的 DNS 查询放大。",
        ].join("\n"),
      },
    ],
  },
];
