/**
 * Fault-linkage extract normalizers for Stage 2 theme packets.
 *
 * Parity port of `_window_has_fault` and `_fault_linkages_from_extract` in
 * `src/agent_introspection/diagnosis/theme_extracts.py`.
 */

import { asInt } from "./sql";
import {
  type ExtractRecord,
  type MutableExtractRecord,
  type ObservationDateInput,
  isAfterObservationDate,
  isRecord,
  isSequence,
  normalizeObservationDate,
  getStringField,
} from "./theme-extracts-shared";
import { parseIsoUtc } from "./themes";

export function windowHasFault(windowVal: unknown): boolean {
  if (!isRecord(windowVal)) return false;
  return (
    asInt(windowVal["tool_failures"]) +
      asInt(windowVal["user_corrections"]) +
      asInt(windowVal["verify_failures"]) +
      asInt(windowVal["build_errors"]) +
      asInt(windowVal["reverts_or_fixups"]) >
    0
  );
}

function nonEmptyTrimmed(val: unknown): string | null {
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function clampEarlierCutoff(cutoff: string | null, candidate: string): string {
  const curEpoch = parseIsoUtc(cutoff);
  const candEpoch = parseIsoUtc(candidate);
  if (candEpoch !== null && (curEpoch === null || candEpoch < curEpoch)) {
    return candidate;
  }
  return cutoff ?? candidate;
}

function resolveFaultCutoff(
  extractData: ExtractRecord,
  block: ExtractRecord,
  observationDate: ObservationDateInput,
): string | null {
  const rawWindow = extractData["window"];
  let cutoff =
    nonEmptyTrimmed(block["observation_cutoff"]) ??
    (isRecord(rawWindow) ? nonEmptyTrimmed(rawWindow["until"]) : null);
  const coverageEnd = block["telemetry_coverage_end"];
  if (parseIsoUtc(coverageEnd) !== null) {
    cutoff = clampEarlierCutoff(cutoff, String(coverageEnd).trim());
  }
  const obsIso = normalizeObservationDate(observationDate);
  if (obsIso !== null && cutoff !== null) {
    cutoff = clampEarlierCutoff(cutoff, `${obsIso}T23:59:59Z`);
  }
  return cutoff;
}

export function faultLinkagesFromExtract(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): [MutableExtractRecord[], string | null] {
  const block = extractData["fault_linkage"];
  if (!isRecord(block)) return [[], null];
  const cutoff = resolveFaultCutoff(extractData, block, observationDate);
  const out: MutableExtractRecord[] = [];
  const rawRecords = block["records"];
  if (isSequence(rawRecords)) {
    for (const rec of rawRecords) {
      if (!isRecord(rec)) continue;
      if (isAfterObservationDate(rec["commit_ts"], observationDate)) continue;
      const rawWin = rec["windows"];
      const windows: ExtractRecord = isRecord(rawWin) ? rawWin : {};
      out.push({
        commit_sha: getStringField(rec, "commit_sha", ""),
        commit_ts: getStringField(rec, "commit_ts", ""),
        file_path: getStringField(rec, "file_path", ""),
        qualified_name: getStringField(rec, "qualified_name", ""),
        fault_7d: windowHasFault(windows["7d"]),
        fault_30d: windowHasFault(windows["30d"]),
        monotonic_complexity_ratchet:
          asInt(rec["complexity_ratchet_streak"]) > 0,
        telemetry_covered: rec["telemetry_covered"] !== false,
      });
    }
  }
  return [out, cutoff];
}
