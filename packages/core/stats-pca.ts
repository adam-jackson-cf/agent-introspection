/**
 * Multivariate PCA Q-statistic (SPE) + MEWMA T^2 drift detector ported from
 * `src/agent_introspection/foundation/stats.py`.
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

import {
  constantFeatureShifts,
  type ConstantFeatureShift,
} from "./stats-drift";
import * as m from "./stats-math";

export type { ConstantFeatureShift } from "./stats-drift";

const RIDGE_FLOOR = 1e-2;
const MIN_ALERT_HORIZON = 10;
const MIN_STEP_ALPHA = 1e-9;

export interface PcaQMeWmaOptions {
  readonly lam?: number | undefined;
  readonly varianceExplained?: number | undefined;
  readonly alpha?: number | undefined;
  readonly minBaseline?: number | undefined;
}

export interface PcaQMeWmaResult {
  status: "ok" | "insufficient_baseline" | "insufficient_observations";
  q_values: number[];
  t2_values: number[];
  q_alerts: boolean[];
  t2_alerts: boolean[];
  q_ucl: number | null;
  t2_ucl: number | null;
  n_components: number;
  triggered: boolean;
  first_alert_index: number | null;
  dominant_feature_indices: number[];
  constant_feature_shifts: ConstantFeatureShift[];
}

interface PcaMewmaModel {
  readonly eigenvectors: number[][];
  readonly invEigenvalues: number[];
  readonly nComponents: number;
  readonly lam: number;
  readonly qUcl: number;
  readonly t2Ucl: number;
  readonly activeCols: number[];
}

function cleanRows(
  rows: readonly (readonly number[])[],
  width: number,
): number[][] {
  const cleaned: number[][] = [];
  for (const row of rows) {
    if (row.length !== width) continue;
    const vals = row.map((v) => Number(v));
    if (vals.every((v) => Number.isFinite(v))) cleaned.push(vals);
  }
  return cleaned;
}

function standardizeFolds(
  baseline: readonly (readonly number[])[],
  observed: readonly (readonly number[])[],
): [number[], number[][], number[][]] {
  const activeCols: number[] = [];
  const means: number[] = [];
  const stds: number[] = [];
  for (let col = 0; col < baseline[0]!.length; col += 1) {
    const colVals = baseline.map((row) => row[col]!);
    const mu = m.meanOf(colVals);
    const sd = m.sampleStdev(colVals, mu);
    if (sd > m.ZERO_STD_TOL) {
      activeCols.push(col);
      means.push(mu);
      stds.push(sd);
    }
  }
  const scale = (row: readonly number[]): number[] =>
    activeCols.map((col, idx) => (row[col]! - means[idx]!) / stds[idx]!);
  return [activeCols, baseline.map(scale), observed.map(scale)];
}

function selectPcCount(
  eigenvalues: readonly number[],
  varianceExplained: number,
): number {
  const dim = eigenvalues.length;
  const total = eigenvalues.reduce((sum, v) => sum + v, 0.0);
  if (dim <= 1 || total <= m.EIG_TOL) return 1;
  let cumulative = 0.0;
  let chosen = 0;
  for (const val of eigenvalues) {
    cumulative += val;
    chosen += 1;
    if (cumulative / total >= varianceExplained) break;
  }
  return Math.min(chosen, dim - 1);
}

function insufficientPcaResult(): PcaQMeWmaResult {
  return {
    status: "insufficient_baseline",
    q_values: [],
    t2_values: [],
    q_alerts: [],
    t2_alerts: [],
    q_ucl: null,
    t2_ucl: null,
    n_components: 0,
    triggered: false,
    first_alert_index: null,
    dominant_feature_indices: [],
    constant_feature_shifts: [],
  };
}

function mergeConstantShifts(
  result: PcaQMeWmaResult,
  shifts: ConstantFeatureShift[],
): PcaQMeWmaResult {
  result.constant_feature_shifts = shifts;
  if (shifts.length === 0) return result;
  const firstShift = Math.min(...shifts.map((s) => s.first_departure_index));
  result.first_alert_index =
    result.first_alert_index === null
      ? firstShift
      : Math.min(result.first_alert_index, firstShift);
  const shiftCols = shifts.map((s) => s.feature_index);
  const shiftSet = new Set(shiftCols);
  result.dominant_feature_indices = [
    ...shiftCols,
    ...result.dominant_feature_indices.filter((col) => !shiftSet.has(col)),
  ].slice(0, 3);
  result.triggered = true;
  if (result.status === "insufficient_baseline") result.status = "ok";
  return result;
}

function dotColumn(
  mat: readonly (readonly number[])[],
  vec: readonly number[],
  col: number,
): number {
  let acc = 0.0;
  for (let row = 0; row < vec.length; row += 1)
    acc += mat[row]![col]! * vec[row]!;
  return acc;
}

function stepResidual(
  x: readonly number[],
  eigenvectors: readonly (readonly number[])[],
  nComponents: number,
): [number, number[]] {
  const scores = Array.from({ length: nComponents }, (_, c) =>
    dotColumn(eigenvectors, x, c),
  );
  const residual: number[] = [];
  let qVal = 0.0;
  for (let row = 0; row < x.length; row += 1) {
    let xHat = 0.0;
    for (let col = 0; col < nComponents; col += 1)
      xHat += eigenvectors[row]![col]! * scores[col]!;
    const diff = x[row]! - xHat;
    residual.push(diff);
    qVal += diff * diff;
  }
  return [qVal, residual];
}

function stepMewmaT2(
  zVec: readonly number[],
  model: PcaMewmaModel,
  step: number,
): number {
  const covScale =
    (model.lam / (2.0 - model.lam)) * (1.0 - (1.0 - model.lam) ** (2 * step));
  let weightedSum = 0.0;
  for (let col = 0; col < zVec.length; col += 1) {
    const proj = dotColumn(model.eigenvectors, zVec, col);
    weightedSum += proj * proj * model.invEigenvalues[col]!;
  }
  return weightedSum / covScale;
}

function addNormalizedSquares(contrib: number[], vec: readonly number[]): void {
  const total = vec.reduce((sum, val) => sum + val * val, 0.0);
  if (total <= m.EIG_TOL) return;
  for (let idx = 0; idx < vec.length; idx += 1) {
    contrib[idx] = contrib[idx]! + (vec[idx]! * vec[idx]!) / total;
  }
}

function rankDominantFeatures(
  contrib: readonly number[],
  activeCols: readonly number[],
  triggered: boolean,
): number[] {
  if (!triggered) return [];
  const total = contrib.reduce((sum, score) => sum + score, 0.0);
  if (total <= m.EIG_TOL) return [];
  const ranked = contrib
    .map((score, idx): [number, number] => [score / total, activeCols[idx]!])
    .toSorted((a, b) => b[0] - a[0] || a[1] - b[1]);
  const selected = ranked
    .filter(([share]) => share >= 0.15)
    .slice(0, 3)
    .map(([, col]) => col);
  return selected.length > 0 ? selected : [ranked[0]![1]];
}

function scoreObserved(
  zObs: readonly (readonly number[])[],
  model: PcaMewmaModel,
): PcaQMeWmaResult {
  const dim = model.activeCols.length;
  const qValues: number[] = [];
  const t2Values: number[] = [];
  const qAlerts: boolean[] = [];
  const t2Alerts: boolean[] = [];
  const zeroVec = (): number[] => Array.from({ length: dim }, () => 0.0);
  let zVec = zeroVec();
  const contrib = zeroVec();
  let firstAlertIndex: number | null = null;
  const hasResidual = dim > model.nComponents;
  for (let idx = 0; idx < zObs.length; idx += 1) {
    const x = zObs[idx]!;
    const [qVal, residual] = hasResidual
      ? stepResidual(x, model.eigenvectors, model.nComponents)
      : [0.0, zeroVec()];
    zVec = zVec.map((prev, j) => model.lam * x[j]! + (1.0 - model.lam) * prev);
    const t2Val = stepMewmaT2(zVec, model, idx + 1);
    const qa = hasResidual && qVal > model.qUcl;
    const ta = t2Val > model.t2Ucl;
    qValues.push(m.roundTo(qVal, 6));
    t2Values.push(m.roundTo(t2Val, 6));
    qAlerts.push(qa);
    t2Alerts.push(ta);
    if (qa || ta) {
      if (firstAlertIndex === null) firstAlertIndex = idx;
      if (qa) addNormalizedSquares(contrib, residual);
      if (ta) addNormalizedSquares(contrib, zVec);
    }
  }
  const triggered = firstAlertIndex !== null;
  return {
    status: "ok",
    q_values: qValues,
    t2_values: t2Values,
    q_alerts: qAlerts,
    t2_alerts: t2Alerts,
    q_ucl: m.roundTo(model.qUcl, 6),
    t2_ucl: m.roundTo(model.t2Ucl, 6),
    n_components: model.nComponents,
    triggered,
    first_alert_index: firstAlertIndex,
    dominant_feature_indices: rankDominantFeatures(
      contrib,
      model.activeCols,
      triggered,
    ),
    constant_feature_shifts: [],
  };
}

function assertOpenUnit(val: number, maxIncl: boolean, msg: string): void {
  const ok = maxIncl ? val > 0.0 && val <= 1.0 : val > 0.0 && val < 1.0;
  if (!ok) throw new RangeError(msg);
}

function validatePcaOptions(options: PcaQMeWmaOptions) {
  const lam = options.lam ?? 0.25;
  const varianceExplained = options.varianceExplained ?? 0.85;
  const alpha = options.alpha ?? 0.01;
  const minBaseline = options.minBaseline ?? 10;
  assertOpenUnit(lam, true, "lam must be in (0, 1]");
  assertOpenUnit(
    varianceExplained,
    true,
    "variance_explained must be in (0, 1]",
  );
  assertOpenUnit(alpha, false, "alpha must be in (0, 1)");
  if (minBaseline < 2) throw new RangeError("min_baseline must be >= 2");
  return { lam, varianceExplained, alpha, minBaseline };
}

function fitPcaMewmaModel(
  zBase: readonly (readonly number[])[],
  activeCols: number[],
  opts: ReturnType<typeof validatePcaOptions>,
  obsCount: number,
): PcaMewmaModel {
  const alphaStep = Math.max(
    MIN_STEP_ALPHA,
    opts.alpha / (2 * Math.max(MIN_ALERT_HORIZON, obsCount)),
  );
  const [eigenvalues, eigenvectors] = m.jacobiEigen(m.sampleCovariance(zBase));
  const nComponents = selectPcCount(eigenvalues, opts.varianceExplained);
  const qUcl = m.jacksonMudholkarUcl(
    eigenvalues.slice(nComponents),
    zBase.length,
    nComponents,
    alphaStep,
  );
  const t2Ucl = m.mewmaUcl(activeCols.length, zBase.length, alphaStep);
  const ridge = Math.max(
    RIDGE_FLOOR,
    activeCols.length / (zBase.length * zBase.length),
  );
  return {
    eigenvectors,
    invEigenvalues: eigenvalues.map((ev) => 1.0 / Math.max(ev, ridge)),
    nComponents,
    lam: opts.lam,
    qUcl,
    t2Ucl,
    activeCols,
  };
}

/** Multivariate drift detector combining PCA Q-statistic (SPE) and MEWMA T^2 charts. */
export function pcaQMeWmaDetect(
  baselineRows: readonly (readonly number[])[],
  observedRows: readonly (readonly number[])[],
  options: PcaQMeWmaOptions = {},
): PcaQMeWmaResult {
  const opts = validatePcaOptions(options);
  if (baselineRows.length === 0 || baselineRows[0]!.length === 0)
    return insufficientPcaResult();
  const cleanBase = cleanRows(baselineRows, baselineRows[0]!.length);
  if (cleanBase.length < opts.minBaseline) return insufficientPcaResult();
  const cleanObs = cleanRows(observedRows, baselineRows[0]!.length);
  const [activeCols, zBase, zObs] = standardizeFolds(cleanBase, cleanObs);
  const shifts = constantFeatureShifts(cleanBase, cleanObs, activeCols);
  if (activeCols.length === 0)
    return mergeConstantShifts(insufficientPcaResult(), shifts);
  const model = fitPcaMewmaModel(zBase, activeCols, opts, cleanObs.length);
  const result = scoreObserved(zObs, model);
  if (cleanObs.length === 0) result.status = "insufficient_observations";
  return mergeConstantShifts(result, shifts);
}
