import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const GEO_AND_TAURI_DESKTOP_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "geospatial-maps-postgis-pro",
      name: "PostGIS 空间索引与高性能地图可视化专家",
      version: "1.0.0",
      description:
        "驾驭亿级地理空间检索与十万点流畅地图：GEOGRAPHY vs GEOMETRY（SRID 4326/3857）、GiST 索引与 ST_DWithin 避坑、H3/Geohash 空间分桶及 MapLibre 矢量瓦片与聚合优化。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["postgis", "gis", "h3", "geohash", "maplibre", "vector-tiles"],
      settingsSchema: [
        {
          key: "SPATIAL_QUERY_ENGINE",
          label: "地理空间主检索与分桶选型",
          type: "select",
          description: "控制附近搜索、地理围栏与热力聚合的默认架构建议",
          defaultValue: "postgis-gist",
          options: [
            { value: "postgis-gist", label: "PostGIS GiST 空间索引（精准半径与多边形围栏，推荐）" },
            { value: "h3-hex-grid", label: "Uber H3 六边形网格分桶（高并发热力/运力供需匹配）" },
          ],
        },
        {
          key: "STRICT_LNG_LAT_ORDER_CHECK",
          label: "严格核查 (经度 lng, 纬度 lat) 坐标轴序防写反",
          type: "boolean",
          description: "审查 GeoJSON / PostGIS ST_MakePoint(lng, lat) 与前端地图 API 坐标序混用漏洞",
          defaultValue: true,
        },
        {
          key: "USE_VECTOR_TILES_FOR_LARGE_DATASETS",
          label: "超过 2,000 个标点强制改用聚合或矢量瓦片（MVT）",
          type: "boolean",
          description: "严禁在前端 DOM 渲染数万个 HTML Marker 拖垮浏览器帧率",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "postgis-audit",
            label: "PostGIS 表建模、SRID 投影与 GiST 空间索引审计",
            description: "消除 ST_Distance 索引失效全表扫描、经纬度写反与大跨度平面投影距离失真",
            template:
              "请深度审计以下 **PostGIS 表结构与空间查询 SQL**：\n1. **索引用对与否**：检查是否误用 `WHERE ST_Distance(geom, pt) < 5000` 导致全表扫描（必须改为 `ST_DWithin` 走 GiST 空间索引），以及距离排序是否利用 `<->` KNN 索引操作符\n2. **坐标系与精度**：厘清 `GEOGRAPHY(Point, 4326)`（球面米制距离）与 `GEOMETRY(Point, 4326)`（度制，易算错米数）的混用坑，严格核查 `(lng, lat)` 顺序\n3. **复合过滤**：空间条件叠加租户/状态/时间过滤时评估部分索引或分桶预剪枝\n待审计空间 SQL / Schema：\n",
          },
          {
            trigger: "geo-query",
            label: "附近搜索、地理围栏与 H3 / Geohash 空间分桶设计",
            description: "设计抗边界效应的附近召回、多边形围栏匹配与多分辨率网格聚合架构",
            template:
              "请为以下地理位置业务（附近门店/骑士匹配/电子围栏/热力统计）设计高性能空间检索方案：\n1. **选型权衡**：PostGIS GiST vs Uber H3 六边形网格（天然等距相邻、规避 Geohash 边缘突变）\n2. **边界与反子午线**：处理网格边缘邻域查询（`gridDisk` / 9 宫格）与无效自相交多边形（`ST_IsValid` / `ST_MakeValid`）\n3. **隐私保护**：对外展示位置时按场景做坐标模糊/网格脱敏，避免泄露个人精确住址\n业务场景与数据量：\n",
          },
          {
            trigger: "map-perf",
            label: "Web 地图万级标点聚合、矢量瓦片（MVT）与 60fps 交互优化",
            description: "用 WebGL 符号层、Supercluster 视口聚合与 MVT 瓦片替代卡顿的 DOM Marker",
            template:
              "请优化以下 Web 地图前端（MapLibre / Mapbox / Leaflet）的**大点量卡顿与内存问题**：\n1. **告别 DOM Marker 灾难**：将数千至数十万点迁移至 GPU 渲染的 GeoJSON Symbol/Circle Layer、Supercluster 动态聚合或服务端 `ST_AsMVT` 矢量瓦片\n2. **视口节流与简化**：平移缩放时按 `bbox` + 防抖拉取增量数据，在低缩放级别下对复杂多边形做 `ST_SimplifyPreserveTopology` 抽稀\n3. **生命周期清理**：组件卸载时完整销毁地图实例、取消未完成瓦片请求并释放 WebGL 上下文\n当前地图代码与点位规模：\n",
          },
        ],
        skills: [
          {
            id: "geospatial-maps-postgis-pro-rules",
            name: "PostGIS 空间索引与高性能地图工程准则",
            description: "ST_DWithin 走 GiST 防全扫、(lng,lat) 轴序与 SRID 校验、H3 邻域分桶及 GPU/MVT 地图渲染规范",
            file: "rules/geospatial-maps-postgis-pro.md",
            activation: "on-demand",
            keywords: [
              "postgis",
              "st_dwithin",
              "geohash",
              "h3 index",
              "maplibre",
              "vector tiles",
              "空间索引",
              "地理围栏",
              "地图聚合",
              "经纬度查询",
            ],
            slashTriggers: ["postgis-audit", "geo-query", "map-perf"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/geospatial-maps-postgis-pro.md",
        content: [
          "# PostGIS 空间索引与高性能地图工程准则",
          "",
          "## 1. PostGIS 空间索引与坐标系三大避坑铁律",
          "- **永远用 `ST_DWithin` 替代 `ST_Distance(...) < r`**：`ST_Distance` 无法利用 GiST 空间索引，会退化为全表扫描；取最近 Top-K 时使用 `ORDER BY geom <-> target LIMIT k` 激活 KNN 索引加速。",
          "- **死守 `(经度 lng, 纬度 lat)` 轴序**：GeoJSON 与 PostGIS `ST_MakePoint(x, y)` 一律是**先经度后纬度**，而部分前端地图库习惯 `[lat, lng]`，跨层转换必须做强类型包装并校验合法范围（`lng ∈ [-180, 180]`、`lat ∈ [-90, 90]`）。",
          "- **分清 `GEOGRAPHY`（米）与 `GEOMETRY(4326)`（度）**：全球范围真实距离判断用 `GEOGRAPHY(Point, 4326)` 或投影到局部等距米制坐标系；写入用户绘制多边形前须 `ST_IsValid` 校验防拓扑报错。",
          "",
          "## 2. 高并发空间分桶与隐私边界",
          "- 高频热力统计与供需聚合优先采用 **Uber H3** 六边形索引（邻居等距、层级清晰）；用网格检索附近点时必须查中心格加一圈邻格（`gridDisk(k=1)`）防网格边界漏召回。",
          "- 涉及终端用户实时位置时，公开接口按业务最小精度网格化脱敏，避免无意暴露个人隐私轨迹。",
          "",
          "## 3. 十万级点位地图 60fps 渲染纪律",
          "- 超过 2,000 个标点**严禁渲染独立 DOM HTML Marker**：改用 MapLibre/Mapbox WebGL 图层、Supercluster 动态聚合或基于 PostGIS `ST_AsMVT` 的动态矢量瓦片（配 CDN 缓存与低缩放几何抽稀），并在卸载时彻底 `map.remove()` 释放 WebGL 上下文。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "tauri-rust-desktop-pro",
      name: "Tauri v2 轻量桌面端安全与 IPC 工匠",
      version: "1.0.0",
      description:
        "专攻 Tauri v2 跨平台轻量桌面应用工程：最小权限 Capabilities / ACL 作用域锁定、强类型 Command IPC 与 async Mutex 防死锁、高效二进制流传输及 Sidecar 跨平台打包。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["tauri", "tauri-v2", "desktop", "capabilities", "webview2", "wkwebview"],
      settingsSchema: [
        {
          key: "ENFORCE_MINIMAL_CAPABILITIES",
          label: "严格锁定 Tauri v2 Capabilities 与路径/域名作用域",
          type: "boolean",
          description: "严禁授予 fs/shell 全局通配符权限，每个窗口仅声明必需的最小命令与路径 scope",
          defaultValue: true,
        },
        {
          key: "PREFER_IPC_CHANNEL_FOR_STREAMS",
          label: "高频进度与二进制流优先使用 Tauri Channel / Raw IPC",
          type: "boolean",
          description: "避免把大文件 Base64 或高频日志塞进 JSON invoke/emit 阻塞序列化与 WebView",
          defaultValue: true,
        },
        {
          key: "DESKTOP_WEBVIEW_PARITY",
          label: "跨平台 WebView 兼容基线",
          type: "select",
          description: "决定排查渲染、剪贴板与自定义协议差异时的目标覆盖范围",
          defaultValue: "mac-win-linux",
          options: [
            { value: "mac-win-linux", label: "macOS (WKWebView) + Windows (WebView2) + Linux (WebKitGTK)" },
            { value: "mac-win-primary", label: "macOS + Windows 商业桌面端优先" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "tauri-sec",
            label: "Tauri v2 Capabilities、ACL 权限作用域与 CSP 安全审计",
            description: "排查过宽 fs/shell/http scope、远端 URL 暴露危险 IPC 与缺失严格 CSP 风险",
            template:
              "请对以下 **Tauri v2 配置（`tauri.conf.json` / `capabilities/*.json`）与后端命令** 执行桌面安全审计：\n1. **Capabilities 最小权限**：检查 `fs`/`shell`/`opener`/`http` 是否滥用通配符路径（如 `**`）或把敏感命令开放给包含不可信远端内容的窗口\n2. **后端二次校验（Fail-Closed）**：自定义 `#[tauri::command]` 中对前端传入的文件路径、命令行参数是否执行 canonicalize 边界校验与参数数组化（禁 shell 拼接）\n3. **CSP 与外部链接**：核查严格 `csp` 策略与打开外链时的 `https:` 协议白名单\n待审计配置与代码：\n",
          },
          {
            trigger: "tauri-ipc",
            label: "Tauri Command IPC、状态锁与大载荷流式传输优化",
            description: "排查同步命令卡死主线程、跨 .await 持标准库 Mutex 死锁及大 JSON 序列化瓶颈",
            template:
              "请审查并优化以下 **Tauri Command 与 State 并发通信代码**：\n1. **异步与锁安全**：耗时 I/O / 计算是否用 `async fn`（或 `spawn_blocking`）避免冻结事件循环；严禁跨 `.await` 持有 `std::sync::MutexGuard` 造成死锁\n2. **类型安全与错误契约**：统一返回结构化可序列化错误（如 `thiserror` + `Serialize`）并配合前端强类型绑定\n3. **高吞吐通道**：将大二进制或流式输出迁移至 Tauri `ipc::Response`（Raw bytes）或 `ipc::Channel` 替代 JSON 数组与全局事件广播\n待审查 IPC 代码：\n",
          },
          {
            trigger: "tauri-bundle",
            label: "Tauri 跨平台打包、Sidecar 二进制与 WebView 差异排障",
            description: "解决目标三元组 Sidecar 命名、签名公证、增量自动更新与 WKWebView/WebView2 差异",
            template:
              "请协助排查或优化以下 **Tauri 打包发布与跨平台适配问题**：\n1. **Sidecar 与资源**：核对 `externalBin` 目标三元组命名、退出时强制回收 Sidecar 子进程防孤儿与权限位\n2. **签名与更新**：macOS 公证 / Windows 签名与 Tauri Updater 签名公钥验证链路\n3. **WebView 引擎差异**：定位 macOS WKWebView、Windows WebView2 与 Linux WebKitGTK 在文件拖放、快捷键、自定义协议与字体渲染上的差异\n当前配置或报错：\n",
          },
        ],
        skills: [
          {
            id: "tauri-rust-desktop-pro-rules",
            name: "Tauri v2 轻量桌面端安全与 IPC 工程准则",
            description: "Capabilities 最小作用域、命令后端 Fail-Closed 边界校验、async 锁避坑、Raw/Channel 流式 IPC 与 Sidecar 回收",
            file: "rules/tauri-rust-desktop-pro.md",
            activation: "on-demand",
            keywords: [
              "tauri",
              "tauri v2",
              "tauri::command",
              "webview2",
              "wkwebview",
              "capability acl",
              "桌面轻量壳",
              "原生命令桥接",
              "侧车打包",
              "权限清单",
            ],
            slashTriggers: ["tauri-sec", "tauri-ipc", "tauri-bundle"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/tauri-rust-desktop-pro.md",
        content: [
          "# Tauri v2 轻量桌面端安全与 IPC 工程准则",
          "",
          "## 1. Capabilities 最小权限与后端 Fail-Closed 校验",
          "- **绝不给通配符能力**：在 `capabilities/*.json` 中按窗口粒度最小化声明命令权限与路径/域名 Scope，严禁开放 `fs` 全局目录或无参限制的 `shell:allow-execute`；包含远端不可信页面的 WebView 绝不授予特权核心命令。",
          "- **永远不信任前端传来的路径与命令参数**：在自定义 `#[tauri::command]` 中，所有文件访问必须经 `canonicalize()` 核验位于授权目录内，外部进程调用采用参数数组且严格白名单，绝不拼接 shell 字符串；同时配置严格 `csp` 与外链协议校验。",
          "",
          "## 2. 异步 Command、锁安全与高效流式 IPC",
          "- **同步 Command 会直接卡死主线程**：凡涉及磁盘、网络或重计算一律使用 `async fn`（或把 CPU 密集任务交给 `tauri::async_runtime::spawn_blocking`）。",
          "- **锁边界铁律**：共享 `State<T>` 绝不跨 `.await` 持有同步 `std::sync::MutexGuard`；尽量缩小临界区，避免锁内执行 I/O。",
          "- **大载荷与高频流走专用通道**：大文件二进制用 `tauri::ipc::Response` 直传原始字节，流式增量输出用 `tauri::ipc::Channel`，拒绝把兆级二进制编成 JSON 整数数组拖死 WebView。",
          "",
          "## 3. Sidecar 生命周期与三端 WebView 兼顾",
          "- 应用退出（`RunEvent::Exit`）必须显式回收全部 Sidecar 子进程防孤儿残留；提前测试 macOS WKWebView、Windows WebView2 与 Linux WebKitGTK 在自定义协议、媒体解码与系统代理上的差异，并校验自动更新包签名完整性。",
        ].join("\n"),
      },
    ],
  },
];
