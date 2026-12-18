/**
 * TH-13 14d-vs-42d test-fixture warning spike detection helpers.
 *
 * Parity port of `_th13_fixture_spike` and helpers in
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  asInt,
  asStr,
  optInt,
  roundTo,
  type MutableRow,
  type RowRecord,
} from "./theme-builders-core";
import { eventTier } from "./theme-builders-ops-safety-groups";

export * from "./theme-builders-ops-safety-groups";

const DAY_MS = 86_400_000;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidUtcDay(
  year: number,
  month: number,
  day: number,
): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  const valid =
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day;
  return valid ? ms : null;
}

export function parseIsoDayMs(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length < 10) return null;
  const match = ISO_DAY_RE.exec(raw.slice(0, 10));
  if (!match) return null;
  return isValidUtcDay(Number(match[1]), Number(match[2]), Number(match[3]));
}

function spikePayload(
  state: string,
  recent14d: number,
  prior42d: number | null = null,
  ratio: number | null = null,
  spikeDetected = false,
): MutableRow {
  return {
    status: state,
    state,
    recent_14d: recent14d,
    prior_42d: prior42d,
    prior_14d_equiv: prior42d !== null ? roundTo(prior42d / 3.0, 2) : null,
    ratio,
    spike_detected: spikeDetected,
  };
}

function dailyFixtureCounts(
  safetyDailyRows: readonly RowRecord[],
): [Map<number, number>, boolean] {
  const counts = new Map<number, number>();
  let hasCol = false;
  for (const row of safetyDailyRows) {
    if (!Object.hasOwn(row, "fixture_warnings")) continue;
    hasCol = true;
    const dayMs = parseIsoDayMs(row["date"] || row["day"]);
    if (dayMs !== null) {
      counts.set(
        dayMs,
        (counts.get(dayMs) ?? 0) + Math.max(0, asInt(row["fixture_warnings"])),
      );
    }
  }
  return [counts, hasCol];
}

function classifyFixtureCounts(
  recent14d: number,
  prior42d: number,
): MutableRow {
  const prior14dEquiv = roundTo(prior42d / 3.0, 2);
  const total = recent14d + prior42d;
  if (total === 0) return spikePayload("stable", 0, 0);
  if (total < 5) {
    const ratio =
      prior14dEquiv > 0 ? roundTo(recent14d / prior14dEquiv, 2) : null;
    return spikePayload("low_sample", recent14d, prior42d, ratio);
  }
  if (prior42d === 0) {
    return spikePayload("insufficient_baseline", recent14d, 0, null, false);
  }
  const ratio = recent14d / prior14dEquiv;
  const spikeDetected = ratio >= 1.35 && recent14d - prior14dEquiv >= 2.0;
  let state = "stable";
  if (spikeDetected) state = "worsening";
  else if (ratio <= 0.7 && prior14dEquiv - recent14d >= 2.0) {
    state = "improving";
  }
  return spikePayload(
    state,
    recent14d,
    prior42d,
    roundTo(ratio, 2),
    spikeDetected,
  );
}

export interface FixtureSpikeOptions {
  readonly asOfRaw?: unknown;
  readonly safetyDailyRows?: readonly RowRecord[] | undefined;
  readonly safetyDailyAvailable?: boolean | undefined;
  readonly windows?: RowRecord | undefined;
}

function maxTimestamp(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let best = values[0]!;
  for (let i = 1; i < values.length; i += 1) {
    if (values[i]! > best) best = values[i]!;
  }
  return best;
}

function collectEventDates(events: readonly RowRecord[]): {
  fixtureDates: number[];
  allEventDates: number[];
} {
  const fixtureDates: number[] = [];
  const allEventDates: number[] = [];
  for (const ev of events) {
    const dayMs = parseIsoDayMs(asStr(ev["ts"], ""));
    if (dayMs === null) continue;
    allEventDates.push(dayMs);
    if (eventTier(ev) === "test_fixture_warning") fixtureDates.push(dayMs);
  }
  return { fixtureDates, allEventDates };
}

function sumPairsInWindows(
  pairs: Iterable<readonly [number, number]>,
  anchor: number,
): [number, number] {
  const recentStart = anchor - 13 * DAY_MS;
  const priorStart = anchor - 55 * DAY_MS;
  let recent14d = 0;
  let prior42d = 0;
  for (const [d, cnt] of pairs) {
    if (d >= recentStart && d <= anchor) recent14d += cnt;
    else if (d >= priorStart && d < recentStart) prior42d += cnt;
  }
  return [recent14d, prior42d];
}

function shouldUseDailyCounts(
  safetyDailyAvailable: boolean,
  hasDailyCol: boolean,
  baselineDays: number | null,
  fixtureCount: number,
): boolean {
  if (!safetyDailyAvailable) return false;
  if (hasDailyCol) return true;
  return baselineDays !== null && baselineDays >= 56 && fixtureCount === 0;
}

function hasInsufficientBaseline(params: {
  safetyDailyAvailable: boolean;
  baselineDays: number | null;
  useDaily: boolean;
  prior42d: number;
  windowDays: number | null;
  recent14d: number;
  recentStart: number;
  allEventDates: readonly number[];
}): boolean {
  if (!params.safetyDailyAvailable) return true;
  if (params.baselineDays !== null && params.baselineDays < 56) return true;
  if (params.useDaily || params.prior42d !== 0) return false;
  if (params.windowDays !== null && params.windowDays < 56) return true;
  return (
    params.recent14d > 0 &&
    !params.allEventDates.some((d) => d < params.recentStart)
  );
}

export function th13FixtureSpike(
  events: readonly RowRecord[],
  options: FixtureSpikeOptions = {},
): MutableRow {
  const win = options.windows ?? {};
  const safetyDailyAvailable = options.safetyDailyAvailable ?? true;
  const [dailyCounts, hasDailyCol] = dailyFixtureCounts(
    options.safetyDailyRows ?? [],
  );
  const { fixtureDates, allEventDates } = collectEventDates(events);
  const anchor =
    parseIsoDayMs(options.asOfRaw) ??
    maxTimestamp([...allEventDates, ...dailyCounts.keys()]);
  if (anchor === null) {
    return safetyDailyAvailable
      ? spikePayload("stable", 0, 0)
      : spikePayload("insufficient_baseline", 0);
  }
  const baselineDays = optInt(win["safety_daily_baseline_days"]);
  const useDaily = shouldUseDailyCounts(
    safetyDailyAvailable,
    hasDailyCol,
    baselineDays,
    fixtureDates.length,
  );
  const pairs: Iterable<readonly [number, number]> = useDaily
    ? dailyCounts.entries()
    : fixtureDates.map((d) => [d, 1] as const);
  const [recent14d, prior42d] = sumPairsInWindows(pairs, anchor);
  if (
    hasInsufficientBaseline({
      safetyDailyAvailable,
      baselineDays,
      useDaily,
      prior42d,
      windowDays: optInt(win["days"]),
      recent14d,
      recentStart: anchor - 13 * DAY_MS,
      allEventDates,
    })
  ) {
    return spikePayload("insufficient_baseline", recent14d);
  }
  return classifyFixtureCounts(recent14d, prior42d);
}
