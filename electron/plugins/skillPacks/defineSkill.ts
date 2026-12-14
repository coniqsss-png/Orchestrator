import {
  PLUGIN_SDK_VERSION,
  type PluginManifest,
  type PluginMarketplaceFile,
} from "../../../shared/pluginSdk";

export interface BuiltinMarketplaceSeed {
  manifest: PluginManifest;
  files?: PluginMarketplaceFile[];
}

type SkillDefinition = Pick<
  PluginManifest,
  "id" | "name" | "description" | "category" | "tags" | "settingsSchema"
> & {
  skillId?: string;
  file?: string;
  rules: string[];
  commands: [trigger: string, label: string, instruction: string][];
} & (
  | { always: true; keywords?: never; aliases?: never }
  | { always?: false; keywords: string[]; aliases?: string[] }
);

// One source for menu commands, their activation bindings and the installed file.
export function defineSkill(definition: SkillDefinition): BuiltinMarketplaceSeed {
  const { rules, commands, always, keywords, aliases = [], skillId, file, ...info } = definition;
  const relativePath = file ?? `rules/${info.id}.md`;
  const slashCommands = commands.map(([trigger, label, instruction]) => ({
    trigger,
    label,
    description: instruction,
    template: instruction + "。\n",
  }));
  return {
    manifest: {
      ...info,
      sdkVersion: PLUGIN_SDK_VERSION,
      author: "Orchestrator Built-in",
      version: "1.2.0",
      contributes: {
        slashCommands,
        skills: [
          {
            id: skillId ?? `${info.id}-rules`,
            name: info.name,
            file: relativePath,
            ...(always
              ? { activation: "always" }
              : {
                  activation: "on-demand",
                  keywords,
                  slashTriggers: [...slashCommands.map((cmd) => cmd.trigger), ...aliases],
                }),
          },
        ],
      },
    },
    files: [{ relativePath, content: [`# ${info.name}`, "", ...rules].join("\n") }],
  };
}
