/**
 * Text sanitization, redaction, failure-signature normalization, and exit-code
 * extraction helpers for local trace import.
 *
 * Parity port of text/sanitization primitives in
 * `src/agent_introspection/facts/trace_import_sanitize.py`.
 */

import { createHash } from "node:crypto";

import {
  redactCoreSecrets,
  redactHomePaths,
  redactOpaqueTokens,
} from "../core/redact";

export const MAX_TARGETS = 20;
export const TARGET_CHARS = 300;
export const SIGNATURE_CHARS = 80;
export const ERROR_MSG_CHARS = 120;
export const ATTR_STR_CHARS = 512;

const CRED_KEYS = [
  "email",
  "extensionPath",
  "err",
  "access",
  "refresh",
  "access_token",
  "refresh_token",
  "id_token",
  "authorization",
  "api_key",
  "secret",
  "password",
] as const;

export const SPAN_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  ...CRED_KEYS,
  "prompt",
  "user_prompt",
  "agy.prompt",
  "arguments",
  "output",
  "content",
  "user.email",
  "user.account_id",
  "user.account_uuid",
  "user.id",
  "organization.id",
  "gen_ai.tool.description",
  "pi.gen_ai.tool.call.intent",
  "omp.gen_ai.tool.call.intent",
  "body",
  "prompt_text",
  "response",
  "sessionFile",
  "rolloutPath",
  "server.address",
  "dockerfile",
  "context",
  "exception.stacktrace",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "url.full",
  "http.request.header.authorization",
  "db.connection_string",
  "x.command_preview",
  "command_preview",
  "agy.command.preview",
]);

export const LOG_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  ...SPAN_FORBIDDEN_KEYS,
  "cwd",
  "path",
  "error",
  "errorMessage",
  "text",
]);

export const HOOK_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  ...LOG_FORBIDDEN_KEYS,
  "tool_input",
  "tool_response",
  "message",
]);

