import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PluginService } from "../electron/plugins/PluginService";
import {
  computeActiveRuleBudget,
  expandedTemplateLength,
  formatSkillBlock,
  isExcluded,
  MIN_PLUGIN_RULE_BUDGET_CHARS,
  parseSkillPrompt,
  promptMatchesKeyword,
} from "../electron/plugins/skillActivation";
import { LocalStore } from "../electron/store/LocalStore";
import { createDefaultSlashCommands, type SlashCommand } from "../shared/types";
import {
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  type InstalledPluginRecord,
  type PluginContributions,
} from "../shared/pluginSdk";

describe("plugin command activation", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-activation-"));
  const globalPluginsDir = path.join(root, "plugins");
  const store = new LocalStore(path.join(root, "state.json"));
  const service = new PluginService(store, { globalPluginsDir });
  const command = (trigger: string, template: string) => ({
    trigger, label: trigger, description: "", template,
  });
  const rule = (id: string) => ({
    id, name: id, content: id + " rule", activation: "on-demand" as const,
  });

  function add(id: string, contributes: PluginContributions) {
    const dir = path.join(globalPluginsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, PLUGIN_MANIFEST_FILENAME), JSON.stringify({
      sdkVersion: PLUGIN_SDK_VERSION, id, name: id, version: "1.0.0", description: id, contributes,
    }));
  }

  beforeAll(() => {
    add("alpha", {
      skills: [{
        ...rule("noise"), keywords: ["Redis", "audit", "执行计划"], content: "A".repeat(800),
      }],
    });
    add("beta", {
      slashCommands: [
        command("short", "请检查当前改动："),
        command("plan", "请检查当前改动：\n给出执行计划。"),
        command("run-tests", "test"),
        command("ping", "{{first}}"),
      ],
      skills: [rule("legacy")], // implicit binding to this plugin's commands
    });
    add("gamma", {
      skills: [{ ...rule("extra"), slashTriggers: ["extra", "other", "relay"], keywords: ["Zod"] }],
    });
    add("host-bindings", {
      skills: [
        { ...rule("review"), slashTriggers: ["diff", "pr-review"], keywords: ["代码审查"] },
        { ...rule("debug"), slashTriggers: ["debug"], keywords: ["debug"] },
        { ...rule("tools"), keywords: ["vite build", "playwright"] },
        { ...rule("template-noise"), keywords: ["类型检查", "git diff", "边界情况", "mindmap"] },
        { ...rule("states"), keywords: ["状态机", "state machine"] },
        { ...rule("tests"), keywords: ["单元测试", "unit tests", "补测试"] },
        { ...rule("races"), keywords: ["旧请求"] },
      ],
    });
    add("zeta", {
      slashCommands: [
        command("db-audit", "请检查当前改动：\n只看 Redis。忽略 /extra。"),
        command("relay", "{{first}} 和 {{second}} 核对 Redis，最后由 {{first}} 汇总。"),
      ],
      skills: [
        { ...rule("db"), slashTriggers: ["db-audit"] },
        { ...rule("relay"), slashTriggers: ["relay"] },
      ],
    });
    add("zz-core", {
      slashCommands: [command("check", "按团队约定执行 Redis 审查：")],
      skills: [{ id: "core", name: "core", content: "core rule" }],
    });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  function matches(promptText: string) {
    return service.resolveActiveRules({ promptText, onDemandOnly: true }).activatedSkills
      .map(({ skillId, matchedToken }) => [skillId, matchedToken]);
  }

  it("recognizes saved host templates, aliases and appended instructions on resumed turns", () => {
    for (const { trigger, template } of createDefaultSlashCommands()) {
      const expanded = template.replaceAll("{{first}}", "@A").replaceAll("{{second}}", "@B");
      const expected = trigger === "diff" ? [["review", "/diff"]] : [];
      expect(matches("/" + trigger), trigger).toEqual(expected);
      expect(matches(expanded), trigger).toEqual(expected);
      expect(matches(expanded + "\n补充单元测试"), trigger).toEqual([...expected, ["tests", "单元测试"]]);
    }
    expect(matches("/pr-review")).toEqual([["review", "/pr-review"]]);
    expect(matches("类型检查")).toEqual([["template-noise", "类型检查"]]);
  });

  it("respects edited built-ins and personal commands that replace plugin triggers", () => {
    const saved = createDefaultSlashCommands();
    const personal = command("DB-AUDIT", "{{first}} 请检查 Redis 和 /extra：");
    const edited = "对照两个版本的类型检查报告：";
    try {
      store.saveSlashCommands([
        ...saved.map((cmd) => cmd.trigger === "diff" ? { ...cmd, template: edited } : cmd),
        { ...personal, id: "personal" },
      ]);
      expect(matches("/diff /db-audit")).toEqual([]);
      expect(matches(edited + "Zod")).toEqual([["extra", "Zod"]]);
      expect(matches("@A 请检查 Redis 和 /extra：\n单元测试")).toEqual([["tests", "单元测试"]]);
      expect(matches("请用 /extra")).toEqual([["extra", "/extra"]]);
    } finally {
      store.saveSlashCommands(saved);
    }
  });

  it("ignores explicit exclusions locally, preserving symptoms and positive mentions", () => {
    for (const prompt of [
      "只改文案，别动状态机", "不要改状态机", "无需单元测试", "不用补单元测试",
      "Don't change the state machine", "do not touch existing unit tests",
      "Don't touch the state machine or unit tests", "别动状态机、单元测试",
      "只改文案，不要补测试", "不要做代码审查", "不用动状态机",
      "别用 /debug", "不要 /diff", "Do not run /debug", "Don't use /db-audit",
      "不要 /debug 和 /diff", "Do not use /debug or /diff",
    ]) {
      expect(matches(prompt), prompt).toEqual([]);
    }
    expect(matches("状态机没有更新，别让旧请求覆盖新会话")).toEqual([
      ["states", "状态机"], ["races", "旧请求"],
    ]);
    expect(matches("别动状态机，补单元测试")).toEqual([["tests", "单元测试"]]);
    expect(matches("无需单元测试，检查状态机")).toEqual([["states", "状态机"]]);
    expect(matches("Don't touch the state machine but add unit tests")).toEqual([["tests", "unit tests"]]);
    expect(matches("不要改状态机，只分析状态机为什么卡住")).toEqual([["states", "状态机"]]);
    expect(matches("帮我识别状态机的边界")).toEqual([["states", "状态机"]]);
    expect(matches("不要调用 /debug，请用 /diff")).toEqual([["review", "/diff"]]);
    expect(matches("不用 /diff，补测试")).toEqual([["tests", "补测试"]]);
  });

  it("ignores quoted command examples without swallowing diagnostics or nearby commands", () => {
    expect(matches("只改 `/debug`、`/diff` 和 `/db-audit` 的标签")).toEqual([]);
    expect(matches("日志：\n```text\nGET /diff\n/DEBUG\n状态机没有更新\n```\n/extra")).toEqual([
      ["extra", "/extra"], ["states", "状态机"],
    ]);
    expect(matches("更新 README 里的 `vite build` 示例，附上 `npx playwright --version`")).toEqual([]);
    expect(matches("检查 `vite build` 为何失败")).toEqual([["tools", "vite build"]]);
    expect(matches("将 `/debug` 改名，使用 /debug 分析异常")).toEqual([["debug", "/debug"]]);
  });

  it("prefers the longest full template, excluding embedded keywords and commands", () => {
    const expanded = "请检查当前改动：\r\n 只看 Redis。忽略 /extra。";
    expect(matches(expanded)).toEqual([["db", "/db-audit"]]);
    expect(matches(expanded + "\n检查 zod")).toEqual([["db", "/db-audit"], ["extra", "Zod"]]);
    expect(matches("请检查当前改动：\n给出执行计划。")).toEqual([["legacy", "/plan"]]);
    expect(matches("文档中提到请检查当前改动：")).toEqual([]);
    expect(matches("testing @A on a small sample")).toEqual([]);
    expect(matches("@A 随便看看")).toEqual([]);
    expect(matches("test this change")).toEqual([["legacy", "/run-tests"]]);
  });

  it("recognizes repeated model placeholders and keeps commands in the user's suffix", () => {
    const expanded = "@A/model-1.2 和 @B 核对 Redis，最后由 @A/model-1.2 汇总。";
    expect(matches(expanded + "\n/other /extra Redis")).toEqual([
      ["relay", "/relay"], ["extra", "/other"], ["noise", "Redis"],
    ]);
    expect(matches("@A 和 @B 核对 Redis，最后由 @C 汇总。")).toEqual([["noise", "Redis"]]);
    expect(matches("/relay")).toEqual([["extra", "/relay"], ["relay", "/relay"]]);
  });

  it("handles direct commands, legacy aliases and boundaries independently of keyword matching", () => {
    expect(matches("请用 /DB-AUDIT /extra /plan /extra")).toEqual([
      ["db", "/db-audit"], ["extra", "/extra"], ["legacy", "/plan"],
    ]);
    expect(matches("https://example.com/plan src/extra.ts /extra/v2 /other-extra")).toEqual([]);
  });

  it("reserves budget in command order ahead of a large keyword match", () => {
    for (const promptText of ["/db-audit /extra Redis", "请检查当前改动：\n只看 Redis。忽略 /extra。 /extra Redis"]) {
      const result = service.resolveActiveRules({ promptText, maxTotalChars: 256, onDemandOnly: true });
      expect(result.activatedSkills.map((s) => s.skillId)).toEqual(["db", "extra", "noise"]);
      expect(result.truncatedPluginIds).toEqual(["alpha"]);
      expect(result.text.length).toBeLessThanOrEqual(256);
    }
  });

  it("prioritizes a selected always-on owner once and avoids re-injection on resume", () => {
    const promptText = "按团队约定执行 Redis 审查：\nRedis";
    const result = service.resolveActiveRules({ promptText, maxTotalChars: 256 });
    expect(result.activatedSkills.map((s) => s.skillId)).toEqual(["core", "noise"]);
    expect(result.truncatedPluginIds).toEqual(["alpha"]);
    expect(matches("按团队约定执行 Redis 审查：")).toEqual([]);
    expect(matches(promptText)).toEqual([["noise", "Redis"]]);
  });
});

