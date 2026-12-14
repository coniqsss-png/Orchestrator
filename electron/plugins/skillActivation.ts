import type { InstalledPluginRecord, PluginRuleBudget } from "../../shared/pluginSdk";
import { createDefaultSlashCommands, type SlashCommand } from "../../shared/types";

export const MIN_PLUGIN_RULE_BUDGET_CHARS = 256;

export interface FormattedSkillBlock {
  header: string;
  body: string;
}

export interface SelectedSkillCommand {
  order: number;
  owner?: string;
}

export interface ParsedSkillPrompt {
  commands: Map<string, SelectedSkillCommand>;
  keywordText: string;
}

const DEFAULT_SLASH_COMMANDS = createDefaultSlashCommands();

// Match a direct exclusion and at most one preceding list item. Stop at a
// clause break so "别动状态机和单元测试，检查日志脱敏" still activates the last skill.
const ZH_ACTION = "(?:改动?|修改|更改|动|碰|调整|重构|添加|新增|补充?|写|跑|做|运行|执行|调用|使用|用)";
const EXCLUDE_ZH = new RegExp(
  // A bare 别 in the middle of a word (e.g. 识别状态机) is not a negative.
  `(?:(?:不要|勿|无需|无须|不需要|不用|不必) *${ZH_ACTION}?|别 *${ZH_ACTION}|(?:^|[ ，。；请也先但])别) *` +
  "(?:当前|已有|现有|原有|这个)?的? *(?:/?[\u4e00-\u9fffa-z0-9_-]{1,12} *(?:和|或|与|、) *)?$",
);
const EXCLUDE_EN = new RegExp(
  "\\b(?:(?:do not|don['’]t|never|no need to) (?:touch|change|edit|modify|update|refactor|add|write|run|use|invoke|do)|no need for) " +
  "(?:(?:/?[a-z0-9_-]+ ){1,4}(?:and|or) )?(?:(?:the|any|our|this|current|existing) ){0,2}$",
);

// Use the same formatting for the budget preview and the actual prompt. A
// single-skill plugin often repeats its name in the manifest and file heading.
export function formatSkillBlock(
  pluginName: string,
  skillName: string,
  body: string,
): FormattedSkillBlock {
  const title = pluginName === skillName ? pluginName : `${pluginName} · ${skillName}`;
  const heading = `# ${skillName}\n\n`;
  return {
    header: `[Plugin: ${title}]`,
    body: body.startsWith(heading) ? body.slice(heading.length) : body,
  };
}

// Composer inserts a single template at the start of the prompt. Compare the
// complete text, including repeated @model placeholders, never just its title.
export function expandedTemplateLength(prompt: string, rawTemplate: string): number {
  const template = rawTemplate.trim().toLowerCase().replace(/\s+/g, " ");
  if (prompt.startsWith(template)) {
    // A short custom template such as "test" must not match "testing".
    if (/[a-z0-9_]$/.test(template) && /[a-z0-9_]/.test(prompt[template.length] ?? "")) return 0;
    return template.length;
  }
  if (!template.includes("{{") || !prompt.includes("@")) return 0;

  // Use literal delimiters, avoiding a backtracking regex built from plugin data.
  const parts = template.split(/(\{\{(?:first|second)\}\})/);
  if (!prompt.startsWith(parts[0]) || parts.length === 1) return 0;
  // An arbitrary @mention is insufficient evidence for a placeholder-only template.
  if (!parts.some((part, index) => index % 2 === 0 && part.trim())) return 0;
  const handles = new Map<string, string>();
  let offset = parts[0].length;
  for (let i = 1; i < parts.length; i += 2) {
    if (prompt[offset] !== "@") return 0;
    const next = parts[i + 1];
    const delimiter = next || (i + 2 < parts.length ? "@" : " ");
    let end = prompt.indexOf(delimiter, offset + 1);
    if (end < 0) {
      if (next || i + 2 < parts.length) return 0;
      end = prompt.length;
    }
    const handle = prompt.slice(offset + 1, end);
    if (!handle || /[\s@]/.test(handle)) return 0;
    const previous = handles.get(parts[i]);
    if (previous && previous !== handle) return 0;
    handles.set(parts[i], handle);
    offset = end + next.length;
  }
  return offset;
}

