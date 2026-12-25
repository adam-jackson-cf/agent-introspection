import { timingSafeEqual } from "node:crypto";
import type * as http from "node:http";
import {
  decodeGzipBody,
  readBoundedBody,
  sendJson,
} from "../protocol/http-server-utils";

export { decodeGzipBody, readBoundedBody, sendJson };
export const MAX_BODY_BYTES = 24 * 1024 * 1024;

function constantTimeTokenMatch(candidate: string, allowed: string[]): boolean {
  if (allowed.length === 0) return false;
  const candBuf = Buffer.from(candidate, "utf8");
  let matched = false;
  for (const token of allowed) {
    const tokBuf = Buffer.from(token, "utf8");
    if (candBuf.length === tokBuf.length && timingSafeEqual(candBuf, tokBuf)) {
      matched = true;
    }
  }
  return matched;
}

export function checkBearerAuth(
  req: http.IncomingMessage,
  authTokens: string[],
  requireAuth: boolean,
): boolean {
  if (!requireAuth && authTokens.length === 0) return true;
  if (authTokens.length === 0) return false;
  const header = String(req.headers["authorization"] ?? "").trim();
  if (!header.toLowerCase().startsWith("bearer ")) return false;
  const candidate = header.slice(7).trim();
  return candidate.length > 0 && constantTimeTokenMatch(candidate, authTokens);
}
