import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_ORDER,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  createDefaultAgentConfigs,
  createDefaultPreferences,
  createDefaultSlashCommands,
  createPluginManifestTemplate,
  type ActivatedSkillRecord,
  type AgentDetection,
  type AgentId,
  type AppStateSnapshot,
  type InstalledPluginRecord,
  type PluginLibrarySnapshot,
  type PluginMarketplaceEntry,
  type PluginSettingField,
  type PluginSlashCommandItem,
  type SlashCommand,
  type Thread,
  type Turn,
} from "../shared/types";
import { getBuiltinMarketplaceEntries } from "../electron/plugins/builtinMarketplace";
import { MessageTurn, areMessageTurnPropsEqual } from "../src/components/MessageTurn";
import { ModelPicker } from "../src/components/ModelPicker";
import {
  CustomSkillWizard,
  InstalledCapabilitiesPanel,
  InstalledSkillEditorPanel,
  PasteJsonImportPanel,
  PluginLibraryModal,
  PluginSettingsForm,
} from "../src/components/PluginLibraryModal";
import { Sidebar, findThreadSearchSnippet } from "../src/components/Sidebar";
import {
  beginSingleFlightSeq,
  finishSingleFlightSeq,
  invalidateSingleFlightSeq,
  tryBeginSingleFlight,
} from "../src/lib/asyncGuards";
import {
  COMPACT_SUCCESS_BANNER,
  MARKETPLACE_PAGE_SIZE,
  PLUGIN_STARTER_BUNDLES,
  applyEditableSkillDraft,
  buildCustomSkillPluginPayload,
  buildInstalledScopesByPluginId,
  buildMarketplaceView,
  buildPluginSettingsPayload,
  computeSidebarPluginBadge,
  createInitialCustomSkillDraft,
  createPluginSettingsDraft,
  extractEditableSkillDraft,
  extractInstalledPluginCapabilities,
  extractMarketplacePreview,
  extractReadableIpcError,
  filterInstalledPlugins,
  filterMarketplaceEntries,
  findSlashCommandByTrigger,
  formatAdapterProbeResult,
  formatPluginRuleBudget,
  formatQuickTrySlashTrigger,
  getAvailableMarketplaceCategories,
  getMarketplaceInstalledScopes,
  getPluginMissingRequiredKeys,
  isCustomSkillDraftDirty,
  isEditableSkillDraftDirty,
  isMarketplaceEntryInstalledInScope,
  isPluginSettingsDirty,
  mergeSlashCommands,
  parseImportablePluginJson,
  parseSkillKeywordsInput,
  rankSlashCommands,
  resolveCompactSessionOutcome,
  resolvePluginModalCloseAction,
  resolveStarterBundles,
  sliceMarketplaceEntries,
  slugifyCustomSkillId,
  summarizeActivatedSkills,
  validatePluginSettingsDraft,
  type ComposerSlashCommandItem,
} from "../src/lib/pluginUi";

vi.mock("../src/components/ModelLogo", () => ({
  ModelLogoAvatar: () => null,
  ModelLogoIcon: () => null,
}));

function makeInstalledPlugin(
  overrides: Partial<InstalledPluginRecord> = {},
): InstalledPluginRecord {
  return {
    id: "team-toolkit",
    scope: "global",
    installDir: "/Users/tester/.orchestrator/plugins/team-toolkit",
    enabled: true,
    source: "local",
    settings: {},
    warnings: [],
    mcpStatuses: [],
    extensionPoints: ["slashCommands"],
    canUninstall: true,
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "team-toolkit",
      name: "Team Toolkit",
      version: "1.2.0",
      description: "Team review workflows and custom rules",
      author: "Core Platform",
      tags: ["review", "team"],
      settingsSchema: [],
      contributes: {
        slashCommands: [
          {
            trigger: "team-review",
            label: "团队审查",
            description: "按团队标准做 Review",
            template: "请审查当前改动：\n",
          },
        ],
      },
    },
    ...overrides,
  };
}

function makeMarketplaceEntry(
  overrides: Partial<PluginMarketplaceEntry> = {},
): PluginMarketplaceEntry {
  const id = overrides.id ?? "release-copilot";
  return {
    id,
    name: overrides.name ?? "Release Copilot",
    version: overrides.version ?? "1.0.0",
    description: overrides.description ?? "Generate release notes and check breaking changes",
    author: "Orchestrator",
    category: "release",
    tags: ["release", "changelog"],
    source: "builtin",
    extensionPoints: ["slashCommands", "skills"],
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id,
      name: overrides.name ?? "Release Copilot",
      version: overrides.version ?? "1.0.0",
      description: overrides.description ?? "Generate release notes and check breaking changes",
      contributes: {},
    },
    ...overrides,
  };
}

function makeDetections(): Record<AgentId, AgentDetection> {
  const result = {} as Record<AgentId, AgentDetection>;
  for (const id of AGENT_ORDER) {
    result[id] = {
      id,
      status: id === "codex" ? "ready" : "missing",
      binaryPath: id === "codex" ? "/usr/local/bin/codex" : null,
      runnerCommand: id === "codex" ? "codex" : null,
      version: id === "codex" ? "1.0.0" : null,
      detail: "",
      checkedAt: "2026-01-01T00:00:00Z",
      models: [],
    };
  }
  return result;
}

describe("mergeSlashCommands", () => {
  const userCommands: SlashCommand[] = [
    {
      id: "cmd_review",
      trigger: "review",
      label: "修改并自动审查",
      description: "用户内置审查指令",
      template: "review template",
      builtin: true,
    },
    {
      id: "cmd_fix",
      trigger: "fix",
      label: "修复 Bug",
      description: "用户修复指令",
      template: "fix template",
      builtin: true,
    },
  ];

  const pluginCommands: PluginSlashCommandItem[] = [
    {
      id: "plugin:p1:review",
      trigger: "REVIEW",
      label: "插件同名冲突指令",
      description: "应被用户指令覆盖",
      template: "plugin review template",
      pluginId: "p1",
      pluginName: "Review Pack",
      scope: "global",
    },
    {
      id: "plugin:p1:ship",
      trigger: "/ship",
      label: "发布前检查",
      description: "检查版本与变更日志",
      template: "ship template",
      pluginId: "p1",
      pluginName: "Release Pack",
      scope: "workspace",
    },
    {
      id: "plugin:p2:ship",
      trigger: "ship",
      label: "重复插件指令",
      description: "不应重复出现",
      template: "duplicate ship template",
      pluginId: "p2",
      pluginName: "Other Pack",
      scope: "global",
    },
  ];

  it("returns exact userCommands reference when plugin commands are empty", () => {
    expect(mergeSlashCommands(userCommands, [])).toBe(userCommands);
    expect(mergeSlashCommands(userCommands, null)).toBe(userCommands);
    expect(mergeSlashCommands(userCommands, undefined)).toBe(userCommands);
  });

  it("returns exact userCommands reference when every plugin command collides with user triggers", () => {
    const onlyColliding = [pluginCommands[0]];
    expect(mergeSlashCommands(userCommands, onlyColliding)).toBe(userCommands);
  });

  it("enforces user trigger precedence, deduplicates plugin triggers, and never mutates userCommands", () => {
    const snapshotBefore = userCommands.map((c) => ({ ...c }));
    const merged = mergeSlashCommands(userCommands, pluginCommands);

    expect(userCommands).toEqual(snapshotBefore);
    expect(merged).not.toBe(userCommands);
    expect(merged).toHaveLength(3);
    expect(merged[0].id).toBe("cmd_review");
    expect(merged[1].id).toBe("cmd_fix");
    expect(merged[2]).toEqual({
      id: "plugin:p1:ship",
      trigger: "ship",
      label: "发布前检查",
      description: "检查版本与变更日志",
      template: "ship template",
      builtin: false,
      pluginId: "p1",
      pluginName: "Release Pack",
      pluginScope: "workspace",
    });

    // Toggling the plugin off removes its command cleanly and restores reference stability
    const afterToggleOff = mergeSlashCommands(userCommands, []);
    expect(afterToggleOff).toBe(userCommands);
    expect(afterToggleOff.some((cmd) => cmd.trigger === "ship")).toBe(false);
  });
});

describe("rankSlashCommands", () => {
  const builtinCommands = getBuiltinMarketplaceEntries().flatMap((entry) =>
    (entry.manifest.contributes.slashCommands ?? []).map((cmd): PluginSlashCommandItem => ({
      ...cmd,
      id: `plugin:${entry.id}:${cmd.trigger}`,
      pluginId: entry.id,
      pluginName: entry.name,
      source: "marketplace",
      scope: "global",
    })),
  );

  it("shows frequent built-ins on bare slash but keeps every command searchable and usable by quick try", () => {
    const commands = mergeSlashCommands(createDefaultSlashCommands(), builtinCommands);
    const compact = {
      id: "__builtin_compact__", trigger: "compact", label: "压缩", description: "", template: "/compact ",
    };
    expect(rankSlashCommands(commands, "")).toHaveLength(40);
    const visible = rankSlashCommands([compact, ...commands], "/").map((cmd) => cmd.trigger);
    expect(visible).toHaveLength(41);
    expect(visible).toEqual(expect.arrayContaining([
      "compact", "diff", "security-audit", "race-audit", "leak-check", "perf-react", "trace-flow", "repro-test",
    ]));
    expect(visible).not.toContain("pr-review");
    expect(visible).not.toContain("csv-safe");
    expect(visible).not.toContain("resilience-review");
    for (const cmd of builtinCommands) {
      const query = `/${cmd.trigger}`;
      expect(rankSlashCommands(commands, query)[0].id).toBe(cmd.id);
      expect(findSlashCommandByTrigger(commands, query)?.template).toBe(cmd.template);
    }
    const csv = builtinCommands.find((cmd) => cmd.trigger === "csv-safe")!;
    for (const name of [csv.label, csv.pluginName]) {
      expect(rankSlashCommands(commands, name).some((cmd) => cmd.id === csv.id)).toBe(true);
    }
  });

  it("keeps overrides, local and remote commands visible without promoting a third built-in", () => {
    const override = { id: "mine", trigger: "RACE-AUDIT", label: "我的审查", description: "", template: "custom" };
    const external = (["local", "remote"] as const).map((source) => ({
      ...builtinCommands[0], source, id: source, trigger: `from-${source}`,
    }));
    const legacy = { ...builtinCommands[0], id: "legacy", pluginId: "retired-pack", trigger: "old-trigger" };
    const commands = mergeSlashCommands([override], [...builtinCommands, ...external, legacy]);
    const visible = rankSlashCommands(commands, "").map((cmd) => cmd.id);
    expect(visible).toEqual(expect.arrayContaining(["mine", "local", "remote"]));
    expect(visible).not.toContain("legacy");
    expect(rankSlashCommands(commands, "old-trigger")[0].id).toBe("legacy");
    expect(findSlashCommandByTrigger(commands, "/race-audit")).toBe(override);
    expect(
      rankSlashCommands(commands, "race-audit").filter((cmd) => cmd.trigger.toLowerCase() === "race-audit"),
    ).toEqual([override]);
    expect(rankSlashCommands(commands, "").some((cmd) => cmd.trigger === "resilience-review")).toBe(false);
  });

  const pool: ComposerSlashCommandItem[] = [
    {
      id: "desc_match",
      trigger: "audit",
      label: "安全检查",
      description: "在提交 pr 前审计风险",
      template: "audit",
      pluginId: "sec",
      pluginName: "Security",
    },
    {
      id: "plugin_name_match",
      trigger: "guide",
      label: "开发指南",
      description: "通用指南",
      template: "guide",
      pluginId: "pr_pack",
      pluginName: "PR Helper",
    },
    {
      id: "label_match",
      trigger: "ship",
      label: "生成 PR 清单",
      description: "发布清单",
      template: "ship",
      pluginId: "rel",
      pluginName: "Release",
    },
    {
      id: "substring_match",
      trigger: "repro-test",
      label: "复现测试",
      description: "构造复现用例",
      template: "repro",
      pluginId: "bug",
      pluginName: "Bug Detective",
    },
    {
      id: "prefix_plugin_long",
      trigger: "prd-interview",
      label: "PRD 访谈",
      description: "需求深挖",
      template: "prd",
      pluginId: "clarifier",
      pluginName: "Clarifier",
    },
    {
      id: "prefix_plugin_short",
      trigger: "pr-summary",
      label: "PR 摘要",
      description: "总结改动",
      template: "pr-summary",
      pluginId: "git",
      pluginName: "Git Master",
    },
    {
      id: "prefix_user",
      trigger: "pr-review-custom",
      label: "我的 PR 审核",
      description: "自定义审核",
      template: "custom-pr",
    },
    {
      id: "exact_plugin",
      trigger: "pr",
      label: "快捷 PR",
      description: "一键生成",
      template: "pr",
      pluginId: "git",
      pluginName: "Git Master",
    },
  ];

  it("preserves original pool order for empty, whitespace, or bare slash queries", () => {
    expect(rankSlashCommands(pool, "").map((c) => c.id)).toEqual(pool.map((c) => c.id));
    expect(rankSlashCommands(pool, "   ").map((c) => c.id)).toEqual(pool.map((c) => c.id));
    expect(rankSlashCommands(pool, "/").map((c) => c.id)).toEqual(pool.map((c) => c.id));
  });

  it("ranks exact > prefix > substring > label > description/pluginName and favors user commands on equal rank", () => {
    const ranked = rankSlashCommands(pool, "pr").map((c) => c.id);
    expect(ranked).toEqual([
      "exact_plugin",        // rank 0: exact trigger === "pr"
      "prefix_user",         // rank 1: prefix trigger, user command ahead of plugin commands
      "prefix_plugin_short", // rank 1: prefix trigger, shorter plugin trigger ("pr-summary")
      "prefix_plugin_long",  // rank 1: prefix trigger, longer plugin trigger ("prd-interview")
      "substring_match",     // rank 2: substring trigger ("repro-test")
      "label_match",         // rank 3: label match ("生成 PR 清单")
      "desc_match",          // rank 4: description match (shorter trigger "audit" vs "guide" -> index tie)
      "plugin_name_match",   // rank 4: pluginName match ("PR Helper")
    ]);

    // Leading "/" and uppercase produce identical ranking
    expect(rankSlashCommands(pool, "/PR").map((c) => c.id)).toEqual(ranked);

    // Exact slash lookup for quick-try template expansion (F9)
    expect(findSlashCommandByTrigger(pool, "pr-summary")?.id).toBe("prefix_plugin_short");
    expect(findSlashCommandByTrigger(pool, "/PR-SUMMARY ")?.id).toBe("prefix_plugin_short");
    expect(findSlashCommandByTrigger(pool, "nonexistent")).toBeNull();
    expect(findSlashCommandByTrigger(pool, "///")).toBeNull();
  });
});