export const HOME_FALLBACK_RE =
  /(?<![A-Za-z0-9._-])\/(?:Users|home)\/[A-Za-z0-9._-]+|(?<![A-Za-z0-9._-])\/root(?=[/\s;:,"]|$)/g;
export const HOME_SQL_PARITY_RE =
  /\/(?:Users|home)\/[A-Za-z0-9._-]+|\/root(?=[/\s;:,"]|$)/g;

const OUTPUT_NOISE_RE =
  /^(?:Chunk ID|Wall time|Process exited|Exit code|Original token count|Output:|Script completed|Script running)/;
const DIAGNOSTIC_RE =
  /(?:error|fail|denied|not permitted|no such|traceback|exception|cannot|can't|invalid|not found)/i;
const DIAGNOSTIC_TAIL_RE =
  /((?:error|fail|denied|not permitted|no such|traceback|exception|cannot|can't|invalid|not found).*)/i;
const EXCEPTION_LINE_RE =
  /^[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Exit|Interrupt)(?:\s*\[[A-Z_]+\])?(?::|$)/;
const GENERIC_LINE_RE =
  /^\s*(?:Traceback \(most recent call last\):|triggerUncaughtException\(|at |File "|node:internal|throw |raise |Script (?:failed|error:?)\s*$|error: script "[^"]*" exited|={3,}|- Status: failed)/;
const DIGITS_RE = /[0-9a-f]{8,}|\d+/g;
const EXIT_CODE_RES: readonly RegExp[] = [
  /Process exited with code (-?\d+)/,
  /^Exit code:\s*(-?\d+)/m,
  /command exited with (?:code|status)\s+(-?\d+)/i,
];
// oxlint-disable-next-line eslint/no-control-regex -- intentionally normalizes ASCII control chars in failure signatures
const CONTROL_WS_RE = /[\x00-\x1f\x7f\s]+/g;
const SIGNATURE_KEYS: ReadonlySet<string> = new Set([
  "x.failure_signature",
  "failure_signature",
  "agy.error.signature",
]);

/** Compute the lowercase SHA-256 hex digest of a UTF-8 string. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function utf8ExpectedLength(leadByte: number): number {
  if ((leadByte & 0x80) === 0) return 1;
  if ((leadByte & 0xe0) === 0xc0) return 2;
  if ((leadByte & 0xf0) === 0xe0) return 3;
  if ((leadByte & 0xf8) === 0xf0) return 4;
  return 1;
}

/** Truncate text to at most `maxBytes` UTF-8 bytes, dropping trailing partial sequences. */
export function truncateUtf8(text: string, maxBytes: number): string {
  const raw = Buffer.from(text, "utf8");
  if (raw.length <= maxBytes) return text;
  if (maxBytes <= 0) return "";
  let end = maxBytes;
  let lead = end - 1;
  while (lead > 0 && ((raw[lead] ?? 0) & 0xc0) === 0x80) {
    lead -= 1;
  }
  const leadByte = raw[lead] ?? 0;
  const expected = utf8ExpectedLength(leadByte);
  if (lead + expected > end) {
    end = lead;
  }
  return raw.subarray(0, end).toString("utf8");
}

export function sanitizeDisplayPath(text: string, maxChars = 240): string {
  if (!text) return "";
  const cleaned = redactHomePaths(redactCoreSecrets(text, true));
  return truncateUtf8(
    cleaned.replace(HOME_FALLBACK_RE, "~").slice(0, maxChars),
    maxChars,
  );
}

export function sanitizeText(text: string, maxChars = ATTR_STR_CHARS): string {
  if (!text) return "";
  const cleaned = redactHomePaths(redactCoreSecrets(text, true));
  return truncateUtf8(
    cleaned.replace(HOME_SQL_PARITY_RE, "~").slice(0, maxChars),
    maxChars,
  );
}

export function sanitizeWorkdir(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  return sanitizeText(raw.trim(), 300);
}

function attrCapForKey(key: string): number {
  if (SIGNATURE_KEYS.has(key)) return SIGNATURE_CHARS;
  return key === "error.message" ? ERROR_MSG_CHARS : ATTR_STR_CHARS;
}

export function sanitizeAttrMap(
  raw: Readonly<Record<string, string>>,
  forbidden: ReadonlySet<string>,
  unlimitedKeys: ReadonlySet<string> = new Set(),
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!value || forbidden.has(key) || key.endsWith(".tool.call.intent")) {
      continue;
    }
    if (unlimitedKeys.has(key)) {
      const scrubbed = redactHomePaths(redactCoreSecrets(value, true));
      clean[key] = scrubbed.replace(HOME_SQL_PARITY_RE, "~");
      continue;
    }
    const sanitized = sanitizeText(value, attrCapForKey(key));
    if (sanitized) clean[key] = sanitized;
  }
  return clean;
}

function pickDiagnosticLine(lines: readonly string[]): string {
  const exceptions = lines.filter((line) => EXCEPTION_LINE_RE.test(line));
  if (exceptions.length > 0) {
    return exceptions[exceptions.length - 1] ?? "";
  }
  const diag = lines.filter((line) => DIAGNOSTIC_RE.test(line));
  const specific = diag.filter((line) => !GENERIC_LINE_RE.test(line));
  if (specific.length > 0) return specific[0] ?? "";
  return diag[0] ?? "";
}

export function normalizeFailureSignature(raw: string): [string, string] {
  if (!raw || !raw.trim()) return ["", ""];
  const lines = raw
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !OUTPUT_NOISE_RE.test(line));
  let picked = pickDiagnosticLine(lines);
  if (picked && !DIAGNOSTIC_RE.test(picked.slice(0, SIGNATURE_CHARS))) {
    const tail = DIAGNOSTIC_TAIL_RE.exec(picked);
    picked = tail?.[1] ?? "";
  }
  if (!picked) return ["", ""];
  const redacted = redactHomePaths(
    redactOpaqueTokens(redactCoreSecrets(picked, true)),
  );
  const cleaned = redacted
    .replace(HOME_FALLBACK_RE, "~")
    .replace(DIGITS_RE, "N")
    .replace(CONTROL_WS_RE, " ")
    .trim();
  return cleaned
    ? [cleaned.slice(0, SIGNATURE_CHARS), sha256Hex(cleaned).slice(0, 16)]
    : ["", ""];
}

export function extractExitCode(output: string): number | null {
  if (!output) return null;
  for (const pattern of EXIT_CODE_RES) {
    const match = pattern.exec(output);
    if (match?.[1] !== undefined) {
      const parsed = Number.parseInt(match[1], 10);
      return Number.isNaN(parsed) ? null : parsed;
    }
  }
  return null;
}
