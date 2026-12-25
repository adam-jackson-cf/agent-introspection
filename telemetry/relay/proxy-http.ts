import type * as http from "node:http";
import { isLoopbackHost } from "../protocol/config";
import {
  decodeGzipBody,
  readBoundedBody,
  sendJson,
} from "../protocol/http-server-utils";

export { decodeGzipBody, readBoundedBody, sendJson };
export const MAX_REQUEST_BYTES = 16 * 1024 * 1024;

export function isProtobufContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower.includes("application/x-protobuf") ||
    lower.includes("application/protobuf")
  );
}

export function isAllowedOtlpContentType(
  rawHeader: string | undefined,
): boolean {
  if (rawHeader === undefined || rawHeader.trim() === "") return true;
  const mediaType = (rawHeader.split(";")[0] ?? "").trim().toLowerCase();
  return (
    mediaType === "application/json" ||
    mediaType === "application/x-protobuf" ||
    mediaType === "application/protobuf"
  );
}

function isTrustedLoopbackHostHeader(rawHost: string | undefined): boolean {
  if (typeof rawHost !== "string" || rawHost.trim() === "") return false;
  const trimmed = rawHost.trim();
  const ipv6 = /^\[([^\]]+)\](?::\d+)?$/.exec(trimmed);
  if (ipv6?.[1]) return isLoopbackHost(ipv6[1]);
  if (/[\s/\\@]/.test(trimmed)) return false;
  const hostOnly = trimmed.split(":")[0] ?? "";
  return isLoopbackHost(hostOnly);
}

function isTrustedLoopbackOrigin(rawOrigin: string | undefined): boolean {
  if (rawOrigin === undefined) return true;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function firstHeaderValue(
  header: string | string[] | undefined,
): string | undefined {
  return Array.isArray(header) ? header[0] : header;
}

export function validateProxyTrust(
  req: http.IncomingMessage,
): { status: number; error: string } | null {
  if (!isTrustedLoopbackHostHeader(req.headers.host)) {
    return { status: 403, error: "untrusted_host" };
  }
  if (!isTrustedLoopbackOrigin(firstHeaderValue(req.headers.origin))) {
    return { status: 403, error: "untrusted_origin" };
  }
  return null;
}

export function sendOtlpAck(
  res: http.ServerResponse,
  isProtobuf: boolean,
): void {
  if (isProtobuf) {
    res.writeHead(200, {
      "Content-Type": "application/x-protobuf",
      "Content-Length": 0,
    });
    res.end();
    return;
  }
  sendJson(res, 200, { partialSuccess: {} });
}
