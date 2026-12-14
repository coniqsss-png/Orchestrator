import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  isSafeRelativePluginPath,
  MAX_MARKETPLACE_FILE_CHARS,
  MAX_MARKETPLACE_FILES_PER_PLUGIN,
  MAX_MARKETPLACE_TOTAL_FILES_CHARS,
  MAX_PLUGIN_SKILL_KEYWORD_CHARS,
  MAX_PLUGIN_SKILL_KEYWORDS,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  validatePluginManifest,
} from "../shared/pluginSdk";
import { createDefaultSlashCommands } from "../shared/types";
import { getBuiltinMarketplaceEntries } from "../electron/plugins/builtinMarketplace";
import { PluginService } from "../electron/plugins/PluginService";
import { LocalStore } from "../electron/store/LocalStore";

const EXPECTED_ROUND1_SKILL_PACKS: Record<string, readonly string[]> = {
  "react-perf-specialist": ["perf-react", "memo-audit", "bundle-diet"],
  "tailwind-ui-craftsman": ["ui-polish", "design-tokens", "responsive-fix"],
  "api-contract-architect": ["api-design", "ipc-contract", "compat-check"],
  "database-migration-guard": ["schema-review", "zero-downtime-migration", "query-optimize"],
  "safe-refactoring-coach": ["refactor-plan", "extract-module", "dead-code-clean"],
  "concurrency-reliability-auditor": ["race-audit", "leak-check", "resilience-review"],
  "git-workflow-master": ["commit-split", "pr-summary", "conflict-resolve"],
  "skill-plugin-author": ["create-skill", "create-plugin", "audit-plugin"],
};

const EXPECTED_ROUND2_SKILL_PACKS: Record<string, readonly string[]> = {
  "typescript-strict-guru": ["type-narrow", "zod-boundary", "eliminate-any"],
  "electron-desktop-guardian": ["electron-sec", "preload-audit", "lifecycle-check"],
  "python-fastapi-craftsman": ["fastapi-design", "py-async-audit", "pydantic-model"],
  "node-service-engineer": ["node-perf", "stream-audit", "graceful-shutdown"],
  "docker-cicd-navigator": ["dockerfile-audit", "ci-pipeline", "deploy-checklist"],
  "security-threat-modeler": ["threat-model", "ssrf-check", "authz-review"],
  "legacy-code-archaeologist": ["repo-tour", "trace-flow", "tech-debt-map"],
  "tech-docs-diagrammer": ["readme-craft", "runbook-write", "arch-diagram"],
  "multi-agent-orchestrator": ["red-team", "panel-debate", "synth-report"],
  "indie-mvp-strategist": ["mvp-interview", "launch-plan", "pricing-compare"],
};

const EXPECTED_ROUND3_SKILL_PACKS: Record<string, readonly string[]> = {
  "go-systems-engineer": ["go-review", "goroutine-audit", "go-bench"],
  "rust-safety-craftsman": ["rust-audit", "lifetime-fix", "unsafe-review"],
  "swift-ios-craftsman": ["swiftui-review", "ios-perf", "swift-concurrency"],
  "llm-eval-prompt-engineer": ["prompt-eval", "rag-audit", "structured-output"],
  "observability-sre-coach": ["slo-design", "postmortem", "log-audit"],
  "a11y-i18n-specialist": ["i18n-audit", "wcag-check", "rtl-layout"],
  "css-motion-microinteraction": ["motion-audit", "micro-ux", "theme-tokens"],
  "sql-analytics-modeler": ["sql-metric", "funnel-analysis", "data-quality"],
  "graphql-trpc-designer": ["gql-schema", "trpc-router", "n-plus-one"],
  "postgres-redis-mcp-starter": ["db-inspect", "cache-audit"],
};

const EXPECTED_ROUND3_CATEGORIES: Record<string, string> = {
  "go-systems-engineer": "architecture",
  "rust-safety-craftsman": "architecture",
  "swift-ios-craftsman": "architecture",
  "llm-eval-prompt-engineer": "workflow",
  "observability-sre-coach": "release",
  "a11y-i18n-specialist": "review",
  "css-motion-microinteraction": "utility",
  "sql-analytics-modeler": "utility",
  "graphql-trpc-designer": "architecture",
  "postgres-redis-mcp-starter": "mcp",
};

const EXPECTED_ROUND4_SKILL_PACKS: Record<string, readonly string[]> = {
  "playwright-e2e-tester": ["e2e-plan", "playwright-fix", "flake-hunt"],
  "nextjs-rsc-architect": ["rsc-audit", "next-route", "ssr-cache"],
  "vue-nuxt-craftsman": ["vue-review", "pinia-audit", "nuxt-ssr"],
  "k8s-terraform-iac": ["k8s-audit", "tf-review", "helm-check"],
  "shell-cli-automator": ["bash-audit", "cli-design", "makefile-craft"],
  "payment-webhook-guard": ["webhook-audit", "idempotency-check", "billing-flow"],
  "system-design-interviewer": ["sys-design", "capacity-calc", "tradeoff-map"],
  "interactive-code-tutor": ["code-explain", "learn-path", "quiz-me"],
  "mobile-crossplatform-pro": ["rn-perf", "flutter-review", "mobile-ux"],
  "browser-ext-wasm-builder": ["ext-manifest", "wasm-bridge", "sandbox-csp"],
};

const EXPECTED_ROUND4_CATEGORIES: Record<string, string> = {
  "playwright-e2e-tester": "review",
  "nextjs-rsc-architect": "architecture",
  "vue-nuxt-craftsman": "architecture",
  "k8s-terraform-iac": "release",
  "shell-cli-automator": "utility",
  "payment-webhook-guard": "architecture",
  "system-design-interviewer": "architecture",
  "interactive-code-tutor": "workflow",
  "mobile-crossplatform-pro": "architecture",
  "browser-ext-wasm-builder": "architecture",
};

const EXPECTED_ROUND5_SKILL_PACKS: Record<string, readonly string[]> = {
  "java-spring-architect": ["spring-audit", "jvm-perf", "tx-boundary"],
  "cpp-cmake-systems": ["cpp-audit", "ub-check", "cmake-clean"],
  "vite-monorepo-builder": ["mono-audit", "vite-speed", "dep-graph"],
  "state-machine-modeler": ["fsm-design", "state-audit", "transition-map"],
  "queue-async-worker-pro": ["queue-audit", "dlq-design", "notify-flow"],
  "privacy-pii-compliance": ["pii-audit", "log-redact", "privacy-check"],
  "chrome-devtools-web-debugger": ["cwv-audit", "heap-leak", "cors-debug"],
  "regex-ast-codemod-pro": ["regex-safe", "codemod-plan", "ast-rewrite"],
  "oss-maintainer-steward": ["oss-ready", "semver-check", "contrib-guide"],
  "devils-advocate-challenger": ["premortem", "challenge-plan", "blind-spots"],
};

const EXPECTED_ROUND5_CATEGORIES: Record<string, string> = {
  "java-spring-architect": "architecture",
  "cpp-cmake-systems": "architecture",
  "vite-monorepo-builder": "release",
  "state-machine-modeler": "architecture",
  "queue-async-worker-pro": "architecture",
  "privacy-pii-compliance": "review",
  "chrome-devtools-web-debugger": "review",
  "regex-ast-codemod-pro": "utility",
  "oss-maintainer-steward": "release",
  "devils-advocate-challenger": "workflow",
};

const EXPECTED_ROUND6_SKILL_PACKS: Record<string, readonly string[]> = {
  "auth-oauth-jwt-guardian": ["auth-audit", "oauth-flow", "jwt-check"],
  "websocket-realtime-architect": ["ws-design", "sse-audit", "sync-conflict"],
  "search-rag-vector-engineer": ["search-rank", "hybrid-rag", "index-tuning"],
  "webgl-canvas-visualizer": ["canvas-perf", "svg-optimize", "chart-design"],
  "i18n-copy-product-writer": ["release-announce", "user-guide", "error-copy"],
  "cloud-cost-finops-auditor": ["cost-audit", "cache-strategy", "rightsize-plan"],
  "python-data-ml-pipeline": ["ml-pipeline", "pandas-perf", "feature-audit"],
  "linux-networking-troubleshooter": ["net-debug", "tls-audit", "dns-trace"],
  "feature-flag-experiment-pro": ["flag-design", "ab-plan", "rollout-guard"],
  "code-onboarding-mentor": ["arch-brief", "first-pr-guide", "glossary-map"],
};

