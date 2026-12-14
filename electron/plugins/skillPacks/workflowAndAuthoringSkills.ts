import { PLUGIN_SDK_VERSION } from "../../../shared/pluginSdk";
import type { BuiltinMarketplaceSeed } from "./types";

export const WORKFLOW_AND_AUTHORING_SKILL_SEEDS: BuiltinMarketplaceSeed[] = [
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "git-workflow-master",
      name: "Git 工作流与提交规范专家",
      version: "1.0.0",
      description:
        "助力原子化提交拆分、Worktree 并行隔离、安全冲突消解与高信噪比 PR 描述生成，严守敏感文件与非破坏性历史护栏。",
      author: "Orchestrator Built-in",
      category: "release",
      tags: ["git", "commits", "worktree", "pr", "conflict", "workflow"],
      settingsSchema: [
        {
          key: "COMMIT_CONVENTION",
          label: "提交信息规范",
          type: "select",
          description: "生成或校验 commit message 时采用的风格标准",
          defaultValue: "conventional",
          options: [
            { value: "conventional", label: "Conventional Commits (feat/fix/...)" },
            { value: "plain-zh", label: "简洁中文动词标题" },
            { value: "plain-en", label: "Concise Imperative English" },
          ],
        },
        {
          key: "PR_LANGUAGE",
          label: "PR 描述输出语言",
          type: "select",
          description: "生成 PR Summary 与审查指引的目标语言",
          defaultValue: "zh-CN",
          options: [
            { value: "zh-CN", label: "简体中文" },
            { value: "en-US", label: "English" },
            { value: "bilingual", label: "中英双语" },
          ],
        },
        {
          key: "GUARD_SENSITIVE_FILES",
          label: "强检敏感与临时文件",
          type: "boolean",
          description: "提交前自动排查 .env、密钥、usage.json、调试日志与无关未跟踪文件",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "commit-split",
            label: "工作区改动拆分为原子提交",
            description: "按职责边界将混杂改动拆成多个独立、可回滚的原子 commit 方案",
            template:
              "请查看当前 `git status` 与 `git diff`，按职责边界将改动拆分为清晰、独立的原子提交方案：\n1. 列出每个 commit 的纳入文件/代码块、建议提交信息与依赖顺序\n2. 标出不应纳入提交的临时文件、敏感文件或无关格式化噪音\n3. 在我确认前不要执行破坏性 Git 命令\n补充背景：\n",
          },
          {
            trigger: "pr-summary",
            label: "生成高信噪比 PR 说明",
            description: "基于真实 diff 与提交历史生成动机、改动要点、风险面与验证记录",
            template:
              "请根据当前分支相对基线分支的真实 `git log` 与 `git diff` 生成精炼、可直接粘贴的 PR 描述：\n- **背景与目标（Why）**\n- **核心变更（What，按模块归类）**\n- **风险与兼容性说明**\n- **实测验证结果（附实际跑过的命令）**\n目标基线分支（默认 main）：\n",
          },
          {
            trigger: "conflict-resolve",
            label: "安全合并冲突分析与消解",
            description: "逐块比对双方提交意图与不变量，无损合并且验证构建测试通过",
            template:
              "请帮我安全分析并解决当前 Git 合并/变基冲突：\n1. 逐文件解读 `ours` 与 `theirs` 各自的修改动机（严禁盲目覆盖）\n2. 给出保留双方有效语义的融合修改\n3. 核查零残留冲突标记并运行 typecheck / build / 相关测试确认无回归\n补充说明：\n",
          },
        ],
        skills: [
          {
            id: "git-workflow-master-rules",
            name: "原子提交、Worktree 与冲突安全准则",
            description: "精准暂存、敏感文件拦截、Worktree 隔离与四步安全解冲突规范",
            file: "rules/git-workflow-master.md",
            activation: "on-demand",
            keywords: [
              "git",
              "rebase",
              "cherry-pick",
              "worktree",
              "merge conflict",
              "pull request",
              "提交拆分",
              "合并冲突",
              "原子提交",
              "提交信息",
            ],
            slashTriggers: ["commit-split", "pr-summary", "conflict-resolve"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/git-workflow-master.md",
        content: [
          "# Git 工作流与提交安全准则",
          "",
          "## 1. 原子提交与精准暂存",
          "- **单一职责提交**：一个 commit 只承载一类明确意图（如结构重构、功能新增、缺陷修复或测试补充），保持每个提交自身可编译、可独立 `git revert` 且利于 `git bisect`。",
          "- **禁止盲目全量暂存**：优先按具体文件路径或 `git add -p` 精准暂存，提交前必看 `git status` 与 `git diff --staged`，杜绝混入无关文件或调试语句。",
          "- 按「提交信息规范」撰写标题：清晰交代 scope、改动意图与关键权衡，避免 `update` / `fix bug` / `wip` 等低信息标题。",
          "",
          "## 2. 敏感文件与非破坏性历史护栏",
          "- 开启「强检敏感与临时文件」时，严禁暂存或提交 `.env*`、私钥/凭证、`usage.json`、`.DS_Store`、临时截图/日志与构建产物目录。",
          "- **安全底线**：未经用户明确授权，绝不执行 `git push --force`、`git reset --hard`、`git clean -fd` 或丢弃用户未提交改动的 `git checkout -- <file>`；不改写已推送到公共主分支的提交历史。",
          "",
          "## 3. Worktree 并行隔离习惯",
          "- 需要同时处理热修、代码评审或长周期功能时，优先使用独立 `git worktree` 隔离工作目录与依赖状态，减少反复 `git stash` 带来的上下文混乱与合并意外。",
          "",
          "## 4. 四步安全解冲突清单",
          "1. **先读意图再动手**：结合 `git log --merge -p` 理解 `ours` 与 `theirs` 各自的业务目标，严禁机械整块二选一导致一方修复被静默回退。",
          "2. **保护共享不变量**：重点核对类型定义、导出列表、测试计数、并发锁与安全校验是否需双方并存。",
          "3. **扫描冲突残留**：全仓确认不存在 `<<<<<<<`、`=======`、`>>>>>>>` 冲突标记。",
          "4. **全量验证闭环**：解决冲突后重跑类型检查、构建与受影响测试再提交。",
          "",
          "## 5. 工作流策略确认",
          "- 遇到合并方式（merge vs rebase vs squash）或提交拆分粒度存在多种合理选择时，优先使用 `ask-user` 提问卡片让用户确认后再执行。",
        ].join("\n"),
      },
    ],
  },
  {
    manifest: {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "skill-plugin-author",
      name: "Orchestrator Skill 与插件编写助手",
      version: "1.0.0",
      description:
        "先用交互式 ask-user 卡片访谈团队工作流痛点，再一键生成严格符合 Orchestrator Plugin SDK v1.0 的清单与高质量 rules/*.md 技能包。",
      author: "Orchestrator Built-in",
      category: "workflow",
      tags: ["orchestrator", "skill", "plugin-sdk", "authoring", "ask-user", "manifest"],
      settingsSchema: [
        {
          key: "DEFAULT_INSTALL_SCOPE",
          label: "默认插件落地范围",
          type: "select",
          description: "新建 Skill/插件时默认建议写入的工作区或全局目录",
          defaultValue: "workspace",
          options: [
            { value: "workspace", label: "当前工作区 (.orchestrator/plugins/)" },
            { value: "global", label: "全局共享 (~/.orchestrator/plugins/)" },
          ],
        },
        {
          key: "RULE_STORAGE_STYLE",
          label: "规则存储形态",
          type: "select",
          description: "决定生成的技能规则采用独立 Markdown 文件还是内联文本",
          defaultValue: "file",
          options: [
            { value: "file", label: "独立 rules/*.md 文件（推荐）" },
            { value: "inline", label: "内联写入 manifest content" },
          ],
        },
        {
          key: "INTERVIEW_BEFORE_GENERATE",
          label: "生成前先卡片访谈",
          type: "boolean",
          description: "创建 Skill/插件前先用 ask-user 交互式卡片澄清需求、指令与偏好设置",
          defaultValue: true,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "create-skill",
            label: "交互式创建团队 Skill 包",
            description: "通过 ask-user 卡片访谈工作流需求，生成 orchestrator.plugin.json 与 rules/*.md",
            template:
              "我想创建一个新的 Orchestrator Skill 技能包。如果我的描述还不够完整，请先不要直接写文件，先使用 `ask-user` 交互式提问卡片提出 2–4 个关键问题（覆盖目标场景、快捷指令、可调偏好设置与落盘范围）；等我确认后，再生成严格符合 Orchestrator Plugin SDK v1.0 的 `orchestrator.plugin.json` 与高质量 `rules/*.md`：\n我的初步想法：\n",
          },
          {
            trigger: "create-plugin",
            label: "生成完整 Orchestrator 插件脚手架",
            description: "按需组合 slashCommands、skills、mcpServers 与 agentAdapters 的 SDK v1.0 插件",
            template:
              "请帮我设计并生成一套完整的 Orchestrator 插件脚手架（严格符合 Plugin SDK v1.0）。先确认需要的扩展点组合（slashCommands / skills / mcpServers / agentAdapters）与设置项，必要时使用 `ask-user` 卡片向我确认，再输出合法的目录结构、`orchestrator.plugin.json` 与配套规则文件：\n插件需求：\n",
          },
          {
            trigger: "audit-plugin",
            label: "核检插件清单与规则质量",
            description: "对照 Plugin SDK v1.0 逐项校验 Schema 约束、安全边界、触发词冲突与规则精炼度",
            template:
              "请对照 Orchestrator Plugin SDK v1.0 规范审计以下插件目录或 `orchestrator.plugin.json`：\n1. 校验字段正则、SemVer、category 枚举、字符上限与相对路径安全性\n2. 排查密钥硬编码（严禁 secret defaultValue 与 mcpServers.env）、触发词重名与软链接风险\n3. 评估 `rules/*.md` 信息密度与 6,000 字符总注入预算适配度，给出具体优化建议\n审计对象：\n",
          },
        ],
        skills: [
          {
            id: "skill-plugin-author-guide",
            name: "Orchestrator Skill 与 SDK v1.0 创作指南",
            description: "融合 ask-user 访谈流程、Plugin SDK v1.0 全部 Schema 约束与高信噪比规则编写标准",
            file: "rules/skill-plugin-author.md",
            activation: "on-demand",
            keywords: [
              "orchestrator.plugin.json",
              "plugin sdk",
              "skill pack",
              "slashcommands",
              "settingsschema",
              "编写插件",
              "自定义技能",
              "技能包",
              "插件清单",
              "创建技能",
            ],
            slashTriggers: ["create-skill", "create-plugin", "audit-plugin"],
          },
        ],
      },
    },
    files: [
      {
        relativePath: "rules/skill-plugin-author.md",
        content: [
          "# Orchestrator Skill 与插件编写指南（SDK v1.0）",
          "",
          "## 1. 先访谈再生成（`ask-user` 卡片协议）",
          "- 当用户希望创建自定义 Skill 或插件且细节尚不完整（开启「生成前先卡片访谈」）时，先输出 1 张 2–4 题的 `ask-user` 合法 JSON 代码块，聚焦澄清：",
          "  1. 核心适用场景与要防住的反模式（如审查规范、框架落地、测试、发布或内部 API 约定）；",
          "  2. 需要的扩展能力（仅 `skills`、附带 `slashCommands`、非密钥偏好 `settingsSchema`、或 `mcpServers`）；",
          "  3. 落地位置（工作区 `.orchestrator/plugins/<id>/` 供团队共享，或全局 `~/.orchestrator/plugins/<id>/`）。",
          "- 卡片字段严格遵循：`title`、`subtitle`、`submitLabel`、`questions[]`（每题含 `id`、`question`、`multiSelect`、`allowCustom: true`、`options[]`，为最稳妥选项标 `\"recommended\": true`）。",
          "",
          "## 2. `orchestrator.plugin.json` SDK v1.0 强校验契约",
          "- **顶层必填**：`sdkVersion: \"1.0\"`、`id`（`^[a-z0-9][a-z0-9._-]{1,63}$`，禁含 `..` 及 `__proto__/constructor/prototype`）、`name`（<=80）、`version`（有效 SemVer 如 `1.0.0`）、`description`（<=400）、`contributes`（至少含 1 项扩展）。",
          "- **分类与标签**：`category` 仅限 `workflow | review | architecture | release | mcp | adapter | utility`；`tags` 最多 12 个（每个 <=32 字符）。",
          "- **`slashCommands`**（<=32 项）：`trigger` 匹配 `^[a-z0-9][a-z0-9_-]{0,63}$`（不带前导 `/`），避免与内置指令（`review/compare/fix/diff/mindmap/flow/plan-map/compact`）及既有市场指令冲突；`template` <=8000 字符。",
          "- **`skills`**（<=24 项）：`id` 匹配 `^[a-z0-9][a-z0-9_-]{0,63}$`；推荐 `file: \"rules/<slug>.md\"`（仅限安全相对 `.md`/`.txt` 路径，严禁 `..`、反斜杠、绝对路径或符号链接）。",
          "- **`settingsSchema`**（<=24 项）：`type` 仅限 `string | secret | boolean | number | select`；`key` 匹配 `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`；`select` 必含非空 `options` 且 `defaultValue` 匹配其一；**严禁**给 `secret` 设 `defaultValue`，严禁在 `mcpServers` 写 `env`（只能声明 `envKeys`）。",
          "- **URL 安全**：`homepage`、`mcpServers.url`、`agentAdapters.endpoint` 只允许 `https://` 或 loopback `http://127.0.0.1` / `localhost`（禁含账密）。",
          "",
          "## 3. 高信噪比 `rules/*.md` 写作标准",
          "- **预算友好**：由于活跃插件规则共享默认 6,000 字符总注入上限，单份 `rules/*.md` 建议精炼在 **800–2,200 字符**，避免长篇空话挤占其他技能预算。",
          "- **拒绝正确废话**：把抽象口号改写成可核查清单、具体反模式、触发条件与输出结构；将可变团队偏好抽成非密钥 `settingsSchema`，并在规则正文说明对应开关/枚举如何调整 AI 行为。",
          "- **交付自检**：生成后逐项复核 JSON 合法性、引用的 `rules/*.md` 实际存在，并告知用户如何通过「插件库 -> 导入本地目录」或在 `.orchestrator/plugins/<id>/` 刷新加载。",
        ].join("\n"),
      },
    ],
  },
];
