import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { loadEdgeConfig, type EdgeConfig } from "../src/config";
import { createStubCollector, runLiveProxyCanary } from "../src/doctor";
import { httpPost } from "../src/http-client";
import { startEdgeProxy } from "../src/proxy";
import { getSpoolSummary } from "../src/spool";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(`${tmpdir()}/edge-proxy-`);
  tempDirs.push(dir);
  return dir;
}

function makeConfig(
  stateDir: string,
  overrides: Partial<EdgeConfig> = {},
): EdgeConfig {
  const base = loadEdgeConfig({
    configPath: `${stateDir}/missing-edge.toml`,
    env: { AGENT_INTROSPECTION_EDGE_STATE_DIR: stateDir },
    home: stateDir,
  });
  return { ...base, stateDir, hostId: "test-laptop", ...overrides };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("edge proxy fail-closed & offline resilience", () => {
  test("drops corrupt payloads fail-closed, passes canary, and accepts Unix socket events", async () => {
    const dir = makeTempDir();
    const collector = await createStubCollector();
    const cfg = makeConfig(dir, {
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: collector.url,
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/edge.sock`,
      },
    });
    const proxy = await startEdgeProxy(cfg, { enableSocket: true });
    try {
      const badJson = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: Buffer.from(
          "NOT_JSON sk-proj-MustNeverReachCollector99999",
          "utf8",
        ),
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(badJson.status).toBe(200);
      expect(proxy.counters.droppedParseErrors).toBe(1);
      expect(collector.captured.length).toBe(0);

      const badProto = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: Buffer.from([0xff, 0xff, 0xff, 0xff, 0x01]),
        contentType: "application/x-protobuf",
        timeoutMs: 2000,
      });
      expect(badProto.status).toBe(200);
      expect(proxy.counters.droppedParseErrors).toBe(2);
      expect(collector.captured.length).toBe(0);

      expect(await runLiveProxyCanary(proxy.url, collector)).toBe(true);
      expect(collector.captured.length).toBe(1);

      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection(cfg.otlpProxy.socketPath, () => {
          sock.write(
            `${JSON.stringify({ kind: "hook_event", payload: { session_id: "s-sock" } })}\n`,
          );
          sock.end();
        });
        sock.on("close", () => resolve());
        sock.on("error", reject);
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(proxy.counters.socketEvents).toBe(1);
      expect(getSpoolSummary(dir).pending).toBe(1);
    } finally {
      await proxy.close();
      await collector.close();
    }
  });

  test("spools scrubbed OTLP atomically when upstream is unreachable", async () => {
    const dir = makeTempDir();
    const cfg = makeConfig(dir, {
      httpTimeoutMs: 500,
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: "http://127.0.0.1:1",
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/edge.sock`,
      },
    });
    const proxy = await startEdgeProxy(cfg);
    try {
      const payload = gzipSync(
        Buffer.from(
          JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "codex_exec" },
                    },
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
                              stringValue: JSON.stringify({ cmd: "pytest -q" }),
                            },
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
        ),
      );
      const resp = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: payload,
        contentType: "application/json",
        headers: { "Content-Encoding": "gzip" },
        timeoutMs: 2000,
      });
      expect(resp.status).toBe(200);
      expect(proxy.counters.spooledOffline).toBe(1);
      expect(getSpoolSummary(dir).pending).toBe(1);
    } finally {
      await proxy.close();
    }
  });
});
