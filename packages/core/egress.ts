import {
  CREDENTIAL_FLAG_ARG_RE,
  HIGH_CONFIDENCE_SECRET_KINDS,
  detectExposureKinds,
  detectSecretKinds,
  redactCoreSecrets,
  redactHomePaths,
  redactOpaqueTokens,
} from "./redact";

export const REDACTED_EGRESS = "[REDACTED_EGRESS]";

export const SAFE_EXACT_KEYS: ReadonlySet<string> = new Set([
  "session_id",
  "root_session_id",
  "task_id",
  "trace_id",
  "span_id",
  "log_id",
  "turn_id",
  "source_id",
  "arguments_hash",
  "failure_signature_hash",
  "status_hash",
  "ts",
  "start_ts",
  "end_ts",
  "day",
  "date",
  "harness",
  "project_bucket",
  "bucket_class",
  "model",
  "theme_id",
  "command_head",
  "command_sub",
]);

const FREE_TEXT_EMAIL_KEYS: ReadonlySet<string> = new Set([
  "detail",
  "failure_signature",
  "reason",
  "targets",
  "snippet",
  "sample_snippets",
  "message",
  "error",
  "status_message",
  "representative",
  "exemplar",
]);

export class EgressSanitizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EgressSanitizationError";
  }
}

export interface EgressAudit {
  readonly scrubbed_fields: number;
  readonly detected_kinds: readonly string[];
  readonly fallback_triggered: boolean;
}

export interface SanitizeFieldOptions {
  readonly includeEmails?: boolean;
  readonly stripOpaque?: boolean;
}

export interface CanonicalJsonOptions {
  readonly sortKeys?: boolean;
  readonly indent?: number | undefined;
}

export interface SanitizePayloadOptions {
  readonly includeEmails?: boolean;
  readonly warn?: ((message: string) => void) | undefined;
  readonly dumps?: ((value: unknown) => string) | undefined;
}

export interface SanitizeJsonOptions {
  readonly indent?: number | undefined;
  readonly sortKeys?: boolean;
  readonly includeEmails?: boolean;
  readonly warn?: ((message: string) => void) | undefined;
}

function defaultWarn(message: string): void {
  process.stderr.write(`${message}\n`);
}

function secretKinds(text: string, includeEmails: boolean): string[] {
  return detectSecretKinds(text, includeEmails);
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        out[key] = sortJsonValue(entry);
      }
    }
    return out;
  }
  return value;
}

/** Deterministic JSON serializer supporting key sorting and optional indentation. */
export function canonicalJsonStringify(
  value: unknown,
  options: CanonicalJsonOptions = {},
): string {
  const sortKeys = options.sortKeys ?? true;
  const normalized = sortKeys ? sortJsonValue(value) : value;
  return JSON.stringify(normalized, null, options.indent) ?? "null";
}

function sanitizeSafeKeyValue(
  text: string,
  includeEmails: boolean,
): [string, string[]] {
  const high = detectExposureKinds(text).filter((k) =>
    HIGH_CONFIDENCE_SECRET_KINDS.has(k),
  );
  const cleaned =
    high.length > 0 ? redactCoreSecrets(text, includeEmails) : text;
  return [redactHomePaths(cleaned), high];
}

/** Sanitize one string value respecting `SAFE_EXACT_KEYS`. */
export function sanitizeFieldValue(
  key: string | null,
  text: string,
  options: SanitizeFieldOptions = {},
): [string, string[]] {
  if (!text) return [text, []];
  const memo = options.stripOpaque ? null : activeWalkMemo;
  if (memo === null) return computeSanitizedFieldValue(key, text, options);
  const memoKey = walkMemoKey(key, text, options.includeEmails ?? false);
  const cached = memo.get(memoKey);
  if (cached !== undefined) return [cached[0], [...cached[1]]];
  const computed = computeSanitizedFieldValue(key, text, options);
  if (memo.size < WALK_MEMO_MAX_ENTRIES) {
    memo.set(memoKey, computed);
  }
  return [computed[0], [...computed[1]]];
}

const WALK_MEMO_MAX_ENTRIES = 8_192;
let activeWalkMemo: Map<string, readonly [string, readonly string[]]> | null =
  null;

function walkMemoKey(
  key: string | null,
  text: string,
  includeEmails: boolean,
): string {
  const keyClass =
    key !== null && SAFE_EXACT_KEYS.has(key)
      ? "S"
      : includeEmails || (key !== null && FREE_TEXT_EMAIL_KEYS.has(key))
        ? "E"
        : "N";
  return `${keyClass}\0${text}`;
}

function computeSanitizedFieldValue(
  key: string | null,
  text: string,
  options: SanitizeFieldOptions,
): [string, string[]] {
  const includeEmails = options.includeEmails ?? false;
  if (key !== null && SAFE_EXACT_KEYS.has(key)) {
    return sanitizeSafeKeyValue(text, includeEmails);
  }
  const scrubEmails =
    includeEmails || (key !== null && FREE_TEXT_EMAIL_KEYS.has(key));
  const matched = secretKinds(text, scrubEmails);
  let cleaned = redactCoreSecrets(text, scrubEmails);
  if (options.stripOpaque) cleaned = redactOpaqueTokens(cleaned);
  return [redactHomePaths(cleaned), matched];
}

interface WalkState {
  readonly includeEmails: boolean;
  readonly kinds: Set<string>;
  scrubbed: number;
}

