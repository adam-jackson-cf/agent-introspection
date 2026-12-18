/**
 * Deterministic per-theme table builders (TH-01..TH-13) with historical rollup
 * overlay wrapping and shared core helper re-exports.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_builders.py`.
 */

import {
  type BucketData,
  type ThemeBuilderResult,
} from "./theme-builders-core";
import { buildTh04, buildTh05 } from "./theme-builders-mid";
import { buildTh03 } from "./theme-builders-tooling";
import { buildTh01, buildTh02 } from "./theme-builders-verify";
import {
  buildTh06,
  buildTh07,
  buildTh08,
  buildTh09,
  buildTh10,
  buildTh11,
  buildTh12,
  buildTh13,
} from "./theme-builders-ops";
import { applyRollupOverlay } from "./theme-builders-rollup";

export * from "./theme-builders-core";
export {
  buildTh01,
  buildTh02,
  buildTh03,
  buildTh04,
  buildTh05,
  buildTh06,
  buildTh07,
  buildTh08,
  buildTh09,
  buildTh10,
  buildTh11,
  buildTh12,
  buildTh13,
};
export {
  ROLLUP_OVERLAYS,
  applyRollupOverlay,
  shouldUseRollupTables,
} from "./theme-builders-rollup";

export type ThemeBuilderFn = (bucket: BucketData) => ThemeBuilderResult;

function withRollupFallback(
  themeId: string,
  builder: ThemeBuilderFn,
): ThemeBuilderFn {
  return (bucket: BucketData): ThemeBuilderResult => {
    const [tables, flagged, caveats] = builder(bucket);
    const [updated, updatedCaveats] = applyRollupOverlay(
      themeId,
      bucket,
      tables,
      caveats,
    );
    return [updated, flagged, updatedCaveats];
  };
}

const RAW_BUILDERS: Readonly<Record<string, ThemeBuilderFn>> = {
  "TH-01": buildTh01,
  "TH-02": buildTh02,
  "TH-03": buildTh03,
  "TH-04": buildTh04,
  "TH-05": buildTh05,
  "TH-06": buildTh06,
  "TH-07": buildTh07,
  "TH-08": buildTh08,
  "TH-09": buildTh09,
  "TH-10": buildTh10,
  "TH-11": buildTh11,
  "TH-12": buildTh12,
  "TH-13": buildTh13,
};

export const THEME_BUILDERS: Readonly<Record<string, ThemeBuilderFn>> =
  Object.fromEntries(
    Object.entries(RAW_BUILDERS).map(([themeId, builder]) => [
      themeId,
      withRollupFallback(themeId, builder),
    ]),
  );
