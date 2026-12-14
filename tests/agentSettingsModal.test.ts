import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_ORDER,
  createDefaultAgentConfigs,
  createDefaultPreferences,
  createDefaultSlashCommands,
  type AgentDetection,
  type AgentId,
} from "../shared/types";
import {
  AgentSettingsModal,
  isValidEnvVarKey,
  nextUniqueSlashTrigger,
  parseEnvVars,
  resolveSettingsModalCloseAction,
  serializeEnvVars,
  shouldFlashSettingsSavedTip,
  validateAndNormalizeSlashCommands,
  validateAndParseEnvVars,
} from "../src/components/AgentSettingsModal";

function makeDetections(): Record<AgentId, AgentDetection> {
  const result = {} as Record<AgentId, AgentDetection>;
  for (const id of AGENT_ORDER) {
    result[id] = {
      id,
      status: id === "claude-code" ? "ready" : "missing",
      binaryPath: id === "claude-code" ? "/usr/local/bin/claude" : null,
      runnerCommand: id === "claude-code" ? "claude" : null,
      version: id === "claude-code" ? "1.0.0" : null,
      detail: id === "claude-code" ? "Ready" : "Not found",
      checkedAt: "2026-12-14T00:00:00Z",
      models: [],
    };
  }
  return result;
}

describe("AgentSettingsModal env var parser hardening (F18)", () => {
  it("parses valid env lines into a prototype-free container and preserves values with '='", () => {
    const parsed = parseEnvVars(
      [
        "# comment line",
        "   ",
        "FOO=bar",
        " _PRIVATE_KEY_2 = token=abc==123 ",
        "EMPTY_VAL=",
        "FOO=updated",
      ].join("\r\n"),
    );

    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect("__proto__" in parsed).toBe(false);
    expect("constructor" in parsed).toBe(false);
    expect("prototype" in parsed).toBe(false);
    expect({ ...parsed }).toEqual({
      FOO: "updated",
      _PRIVATE_KEY_2: "token=abc==123",
      EMPTY_VAL: "",
    });
  });

  it("rejects prototype pollution keys and invalid env variable names", () => {
    const parsed = parseEnvVars(
      [
        "__proto__=polluted",
        "constructor=evil",
        "prototype=evil",
        "123INVALID=1",
        "BAD-KEY=2",
        "BAD KEY=3",
        "export VALID_KEY=4",
        "A.B=5",
        "$VAR=6",
        "=no_key",
        "NO_EQUALS_SIGN",
        "VALID_KEY_1=ok",
      ].join("\n"),
    );

    expect(Object.keys(parsed)).toEqual(["VALID_KEY_1"]);
    expect(parsed.VALID_KEY_1).toBe("ok");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(isValidEnvVarKey("__proto__")).toBe(false);
    expect(isValidEnvVarKey("constructor")).toBe(false);
    expect(isValidEnvVarKey("prototype")).toBe(false);
    expect(isValidEnvVarKey("1ABC")).toBe(false);
    expect(isValidEnvVarKey("MY_KEY_2")).toBe(true);
    expect(isValidEnvVarKey("_UNDERSCORE")).toBe(true);
  });

  it("serializes env vars cleanly while omitting forbidden prototype keys", () => {
    const raw = Object.create(null) as Record<string, string>;
    raw["API_HOST"] = "https://example.test";
    Object.defineProperty(raw, "constructor", { value: "drop-me", enumerable: true });
    Object.defineProperty(raw, "prototype", { value: "drop-me", enumerable: true });
    Object.defineProperty(raw, "__proto__", { value: "drop-me", enumerable: true });
    raw["LOG_LEVEL"] = "debug";

    expect(serializeEnvVars(raw)).toBe("API_HOST=https://example.test\nLOG_LEVEL=debug");
  });
});

