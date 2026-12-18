/**
 * ClickHouse-backed hook-freshness outage diagnostics for doctor.
 * Ported from `src/agent_introspection/host/doctor_pipeline.py`.
 */

import { sqlString, type SqlRunner } from "../core/clickhouse";
import { DATABASE, loadRegistry } from "../facts/registry";
import { age, check, cliCommand, type Check } from "./doctor-harness";
import { errorTypeName } from "./doctor-harness-types";
import {
  HOOK_FRESHNESS_WINDOW_DAYS,
  HOOK_OUTAGE_LAG_SECONDS,
  isPipelineQueryError,
  parseJsonRows,
  toOptionalInt,
} from "./doctor-pipeline-spool";
import { loadProfiles } from "./profiles";

export interface HookProducerEntry {
  readonly producer: string;
  readonly harness: string;
  readonly profile: string;
  readonly spans_24h: number;
  readonly spans_7d: number;
  readonly latest_span: string;
  readonly hooks_24h: number;
  readonly hooks_7d: number;
  readonly latest_hook: string;
  readonly hook_lag_seconds: number | null;
  readonly outage: boolean;
}

type ProducerSpec = readonly [string, string, string];

function hookProducerPairs(): ProducerSpec[] {
  const registry = loadRegistry();
  const known = loadProfiles(registry);
  const pairs: ProducerSpec[] = [];
  for (const profile of known) {
    if (!profile.hookAdapter) continue;
    for (const harness of profile.registryKeys) {
      pairs.push([profile.hookAdapter, harness, profile.key]);
    }
  }
  return pairs;
}

function formatOutageReason(entry: HookProducerEntry): string {
  const spanNote = `${entry.spans_24h} spans in 24h (${entry.spans_7d} in ${HOOK_FRESHNESS_WINDOW_DAYS}d)`;
  if (!entry.latest_hook) {
    return `${entry.harness} (${entry.producer}): ${spanNote} but 0 hook_events recorded`;
  }
  const lagNote =
    entry.hook_lag_seconds !== null && entry.hook_lag_seconds > 0
      ? `, ${age(entry.hook_lag_seconds)} behind latest span`
      : "";
  return (
    `${entry.harness} (${entry.producer}): ${spanNote} but ${entry.hooks_24h} hook_events in 24h ` +
    `(last hook ${entry.latest_hook}${lagNote})`
  );
}

function intField(row: Readonly<Record<string, unknown>>, key: string): number {
  return toOptionalInt(row[key]) ?? 0;
}

function isHookOutage(
  spans24h: number,
  spans7d: number,
  hooks24h: number,
  hooks7d: number,
  lagSeconds: number | null,
): boolean {
  if (spans7d <= 0) return false;
  if (spans24h > 0 && hooks24h === 0) return true;
  if (hooks7d === 0) return true;
  return lagSeconds !== null && lagSeconds > HOOK_OUTAGE_LAG_SECONDS;
}

function evaluateHookProducer(
  spec: ProducerSpec,
  spansMap: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  hooksMap: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): HookProducerEntry {
  const [producer, harness, profileKey] = spec;
  const span = spansMap.get(harness) ?? {};
  const hook = hooksMap.get(producer) ?? {};
  const spans24h = intField(span, "count_24h");
  const spans7d = intField(span, "count_7d");
  const hooks24h = intField(hook, "count_24h");
  const hooks7d = intField(hook, "count_7d");
  const spanEpoch = intField(span, "latest_epoch");
  const hookEpoch = intField(hook, "latest_epoch");
  const lagSeconds =
    spanEpoch > 0 && hookEpoch > 0 ? Math.max(spanEpoch - hookEpoch, 0) : null;
  return {
    producer,
    harness,
    profile: profileKey,
    spans_24h: spans24h,
    spans_7d: spans7d,
    latest_span: String(span["latest"] ?? ""),
    hooks_24h: hooks24h,
    hooks_7d: hooks7d,
    latest_hook: String(hook["latest"] ?? ""),
    hook_lag_seconds: lagSeconds,
    outage: isHookOutage(spans24h, spans7d, hooks24h, hooks7d, lagSeconds),
  };
}

