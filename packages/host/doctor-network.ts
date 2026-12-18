/**
 * Direct TCP and HTTP probes for `doctor` using `node:net`, `node:http`, and
 * `node:https` with proxy bypass (`agent: false`).
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import http from "node:http";
import https from "node:https";
import net from "node:net";
import { READINESS_MAX_BYTES } from "./dashboard-service";
import {
  CONNECT_TIMEOUT_SECONDS,
  HTTP_TIMEOUT_SECONDS,
  type Network,
} from "./doctor-types";

const ERROR_JSON_MAX_BYTES = 4096;

function isJsonContentType(header: string | string[] | undefined): boolean {
  if (header === undefined) return false;
  const raw = Array.isArray(header) ? (header[0] ?? "") : header;
  return raw.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

function readBoundedResponse(
  res: http.IncomingMessage,
  limit: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    res.on("data", (chunk: Buffer) => {
      if (total >= limit) return;
      const remaining = limit - total;
      const slice =
        chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      total += slice.length;
    });
    res.on("end", () => resolve(Buffer.concat(chunks)));
    res.on("error", reject);
  });
}

function defaultConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = net.createConnection({ host, port });
    socket.setTimeout(CONNECT_TIMEOUT_SECONDS * 1000);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function defaultPostJson(url: string, body: Buffer): Promise<number> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      {
        method: "POST",
        agent: false,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(body.byteLength),
        },
        timeout: HTTP_TIMEOUT_SECONDS * 1000,
      },
      (res) => {
        res.resume();
        res.once("end", () => resolve(res.statusCode ?? 0));
        res.once("error", reject);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("ETIMEDOUT"));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function defaultOpenLocal(url: string): Promise<readonly [number, Buffer]> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (error) {
      reject(error);
      return;
    }
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      {
        method: "GET",
        agent: false,
        timeout: HTTP_TIMEOUT_SECONDS * 1000,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const limit =
          statusCode >= 400
            ? isJsonContentType(res.headers["content-type"])
              ? ERROR_JSON_MAX_BYTES
              : 0
            : READINESS_MAX_BYTES;
        if (limit === 0) {
          res.resume();
          res.once("end", () => resolve([statusCode, Buffer.alloc(0)]));
          res.once("error", reject);
          return;
        }
        readBoundedResponse(res, limit).then(
          (buf) => resolve([statusCode, buf]),
          reject,
        );
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("ETIMEDOUT"));
    });
    req.on("error", reject);
    req.end();
  });
}

export const SYSTEM_NETWORK: Network = Object.freeze({
  connect: defaultConnect,
  postJson: defaultPostJson,
  openLocal: defaultOpenLocal,
});

export async function tcpOpen(
  host: string,
  port: number,
  network: Network = SYSTEM_NETWORK,
): Promise<boolean> {
  try {
    return Boolean(await network.connect(host, port));
  } catch {
    return false;
  }
}

export async function postJson(
  url: string,
  body: Uint8Array | Buffer | string,
  network: Network = SYSTEM_NETWORK,
): Promise<number> {
  const payload =
    typeof body === "string"
      ? Buffer.from(body, "utf8")
      : Buffer.isBuffer(body)
        ? body
        : Buffer.from(body);
  return Number(await network.postJson(url, payload));
}

export async function httpGet(
  url: string,
  network: Network = SYSTEM_NETWORK,
): Promise<readonly [number, Buffer]> {
  const [status, raw] = await network.openLocal(url);
  return [Number(status), raw];
}