const EXPECTED_ROUND6_CATEGORIES: Record<string, string> = {
  "auth-oauth-jwt-guardian": "review",
  "websocket-realtime-architect": "architecture",
  "search-rag-vector-engineer": "architecture",
  "webgl-canvas-visualizer": "utility",
  "i18n-copy-product-writer": "workflow",
  "cloud-cost-finops-auditor": "release",
  "python-data-ml-pipeline": "architecture",
  "linux-networking-troubleshooter": "utility",
  "feature-flag-experiment-pro": "workflow",
  "code-onboarding-mentor": "workflow",
};

const EXPECTED_ROUND7_SKILL_PACKS: Record<string, readonly string[]> = {
  "error-handling-resilience": ["error-audit", "retry-design", "fallback-plan"],
  "caching-cdn-edge-architect": ["cache-design", "cdn-headers", "etag-audit"],
  "form-validation-ux-pro": ["form-audit", "schema-form", "wizard-flow"],
  "table-virtualization-grid": ["table-perf", "virtual-list", "filter-ux"],
  "file-upload-media-pipeline": ["upload-audit", "media-opt", "storage-sec"],
  "cron-scheduler-batch-pro": ["cron-audit", "batch-design", "backfill-plan"],
  "electron-packaging-updater": ["mac-sign", "auto-update", "app-size"],
  "storybook-design-qa": ["story-craft", "visual-diff", "token-audit"],
  "cli-dx-ergonomics-pro": ["cli-ux", "cli-flags", "tui-polish"],
  "api-sdk-client-designer": ["sdk-design", "typed-client", "pagination-api"],
  "incident-warroom-commander": ["triage-now", "mitigate-plan", "status-update"],
  "slack-notion-mcp-starter": ["standup-sync", "spec-to-tasks"],
};

const EXPECTED_ROUND7_CATEGORIES: Record<string, string> = {
  "error-handling-resilience": "review",
  "caching-cdn-edge-architect": "architecture",
  "form-validation-ux-pro": "utility",
  "table-virtualization-grid": "utility",
  "file-upload-media-pipeline": "architecture",
  "cron-scheduler-batch-pro": "architecture",
  "electron-packaging-updater": "release",
  "storybook-design-qa": "review",
  "cli-dx-ergonomics-pro": "utility",
  "api-sdk-client-designer": "architecture",
  "incident-warroom-commander": "workflow",
  "slack-notion-mcp-starter": "mcp",
};

const EXPECTED_ROUND8_SKILL_PACKS: Record<string, readonly string[]> = {
  "nextjs-seo-web-vitals": ["seo-audit", "og-meta", "sitemap-check"],
  "svelte-solid-modern-ui": ["svelte-review", "signals-audit", "hydration-fix"],
  "dotnet-csharp-engineer": ["dotnet-audit", "efcore-perf", "async-cs"],
  "kotlin-android-craftsman": ["compose-review", "android-perf", "coroutine-audit"],
  "grpc-protobuf-architect": ["proto-review", "grpc-design", "wire-compat"],
  "terraform-aws-cloud-sec": ["iam-audit", "vpc-review", "s3-lockdown"],
  "webrtc-audio-video-pro": ["webrtc-debug", "ice-turn", "media-track"],
  "pdf-excel-doc-exporter": ["pdf-layout", "csv-safe", "export-stream"],
  "saas-multitenant-architect": ["tenant-audit", "rls-check", "quota-design"],
  "interview-career-tech-coach": ["mock-interview", "resume-tech", "rfc-defend"],
};

const EXPECTED_ROUND8_CATEGORIES: Record<string, string> = {
  "nextjs-seo-web-vitals": "utility",
  "svelte-solid-modern-ui": "architecture",
  "dotnet-csharp-engineer": "architecture",
  "kotlin-android-craftsman": "architecture",
  "grpc-protobuf-architect": "architecture",
  "terraform-aws-cloud-sec": "release",
  "webrtc-audio-video-pro": "architecture",
  "pdf-excel-doc-exporter": "utility",
  "saas-multitenant-architect": "architecture",
  "interview-career-tech-coach": "workflow",
};

const EXPECTED_ROUND9_SKILL_PACKS: Record<string, readonly string[]> = {
  "local-first-offline-sync": ["offline-design", "indexeddb-audit", "sync-queue"],
  "ai-agent-tool-designer": ["tool-schema", "mcp-design", "agent-guard"],
  "markdown-richtext-editor": ["editor-ux", "md-parser", "paste-clean"],
  "datetime-timezone-i18n": ["tz-audit", "dst-check", "calendar-logic"],
  "email-deliverability-transactional": ["email-audit", "spf-dkim", "template-check"],
  "rate-limit-abuse-defense": ["ratelimit-design", "bot-defense", "quota-guard"],
  "data-migration-etl-pro": ["etl-plan", "data-verify", "cutover-runbook"],
  "wasm-rust-webworker-perf": ["worker-offload", "sab-audit", "perf-budget"],
  "tech-spec-rfc-facilitator": ["rfc-draft", "stakeholder-align", "decision-log"],
  "sentry-figma-mcp-starter": ["sentry-triage", "figma-handoff"],
};

const EXPECTED_ROUND9_CATEGORIES: Record<string, string> = {
  "local-first-offline-sync": "architecture",
  "ai-agent-tool-designer": "architecture",
  "markdown-richtext-editor": "utility",
  "datetime-timezone-i18n": "review",
  "email-deliverability-transactional": "release",
  "rate-limit-abuse-defense": "review",
  "data-migration-etl-pro": "architecture",
  "wasm-rust-webworker-perf": "architecture",
  "tech-spec-rfc-facilitator": "workflow",
  "sentry-figma-mcp-starter": "mcp",
};

const EXPECTED_ROUND10_SKILL_PACKS: Record<string, readonly string[]> = {
  "tech-stack-selector": ["stack-interview", "build-vs-buy", "vendor-eval"],
  "product-discovery-coach": ["user-journey", "jtbd-interview", "edge-scenarios"],
  "code-migration-scoper": ["upgrade-scope", "breaking-audit", "strangler-plan"],
  "ai-workflow-architect": ["agent-workflow", "eval-rubric", "human-loop"],
  "browser-pwa-serviceworker": ["pwa-audit", "sw-cache", "web-push"],
  "supply-chain-sbom-guardian": ["dep-audit", "sbom-check", "lockfile-sec"],
  "redis-caching-patterns-pro": ["redis-design", "lock-audit", "hotkey-fix"],
  "audit-log-compliance-ledger": ["audit-trail", "tamper-check", "rbac-matrix"],
  "chaos-load-perf-testing": ["load-plan", "k6-script", "chaos-drill"],
  "chrome-safari-crossbrowser-fix": ["safari-fix", "compat-audit", "viewport-ux"],
};

const EXPECTED_ROUND10_CATEGORIES: Record<string, string> = {
  "tech-stack-selector": "workflow",
  "product-discovery-coach": "workflow",
  "code-migration-scoper": "workflow",
  "ai-workflow-architect": "workflow",
  "browser-pwa-serviceworker": "architecture",
  "supply-chain-sbom-guardian": "review",
  "redis-caching-patterns-pro": "architecture",
  "audit-log-compliance-ledger": "architecture",
  "chaos-load-perf-testing": "review",
  "chrome-safari-crossbrowser-fix": "utility",
};

const EXPECTED_ROUND11_SKILL_PACKS: Record<string, readonly string[]> = {
  "schema-contract-interviewer": ["schema-interview", "entity-model", "event-contract"],
  "release-qa-signoff-coach": ["qa-signoff", "go-live-check", "smoke-matrix"],
  "ui-wireframe-flow-coauthor": ["flow-interview", "screen-states", "nav-architecture"],
  "perf-bottleneck-diagnostician": ["perf-triage", "flamegraph-read", "bottleneck-plan"],
  "webhook-outbound-dispatcher": ["outbound-hook", "hook-signing", "hook-retry"],
  "cryptography-secrets-kms-pro": ["crypto-audit", "secret-rotate", "envelope-enc"],
  "sqlite-embedded-local-pro": ["sqlite-audit", "wal-tuning", "fts5-search"],
  "design-system-token-architect": ["token-arch", "component-api", "a11y-primitives"],
  "monorepo-ci-release-pipeline": ["ci-speed", "affected-graph", "release-train"],
  "billing-entitlements-metering": ["entitlement-design", "usage-meter", "plan-upgrade"],
};

const EXPECTED_ROUND11_CATEGORIES: Record<string, string> = {
  "schema-contract-interviewer": "workflow",
  "release-qa-signoff-coach": "workflow",
  "ui-wireframe-flow-coauthor": "workflow",
  "perf-bottleneck-diagnostician": "workflow",
  "webhook-outbound-dispatcher": "architecture",
  "cryptography-secrets-kms-pro": "review",
  "sqlite-embedded-local-pro": "architecture",
  "design-system-token-architect": "architecture",
  "monorepo-ci-release-pipeline": "release",
  "billing-entitlements-metering": "architecture",
};