function dedupeStrings(items: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function buildHookFreshnessSql(pairs: readonly ProducerSpec[]): string {
  const harnessesSql = pairs
    .map(([, harness]) => sqlString(harness))
    .join(", ");
  const producersSql = pairs
    .map(([producer]) => sqlString(producer))
    .join(", ");
  return (
    "SELECT source, key, count_24h, count_7d, latest_epoch, latest FROM (" +
    "SELECT 'spans' AS source, toString(harness) AS key, " +
    "countIf(ts > now() - INTERVAL 1 DAY) AS count_24h, " +
    "count() AS count_7d, " +
    "toUnixTimestamp(max(ts)) AS latest_epoch, " +
    "toString(max(ts)) AS latest " +
    `FROM ${DATABASE}.spans FINAL ` +
    `WHERE ts > now() - INTERVAL ${HOOK_FRESHNESS_WINDOW_DAYS} DAY AND harness IN (${harnessesSql}) ` +
    "GROUP BY harness " +
    "UNION ALL " +
    "SELECT 'hook_events' AS source, toString(producer) AS key, " +
    "countIf(occurred_at > now() - INTERVAL 1 DAY) AS count_24h, " +
    `countIf(occurred_at > now() - INTERVAL ${HOOK_FRESHNESS_WINDOW_DAYS} DAY) AS count_7d, ` +
    "toUnixTimestamp(max(occurred_at)) AS latest_epoch, " +
    "toString(max(occurred_at)) AS latest " +
    `FROM ${DATABASE}.hook_events FINAL ` +
    `WHERE producer IN (${producersSql}) ` +
    "GROUP BY producer" +
    ") ORDER BY source, key FORMAT JSONEachRow"
  );
}

/** Check per-producer `hook_events` freshness against active `spans` to flag outages. */
export async function hookFreshnessCheck(
  run: SqlRunner,
  options?: { readonly configPath?: string | null | undefined },
): Promise<Check> {
  const pairs = hookProducerPairs();
  if (pairs.length === 0) {
    return check(
      "hook_freshness",
      "pass",
      "no hook-adapter harnesses registered",
    );
  }
  let rows: Record<string, unknown>[];
  try {
    rows = parseJsonRows(await run(buildHookFreshnessSql(pairs)));
  } catch (error) {
    if (isPipelineQueryError(error)) {
      return check(
        "hook_freshness",
        "info",
        `not checked: ${errorTypeName(error)}`,
      );
    }
    throw error;
  }
  const spansMap = new Map<string, Record<string, unknown>>();
  const hooksMap = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const key = String(row["key"] ?? "");
    if (row["source"] === "spans") spansMap.set(key, row);
    else if (row["source"] === "hook_events") hooksMap.set(key, row);
  }
  const evaluated = pairs.map((spec) =>
    evaluateHookProducer(spec, spansMap, hooksMap),
  );
  const outages = evaluated.filter((entry) => entry.outage);
  if (outages.length > 0) {
    const reasons = outages.map(formatOutageReason).join("; ");
    const affectedProfiles = dedupeStrings(
      outages.map((entry) => entry.profile),
    );
    const reconfigure = affectedProfiles
      .map(
        (key) =>
          `\`${cliCommand(`harness configure ${key}`, options?.configPath)}\``,
      )
      .join(" and ");
    return check(
      "hook_freshness",
      "warn",
      `active hook outage: ${reasons}`,
      `verify the hook plugin/relay wiring and rerun ${reconfigure}`,
      { outages, producers: evaluated },
    );
  }
  const active = evaluated
    .filter((entry) => entry.spans_7d > 0)
    .map((entry) => entry.harness);
  if (active.length > 0) {
    return check(
      "hook_freshness",
      "pass",
      `all active hook producers fresh (${active.join(", ")})`,
      "",
      { producers: evaluated },
    );
  }
  return check(
    "hook_freshness",
    "pass",
    `no active hook-harness outages in the last ${HOOK_FRESHNESS_WINDOW_DAYS} days`,
    "",
    { producers: evaluated },
  );
}
