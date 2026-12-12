/**
 * Fail-closed read-time egress sanitization gate for the Dashboard HTTP API.
 *
 * Shares the secret/PII regex core directly with `edge/src/redact-core.ts`
 * and mirrors `src/agent_introspection/foundation/redact.py` + `egress.py` so zero raw
 * secrets can leave any `/api/*` endpoint or error notice.
 */

import {
  CREDENTIAL_FLAG_ARG_RE,
  detectExposureKinds,
  detectSecretKinds,
  EXPOSURE_DETECTORS,
  HIGH_CONFIDENCE_SECRET_KINDS,
  redactCoreSecrets,
  redactHomePaths,
  SECRET_EXPOSURE_KINDS,
  type ExposureDetector,
} from "../../telemetry/protocol/redact";

export {
  detectExposureKinds,
  EXPOSURE_DETECTORS,
  redactCoreSecrets,
  SECRET_EXPOSURE_KINDS,
  type ExposureDetector,
};

export const REDACTED_EGRESS = "[REDACTED_EGRESS]";

export class EgressSanitizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EgressSanitizationError";
  }
}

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

let scrubCounter = 0;

export function egressScrubCount(): number {
  return scrubCounter;
}

export function resetEgressScrubCount(): void {
  scrubCounter = 0;
}

function secretKinds(text: string, includeEmails: boolean): string[] {
  return detectSecretKinds(text, includeEmails);
}

export function redactErrorText(message: string): string {
  let out = redactCoreSecrets(message, true);
  out = redactHomePaths(out);
  if (secretKinds(out, true).length > 0) {
    scrubCounter += 1;
    return REDACTED_EGRESS;
  }
  if (out !== message) scrubCounter += 1;
  return out;
}

function sanitizeLeaf(
  key: string | null,
  text: string,
  includeEmails: boolean,
): { value: string; scrubbed: boolean } {
  if (!text) return { value: text, scrubbed: false };
  if (key !== null && SAFE_EXACT_KEYS.has(key)) {
    const hasHigh = detectExposureKinds(text).some((kind) =>
      HIGH_CONFIDENCE_SECRET_KINDS.has(kind),
    );
    if (!hasHigh) return { value: text, scrubbed: false };
    return { value: redactCoreSecrets(text, includeEmails), scrubbed: true };
  }
  const scrubEmails =
    includeEmails || (key !== null && FREE_TEXT_EMAIL_KEYS.has(key));
  const cleaned = redactHomePaths(redactCoreSecrets(text, scrubEmails));
  return { value: cleaned, scrubbed: cleaned !== text };
}

function walkSanitize(
  value: unknown,
  key: string | null,
  includeEmails: boolean,
  counter: { count: number },
): unknown {
  if (typeof value === "string") {
    const result = sanitizeLeaf(key, value, includeEmails);
    if (result.scrubbed) counter.count += 1;
    return result.value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => walkSanitize(item, key, includeEmails, counter));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const cleanKey = sanitizeLeaf(null, k, includeEmails);
      if (cleanKey.scrubbed) counter.count += 1;
      out[cleanKey.value] = walkSanitize(v, k, includeEmails, counter);
    }
    return out;
  }
  return value;
}

function aggressiveScrub(
  value: unknown,
  key: string | null,
  includeEmails: boolean,
  counter: { count: number },
): unknown {
  if (typeof value === "string") {
    const direct = secretKinds(value, includeEmails);
    const paired =
      direct.length === 0 && key !== null
        ? secretKinds(`"${key}":"${value}"`, includeEmails)
        : [];
    if (direct.length > 0 || paired.length > 0) {
      counter.count += 1;
      return REDACTED_EGRESS;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => {
      const prev = idx > 0 ? value[idx - 1] : null;
      if (
        typeof item === "string" &&
        typeof prev === "string" &&
        (CREDENTIAL_FLAG_ARG_RE.test(prev) || prev === "-p" || prev === "-a")
      ) {
        counter.count += 1;
        return REDACTED_EGRESS;
      }
      return aggressiveScrub(item, key, includeEmails, counter);
    });
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = aggressiveScrub(v, k, includeEmails, counter);
    }
    return out;
  }
  return value;
}

export type SanitizeOptions = {
  includeEmails?: boolean;
  serialize?: (value: unknown) => string;
};

export function sanitizeResponsePayload(
  body: unknown,
  options: SanitizeOptions = {},
): unknown {
  const includeEmails = options.includeEmails ?? false;
  const serialize =
    options.serialize ?? ((val: unknown) => JSON.stringify(val));
  const counter = { count: 0 };
  let sanitized = walkSanitize(body, null, includeEmails, counter);
  const firstJson = serialize(sanitized) ?? "";
  const remaining = secretKinds(firstJson, includeEmails);
  if (remaining.length > 0) {
    sanitized = aggressiveScrub(sanitized, null, includeEmails, counter);
    const secondJson = serialize(sanitized) ?? "";
    const stillRemaining = secretKinds(secondJson, includeEmails);
    if (stillRemaining.length > 0) {
      scrubCounter += Math.max(1, counter.count);
      throw new EgressSanitizationError(
        `Response payload failed fail-closed egress verification (${stillRemaining.join(", ")})`,
      );
    }
  }
  if (counter.count > 0) scrubCounter += counter.count;
  return sanitized;
}