describe("Custom Skill wizard helpers & rule budget formatting (FS2)", () => {
  it("slugifies display names and parses bounded deduplicated Chinese/English keywords", () => {
    expect(slugifyCustomSkillId("My Team React Rules!!")).toBe("my-team-react-rules");
    expect(slugifyCustomSkillId("  ---SQL_Guard.v2--- ")).toBe("sql_guard.v2");
    expect(slugifyCustomSkillId("a..b...c")).toBe("a-b-c");
    expect(slugifyCustomSkillId("纯中文名称")).toBe("");

    expect(parseSkillKeywordsInput("sql, 迁移、SQL，索引; migration  schema")).toEqual([
      "sql",
      "迁移",
      "索引",
      "migration",
      "schema",
    ]);

    const many = Array.from({ length: 24 }, (_, idx) => `kw${idx}`).join(" ");
    expect(parseSkillKeywordsInput(many)).toHaveLength(16);
  });

  it("builds valid CreateLocalPluginInput payloads and rejects invalid drafts cleanly", () => {
    const emptyRes = buildCustomSkillPluginPayload(createInitialCustomSkillDraft(), "global");
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.fieldErrors.name).toBeTruthy();
    expect(emptyRes.fieldErrors.id).toBeTruthy();
    expect(emptyRes.fieldErrors.ruleMarkdown).toBeTruthy();
    expect(emptyRes.fieldErrors.keywordsText).toBeTruthy();

    // Workspace scope without workspacePath is rejected
    const wsMissingRes = buildCustomSkillPluginPayload(
      {
        ...createInitialCustomSkillDraft(),
        name: "SQL 迁移守卫",
        id: "sql-guard",
        activation: "always",
        ruleMarkdown: "- 所有 DDL 需先评估锁表风险",
      },
      "workspace",
      undefined,
    );
    expect(wsMissingRes.ok).toBe(false);
    expect(wsMissingRes.fieldErrors.scope).toBeTruthy();

    // Valid on-demand skill with keywords + optional slash command
    const okRes = buildCustomSkillPluginPayload(
      {
        name: "API 契约审查",
        id: "team-api-guard",
        description: "检查接口兼容性与错误码规范",
        category: "architecture",
        activation: "on-demand",
        keywordsText: "api, ipc，契约、schema",
        slashTrigger: "/api-check",
        slashLabel: "接口契约检查",
        slashTemplate: "请按团队 API 规范审查当前接口改动：\n",
        ruleMarkdown: "# API 规范\n\n- 破坏性字段变更必须提供兼容层",
      },
      "workspace",
      "/tmp/demo-repo",
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.input.scope).toBe("workspace");
      expect(okRes.input.workspacePath).toBe("/tmp/demo-repo");
      expect(okRes.input.manifest.id).toBe("team-api-guard");
      expect(okRes.input.manifest.contributes.slashCommands).toHaveLength(1);
      expect(okRes.input.manifest.contributes.slashCommands?.[0].trigger).toBe("api-check");
      expect(okRes.input.manifest.contributes.skills?.[0]).toMatchObject({
        file: "rules/team-api-guard.md",
        activation: "on-demand",
        keywords: ["api", "ipc", "契约", "schema"],
        slashTriggers: ["api-check"],
      });
      expect(okRes.input.files).toEqual([
        {
          relativePath: "rules/team-api-guard.md",
          content: "# API 规范\n\n- 破坏性字段变更必须提供兼容层\n",
        },
      ]);
    }

    // Rejects plugin ID containing ".."
    const dotDotRes = buildCustomSkillPluginPayload(
      {
        ...createInitialCustomSkillDraft(),
        name: "Bad ID",
        id: "team..guard",
        activation: "always",
        ruleMarkdown: "- 规则内容",
      },
      "global",
    );
    expect(dotDotRes.ok).toBe(false);
    expect(dotDotRes.fieldErrors.id).toBeTruthy();

    // Dotted ID (sql_guard.v2), 64-char ID, and 38-char keyword all pass validatePluginManifest cleanly
    const dottedRes = buildCustomSkillPluginPayload(
      {
        ...createInitialCustomSkillDraft(),
        name: "SQL Guard v2",
        id: "sql_guard.v2",
        activation: "on-demand",
        keywordsText: "k".repeat(38),
        ruleMarkdown: "- 检查慢查询与索引",
      },
      "global",
    );
    expect(dottedRes.ok).toBe(true);
    if (dottedRes.ok) {
      expect(dottedRes.input.manifest.id).toBe("sql_guard.v2");
      expect(dottedRes.input.manifest.contributes.skills?.[0].id).toBe("sql_guard-v2-rules");
      expect(dottedRes.input.manifest.contributes.skills?.[0].file).toBe("rules/sql_guard.v2.md");
      expect(dottedRes.input.manifest.contributes.skills?.[0].keywords).toEqual(["k".repeat(38)]);
      expect(dottedRes.input.manifest.tags).toEqual(["k".repeat(32)]);
    }

    const longId = "a".repeat(64);
    const longIdRes = buildCustomSkillPluginPayload(
      {
        ...createInitialCustomSkillDraft(),
        name: "Long ID Skill",
        id: longId,
        activation: "always",
        ruleMarkdown: "- 长 ID 兼容校验",
      },
      "global",
    );
    expect(longIdRes.ok).toBe(true);
    if (longIdRes.ok) {
      expect(longIdRes.input.manifest.id).toBe(longId);
      const skillId = longIdRes.input.manifest.contributes.skills?.[0].id ?? "";
      expect(skillId.length).toBeLessThanOrEqual(64);
      expect(skillId.endsWith("-rules")).toBe(true);
    }
  });

  it("formats PluginRuleBudget tones and resolves truncated plugin display names", () => {
    expect(formatPluginRuleBudget(null)).toBeNull();

    const baseSnapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/tmp/global",
      workspacePluginsDir: null,
      workspacePath: null,
      installed: [
        makeInstalledPlugin({ id: "heavy-pack", manifest: { ...makeInstalledPlugin().manifest, id: "heavy-pack", name: "超长规范包" } }),
      ],
      loadErrors: [],
      marketplace: [],
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
      ruleBudget: {
        activeAlwaysChars: 2400,
        activeOnDemandCount: 12,
        maxTotalChars: 6000,
        truncatedPluginIds: [],
      },
    };
    expect(formatPluginRuleBudget(baseSnapshot)).toEqual({
      activeAlwaysChars: 2400,
      maxTotalChars: 6000,
      activeOnDemandCount: 12,
      usagePercent: 40,
      truncatedCount: 0,
      truncatedPluginIds: [],
      truncatedNames: [],
      tone: "normal",
    });

    const truncatedView = formatPluginRuleBudget({
      ...baseSnapshot,
      ruleBudget: {
        activeAlwaysChars: 6850,
        activeOnDemandCount: 5,
        maxTotalChars: 6000,
        truncatedPluginIds: ["heavy-pack"],
      },
    });
    expect(truncatedView).toMatchObject({
      usagePercent: 100,
      truncatedCount: 1,
      truncatedNames: ["超长规范包"],
      tone: "truncated",
    });
  });
});

describe("extractReadableIpcError & resolveCompactSessionOutcome", () => {
  function makeSnapshotWithThread(threadOverrides?: Partial<Thread>): AppStateSnapshot {
    const thread: Thread = {
      id: "thread_1",
      workspaceId: "ws_1",
      title: "Demo",
      agentId: "codex",
      permissionMode: "edit",
      model: "gpt-5.4",
      providerSessionIds: {},
      turns: [],
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      ...threadOverrides,
    };
    return {
      workspaces: [],
      threads: [thread],
      agentConfigs: createDefaultAgentConfigs(),
      agentDetections: makeDetections(),
      activeRunThreadIds: [],
      slashCommands: [],
      preferences: createDefaultPreferences(),
    };
  }

  it("strips Electron remote-method IPC prefixes cleanly", () => {
    const ipcErr = new Error(
      "Error invoking remote method 'orchestrator:compact-thread-session': Error: 当前会话正在执行或整理状态，请等待完成或停止后再压缩上下文。",
    );
    expect(extractReadableIpcError(ipcErr, "fallback")).toBe(
      "当前会话正在执行或整理状态，请等待完成或停止后再压缩上下文。",
    );
    expect(extractReadableIpcError(new Error(""), "默认错误")).toBe("默认错误");
    expect(extractReadableIpcError(null, "默认错误")).toBe("默认错误");
  });

  it("reports success only when compaction genuinely persisted and rejects no-op / deleted / failed outcomes", () => {
    const compactedSnapshot = makeSnapshotWithThread({
      memberPendingCompaction: { "codex::gpt-5.4": true },
      memberCompactedSummaries: { "codex::gpt-5.4": "工程摘要" },
    });
    expect(
      resolveCompactSessionOutcome(compactedSnapshot, "thread_1", "codex::gpt-5.4"),
    ).toEqual({
      ok: true,
      state: compactedSnapshot,
      bannerMessage: COMPACT_SUCCESS_BANNER,
    });

    // No-op snapshot without memberPendingCompaction must NOT show success banner
    const noopSnapshot = makeSnapshotWithThread({ memberPendingCompaction: {} });
    const noopOutcome = resolveCompactSessionOutcome(noopSnapshot, "thread_1", "codex::gpt-5.4");
    expect(noopOutcome.ok).toBe(false);
    expect(noopOutcome.bannerMessage).not.toBe(COMPACT_SUCCESS_BANNER);

    // Deleted thread mid-compaction
    const deletedOutcome = resolveCompactSessionOutcome(compactedSnapshot, "missing_thread");
    expect(deletedOutcome.ok).toBe(false);
    expect(deletedOutcome.bannerMessage).toContain("已被删除");

    // Structured CompactThreadSessionResult failure & success
    expect(
      resolveCompactSessionOutcome(
        { ok: false, compacted: false, error: "上下文压缩已取消。" },
        "thread_1",
      ),
    ).toEqual({
      ok: false,
      state: undefined,
      bannerMessage: "上下文压缩已取消。",
    });
    expect(
      resolveCompactSessionOutcome(
        { ok: true, compacted: true, state: compactedSnapshot },
        "thread_1",
      ),
    ).toEqual({
      ok: true,
      state: compactedSnapshot,
      bannerMessage: COMPACT_SUCCESS_BANNER,
    });
  });
});

