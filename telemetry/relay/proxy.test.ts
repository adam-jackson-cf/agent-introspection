import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { loadRelayConfig, type RelayConfig } from "../protocol/config";
import { createStubCollector, runLiveProxyCanary } from "./doctor";
import { httpPost } from "../protocol/http-client";
import { startRelayProxy } from "./proxy";
import {
  createDeterministicReplayHarness,
  getSpoolSummary,
  sendSocketEnvelopesAndWait,
} from "./support";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(`${tmpdir()}/relay-proxy-`);
  tempDirs.push(dir);
  return dir;
}

function makeConfig(
  stateDir: string,
  overrides: Partial<RelayConfig> = {},
): RelayConfig {
  const base = loadRelayConfig({
    configPath: `${stateDir}/missing-relay.toml`,
    env: { AGENT_INTROSPECTION_RELAY_STATE_DIR: stateDir },
    home: stateDir,
  });
  return { ...base, stateDir, hostId: "test-laptop", ...overrides };
}

function startMockConnectProxy(seenConnectHeaders: string[]): Promise<{
  port: number;
  close(): Promise<void>;
}> {
  const mockProxy = net.createServer((socket) => {
    socket.once("data", (chunk) => {
      seenConnectHeaders.push(chunk.toString("utf8"));
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
  });
  return new Promise((resolve) => {
    mockProxy.listen(0, "127.0.0.1", () => {
      const addr = mockProxy.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        close: () => new Promise<void>((done) => mockProxy.close(() => done())),
      });
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("relay proxy fail-closed & offline resilience", () => {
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
        socketPath: `${dir}/relay.sock`,
      },
    });
    const proxy = await startRelayProxy(cfg, { enableSocket: true });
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

      await sendSocketEnvelopesAndWait(
        proxy.socketServer!,
        cfg.otlpProxy.socketPath,
        [{ kind: "hook_event", payload: { session_id: "s-sock" } }],
      );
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
        socketPath: `${dir}/relay.sock`,
      },
    });
    const proxy = await startRelayProxy(cfg);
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

  test("automatically replays offline-spooled events once upstream recovers and enriches direct_otlp codex logs", async () => {
    const dir = makeTempDir();
    let online = false;
    const delivered: Buffer[] = [];
    const cfg = makeConfig(dir, {
      mode: "direct_otlp",
      httpTimeoutMs: 500,
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: "http://127.0.0.1:4399",
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const replay = createDeterministicReplayHarness();
    const proxy = await startRelayProxy(cfg, {
      replayIntervalMs: 40,
      onReplay: replay.onReplay,
      scheduleInterval: replay.scheduleInterval,
      poster: async (opts) => {
        if (!online) throw new Error("ECONNREFUSED");
        delivered.push(opts.body);
        return { status: 200, headers: {}, body: Buffer.from("{}") };
      },
    });
    try {
      await replay.nextReplay();
      expect(replay.getIntervalMs()).toBe(40);
      const codexPayload = JSON.stringify({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "codex_exec" } },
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
                            cmd: "uv run pytest -q && git commit --no-verify -m x",
                          }),
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      });
      const resp = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: Buffer.from(codexPayload, "utf8"),
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(resp.status).toBe(200);
      expect(getSpoolSummary(dir).pending).toBe(1);

      online = true;
      replay.tick();
      const outcome = await replay.nextReplay();
      expect(outcome.sent).toBe(1);
      expect(getSpoolSummary(dir).pending).toBe(0);
      expect(delivered.length).toBe(1);
      expect(proxy.counters.replayedFromSpool).toBe(1);
      const replayedText = delivered[0]!.toString("utf8");
      expect(replayedText).toContain("x.command_head");
      expect(replayedText).toContain("x.gate_bypass");
      expect(replayedText).not.toContain("x.command_preview");
    } finally {
      await proxy.close();
      expect(replay.isStopped()).toBe(true);
    }
  });

  test("spools on upstream 401/403 for token rotation recovery and quarantines permanent 400 rejections", async () => {
    const dir = makeTempDir();
    let statusToReturn = 401;
    const delivered: Buffer[] = [];
    const cfg = makeConfig(dir, {
      mode: "direct_otlp",
      httpTimeoutMs: 500,
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: "http://127.0.0.1:4399",
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const replay = createDeterministicReplayHarness();
    const proxy = await startRelayProxy(cfg, {
      replayIntervalMs: 40,
      onReplay: replay.onReplay,
      scheduleInterval: replay.scheduleInterval,
      poster: async (opts) => {
        if (statusToReturn === 200) delivered.push(opts.body);
        return { status: statusToReturn, headers: {}, body: Buffer.from("{}") };
      },
    });
    try {
      await replay.nextReplay();
      const r1 = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: Buffer.from('{"resourceLogs":[]}', "utf8"),
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(r1.status).toBe(200);
      expect(proxy.counters.spooledOffline).toBe(1);
      expect(getSpoolSummary(dir).pending).toBe(1);

      statusToReturn = 200;
      replay.tick();
      const outcome = await replay.nextReplay();
      expect(outcome.sent).toBe(1);
      expect(getSpoolSummary(dir).pending).toBe(0);
      expect(delivered.length).toBe(1);

      statusToReturn = 400;
      const r2 = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: Buffer.from('{"resourceLogs":[]}', "utf8"),
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(r2.status).toBe(200);
      expect(proxy.counters.quarantined).toBe(1);
      expect(getSpoolSummary(dir).rejected).toBe(1);
    } finally {
      await proxy.close();
      expect(replay.isStopped()).toBe(true);
    }
  });

  test("tunnels HTTPS requests through HTTPS_PROXY using HTTP CONNECT", async () => {
    const seenConnectHeaders: string[] = [];
    const mockProxy = await startMockConnectProxy(seenConnectHeaders);
    const prevHttpsProxy = process.env["HTTPS_PROXY"];
    const prevNoProxy = process.env["NO_PROXY"];
    process.env["HTTPS_PROXY"] = `http://svc:pass@127.0.0.1:${mockProxy.port}`;
    delete process.env["NO_PROXY"];
    try {
      await expect(
        httpPost({
          url: "https://telemetry.corp.invalid:8443/v1/events",
          body: Buffer.from("{}"),
          contentType: "application/json",
          timeoutMs: 1500,
        }),
      ).rejects.toThrow("proxy CONNECT failed with status 502");
      expect(seenConnectHeaders.length).toBe(1);
      expect(seenConnectHeaders[0]).toContain(
        "CONNECT telemetry.corp.invalid:8443 HTTP/1.1",
      );
      expect(seenConnectHeaders[0]).toContain("Proxy-Authorization: Basic ");
    } finally {
      if (prevHttpsProxy === undefined) delete process.env["HTTPS_PROXY"];
      else process.env["HTTPS_PROXY"] = prevHttpsProxy;
      if (prevNoProxy !== undefined) process.env["NO_PROXY"] = prevNoProxy;
      await mockProxy.close();
    }
  });

  test("runLiveProxyCanary detects gzipped unsanitized pass-through and missing capture", async () => {
    const collector = await createStubCollector();
    const passthrough = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const raw = Buffer.from(await req.arrayBuffer());
        await fetch(`${collector.url}/v1/logs`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Encoding": "gzip",
          },
          body: gzipSync(raw),
        });
        return new Response("{}", { status: 200 });
      },
    });
    const silent = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response("{}", { status: 200 });
      },
    });
    try {
      expect(await runLiveProxyCanary(passthrough.url.origin, collector)).toBe(
        false,
      );
      expect(await runLiveProxyCanary(silent.url.origin, collector)).toBe(
        false,
      );
    } finally {
      await passthrough.stop(true);
      await silent.stop(true);
      await collector.close();
    }
  });

  test("strips /v1/events suffix from configured upstream before forwarding OTLP signals", async () => {
    const dir = makeTempDir();
    const seenPaths: string[] = [];
    const seenHeaders: Array<Record<string, string | null>> = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        seenPaths.push(new URL(req.url).pathname);
        seenHeaders.push({
          "x-introspection-edge-proxy": req.headers.get(
            "x-introspection-edge-proxy",
          ),
        });
        return new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const cfg = makeConfig(dir, {
      otlpProxy: {
        enabled: true,
        listen: "127.0.0.1:0",
        upstream: `http://127.0.0.1:${upstream.port}/v1/events`,
        producers: ["codex"],
        promptExport: false,
        failClosed: true,
        socketPath: `${dir}/relay.sock`,
      },
    });
    const proxy = await startRelayProxy(cfg, { enableSocket: false });
    try {
      const resp = await httpPost({
        url: `${proxy.url}/v1/logs`,
        body: Buffer.from(JSON.stringify({ resourceLogs: [] }), "utf8"),
        contentType: "application/json",
        timeoutMs: 2000,
      });
      expect(resp.status).toBe(200);
      expect(seenPaths).toEqual(["/v1/logs"]);
      expect(seenHeaders[0]?.["x-introspection-edge-proxy"]).toBeNull();
    } finally {
      await proxy.close();
      await upstream.stop(true);
    }
  });

  test("relay CLI exits nonzero on proxy startup errors while hooks remain passive", () => {
    const cliPath = new URL("./cli.ts", import.meta.url).pathname;
    const tmp = makeTempDir();
    const env = {
      ...process.env,
      HOME: tmp,
      XDG_CONFIG_HOME: `${tmp}/config`,
      XDG_STATE_HOME: `${tmp}/state`,
      AGENT_INTROSPECTION_RELAY_STATE_DIR: `${tmp}/state`,
    };
    const proxyRes = Bun.spawnSync(
      [process.execPath, cliPath, "proxy", "--listen", "0.0.0.0:4319"],
      { stdout: "pipe", stderr: "pipe", env },
    );
    expect(proxyRes.exitCode).toBe(1);
    expect(Buffer.from(proxyRes.stderr).toString("utf8")).toContain("loopback");

    const hookRes = Bun.spawnSync(
      [process.execPath, cliPath, "hook", "claude-code", "PreToolUse"],
      {
        stdin: Buffer.from("not-valid-json", "utf8"),
        stdout: "pipe",
        stderr: "pipe",
        env,
      },
    );
    expect(hookRes.exitCode).toBe(0);
  });
});