describe("AgentSettingsModal memo & async tab race guards (F18)", () => {
  it("gates saved tip strictly to mounted, open, matching section", () => {
    expect(shouldFlashSettingsSavedTip(true, true, "claude-code", "claude-code")).toBe(true);
    expect(shouldFlashSettingsSavedTip(true, true, "commands", "commands")).toBe(true);
    // Switched to another agent or tab while save was in-flight
    expect(shouldFlashSettingsSavedTip(true, true, "codex", "claude-code")).toBe(false);
    expect(shouldFlashSettingsSavedTip(true, true, "general", "commands")).toBe(false);
    // Modal closed or component unmounted mid-save
    expect(shouldFlashSettingsSavedTip(true, false, "claude-code", "claude-code")).toBe(false);
    expect(shouldFlashSettingsSavedTip(false, true, "claude-code", "claude-code")).toBe(false);
  });

  it("wraps AgentSettingsModal in React.memo and renders cleanly when closed or open", () => {
    expect((AgentSettingsModal as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));

    const noopAsync = vi.fn(async () => {});
    const closedHtml = renderToStaticMarkup(
      createElement(AgentSettingsModal, {
        open: false,
        configs: createDefaultAgentConfigs(),
        detections: makeDetections(),
        preferences: createDefaultPreferences(),
        slashCommands: createDefaultSlashCommands(),
        scanning: false,
        onClose: vi.fn(),
        onRescan: noopAsync,
        onSaveConfig: noopAsync,
        onUpdatePreferences: noopAsync,
        onSaveSlashCommands: noopAsync,
      }),
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      createElement(AgentSettingsModal, {
        open: true,
        configs: createDefaultAgentConfigs(),
        detections: makeDetections(),
        preferences: createDefaultPreferences(),
        slashCommands: createDefaultSlashCommands(),
        scanning: false,
        onClose: vi.fn(),
        onRescan: noopAsync,
        onSaveConfig: noopAsync,
        onUpdatePreferences: noopAsync,
        onSaveSlashCommands: noopAsync,
      }),
    );
    expect(openHtml).toContain("工作台设置");
    expect(openHtml).toContain("保存配置");
  });

  it("generates unique slash triggers and rejects invalid, whitespace, duplicate, or prototype-reserved triggers", () => {
    expect(nextUniqueSlashTrigger([])).toBe("custom");
    expect(nextUniqueSlashTrigger([{ trigger: "custom" }])).toBe("custom-2");
    expect(
      nextUniqueSlashTrigger([{ trigger: "/CUSTOM" }, { trigger: "custom-2" }, { trigger: "custom-3" }]),
    ).toBe("custom-4");

    const okRes = validateAndNormalizeSlashCommands([
      {
        id: "c1",
        trigger: " /my-cmd_1 ",
        label: "  My Command  ",
        description: "  desc  ",
        template: "{{first}} hello",
      },
    ]);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.commands[0]).toMatchObject({
        trigger: "my-cmd_1",
        label: "My Command",
        description: "desc",
      });
    }

    const badWhitespace = validateAndNormalizeSlashCommands([
      { id: "c2", trigger: "bad name", label: "x", description: "", template: "hi" },
    ]);
    expect(badWhitespace.ok).toBe(false);

    const badProto = validateAndNormalizeSlashCommands([
      { id: "c3", trigger: "__proto__", label: "x", description: "", template: "hi" },
    ]);
    expect(badProto.ok).toBe(false);

    const badOverlong = validateAndNormalizeSlashCommands([
      { id: "c4", trigger: "a".repeat(65), label: "x", description: "", template: "hi" },
    ]);
    expect(badOverlong.ok).toBe(false);

    const badDuplicate = validateAndNormalizeSlashCommands([
      { id: "c5", trigger: "Deploy", label: "a", description: "", template: "hi" },
      { id: "c6", trigger: "deploy", label: "b", description: "", template: "hi" },
    ]);
    expect(badDuplicate.ok).toBe(false);
  });
});