export function isExcluded(text: string, offset: number): boolean {
  const before = text.slice(Math.max(0, offset - 64), offset).replace(/["'“‘「*`]+$/, "");
  return EXCLUDE_ZH.test(before) || EXCLUDE_EN.test(before);
}

export function parseSkillPrompt(
  active: readonly InstalledPluginRecord[],
  hostCommands: readonly SlashCommand[],
  promptText?: string,
): ParsedSkillPrompt {
  const commands = new Map<string, SelectedSkillCommand>();
  const prompt = promptText?.trim().toLowerCase().replace(/\s+/g, " ");
  if (!prompt) return { commands, keywordText: "" };

  const known = new Set<string>();
  const overrides = new Set<string>();
  let expanded: { trigger: string; owner?: string } | undefined;
  let prefixLength = 0;
  // Composer lists saved commands before plugin commands. A user can edit a
  // built-in in place, retaining its id and builtin flag but changing its intent.
  for (const cmd of hostCommands) {
    const trigger = cmd.trigger.trim().replace(/^\/+/, "").toLowerCase();
    known.add(trigger);
    const original = DEFAULT_SLASH_COMMANDS.find((item) => item.trigger === trigger);
    if (!cmd.builtin || original?.id !== cmd.id || original.template.trim() !== cmd.template.trim()) {
      overrides.add(trigger);
    }
    const length = expandedTemplateLength(prompt, cmd.template);
    if (length > prefixLength) {
      expanded = { trigger };
      prefixLength = length;
    }
  }
  const menuTriggers = new Set(known);
  for (const { manifest } of active) {
    for (const { trigger, template } of manifest.contributes.slashCommands ?? []) {
      if (menuTriggers.has(trigger)) continue;
      menuTriggers.add(trigger);
      known.add(trigger);
      const length = expandedTemplateLength(prompt, template);
      if (length > prefixLength) {
        expanded = { trigger, owner: manifest.id };
        prefixLength = length;
      }
    }
    // Older plugins may bind /aliases without contributing a menu command.
    for (const skill of manifest.contributes.skills ?? []) {
      for (const trigger of skill.slashTriggers ?? []) known.add(trigger);
    }
  }

  // Host commands can bind skills via slashTriggers, without a second menu entry.
  // A personal command masks its template and suppresses same-name bindings.
  if (expanded && !overrides.has(expanded.trigger)) {
    commands.set(expanded.trigger, { order: 0, owner: expanded.owner });
  }
  // Ignore command examples, but keep diagnostic text inside code blocks.
  const slash = /(^|[^a-z0-9_./:-])\/([a-z0-9][a-z0-9_-]{0,63})(?=$|[^a-z0-9_/-])/g;
  const input = prompt.slice(prefixLength);
  const documenting = /\breadme\b|文档|示例|使用说明/.test(input);
  const userText = input.replace(/```.*?```|~~~.*?~~~|`[^`]+`/g, (code) => {
    if (/^`[^`]+ --(?:version|help)`$/.test(code)) return " ";
    if (documenting && /^`[\w.-]+ [^`]+`$/.test(code)) return " ";
    return code.replace(slash, "$1 ");
  });
  // Neither the slug of a selected command nor a negated one is a keyword.
  const keywordText = userText.replace(
    slash,
    (match, before: string, trigger: string, offset: number) => {
      if (!known.has(trigger)) return match;
      if (!overrides.has(trigger) && !isExcluded(userText, offset + before.length)) {
        commands.set(trigger, { order: commands.get(trigger)?.order ?? commands.size });
      }
      return before + " ";
    },
  );
  return { commands, keywordText };
}

export function promptMatchesKeyword(promptLower: string, rawKeyword: string): boolean {
  const kw = rawKeyword.trim().toLowerCase();
  if (!kw) return false;
  for (let i = promptLower.indexOf(kw); i >= 0; i = promptLower.indexOf(kw, i + 1)) {
    const left = promptLower[i - 1] ?? "";
    const right = promptLower[i + kw.length] ?? "";
    // A directory or file in a compiler location (src/i18n/index.ts) isn't a request.
    if (/[\\/]/.test(left) && /[\\/.]/.test(right)) continue;
    // Keep ASCII identifier boundaries while allowing mixed Chinese and English.
    if (/^[a-z0-9]/.test(kw) && /[a-z0-9_]/.test(left)) continue;
    if (/[a-z0-9]$/.test(kw) && /[a-z0-9_]/.test(right)) continue;
    // A version lookup ends at the version token. Keep "Playwright 版本兼容问题".
    if (/^[a-z0-9_.-]+$/.test(kw) &&
        /^ *(?:版本号?|--version|version)[?？。.!]*$/.test(promptLower.slice(i + kw.length))) continue;
    if (!isExcluded(promptLower, i)) return true;
  }
  return false;
}

export function computeActiveRuleBudget(
  active: readonly InstalledPluginRecord[],
  alwaysRuleBlocksByKey: ReadonlyMap<string, readonly string[]>,
  maxTotalChars: number,
): PluginRuleBudget {
  const cap = Math.max(MIN_PLUGIN_RULE_BUDGET_CHARS, Math.floor(maxTotalChars));
  let activeAlwaysChars = 0;
  let activeOnDemandCount = 0;
  let usedChars = 0;
  let totalBlocks = 0;
  let capReached = false;
  const truncatedPluginIds: string[] = [];
  const truncatedSet = new Set<string>();

  for (const plugin of active) {
    for (const skill of plugin.manifest.contributes.skills ?? []) {
      if (skill.activation === "on-demand") {
        activeOnDemandCount += 1;
      }
    }
    const pluginKey = `${plugin.scope}:${plugin.id}`;
    const pluginBlocks = alwaysRuleBlocksByKey.get(pluginKey) ?? [];
    for (const block of pluginBlocks) {
      const sep = totalBlocks > 0 ? 2 : 0;
      activeAlwaysChars += sep + block.length;
      totalBlocks += 1;

      if (capReached) {
        if (!truncatedSet.has(plugin.id)) {
          truncatedSet.add(plugin.id);
          truncatedPluginIds.push(plugin.id);
        }
      } else if (usedChars + sep + block.length <= cap) {
        usedChars += sep + block.length;
      } else {
        capReached = true;
        usedChars = cap;
        if (!truncatedSet.has(plugin.id)) {
          truncatedSet.add(plugin.id);
          truncatedPluginIds.push(plugin.id);
        }
      }
    }
  }

  return {
    activeAlwaysChars,
    activeOnDemandCount,
    maxTotalChars: cap,
    truncatedPluginIds,
  };
}
