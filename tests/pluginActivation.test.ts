import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PluginService } from "../electron/plugins/PluginService";
import { LocalStore } from "../electron/store/LocalStore";
import {
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  type PluginContributions,
} from "../shared/pluginSdk";

describe("plugin command activation", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-activation-"));
  const globalPluginsDir = path.join(root, "plugins");
  const service = new PluginService(new LocalStore(path.join(root, "state.json")), { globalPluginsDir });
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
