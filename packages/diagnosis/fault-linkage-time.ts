/**
 * Timestamp parsing/formatting, coercion, and normalization helpers for AE-16 fault linkage.
 *
 * Zero-dependency Node >=18 ESM port of core helpers in
 * `src/agent_introspection/diagnosis/fault_linkage.py`.
 */

export type WindowName = "24h" | "7d" | "30d";

export type FailureEventKind =
  "tool_failure" | "user_correction" | "verify_failure" | "build_error";

export type TimestampInput = string | number | Date;

export const WINDOW_SECONDS: Readonly<Record<WindowName, number>> = {
  "24h": 24 * 3600,
  "7d": 7 * 86_400,
  "30d": 30 * 86_400,
};

export const WINDOW_NAMES: readonly [WindowName, WindowName, WindowName] = [
  "24h",
  "7d",
  "30d",
];

const EVENT_KIND_MAP: Readonly<Record<string, FailureEventKind>> = {
  "ae-01": "tool_failure",
  ae_01: "tool_failure",
  tool_failure: "tool_failure",
  tool_error: "tool_failure",
  edit_error: "tool_failure",
  "ae-03": "user_correction",
  ae_03: "user_correction",
  user_correction: "user_correction",
  correction: "user_correction",
  "ae-04": "verify_failure",
  ae_04: "verify_failure",
  verify_failure: "verify_failure",
  test_failure: "verify_failure",
  "ae-05": "build_error",
  ae_05: "build_error",
  build_error: "build_error",
  runtime_error: "build_error",
  compile_error: "build_error",
};

const TRUTHY_STRINGS: ReadonlySet<string> = new Set(["1", "true", "yes", "y"]);

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(?:([Zz])|([+-])(\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d+))?)?)?)?$/;
const INT_STR_RE = /^[+-]?\d+$/;

interface DateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function inRange(val: number, min: number, max: number): boolean {
  return val >= min && val <= max;
}

function hasValidRanges(parts: DateTimeParts): boolean {
  return (
    inRange(parts.month, 1, 12) &&
    inRange(parts.day, 1, 31) &&
    inRange(parts.hour, 0, 23) &&
    inRange(parts.minute, 0, 59) &&
    inRange(parts.second, 0, 59)
  );
}

function validateCalendarParts(parts: DateTimeParts, raw: string): number {
  const { year, month, day, hour, minute, second } = parts;
  if (!hasValidRanges(parts)) {
    throw new Error(`Invalid isoformat string: ${JSON.stringify(raw)}`);
  }
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid isoformat string: ${JSON.stringify(raw)}`);
  }
  return utcMs / 1000;
}

function parseOptionalPart(part: string | undefined): number {
  return part ? Number(part) : 0;
}

function parseTzOffsetSeconds(match: RegExpExecArray, raw: string): number {
  const signChar = match[9];
  if (match[8] || !signChar) return 0;
  const tzHour = parseOptionalPart(match[10]);
  const tzMin = parseOptionalPart(match[11]);
  const tzSec = parseOptionalPart(match[12]);
  const tzFrac = match[13] ? Number(`0.${match[13]}`) : 0;
  if (
    !inRange(tzHour, 0, 23) ||
    !inRange(tzMin, 0, 59) ||
    !inRange(tzSec, 0, 59)
  ) {
    throw new Error(`Invalid isoformat string: ${JSON.stringify(raw)}`);
  }
  const offset = tzHour * 3600 + tzMin * 60 + tzSec + tzFrac;
  return signChar === "-" ? -offset : offset;
}

function parseIsoStringUtc(raw: string): number {
  const text = raw.trim();
  if (!text) {
    throw new Error("Empty timestamp string");
  }
  const dateOnly = ISO_DATE_ONLY_RE.exec(text);
  if (dateOnly !== null) {
    return validateCalendarParts(
      {
        year: Number(dateOnly[1]),
        month: Number(dateOnly[2]),
        day: Number(dateOnly[3]),
        hour: 0,
        minute: 0,
        second: 0,
      },
      text,
    );
  }
  const match = ISO_DATETIME_RE.exec(text);
  if (match === null) {
    throw new Error(`Invalid isoformat string: ${JSON.stringify(text)}`);
  }
  const baseSeconds = validateCalendarParts(
    {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: Number(match[4]),
      minute: Number(match[5]),
      second: Number(match[6] ?? "0"),
    },
    text,
  );
  const fracSeconds = match[7] ? Number(`0.${match[7]}`) : 0;
  const tzOffset = parseTzOffsetSeconds(match, text);
  return baseSeconds + fracSeconds - tzOffset;
}

/** Parse an ISO-8601 string, Date, or epoch number into UTC epoch seconds. */
export function parseTimestampUtc(value: TimestampInput): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) {
      throw new Error("Invalid Date timestamp");
    }
    return ms / 1000;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid numeric timestamp: ${String(value)}`);
    }
    return value;
  }
  if (typeof value === "string") {
    return parseIsoStringUtc(value);
  }
  throw new TypeError(`Unsupported timestamp type: ${typeof value}`);
}

