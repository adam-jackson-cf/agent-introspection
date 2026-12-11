import { mkdtempSync, rmSync } from "node:fs";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processAgyHookEvent } from "../../edge/src/adapters/agy";
import { normalizeClaudeHook } from "../../edge/src/adapters/claude";
import { emitOmpEventDirect } from "../../edge/src/adapters/omp";
import { loadEdgeConfig, type EdgeConfig } from "../../edge/src/config";
import {
  decodeExportLogsRequest,
  encodeExportLogsRequest,
} from "../../edge/src/otlp-proto";
import {
  flushSpool,
  getSpoolSummary,
  writeSpoolItem,
} from "../../edge/src/spool";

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
      const dir = mkdtempSync(join(tmpdir(), "ingest-test-"));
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

export function makeEdgeConfig(
  stateDir: string,
  endpoint: string,
  overrides: Partial<EdgeConfig> = {},
): EdgeConfig {
  const base = loadEdgeConfig({
    configPath: join(stateDir, "missing.toml"),
    env: { AGENT_INTROSPECTION_EDGE_STATE_DIR: stateDir },
    home: stateDir,
  });
  return {
    ...base,
    endpoint,
    mode: "ingest",
    hostId: "dev-laptop-1",
    stateDir,
    ...overrides,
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
