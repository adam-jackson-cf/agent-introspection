/**
 * Univariate drift detectors (CUSUM, EWMA) and Stop-hook side-channel
 * confounder check ported from `src/agent_introspection/foundation/stats.py`.
 *
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

import {
  ZERO_STD_TOL,
  baselineStats,
  meanOf,
  medianOf,
  roundTo,
} from "./stats-math";

const RULE_OF_THREE = 3.0;

export interface ConstantFeatureShift {
  feature_index: number;
  baseline_value: number;
  departures: number;
  first_departure_index: number;
}

export type DriftDirection = "up" | "down" | "none";

export interface CusumOptions {
  readonly baselineMean: number;
  readonly baselineStd: number;
  readonly kSigma?: number | undefined;
  readonly hSigma?: number | undefined;
}

export interface CusumResult {
  triggered: boolean;
  direction: DriftDirection;
  first_trigger_day: string | null;
  peak_day: string | null;
  peak_stat: number;
  threshold: number;
}

export interface EwmaOptions {
  readonly baselineMean: number;
  readonly baselineStd: number;
  readonly lam?: number | undefined;
  readonly lSigma?: number | undefined;
}

export interface EwmaResult {
  triggered: boolean;
  direction: DriftDirection;
  latest_z: number | null;
  ucl: number | null;
  lcl: number | null;
  first_trigger_day: string | null;
}

export interface StopHookSideChannelResult {
  status: "ok" | "insufficient_data";
  shifted: boolean;
  direction: DriftDirection;
  may_confound_model_latency: boolean;
  baseline_n: number;
  observed_n: number;
  baseline_median_ms: number | null;
  observed_median_ms: number | null;
  delta_ms: number | null;
  ratio: number | null;
  z_score: number | null;
}

interface CusumState {
  sPos: number;
  sNeg: number;
  firstTriggerDay: string | null;
  peakDay: string | null;
  peakStat: number;
  peakDir: DriftDirection;
}

function updateCusumState(
  state: CusumState,
  day: string,
  z: number,
  kSigma: number,
  hSigma: number,
): void {
  state.sPos = Math.max(0.0, state.sPos + z - kSigma);
  state.sNeg = Math.max(0.0, state.sNeg - z - kSigma);
  if (
    state.firstTriggerDay === null &&
    (state.sPos >= hSigma || state.sNeg >= hSigma)
  ) {
    state.firstTriggerDay = day;
  }
  const current = state.sPos >= state.sNeg ? state.sPos : state.sNeg;
  if (current > state.peakStat) {
    state.peakStat = current;
    state.peakDay = day;
    state.peakDir = state.sPos >= state.sNeg ? "up" : "down";
  }
}

/** Two-sided tabular CUSUM step-change detector over ordered `[day, value]` points. */
export function cusumDetect(
  series: readonly (readonly [string, number])[],
  options: CusumOptions,
): CusumResult {
  const { baselineMean, baselineStd } = options;
  const kSigma = options.kSigma ?? 0.5;
  const hSigma = options.hSigma ?? 4.0;
  if (
    series.length === 0 ||
    !Number.isFinite(baselineStd) ||
    baselineStd <= 0
  ) {
    return {
      triggered: false,
      direction: "none",
      first_trigger_day: null,
      peak_day: null,
      peak_stat: 0.0,
      threshold: baselineStd <= 0 ? 0.0 : roundTo(hSigma, 3),
    };
  }
  const state: CusumState = {
    sPos: 0.0,
    sNeg: 0.0,
    firstTriggerDay: null,
    peakDay: null,
    peakStat: 0.0,
    peakDir: "none",
  };
  for (const [day, raw] of series) {
    if (!Number.isFinite(raw)) continue;
    const z = (raw - baselineMean) / baselineStd;
    updateCusumState(state, day, z, kSigma, hSigma);
  }
  const triggered = state.firstTriggerDay !== null;
  return {
    triggered,
    direction: triggered ? state.peakDir : "none",
    first_trigger_day: state.firstTriggerDay,
    peak_day: state.peakDay,
    peak_stat: roundTo(state.peakStat, 3),
    threshold: roundTo(hSigma, 3),
  };
}

function ewmaLatest(
  valid: readonly (readonly [string, number])[],
  baselineMean: number,
  lam: number,
): number | null {
  if (valid.length === 0) return null;
  let z = baselineMean;
  for (const [, value] of valid) {
    z = lam * value + (1.0 - lam) * z;
  }
  return roundTo(z, 4);
}

interface EwmaLoopParams {
  readonly baselineMean: number;
  readonly baselineStd: number;
  readonly lam: number;
  readonly lSigma: number;
}

function runEwmaChart(
  valid: readonly (readonly [string, number])[],
  params: EwmaLoopParams,
): EwmaResult {
  const { baselineMean, baselineStd, lam, lSigma } = params;
  let z = baselineMean;
  let firstTriggerDay: string | null = null;
  let triggerDir: DriftDirection = "none";
  let ucl = baselineMean;
  let lcl = baselineMean;
  const scale = lam / (2.0 - lam);
  for (let idx = 0; idx < valid.length; idx += 1) {
    const step = idx + 1;
    const [day, value] = valid[idx]!;
    z = lam * value + (1.0 - lam) * z;
    const half =
      lSigma *
      baselineStd *
      Math.sqrt(scale * (1.0 - (1.0 - lam) ** (2 * step)));
    ucl = baselineMean + half;
    lcl = baselineMean - half;
    if (z > ucl || z < lcl) {
      if (firstTriggerDay === null) firstTriggerDay = day;
      triggerDir = z > ucl ? "up" : "down";
    }
  }
  const triggered = firstTriggerDay !== null;
  const direction: DriftDirection =
    z > ucl ? "up" : z < lcl ? "down" : triggered ? triggerDir : "none";
  return {
    triggered,
    direction,
    latest_z: roundTo(z, 4),
    ucl: roundTo(ucl, 4),
    lcl: roundTo(lcl, 4),
    first_trigger_day: firstTriggerDay,
  };
}

