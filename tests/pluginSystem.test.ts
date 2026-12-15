import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPluginManifestTemplate,
  isLoopbackPluginUrl,
  isSafePluginUrl,
  isSafeRelativePluginPath,
  MAX_REMOTE_REGISTRY_BYTES,
  parseRemoteRegistryPayload,
  PLUGIN_MANIFEST_FILENAME,
  PLUGIN_SDK_VERSION,
  validatePluginManifest,
  type ExternalPluginAdapterBridge,
  type ExternalPluginAdapterEvent,
  type ExternalPluginHostContext,
  type PluginManifest,
} from "../shared/pluginSdk";
import type { AgentId } from "../shared/types";
import { AgentOrchestrator } from "../electron/agents/registry";
import { getBuiltinMarketplaceEntries } from "../electron/plugins/builtinMarketplace";
import {
  copyImportedFileBounded,
  MAX_PLUGIN_REGISTRIES,
  MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS,
  PluginService,
} from "../electron/plugins/PluginService";
import { extractMarketplacePreview } from "../src/lib/pluginUi";
import { isAuthorizedWorkspaceDirectory } from "../electron/security/workspaceAccess";
import { LocalStore } from "../electron/store/LocalStore";

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writePluginDir(
  parentDir: string,
  folderName: string,
  manifest: Record<string, unknown>,
  extraFiles?: Record<string, string>,
): string {
  const dir = path.join(parentDir, folderName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, PLUGIN_MANIFEST_FILENAME),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  if (extraFiles) {
    for (const [relPath, content] of Object.entries(extraFiles)) {
      const fullPath = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }
  }
  return dir;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
        if (typeof srv.closeAllConnections === "function") {
          srv.closeAllConnections();
        }
      });
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Plugin SDK manifest & URL validation", () => {
  it("validates the built-in manifest template and all curated marketplace entries across all 4 extension points", () => {
    const templateParsed = JSON.parse(createPluginManifestTemplate());
    const templateResult = validatePluginManifest(templateParsed);
    expect(templateResult.ok).toBe(true);

    const entries = getBuiltinMarketplaceEntries();
    const coveredExtensions = new Set<string>();
    for (const entry of entries) {
      const res = validatePluginManifest(entry.manifest);
      expect(res.ok).toBe(true);
      for (const ext of entry.extensionPoints) {
        coveredExtensions.add(ext);
      }
    }
    expect(coveredExtensions).toEqual(
      new Set(["slashCommands", "skills", "mcpServers", "agentAdapters"]),
    );
  });

  it("rejects malformed manifests, path traversal, hardcoded MCP secrets, secret defaults, and unsafe URLs", () => {
    expect(validatePluginManifest(null).ok).toBe(false);
    expect(validatePluginManifest({ sdkVersion: "2.0" }).ok).toBe(false);

    // Invalid id, bad semver, path traversal in skill file, hardcoded mcp env, unsafe http url
    const badManifest = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "../Evil Plugin",
      name: "Bad",
      version: "not-semver",
      description: "bad manifest",
      homepage: "http://evil.example.com",
      settingsSchema: [
        {
          key: "API_KEY",
          label: "API Key",
          type: "secret",
          defaultValue: "hardcoded-secret",
        },
      ],
      contributes: {
        skills: [
          { id: "s1", name: "Traversal", file: "../../etc/passwd" },
          { id: "s2", name: "Script", file: "rules/run.sh" },
        ],
        mcpServers: [
          {
            id: "bad-mcp",
            name: "Bad MCP",
            transport: "http",
            url: "http://remote-insecure.example.com/mcp",
            env: { SECRET: "leaked" },
          },
        ],
        agentAdapters: [
          {
            id: "bad-adapter",
            name: "Bad Adapter",
            protocol: "http-bridge",
            endpoint: "file:///etc/passwd",
            entry: "../escape.js",
          },
        ],
      },
    };

    const res = validatePluginManifest(badManifest);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("id"))).toBe(true);
      expect(res.errors.some((e) => e.includes("version"))).toBe(true);
      expect(res.errors.some((e) => e.includes("homepage"))).toBe(true);
      expect(res.errors.some((e) => e.includes("defaultValue"))).toBe(true);
      expect(res.errors.some((e) => e.includes(".file"))).toBe(true);
      expect(res.errors.some((e) => e.includes(".env is forbidden"))).toBe(true);
      expect(res.errors.some((e) => e.includes(".endpoint"))).toBe(true);
      expect(res.errors.some((e) => e.includes(".entry"))).toBe(true);
    }

    expect(isSafeRelativePluginPath("rules/guide.md", [".md", ".txt"])).toBe(true);
    expect(isSafeRelativePluginPath("../rules/guide.md", [".md", ".txt"])).toBe(false);
    expect(isSafeRelativePluginPath("/etc/passwd", [".md", ".txt"])).toBe(false);
    expect(isSafeRelativePluginPath("rules\\guide.md", [".md", ".txt"])).toBe(false);

    expect(isSafePluginUrl("https://plugins.example.com/registry.json")).toBe(true);
    expect(isSafePluginUrl("http://127.0.0.1:4310/registry.json")).toBe(true);
    expect(isSafePluginUrl("http://localhost:4310/registry.json")).toBe(true);
    expect(isSafePluginUrl("http://example.com/registry.json")).toBe(false);
    expect(isSafePluginUrl("https://user:pass@example.com/registry.json")).toBe(false);
    expect(isSafePluginUrl("file:///etc/passwd")).toBe(false);
  });

  it("validates remote registry payloads strictly and rejects invalid envelopes", () => {
    expect(parseRemoteRegistryPayload("not-object", { id: "r1", name: "R1" }).ok).toBe(false);
    expect(
      parseRemoteRegistryPayload({ sdkVersion: "9.9", plugins: [] }, { id: "r1", name: "R1" }).ok,
    ).toBe(false);
    expect(
      parseRemoteRegistryPayload(
        { sdkVersion: PLUGIN_SDK_VERSION, plugins: [{ invalid: true }] },
        { id: "r1", name: "R1" },
      ).ok,
    ).toBe(false);
  });

  it("blocks prototype keys across all contribution slugs, validates select defaultValue, and blocks IPv6 transition/reserved SSRF ranges (B38)", () => {
    const res = validatePluginManifest({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "b38-sec-test",
      name: "B38 Security Test",
      version: "1.0.0",
      description: "Tests slug prototype guards and select defaults.",
      settingsSchema: [
        {
          key: "MODE",
          label: "Mode",
          type: "select",
          defaultValue: "undeclared-option",
          options: [
            { value: "fast", label: "Fast" },
            { value: "safe", label: "Safe" },
          ],
        },
      ],
      contributes: {
        slashCommands: [
          { trigger: "constructor", label: "Bad Cmd", description: "", template: "run" },
        ],
        skills: [
          {
            id: "prototype",
            name: "Bad Skill",
            content: "Rule",
            activation: "on-demand",
            slashTriggers: ["constructor"],
          },
        ],
        mcpServers: [
          { id: "constructor", name: "Bad MCP", transport: "stdio", command: "node" },
        ],
        agentAdapters: [
          { id: "prototype", name: "Bad Adapter", protocol: "cli-ndjson", command: "node" },
        ],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes("defaultValue must match one of the declared option values"))).toBe(true);
      expect(res.errors.some((e) => e.includes("slashCommands[0].trigger"))).toBe(true);
      expect(res.errors.some((e) => e.includes("skills[0].id"))).toBe(true);
      expect(res.errors.some((e) => e.includes("skills[0].slashTriggers[0]"))).toBe(true);
      expect(res.errors.some((e) => e.includes("mcpServers[0].id"))).toBe(true);
      expect(res.errors.some((e) => e.includes("agentAdapters[0].id"))).toBe(true);
    }

    // Valid select defaultValue passes cleanly
    const validSelect = validatePluginManifest({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "b38-valid-select",
      name: "B38 Valid Select",
      version: "1.0.0",
      description: "Valid select default.",
      settingsSchema: [
        {
          key: "MODE",
          label: "Mode",
          type: "select",
          defaultValue: "safe",
          options: [
            { value: "fast", label: "Fast" },
            { value: "safe", label: "Safe" },
          ],
        },
      ],
      contributes: {
        skills: [
          { id: "valid-skill", name: "Valid Skill", content: "Always check." },
        ],
      },
    });
    expect(validSelect.ok).toBe(true);

    // IPv6 transition & special-use/reserved SSRF addresses MUST be rejected
    for (const unsafeUrl of [
      "https://[64:ff9b::169.254.169.254]/latest/meta-data",
      "https://[64:ff9b::a9fe:a9fe]/latest/meta-data",
      "https://[64:ff9b:1::1]/registry.json",
      "https://[2002:7f00:1::1]/registry.json",
      "https://[2001:0000::1]/registry.json",
      "https://[100::1]/registry.json",
      "https://[2001:2::1]/registry.json",
      "https://[2001:db8::1]/registry.json",
    ]) {
      expect(isSafePluginUrl(unsafeUrl, true), unsafeUrl).toBe(false);
    }
    // Public global unicast IPv6 remains allowed
    expect(isSafePluginUrl("https://[2606:4700:4700::1111]/registry.json", false)).toBe(true);
  });
});

