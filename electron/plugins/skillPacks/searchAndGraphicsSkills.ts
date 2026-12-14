import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const SEARCH_AND_GRAPHICS_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "search-rag-vector-engineer",
      name: "混合搜索与向量检索调优专家",
      version: "1.0.0",
      description:
        "融合 BM25 词法与 Dense 向量混合检索（RRF / Rerank）、治理结构化切分与租户权限前置过滤，并精调 pgvector / Elasticsearch / Meilisearch 索引延迟。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["search", "pgvector", "elasticsearch", "bm25", "hybrid-search", "rerank"],
      settingsSchema: [
        {
          key: "SEARCH_ENGINE_TARGET",
          label: "目标检索引擎栈",
          type: "select",
          description: "按目标检索引擎给出精确索引结构、中文分词与查询调优参数",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（pgvector / ES / Meilisearch）" },
            { value: "pgvector", label: "PostgreSQL + pgvector + FTS" },
            { value: "elasticsearch", label: "Elasticsearch / OpenSearch" },
            { value: "meilisearch", label: "Meilisearch / Typesense" },
          ],
        },
        {
          key: "PREFER_HYBRID_RETRIEVAL",
          label: "默认采用词法 + 向量混合检索",
          type: "boolean",
          description: "结合精准关键词/代码符号匹配与语义向量召回，规避纯向量漏查专有名词与错误码",
          defaultValue: true,
        },
        {
          key: "ENFORCE_ACL_PREFILTER",
          label: "强制租户与权限前置过滤",
          type: "boolean",
          description: "杜绝先全库 Top-K 再应用层过滤导致的空结果与跨租户信息泄漏隐患",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "search-rank",
            label: "搜索相关性、中文分词与排序打分调优",
            description: "诊断零召回与排序错乱，优化字段权重、CJK 分词、同义词与新鲜度衰减",
            template:
              "请对以下搜索查询与排序链路执行相关性诊断与调优：\n1. 分析召回盲区（专有名词、错误码、中英混排分词、拼写容错与精确短语加权）\n2. 设计清晰可解释的打分公式（标题/标签/正文字段 boost、时间新鲜度衰减、业务热度平滑防马太效应）\n3. 给出离线 MRR / NDCG@10 黄金查询评测集构造建议，避免凭感觉盲调权重\n搜索场景与现行查询：\n",
          },
          {
            trigger: "hybrid-rag",
            label: "BM25 + 向量混合检索与 Rerank 流水线设计",
            description: "设计结构化 Chunking、RRF 倒数排名融合、交叉编码器重排与权限安全过滤",
            template:
              "请为以下知识库/代码检索场景设计高召回低延迟的混合检索（Hybrid Search）流水线：\n- **切分与索引**：按文档标题/代码块边界做结构感知切分，保留父级上下文元数据与更新幂等去重键\n- **召回与融合**：并行执行 BM25 词法检索与向量 ANN 检索，通过 RRF（Reciprocal Rank Fusion）融合并对 Top-N 做轻量 Rerank\n- **安全与延迟**：确保租户/ACL 权限过滤在检索层生效，并给出端到端 P95 延迟预算拆分\n业务与数据特征：\n",
          },
          {
            trigger: "index-tuning",
            label: "pgvector / ES 索引参数与零停机重建调优",
            description: "优化 HNSW/IVFFlat 参数、分片大小、过滤索引组合与别名无感重建方案",
            template:
              "请审计以下检索索引配置（pgvector / Elasticsearch / Meilisearch）的查询延迟、内存占用与重建策略：\n1. 评估近似最近邻索引参数（如 pgvector HNSW `m`/`ef_construction`/`ef_search` 或 IVFFlat `lists`/`probes`）与实际召回率权衡\n2. 核查过滤条件（`tenant_id`/`status`/时间范围）与向量索引协同是否退化为全表扫描或返回不足 K 条\n3. 设计更换 Embedding 模型或 Mapping 时的**双写 + Alias 切换零停机重建方案**\n目标索引定义：\n",
          },
        ],
        skills: [
          {
            id: "search-rag-vector-engineer-rules",
            name: "混合检索、相关性排序与向量索引工程准则",
            description: "BM25+向量 RRF 混合召回、结构化切分、ACL 前置过滤、HNSW 调优与零停机重建清单",
            file: "rules/search-rag-vector-engineer.md",
            activation: "on-demand",
            keywords: [
              "pgvector",
              "elasticsearch",
              "meilisearch",
              "bm25",
              "hnsw",
              "rerank",
              "向量检索",
              "混合搜索",
              "召回排序",
              "索引调优",
            ],
            slashTriggers: ["search-rank", "hybrid-rag", "index-tuning"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/search-rag-vector-engineer.md",
        content: [
          "# 混合检索、相关性排序与向量索引工程准则",
          "",
          "## 1. 词法 + 向量混合召回优先",
          "- 开启「默认采用词法 + 向量混合检索」时，绝不迷信纯向量检索：纯 Embedding 对精确标识符（错误码 `ERR_409`、函数名、SKU 编号、短专有名词）召回很差，而纯 BM25 对口语化语义改写乏力。",
          "- 标配两阶段漏斗：**并行召回**（BM25 Top-K + Vector ANN Top-K） -> **RRF 倒数排名融合**（避免不同打分尺度硬加权失真） -> 可选 **Cross-Encoder Rerank** 精排最终 Top-5~10，并把延迟拆解到每步预算内。",
          "",
          "## 2. 权限前置过滤与多租户隔离底线",
          "- 开启「强制租户与权限前置过滤」时，租户 ID 与文档 ACL 过滤必须与检索一体执行（或按高基数租户分区 + 迭代扫描 `hnsw.iterative_scan`）；严禁“全库先取 Top-20 再应用层过滤掉无权文档”，这不仅在少数可见文档时返回 0 结果，还极易在缓存/调试路径引发跨租户信息泄漏。",
          "",
          "## 3. 结构感知切分与零停机索引演进",
          "- 切分文档与代码时按章节标题、段落或 AST 函数边界切分，把标题面包屑与来源路径注入元数据/Chunk 前缀，避免孤立碎片丢失主语；同步支持增量 Upsert 与源文档删除时的级联清理（杜绝已删文档成为“幽灵召回”）。",
          "- 更换 Embedding 模型、维度或分词器 Mapping 时，必须采用**新建版本化索引 -> 全量回填 + 增量双写 -> 指标验收 -> Alias 原子切换**实现零停机升级。",
          "",
          "## 4. 索引参数与离线评测实证",
          "- pgvector 优先 HNSW（小中型实时更新）并按实测 Recall@10 vs P95 延迟调节 `ef_search`；Elasticsearch 合理规划分片数（单分片 10–50GB，拒绝海量小分片）、中文与中英混排显式配置分词器。",
          "- 任何排序/切分/模型改动必须对照固定黄金查询集量化评估 Recall@K / MRR / NDCG@10，拒绝单凭 2 个肉眼样例拍板。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "webgl-canvas-visualizer",
      name: "Canvas / SVG / WebGL 可视化性能匠人",
      version: "1.0.0",
      description:
        "精准选型 SVG / Canvas 2D / WebGL，攻克 HiDPI 高清缩放、60fps 局部重绘与空间索引拾取，同时严守数据可视化真实性与色盲友好调色规范。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["canvas", "svg", "webgl", "dataviz", "graphics", "performance"],
      settingsSchema: [
        {
          key: "GRAPHICS_RENDER_TIER",
          label: "默认图形渲染后端策略",
          type: "select",
          description: "按图元数量级与交互复杂度推荐最易维护且流畅的渲染引擎",
          defaultValue: "adaptive",
          options: [
            { value: "adaptive", label: "按规模自适应（<500 SVG / 中等 Canvas / 万级 WebGL）" },
            { value: "svg-first", label: "SVG 优先（矢量锐利 + 原生 DOM 无障碍）" },
            { value: "canvas-webgl", label: "Canvas / WebGL 高密度高性能优先" },
          ],
        },
        {
          key: "ENFORCE_HIDPI_SCALING",
          label: "强制 Retina / DPR 高清像素适配",
          type: "boolean",
          description: "所有 Canvas/WebGL 画布必须按 devicePixelRatio 缩放背板并在 ResizeObserver 中同步",
          defaultValue: true,
        },
        {
          key: "REQUIRE_COLORBLIND_PALETTE",
          label: "坚持色盲友好调色与双通道编码",
          type: "boolean",
          description: "数据图表使用色觉障碍安全色板，并辅以形状/线型/直接标签避免纯靠红绿区分",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "canvas-perf",
            label: "Canvas / WebGL 60fps 渲染与拾取性能优化",
            description: "解决模糊发虚、高频重绘卡顿、O(N) 鼠标命中扫描、离屏缓存与 GPU 资源泄漏",
            template:
              "请对以下 Canvas 2D / WebGL 渲染组件执行性能与稳定性审计：\n1. **清晰度与帧调度**：核实 `devicePixelRatio` 背板尺寸缩放、按需脏区重绘（静止画面绝不空转 60fps `rAF`）及卸载清理 `cancelAnimationFrame` / GPU Buffer / Texture\n2. **热路径优化**：消除绘制循环内的状态频繁切换、字体/路径重复解析与临时对象 GC 分配；必要时引入离屏 Canvas 分层缓存\n3. **交互拾取**：将 O(N) 几何遍历升级为网格/四叉树空间索引或离屏颜色拾取缓冲，并处理 `webglcontextlost` 恢复\n目标代码：\n",
          },
          {
            trigger: "svg-optimize",
            label: "SVG DOM 瘦身、动画性能与无障碍审查",
            description: "治理海量 SVG 节点卡顿、昂贵滤镜/阴影、精简路径精度与补齐可访问语义",
            template:
              "请审查以下 SVG 图表/矢量图形代码：\n- 识别过量 DOM 节点（>1000 节点评估合并 `<path>` 或切 Canvas）、昂贵的 `<filter>` 模糊/动态重排与未复用 `<defs>` 梯度\n- 精简冗余属性、规范 `viewBox` 响应式缩放与矢量描边（`vector-effect=\"non-scaling-stroke\"`）\n- 补齐无障碍语义（装饰图标 `aria-hidden=\"true\"`，信息图提供 `<title>`/`role=\"img\"` 与键盘焦点导航）\n目标 SVG：\n",
          },
          {
            trigger: "chart-design",
            label: "数据可视化选型、层级降噪与诚实表达评审",
            description: "去除图表噪音、校准坐标轴诚信、选用色盲友好色板与清晰空态/极值呈现",
            template:
              "请以专业数据可视化设计标准评审以下图表方案或实现：\n1. 图表类型是否最贴合数据关系（对比、趋势、分布、构成、流向），剔除 3D/花哨仪表盘/高噪音网格线与冗余图例\n2. 核查视觉诚信：柱状图从 0 基线起绘、避免误导性双 Y 轴、清晰标注单位/时间范围与缺失值/异常值\n3. 采用色盲友好色板（如 Okabe-Ito）+ 直接数据标注 + `tabular-nums` 等宽数字，并完善窄屏响应与悬浮提示可读性\n目标图表：\n",
          },
        ],
        skills: [
          {
            id: "webgl-canvas-visualizer-rules",
            name: "Canvas / SVG / WebGL 渲染性能与数据可视化准则",
            description: "按规模选后端、HiDPI 清晰缩放、按需 rAF 与空间索引拾取、资源清理及诚实色盲友好图表规范",
            file: "rules/webgl-canvas-visualizer.md",
            activation: "on-demand",
            keywords: [
              "canvas",
              "webgl",
              "svg",
              "dataviz",
              "echarts",
              "d3",
              "图形渲染",
              "高清缩放",
              "图表设计",
              "拾取命中",
            ],
            slashTriggers: ["canvas-perf", "svg-optimize", "chart-design"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/webgl-canvas-visualizer.md",
        content: [
          "# Canvas / SVG / WebGL 渲染性能与数据可视化准则",
          "",
          "## 1. 理性选择渲染后端",
          "- **< 500 个交互图元**：优先 **SVG**（天然矢量锐利、CSS 样式与屏幕阅读器友好）；",
          "- **500 – 10,000 个图元或高频动态帧**：切换 **Canvas 2D**（配合静态背景层 + 动态交互层双画布分层）；",
          "- **> 10,000 个图元、3D 或海量粒子/大地图**：采用 **WebGL / Instanced Rendering**，批量提交顶点缓冲减少 Draw Call。",
          "",
          "## 2. HiDPI 清晰度、按需渲染与资源回收",
          "- 开启「强制 Retina / DPR 高清像素适配」时，Canvas 物理像素尺寸设为 `Math.round(cssWidth * dpr)`，通过 `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)` 在逻辑坐标系绘制，并在 `ResizeObserver` 尺寸变化时同步重算，彻底告别高分屏发虚。",
          "- **静止不空转**：非连续动画的交互画布绝不常驻每帧重绘 `rAF` 烧干笔记本电量！采用“脏标记（dirty flag）触发单帧合批渲染”，组件卸载时必调 `cancelAnimationFrame`、`ResizeObserver.disconnect()` 及释放 WebGL Buffer/Texture/Program，同时监听 `webglcontextlost` 优雅恢复。",
          "- **O(log N) / O(1) 交互拾取**：面对上千可悬浮/可点击元素，使用网格桶、四叉树或离屏 Color-ID Picking 缓冲，避免 `pointermove` 每帧线性扫描全部图形与重复分配对象。",
          "",
          "## 3. 克制且诚实的数据可视化规范",
          "- **最大化数据墨水比**：弱化或去除粗重网格线、外框和渐变填充；优先直接标签替代反复往返扫视图例；数值统一使用 `font-variant-numeric: tabular-nums`。",
          "- **视觉诚信底线**：柱状/面积图纵轴必须从 `0` 起绘（折线图若截断纵轴须显式标注）；谨慎避免误导性双 Y 轴；明确呈现空数据态、加载态与极端离群点。",
          "- 开启「坚持色盲友好调色与双通道编码」时，多系列对比采用色觉无障碍调色板（如 Okabe-Ito / Viridis），并用虚实线型、数据点形状或直接标注作为色彩之外的第二视觉通道。",
        ].join("\n"),
      },
    ],
  },
];
