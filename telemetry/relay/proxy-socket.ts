import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import * as net from "node:net";
import { dirname } from "node:path";
import type { RelayConfig } from "../protocol/config";
import { MAX_REQUEST_BYTES } from "./proxy-http";
import { enforceRingBuffer, writeSpoolItem } from "./spool";

function listenSocketServer(
  server: net.Server,
  socketPath: string,
): Promise<net.Server | null> {
  return new Promise<net.Server | null>((resolve) => {
    const onStartupError = (): void => {
      resolve(null);
    };
    server.once("error", onStartupError);
    server.listen(socketPath, () => {
      server.removeListener("error", onStartupError);
      server.on("error", () => {
        void socketPath;
      });
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        void socketPath;
      }
      resolve(server);
    });
  });
}

function handleSocketLine(
  line: string,
  config: RelayConfig,
  onSocketEvent: () => void,
): void {
  try {
    const parsed = JSON.parse(line) as {
      kind?: unknown;
      payload?: unknown;
    };
    if (
      parsed.kind === "hook_event" &&
      parsed.payload !== null &&
      typeof parsed.payload === "object" &&
      !Array.isArray(parsed.payload)
    ) {
      writeSpoolItem(
        config,
        "hook_event",
        parsed.payload as Record<string, unknown>,
      );
      enforceRingBuffer(config);
      onSocketEvent();
    }
  } catch {
    void line;
  }
}

export function startSocketListener(
  config: RelayConfig,
  onSocketEvent: () => void,
): Promise<net.Server | null> {
  const socketPath = config.otlpProxy.socketPath;
  if (!socketPath || process.platform === "win32") return Promise.resolve(null);
  try {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
    if (existsSync(socketPath)) unlinkSync(socketPath);
  } catch {
    return Promise.resolve(null);
  }
  const server = net.createServer((conn) => {
    let buffer = "";
    conn.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_REQUEST_BYTES) {
        conn.destroy();
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) handleSocketLine(line, config, onSocketEvent);
        idx = buffer.indexOf("\n");
      }
    });
  });
  return listenSocketServer(server, socketPath);
}

export async function closeSocketServer(
  socketServer: net.Server | null,
  socketPath: string,
): Promise<void> {
  if (!socketServer) return;
  await new Promise<void>((resolve) => {
    socketServer.close(() => resolve());
  });
  try {
    if (existsSync(socketPath)) unlinkSync(socketPath);
  } catch {
    void socketPath;
  }
}