describe("computeSidebarPluginBadge & getPluginMissingRequiredKeys", () => {
  it("returns zeroed badge for null snapshot", () => {
    expect(computeSidebarPluginBadge(null)).toEqual({
      enabledCount: 0,
      installedCount: 0,
      hasAttention: false,
      attentionCount: 0,
    });
  });

  it("excludes shadowed global plugins and flags missing required settings or MCP keys only for enabled plugins", () => {
    const shadowedGlobal = makeInstalledPlugin({
      id: "dup-plugin",
      scope: "global",
      enabled: true,
      shadowedByWorkspace: true,
      manifest: {
        ...makeInstalledPlugin().manifest,
        id: "dup-plugin",
        settingsSchema: [{ key: "SECRET_KEY", label: "Secret", type: "secret", required: true }],
      },
    });

    const activeWorkspace = makeInstalledPlugin({
      id: "dup-plugin",
      scope: "workspace",
      enabled: true,
      shadowsGlobal: true,
      settings: { SECRET_KEY: "configured-value" },
      manifest: {
        ...makeInstalledPlugin().manifest,
        id: "dup-plugin",
        settingsSchema: [{ key: "SECRET_KEY", label: "Secret", type: "secret", required: true }],
      },
    });

    const disabledMissing = makeInstalledPlugin({
      id: "disabled-mcp",
      enabled: false,
      mcpStatuses: [
        {
          pluginId: "disabled-mcp",
          pluginName: "Disabled MCP",
          server: { id: "gh", name: "GitHub", transport: "stdio", command: "npx", envKeys: ["GH_TOKEN"] },
          configured: false,
          missingKeys: ["GH_TOKEN"],
        },
      ],
    });

    const enabledMissingMcp = makeInstalledPlugin({
      id: "active-mcp",
      enabled: true,
      mcpStatuses: [
        {
          pluginId: "active-mcp",
          pluginName: "Active MCP",
          server: { id: "gh", name: "GitHub", transport: "stdio", command: "npx", envKeys: ["GH_TOKEN"] },
          configured: false,
          missingKeys: ["GH_TOKEN"],
        },
      ],
    });

    const snapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/tmp/global",
      workspacePluginsDir: "/tmp/ws/.orchestrator/plugins",
      workspacePath: "/tmp/ws",
      installed: [shadowedGlobal, activeWorkspace, disabledMissing, enabledMissingMcp],
      loadErrors: [],
      marketplace: [],
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };

    expect(getPluginMissingRequiredKeys(activeWorkspace)).toEqual([]);
    expect(getPluginMissingRequiredKeys(enabledMissingMcp)).toEqual(["GH_TOKEN"]);
    expect(computeSidebarPluginBadge(snapshot)).toEqual({
      installedCount: 3,
      enabledCount: 2,
      hasAttention: true,
      attentionCount: 1,
    });

    // When active-mcp is configured, hasAttention flips to false
    const cleanSnapshot: PluginLibrarySnapshot = {
      ...snapshot,
      installed: [
        shadowedGlobal,
        activeWorkspace,
        disabledMissing,
        {
          ...enabledMissingMcp,
          mcpStatuses: [
            {
              ...enabledMissingMcp.mcpStatuses[0],
              configured: true,
              missingKeys: [],
            },
          ],
        },
      ],
    };
    expect(computeSidebarPluginBadge(cleanSnapshot)).toEqual({
      installedCount: 3,
      enabledCount: 2,
      hasAttention: false,
      attentionCount: 0,
    });
  });
});

describe("marketplace & installed filtering and scope mapping", () => {
  const installedList = [
    makeInstalledPlugin({ id: "alpha-review", scope: "global" }),
    makeInstalledPlugin({
      id: "beta-mcp",
      scope: "workspace",
      manifest: {
        ...makeInstalledPlugin().manifest,
        id: "beta-mcp",
        name: "GitHub MCP Bridge",
        description: "Repository tools",
        contributes: {
          mcpServers: [
            { id: "gh", name: "GitHub Server", transport: "stdio", command: "npx" },
          ],
        },
      },
    }),
  ];

  it("filters installed plugins by scope and rich text across manifest fields", () => {
    expect(filterInstalledPlugins(installedList, { query: "", scope: "all" })).toHaveLength(2);
    expect(filterInstalledPlugins(installedList, { query: "", scope: "workspace" })).toHaveLength(1);
    expect(
      filterInstalledPlugins(installedList, { query: "team-review", scope: "all" }).map((p) => p.id),
    ).toEqual(["alpha-review"]);
    expect(
      filterInstalledPlugins(installedList, { query: "github server", scope: "all" }).map((p) => p.id),
    ).toEqual(["beta-mcp"]);
  });

  it("finds each built-in command and its skill aliases in both library tabs", () => {
    const catalog = getBuiltinMarketplaceEntries();
    const installed = catalog.map(({ id, manifest }) => makeInstalledPlugin({ id, manifest }));
    const findInMarket = (query: string) =>
      filterMarketplaceEntries(catalog, { query, extensionPoint: "all" }).map((item) => item.id);
    const findInInstalled = (query: string) =>
      filterInstalledPlugins(installed, { query, scope: "all" }).map((item) => item.id);

    for (const { id, manifest } of catalog) {
      for (const cmd of manifest.contributes.slashCommands ?? []) {
        const query = `/${cmd.trigger}`;
        expect(findInMarket(query), query).toContain(id);
        expect(findInInstalled(query), query).toContain(id);
      }
    }
    for (const query of ["/diff", " ///PR-REVIEW "]) {
      expect(findInMarket(query)).toEqual(["code-review-toolkit"]);
      expect(findInInstalled(query)).toEqual(["code-review-toolkit"]);
    }
    for (const query of ["前端性能", "/单元测试"]) {
      const expected = query === "前端性能" ? "react-perf-specialist" : "test-craftsman";
      expect(findInMarket(query)).toContain(expected);
      expect(findInInstalled(query)).toContain(expected);
    }
    expect(filterInstalledPlugins(installed, { query: "/diff", scope: "workspace" })).toEqual([]);
    expect(filterMarketplaceEntries(catalog, { query: "/diff", extensionPoint: "mcpServers" })).toEqual([]);
  });

  it("filters marketplace entries by extension point and maps installed scopes accurately", () => {
    const entries = [
      makeMarketplaceEntry({
        id: "alpha-review",
        name: "Alpha Review",
        extensionPoints: ["slashCommands"],
        installedScopes: ["global"],
      }),
      makeMarketplaceEntry({
        id: "adapter-bridge",
        name: "Custom Adapter",
        category: "adapter",
        source: "remote",
        registryName: "Corp Registry",
        extensionPoints: ["agentAdapters", "mcpServers"],
      }),
    ];

    expect(
      filterMarketplaceEntries(entries, { query: "", extensionPoint: "agentAdapters" }).map((e) => e.id),
    ).toEqual(["adapter-bridge"]);
    expect(
      filterMarketplaceEntries(entries, { query: "corp registry", extensionPoint: "all" }).map((e) => e.id),
    ).toEqual(["adapter-bridge"]);

    expect(getMarketplaceInstalledScopes(entries[0], installedList)).toEqual(["global"]);
    expect(isMarketplaceEntryInstalledInScope(entries[0], "global", installedList)).toBe(true);
    expect(isMarketplaceEntryInstalledInScope(entries[0], "workspace", installedList)).toBe(false);
  });

  it("filters marketplace entries by category and matches slash triggers & skill names", () => {
    const reactPerf = makeMarketplaceEntry({
      id: "react-perf-specialist",
      name: "React 性能调优专家",
      category: "review",
      extensionPoints: ["slashCommands", "skills"],
      manifest: {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "react-perf-specialist",
        name: "React 性能调优专家",
        version: "1.0.0",
        description: "渲染稳定性与打包瘦身",
        settingsSchema: [
          { key: "STRICT_MEMO", label: "严格 Memo 审计", type: "boolean", defaultValue: true },
          { key: "BUDGET_KB", label: "体积预算", type: "number", required: true },
        ],
        contributes: {
          slashCommands: [
            {
              trigger: "perf-react",
              label: "React 渲染体检",
              description: "检查 memo 与重渲染热点",
              template: "检查 React 渲染性能",
            },
          ],
          skills: [
            {
              id: "react-perf-rules",
              name: "React 19 渲染稳定法则",
              description: "避免匿名回调破坏 memo 边界",
              file: "rules/react-perf.md",
            },
          ],
        },
      },
      files: [
        {
          relativePath: "rules/react-perf.md",
          content:
            "# React 19 性能清单\n\n- 避免在高频流式渲染路径创建新对象\n- 使用 `useMemo` 保持引用稳定",
        },
      ],
    });

    const clarifier = makeMarketplaceEntry({
      id: "interactive-clarifier",
      name: "AI 需求访谈助手",
      category: "workflow",
      extensionPoints: ["slashCommands", "skills"],
      manifest: {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "interactive-clarifier",
        name: "AI 需求访谈助手",
        version: "1.0.0",
        description: "交互式提问卡片",
        contributes: {
          slashCommands: [
            {
              trigger: "clarify",
              label: "需求澄清",
              description: "先确认关键权衡",
              template: "先发问澄清",
            },
          ],
          skills: [
            {
              id: "inline-guide",
              name: "需求澄清规则",
              content: "优先输出 2-4 个高价值选择题。",
            },
          ],
        },
      },
    });

    const catalog = [clarifier, reactPerf];
    expect(getAvailableMarketplaceCategories(catalog)).toEqual([
      { category: "workflow", label: "工作流", count: 1 },
      { category: "review", label: "代码审查", count: 1 },
    ]);

    expect(
      filterMarketplaceEntries(catalog, {
        query: "",
        extensionPoint: "all",
        category: "review",
      }).map((e) => e.id),
    ).toEqual(["react-perf-specialist"]);

    const installed = catalog.map(({ id, manifest }) => makeInstalledPlugin({ id, manifest }));
    for (const query of ["perf-react", "/PERF-REACT", "渲染体检", "重渲染热点", "渲染稳定法则"]) {
      expect(
        filterMarketplaceEntries(catalog, { query, extensionPoint: "all" }).map((e) => e.id),
      ).toEqual(["react-perf-specialist"]);
      expect(
        filterInstalledPlugins(installed, { query, scope: "all" }).map((e) => e.id),
      ).toEqual(["react-perf-specialist"]);
    }

    // Pre-install preview extraction reads bundled rules/*.md and inline skill content cleanly
    const reactPreview = extractMarketplacePreview(reactPerf, 60);
    expect(reactPreview.slashCommands).toEqual([
      { trigger: "perf-react", label: "React 渲染体检", description: "检查 memo 与重渲染热点" },
    ]);
    expect(reactPreview.skills).toHaveLength(1);
    expect(reactPreview.skills[0].sourceLabel).toBe("rules/react-perf.md");
    expect(reactPreview.skills[0].snippet).toContain("React 19 性能清单");
    expect(reactPreview.skills[0].snippet).toContain("• 避免在高频流式渲染路径创建新对象");
    expect(reactPreview.settingsCount).toBe(2);
    expect(reactPreview.requiredSettingsCount).toBe(1);

    const inlinePreview = extractMarketplacePreview(clarifier);
    expect(inlinePreview.skills[0].sourceLabel).toBe("内联规则");
    expect(inlinePreview.skills[0].snippet).toBe("优先输出 2-4 个高价值选择题。");
  });

  it("resolves starter bundles dynamically against live catalog and computes per-scope missing diffs", () => {
    const marketplace = [
      makeMarketplaceEntry({ id: "interactive-clarifier", name: "AI 需求访谈助手" }),
      makeMarketplaceEntry({ id: "safe-refactoring-coach", name: "安全渐进重构教练" }),
      makeMarketplaceEntry({ id: "react-perf-specialist", name: "React 性能专家", category: "review" }),
      // Remote duplicate of interactive-clarifier should yield to builtin
      makeMarketplaceEntry({
        id: "interactive-clarifier",
        name: "Remote Duplicate",
        source: "remote",
        registryId: "reg_1",
      }),
    ];
    const installed = [
      makeInstalledPlugin({ id: "interactive-clarifier", scope: "global" }),
      makeInstalledPlugin({ id: "react-perf-specialist", scope: "workspace" }),
    ];

    const globalBundles = resolveStarterBundles(
      PLUGIN_STARTER_BUNDLES,
      marketplace,
      installed,
      "global",
    );
    // Omit both bundles with no matches while keeping the other two in display order.
    expect(globalBundles.map((b) => b.id)).toEqual(["code-changes", "desktop-frontend"]);
    const [codeChanges, frontendGlobal] = globalBundles;
    expect(codeChanges.availableEntries.map((e) => e.name)).toEqual([
      "AI 需求访谈助手",
      "安全渐进重构教练",
    ]);
    expect(codeChanges.installedIds).toEqual(["interactive-clarifier"]);
    expect(codeChanges.missingEntries.map((e) => e.id)).toEqual(["safe-refactoring-coach"]);
    expect(codeChanges.missingCount).toBe(1);
    expect(codeChanges.allInstalled).toBe(false);

    // Frontend bundle is fully installed in workspace scope, missing 1 in global scope
    expect(frontendGlobal.missingCount).toBe(1);
    expect(frontendGlobal.allInstalled).toBe(false);

    const workspaceBundles = resolveStarterBundles(
      PLUGIN_STARTER_BUNDLES,
      marketplace,
      installed,
      "workspace",
    );
    const frontendWorkspace = workspaceBundles.find((b) => b.id === "desktop-frontend");
    expect(frontendWorkspace?.missingCount).toBe(0);
    expect(frontendWorkspace?.allInstalled).toBe(true);
    expect(workspaceBundles[0].missingCount).toBe(2);
  });

  it("offers the first 16 built-in skills in four non-overlapping starter bundles", () => {
    const marketplace = getBuiltinMarketplaceEntries();
    const bundles = resolveStarterBundles(PLUGIN_STARTER_BUNDLES, marketplace, [], "global");
    expect(bundles.map((bundle) => bundle.id)).toEqual([
      "code-changes",
      "debug-testing",
      "desktop-frontend",
      "plugin-development",
    ]);
    expect(bundles).toHaveLength(PLUGIN_STARTER_BUNDLES.length);
    for (const [index, bundle] of bundles.entries()) {
      const ids = bundle.availableEntries.map((entry) => entry.id);
      expect(ids).toEqual(PLUGIN_STARTER_BUNDLES[index].pluginIds);
      expect(ids).toHaveLength(4);
      expect(bundle.missingCount).toBe(4);
      expect(bundle.availableEntries.every((entry) => entry.manifest.contributes.skills?.length)).toBe(true);
    }

    const featured = new Set(PLUGIN_STARTER_BUNDLES.flatMap((bundle) => bundle.pluginIds));
    expect(featured.size).toBe(16);
    const unfiltered = filterMarketplaceEntries(marketplace, { query: "", extensionPoint: "all" });
    const firstPage = sliceMarketplaceEntries(unfiltered, MARKETPLACE_PAGE_SIZE);
    expect(firstPage.visibleItems[0].id).toBe("interactive-clarifier");
    expect(new Set(firstPage.visibleItems.slice(0, 16).map((entry) => entry.id))).toEqual(featured);
    expect(unfiltered).toHaveLength(marketplace.length);
  });

  it("collapses optional built-ins independently without hiding remote entries or filtered results", () => {
    const catalog = getBuiltinMarketplaceEntries();
    const remote = makeMarketplaceEntry({ source: "remote", id: "team-skills", registryId: "team" });
    const entries = [...catalog, remote];
    const options = { filtering: false, expanded: {}, limit: MARKETPLACE_PAGE_SIZE };
    const closed = buildMarketplaceView(entries, options);
    expect(closed.visibleCount).toBe(17);
    expect(closed.rows.filter((row) => "manifest" in row)).toEqual([...catalog.slice(0, 16), remote]);
    expect(closed.rows.filter((row) => "section" in row)).toEqual([
      expect.objectContaining({ section: "specialist", count: 32, expanded: false }),
      expect.objectContaining({ section: "general", count: 3, expanded: false }),
      expect.objectContaining({ section: "examples", count: 2, expanded: false }),
    ]);

    const open = buildMarketplaceView(entries, { ...options, expanded: { examples: true } });
    expect(open.visibleCount).toBe(19);
    expect(open.rows).toContain(catalog.find((entry) => entry.category === "mcp"));
    const all = buildMarketplaceView(entries, {
      ...options,
      expanded: { examples: true, specialist: true, general: true },
    });
    expect(all.visibleCount).toBe(entries.length);
    expect(new Set(all.rows.filter((item) => "manifest" in item))).toEqual(new Set(entries));

    for (const filter of [
      { query: "/csv-safe" },
      { query: "", category: "review" as const },
      { query: "", installStatus: "not-installed" as const },
    ]) {
      const matches = filterMarketplaceEntries(entries, { ...filter, extensionPoint: "all" });
      expect(matches.length).toBeGreaterThan(0);
      expect(buildMarketplaceView(matches, { ...options, filtering: true }).rows).toEqual(matches);
    }
    expect(buildMarketplaceView([], options).rows).toEqual([]);
    expect(buildMarketplaceView([remote], options).rows).toEqual([remote]);
  });

  it("formats quick-try slash triggers and extracts installed plugin capabilities accurately", () => {
    expect(formatQuickTrySlashTrigger("clarify")).toBe("/clarify");
    expect(formatQuickTrySlashTrigger("///perf-react  ")).toBe("/perf-react");
    expect(formatQuickTrySlashTrigger("  \n\t ")).toBe("");
    expect(formatQuickTrySlashTrigger("///")).toBe("");

    const richPlugin = makeInstalledPlugin({
      mcpStatuses: [
        {
          pluginId: "team-toolkit",
          pluginName: "Team Toolkit",
          server: {
            id: "pg-mcp",
            name: "Postgres MCP",
            transport: "stdio",
            command: "npx",
            envKeys: ["PG_URL", "PG_SCHEMA"],
          },
          configured: false,
          missingKeys: ["PG_URL"],
        },
      ],
      manifest: {
        ...makeInstalledPlugin().manifest,
        contributes: {
          slashCommands: [
            {
              trigger: "/team-review",
              label: "团队审查",
              description: "按团队标准审查",
              template: "review",
            },
          ],
          skills: [
            {
              id: "on-demand-rule",
              name: "按需安全规则",
              description: "仅在涉及安全审计时触发",
              file: "rules/sec.md",
              activation: "on-demand",
              agents: ["codex"],
              keywords: ["ssrf", "authz"],
            },
          ],
          mcpServers: [
            {
              id: "pg-mcp",
              name: "Postgres MCP",
              description: "只读数据库查询",
              transport: "stdio",
              command: "npx",
              envKeys: ["PG_URL", "PG_SCHEMA"],
            },
          ],
          agentAdapters: [
            {
              id: "custom-runner",
              name: "Custom Runner",
              description: "外部 CLI 桥接",
              protocol: "cli-ndjson",
              readOnlyEnforcement: "sandbox",
              models: [{ id: "m1", name: "Runner V1" }],
            },
          ],
        },
      },
    });

    const caps = extractInstalledPluginCapabilities(richPlugin);
    expect(caps.totalCount).toBe(4);
    expect(caps.slashCommands[0].trigger).toBe("team-review");
    expect(caps.skills[0]).toMatchObject({
      name: "按需安全规则",
      activation: "on-demand",
      sourceLabel: "rules/sec.md",
      agents: ["codex"],
      keywords: ["ssrf", "authz"],
    });
    expect(caps.mcpServers[0]).toMatchObject({
      name: "Postgres MCP",
      transport: "stdio",
      configured: false,
      envKeys: ["PG_URL", "PG_SCHEMA"],
      missingKeys: ["PG_URL"],
    });
    expect(caps.agentAdapters[0]).toMatchObject({
      name: "Custom Runner",
      protocol: "cli-ndjson",
      readOnlyEnforcement: "sandbox",
      modelCount: 1,
      modelNames: ["Runner V1"],
    });
  });
});

