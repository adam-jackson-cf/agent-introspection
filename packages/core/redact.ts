/**
 * Shared credential/PII detection and redaction primitives for `packages/core`.
 *
 * Re-exports the shared zero-dependency redaction core from
 * `telemetry/protocol/redact.ts` and ClickHouse SQL pattern constants from
 * `./redact-sql`, adding Python-parity helpers matching
 * `src/agent_introspection/foundation/redact.py`.
 */

import {
  EXPOSURE_SNIPPET_MAX_CHARS,
  EXPOSURE_SNIPPET_RADIUS,
  REDACTED_CONTEXT_FALLBACK,
  isLowEntropyPrefixedBody,
  isSshOrRemoteEmailContext,
  redactCoreSecrets,
  redactOpaqueTokens,
} from "../../telemetry/protocol/redact";
import {
  CLI_BASIC_AUTH_BOOL_FLAG_PATTERN,
  CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN,
  CLI_BASIC_AUTH_PROXY_USER_PATTERN,
  CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN,
  CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN,
  EMAIL_GIT_HEADER_LINE_PATTERN,
  EMAIL_NOREPLY_EXCLUDE_PATTERN,
  EXPOSURE_KIND_PATTERNS,
  KV_SECRET_EXCLUDE_PATTERN,
  PREFIXED_KEY_EXCLUDE_PATTERN,
  SQL_DIAGNOSTIC_REDACTIONS,
} from "./redact-sql";

export * from "../../telemetry/protocol/redact";
export * from "./redact-sql";

function expandCaseInsensitive(body: string): string {
  let out = "";
  let inClass = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? "";
    if (ch === "\\" && i + 1 < body.length) {
      out += body.slice(i, i + 2);
      i += 1;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    out +=
      !inClass && ch >= "a" && ch <= "z" ? `[${ch}${ch.toUpperCase()}]` : ch;
  }
  return out;
}

function findGroupClose(src: string, start: number): number {
  let depth = 1;
  let inClass = false;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i] ?? "";
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[" || ch === "]") {
      inClass = ch === "[";
      continue;
    }
    if (inClass) continue;
    if (ch === "(") depth += 1;
    else if (ch === ")" && (depth -= 1) === 0) return i;
  }
  return src.length;
}

function compileRe2(pattern: string, extraFlags = ""): RegExp {
  let flags = extraFlags;
  let src = pattern;
  if (src.startsWith("(?i)") || src.startsWith("(?s)")) {
    const flag = src[2] ?? "";
    src = src.slice(4);
    if (!flags.includes(flag)) flags += flag;
  }
  let idx = src.indexOf("(?i:");
  while (idx >= 0) {
    const end = findGroupClose(src, idx + 4);
    const expanded = expandCaseInsensitive(src.slice(idx + 4, end));
    src = `${src.slice(0, idx)}(?:${expanded})${src.slice(end + 1)}`;
    idx = src.indexOf("(?i:");
  }
  return new RegExp(src, flags);
}

const PADDED_BASE64_RE =
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{20,}={1,2}(?![A-Za-z0-9+/=])/g;
const PLUS_BASE64_RE =
  /(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*\+)(?=[A-Za-z0-9+/]*[A-Za-z])(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{20,}={0,2}(?![A-Za-z0-9+/=])/g;
const LONG_MIXED_TOKEN_RE =
  /\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}\b/g;
// oxlint-disable-next-line eslint/no-control-regex -- intentionally normalizes ASCII control chars before snippet slicing
const CONTROL_WS_RE = /[\x00-\x1f\x7f\s]+/g;

const STRICT_EXPOSURE_RES: readonly (readonly [string, RegExp])[] =
  EXPOSURE_KIND_PATTERNS.map(([kind, pat]) => [kind, compileRe2(pat)]);
