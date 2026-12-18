/**
 * Agent-rails local audit bridge (AE-12, JSONL + read-only SQLite, P5-safe).
 */

import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { querySqliteDetailed, type SqliteQueryOptions } from "../core/sqlite";
import {
  SAFE_IDENT_RE,
  coerceOptionalFloat,
  expandSourcePaths,
  extractTsEpoch,
  firstPresent,
  incrementCounter,
  isRecord,
  normalizeBucket,
  parseEpochBounds,
  sanitizeMetaStr,
  sortedCounterRecord,
  sourceStatus,
  withinBounds,
  type BridgeSourceStatus,
  type EpochBounds,
  type TimeWindowOptions,
} from "./bridges-shared";
import { compareCodePoints } from "./fault-linkage-time";

export interface AgentRailsEvent {
  readonly ts: string;
  readonly project_bucket: string;
  readonly session_id: string;
  readonly rule_id: string;
  readonly decision: string;
  readonly hook_event: string;
  readonly latency_ms: number | null;
}

export interface AgentRailsSummary {
  readonly by_decision: Record<string, number>;
  readonly by_rule_id: Record<string, number>;
  readonly by_hook_event: Record<string, number>;
}

export interface AgentRailsBridgeResult {
  readonly bridge: "agent_rails";
  readonly anchor: "AE-12";
  readonly status: BridgeSourceStatus;
  readonly sources_requested: number;
  readonly sources_found: number;
  readonly sources_missing: number;
  readonly malformed_rows: number;
  readonly event_count: number;
  readonly events: readonly AgentRailsEvent[];
  readonly summary: AgentRailsSummary;
}

export interface ReadAgentRailsOptions extends TimeWindowOptions {
  readonly sqliteOptions?: SqliteQueryOptions | undefined;
}

const RAILS_SQLITE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ts: ["ts", "timestamp", "created_at", "event_ts", "time"],
  project_bucket: [
    "project_bucket",
    "repo_dir",
    "repo_path",
    "workdir",
    "cwd",
    "repo",
  ],
  session_id: ["session_id", "conversation_id", "session"],
  rule_id: ["rule_id", "rule", "policy_id", "policy"],
  decision: ["decision", "action", "outcome", "verdict"],
  hook_event: ["hook_event", "event", "hook", "event_name"],
  latency_ms: ["latency_ms", "duration_ms", "elapsed_ms"],
};

const SQLITE_SUFFIXES: ReadonlySet<string> = new Set([
  ".db",
  ".sqlite",
  ".sqlite3",
]);
const ALL_RAILS_SUFFIXES: ReadonlySet<string> = new Set([
  ".db",
  ".sqlite",
  ".sqlite3",
  ".jsonl",
  ".ndjson",
  ".log",
]);

function extractRailsEvent(
  row: Readonly<Record<string, unknown>>,
  bounds: EpochBounds,
): AgentRailsEvent | null {
  const parsedTs = extractTsEpoch(row, [
    "ts",
    "timestamp",
    "created_at",
    "event_ts",
    "time",
  ]);
  if (parsedTs === null) return null;
  const [epoch, tsIso] = parsedTs;
  if (!withinBounds(epoch, bounds)) return null;
  const bucketRaw = firstPresent(row, [
    "project_bucket",
    "repo_dir",
    "repoDir",
    "repo_path",
    "workdir",
    "cwd",
    "repo",
  ]);
  return {
    ts: tsIso,
    project_bucket: normalizeBucket(bucketRaw),
    session_id: sanitizeMetaStr(
      firstPresent(row, [
        "session_id",
        "sessionId",
        "conversation_id",
        "session",
      ]),
    ),
    rule_id: sanitizeMetaStr(
      firstPresent(row, ["rule_id", "ruleId", "rule", "policy_id", "policy"]),
    ),
    decision: sanitizeMetaStr(
      firstPresent(row, ["decision", "action", "outcome", "verdict"]),
      { defaultValue: "unknown", lower: true },
    ),
    hook_event: sanitizeMetaStr(
      firstPresent(row, [
        "hook_event",
        "hookEvent",
        "event",
        "hook",
        "event_name",
      ]),
    ),
    latency_ms: coerceOptionalFloat(
      firstPresent(row, [
        "latency_ms",
        "latencyMs",
        "duration_ms",
        "durationMs",
      ]),
    ),
  };
}

function readRailsJsonl(
  filePath: string,
  bounds: EpochBounds,
): { readonly events: AgentRailsEvent[]; readonly malformed: number } {
  const events: AgentRailsEvent[] = [];
  let malformed = 0;
  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.trim();
    if (!stripped) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(stripped);
    } catch {
      malformed += 1;
      continue;
    }
    if (!isRecord(payload)) {
      malformed += 1;
      continue;
    }
    const event = extractRailsEvent(payload, bounds);
    if (event !== null) events.push(event);
  }
  return { events, malformed };
}

