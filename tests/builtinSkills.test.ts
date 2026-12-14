import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { extractAskUserBlocksFromMarkdown } from "../shared/askUserBlock";
import { createDefaultSlashCommands } from "../shared/types";
import { getBuiltinMarketplaceEntries } from "../electron/plugins/builtinMarketplace";
import { PluginService } from "../electron/plugins/PluginService";
import { LocalStore } from "../electron/store/LocalStore";

const entries = getBuiltinMarketplaceEntries();
const ALWAYS_ON_CORE_PACK_IDS = new Set(["interactive-clarifier", "code-review-toolkit"]);
const SKILL_LESS_PACK_IDS = new Set<string>([
  "github-linear-mcp-starter",
  "custom-agent-adapter-template",
]);

const HAS_CJK_REGEX = /[\u4e00-\u9fff]/;
const IS_ENGLISH_KEYWORD_REGEX = /^[a-z0-9][a-z0-9 .+/#_-]*$/i;

const BANNED_OVERLY_GENERIC_KEYWORDS = new Set([
  "文件", "代码", "优化", "设计", "错误", "测试", "性能", "安全", "日志", "组件", "表单",
  "列表", "脚本", "缓存", "数据", "网络", "排查", "报错", "重构", "响应式",
  "bug", "debug", "refactor", "explain", "cache", "index", "layout", "code", "file", "error",
  "test", "design",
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
  "核对 HSTS Preload 列表",
  "看一下这个项目用的 Electron 版本",
];

describe("Built-in marketplace catalog", () => {
  it("features the clarifier first and keeps valid manifests and unique commands across the catalog and app", () => {
    expect(entries).toHaveLength(53);
    expect(entries[0].id).toBe("interactive-clarifier");
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
    const commands = createDefaultSlashCommands();
    const claimed = new Set([
      "compact",
      ...commands.map((c) => c.trigger.replace(/^\/+/, "").toLowerCase()),
    ]);
    for (const { id, name, version, description, category, source, manifest } of entries) {
      expect(source, id).toBe("builtin");
      expect(manifest, id).toMatchObject({
        id, name, version, description, category, sdkVersion: PLUGIN_SDK_VERSION,
      });
      const validation = validatePluginManifest(manifest);
      expect(validation.ok, validation.ok ? id : id + ": " + validation.errors.join(", ")).toBe(true);
      const slashCommands = manifest.contributes.slashCommands ?? [];
      expect(slashCommands.length, id).toBeGreaterThan(0);
      for (const { trigger } of slashCommands) {
        expect(trigger, id).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
        expect(claimed.has(trigger), id + " duplicates /" + trigger).toBe(false);
        claimed.add(trigger);
      }
    }
  });

  it("bundles safe, non-empty rule files within SDK bounds", () => {
    for (const { id, files = [], manifest } of entries) {
      expect(files.length, id).toBeLessThanOrEqual(MAX_MARKETPLACE_FILES_PER_PLUGIN);
      const paths = new Set<string>();
      let totalChars = 0;
      for (const { relativePath, content } of files) {
        const key = relativePath.toLowerCase();
        expect(isSafeRelativePluginPath(relativePath, [".md", ".txt", ".json"]), id).toBe(true);
        expect(key, id).not.toBe(PLUGIN_MANIFEST_FILENAME.toLowerCase());
        expect(paths.has(key), id + " duplicates " + relativePath).toBe(false);
        paths.add(key);
        expect(content.trim().length, id).toBeGreaterThan(0);
        expect(content.length, id).toBeLessThanOrEqual(MAX_MARKETPLACE_FILE_CHARS);
        totalChars += content.length;
      }
      expect(totalChars, id).toBeLessThanOrEqual(MAX_MARKETPLACE_TOTAL_FILES_CHARS);

      for (const skill of manifest.contributes.skills ?? []) {
        if (!skill.file) continue;
        expect(skill.file, id).toMatch(/^rules\/[a-z0-9][a-z0-9_-]*\.md$/);
        const file = files.find((f) => f.relativePath === skill.file);
        expect(file?.content, id + " → " + skill.file).toMatch(/^# .+/m);
      }
    }
  });

  it("validates setting defaults and uses only declared MCP environment keys", () => {
    for (const { id, manifest } of entries) {
      const seenKeys = new Set<string>();
      for (const { key, type, defaultValue, options = [] } of manifest.settingsSchema ?? []) {
        const field = id + "." + key;
        expect(FORBIDDEN_PLUGIN_OBJECT_KEYS.has(key), field).toBe(false);
        expect(seenKeys.has(key), field).toBe(false);
        seenKeys.add(key);
        if (type === "secret") {
          expect(defaultValue, field).toBeUndefined();
          expect(SKILL_LESS_PACK_IDS.has(id), field).toBe(true);
        } else if (type === "select") {
          const values = options.map((opt) => opt.value);
          expect(values.length, field).toBeGreaterThan(0);
          expect(new Set(values).size, field).toBe(values.length);
          for (const opt of options) {
            expect(opt.label.trim(), field).not.toBe("");
            expect(opt.value.trim(), field).not.toBe("");
          }
          if (defaultValue !== undefined) expect(values, field).toContain(defaultValue);
        } else if (defaultValue !== undefined) {
          expect(typeof defaultValue, field).toBe(type);
          if (type === "number") expect(Number.isFinite(defaultValue), field).toBe(true);
        }
      }
      for (const server of manifest.contributes.mcpServers ?? []) {
        expect(server, id).not.toHaveProperty("env");
        for (const key of server.envKeys ?? []) {
          expect(seenKeys.has(key), id + " → " + key).toBe(true);
        }
      }
    }
  });

  it("reserves always-on rules for the core and binds each specialist to its own bilingual keywords and commands", () => {
    const owners = new Map<string, string>();
    for (const { id, manifest } of entries) {
      const { skills = [], slashCommands = [] } = manifest.contributes;
      if (SKILL_LESS_PACK_IDS.has(id)) {
        expect(skills, id).toEqual([]);
        continue;
      }
      expect(skills.length, id).toBeGreaterThan(0);
      for (const skill of skills) {
        if (ALWAYS_ON_CORE_PACK_IDS.has(id)) {
          expect(skill.activation, id).toBe("always");
          continue;
        }

        expect(skill.activation, id).toBe("on-demand");
        expect(skill.slashTriggers, id).toEqual(slashCommands.map((cmd) => cmd.trigger));
        const keywords = skill.keywords ?? [];
        expect(keywords.length, id).toBeLessThanOrEqual(MAX_PLUGIN_SKILL_KEYWORDS);
        expect(keywords.some((kw) => HAS_CJK_REGEX.test(kw)), id).toBe(true);
        expect(keywords.some((kw) => IS_ENGLISH_KEYWORD_REGEX.test(kw)), id).toBe(true);
        for (const kw of keywords) {
          const normalized = kw.trim().toLowerCase();
          expect(normalized.length, id).toBeGreaterThan(0);
          expect(kw.length, id).toBeLessThanOrEqual(MAX_PLUGIN_SKILL_KEYWORD_CHARS);
          expect(BANNED_OVERLY_GENERIC_KEYWORDS.has(normalized), id + " → " + kw).toBe(false);
          expect(owners.get(normalized), id + " → " + kw).toBeUndefined();
          owners.set(normalized, id);
        }
      }
    }
  });

  it("keeps the catalog rows and command lists in sync with the marketplace in both directions", () => {
    const doc = fs.readFileSync(new URL("../docs/skills-catalog.md", import.meta.url), "utf8");
    const rows = new Map<string, string>();
    for (const line of doc.split(/\r?\n/)) {
      const id = line.match(/^\|\s*`([a-z0-9._-]+)`\s*\|/)?.[1];
      if (!id) continue;
      expect(rows.has(id), "duplicate catalog row for " + id).toBe(false);
      rows.set(id, line);
    }

    expect([...rows.keys()].sort()).toEqual(entries.map((e) => e.id).sort());
    for (const { id, name, manifest } of entries) {
      const row = rows.get(id)!;
      expect(row, id).toContain(name);
      const documented = [...row.matchAll(/`\/([a-z0-9_-]+)`/g)].map((m) => m[1]);
      const commands = manifest.contributes.slashCommands ?? [];
      expect(documented.sort(), id).toEqual(commands.map((cmd) => cmd.trigger).sort());
    }
  });
});

describe("Built-in skills installed together", () => {
  let root: string;
  let service: PluginService;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-builtin-skills-"));
    const globalPluginsDir = path.join(root, "plugins");
    service = new PluginService(new LocalStore(path.join(root, "state.json")), { globalPluginsDir });
    for (const entry of entries) {
      const installed = service.installMarketplacePlugin(entry.id, "global");
      expect(installed.ok, installed.error ?? entry.id).toBe(true);
      expect(installed.plugin?.id).toBe(entry.id);
      expect(installed.snapshot.loadErrors).toEqual([]);
      for (const file of entry.files ?? []) {
        const filePath = path.join(globalPluginsDir, entry.id, file.relativePath);
        expect(fs.readFileSync(filePath, "utf8")).toBe(file.content);
      }
    }
  }, 30_000);

  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("exposes every command and accounts for all installed rules within the idle budget", () => {
    const { activeSlashCommands, ruleBudget } = service.getSnapshot();
    const commands = entries.flatMap((entry) => entry.manifest.contributes.slashCommands ?? []);
    expect(activeSlashCommands.map((cmd) => cmd.trigger).sort()).toEqual(
      commands.map((cmd) => cmd.trigger).sort(),
    );
    const idle = service.resolveActiveRules();
    expect(ruleBudget?.activeAlwaysChars).toBe(idle.text.length);
    expect(idle.text.length).toBeGreaterThan(0);
    expect(idle.text.length).toBeLessThanOrEqual(600);
    expect(ruleBudget?.truncatedPluginIds).toEqual([]);
    const skills = entries.flatMap((entry) => entry.manifest.contributes.skills ?? []);
    const onDemand = skills.filter((s) => s.activation === "on-demand");
    expect(ruleBudget?.activeOnDemandCount).toBe(onDemand.length);
    expect(extractAskUserBlocksFromMarkdown(idle.text).length).toBeGreaterThan(0);
  });

  it("only injects the core rules on everyday prompts and no rules on an idle resumed turn", () => {
    const idle = service.getActiveRuleBlocks();
    for (const promptText of EVERYDAY_GENERIC_PROMPTS) {
      const resolved = service.resolveActiveRules({ promptText });
      expect(new Set(resolved.activatedSkills.map((s) => s.pluginId)), promptText).toEqual(
        ALWAYS_ON_CORE_PACK_IDS,
      );
      expect(resolved.text, promptText).toBe(idle);
    }
    expect(service.resolveActiveRules({ promptText: "你好", onDemandOnly: true }).text).toBe("");
  });

  it.each([
    ["帮我优化 React 渲染性能", "react-perf-specialist"],
    ["切换会话时旧请求覆盖了新消息", "concurrency-reliability-auditor"],
    ["排查子进程泄漏", "concurrency-reliability-auditor"],
    ["应用退出时有孙进程残留", "electron-desktop-guardian"],
    ["Please add a Vitest regression case", "test-craftsman"],
    ["请检查异常路径上的资源释放", "concurrency-reliability-auditor"],
    ["审核 electron-builder 的打包配置", "electron-packaging-updater"],
    ["排查中文输入法的组合态", "markdown-richtext-editor"],
    ["检查日志脱敏", "privacy-pii-compliance"],
  ])("routes an ordinary request to a single specialist — %s", (promptText, owner) => {
    const result = service.resolveActiveRules({ promptText, onDemandOnly: true });
    expect(result.activatedSkills).toMatchObject([{ pluginId: owner, matchedBy: "keyword" }]);
  });

  it("activates only the requested specialist for every raw and expanded command without truncation", () => {
    for (const { id, manifest } of entries) {
      const skills = manifest.contributes.skills ?? [];
      for (const { trigger, template } of manifest.contributes.slashCommands ?? []) {
        const command = "/" + trigger;
        const expanded = template.replaceAll("{{first}}", "@alpha").replaceAll("{{second}}", "@beta");
        const expected = skills
          .filter((s) => s.activation === "on-demand" && s.slashTriggers?.includes(trigger))
          .map((s) => [id, s.id, "slash", command]);
        for (const prefix of [command, expanded]) {
          const context = id + " " + command + (prefix === command ? " raw" : " expanded");
          const resolved = service.resolveActiveRules({ promptText: prefix + " 目标模块" });
          expect(resolved.truncatedPluginIds, context).toEqual([]);
          const actual = resolved.activatedSkills
            .filter((s) => s.activation === "on-demand")
            .map((s) => [s.pluginId, s.skillId, s.matchedBy, s.matchedToken]);
          expect(actual, context).toEqual(expected);
          if (!expected.length) continue;
          for (const field of manifest.settingsSchema ?? []) {
            if (field.defaultValue !== undefined) {
              expect(resolved.text, context).toContain(`- ${field.label}:`);
            }
          }
        }
      }
    }
  }, 20_000);

  it("resolves each declared keyword to its owner without also activating an unrelated pack", () => {
    for (const { id, manifest } of entries) {
      for (const skill of manifest.contributes.skills ?? []) {
        if (skill.activation !== "on-demand") continue;
        for (const keyword of skill.keywords ?? []) {
          const resolved = service.resolveActiveRules({ promptText: keyword, onDemandOnly: true });
          expect(resolved.truncatedPluginIds, keyword).toEqual([]);
          expect(resolved.activatedSkills, keyword).toMatchObject([
            { pluginId: id, skillId: skill.id, matchedBy: "keyword" },
          ]);
          expect(resolved.text, keyword).toContain(`[Plugin: ${manifest.name}]`);
          expect(resolved.text, keyword).not.toContain(`# ${manifest.name}\n`);
        }
      }
    }
  }, 20_000);
});

it("installs and removes every built-in in isolation without leaving rules or commands behind", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-isolated-skill-"));
  const globalPluginsDir = path.join(root, "plugins");
  const service = new PluginService(new LocalStore(path.join(root, "state.json")), { globalPluginsDir });
  try {
    for (const { id, manifest } of entries) {
      expect(service.installMarketplacePlugin(id, "global").ok, id).toBe(true);
      const commands = manifest.contributes.slashCommands ?? [];
      expect(service.getActiveSlashCommands().map((cmd) => cmd.trigger)).toEqual(
        commands.map((cmd) => cmd.trigger),
      );
      if (!ALWAYS_ON_CORE_PACK_IDS.has(id)) {
        expect(service.getActiveRuleBlocks(undefined, undefined, { promptText: "你好" }), id).toBe("");
      }
      const promptText = "/" + commands[0].trigger;
      const active = service.resolveActiveRules({ promptText });
      expect(active.activatedSkills.map((s) => s.skillId), id).toEqual(
        (manifest.contributes.skills ?? []).map((s) => s.id),
      );
      const removed = service.uninstallPlugin(id, "global");
      expect(removed.ok, id).toBe(true);
      expect(removed.snapshot.installed).toEqual([]);
      expect(removed.snapshot.activeSlashCommands).toEqual([]);
      expect(service.getActiveRuleBlocks()).toBe("");
      expect(fs.existsSync(path.join(globalPluginsDir, id))).toBe(false);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
