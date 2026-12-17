/**
 * Statistical primitives and drift detectors ported from
 * `src/agent_introspection/foundation/stats.py` with 100% numerical parity.
 *
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

import { finiteOrNull, pct, roundTo, wilsonInterval } from "./stats-math";

export { baselineStats, normalInvCdf, wilsonInterval } from "./stats-math";

export {
  cusumDetect,
  ewmaDetect,
  stopHookSideChannel,
  type CusumOptions,
  type CusumResult,
  type DriftDirection,
  type EwmaOptions,
  type EwmaResult,
  type StopHookSideChannelResult,
} from "./stats-drift";

export {
  pcaQMeWmaDetect,
  type ConstantFeatureShift,
  type PcaQMeWmaOptions,
  type PcaQMeWmaResult,
} from "./stats-pca";

export const MIN_RATE_N = 20;

export interface RateComparisonOptions {
  readonly minN?: number | undefined;
}

export interface RateComparisonResult {
  recent_n: number;
  recent_den: number;
  base_n: number;
  base_den: number;
  recent_rate: number | null;
  baseline_rate: number | null;
  delta_pp: number | null;
  recent_ci: [number | null, number | null];
  baseline_ci: [number | null, number | null];
  significant: boolean;
  low_n: boolean;
}

export interface MixRateStratum {
  readonly task_type: string;
  readonly recent_n?: number | undefined;
  readonly recent_den?: number | undefined;
  readonly base_n?: number | undefined;
  readonly base_den?: number | undefined;
}

export interface MixMedianStratum {
  readonly task_type: string;
  readonly recent_median?: number | null | undefined;
  readonly recent_den?: number | undefined;
  readonly base_median?: number | null | undefined;
  readonly base_den?: number | undefined;
}

export interface MixAdjustedOptions {
  readonly minStratumN?: number | undefined;
}

export interface MixAdjustedRateResult {
  covered_baseline_share: number;
  strata_used: string[];
  recent_adjusted: number | null;
  baseline_adjusted: number | null;
  delta_pp: number | null;
  unadjusted_delta_pp: number | null;
}

export interface MixAdjustedMedianResult {
  covered_baseline_share: number;
  strata_used: string[];
  recent_adjusted: number | null;
  baseline_adjusted: number | null;
  delta: number | null;
  pct_change: number | null;
  unadjusted_delta: number | null;
}

export interface LiftRowInput {
  readonly groupName: string;
  readonly groupN: number;
  readonly groupDen: number;
  readonly overallN: number;
  readonly overallDen: number;
  readonly minN?: number | undefined;
}

export interface LiftRowResult {
  group: string;
  n: number;
  den: number;
  rate: number | null;
  overall_rate: number | null;
  delta_pp: number | null;
  relative_lift: number | null;
  wilson_ci: [number | null, number | null];
  low_n: boolean;
}

function truncInt(value: number | undefined): number {
  return Math.trunc(value ?? 0);
}

function intervalsDisjoint(
  first: readonly [number | null, number | null],
  second: readonly [number | null, number | null],
): boolean {
  const [rLo, rHi] = first;
  const [bLo, bHi] = second;
  if (rLo === null || rHi === null || bLo === null || bHi === null) {
    return false;
  }
  return rLo > bHi || bLo > rHi;
}

/** Compare recent vs baseline proportions using non-overlapping 95% Wilson CIs. */
export function rateComparison(
  recentN: number,
  recentDen: number,
  baseN: number,
  baseDen: number,
  options: RateComparisonOptions = {},
): RateComparisonResult {
  const minN = options.minN ?? MIN_RATE_N;
  const recentRate = pct(recentN, recentDen);
  const baselineRate = pct(baseN, baseDen);
  const deltaPp =
    recentRate !== null && baselineRate !== null
      ? roundTo(recentRate - baselineRate, 2)
      : null;
  const recentCi = wilsonInterval(recentN, recentDen);
  const baselineCi = wilsonInterval(baseN, baseDen);
  const lowN = recentDen < minN || baseDen < minN;
  const nonOverlapping = intervalsDisjoint(recentCi, baselineCi);
  return {
    recent_n: recentN,
    recent_den: recentDen,
    base_n: baseN,
    base_den: baseDen,
    recent_rate: recentRate,
    baseline_rate: baselineRate,
    delta_pp: deltaPp,
    recent_ci: recentCi,
    baseline_ci: baselineCi,
    significant: !lowN && nonOverlapping,
    low_n: lowN,
  };
}

function unadjustedRateDelta(strata: readonly MixRateStratum[]): {
  totalBaseDen: number;
  unadjustedDelta: number | null;
} {
  let totalRecentN = 0;
  let totalRecentDen = 0;
  let totalBaseN = 0;
  let totalBaseDen = 0;
  for (const s of strata) {
    totalRecentN += truncInt(s.recent_n);
    totalRecentDen += truncInt(s.recent_den);
    totalBaseN += truncInt(s.base_n);
    totalBaseDen += truncInt(s.base_den);
  }
  const unadjRecent = pct(totalRecentN, totalRecentDen);
  const unadjBase = pct(totalBaseN, totalBaseDen);
  const unadjustedDelta =
    unadjRecent !== null && unadjBase !== null
      ? roundTo(unadjRecent - unadjBase, 2)
      : null;
  return { totalBaseDen, unadjustedDelta };
}

