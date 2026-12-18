/**
 * ClickHouse SQL count queries for harness telemetry, hook divergence, and
 * host.name resource presence.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { sqlString, type SqlRunner } from "../core/clickhouse";
import {
  canonicalServiceName,
  canonicalServiceSql,
  DATABASE,
  serviceNamesWithAliases,
} from "../facts/registry";
import {
  isPlainRecord,
  LAST_SEEN_DAYS,
  type HostResourceCounts,
  type TelemetryServiceCounts,
} from "./doctor-harness-types";
import { LOG_TABLE, SPAN_TABLE } from "./preflight";

function parseJsonLines(output: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed: unknown = JSON.parse(trimmed);
    if (isPlainRecord(parsed)) rows.push(parsed);
  }
  return rows;
}

function toInt(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? 0), 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export async function telemetryCounts(
  run: SqlRunner,
  services: readonly string[],
): Promise<Record<string, TelemetryServiceCounts>> {
  const counts: Record<string, TelemetryServiceCounts> = {};
  for (const service of services) {
    counts[service] = { spans: 0, logs: 0, last_seen: 0 };
  }
  if (services.length === 0) return counts;
  const rawServices = serviceNamesWithAliases(services);
  const servicesSql = rawServices.map(sqlString).join(", ");
  const spanService = canonicalServiceSql("serviceName");
  const logService = canonicalServiceSql("resource.`service.name`::String");
  const sql =
    "SELECT source, service, countIf(ts > now() - INTERVAL 1 DAY) AS rows_24h, " +
    "toUnixTimestamp(max(ts)) AS last_seen FROM (" +
    `SELECT 'spans' AS source, ${spanService} AS service, toDateTime(timestamp) AS ts ` +
    `FROM ${SPAN_TABLE.join(".")} WHERE serviceName IN (${servicesSql}) ` +
    `AND timestamp > now() - INTERVAL ${LAST_SEEN_DAYS} DAY ` +
    `UNION ALL SELECT 'logs' AS source, ${logService} AS service, ` +
    "toDateTime(intDiv(timestamp, 1000000000)) AS ts " +
    `FROM ${LOG_TABLE.join(".")} WHERE resource.\`service.name\`::String IN (${servicesSql}) ` +
    `AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL ${LAST_SEEN_DAYS} DAY)) * 1000000000` +
    ") GROUP BY source, service FORMAT JSONEachRow";
  const output = await run(sql);
  for (const row of parseJsonLines(output)) {
    const canonical = canonicalServiceName(String(row["service"] ?? ""));
    const entry = counts[canonical];
    const source = row["source"];
    if (entry !== undefined && (source === "spans" || source === "logs")) {
      entry[source] += toInt(row["rows_24h"]);
      entry.last_seen = Math.max(entry.last_seen, toInt(row["last_seen"]));
    }
  }
  return counts;
}

export async function hookDivergenceCounts(
  run: SqlRunner,
): Promise<Record<string, number>> {
  const metrics: Record<string, number> = {
    omp_spans: 0,
    omp_hooks: 0,
    omp_prompts: 0,
    cc_spans: 0,
    cc_hooks: 0,
    cc_hook_only_sessions: 0,
  };
  const spans = SPAN_TABLE.join(".");
  const logs = LOG_TABLE.join(".");
  const sql =
    "SELECT 'omp_spans' AS metric, count() AS n " +
    `FROM ${spans} WHERE serviceName = 'oh-my-pi' AND timestamp > now() - INTERVAL 1 DAY ` +
    "UNION ALL " +
    "SELECT 'omp_hooks' AS metric, count() AS n " +
    `FROM ${DATABASE}.hook_events FINAL ` +
    "WHERE producer = 'omp' AND occurred_at > now() - INTERVAL 1 DAY " +
    "UNION ALL " +
    "SELECT 'omp_prompts' AS metric, count() AS n " +
    `FROM ${logs} WHERE resource.\`service.name\`::String = 'oh-my-pi' ` +
    "AND attributes_string['event.name'] = 'omp.user_prompt' " +
    "AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 1 DAY)) * 1000000000 " +
    "UNION ALL " +
    "SELECT 'cc_spans' AS metric, count() AS n " +
    `FROM ${spans} WHERE serviceName = 'claude-code' AND timestamp > now() - INTERVAL 1 DAY ` +
    "UNION ALL " +
    "SELECT 'cc_hooks' AS metric, count() AS n " +
    `FROM ${DATABASE}.hook_events FINAL ` +
    "WHERE producer = 'claude-code' AND occurred_at > now() - INTERVAL 1 DAY " +
    "UNION ALL " +
    "SELECT 'cc_hook_only_sessions' AS metric, uniqExact(h.session_id) AS n " +
    `FROM ${DATABASE}.hook_events AS h FINAL ` +
    "WHERE h.producer = 'claude-code' AND h.occurred_at > now() - INTERVAL 1 DAY " +
    "AND h.session_id != '' " +
    "AND h.session_id NOT IN (" +
    `SELECT DISTINCT attrs_string['session.id'] FROM ${DATABASE}.spans ` +
    "WHERE harness = 'claude-code' AND ts > now() - INTERVAL 1 DAY " +
    "AND attrs_string['session.id'] != ''" +
    ") FORMAT JSONEachRow";
  const output = await run(sql);
  for (const row of parseJsonLines(output)) {
    const key = String(row["metric"] ?? "");
    if (Object.hasOwn(metrics, key)) {
      metrics[key] = toInt(row["n"]);
    }
  }
  return metrics;
}

export async function hostResourceCounts(
  run: SqlRunner,
  services: readonly string[],
): Promise<Record<string, HostResourceCounts>> {
  const counts: Record<string, HostResourceCounts> = {};
  for (const service of services) {
    counts[service] = { total_spans: 0, with_host: 0 };
  }
  if (services.length === 0) return counts;
  const rawServices = serviceNamesWithAliases(services);
  const servicesSql = rawServices.map(sqlString).join(", ");
  const spanService = canonicalServiceSql("serviceName");
  const sql =
    `SELECT ${spanService} AS service, count() AS total_spans, ` +
    "countIf(resources_string['host.name'] != '') AS with_host " +
    `FROM ${SPAN_TABLE.join(".")} WHERE serviceName IN (${servicesSql}) ` +
    "AND timestamp > now() - INTERVAL 1 DAY " +
    "GROUP BY service FORMAT JSONEachRow";
  const output = await run(sql);
  for (const row of parseJsonLines(output)) {
    const canonical = canonicalServiceName(String(row["service"] ?? ""));
    const entry = counts[canonical];
    if (entry !== undefined) {
      entry.total_spans += toInt(row["total_spans"]);
      entry.with_host += toInt(row["with_host"]);
    }
  }
  return counts;
}
