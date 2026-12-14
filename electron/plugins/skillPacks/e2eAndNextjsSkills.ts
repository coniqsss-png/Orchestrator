import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const E2E_AND_NEXTJS_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "playwright-e2e-tester",
      name: "Playwright 端到端测试与防抖动专家",
      version: "1.0.0",
      description:
        "以语义定位器、Web-First 自动等待、确定性网络/状态隔离与 Trace 证据定位根治脆弱 E2E 测试，构建稳定高速的 Playwright 回归网。",
      author: "Orchestrator Built-in",
      category: "review",
      tags: ["playwright", "e2e", "testing", "flaky", "browser", "qa"],
      settingsSchema: [
        {
          key: "E2E_RETRY_POLICY",
          label: "CI 重试与 Trace 采集策略",
          type: "select",
          description: "控制失败追踪采集时机，在排障证据完整度与 CI 耗时之间取得平衡",
          defaultValue: "on-first-retry",
          options: [
            { value: "on-first-retry", label: "首次重试采集 Trace（推荐）" },
            { value: "retain-on-failure", label: "每次失败保留 Trace / 截图" },
            { value: "off-local", label: "本地极速模式（仅报错截图）" },
          ],
        },
        {
          key: "FORBID_FIXED_SLEEP",
          label: "严禁硬编码 waitForTimeout",
          type: "boolean",
          description: "一律使用 Web-First 断言与显式状态/响应等待替代脆弱固定延时",
          defaultValue: true,
        },
        {
          key: "PREFER_ROLE_LOCATORS",
          label: "优先语义化定位器（Role / Label）",
          type: "boolean",
          description: "优先 getByRole / getByLabel / getByTestId，拒绝脆弱的深层 CSS/XPath 选择器",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "e2e-plan",
            label: "核心用户旅程 E2E 测试规划",
            description: "划分冒烟/关键闭环/异常恢复场景，明确测试数据隔离、鉴权复用与并行分片策略",
            template:
              "请为以下业务流程设计精简、高信噪比的 Playwright E2E 测试方案（避免把单元测试职责堆进慢速浏览器测试）：\n1. 梳理必须端到端验证的 3–6 条核心用户旅程与失败回退路径\n2. 设计确定性数据准备、认证态复用（`storageState`）与并行 Worker 隔离方案\n3. 给出每个用例的语义定位策略、Web-First 断言点与执行命令\n目标功能：\n",
          },
          {
            trigger: "playwright-fix",
            label: "Playwright 用例重构与脆弱点修复",
            description: "替换脆弱选择器与硬等待，补齐网络拦截、状态同步与隔离清理",
            template:
              "请审查并重构以下 Playwright 测试代码，消除脆弱写法：\n- 将脆弱 CSS/XPath/文本下标定位替换为 `getByRole` / `getByLabel` / `getByTestId` + 链式过滤\n- 清除 `waitForTimeout` 与非重试断言（如 `await el.isVisible()`），改用 `await expect(locator).toBeVisible()`\n- 核查异步请求竞态（`Promise.all([page.waitForResponse(...), click()])`）与测试间状态污染\n目标测试：\n",
          },
          {
            trigger: "flake-hunt",
            label: "Flaky E2E 偶发失败根因定位",
            description: "分析并行共享状态、动画/水合竞态、时钟漂移与外部依赖抖动并给出复现与根治方案",
            template:
              "请对以下偶发失败（Flaky）的 Playwright 用例执行证据驱动根因诊断：\n1. 按高概率排查：共享账号/数据争用、SSR 水合未完成点击失效、动画遮挡/重排、未等待网络提交即断言、固定端口/时区依赖\n2. 给出本地高压复现命令（如 `--repeat-each=20 --workers=4 --trace=retain-on-failure`）\n3. 输出最小根治修复方案（绝不用盲目加大 timeout 或无限 retries 掩盖根因）\n失败日志或用例：\n",
          },
        ],
        skills: [
          {
            id: "playwright-e2e-tester-rules",
            name: "Playwright 确定性端到端测试与防 Flaky 准则",
            description: "语义定位器阶梯、Web-First 断言、状态与网络隔离及 CI Flaky 根因排查清单",
            file: "rules/playwright-e2e-tester.md",
            activation: "on-demand",
            keywords: [
              "playwright",
              "e2e",
              "locator",
              "flaky test",
              "trace viewer",
              "page object",
              "端到端测试",
              "脆弱测试",
              "定位器",
              "网络拦截",
            ],
            slashTriggers: ["e2e-plan", "playwright-fix", "flake-hunt"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/playwright-e2e-tester.md",
        content: [
          "# Playwright 确定性端到端测试与防 Flaky 准则",
          "",
          "## 1. 定位器优先级与可读性纪律",
          "- 开启「优先语义化定位器」时，严格按稳定度排序：`getByRole`（带 `name`） > `getByLabel` / `getByPlaceholder` > `getByText`（静态语义文案） > `getByTestId`；严禁使用 `.btn:nth-child(3)`、编译期随机哈希类名或长链路 XPath。",
          "- 列表行操作先用 `.filter({ hasText: ... })` 锁定唯一行再查行内按钮，绝不依赖全局 `.first()` 碰运气；遇到无语义控件时顺手反馈补齐可访问性角色或 `data-testid`。",
          "",
          "## 2. Web-First 自动等待：彻底告别 `waitForTimeout`",
          "- 开启「严禁硬编码 waitForTimeout」时，绝不使用 `page.waitForTimeout(ms)` 或手动 `sleep` 赌渲染完成。",
          "- 严禁对即时快照做一次性断言（如 `expect(await loc.isVisible()).toBe(true)`、`expect(await loc.textContent()).toBe(...)`），必须使用自动重试的 Web-First 断言（`await expect(loc).toBeVisible()`、`await expect(loc).toHaveText(...)`）。",
          "- 触发网络请求的动作必须**先注册等待再触发动作**：`const resPromise = page.waitForResponse(...); await btn.click(); await resPromise;` 避免响应抢跑导致死等超时。",
          "",
          "## 3. 测试隔离、数据确定性与鉴权复用",
          "- 每个测试必须完全独立、可任意乱序并行执行：使用独立 `BrowserContext`、唯一测试数据前缀或 API Fixture 创建/清理数据，绝不依赖上一个用例留下的页面状态。",
          "- 登录态通过 setup project 预生成并复用 `storageState`（敏感凭据走环境变量，绝不硬编码入库）；涉及不稳定第三方接口或当前时间时，使用 `page.route` 与 `page.clock` 锁定确定性输入。",
          "",
          "## 4. Flaky 排障与测试金字塔克制",
          "- E2E 仅覆盖高价值端到端关键闭环（登录、核心创建/支付/提交、跨模块协作）；穷举表单边缘校验留给单测/组件测试。",
          "- 排查偶发失败时优先查阅 Playwright Trace（DOM 快照、网络时间线、Console 报错）并用 `--repeat-each=20` 压测验证根因已彻底消除，禁止靠盲目拉长超时掩盖竞态。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "nextjs-rsc-architect",
      name: "Next.js App Router 与 RSC 架构师",
      version: "1.0.0",
      description:
        "精准划定 React Server Components 服务端/客户端边界、治理 App Router 缓存与按需失活、消除数据瀑布流并加固 Server Actions 安全鉴权。",
      author: "Orchestrator Built-in",
      category: "architecture",
      tags: ["nextjs", "rsc", "app-router", "ssr", "caching", "server-actions"],
      settingsSchema: [
        {
          key: "NEXT_MAJOR_TARGET",
          label: "目标 Next.js 版本基线",
          type: "select",
          description: "区分 Next 14 默认强缓存与 Next 15+ 默认不缓存及异步 params/cookies 规范",
          defaultValue: "next15",
          options: [
            { value: "next15", label: "Next.js 15+（推荐：显式缓存与异步动态 API）" },
            { value: "next14", label: "Next.js 14（注意 fetch / Router Cache 默认值）" },
          ],
        },
        {
          key: "MINIMIZE_CLIENT_BOUNDARY",
          label: "严控 \"use client\" 叶子边界",
          type: "boolean",
          description: "尽可能将交互叶子下沉为小巧客户端组件，避免顶层布局误标导致整页失活 RSC",
          defaultValue: true,
        },
        {
          key: "STRICT_CACHE_REVALIDATION",
          label: "写操作强制核查缓存失活与鉴权",
          type: "boolean",
          description: "审查每条 Server Action / Route Handler 的鉴权、Zod 校验与精准 revalidate 策略",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "rsc-audit",
            label: "RSC 边界、包体泄漏与安全审计",
            description: "排查过宽 use client、服务端敏感字段序列化泄漏、客户端误导服务端模块与瀑布流",
            template:
              "请对以下 Next.js App Router 页面/组件树执行 RSC 架构与安全审计：\n1. 标出过早声明 `\"use client\"` 导致整棵子树被打包进浏览器 bundle 的位置，给出叶子下沉或 `children` 组合插槽改造\n2. 核查服务端传给客户端组件的 Props 是否意外携带敏感列/令牌、不可序列化对象，以及服务端专属模块是否通过 `import \"server-only\"` 隔离\n3. 定位串行 `await` 数据瀑布流，提出 `Promise.all` 或细粒度 `<Suspense>` 流式并行改造\n目标范围：\n",
          },
          {
            trigger: "next-route",
            label: "App Router 路由、Server Actions 与流式设计",
            description: "设计布局嵌套、loading/error 边界、并行路由与安全幂等的 Server Action / Route Handler",
            template:
              "请为以下功能设计清晰的 Next.js App Router 路由与数据变更方案：\n- 明确 `layout.tsx` / `page.tsx` / `loading.tsx` / `error.tsx` 职责边界与动态参数校验\n- 将所有 Server Action 视作**公开 HTTP POST 接口**设计：服务端重验会话与对象权限（Fail-Closed）、Zod 校验入参、返回结构化错误而非抛裸异常\n- 明确写后刷新策略（`revalidateTag` / `revalidatePath` / 乐观更新）\n需求说明：\n",
          },
          {
            trigger: "ssr-cache",
            label: "SSR / ISR 缓存策略与水合问题诊断",
            description: "治理静态/动态渲染误切换、陈旧缓存不刷新、跨用户缓存污染与 Hydration Mismatch",
            template:
              "请诊断以下 Next.js 渲染与缓存链路问题：\n1. 核查哪些 `cookies()` / `headers()` / `searchParams` 意外把静态页面拖入全动态渲染，或反向把带用户态的数据误缓存造成跨用户串数据风险\n2. 梳理 Data Cache / Full Route Cache / Tag 失效粒度，确保不同 Next 版本下语义显式且可预期\n3. 排查服务端与客户端时间/随机值/浏览器 API 差异引起的 Hydration Mismatch\n目标路由或代码：\n",
          },
        ],
        skills: [
          {
            id: "nextjs-rsc-architect-rules",
            name: "Next.js App Router、RSC 边界与缓存安全准则",
            description: "最小 use client 叶子、server-only 隔离、Server Actions 零信任鉴权与显式缓存流式规范",
            file: "rules/nextjs-rsc-architect.md",
            activation: "on-demand",
            keywords: [
              "next.js",
              "nextjs",
              "app router",
              "server components",
              "server actions",
              "rsc",
              "服务端组件",
              "流式渲染",
              "水合错误",
              "缓存失真",
            ],
            slashTriggers: ["rsc-audit", "next-route", "ssr-cache"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/nextjs-rsc-architect.md",
        content: [
          "# Next.js App Router、RSC 边界与缓存安全准则",
          "",
          "## 1. 严格守护 Server / Client 边界",
          "- 开启「严控 \"use client\" 叶子边界」时，默认一切组件为 Server Component；仅在真正需要事件交互、状态 Hook 或浏览器 API 的**最小叶子节点**声明 `\"use client\"`。",
          "- **Donut 组合模式**：当客户端容器（如 Modal、Tabs、Provider）需要包裹服务端数据时，将 Server Component 作为 `children` prop 传入，而非在客户端文件里直接 `import` 服务端组件。",
          "- **防敏感数据穿透**：跨边界传递给客户端的 Props 必须经由显式 DTO/投影筛选，绝不整行透传数据库模型；服务端密钥/DB 工具文件顶部加 `import \"server-only\"` 防止被误打入前端 bundle。",
          "",
          "## 2. Server Actions 与 Route Handlers 零信任安全",
          "- **每条 `\"use server\"` 函数都是公开可达的 POST 端点**：禁止假设“只有页面按钮会调用它”。入口必须独立完成：认证（AuthN） -> 对象级授权（AuthZ，Fail-Closed） -> Zod/Schema 运行时入参校验 -> 限流/幂等校验。",
          "- 业务可预期错误（表单校验失败、权限不足、资源冲突）返回可判别状态对象（如 `{ ok: false, fieldErrors }`）而非 `throw new Error` 触发整页错误边界；绝不在返回体中暴露内部堆栈或 SQL。",
          "",
          "## 3. 消除瀑布流与流式渲染（Streaming）",
          "- 独立的数据源严禁在单个组件内顺序 `await`：改用 `Promise.all` 并行拉取，或拆分为独立异步子组件配合细粒度 `<Suspense fallback={...}>` 先返回首屏壳与核心内容。",
          "- 在同一渲染请求内复用相同只读查询时使用 React `cache()` 去重，避免 layout 与多个子组件重复查库。",
          "",
          "## 4. 显式缓存语义与 Hydration 卫生",
          "- **绝不缓存含个人敏感数据的共享响应**：凡依赖 `cookies()`/`headers()`/用户会话的查询绝不可落入跨用户共享缓存；静态/共享数据显式标注缓存策略与细粒度 `tags`，变更后在 Server Action 中精准 `revalidateTag` / `revalidatePath`。",
          "- 杜绝在首帧渲染中直接使用 `Date.now()`、`Math.random()`、未指定时区的 `toLocaleString()` 或 `window.innerWidth` 导致 Hydration Mismatch。",
        ].join("\n"),
      },
    ],
  },
];
