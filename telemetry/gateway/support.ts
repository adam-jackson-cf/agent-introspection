import { mkdtempSync, rmSync } from "node:fs";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processAgyHookEvent } from "../relay/capture/agy";
import { normalizeClaudeHook } from "../relay/capture/claude";
import { emitOmpEventDirect } from "../relay/capture/omp";
import { loadRelayConfig, type RelayConfig } from "../protocol/config";
import {
  decodeExportLogsRequest,
  encodeExportLogsRequest,
} from "../protocol/otlp-proto";
import { flushSpool, getSpoolSummary, writeSpoolItem } from "../relay/spool";

export {
  decodeExportLogsRequest,
  encodeExportLogsRequest,
  emitOmpEventDirect,
  flushSpool,
  getSpoolSummary,
  normalizeClaudeHook,
  processAgyHookEvent,
  writeSpoolItem,
};

export interface CapturedRequest {
  path: string;
  contentType: string;
  body: Buffer;
}

export function createTempTracker(): { make(): string; cleanup(): void } {
  const dirs: string[] = [];
  return {
    make() {
      const dir = mkdtempSync(join(tmpdir(), "gateway-test-"));
      dirs.push(dir);
      return dir;
    },
    cleanup() {
      while (dirs.length > 0) {
        rmSync(dirs.pop()!, { recursive: true, force: true });
      }
    },
  };
}

export function makeRelayConfig(
  stateDir: string,
  endpoint: string,
  overrides: Partial<RelayConfig> = {},
): RelayConfig {
  const base = loadRelayConfig({
    configPath: join(stateDir, "missing.toml"),
    env: { AGENT_INTROSPECTION_RELAY_STATE_DIR: stateDir },
    home: stateDir,
  });
  return {
    ...base,
    endpoint,
    mode: "gateway",
    hostId: "dev-laptop-1",
    stateDir,
    ...overrides,
  };
}

export function createKeepAliveClient(): {
  touch(url: string): Promise<void>;
  destroy(): void;
} {
  const agent = new http.Agent({ keepAlive: true });
  return {
    touch(url: string): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        const req = http.get(url, { agent }, (res) => {
          res.resume();
          res.once("end", () => resolve());
        });
        req.once("error", reject);
      });
    },
    destroy(): void {
      agent.destroy();
    },
  };
}

export function startMockSigNoz(): Promise<{
  url: string;
  captured: CapturedRequest[];
  close(): Promise<void>;
}> {
  const captured: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push({
        path: req.url ?? "/",
        contentType: String(req.headers["content-type"] ?? ""),
        body: Buffer.concat(chunks),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"partialSuccess":{}}');
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        captured,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
