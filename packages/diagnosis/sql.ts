/**
 * Shared ClickHouse SQL filter, pagination, and row-parsing helpers for diagnosis modules.
 *
 * Parity port of `src/agent_introspection/diagnosis/_sql.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import {
  ENV_FAILURE_CATEGORIES,
  EVALUATION_PATH,
  NON_INTERACTIVE_BUCKET_CLASSES,
} from "../facts/project-buckets";
import { DATABASE, enabledFilter } from "../facts/registry";

export { ENV_FAILURE_CATEGORIES, NON_INTERACTIVE_BUCKET_CLASSES };

const DB_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ROUND_VIEW = new DataView(new ArrayBuffer(8));

export const HARNESS_GROUPS: Readonly<Record<string, readonly string[]>> = {
  codex: ["codex-app-server", "codex_cli_rs", "codex_exec"],
};

export type SqlRow = Record<string, unknown>;

function roundBigIntHalfEven(num: bigint, shift: bigint): bigint {
  const q = num >> shift;
  const rem = num & ((1n << shift) - 1n);
  const half = 1n << (shift - 1n);
  if (rem > half || (rem === half && (q & 1n) === 1n)) {
    return q + 1n;
  }
  return q;
}

function decodeFloat64(value: number): {
  readonly neg: boolean;
  readonly mant: bigint;
  readonly exp2: number;
} {
  ROUND_VIEW.setFloat64(0, value, false);
  const bits = ROUND_VIEW.getBigUint64(0, false);
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  return {
    neg: bits >> 63n === 1n,
    mant: expBits === 0 ? frac : (1n << 52n) | frac,
    exp2: expBits === 0 ? -1074 : expBits - 1075,
  };
}

/** Exact IEEE-754 binary64 decimal round-half-to-even matching Python's `round(x, digits)`. */
export function pyRound(value: number, digits = 0): number {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return 0;
  const { neg, mant, exp2 } = decodeFloat64(value);
  if (exp2 >= 0) return value;
  const rounded = roundBigIntHalfEven(
    mant * 10n ** BigInt(digits),
    BigInt(-exp2),
  );
  if (rounded === 0n) return 0;
  const out = Number(`${neg ? "-" : ""}${rounded}e-${digits}`);
  return Object.is(out, -0) ? 0 : out;
}

export function compareCodePoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function validateDb(database: string): string {
  if (!DB_IDENTIFIER_RE.test(database)) {
    throw new RangeError(`invalid database identifier: '${database}'`);
  }
  return database;
}

export function validatePositive(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be >= 1, got ${value}`);
  }
  return value;
}

export async function queryRows(
  run: SqlRunner,
  sql: string,
): Promise<SqlRow[]> {
  const raw = await run(sql);
  const rows: SqlRow[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim()) {
      rows.push(JSON.parse(line) as SqlRow);
    }
  }
  return rows;
}

function toRawNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? Number(trimmed) : Number.NaN;
  }
  return Number.NaN;
}

export function asOptFloat(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const numeric = toRawNumber(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function asInt(value: unknown, defaultVal = 0): number {
  const numeric = asOptFloat(value);
  return numeric === null ? defaultVal : pyRound(numeric, 0);
}

export function asFloat(value: unknown, defaultVal = 0.0): number {
  const parsed = asOptFloat(value);
  return parsed === null ? defaultVal : parsed;
}

export function harnessClause(
  harness: string,
  database: string,
  alias = "",
): string {
  if (harness) {
    const members = Object.hasOwn(HARNESS_GROUPS, harness)
      ? HARNESS_GROUPS[harness]!
      : [harness];
    if (members.length === 1) {
      return `${alias}harness = ${sqlString(members[0]!)}`;
    }
    const vals = members.map((member) => sqlString(member)).join(", ");
    return `${alias}harness IN (${vals})`;
  }
  if (database === DATABASE) {
    return enabledFilter(`${alias}harness`);
  }
  return `${alias}harness IN (SELECT harness FROM ${database}.harnesses WHERE enabled = 1)`;
}

export function evalSessionsExclusion(database: string, alias = ""): string {
  return (
    `(${alias}harness, ${alias}session_id) NOT IN (` +
    `SELECT harness, session_id FROM ${database}.tool_calls_snapshot ` +
    "WHERE session_id != '' AND workdir != '' " +
    "GROUP BY harness, session_id " +
    `HAVING min(match(workdir, '${EVALUATION_PATH}')) = 1)`
  );
}

export function cursorClause(
  columns: string,
  after: readonly string[],
): string {
  if (after.length === 0) return "";
  const cursor = after.map((value) => sqlString(value)).join(", ");
  return ` AND (${columns}) > (${cursor})`;
}

export interface PagedRowsOptions {
  readonly pageRows: number;
}

export async function pagedRows(
  run: SqlRunner,
  buildSql: (after: readonly string[]) => string,
  cursorKeys: readonly string[],
  options: PagedRowsOptions,
): Promise<SqlRow[]> {
  const pageRows = validatePositive("page_rows", options.pageRows);
  const rows: SqlRow[] = [];
  let after: string[] = [];
  for (;;) {
    const page = await queryRows(run, buildSql(after));
    rows.push(...page);
    if (page.length < pageRows) {
      return rows;
    }
    const last = page[page.length - 1]!;
    after = cursorKeys.map((key) => {
      const value = last[key];
      return value ? String(value) : "";
    });
  }
}
