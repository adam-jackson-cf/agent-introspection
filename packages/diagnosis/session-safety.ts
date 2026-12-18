/**
 * Safety-event summarization and bucket attribution for `diagnose session`.
 *
 * Parity port of the safety aggregation section of `src/agent_introspection/diagnosis/session.py`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { type SessionScope } from "./session-horizon";
import {
  type SafetyPage,
  sessionSafetyEvents,
  sessionSafetySummary,
} from "./session-safety-sql";
import { type SqlRow, asInt, compareCodePoint } from "./sql";

export {
  SafetyPage,
  sessionSafetyEvents,
  sessionSafetyEventsSql,
  sessionSafetySummary,
  sessionSafetySummarySql,
  type SafetyPageOptions,
} from "./session-safety-sql";

export interface SafetyEventEntry {
  readonly ts: string;
  readonly event_family: string;
  readonly kind: string;
  readonly surface: string;
  readonly tool_name: string;
  readonly command_head: string;
  readonly detail: string;
  readonly snippet: string;
  readonly targets: string[];
  readonly exposure_tier: "compromise" | "test_fixture_warning";
  readonly rule_id: string;
}

export interface SessionSafetySummary {
  readonly status: "ok" | "unavailable";
  readonly error: string | null;
  readonly total_events: number | null;
  readonly matched_events: number | null;
  readonly shown_events: number;
  readonly limit: number;
  readonly offset: number;
  readonly truncated: boolean;
  readonly next_offset: number | null;
  readonly family_filter: string;
  readonly tier_filter: string;
  readonly by_family: Record<string, number>;
  readonly by_kind: Record<string, number>;
  readonly by_tier: Record<string, number>;
  readonly events: SafetyEventEntry[];
}

export function cleanCommandHead(raw: unknown): string {
  const value = raw ? String(raw) : "";
  if (!value || value.startsWith("-") || value === "_" || value.endsWith(")")) {
    return "";
  }
  return value;
}

export function coerceTargets(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item)).filter((item) => item !== "");
  }
  return [];
}

function trimmedStr(raw: unknown): string {
  return raw ? String(raw).trim() : "";
}

export function sessionBucketAttribution(
  taskRows: readonly SqlRow[],
  safetyRows: readonly SqlRow[],
  summaryRows: readonly SqlRow[] = [],
): readonly [string, string] {
  let fallback: readonly [string, string] | null = null;
  for (const rows of [taskRows, safetyRows, summaryRows]) {
    for (const row of rows) {
      const pb = trimmedStr(row["project_bucket"]);
      const bc = trimmedStr(row["bucket_class"]);
      if (pb && pb !== "unattributed") return [pb, bc];
      if (pb && fallback === null) fallback = [pb, bc];
    }
  }
  return fallback ?? ["", ""];
}

function sortedCountRecord(
  counts: Map<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Array.from(counts.keys()).sort(compareCodePoint)) {
    out[key] = counts.get(key)!;
  }
  return out;
}

function normalizeTier(raw: unknown): "compromise" | "test_fixture_warning" {
  return (raw ? String(raw) : "") === "test_fixture_warning"
    ? "test_fixture_warning"
    : "compromise";
}

function strOrEmpty(raw: unknown): string {
  return raw ? String(raw) : "";
}

function formatSafetyEvent(row: SqlRow): SafetyEventEntry {
  return {
    ts: strOrEmpty(row["ts"]),
    event_family: strOrEmpty(row["event_family"]),
    kind: strOrEmpty(row["kind"]),
    surface: strOrEmpty(row["surface"]),
    tool_name: strOrEmpty(row["tool_name"]),
    command_head: cleanCommandHead(row["command_head"]),
    detail: strOrEmpty(row["detail"]),
    snippet: strOrEmpty(row["snippet"]),
    targets: coerceTargets(row["targets"]),
    exposure_tier: normalizeTier(row["exposure_tier"]),
    rule_id: strOrEmpty(row["rule_id"]),
  };
}

function unavailableSafetySummary(
  page: SafetyPage,
  family: string,
  effectiveTier: string,
  error: string,
): SessionSafetySummary {
  return {
    status: "unavailable",
    error,
    total_events: null,
    matched_events: null,
    shown_events: 0,
    limit: page.limit,
    offset: page.offset,
    truncated: false,
    next_offset: null,
    family_filter: family,
    tier_filter: effectiveTier,
    by_family: {},
    by_kind: {},
    by_tier: {},
    events: [],
  };
}

interface SafetyCountAgg {
  readonly byFamily: Map<string, number>;
  readonly byKind: Map<string, number>;
  readonly byTier: Map<string, number>;
  readonly totalEvents: number;
  readonly matchedEvents: number;
}

function matchesFilter(
  rowFam: string,
  rowTier: string,
  family: string,
  effectiveTier: string,
): boolean {
  const familyOk = !family || rowFam === family;
  const tierOk = !effectiveTier || rowTier === effectiveTier;
  return familyOk && tierOk;
}

function accumulateSafetyCounts(
  sourceRows: readonly SqlRow[],
  family: string,
  effectiveTier: string,
): SafetyCountAgg {
  const byFamily = new Map<string, number>();
  const byKind = new Map<string, number>();
  const byTier = new Map<string, number>();
  let matchedEvents = 0;
  let totalEvents = 0;
  for (const row of sourceRows) {
    const rawN = row["n"];
    const count = rawN !== null && rawN !== undefined ? asInt(rawN) : 1;
    const rowFam = strOrEmpty(row["event_family"]);
    const rowKind = strOrEmpty(row["kind"]);
    const rowTier = normalizeTier(row["exposure_tier"]);
    byFamily.set(rowFam, (byFamily.get(rowFam) ?? 0) + count);
    byKind.set(rowKind, (byKind.get(rowKind) ?? 0) + count);
    byTier.set(rowTier, (byTier.get(rowTier) ?? 0) + count);
    totalEvents += count;
    if (matchesFilter(rowFam, rowTier, family, effectiveTier)) {
      matchedEvents += count;
    }
  }
  return { byFamily, byKind, byTier, totalEvents, matchedEvents };
}

export function summarizeSessionSafety(
  summaryRows: readonly SqlRow[],
  eventRows: readonly SqlRow[],
  page: SafetyPage,
  error: string | null = null,
): SessionSafetySummary {
  const family = page.family.trim();
  const tierFilter = page.tier.trim();
  const effectiveTier =
    tierFilter === "compromise" || tierFilter === "test_fixture_warning"
      ? tierFilter
      : "";
  if (error !== null) {
    return unavailableSafetySummary(page, family, effectiveTier, error);
  }
  const sourceRows = summaryRows.length > 0 ? summaryRows : eventRows;
  const agg = accumulateSafetyCounts(sourceRows, family, effectiveTier);
  const events = eventRows.slice(0, page.limit).map(formatSafetyEvent);
  const shownEvents = events.length;
  const truncated = page.offset + shownEvents < agg.matchedEvents;
  return {
    status: "ok",
    error: null,
    total_events: agg.totalEvents,
    matched_events: agg.matchedEvents,
    shown_events: shownEvents,
    limit: page.limit,
    offset: page.offset,
    truncated,
    next_offset: truncated ? page.offset + shownEvents : null,
    family_filter: family,
    tier_filter: effectiveTier,
    by_family: sortedCountRecord(agg.byFamily),
    by_kind: sortedCountRecord(agg.byKind),
    by_tier: sortedCountRecord(agg.byTier),
    events,
  };
}

export async function loadSessionSafety(
  run: SqlRunner,
  scope: SessionScope,
  page: SafetyPage,
  taskRows: readonly SqlRow[],
): Promise<readonly [SessionSafetySummary, readonly [string, string]]> {
  const [summaryRows, summaryErr] = await sessionSafetySummary(
    run,
    scope.db,
    scope.hLit,
    scope.sLit,
  );
  const [eventRows, eventsErr] = await sessionSafetyEvents(
    run,
    scope.db,
    scope.hLit,
    scope.sLit,
    page,
  );
  const error = summaryErr ?? eventsErr;
  const summary = summarizeSessionSafety(summaryRows, eventRows, page, error);
  const bucketInfo = sessionBucketAttribution(taskRows, eventRows, summaryRows);
  return [summary, bucketInfo];
}