const EXPECTED_ROUND12_SKILL_PACKS: Record<string, readonly string[]> = {
  "test-strategy-coauthor": ["test-pyramid", "qa-strategy", "contract-test"],
  "security-review-scoper": ["sec-intake", "data-classify", "compliance-scope"],
  "api-integration-scoper": ["partner-api", "sync-strategy", "webhook-vs-poll"],
  "post-incident-action-coach": ["root-cause-5why", "action-items", "reliability-roadmap"],
  "currency-money-rounding-guard": ["money-audit", "fx-convert", "tax-rounding"],
  "image-video-streaming-hls": ["hls-design", "video-opt", "adaptive-abr"],
  "geospatial-maps-postgis-pro": ["postgis-audit", "geo-query", "map-perf"],
  "tauri-rust-desktop-pro": ["tauri-sec", "tauri-ipc", "tauri-bundle"],
  "dns-http3-quic-edge-sec": ["dns-audit", "http3-tune", "waf-rules"],
  "notification-inbox-push-hub": ["notify-hub", "digest-batch", "pref-matrix"],
};

const EXPECTED_ROUND12_CATEGORIES: Record<string, string> = {
  "test-strategy-coauthor": "workflow",
  "security-review-scoper": "workflow",
  "api-integration-scoper": "workflow",
  "post-incident-action-coach": "workflow",
  "currency-money-rounding-guard": "review",
  "image-video-streaming-hls": "architecture",
  "geospatial-maps-postgis-pro": "architecture",
  "tauri-rust-desktop-pro": "architecture",
  "dns-http3-quic-edge-sec": "release",
  "notification-inbox-push-hub": "architecture",
};

const ALL_CURATED_SKILL_PACKS: Record<string, readonly string[]> = {
  ...EXPECTED_ROUND1_SKILL_PACKS,
  ...EXPECTED_ROUND2_SKILL_PACKS,
  ...EXPECTED_ROUND3_SKILL_PACKS,
  ...EXPECTED_ROUND4_SKILL_PACKS,
  ...EXPECTED_ROUND5_SKILL_PACKS,
  ...EXPECTED_ROUND6_SKILL_PACKS,
  ...EXPECTED_ROUND7_SKILL_PACKS,
  ...EXPECTED_ROUND8_SKILL_PACKS,
  ...EXPECTED_ROUND9_SKILL_PACKS,
  ...EXPECTED_ROUND10_SKILL_PACKS,
  ...EXPECTED_ROUND11_SKILL_PACKS,
  ...EXPECTED_ROUND12_SKILL_PACKS,
};

const ALWAYS_ON_CORE_PACK_IDS = new Set<string>([
  "interactive-clarifier",
  "dev-plan-coach",
  "code-review-toolkit",
]);

const SKILL_LESS_PACK_IDS = new Set<string>([
  "github-linear-mcp-starter",
  "custom-agent-adapter-template",
]);