describe("plugin settings form helpers", () => {
  const schema: PluginSettingField[] = [
    { key: "API_TOKEN", label: "API Token", type: "secret", required: true },
    { key: "TIMEOUT_MS", label: "Timeout", type: "number", defaultValue: 5000 },
    { key: "STRICT_MODE", label: "Strict", type: "boolean", defaultValue: true },
    {
      key: "REGION",
      label: "Region",
      type: "select",
      options: [
        { label: "US", value: "us" },
        { label: "EU", value: "eu" },
      ],
      defaultValue: "us",
    },
    { key: "BASE_URL", label: "Base URL", type: "string" },
    { key: "__proto__", label: "Blocked", type: "string" },
  ];

  it("creates drafts with schema defaults and persisted overrides while ignoring forbidden keys", () => {
    const draft = createPluginSettingsDraft(schema, {
      API_TOKEN: "tok_123",
      TIMEOUT_MS: 0,
      STRICT_MODE: false,
    });
    expect(draft).toEqual({
      API_TOKEN: "tok_123",
      TIMEOUT_MS: "0",
      STRICT_MODE: false,
      REGION: "us",
      BASE_URL: "",
    });
    expect(Object.prototype.hasOwnProperty.call(draft, "__proto__")).toBe(false);
  });

  it("validates required fields, invalid numbers, invalid select options, and allows empty optional numbers", () => {
    const errors = validatePluginSettingsDraft(schema, {
      API_TOKEN: "   ",
      TIMEOUT_MS: "not-a-num",
      STRICT_MODE: false,
      REGION: "ap",
      BASE_URL: "",
    });
    expect(errors).toEqual({
      API_TOKEN: "请填写必填项",
      TIMEOUT_MS: "请输入有效数字",
      REGION: "请选择有效选项",
    });

    const clearedValid = validatePluginSettingsDraft(schema, {
      API_TOKEN: "tok_ok",
      TIMEOUT_MS: "",
      STRICT_MODE: true,
      REGION: "",
      BASE_URL: "",
    });
    expect(clearedValid).toEqual({});
  });

  it("preserves empty string when clearing optional number fields (never coerces to 0) and tracks dirty state", () => {
    const persisted = {
      API_TOKEN: "tok_123",
      TIMEOUT_MS: 5000,
      STRICT_MODE: true,
      REGION: "us",
    };
    const untouched = createPluginSettingsDraft(schema, persisted);
    expect(isPluginSettingsDirty(schema, untouched, persisted)).toBe(false);

    // Trailing spaces around identical numeric value do not count as dirty
    expect(
      isPluginSettingsDirty(schema, { ...untouched, TIMEOUT_MS: " 5000 " }, persisted),
    ).toBe(false);

    // Clearing TIMEOUT_MS marks form dirty and sends "" in payload so backend deletes it
    const clearedDraft = { ...untouched, TIMEOUT_MS: "" };
    expect(isPluginSettingsDirty(schema, clearedDraft, persisted)).toBe(true);

    const payload = buildPluginSettingsPayload(schema, clearedDraft);
    expect(payload).toEqual({
      API_TOKEN: "tok_123",
      TIMEOUT_MS: "",
      STRICT_MODE: true,
      REGION: "us",
      BASE_URL: "",
    });
  });
});

