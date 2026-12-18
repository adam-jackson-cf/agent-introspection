/**
 * Names-only, time-bounded ClickHouse queries and collectors for producer
 * discovery, profiling, and fingerprinting.
 *
 * Parity port of the query and collection layer in
 * `src/agent_introspection/host/producers.py`.
 */

import { sqlString, type SqlRunner } from "../core/clickhouse";
import { redactHomePaths } from "../core/redact";
import {
  LOG_TABLE as LOG_TUPLE,
  SPAN_TABLE as SPAN_TUPLE,
} from "./preflight-grants";
import { compareCodePoints } from "./profiles-paths";

export const SPAN_TABLE = SPAN_TUPLE.join(".");
export const LOG_TABLE = LOG_TUPLE.join(".");
export const LOG_SERVICE = "resource.`service.name`::String";
export const QUERY_SECONDS = 120;
const SETTINGS_CLAUSE = `SETTINGS max_execution_time = ${QUERY_SECONDS}`;

export const DEFAULT_DAYS = 7;
export const NAME_LIMIT = 200;
export const FINGERPRINT_LIMIT = 5000;
export const EVIDENCE_LIMIT = 10;
export const FINGERPRINT_SCHEMA = "agent-introspection.producer-fingerprint/1";
export const FINGERPRINT_KINDS = [
  "span_names",
  "event_names",
  "attribute_keys",
] as const;
export const CLASSES = [
  "registered",
  "known_producer",
  "internal",
  "unregistered",
] as const;
export type ProducerClass = (typeof CLASSES)[number];

export const INTERNAL_SERVICES: ReadonlySet<string> = new Set([
  "agent-introspection",
  "agent-introspection-canonical",
]);
export const EMPTY_SERVICE = "(empty)";
export const EMPTY_SERVICE_NOTE =
  "Rows with an empty service.name: their sender names no service, so `producers " +
  "profile` cannot select them. Set the sender's OTEL_SERVICE_NAME (or its service.name " +
  "resource attribute).";
export const SOURCES = ["spans", "logs"] as const;
export type ProducerSource = (typeof SOURCES)[number];

const TABLES: Readonly<Record<ProducerSource, string>> = {
  spans: SPAN_TABLE,
  logs: LOG_TABLE,
};
const KEY_MAPS = [
  ["string", "attributes_string"],
  ["number", "attributes_number"],
  ["bool", "attributes_bool"],
  ["resource", "resources_string"],
] as const;
export const KEY_KINDS = KEY_MAPS.map(([kind]) => kind);
export const KEY_FAMILIES = SOURCES.flatMap((source) =>
  KEY_KINDS.map((kind) => `${source}.${kind}`),
);
const KEY_ENTRIES = KEY_MAPS.map(
  ([kind, column]) =>
    `arrayMap(k -> ('${kind}', toString(k)), mapKeys(${column}))`,
).join(", ");

export const CONTENT_NOTE =
  "Key names that suggest user text (prompts, commands, tool arguments or output, " +
  "message bodies, query text); their values were not read.";
export const GUESS_NOTE =
  "A guess from hint matches on names, not a verification: native when a hint " +
  "matched, else unverified. Check each claim against its capability's check.";
export const DRAFT_TO_COMPLETE: Readonly<Record<string, string>> = {
  binary: "the producer's command",
  version_args: "the arguments that print its version, such as --version",
  verified_versions: "the versions the claims were checked on",
};

export class ProducerError extends Error {
  override readonly name = "ProducerError";
}

export interface NameCount {
  readonly name: string;
  readonly rows: number;
}

export interface NameList {
  readonly names: NameCount[];
  readonly distinct: number;
  readonly dropped: number;
}

export interface Telemetry {
  readonly span_names: NameList;
  readonly event_names: NameList;
  readonly keys: Record<string, NameList>;
}

export interface ActivityEntry {
  readonly service: string;
  readonly span_rows: number;
  readonly log_rows: number;
  readonly first_seen: string;
  readonly last_seen: string;
}

export function checkDays(days: number): number {
  if (!Number.isFinite(days) || days < 1) {
    throw new ProducerError("days must be at least 1");
  }
  return Math.trunc(days);
}

export function checkService(service: string): string {
  if (!service.trim()) {
    throw new ProducerError("service must be a non-empty service.name");
  }
  return service;
}

export function formatIsoUtcSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function isoFromNanoseconds(raw: unknown): string {
  const ns = BigInt(String(raw));
  const seconds = Number(ns / 1_000_000_000n);
  return formatIsoUtcSeconds(new Date(seconds * 1000));
}

async function queryRows(
  run: SqlRunner,
  sql: string,
): Promise<Record<string, unknown>[]> {
  const output = await run(sql);
  const rows: Record<string, unknown>[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    rows.push(JSON.parse(trimmed) as Record<string, unknown>);
  }
  return rows;
}

function spanWindow(days: number): string {
  return `timestamp > now() - INTERVAL ${days} DAY`;
}

function logWindow(days: number): string {
  return `timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL ${days} DAY)) * 1000000000`;
}

function whereClause(
  source: ProducerSource,
  service: string,
  days: number,
): string {
  if (source === "spans") {
    return `serviceName = ${sqlString(service)} AND ${spanWindow(days)}`;
  }
  return `${LOG_SERVICE} = ${sqlString(service)} AND ${logWindow(days)}`;
}

