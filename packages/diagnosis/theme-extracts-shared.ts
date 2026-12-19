/**
 * Shared temporal cutoff, SHA tracking, and baseline resolution helpers for extract normalizers.
 *
 * Parity port of shared helpers in `src/agent_introspection/diagnosis/theme_extracts.py`.
 */

import { DEFAULT_MAX_SLICE_ITEMS } from "./jev-actions";
import { parseBoundDate } from "./theme-queries-spec";
import { parseIsoUtc } from "./themes";

export type ExtractRecord = Readonly<Record<string, unknown>>;
export type MutableExtractRecord = Record<string, unknown>;
export type ObservationDateInput = string | Date | null | undefined;

export const MAX_JEV_CANDIDATES = DEFAULT_MAX_SLICE_ITEMS;
export const BLOCKED_DECISIONS: ReadonlySet<string> = new Set([
  "block",
  "blocked",
  "deny",
  "denied",
  "reject",
  "rejected",
]);
export const NOOP_DECISIONS: ReadonlySet<string> = new Set([
  "allow",
  "allowed",
  "pass",
  "passed",
  "ok",
  "noop",
  "unknown",
  "",
]);
export const CANCELLED_DECISIONS: ReadonlySet<string> = new Set([
  "cancel",
  "cancelled",
  "canceled",
]);

export function isRecord(value: unknown): value is ExtractRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isSequence(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function getStringField(
  obj: ExtractRecord,
  key: string,
  fallback = "",
): string {
  if (!Object.hasOwn(obj, key)) return fallback;
  const val = obj[key];
  if (val === null || val === undefined) return fallback;
  return String(val);
}

export function getTruthyString(
  obj: ExtractRecord,
  key: string,
  fallback = "",
): string {
  const val = obj[key];
  if (
    val === null ||
    val === undefined ||
    val === "" ||
    val === false ||
    val === 0
  ) {
    return fallback;
  }
  if (Array.isArray(val) && val.length === 0) return fallback;
  return String(val);
}

export function normalizeObservationDate(
  observationDate: ObservationDateInput,
): string | null {
  if (observationDate === null || observationDate === undefined) return null;
  if (observationDate instanceof Date) {
    return observationDate.toISOString().slice(0, 10);
  }
  return parseBoundDate(observationDate);
}

export function posixBasename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed || trimmed === ".") return "";
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function isAfterObservationDate(
  rawTs: unknown,
  observationDate: ObservationDateInput,
): boolean {
  const obsIso = normalizeObservationDate(observationDate);
  if (obsIso === null || typeof rawTs !== "string") return false;
  const text = rawTs.trim();
  if (!text) return false;
  const epoch = parseIsoUtc(text);
  if (epoch !== null) {
    return new Date(epoch * 1000).toISOString().slice(0, 10) > obsIso;
  }
  const day = parseBoundDate(text.slice(0, 10));
  return day !== null && day > obsIso;
}

export function itemTs(item: ExtractRecord): unknown {
  for (const key of ["commit_ts", "ts", "occurred_at", "timestamp", "date"]) {
    const val = item[key];
    if (val) return val;
  }
  return null;
}

export function commitEpoch(delta: ExtractRecord): number {
  const epoch = parseIsoUtc(delta["commit_ts"]);
  return epoch === null ? -Infinity : epoch;
}

export function recordFutureSha(
  entry: unknown,
  observationDate: ObservationDateInput,
  out: Set<string>,
): void {
  if (!isRecord(entry)) return;
  if (!isAfterObservationDate(itemTs(entry), observationDate)) return;
  const sha = getTruthyString(entry, "commit_sha", "").trim();
  if (!sha) return;
  out.add(sha);
  out.add(sha.slice(0, 12));
}

export function futureCommitShas(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput,
): Set<string> {
  const obsIso = normalizeObservationDate(observationDate);
  if (obsIso === null) return new Set();
  const future = new Set<string>();
  const blocks: readonly (readonly [string, readonly string[]])[] = [
    ["git", ["commits", "test_deltas", "symbol_deltas"]],
    ["ae18", ["changepoints", "baseline_history"]],
  ];
  for (const [section, keys] of blocks) {
    const block = extractData[section];
    if (!isRecord(block)) continue;
    for (const key of keys) {
      const entries = block[key];
      if (isSequence(entries)) {
        for (const entry of entries) recordFutureSha(entry, obsIso, future);
      }
    }
    if (section === "ae18") {
      recordFutureSha(block["latest_baseline"], obsIso, future);
    }
  }
  return future;
}

function pickLatestValidSnapshot(
  rawHistory: unknown,
  obsIso: string,
): ExtractRecord | null {
  if (!isSequence(rawHistory)) return null;
  const valid = rawHistory.filter(
    (snap): snap is ExtractRecord =>
      isRecord(snap) && !isAfterObservationDate(snap["commit_ts"], obsIso),
  );
  if (valid.length === 0) return null;
  let best: ExtractRecord | null = null;
  let bestEpoch = -Infinity;
  for (const snap of valid) {
    const epoch = commitEpoch(snap);
    if (epoch > bestEpoch) {
      bestEpoch = epoch;
      best = snap;
    }
  }
  return best ?? valid[valid.length - 1]!;
}

export function resolveAe18BaselineSnapshot(
  ae18: ExtractRecord,
  observationDate: ObservationDateInput,
): ExtractRecord | null {
  const latest = ae18["latest_baseline"];
  const obsIso = normalizeObservationDate(observationDate);
  if (obsIso === null) return isRecord(latest) ? latest : null;
  if (
    isRecord(latest) &&
    !isAfterObservationDate(latest["commit_ts"], obsIso)
  ) {
    return latest;
  }
  return pickLatestValidSnapshot(ae18["baseline_history"], obsIso);
}
