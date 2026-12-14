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

export async function startNodeDashboard(options?: {
  host?: string;
  port?: number;
  assetsDir?: string;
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
  const port = options?.port ?? dashboardPort();
  const assetsDir =
    options?.assetsDir ?? dirname(fileURLToPath(import.meta.url));
  const assets = await loadAssets(securityHeaders, assetsDir);
  const app = createApp({ assets, port });

  const server = http.createServer((req, res) => {
    const controller = new AbortController();
    req.once("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    const path = req.url ?? "/";
    const requestHost = req.headers.host ?? `${DEFAULT_HOST}:${port}`;
    const url = new URL(path, `http://${DEFAULT_HOST}:${port}`);
    const headers = toWebHeaders(req.headers);
    if (!headers.has("host")) headers.set("host", requestHost);
    const webRequest = new Request(url, {
      method: req.method ?? "GET",
      headers,
      signal: controller.signal,
    });
    app(webRequest)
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
        if (!res.headersSent) {
          res.writeHead(500, {
            "content-type": "application/json; charset=utf-8",
          });
          res.end(JSON.stringify({ error: "internal error" }));
        }
      });
  });

  server.requestTimeout = 120_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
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
