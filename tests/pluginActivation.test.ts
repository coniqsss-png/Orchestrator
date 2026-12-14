import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PluginService } from "../electron/plugins/PluginService";
import { LocalStore } from "../electron/store/LocalStore";
import { createDefaultSlashCommands } from "../shared/types";
import {
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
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
