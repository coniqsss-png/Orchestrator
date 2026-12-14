import fs from "node:fs";
import path from "node:path";
import {
  FORBIDDEN_PLUGIN_OBJECT_KEYS,
  isIpLiteralHost,
  isLoopbackHost,
  isLoopbackPluginUrl,
  isPrivateOrRestrictedHost,
  isSafePluginUrl,
  MAX_REMOTE_REGISTRY_BYTES,
  parseRemoteRegistryPayload,
  PLUGIN_SDK_VERSION,
  type PluginExternalAdapterProtocol,
  type PluginManifest,
  type PluginMarketplaceEntry,
  type PluginRegistryConfig,
  type PluginSettingsMap,
  type ProbeExternalAdapterResult,
} from "../../shared/pluginSdk";
import { expandHomePath, findInPath, isExecutableFile } from "../agents/types";
import { isPathInsideOrEqual, tryRealpath } from "../security/workspaceAccess";

export const DEFAULT_REMOTE_FETCH_TIMEOUT_MS = 8_000;
export const ADAPTER_PROBE_TIMEOUT_MS = 5_000;
export const MAX_REMOTE_REDIRECTS = 3;

export type PluginDnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family?: number }>>;

export interface RemoteFetchRuntime {
  fetchImpl: typeof fetch;
  dnsLookupImpl?: PluginDnsLookupFn | null;
  remoteFetchTimeoutMs: number;
}

export type FetchSingleRemoteRegistryResult =
  | { ok: true; updated: PluginRegistryConfig; entries: PluginMarketplaceEntry[] }
  | { ok: false; error: string; updated: PluginRegistryConfig };

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function formatSafeProbeUrlTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function resolveNonSecretAdapterEndpoint(
  manifest: PluginManifest,
  declarationEndpoint: string | undefined,
  persistedSettings: PluginSettingsMap | undefined,
): string | undefined {
  const schema = manifest.settingsSchema ?? [];
  const adapterCount = manifest.contributes.agentAdapters?.length ?? 0;
  if (persistedSettings && schema.length > 0) {
    for (const field of schema) {
      // CRITICAL SECURITY INVARIANT: never read `type: "secret"` fields for endpoint probing.
      if (field.type !== "string" || FORBIDDEN_PLUGIN_OBJECT_KEYS.has(field.key)) continue;
      const isEndpointField =
        field.key === "CUSTOM_AGENT_ENDPOINT" ||
        (adapterCount === 1 && /(?:^|_)ENDPOINT$/i.test(field.key));
      if (!isEndpointField) continue;
      const val = hasOwn(persistedSettings, field.key)
        ? persistedSettings[field.key]
        : undefined;
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
  }
  return declarationEndpoint?.trim() || undefined;
}

export async function verifyRemoteHostDnsSafe(
  rawUrl: string,
  initialIsLoopback: boolean,
  dnsLookupImpl?: PluginDnsLookupFn | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: "安全限制：目标 URL 无效。" };
  }
  const hostname = parsed.hostname;
  if (initialIsLoopback && isLoopbackHost(hostname)) {
    return { ok: true };
  }
  if (isLoopbackHost(hostname) || isPrivateOrRestrictedHost(hostname)) {
    return {
      ok: false,
      error: "安全限制：禁止访问回环、内网或云元数据地址。",
    };
  }
  if (isIpLiteralHost(hostname) || !dnsLookupImpl) {
    return { ok: true };
  }

  let records: Array<{ address: string; family?: number }>;
  try {
    records = await dnsLookupImpl(hostname);
  } catch {
    return {
      ok: false,
      error: "安全限制：目标域名 DNS 解析失败，已拒绝请求。",
    };
  }
  if (!Array.isArray(records) || records.length === 0) {
    return {
      ok: false,
      error: "安全限制：目标域名未返回有效 IP 地址，已拒绝请求。",
    };
  }
  for (const record of records) {
    if (typeof record?.address !== "string" || isPrivateOrRestrictedHost(record.address)) {
      return {
        ok: false,
        error: "安全限制：目标域名解析到回环、内网或受限 IP（疑似 DNS 重绑定），已拦截请求。",
      };
    }
  }
  return { ok: true };
}

