import type * as http from "node:http";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const gunzipAsync = promisify(gunzip);

export function sendJson(
  res: http.ServerResponse,
  status: number,
  body: Record<string, unknown>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function readBoundedBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy(new Error("request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export async function decodeGzipBody(
  raw: Buffer,
  contentEncoding: string,
  maxOutputLength: number,
): Promise<Buffer> {
  if (!contentEncoding.toLowerCase().includes("gzip")) return raw;
  try {
    return await gunzipAsync(raw, { maxOutputLength });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (err instanceof RangeError || code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("request body too large", { cause: err });
    }
    throw err;
  }
}
