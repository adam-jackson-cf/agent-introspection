/**
 * Facts store status queries, scratch-database verification, and snapshot comparison.
 *
 * Parity port of status/verify/compare helpers in `src/agent_introspection/facts/store.py`.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";
import { ROLLUP_TABLE } from "./rollups-ddl";
import { DATABASE, SNAPSHOTS } from "./schema-constants";
import { compareStatement } from "./schema-snapshots";
import {
  VERIFY_PREFIX,
  VERIFY_STALE_SECONDS,
  scratchDatabaseName,
  verifyStatements,
} from "./store-plan";

const VERIFY_NAME_RE = new RegExp(`^${VERIFY_PREFIX}_(\\d+)_\\d+$`);
const SAFE_OBJECT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type FreshnessSourceSpec = readonly [string, string, string, string];

const FRESHNESS_SOURCES: readonly FreshnessSourceSpec[] = [
  ["spans", "spans", "harness", "ts"],
  ["logs", "logs", "harness", "ts"],
  ["hook_events", "hook_events", "producer", "occurred_at"],
  ["canonical_events", "canonical_events", "harness", "ts"],
  ["prompt_labels", "prompt_labels", "harness", "ts"],
];

export type JsonRecord = Record<string, unknown>;

export interface VerifyOptions {
  readonly enabled?: readonly string[] | null | undefined;
  readonly clock?: (() => number) | undefined;
}

export interface VerifyResult {
  readonly database: string;
  readonly statements: number;
  readonly reattached: number;
  readonly passed: true;
}

export interface SnapshotCompareEntry {
  readonly snapshot_rows: number;
  readonly view_rows: number;
  readonly match: boolean;
}

export interface CompareResult {
  readonly snapshots: Record<string, SnapshotCompareEntry>;
  readonly passed: boolean;
}

export interface StoreStatus {
  readonly loaders: JsonRecord[];
  readonly freshness: JsonRecord[];
  readonly rollups: JsonRecord;
  readonly rollups_by_harness: JsonRecord[];
}

function parseJsonLines(raw: string): JsonRecord[] {
  const rows: JsonRecord[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim()) {
      rows.push(JSON.parse(line) as JsonRecord);
    }
  }
  return rows;
}

function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

async function legacyScratchIsIdle(
  run: SqlRunner,
  now: number,
): Promise<boolean> {
  const output = await run(
    "SELECT toUnixTimestamp(max(metadata_modification_time)) AS modified " +
      `FROM system.tables WHERE database = '${VERIFY_PREFIX}' FORMAT JSONEachRow`,
  );
  for (const row of parseJsonLines(output)) {
    const modified = row["modified"];
    if (modified) {
      return now - Number(modified) > VERIFY_STALE_SECONDS;
    }
  }
  return true;
}

export async function dropStaleScratchDatabases(
  run: SqlRunner,
  now: number,
): Promise<string[]> {
  const output = await run(
    `SELECT name FROM system.databases WHERE name LIKE '${VERIFY_PREFIX}%' FORMAT JSONEachRow`,
  );
  const dropped: string[] = [];
  for (const row of parseJsonLines(output)) {
    const name = String(row["name"] ?? "");
    const match = VERIFY_NAME_RE.exec(name);
    const isStaleLegacy =
      name === VERIFY_PREFIX && (await legacyScratchIsIdle(run, now));
    const isStaleVersioned =
      match !== null && now - Number(match[1]) > VERIFY_STALE_SECONDS;
    if (isStaleLegacy || isStaleVersioned) {
      await run(`DROP DATABASE IF EXISTS ${name} SYNC`);
      dropped.push(name);
    }
  }
  return dropped;
}

async function verifyScratchMetadataReload(
  run: SqlRunner,
  database: string,
): Promise<number> {
  const raw = await run(
    `SELECT name FROM system.tables WHERE database = '${database}' ORDER BY name FORMAT JSONEachRow`,
  );
  const objects = parseJsonLines(raw)
    .map((row) => String(row["name"] ?? ""))
    .filter((name) => SAFE_OBJECT_NAME_RE.test(name));
  // Detach and re-attach every scratch object so ClickHouse re-parses its
  // serialized on-disk `.sql` metadata before production install runs.
  for (const name of objects) {
    await run(`DETACH TABLE ${database}.${name} SYNC`);
    await run(`ATTACH TABLE ${database}.${name}`);
  }
  return objects.length;
}

/** Build the store in a scratch database to verify every DDL, route, and metadata reload. */
export async function verify(
  run: SqlRunner,
  options: VerifyOptions = {},
): Promise<VerifyResult> {
  const clock = options.clock ?? (() => Date.now() / 1000);
  const enabled = options.enabled ?? null;
  const database = scratchDatabaseName(clock());
  const statements = verifyStatements(enabled, database);
  await dropStaleScratchDatabases(run, clock());
  let reattached = 0;
  try {
    for (const statement of statements) {
      await run(statement);
    }
    reattached = await verifyScratchMetadataReload(run, database);
  } finally {
    await run(`DROP DATABASE IF EXISTS ${database} SYNC`);
  }
  return { database, statements: statements.length, reattached, passed: true };
}