function recordScrub(
  state: WalkState,
  changed: boolean,
  matched: readonly string[],
): void {
  if (!changed && matched.length === 0) return;
  state.scrubbed += 1;
  for (const kind of matched) state.kinds.add(kind);
}

function walkObject(
  record: Record<string, unknown>,
  state: WalkState,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [rawKey, rawVal] of Object.entries(record)) {
    const [cleanKey, keyMatched] = sanitizeFieldValue(null, rawKey, {
      includeEmails: state.includeEmails,
    });
    recordScrub(state, cleanKey !== rawKey, keyMatched);
    out[cleanKey] = walkSanitize(rawVal, rawKey, state);
  }
  return out;
}

function walkSanitize(
  value: unknown,
  key: string | null,
  state: WalkState,
): unknown {
  if (typeof value === "string") {
    const [cleaned, matched] = sanitizeFieldValue(key, value, {
      includeEmails: state.includeEmails,
    });
    recordScrub(state, cleaned !== value, matched);
    return cleaned;
  }
  if (Array.isArray(value)) {
    return value.map((item) => walkSanitize(item, key, state));
  }
  if (value !== null && typeof value === "object") {
    return walkObject(value as Record<string, unknown>, state);
  }
  return value;
}

function aggressiveScrubString(
  value: string,
  key: string | null,
  state: WalkState,
): string {
  const direct = secretKinds(value, state.includeEmails);
  const hit =
    direct.length > 0 || key === null
      ? direct
      : secretKinds(`"${key}":"${value}"`, state.includeEmails);
  if (hit.length === 0) return value;
  recordScrub(state, true, hit);
  return REDACTED_EGRESS;
}

function aggressiveScrubLeaf(
  value: unknown,
  key: string | null,
  state: WalkState,
): unknown {
  if (typeof value === "string") {
    return aggressiveScrubString(value, key, state);
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => {
      const prev = idx > 0 ? value[idx - 1] : null;
      if (
        typeof item === "string" &&
        typeof prev === "string" &&
        (CREDENTIAL_FLAG_ARG_RE.test(prev) || prev === "-p" || prev === "-a")
      ) {
        recordScrub(state, true, ["credential_flag"]);
        return REDACTED_EGRESS;
      }
      return aggressiveScrubLeaf(item, key, state);
    });
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [rawKey, rawVal] of Object.entries(value)) {
      out[rawKey] = aggressiveScrubLeaf(rawVal, rawKey, state);
    }
    return out;
  }
  return value;
}

function verifyAndSerialize(
  value: unknown,
  includeEmails: boolean,
  warn: (message: string) => void,
  dumps: (obj: unknown) => string,
): [unknown, string, EgressAudit] {
  const state: WalkState = { includeEmails, kinds: new Set(), scrubbed: 0 };
  const previousMemo = activeWalkMemo;
  activeWalkMemo = new Map();
  let sanitized: unknown;
  try {
    sanitized = walkSanitize(value, null, state);
  } finally {
    activeWalkMemo = previousMemo;
  }
  let serialized = dumps(sanitized);
  const remaining = secretKinds(serialized, includeEmails);
  let fallbackTriggered = false;
  if (remaining.length > 0) {
    fallbackTriggered = true;
    for (const kind of remaining) state.kinds.add(kind);
    const before = state.scrubbed;
    sanitized = aggressiveScrubLeaf(sanitized, null, state);
    const added = Math.max(state.scrubbed - before, remaining.length);
    warn(
      `EgressRedactionWarning: scrubbed ${added} secret match(es) before output`,
    );
    serialized = dumps(sanitized);
    const stillRemaining = secretKinds(serialized, includeEmails);
    if (stillRemaining.length > 0) {
      throw new EgressSanitizationError(
        `Egress payload failed fail-closed secret verification (remaining kinds: ${stillRemaining.join(", ")})`,
      );
    }
  }
  return [
    sanitized,
    serialized,
    {
      scrubbed_fields: state.scrubbed,
      detected_kinds: [...state.kinds].sort(),
      fallback_triggered: fallbackTriggered,
    },
  ];
}

export function sanitizePayloadWithJson(
  value: unknown,
  options: SanitizePayloadOptions = {},
): { value: unknown; json: string; audit: EgressAudit } {
  const [sanitized, serialized, audit] = verifyAndSerialize(
    value,
    options.includeEmails ?? false,
    options.warn ?? defaultWarn,
    options.dumps ?? ((obj) => canonicalJsonStringify(obj, { sortKeys: true })),
  );
  return { value: sanitized, json: serialized, audit };
}

export function sanitizePayload(
  value: unknown,
  options: SanitizePayloadOptions = {},
): [unknown, EgressAudit] {
  const result = sanitizePayloadWithJson(value, options);
  return [result.value, result.audit];
}

/** Sanitize a payload and return its verified JSON string and audit summary. */
export function sanitizeJson(
  value: unknown,
  options: SanitizeJsonOptions = {},
): [string, EgressAudit] {
  const sortKeys = options.sortKeys ?? true;
  const indent = options.indent;
  const [, serialized, audit] = verifyAndSerialize(
    value,
    options.includeEmails ?? false,
    options.warn ?? defaultWarn,
    (obj) => canonicalJsonStringify(obj, { sortKeys, indent }),
  );
  return [serialized, audit];
}

/** Scrub credentials, emails, and home paths from CLI error/diagnostic messages. */
export function redactErrorText(message: string): string {
  const cleaned = redactHomePaths(redactCoreSecrets(message, true));
  return secretKinds(cleaned, true).length > 0 ? REDACTED_EGRESS : cleaned;
}
