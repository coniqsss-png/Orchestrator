import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  isSafeRelativePluginPath,
  MAX_MARKETPLACE_FILE_CHARS,
  MAX_MARKETPLACE_FILES_PER_PLUGIN,
  MAX_MARKETPLACE_TOTAL_FILES_CHARS,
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

const ALL_CURATED_SKILL_PACKS: Record<string, readonly string[]> = {
  ...EXPECTED_ROUND1_SKILL_PACKS,
  ...EXPECTED_ROUND2_SKILL_PACKS,
  ...EXPECTED_ROUND3_SKILL_PACKS,
};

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

describe("Built-in Marketplace Skills Catalog (all 38 packs)", () => {
  it("contains all 38 curated entries with interactive-clarifier first and all 28 engineering/specialist packs registered", () => {
    const entries = getBuiltinMarketplaceEntries();
    expect(entries).toHaveLength(38);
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

    for (const [packId, expectedCategory] of Object.entries(EXPECTED_ROUND3_CATEGORIES)) {
      const entry = byId.get(packId);
      expect(entry?.category, `unexpected category for "${packId}"`).toBe(expectedCategory);
      expect(entry?.manifest.category).toBe(expectedCategory);
    }
  });

  it("passes validatePluginManifest with 0 errors and has zero duplicate IDs or slash triggers across all 38 packs and core defaults", () => {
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

    // 23 core marketplace triggers + 24 Round 1 + 30 Round 2 + 29 Round 3 = 106 unique triggers
    expect(seenTriggers.size).toBe(106);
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

      // Deep quality checks for all 28 curated skill packs (Round 1 + Round 2 + Round 3)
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
  });

  it("declares valid settingsSchema types, options, defaults, and strict envKeys-only MCP secret discipline across all 38 packs", () => {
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
  });

  it("installs all 38 built-in plugins cleanly via PluginService, activates rules/commands/settings, isolates MCP secrets, and uninstalls cleanly", () => {
    const root = makeTempDir("orch-builtin-skills-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const service = new PluginService(store, { globalPluginsDir });
    const entries = getBuiltinMarketplaceEntries();

    // 1. Install every built-in plugin and verify zero load errors & all bundled files materialized
    for (const entry of entries) {
      const installRes = service.installMarketplacePlugin(entry.id, "global");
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

    // 2. Verify all 28 curated skill packs activate their slash commands, rules, and non-secret defaults cleanly
    for (const entry of entries) {
      service.togglePlugin(entry.id, false);
    }

    for (const packId of Object.keys(ALL_CURATED_SKILL_PACKS)) {
      const entry = entries.find((e) => e.id === packId)!;
      expect(service.togglePlugin(packId, true).ok).toBe(true);

      const activeTriggers = service.getActiveSlashCommands().map((c) => c.trigger);
      expect(activeTriggers).toEqual(ALL_CURATED_SKILL_PACKS[packId]);

      const ruleBlock = service.getActiveRuleBlocks();
      expect(ruleBlock).toContain(`[Plugin: ${entry.name}`);
      expect(ruleBlock).toContain(`[Plugin: ${entry.name} · 偏好设置]`);
      for (const field of entry.manifest.settingsSchema ?? []) {
        if (field.type === "secret") {
          expect(ruleBlock).not.toContain(`- ${field.label}:`);
        } else if (field.defaultValue !== undefined) {
          expect(ruleBlock).toContain(`- ${field.label}:`);
        }
      }

      expect(service.togglePlugin(packId, false).ok).toBe(true);
    }

    // 2b. Verify postgres-redis-mcp-starter declarative MCP status, envKeys resolution, and strict secret isolation
    expect(service.togglePlugin("postgres-redis-mcp-starter", true).ok).toBe(true);
    const beforeMcp = service.getActiveMcpServers();
    expect(beforeMcp.find((s) => s.server.id === "postgres-readonly-mcp")?.configured).toBe(false);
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
    expect(service.resolveMcpServerEnv("postgres-redis-mcp-starter", "redis-inspect-mcp")).toEqual({
      REDIS_HOST: "127.0.0.1:6379",
    });

    const pgRedisRuleBlock = service.getActiveRuleBlocks();
    expect(pgRedisRuleBlock).toContain("127.0.0.1:6379");
    expect(pgRedisRuleBlock).not.toContain("SUPER_SECRET_PG_PASS_991");
    expect(pgRedisRuleBlock).not.toContain(secretPgUrl);
    expect(pgRedisRuleBlock).not.toContain("PostgreSQL 只读连接串");
    expect(service.togglePlugin("postgres-redis-mcp-starter", false).ok).toBe(true);

    // 3. Uninstall every plugin cleanly
    for (const entry of entries) {
      const uninstallRes = service.uninstallPlugin(entry.id, "global");
      expect(uninstallRes.ok).toBe(true);
      expect(fs.existsSync(path.join(globalPluginsDir, entry.id))).toBe(false);
    }
    expect(service.getSnapshot().installed).toEqual([]);
  });
});
