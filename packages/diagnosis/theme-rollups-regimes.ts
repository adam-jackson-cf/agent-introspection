/**
 * Telemetry share-shift regime marker detection and merging for Stage 2 theme packets.
 *
 * Parity port of regime-marker helpers in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import { type SqlRow, asInt, compareCodePoint } from "./sql";
import { rowDay } from "./theme-drift";
import { MIN_REGIME_SHARE } from "./theme-rollups-window";
import { sanitizeText } from "./themes";

export interface TelemetryRegimeMarker {
  date: string;
  kind: string;
  label: string;
  source: "telemetry";
}

const IGNORED_DIM_VALUES = new Set(["", "unknown", "unset"]);

/** Return the dominant category key meeting `minShare` (insertion-order tie break). */
export function dominantValue(
  counts: ReadonlyMap<string, number>,
  minShare = MIN_REGIME_SHARE,
): string | null {
  let total = 0;
  let bestKey: string | null = null;
  let bestCount = -Infinity;
  for (const [key, count] of counts.entries()) {
    total += count;
    if (count > bestCount) {
      bestKey = key;
      bestCount = count;
    }
  }
  if (total <= 0 || bestKey === null) return null;
  return bestCount / total >= minShare ? bestKey : null;
}

export function confirmShareShift(
  days: readonly string[],
  dayCounts: ReadonlyMap<string, ReadonlyMap<string, number>>,
  idx: number,
  candidate: string,
): boolean {
  const windowDays = days.slice(idx, Math.min(days.length, idx + 3));
  let total = 0;
  let candidateCount = 0;
  for (const day of windowDays) {
    const counts = dayCounts.get(day);
    if (!counts) continue;
    for (const [key, count] of counts.entries()) {
      total += count;
      if (key === candidate) candidateCount += count;
    }
  }
  if (windowDays.length >= 2 && total > 0) {
    return candidateCount / total >= MIN_REGIME_SHARE;
  }
  return idx === days.length - 1 && total >= 3 && candidateCount / total >= 0.8;
}

export function detectDimensionShifts(
  dim: string,
  dayCounts: ReadonlyMap<string, ReadonlyMap<string, number>>,
): TelemetryRegimeMarker[] {
  const days = Array.from(dayCounts.keys()).sort(compareCodePoint);
  const doms = days.map((d) => dominantValue(dayCounts.get(d)!));
  const markers: TelemetryRegimeMarker[] = [];
  let current: string | null = null;
  for (let idx = 0; idx < doms.length; idx += 1) {
    const dom = doms[idx]!;
    if (dom === null) continue;
    if (current === null) {
      current = dom;
      continue;
    }
    if (dom !== current && confirmShareShift(days, dayCounts, idx, dom)) {
      markers.push({
        date: days[idx]!,
        kind: `${dim}_shift`,
        label: sanitizeText(`${dim}: ${current} -> ${dom}`).slice(0, 80),
        source: "telemetry",
      });
      current = dom;
    }
  }
  return markers;
}

function extractDimEntry(
  row: SqlRow,
  dim: string,
  useWeight: boolean,
): readonly [string, string, number] | null {
  const day = rowDay(row);
  const val = (row[dim] ? String(row[dim]) : "").trim();
  if (day.length !== 10 || IGNORED_DIM_VALUES.has(val)) return null;
  if (!useWeight) return [day, val, 1];
  const tasksN = asInt(row["tasks"]);
  return tasksN > 0 ? [day, val, tasksN] : null;
}

function countDimensionDays(
  sourceRows: readonly SqlRow[],
  dim: string,
  useWeight: boolean,
): Map<string, Map<string, number>> {
  const dayCounts = new Map<string, Map<string, number>>();
  for (const row of sourceRows) {
    const entry = extractDimEntry(row, dim, useWeight);
    if (entry === null) continue;
    const [day, val, weight] = entry;
    let counts = dayCounts.get(day);
    if (counts === undefined) {
      counts = new Map();
      dayCounts.set(day, counts);
    }
    counts.set(val, (counts.get(val) ?? 0) + weight);
  }
  return dayCounts;
}

/** Detect sustained model, harness, and effort share shifts from rollups or tasks. */
export function telemetryShareRegimeMarkers(
  taskRows: readonly SqlRow[],
  rollupRows: readonly SqlRow[] = [],
): TelemetryRegimeMarker[] {
  const sourceRows = rollupRows.length > 0 ? rollupRows : taskRows;
  const useWeight = rollupRows.length > 0;
  const markers: TelemetryRegimeMarker[] = [];
  for (const dim of ["model", "harness", "effort"]) {
    markers.push(
      ...detectDimensionShifts(
        dim,
        countDimensionDays(sourceRows, dim, useWeight),
      ),
    );
  }
  return markers;
}

function markerKeyStr(
  marker: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const val = marker[key];
  if (val === undefined) return "";
  if (val === null) return "None";
  return String(val);
}

/** Deduplicate and chronologically sort regime markers from multiple sources. */
export function mergeRegimeMarkers(
  ...markerGroups: readonly (readonly Readonly<Record<string, unknown>>[])[]
): Record<string, unknown>[] {
  const seen = new Set<string>();
  const merged: Record<string, unknown>[] = [];
  for (const group of markerGroups) {
    for (const marker of group) {
      const date = (marker["date"] ? String(marker["date"]) : "").slice(0, 10);
      const kind = marker["kind"] ? String(marker["kind"]) : "";
      const label = marker["label"] ? String(marker["label"]) : "";
      const key = JSON.stringify([date, kind, label]);
      if (date.length !== 10 || seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...marker });
    }
  }
  merged.sort(
    (a, b) =>
      compareCodePoint(markerKeyStr(a, "date"), markerKeyStr(b, "date")) ||
      compareCodePoint(markerKeyStr(a, "kind"), markerKeyStr(b, "kind")) ||
      compareCodePoint(markerKeyStr(a, "label"), markerKeyStr(b, "label")),
  );
  return merged;
}
