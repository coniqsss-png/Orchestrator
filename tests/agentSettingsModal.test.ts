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
  serializeEnvVars,
  shouldFlashSettingsSavedTip,
  validateAndNormalizeSlashCommands,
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