function freshnessBranchSql(spec: FreshnessSourceSpec): string {
  const [source, table, keyCol, tsCol] = spec;
  return (
    `SELECT '${source}' AS source, toString(${keyCol}) AS harness, ` +
    `count() AS rows, toString(max(${tsCol})) AS latest ` +
    `FROM ${DATABASE}.${table} FINAL GROUP BY ${keyCol}`
  );
}

function isMissingTableError(error: unknown): boolean {
  if (!(error instanceof FactsError)) return false;
  const text = error.message;
  return text.includes("UNKNOWN_TABLE") || text.includes("Code: 60");
}

async function queryFreshnessPerTable(run: SqlRunner): Promise<JsonRecord[]> {
  const rows: JsonRecord[] = [];
  for (const spec of FRESHNESS_SOURCES) {
    try {
      const part = await run(
        `${freshnessBranchSql(spec)} ORDER BY harness FORMAT JSONEachRow`,
      );
      rows.push(...parseJsonLines(part));
    } catch (error) {
      if (isMissingTableError(error)) continue;
      throw error;
    }
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  return rows.sort(
    (a, b) =>
      compareCodePoints(String(a["source"] ?? ""), String(b["source"] ?? "")) ||
      compareCodePoints(String(a["harness"] ?? ""), String(b["harness"] ?? "")),
  );
}

async function queryFreshness(run: SqlRunner): Promise<JsonRecord[]> {
  const branches = FRESHNESS_SOURCES.map(freshnessBranchSql);
  const combined =
    `SELECT source, harness, rows, latest FROM (${branches.join(" UNION ALL ")}) ` +
    "ORDER BY source, harness FORMAT JSONEachRow";
  try {
    return parseJsonLines(await run(combined));
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    return queryFreshnessPerTable(run);
  }
}

/** Query materialized view refresh health, table freshness, and rollup coverage. */
export async function status(run: SqlRunner): Promise<StoreStatus> {
  const refreshes = await run(
    "SELECT view, status, last_success_time, last_success_duration_ms, " +
      "last_refresh_time, next_refresh_time, exception, written_rows " +
      "FROM system.view_refreshes " +
      `WHERE database = '${DATABASE}' ORDER BY view FORMAT JSONEachRow`,
  );
  const freshnessRows = await queryFreshness(run);
  const rollupsRaw = await run(
    "SELECT count() AS rows, uniqExact(date) AS active_days, " +
      "if(count() > 0, toString(min(date)), '') AS min_date, " +
      "if(count() > 0, toString(max(date)), '') AS max_date " +
      `FROM ${DATABASE}.${ROLLUP_TABLE} FINAL WHERE tasks > 0 FORMAT JSONEachRow`,
  );
  const rollupsByHarnessRaw = await run(
    "SELECT toString(harness) AS harness, count() AS rows, uniqExact(date) AS active_days, " +
      "if(count() > 0, toString(min(date)), '') AS min_date, " +
      "if(count() > 0, toString(max(date)), '') AS max_date " +
      `FROM ${DATABASE}.${ROLLUP_TABLE} FINAL WHERE tasks > 0 ` +
      "GROUP BY harness ORDER BY harness FORMAT JSONEachRow",
  );
  const rollupRows = parseJsonLines(rollupsRaw);
  return {
    loaders: parseJsonLines(refreshes),
    freshness: freshnessRows,
    rollups: rollupRows[0] ?? {},
    rollups_by_harness: parseJsonLines(rollupsByHarnessRaw),
  };
}

/** Compare snapshot tables against live views across all configured snapshots. */
export async function compareSnapshots(
  run: SqlRunner,
  refreshFn: () => Promise<void>,
): Promise<CompareResult> {
  await refreshFn();
  const snapshots: Record<string, SnapshotCompareEntry> = {};
  for (const snapshot of SNAPSHOTS) {
    const rows = parseJsonLines(await run(compareStatement(snapshot)));
    const sides = new Map(rows.map((row) => [String(row["side"] ?? ""), row]));
    const held = sides.get("snapshot");
    const full = sides.get("view");
    if (held === undefined || full === undefined) {
      throw new FactsError(
        `compare query for ${snapshot.view} missing snapshot/view sides`,
      );
    }
    snapshots[snapshot.view] = {
      snapshot_rows: Number(held["rows"]),
      view_rows: Number(full["rows"]),
      match:
        String(held["rows"]) === String(full["rows"]) &&
        String(held["hash"]) === String(full["hash"]),
    };
  }
  const passed = Object.values(snapshots).every((result) => result.match);
  return { snapshots, passed };
}
