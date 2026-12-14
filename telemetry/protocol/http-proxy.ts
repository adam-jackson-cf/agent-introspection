import { readFileSync } from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";
import type { TlsConfig } from "./config";

export class HttpTransportError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HttpTransportError";
    this.code = code;
  }
}

export function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function normalizeNoProxyHost(entry: string): string {
  const trimmed = entry.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 1 ? trimmed.slice(1, end) : trimmed;
  }
  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon > 0 && firstColon === lastColon) {
    return trimmed.slice(0, firstColon);
  }
  return trimmed;
}

export function matchesNoProxy(hostname: string, noProxy: string): boolean {
  const target = stripIpv6Brackets(hostname.trim().toLowerCase());
  for (const rawEntry of noProxy.split(",")) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    const hostOnly = normalizeNoProxyHost(entry);
    if (hostOnly.startsWith(".")) {
      if (target === hostOnly.slice(1) || target.endsWith(hostOnly))
        return true;
    } else if (target === hostOnly || target.endsWith(`.${hostOnly}`)) {
      return true;
    }
  }
  return false;
}

function proxyEnvForProtocol(protocol: string, env: NodeJS.ProcessEnv): string {
  if (protocol === "https:") {
    return env["HTTPS_PROXY"] ?? env["https_proxy"] ?? "";
  }
  return env["HTTP_PROXY"] ?? env["http_proxy"] ?? "";
}

export function resolveProxyUrl(
  target: URL,
  env: NodeJS.ProcessEnv = process.env,
): URL | null {
  const noProxy = env["NO_PROXY"] ?? env["no_proxy"] ?? "";
  if (noProxy && matchesNoProxy(target.hostname, noProxy)) return null;
  const raw = proxyEnvForProtocol(target.protocol, env).trim();
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function buildTlsOptions(
  tlsConfig?: TlsConfig,
): tls.SecureContextOptions {
  if (!tlsConfig) return {};
  return {
    ...(tlsConfig.caFile ? { ca: readFileSync(tlsConfig.caFile) } : {}),
    ...(tlsConfig.certFile ? { cert: readFileSync(tlsConfig.certFile) } : {}),
    ...(tlsConfig.keyFile ? { key: readFileSync(tlsConfig.keyFile) } : {}),
  };
}

export function proxyAuthHeader(proxyUrl: URL): Record<string, string> {
  if (!proxyUrl.username && !proxyUrl.password) return {};
  const user = decodeURIComponent(proxyUrl.username);
  const pass = decodeURIComponent(proxyUrl.password);
  const encoded = Buffer.from(`${user}:${pass}`, "utf8").toString("base64");
  return { "Proxy-Authorization": `Basic ${encoded}` };
}

export function parseConnectStatus(head: string): number {
  const firstLine = head.split("\r\n", 1)[0] ?? "";
  const match = /^HTTP\/\d+\.\d+\s+(\d{3})/.exec(firstLine);
  return match ? Number(match[1]) : 0;
}

function buildConnectRequest(authority: string, proxyUrl: URL): string {
  const auth = proxyAuthHeader(proxyUrl)["Proxy-Authorization"];
  const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
  if (auth) lines.push(`Proxy-Authorization: ${auth}`);
  lines.push("Connection: keep-alive", "", "");
  return lines.join("\r\n");
}

function tlsServername(hostname: string): string | undefined {
  const clean = stripIpv6Brackets(hostname);
  return net.isIP(clean) === 0 ? clean : undefined;
}

function openProxySocket(proxyUrl: URL, tlsConfig?: TlsConfig): net.Socket {
  const proxyIsHttps = proxyUrl.protocol === "https:";
  const host = stripIpv6Brackets(proxyUrl.hostname);
  const port = Number(proxyUrl.port || (proxyIsHttps ? 443 : 80));
  if (proxyIsHttps) {
    const servername = tlsServername(proxyUrl.hostname);
    return tls.connect({
      host,
      port,
      ...(servername ? { servername } : {}),
      ...buildTlsOptions(tlsConfig),
    });
  }
  return net.connect({ host, port });
}

export function openConnectTunnel(
  proxyUrl: URL,
  target: URL,
  timeoutMs: number,
  tlsConfig?: TlsConfig,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const authority = `${target.hostname}:${target.port || "443"}`;
    const socket = openProxySocket(proxyUrl, tlsConfig);
    let settled = false;
    let buf = "";

    const fail = (code: string, msg: string): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new HttpTransportError(code, msg));
    };

    const onData = (chunk: Buffer): void => {
      buf += chunk.toString("latin1");
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (buf.length > 16 * 1024) {
          fail("ProxyConnectError", "proxy CONNECT response too large");
        }
        return;
      }
      socket.removeListener("data", onData);
      const status = parseConnectStatus(buf.slice(0, headerEnd));
      if (status !== 200) {
        fail("ProxyConnectError", `proxy CONNECT failed with status ${status}`);
        return;
      }
      settled = true;
      socket.setTimeout(0);
      const targetSni = tlsServername(target.hostname);
      resolve(
        tls.connect({
          socket,
          ...(targetSni ? { servername: targetSni } : {}),
          ...buildTlsOptions(tlsConfig),
        }),
      );
    };

    socket.setTimeout(timeoutMs, () => {
      fail("TimeoutError", "proxy CONNECT timed out");
    });
    socket.on("error", (err) => {
      const code =
        (err as NodeJS.ErrnoException).code ?? err.name ?? "ProxyError";
      fail(code, err.message);
    });
    socket.on("close", () => {
      fail("ProxyConnectError", "proxy closed before CONNECT completed");
    });
    socket.on("data", onData);
    socket.write(buildConnectRequest(authority, proxyUrl));
  });
}
