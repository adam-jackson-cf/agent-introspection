/**
 * Telemetry audit, probe run, and labeler-version marker loaders for Stage 2 theme packets.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_audits.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import {
  type SqlRow,
  asInt,
  compareCodePoint,
  roundHalfEven,
  queryRows,
} from "./sql";
import {
  auditHookOtelParitySql,
  auditToolCompletenessSql,
  labelerVersionRegimeMarkersSql,
  probeRunsSql,
  themeTelemetryAuditSql,
} from "./theme-audits-sql";
import { type ThemeFilterSpec, isSqlRuntimeError } from "./theme-queries";
import { sanitizeText } from "./themes";

export * from "./theme-audits-sql";

export interface LabelerVersionMarker {
  date: string;
  kind: string;
  label: string;
  source: "telemetry";
}

async function safeQueryRows(run: SqlRunner, sql: string): Promise<SqlRow[]> {
  try {
    return await queryRows(run, sql);
  } catch (err) {
    if (isSqlRuntimeError(err)) return [];
    throw err;
  }
}

/** Populate host_name fill and output_length truncation completeness rates per bucket. */
export async function auditToolCompleteness(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  byBucket: Record<string, SqlRow>,
): Promise<void> {
  const rows = await safeQueryRows(run, auditToolCompletenessSql(spec, bucket));
  for (const row of rows) {
    if (!Object.hasOwn(row, "tool_call_rows")) continue;
    const total = asInt(row["tool_call_rows"]);
    if (total <= 0) continue;
    const filled = asInt(row["host_name_filled_rows"]);
    const nulls = asInt(row["output_length_null_rows"]);
    const truncated = asInt(row["output_length_truncated_rows"]);
    const nonNull = total - nulls;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    const entry = (byBucket[name] ??= {});
    entry["host_name_fill_rate"] = roundHalfEven(filled / total, 4);
    entry["output_length_null_rate"] = roundHalfEven(nulls / total, 4);
    entry["output_length_truncation_rate"] =
      nonNull > 0 ? roundHalfEven(truncated / nonNull, 4) : null;
  }
}

/** Populate hook-vs-OTel session parity rates per bucket. */
export async function auditHookOtelParity(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
  byBucket: Record<string, SqlRow>,
): Promise<void> {
  const rows = await safeQueryRows(run, auditHookOtelParitySql(spec, bucket));
  for (const row of rows) {
    if (
      !Object.hasOwn(row, "hook_sessions") ||
      !Object.hasOwn(row, "otel_sessions")
    ) {
      continue;
    }
    const hookN = asInt(row["hook_sessions"]);
    const otelN = asInt(row["otel_sessions"]);
    const matched = asInt(row["hook_otel_matched_sessions"]);
    const unionN = hookN + otelN - matched;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    const entry = (byBucket[name] ??= {});
    entry["hook_sessions"] = hookN;
    entry["otel_sessions"] = otelN;
    entry["hook_otel_matched_sessions"] = matched;
    entry["hook_otel_parity_rate"] =
      unionN > 0 ? roundHalfEven(matched / unionN, 4) : null;
  }
}

/** Run full telemetry completeness, labeler coverage, and hook-OTel parity audit per bucket. */
export async function themeTelemetryAudit(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
): Promise<Record<string, SqlRow>> {
  const byBucket: Record<string, SqlRow> = {};
  const rows = await safeQueryRows(run, themeTelemetryAuditSql(spec, bucket));
  for (const row of rows) {
    if (!Object.hasOwn(row, "v2_labelled_tasks")) continue;
    const name = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    byBucket[name] = { ...row };
  }
  await auditToolCompleteness(run, spec, bucket, byBucket);
  await auditHookOtelParity(run, spec, bucket, byBucket);
  return byBucket;
}

/** Query aggregated behavioral probe runs for the requested window. */
export async function themeProbeRuns(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  recentDays: number,
): Promise<SqlRow[]> {
  const rows = await safeQueryRows(run, probeRunsSql(spec, recentDays));
  return rows.filter(
    (row) => Object.hasOwn(row, "probe_id") && Object.hasOwn(row, "runs"),
  );
}