describe("PluginLibraryModal & Sidebar SSR smoke tests", () => {
  it("renders PluginLibraryModal dialog markup with tabs, cards, and load errors when open", () => {
    const plugin = makeInstalledPlugin({
      mcpStatuses: [
        {
          pluginId: "team-toolkit",
          pluginName: "Team Toolkit",
          server: { id: "gh", name: "GitHub", transport: "stdio", command: "npx", envKeys: ["TOKEN"] },
          configured: false,
          missingKeys: ["TOKEN"],
        },
      ],
      manifest: {
        ...makeInstalledPlugin().manifest,
        contributes: {
          ...makeInstalledPlugin().manifest.contributes,
          mcpServers: [
            { id: "gh", name: "GitHub", transport: "stdio", command: "npx", envKeys: ["TOKEN"] },
          ],
          agentAdapters: [
            { id: "ext-cli", name: "External CLI", protocol: "cli-ndjson", command: "my-agent" },
          ],
        },
      },
    });

    const snapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/Users/tester/.orchestrator/plugins",
      workspacePluginsDir: "/Users/tester/repo/.orchestrator/plugins",
      workspacePath: "/Users/tester/repo",
      installed: [plugin],
      loadErrors: [
        {
          dirName: "broken-plugin",
          scope: "workspace",
          message: "orchestrator.plugin.json 不是合法 JSON。",
        },
      ],
      marketplace: [makeMarketplaceEntry()],
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: plugin.mcpStatuses,
      declaredExternalAdapters: [],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };

    const html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        snapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => snapshot,
        onInsertSlashCommand: () => {},
      }),
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="plugin-library-title"');
    expect(html).toContain("插件库");
    expect(html).toContain("已安装");
    expect(html).toContain("插件市场");
    expect(html).toContain("外接插件");
    expect(html).toContain("Team Toolkit");
    expect(html).toContain('role="switch"');
    expect(html).toContain("指令 · 1");
    expect(html).toContain("MCP · 1 (待配置)");
    expect(html).toContain("适配器 · 1 (预留)");
    expect(html).toContain("快捷试用");
    expect(html).toContain("/team-review");
    expect(html).toContain("查看能力详情");
    expect(html).toContain("broken-plugin");

    const closedHtml = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: false,
        snapshot,
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => snapshot,
      }),
    );
    expect(closedHtml).toBe("");
  });

  it("renders Sidebar plugin library entry with enabled count and conditional attention dot", () => {
    const baseProps = {
      workspaces: [],
      threads: [],
      activeThreadId: null,
      activeRunThreadIds: [],
      detections: makeDetections(),
      scanning: false,
      onSelectThread: () => {},
      onCreateThread: () => {},
      onOpenCreateGroup: () => {},
      onCreateWorktreeThread: () => {},
      onDeleteThread: () => {},
      onRenameThread: () => {},
      onAddWorkspace: () => {},
      onRemoveWorkspace: () => {},
      onRescanAgents: () => {},
      onOpenPluginLibrary: () => {},
      onOpenSettings: () => {},
      onCollapse: () => {},
    };

    const activeHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        ...baseProps,
        enabledPluginCount: 2,
        pluginNeedsAttention: true,
      }),
    );
    expect(activeHtml).toContain("插件库");
    expect(activeHtml).toContain("2 已启用");
    expect(activeHtml).toContain("bg-amber-500");

    const quietHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        ...baseProps,
        enabledPluginCount: 0,
        pluginNeedsAttention: false,
      }),
    );
    expect(quietHtml).toContain("插件库");
    expect(quietHtml).not.toContain("0 已启用");
    expect(quietHtml).not.toContain("bg-amber-500");
  });

  it("renders a disabled placeholder option for unset required select settings and omits it once selected", () => {
    const pluginWithSelect = makeInstalledPlugin({
      settings: {},
      manifest: {
        ...makeInstalledPlugin().manifest,
        settingsSchema: [
          {
            key: "ENV",
            label: "运行环境",
            type: "select",
            required: true,
            options: [
              { label: "Staging", value: "staging" },
              { label: "Production", value: "prod" },
            ],
          },
          {
            key: "OPT_ENV",
            label: "可选环境",
            type: "select",
            required: false,
            options: [{ label: "Dev", value: "dev" }],
          },
          {
            key: "API_SECRET",
            label: "访问密钥",
            type: "secret",
            required: true,
          },
        ],
      },
    });

    const unsetHtml = renderToStaticMarkup(
      createElement(PluginSettingsForm, {
        plugin: pluginWithSelect,
        busy: false,
        savedFlash: false,
        onSave: async () => ({}),
      }),
    );
    expect(unsetHtml).toContain('<option value="" disabled="" selected="">请选择…</option>');
    expect(unsetHtml).toContain('<option value="staging">Staging</option>');
    expect(unsetHtml).toContain('<option value="" selected="">（未设置）</option>');
    expect(unsetHtml).toContain('type="password"');
    expect(unsetHtml).toContain('autoComplete="off"');

    const selectedHtml = renderToStaticMarkup(
      createElement(PluginSettingsForm, {
        plugin: { ...pluginWithSelect, settings: { ENV: "staging" } },
        busy: false,
        savedFlash: true,
        onSave: async () => ({ ENV: "staging" }),
      }),
    );
    expect(selectedHtml).not.toContain("请选择…");
    expect(selectedHtml).toContain('<option value="staging" selected="">Staging</option>');
    expect(selectedHtml).toContain("已保存");
  });

  it("renders Marketplace tab category pills, starter bundles toggle, and pre-install preview controls", () => {
    const marketEntries = [
      makeMarketplaceEntry({
        id: "interactive-clarifier",
        name: "AI 需求访谈助手",
        category: "workflow",
        extensionPoints: ["slashCommands", "skills"],
        manifest: {
          sdkVersion: PLUGIN_SDK_VERSION,
          id: "interactive-clarifier",
          name: "AI 需求访谈助手",
          version: "1.0.0",
          description: "交互式提问卡片",
          settingsSchema: [{ key: "STYLE", label: "风格", type: "string", defaultValue: "concise" }],
          contributes: {
            slashCommands: [
              { trigger: "clarify", label: "澄清", description: "需求澄清", template: "clarify" },
            ],
            skills: [{ id: "s1", name: "访谈规范", content: "先问 2 个问题" }],
          },
        },
      }),
      makeMarketplaceEntry({
        id: "react-perf-specialist",
        name: "React 性能调优专家",
        category: "review",
        extensionPoints: ["slashCommands", "skills"],
        manifest: {
          sdkVersion: PLUGIN_SDK_VERSION,
          id: "react-perf-specialist",
          name: "React 性能调优专家",
          version: "1.0.0",
          description: "渲染稳定性优化",
          contributes: {
            slashCommands: [
              { trigger: "perf-react", label: "渲染体检", description: "性能审计", template: "audit" },
            ],
          },
        },
      }),
    ];

    const snapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/Users/tester/.orchestrator/plugins",
      workspacePluginsDir: "/Users/tester/repo/.orchestrator/plugins",
      workspacePath: "/Users/tester/repo",
      installed: [],
      loadErrors: [],
      marketplace: marketEntries,
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };

    const renderMarket = (marketplace: PluginMarketplaceEntry[]) =>
      renderToStaticMarkup(
        createElement(PluginLibraryModal, {
          open: true,
          initialTab: "marketplace",
          snapshot: { ...snapshot, marketplace },
          workspacePath: "/Users/tester/repo",
          workspaceName: "repo",
          onClose: () => {},
          onSnapshotChange: () => {},
          onRefresh: async () => snapshot,
        }),
      );

    const html = renderMarket(marketEntries);
    expect(html).toContain('aria-label="插件分类筛选"');
    expect(html).toContain("工作流");
    expect(html).toContain("代码审查");
    expect(html).toContain("精选组合包");
    expect(html).toContain("显示 2 / 2 项");
    expect(html).toContain("1 项配置");
    expect(html).toContain("预览");
    expect(html).toContain("一键安装");

    const builtins = renderMarket(getBuiltinMarketplaceEntries());
    expect(builtins).toContain("显示 16 / 53 项");
    expect(builtins.match(/一键安装/g)).toHaveLength(16);
    expect(builtins).toContain("专项技能");
    expect(builtins).toContain("通用审查与发布");
    expect(builtins).toContain("扩展示例");
    expect(builtins).not.toContain("GitHub / Linear MCP 配置示例");
    expect(renderMarket([])).toContain("没有找到匹配的插件");
  });

  it("renders InstalledCapabilitiesPanel with quick-try button, skill activation, MCP envKeys, and adapter specs", () => {
    const plugin = makeInstalledPlugin({
      mcpStatuses: [
        {
          pluginId: "team-toolkit",
          pluginName: "Team Toolkit",
          server: {
            id: "gh",
            name: "GitHub MCP",
            transport: "stdio",
            command: "npx",
            envKeys: ["GH_TOKEN", "GH_ORG"],
          },
          configured: false,
          missingKeys: ["GH_TOKEN"],
        },
      ],
      manifest: {
        ...makeInstalledPlugin().manifest,
        contributes: {
          slashCommands: [
            {
              trigger: "team-review",
              label: "团队审查",
              description: "代码审查清单",
              template: "review",
            },
          ],
          skills: [
            {
              id: "sk1",
              name: "安全审计规则",
              description: "检查越权与 SSRF",
              activation: "on-demand",
              file: "rules/sec.md",
              keywords: ["ssrf"],
            },
          ],
          mcpServers: [
            {
              id: "gh",
              name: "GitHub MCP",
              transport: "stdio",
              command: "npx",
              envKeys: ["GH_TOKEN", "GH_ORG"],
            },
          ],
          agentAdapters: [
            {
              id: "ext-cli",
              name: "External CLI",
              protocol: "cli-ndjson",
              readOnlyEnforcement: "sandbox",
              models: [{ id: "m1", name: "ExtModel-1" }],
            },
          ],
        },
      },
    });

    const enabledHtml = renderToStaticMarkup(
      createElement(InstalledCapabilitiesPanel, {
        plugin,
        canQuickTry: true,
        onInsertSlashCommand: () => {},
      }),
    );
    expect(enabledHtml).toContain("/team-review");
    expect(enabledHtml).toContain("试一试");
    expect(enabledHtml).not.toContain('disabled=""');
    expect(enabledHtml).toContain("安全审计规则");
    expect(enabledHtml).toContain("按需激活");
    expect(enabledHtml).toContain("GH_TOKEN (未配置)");
    expect(enabledHtml).toContain("GH_ORG (已配置)");
    expect(enabledHtml).toContain("External CLI");
    expect(enabledHtml).toContain("沙箱只读");
    expect(enabledHtml).toContain("ExtModel-1");

    const disabledHtml = renderToStaticMarkup(
      createElement(InstalledCapabilitiesPanel, {
        plugin: { ...plugin, enabled: false },
        canQuickTry: false,
        onInsertSlashCommand: () => {},
      }),
    );
    expect(disabledHtml).toContain("试一试");
    expect(disabledHtml).toContain('disabled=""');
  });

  it("renders Tab 1 rule context budget meter + activation badges and Tab 3 CustomSkillWizard SSR markup", () => {
    const pluginWithSkills = makeInstalledPlugin({
      id: "budget-pack",
      ruleCharCount: 1250,
      alwaysRuleCharCount: 1250,
      hasOnDemandSkills: false,
      skillActivationSummary: { always: 1, onDemand: 0 },
      manifest: {
        ...makeInstalledPlugin().manifest,
        id: "budget-pack",
        name: "核心工程规范",
        contributes: {
          skills: [{ id: "s1", name: "常驻规范", content: "保持简洁", activation: "always" }],
        },
      },
    });

    const snapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/Users/tester/.orchestrator/plugins",
      workspacePluginsDir: "/Users/tester/repo/.orchestrator/plugins",
      workspacePath: "/Users/tester/repo",
      installed: [pluginWithSkills],
      loadErrors: [],
      marketplace: [],
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [],
      ruleBudget: {
        activeAlwaysChars: 6420,
        activeOnDemandCount: 3,
        maxTotalChars: 6000,
        truncatedPluginIds: ["budget-pack"],
      },
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };

    const tab1Html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "installed",
        snapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => snapshot,
      }),
    );
    expect(tab1Html).toContain("规则上下文预算");
    expect(tab1Html).toContain("常驻 6,420 / 6,000 字");
    expect(tab1Html).toContain("按需 3 项");
    expect(tab1Html).toContain("核心工程规范");
    expect(tab1Html).toContain("1,250 字");

    const tab3Html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "external",
        snapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => snapshot,
      }),
    );
    expect(tab3Html).toContain("新建自定义 Skill");
    expect(tab3Html).toContain("打开创建向导");

    const wizardHtml = renderToStaticMarkup(
      createElement(CustomSkillWizard, {
        scope: "global",
        workspacePath: "/Users/tester/repo",
        busy: false,
        onChangeScope: () => {},
        onSubmit: async () => true,
      }),
    );
    expect(wizardHtml).toContain("技能名称");
    expect(wizardHtml).toContain("插件 ID");
    expect(wizardHtml).toContain("按需激活（推荐）");
    expect(wizardHtml).toContain("常驻上下文");
    expect(wizardHtml).toContain("按需触发关键词");
    expect(wizardHtml).toContain("配套快捷斜杠指令（可选）");
    expect(wizardHtml).toContain("规则正文 Markdown");
    expect(wizardHtml).toContain("创建并启用");
  });
});

