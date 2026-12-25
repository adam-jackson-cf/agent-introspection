#!/usr/bin/env node
/**
 * Zero-dependency Node.js >=18 HTTP entrypoint for the pre-built dashboard
 * (`dashboard/dist/server.mjs`). Serves the adjacent static assets and
 * delegates all requests to the shared `createApp` handler.
 */

import * as http from "node:http";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, securityHeaders } from "../server";
import { loadAssets } from "./assets";
import { dashboardPort } from "./clickhouse";

const DEFAULT_HOST = "127.0.0.1";

function hasInvalidHostChar(host: string): boolean {
  for (let i = 0; i < host.length; i += 1) {
    const code = host.charCodeAt(i);
    if (
      code <= 0x20 ||
      code === 0x7f ||
      code === 0x2f ||
      code === 0x5c ||
      code === 0x40
    ) {
      return true;
    }
  }
  return false;
}

function isOriginFormPath(path: string): boolean {
  return (
    path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\")
  );
}

function toWebHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, val] of Object.entries(raw)) {
    if (Array.isArray(val)) {
      for (const item of val) headers.append(key, item);
    } else if (typeof val === "string") {
      headers.set(key, val);
    }
  }
  return headers;
}

function sendJsonError(
  res: http.ServerResponse,
  status: number,
  error: string,
): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    ...securityHeaders,
    "cache-control": "no-store",
    "content-type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify({ error }));
}

export function buildWebRequest(
  req: Pick<http.IncomingMessage, "headers" | "url" | "method">,
  signal?: AbortSignal,
): Request | { status: number; error: string } {
  const rawHost = req.headers.host;
  if (typeof rawHost !== "string" || rawHost.trim() === "") {
    return { status: 403, error: "untrusted host or origin" };
  }
  const host = rawHost.trim();
  const path = req.url ?? "/";
  if (hasInvalidHostChar(host) || !isOriginFormPath(path)) {
    return { status: 400, error: "bad request" };
  }
  try {
    const url = new URL(path, `http://${host}`);
    const headers = toWebHeaders(req.headers);
    return new Request(url, {
      method: req.method ?? "GET",
      headers,
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { status: 400, error: "bad request" };
  }
}

export async function startNodeDashboard(options?: {
  host?: string;
  port?: number;
  assetsDir?: string;
  allowedHosts?: readonly string[];
}): Promise<{
  server: http.Server;
  port: number;
  host: string;
  close(): Promise<void>;
}> {
  const host =
    options?.host ??
    process.env["INTROSPECTION_DASHBOARD_HOST"] ??
    DEFAULT_HOST;
  const requestedPort = options?.port ?? dashboardPort();
  const assetsDir =
    options?.assetsDir ?? dirname(fileURLToPath(import.meta.url));
  const assets = await loadAssets(securityHeaders, assetsDir);
  let actualPort = requestedPort;
  const app = createApp({
    assets,
    host,
    ...(options?.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
    port: () => actualPort,
  });

  const server = http.createServer((req, res) => {
    const controller = new AbortController();
    req.once("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    const built = buildWebRequest(req, controller.signal);
    if (!(built instanceof Request)) {
      sendJsonError(res, built.status, built.error);
      return;
    }
    app(built)
      .then(async (response) => {
        const outHeaders: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          outHeaders[k] = v;
        });
        const body =
          req.method === "HEAD"
            ? Buffer.alloc(0)
            : Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, outHeaders);
        res.end(body);
      })
      .catch(() => {
        sendJsonError(res, 500, "internal error");
      });
  });

  server.requestTimeout = 120_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.removeListener("error", reject);
      const addr = server.address();
      if (typeof addr === "object" && addr) {
        actualPort = addr.port;
      }
      resolve();
    });
  });

  void app(
    new Request(`http://${DEFAULT_HOST}:${actualPort}/api/registry`, {
      headers: { host: `${DEFAULT_HOST}:${actualPort}` },
    }),
  );
  return {
    server,
    port: actualPort,
    host,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("server.mjs") ||
    process.argv[1].endsWith("node-entry.ts") ||
    fileURLToPath(import.meta.url) === process.argv[1]);

if (isDirectEntry) {
  const running = await startNodeDashboard();
  console.log(`Dashboard listening on http://${running.host}:${running.port}`);
  const shutdown = () => {
    running.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