/** EWMA control chart with exact time-varying control limits. */
export function ewmaDetect(
  series: readonly (readonly [string, number])[],
  options: EwmaOptions,
): EwmaResult {
  const { baselineMean, baselineStd } = options;
  const lam = options.lam ?? 0.2;
  const lSigma = options.lSigma ?? 2.7;
  if (!(lam > 0.0 && lam <= 1.0)) {
    throw new RangeError("lam must be in (0, 1]");
  }
  const valid = series.filter(([, value]) => Number.isFinite(value));
  if (valid.length === 0 || !Number.isFinite(baselineStd) || baselineStd <= 0) {
    const bound = valid.length > 0 ? roundTo(baselineMean, 4) : null;
    return {
      triggered: false,
      direction: "none",
      latest_z: ewmaLatest(valid, baselineMean, lam),
      ucl: bound,
      lcl: bound,
      first_trigger_day: null,
    };
  }
  return runEwmaChart(valid, { baselineMean, baselineStd, lam, lSigma });
}

function isStatisticallySignificantShift(
  deltaMs: number,
  baseStd: number,
  zScore: number | null,
): boolean {
  if (zScore !== null && Math.abs(zScore) >= 2.0) return true;
  return baseStd <= 0.0 && Math.abs(deltaMs) >= 50.0;
}

function isRelShiftUp(
  ratio: number | null,
  baseMed: number,
  obsMed: number,
): boolean {
  return (
    (ratio !== null && ratio >= 1.25) || (baseMed <= 0.0 && obsMed >= 50.0)
  );
}

function hookShiftDirection(
  baseMed: number,
  obsMed: number,
  baseStd: number,
  zScore: number | null,
): DriftDirection {
  const deltaMs = obsMed - baseMed;
  if (!isStatisticallySignificantShift(deltaMs, baseStd, zScore)) {
    return "none";
  }
  const ratio = baseMed > 0.0 ? obsMed / baseMed : null;
  if (deltaMs >= 50.0 && isRelShiftUp(ratio, baseMed, obsMed)) return "up";
  if (deltaMs <= -50.0 && ratio !== null && ratio <= 0.8) return "down";
  return "none";
}

/** Detect Rule-of-Three departures on baseline-constant columns. */
export function constantFeatureShifts(
  baseline: readonly (readonly number[])[],
  observed: readonly (readonly number[])[],
  activeCols: readonly number[],
): ConstantFeatureShift[] {
  if (observed.length === 0) return [];
  const active = new Set(activeCols);
  const rateBound = RULE_OF_THREE / baseline.length;
  const shifts: ConstantFeatureShift[] = [];
  for (let col = 0; col < baseline[0]!.length; col += 1) {
    if (active.has(col)) continue;
    const constant = baseline[0]![col]!;
    const tol = ZERO_STD_TOL * Math.max(1.0, Math.abs(constant));
    const deps: number[] = [];
    for (let idx = 0; idx < observed.length; idx += 1) {
      if (Math.abs(observed[idx]![col]! - constant) > tol) deps.push(idx);
    }
    if (deps.length >= 2 && deps.length / observed.length > rateBound) {
      shifts.push({
        feature_index: col,
        baseline_value: roundTo(constant, 6),
        departures: deps.length,
        first_departure_index: deps[0]!,
      });
    }
  }
  return shifts;
}

/** Flag concurrent Stop-hook latency shifts to avoid misattribution to model latency. */
export function stopHookSideChannel(
  baselineMs: readonly number[],
  observedMs: readonly number[],
): StopHookSideChannelResult {
  const base = baselineMs.filter((v) => Number.isFinite(v) && v >= 0.0);
  const obs = observedMs.filter((v) => Number.isFinite(v) && v >= 0.0);
  if (base.length < 3 || obs.length < 3) {
    return {
      status: "insufficient_data",
      shifted: false,
      direction: "none",
      may_confound_model_latency: false,
      baseline_n: base.length,
      observed_n: obs.length,
      baseline_median_ms: base.length > 0 ? roundTo(medianOf(base), 2) : null,
      observed_median_ms: obs.length > 0 ? roundTo(medianOf(obs), 2) : null,
      delta_ms: null,
      ratio: null,
      z_score: null,
    };
  }
  const baseMed = medianOf(base);
  const obsMed = medianOf(obs);
  const deltaMs = obsMed - baseMed;
  const ratio = baseMed > 0.0 ? obsMed / baseMed : null;
  const [baseMean, baseStd] = baselineStats(base);
  const se = baseStd > 0.0 ? baseStd / Math.sqrt(obs.length) : 0.0;
  const zScore = se > 0.0 ? (meanOf(obs) - baseMean) / se : null;
  const direction = hookShiftDirection(baseMed, obsMed, baseStd, zScore);
  return {
    status: "ok",
    shifted: direction !== "none",
    direction,
    may_confound_model_latency: direction === "up",
    baseline_n: base.length,
    observed_n: obs.length,
    baseline_median_ms: roundTo(baseMed, 2),
    observed_median_ms: roundTo(obsMed, 2),
    delta_ms: roundTo(deltaMs, 2),
    ratio: ratio !== null ? roundTo(ratio, 4) : null,
    z_score: zScore !== null ? roundTo(zScore, 4) : null,
  };
}