describe("skillActivation pure helpers", () => {
  function makeInstalledPlugin(
    id: string,
    contributes: PluginContributions,
    scope: "global" | "workspace" = "global",
  ): InstalledPluginRecord {
    return {
      id,
      scope,
      enabled: true,
      source: "local",
      installDir: `/virtual/${scope}/${id}`,
      manifest: {
        sdkVersion: PLUGIN_SDK_VERSION,
        id,
        name: id,
        version: "1.0.0",
        description: id,
        contributes,
      },
      settings: {},
      mcpStatuses: [],
      warnings: [],
      extensionPoints: [],
      canUninstall: true,
      ruleCharCount: 0,
      alwaysRuleCharCount: 0,
    };
  }

  it("formats skill blocks with deduplicated single-skill titles and strips matching markdown headings", () => {
    expect(formatSkillBlock("Alpha", "Alpha", "# Alpha\n\nRule body")).toEqual({
      header: "[Plugin: Alpha]",
      body: "Rule body",
    });
    expect(formatSkillBlock("Alpha", "Beta", "# Beta\n\nRule body")).toEqual({
      header: "[Plugin: Alpha · Beta]",
      body: "Rule body",
    });
    expect(formatSkillBlock("Alpha", "Beta", "# Other\n\nRule body")).toEqual({
      header: "[Plugin: Alpha · Beta]",
      body: "# Other\n\nRule body",
    });
  });

  it("measures expanded template prefix lengths with word-boundary and repeated placeholder checks", () => {
    const simpleTemplate = "请检查当前改动：\n  只看关键路径。";
    const prompt = "请检查当前改动： 只看关键路径。 检查日志脱敏";
    const prefixLen = expandedTemplateLength(prompt, simpleTemplate);
    expect(prefixLen).toBe("请检查当前改动： 只看关键路径。".length);
    expect(prompt.slice(prefixLen)).toBe(" 检查日志脱敏");

    // Word boundary protection on short ASCII templates.
    expect(expandedTemplateLength("testing suite", "test")).toBe(0);
    expect(expandedTemplateLength("test_runner", "test")).toBe(0);
    expect(expandedTemplateLength("test this module", "test")).toBe(4);

    // Repeated {{first}} / {{second}} placeholder matching & consistency checks.
    const relayTemplate = "{{first}} 和 {{second}} 核对结果，最后由 {{first}} 汇总。";
    const validRelay = "@codex/o3 和 @claude 核对结果，最后由 @codex/o3 汇总。 追加指令";
    const relayLen = expandedTemplateLength(validRelay, relayTemplate);
    expect(relayLen).toBe("@codex/o3 和 @claude 核对结果，最后由 @codex/o3 汇总。".length);
    expect(validRelay.slice(relayLen)).toBe(" 追加指令");

    expect(expandedTemplateLength("@a 和 @b 核对结果，最后由 @c 汇总。", relayTemplate)).toBe(0);
    expect(expandedTemplateLength("@a only", "{{first}}")).toBe(0);
    expect(expandedTemplateLength("not-a-handle 和 @b 核对结果，最后由 @a 汇总。", relayTemplate)).toBe(0);
    expect(expandedTemplateLength("prefix @agent/v1", "prefix {{first}}")).toBe("prefix @agent/v1".length);
  });

  it("strips expanded template prefixes, enforces user overrides, and ignores backticked command examples", () => {
    const defaultHostCommands = createDefaultSlashCommands();
    const fixCommand = defaultHostCommands.find((cmd) => cmd.trigger === "fix")!;
    const active: InstalledPluginRecord[] = [
      makeInstalledPlugin("review-pack", {
        slashCommands: [
          { trigger: "short-tpl", label: "short", description: "", template: "请检查：" },
          {
            trigger: "long-tpl",
            label: "long",
            description: "",
            template: "请检查：\n运行类型检查并跳过 /debug",
          },
        ],
        skills: [
          { id: "review", name: "review", activation: "on-demand", slashTriggers: ["diff", "pr-review"] },
          { id: "debug", name: "debug", activation: "on-demand", slashTriggers: ["debug"] },
        ],
      }),
    ];

    // Empty / whitespace prompt produces empty output.
    expect(parseSkillPrompt(active, defaultHostCommands, "   ")).toEqual({
      commands: new Map(),
      keywordText: "",
    });

    // Longest template wins and hides embedded keywords/commands while keeping user suffix.
    const parsedLong = parseSkillPrompt(
      active,
      defaultHostCommands,
      "请检查：\n运行类型检查并跳过 /debug\n检查日志脱敏",
    );
    expect(Array.from(parsedLong.commands.entries())).toEqual([
      ["long-tpl", { order: 0, owner: "review-pack" }],
    ]);
    expect(parsedLong.keywordText.trim()).toBe("检查日志脱敏");
    expect(parsedLong.keywordText).not.toContain("类型检查");

    // Built-in /fix template prefix is stripped so template wording doesn't trigger unrelated keywords.
    const parsedFix = parseSkillPrompt(
      active,
      defaultHostCommands,
      `${fixCommand.template}\n检查日志脱敏`,
    );
    expect(parsedFix.commands.get("fix")).toEqual({ order: 0, owner: undefined });
    expect(parsedFix.keywordText.trim()).toBe("检查日志脱敏");

    // User override: edited built-in or personal command masks template & suppresses same-name plugin binding.
    const overriddenCommands: SlashCommand[] = [
      ...defaultHostCommands.map((cmd) =>
        cmd.trigger === "diff" ? { ...cmd, template: "自定义审查模板：检查类型检查报告" } : cmd,
      ),
      {
        id: "user-custom",
        trigger: "long-tpl",
        label: "custom",
        description: "",
        template: "个人模板含 /debug 占位：",
        builtin: false,
      },
    ];
    const parsedEditedDiff = parseSkillPrompt(
      active,
      overriddenCommands,
      "自定义审查模板：检查类型检查报告\n核对日志脱敏",
    );
    expect(parsedEditedDiff.commands.size).toBe(0);
    expect(parsedEditedDiff.keywordText.trim()).toBe("核对日志脱敏");

    const parsedPersonalCmd = parseSkillPrompt(
      active,
      overriddenCommands,
      "/diff /long-tpl /pr-review",
    );
    expect(Array.from(parsedPersonalCmd.commands.entries())).toEqual([["pr-review", { order: 0 }]]);
    expect(parsedPersonalCmd.keywordText).not.toContain("diff");
    expect(parsedPersonalCmd.keywordText).not.toContain("long-tpl");

    // Backticked command examples & documentation CLI examples do not activate commands/tools.
    const parsedBackticks = parseSkillPrompt(
      active,
      defaultHostCommands,
      "把文档里的 `/debug` 改成 `/diff`，顺便更新 `vite build` 和 `npx playwright --version` 示例",
    );
    expect(parsedBackticks.commands.size).toBe(0);
    expect(parsedBackticks.keywordText).not.toContain("vite build");
    expect(parsedBackticks.keywordText).not.toContain("playwright");

    // Diagnostic backticks outside doc context remain searchable; unknown slash tokens stay in keywordText.
    const parsedDiag = parseSkillPrompt(
      active,
      defaultHostCommands,
      "检查 `vite build` 为何报错，同时看下 /unknown-path",
    );
    expect(parsedDiag.commands.size).toBe(0);
    expect(parsedDiag.keywordText).toContain("vite build");
    expect(parsedDiag.keywordText).toContain("/unknown-path");
  });

  it("handles Chinese and English negative exclusions, clause resets, and keyword boundary guards", () => {
    const dualExclude = "只改文案，别动状态机和单元测试，检查日志脱敏";
    expect(isExcluded(dualExclude, dualExclude.indexOf("状态机"))).toBe(true);
    expect(isExcluded(dualExclude, dualExclude.indexOf("单元测试"))).toBe(true);
    expect(isExcluded(dualExclude, dualExclude.indexOf("日志脱敏"))).toBe(false);
    expect(promptMatchesKeyword(dualExclude, "状态机")).toBe(false);
    expect(promptMatchesKeyword(dualExclude, "单元测试")).toBe(false);
    expect(promptMatchesKeyword(dualExclude, "日志脱敏")).toBe(true);

    // Later positive mention after an exclusion still matches.
    const laterPositive = "不要改状态机，只分析状态机为什么卡住";
    expect(isExcluded(laterPositive, laterPositive.indexOf("状态机"))).toBe(true);
    expect(isExcluded(laterPositive, laterPositive.lastIndexOf("状态机"))).toBe(false);
    expect(promptMatchesKeyword(laterPositive, "状态机")).toBe(true);

    // Mid-word "别" (e.g. 识别) is not an exclusion; quoted exclusions still strip quotes.
    expect(promptMatchesKeyword("帮我识别状态机的问题", "状态机")).toBe(true);
    expect(promptMatchesKeyword("不要修改「状态机」", "状态机")).toBe(false);

    // English exclusions (including curly apostrophe and "or" list).
    const enExclude = "don’t touch the state machine or unit tests, check logging";
    expect(promptMatchesKeyword(enExclude, "state machine")).toBe(false);
    expect(promptMatchesKeyword(enExclude, "unit tests")).toBe(false);
    expect(promptMatchesKeyword(enExclude, "logging")).toBe(true);
    expect(promptMatchesKeyword("no need for existing unit tests", "unit tests")).toBe(false);

    // Path segment, ASCII identifier boundary, version query, and empty keyword guards.
    expect(promptMatchesKeyword("检查 src/i18n/index.ts 的导出", "i18n")).toBe(false);
    expect(promptMatchesKeyword("检查 src\\i18n\\locales.ts 的拼写", "i18n")).toBe(false);
    expect(promptMatchesKeyword("restate this problem", "state")).toBe(false);
    expect(promptMatchesKeyword("检查zod校验规则", "zod")).toBe(true);
    expect(promptMatchesKeyword("看一下项目的 playwright 版本", "playwright")).toBe(false);
    expect(promptMatchesKeyword("playwright version?", "playwright")).toBe(false);
    expect(promptMatchesKeyword("排查 playwright 版本兼容问题", "playwright")).toBe(true);
    expect(promptMatchesKeyword("anything", "   ")).toBe(false);
  });

  it("computes active rule budget with min-cap clamping, exact separator math, and truncation deduplication", () => {
    const p1 = makeInstalledPlugin("p1", {
      skills: [{ id: "s1", name: "s1", activation: "always", content: "a" }],
    });
    const p2 = makeInstalledPlugin("p2", {
      skills: [
        { id: "s2a", name: "s2a", activation: "always", content: "b" },
        { id: "s2b", name: "s2b", activation: "always", content: "c" },
        { id: "s2c", name: "s2c", activation: "on-demand", content: "d" },
      ],
    }, "workspace");
    const p3OnDemandOnly = makeInstalledPlugin("p3", {
      skills: [{ id: "s3", name: "s3", activation: "on-demand", content: "e" }],
    });
    const p4 = makeInstalledPlugin("p4", {
      skills: [{ id: "s4", name: "s4", activation: "always", content: "f" }],
    });

    // Exact fit at MIN_PLUGIN_RULE_BUDGET_CHARS (256): 128 + 2 ("\n\n") + 126 = 256.
    const exactBlocks = new Map<string, string[]>([
      ["global:p1", ["A".repeat(128)]],
      ["workspace:p2", ["B".repeat(126)]],
    ]);
    expect(computeActiveRuleBudget([p1, p2, p3OnDemandOnly], exactBlocks, 100.9)).toEqual({
      activeAlwaysChars: 256,
      activeOnDemandCount: 2,
      maxTotalChars: MIN_PLUGIN_RULE_BUDGET_CHARS,
      truncatedPluginIds: [],
    });

    // Crossing the cap by 1 char marks p2 once (even with 2 overflowing blocks), skips on-demand-only p3, and marks p4.
    const overflowBlocks = new Map<string, string[]>([
      ["global:p1", ["A".repeat(128)]],
      ["workspace:p2", ["B".repeat(127), "C".repeat(20)]],
      ["global:p4", ["D".repeat(10)]],
    ]);
    expect(computeActiveRuleBudget([p1, p2, p3OnDemandOnly, p4], overflowBlocks, 256.9)).toEqual({
      activeAlwaysChars: 128 + 2 + 127 + 2 + 20 + 2 + 10,
      activeOnDemandCount: 2,
      maxTotalChars: 256,
      truncatedPluginIds: ["p2", "p4"],
    });
  });
});
