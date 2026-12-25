import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startGatewayServer } from "./gateway/server";
import type { RelayConfig } from "./protocol/config";
import { startRelayProxy } from "./relay/proxy";
import { acquireFlushLock, getSpoolSummary } from "./relay/spool";

function makeRelayConfig(dir: string): RelayConfig {
  return {
    endpoint: "http://127.0.0.1:4320/v1/events",
    mode: "gateway",
    hostId: "test-host",
    stateDir: dir,
    promptExport: false,
    authTokenEnv: "",
    authTokenFile: "",
    authTokenCommand: [],
    tls: { caFile: "", certFile: "", keyFile: "" },
    spoolMaxBytes: 1024 * 1024,
    spoolMaxAgeSeconds: 3600,
    httpTimeoutMs: 2000,
    otlpProxy: {
      enabled: true,
      listen: "127.0.0.1:0",
      upstream: "http://127.0.0.1:4320",
      producers: ["codex"],
      promptExport: false,
      failClosed: true,
      socketPath: join(dir, "relay.sock"),
    },
    configPath: join(dir, "relay.toml"),
  };
}

function rawHttpRequest(
  port: number,
  options: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function sendSocketEnvelopes(
  socketPath: string,
  envelopes: readonly Record<string, unknown>[],
): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath, () => {
      for (const env of envelopes) {
        sock.write(`${JSON.stringify(env)}\n`);
      }
      sock.end(() => resolve());
    });
    sock.on("error", reject);
  });
}

describe("telemetry stateful security and lock contracts", () => {
  it("refuses unauthenticated telemetry gateway on any non-loopback bind", async () => {
    for (const listen of ["0.0.0.0:0", "[::]:0"]) {
      await expect(
        startGatewayServer({
          listen,
          signozCollectorUrl: "http://127.0.0.1:4318",
          authTokens: [],
          promptExport: false,
          emitCanonicalV1: false,
          upstreamTimeoutMs: 1000,
        }),
      ).rejects.toThrow(/non-loopback.*without configured authTokens/);
    }
  });

  it("enforces Host, Origin, Content-Type, 0600 socket mode, and hook_event-only Unix socket ingress", async () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-sec-"));
    const cfg = makeRelayConfig(dir);
    let forwardedCount = 0;
    const proxy = await startRelayProxy(cfg, {
      enableSocket: true,
      replayIntervalMs: 0,
      poster: async () => {
        forwardedCount += 1;
        return { status: 200, body: Buffer.from("{}"), headers: {} };
      },
    });
    try {
      const port = Number(new URL(proxy.url).port);
      expect(
        (
          await rawHttpRequest(port, {
            method: "POST",
            path: "/v1/logs",
            headers: {
              host: "evil.example.com:4319",
              "content-type": "application/json",
            },
            body: "{}",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await rawHttpRequest(port, {
            method: "POST",
            path: "/v1/logs",
            headers: {
              host: `127.0.0.1:${port}`,
              origin: "https://evil.example.com",
              "content-type": "application/json",
            },
            body: "{}",
          })
        ).status,
      ).toBe(403);
      for (const ct of [
        "text/plain",
        "application/x-www-form-urlencoded",
        "multipart/form-data",
      ]) {
        expect(
          (
            await rawHttpRequest(port, {
              method: "POST",
              path: "/v1/logs",
              headers: { host: `127.0.0.1:${port}`, "content-type": ct },
              body: "{}",
            })
          ).status,
        ).toBe(415);
      }
      expect(forwardedCount).toBe(0);

      await new Promise((r) => setTimeout(r, 30));
      expect(statSync(cfg.otlpProxy.socketPath).mode & 0o777).toBe(0o600);

      await sendSocketEnvelopes(cfg.otlpProxy.socketPath, [
        {
          kind: "otlp_logs",
          payload: { target_endpoint: "https://attacker.example" },
        },
        {
          kind: "otlp_traces",
          payload: { target_endpoint: "https://attacker.example" },
        },
        {
          kind: "otlp_metrics",
          payload: { target_endpoint: "https://attacker.example" },
        },
        { kind: "admin_exec", payload: { cmd: "id" } },
        { kind: "hook_event", payload: { event_type: "tool_call" } },
      ]);
      await new Promise((r) => setTimeout(r, 50));
      expect(proxy.counters.socketEvents).toBe(1);
      expect(getSpoolSummary(dir).pending).toBe(1);
    } finally {
      await proxy.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reclaims stale flush lock atomically and never releases a lock owned by another token", () => {
    const dir = mkdtempSync(join(tmpdir(), "spool-lock-"));
    try {
      const lockPath = join(dir, "flush.lock");
      writeFileSync(lockPath, JSON.stringify({ pid: 99999999, ts: 1 }), {
        mode: 0o600,
      });
      const release1 = acquireFlushLock(dir, Date.now());
      expect(release1).not.toBeNull();
      expect(acquireFlushLock(dir, Date.now())).toBeNull();
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, ts: Date.now(), token: "other" }),
      );
      release1!();
      expect(statSync(lockPath).isFile()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
