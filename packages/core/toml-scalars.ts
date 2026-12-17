/**
 * Low-level TOML 1.0 scalar, escape, and table helpers shared by `toml.ts`.
 */

export class TomlParseError extends Error {
  override readonly name = "TomlParseError";
}

export type TomlTable = Record<string, unknown>;

const DEC_INT_RE = /^[+-]?(?:0|[1-9](?:_?[0-9])*)$/;
const FLOAT_RE =
  /^[+-]?(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*(?:[eE][+-]?[0-9](?:_?[0-9])*)?|[eE][+-]?[0-9](?:_?[0-9])*)$/;
const RADIX_PATTERNS: readonly (readonly [RegExp, number])[] = [
  [/^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/, 16],
  [/^0o[0-7](?:_?[0-7])*$/, 8],
  [/^0b[01](?:_?[01])*$/, 2],
];
const OFFSET_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;
export const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_TIME_RE = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;

const SPECIAL_FLOATS: Readonly<Record<string, number>> = {
  inf: Number.POSITIVE_INFINITY,
  "+inf": Number.POSITIVE_INFINITY,
  "-inf": Number.NEGATIVE_INFINITY,
  nan: Number.NaN,
  "+nan": Number.NaN,
  "-nan": Number.NaN,
};

export const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

export function isPlainTable(value: unknown): value is TomlTable {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function setTableProp(
  target: TomlTable,
  key: string,
  value: unknown,
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return;
  }
  target[key] = value;
}

export function isDisallowedControl(
  code: number,
  allowNewline: boolean,
): boolean {
  if (code === 0x09) return false;
  if (allowNewline && (code === 0x0a || code === 0x0d)) return false;
  return code < 0x20 || code === 0x7f;
}

export function formatLocation(src: string, pos: number): string {
  const before = src.slice(0, pos).split("\n");
  const col = (before[before.length - 1]?.length ?? 0) + 1;
  return `line ${before.length}, column ${col}`;
}

export function parseTomlNumber(raw: string): number | undefined {
  if (Object.hasOwn(SPECIAL_FLOATS, raw)) {
    return SPECIAL_FLOATS[raw];
  }
  for (const [pattern, base] of RADIX_PATTERNS) {
    if (pattern.test(raw)) {
      return Number.parseInt(raw.slice(2).replaceAll("_", ""), base);
    }
  }
  if (DEC_INT_RE.test(raw) || FLOAT_RE.test(raw)) {
    return Number(raw.replaceAll("_", ""));
  }
  return undefined;
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function isValidClockTime(
  hour: number,
  minute: number,
  second: number,
): boolean {
  return (
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 60
  );
}

function parseOffsetDateTime(raw: string): Date | undefined {
  const match = OFFSET_DATETIME_RE.exec(raw);
  if (!match) return undefined;
  const [, y, mo, d, h, mi, s, , , offH, offM] = match;
  if (!isValidCalendarDate(Number(y), Number(mo), Number(d))) return undefined;
  if (!isValidClockTime(Number(h), Number(mi), Number(s))) return undefined;
  if (offH !== undefined && (Number(offH) > 23 || Number(offM) > 59)) {
    return undefined;
  }
  const normalized = raw.replace(" ", "T").replace("t", "T").replace("z", "Z");
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function parseTomlTemporal(raw: string): Date | string | undefined {
  const offset = parseOffsetDateTime(raw);
  if (offset !== undefined) return offset;
  const dt = LOCAL_DATETIME_RE.exec(raw);
  if (dt) {
    const [, y, mo, d, h, mi, s] = dt;
    return isValidCalendarDate(Number(y), Number(mo), Number(d)) &&
      isValidClockTime(Number(h), Number(mi), Number(s))
      ? raw.replace(" ", "T")
      : undefined;
  }
  const dateMatch = LOCAL_DATE_RE.exec(raw);
  if (dateMatch) {
    const [, y, mo, d] = dateMatch;
    return isValidCalendarDate(Number(y), Number(mo), Number(d))
      ? raw
      : undefined;
  }
  const timeMatch = LOCAL_TIME_RE.exec(raw);
  if (timeMatch) {
    const [, h, mi, s] = timeMatch;
    return isValidClockTime(Number(h), Number(mi), Number(s)) ? raw : undefined;
  }
  return undefined;
}

const TIME_START_RE = /^\d{2}:/;
const DELIM_RE = /[\s#,\]}]/;

function scanNonDelim(cursor: { readonly src: string; pos: number }): void {
  while (
    cursor.pos < cursor.src.length &&
    !DELIM_RE.test(cursor.src[cursor.pos]!)
  ) {
    cursor.pos += 1;
  }
}

export function readBareValue(cursor: {
  readonly src: string;
  pos: number;
  fail(message: string): never;
}): unknown {
  const start = cursor.pos;
  scanNonDelim(cursor);
  let raw = cursor.src.slice(start, cursor.pos);
  if (
    LOCAL_DATE_RE.test(raw) &&
    cursor.src[cursor.pos] === " " &&
    TIME_START_RE.test(cursor.src.slice(cursor.pos + 1, cursor.pos + 4))
  ) {
    cursor.pos += 1;
    scanNonDelim(cursor);
    raw = cursor.src.slice(start, cursor.pos);
  }
  if (!raw) cursor.fail("expected value");
  if (raw === "true" || raw === "false") return raw === "true";
  const parsed = parseTomlNumber(raw) ?? parseTomlTemporal(raw);
  if (parsed !== undefined) return parsed;
  cursor.fail(`invalid TOML value '${raw}'`);
}