export async function probeHttpAdapterEndpoint(
  rawUrl: string,
  protocol: PluginExternalAdapterProtocol,
  startedAt: number,
  runtime: RemoteFetchRuntime,
): Promise<ProbeExternalAdapterResult> {
  if (!isSafePluginUrl(rawUrl, true)) {
    const error =
      "安全限制：外接适配器端点必须为公网 https:// 或显式本地回环地址，禁止内网/云元数据地址。";
    return {
      ok: false,
      reachable: false,
      protocol,
      latencyMs: Date.now() - startedAt,
      detail: error,
      error,
    };
  }

  const initialParsed = new URL(rawUrl);
  const initialIsLoopback = isLoopbackPluginUrl(rawUrl);
  const initialIsHttps = initialParsed.protocol === "https:";
  let currentUrl = rawUrl;
  const timeoutMs = Math.min(runtime.remoteFetchTimeoutMs, ADAPTER_PROBE_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  const doProbeRequest = async (url: string, method: "HEAD" | "GET") =>
    runtime.fetchImpl(url, {
      method,
      redirect: "manual",
      signal: controller.signal,
      headers: {
        Accept: "application/json, text/plain, */*",
        "User-Agent": `Orchestrator-PluginSDK/${PLUGIN_SDK_VERSION}`,
      },
    });

  try {
    for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
      if (!isSafePluginUrl(currentUrl, initialIsLoopback)) {
        const error =
          "安全限制：外接适配器端点必须为公网 https:// 或显式本地回环地址，禁止内网/云元数据地址。";
        return {
          ok: false,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
          detail: error,
          error,
        };
      }

      const dnsCheck = await verifyRemoteHostDnsSafe(
        currentUrl,
        initialIsLoopback,
        runtime.dnsLookupImpl,
      );
      if (!dnsCheck.ok) {
        return {
          ok: false,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
          detail: dnsCheck.error,
          error: dnsCheck.error,
        };
      }

      let response = await doProbeRequest(currentUrl, "HEAD");
      if (response.status === 405) {
        await response.body?.cancel().catch(() => undefined);
        response = await doProbeRequest(currentUrl, "GET");
      }

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        if (!location || hop === MAX_REMOTE_REDIRECTS) {
          const error = "适配器端点重定向无效或次数过多。";
          return {
            ok: false,
            reachable: false,
            protocol,
            statusCode: response.status,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
            detail: error,
            error,
          };
        }
        let nextParsed: URL;
        try {
          nextParsed = new URL(location, currentUrl);
        } catch {
          const error = "适配器端点重定向目标 URL 无效。";
          return {
            ok: false,
            reachable: false,
            protocol,
            statusCode: response.status,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
            detail: error,
            error,
          };
        }
        const nextUrl = nextParsed.toString();
        if (initialIsHttps && nextParsed.protocol !== "https:") {
          const error = "安全限制：禁止从 HTTPS 降级重定向到非 HTTPS 地址。";
          return {
            ok: false,
            reachable: false,
            protocol,
            statusCode: response.status,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
            detail: error,
            error,
          };
        }
        if (!initialIsLoopback && isLoopbackPluginUrl(nextUrl)) {
          const error = "安全限制：禁止外部端点重定向到本地回环地址。";
          return {
            ok: false,
            reachable: false,
            protocol,
            statusCode: response.status,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
            detail: error,
            error,
          };
        }
        if (!isSafePluginUrl(nextUrl, initialIsLoopback)) {
          const error = "安全限制：拒绝重定向到非 HTTPS / 非回环地址。";
          return {
            ok: false,
            reachable: false,
            protocol,
            statusCode: response.status,
            latencyMs: Date.now() - startedAt,
            resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
            detail: error,
            error,
          };
        }
        currentUrl = nextUrl;
        continue;
      }

      await response.body?.cancel().catch(() => undefined);
      const latencyMs = Date.now() - startedAt;
      const resolvedTarget = formatSafeProbeUrlTarget(currentUrl);
      const status = response.status;

      if (status >= 200 && status < 300) {
        return {
          ok: true,
          reachable: true,
          protocol,
          statusCode: status,
          latencyMs,
          resolvedTarget,
          detail: `端点已连通（HTTP ${status}，耗时 ${latencyMs} ms）。`,
        };
      }
      if (status === 401 || status === 403) {
        return {
          ok: true,
          reachable: true,
          protocol,
          statusCode: status,
          latencyMs,
          resolvedTarget,
          detail: `端点已响应（HTTP ${status}，运行时将使用已配置的鉴权凭据）。`,
        };
      }
      if (status === 400 || status === 405 || status === 415 || status === 422) {
        return {
          ok: true,
          reachable: true,
          protocol,
          statusCode: status,
          latencyMs,
          resolvedTarget,
          detail: `端点已连通（HTTP ${status}，接口仅接受运行时 POST 请求）。`,
        };
      }
      return {
        ok: true,
        reachable: false,
        protocol,
        statusCode: status,
        latencyMs,
        resolvedTarget,
        detail: `端点返回异常状态码（HTTP ${status}）。`,
      };
    }

    const error = "适配器端点重定向次数过多。";
    return {
      ok: false,
      reachable: false,
      protocol,
      latencyMs: Date.now() - startedAt,
      resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
      detail: error,
      error,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === "AbortError";
    const detail = isAbort
      ? "端点探测超时（5 秒内未响应）。"
      : "无法连接到目标端点（服务未启动或网络不可达）。";
    return {
      ok: true,
      reachable: false,
      protocol,
      latencyMs: Date.now() - startedAt,
      resolvedTarget: formatSafeProbeUrlTarget(currentUrl),
      detail,
      error: isAbort ? "timeout" : "unreachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

export function probeCliAdapterCommand(
  rawCommand: string | undefined,
  rawEntry: string | undefined,
  pluginRealDir: string,
  protocol: PluginExternalAdapterProtocol,
  startedAt: number,
): ProbeExternalAdapterResult {
  const trimmed = rawCommand?.trim() ?? "";
  if (!trimmed) {
    return {
      ok: true,
      reachable: false,
      protocol,
      latencyMs: Date.now() - startedAt,
      detail: "适配器未声明可执行的 CLI 命令。",
    };
  }
  if (/[\0\r\n]/.test(trimmed)) {
    const error = "安全限制：CLI 命令路径包含非法控制字符。";
    return {
      ok: false,
      reachable: false,
      protocol,
      latencyMs: Date.now() - startedAt,
      detail: error,
      error,
    };
  }

  const expanded = expandHomePath(trimmed);
  let resolvedBin: string | null = null;
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    if (path.isAbsolute(expanded)) {
      resolvedBin = isExecutableFile(expanded) ? expanded : null;
    } else {
      const candidate = path.resolve(pluginRealDir, expanded);
      if (!isPathInsideOrEqual(candidate, pluginRealDir)) {
        const error = "安全限制：相对 CLI 路径越界，已拒绝探测。";
        return {
          ok: false,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          detail: error,
          error,
        };
      }
      const realCandidate = tryRealpath(candidate);
      if (realCandidate && !isPathInsideOrEqual(realCandidate, pluginRealDir)) {
        const error = "安全限制：相对 CLI 路径通过软链接逃逸插件目录，已拒绝探测。";
        return {
          ok: false,
          reachable: false,
          protocol,
          latencyMs: Date.now() - startedAt,
          detail: error,
          error,
        };
      }
      resolvedBin = realCandidate && isExecutableFile(realCandidate) ? realCandidate : null;
    }
  } else {
    resolvedBin = findInPath(trimmed);
  }

  if (!resolvedBin) {
    return {
      ok: true,
      reachable: false,
      protocol,
      latencyMs: Date.now() - startedAt,
      detail: `未找到可执行 CLI「${trimmed}」（请确认已安装且具备可执行权限）。`,
    };
  }

  if (rawEntry?.trim()) {
    const entryRel = rawEntry.trim();
    const entryCandidate = path.resolve(pluginRealDir, entryRel);
    if (!isPathInsideOrEqual(entryCandidate, pluginRealDir)) {
      const error = `安全限制：入口脚本路径越界（${entryRel}）。`;
      return {
        ok: false,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        resolvedTarget: resolvedBin,
        detail: error,
        error,
      };
    }
    let entryStat: fs.Stats;
    try {
      entryStat = fs.lstatSync(entryCandidate);
    } catch {
      return {
        ok: true,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        resolvedTarget: resolvedBin,
        detail: `CLI「${resolvedBin}」可用，但入口脚本不存在：${entryRel}`,
      };
    }
    const realEntry = tryRealpath(entryCandidate);
    if (
      entryStat.isSymbolicLink() ||
      !entryStat.isFile() ||
      !realEntry ||
      !isPathInsideOrEqual(realEntry, pluginRealDir)
    ) {
      const error = `安全限制：入口脚本为符号链接或不在插件目录内（${entryRel}）。`;
      return {
        ok: false,
        reachable: false,
        protocol,
        latencyMs: Date.now() - startedAt,
        resolvedTarget: resolvedBin,
        detail: error,
        error,
      };
    }
  }

  return {
    ok: true,
    reachable: true,
    protocol,
    latencyMs: Date.now() - startedAt,
    resolvedTarget: resolvedBin,
    detail: `已检测到可执行 CLI：${resolvedBin}`,
  };
}

export async function fetchRemoteRegistryJson(
  rawUrl: string,
  runtime: RemoteFetchRuntime,
): Promise<{ ok: true; payload: unknown } | { ok: false; error: string }> {
  if (!isSafePluginUrl(rawUrl, true)) {
    return {
      ok: false,
      error: "安全限制：Registry URL 必须为公网 https:// 或本地回环地址，禁止内网/云元数据地址。",
    };
  }
  const initialParsed = new URL(rawUrl);
  const initialIsLoopback = isLoopbackPluginUrl(rawUrl);
  const initialIsHttps = initialParsed.protocol === "https:";
  let currentUrl = rawUrl;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), runtime.remoteFetchTimeoutMs);
  timer.unref?.();

  try {
    for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
      if (!isSafePluginUrl(currentUrl, initialIsLoopback)) {
        return {
          ok: false,
          error: "安全限制：Registry URL 必须为公网 https:// 或本地回环地址，禁止内网/云元数据地址。",
        };
      }

      const dnsCheck = await verifyRemoteHostDnsSafe(
        currentUrl,
        initialIsLoopback,
        runtime.dnsLookupImpl,
      );
      if (!dnsCheck.ok) {
        return { ok: false, error: dnsCheck.error };
      }

      const response = await runtime.fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": `Orchestrator-PluginSDK/${PLUGIN_SDK_VERSION}`,
        },
      });

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        if (!location || hop === MAX_REMOTE_REDIRECTS) {
          return { ok: false, error: "Registry 重定向无效或次数过多。" };
        }
        let nextParsed: URL;
        try {
          nextParsed = new URL(location, currentUrl);
        } catch {
          return { ok: false, error: "Registry 重定向目标 URL 无效。" };
        }
        const nextUrl = nextParsed.toString();
        if (initialIsHttps && nextParsed.protocol !== "https:") {
          return { ok: false, error: "安全限制：禁止从 HTTPS 降级重定向到非 HTTPS 地址。" };
        }
        if (!initialIsLoopback && isLoopbackPluginUrl(nextUrl)) {
          return { ok: false, error: "安全限制：禁止外部 Registry 重定向到本地回环地址。" };
        }
        if (!isSafePluginUrl(nextUrl, initialIsLoopback)) {
          return { ok: false, error: "安全限制：拒绝重定向到非 HTTPS / 非回环地址。" };
        }
        currentUrl = nextUrl;
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, error: `Registry 请求失败（HTTP ${response.status}）。` };
      }

      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader) {
        const declaredBytes = Number(contentLengthHeader);
        if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REMOTE_REGISTRY_BYTES) {
          await response.body?.cancel().catch(() => undefined);
          return {
            ok: false,
            error: `Registry 响应体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
          };
        }
      }

      // Read response stream with strict byte ceiling to prevent memory exhaustion
      let rawText: string;
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            totalBytes += value.byteLength;
            if (totalBytes > MAX_REMOTE_REGISTRY_BYTES) {
              await reader.cancel().catch(() => undefined);
              return {
                ok: false,
                error: `Registry 响应体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
              };
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        rawText = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
      } else {
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.byteLength > MAX_REMOTE_REGISTRY_BYTES) {
          return {
            ok: false,
            error: `Registry 响应体积超过上限（最大 ${Math.floor(MAX_REMOTE_REGISTRY_BYTES / (1024 * 1024))} MiB）。`,
          };
        }
        rawText = buf.toString("utf8");
      }

      try {
        return { ok: true, payload: JSON.parse(rawText) };
      } catch {
        return { ok: false, error: "Registry 返回内容不是合法 JSON。" };
      }
    }
    return { ok: false, error: "Registry 重定向次数超过上限。" };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, error: `Registry 拉取超时（>${runtime.remoteFetchTimeoutMs}ms）。` };
    }
    return {
      ok: false,
      error: `Registry 网络请求失败：${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchSingleRemoteRegistry(
  registry: PluginRegistryConfig,
  runtime: RemoteFetchRuntime,
  adoptRemoteName = false,
): Promise<FetchSingleRemoteRegistryResult> {
  const fetched = await fetchRemoteRegistryJson(registry.url, runtime);
  if (!fetched.ok) {
    return {
      ok: false,
      error: fetched.error,
      updated: { ...registry, lastError: fetched.error },
    };
  }
  const parsed = parseRemoteRegistryPayload(fetched.payload, {
    id: registry.id,
    name: registry.name,
  });
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      updated: { ...registry, lastError: parsed.error },
    };
  }
  const updated: PluginRegistryConfig = {
    ...registry,
    ...(parsed.name && (adoptRemoteName || !registry.name) ? { name: parsed.name } : {}),
    lastFetchedAt: new Date().toISOString(),
  };
  delete updated.lastError;
  return { ok: true, updated, entries: parsed.entries };
}
