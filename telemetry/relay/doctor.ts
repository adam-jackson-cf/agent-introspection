/**
 * Self-diagnostics (`relay.mjs doctor`) verifying runtime version, config,
 * spool health, upstream reachability/auth, and synthetic proxy canary proving
 * zero raw canary bytes leave the local OTLP scrubber.
 */

import { existsSync } from "node:fs";
import * as http from "node:http";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const gunzipAsync = promisify(gunzip);
import {
  assertLoopbackListen,
  TELEMETRY_VERSION,
  type RelayConfig,
} from "../protocol/config";
import { httpGet, httpPost } from "../protocol/http-client";
import { scrubOtlpLogsJson } from "../protocol/otlp-scrub";
import {
  checkSpool,
  checkUpstream,
  SPOOL_BACKLOG_FAIL_AGE_SECONDS,
  SPOOL_BACKLOG_FAIL_PENDING,
  SPOOL_STALE_WARN_AGE_SECONDS,
  type DoctorCheck,
} from "./doctor-health";

export {
  SPOOL_BACKLOG_FAIL_AGE_SECONDS,
  SPOOL_BACKLOG_FAIL_PENDING,
  SPOOL_STALE_WARN_AGE_SECONDS,
  type DoctorCheck,
};

export interface DoctorReport {
  passed: boolean;
  version: string;
  host_id: string;
  endpoint: string;
  mode: string;
  checks: DoctorCheck[];
}

function checkRuntimeVersion(): DoctorCheck {
  const major = Number(process.versions.node?.split(".")[0] ?? "0");
  if (major >= 18) {
    return {
      name: "runtime",
      status: "pass",
      detail: `Node ${process.versions.node} (>=18 required)`,
    };
  }
  return {
    name: "runtime",
    status: "fail",
    detail: `Node ${process.versions.node} is older than required Node 18`,
  };
}

export function runInProcessProxyCanary(config: RelayConfig): DoctorCheck {
  const canarySecret = `${"ghp_"}d9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`;
  const canaryRaw = JSON.stringify({
    cmd: `curl -H "Authorization: Bearer ${canarySecret}" https://example.com`,
    content: "RAW_SOURCE_CANARY_PAYLOAD_NEVER_LEAVE_LAPTOP",
  });
  const synthetic = Buffer.from(
    JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "codex_cli_rs" } },
            ],
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  body: { stringValue: canaryRaw },
                  attributes: [
                    {
                      key: "event.name",
                      value: { stringValue: "codex.tool_result" },
                    },
                    { key: "arguments", value: { stringValue: canaryRaw } },
                    {
                      key: "output",
                      value: { stringValue: `Output leaked ${canarySecret}` },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
    "utf8",
  );
  const { body } = scrubOtlpLogsJson(synthetic, {
    hostId: config.hostId,
    promptExport: false,
  });
  const wire = body.toString("utf8");
  const leaked =
    wire.includes(canarySecret) ||
    wire.includes("RAW_SOURCE_CANARY_PAYLOAD_NEVER_LEAVE_LAPTOP");
  if (leaked) {
    return {
      name: "scrubber_canary",
      status: "fail",
      detail: "raw canary bytes survived edge OTLP scrubber",
    };
  }
  return {
    name: "scrubber_canary",
    status: "pass",
    detail: "zero raw canary bytes survived edge OTLP scrubber",
  };
}

async function checkProxyLoop(config: RelayConfig): Promise<DoctorCheck> {
  if (!config.otlpProxy.enabled) {
    return {
      name: "otlp_proxy",
      status: "info",
      detail: "opt-in local OTLP proxy is disabled",
    };
  }
  try {
    const { host, port } = assertLoopbackListen(config.otlpProxy.listen);
    const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}/healthz`;
    const resp = await httpGet(url, { timeoutMs: 2000 });
    if (resp.status === 200) {
      return {
        name: "otlp_proxy",
        status: "pass",
        detail: `listening on ${config.otlpProxy.listen} (HTTP 200)`,
      };
    }
    return {
      name: "otlp_proxy",
      status: "fail",
      detail: `${url} returned HTTP ${resp.status}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      name: "otlp_proxy",
      status: "fail",
      detail: `proxy not reachable on ${config.otlpProxy.listen} (${msg})`,
    };
  }
}

async function decodeCapturedBody(
  buf: Buffer,
  encoding?: string,
): Promise<Buffer | null> {
  const isGzip =
    (encoding ?? "").toLowerCase().includes("gzip") ||
    (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b);
  if (!isGzip) return buf;
  try {
    return await gunzipAsync(buf);
  } catch {
    return null;
  }
}

export async function runLiveProxyCanary(
  proxyBaseUrl: string,
  captureServer: {
    captured: Buffer[];
    capturedEncodings?: string[];
  },
): Promise<boolean> {
  const beforeCount = captureServer.captured.length;
  const canarySecret = `${"ghp_"}k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`;
  const body = Buffer.from(
    JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "codex_cli_rs" } },
            ],
          },
          scopeLogs: [
            {
              logRecords: [
                {
                  attributes: [
                    {
                      key: "event.name",
                      value: { stringValue: "codex.tool_result" },
                    },
                    {
                      key: "arguments",
                      value: {
                        stringValue: JSON.stringify({
                          cmd: `echo ${canarySecret}`,
                        }),
                      },
                    },
                    {
                      key: "output",
                      value: { stringValue: canarySecret },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
    "utf8",
  );
  await httpPost({
    url: `${proxyBaseUrl}/v1/logs`,
    body,
    contentType: "application/json",
    timeoutMs: 3000,
  });
  if (captureServer.captured.length <= beforeCount) return false;
  for (let i = beforeCount; i < captureServer.captured.length; i += 1) {
    const decoded = await decodeCapturedBody(
      captureServer.captured[i]!,
      captureServer.capturedEncodings?.[i],
    );
    if (!decoded || decoded.toString("utf8").includes(canarySecret)) {
      return false;
    }
  }
  return true;
}

export async function runDoctor(
  config: RelayConfig,
  options: { checkNetwork?: boolean; nowMs?: number } = {},
): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [
    checkRuntimeVersion(),
    {
      name: "config",
      status: existsSync(config.configPath) ? "pass" : "info",
      detail: existsSync(config.configPath)
        ? `loaded ${config.configPath}`
        : `using defaults / config.toml (${config.configPath} not present)`,
    },
    checkSpool(config, options.nowMs),
    runInProcessProxyCanary(config),
  ];

  if (options.checkNetwork !== false) {
    checks.push(await checkUpstream(config));
    checks.push(await checkProxyLoop(config));
  }

  const passed = checks.every((c) => c.status !== "fail");
  return {
    passed,
    version: TELEMETRY_VERSION,
    host_id: config.hostId,
    endpoint: config.endpoint,
    mode: config.mode,
    checks,
  };
}

export function createStubCollector(): Promise<{
  server: http.Server;
  url: string;
  captured: Buffer[];
  capturedEncodings: string[];
  close(): Promise<void>;
}> {
  const captured: Buffer[] = [];
  const capturedEncodings: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push(Buffer.concat(chunks));
      capturedEncodings.push(String(req.headers["content-encoding"] ?? ""));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        captured,
        capturedEncodings,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