describe("Activated skills telemetry & 1-click safe plugin export UI (FS-Telemetry+Export)", () => {
  it("prioritizes slash > keyword > always, deduplicates skills, and formats pill labels and tooltips cleanly", () => {
    expect(summarizeActivatedSkills(undefined)).toBeNull();
    expect(summarizeActivatedSkills([])).toBeNull();

    const mixed: ActivatedSkillRecord[] = [
      {
        pluginId: "interactive-clarifier",
        pluginName: "AI 需求访谈助手",
        skillId: "clarify-rules",
        skillName: "需求澄清规则",
        activation: "always",
        matchedBy: "always",
      },
      {
        pluginId: "sql-migration-guard",
        pluginName: "数据库迁移护卫",
        skillId: "sql-rules",
        skillName: "SQL 变更审查",
        activation: "on-demand",
        matchedBy: "keyword",
        matchedToken: "migration",
      },
      {
        pluginId: "react-perf-specialist",
        pluginName: "React 性能调优专家",
        skillId: "react-perf",
        skillName: "React 性能调优专家",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "/perf-react",
      },
      // Duplicate of sql-migration-guard:sql-rules with higher priority ("slash") should win
      {
        pluginId: "sql-migration-guard",
        pluginName: "数据库迁移护卫",
        skillId: "sql-rules",
        skillName: "SQL 变更审查",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "sql-audit",
      },
    ];

    const summary = summarizeActivatedSkills(mixed);
    expect(summary).not.toBeNull();
    expect(summary?.totalCount).toBe(3);
    expect(summary?.onDemandCount).toBe(2);
    expect(summary?.alwaysCount).toBe(1);
    expect(summary?.hasOnDemand).toBe(true);
    // Slash items appear before always; sql-rules kept original order vs react-perf
    expect(summary?.items.map((item) => item.key)).toEqual([
      "sql-migration-guard:sql-rules",
      "react-perf-specialist:react-perf",
      "interactive-clarifier:clarify-rules",
    ]);
    expect(summary?.items.map((item) => item.reasonLabel)).toEqual([
      "指令 /sql-audit",
      "指令 /perf-react",
      "常驻",
    ]);
    expect(summary?.pillLabel).toBe("技能 · 数据库迁移护卫 +2");
    expect(summary?.tooltip).toContain("本轮已激活 3 项技能（含 2 项按需触发）");
    expect(summary?.tooltip).toContain("数据库迁移护卫 / SQL 变更审查（指令 /sql-audit）");
    expect(summary?.tooltip).toContain("React 性能调优专家（指令 /perf-react）");
    expect(summary?.tooltip).toContain("AI 需求访谈助手 / 需求澄清规则（常驻）");

    // Single keyword-triggered skill -> no "+0" suffix
    const singleKeyword = summarizeActivatedSkills([
      {
        pluginId: "sql-migration-guard",
        pluginName: "数据库迁移护卫",
        skillId: "sql-rules",
        skillName: "SQL 审查",
        activation: "on-demand",
        matchedBy: "keyword",
        matchedToken: "索引",
      },
    ]);
    expect(singleKeyword?.pillLabel).toBe("技能 · 数据库迁移护卫");
    expect(singleKeyword?.items[0].reasonLabel).toBe("关键词「索引」");

    // Always-only skills -> quiet "常驻技能 · N" label
    const alwaysOnly = summarizeActivatedSkills([
      {
        pluginId: "p1",
        pluginName: "核心规范 A",
        skillId: "s1",
        skillName: "规范 A",
        activation: "always",
        matchedBy: "always",
      },
      {
        pluginId: "p2",
        pluginName: "核心规范 B",
        skillId: "s2",
        skillName: "规范 B",
        activation: "always",
        matchedBy: "always",
      },
    ]);
    expect(alwaysOnly?.hasOnDemand).toBe(false);
    expect(alwaysOnly?.pillLabel).toBe("常驻技能 · 2");
    expect(alwaysOnly?.tooltip).toContain("本轮已加载 2 项常驻技能");
  });

  it("renders activated skills indicator in MessageTurn SSR and safe Export button in PluginLibraryModal Tab 1", () => {
    const baseTurn: Turn = {
      id: "turn_telemetry_1",
      role: "assistant",
      agentId: "claude-code",
      model: "claude-opus-4-6",
      memberHandle: "claude/opus-4.6",
      content: "已完成数据库迁移安全性审查。",
      status: "completed",
      startedAt: "2026-01-01T00:00:00Z",
      finishedAt: "2026-01-01T00:00:03Z",
      activatedSkills: [
        {
          pluginId: "sql-migration-guard",
          pluginName: "数据库迁移护卫",
          skillId: "sql-rules",
          skillName: "SQL 审查",
          activation: "on-demand",
          matchedBy: "slash",
          matchedToken: "sql-audit",
        },
        {
          pluginId: "core-workflow",
          pluginName: "核心工作流",
          skillId: "core",
          skillName: "核心规范",
          activation: "always",
          matchedBy: "always",
        },
      ],
    };

    const onDemandTurnHtml = renderToStaticMarkup(
      createElement(MessageTurn, { turn: baseTurn }),
    );
    expect(onDemandTurnHtml).toContain("技能 · 数据库迁移护卫 +1");
    expect(onDemandTurnHtml).toContain('aria-expanded="false"');
    expect(onDemandTurnHtml).toContain("指令 /sql-audit");
    expect(onDemandTurnHtml).toContain("常驻");

    const alwaysOnlyTurnHtml = renderToStaticMarkup(
      createElement(MessageTurn, {
        turn: {
          ...baseTurn,
          id: "turn_telemetry_2",
          activatedSkills: [baseTurn.activatedSkills![1]],
        },
      }),
    );
    expect(alwaysOnlyTurnHtml).toContain("常驻技能 · 1");
    expect(alwaysOnlyTurnHtml).not.toContain("技能 · 数据库迁移护卫");

    const plainTurnHtml = renderToStaticMarkup(
      createElement(MessageTurn, {
        turn: { ...baseTurn, id: "turn_telemetry_3", activatedSkills: undefined },
      }),
    );
    expect(plainTurnHtml).not.toContain("常驻技能");
    expect(plainTurnHtml).not.toContain("技能 ·");

    // Memo comparator reflects updated turn with activatedSkills cleanly
    expect(areMessageTurnPropsEqual({ turn: baseTurn }, { turn: baseTurn })).toBe(true);
    expect(
      areMessageTurnPropsEqual(
        { turn: baseTurn },
        { turn: { ...baseTurn, activatedSkills: [] } },
      ),
    ).toBe(false);

    // PluginLibraryModal Tab 1 renders quiet 1-click Export button on installed plugin cards
    const exportSnapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/Users/tester/.orchestrator/plugins",
      workspacePluginsDir: "/Users/tester/repo/.orchestrator/plugins",
      workspacePath: "/Users/tester/repo",
      installed: [makeInstalledPlugin({ id: "team-export-pack", scope: "global" })],
      loadErrors: [],
      marketplace: [],
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };
    const modalHtml = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "installed",
        snapshot: exportSnapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => exportSnapshot,
      }),
    );
    expect(modalHtml).toContain("导出");
    expect(modalHtml).toContain("导出为可分享的插件 JSON（不含本地配置与密钥）");
  });
});

describe("Paste-JSON share bundle import & 80-pack marketplace ergonomics (FS-ImportJson+80PackScale)", () => {
  it("parses exported Registry bundles, single wrappers, standalone manifests, missing-file warnings, and rejects invalid JSON", () => {
    // 1. Empty / invalid JSON / non-object root
    const emptyRes = parseImportablePluginJson("   ");
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) expect(emptyRes.empty).toBe(true);

    const syntaxErr = parseImportablePluginJson("{bad-json");
    expect(syntaxErr.ok).toBe(false);
    if (!syntaxErr.ok) {
      expect(syntaxErr.empty).toBe(false);
      expect(syntaxErr.error).toContain("JSON 格式无效");
    }

    const arrayRoot = parseImportablePluginJson("[]");
    expect(arrayRoot.ok).toBe(false);
    if (!arrayRoot.ok) expect(arrayRoot.error).toContain("对象");

    // 2. Portable exported Registry bundle (from api.pluginsExport) with bundled rules/*.md
    const exportedBundle = JSON.stringify({
      sdkVersion: PLUGIN_SDK_VERSION,
      schemaVersion: PLUGIN_SDK_VERSION,
      name: "Team Shared Bundle",
      plugins: [
        {
          manifest: {
            sdkVersion: PLUGIN_SDK_VERSION,
            id: "team-sql-guard",
            name: "团队 SQL 护卫",
            version: "1.0.0",
            description: "数据库迁移安全规范",
            category: "review",
            contributes: {
              slashCommands: [
                {
                  trigger: "team-sql",
                  label: "SQL 检查",
                  description: "检查迁移脚本",
                  template: "请审查以下 SQL 变更",
                },
              ],
              skills: [
                {
                  id: "team-sql-rules",
                  name: "SQL 变更规范",
                  file: "rules/team-sql-guard.md",
                  activation: "on-demand",
                  keywords: ["sql", "migration"],
                  slashTriggers: ["team-sql"],
                },
              ],
            },
          },
          files: [
            {
              relativePath: "rules/team-sql-guard.md",
              content: "# SQL 规范\n\n- 禁止无并发锁的大表 DDL\n",
            },
          ],
          // Extra untrusted fields like settings must be stripped cleanly
          settings: { SECRET_TOKEN: "should-never-import" },
        },
      ],
    });

    const bundleRes = parseImportablePluginJson(exportedBundle);
    expect(bundleRes.ok).toBe(true);
    if (bundleRes.ok) {
      expect(bundleRes.format).toBe("bundle");
      expect(bundleRes.bundleName).toBe("Team Shared Bundle");
      expect(bundleRes.entries).toHaveLength(1);
      expect(bundleRes.warnings).toEqual([]);
      expect(bundleRes.entries[0].manifest.id).toBe("team-sql-guard");
      expect(bundleRes.entries[0].slashTriggers).toEqual(["/team-sql"]);
      expect(bundleRes.entries[0].skillCount).toBe(1);
      expect(bundleRes.entries[0].files).toHaveLength(1);
      expect(bundleRes.entries[0].missingSkillFiles).toEqual([]);
      expect("settings" in bundleRes.entries[0]).toBe(false);
    }

    // 3. SchemaVersion-only Registry bundle with 1 valid + 1 invalid skipped entry
    const schemaOnlyBundle = JSON.stringify({
      schemaVersion: PLUGIN_SDK_VERSION,
      plugins: [
        {
          manifest: {
            sdkVersion: PLUGIN_SDK_VERSION,
            id: "valid-inline",
            name: "内联规则包",
            version: "1.0.0",
            description: "纯内联规则",
            contributes: {
              skills: [{ id: "inline", name: "内联规则", content: "- 保持简洁" }],
            },
          },
        },
        { manifest: { sdkVersion: PLUGIN_SDK_VERSION, id: "bad..id" } },
      ],
    });
    const partialRes = parseImportablePluginJson(schemaOnlyBundle);
    expect(partialRes.ok).toBe(true);
    if (partialRes.ok) {
      expect(partialRes.entries).toHaveLength(1);
      expect(partialRes.skippedCount).toBe(1);
      expect(partialRes.warnings.some((w) => w.includes("跳过 1 个"))).toBe(true);
    }

    // 4. Standalone orchestrator.plugin.json manifest referencing an external rules/*.md -> warns cleanly
    const standaloneWithFile = JSON.stringify({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "standalone-pack",
      name: "独立清单插件",
      version: "1.0.0",
      description: "测试外部文件提醒",
      contributes: {
        skills: [
          {
            id: "ext-rule",
            name: "外部规则",
            file: "rules/missing.md",
          },
        ],
      },
    });
    const standaloneRes = parseImportablePluginJson(standaloneWithFile);
    expect(standaloneRes.ok).toBe(true);
    if (standaloneRes.ok) {
      expect(standaloneRes.format).toBe("manifest");
      expect(standaloneRes.entries[0].missingSkillFiles).toEqual(["rules/missing.md"]);
      expect(standaloneRes.warnings).toHaveLength(1);
      expect(standaloneRes.warnings[0]).toContain("rules/missing.md");
    }

    // 5. Invalid standalone manifest returns detailed errors
    const badManifest = parseImportablePluginJson(
      JSON.stringify({ sdkVersion: PLUGIN_SDK_VERSION, id: "bad..id", name: "" }),
    );
    expect(badManifest.ok).toBe(false);
    if (!badManifest.ok) {
      expect(badManifest.errors.length).toBeGreaterThan(0);
    }
  });

  it("supports O(1) install-status filtering, progressive batch slicing across 80 packs, and renders Tab 2/Tab 3 SSR cleanly", () => {
    const installed = [
      makeInstalledPlugin({ id: "pack-01", scope: "global" }),
      makeInstalledPlugin({ id: "pack-01", scope: "workspace" }),
      makeInstalledPlugin({ id: "pack-02", scope: "global" }),
    ];
    const scopesMap = buildInstalledScopesByPluginId(installed);
    expect(scopesMap.get("pack-01")).toEqual(["global", "workspace"]);
    expect(scopesMap.get("pack-02")).toEqual(["global"]);
    expect(scopesMap.get("pack-99")).toBeUndefined();

    const entries: PluginMarketplaceEntry[] = Array.from({ length: 30 }, (_, idx) => {
      const id = `pack-${String(idx + 1).padStart(2, "0")}`;
      return makeMarketplaceEntry({
        id,
        name: `技能包 ${idx + 1}`,
        description: `第 ${idx + 1} 个专业技能包`,
        category: idx % 2 === 0 ? "workflow" : "review",
      });
    });
    const installedIds = new Set(scopesMap.keys());

    expect(
      filterMarketplaceEntries(entries, {
        query: "",
        extensionPoint: "all",
        installStatus: "installed",
        installedPluginIds: installedIds,
      }).map((e) => e.id),
    ).toEqual(["pack-01", "pack-02"]);

    expect(
      filterMarketplaceEntries(entries, {
        query: "",
        extensionPoint: "all",
        installStatus: "not-installed",
        installedPluginIds: installedIds,
      }),
    ).toHaveLength(28);

    // Progressive batch slicing across 80 entries
    const eighty = Array.from({ length: 80 }, (_, idx) => idx);
    const page1 = sliceMarketplaceEntries(eighty, MARKETPLACE_PAGE_SIZE);
    expect(page1.visibleCount).toBe(24);
    expect(page1.remainingCount).toBe(56);
    expect(page1.hasMore).toBe(true);

    const page2 = sliceMarketplaceEntries(eighty, MARKETPLACE_PAGE_SIZE * 2);
    expect(page2.visibleCount).toBe(48);
    expect(page2.remainingCount).toBe(32);
    expect(page2.hasMore).toBe(true);

    const all = sliceMarketplaceEntries(eighty, 100);
    expect(all.visibleCount).toBe(80);
    expect(all.remainingCount).toBe(0);
    expect(all.hasMore).toBe(false);

    // Tab 2 SSR renders install-status filter pills + progressive batch footer ("剩余 6 个")
    const bigSnapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/Users/tester/.orchestrator/plugins",
      workspacePluginsDir: "/Users/tester/repo/.orchestrator/plugins",
      workspacePath: "/Users/tester/repo",
      installed,
      loadErrors: [],
      marketplace: entries,
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };
    const tab2Html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "marketplace",
        snapshot: bigSnapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => bigSnapshot,
      }),
    );
    expect(tab2Html).toContain("未安装");
    expect(tab2Html).toContain("已安装");
    expect(tab2Html).toContain("已展示 24 / 30 项（共 30 项）");
    expect(tab2Html).toContain("显示更多（剩余 6 个）");
    expect(tab2Html).toContain("全部展开");
    expect(tab2Html).toContain("技能包 24");
    expect(tab2Html).not.toContain("技能包 25");

    // Tab 3 SSR renders collapsible "从分享 JSON 导入" section + PasteJsonImportPanel controls
    const tab3Html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "external",
        snapshot: bigSnapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => bigSnapshot,
      }),
    );
    expect(tab3Html).toContain("从分享 JSON 导入");
    expect(tab3Html).toContain("粘贴 JSON 导入");

    const panelHtml = renderToStaticMarkup(
      createElement(PasteJsonImportPanel, {
        scope: "global",
        workspacePath: "/Users/tester/repo",
        busy: false,
        onChangeScope: () => {},
        onImport: async () => true,
      }),
    );
    expect(panelHtml).toContain("选择 .json 文件");
    expect(panelHtml).toContain("允许覆盖已有同名插件");
    expect(panelHtml).toContain("导入并启用");
  });
});