function topCountKey(counts: ReadonlyMap<string, number>): string | null {
  let bestKey: string | null = null;
  let bestCount = -Infinity;
  for (const [key, count] of counts.entries()) {
    if (count > bestCount) {
      bestKey = key;
      bestCount = count;
    }
  }
  return bestKey;
}

/** Detect step changes in the dominant daily version label across sorted days. */
export function versionStepMarkers(
  dim: string,
  dayCounts: ReadonlyMap<string, ReadonlyMap<string, number>>,
): LabelerVersionMarker[] {
  const markers: LabelerVersionMarker[] = [];
  let prev: string | null = null;
  const sortedDays = Array.from(dayCounts.keys()).sort(compareCodePoint);
  for (const day of sortedDays) {
    const counts = dayCounts.get(day)!;
    if (counts.size === 0) continue;
    const val = topCountKey(counts);
    if (val === null) continue;
    if (prev !== null && val !== prev) {
      markers.push({
        date: day,
        kind: `${dim}_shift`,
        label: sanitizeText(`${dim}: ${prev} -> ${val}`).slice(0, 80),
        source: "telemetry",
      });
    }
    prev = val;
  }
  return markers;
}

function addDayCount(
  byBucket: Map<string, Map<string, Map<string, number>>>,
  bucketName: string,
  day: string,
  versionKey: string,
  weight: number,
): void {
  let byDay = byBucket.get(bucketName);
  if (byDay === undefined) {
    byDay = new Map();
    byBucket.set(bucketName, byDay);
  }
  let counts = byDay.get(day);
  if (counts === undefined) {
    counts = new Map();
    byDay.set(day, counts);
  }
  counts.set(versionKey, (counts.get(versionKey) ?? 0) + weight);
}

type BucketVersionMap = Map<string, Map<string, Map<string, number>>>;

function recordLabelVersionRow(
  row: SqlRow,
  byBucketCv: BucketVersionMap,
  byBucketQv: BucketVersionMap,
): void {
  if (!Object.hasOwn(row, "label_rows") || !Object.hasOwn(row, "day")) return;
  const day = (row["day"] ? String(row["day"]) : "").slice(0, 10);
  if (day.length !== 10) return;
  const name = row["project_bucket"]
    ? String(row["project_bucket"])
    : "unattributed";
  const weight = Math.max(1, asInt(row["label_rows"], 1));
  const cv = asInt(row["classifier_version"]);
  if (cv > 0) addDayCount(byBucketCv, name, day, `v${cv}`, weight);
  const qv = (
    row["question_version"] ? String(row["question_version"]) : ""
  ).trim();
  if (qv) addDayCount(byBucketQv, name, day, qv.slice(0, 16), weight);
}

/** Query prompt-label classifier/question version shifts as per-bucket regime markers. */
export async function labelerVersionRegimeMarkers(
  run: SqlRunner,
  spec: ThemeFilterSpec,
  bucket: string,
): Promise<Record<string, LabelerVersionMarker[]>> {
  const rows = await safeQueryRows(
    run,
    labelerVersionRegimeMarkersSql(spec, bucket),
  );
  const byBucketCv: BucketVersionMap = new Map();
  const byBucketQv: BucketVersionMap = new Map();
  for (const row of rows) {
    recordLabelVersionRow(row, byBucketCv, byBucketQv);
  }
  const names = new Set([...byBucketCv.keys(), ...byBucketQv.keys()]);
  const out: Record<string, LabelerVersionMarker[]> = {};
  for (const name of names) {
    const markers = [
      ...versionStepMarkers(
        "classifier_version",
        byBucketCv.get(name) ?? new Map(),
      ),
      ...versionStepMarkers(
        "question_version",
        byBucketQv.get(name) ?? new Map(),
      ),
    ];
    if (markers.length > 0) out[name] = markers;
  }
  return out;
}
