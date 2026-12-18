/**
 * Observation window, theme selection, and bucket membership helpers for Stage 2 theme runner.
 *
 * Parity port of window and bucket-filtering helpers in
 * `src/agent_introspection/diagnosis/theme_runner.py`.
 */

import { bucketClassFor } from "../facts/project-buckets";
import { canonicalizeIsoBound } from "./extract-bridges";
import { type SqlRow, asInt } from "./sql";
import { type ExtractRecord, extractBridgeBuckets } from "./theme-extracts";
import { THEME_REGISTRY, parseIsoUtc } from "./themes";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function isValidIsoDate(text: string): boolean {
  const match = ISO_DATE_RE.exec(text);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function diffIsoDays(endIso: string, startIso: string): number {
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  return Math.round((endMs - startMs) / DAY_MS);
}

function dateToUtcParts(date: Date): readonly [string, string] {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = pad2(date.getUTCMonth() + 1);
  const d = pad2(date.getUTCDate());
  const hh = pad2(date.getUTCHours());
  const mm = pad2(date.getUTCMinutes());
  const ss = pad2(date.getUTCSeconds());
  const isoDate = `${y}-${m}-${d}`;
  return [isoDate, `${isoDate}T${hh}:${mm}:${ss}Z`];
}

function epochToUtcParts(epochSeconds: number): readonly [string, string] {
  return dateToUtcParts(new Date(Math.floor(epochSeconds) * 1000));
}

/** Parse `as_of` into `(YYYY-MM-DD, YYYY-MM-DDTHH:MM:SSZ)` or `null`. */
export function asOfCutoff(
  asOf: Date | string | null | undefined,
): readonly [string, string] | null {
  if (asOf instanceof Date) {
    if (Number.isNaN(asOf.getTime())) {
      throw new RangeError(`invalid as_of date: '${String(asOf)}'`);
    }
    return dateToUtcParts(asOf);
  }
  if (typeof asOf === "string" && asOf.trim()) {
    const text = asOf.trim();
    if (isValidIsoDate(text)) return [text, `${text}T23:59:59Z`];
    const epoch = parseIsoUtc(text);
    if (epoch === null) {
      throw new RangeError(`invalid as_of date: '${asOf}'`);
    }
    return epochToUtcParts(epoch);
  }
  return null;
}

function resolveCombinedCutoff(
  asOfPair: readonly [string, string],
  canonSince: string | null,
  canonUntil: string,
): readonly [string, string | null, string | null] {
  const [asOfDate, asOfIso] = asOfPair;
  const asOfEpoch = parseIsoUtc(asOfIso);
  const untilEpoch = parseIsoUtc(canonUntil);
  if (asOfEpoch !== null && untilEpoch !== null && asOfEpoch < untilEpoch) {
    return [asOfDate, canonSince, asOfIso];
  }
  const [untilDate] = epochToUtcParts(untilEpoch ?? 0);
  return [asOfDate < untilDate ? asOfDate : untilDate, canonSince, canonUntil];
}

/** Resolve `(observationDate, effectiveSince, effectiveUntil)` matching Python `_resolve_observation_window`. */
export function resolveObservationWindow(
  asOf: Date | string | null | undefined,
  since: string | null | undefined,
  until: string | null | undefined,
  nowDate?: Date,
): readonly [string, string | null, string | null] {
  const canonSince = since
    ? canonicalizeIsoBound(since, { endOfDay: false, fieldName: "since" })
    : null;
  const canonUntil = until
    ? canonicalizeIsoBound(until, { endOfDay: true, fieldName: "until" })
    : null;
  const asOfPair = asOfCutoff(asOf);
  if (asOfPair !== null && canonUntil !== null) {
    return resolveCombinedCutoff(asOfPair, canonSince, canonUntil);
  }
  if (asOfPair !== null) return [asOfPair[0], canonSince, asOfPair[1]];
  if (canonUntil !== null) {
    const [untilDate] = epochToUtcParts(parseIsoUtc(canonUntil) ?? 0);
    return [untilDate, canonSince, canonUntil];
  }
  const [todayDate] = dateToUtcParts(nowDate ?? new Date());
  return [todayDate, canonSince, null];
}

/** Return the UTC observation date (`YYYY-MM-DD`) for `(asOf, until)`. */
export function observationDateFor(
  asOf: Date | string | null | undefined,
  until: string | null | undefined,
): string {
  return resolveObservationWindow(asOf, null, until)[0];
}

export function groupRowsByBucket(
  rows: readonly SqlRow[],
): Record<string, SqlRow[]> {
  const grouped: Record<string, SqlRow[]> = {};
  for (const row of rows) {
    const bucketName = row["project_bucket"]
      ? String(row["project_bucket"])
      : "unattributed";
    (grouped[bucketName] ??= []).push(row);
  }
  return grouped;
}

export function firstTruthyBucketClass(
  taskRows: readonly SqlRow[],
  rollupRows: readonly SqlRow[],
): string {
  for (const row of taskRows) {
    if (row["bucket_class"]) return String(row["bucket_class"]);
  }
  for (const row of rollupRows) {
    if (row["bucket_class"]) return String(row["bucket_class"]);
  }
  return "";
}

export function resolveBucketClass(
  name: string,
  tasksByBucket: Readonly<Record<string, readonly SqlRow[]>>,
  rollupsByBucket: Readonly<Record<string, readonly SqlRow[]>>,
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
): string {
  const fromRows = firstTruthyBucketClass(
    tasksByBucket[name] ?? [],
    rollupsByBucket[name] ?? [],
  );
  if (fromRows) return fromRows;
  const payload = extractsByBucket[name];
  if (payload && payload["bucket_class"])
    return String(payload["bucket_class"]);
  return bucketClassFor(name);
}

export function bucketMatchesClassFilter(
  name: string,
  allowedClasses: ReadonlySet<string>,
  tasksByBucket: Readonly<Record<string, readonly SqlRow[]>>,
  rollupsByBucket: Readonly<Record<string, readonly SqlRow[]>>,
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
): boolean {
  if (allowedClasses.size === 0) return true;
  const bclass = resolveBucketClass(
    name,
    tasksByBucket,
    rollupsByBucket,
    extractsByBucket,
  );
  return allowedClasses.has(bclass);
}

export function explicitExtractBuckets(
  bucket: string,
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
  allExtracts: readonly (readonly [string, ExtractRecord])[],
): Set<string> {
  const names = new Set<string>();
  for (const eb of Object.keys(extractsByBucket)) {
    if (eb && (!bucket || bucket === eb)) names.add(eb);
  }
  for (const [, payload] of allExtracts) {
    for (const bridgeBucket of extractBridgeBuckets(payload)) {
      if (!bucket || bucket === bridgeBucket) names.add(bridgeBucket);
    }
  }
  return names;
}

export function bucketHasTasks(
  name: string,
  tasksByBucket: Readonly<Record<string, readonly SqlRow[]>>,
  rollupsByBucket: Readonly<Record<string, readonly SqlRow[]>>,
  allowRollupOnly: boolean,
): boolean {
  const taskList = tasksByBucket[name] ?? [];
  if (taskList.some((row) => asInt(row["is_subagent"]) === 0)) return true;
  if (allowRollupOnly) {
    const rollupList = rollupsByBucket[name] ?? [];
    return rollupList.reduce((sum, row) => sum + asInt(row["tasks"]), 0) > 0;
  }
  return false;
}

export function collectBucketNames(
  bucket: string,
  sources: readonly Readonly<Record<string, unknown>>[],
  extractsByBucket: Readonly<Record<string, ExtractRecord>>,
  allExtracts: readonly (readonly [string, ExtractRecord])[],
): Set<string> {
  const names = new Set<string>();
  for (const src of sources) {
    for (const key of Object.keys(src)) names.add(key);
  }
  for (const name of explicitExtractBuckets(
    bucket,
    extractsByBucket,
    allExtracts,
  )) {
    names.add(name);
  }
  if (bucket && names.size === 0) names.add(bucket);
  return names;
}

export function resolveThemeSelection(
  themeIds: readonly string[],
  windowMode: string,
  safetyTier: string,
): string[] {
  if (windowMode !== "calendar" && windowMode !== "active_days") {
    throw new RangeError("window_mode must be 'calendar' or 'active_days'");
  }
  if (
    safetyTier !== "" &&
    safetyTier !== "all" &&
    safetyTier !== "compromise" &&
    safetyTier !== "test_fixture_warning"
  ) {
    throw new RangeError(`unknown safety_tier: '${safetyTier}'`);
  }
  const selected =
    themeIds.length > 0 ? [...themeIds] : Object.keys(THEME_REGISTRY);
  const unknown = selected.filter((tid) => !Object.hasOwn(THEME_REGISTRY, tid));
  if (unknown.length > 0) {
    throw new RangeError(`unknown theme_id(s): ${unknown.join(", ")}`);
  }
  return selected;
}

export function defaultThemeHygiene(
  hygiene: string,
  options: {
    readonly bucket: string;
    readonly bucketClass: string;
    readonly includeUnattributed: boolean;
  },
): string {
  const { bucket, bucketClass, includeUnattributed } = options;
  if (
    hygiene ||
    (bucketClass !== "" &&
      bucketClass !== "code_generation" &&
      bucketClass !== "prose_generation")
  ) {
    return hygiene;
  }
  if (bucket === "unattributed" || includeUnattributed) {
    return "structural_clean";
  }
  return "clean_interactive";
}