/** Format UTC epoch seconds as canonical ISO-8601 `YYYY-MM-DDTHH:MM:SSZ`. */
export function formatTimestampUtc(epoch: number): string {
  const wholeSeconds = Math.floor(Math.round(epoch * 1_000_000) / 1_000_000);
  const dt = new Date(wholeSeconds * 1000);
  const year = String(dt.getUTCFullYear()).padStart(4, "0");
  const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(dt.getUTCDate()).padStart(2, "0");
  const hour = String(dt.getUTCHours()).padStart(2, "0");
  const minute = String(dt.getUTCMinutes()).padStart(2, "0");
  const second = String(dt.getUTCSeconds()).padStart(2, "0");
  return `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
}

export function normalizeFilePath(path: string): string {
  let cleaned = path.trim().replaceAll("\\", "/");
  while (cleaned.startsWith("./")) {
    cleaned = cleaned.slice(2);
  }
  return cleaned;
}

export function normalizeEventKind(raw: string): FailureEventKind {
  const key = raw.trim().toLowerCase().replaceAll(" ", "_");
  const mapped = Object.hasOwn(EVENT_KIND_MAP, key)
    ? EVENT_KIND_MAP[key]
    : undefined;
  if (mapped === undefined) {
    throw new Error(
      `Unsupported telemetry failure event_kind: ${JSON.stringify(raw)}`,
    );
  }
  return mapped;
}

export function coerceBool(value: unknown, defaultValue = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Boolean(value);
  if (typeof value === "string") {
    return TRUTHY_STRINGS.has(value.trim().toLowerCase());
  }
  return defaultValue;
}

export function coerceInt(value: unknown, defaultValue = 0): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Math.trunc(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return defaultValue;
    if (!INT_STR_RE.test(trimmed)) {
      throw new Error(`Invalid integer value: ${JSON.stringify(value)}`);
    }
    return Number.parseInt(trimmed, 10);
  }
  return defaultValue;
}

export function coerceOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  return coerceInt(value);
}

export function coerceStr(value: unknown, defaultValue = ""): string {
  if (value === null || value === undefined) return defaultValue;
  return String(value).trim();
}

/** Python-parity banker's rounding (round half to even). */
export function roundHalfEven(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const rounded =
    Math.abs(diff - 0.5) < 1e-12
      ? floored % 2 === 0
        ? floored
        : floored + 1
      : Math.round(scaled);
  return rounded / factor;
}

/** Code-point lexicographic comparator matching Python `str` ordering. */
export function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Collision-free composite Map key for string/boolean tuples. */
export function tupleKey(...parts: readonly (string | boolean)[]): string {
  return JSON.stringify(parts);
}

export interface IndexedBucket<T> {
  readonly epochs: readonly number[];
  readonly items: readonly T[];
}

/** Exact binary-search upper bound matching Python `bisect.bisect_right`. */
export function bisectRight(epochs: readonly number[], target: number): number {
  let lo = 0;
  let hi = epochs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (target < epochs[mid]!) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function sliceForward<T>(
  bucketEntry: IndexedBucket<T> | undefined,
  startExclusive: number,
  endInclusive: number,
): T[] {
  if (bucketEntry === undefined) return [];
  const lo = bisectRight(bucketEntry.epochs, startExclusive);
  const hi = bisectRight(bucketEntry.epochs, endInclusive);
  return bucketEntry.items.slice(lo, hi);
}