const HAS_CJK_REGEX = /[\u4e00-\u9fff]/;
const IS_ENGLISH_KEYWORD_REGEX = /^[a-z0-9][a-z0-9 .+/#_-]*$/i;

const BANNED_OVERLY_GENERIC_KEYWORDS = new Set<string>([
  "文件",
  "代码",
  "优化",
  "设计",
  "错误",
  "测试",
  "性能",
  "安全",
  "日志",
  "组件",
  "表单",
  "列表",
  "脚本",
  "缓存",
  "数据",
  "网络",
  "排查",
  "报错",
  "重构",
  "响应式",
  "bug",
  "debug",
  "refactor",
  "explain",
  "cache",
  "index",
  "layout",
  "code",
  "file",
  "error",
  "test",
  "design",
]);

const EVERYDAY_GENERIC_PROMPTS: readonly string[] = [
  "你好",
  "谢谢",
  "继续",
  "帮我看下这个文件",
  "帮我修改一下这个函数",
  "帮我总结一下这段代码",
  "这里有个小问题帮我看下",
  "ok",
  "hello",
  "please help check this code",
  "帮我改一下这个 bug",
  "帮我优化下这段逻辑",
  "请解释一下这个模块",
  "怎么实现这个功能",
  "what does this function do?",
  "can you fix this error?",
  "help me refactor this",
  "update this config",
  "write a quick script",
  "这个接口返回报错了",
  "帮我排查下性能问题",
  "help me debug this issue",
  "fix the layout on mobile",
  "please explain how index.ts works",
  "clear the cache and retry",
  "帮我看下这个表单的数据",
  "帮我处理一下这个错误",
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordMatchesText(textLower: string, rawKeyword: string): boolean {
  const kw = rawKeyword.trim().toLowerCase();
  if (!kw) return false;
  const startsAsciiAlnum = /^[a-z0-9]/.test(kw);
  const endsAsciiAlnum = /[a-z0-9]$/.test(kw);
  if (!startsAsciiAlnum && !endsAsciiAlnum) {
    return textLower.includes(kw);
  }
  const left = startsAsciiAlnum ? "(?:^|[^a-z0-9_])" : "";
  const right = endsAsciiAlnum ? "(?=$|[^a-z0-9_])" : "";
  return new RegExp(`${left}${escapeRegExp(kw)}${right}`, "i").test(textLower);
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Built-in Marketplace Skills Catalog (all 130 packs)", () => {
  it("contains all 130 curated entries with interactive-clarifier first and all 120 engineering/specialist packs registered", () => {
    const entries = getBuiltinMarketplaceEntries();
    expect(entries).toHaveLength(130);
    expect(entries[0]?.id).toBe("interactive-clarifier");

    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    for (const [packId, expectedTriggers] of Object.entries(ALL_CURATED_SKILL_PACKS)) {
      const entry = byId.get(packId);
      expect(entry, `missing expected built-in skill pack "${packId}"`).toBeDefined();
      const actualTriggers = (entry!.manifest.contributes.slashCommands ?? []).map(
        (cmd) => cmd.trigger,
      );
      expect(actualTriggers).toEqual(expectedTriggers);
    }

    for (const [packId, expectedCategory] of Object.entries({
      ...EXPECTED_ROUND3_CATEGORIES,
      ...EXPECTED_ROUND4_CATEGORIES,
      ...EXPECTED_ROUND5_CATEGORIES,
      ...EXPECTED_ROUND6_CATEGORIES,
      ...EXPECTED_ROUND7_CATEGORIES,
      ...EXPECTED_ROUND8_CATEGORIES,
      ...EXPECTED_ROUND9_CATEGORIES,
      ...EXPECTED_ROUND10_CATEGORIES,
      ...EXPECTED_ROUND11_CATEGORIES,
      ...EXPECTED_ROUND12_CATEGORIES,
    })) {
      const entry = byId.get(packId);
      expect(entry?.category, `unexpected category for "${packId}"`).toBe(expectedCategory);
      expect(entry?.manifest.category).toBe(expectedCategory);
    }
  });

  it("passes validatePluginManifest with 0 errors and has zero duplicate IDs or slash triggers across all 130 packs and core defaults", () => {
    const entries = getBuiltinMarketplaceEntries();
    const seenIds = new Set<string>();
    const seenTriggers = new Map<string, string>();
    const appBuiltinTriggers = new Set<string>([
      ...createDefaultSlashCommands().map((cmd) =>
        cmd.trigger.trim().replace(/^\/+/, "").toLowerCase(),
      ),
      "compact",
    ]);

    for (const entry of entries) {
      expect(seenIds.has(entry.id), `duplicate plugin id "${entry.id}"`).toBe(false);
      seenIds.add(entry.id);

      expect(entry.manifest.sdkVersion).toBe(PLUGIN_SDK_VERSION);
      expect(entry.id).toBe(entry.manifest.id);
      expect(entry.name).toBe(entry.manifest.name);
      expect(entry.version).toBe(entry.manifest.version);
      expect(entry.description).toBe(entry.manifest.description);
      expect(entry.source).toBe("builtin");

      const validation = validatePluginManifest(entry.manifest);
      expect(
        validation.ok,
        `manifest validation failed for "${entry.id}": ${
          validation.ok ? "" : validation.errors.join("; ")
        }`,
      ).toBe(true);

      for (const cmd of entry.manifest.contributes.slashCommands ?? []) {
        const normalized = cmd.trigger.trim().replace(/^\/+/, "").toLowerCase();
        expect(cmd.trigger, `trigger should not carry leading slash in "${entry.id}"`).toBe(
          normalized,
        );
        expect(
          appBuiltinTriggers.has(normalized),
          `trigger "/${normalized}" in "${entry.id}" collides with an app built-in slash command`,
        ).toBe(false);
        expect(
          seenTriggers.has(normalized),
          `duplicate trigger "/${normalized}" in "${entry.id}" (already declared by "${seenTriggers.get(normalized)}")`,
        ).toBe(false);
        seenTriggers.set(normalized, entry.id);
      }
    }

    // 23 core marketplace triggers + 24 R1 + 30 R2 + 29 R3 + 30 R4 + 30 R5 + 30 R6 + 35 R7 + 30 R8 + 29 R9 + 30 R10 + 30 R11 + 30 R12 = 380 unique triggers
    expect(seenTriggers.size).toBe(380);
  });

  it("bundles safe, non-empty, actionable rules/*.md files for every file-backed skill within SDK bounds and includes native Orchestrator guidance", () => {
    const entries = getBuiltinMarketplaceEntries();

    for (const entry of entries) {
      const files = entry.files ?? [];
      expect(files.length).toBeLessThanOrEqual(MAX_MARKETPLACE_FILES_PER_PLUGIN);

      const fileMap = new Map<string, string>();
      let totalChars = 0;
      for (const file of files) {
        expect(
          isSafeRelativePluginPath(file.relativePath, [".md", ".txt", ".json"]),
          `unsafe relativePath "${file.relativePath}" in "${entry.id}"`,
        ).toBe(true);
        expect(
          file.relativePath.toLowerCase(),
          `bundled file must not overwrite ${PLUGIN_MANIFEST_FILENAME} in "${entry.id}"`,
        ).not.toBe(PLUGIN_MANIFEST_FILENAME.toLowerCase());
        expect(
          fileMap.has(file.relativePath.toLowerCase()),
          `duplicate bundled file "${file.relativePath}" in "${entry.id}"`,
        ).toBe(false);
        expect(file.content.trim().length).toBeGreaterThan(0);
        expect(file.content.length).toBeLessThanOrEqual(MAX_MARKETPLACE_FILE_CHARS);
        totalChars += file.content.length;
        fileMap.set(file.relativePath.toLowerCase(), file.content);
      }
      expect(totalChars).toBeLessThanOrEqual(MAX_MARKETPLACE_TOTAL_FILES_CHARS);

      for (const skill of entry.manifest.contributes.skills ?? []) {
        if (!skill.file) continue;
        expect(
          isSafeRelativePluginPath(skill.file, [".md", ".txt"]),
          `unsafe skill.file "${skill.file}" in "${entry.id}"`,
        ).toBe(true);
        const bundledContent = fileMap.get(skill.file.toLowerCase());
        expect(
          bundledContent,
          `skill "${skill.id}" in "${entry.id}" references missing bundled file "${skill.file}"`,
        ).toBeDefined();
        expect(bundledContent!.trim().length).toBeGreaterThan(80);
      }

      // Deep quality checks for all 120 curated engineering/specialist skill packs (Rounds 1–12)
      if (entry.id in ALL_CURATED_SKILL_PACKS) {
        const skills = entry.manifest.contributes.skills ?? [];
        expect(skills.length).toBeGreaterThanOrEqual(1);
        for (const skill of skills) {
          expect(skill.file).toMatch(/^rules\/[a-z0-9][a-z0-9_-]*\.md$/);
          const content = fileMap.get(skill.file!.toLowerCase())!;
          expect(content).toContain("# ");
          expect(content).toContain("## ");
          expect(content.length).toBeGreaterThanOrEqual(600);
          expect(content.length).toBeLessThanOrEqual(3_500);
        }
      }
    }

    const byId = new Map(entries.map((entry) => [entry.id, entry]));

    // Verify native Orchestrator block/workflow guidance in key packs
    const authorGuide = byId.get("skill-plugin-author")?.files?.[0]?.content ?? "";
    expect(authorGuide).toContain("ask-user");
    expect(authorGuide).toContain(PLUGIN_MANIFEST_FILENAME);
    expect(authorGuide).toContain(`sdkVersion: "${PLUGIN_SDK_VERSION}"`);

    const threatGuide = byId.get("security-threat-modeler")?.files?.[0]?.content ?? "";
    expect(threatGuide).toContain("ask-user");
    expect(threatGuide).toContain("flowchart");

    const archGuide = byId.get("legacy-code-archaeologist")?.files?.[0]?.content ?? "";
    expect(archGuide).toContain("mindmap");
    expect(archGuide).toContain("flowchart");

    const docsGuide = byId.get("tech-docs-diagrammer")?.files?.[0]?.content ?? "";
    expect(docsGuide).toContain("mindmap");
    expect(docsGuide).toContain("flowchart");
    expect(docsGuide).toContain("compare");

    const multiAgentGuide = byId.get("multi-agent-orchestrator")?.files?.[0]?.content ?? "";
    expect(multiAgentGuide).toContain("{{first}}");
    expect(multiAgentGuide).toContain("{{second}}");
    expect(multiAgentGuide).toContain("compare");

    const mvpGuide = byId.get("indie-mvp-strategist")?.files?.[0]?.content ?? "";
    expect(mvpGuide).toContain("ask-user");
    expect(mvpGuide).toContain("compare");

    // Round 3 native Orchestrator block/domain guidance checks
    const llmEvalGuide = byId.get("llm-eval-prompt-engineer")?.files?.[0]?.content ?? "";
    expect(llmEvalGuide).toContain("ask-user");
    expect(llmEvalGuide).toContain("compare");

    const sreGuide = byId.get("observability-sre-coach")?.files?.[0]?.content ?? "";
    expect(sreGuide).toContain("flowchart");

    const sqlAnalyticsGuide = byId.get("sql-analytics-modeler")?.files?.[0]?.content ?? "";
    expect(sqlAnalyticsGuide).toContain("ask-user");

    const pgRedisGuide = byId.get("postgres-redis-mcp-starter")?.files?.[0]?.content ?? "";
    expect(pgRedisGuide).toContain("EXPLAIN");
    expect(pgRedisGuide).toContain("SCAN");

    // Round 4 native Orchestrator block/domain guidance checks
    const paymentGuide = byId.get("payment-webhook-guard")?.files?.[0]?.content ?? "";
    expect(paymentGuide).toContain("flowchart");

    const sysDesignGuide = byId.get("system-design-interviewer")?.files?.[0]?.content ?? "";
    expect(sysDesignGuide).toContain("ask-user");
    expect(sysDesignGuide).toContain("flowchart");
    expect(sysDesignGuide).toContain("compare");

    const tutorGuide = byId.get("interactive-code-tutor")?.files?.[0]?.content ?? "";
    expect(tutorGuide).toContain("ask-user");
    expect(tutorGuide).toContain("mindmap");

    // Round 5 native Orchestrator block/domain guidance checks
    const fsmGuide = byId.get("state-machine-modeler")?.files?.[0]?.content ?? "";
    expect(fsmGuide).toContain("flowchart");

    const queueGuide = byId.get("queue-async-worker-pro")?.files?.[0]?.content ?? "";
    expect(queueGuide).toContain("flowchart");

    const challengerGuide = byId.get("devils-advocate-challenger")?.files?.[0]?.content ?? "";
    expect(challengerGuide).toContain("ask-user");
    expect(challengerGuide).toContain("compare");

    // Round 6 native Orchestrator block/domain guidance checks
    const authGuide = byId.get("auth-oauth-jwt-guardian")?.files?.[0]?.content ?? "";
    expect(authGuide).toContain("flowchart");

    const copyWriterGuide = byId.get("i18n-copy-product-writer")?.files?.[0]?.content ?? "";
    expect(copyWriterGuide).toContain("ask-user");

    const flagGuide = byId.get("feature-flag-experiment-pro")?.files?.[0]?.content ?? "";
    expect(flagGuide).toContain("ask-user");

    const onboardingGuide = byId.get("code-onboarding-mentor")?.files?.[0]?.content ?? "";
    expect(onboardingGuide).toContain("mindmap");
    expect(onboardingGuide).toContain("flowchart");

    // Round 7 native Orchestrator block/domain guidance checks
    const formGuide = byId.get("form-validation-ux-pro")?.files?.[0]?.content ?? "";
    expect(formGuide).toContain("ask-user");

    const warroomGuide = byId.get("incident-warroom-commander")?.files?.[0]?.content ?? "";
    expect(warroomGuide).toContain("ask-user");
    expect(warroomGuide).toContain("flowchart");

    const slackNotionGuide = byId.get("slack-notion-mcp-starter")?.files?.[0]?.content ?? "";
    expect(slackNotionGuide).toContain("ask-user");

    // Round 8 native Orchestrator block/domain guidance checks
    const multitenantGuide = byId.get("saas-multitenant-architect")?.files?.[0]?.content ?? "";
    expect(multitenantGuide).toContain("flowchart");

    const interviewCoachGuide = byId.get("interview-career-tech-coach")?.files?.[0]?.content ?? "";
    expect(interviewCoachGuide).toContain("ask-user");
    expect(interviewCoachGuide).toContain("compare");

    // Round 9 native Orchestrator block/domain guidance checks
    const etlGuide = byId.get("data-migration-etl-pro")?.files?.[0]?.content ?? "";
    expect(etlGuide).toContain("flowchart");

    const rfcGuide = byId.get("tech-spec-rfc-facilitator")?.files?.[0]?.content ?? "";
    expect(rfcGuide).toContain("ask-user");
    expect(rfcGuide).toContain("compare");

    const sentryFigmaGuide = byId.get("sentry-figma-mcp-starter")?.files?.[0]?.content ?? "";
    expect(sentryFigmaGuide).toContain("ask-user");

    // Round 10, Round 11 & Round 12 native Orchestrator ask-user JSON card + visual block guidance checks
    const interactiveAskUserCoachIds = [
      "tech-stack-selector",
      "product-discovery-coach",
      "code-migration-scoper",
      "ai-workflow-architect",
      "schema-contract-interviewer",
      "release-qa-signoff-coach",
      "ui-wireframe-flow-coauthor",
      "perf-bottleneck-diagnostician",
      "test-strategy-coauthor",
      "security-review-scoper",
      "api-integration-scoper",
      "post-incident-action-coach",
    ] as const;
    for (const interactiveId of interactiveAskUserCoachIds) {
      const guide = byId.get(interactiveId)?.files?.[0]?.content ?? "";
      const match = guide.match(/```ask-user\s*\n([\s\S]*?)\n```/);
      expect(match, `missing valid \`\`\`ask-user JSON example in "${interactiveId}"`).not.toBeNull();
      const parsed = JSON.parse(match![1]) as {
        title?: string;
        questions?: Array<{ id?: string; question?: string; options?: unknown[] }>;
      };
      expect(typeof parsed.title === "string" && parsed.title.length > 0).toBe(true);
      expect(Array.isArray(parsed.questions) && parsed.questions.length >= 2).toBe(true);
      for (const q of parsed.questions ?? []) {
        expect(Array.isArray(q.options) && q.options.length >= 2).toBe(true);
      }
    }
    expect(byId.get("tech-stack-selector")?.files?.[0]?.content ?? "").toContain("compare");
    expect(byId.get("product-discovery-coach")?.files?.[0]?.content ?? "").toContain("mindmap");
    expect(byId.get("product-discovery-coach")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("code-migration-scoper")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("ai-workflow-architect")?.files?.[0]?.content ?? "").toContain("compare");
    expect(byId.get("ai-workflow-architect")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("schema-contract-interviewer")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("ui-wireframe-flow-coauthor")?.files?.[0]?.content ?? "").toContain("compare");
    expect(byId.get("ui-wireframe-flow-coauthor")?.files?.[0]?.content ?? "").toContain("mindmap");
    expect(byId.get("perf-bottleneck-diagnostician")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("test-strategy-coauthor")?.files?.[0]?.content ?? "").toContain("compare");
    expect(byId.get("test-strategy-coauthor")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("security-review-scoper")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("api-integration-scoper")?.files?.[0]?.content ?? "").toContain("compare");
    expect(byId.get("api-integration-scoper")?.files?.[0]?.content ?? "").toContain("flowchart");
    expect(byId.get("post-incident-action-coach")?.files?.[0]?.content ?? "").toContain("compare");
    expect(byId.get("post-incident-action-coach")?.files?.[0]?.content ?? "").toContain("mindmap");
  });

  it("declares valid settingsSchema types, options, defaults, and strict envKeys-only MCP secret discipline across all 130 packs", () => {
    const entries = getBuiltinMarketplaceEntries();
    const validTypes = new Set(["string", "secret", "boolean", "number", "select"]);

    for (const entry of entries) {
      const schema = entry.manifest.settingsSchema ?? [];
      const seenKeys = new Set<string>();

      for (const field of schema) {
        expect(FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)).toBe(false);
        expect(seenKeys.has(field.key), `duplicate setting key "${field.key}" in "${entry.id}"`).toBe(
          false,
        );
        seenKeys.add(field.key);
        expect(validTypes.has(field.type)).toBe(true);

        if (field.type === "secret") {
          expect(field.defaultValue).toBeUndefined();
          expect(
            entry.id in ALL_CURATED_SKILL_PACKS && entry.category !== "mcp",
            `non-MCP curated skill pack "${entry.id}" must only use non-secret settingsSchema fields`,
          ).toBe(false);
        }

        if (field.type === "boolean" && field.defaultValue !== undefined) {
          expect(typeof field.defaultValue).toBe("boolean");
        }

        if (field.type === "number" && field.defaultValue !== undefined) {
          expect(typeof field.defaultValue).toBe("number");
          expect(Number.isFinite(field.defaultValue)).toBe(true);
        }

        if (field.type === "string" && field.defaultValue !== undefined) {
          expect(typeof field.defaultValue).toBe("string");
        }

        if (field.type === "select") {
          expect(Array.isArray(field.options) && field.options.length > 0).toBe(true);
          const optionValues = new Set<string>();
          for (const opt of field.options ?? []) {
            expect(opt.label.trim().length).toBeGreaterThan(0);
            expect(opt.value.trim().length).toBeGreaterThan(0);
            expect(
              optionValues.has(opt.value),
              `duplicate select option value "${opt.value}" in "${entry.id}.${field.key}"`,
            ).toBe(false);
            optionValues.add(opt.value);
          }
          if (field.defaultValue !== undefined) {
            expect(typeof field.defaultValue).toBe("string");
            expect(
              optionValues.has(field.defaultValue as string),
              `defaultValue "${String(field.defaultValue)}" not in options for "${entry.id}.${field.key}"`,
            ).toBe(true);
          }
        }
      }

      if (entry.id in ALL_CURATED_SKILL_PACKS) {
        expect(schema.length).toBeGreaterThanOrEqual(2);
      }

      for (const server of entry.manifest.contributes.mcpServers ?? []) {
        expect("env" in server, `MCP server "${server.id}" in "${entry.id}" must not hardcode env`).toBe(
          false,
        );
        for (const envKey of server.envKeys ?? []) {
          expect(
            seenKeys.has(envKey),
            `MCP server "${server.id}" envKey "${envKey}" missing from settingsSchema of "${entry.id}"`,
          ).toBe(true);
        }
      }
    }

    // Explicit schema & declarative envKeys checks for postgres-redis-mcp-starter
    const pgRedisEntry = entries.find((e) => e.id === "postgres-redis-mcp-starter")!;
    expect(pgRedisEntry).toBeDefined();
    expect(pgRedisEntry.extensionPoints).toEqual(
      expect.arrayContaining(["slashCommands", "skills", "mcpServers"]),
    );
    const pgUrlField = pgRedisEntry.manifest.settingsSchema?.find(
      (f) => f.key === "POSTGRES_READONLY_URL",
    );
    expect(pgUrlField?.type).toBe("secret");
    expect(pgUrlField?.defaultValue).toBeUndefined();
    const redisHostField = pgRedisEntry.manifest.settingsSchema?.find((f) => f.key === "REDIS_HOST");
    expect(redisHostField?.type).toBe("string");
    expect(pgRedisEntry.manifest.contributes.mcpServers?.map((s) => s.id)).toEqual([
      "postgres-readonly-mcp",
      "redis-inspect-mcp",
    ]);

    // Explicit schema & declarative envKeys checks for slack-notion-mcp-starter
    const slackNotionEntry = entries.find((e) => e.id === "slack-notion-mcp-starter")!;
    expect(slackNotionEntry).toBeDefined();
    expect(slackNotionEntry.extensionPoints).toEqual(
      expect.arrayContaining(["slashCommands", "skills", "mcpServers"]),
    );
    const slackTokenField = slackNotionEntry.manifest.settingsSchema?.find(
      (f) => f.key === "SLACK_BOT_TOKEN",
    );
    expect(slackTokenField?.type).toBe("secret");
    expect(slackTokenField?.defaultValue).toBeUndefined();
    const notionKeyField = slackNotionEntry.manifest.settingsSchema?.find(
      (f) => f.key === "NOTION_API_KEY",
    );
    expect(notionKeyField?.type).toBe("secret");
    expect(notionKeyField?.defaultValue).toBeUndefined();
    const slackChannelField = slackNotionEntry.manifest.settingsSchema?.find(
      (f) => f.key === "SLACK_DEFAULT_CHANNEL",
    );
    expect(slackChannelField?.type).toBe("string");
    expect(slackNotionEntry.manifest.contributes.mcpServers?.map((s) => s.id)).toEqual([
      "slack-mcp",
      "notion-mcp",
    ]);

    // Explicit schema & declarative envKeys checks for sentry-figma-mcp-starter
    const sentryFigmaEntry = entries.find((e) => e.id === "sentry-figma-mcp-starter")!;
    expect(sentryFigmaEntry).toBeDefined();
    expect(sentryFigmaEntry.extensionPoints).toEqual(
      expect.arrayContaining(["slashCommands", "skills", "mcpServers"]),
    );
    const sentryTokenField = sentryFigmaEntry.manifest.settingsSchema?.find(
      (f) => f.key === "SENTRY_AUTH_TOKEN",
    );
    expect(sentryTokenField?.type).toBe("secret");
    expect(sentryTokenField?.defaultValue).toBeUndefined();
    const figmaTokenField = sentryFigmaEntry.manifest.settingsSchema?.find(
      (f) => f.key === "FIGMA_ACCESS_TOKEN",
    );
    expect(figmaTokenField?.type).toBe("secret");
    expect(figmaTokenField?.defaultValue).toBeUndefined();
    const sentryOrgField = sentryFigmaEntry.manifest.settingsSchema?.find(
      (f) => f.key === "SENTRY_ORG",
    );
    expect(sentryOrgField?.type).toBe("string");
    expect(sentryFigmaEntry.manifest.contributes.mcpServers?.map((s) => s.id)).toEqual([
      "sentry-mcp",
      "figma-mcp",
    ]);
  });

  it("enforces smart on-demand activation tiering across all 130 packs (3 always-on core, 125 on-demand specialist with bilingual keywords & slashTriggers, 2 skill-less)", () => {
    const entries = getBuiltinMarketplaceEntries();
    let alwaysPackCount = 0;
    let onDemandPackCount = 0;
    let skillLessPackCount = 0;

    for (const entry of entries) {
      const skills = entry.manifest.contributes.skills ?? [];
      if (SKILL_LESS_PACK_IDS.has(entry.id)) {
        expect(skills, `skill-less pack "${entry.id}" should not declare skills`).toHaveLength(0);
        skillLessPackCount += 1;
        continue;
      }

      expect(skills.length, `pack "${entry.id}" should declare at least one skill`).toBeGreaterThanOrEqual(
        1,
      );

      if (ALWAYS_ON_CORE_PACK_IDS.has(entry.id)) {
        alwaysPackCount += 1;
        for (const skill of skills) {
          expect(
            skill.activation,
            `core pack "${entry.id}" skill "${skill.id}" must stay activation: "always"`,
          ).toBe("always");
        }
        continue;
      }

      onDemandPackCount += 1;
      const expectedTriggers = (entry.manifest.contributes.slashCommands ?? []).map(
        (cmd) => cmd.trigger,
      );
      for (const skill of skills) {
        expect(
          skill.activation,
          `specialist pack "${entry.id}" skill "${skill.id}" must use activation: "on-demand"`,
        ).toBe("on-demand");

        const keywords = skill.keywords ?? [];
        expect(
          keywords.length,
          `"${entry.id}" should declare 6–12 high-signal keywords`,
        ).toBeGreaterThanOrEqual(6);
        expect(keywords.length).toBeLessThanOrEqual(12);
        expect(keywords.length).toBeLessThanOrEqual(MAX_PLUGIN_SKILL_KEYWORDS);
        for (const kw of keywords) {
          expect(kw.trim().length).toBeGreaterThan(0);
          expect(kw.length).toBeLessThanOrEqual(MAX_PLUGIN_SKILL_KEYWORD_CHARS);
        }
        expect(
          keywords.some((kw) => HAS_CJK_REGEX.test(kw)),
          `"${entry.id}" must include Chinese keywords`,
        ).toBe(true);
        expect(
          keywords.some((kw) => IS_ENGLISH_KEYWORD_REGEX.test(kw)),
          `"${entry.id}" must include English keywords`,
        ).toBe(true);

        expect(
          skill.slashTriggers,
          `"${entry.id}" slashTriggers must match its slashCommands`,
        ).toEqual(expectedTriggers);
      }
    }

    expect(alwaysPackCount).toBe(3);
    expect(onDemandPackCount).toBe(125);
    expect(skillLessPackCount).toBe(2);
  });

  it("enforces high-signal keyword precision with zero generic stop-words and zero cross-pack ambiguity across all 125 on-demand packs", () => {
    const entries = getBuiltinMarketplaceEntries();
    const onDemandEntries = entries.filter(
      (entry) => !ALWAYS_ON_CORE_PACK_IDS.has(entry.id) && !SKILL_LESS_PACK_IDS.has(entry.id),
    );
    expect(onDemandEntries).toHaveLength(125);

    const seenKeywords = new Map<string, string>();
    for (const entry of onDemandEntries) {
      const keywords = entry.manifest.contributes.skills?.[0]?.keywords ?? [];
      for (const rawKw of keywords) {
        const kw = rawKw.trim().toLowerCase();
        expect(
          BANNED_OVERLY_GENERIC_KEYWORDS.has(kw),
          `overly generic keyword "${rawKw}" found in "${entry.id}"`,
        ).toBe(false);
        expect(
          seenKeywords.has(kw),
          `duplicate keyword "${rawKw}" in "${entry.id}" (already owned by "${seenKeywords.get(kw)}")`,
        ).toBe(false);
        seenKeywords.set(kw, entry.id);
      }
    }

    // Ensure no single keyword triggers multiple unrelated packs via substring/word overlap
    for (const [kw, ownerId] of seenKeywords.entries()) {
      const matchedPackIds = onDemandEntries
        .filter((entry) =>
          (entry.manifest.contributes.skills?.[0]?.keywords ?? []).some((candidate) =>
            keywordMatchesText(kw, candidate),
          ),
        )
        .map((entry) => entry.id);
      expect(
        matchedPackIds,
        `keyword "${kw}" (owned by "${ownerId}") unexpectedly matches multiple packs: ${matchedPackIds.join(", ")}`,
      ).toEqual([ownerId]);
    }
  });

  it("keeps docs/skills-catalog.md strictly in sync with all 130 built-in marketplace packs and their triggers", () => {
    const catalogPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "docs",
      "skills-catalog.md",
    );
    expect(fs.existsSync(catalogPath), "missing docs/skills-catalog.md").toBe(true);
    const doc = fs.readFileSync(catalogPath, "utf8");
    const entries = getBuiltinMarketplaceEntries();

    expect(doc).toContain(`**${entries.length} 个官方技能与插件套件**`);
    expect(doc).toContain("**380 个无冲突斜杠指令**");

    const rowMap = new Map<string, string>();
    for (const line of doc.split(/\r?\n/)) {
      const match = line.match(/^\|\s*`([a-z0-9-]+)`\s*\|/);
      if (match) {
        expect(
          rowMap.has(match[1]),
          `duplicate pack row "${match[1]}" in docs/skills-catalog.md`,
        ).toBe(false);
        rowMap.set(match[1], line);
      }
    }

    expect(rowMap.size).toBe(entries.length);
    for (const entry of entries) {
      const row = rowMap.get(entry.id);
      expect(row, `built-in pack "${entry.id}" missing from docs/skills-catalog.md`).toBeDefined();
      expect(row).toContain(entry.name);
      for (const cmd of entry.manifest.contributes.slashCommands ?? []) {
        expect(
          row,
          `slash trigger "/${cmd.trigger}" for "${entry.id}" missing from docs/skills-catalog.md`,
        ).toContain(`\`/${cmd.trigger}\``);
      }
    }
  });

  describe("PluginService live lifecycle (all 130 built-in packs)", () => {
    let suiteRoot = "";
    let globalPluginsDir = "";
    let service: PluginService;
    const entries = getBuiltinMarketplaceEntries();
    const onDemandEntries = entries.filter(
      (entry) => !ALWAYS_ON_CORE_PACK_IDS.has(entry.id) && !SKILL_LESS_PACK_IDS.has(entry.id),
    );
    const installResults: Array<{
      entry: (typeof entries)[number];
      result: ReturnType<PluginService["installMarketplacePlugin"]>;
    }> = [];

    beforeAll(() => {
      suiteRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orch-builtin-skills-all130-"));
      globalPluginsDir = path.join(suiteRoot, "global-plugins");
      const store = new LocalStore(path.join(suiteRoot, "state.json"));
      service = new PluginService(store, { globalPluginsDir });
      for (const entry of entries) {
        installResults.push({
          entry,
          result: service.installMarketplacePlugin(entry.id, "global"),
        });
      }
    }, 50_000);

    afterAll(() => {
      if (suiteRoot && fs.existsSync(suiteRoot)) {
        fs.rmSync(suiteRoot, { recursive: true, force: true });
      }
    });

    it(
      "installs all 130 built-in plugins cleanly with materialized files, all 380 triggers, and always-on budget <= 4000 with 0 truncation",
      () => {
        for (const { entry, result: installRes } of installResults) {
          expect(installRes.ok, `install failed for "${entry.id}": ${installRes.error ?? ""}`).toBe(
            true,
          );
          expect(installRes.plugin?.id).toBe(entry.id);
          expect(installRes.snapshot.loadErrors).toEqual([]);

          const skillFileWarnings = (installRes.plugin?.warnings ?? []).filter((w) =>
            w.includes("规则文件不可用"),
          );
          expect(skillFileWarnings).toEqual([]);

          for (const bundled of entry.files ?? []) {
            const diskPath = path.join(globalPluginsDir, entry.id, bundled.relativePath);
            expect(fs.existsSync(diskPath)).toBe(true);
            expect(fs.readFileSync(diskPath, "utf8")).toBe(bundled.content);
          }
        }

        const allEnabledSnapshot = service.getSnapshot();
        expect(allEnabledSnapshot.activeSlashCommands).toHaveLength(380);
        expect(allEnabledSnapshot.ruleBudget).toBeDefined();
        expect(allEnabledSnapshot.ruleBudget!.activeAlwaysChars).toBeGreaterThan(0);
        expect(allEnabledSnapshot.ruleBudget!.activeAlwaysChars).toBeLessThanOrEqual(4_000);
        expect(allEnabledSnapshot.ruleBudget!.activeOnDemandCount).toBe(125);
        expect(allEnabledSnapshot.ruleBudget!.truncatedPluginIds).toEqual([]);
      },
      45_000,
    );

    it(
      "injects only the 3 always-on core packs on casual prompt and activates all 125 on-demand packs via slashTriggers with non-secret defaults",
      () => {
        const casualRuleBlock = service.getActiveRuleBlocks(undefined, undefined, {
          promptText: "你好",
        });
        for (const coreId of ALWAYS_ON_CORE_PACK_IDS) {
          const coreEntry = entries.find((e) => e.id === coreId)!;
          expect(
            casualRuleBlock,
            `always-on core pack "${coreId}" must be injected on casual prompt`,
          ).toContain(`[Plugin: ${coreEntry.name}`);
        }

        expect(onDemandEntries).toHaveLength(125);
        for (const entry of onDemandEntries) {
          expect(
            casualRuleBlock,
            `on-demand pack "${entry.id}" must NOT be injected on casual prompt "你好"`,
          ).not.toContain(`[Plugin: ${entry.name}`);

          const skill = entry.manifest.contributes.skills![0];
          const triggers = skill.slashTriggers ?? [];
          for (let idx = 0; idx < triggers.length; idx += 1) {
            const trigger = triggers[idx];
            const byTrigger = service.getActiveRuleBlocks(undefined, undefined, {
              promptText: `/${trigger} 请帮我检查这个模块`,
            });
            expect(
              byTrigger,
              `on-demand pack "${entry.id}" failed to activate via slash trigger "/${trigger}"`,
            ).toContain(`[Plugin: ${entry.name} · ${skill.name}]`);

            if (idx === 0 && entry.id in ALL_CURATED_SKILL_PACKS) {
              expect(byTrigger).toContain(`[Plugin: ${entry.name} · 偏好设置]`);
              for (const field of entry.manifest.settingsSchema ?? []) {
                if (field.type === "secret") {
                  expect(byTrigger).not.toContain(`- ${field.label}:`);
                } else if (field.defaultValue !== undefined) {
                  expect(byTrigger).toContain(`- ${field.label}:`);
                }
              }
            }
          }
        }
      },
      45_000,
    );

    it(
      "activates all 125 on-demand packs via both English and Chinese keywords",
      () => {
        for (const entry of onDemandEntries) {
          const skill = entry.manifest.contributes.skills![0];
          const englishKw = skill.keywords!.find((kw) => IS_ENGLISH_KEYWORD_REGEX.test(kw))!;
          const chineseKw = skill.keywords!.find((kw) => HAS_CJK_REGEX.test(kw))!;

          const byEnglish = service.getActiveRuleBlocks(undefined, undefined, {
            promptText: `Please review our ${englishKw} implementation`,
          });
          expect(
            byEnglish,
            `on-demand pack "${entry.id}" failed to activate via English keyword "${englishKw}"`,
          ).toContain(`[Plugin: ${entry.name} · ${skill.name}]`);

          const byChinese = service.getActiveRuleBlocks(undefined, undefined, {
            promptText: `帮我做一下${chineseKw}相关的优化建议`,
          });
          expect(
            byChinese,
            `on-demand pack "${entry.id}" failed to activate via Chinese keyword "${chineseKw}"`,
          ).toContain(`[Plugin: ${entry.name} · ${skill.name}]`);
        }
      },
      45_000,
    );

    it(
      "triggers ZERO false-positive on-demand packs across realistic everyday generic prompts",
      () => {
        for (const promptText of EVERYDAY_GENERIC_PROMPTS) {
          const resolved = service.resolveActiveRules({ promptText });
          const falsePositives = resolved.activatedSkills.filter(
            (item) => item.matchedBy !== "always",
          );
          expect(
            falsePositives,
            `everyday prompt "${promptText}" falsely activated on-demand skills: ${falsePositives
              .map((s) => `${s.pluginId}[${s.matchedBy}:${s.matchedToken ?? ""}]`)
              .join(", ")}`,
          ).toEqual([]);

          const alwaysIds = new Set(
            resolved.activatedSkills
              .filter((item) => item.matchedBy === "always")
              .map((item) => item.pluginId),
          );
          expect(alwaysIds).toEqual(ALWAYS_ON_CORE_PACK_IDS);
        }
      },
      30_000,
    );

    it(
      "uninstalls all 130 built-in plugins cleanly",
      () => {
        for (const entry of entries) {
          const uninstallRes = service.uninstallPlugin(entry.id, "global");
          expect(uninstallRes.ok).toBe(true);
          expect(fs.existsSync(path.join(globalPluginsDir, entry.id))).toBe(false);
        }
        expect(service.getSnapshot().installed).toEqual([]);
      },
      45_000,
    );
  });

  it(
    "isolates individual on-demand packs on casual prompts and enforces declarative MCP envKeys & secret isolation for postgres-redis, slack-notion, and sentry-figma starters",
    () => {
      const root = makeTempDir("orch-builtin-mcp-isolated-");
      const store = new LocalStore(path.join(root, "state.json"));
      const globalPluginsDir = path.join(root, "global-plugins");
      const service = new PluginService(store, { globalPluginsDir });
      const entries = getBuiltinMarketplaceEntries();

      // Verify representative on-demand packs across Round 1–12 emit empty rules on "你好" and exact triggers when isolated
      const isolatedSampleIds = [
        "react-perf-specialist",
        "security-threat-modeler",
        "go-systems-engineer",
        "playwright-e2e-tester",
        "devils-advocate-challenger",
        "auth-oauth-jwt-guardian",
        "incident-warroom-commander",
        "saas-multitenant-architect",
        "tech-spec-rfc-facilitator",
        "tech-stack-selector",
        "schema-contract-interviewer",
        "test-strategy-coauthor",
      ] as const;

      for (const packId of isolatedSampleIds) {
        const entry = entries.find((e) => e.id === packId)!;
        expect(service.installMarketplacePlugin(packId, "global").ok).toBe(true);
        expect(service.getActiveSlashCommands().map((c) => c.trigger)).toEqual(
          ALL_CURATED_SKILL_PACKS[packId],
        );
        expect(service.getActiveRuleBlocks(undefined, undefined, { promptText: "你好" })).toBe("");

        const firstTrigger = ALL_CURATED_SKILL_PACKS[packId][0];
        const triggeredBlock = service.getActiveRuleBlocks(undefined, undefined, {
          promptText: `/${firstTrigger} 目标模块`,
        });
        expect(triggeredBlock).toContain(`[Plugin: ${entry.name}`);
        expect(triggeredBlock).toContain(`[Plugin: ${entry.name} · 偏好设置]`);
        expect(service.uninstallPlugin(packId, "global").ok).toBe(true);
      }

      // Verify postgres-redis-mcp-starter declarative MCP status, envKeys resolution, and strict secret isolation
      expect(service.installMarketplacePlugin("postgres-redis-mcp-starter", "global").ok).toBe(
        true,
      );
      expect(service.getActiveSlashCommands().map((c) => c.trigger)).toEqual([
        "db-inspect",
        "cache-audit",
      ]);

      const beforeMcp = service.getActiveMcpServers();
      expect(beforeMcp.find((s) => s.server.id === "postgres-readonly-mcp")?.configured).toBe(
        false,
      );
      expect(beforeMcp.find((s) => s.server.id === "postgres-readonly-mcp")?.missingKeys).toEqual([
        "POSTGRES_READONLY_URL",
      ]);
      expect(beforeMcp.find((s) => s.server.id === "redis-inspect-mcp")?.configured).toBe(false);
      expect(beforeMcp.find((s) => s.server.id === "redis-inspect-mcp")?.missingKeys).toEqual([
        "REDIS_HOST",
      ]);

      const secretPgUrl = "postgresql://ro_user:SUPER_SECRET_PG_PASS_991@127.0.0.1:5432/analytics";
      expect(
        service.updatePluginSettings("postgres-redis-mcp-starter", {
          POSTGRES_READONLY_URL: secretPgUrl,
          REDIS_HOST: "127.0.0.1:6379",
        }).ok,
      ).toBe(true);

      const afterMcp = service.getActiveMcpServers();
      expect(afterMcp.find((s) => s.server.id === "postgres-readonly-mcp")?.configured).toBe(true);
      expect(afterMcp.find((s) => s.server.id === "redis-inspect-mcp")?.configured).toBe(true);
      expect(
        service.resolveMcpServerEnv("postgres-redis-mcp-starter", "postgres-readonly-mcp"),
      ).toEqual({
        POSTGRES_READONLY_URL: secretPgUrl,
      });
      expect(service.resolveMcpServerEnv("postgres-redis-mcp-starter", "redis-inspect-mcp")).toEqual(
        {
          REDIS_HOST: "127.0.0.1:6379",
        },
      );

      expect(service.getActiveRuleBlocks(undefined, undefined, { promptText: "你好" })).toBe("");
      const pgRedisRuleBlock = service.getActiveRuleBlocks(undefined, undefined, {
        promptText: "/db-inspect 检查慢查询与索引",
      });
      expect(pgRedisRuleBlock).toContain("127.0.0.1:6379");
      expect(pgRedisRuleBlock).not.toContain("SUPER_SECRET_PG_PASS_991");
      expect(pgRedisRuleBlock).not.toContain(secretPgUrl);
      expect(pgRedisRuleBlock).not.toContain("PostgreSQL 只读连接串");
      expect(service.uninstallPlugin("postgres-redis-mcp-starter", "global").ok).toBe(true);

      // Verify slack-notion-mcp-starter declarative MCP status, envKeys resolution, and strict secret isolation
      expect(service.installMarketplacePlugin("slack-notion-mcp-starter", "global").ok).toBe(true);
      expect(service.getActiveSlashCommands().map((c) => c.trigger)).toEqual([
        "standup-sync",
        "spec-to-tasks",
      ]);

      const beforeSlackNotion = service.getActiveMcpServers();
      expect(beforeSlackNotion.find((s) => s.server.id === "slack-mcp")?.configured).toBe(false);
      expect(beforeSlackNotion.find((s) => s.server.id === "slack-mcp")?.missingKeys).toEqual([
        "SLACK_BOT_TOKEN",
      ]);
      expect(beforeSlackNotion.find((s) => s.server.id === "notion-mcp")?.configured).toBe(false);
      expect(beforeSlackNotion.find((s) => s.server.id === "notion-mcp")?.missingKeys).toEqual([
        "NOTION_API_KEY",
      ]);

      const secretSlackToken = "xoxb-SUPER-SECRET-SLACK-TOKEN-8842";
      const secretNotionKey = "ntn_SUPER_SECRET_NOTION_KEY_7721";
      expect(
        service.updatePluginSettings("slack-notion-mcp-starter", {
          SLACK_BOT_TOKEN: secretSlackToken,
          NOTION_API_KEY: secretNotionKey,
          SLACK_DEFAULT_CHANNEL: "#eng-core",
        }).ok,
      ).toBe(true);

      const afterSlackNotion = service.getActiveMcpServers();
      expect(afterSlackNotion.find((s) => s.server.id === "slack-mcp")?.configured).toBe(true);
      expect(afterSlackNotion.find((s) => s.server.id === "notion-mcp")?.configured).toBe(true);
      expect(service.resolveMcpServerEnv("slack-notion-mcp-starter", "slack-mcp")).toEqual({
        SLACK_BOT_TOKEN: secretSlackToken,
      });
      expect(service.resolveMcpServerEnv("slack-notion-mcp-starter", "notion-mcp")).toEqual({
        NOTION_API_KEY: secretNotionKey,
      });

      expect(service.getActiveRuleBlocks(undefined, undefined, { promptText: "你好" })).toBe("");
      const slackNotionRuleBlock = service.getActiveRuleBlocks(undefined, undefined, {
        promptText: "/standup-sync 整理今日研发进展",
      });
      expect(slackNotionRuleBlock).toContain("#eng-core");
      expect(slackNotionRuleBlock).not.toContain("SUPER-SECRET-SLACK-TOKEN-8842");
      expect(slackNotionRuleBlock).not.toContain("SUPER_SECRET_NOTION_KEY_7721");
      expect(slackNotionRuleBlock).not.toContain(secretSlackToken);
      expect(slackNotionRuleBlock).not.toContain(secretNotionKey);
      expect(slackNotionRuleBlock).not.toContain("Slack Bot Token");
      expect(slackNotionRuleBlock).not.toContain("Notion API Key");
      expect(service.uninstallPlugin("slack-notion-mcp-starter", "global").ok).toBe(true);

      // Verify sentry-figma-mcp-starter declarative MCP status, envKeys resolution, and strict secret isolation
      expect(service.installMarketplacePlugin("sentry-figma-mcp-starter", "global").ok).toBe(true);
      expect(service.getActiveSlashCommands().map((c) => c.trigger)).toEqual([
        "sentry-triage",
        "figma-handoff",
      ]);

      const beforeSentryFigma = service.getActiveMcpServers();
      expect(beforeSentryFigma.find((s) => s.server.id === "sentry-mcp")?.configured).toBe(false);
      expect(beforeSentryFigma.find((s) => s.server.id === "sentry-mcp")?.missingKeys).toEqual([
        "SENTRY_AUTH_TOKEN",
        "SENTRY_ORG",
      ]);
      expect(beforeSentryFigma.find((s) => s.server.id === "figma-mcp")?.configured).toBe(false);
      expect(beforeSentryFigma.find((s) => s.server.id === "figma-mcp")?.missingKeys).toEqual([
        "FIGMA_ACCESS_TOKEN",
      ]);

      const secretSentryToken = "sntrys_SUPER_SECRET_SENTRY_TOKEN_6109";
      const secretFigmaToken = "figd_SUPER_SECRET_FIGMA_TOKEN_3392";
      expect(
        service.updatePluginSettings("sentry-figma-mcp-starter", {
          SENTRY_AUTH_TOKEN: secretSentryToken,
          FIGMA_ACCESS_TOKEN: secretFigmaToken,
          SENTRY_ORG: "acme-core",
        }).ok,
      ).toBe(true);

      const afterSentryFigma = service.getActiveMcpServers();
      expect(afterSentryFigma.find((s) => s.server.id === "sentry-mcp")?.configured).toBe(true);
      expect(afterSentryFigma.find((s) => s.server.id === "figma-mcp")?.configured).toBe(true);
      expect(service.resolveMcpServerEnv("sentry-figma-mcp-starter", "sentry-mcp")).toEqual({
        SENTRY_AUTH_TOKEN: secretSentryToken,
        SENTRY_ORG: "acme-core",
      });
      expect(service.resolveMcpServerEnv("sentry-figma-mcp-starter", "figma-mcp")).toEqual({
        FIGMA_ACCESS_TOKEN: secretFigmaToken,
      });

      expect(service.getActiveRuleBlocks(undefined, undefined, { promptText: "你好" })).toBe("");
      const sentryFigmaRuleBlock = service.getActiveRuleBlocks(undefined, undefined, {
        promptText: "/sentry-triage 分析线上崩溃堆栈",
      });
      expect(sentryFigmaRuleBlock).toContain("acme-core");
      expect(sentryFigmaRuleBlock).not.toContain("SUPER_SECRET_SENTRY_TOKEN_6109");
      expect(sentryFigmaRuleBlock).not.toContain("SUPER_SECRET_FIGMA_TOKEN_3392");
      expect(sentryFigmaRuleBlock).not.toContain(secretSentryToken);
      expect(sentryFigmaRuleBlock).not.toContain(secretFigmaToken);
      expect(sentryFigmaRuleBlock).not.toContain("Sentry Auth Token");
      expect(sentryFigmaRuleBlock).not.toContain("Figma Personal Access Token");
      expect(service.uninstallPlugin("sentry-figma-mcp-starter", "global").ok).toBe(true);
      expect(service.getSnapshot().installed).toEqual([]);
    },
    20_000,
  );
});
