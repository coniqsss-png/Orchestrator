import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const SEO_AND_REACTIVE_UI_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "nextjs-seo-web-vitals",
      name: "技术 SEO、OpenGraph 与元数据专家",
      version: "1.0.0",
      description:
        "系统治理技术 SEO 可抓取性、规范 Canonical 与多语 hreflang、OpenGraph 社交分享卡片、JSON-LD 结构化数据与 Sitemap/Robots 索引卫生。",
      author: "Orchestrator Built-in",
      category: "utility",
      tags: ["seo", "opengraph", "json-ld", "sitemap", "metadata", "web"],
      settingsSchema: [
        {
          key: "SEO_SITE_PROFILE",
          label: "站点内容形态",
          type: "select",
          description: "按站点形态调整结构化数据、分页抓取与索引收敛策略",
          defaultValue: "saas-docs",
          options: [
            { value: "saas-docs", label: "SaaS 官网 + 文档站（推荐）" },
            { value: "content-blog", label: "内容博客 / 资讯媒体" },
            { value: "ecommerce-catalog", label: "目录 / 市场 / 电商多筛选页" },
          ],
        },
        {
          key: "REQUIRE_JSON_LD",
          label: "核心落地页与文档页补齐 JSON-LD",
          type: "boolean",
          description: "要求结构化数据与页面真实可见内容完全一致并校验必填属性",
          defaultValue: true,
        },
        {
          key: "GUARD_CRAWL_BUDGET",
          label: "严防无效筛选参数与预览环境被收录",
          type: "boolean",
          description: "检查预发环境 noindex、URL 参数爆炸 canonical 收敛与软 404 状态码",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "seo-audit",
            label: "技术 SEO 可抓取性与索引卫生审计",
            description: "核查 SSR 首屏 HTML 完整性、语义标题层级、Canonical、多语 hreflang 与软 404 陷阱",
            template:
              "请对以下页面或站点路由执行技术 SEO 全面审计（按 P0 阻断收录到 P2 精细优化排序）：\n1. **可抓取与状态码**：核实核心内容在初始 SSR HTML 中即存在、不存在页返回真实 `404`/`410`（防 Soft 404）、唯一 `<h1>` 与清晰标题/描述\n2. **重复内容收敛**：核查自引用绝对 URL `canonical`、多语言互指 `hreflang`（含 `x-default`）、斜杠/大小写与查询参数规范化\n3. **隐私与预发防护**：确认测试/预览域名强制 `X-Robots-Tag: noindex`，后台私有路由不被索引\n目标页面/代码：\n",
          },
          {
            trigger: "og-meta",
            label: "OpenGraph 社交卡片与 JSON-LD 结构化数据设计",
            description: "配置完整 OG / Twitter 卡片、绝对图链与与页面内容严格一致的 Schema.org JSON-LD",
            template:
              "请为以下页面生成或审查 OpenGraph、Twitter Card 与 JSON-LD 结构化数据：\n- 核实 `og:title`、`og:description`、`og:url`、`og:image`（1200×630 绝对 HTTPS URL、安全尺寸与 alt）及动态路由 `generateMetadata` 降级默认值\n- 输出严格合法且与页面真实可见内容一致的 JSON-LD（`SoftwareApplication` / `Article` / `BreadcrumbList` / `FAQPage`），并防范 `</script>` 注入转义\n页面信息：\n",
          },
          {
            trigger: "sitemap-check",
            label: "Sitemap、Robots.txt 与改版重定向核查",
            description: "排查 robots 误封核心资产、Sitemap 混入非 200/noindex URL 及改版 301 重定向链",
            template:
              "请审查以下 `robots.txt`、`sitemap.xml` 生成逻辑与 URL 重定向配置：\n- 核查 `robots.txt` 是否误拦截 JS/CSS/图片资产或错误指望 `Disallow` 隐藏敏感页面（应鉴权或 `noindex`）\n- 验证 Sitemap 仅包含返回 200 且为规范 `canonical` 的可索引绝对 URL（超 50,000 条分片为 Sitemap Index）与真实 `lastmod`\n- 排查站内改版造成的 301 多跳重定向链与死链\n目标配置：\n",
          },
        ],
        skills: [
          {
            id: "nextjs-seo-web-vitals-rules",
            name: "技术 SEO、OpenGraph 与可抓取元数据准则",
            description: "SSR 首屏完整 HTML、规范 Canonical/hreflang、安全 JSON-LD 与防索引污染清单",
            file: "rules/nextjs-seo-web-vitals.md",
            activation: "on-demand",
            keywords: [
              "seo",
              "opengraph",
              "json-ld",
              "sitemap",
              "canonical",
              "robots.txt",
              "搜索引擎优化",
              "结构化数据",
              "分享卡片",
              "抓取收录",
            ],
            slashTriggers: ["seo-audit", "og-meta", "sitemap-check"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/nextjs-seo-web-vitals.md",
        content: [
          "# 技术 SEO、OpenGraph 与可抓取元数据准则",
          "",
          "## 1. 可抓取性与真实 HTTP 语义底线",
          "- **关键信息不靠纯前端延迟拼装**：所有需要被搜索收录的标题、正文、链接与元数据必须在初始 SSR/SSG HTML 中直接输出；站内导航链接使用真实 `<a href=\"...\">`，绝不用 `<div onClick={router.push}>` 阻断爬虫发现。",
          "- **消灭 Soft 404 与多跳链**：资源不存在时务必返回真实 HTTP `404`/`410` 状态码（不要 200 返回“页面未找到”）；永久 URL 迁移用单跳 `301`/`308`，避免 `A -> B -> C` 多跳衰减权重。",
          "- 每页保持唯一清晰的 `<title>`（50–60 字符内）、`meta description` 与单一语义 `<h1>`。",
          "",
          "## 2. Canonical、多语 `hreflang` 与索引边界",
          "- 开启「严防无效筛选参数与预览环境被收录」时：规范页输出绝对 URL 自引用 `<link rel=\"canonical\">`；排序/UTM/分页筛选参数页按规则收敛 canonical 或标 `noindex, follow`，杜绝爬虫预算被无限组合参数耗尽。",
          "- 多语言站点配置**双向互指**的 `hreflang`（每语页同时声明自身、全部对等语言页与 `x-default`）；Staging/Preview 域名务必通过响应头 `X-Robots-Tag: noindex, nofollow` 防止预发站抢占主站排名。",
          "- 切忌把 `robots.txt` 当作权限控制手段——被 `Disallow` 的 URL 依然可能因外链被仅收录地址且无保护。",
          "",
          "## 3. OpenGraph 社交卡片与 JSON-LD 安全",
          "- `og:image` 与 `twitter:image` 必须为公开可达的**绝对 HTTPS URL**（推荐 1200×630、体积受控、配静态兜底图），绝不输出相对路径或需鉴权才能读的图片。",
          "- 开启「核心落地页与文档页补齐 JSON-LD」时：JSON-LD 数据必须与页面真实可见内容一致（杜绝作弊隐形标注意外招致处罚）；序列化动态内容进 `<script type=\"application/ld+json\">` 时必须将 `<` 转义为 `\\u003c`，彻底杜绝 `</script>` XSS 注入。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "svelte-solid-modern-ui",
      name: "Svelte 5 Runes 与 SolidJS 信号架构师",
      version: "1.0.0",
      description:
        "精研 Svelte 5 Runes（$state / $derived / $effect）与 SolidJS 细粒度 Signals 响应图、防范解构丢失追踪与效应循环，并根治 SSR 水合不匹配。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["svelte", "svelte5", "solidjs", "signals", "runes", "ssr"],
      settingsSchema: [
        {
          key: "SIGNALS_FRAMEWORK",
          label: "目标细粒度响应式框架",
          type: "select",
          description: "默认按仓库依赖自适应，也可固定聚焦 Svelte 5 Runes 或 SolidJS Signals 范式",
          defaultValue: "auto",
          options: [
            { value: "auto", label: "自动识别（Svelte 5 / SolidJS）" },
            { value: "svelte5", label: "Svelte 5 / SvelteKit (Runes)" },
            { value: "solidjs", label: "SolidJS / SolidStart (Signals)" },
          ],
        },
        {
          key: "DERIVED_OVER_EFFECT",
          label: "严格以派生计算替代副作用同步状态",
          type: "boolean",
          description: "拦截在 $effect / createEffect 内写回派生状态引发的冗余刷新与无限循环",
          defaultValue: true,
        },
        {
          key: "AUDIT_SSR_HYDRATION",
          label: "强检 SSR 跨请求单例泄漏与水合一致",
          type: "boolean",
          description: "排查模块顶层共享可变状态及首帧读取 window/localStorage 造成的水合错位",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "svelte-review",
            label: "Svelte 5 Runes 与 SvelteKit 工程审查",
            description: "审查 $state/$derived/$effect 误用、Svelte 4 混写、Snippets 边界与 load 数据安全",
            template:
              "请以资深 Svelte 5 / SvelteKit 工程师标准审查以下代码（标注精确文件与行号）：\n1. **Runes 纪律**：排查把纯派生值写进 `$effect`（应改 `$derived` / `$derived.by`）、大只读集合未用 `$state.raw`、导出可变 `$state` 破坏模块边界及遗漏 `$effect` 清理返回函数\n2. **SvelteKit 边界**：核查 `+page.server.ts` / Form Actions 鉴权与入参校验、避免服务端私有环境变量渗入客户端、杜绝服务端模块级共享用户状态\n目标代码：\n",
          },
          {
            trigger: "signals-audit",
            label: "SolidJS / Signals 响应式追踪与泄漏审计",
            description: "揪出提前解构 props 断响应、误用 map 替代 <For>、缺 onCleanup 与无意追踪依赖",
            template:
              "请对以下 SolidJS / Signals 响应式代码执行细粒度追踪与性能审计：\n- 定位解构 `props` 或在追踪作用域外提前调用 `signal()` 导致的响应式断裂（应保持 `props.x` / `splitProps` / `mergeProps`）\n- 检查列表渲染是否误用原生 `.map()` 重建整块 DOM（应按场景选用 `<For>` / `<Index>`）与是否遗漏 `onCleanup` / `untrack` 边界\n- 排查 `createEffect` 内同步写其他 Signal 引发的多余级联更新（改用 `createMemo`）\n目标代码：\n",
          },
          {
            trigger: "hydration-fix",
            label: "SvelteKit / SolidStart SSR 水合错位与状态泄漏排查",
            description: "定位服务端与客户端首帧差异、非确定性 ID/时间、非法嵌套 HTML 与跨请求单例污染",
            template:
              "请诊断并修复以下 SSR 水合（Hydration Mismatch）或服务端状态串漏问题：\n1. 排查首帧渲染中依赖 `window`、`document`、`localStorage`、本地时区 `Date` 或随机值的非确定性分支\n2. 检查非法 HTML 嵌套（如 `<p>` 套 `<div>`、`<a>` 套 `<a>`、表格缺 `<tbody>`）被浏览器自动纠错引发的水合树失配\n3. 核查服务端是否存在跨请求共享的模块级可变 Store，给出安全的请求级上下文隔离方案\n报错与代码：\n",
          },
        ],
        skills: [
          {
            id: "svelte-solid-modern-ui-rules",
            name: "Svelte 5 Runes 与 SolidJS 细粒度信号准则",
            description: "$derived/createMemo 优先于 effect、保活响应式边界、精确列表原语与 SSR 零串漏水合清单",
            file: "rules/svelte-solid-modern-ui.md",
            activation: "on-demand",
            keywords: [
              "svelte",
              "svelte5",
              "runes",
              "solidjs",
              "signals",
              "sveltekit",
              "细粒度响应式",
              "水合修复",
              "副作用清理",
              "信号依赖",
            ],
            slashTriggers: ["svelte-review", "signals-audit", "hydration-fix"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/svelte-solid-modern-ui.md",
        content: [
          "# Svelte 5 Runes 与 SolidJS 细粒度信号准则",
          "",
          "## 1. 派生计算永远优先于 Effect",
          "- 开启「严格以派生计算替代副作用同步状态」时：**严禁在 `$effect`（Svelte 5）或 `createEffect`（SolidJS）里读取状态 A 再赋值状态 B**！所有同步衍生值必须用 `$derived` / `$derived.by` 或 `createMemo` 声明，既消除多余重算与闪烁，又杜绝隐蔽的无限更新循环。",
          "- Effect 仅用于同步外部系统（DOM 事件、Canvas、定时器、订阅、网络同步），且必须返回清理函数或调用 `onCleanup(...)` 成对释放；确实无需订阅的只读访问用 `untrack(...)` 显式隔断依赖。",
          "",
          "## 2. 守护细粒度响应边界（绝不意外断链）",
          "- **SolidJS 铁律**：组件函数**只执行一次**！严禁在参数位置解构 `props`（如 `function Card({ title })` 会立刻失去响应式），必须保持 `props.title` 访问或使用 `splitProps` / `mergeProps`；动态列表使用 `<For>`（按引用键控）或 `<Index>`（按位置键控，适合原始值输入列表），条件分支用 `<Show>` / `<Switch>`。",
          "- **Svelte 5 Runes 铁律**：大只读数组/不可变快照用 `$state.raw` 避免深层 Proxy 开销；跨模块共享状态封装为 getter/方法对象（不裸导可重赋值 `$state`）；同一组件内不混用旧 `$:` 响应式语句与新 Runes。",
          "",
          "## 3. SSR 水合一致性与零跨请求串漏",
          "- 开启「强检 SSR 跨请求单例泄漏与水合一致」时：**严禁在模块顶层放置跨用户可变的全局 Store/Signal**（SSR 下会直接把用户 A 的登录态或表单数据串给用户 B！），服务端状态必须绑定到当前请求上下文或路由 `load` 返回值。",
          "- 仅浏览器可用的逻辑（`window` / `matchMedia` / `localStorage`）延后至 `onMount` / 客户端 `$effect`，避免首帧 SSR 与客户端 DOM 树失配；同时核查合法 HTML 嵌套避免浏览器静默改树。",
        ].join("\n"),
      },
    ],
  },
];