describe("AgentSettingsModal strict env validation & unsaved close confirmation (F39)", () => {
  it("parses valid env lines strictly into a prototype-free object while ignoring comments and blanks", () => {
    const empty = validateAndParseEnvVars("   \n# comment\n\r\n");
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(Object.getPrototypeOf(empty.envVars)).toBeNull();
      expect(Object.keys(empty.envVars)).toEqual([]);
    }

    const valid = validateAndParseEnvVars(
      [
        "# API settings",
        "",
        "API_BASE=https://api.example.test",
        " TOKEN = abc=def== ",
        "EMPTY_VAL=",
        "API_BASE=https://override.example.test",
      ].join("\r\n"),
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(Object.getPrototypeOf(valid.envVars)).toBeNull();
      expect({ ...valid.envVars }).toEqual({
        API_BASE: "https://override.example.test",
        TOKEN: "abc=def==",
        EMPTY_VAL: "",
      });
    }
  });

  it("rejects missing '=', empty key, reserved prototype keys, and invalid key syntax with exact 1-based line numbers", () => {
    const missingEq = validateAndParseEnvVars("# header\nFOO=bar\n\nBROKEN_LINE");
    expect(missingEq.ok).toBe(false);
    if (!missingEq.ok) {
      expect(missingEq.line).toBe(4);
      expect(missingEq.error).toContain("第 4 行");
      expect(missingEq.error).toContain("=");
    }

    const missingKey = validateAndParseEnvVars("VALID=1\n   =only_value");
    expect(missingKey.ok).toBe(false);
    if (!missingKey.ok) {
      expect(missingKey.line).toBe(2);
      expect(missingKey.error).toContain("第 2 行");
    }

    for (const reserved of ["__proto__", "constructor", "prototype"]) {
      const res = validateAndParseEnvVars(`GOOD=1\n${reserved}=evil`);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.line).toBe(2);
        expect(res.error).toContain("第 2 行");
        expect(res.error).toContain(reserved);
      }
    }

    for (const badLine of ["123KEY=1", "BAD-KEY=2", "export FOO=3", "A.B=4", "$VAR=5"]) {
      const res = validateAndParseEnvVars(`# ok\nVALID_1=ok\n${badLine}`);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.line).toBe(3);
        expect(res.error).toContain("第 3 行");
      }
    }
  });

  it("gates Escape, backdrop, and X close requests cleanly across busy, clean, dirty, and confirming states", () => {
    for (const source of ["escape", "backdrop", "button"] as const) {
      // Never interrupt in-flight save or agent toggle
      expect(
        resolveSettingsModalCloseAction({
          busy: true,
          hasDirtyDrafts: false,
          confirmOpen: false,
          source,
        }),
      ).toBe("ignore");
      expect(
        resolveSettingsModalCloseAction({
          busy: true,
          hasDirtyDrafts: true,
          confirmOpen: true,
          source,
        }),
      ).toBe("ignore");

      // Clean modal closes immediately
      expect(
        resolveSettingsModalCloseAction({
          busy: false,
          hasDirtyDrafts: false,
          confirmOpen: false,
          source,
        }),
      ).toBe("close");

      // Dirty modal opens inline non-blocking confirmation bar instead of silently discarding drafts
      expect(
        resolveSettingsModalCloseAction({
          busy: false,
          hasDirtyDrafts: true,
          confirmOpen: false,
          source,
        }),
      ).toBe("confirm");
    }

    // While confirmation bar is open, second Escape returns to editing; backdrop/X keep bar open
    expect(
      resolveSettingsModalCloseAction({
        busy: false,
        hasDirtyDrafts: true,
        confirmOpen: true,
        source: "escape",
      }),
    ).toBe("cancel-confirm");
    expect(
      resolveSettingsModalCloseAction({
        busy: false,
        hasDirtyDrafts: true,
        confirmOpen: true,
        source: "backdrop",
      }),
    ).toBe("ignore");
    expect(
      resolveSettingsModalCloseAction({
        busy: false,
        hasDirtyDrafts: true,
        confirmOpen: true,
        source: "button",
      }),
    ).toBe("ignore");
  });
});