export function activitySql(days: number, service?: string | null): string {
  const spansOnly =
    service != null ? ` AND serviceName = ${sqlString(service)}` : "";
  const logsOnly =
    service != null ? ` AND ${LOG_SERVICE} = ${sqlString(service)}` : "";
  return (
    "SELECT service, sum(span_rows) AS span_rows, sum(log_rows) AS log_rows, " +
    "min(first_ns) AS first_ns, max(last_ns) AS last_ns FROM (" +
    "SELECT serviceName AS service, count() AS span_rows, toUInt64(0) AS log_rows, " +
    "toUnixTimestamp64Nano(min(timestamp)) AS first_ns, " +
    "toUnixTimestamp64Nano(max(timestamp)) AS last_ns " +
    `FROM ${SPAN_TABLE} WHERE ${spanWindow(days)}${spansOnly} GROUP BY service ` +
    `UNION ALL SELECT ${LOG_SERVICE} AS service, toUInt64(0), count(), ` +
    "toInt64(min(timestamp)), toInt64(max(timestamp)) " +
    `FROM ${LOG_TABLE} WHERE ${logWindow(days)}${logsOnly} GROUP BY service` +
    `) GROUP BY service ${SETTINGS_CLAUSE} FORMAT JSONEachRow`
  );
}

function topNamesSql(inner: string, limit: number): string {
  return (
    `SELECT name, rows, count() OVER () AS distinct_names FROM (${inner}) ` +
    `ORDER BY rows DESC, name LIMIT ${limit} ${SETTINGS_CLAUSE} FORMAT JSONEachRow`
  );
}

export function spanNamesSql(
  service: string,
  days: number,
  limit: number,
): string {
  return topNamesSql(
    `SELECT name, count() AS rows FROM ${SPAN_TABLE} ` +
      `WHERE ${whereClause("spans", service, days)} GROUP BY name`,
    limit,
  );
}

export function eventNamesSql(
  service: string,
  days: number,
  limit: number,
): string {
  return topNamesSql(
    `SELECT attributes_string['event.name'] AS name, count() AS rows FROM ${LOG_TABLE} ` +
      `WHERE ${whereClause("logs", service, days)} AND name != '' GROUP BY name`,
    limit,
  );
}

export function keysSql(
  source: ProducerSource,
  service: string,
  days: number,
  limit: number,
): string {
  return (
    "SELECT family, key, rows, count() OVER (PARTITION BY family) AS distinct_names FROM (" +
    `SELECT entry.1 AS family, entry.2 AS key, count() AS rows FROM ${TABLES[source]} ` +
    `ARRAY JOIN arrayConcat(${KEY_ENTRIES}) AS entry ` +
    `WHERE ${whereClause(source, service, days)} GROUP BY family, key` +
    `) ORDER BY rows DESC, key LIMIT ${limit} BY family ${SETTINGS_CLAUSE} FORMAT JSONEachRow`
  );
}

export async function queryActivity(
  run: SqlRunner,
  days: number,
  service?: string | null,
): Promise<ActivityEntry[]> {
  const rows = await queryRows(run, activitySql(days, service));
  return rows.map((row) => ({
    service: String(row["service"] ?? ""),
    span_rows: Number.parseInt(String(row["span_rows"]), 10),
    log_rows: Number.parseInt(String(row["log_rows"]), 10),
    first_seen: isoFromNanoseconds(row["first_ns"]),
    last_seen: isoFromNanoseconds(row["last_ns"]),
  }));
}

function buildNameList(
  rows: readonly Record<string, unknown>[],
  field = "name",
): NameList {
  const counts = new Map<string, number>();
  let distinct = 0;
  for (const row of rows) {
    const name = redactHomePaths(String(row[field] ?? ""));
    const num = Number.parseInt(String(row["rows"]), 10);
    counts.set(name, (counts.get(name) ?? 0) + num);
    const d = Number.parseInt(String(row["distinct_names"]), 10);
    if (d > distinct) distinct = d;
  }
  const ordered = Array.from(counts.entries()).sort(
    ([nameA, countA], [nameB, countB]) =>
      countB - countA || compareCodePoints(nameA, nameB),
  );
  return {
    names: ordered.map(([name, count]) => ({ name, rows: count })),
    distinct,
    dropped: Math.max(distinct - rows.length, 0),
  };
}

async function queryKeyLists(
  run: SqlRunner,
  source: ProducerSource,
  service: string,
  days: number,
  limit: number,
): Promise<Record<string, NameList>> {
  const byFamily = new Map<string, Record<string, unknown>[]>();
  for (const row of await queryRows(
    run,
    keysSql(source, service, days, limit),
  )) {
    const family = `${source}.${String(row["family"])}`;
    const list = byFamily.get(family) ?? [];
    list.push(row);
    byFamily.set(family, list);
  }
  const out: Record<string, NameList> = {};
  for (const [family, rows] of byFamily.entries()) {
    out[family] = buildNameList(rows, "key");
  }
  return out;
}

export async function collect(
  run: SqlRunner,
  service: string,
  days: number,
  limit: number,
): Promise<Telemetry> {
  const keys: Record<string, NameList> = {};
  for (const family of KEY_FAMILIES) {
    keys[family] = { names: [], distinct: 0, dropped: 0 };
  }
  for (const source of SOURCES) {
    Object.assign(keys, await queryKeyLists(run, source, service, days, limit));
  }
  const spanRows = await queryRows(run, spanNamesSql(service, days, limit));
  const eventRows = await queryRows(run, eventNamesSql(service, days, limit));
  return Object.freeze({
    span_names: buildNameList(spanRows),
    event_names: buildNameList(eventRows),
    keys,
  });
}

export function countsOf(names: NameList): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of names.names) out[entry.name] = entry.rows;
  return out;
}
