/**
 * Historical rollup-backed deterministic table overlay dispatcher.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_builders_rollup.py`.
 */

import {
  caveat,
  type BucketData,
  type MutableRow,
} from "./theme-builders-core";
import {
  overlayTh01,
  overlayTh02,
  overlayTh03,
  overlayTh04,
  shouldUseRollupTables,
} from "./theme-builders-rollup-core";
import {
  overlayTh05,
  overlayTh06,
  overlayTh07,
} from "./theme-builders-rollup-collab";
import {
  overlayTh09,
  overlayTh10,
  overlayTh11,
  overlayTh12,
} from "./theme-builders-rollup-ops";

export { shouldUseRollupTables };

export type RollupOverlayFn = (
  bucket: BucketData,
  tables: MutableRow,
  hasSnapshot: boolean,
) => void;

export const ROLLUP_OVERLAYS: Readonly<Record<string, RollupOverlayFn>> = {
  "TH-01": overlayTh01,
  "TH-02": overlayTh02,
  "TH-03": overlayTh03,
  "TH-04": overlayTh04,
  "TH-05": overlayTh05,
  "TH-06": overlayTh06,
  "TH-07": overlayTh07,
  "TH-09": overlayTh09,
  "TH-10": overlayTh10,
  "TH-11": overlayTh11,
  "TH-12": overlayTh12,
};

export function applyRollupOverlay(
  themeId: string,
  bucket: BucketData,
  tables: MutableRow,
  caveats: readonly Record<string, unknown>[],
): [MutableRow, Record<string, unknown>[]] {
  const overlay = Object.hasOwn(ROLLUP_OVERLAYS, themeId)
    ? ROLLUP_OVERLAYS[themeId]
    : undefined;
  if (!overlay || !shouldUseRollupTables(bucket)) {
    return [tables, [...caveats]];
  }
  const hasSnapshot = bucket.tasks.length > 0;
  const updated: MutableRow = { ...tables };
  overlay(bucket, updated, hasSnapshot);
  updated["data_coverage"] = hasSnapshot
    ? "rollup_plus_partial_snapshot"
    : "rollup_only";
  const outCaveats: Record<string, unknown>[] = [...caveats];
  if (hasSnapshot) {
    outCaveats.push(
      caveat(
        "partial_snapshot_coverage",
        "Requested window straddles the 90-day snapshot horizon; totals and rates are " +
          "populated from daily_anchor_rollups across the full range while per-task " +
          "distributions and flagged examples reflect only the retained snapshot subset.",
        "warning",
      ),
    );
  } else {
    outCaveats.push(
      caveat(
        "historical_rollup_backed",
        "Requested window predates the 90-day snapshot horizon; supported totals and " +
          "rates are populated from daily_anchor_rollups while snapshot-only per-task " +
          "detail metrics are reported as unavailable (null).",
        "warning",
      ),
    );
  }
  return [updated, outCaveats];
}