/** Direct task-mix standardization of a binary rate using baseline stratum weights. */
export function mixAdjustedRate(
  strata: readonly MixRateStratum[],
  options: MixAdjustedOptions = {},
): MixAdjustedRateResult {
  const minStratumN = options.minStratumN ?? 3;
  const { totalBaseDen, unadjustedDelta } = unadjustedRateDelta(strata);
  const eligible = strata.filter(
    (s) =>
      truncInt(s.recent_den) >= minStratumN &&
      truncInt(s.base_den) >= minStratumN,
  );
  const coveredBaseDen = eligible.reduce(
    (sum, s) => sum + truncInt(s.base_den),
    0,
  );
  if (eligible.length === 0 || coveredBaseDen <= 0) {
    return {
      covered_baseline_share: 0.0,
      strata_used: [],
      recent_adjusted: null,
      baseline_adjusted: null,
      delta_pp: null,
      unadjusted_delta_pp: unadjustedDelta,
    };
  }
  let recentAdj = 0.0;
  let baseAdj = 0.0;
  for (const s of eligible) {
    const weight = truncInt(s.base_den) / coveredBaseDen;
    recentAdj +=
      weight * ((100.0 * truncInt(s.recent_n)) / truncInt(s.recent_den));
    baseAdj += weight * ((100.0 * truncInt(s.base_n)) / truncInt(s.base_den));
  }
  const recentRounded = roundTo(recentAdj, 2);
  const baseRounded = roundTo(baseAdj, 2);
  return {
    covered_baseline_share:
      totalBaseDen > 0 ? roundTo(coveredBaseDen / totalBaseDen, 4) : 0.0,
    strata_used: eligible.map((s) => String(s.task_type)),
    recent_adjusted: recentRounded,
    baseline_adjusted: baseRounded,
    delta_pp: roundTo(recentRounded - baseRounded, 2),
    unadjusted_delta_pp: unadjustedDelta,
  };
}

function weightedMedian(
  strata: readonly MixMedianStratum[],
  medKey: "recent_median" | "base_median",
  denKey: "recent_den" | "base_den",
): number | null {
  const pairs: [number, number][] = [];
  let totalDen = 0;
  for (const s of strata) {
    const med = finiteOrNull(s[medKey]);
    const den = truncInt(s[denKey]);
    if (med !== null && den > 0) {
      pairs.push([med, den]);
      totalDen += den;
    }
  }
  if (totalDen <= 0) return null;
  let weighted = 0.0;
  for (const [med, den] of pairs) weighted += med * (den / totalDen);
  return weighted;
}

function isEligibleMedianStratum(
  s: MixMedianStratum,
  minStratumN: number,
): boolean {
  return (
    truncInt(s.recent_den) >= minStratumN &&
    truncInt(s.base_den) >= minStratumN &&
    finiteOrNull(s.recent_median) !== null &&
    finiteOrNull(s.base_median) !== null
  );
}

/** Direct task-mix standardization of stratum medians using baseline stratum weights. */
export function mixAdjustedMedian(
  strata: readonly MixMedianStratum[],
  options: MixAdjustedOptions = {},
): MixAdjustedMedianResult {
  const minStratumN = options.minStratumN ?? 3;
  const totalBaseDen = strata.reduce((sum, s) => sum + truncInt(s.base_den), 0);
  const unadjRecent = weightedMedian(strata, "recent_median", "recent_den");
  const unadjBase = weightedMedian(strata, "base_median", "base_den");
  const unadjDelta =
    unadjRecent !== null && unadjBase !== null
      ? roundTo(unadjRecent - unadjBase, 4)
      : null;

  const eligible = strata.filter((s) =>
    isEligibleMedianStratum(s, minStratumN),
  );
  const coveredBaseDen = eligible.reduce(
    (sum, s) => sum + truncInt(s.base_den),
    0,
  );
  if (eligible.length === 0 || coveredBaseDen <= 0) {
    return {
      covered_baseline_share: 0.0,
      strata_used: [],
      recent_adjusted: null,
      baseline_adjusted: null,
      delta: null,
      pct_change: null,
      unadjusted_delta: unadjDelta,
    };
  }
  let recentAdj = 0.0;
  let baseAdj = 0.0;
  for (const s of eligible) {
    const weight = truncInt(s.base_den) / coveredBaseDen;
    recentAdj += weight * Number(s.recent_median);
    baseAdj += weight * Number(s.base_median);
  }
  const recentRounded = roundTo(recentAdj, 4);
  const baseRounded = roundTo(baseAdj, 4);
  const delta = roundTo(recentRounded - baseRounded, 4);
  const pctChange =
    baseRounded !== 0 ? roundTo((100.0 * delta) / baseRounded, 2) : null;
  return {
    covered_baseline_share:
      totalBaseDen > 0 ? roundTo(coveredBaseDen / totalBaseDen, 4) : 0.0,
    strata_used: eligible.map((s) => String(s.task_type)),
    recent_adjusted: recentRounded,
    baseline_adjusted: baseRounded,
    delta,
    pct_change: pctChange,
    unadjusted_delta: unadjDelta,
  };
}

/** Compute a root-cause lift row comparing one group against the overall population. */
export function liftRow(input: LiftRowInput): LiftRowResult {
  const minN = input.minN ?? 10;
  const rate = pct(input.groupN, input.groupDen);
  const overallRate = pct(input.overallN, input.overallDen);
  const deltaPp =
    rate !== null && overallRate !== null
      ? roundTo(rate - overallRate, 2)
      : null;
  const relativeLift =
    rate !== null && overallRate !== null && overallRate > 0
      ? roundTo(rate / overallRate, 2)
      : null;
  return {
    group: input.groupName,
    n: input.groupN,
    den: input.groupDen,
    rate,
    overall_rate: overallRate,
    delta_pp: deltaPp,
    relative_lift: relativeLift,
    wilson_ci: wilsonInterval(input.groupN, input.groupDen),
    low_n: input.groupDen < minN,
  };
}