function resolveSqliteColumns(
  columns: readonly string[],
): Record<string, string> {
  const lowered = new Map<string, string>();
  for (const col of columns) lowered.set(col.toLowerCase(), col);
  const resolved: Record<string, string> = {};
  for (const [target, candidates] of Object.entries(RAILS_SQLITE_COLUMNS)) {
    for (const candidate of candidates) {
      const actual = lowered.get(candidate);
      if (actual !== undefined && SAFE_IDENT_RE.test(actual)) {
        resolved[target] = actual;
        break;
      }
    }
  }
  return resolved;
}

function queryRailsTable(
  filePath: string,
  table: string,
  bounds: EpochBounds,
  sqliteOptions: SqliteQueryOptions,
): { readonly ok: boolean; readonly events: AgentRailsEvent[] } {
  const colRes = querySqliteDetailed(
    filePath,
    `PRAGMA table_info("${table}")`,
    [],
    sqliteOptions,
  );
  if (!colRes.ok) return { ok: false, events: [] };
  const colNames = colRes.rows.map((row) => String(row["name"] ?? ""));
  const mapping = resolveSqliteColumns(colNames);
  if (
    !("ts" in mapping) ||
    (!("decision" in mapping) && !("rule_id" in mapping))
  ) {
    return { ok: true, events: [] };
  }
  const targets = Object.keys(mapping);
  const selectCols = targets
    .map((key) => `"${mapping[key]!}" AS "${key}"`)
    .join(", ");
  const dataRes = querySqliteDetailed(
    filePath,
    `SELECT ${selectCols} FROM "${table}"`,
    [],
    sqliteOptions,
  );
  if (!dataRes.ok) return { ok: false, events: [] };
  const events: AgentRailsEvent[] = [];
  for (const row of dataRes.rows) {
    const event = extractRailsEvent(row, bounds);
    if (event !== null) events.push(event);
  }
  return { ok: true, events };
}

function readRailsSqlite(
  filePath: string,
  bounds: EpochBounds,
  sqliteOptions: SqliteQueryOptions,
): { readonly events: AgentRailsEvent[]; readonly malformed: number } {
  const tableRes = querySqliteDetailed(
    filePath,
    "SELECT name FROM sqlite_master WHERE type = 'table'",
    [],
    sqliteOptions,
  );
  if (!tableRes.ok) return { events: [], malformed: 1 };
  const tables = tableRes.rows
    .map((row) => row["name"])
    .filter(
      (name): name is string =>
        typeof name === "string" && SAFE_IDENT_RE.test(name),
    );
  const events: AgentRailsEvent[] = [];
  for (const table of tables) {
    const res = queryRailsTable(filePath, table, bounds, sqliteOptions);
    if (!res.ok) return { events: [], malformed: 1 };
    events.push(...res.events);
  }
  return { events, malformed: 0 };
}

function compareRailsEvents(a: AgentRailsEvent, b: AgentRailsEvent): number {
  return (
    compareCodePoints(a.ts, b.ts) ||
    compareCodePoints(a.session_id, b.session_id) ||
    compareCodePoints(a.rule_id, b.rule_id) ||
    compareCodePoints(a.decision, b.decision)
  );
}

/** Read local agent-rails JSONL or SQLite audit logs (AE-12, strictly metadata-only). */
export function readAgentRailsEvents(
  paths: readonly string[],
  options: ReadAgentRailsOptions = {},
): AgentRailsBridgeResult {
  const bounds = parseEpochBounds(options.since, options.until);
  const sqliteOptions = options.sqliteOptions ?? {};
  const { found, missing } = expandSourcePaths(paths, ALL_RAILS_SUFFIXES);

  const events: AgentRailsEvent[] = [];
  let malformed = 0;
  for (const filePath of found) {
    const res = SQLITE_SUFFIXES.has(extname(filePath).toLowerCase())
      ? readRailsSqlite(filePath, bounds, sqliteOptions)
      : readRailsJsonl(filePath, bounds);
    events.push(...res.events);
    malformed += res.malformed;
  }

  const ordered = [...events].sort(compareRailsEvents);
  const byDecision = new Map<string, number>();
  const byRuleId = new Map<string, number>();
  const byHookEvent = new Map<string, number>();
  for (const event of ordered) {
    incrementCounter(byDecision, event.decision);
    if (event.rule_id) incrementCounter(byRuleId, event.rule_id);
    if (event.hook_event) incrementCounter(byHookEvent, event.hook_event);
  }

  return {
    bridge: "agent_rails",
    anchor: "AE-12",
    status: sourceStatus(found.length, missing),
    sources_requested: paths.length,
    sources_found: found.length,
    sources_missing: missing,
    malformed_rows: malformed,
    event_count: ordered.length,
    events: ordered,
    summary: {
      by_decision: sortedCounterRecord(byDecision),
      by_rule_id: sortedCounterRecord(byRuleId),
      by_hook_event: sortedCounterRecord(byHookEvent),
    },
  };
}
