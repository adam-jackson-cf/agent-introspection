/**
 * Pure numeric, statistical, timestamp, and sanitization helpers for Stage 2
 * theme builders.
 *
 * Parity helpers for `src/agent_introspection/diagnosis/theme_builders_core.py`.
 */

import { SAFE_EXACT_KEYS, sanitizeFieldValue } from "../core/egress";
import { sanitizeText } from "./jev-actions";

export { sanitizeText };

const FORBIDDEN_RAW_KEYS: ReadonlySet<string> = new Set([
  "prompt",
  "raw_prompt",
  "message",
  "raw_diff",
  "source_code",
  "rule_text",
  "comment_excerpt",
  "diff_summary",
  "api_key",
  "token",
  "secret",
]);

export type RowRecord = Readonly<Record<string, unknown>>;
export type MutableRow = Record<string, unknown>;
export type CaveatRecord = {
  code: string;
  severity: string;
  message: string;
};
export type ThemeBuilderResult = [
  MutableRow,
  MutableRow[],
  Record<string, unknown>[],
];

/** Python-compatible round-half-to-even rounding. */
export function roundTo(value: number, digits = 0): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const rounded =
    diff === 0.5
      ? floored % 2 === 0
        ? floored
        : floored + 1
      : Math.round(scaled);
  const result = rounded / factor;
  return Object.is(result, -0) ? 0 : result;
}

/** Lexicographic code-point comparison matching Python string ordering. */
export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Lexicographic comparison of equal-length string tuples. */
export function compareStringTuples(
  a: readonly string[],
  b: readonly string[],
): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const cmp = compareStrings(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}

export function optNum(value: unknown): number | null {
  if (typeof value === "boolean" || value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function num(value: unknown, fallback = 0.0): number {
  const parsed = optNum(value);
  return parsed === null ? fallback : parsed;
}

export function asInt(value: unknown, fallback = 0): number {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  return roundTo(num(value, fallback), 0);
}

export function optInt(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean") {
    return null;
  }
  const parsed = optNum(value);
  return parsed !== null ? roundTo(parsed, 0) : null;
}

export function asBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const low = value.trim().toLowerCase();
    return low === "1" || low === "true" || low === "yes";
  }
  return false;
}

export function asStr(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

export function rate(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return roundTo(numerator / denominator, 4);
}

export function fmean(values: readonly number[]): number {
  let sum = 0.0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function correctionRate(rows: readonly RowRecord[]): number | null {
  const known = rows.filter(
    (r) => r["corrected_next"] !== null && r["corrected_next"] !== undefined,
  );
  const count = known.filter((r) => asBool(r["corrected_next"])).length;
  return rate(count, known.length);
}

export function correctionKindRate(
  rows: readonly RowRecord[],
  kind: string,
): number | null {
  const known = rows.filter(
    (r) => r["corrected_next"] !== null && r["corrected_next"] !== undefined,
  );
  const count = known.filter(
    (r) => asStr(r["correction_kind_next"], "") === kind,
  ).length;
  return rate(count, known.length);
}

export function callWeight(call: RowRecord): number {
  return asInt(call["calls"], 1);
}

export function median(values: readonly number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  const val =
    clean.length % 2 === 1
      ? clean[mid]!
      : (clean[mid - 1]! + clean[mid]!) / 2.0;
  return roundTo(val, 4);
}

export function percentile(
  values: readonly number[],
  pct: number,
): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return roundTo(clean[0]!, 4);
  const pos = (clean.length - 1) * Math.max(0.0, Math.min(1.0, pct / 100.0));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return roundTo(clean[lo]!, 4);
  const frac = pos - lo;
  return roundTo(clean[lo]! * (1.0 - frac) + clean[hi]! * frac, 4);
}

/** Compute exact Gini coefficient over non-negative values in [0.0, 1.0]. */
export function giniCoefficient(values: readonly number[]): number {
  const clean = values
    .filter((v) => Number.isFinite(v))
    .map((v) => Math.max(0.0, v))
    .sort((a, b) => a - b);
  const n = clean.length;
  if (n <= 1) return 0.0;
  let total = 0.0;
  for (const val of clean) total += val;
  if (total <= 0.0) return 0.0;
  let weighted = 0.0;
  for (let i = 0; i < n; i += 1) {
    weighted += (2 * (i + 1) - n - 1) * clean[i]!;
  }
  return roundTo(Math.max(0.0, Math.min(1.0, weighted / (n * total))), 4);
}

export function sanitizeValue(
  value: unknown,
  key: string | null = null,
): unknown {
  if (typeof value === "string") {
    if (key !== null && SAFE_EXACT_KEYS.has(key)) {
      const [cleaned] = sanitizeFieldValue(key, value, { includeEmails: true });
      return cleaned;
    }
    return sanitizeText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, key));
  }
  if (value !== null && typeof value === "object") {
    const out: MutableRow = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!FORBIDDEN_RAW_KEYS.has(k.toLowerCase())) {
        out[k] = sanitizeValue(v, k);
      }
    }
    return out;
  }
  return value;
}

export function caveat(
  code: string,
  message: string,
  severity = "info",
): CaveatRecord {
  return { code, severity, message: sanitizeText(message) };
}

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|z|[+-]\d{2}:?\d{2})?$/;

function validCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function parseTzOffsetSeconds(tz: string | undefined): number {
  if (!tz || tz === "Z" || tz === "z") return 0;
  const sign = tz.startsWith("-") ? -1 : 1;
  const digits = tz.slice(1).replace(":", "");
  const hours = Number(digits.slice(0, 2));
  const mins = Number(digits.slice(2, 4));
  return sign * (hours * 3600 + mins * 60);
}

function parseHmsParts(
  match: RegExpExecArray,
): [number, number, number, number] | null {
  const hour = match[4] !== undefined ? Number(match[4]) : 0;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const fracSec = match[7] !== undefined ? Number(`0.${match[7]}`) : 0;
  return [hour, minute, second, fracSec];
}

export function parseIsoUtc(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = ISO_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!validCalendarDate(year, month, day)) return null;
  const hms = parseHmsParts(match);
  if (!hms) return null;
  const [hour, minute, second, fracSec] = hms;
  const offsetSec = parseTzOffsetSeconds(match[8]);
  const baseMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return baseMs / 1000 + fracSec - offsetSec;
}

export function countCommits(rows: readonly RowRecord[]): number {
  const shas = new Set<string>();
  for (const r of rows) {
    const sha = asStr(r["commit_sha"], "").trim();
    if (sha) shas.add(sha);
  }
  return shas.size > 0 ? shas.size : rows.length;
}

export function envFailureCalls(task: RowRecord): number {
  return asInt(task["env_failure_calls"]);
}