describe("PluginService scan, security containment, local import, marketplace & runtime resolvers", () => {
  it("scans global + workspace dirs with workspace precedence and blocks symlink escapes fail-closed", () => {
    const root = makeTempDir("orch-plugin-scan-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    const outsideDir = path.join(root, "outside");
    const wsPluginsDir = path.join(workspaceDir, ".orchestrator", "plugins");
    fs.mkdirSync(globalPluginsDir, { recursive: true });
    fs.mkdirSync(wsPluginsDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const outsideSecret = path.join(outsideDir, "secret.md");
    fs.writeFileSync(outsideSecret, "OUTSIDE_SECRET_TOKEN_NEVER_LEAK", "utf8");

    // 1. Same plugin ID in both global and workspace -> workspace shadows global
    writePluginDir(globalPluginsDir, "shared-kit", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "shared-kit",
      name: "Shared Kit (Global)",
      version: "1.0.0",
      description: "Global version",
      contributes: {
        slashCommands: [
          {
            trigger: "shared-cmd",
            label: "Global Cmd",
            description: "from global",
            template: "GLOBAL_TEMPLATE",
          },
        ],
        skills: [{ id: "rule-1", name: "Global Rule", content: "GLOBAL_RULE_TEXT" }],
      },
    });
    writePluginDir(wsPluginsDir, "shared-kit", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "shared-kit",
      name: "Shared Kit (Workspace)",
      version: "1.1.0",
      description: "Workspace override",
      contributes: {
        slashCommands: [
          {
            trigger: "shared-cmd",
            label: "Workspace Cmd",
            description: "from workspace",
            template: "WORKSPACE_TEMPLATE",
          },
        ],
        skills: [{ id: "rule-1", name: "Workspace Rule", content: "WORKSPACE_RULE_TEXT" }],
      },
    });

    // 2. Plugin whose skill file is a symlink escaping outside its plugin directory
    const escapePluginDir = writePluginDir(globalPluginsDir, "symlink-skill-plugin", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "symlink-skill-plugin",
      name: "Symlink Skill Plugin",
      version: "1.0.0",
      description: "Attempts symlink escape via skill file",
      contributes: {
        skills: [{ id: "evil", name: "Evil Rule", file: "rules/leak.md" }],
      },
    });
    fs.mkdirSync(path.join(escapePluginDir, "rules"), { recursive: true });
    fs.symlinkSync(outsideSecret, path.join(escapePluginDir, "rules", "leak.md"));

    // 3. Symlinked plugin folder pointing outside managed global plugins dir
    const outsidePlugin = writePluginDir(outsideDir, "outside-plugin", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "outside-plugin",
      name: "Outside Plugin",
      version: "1.0.0",
      description: "Should not load via symlink",
      contributes: {
        skills: [{ id: "out", name: "Out", content: "OUTSIDE_PLUGIN_RULE" }],
      },
    });
    fs.symlinkSync(outsidePlugin, path.join(globalPluginsDir, "linked-outside"));

    // 4. Corrupt manifest folder -> recorded in loadErrors without breaking other plugins
    const brokenDir = path.join(globalPluginsDir, "broken-json");
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, PLUGIN_MANIFEST_FILENAME), "{ not valid json", "utf8");

    const service = new PluginService(store, { globalPluginsDir });
    const snapshot = service.getSnapshot(workspaceDir);

    // Precedence check
    const wsRecord = snapshot.installed.find(
      (p) => p.id === "shared-kit" && p.scope === "workspace",
    );
    const globalRecord = snapshot.installed.find(
      (p) => p.id === "shared-kit" && p.scope === "global",
    );
    expect(wsRecord?.shadowsGlobal).toBe(true);
    expect(globalRecord?.shadowedByWorkspace).toBe(true);

    // Active slash commands & rules reflect workspace override and NEVER leak symlink secrets or outside plugin
    const activeCommands = service.getActiveSlashCommands(workspaceDir);
    expect(activeCommands).toHaveLength(1);
    expect(activeCommands[0].template).toBe("WORKSPACE_TEMPLATE");
    expect(activeCommands[0].scope).toBe("workspace");

    const rules = service.getActiveRuleBlocks(workspaceDir, "codex");
    expect(rules).toContain("WORKSPACE_RULE_TEXT");
    expect(rules).not.toContain("GLOBAL_RULE_TEXT");
    expect(rules).not.toContain("OUTSIDE_SECRET_TOKEN_NEVER_LEAK");
    expect(rules).not.toContain("OUTSIDE_PLUGIN_RULE");

    // Symlink skill recorded a clear warning; outside symlink dir & broken JSON recorded in loadErrors
    const symlinkRecord = snapshot.installed.find((p) => p.id === "symlink-skill-plugin");
    expect(symlinkRecord?.warnings.some((w) => w.includes("软链接"))).toBe(true);
    expect(snapshot.installed.some((p) => p.id === "outside-plugin")).toBe(false);
    expect(snapshot.loadErrors.some((e) => e.dirName === "linked-outside")).toBe(true);
    expect(snapshot.loadErrors.some((e) => e.dirName === "broken-json")).toBe(true);

    // Uninstalling workspace override restores global version cleanly
    const uninstallRes = service.uninstallPlugin("shared-kit", "workspace", workspaceDir);
    expect(uninstallRes.ok).toBe(true);
    expect(service.getActiveSlashCommands(workspaceDir)[0]?.template).toBe("GLOBAL_TEMPLATE");
    expect(service.getActiveRuleBlocks(workspaceDir, "codex")).toContain("GLOBAL_RULE_TEXT");
  });

  it("imports valid local plugins cleanly and rejects symlinks, missing files, and oversized files", () => {
    const root = makeTempDir("orch-plugin-import-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    const sourcesDir = path.join(root, "sources");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(sourcesDir, { recursive: true });

    const service = new PluginService(store, { globalPluginsDir });

    // 1. Valid local plugin with relative markdown rule file
    const validSrc = writePluginDir(
      sourcesDir,
      "my-local-plugin",
      {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "my-local-plugin",
        name: "My Local Plugin",
        version: "1.0.0",
        description: "Imported from local folder",
        contributes: {
          slashCommands: [
            {
              trigger: "local-check",
              label: "Local Check",
              description: "Run local check",
              template: "Run local checks now.",
            },
          ],
          skills: [{ id: "local-guide", name: "Local Guide", file: "rules/guide.md" }],
        },
      },
      {
        "rules/guide.md": "Always verify edge cases before committing.",
      },
    );

    const imported = service.importLocalPlugin(validSrc, "workspace", workspaceDir);
    expect(imported.ok).toBe(true);
    expect(imported.plugin?.id).toBe("my-local-plugin");
    expect(imported.plugin?.scope).toBe("workspace");
    expect(service.getActiveSlashCommands(workspaceDir).some((c) => c.trigger === "local-check")).toBe(
      true,
    );
    expect(service.getActiveRuleBlocks(workspaceDir)).toContain(
      "Always verify edge cases before committing.",
    );

    // 2. Rejects plugin folder containing a symlink
    const symlinkSrc = writePluginDir(sourcesDir, "symlink-import", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "symlink-import",
      name: "Symlink Import",
      version: "1.0.0",
      description: "Has a symlink",
      contributes: {
        skills: [{ id: "s", name: "S", content: "ok" }],
      },
    });
    fs.symlinkSync(path.join(validSrc, "rules", "guide.md"), path.join(symlinkSrc, "sneaky.md"));
    const symlinkRes = service.importLocalPlugin(symlinkSrc, "global");
    expect(symlinkRes.ok).toBe(false);
    expect(symlinkRes.error).toContain("符号链接");

    // 3. Rejects plugin declaring missing skill file
    const missingSkillSrc = writePluginDir(sourcesDir, "missing-skill", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "missing-skill",
      name: "Missing Skill",
      version: "1.0.0",
      description: "References missing rule file",
      contributes: {
        skills: [{ id: "s", name: "S", file: "rules/missing.md" }],
      },
    });
    const missingRes = service.importLocalPlugin(missingSkillSrc, "global");
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toContain("rules/missing.md");

    // 4. Rejects oversized single file (> 1 MiB)
    const oversizedSrc = writePluginDir(sourcesDir, "oversized-plugin", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "oversized-plugin",
      name: "Oversized Plugin",
      version: "1.0.0",
      description: "Too large",
      contributes: {
        skills: [{ id: "s", name: "S", content: "ok" }],
      },
    });
    fs.writeFileSync(path.join(oversizedSrc, "blob.txt"), Buffer.alloc(1024 * 1024 + 16, 65));
    const oversizedRes = service.importLocalPlugin(oversizedSrc, "global");
    expect(oversizedRes.ok).toBe(false);
    expect(oversizedRes.error).toContain("1 MiB");
  });

  it("supports 1-click marketplace install, toggle, MCP settings persistence (0600), and clean uninstall", () => {
    const root = makeTempDir("orch-plugin-mkt-");
    const statePath = path.join(root, "state.json");
    const globalPluginsDir = path.join(root, "global-plugins");
    const store = new LocalStore(statePath);
    const service = new PluginService(store, { globalPluginsDir });

    const initialUserSlashCount = store.getData().slashCommands.length;

    // 1. Install file-backed code-review-toolkit globally
    const reviewInstall = service.installMarketplacePlugin("code-review-toolkit", "global");
    expect(reviewInstall.ok).toBe(true);
    expect(
      fs.existsSync(path.join(globalPluginsDir, "code-review-toolkit", "rules", "code-review.md")),
    ).toBe(true);
    expect(service.getActiveSlashCommands()).toMatchObject([
      { trigger: "security-audit", source: "marketplace" },
    ]);
    expect(service.getActiveRuleBlocks()).toBe("");
    expect(service.getActiveRuleBlocks(undefined, undefined, { promptText: "/diff" }))
      .toContain(`[Plugin: ${reviewInstall.plugin?.manifest.name}]`);
    // User-managed slashCommands in LocalStore remain completely separate
    expect(store.getData().slashCommands).toHaveLength(initialUserSlashCount);

    // 2. Toggle off removes slash commands & rules immediately and persists across store reload
    const toggledOff = service.togglePlugin("code-review-toolkit", false);
    expect(toggledOff.ok).toBe(true);
    expect(service.getActiveSlashCommands()).toEqual([]);
    expect(service.getActiveRuleBlocks()).toBe("");

    const reloadedStore = new LocalStore(statePath);
    const reloadedService = new PluginService(reloadedStore, { globalPluginsDir });
    expect(reloadedService.getActiveSlashCommands()).toEqual([]);
    expect(reloadedService.togglePlugin("code-review-toolkit", true).ok).toBe(true);
    expect(reloadedService.getActiveSlashCommands()).toEqual(
      reviewInstall.snapshot.activeSlashCommands,
    );

    // 3. Install github-linear-mcp-starter and verify MCP configured/missing status + secret settings
    const mcpInstall = reloadedService.installMarketplacePlugin(
      "github-linear-mcp-starter",
      "global",
    );
    expect(mcpInstall.ok).toBe(true);
    const beforeStatuses = reloadedService.getActiveMcpServers();
    const ghBefore = beforeStatuses.find((s) => s.server.id === "github-mcp");
    expect(ghBefore?.configured).toBe(false);
    expect(ghBefore?.missingKeys).toEqual(["GITHUB_TOKEN"]);

    const updated = reloadedService.updatePluginSettings("github-linear-mcp-starter", {
      GITHUB_TOKEN: "ghp_test_token_12345",
      UNKNOWN_KEY: "should-be-dropped",
    });
    expect(updated.ok).toBe(true);
    const ghAfter = reloadedService
      .getActiveMcpServers()
      .find((s) => s.server.id === "github-mcp");
    expect(ghAfter?.configured).toBe(true);
    expect(ghAfter?.missingKeys).toEqual([]);
    expect(reloadedService.resolveMcpServerEnv("github-linear-mcp-starter", "github-mcp")).toEqual({
      GITHUB_TOKEN: "ghp_test_token_12345",
    });

    if (process.platform !== "win32") {
      expect(fs.statSync(statePath).mode & 0o777).toBe(0o600);
    }

    // 4. Uninstall wipes plugin directory AND removes persisted secret state
    const badUninstall = reloadedService.uninstallPlugin("../escape", "global");
    expect(badUninstall.ok).toBe(false);

    const uninstalled = reloadedService.uninstallPlugin("github-linear-mcp-starter", "global");
    expect(uninstalled.ok).toBe(true);
    expect(fs.existsSync(path.join(globalPluginsDir, "github-linear-mcp-starter"))).toBe(false);
    expect(reloadedStore.getPluginState("github-linear-mcp-starter")).toBeUndefined();
  });

  it("injects enabled plugin rules live into AgentOrchestrator and supports reserved external adapter factories", async () => {
    const root = makeTempDir("orch-plugin-runtime-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const wsDir = path.join(root, "repo");
    fs.mkdirSync(wsDir, { recursive: true });

    const ws = store.addWorkspace(wsDir);
    store.updateWorkspaceRules(ws.id, "Base workspace rule: keep functions small.");

    const pluginService = new PluginService(store, { globalPluginsDir });
    const orchestrator = new AgentOrchestrator(store, undefined, pluginService);

    // Install a workspace plugin with an agent-scoped skill + a global skill
    const wsPluginsDir = path.join(wsDir, ".orchestrator", "plugins");
    writePluginDir(wsPluginsDir, "scoped-rules", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "scoped-rules",
      name: "Scoped Rules",
      version: "1.0.0",
      description: "Rules for testing live orchestrator injection",
      contributes: {
        skills: [
          {
            id: "codex-only",
            name: "Codex Specialty",
            content: "CODEX_ONLY_GUIDELINE",
            agents: ["codex"],
          },
          {
            id: "all-agents",
            name: "Universal Standard",
            content: "UNIVERSAL_PLUGIN_GUIDELINE",
          },
        ],
      },
    });

    const codexRules = orchestrator.resolveEffectiveRulesForRun(
      wsDir,
      store.getWorkspace(ws.id)?.rules,
      "codex",
      wsDir,
    );
    expect(codexRules).toContain("Base workspace rule: keep functions small.");
    expect(codexRules).toContain("[Plugin: Scoped Rules · Codex Specialty]");
    expect(codexRules).toContain("CODEX_ONLY_GUIDELINE");
    expect(codexRules).toContain("UNIVERSAL_PLUGIN_GUIDELINE");

    const claudeRules = orchestrator.resolveEffectiveRulesForRun(
      wsDir,
      store.getWorkspace(ws.id)?.rules,
      "claude-code",
      wsDir,
    );
    expect(claudeRules).toContain("UNIVERSAL_PLUGIN_GUIDELINE");
    expect(claudeRules).not.toContain("CODEX_ONLY_GUIDELINE");

    // Disabling the plugin immediately stops live rule injection
    pluginService.togglePlugin("scoped-rules", false, wsDir);
    const afterDisable = orchestrator.resolveEffectiveRulesForRun(
      wsDir,
      store.getWorkspace(ws.id)?.rules,
      "codex",
      wsDir,
    );
    expect(afterDisable).toBe("Base workspace rule: keep functions small.");

    // Reserved external agent adapter factory registration & bridge invocation
    expect(pluginService.installMarketplacePlugin("custom-agent-adapter-template", "global").ok).toBe(
      true,
    );
    pluginService.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: "http://127.0.0.1:4310/v1/turn",
      CUSTOM_AGENT_API_KEY: "sk_ext_test",
    });

    const beforeDeclared = orchestrator.getDeclaredExternalAdapters(wsDir);
    expect(beforeDeclared).toHaveLength(1);
    expect(beforeDeclared[0].declaration.id).toBe("local-http-agent");
    expect(beforeDeclared[0].protocolSupported).toBe(true);
    expect(beforeDeclared[0].runtimeRegistered).toBe(false);
    expect(
      orchestrator.resolveExternalAdapterBridge(
        "custom-agent-adapter-template",
        "local-http-agent",
        wsDir,
      ),
    ).toBeNull();

    let capturedContext: ExternalPluginHostContext | null = null;
    const unregister = orchestrator.registerExternalAdapterFactory(
      "http-bridge",
      (declaration, context): ExternalPluginAdapterBridge => {
        capturedContext = context;
        return {
          pluginId: context.pluginId,
          adapterId: declaration.id,
          protocol: declaration.protocol,
          readOnlyEnforcement: declaration.readOnlyEnforcement,
          async detect() {
            return {
              id: declaration.id,
              status: "ready",
              version: "1.0.0",
              detail: `Bridge ready at ${declaration.endpoint}`,
              models: declaration.models ?? [],
            };
          },
          async runTurn(_ctx, input) {
            input.emit({ type: "session", sessionId: "ext_sess_1" });
            input.emit({ type: "text_delta", text: `Echo: ${input.prompt}` });
            return { exitCode: 0, aborted: false, commandPreview: declaration.endpoint ?? "" };
          },
        };
      },
    );

    const afterDeclared = orchestrator.getDeclaredExternalAdapters(wsDir);
    expect(afterDeclared[0].runtimeRegistered).toBe(true);

    const bridge = orchestrator.resolveExternalAdapterBridge(
      "custom-agent-adapter-template",
      "local-http-agent",
      wsDir,
    );
    expect(bridge).not.toBeNull();
    expect(capturedContext).not.toBeNull();
    expect(capturedContext!.settings.CUSTOM_AGENT_API_KEY).toBe("sk_ext_test");

    const detection = await bridge!.detect(capturedContext!);
    expect(detection.status).toBe("ready");
    expect(detection.models[0]?.id).toBe("custom-coder-v1");

    const events: ExternalPluginAdapterEvent[] = [];
    const runResult = await bridge!.runTurn(capturedContext!, {
      cwd: wsDir,
      prompt: "hello external",
      permissionMode: "plan",
      signal: new AbortController().signal,
      emit: (ev) => events.push(ev),
    });
    expect(runResult.exitCode).toBe(0);
    expect(events).toEqual([
      { type: "session", sessionId: "ext_sess_1" },
      { type: "text_delta", text: "Echo: hello external" },
    ]);

    unregister();
    expect(orchestrator.getDeclaredExternalAdapters(wsDir)[0].runtimeRegistered).toBe(false);
    expect(
      orchestrator.resolveExternalAdapterBridge(
        "custom-agent-adapter-template",
        "local-http-agent",
        wsDir,
      ),
    ).toBeNull();
  });

  it("fetches remote registries over loopback HTTP, installs remote plugins, handles offline fallback, and rejects malformed/oversized/unsafe URLs", async () => {
    const root = makeTempDir("orch-plugin-remote-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    let failValidEndpoint = false;

    const remoteManifest: PluginManifest = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "remote-qa-pack",
      name: "Remote QA Pack",
      version: "1.2.0",
      description: "Delivered from a remote Registry JSON endpoint",
      category: "workflow",
      tags: ["qa", "remote"],
      contributes: {
        slashCommands: [
          {
            trigger: "qa-smoke",
            label: "QA Smoke Test",
            description: "Run smoke checks",
            template: "Run the QA smoke test plan.",
          },
        ],
        skills: [{ id: "qa-rules", name: "QA Rules", file: "rules/qa.md" }],
      },
    };

    const server = http.createServer((req, res) => {
      if (req.url === "/valid.json") {
        if (failValidEndpoint) {
          res.writeHead(503, { "Content-Type": "text/plain" });
          res.end("Service Unavailable");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            sdkVersion: PLUGIN_SDK_VERSION,
            name: "Local Test Registry",
            plugins: [
              {
                manifest: remoteManifest,
                files: [{ relativePath: "rules/qa.md", content: "Verify smoke checklist." }],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/malformed.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{ invalid json");
        return;
      }
      if (req.url === "/oversized.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        const chunk = Buffer.alloc(256 * 1024, 65);
        for (let written = 0; written < MAX_REMOTE_REGISTRY_BYTES + 512 * 1024; written += chunk.length) {
          res.write(chunk);
        }
        res.end();
        return;
      }
      if (req.url === "/redirect-unsafe") {
        res.writeHead(302, { Location: "http://example.com/evil.json" });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    openServers.push(server);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    expect(address && typeof address === "object").toBe(true);
    const baseUrl = `http://127.0.0.1:${(address as { port: number }).port}`;

    const service = new PluginService(store, {
      globalPluginsDir,
      remoteFetchTimeoutMs: 4000,
    });

    // 1. Unsafe non-HTTPS non-loopback URL is rejected before fetching
    const unsafeAdd = await service.addPluginRegistry({
      url: "http://example.com/registry.json",
    });
    expect(unsafeAdd.ok).toBe(false);
    expect(unsafeAdd.error).toContain("安全限制");

    // 2. Valid loopback registry fetches cleanly, adopts remote name, and supports 1-click install
    const validAdd = await service.addPluginRegistry({ url: `${baseUrl}/valid.json` });
    expect(validAdd.ok).toBe(true);
    expect(validAdd.fetchError).toBeUndefined();
    expect(validAdd.registry?.name).toBe("Local Test Registry");
    expect(validAdd.snapshot.marketplace.some((m) => m.id === "remote-qa-pack")).toBe(true);

    const installed = service.installMarketplacePlugin(
      "remote-qa-pack",
      "global",
      undefined,
      validAdd.registry?.id,
    );
    expect(installed.ok).toBe(true);
    expect(installed.plugin?.source).toBe("remote");
    expect(service.getActiveSlashCommands().some((c) => c.trigger === "qa-smoke")).toBe(true);
    expect(service.getActiveRuleBlocks()).toContain("Verify smoke checklist.");

    // 3. Offline fallback: subsequent 503 records lastError without wiping cached remote marketplace entries
    failValidEndpoint = true;
    const refreshRes = await service.refreshPluginRegistries();
    expect(refreshRes.ok).toBe(false);
    expect(refreshRes.errors.length).toBe(1);
    expect(refreshRes.snapshot.marketplace.some((m) => m.id === "remote-qa-pack")).toBe(true);
    expect(
      refreshRes.snapshot.registries.find((r) => r.id === validAdd.registry?.id)?.lastError,
    ).toContain("503");

    // 4. Malformed JSON, oversized payload (> 2 MiB), and unsafe HTTP redirect fail gracefully
    const malformedAdd = await service.addPluginRegistry({ url: `${baseUrl}/malformed.json` });
    expect(malformedAdd.ok).toBe(true);
    expect(malformedAdd.fetchError).toContain("JSON");

    const oversizedAdd = await service.addPluginRegistry({ url: `${baseUrl}/oversized.json` });
    expect(oversizedAdd.ok).toBe(true);
    expect(oversizedAdd.fetchError).toContain("2 MiB");

    const redirectAdd = await service.addPluginRegistry({ url: `${baseUrl}/redirect-unsafe` });
    expect(redirectAdd.ok).toBe(true);
    expect(redirectAdd.fetchError).toContain("安全限制");

    // 5. Removing registry removes its entries from marketplace cleanly
    const removed = service.removePluginRegistry(validAdd.registry!.id);
    expect(removed.ok).toBe(true);
    expect(removed.snapshot.marketplace.some((m) => m.id === "remote-qa-pack")).toBe(false);
  });

  it("enforces security hardening: blocks manifest overwrite, SSRF loopback/downgrade redirects, prototype keys, slash-only triggers, numeric clearing, dir-mismatch uninstall, symlink destDir, and concurrent registry races", async () => {
    // 1. Fix 1: Bundled file matching orchestrator.plugin.json (any case) is rejected
    const baseManifest: PluginManifest = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "safe-pack",
      name: "Safe Pack",
      version: "1.0.0",
      description: "Valid manifest",
      contributes: {
        skills: [{ id: "r1", name: "R1", content: "ok" }],
      },
    };
    for (const maliciousPath of [PLUGIN_MANIFEST_FILENAME, "Orchestrator.Plugin.JSON"]) {
      const parsed = parseRemoteRegistryPayload(
        {
          sdkVersion: PLUGIN_SDK_VERSION,
          plugins: [
            {
              manifest: baseManifest,
              files: [{ relativePath: maliciousPath, content: '{"hacked":true}' }],
            },
          ],
        },
        { id: "r1", name: "R1" },
      );
      expect(parsed.ok).toBe(false);
    }

    // 2. Fix 7: Slash-only trigger "///" fails validation even when another valid contribution exists
    const slashOnlyRes = validatePluginManifest({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "slash-only-test",
      name: "Slash Only",
      version: "1.0.0",
      description: "Has slash-only trigger",
      contributes: {
        slashCommands: [
          { trigger: "///", label: "Broken", description: "bad", template: "hello" },
        ],
        skills: [{ id: "ok-skill", name: "Valid", content: "valid rule" }],
      },
    });
    expect(slashOnlyRes.ok).toBe(false);
    if (!slashOnlyRes.ok) {
      expect(slashOnlyRes.errors.some((e) => e.includes("slashCommands[0].trigger"))).toBe(true);
    }

    // 3. Fix 3: Prototype-chain keys rejected in manifest; Object.prototype methods like `toString` do not crash settings or fake MCP config
    const protoManifestRes = validatePluginManifest({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "constructor",
      name: "Proto Bad",
      version: "1.0.0",
      description: "bad keys",
      settingsSchema: [
        { key: "__proto__", label: "Bad", type: "string" },
        { key: "prototype", label: "Bad2", type: "string" },
      ],
      contributes: {
        mcpServers: [
          {
            id: "m1",
            name: "M1",
            transport: "stdio",
            command: "npx",
            envKeys: ["constructor"],
          },
        ],
      },
    });
    expect(protoManifestRes.ok).toBe(false);
    if (!protoManifestRes.ok) {
      expect(protoManifestRes.errors.some((e) => e.includes("reserved"))).toBe(true);
    }

    const root = makeTempDir("orch-plugin-hardening-");
    const statePath = path.join(root, "state.json");
    const globalPluginsDir = path.join(root, "global-plugins");
    fs.mkdirSync(globalPluginsDir, { recursive: true });

    // Plugin using `toString` key + numeric setting
    writePluginDir(globalPluginsDir, "edge-settings", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "edge-settings",
      name: "Edge Settings",
      version: "1.0.0",
      description: "Tests toString key and numeric setting clearing",
      settingsSchema: [
        { key: "toString", label: "Custom Label", type: "string" },
        { key: "MAX_RETRIES", label: "Max Retries", type: "number" },
      ],
      contributes: {
        mcpServers: [
          {
            id: "m-edge",
            name: "Edge MCP",
            transport: "stdio",
            command: "echo",
            envKeys: ["toString"],
          },
        ],
      },
    });

    const store = new LocalStore(statePath);
    const service = new PluginService(store, { globalPluginsDir });

    // `toString` is NOT configured initially (must not read Object.prototype.toString)
    const mcpBefore = service.getActiveMcpServers().find((s) => s.server.id === "m-edge");
    expect(mcpBefore?.configured).toBe(false);
    expect(mcpBefore?.missingKeys).toEqual(["toString"]);

    // Updating settings with unset `toString` must NOT crash structuredClone with DataCloneError
    // Fix 4: Numeric setting accepts numbers/numeric strings, rejects booleans, and clears on "" / "   "
    expect(service.updatePluginSettings("edge-settings", { MAX_RETRIES: "5" }).ok).toBe(true);
    expect(store.getPluginState("edge-settings")?.settings.MAX_RETRIES).toBe(5);

    expect(service.updatePluginSettings("edge-settings", { MAX_RETRIES: true }).ok).toBe(true);
    expect(store.getPluginState("edge-settings")?.settings.MAX_RETRIES).toBe(5);

    expect(service.updatePluginSettings("edge-settings", { MAX_RETRIES: "   " }).ok).toBe(true);
    expect(store.getPluginState("edge-settings")?.settings.MAX_RETRIES).toBeUndefined();

    expect(service.updatePluginSettings("edge-settings", { MAX_RETRIES: "" }).ok).toBe(true);
    expect(store.getPluginState("edge-settings")?.settings.MAX_RETRIES).toBeUndefined();

    // 4. Fix 5: Directory-name mismatch uninstall targets ONLY the manifest's owning dir, never unrelated `foo/`
    const unrelatedFooDir = path.join(globalPluginsDir, "foo");
    fs.mkdirSync(unrelatedFooDir, { recursive: true });
    fs.writeFileSync(path.join(unrelatedFooDir, "keep.txt"), "do not delete", "utf8");
    const customFooDir = writePluginDir(globalPluginsDir, "custom-foo-folder", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "foo",
      name: "Foo Plugin",
      version: "1.0.0",
      description: "Stored under custom-foo-folder",
      contributes: { skills: [{ id: "s1", name: "S1", content: "ok" }] },
    });

    const resolvedFoo = service.resolveManagedPluginDir({ pluginId: "foo", scope: "global" });
    expect(resolvedFoo.ok).toBe(true);
    if (resolvedFoo.ok) {
      expect(resolvedFoo.dir).toBe(fs.realpathSync(customFooDir));
    }
    const uninstallFoo = service.uninstallPlugin("foo", "global");
    expect(uninstallFoo.ok).toBe(true);
    expect(fs.existsSync(customFooDir)).toBe(false);
    expect(fs.existsSync(path.join(unrelatedFooDir, "keep.txt"))).toBe(true);

    // 5. Fix 5: Symlinked destDir pointing to sourceDir (and broken symlink destDir) are replaced with real copies
    const srcRoot = path.join(root, "sources");
    const realSrc = writePluginDir(srcRoot, "sym-dest", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "sym-dest",
      name: "Sym Dest",
      version: "1.0.0",
      description: "Replaces symlink destDir cleanly",
      contributes: { skills: [{ id: "s1", name: "S1", content: "real copy" }] },
    });
    const destSymPath = path.join(globalPluginsDir, "sym-dest");
    fs.symlinkSync(realSrc, destSymPath);
    const importOverSym = service.importLocalPlugin(realSrc, "global");
    expect(importOverSym.ok).toBe(true);
    expect(fs.lstatSync(destSymPath).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(destSymPath).isDirectory()).toBe(true);

    const brokenDestSrc = writePluginDir(srcRoot, "broken-dest", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "broken-dest",
      name: "Broken Dest",
      version: "1.0.0",
      description: "Replaces broken symlink destDir cleanly",
      contributes: { skills: [{ id: "s1", name: "S1", content: "ok" }] },
    });
    const brokenDestPath = path.join(globalPluginsDir, "broken-dest");
    fs.symlinkSync(path.join(root, "does-not-exist-target"), brokenDestPath);
    const importOverBroken = service.importLocalPlugin(brokenDestSrc, "global");
    expect(importOverBroken.ok).toBe(true);
    expect(fs.lstatSync(brokenDestPath).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(brokenDestPath).isDirectory()).toBe(true);

    // 6. Fix 2: External https:// redirecting to loopback (http/https) or non-https is blocked AND cancels response body
    let cancelledBodies = 0;
    const makeCancelTrackingResponse = (status: number, headers: Record<string, string>) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
        },
        cancel() {
          cancelledBodies += 1;
        },
      });
      return new Response(body, { status, headers });
    };

    const redirectTargets = [
      "http://127.0.0.1:4310/internal.json",
      "https://127.0.0.1:4310/internal.json",
      "https://localhost/internal.json",
      "http://downgraded.example.com/reg.json",
    ];
    let redirectIdx = 0;
    const ssrfService = new PluginService(new LocalStore(path.join(root, "ssrf-state.json")), {
      globalPluginsDir: path.join(root, "ssrf-plugins"),
      fetchImpl: (async () => {
        const location = redirectTargets[redirectIdx++]!;
        return makeCancelTrackingResponse(302, { location });
      }) as typeof fetch,
    });

    for (let i = 0; i < redirectTargets.length; i += 1) {
      const res = await ssrfService.addPluginRegistry({
        url: `https://external-${i}.example.com/registry.json`,
      });
      expect(res.ok).toBe(true);
      expect(res.fetchError).toContain("安全限制");
    }
    expect(cancelledBodies).toBe(redirectTargets.length);

    // 7. Fix 6: Concurrent addPluginRegistry & removePluginRegistry during refresh do not clobber or resurrect
    let resolveSlowFetch!: () => void;
    const slowFetchGate = new Promise<void>((resolve) => {
      resolveSlowFetch = resolve;
    });
    const makeRegPayload = (id: string) =>
      JSON.stringify({
        sdkVersion: PLUGIN_SDK_VERSION,
        name: `Reg ${id}`,
        plugins: [
          {
            manifest: {
              sdkVersion: PLUGIN_SDK_VERSION,
              id: `plug-${id}`,
              name: `Plug ${id}`,
              version: "1.0.0",
              description: "desc",
              contributes: { skills: [{ id: "s", name: "S", content: "ok" }] },
            },
          },
        ],
      });

    let slowOnce = false;
    const raceStore = new LocalStore(path.join(root, "race-state.json"));
    const raceService = new PluginService(raceStore, {
      globalPluginsDir: path.join(root, "race-plugins"),
      fetchImpl: (async (urlInput) => {
        const urlStr = String(urlInput);
        if (urlStr.includes("reg-a") && slowOnce) {
          slowOnce = false;
          await slowFetchGate;
        }
        const tag = urlStr.includes("reg-a") ? "a" : "b";
        return new Response(makeRegPayload(tag), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });

    const addedA = await raceService.addPluginRegistry({ url: "https://reg-a.example.com/r.json" });
    expect(addedA.ok).toBe(true);
    const regAId = addedA.registry!.id;

    // Start slow refresh of reg-a; concurrently add reg-b AND remove reg-a before refresh finishes
    slowOnce = true;
    const refreshPromise = raceService.refreshPluginRegistries();
    const addedB = await raceService.addPluginRegistry({ url: "https://reg-b.example.com/r.json" });
    expect(addedB.ok).toBe(true);
    expect(raceService.removePluginRegistry(regAId).ok).toBe(true);

    resolveSlowFetch();
    const refreshDone = await refreshPromise;

    // reg-a MUST NOT be resurrected, reg-b MUST NOT be dropped, and plug-a cache must be evicted
    expect(refreshDone.snapshot.registries.map((r) => r.url)).toEqual([
      "https://reg-b.example.com/r.json",
    ]);
    expect(refreshDone.snapshot.marketplace.some((m) => m.id === "plug-a")).toBe(false);
    expect(refreshDone.snapshot.marketplace.some((m) => m.id === "plug-b")).toBe(true);
  });

  it("updates active preferences live, excluding secret fields and settings from skill-less plugins", () => {
    const root = makeTempDir("orch-plugin-settings-inject-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const service = new PluginService(store, { globalPluginsDir });

    const clarifier = service.installMarketplacePlugin("interactive-clarifier", "global");
    expect(clarifier.ok).toBe(true);
    const defaultRules = service.getActiveRuleBlocks();
    expect(defaultRules).toContain(`[Plugin: ${clarifier.plugin?.manifest.name}]`);
    expect(defaultRules).toContain("```ask-user");
    expect(defaultRules).toContain("主动澄清: 开启");
    expect(defaultRules).toContain("访谈风格: 只问关键问题 (concise)");
    expect(defaultRules).toContain("标注推荐选项: 开启");
    expect(service.getActiveSlashCommands().map((c) => c.trigger)).toEqual(
      expect.arrayContaining(["clarify", "brainstorm", "prd-interview"]),
    );

    // Updating non-secret settings takes immediate effect in active rule blocks
    const updatedClarifier = service.updatePluginSettings("interactive-clarifier", {
      ASK_BEFORE_CODING: false,
      INTERVIEW_STYLE: "brainstorm",
      INCLUDE_RECOMMENDATION: false,
    });
    expect(updatedClarifier.ok).toBe(true);
    const updatedRules = service.getActiveRuleBlocks();
    expect(updatedRules).toContain("主动澄清: 关闭");
    expect(updatedRules).toContain("访谈风格: 创意发散引导 (brainstorm)");
    expect(updatedRules).toContain("标注推荐选项: 关闭");

    // Test a plugin with mixed settings alongside a skill-less MCP plugin.
    writePluginDir(globalPluginsDir, "mixed-secret-plugin", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "mixed-secret-plugin",
      name: "Mixed Secret Plugin",
      version: "1.0.0",
      description: "Contains both secret and non-secret settings",
      settingsSchema: [
        { key: "PUBLIC_MODE", label: "公开模式", type: "string", defaultValue: "strict" },
        { key: "TOP_SECRET_KEY", label: "机密密钥", type: "secret", required: true },
        { key: "RETRY_LIMIT", label: "重试次数", type: "number", defaultValue: 3 },
      ],
      contributes: {
        skills: [{ id: "mixed-rule", name: "Mixed Rule", content: "FOLLOW_MIXED_RULE" }],
      },
    });
    service.togglePlugin("interactive-clarifier", false);
    expect(service.installMarketplacePlugin("github-linear-mcp-starter", "global").ok).toBe(true);
    service.updatePluginSettings("github-linear-mcp-starter", {
      GITHUB_TOKEN: "ghp_SUPER_SECRET_NEVER_PROMPT_123",
      GITHUB_DEFAULT_OWNER: "acme-team",
    });
    service.updatePluginSettings("mixed-secret-plugin", {
      PUBLIC_MODE: "audit-strict",
      TOP_SECRET_KEY: "sk-ULTRA_SECRET_DO_NOT_LEAK_999",
      RETRY_LIMIT: 5,
    });

    const combinedRules = service.getActiveRuleBlocks();
    expect(combinedRules).toContain("FOLLOW_MIXED_RULE");
    expect(combinedRules).toContain("公开模式: audit-strict");
    expect(combinedRules).toContain("重试次数: 5");
    // Skill-less MCP plugins (declaredSkillCount === 0) must NOT inject settings into `<project_rules>` (B9)
    expect(combinedRules).not.toContain("默认 GitHub 组织 / 用户名");
    expect(combinedRules).not.toContain("acme-team");
    expect(service.resolveMcpServerEnv("github-linear-mcp-starter", "github-mcp")).toEqual({
      GITHUB_TOKEN: "ghp_SUPER_SECRET_NEVER_PROMPT_123",
    });
    // Secrets MUST NEVER leak (neither value nor secret field label)
    expect(combinedRules).not.toContain("sk-ULTRA_SECRET_DO_NOT_LEAK_999");
    expect(combinedRules).not.toContain("ghp_SUPER_SECRET_NEVER_PROMPT_123");
    expect(combinedRules).not.toContain("机密密钥");
    expect(combinedRules).not.toContain("GitHub Personal Access Token");
  }, 20_000);

  it("validates skill activation, keywords, and slashTriggers strictly in validatePluginManifest (BS1)", () => {
    const valid = validatePluginManifest({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "smart-skill-valid",
      name: "Smart Skill Valid",
      version: "1.0.0",
      description: "Valid on-demand skill metadata",
      contributes: {
        skills: [
          {
            id: "perf-skill",
            name: "Perf Skill",
            content: "Profile before optimizing.",
            activation: "on-demand",
            keywords: ["React", "react", "useMemo", "性能优化"],
            slashTriggers: ["/Perf-React", "perf-react", "memo-audit"],
          },
          {
            id: "always-skill",
            name: "Always Skill",
            content: "Keep diffs minimal.",
            activation: "always",
          },
        ],
      },
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      const perf = valid.manifest.contributes.skills?.[0];
      expect(perf?.activation).toBe("on-demand");
      expect(perf?.keywords).toEqual(["React", "useMemo", "性能优化"]);
      expect(perf?.slashTriggers).toEqual(["perf-react", "memo-audit"]);
    }

    const invalid = validatePluginManifest({
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "smart-skill-invalid",
      name: "Smart Skill Invalid",
      version: "1.0.0",
      description: "Invalid activation metadata",
      contributes: {
        skills: [
          {
            id: "bad-activation",
            name: "Bad Activation",
            content: "Rule",
            activation: "sometimes",
            keywords: Array.from({ length: 17 }, (_, i) => `kw-${i}`),
            slashTriggers: ["/", "bad trigger!", "../escape"],
          },
          {
            id: "oversized-keyword",
            name: "Oversized Keyword",
            content: "Rule",
            activation: "on-demand",
            keywords: ["a".repeat(41), "   "],
            slashTriggers: Array.from({ length: 17 }, (_, i) => `trig-${i}`),
          },
        ],
      },
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.some((e) => e.includes(".activation"))).toBe(true);
      expect(invalid.errors.some((e) => e.includes(".keywords"))).toBe(true);
      expect(invalid.errors.some((e) => e.includes(".slashTriggers"))).toBe(true);
    }
  });

  it("activates on-demand skills by keyword/slash/template, prioritizes them over always under budget cap, blocks untriggered setting & secret leakage, and reports ruleBudget telemetry (BS1)", async () => {
    const root = makeTempDir("orch-plugin-smart-activation-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    const service = new PluginService(store, { globalPluginsDir });

    // Large always-on plugin (~3,600 chars) + second large always-on plugin (~3,600 chars) to exceed 6,000 cap
    writePluginDir(globalPluginsDir, "alpha-always", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "alpha-always",
      name: "Alpha Always Pack",
      version: "1.0.0",
      description: "First always-on rule pack",
      contributes: {
        skills: [
          {
            id: "alpha-rule",
            name: "Alpha Always Rule",
            activation: "always",
            content: `ALPHA_ALWAYS_MARKER ${"A".repeat(3500)}`,
          },
        ],
      },
    });

    writePluginDir(globalPluginsDir, "zeta-always", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "zeta-always",
      name: "Zeta Always Pack",
      version: "1.0.0",
      description: "Second always-on rule pack that overflows 6000 cap",
      contributes: {
        skills: [
          {
            id: "zeta-rule",
            name: "Zeta Always Rule",
            content: `ZETA_ALWAYS_MARKER ${"Z".repeat(3500)}`,
          },
        ],
      },
    });

    // On-demand plugin with keywords, slash command, non-secret setting, and secret setting
    writePluginDir(globalPluginsDir, "db-migration-ondemand", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "db-migration-ondemand",
      name: "DB Migration On-Demand",
      version: "1.0.0",
      description: "Zero-downtime DB migration guard",
      settingsSchema: [
        {
          key: "LOCK_TIMEOUT_MS",
          label: "锁等待超时(ms)",
          type: "number",
          defaultValue: 2000,
        },
        {
          key: "DB_ADMIN_SECRET",
          label: "数据库管理密钥",
          type: "secret",
          required: false,
        },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "db-migrate",
            label: "零停机迁移审查",
            description: "检查 DDL 锁表与回滚脚本",
            template: "{{first}} 请审查以下数据库变更的零停机迁移安全性：\n",
          },
        ],
        skills: [
          {
            id: "migration-guard",
            name: "零停机迁移准则",
            activation: "on-demand",
            keywords: ["API", "migration", "零停机"],
            slashTriggers: ["db-migrate", "ddl-check"],
            content: "ON_DEMAND_MIGRATION_RULE_BODY: 禁止长锁表 DDL，先加可空列再双写回填。",
          },
        ],
      },
    });

    service.updatePluginSettings("db-migration-ondemand", {
      LOCK_TIMEOUT_MS: 1500,
      DB_ADMIN_SECRET: "pg_super_secret_token_never_leak",
    });

    // 1. Snapshot telemetry: ruleBudget & per-plugin metrics
    const snapshot = service.getSnapshot(workspaceDir);
    expect(snapshot.ruleBudget).toBeDefined();
    expect(snapshot.ruleBudget!.maxTotalChars).toBe(6_000);
    expect(snapshot.ruleBudget!.activeOnDemandCount).toBe(1);
    expect(snapshot.ruleBudget!.activeAlwaysChars).toBeGreaterThan(7_000);
    expect(snapshot.ruleBudget!.truncatedPluginIds).toEqual(["zeta-always"]);
    expect(snapshot.ruleBudget!.truncatedPluginIds).not.toContain("db-migration-ondemand");

    const onDemandRec = snapshot.installed.find((p) => p.id === "db-migration-ondemand");
    expect(onDemandRec?.hasOnDemandSkills).toBe(true);
    expect(onDemandRec?.alwaysRuleCharCount).toBe(0);
    expect(onDemandRec?.ruleCharCount).toBeGreaterThan(0);
    expect(onDemandRec?.skillActivationSummary).toEqual({ always: 0, onDemand: 1 });

    const alphaRec = snapshot.installed.find((p) => p.id === "alpha-always");
    expect(alphaRec?.hasOnDemandSkills).toBe(false);
    expect(alphaRec?.alwaysRuleCharCount).toBeGreaterThan(3_500);
    expect(alphaRec?.skillActivationSummary).toEqual({ always: 1, onDemand: 0 });

    // 2. Unrelated prompt (including ASCII false-positive traps like "capital" for "API" and URL "/ddl-check")
    // MUST NOT inject on-demand skill OR its `[Plugin: ... · 偏好设置]` footer
    const unrelatedRules = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "Explain capital allocation and check https://example.com/ddl-check",
    });
    expect(unrelatedRules).toContain("ALPHA_ALWAYS_MARKER");
    expect(unrelatedRules).not.toContain("ON_DEMAND_MIGRATION_RULE_BODY");
    expect(unrelatedRules).not.toContain("DB Migration On-Demand");
    expect(unrelatedRules).not.toContain("锁等待超时(ms)");
    expect(unrelatedRules).not.toContain("pg_super_secret_token_never_leak");

    // Empty/omitted prompt also never activates on-demand skills
    const emptyPromptRules = service.getActiveRuleBlocks(workspaceDir, "codex");
    expect(emptyPromptRules).not.toContain("ON_DEMAND_MIGRATION_RULE_BODY");
    expect(emptyPromptRules).not.toContain("锁等待超时(ms)");

    // 3. Keyword match (case-insensitive, works across English + CJK boundaries) prioritizes on-demand FIRST under tight budget cap!
    const keywordTightRules = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "请帮我评估这张表的零停机变更方案",
      maxTotalChars: 600,
    });
    expect(keywordTightRules).toContain("ON_DEMAND_MIGRATION_RULE_BODY");
    expect(keywordTightRules).toContain("锁等待超时(ms): 1500");
    expect(keywordTightRules).not.toContain("pg_super_secret_token_never_leak");
    expect(keywordTightRules).not.toContain("数据库管理密钥");
    expect(keywordTightRules.indexOf("ON_DEMAND_MIGRATION_RULE_BODY")).toBeLessThan(
      keywordTightRules.indexOf("ALPHA_ALWAYS_MARKER"),
    );

    // ASCII word-boundary keyword match ("API" in "设计API接口" matches)
    const asciiKeywordRules = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "帮我设计API接口版本策略",
    });
    expect(asciiKeywordRules).toContain("ON_DEMAND_MIGRATION_RULE_BODY");

    // 4. Explicit `/trigger` activation (boundary-safe: `/ddl-check` matches, `/ddl-check-v2` does NOT)
    const slashTriggered = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "请用 /ddl-check 审计 002_add_idx.sql",
    });
    expect(slashTriggered).toContain("ON_DEMAND_MIGRATION_RULE_BODY");
    const slashNonMatch = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "请看 /ddl-check-v2 和 src/ddl-check/index.ts",
    });
    expect(slashNonMatch).not.toContain("ON_DEMAND_MIGRATION_RULE_BODY");

    // 5. Auto-match expanded plugin slash command template (as expanded by Composer with `@GPT-6.1-Sol` replacing `{{first}}`)
    const templateExpandedRules = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "@GPT-6.1-Sol 请审查以下数据库变更的零停机迁移安全性：\nALTER TABLE users ADD COLUMN bio TEXT;",
    });
    expect(templateExpandedRules).toContain("ON_DEMAND_MIGRATION_RULE_BODY");

    // 5b. On-demand skill omitting `slashTriggers` auto-binds to its plugin's contributed slashCommands,
    // and a mixed (always + on-demand) plugin never duplicates its `[Plugin: ... · 偏好设置]` footer.
    writePluginDir(globalPluginsDir, "mixed-auto-bind", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "mixed-auto-bind",
      name: "Mixed Auto Bind",
      version: "1.0.0",
      description: "Always + on-demand skill with auto-bound slash command",
      settingsSchema: [
        { key: "STYLE", label: "风格", type: "string", defaultValue: "terse" },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "auto-audit",
            label: "自动审计",
            description: "触发按需审计规则",
            template: "请执行自动安全与边界审计清单：\n",
          },
        ],
        skills: [
          {
            id: "base-always",
            name: "基础常驻",
            activation: "always",
            content: "MIXED_ALWAYS_BODY",
          },
          {
            id: "deep-audit",
            name: "深度审计",
            activation: "on-demand",
            content: "MIXED_ONDEMAND_AUTO_BIND_BODY",
          },
        ],
      },
    });
    service.togglePlugin("alpha-always", false);
    service.togglePlugin("zeta-always", false);
    const autoBindBySlash = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "请执行自动安全与边界审计清单：\nsrc/index.ts",
    });
    expect(autoBindBySlash).toContain("MIXED_ONDEMAND_AUTO_BIND_BODY");
    expect(autoBindBySlash).toContain("MIXED_ALWAYS_BODY");
    expect(autoBindBySlash.match(/\[Plugin: Mixed Auto Bind · 偏好设置\]/g)).toHaveLength(1);
    const autoBindUnrelated = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "简单问好",
    });
    expect(autoBindUnrelated).toContain("MIXED_ALWAYS_BODY");
    expect(autoBindUnrelated).not.toContain("MIXED_ONDEMAND_AUTO_BIND_BODY");
    expect(autoBindUnrelated.match(/\[Plugin: Mixed Auto Bind · 偏好设置\]/g)).toHaveLength(1);
    service.togglePlugin("mixed-auto-bind", false);
    service.togglePlugin("alpha-always", true);
    service.togglePlugin("zeta-always", true);

    // 6. AgentOrchestrator end-to-end: Turn 1 (unrelated) omits on-demand; Turn 2 (resumed session + keyword) injects `<active_skills>` without repeating `<project_rules>`!
    const ws = store.addWorkspace(workspaceDir);
    const thread = store.createThread(ws.id, "codex");
    const orchestrator = new AgentOrchestrator(store, undefined, service);
    const capturedPrompts: string[] = [];

    const internals = orchestrator as unknown as {
      adapters: Record<AgentId, {
        id: AgentId;
        detect: () => Promise<unknown>;
        buildSpawnSpec: () => Promise<unknown>;
        runTurn: (input: { prompt: string; emit: (ev: unknown) => void }) => Promise<unknown>;
      }>;
      detections: Record<AgentId, {
        id: AgentId;
        status: "ready" | "missing";
        binaryPath: string | null;
        runnerCommand: string | null;
        version: string | null;
        detail: string;
        checkedAt: string;
        models: Array<{ id: string; name: string; agentId: AgentId; supportedEfforts: [] }>;
      }>;
    };
    internals.detections.codex = {
      id: "codex",
      status: "ready",
      binaryPath: "/codex",
      runnerCommand: "/codex",
      version: "1.0.0",
      detail: "ok",
      checkedAt: "2026-12-14T00:00:00.000Z",
      models: [{ id: "gpt-test", name: "GPT-Test", agentId: "codex", supportedEfforts: [] }],
    };
    internals.adapters.codex = {
      id: "codex",
      detect: async () => internals.detections.codex,
      buildSpawnSpec: async () => ({ command: "codex", args: [], env: {}, preview: "codex" }),
      runTurn: async (input) => {
        capturedPrompts.push(input.prompt);
        input.emit({ type: "session", sessionId: "sess_codex_bs1" });
        input.emit({ type: "text_replace", text: "收到。" });
        return { exitCode: 0, aborted: false, commandPreview: "codex" };
      },
    };
    store.updateThreadSettings(thread.id, { model: "gpt-test" });

    const waitFinish = () =>
      new Promise<void>((resolve) => {
        const unsub = orchestrator.subscribe((ev) => {
          if (ev.type === "turn-finished" && ev.threadId === thread.id) {
            unsub();
            resolve();
          }
        });
      });

    // Turn 1: unrelated prompt -> `<project_rules>` has always rules, NO on-demand skill
    const t1Done = waitFinish();
    expect(
      (await orchestrator.sendMessage({ threadId: thread.id, prompt: "先看一下目录结构" })).ok,
    ).toBe(true);
    await t1Done;
    expect(capturedPrompts[0]).toContain("<project_rules>");
    expect(capturedPrompts[0]).toContain("ALPHA_ALWAYS_MARKER");
    expect(capturedPrompts[0]).not.toContain("ON_DEMAND_MIGRATION_RULE_BODY");

    // Turn 2 (resumed native session): triggers on-demand via keyword -> `<active_skills>` injects ONLY matched on-demand skill + non-secret settings (no `<project_rules>` repetition, no secret!)
    const t2Done = waitFinish();
    expect(
      (await orchestrator.sendMessage({ threadId: thread.id, prompt: "帮我检查 database migration SQL" })).ok,
    ).toBe(true);
    await t2Done;
    expect(capturedPrompts[1]).not.toContain("<project_rules>");
    expect(capturedPrompts[1]).toContain("<active_skills>");
    expect(capturedPrompts[1]).toContain("ON_DEMAND_MIGRATION_RULE_BODY");
    expect(capturedPrompts[1]).toContain("锁等待超时(ms): 1500");
    expect(capturedPrompts[1]).not.toContain("pg_super_secret_token_never_leak");

    // Turn 3 (resumed native session, unrelated): NEITHER `<project_rules>` NOR `<active_skills>`
    const t3Done = waitFinish();
    expect(
      (await orchestrator.sendMessage({ threadId: thread.id, prompt: "好的，谢谢" })).ok,
    ).toBe(true);
    await t3Done;
    expect(capturedPrompts[2]).not.toContain("<project_rules>");
    expect(capturedPrompts[2]).not.toContain("<active_skills>");
    expect(capturedPrompts[2]).not.toContain("ON_DEMAND_MIGRATION_RULE_BODY");
  });

  it("creates local custom skills safely across global & workspace scopes with overwrite, path, manifest, and sibling-ID guards (BS2)", () => {
    const root = makeTempDir("orch-plugin-create-local-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    const service = new PluginService(store, { globalPluginsDir });

    const notifiedPaths: Array<string | null> = [];
    service.subscribe((ws) => notifiedPaths.push(ws));

    // 1. Valid global creation with bundled rules/*.md + on-demand activation + case-insensitive file dedup
    const validManifest: PluginManifest = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "custom-api-guard",
      name: "Custom API Guard",
      version: "1.0.0",
      description: "团队自定义 API 审查技能",
      category: "review",
      settingsSchema: [
        { key: "STRICT_MODE", label: "严格模式", type: "boolean", defaultValue: true },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "custom-api",
            label: "API 契约检查",
            description: "核查接口入参与错误码",
            template: "请按团队规范核查以下 API 契约：\n",
          },
        ],
        skills: [
          {
            id: "api-rules",
            name: "API 契约准则",
            file: "rules/api.md",
            activation: "on-demand",
            keywords: ["openapi", "endpoint"],
            slashTriggers: ["custom-api"],
          },
        ],
      },
    };

    const createdGlobal = service.createLocalPlugin({
      manifest: validManifest,
      files: [
        { relativePath: "rules/api.md", content: "CUSTOM_API_RULE_V1: 所有接口必须显式校验入参。" },
        { relativePath: "RULES/API.MD", content: "DUPLICATE_SHOULD_BE_IGNORED" },
      ],
      scope: "global",
    });
    expect(createdGlobal.ok).toBe(true);
    expect(createdGlobal.plugin?.id).toBe("custom-api-guard");
    expect(createdGlobal.plugin?.scope).toBe("global");
    expect(createdGlobal.plugin?.enabled).toBe(true);
    expect(createdGlobal.plugin?.hasOnDemandSkills).toBe(true);
    expect(createdGlobal.snapshot.activeSlashCommands.some((c) => c.trigger === "custom-api")).toBe(
      true,
    );
    expect(
      fs.readFileSync(path.join(globalPluginsDir, "custom-api-guard", "rules", "api.md"), "utf8"),
    ).toBe("CUSTOM_API_RULE_V1: 所有接口必须显式校验入参。");
    expect(notifiedPaths).toEqual([null]);
    expect(
      service.getActiveRuleBlocks(workspaceDir, "codex", { promptText: "请帮我审一下 OpenAPI schema" }),
    ).toContain("CUSTOM_API_RULE_V1");

    // 2. Overwrite guard: overwrite=false rejects without mutating existing plugin; overwrite=true replaces cleanly
    const blockedOverwrite = service.createLocalPlugin({
      manifest: { ...validManifest, version: "1.1.0" },
      files: [{ relativePath: "rules/api.md", content: "CUSTOM_API_RULE_V2" }],
      scope: "global",
      overwrite: false,
    });
    expect(blockedOverwrite.ok).toBe(false);
    expect(blockedOverwrite.error).toContain("已存在");
    expect(
      fs.readFileSync(path.join(globalPluginsDir, "custom-api-guard", "rules", "api.md"), "utf8"),
    ).toContain("CUSTOM_API_RULE_V1");

    const allowedOverwrite = service.createLocalPlugin({
      manifest: { ...validManifest, version: "1.1.0" },
      files: [{ relativePath: "rules/api.md", content: "CUSTOM_API_RULE_V2" }],
      scope: "global",
      overwrite: true,
    });
    expect(allowedOverwrite.ok).toBe(true);
    expect(allowedOverwrite.plugin?.manifest.version).toBe("1.1.0");
    expect(
      fs.readFileSync(path.join(globalPluginsDir, "custom-api-guard", "rules", "api.md"), "utf8"),
    ).toBe("CUSTOM_API_RULE_V2");

    // 3. Valid workspace creation (overrides global record cleanly)
    const createdWs = service.createLocalPlugin({
      manifest: { ...validManifest, version: "2.0.0", name: "Workspace API Guard" },
      files: [{ relativePath: "rules/api.md", content: "WS_CUSTOM_API_RULE" }],
      scope: "workspace",
      workspacePath: workspaceDir,
    });
    expect(createdWs.ok).toBe(true);
    expect(createdWs.plugin?.scope).toBe("workspace");
    expect(createdWs.plugin?.shadowsGlobal).toBe(true);
    expect(
      service.getActiveRuleBlocks(workspaceDir, "codex", { promptText: "review endpoint" }),
    ).toContain("WS_CUSTOM_API_RULE");

    // 4. Security & validation rejections: invalid manifest, path traversal, manifest overwrite, missing skill file, missing/escaping workspace
    const badManifest = service.createLocalPlugin({
      manifest: { ...validManifest, id: "../bad-id" } as PluginManifest,
      scope: "global",
    });
    expect(badManifest.ok).toBe(false);
    expect(badManifest.error).toContain("校验失败");

    const traversalFile = service.createLocalPlugin({
      manifest: { ...validManifest, id: "traversal-test" },
      files: [
        { relativePath: "rules/api.md", content: "ok" },
        { relativePath: "../outside.md", content: "evil" },
      ],
      scope: "global",
    });
    expect(traversalFile.ok).toBe(false);
    expect(traversalFile.error).toContain("非法插件资源路径");
    expect(fs.existsSync(path.join(globalPluginsDir, "outside.md"))).toBe(false);

    const manifestOverwrite = service.createLocalPlugin({
      manifest: { ...validManifest, id: "overwrite-manifest-test" },
      files: [
        { relativePath: "rules/api.md", content: "ok" },
        { relativePath: "ORCHESTRATOR.PLUGIN.JSON", content: "{}" },
      ],
      scope: "global",
    });
    expect(manifestOverwrite.ok).toBe(false);
    expect(manifestOverwrite.error).toContain(PLUGIN_MANIFEST_FILENAME);

    const missingReferencedFile = service.createLocalPlugin({
      manifest: { ...validManifest, id: "missing-rule-ref" },
      files: [],
      scope: "global",
    });
    expect(missingReferencedFile.ok).toBe(false);
    expect(missingReferencedFile.error).toContain("rules/api.md");

    const missingWorkspace = service.createLocalPlugin({
      manifest: { ...validManifest, id: "ws-required-test" },
      files: [{ relativePath: "rules/api.md", content: "ok" }],
      scope: "workspace",
    });
    expect(missingWorkspace.ok).toBe(false);
    expect(missingWorkspace.error).toContain("工作区");

    const nonexistentWs = service.createLocalPlugin({
      manifest: { ...validManifest, id: "ws-nonexistent-test" },
      files: [{ relativePath: "rules/api.md", content: "ok" }],
      scope: "workspace",
      workspacePath: path.join(root, "does-not-exist-ws"),
    });
    expect(nonexistentWs.ok).toBe(false);
    expect(nonexistentWs.error).toContain("工作区目录不存在");

    // Unauthorized workspace directory is rejected by main IPC workspace authorization guard
    const unauthorizedWsDir = path.join(root, "unauthorized-ws");
    fs.mkdirSync(unauthorizedWsDir, { recursive: true });
    expect(isAuthorizedWorkspaceDirectory(unauthorizedWsDir, [workspaceDir])).toBe(false);
    expect(isAuthorizedWorkspaceDirectory(workspaceDir, [workspaceDir])).toBe(true);

    const escapingWs = path.join(root, "escaping-ws");
    const outsideDir = path.join(root, "outside-target");
    fs.mkdirSync(escapingWs, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(escapingWs, ".orchestrator"));
    const symlinkWsRes = service.createLocalPlugin({
      manifest: { ...validManifest, id: "symlink-ws-test" },
      files: [{ relativePath: "rules/api.md", content: "ok" }],
      scope: "workspace",
      workspacePath: escapingWs,
    });
    expect(symlinkWsRes.ok).toBe(false);
    expect(symlinkWsRes.error).toContain("安全限制");

    // 5. Duplicate-ID sibling directory guard in BOTH createLocalPlugin (even with overwrite=true) AND installMarketplacePlugin
    writePluginDir(globalPluginsDir, "custom-sibling-folder", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "interactive-clarifier",
      name: "Manual Sibling Clarifier",
      version: "1.0.0",
      description: "Manually placed under a different folder name",
      contributes: {
        skills: [{ id: "sib-rule", name: "Sibling Rule", content: "KEEP_ME" }],
      },
    });

    const createSiblingConflict = service.createLocalPlugin({
      manifest: {
        ...validManifest,
        id: "interactive-clarifier",
        contributes: {
          skills: [{ id: "s1", name: "S1", content: "NEW" }],
        },
      },
      scope: "global",
      overwrite: true,
    });
    expect(createSiblingConflict.ok).toBe(false);
    expect(createSiblingConflict.error).toContain("custom-sibling-folder");
    expect(fs.existsSync(path.join(globalPluginsDir, "interactive-clarifier"))).toBe(false);

    const installSiblingConflict = service.installMarketplacePlugin(
      "interactive-clarifier",
      "global",
    );
    expect(installSiblingConflict.ok).toBe(false);
    expect(installSiblingConflict.error).toContain("custom-sibling-folder");
    expect(fs.existsSync(path.join(globalPluginsDir, "interactive-clarifier"))).toBe(false);
  });

  it("deduplicates scanAll during toggle/settings/uninstall mutations and safely caches builtin marketplace entries (BS3)", () => {
    const root = makeTempDir("orch-plugin-bs3-dedup-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    const service = new PluginService(store, { globalPluginsDir });

    const created = service.createLocalPlugin({
      manifest: {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "bs3-dedup-plugin",
        name: "BS3 Dedup Plugin",
        version: "1.0.0",
        description: "Tests single-scan mutations and snapshot consistency",
        settingsSchema: [
          { key: "MODE", label: "模式", type: "string", defaultValue: "fast" },
          { key: "API_TOKEN", label: "API Token", type: "secret", required: true },
        ],
        contributes: {
          slashCommands: [
            { trigger: "bs3-cmd", label: "BS3 Cmd", description: "desc", template: "run bs3" },
          ],
          skills: [{ id: "bs3-skill", name: "BS3 Skill", content: "BS3_RULE_CONTENT" }],
          mcpServers: [
            {
              id: "bs3-mcp",
              name: "BS3 MCP",
              transport: "http",
              url: "https://mcp.example.com/sse",
              envKeys: ["API_TOKEN"],
            },
          ],
        },
      },
      scope: "global",
    });
    expect(created.ok).toBe(true);

    const scanSpy = vi.spyOn(
      service as unknown as { scanAll: (ws?: string | null) => unknown },
      "scanAll",
    );

    // 1. togglePlugin runs scanAll ONCE and returns a snapshot identical to fresh getSnapshot
    scanSpy.mockClear();
    const toggledOff = service.togglePlugin("bs3-dedup-plugin", false, workspaceDir);
    expect(toggledOff.ok).toBe(true);
    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(toggledOff.snapshot.installed.find((p) => p.id === "bs3-dedup-plugin")?.enabled).toBe(
      false,
    );
    expect(toggledOff.snapshot.activeSlashCommands).toEqual([]);
    expect(toggledOff.snapshot.ruleBudget?.activeAlwaysChars).toBe(0);

    // Non-existent plugin toggle also runs scanAll ONCE (not twice!)
    scanSpy.mockClear();
    const missingToggle = service.togglePlugin("no-such-plugin", true, workspaceDir);
    expect(missingToggle.ok).toBe(false);
    expect(scanSpy).toHaveBeenCalledTimes(1);

    // Toggle back on
    scanSpy.mockClear();
    const toggledOn = service.togglePlugin("bs3-dedup-plugin", true, workspaceDir);
    expect(toggledOn.ok).toBe(true);
    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(toggledOn.snapshot.activeSlashCommands.map((c) => c.trigger)).toEqual(["bs3-cmd"]);

    // 2. updatePluginSettings runs scanAll ONCE and refreshes settings, MCP configured status, warnings, and ruleBudget
    scanSpy.mockClear();
    const updated = service.updatePluginSettings(
      "bs3-dedup-plugin",
      { MODE: "thorough-audit-mode", API_TOKEN: "tok_live_secret" },
      workspaceDir,
    );
    expect(updated.ok).toBe(true);
    expect(scanSpy).toHaveBeenCalledTimes(1);
    const updatedRec = updated.snapshot.installed.find((p) => p.id === "bs3-dedup-plugin")!;
    expect(updatedRec.settings.MODE).toBe("thorough-audit-mode");
    expect(updatedRec.mcpStatuses[0]?.configured).toBe(true);
    expect(updatedRec.warnings).toEqual([]);

    // Compare mutated snapshot against a fresh scan to verify 100% consistency
    const freshAfterSettings = service.getSnapshot(workspaceDir);
    const freshRec = freshAfterSettings.installed.find((p) => p.id === "bs3-dedup-plugin")!;
    expect(updatedRec.ruleCharCount).toBe(freshRec.ruleCharCount);
    expect(updatedRec.alwaysRuleCharCount).toBe(freshRec.alwaysRuleCharCount);
    expect(updated.snapshot.ruleBudget).toEqual(freshAfterSettings.ruleBudget);

    // 3. uninstallPlugin runs scanAll ONCE post-removal and cleans persisted state
    scanSpy.mockClear();
    const uninstalled = service.uninstallPlugin("bs3-dedup-plugin", "global", workspaceDir);
    expect(uninstalled.ok).toBe(true);
    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(uninstalled.snapshot.installed.some((p) => p.id === "bs3-dedup-plugin")).toBe(false);
    expect(store.getPluginState("bs3-dedup-plugin")).toBeUndefined();

    // 4. Builtin marketplace cache isolation: mutating returned arrays never pollutes subsequent snapshots
    const snap1 = service.getSnapshot(workspaceDir);
    const firstTagCount = snap1.marketplace[0]!.tags.length;
    snap1.marketplace[0]!.tags.push("mutated-by-caller");
    snap1.marketplace[0]!.installed = true;
    const snap2 = service.getSnapshot(workspaceDir);
    expect(snap2.marketplace[0]!.tags).toHaveLength(firstTagCount);
    expect(snap2.marketplace[0]!.installed).toBe(false);
  });

  it("reuses scanned skill file content without double disk reads and excludes skill-less MCP/Adapter settings from rule blocks & budget (B9)", () => {
    const root = makeTempDir("orch-plugin-b9-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    const outsideDir = path.join(root, "outside");
    fs.mkdirSync(globalPluginsDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const service = new PluginService(store, { globalPluginsDir });
    const orchestrator = new AgentOrchestrator(store, undefined, service);

    // 1. Install skill-less MCP + External Adapter plugins and configure both non-secret and secret settings
    expect(service.installMarketplacePlugin("github-linear-mcp-starter", "global").ok).toBe(true);
    expect(service.installMarketplacePlugin("custom-agent-adapter-template", "global").ok).toBe(
      true,
    );
    const mcpUpdate = service.updatePluginSettings("github-linear-mcp-starter", {
      GITHUB_TOKEN: "ghp_b9_secret_token",
      GITHUB_DEFAULT_OWNER: "b9-acme-org",
    });
    expect(mcpUpdate.ok).toBe(true);
    const adapterUpdate = service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: "http://127.0.0.1:4310/v1/turn",
      CUSTOM_AGENT_API_KEY: "sk_b9_adapter_secret",
    });
    expect(adapterUpdate.ok).toBe(true);

    // Also add a skill-less slash-command-only plugin with default non-secret settings
    writePluginDir(globalPluginsDir, "slash-only-no-skills", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "slash-only-no-skills",
      name: "Slash Only Pack",
      version: "1.0.0",
      description: "Declares slash commands and settings, zero skills",
      settingsSchema: [
        { key: "TONE", label: "语气", type: "string", defaultValue: "formal" },
      ],
      contributes: {
        slashCommands: [
          {
            trigger: "quick-ping",
            label: "Quick Ping",
            description: "Simple prompt template",
            template: "Ping status.",
          },
        ],
      },
    });

    // Zero settings leak into `<project_rules>`, `alwaysRuleCharCount`, `ruleCharCount`, or `ruleBudget`
    const snap = service.getSnapshot(workspaceDir);
    for (const id of [
      "github-linear-mcp-starter",
      "custom-agent-adapter-template",
      "slash-only-no-skills",
    ]) {
      const rec = snap.installed.find((p) => p.id === id);
      expect(rec).toBeDefined();
      expect(rec?.alwaysRuleCharCount).toBe(0);
      expect(rec?.ruleCharCount).toBe(0);
    }
    expect(snap.ruleBudget?.activeAlwaysChars).toBe(0);
    expect(snap.ruleBudget?.truncatedPluginIds).toEqual([]);
    // updatePluginSettings snapshot also stayed consistent at 0
    expect(
      mcpUpdate.snapshot.installed.find((p) => p.id === "github-linear-mcp-starter")
        ?.alwaysRuleCharCount,
    ).toBe(0);
    expect(
      adapterUpdate.snapshot.installed.find((p) => p.id === "custom-agent-adapter-template")
        ?.alwaysRuleCharCount,
    ).toBe(0);
    expect(adapterUpdate.snapshot.ruleBudget?.activeAlwaysChars).toBe(0);

    const skillLessRules = service.getActiveRuleBlocks(workspaceDir, "codex", {
      promptText: "Use github and custom adapter",
    });
    expect(skillLessRules).toBe("");
    expect(
      orchestrator.resolveEffectiveRulesForRun(
        workspaceDir,
        "Base workspace rule only.",
        "codex",
        workspaceDir,
      ),
    ).toBe("Base workspace rule only.");

    // Runtime MCP env & adapter settings remain fully operational
    expect(service.resolveMcpServerEnv("github-linear-mcp-starter", "github-mcp")).toEqual({
      GITHUB_TOKEN: "ghp_b9_secret_token",
    });

    // 2. File-backed always + on-demand skills + workspace override: read each skill file ONCE per getActiveRuleBlocks call
    const wsPluginsDir = path.join(workspaceDir, ".orchestrator", "plugins");
    writePluginDir(
      globalPluginsDir,
      "cached-file-skill",
      {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "cached-file-skill",
        name: "Cached File Skill (Global)",
        version: "1.0.0",
        description: "Global version shadowed by workspace",
        contributes: {
          skills: [
            {
              id: "always-guide",
              name: "Always Guide",
              activation: "always",
              file: "rules/always.md",
            },
          ],
        },
      },
      {
        "rules/always.md": "GLOBAL_SHADOWED_CONTENT_SHOULD_NOT_WIN",
      },
    );

    const wsSkillDir = writePluginDir(
      wsPluginsDir,
      "cached-file-skill",
      {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "cached-file-skill",
        name: "Cached File Skill (Workspace)",
        version: "1.1.0",
        description: "Workspace override with always + on-demand file-backed skills",
        contributes: {
          skills: [
            {
              id: "always-guide",
              name: "Always Guide",
              activation: "always",
              content: "INLINE_PREFACE",
              file: "rules/always.md",
            },
            {
              id: "ondemand-guide",
              name: "OnDemand Guide",
              activation: "on-demand",
              keywords: ["cache-audit"],
              file: "rules/ondemand.md",
            },
          ],
        },
      },
      {
        "rules/always.md": "WS_ALWAYS_DISK_CONTENT_V1",
        "rules/ondemand.md": "WS_ONDEMAND_DISK_CONTENT_V1",
      },
    );

    // Also include a symlink-escaping skill file to ensure fail-closed & zero extra disk opens
    const outsideSecret = path.join(outsideDir, "escape.md");
    fs.writeFileSync(outsideSecret, "OUTSIDE_SECRET_B9", "utf8");
    const escapeDir = writePluginDir(globalPluginsDir, "b9-escape-skill", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "b9-escape-skill",
      name: "Escape Skill",
      version: "1.0.0",
      description: "Escaping symlink skill",
      contributes: {
        skills: [{ id: "bad", name: "Bad", file: "rules/escape.md" }],
      },
    });
    fs.mkdirSync(path.join(escapeDir, "rules"), { recursive: true });
    fs.symlinkSync(outsideSecret, path.join(escapeDir, "rules", "escape.md"));

    const realWsAlwaysPath = fs.realpathSync(path.join(wsSkillDir, "rules", "always.md"));
    const realWsOnDemandPath = fs.realpathSync(path.join(wsSkillDir, "rules", "ondemand.md"));
    const realOutsideSecretPath = fs.realpathSync(outsideSecret);

    const openSpy = vi.spyOn(fs, "openSync");
    try {
      const ruleBlocks = service.getActiveRuleBlocks(workspaceDir, "codex", {
        promptText: "请执行 cache-audit 检查",
      });

      expect(ruleBlocks).toContain("INLINE_PREFACE\n\nWS_ALWAYS_DISK_CONTENT_V1");
      expect(ruleBlocks).toContain("WS_ONDEMAND_DISK_CONTENT_V1");
      expect(ruleBlocks).not.toContain("GLOBAL_SHADOWED_CONTENT_SHOULD_NOT_WIN");
      expect(ruleBlocks).not.toContain("OUTSIDE_SECRET_B9");
      expect(ruleBlocks).not.toContain("b9-acme-org");
      expect(ruleBlocks).not.toContain("127.0.0.1:4310");

      const openedPaths = openSpy.mock.calls.map((call) => String(call[0]));
      expect(openedPaths.filter((p) => p === realWsAlwaysPath)).toHaveLength(1);
      expect(openedPaths.filter((p) => p === realWsOnDemandPath)).toHaveLength(1);
      expect(openedPaths.filter((p) => p === realOutsideSecretPath)).toHaveLength(0);

      // Updating the skill file on disk is reflected on the next scan without stale cross-call caching
      fs.writeFileSync(path.join(wsSkillDir, "rules", "always.md"), "WS_ALWAYS_DISK_CONTENT_V2", "utf8");
      openSpy.mockClear();
      const updatedRuleBlocks = service.getActiveRuleBlocks(workspaceDir, "codex");
      expect(updatedRuleBlocks).toContain("INLINE_PREFACE\n\nWS_ALWAYS_DISK_CONTENT_V2");
      expect(updatedRuleBlocks).not.toContain("WS_ALWAYS_DISK_CONTENT_V1");
      const secondOpenedPaths = openSpy.mock.calls.map((call) => String(call[0]));
      expect(secondOpenedPaths.filter((p) => p === realWsAlwaysPath)).toHaveLength(1);
    } finally {
      openSpy.mockRestore();
    }
  });

  it("preserves persisted plugin settings/secrets on uninstall while another registered workspace still holds an installed copy, and cleans up once all copies are removed (B10)", () => {
    const root = makeTempDir("orch-plugin-b10-multiws-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const wsA = path.join(root, "workspace-a");
    const wsB = path.join(root, "workspace-b");
    const wsDeleted = path.join(root, "workspace-deleted");
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.mkdirSync(wsDeleted, { recursive: true });

    // Register workspaces in LocalStore (including one later deleted on disk to ensure resilience)
    store.addWorkspace(wsA);
    store.addWorkspace(wsB);
    store.addWorkspace(wsDeleted);
    fs.rmSync(wsDeleted, { recursive: true, force: true });

    const service = new PluginService(store, { globalPluginsDir });

    // 1. Install workspace-scoped MCP plugin in BOTH Workspace A and Workspace B, then persist secret + setting
    expect(service.installMarketplacePlugin("github-linear-mcp-starter", "workspace", wsA).ok).toBe(
      true,
    );
    expect(service.installMarketplacePlugin("github-linear-mcp-starter", "workspace", wsB).ok).toBe(
      true,
    );
    expect(
      service.updatePluginSettings(
        "github-linear-mcp-starter",
        {
          GITHUB_TOKEN: "ghp_multi_ws_secret_12345",
          GITHUB_DEFAULT_OWNER: "shared-org",
        },
        wsA,
      ).ok,
    ).toBe(true);

    // Uninstall from Workspace A -> Workspace B still has it, so LocalStore settings/secrets MUST be preserved
    const uninstallA = service.uninstallPlugin("github-linear-mcp-starter", "workspace", wsA);
    expect(uninstallA.ok).toBe(true);
    expect(uninstallA.snapshot.installed.some((p) => p.id === "github-linear-mcp-starter")).toBe(
      false,
    );
    expect(store.getPluginState("github-linear-mcp-starter")?.settings).toEqual({
      GITHUB_TOKEN: "ghp_multi_ws_secret_12345",
      GITHUB_DEFAULT_OWNER: "shared-org",
    });
    expect(service.resolveMcpServerEnv("github-linear-mcp-starter", "github-mcp", wsB)).toEqual({
      GITHUB_TOKEN: "ghp_multi_ws_secret_12345",
    });
    expect(
      service
        .getActiveMcpServers(wsB)
        .find((s) => s.server.id === "github-mcp")?.configured,
    ).toBe(true);

    // Now uninstall from Workspace B too -> no copy remains anywhere -> persisted state & secrets MUST be wiped
    const uninstallB = service.uninstallPlugin("github-linear-mcp-starter", "workspace", wsB);
    expect(uninstallB.ok).toBe(true);
    expect(uninstallB.snapshot.installed.some((p) => p.id === "github-linear-mcp-starter")).toBe(
      false,
    );
    expect(store.getPluginState("github-linear-mcp-starter")).toBeUndefined();

    // 2. Uninstalling a GLOBAL copy while active workspace is Workspace A (which lacks it) MUST preserve state if Workspace B still holds a copy
    expect(service.installMarketplacePlugin("custom-agent-adapter-template", "global").ok).toBe(
      true,
    );
    expect(
      service.installMarketplacePlugin("custom-agent-adapter-template", "workspace", wsB).ok,
    ).toBe(true);
    expect(
      service.updatePluginSettings(
        "custom-agent-adapter-template",
        {
          CUSTOM_AGENT_ENDPOINT: "http://127.0.0.1:4310/v1/turn",
          CUSTOM_AGENT_API_KEY: "sk_preserved_for_wsb",
        },
        wsA,
      ).ok,
    ).toBe(true);

    const uninstallGlobal = service.uninstallPlugin(
      "custom-agent-adapter-template",
      "global",
      wsA,
    );
    expect(uninstallGlobal.ok).toBe(true);
    expect(store.getPluginState("custom-agent-adapter-template")?.settings.CUSTOM_AGENT_API_KEY).toBe(
      "sk_preserved_for_wsb",
    );
    const wsBRecord = service
      .getSnapshot(wsB)
      .installed.find((p) => p.id === "custom-agent-adapter-template");
    expect(wsBRecord?.settings.CUSTOM_AGENT_API_KEY).toBe("sk_preserved_for_wsb");

    // Removing the final copy from Workspace B cleans up persisted state completely
    expect(
      service.uninstallPlugin("custom-agent-adapter-template", "workspace", wsB).ok,
    ).toBe(true);
    expect(store.getPluginState("custom-agent-adapter-template")).toBeUndefined();

    // 3. Custom folder name (dir name !== manifest.id) in Workspace B still protects persisted state on Workspace A uninstall
    writePluginDir(path.join(wsA, ".orchestrator", "plugins"), "custom-folder-a", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "custom-dir-shared",
      name: "Custom Dir Shared",
      version: "1.0.0",
      description: "Shared across workspaces with mismatched folder names",
      settingsSchema: [{ key: "TOKEN", label: "Token", type: "secret" }],
      contributes: { skills: [{ id: "s1", name: "S1", content: "SHARED_RULE" }] },
    });
    writePluginDir(path.join(wsB, ".orchestrator", "plugins"), "custom-folder-b", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "custom-dir-shared",
      name: "Custom Dir Shared",
      version: "1.0.0",
      description: "Shared across workspaces with mismatched folder names",
      settingsSchema: [{ key: "TOKEN", label: "Token", type: "secret" }],
      contributes: { skills: [{ id: "s1", name: "S1", content: "SHARED_RULE" }] },
    });
    expect(service.updatePluginSettings("custom-dir-shared", { TOKEN: "tok_custom_dir" }, wsA).ok).toBe(
      true,
    );

    expect(service.uninstallPlugin("custom-dir-shared", "workspace", wsA).ok).toBe(true);
    expect(store.getPluginState("custom-dir-shared")?.settings.TOKEN).toBe("tok_custom_dir");

    expect(service.uninstallPlugin("custom-dir-shared", "workspace", wsB).ok).toBe(true);
    expect(store.getPluginState("custom-dir-shared")).toBeUndefined();
  });

  it("reports exact activatedSkills telemetry (always/slash/keyword + matchedToken) and truncatedPluginIds in resolveActiveRules", () => {
    const root = makeTempDir("orch-plugin-resolve-telemetry-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    const service = new PluginService(store, { globalPluginsDir });

    writePluginDir(globalPluginsDir, "alpha-core", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "alpha-core",
      name: "Alpha Core",
      version: "1.0.0",
      description: "Always-on compact core rule",
      contributes: {
        skills: [
          {
            id: "core-always",
            name: "Core Always",
            activation: "always",
            content: `ALPHA_CORE_BODY ${"A".repeat(200)}`,
          },
          {
            id: "claude-only-always",
            name: "Claude Only Always",
            activation: "always",
            agents: ["claude-code"],
            content: "CLAUDE_ONLY_BODY",
          },
        ],
      },
    });

    writePluginDir(globalPluginsDir, "beta-overflow", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "beta-overflow",
      name: "Beta Overflow",
      version: "1.0.0",
      description: "Second always-on rule that overflows tight caps",
      contributes: {
        skills: [
          {
            id: "beta-always",
            name: "Beta Always",
            activation: "always",
            content: `BETA_OVERFLOW_BODY ${"B".repeat(260)}`,
          },
        ],
      },
    });

    writePluginDir(globalPluginsDir, "db-ondemand", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "db-ondemand",
      name: "DB OnDemand",
      version: "1.0.0",
      description: "On-demand migration skill",
      contributes: {
        slashCommands: [
          {
            trigger: "db-migrate",
            label: "迁移审查",
            description: "审查数据库迁移",
            template: "{{first}} 请审查以下数据库变更的零停机迁移安全性：\n",
          },
        ],
        skills: [
          {
            id: "migration-guard",
            name: "零停机迁移准则",
            activation: "on-demand",
            keywords: ["零停机", "DDL"],
            slashTriggers: ["db-migrate", "ddl-check"],
            content: "MIGRATION_GUARD_BODY",
          },
        ],
      },
    });

    writePluginDir(globalPluginsDir, "unused-ondemand", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "unused-ondemand",
      name: "Unused OnDemand",
      version: "1.0.0",
      description: "Never triggered by unrelated prompts",
      contributes: {
        skills: [
          {
            id: "k8s-audit",
            name: "K8s Audit",
            activation: "on-demand",
            keywords: ["kubernetes"],
            slashTriggers: ["k8s-audit"],
            content: "K8S_BODY",
          },
        ],
      },
    });

    // 1. Explicit `/trigger` match records matchedBy: "slash", matchedToken: "/ddl-check" (and takes priority over keyword)
    const slashRes = service.resolveActiveRules({
      workspacePath: workspaceDir,
      agentId: "codex",
      promptText: "请用 /ddl-check 检查这次零停机 DDL 变更",
    });
    expect(slashRes.truncatedPluginIds).toEqual([]);
    expect(slashRes.activatedSkills).toEqual([
      {
        pluginId: "db-ondemand",
        pluginName: "DB OnDemand",
        skillId: "migration-guard",
        skillName: "零停机迁移准则",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "/ddl-check",
      },
      {
        pluginId: "alpha-core",
        pluginName: "Alpha Core",
        skillId: "core-always",
        skillName: "Core Always",
        activation: "always",
        matchedBy: "always",
      },
      {
        pluginId: "beta-overflow",
        pluginName: "Beta Overflow",
        skillId: "beta-always",
        skillName: "Beta Always",
        activation: "always",
        matchedBy: "always",
      },
    ]);
    // Backward-compatible wrapper returns byte-for-byte identical text
    expect(
      service.getActiveRuleBlocks(workspaceDir, "codex", {
        promptText: "请用 /ddl-check 检查这次零停机 DDL 变更",
      }),
    ).toBe(slashRes.text);

    // 2. Expanded slash command template header records matchedBy: "slash", matchedToken: "/db-migrate"
    const expandedTemplateRes = service.resolveActiveRules({
      workspacePath: workspaceDir,
      agentId: "codex",
      promptText: "@GPT-6.1-Sol 请审查以下数据库变更的零停机迁移安全性：\nALTER TABLE t ADD c INT;",
      onDemandOnly: true,
    });
    expect(expandedTemplateRes.activatedSkills).toEqual([
      {
        pluginId: "db-ondemand",
        pluginName: "DB OnDemand",
        skillId: "migration-guard",
        skillName: "零停机迁移准则",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "/db-migrate",
      },
    ]);
    expect(expandedTemplateRes.truncatedPluginIds).toEqual([]);

    // 3. Keyword match records matchedBy: "keyword" + exact skill keyword casing
    const keywordRes = service.resolveActiveRules({
      workspacePath: workspaceDir,
      agentId: "codex",
      promptText: "请帮我检查这段 ddl 语句有没有锁表风险",
      onDemandOnly: true,
    });
    expect(keywordRes.activatedSkills).toEqual([
      {
        pluginId: "db-ondemand",
        pluginName: "DB OnDemand",
        skillId: "migration-guard",
        skillName: "零停机迁移准则",
        activation: "on-demand",
        matchedBy: "keyword",
        matchedToken: "DDL",
      },
    ]);

    // 4. Agent-scoped skill included for claude-code and excluded for codex
    const claudeRes = service.resolveActiveRules({
      workspacePath: workspaceDir,
      agentId: "claude-code",
      promptText: "hello",
    });
    expect(claudeRes.activatedSkills.some((s) => s.skillId === "claude-only-always")).toBe(true);
    expect(claudeRes.activatedSkills.some((s) => s.pluginId === "unused-ondemand")).toBe(false);

    // 5. Tight budget excludes completely omitted skill from activatedSkills and records its plugin in truncatedPluginIds
    const tightRes = service.resolveActiveRules({
      workspacePath: workspaceDir,
      agentId: "codex",
      promptText: "hello",
      maxTotalChars: 270,
    });
    expect(tightRes.activatedSkills.map((s) => s.skillId)).toEqual(["core-always"]);
    expect(tightRes.activatedSkills.some((s) => s.skillId === "beta-always")).toBe(false);
    expect(tightRes.text).toContain("ALPHA_CORE_BODY");
    expect(tightRes.text).not.toContain("BETA_OVERFLOW_BODY");
    expect(tightRes.truncatedPluginIds).toEqual(["beta-overflow"]);
  });

  it("records deduplicated turn.activatedSkills in AgentOrchestrator across fresh, resumed, overflow-retry, manual retry, and group chat turns", async () => {
    const root = makeTempDir("orch-plugin-turn-telemetry-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const wsDir = path.join(root, "repo");
    fs.mkdirSync(wsDir, { recursive: true });

    const service = new PluginService(store, { globalPluginsDir });
    writePluginDir(globalPluginsDir, "core-always-pack", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "core-always-pack",
      name: "Core Always Pack",
      version: "1.0.0",
      description: "Always-on baseline rules",
      contributes: {
        skills: [
          {
            id: "always-base",
            name: "基础规范",
            activation: "always",
            content: "ALWAYS_BASE_GUIDELINE",
          },
        ],
      },
    });
    writePluginDir(globalPluginsDir, "db-migration-pack", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "db-migration-pack",
      name: "DB Migration Pack",
      version: "1.0.0",
      description: "On-demand DB migration skill",
      contributes: {
        skills: [
          {
            id: "migration-guard",
            name: "零停机迁移准则",
            activation: "on-demand",
            keywords: ["零停机"],
            slashTriggers: ["ddl-check"],
            content: "MIGRATION_ONDEMAND_GUIDELINE",
          },
        ],
      },
    });

    const ws = store.addWorkspace(wsDir);
    const thread = store.createThread(ws.id, "codex");
    const mockGitService = {
      captureCheckpointTree: async () => "tree_clean_sha",
      getCheckpointOrigin: async () => ({
        worktreeRoot: wsDir,
        gitDir: path.join(wsDir, ".git"),
        branch: "main",
        headSha: "b".repeat(40),
        scopePrefix: "",
      }),
      computeCheckpointStats: async () => ({
        changedFiles: 0,
        insertions: 0,
        deletions: 0,
        changedPaths: [],
      }),
    } as unknown as ConstructorParameters<typeof AgentOrchestrator>[1];
    const orchestrator = new AgentOrchestrator(store, mockGitService, service);

    let simulateOverflowOnce = false;
    let codexRunCount = 0;
    const internals = orchestrator as unknown as {
      adapters: Record<
        AgentId,
        {
          id: AgentId;
          readOnlyEnforcement: "sandbox";
          detect: () => Promise<unknown>;
          buildSpawnSpec: () => Promise<unknown>;
          runTurn: (input: {
            prompt: string;
            sessionId?: string;
            emit: (ev: unknown) => void;
          }) => Promise<unknown>;
        }
      >;
      detections: Record<
        AgentId,
        {
          id: AgentId;
          status: "ready" | "missing";
          binaryPath: string | null;
          runnerCommand: string | null;
          version: string | null;
          detail: string;
          checkedAt: string;
          models: Array<{ id: string; name: string; agentId: AgentId; supportedEfforts: string[] }>;
        }
      >;
    };
    const readyCodex = {
      id: "codex" as const,
      status: "ready" as const,
      binaryPath: "/codex",
      runnerCommand: "/codex",
      version: "1.0.0",
      detail: "ok",
      checkedAt: "2026-12-14T00:00:00.000Z",
      models: [{ id: "gpt-test", name: "GPT-Test", agentId: "codex" as const, supportedEfforts: [] }],
    };
    const readyClaude = {
      id: "claude-code" as const,
      status: "ready" as const,
      binaryPath: "/claude",
      runnerCommand: "/claude",
      version: "1.0.0",
      detail: "ok",
      checkedAt: "2026-12-14T00:00:00.000Z",
      models: [
        { id: "claude-test", name: "Claude-Test", agentId: "claude-code" as const, supportedEfforts: [] },
      ],
    };
    internals.detections.codex = readyCodex;
    internals.detections["claude-code"] = readyClaude;

    const makeMockAdapter = (agentId: "codex" | "claude-code") => ({
      id: agentId,
      readOnlyEnforcement: "sandbox" as const,
      detect: async () => (agentId === "codex" ? readyCodex : readyClaude),
      buildSpawnSpec: async () => ({ command: agentId, args: [], env: {}, preview: agentId }),
      runTurn: async (input: {
        prompt: string;
        sessionId?: string;
        emit: (ev: unknown) => void;
      }) => {
        if (agentId === "codex") codexRunCount += 1;
        if (agentId === "codex" && simulateOverflowOnce && input.sessionId) {
          simulateOverflowOnce = false;
          input.emit({ type: "error", message: "context_length_exceeded: maximum context length" });
          return { exitCode: 1, aborted: false, commandPreview: agentId };
        }
        input.emit({ type: "session", sessionId: `sess_${agentId}_${codexRunCount}` });
        input.emit({ type: "text_replace", text: `ok from ${agentId}` });
        return { exitCode: 0, aborted: false, commandPreview: agentId };
      },
    });
    internals.adapters.codex = makeMockAdapter("codex");
    internals.adapters["claude-code"] = makeMockAdapter("claude-code");
    store.updateThreadSettings(thread.id, { model: "gpt-test" });

    const waitFinish = (targetThreadId: string, expectedAssistantCount: number) =>
      new Promise<void>((resolve) => {
        let seen = 0;
        const unsub = orchestrator.subscribe((ev) => {
          if (ev.type === "turn-finished" && ev.threadId === targetThreadId) {
            seen += 1;
            if (seen >= expectedAssistantCount) {
              unsub();
              resolve();
            }
          }
        });
      });

    // Turn 1 (fresh session, unrelated prompt): records ONLY always skill
    const t1 = waitFinish(thread.id, 1);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "先看一下项目结构" })).ok).toBe(
      true,
    );
    await t1;
    const turn1 = store.getThread(thread.id)!.turns.filter((t) => t.role === "assistant")[0]!;
    expect(turn1.activatedSkills).toEqual([
      {
        pluginId: "core-always-pack",
        pluginName: "Core Always Pack",
        skillId: "always-base",
        skillName: "基础规范",
        activation: "always",
        matchedBy: "always",
      },
    ]);

    // Turn 2 (resumed native session, `/ddl-check` prompt): records ONLY matched on-demand skill (slash)
    const t2 = waitFinish(thread.id, 1);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "用 /ddl-check 审计" })).ok).toBe(
      true,
    );
    await t2;
    const turn2 = store.getThread(thread.id)!.turns.filter((t) => t.role === "assistant")[1]!;
    expect(turn2.activatedSkills).toEqual([
      {
        pluginId: "db-migration-pack",
        pluginName: "DB Migration Pack",
        skillId: "migration-guard",
        skillName: "零停机迁移准则",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "/ddl-check",
      },
    ]);

    // Turn 3 (resumed native session, keyword + reactive context-overflow auto-retry): deduplicated cleanly!
    simulateOverflowOnce = true;
    const runsBeforeT3 = codexRunCount;
    const t3 = waitFinish(thread.id, 1);
    expect(
      (await orchestrator.sendMessage({ threadId: thread.id, prompt: "检查这次零停机变更方案" })).ok,
    ).toBe(true);
    await t3;
    // Proves reactive context-overflow auto-retry actually executed twice within Turn 3
    expect(codexRunCount - runsBeforeT3).toBe(2);
    const turn3 = store.getThread(thread.id)!.turns.filter((t) => t.role === "assistant")[2]!;
    expect(turn3.status).toBe("completed");
    expect(turn3.compactedNotice).toBeTruthy();
    expect(turn3.activatedSkills).toEqual([
      {
        pluginId: "db-migration-pack",
        pluginName: "DB Migration Pack",
        skillId: "migration-guard",
        skillName: "零停机迁移准则",
        activation: "on-demand",
        matchedBy: "keyword",
        matchedToken: "零停机",
      },
    ]);

    // Turn 4 (resumed native session, unrelated prompt): no skills activated -> undefined
    const t4 = waitFinish(thread.id, 1);
    expect((await orchestrator.sendMessage({ threadId: thread.id, prompt: "好的，谢谢" })).ok).toBe(
      true,
    );
    await t4;
    const turn4 = store.getThread(thread.id)!.turns.filter((t) => t.role === "assistant")[3]!;
    expect(turn4.activatedSkills).toBeUndefined();

    // Manual retryTurn on Turn 2 replaces Turn 2 cleanly (resets stale session -> fresh turn injects slash + always, deduplicated)
    const retryWait = waitFinish(thread.id, 1);
    const retryRes = await orchestrator.retryTurn(thread.id, turn2.id);
    expect(retryRes.ok).toBe(true);
    await retryWait;
    const retriedTurn = store.getThread(thread.id)!.turns.filter((t) => t.role === "assistant").at(-1)!;
    expect(retriedTurn.activatedSkills).toEqual([
      {
        pluginId: "db-migration-pack",
        pluginName: "DB Migration Pack",
        skillId: "migration-guard",
        skillName: "零停机迁移准则",
        activation: "on-demand",
        matchedBy: "slash",
        matchedToken: "/ddl-check",
      },
      {
        pluginId: "core-always-pack",
        pluginName: "Core Always Pack",
        skillId: "always-base",
        skillName: "基础规范",
        activation: "always",
        matchedBy: "always",
      },
    ]);

    // Group chat broadcast turn records activatedSkills on every participant turn
    const groupThread = store.createGroupThread({
      workspaceId: ws.id,
      title: "技能遥测群聊",
      groupMode: "broadcast",
      members: [
        { id: "m_codex", handle: "Codex", role: "后端", agentId: "codex", model: "gpt-test" },
        { id: "m_claude", handle: "Claude", role: "审查", agentId: "claude-code", model: "claude-test" },
      ],
    });
    const groupWait = waitFinish(groupThread.id, 1);
    expect(
      (await orchestrator.sendMessage({ threadId: groupThread.id, prompt: "请评估零停机迁移方案" })).ok,
    ).toBe(true);
    await groupWait;
    const groupAssistants = store
      .getThread(groupThread.id)!
      .turns.filter((t) => t.role === "assistant");
    expect(groupAssistants).toHaveLength(2);
    for (const gTurn of groupAssistants) {
      expect(gTurn.activatedSkills?.map((s) => `${s.pluginId}:${s.skillId}:${s.matchedBy}`)).toEqual([
        "db-migration-pack:migration-guard:keyword",
        "core-always-pack:always-base:always",
      ]);
    }
  });

  it("exports portable, schema-compliant single-entry plugin bundles that round-trip through parseRemoteRegistryPayload and NEVER leak settings, secrets, stray files, or symlinks", () => {
    const root = makeTempDir("orch-plugin-export-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    const outsideDir = path.join(root, "outside");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const service = new PluginService(store, { globalPluginsDir });

    // 1. A local MCP plugin with a file-backed skill has both private and public user settings.
    const pluginId = "file-backed-mcp";
    const ruleFile = { relativePath: "rules/inspect.md", content: "# Inspect\nUse read-only queries." };
    const created = service.createLocalPlugin({
      scope: "global",
      manifest: {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: pluginId,
        name: "Inspection",
        description: "File-backed inspection rule",
        version: "1.0.0",
        settingsSchema: [
          { key: "DB_URL", label: "Connection string", type: "secret" },
          { key: "TARGET", label: "Target", type: "string" },
          { key: "MAX_ROWS", label: "Row limit", type: "number", defaultValue: 50 },
        ],
        contributes: {
          mcpServers: [
            {
              id: "inspect", name: "Inspect", transport: "stdio",
              command: "inspect", envKeys: ["DB_URL", "TARGET"],
            },
          ],
          skills: [
            {
              id: "inspect", name: "Inspect", activation: "on-demand",
              keywords: ["inspect-db"], file: ruleFile.relativePath,
            },
          ],
        },
      },
      files: [ruleFile],
    });
    expect(created.ok).toBe(true);
    expect(service.getActiveMcpServers()[0]).toMatchObject({
      configured: false,
      missingKeys: ["DB_URL", "TARGET"],
    });
    const settings = {
      DB_URL: "postgresql://ro:NEVER_EXPORT_SECRET@127.0.0.1:5432/prod",
      TARGET: "internal-db",
      MAX_ROWS: 91827,
    };
    expect(service.updatePluginSettings(pluginId, settings).ok).toBe(true);
    const statuses = service.getActiveMcpServers();
    expect(statuses[0]).toMatchObject({ configured: true, missingKeys: [] });
    expect(JSON.stringify(statuses)).not.toContain("NEVER_EXPORT_SECRET");
    expect(service.resolveMcpServerEnv(pluginId, "inspect")).toEqual({
      DB_URL: settings.DB_URL,
      TARGET: settings.TARGET,
    });
    expect(service.getActiveRuleBlocks()).toBe("");
    const rules = service.resolveActiveRules({ promptText: "inspect-db" }).text;
    expect(rules).toContain(ruleFile.content);
    expect(rules).toContain(settings.TARGET);
    expect(rules).toContain("Row limit: 91827");
    expect(rules).not.toContain("NEVER_EXPORT_SECRET");
    expect(rules).not.toContain("Connection string");

    const exported = service.exportPluginBundle({ pluginId, scope: "global" });
    expect(exported.ok).toBe(true);
    expect(exported.filename).toBe("file-backed-mcp-v1.0.0.orchestrator-plugin.json");
    expect(exported.bundleJson).not.toContain("NEVER_EXPORT_SECRET");
    expect(exported.bundleJson).not.toContain(settings.TARGET);
    expect(exported.bundleJson).not.toContain(String(settings.MAX_ROWS));

    const payload = JSON.parse(exported.bundleJson!);
    expect(payload.sdkVersion).toBe(PLUGIN_SDK_VERSION);
    expect(payload.schemaVersion).toBe(PLUGIN_SDK_VERSION);
    expect(payload.plugins).toHaveLength(1);
    const roundTrip = parseRemoteRegistryPayload(payload, { id: "reg_exported", name: "Test" });
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.skippedCount).toBe(0);
      expect(roundTrip.entries).toHaveLength(1);
      const [entry] = roundTrip.entries;
      expect(entry.id).toBe(pluginId);
      expect(entry.files).toEqual([ruleFile]);
      expect(entry.manifest.contributes.mcpServers?.[0].envKeys).toEqual(["DB_URL", "TARGET"]);
    }

    // 2. Skill-less MCP plugin (zero bundled files) exports cleanly & never leaks tokens/settings
    expect(service.installMarketplacePlugin("github-linear-mcp-starter", "global").ok).toBe(true);
    expect(
      service.updatePluginSettings("github-linear-mcp-starter", {
        GITHUB_TOKEN: "ghp_NEVER_EXPORT_TOKEN_999",
        GITHUB_DEFAULT_OWNER: "private-corp-org",
      }).ok,
    ).toBe(true);
    const exportedMcp = service.exportPluginBundle({
      pluginId: "github-linear-mcp-starter",
      scope: "global",
    });
    expect(exportedMcp.ok).toBe(true);
    expect(exportedMcp.bundleJson!).not.toContain("ghp_NEVER_EXPORT_TOKEN_999");
    expect(exportedMcp.bundleJson!).not.toContain("private-corp-org");
    const roundTripMcp = parseRemoteRegistryPayload(JSON.parse(exportedMcp.bundleJson!), {
      id: "reg_mcp",
      name: "MCP",
    });
    expect(roundTripMcp.ok).toBe(true);

    // 3. Workspace-scoped plugin under mismatched folder name + stray .env/secrets.json ignored + reinstallable in a fresh PluginService
    const wsPluginsDir = path.join(workspaceDir, ".orchestrator", "plugins");
    const customDir = writePluginDir(
      wsPluginsDir,
      "custom-export-folder",
      {
        sdkVersion: PLUGIN_SDK_VERSION,
        id: "portable-ws-pack",
        name: "Portable Workspace Pack",
        version: "2.1.0",
        description: "Workspace plugin for export round-trip",
        settingsSchema: [
          { key: "SECRET_KEY", label: "Secret", type: "secret" },
          { key: "CUSTOM_LABEL", label: "Label", type: "string", defaultValue: "default-val" },
        ],
        contributes: {
          skills: [
            {
              id: "ws-rule",
              name: "WS Rule",
              activation: "on-demand",
              keywords: ["export-test"],
              file: "rules/ws-rule.md",
            },
          ],
        },
      },
      {
        "rules/ws-rule.md": "# Portable Rule\nAlways validate inputs.",
        "README.md": "Plugin usage notes.",
        ".env": "DOTENV_SECRET_DO_NOT_EXPORT=1",
        "secrets.json": '{"apiKey":"STRAY_JSON_SECRET_DO_NOT_EXPORT"}',
      },
    );
    expect(
      service.updatePluginSettings(
        "portable-ws-pack",
        { SECRET_KEY: "sk_ws_secret_never_export", CUSTOM_LABEL: "user-persisted-label" },
        workspaceDir,
      ).ok,
    ).toBe(true);

    const exportedWs = service.exportPluginBundle({
      pluginId: "portable-ws-pack",
      scope: "workspace",
      workspacePath: workspaceDir,
    });
    expect(exportedWs.ok).toBe(true);
    expect(exportedWs.filename).toBe("portable-ws-pack-v2.1.0.orchestrator-plugin.json");
    expect(exportedWs.bundleJson!).not.toContain("sk_ws_secret_never_export");
    expect(exportedWs.bundleJson!).not.toContain("user-persisted-label");
    expect(exportedWs.bundleJson!).not.toContain("DOTENV_SECRET_DO_NOT_EXPORT");
    expect(exportedWs.bundleJson!).not.toContain("STRAY_JSON_SECRET_DO_NOT_EXPORT");
    const roundTripWs = parseRemoteRegistryPayload(JSON.parse(exportedWs.bundleJson!), {
      id: "reg_ws",
      name: "WS",
    });
    expect(roundTripWs.ok).toBe(true);
    if (roundTripWs.ok) {
      expect(roundTripWs.entries[0]!.files?.map((f) => f.relativePath)).toEqual([
        "README.md",
        "rules/ws-rule.md",
      ]);
      // Re-create from exported bundle into a clean destination PluginService
      const targetStore = new LocalStore(path.join(root, "target-state.json"));
      const targetService = new PluginService(targetStore, {
        globalPluginsDir: path.join(root, "target-global"),
      });
      const recreated = targetService.createLocalPlugin({
        manifest: roundTripWs.entries[0]!.manifest,
        files: roundTripWs.entries[0]!.files,
        scope: "global",
      });
      expect(recreated.ok).toBe(true);
      expect(
        targetService.getActiveRuleBlocks(undefined, "codex", { promptText: "run export-test" }),
      ).toContain("Always validate inputs.");
    }

    // 4. Security & fail-closed guards: escaping symlink skill file, missing file, invalid ID, unauthorized workspace
    const outsideSecretFile = path.join(outsideDir, "outside-secret.md");
    fs.writeFileSync(outsideSecretFile, "OUTSIDE_SECRET_EXPORT_TRAP", "utf8");
    const symlinkPluginDir = writePluginDir(globalPluginsDir, "symlink-export-trap", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "symlink-export-trap",
      name: "Symlink Export Trap",
      version: "1.0.0",
      description: "Contains escaping symlink rule file",
      contributes: {
        skills: [{ id: "trap", name: "Trap", file: "rules/trap.md" }],
      },
    });
    fs.mkdirSync(path.join(symlinkPluginDir, "rules"), { recursive: true });
    fs.symlinkSync(outsideSecretFile, path.join(symlinkPluginDir, "rules", "trap.md"));

    const symlinkExport = service.exportPluginBundle({
      pluginId: "symlink-export-trap",
      scope: "global",
    });
    expect(symlinkExport.ok).toBe(false);
    expect(symlinkExport.error).toContain("符号链接");
    expect(symlinkExport.bundleJson).toBeUndefined();

    // Missing declared skill file fails closed
    fs.rmSync(path.join(customDir, "rules", "ws-rule.md"));
    const missingFileExport = service.exportPluginBundle({
      pluginId: "portable-ws-pack",
      scope: "workspace",
      workspacePath: workspaceDir,
    });
    expect(missingFileExport.ok).toBe(false);
    expect(missingFileExport.error).toContain("rules/ws-rule.md");

    // Invalid ID & unauthorized workspace check
    expect(service.exportPluginBundle({ pluginId: "../escape", scope: "global" }).ok).toBe(false);
    expect(service.exportPluginBundle({ pluginId: "nonexistent-pack", scope: "global" }).ok).toBe(
      false,
    );
    expect(isAuthorizedWorkspaceDirectory(outsideDir, [workspaceDir])).toBe(false);
  });

  it("reads editable plugin source safely for in-app round-trip editing while rejecting symlink escapes and never leaking settings or secrets (P2)", () => {
    const root = makeTempDir("orch-plugin-read-source-p2-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    const outsideDir = path.join(root, "outside");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const service = new PluginService(store, { globalPluginsDir });

    // 1. Create a workspace skill plugin, persist secrets + custom settings, and verify round-trip edit
    const initialManifest: PluginManifest = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "editable-team-skill",
      name: "Editable Team Skill",
      version: "1.0.0",
      description: "Editable custom skill for P2 round-trip",
      settingsSchema: [
        { key: "TEAM_SECRET", label: "Team Secret", type: "secret" },
        { key: "TEAM_LABEL", label: "Team Label", type: "string", defaultValue: "core" },
      ],
      contributes: {
        skills: [
          {
            id: "editable-rule",
            name: "Editable Rule",
            activation: "on-demand",
            keywords: ["p2-edit"],
            file: "rules/editable.md",
          },
        ],
      },
    };
    expect(
      service.createLocalPlugin({
        manifest: initialManifest,
        files: [{ relativePath: "rules/editable.md", content: "ORIGINAL_RULE_V1" }],
        scope: "workspace",
        workspacePath: workspaceDir,
      }).ok,
    ).toBe(true);
    expect(
      service.updatePluginSettings(
        "editable-team-skill",
        { TEAM_SECRET: "sk_p2_secret_never_return", TEAM_LABEL: "user-persisted-value" },
        workspaceDir,
      ).ok,
    ).toBe(true);
    // Drop stray files inside plugin dir that MUST NOT be returned
    const pluginDir = path.join(workspaceDir, ".orchestrator", "plugins", "editable-team-skill");
    fs.writeFileSync(path.join(pluginDir, ".env"), "DOTENV_P2_LEAK=1", "utf8");
    fs.writeFileSync(path.join(pluginDir, "local.json"), '{"secret":"JSON_P2_LEAK"}', "utf8");

    const source = service.readPluginEditableSource({
      pluginId: "editable-team-skill",
      scope: "workspace",
      workspacePath: workspaceDir,
    });
    expect(source.ok).toBe(true);
    expect(source.manifest?.id).toBe("editable-team-skill");
    expect(source.files).toEqual([
      { relativePath: "rules/editable.md", content: "ORIGINAL_RULE_V1" },
    ]);
    const serialized = JSON.stringify(source);
    expect(serialized).not.toContain("sk_p2_secret_never_return");
    expect(serialized).not.toContain("user-persisted-value");
    expect(serialized).not.toContain("DOTENV_P2_LEAK");
    expect(serialized).not.toContain("JSON_P2_LEAK");

    // Round-trip in-app edit via createLocalPlugin(overwrite: true) takes live effect immediately
    const edited = service.createLocalPlugin({
      manifest: { ...source.manifest!, version: "1.0.1" },
      files: source.files!.map((f) => ({
        ...f,
        content: "UPDATED_IN_APP_RULE_V2",
      })),
      scope: "workspace",
      workspacePath: workspaceDir,
      overwrite: true,
    });
    expect(edited.ok).toBe(true);
    expect(
      service.getActiveRuleBlocks(workspaceDir, "codex", { promptText: "check p2-edit" }),
    ).toContain("UPDATED_IN_APP_RULE_V2");

    // 2. Symlink-escaping rule file is rejected fail-closed
    const outsideSecret = path.join(outsideDir, "secret.md");
    fs.writeFileSync(outsideSecret, "OUTSIDE_P2_SECRET", "utf8");
    const escapeDir = writePluginDir(globalPluginsDir, "p2-symlink-escape", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "p2-symlink-escape",
      name: "P2 Symlink Escape",
      version: "1.0.0",
      description: "Escaping symlink skill",
      contributes: { skills: [{ id: "s", name: "S", file: "rules/escape.md" }] },
    });
    fs.mkdirSync(path.join(escapeDir, "rules"), { recursive: true });
    fs.symlinkSync(outsideSecret, path.join(escapeDir, "rules", "escape.md"));

    const blocked = service.readPluginEditableSource({
      pluginId: "p2-symlink-escape",
      scope: "global",
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain("符号链接");
    expect(blocked.files).toBeUndefined();

    // 3. Invalid IDs & missing plugins fail cleanly
    expect(
      service.readPluginEditableSource({ pluginId: "../escape", scope: "global" }).ok,
    ).toBe(false);
    expect(
      service.readPluginEditableSource({ pluginId: "does-not-exist", scope: "global" }).ok,
    ).toBe(false);
  });

  it("probes external agent adapters safely across http-bridge, cli-ndjson, and mcp-agent while blocking SSRF redirects and never executing untrusted binaries or leaking secrets (P4)", async () => {
    const root = makeTempDir("orch-plugin-probe-p4-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    const outsideDir = path.join(root, "outside");
    fs.mkdirSync(globalPluginsDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // 1. Real loopback HTTP test server covering 200 HEAD, 405 HEAD -> 200 GET fallback, 405 POST-only, 401 auth, and 503 down
    const observedMethods: Record<string, string[]> = {};
    const server = http.createServer((req, res) => {
      const urlPath = req.url ?? "/";
      observedMethods[urlPath] = [...(observedMethods[urlPath] ?? []), req.method ?? "GET"];
      if (urlPath === "/ok") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      if (urlPath === "/head-405-get-200") {
        if (req.method === "HEAD") {
          res.writeHead(405);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ready":true}');
        return;
      }
      if (urlPath === "/post-only") {
        res.writeHead(405);
        res.end("POST only");
        return;
      }
      if (urlPath === "/auth") {
        res.writeHead(401);
        res.end("Unauthorized");
        return;
      }
      if (urlPath === "/down") {
        res.writeHead(503);
        res.end("Unavailable");
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
    });
    openServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const service = new PluginService(store, { globalPluginsDir, remoteFetchTimeoutMs: 4000 });

    // Install custom-agent-adapter-template and point CUSTOM_AGENT_ENDPOINT at our loopback endpoints
    expect(service.installMarketplacePlugin("custom-agent-adapter-template", "global").ok).toBe(
      true,
    );
    expect(
      service.updatePluginSettings("custom-agent-adapter-template", {
        CUSTOM_AGENT_ENDPOINT: `${baseUrl}/ok`,
        CUSTOM_AGENT_API_KEY: "sk_probe_secret_never_leak_777",
      }).ok,
    ).toBe(true);

    const okProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(okProbe.ok).toBe(true);
    expect(okProbe.reachable).toBe(true);
    expect(okProbe.protocol).toBe("http-bridge");
    expect(okProbe.statusCode).toBe(200);
    expect(okProbe.latencyMs).toBeGreaterThanOrEqual(0);
    expect(okProbe.resolvedTarget).toBe(`${baseUrl}/ok`);
    expect(JSON.stringify(okProbe)).not.toContain("sk_probe_secret_never_leak_777");

    // 405 on HEAD falls back to GET cleanly
    service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: `${baseUrl}/head-405-get-200`,
    });
    const fallbackProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(fallbackProbe.ok).toBe(true);
    expect(fallbackProbe.reachable).toBe(true);
    expect(fallbackProbe.statusCode).toBe(200);
    expect(observedMethods["/head-405-get-200"]).toEqual(["HEAD", "GET"]);

    // 405 on both HEAD and GET (POST-only /v1/turn) and 401 auth still report reachable without leaking secrets
    service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: `${baseUrl}/post-only`,
    });
    const postOnlyProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(postOnlyProbe.ok).toBe(true);
    expect(postOnlyProbe.reachable).toBe(true);
    expect(postOnlyProbe.statusCode).toBe(405);

    service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: `${baseUrl}/auth`,
    });
    const authProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(authProbe.ok).toBe(true);
    expect(authProbe.reachable).toBe(true);
    expect(authProbe.statusCode).toBe(401);
    expect(JSON.stringify(authProbe)).not.toContain("sk_probe_secret_never_leak_777");

    // 503 reports reachable: false
    service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: `${baseUrl}/down`,
    });
    const downProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(downProbe.ok).toBe(true);
    expect(downProbe.reachable).toBe(false);
    expect(downProbe.statusCode).toBe(503);

    // Unsafe non-HTTPS non-loopback endpoint rejected before fetching
    service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: "http://evil-remote.example.com/v1/turn",
    });
    const unsafeProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(unsafeProbe.ok).toBe(false);
    expect(unsafeProbe.reachable).toBe(false);
    expect(unsafeProbe.error).toContain("安全限制");

    // Unreachable closed loopback port returns reachable: false cleanly
    const closedServer = http.createServer();
    await new Promise<void>((resolve) => closedServer.listen(0, "127.0.0.1", () => resolve()));
    const closedPort = (closedServer.address() as { port: number }).port;
    await new Promise<void>((resolve) => closedServer.close(() => resolve()));
    service.updatePluginSettings("custom-agent-adapter-template", {
      CUSTOM_AGENT_ENDPOINT: `http://127.0.0.1:${closedPort}/v1/turn`,
    });
    const unreachableProbe = await service.probeExternalAdapter({
      pluginId: "custom-agent-adapter-template",
      adapterId: "local-http-agent",
      scope: "global",
    });
    expect(unreachableProbe.ok).toBe(true);
    expect(unreachableProbe.reachable).toBe(false);

    // 2. SSRF external->loopback & HTTPS->HTTP downgrade redirect protection + response body cancellation
    let cancelledBodies = 0;
    const redirectLocations = [
      "http://127.0.0.1:4310/internal",
      "https://127.0.0.1:4310/internal",
      "https://localhost/internal",
      "http://downgrade.example.com/v1/turn",
    ];
    let redirectIdx = 0;
    const ssrfDir = path.join(root, "ssrf-probe-plugins");
    writePluginDir(ssrfDir, "ext-http-adapter", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "ext-http-adapter",
      name: "External HTTP Adapter",
      version: "1.0.0",
      description: "External HTTPS adapter for SSRF probe checks",
      contributes: {
        agentAdapters: [
          {
            id: "ext-http",
            name: "Ext HTTP",
            protocol: "http-bridge",
            endpoint: "https://bridge.example.com/v1/turn",
          },
        ],
      },
    });
    const ssrfService = new PluginService(new LocalStore(path.join(root, "ssrf-probe-state.json")), {
      globalPluginsDir: ssrfDir,
      fetchImpl: (async () => {
        const location = redirectLocations[redirectIdx++]!;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
          },
          cancel() {
            cancelledBodies += 1;
          },
        });
        return new Response(body, { status: 302, headers: { location } });
      }) as typeof fetch,
    });
    for (let i = 0; i < redirectLocations.length; i += 1) {
      const blockedRedirect = await ssrfService.probeExternalAdapter({
        pluginId: "ext-http-adapter",
        adapterId: "ext-http",
        scope: "global",
      });
      expect(blockedRedirect.ok).toBe(false);
      expect(blockedRedirect.reachable).toBe(false);
      expect(blockedRedirect.error).toContain("安全限制");
    }
    expect(cancelledBodies).toBe(redirectLocations.length);

    // 3. cli-ndjson & mcp-agent probes check executable presence WITHOUT ever spawning/executing untrusted binaries
    const markerFile = path.join(root, "must-never-be-executed.txt");
    const fakeCliPath = path.join(root, "fake-agent-cli.sh");
    fs.writeFileSync(
      fakeCliPath,
      `#!/bin/sh\necho EXECUTED > ${JSON.stringify(markerFile)}\n`,
      "utf8",
    );
    fs.chmodSync(fakeCliPath, 0o755);

    const nonExecPath = path.join(root, "non-exec-file.sh");
    fs.writeFileSync(nonExecPath, "#!/bin/sh\nexit 0\n", "utf8");
    fs.chmodSync(nonExecPath, 0o644);

    writePluginDir(globalPluginsDir, "cli-and-mcp-adapters", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "cli-and-mcp-adapters",
      name: "CLI & MCP Adapters",
      version: "1.0.0",
      description: "Tests non-executing CLI & MCP adapter probes",
      contributes: {
        agentAdapters: [
          {
            id: "cli-found",
            name: "CLI Found",
            protocol: "cli-ndjson",
            command: fakeCliPath,
          },
          {
            id: "cli-missing",
            name: "CLI Missing",
            protocol: "cli-ndjson",
            command: "definitely-nonexistent-binary-orchestrator-p4",
          },
          {
            id: "cli-non-exec",
            name: "CLI Non-Exec",
            protocol: "cli-ndjson",
            command: nonExecPath,
          },
          {
            id: "mcp-http",
            name: "MCP HTTP",
            protocol: "mcp-agent",
            endpoint: `${baseUrl}/ok`,
          },
          {
            id: "mcp-cli",
            name: "MCP CLI",
            protocol: "mcp-agent",
            command: process.execPath,
          },
        ],
      },
    });

    const cliFound = await service.probeExternalAdapter({
      pluginId: "cli-and-mcp-adapters",
      adapterId: "cli-found",
      scope: "global",
    });
    expect(cliFound.ok).toBe(true);
    expect(cliFound.reachable).toBe(true);
    expect(cliFound.protocol).toBe("cli-ndjson");
    expect(cliFound.resolvedTarget).toBe(fakeCliPath);
    // CRITICAL SECURITY INVARIANT: binary was NEVER executed during probe
    expect(fs.existsSync(markerFile)).toBe(false);

    const cliMissing = await service.probeExternalAdapter({
      pluginId: "cli-and-mcp-adapters",
      adapterId: "cli-missing",
      scope: "global",
    });
    expect(cliMissing.ok).toBe(true);
    expect(cliMissing.reachable).toBe(false);
    expect(cliMissing.protocol).toBe("cli-ndjson");

    if (process.platform !== "win32") {
      const cliNonExec = await service.probeExternalAdapter({
        pluginId: "cli-and-mcp-adapters",
        adapterId: "cli-non-exec",
        scope: "global",
      });
      expect(cliNonExec.ok).toBe(true);
      expect(cliNonExec.reachable).toBe(false);
    }

    const mcpHttp = await service.probeExternalAdapter({
      pluginId: "cli-and-mcp-adapters",
      adapterId: "mcp-http",
      scope: "global",
    });
    expect(mcpHttp.ok).toBe(true);
    expect(mcpHttp.reachable).toBe(true);
    expect(mcpHttp.protocol).toBe("mcp-agent");
    expect(mcpHttp.statusCode).toBe(200);

    const mcpCli = await service.probeExternalAdapter({
      pluginId: "cli-and-mcp-adapters",
      adapterId: "mcp-cli",
      scope: "global",
    });
    expect(mcpCli.ok).toBe(true);
    expect(mcpCli.reachable).toBe(true);
    expect(mcpCli.protocol).toBe("mcp-agent");
    expect(mcpCli.resolvedTarget).toBe(process.execPath);

    // 4. Unknown adapterId / invalid pluginId fail cleanly
    const unknownAdapter = await service.probeExternalAdapter({
      pluginId: "cli-and-mcp-adapters",
      adapterId: "no-such-adapter",
      scope: "global",
    });
    expect(unknownAdapter.ok).toBe(false);
    expect(unknownAdapter.reachable).toBe(false);

    const badPluginId = await service.probeExternalAdapter({
      pluginId: "../escape",
      adapterId: "cli-found",
      scope: "global",
    });
    expect(badPluginId.ok).toBe(false);
    expect(badPluginId.reachable).toBe(false);
  });

  it("slims marketplace file previews in IPC snapshots while preserving complete installs and caches plugin root scans with instant invalidation on mutations/rescan/external edits (B16)", async () => {
    const root = makeTempDir("orch-plugin-b16-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });

    const longRemoteMarkdown = [
      "# 远程超长规则包",
      "",
      "- 第一条：所有 API 变更必须附带契约测试与回滚预案。",
      "- 第二条：所有异步任务必须设置超时与幂等键。",
      "",
      "## 详细规范正文",
      "段落内容：".repeat(300),
      "REMOTE_TAIL_SENTINEL_9999",
    ].join("\n");

    const mockRemoteFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          sdkVersion: PLUGIN_SDK_VERSION,
          name: "B16 Remote Registry",
          plugins: [
            {
              manifest: {
                sdkVersion: PLUGIN_SDK_VERSION,
                id: "b16-remote-long-pack",
                name: "B16 远程长规则包",
                version: "1.0.0",
                description: "验证快照裁剪与完整安装解耦",
                category: "review",
                contributes: {
                  skills: [
                    {
                      id: "remote-guide",
                      name: "远程长规则",
                      file: "rules/remote-guide.md",
                      activation: "always",
                    },
                  ],
                  slashCommands: [
                    {
                      trigger: "b16-remote",
                      label: "远程规则",
                      description: "触发远程规则",
                      template: "请遵循远程长规则执行。",
                    },
                  ],
                },
              },
              files: [
                {
                  relativePath: "rules/remote-guide.md",
                  content: longRemoteMarkdown,
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const service = new PluginService(store, {
      globalPluginsDir,
      fetchImpl: mockRemoteFetch,
    });

    const addRegRes = await service.addPluginRegistry({
      url: "https://plugins.example.com/b16-registry.json",
      workspacePath: workspaceDir,
    });
    expect(addRegRes.ok).toBe(true);

    // 1. IPC previews preserve short files and trim longer ones without changing the renderer snippet.
    const snapshot = service.getSnapshot(workspaceDir);
    const fullBuiltins = getBuiltinMarketplaceEntries();
    for (const fullEntry of fullBuiltins) {
      const snapEntry = snapshot.marketplace.find((m) => m.id === fullEntry.id);
      expect(snapEntry, `missing builtin "${fullEntry.id}" in snapshot`).toBeDefined();
      const fullFiles = fullEntry.files ?? [];
      expect(snapEntry?.files ?? []).toHaveLength(fullFiles.length);
      for (const [index, file] of fullFiles.entries()) {
        const preview = snapEntry!.files![index];
        expect(preview.relativePath).toBe(file.relativePath);
        expect(preview.content.length).toBeLessThanOrEqual(MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS);
        expect(file.content.startsWith(preview.content)).toBe(true);
        if (file.content.length <= MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS) {
          expect(preview.content).toBe(file.content);
        }
      }
      // Renderer pre-install 220-char preview snippet must remain identical!
      expect(extractMarketplacePreview(snapEntry!, 220)).toEqual(
        extractMarketplacePreview(fullEntry, 220),
      );
    }

    const slimRemoteEntry = snapshot.marketplace.find((m) => m.id === "b16-remote-long-pack");
    expect(slimRemoteEntry?.files?.[0]?.content.length).toBeLessThanOrEqual(
      MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS,
    );
    expect(slimRemoteEntry?.files?.[0]?.content).not.toContain("REMOTE_TAIL_SENTINEL_9999");

    // 2. Installing built-in AND remote plugins still materializes COMPLETE un-slimmed files on disk
    const builtinTarget = fullBuiltins.find(
      (e) => (e.files?.[0]?.content.length ?? 0) > MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS,
    )!;
    expect(builtinTarget).toBeDefined();
    const installBuiltinRes = service.installMarketplacePlugin(
      builtinTarget.id,
      "global",
      workspaceDir,
    );
    expect(installBuiltinRes.ok).toBe(true);
    const builtinDiskContent = fs.readFileSync(
      path.join(globalPluginsDir, builtinTarget.id, builtinTarget.files![0]!.relativePath),
      "utf8",
    );
    expect(builtinDiskContent).toBe(builtinTarget.files![0]!.content);
    expect(builtinDiskContent.length).toBeGreaterThan(MAX_SNAPSHOT_MARKETPLACE_FILE_PREVIEW_CHARS);

    const installRemoteRes = service.installMarketplacePlugin(
      "b16-remote-long-pack",
      "workspace",
      workspaceDir,
    );
    expect(installRemoteRes.ok).toBe(true);
    const remoteSkillDiskPath = path.join(
      workspaceDir,
      ".orchestrator",
      "plugins",
      "b16-remote-long-pack",
      "rules",
      "remote-guide.md",
    );
    expect(fs.readFileSync(remoteSkillDiskPath, "utf8")).toBe(longRemoteMarkdown);

    // 3. Root scan cache eliminates repeated sync file reads across resolveActiveRules / getActiveSlashCommands / getSnapshot
    const openSyncSpy = vi.spyOn(fs, "openSync");
    try {
      // Cache is already warm from installRemoteRes's post-install getSnapshot
      openSyncSpy.mockClear();
      const firstRules = service.resolveActiveRules({ workspacePath: workspaceDir });
      expect(firstRules.text).toContain("REMOTE_TAIL_SENTINEL_9999");
      const firstCmds = service.getActiveSlashCommands(workspaceDir);
      expect(firstCmds.some((c) => c.trigger === "b16-remote")).toBe(true);
      const secondRules = service.resolveActiveRules({ workspacePath: workspaceDir });
      expect(secondRules.text).toBe(firstRules.text);
      const cachedSnap = service.getSnapshot(workspaceDir);
      expect(cachedSnap.installed).toHaveLength(2);
      // Zero plugin manifest/rule file openSync calls on warm cache hits!
      expect(openSyncSpy).not.toHaveBeenCalled();

      // 4. Explicit rescan() invalidates cache and performs a fresh disk read
      openSyncSpy.mockClear();
      const rescanned = service.rescan(workspaceDir);
      expect(rescanned.installed).toHaveLength(2);
      expect(openSyncSpy.mock.calls.length).toBeGreaterThanOrEqual(4);

      // Immediately warm again after rescan()
      openSyncSpy.mockClear();
      expect(service.resolveActiveRules({ workspacePath: workspaceDir }).text).toContain(
        "REMOTE_TAIL_SENTINEL_9999",
      );
      expect(openSyncSpy).not.toHaveBeenCalled();

      // 5. External direct disk edit to a skill file is detected automatically via mtime/size stamp without rescan()
      const editedRemoteMarkdown = `${longRemoteMarkdown}\nEXTERNAL_DISK_EDIT_SENTINEL_777`;
      fs.writeFileSync(remoteSkillDiskPath, editedRemoteMarkdown, "utf8");
      const futureTime = new Date(Date.now() + 2_000);
      fs.utimesSync(remoteSkillDiskPath, futureTime, futureTime);

      openSyncSpy.mockClear();
      const afterExternalEdit = service.resolveActiveRules({ workspacePath: workspaceDir });
      expect(afterExternalEdit.text).toContain("EXTERNAL_DISK_EDIT_SENTINEL_777");
      expect(openSyncSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

      // 6. Mutations (togglePlugin / uninstallPlugin) invalidate cache cleanly
      const toggleOff = service.togglePlugin("b16-remote-long-pack", false, workspaceDir);
      expect(toggleOff.ok).toBe(true);
      const afterToggleOff = service.resolveActiveRules({ workspacePath: workspaceDir });
      expect(afterToggleOff.text).not.toContain("EXTERNAL_DISK_EDIT_SENTINEL_777");

      const uninstallRes = service.uninstallPlugin("b16-remote-long-pack", "workspace", workspaceDir);
      expect(uninstallRes.ok).toBe(true);
      expect(uninstallRes.snapshot.installed.some((p) => p.id === "b16-remote-long-pack")).toBe(
        false,
      );
      expect(service.getActiveSlashCommands(workspaceDir).some((c) => c.trigger === "b16-remote")).toBe(
        false,
      );
    } finally {
      openSyncSpy.mockRestore();
    }
  });

  it("blocks expanded loopback/private/IMDS/IPv6-mapped SSRF & DNS rebinding, enforces canonical URL dedupe and registry cap, and refreshes registries with bounded concurrency (B22)", async () => {
    // 1. Expanded loopback classifier & private/metadata IP blocker
    for (const loopbackUrl of [
      "https://127.0.0.1/",
      "https://127.0.0.2/admin",
      "https://127.255.255.254/",
      "https://localhost./",
      "https://sub.localhost/api",
      "https://[::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://[::ffff:127.0.0.2]/",
      "http://127.0.0.1:4310/bridge",
    ]) {
      expect(isLoopbackPluginUrl(loopbackUrl), loopbackUrl).toBe(true);
      expect(isSafePluginUrl(loopbackUrl, true), `allowLoopback=true ${loopbackUrl}`).toBe(true);
      expect(isSafePluginUrl(loopbackUrl, false), `allowLoopback=false ${loopbackUrl}`).toBe(false);
    }

    for (const restrictedUrl of [
      "https://0.0.0.0/",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/",
      "https://172.16.0.1/",
      "https://192.168.1.1/",
      "https://100.64.0.1/",
      "https://[fc00::1]/",
      "https://[fd12:3456::1]/",
      "https://[fe80::1]/",
      "https://[::]/",
      "https://[::ffff:10.0.0.1]/",
      "https://[::ffff:169.254.169.254]/",
      "https://metadata.google.internal/",
    ]) {
      expect(isSafePluginUrl(restrictedUrl, true), `blocked ${restrictedUrl}`).toBe(false);
      expect(isSafePluginUrl(restrictedUrl, false), `blocked(false) ${restrictedUrl}`).toBe(false);
    }

    expect(isSafePluginUrl("https://plugins.example.com/registry.json", true)).toBe(true);
    expect(isSafePluginUrl("https://plugins.example.com/registry.json", false)).toBe(true);

    // 2. DNS-rebinding protection and 302 SSRF redirect blocking in both registry fetch & adapter probe
    const root = makeTempDir("orch-plugin-b22-");
    const store = new LocalStore(path.join(root, "state.json"));
    const globalPluginsDir = path.join(root, "global-plugins");

    let fetchCalls = 0;
    const dnsRebindRecords = new Map<string, Array<{ address: string }>>([
      ["rebind-loopback.example.com", [{ address: "127.0.0.2" }]],
      ["rebind-imds.example.com", [{ address: "169.254.169.254" }]],
      ["rebind-private.example.com", [{ address: "10.0.0.5" }]],
      ["rebind-v6mapped.example.com", [{ address: "::ffff:192.168.1.1" }]],
      ["public-redirect.example.com", [{ address: "93.184.216.34" }]],
      ["public-ok.example.com", [{ address: "93.184.216.34" }]],
    ]);

    const redirectTargets = [
      "https://127.0.0.2/secret",
      "https://localhost./secret",
      "https://[::ffff:127.0.0.1]/secret",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.1/internal",
    ];
    let redirectIdx = 0;

    const guardedService = new PluginService(store, {
      globalPluginsDir,
      dnsLookupImpl: async (hostname) => dnsRebindRecords.get(hostname) ?? [{ address: "93.184.216.34" }],
      fetchImpl: async (inputUrl) => {
        fetchCalls += 1;
        const urlStr = String(inputUrl);
        if (urlStr.includes("public-redirect.example.com")) {
          const target = redirectTargets[redirectIdx % redirectTargets.length]!;
          redirectIdx += 1;
          return new Response(null, { status: 302, headers: { location: target } });
        }
        return new Response(
          JSON.stringify({ sdkVersion: PLUGIN_SDK_VERSION, name: "Public OK", plugins: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    // Direct restricted IPs rejected before storage/fetch
    for (const badReg of [
      "https://169.254.169.254/reg.json",
      "https://0.0.0.0/reg.json",
      "https://10.0.0.1/reg.json",
      "https://[::ffff:10.0.0.1]/reg.json",
    ]) {
      const res = await guardedService.addPluginRegistry({ url: badReg });
      expect(res.ok).toBe(false);
    }
    expect(fetchCalls).toBe(0);

    // DNS rebinding hosts blocked BEFORE fetchImpl runs
    for (const rebindHost of [
      "rebind-loopback.example.com",
      "rebind-imds.example.com",
      "rebind-private.example.com",
      "rebind-v6mapped.example.com",
    ]) {
      const regRes = await guardedService.addPluginRegistry({
        url: `https://${rebindHost}/reg.json`,
      });
      expect(regRes.ok).toBe(true);
      expect(regRes.fetchError).toContain("DNS 重绑定");
      guardedService.removePluginRegistry(regRes.registry!.id);
    }
    expect(fetchCalls).toBe(0);

    // 302 redirects to 127.0.0.2 / localhost. / [::ffff:127.0.0.1] / 169.254.169.254 / 10.0.0.1 all blocked
    for (let i = 0; i < redirectTargets.length; i += 1) {
      const res = await guardedService.addPluginRegistry({
        url: `https://public-redirect.example.com/r-${i}.json`,
      });
      expect(res.ok).toBe(true);
      expect(res.fetchError).toContain("安全限制");
      guardedService.removePluginRegistry(res.registry!.id);
    }

    // Adapter probe also blocks DNS rebinding before fetch
    writePluginDir(globalPluginsDir, "b22-probe-plugin", {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "b22-probe-plugin",
      name: "B22 Probe",
      version: "1.0.0",
      description: "DNS rebinding probe test",
      category: "adapter",
      contributes: {
        agentAdapters: [
          {
            id: "rebind-http",
            name: "Rebind HTTP",
            protocol: "http-bridge",
            endpoint: "https://rebind-imds.example.com/v1/run",
          },
        ],
      },
    });
    fetchCalls = 0;
    const probeBlocked = await guardedService.probeExternalAdapter({
      pluginId: "b22-probe-plugin",
      adapterId: "rebind-http",
      scope: "global",
    });
    expect(probeBlocked.ok).toBe(false);
    expect(probeBlocked.reachable).toBe(false);
    expect(probeBlocked.error).toContain("DNS 重绑定");
    expect(fetchCalls).toBe(0);

    // 3. Canonical URL deduplication + registry cap (MAX_PLUGIN_REGISTRIES = 20)
    const firstCanonical = await guardedService.addPluginRegistry({
      url: "https://PUBLIC-OK.EXAMPLE.COM:443/catalog.json#section",
    });
    expect(firstCanonical.ok).toBe(true);
    expect(firstCanonical.registry?.url).toBe("https://public-ok.example.com/catalog.json");

    const dupCanonical = await guardedService.addPluginRegistry({
      url: "https://public-ok.example.com/catalog.json",
    });
    expect(dupCanonical.ok).toBe(false);
    expect(dupCanonical.error).toContain("已存在");

    for (let i = 1; i < MAX_PLUGIN_REGISTRIES; i += 1) {
      const added = await guardedService.addPluginRegistry({
        url: `https://public-ok.example.com/reg-${i}.json`,
      });
      expect(added.ok).toBe(true);
    }
    const overflowReg = await guardedService.addPluginRegistry({
      url: "https://public-ok.example.com/reg-overflow.json",
    });
    expect(overflowReg.ok).toBe(false);
    expect(overflowReg.error).toContain("上限");

    // 4. Bounded concurrency (<= 3) in refreshPluginRegistries
    const concRoot = makeTempDir("orch-plugin-b22-conc-");
    const concStore = new LocalStore(path.join(concRoot, "state.json"));
    let inFlight = 0;
    let maxInFlight = 0;
    const concService = new PluginService(concStore, {
      globalPluginsDir: path.join(concRoot, "plugins"),
      dnsLookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async () => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 35));
        inFlight -= 1;
        return new Response(
          JSON.stringify({ sdkVersion: PLUGIN_SDK_VERSION, name: "Concurrent Reg", plugins: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    for (let i = 0; i < 6; i += 1) {
      const added = await concService.addPluginRegistry({
        url: `https://public-ok.example.com/c-${i}.json`,
      });
      expect(added.ok).toBe(true);
    }
    inFlight = 0;
    maxInFlight = 0;
    const refreshed = await concService.refreshPluginRegistries();
    expect(refreshed.ok).toBe(true);
    expect(refreshed.errors).toEqual([]);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(3);
  });

  it("skips dotfiles and dot-directories when importing a local plugin directory", () => {
    const root = makeTempDir("orch-plugin-dotfile-");
    const sourceDir = path.join(root, "src-plugin");
    const globalPluginsDir = path.join(root, "plugins");
    fs.mkdirSync(path.join(sourceDir, ".git"), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, "rules"), { recursive: true });
    fs.writeFileSync(path.join(sourceDir, ".env"), "API_KEY=secret\n", "utf8");
    fs.writeFileSync(path.join(sourceDir, ".git", "config"), "[core]\n", "utf8");
    fs.writeFileSync(path.join(sourceDir, "rules", "guide.md"), "# Guide\nSafe rule\n", "utf8");
    fs.writeFileSync(
      path.join(sourceDir, PLUGIN_MANIFEST_FILENAME),
      JSON.stringify(
        {
          sdkVersion: PLUGIN_SDK_VERSION,
          id: "dotfile-filtered-pack",
          name: "Dotfile Filtered Pack",
          version: "1.0.0",
          description: "Verifies dotfiles are excluded during import.",
          contributes: {
            skills: [
              {
                id: "guide",
                name: "Guide",
                file: "rules/guide.md",
                activation: "on-demand",
                keywords: ["dotfile-import-check"],
              },
            ],
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const store = new LocalStore(path.join(root, "state.json"));
    const service = new PluginService(store, { globalPluginsDir });
    const imported = service.importLocalPlugin(sourceDir, "global");
    expect(imported.ok, imported.error).toBe(true);

    const installedDir = path.join(globalPluginsDir, "dotfile-filtered-pack");
    expect(fs.existsSync(path.join(installedDir, PLUGIN_MANIFEST_FILENAME))).toBe(true);
    expect(fs.existsSync(path.join(installedDir, "rules", "guide.md"))).toBe(true);
    expect(fs.existsSync(path.join(installedDir, ".env"))).toBe(false);
    expect(fs.existsSync(path.join(installedDir, ".git"))).toBe(false);
  });

  it("blocks copy-time symlink swaps & size-cap overflows and keeps remote registry cache atomic on store save failure (B34)", async () => {
    const root = makeTempDir("orch-b34-plugin-");
    const outsideFile = path.join(root, "secret.txt");
    fs.writeFileSync(outsideFile, "SECRET_DATA", "utf8");

    // 1. Copy-time O_NOFOLLOW symlink rejection, size cap enforcement, and wx no-overwrite
    const symlinkSrc = path.join(root, "swapped.md");
    fs.symlinkSync(outsideFile, symlinkSrc);
    const destDir = path.join(root, "staging");
    fs.mkdirSync(destDir, { recursive: true });
    expect(() =>
      copyImportedFileBounded(symlinkSrc, path.join(destDir, "swapped.md"), "swapped.md", 1024, 2048),
    ).toThrow(/符号链接|ELOOP/);
    expect(fs.existsSync(path.join(destDir, "swapped.md"))).toBe(false);

    const bigFile = path.join(root, "big.md");
    fs.writeFileSync(bigFile, "x".repeat(200), "utf8");
    expect(() =>
      copyImportedFileBounded(bigFile, path.join(destDir, "big.md"), "big.md", 100, 1000),
    ).toThrow(/单文件上限/);
    expect(() =>
      copyImportedFileBounded(bigFile, path.join(destDir, "big2.md"), "big2.md", 500, 150),
    ).toThrow(/总大小超过上限/);

    const okFile = path.join(root, "ok.md");
    fs.writeFileSync(okFile, "hello", "utf8");
    const copiedBytes = copyImportedFileBounded(okFile, path.join(destDir, "ok.md"), "ok.md", 500, 500);
    expect(copiedBytes).toBe(5);
    // wx flag rejects overwriting an existing destination
    expect(() =>
      copyImportedFileBounded(okFile, path.join(destDir, "ok.md"), "ok.md", 500, 500),
    ).toThrow(/EEXIST/);

    // 2. addPluginRegistry / removePluginRegistry must NOT desync remoteEntriesByRegistryId when store save throws
    const store = new LocalStore(path.join(root, "state.json"));
    const remotePayload = {
      sdkVersion: PLUGIN_SDK_VERSION,
      name: "Atomic Remote",
      plugins: [
        {
          id: "atomic-remote-pack",
          name: "Atomic Remote Pack",
          version: "1.0.0",
          description: "Test cache atomicity",
          manifest: {
            sdkVersion: PLUGIN_SDK_VERSION,
            id: "atomic-remote-pack",
            name: "Atomic Remote Pack",
            version: "1.0.0",
            description: "Test cache atomicity",
            contributes: {
              skills: [
                {
                  id: "s1",
                  name: "S1",
                  activation: "on-demand",
                  keywords: ["atomic-remote-kw"],
                  content: "Atomic rule",
                },
              ],
            },
          },
        },
      ],
    };

    const service = new PluginService(store, {
      globalPluginsDir: path.join(root, "plugins"),
      dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: (async () =>
        new Response(JSON.stringify(remotePayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch,
    });

    // Simulate savePluginRegistries failure during addPluginRegistry -> cache MUST NOT leak phantom entries
    const origSave = store.savePluginRegistries.bind(store);
    store.savePluginRegistries = () => {
      throw new Error("simulated ENOSPC on add");
    };
    await expect(
      service.addPluginRegistry({ url: "https://atomic.example.com/registry.json" }),
    ).rejects.toThrow("ENOSPC on add");
    expect(
      service.getSnapshot().marketplace.some((item) => item.id === "atomic-remote-pack"),
    ).toBe(false);

    // Restore save -> add succeeds cleanly and populates cache
    store.savePluginRegistries = origSave;
    const added = await service.addPluginRegistry({ url: "https://atomic.example.com/registry.json" });
    expect(added.ok).toBe(true);
    expect(
      service.getSnapshot().marketplace.some((item) => item.id === "atomic-remote-pack"),
    ).toBe(true);

    // Simulate savePluginRegistries failure during removePluginRegistry -> cache MUST remain intact!
    store.savePluginRegistries = () => {
      throw new Error("simulated ENOSPC on remove");
    };
    expect(() => service.removePluginRegistry(added.registry!.id)).toThrow("ENOSPC on remove");
    expect(
      service.getSnapshot().marketplace.some((item) => item.id === "atomic-remote-pack"),
    ).toBe(true);

    // Restore save -> remove succeeds and clears cache
    store.savePluginRegistries = origSave;
    const removed = service.removePluginRegistry(added.registry!.id);
    expect(removed.ok).toBe(true);
    expect(
      service.getSnapshot().marketplace.some((item) => item.id === "atomic-remote-pack"),
    ).toBe(false);
  });
});