const EXPOSURE_EXCLUDE_RES: Readonly<Record<string, RegExp>> = {
  prefixed_key: compileRe2(PREFIXED_KEY_EXCLUDE_PATTERN),
  kv_secret: compileRe2(KV_SECRET_EXCLUDE_PATTERN),
};
const EMAIL_NOREPLY_RE = compileRe2(EMAIL_NOREPLY_EXCLUDE_PATTERN);
const EMAIL_GIT_HEADER_RE = compileRe2(EMAIL_GIT_HEADER_LINE_PATTERN);
const CLI_STRIP_PREFIX_RE = compileRe2(CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN);
const CLI_STRIP_NON_DEST_RE = compileRe2(
  CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN,
  "g",
);
const CLI_BOOL_FLAG_RE = compileRe2(CLI_BASIC_AUTH_BOOL_FLAG_PATTERN);
const CLI_LOOPBACK_DEST_RE = compileRe2(CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN);
const CLI_PROXY_USER_RE = compileRe2(CLI_BASIC_AUTH_PROXY_USER_PATTERN);
const CMD_SEGMENT_RE = /[^;&|\n]+/g;
const SQL_DIAGNOSTIC_JS_RES: readonly (readonly [RegExp, string])[] =
  SQL_DIAGNOSTIC_REDACTIONS.map(([pat, repl]) => [
    compileRe2(pat, "g"),
    repl.replaceAll("\\1", "$1").replaceAll("\\2", "$2"),
  ]);

const HOME_WINDOWS_RE =
  /[A-Za-z]:(?:\\{1,2}Users\\{1,2}(?:[^\\/\r\n;:")]+(?=\\)|[^\\/\s;:")]+(?<![',]))|\/Users\/(?:[^\\/\r\n;:")]+(?=\/)|[^\\/\s;:")]+(?<![',])))/gi;
