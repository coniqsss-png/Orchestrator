import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  fetchSingleRemoteRegistry,
  formatSafeProbeUrlTarget,
  probeCliAdapterCommand,
  probeHttpAdapterEndpoint,
  resolveNonSecretAdapterEndpoint,
  verifyRemoteHostDnsSafe,
} from "../electron/plugins/pluginRemote";
import { PLUGIN_SDK_VERSION, type PluginManifest } from "../shared/pluginSdk";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("pluginRemote helpers (B34)", () => {
  it("strips query params/credentials in formatSafeProbeUrlTarget and never reads secret settings for endpoints", () => {
    expect(formatSafeProbeUrlTarget("https://user:pass@api.example.com/v1/probe?token=secret#frag")).toBe(
      "https://api.example.com/v1/probe",
    );
    expect(formatSafeProbeUrlTarget("not a url")).toBe("not a url");

    const manifest: PluginManifest = {
      sdkVersion: PLUGIN_SDK_VERSION,
      id: "ext-adapter",
      name: "External Adapter",
      version: "1.0.0",
      description: "Test external adapter",
      settingsSchema: [
        { key: "CUSTOM_AGENT_ENDPOINT", label: "Secret Endpoint", type: "secret" },
        { key: "BRIDGE_ENDPOINT", label: "Public Endpoint", type: "string" },
      ],
      contributes: {
        agentAdapters: [
          {
            id: "bridge",
            name: "Bridge",
            protocol: "http-bridge",
            endpoint: "https://fallback.example.com/agent",
          },
        ],
      },
    };

    // Secret field named CUSTOM_AGENT_ENDPOINT MUST be ignored; non-secret BRIDGE_ENDPOINT is used
    expect(
      resolveNonSecretAdapterEndpoint(manifest, "https://fallback.example.com/agent", {
        CUSTOM_AGENT_ENDPOINT: "https://secret-leak.example.com/hook",
        BRIDGE_ENDPOINT: "https://public.example.com/hook",
      }),
    ).toBe("https://public.example.com/hook");

    // When only secret field is populated, fall back to manifest declaration endpoint
    expect(
      resolveNonSecretAdapterEndpoint(manifest, "https://fallback.example.com/agent", {
        CUSTOM_AGENT_ENDPOINT: "https://secret-leak.example.com/hook",
      }),
    ).toBe("https://fallback.example.com/agent");
  });

  it("blocks DNS rebinding to private/loopback/metadata IPs while honoring initial loopback flag", async () => {
    const allowedLoopback = await verifyRemoteHostDnsSafe("http://127.0.0.1:4000/reg.json", true);
    expect(allowedLoopback).toEqual({ ok: true });

    const deniedLoopback = await verifyRemoteHostDnsSafe("http://127.0.0.1:4000/reg.json", false);
    expect(deniedLoopback.ok).toBe(false);

    const rebind = await verifyRemoteHostDnsSafe(
      "https://rebind.example.com/reg.json",
      false,
      async () => [{ address: "169.254.169.254", family: 4 }],
    );
    expect(rebind.ok).toBe(false);
    if (!rebind.ok) expect(rebind.error).toContain("DNS 重绑定");

    const publicOk = await verifyRemoteHostDnsSafe(
      "https://plugins.example.com/reg.json",
      false,
      async () => [{ address: "93.184.216.34", family: 4 }],
    );
    expect(publicOk).toEqual({ ok: true });
  });

  it("probes HTTP endpoints with 405->GET fallback, blocks downgrade/loopback redirects, and guards CLI paths", async () => {
    const seenMethods: string[] = [];
    const okRes = await probeHttpAdapterEndpoint(
      "https://agent.example.com/api?secret=1",
      "http-bridge",
      Date.now(),
      {
        remoteFetchTimeoutMs: 2_000,
        dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: (async (_url, init) => {
          seenMethods.push(init?.method ?? "GET");
          if (init?.method === "HEAD") {
            return new Response(null, { status: 405 });
          }
          return new Response("{}", { status: 401 });
        }) as typeof fetch,
      },
    );
    expect(seenMethods).toEqual(["HEAD", "GET"]);
    expect(okRes.ok).toBe(true);
    expect(okRes.reachable).toBe(true);
    expect(okRes.statusCode).toBe(401);
    expect(okRes.resolvedTarget).toBe("https://agent.example.com/api");

    // HTTPS -> HTTP downgrade redirect is blocked
    const downgrade = await probeHttpAdapterEndpoint(
      "https://agent.example.com/api",
      "http-bridge",
      Date.now(),
      {
        remoteFetchTimeoutMs: 2_000,
        dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: (async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://agent.example.com/api" },
          })) as typeof fetch,
      },
    );
    expect(downgrade.ok).toBe(false);
    expect(downgrade.error).toContain("降级重定向");

    // External -> loopback redirect is blocked
    const loopbackRedirect = await probeHttpAdapterEndpoint(
      "https://agent.example.com/api",
      "http-bridge",
      Date.now(),
      {
        remoteFetchTimeoutMs: 2_000,
        dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: (async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://127.0.0.1:8443/internal" },
          })) as typeof fetch,
      },
    );
    expect(loopbackRedirect.ok).toBe(false);
    expect(loopbackRedirect.error).toContain("回环地址");

    // CLI probe rejects control chars, relative path traversal, and symlink entry scripts
    const pluginDir = fs.realpathSync(makeTempDir("orch-cli-probe-"));
    const outsideFile = path.join(makeTempDir("orch-cli-out-"), "evil.js");
    fs.writeFileSync(outsideFile, "console.log('hi')\n", "utf8");
    const binPath = path.join(pluginDir, "runner.sh");
    fs.writeFileSync(binPath, "#!/bin/sh\necho ok\n", { mode: 0o755 });
    const symlinkEntry = path.join(pluginDir, "entry.js");
    fs.symlinkSync(outsideFile, symlinkEntry);

    const ctrlRes = probeCliAdapterCommand("node\0evil", undefined, pluginDir, "cli-ndjson", Date.now());
    expect(ctrlRes.ok).toBe(false);
    expect(ctrlRes.error).toContain("控制字符");

    const traversalRes = probeCliAdapterCommand("../evil.sh", undefined, pluginDir, "cli-ndjson", Date.now());
    expect(traversalRes.ok).toBe(false);
    expect(traversalRes.error).toContain("越界");

    const symlinkEntryRes = probeCliAdapterCommand("./runner.sh", "entry.js", pluginDir, "cli-ndjson", Date.now());
    expect(symlinkEntryRes.ok).toBe(false);
    expect(symlinkEntryRes.error).toContain("符号链接");

    // fetchSingleRemoteRegistry returns parsed entries purely without mutating external caches
    const fetched = await fetchSingleRemoteRegistry(
      {
        id: "reg_pure",
        name: "Initial",
        url: "https://registry.example.com/index.json",
        enabled: true,
        addedAt: "2026-12-14T00:00:00.000Z",
      },
      {
        remoteFetchTimeoutMs: 2_000,
        dnsLookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              sdkVersion: PLUGIN_SDK_VERSION,
              name: "Remote Catalog",
              plugins: [
                {
                  id: "pure-remote-pack",
                  name: "Pure Remote Pack",
                  version: "1.0.0",
                  description: "Remote test pack",
                  manifest: {
                    sdkVersion: PLUGIN_SDK_VERSION,
                    id: "pure-remote-pack",
                    name: "Pure Remote Pack",
                    version: "1.0.0",
                    description: "Remote test pack",
                    contributes: {
                      skills: [
                        {
                          id: "s1",
                          name: "S1",
                          activation: "on-demand",
                          keywords: ["pure-remote-kw"],
                          content: "Rule content",
                        },
                      ],
                    },
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          )) as typeof fetch,
      },
      true,
    );
    expect(fetched.ok).toBe(true);
    if (fetched.ok) {
      expect(fetched.updated.name).toBe("Remote Catalog");
      expect(fetched.entries.map((e) => e.id)).toEqual(["pure-remote-pack"]);
    }
  });
});