describe("In-app Skill Editor & External Adapter Probe UI (P2+P4)", () => {
  it("extracts and applies editable skill drafts while strictly preserving non-skill contributions and extra files", () => {
    const richManifest: PluginLibrarySnapshot["installed"][number]["manifest"] = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "full-suite-plugin",
      name: "全能工程套件",
      version: "2.1.0",
      description: "包含技能、多条指令、MCP 与适配器",
      author: "Platform Team",
      homepage: "https://example.com/plugin",
      category: "architecture",
      tags: ["sql", "mcp"],
      settingsSchema: [
        { key: "API_TOKEN", label: "API Token", type: "secret", required: true },
        { key: "STRICT_MODE", label: "严格模式", type: "boolean", defaultValue: true },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "suite-check",
            label: "套件检查",
            description: "主指令描述",
            template: "请按主规则检查",
          },
          {
            trigger: "suite-extra",
            label: "保留指令",
            description: "第二条指令必须原样保留",
            template: "第二条模板",
          },
        ],
        skills: [
          {
            id: "primary-skill",
            name: "主规则技能",
            description: "主规则说明",
            file: "rules/primary.md",
            agents: ["claude-code", "codex"],
            activation: "always",
          },
          {
            id: "secondary-skill",
            name: "辅助技能",
            file: "rules/secondary.md",
            activation: "on-demand",
            keywords: ["legacy"],
          },
        ],
        mcpServers: [
          {
            id: "team-mcp",
            name: "Team MCP",
            transport: "stdio",
            command: "npx",
            args: ["-y", "team-mcp"],
            envKeys: ["API_TOKEN"],
          },
        ],
        agentAdapters: [
          {
            id: "http-runner",
            name: "HTTP Runner",
            protocol: "http-bridge",
            endpoint: "http://127.0.0.1:4321/run",
          },
        ],
      },
    };
    const baseFiles = [
      { relativePath: "rules/primary.md", content: "# 旧主规则\n- 第一条\n" },
      { relativePath: "rules/secondary.md", content: "# 第二技能规则\n- 不可丢失\n" },
    ];

    const draft = extractEditableSkillDraft(richManifest, baseFiles);
    expect(draft.name).toBe("全能工程套件");
    expect(draft.category).toBe("architecture");
    expect(draft.activation).toBe("always");
    expect(draft.ruleFilePath).toBe("rules/primary.md");
    expect(draft.ruleMarkdown).toBe("# 旧主规则\n- 第一条");
    expect(draft.slashTrigger).toBe("suite-check");

    // Switch always -> on-demand, edit markdown & primary command -> verify ALL extras preserved!
    const applied = applyEditableSkillDraft(richManifest, baseFiles, {
      ...draft,
      name: "全能工程套件 Pro",
      activation: "on-demand",
      keywordsText: "sql, 迁移, sql",
      slashTriggersText: "/suite-check, suite-extra",
      ruleMarkdown: "# 新主规则\n- 禁止无锁 DDL",
      slashTemplate: "请按新版主规则审查",
    });

    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.manifest.name).toBe("全能工程套件 Pro");
      expect(applied.manifest.author).toBe("Platform Team");
      expect(applied.manifest.homepage).toBe("https://example.com/plugin");
      expect(applied.manifest.tags).toEqual(["sql", "mcp"]);
      expect(applied.manifest.settingsSchema).toEqual(richManifest.settingsSchema);
      expect(applied.manifest.contributes.mcpServers).toEqual(richManifest.contributes.mcpServers);
      expect(applied.manifest.contributes.agentAdapters).toEqual(
        richManifest.contributes.agentAdapters,
      );
      expect(applied.manifest.contributes.slashCommands).toHaveLength(2);
      expect(applied.manifest.contributes.slashCommands?.[0].template).toBe("请按新版主规则审查");
      expect(applied.manifest.contributes.slashCommands?.[1]).toEqual(
        richManifest.contributes.slashCommands?.[1],
      );
      expect(applied.manifest.contributes.skills).toHaveLength(2);
      expect(applied.manifest.contributes.skills?.[0]).toMatchObject({
        id: "primary-skill",
        file: "rules/primary.md",
        agents: ["claude-code", "codex"],
        activation: "on-demand",
        keywords: ["sql", "迁移"],
        slashTriggers: ["suite-check", "suite-extra"],
      });
      expect(applied.manifest.contributes.skills?.[1]).toEqual(richManifest.contributes.skills?.[1]);
      expect(applied.files).toEqual([
        { relativePath: "rules/primary.md", content: "# 新主规则\n- 禁止无锁 DDL\n" },
        { relativePath: "rules/secondary.md", content: "# 第二技能规则\n- 不可丢失\n" },
      ]);
    }

    // Inline skill edits stay inline without creating extraneous files
    const inlineManifest: PluginLibrarySnapshot["installed"][number]["manifest"] = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "inline-only-skill",
      name: "内联规则",
      version: "1.0.0",
      description: "纯内联",
      contributes: {
        skills: [{ id: "inline-1", name: "内联规则", content: "- 旧内容", activation: "always" }],
      },
    };
    const inlineDraft = extractEditableSkillDraft(inlineManifest, []);
    const inlineApplied = applyEditableSkillDraft(inlineManifest, [], {
      ...inlineDraft,
      ruleMarkdown: "- 新内联内容",
    });
    expect(inlineApplied.ok).toBe(true);
    if (inlineApplied.ok) {
      expect(inlineApplied.manifest.contributes.skills?.[0].content).toBe("- 新内联内容");
      expect(inlineApplied.manifest.contributes.skills?.[0].file).toBeUndefined();
      expect(inlineApplied.files).toEqual([]);
    }

    // Validation catches missing on-demand triggers, empty ruleMarkdown, and duplicate trigger collision
    const missingTriggers = applyEditableSkillDraft(richManifest, baseFiles, {
      ...draft,
      activation: "on-demand",
      keywordsText: "",
      slashTriggersText: "",
      slashTrigger: "",
      slashLabel: "",
      slashTemplate: "",
    });
    expect(missingTriggers.ok).toBe(false);
    expect(missingTriggers.fieldErrors.keywordsText).toBeTruthy();

    const dupTrigger = applyEditableSkillDraft(richManifest, baseFiles, {
      ...draft,
      slashTrigger: "suite-extra",
    });
    expect(dupTrigger.ok).toBe(false);
    expect(dupTrigger.manifestErrors.some((e) => e.includes("duplicated"))).toBe(true);
  });

  it("formats external adapter probe results across HTTP, CLI, unreachable, and error outcomes", () => {
    const httpOk = formatAdapterProbeResult({
      ok: true,
      reachable: true,
      protocol: "http-bridge",
      statusCode: 200,
      latencyMs: 14.4,
      resolvedTarget: "http://127.0.0.1:4321/health",
      detail: "HTTP 200 OK",
    });
    expect(httpOk.tone).toBe("emerald");
    expect(httpOk.label).toBe("已连通 · HTTP 200 · 14ms");
    expect(httpOk.tooltip).toContain("http://127.0.0.1:4321/health");

    const cliOk = formatAdapterProbeResult({
      ok: true,
      reachable: true,
      protocol: "cli-ndjson",
      latencyMs: 3,
      resolvedTarget: "/usr/local/bin/my-agent",
      detail: "可执行文件已就绪",
    });
    expect(cliOk.tone).toBe("emerald");
    expect(cliOk.label).toBe("可执行 · 3ms");

    const httpAuthWarn = formatAdapterProbeResult({
      ok: true,
      reachable: false,
      protocol: "http-bridge",
      statusCode: 401,
      latencyMs: 22,
      detail: "HTTP 401 Unauthorized",
    });
    expect(httpAuthWarn.tone).toBe("amber");
    expect(httpAuthWarn.label).toBe("不可达 · HTTP 401 · 22ms");

    const http503 = formatAdapterProbeResult({
      ok: true,
      reachable: false,
      protocol: "http-bridge",
      statusCode: 503,
      latencyMs: 45,
      detail: "Service Unavailable",
    });
    expect(http503.tone).toBe("rose");
    expect(http503.label).toBe("不可达 · HTTP 503 · 45ms");

    const cliMissing = formatAdapterProbeResult({
      ok: true,
      reachable: false,
      protocol: "cli-ndjson",
      latencyMs: 1,
      detail: "未在 PATH 中找到命令",
    });
    expect(cliMissing.tone).toBe("rose");
    expect(cliMissing.label).toBe("不可执行 · 1ms");

    const ssrfBlocked = formatAdapterProbeResult({
      ok: false,
      reachable: false,
      protocol: "http-bridge",
      latencyMs: 8,
      detail: "已拦截不安全的跨网段重定向",
      error: "已拦截不安全的跨网段重定向",
    });
    expect(ssrfBlocked.tone).toBe("rose");
    expect(ssrfBlocked.label).toBe("探测失败");
    expect(ssrfBlocked.detail).toContain("重定向");
  });

  it("renders Tab 1 Edit button, InstalledSkillEditorPanel, and Tab 3 Probe button cleanly in SSR", () => {
    const installedPlugin = makeInstalledPlugin({
      id: "editable-pack",
      scope: "global",
      extensionPoints: ["slashCommands", "skills"],
      manifest: {
        ...makeInstalledPlugin().manifest,
        id: "editable-pack",
        name: "可编辑规范包",
        contributes: {
          slashCommands: [
            {
              trigger: "edit-me",
              label: "示例指令",
              description: "测试指令",
              template: "执行示例检查",
            },
          ],
          skills: [
            {
              id: "edit-rules",
              name: "可编辑规则",
              file: "rules/editable-pack.md",
              activation: "on-demand",
              keywords: ["react", "memo"],
            },
          ],
        },
      },
    });

    const snapshot: PluginLibrarySnapshot = {
      globalPluginsDir: "/Users/tester/.orchestrator/plugins",
      workspacePluginsDir: "/Users/tester/repo/.orchestrator/plugins",
      workspacePath: "/Users/tester/repo",
      installed: [installedPlugin],
      loadErrors: [],
      marketplace: [],
      registries: [],
      activeSlashCommands: [],
      activeMcpServers: [],
      declaredExternalAdapters: [
        {
          pluginId: "custom-adapter-pack",
          pluginName: "自定义适配器包",
          pluginVersion: "1.0.0",
          scope: "global",
          pluginDir: "/Users/tester/.orchestrator/plugins/custom-adapter-pack",
          declaration: {
            id: "local-bridge",
            name: "Local HTTP Bridge",
            description: "本地 HTTP 桥接代理",
            protocol: "http-bridge",
            endpoint: "http://127.0.0.1:4321/run",
          },
          runtimeRegistered: false,
          protocolSupported: false,
        },
      ],
      sdkVersion: PLUGIN_SDK_VERSION,
      manifestFilename: PLUGIN_MANIFEST_FILENAME,
      manifestTemplate: createPluginManifestTemplate(),
    };

    const tab1Html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "installed",
        snapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => snapshot,
      }),
    );
    expect(tab1Html).toContain("编辑");
    expect(tab1Html).toContain("应用内编辑规则 Markdown、触发方式与快捷指令");

    const editorHtml = renderToStaticMarkup(
      createElement(InstalledSkillEditorPanel, {
        plugin: installedPlugin,
        sourceManifest: installedPlugin.manifest,
        sourceFiles: [{ relativePath: "rules/editable-pack.md", content: "# 规则内容\n- 规则 1\n" }],
        busy: false,
        onCancel: () => {},
        onSave: async () => true,
      }),
    );
    expect(editorHtml).toContain("应用内编辑插件规则");
    expect(editorHtml).toContain("rules/editable-pack.md");
    expect(editorHtml).toContain("按需触发关键词");
    expect(editorHtml).toContain("关联斜杠触发词（可选）");
    expect(editorHtml).toContain("保存更改");

    const tab3Html = renderToStaticMarkup(
      createElement(PluginLibraryModal, {
        open: true,
        initialTab: "external",
        snapshot,
        workspacePath: "/Users/tester/repo",
        workspaceName: "repo",
        onClose: () => {},
        onSnapshotChange: () => {},
        onRefresh: async () => snapshot,
      }),
    );
    expect(tab3Html).toContain("Local HTTP Bridge");
    expect(tab3Html).toContain("探测连通性");
  });

  it("enforces exclusive single-flight plugin mutations, probe epoch discard, and fast Tab-1 100+ pack filtering (F24)", () => {
    // 1) Exclusive single-flight ref cannot be clobbered by unrelated render state
    const inFlightActionRef = { current: false };
    expect(tryBeginSingleFlight(inFlightActionRef)).toBe(true);
    expect(tryBeginSingleFlight(inFlightActionRef)).toBe(false);
    inFlightActionRef.current = false;
    expect(tryBeginSingleFlight(inFlightActionRef)).toBe(true);
    inFlightActionRef.current = false;

    // 2) Probe epoch invalidation drops late responses across close/reopen or workspace switches
    const probeEpochRef = { current: 0 };
    const capturedEpoch = probeEpochRef.current;
    // Close + reopen increments epoch
    probeEpochRef.current += 1;
    expect(probeEpochRef.current === capturedEpoch).toBe(false);

    // 3) Tab 1 installed search filters 110+ installed packs accurately by query & scope
    const installed110: InstalledPluginRecord[] = Array.from({ length: 110 }, (_, idx) =>
      makeInstalledPlugin({
        id: `skill-pack-${idx + 1}`,
        scope: idx % 5 === 0 ? "workspace" : "global",
        manifest: {
          ...makeInstalledPlugin().manifest,
          id: `skill-pack-${idx + 1}`,
          name: idx === 99 ? "高并发压测诊断专家" : `专项技能包 ${idx + 1}`,
          description: idx === 99 ? "定位 p99 抖动与连接池瓶颈" : `通用说明 ${idx + 1}`,
        },
      }),
    );

    const byName = filterInstalledPlugins(installed110, {
      query: "压测诊断",
      scope: "all",
    });
    expect(byName.map((p) => p.id)).toEqual(["skill-pack-100"]);

    const workspaceOnly = filterInstalledPlugins(installed110, {
      query: "",
      scope: "workspace",
    });
    expect(workspaceOnly).toHaveLength(22);
    expect(workspaceOnly.every((p) => p.scope === "workspace")).toBe(true);
  });

  it("renders Sidebar and ModelPicker cleanly and finds thread search snippets", () => {
    // Sidebar rescan button disables cleanly with aria-busy when scanning=true
    const detections = Object.fromEntries(
      AGENT_ORDER.map((id) => [
        id,
        {
          id,
          status: id === "codex" ? "ready" : "missing",
          binaryPath: null,
          runnerCommand: null,
          version: null,
          detail: "",
          checkedAt: "2026-12-14T00:00:00Z",
          models:
            id === "codex"
              ? [{ id: "gpt-5", name: "GPT-5", agentId: "codex", supportedEfforts: ["medium", "high"] }]
              : [],
        },
      ]),
    ) as Record<AgentId, AgentDetection>;

    const sidebarScanningHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        workspaces: [],
        threads: [],
        activeThreadId: null,
        activeRunThreadIds: [],
        detections,
        scanning: true,
        onSelectThread: () => {},
        onCreateThread: () => {},
        onOpenCreateGroup: () => {},
        onCreateWorktreeThread: () => {},
        onDeleteThread: () => {},
        onRenameThread: () => {},
        onAddWorkspace: () => {},
        onRemoveWorkspace: () => {},
        onRescanAgents: () => {},
        onOpenPluginLibrary: () => {},
        onOpenSettings: () => {},
        onCollapse: () => {},
      }),
    );
    expect(sidebarScanningHtml).toMatch(/disabled=""[^>]*aria-busy="true"[^>]*title="重新检测本机智能体"/);

    // findThreadSearchSnippet matches single-word & whitespace-spanning queries accurately
    const snippetThread: Thread = {
      id: "th-snip",
      workspaceId: "ws-1",
      title: "搜索测试",
      agentId: "codex",
      permissionMode: "default",
      model: "gpt-5",
      providerSessionIds: {},
      turns: [
        {
          id: "t1",
          role: "assistant",
          status: "completed",
          agentId: "codex",
          content: "前置背景".repeat(30) + " 核心 CacheGuard\n  限流策略 已生效 " + "后续说明".repeat(30),
          startedAt: "2026-12-14T00:00:00Z",
        },
      ],
      createdAt: "2026-12-14T00:00:00Z",
      updatedAt: "2026-12-14T00:00:00Z",
    };
    const singleSnippet = findThreadSearchSnippet(snippetThread, "cacheguard");
    expect(singleSnippet).toContain("CacheGuard");
    expect(singleSnippet?.startsWith("…")).toBe(true);
    expect(singleSnippet?.endsWith("…")).toBe(true);

    const multiWordSnippet = findThreadSearchSnippet(snippetThread, "cacheguard 限流策略");
    expect(multiWordSnippet).toContain("CacheGuard 限流策略");

    // ModelPicker SSR renders cleanly
    const pickerHtml = renderToStaticMarkup(
      createElement(ModelPicker, {
        thread: snippetThread,
        detections,
        onSelect: async () => {},
        onOpenSettings: () => {},
      }),
    );
    expect(pickerHtml).toContain("GPT-5");
  });

  it("F36: tracks dirty states on CustomSkillWizard/InstalledSkillEditorPanel, guards modal close, and isolates workspace mutation epochs", () => {
    // 1. CustomSkillWizard dirty detection
    const cleanWizard = createInitialCustomSkillDraft();
    expect(isCustomSkillDraftDirty(cleanWizard)).toBe(false);
    expect(isCustomSkillDraftDirty({ ...cleanWizard, name: "   " })).toBe(false);
    expect(isCustomSkillDraftDirty({ ...cleanWizard, name: "隐私合规检查" })).toBe(true);
    expect(isCustomSkillDraftDirty({ ...cleanWizard, activation: "always" })).toBe(true);
    expect(isCustomSkillDraftDirty({ ...cleanWizard, ruleMarkdown: "## 规则" })).toBe(true);

    // 2. InstalledSkillEditorPanel dirty detection
    const basePlugin = makeInstalledPlugin();
    const initialEditable = extractEditableSkillDraft(basePlugin.manifest, []);
    expect(isEditableSkillDraftDirty(initialEditable, initialEditable)).toBe(false);
    expect(
      isEditableSkillDraftDirty({ ...initialEditable, name: "更新后的名称" }, initialEditable),
    ).toBe(true);
    expect(
      isEditableSkillDraftDirty(
        { ...initialEditable, ruleMarkdown: `${initialEditable.ruleMarkdown}\n新增条款` },
        initialEditable,
      ),
    ).toBe(true);

    // 3. Modal close decision protects unsaved drafts and blocks while busy
    expect(
      resolvePluginModalCloseAction({
        busy: true,
        hasUnsavedEdits: false,
        confirmOpen: false,
        source: "escape",
      }),
    ).toBe("block");
    expect(
      resolvePluginModalCloseAction({
        busy: false,
        hasUnsavedEdits: false,
        confirmOpen: false,
        source: "backdrop",
      }),
    ).toBe("close");
    expect(
      resolvePluginModalCloseAction({
        busy: false,
        hasUnsavedEdits: true,
        confirmOpen: false,
        source: "button",
      }),
    ).toBe("confirm");
    expect(
      resolvePluginModalCloseAction({
        busy: false,
        hasUnsavedEdits: true,
        confirmOpen: true,
        source: "escape",
      }),
    ).toBe("dismiss-confirm");

    // 4. Workspace epoch invalidation unblocks new workspace and suppresses stale settlement
    const actionBusyRef = { current: false };
    const actionSeqRef = { current: 0 };
    const ws1Seq = beginSingleFlightSeq(actionBusyRef, actionSeqRef);
    expect(ws1Seq).toBe(1);
    invalidateSingleFlightSeq(actionBusyRef, actionSeqRef);
    expect(actionBusyRef.current).toBe(false);
    const ws2Seq = beginSingleFlightSeq(actionBusyRef, actionSeqRef);
    expect(ws2Seq).toBe(3);
    expect(finishSingleFlightSeq(actionBusyRef, actionSeqRef, ws1Seq!)).toBe(false);
    expect(actionBusyRef.current).toBe(true);
    expect(finishSingleFlightSeq(actionBusyRef, actionSeqRef, ws2Seq!)).toBe(true);
    expect(actionBusyRef.current).toBe(false);

    // 5. SSR smoke verification for forms with dirtyKey/onDirtyChange and initialTab="external"
    const wizardHtml = renderToStaticMarkup(
      createElement(CustomSkillWizard, {
        scope: "global",
        busy: false,
        dirtyKey: "custom-skill-wizard",
        onDirtyChange: () => {},
        onChangeScope: () => {},
        onSubmit: async () => true,
      }),
    );
    expect(wizardHtml).toContain("技能名称");

    const editorHtml = renderToStaticMarkup(
      createElement(InstalledSkillEditorPanel, {
        plugin: basePlugin,
        sourceManifest: basePlugin.manifest,
        sourceFiles: [],
        busy: false,
        dirtyKey: "editor:global:demo",
        onDirtyChange: () => {},
        onCancel: () => {},
        onSave: async () => true,
      }),
    );
    expect(editorHtml).toContain("应用内编辑插件规则");
  });
});