const HOME_POSIX_RE =
  /(?<![A-Za-z0-9._-])(?:\/private)?\/(?:Users|home)\/(?:[^/\r\n;:")]+(?=\/)|[^/\s;:")]+(?<![',]))/g;
const HOME_ROOT_RE = /(?<![A-Za-z0-9._-])\/root(?=$|[/\s;:'",)])/g;
const URL_QUERY_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s?#]+)\?[^\s]*/g;

/** Replace Windows, POSIX, macOS /private, and /root home paths with `~` (Python parity). */
export function redactHomePaths(text: string): string {
  return text
    .replace(HOME_WINDOWS_RE, "~")
    .replace(HOME_POSIX_RE, "~")
    .replace(HOME_ROOT_RE, "~");
}

/** Strip URL query tokens, core secrets, emails, and home paths from a target. */
export function sanitizeTarget(target: string): string {
  const withoutQuery = target.trim().replace(URL_QUERY_RE, "$1");
  return redactHomePaths(redactCoreSecrets(withoutQuery, true));
}

/** External egress redaction matching `foundation/redact.py:redact_egress`. */
export function redactEgress(text: string): string {
  return redactHomePaths(redactOpaqueTokens(redactCoreSecrets(text, true)));
}

/** Broad diagnostic token scrubber matching `foundation/redact.py:redact_long_tokens`. */
export function redactLongTokens(text: string): string {
  return text
    .replace(PADDED_BASE64_RE, "[REDACTED]")
    .replace(PLUS_BASE64_RE, "[REDACTED]")
    .replace(LONG_MIXED_TOKEN_RE, "[REDACTED]");
}

interface ExposureSpan {
  readonly start: number;
  readonly end: number;
}

function isLoopbackOnlyCliSegment(segment: string): boolean {
  if (CLI_PROXY_USER_RE.test(segment)) return false;
  const afterCmd = segment.trim().replace(CLI_STRIP_PREFIX_RE, " ");
  const rest = afterCmd.replace(CLI_STRIP_NON_DEST_RE, " ").trim();
  const destTokens = rest
    ? rest
        .split(/\s+/)
        .filter((tok) => tok !== "" && !CLI_BOOL_FLAG_RE.test(tok))
    : [];
  return (
    destTokens.length > 0 &&
    destTokens.every((tok) =>
      CLI_LOOPBACK_DEST_RE.test(tok.replace(/^["']+|["']+$/g, "")),
    )
  );
}

function isExcludedEmailMatch(
  text: string,
  value: string,
  start: number,
  end: number,
): boolean {
  if (EMAIL_NOREPLY_RE.test(value)) return true;
  if (isSshOrRemoteEmailContext(text, start, end)) return true;
  const prefix = text.slice(0, start);
  const lastLit = prefix.lastIndexOf("\\n");
  const lineStart = Math.max(
    prefix.lastIndexOf("\n") + 1,
    lastLit >= 0 ? lastLit + 2 : 0,
  );
  return EMAIL_GIT_HEADER_RE.test(text.slice(lineStart, start));
}

function findFirstFiltered(
  pattern: RegExp,
  text: string,
  reject: (value: string, start: number, end: number) => boolean,
): ExposureSpan | null {
  const globalRe = new RegExp(pattern.source, `${pattern.flags}g`);
  for (const match of text.matchAll(globalRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!reject(match[0], start, end)) {
      return { start, end };
    }
  }
  return null;
}

function findFirstValidCliBasicAuth(
  pattern: RegExp,
  text: string,
): ExposureSpan | null {
  for (const segMatch of text.matchAll(CMD_SEGMENT_RE)) {
    const stripped = segMatch[0].trimStart();
    if (!stripped) continue;
    const segHit = pattern.exec(stripped);
    if (segHit !== null && !isLoopbackOnlyCliSegment(stripped)) {
      const searchFrom = Math.max(0, (segMatch.index ?? 0) - 1);
      const found = pattern.exec(text.slice(searchFrom));
      if (found !== null) {
        const start = searchFrom + found.index;
        return { start, end: start + found[0].length };
      }
      return { start: segHit.index, end: segHit.index + segHit[0].length };
    }
  }
  return null;
}

function firstValidExposureMatch(
  kind: string,
  pattern: RegExp,
  text: string,
): ExposureSpan | null {
  const excludeRe = EXPOSURE_EXCLUDE_RES[kind];
  if (excludeRe !== undefined) {
    return findFirstFiltered(
      pattern,
      text,
      (val) =>
        excludeRe.test(val) ||
        (kind === "prefixed_key" && isLowEntropyPrefixedBody(val)),
    );
  }
  if (kind === "email") {
    return findFirstFiltered(pattern, text, (val, start, end) =>
      isExcludedEmailMatch(text, val, start, end),
    );
  }
  if (kind === "cli_basic_auth") {
    return findFirstValidCliBasicAuth(pattern, text);
  }
  const hit = pattern.exec(text);
  return hit === null
    ? null
    : { start: hit.index, end: hit.index + hit[0].length };
}

/** Python-parity AE-20 exposure detector matching `foundation/redact.py:detect_exposure_kinds`. */
export function detectExposureKindsStrict(text: string): string[] {
  if (!text) return [];
  const kinds: string[] = [];
  for (const [kind, pattern] of STRICT_EXPOSURE_RES) {
    if (firstValidExposureMatch(kind, pattern, text) !== null) {
      kinds.push(kind);
    }
  }
  return kinds;
}

function findEarliestStrictExposure(text: string): ExposureSpan | null {
  let earliest: ExposureSpan | null = null;
  for (const [kind, pattern] of STRICT_EXPOSURE_RES) {
    const match = firstValidExposureMatch(kind, pattern, text);
    if (match !== null && (earliest === null || match.start < earliest.start)) {
      earliest = match;
    }
  }
  return earliest;
}

function scrubStrictPart(part: string): string {
  let cleaned = part;
  for (const [pattern, repl] of SQL_DIAGNOSTIC_JS_RES) {
    cleaned = cleaned.replace(pattern, repl);
  }
  return redactOpaqueTokens(redactCoreSecrets(cleaned, true));
}

/** Python-parity pre-redacted exposure snippet matching `foundation/redact.py:build_exposure_snippet`. */
export function buildExposureSnippetStrict(
  text: string,
  maxChars = EXPOSURE_SNIPPET_MAX_CHARS,
  radius = EXPOSURE_SNIPPET_RADIUS,
): string {
  if (!text) return "";
  const safe = redactHomePaths(text);
  const earliest = findEarliestStrictExposure(safe);
  if (earliest === null) return "";
  const { start, end } = earliest;
  const pre = scrubStrictPart(safe.slice(0, start));
  const hit = scrubStrictPart(safe.slice(start, end));
  const tail = scrubStrictPart(safe.slice(start));
  const joined =
    pre.slice(Math.max(0, pre.length - radius)) +
    tail.slice(0, hit.length + radius);
  const redacted = joined.replace(CONTROL_WS_RE, " ").trim().slice(0, maxChars);
  return !redacted || detectExposureKindsStrict(redacted).length > 0
    ? REDACTED_CONTEXT_FALLBACK
    : redacted;
}
