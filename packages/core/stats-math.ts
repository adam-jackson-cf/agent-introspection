/**
 * Shared numerical and matrix primitives for `packages/core/stats.ts`.
 *
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

export const EIG_TOL = 1e-12;
export const ZERO_STD_TOL = 1e-12;

// Acklam's rational approximation coefficients for the standard normal inverse CDF
// (maximum relative error < 1.15e-9 over (0, 1)).
const INV_NORM_A = [
  -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
  1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
] as const;

const INV_NORM_B = [
  -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
  6.680131188771972e1, -1.328068155288572e1,
] as const;

const INV_NORM_C = [
  -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
  -2.549732539343734, 4.374664141464968, 2.938163982698783,
] as const;

const INV_NORM_D = [
  7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
  3.754408661907416,
] as const;

const INV_NORM_P_LOW = 0.02425;
const INV_NORM_P_HIGH = 1.0 - INV_NORM_P_LOW;

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const rounded =
    diff === 0.5
      ? floored % 2 === 0
        ? floored
        : floored + 1
      : Math.round(scaled);
  const result = rounded / factor;
  return Object.is(result, -0) ? 0 : result;
}

export function pct(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return roundTo((100.0 * numerator) / denominator, 2);
}

export function finiteOrNull(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return value;
}

export function isClose(a: number, b: number, relTol = 1e-9): boolean {
  return Math.abs(a - b) <= relTol * Math.max(Math.abs(a), Math.abs(b));
}

export function meanOf(values: readonly number[]): number {
  let sum = 0.0;
  for (const val of values) sum += val;
  return sum / values.length;
}

export function sampleStdev(values: readonly number[], mean: number): number {
  if (values.length < 2) return 0.0;
  let sumSq = 0.0;
  for (const val of values) {
    const diff = val - mean;
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq / (values.length - 1));
}

export function medianOf(values: readonly number[]): number {
  const sorted = [...values].toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2.0;
}

function evalTailInvNorm(tailProb: number): number {
  const q = Math.sqrt(-2.0 * Math.log(tailProb));
  const num =
    ((((INV_NORM_C[0] * q + INV_NORM_C[1]) * q + INV_NORM_C[2]) * q +
      INV_NORM_C[3]) *
      q +
      INV_NORM_C[4]) *
      q +
    INV_NORM_C[5];
  const den =
    (((INV_NORM_D[0] * q + INV_NORM_D[1]) * q + INV_NORM_D[2]) * q +
      INV_NORM_D[3]) *
      q +
    1.0;
  return num / den;
}

function evalCentralInvNorm(p: number): number {
  const q = p - 0.5;
  const r = q * q;
  const num =
    (((((INV_NORM_A[0] * r + INV_NORM_A[1]) * r + INV_NORM_A[2]) * r +
      INV_NORM_A[3]) *
      r +
      INV_NORM_A[4]) *
      r +
      INV_NORM_A[5]) *
    q;
  const den =
    ((((INV_NORM_B[0] * r + INV_NORM_B[1]) * r + INV_NORM_B[2]) * r +
      INV_NORM_B[3]) *
      r +
      INV_NORM_B[4]) *
      r +
    1.0;
  return num / den;
}

/** Standard normal inverse CDF matching `statistics.NormalDist().inv_cdf(p)`. */
export function normalInvCdf(p: number): number {
  if (!Number.isFinite(p) || p <= 0.0 || p >= 1.0) {
    throw new RangeError("p must be in (0, 1)");
  }
  if (p < INV_NORM_P_LOW) return evalTailInvNorm(p);
  if (p <= INV_NORM_P_HIGH) return evalCentralInvNorm(p);
  return -evalTailInvNorm(1.0 - p);
}

/** Return `[mean, sampleStdev]` over finite values (`[0, 0]` when empty). */
export function baselineStats(values: readonly number[]): [number, number] {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return [0.0, 0.0];
  const mean = meanOf(clean);
  return [mean, sampleStdev(clean, mean)];
}

/** Return a percentage [0, 100] Wilson score confidence interval. */
export function wilsonInterval(
  successes: number,
  total: number,
  z = 1.96,
): [number | null, number | null] {
  if (total <= 0) return [null, null];
  const clamped = Math.max(0, Math.min(successes, total));
  const p = clamped / total;
  const z2 = z * z;
  const denom = 1.0 + z2 / total;
  const center = (p + z2 / (2.0 * total)) / denom;
  const margin =
    (z / denom) *
    Math.sqrt((p * (1.0 - p)) / total + z2 / (4.0 * total * total));
  const lo = Math.max(0.0, (center - margin) * 100.0);
  const hi = Math.min(100.0, (center + margin) * 100.0);
  return [roundTo(lo, 2), roundTo(hi, 2)];
}

/** Chi-square quantile via exact df=1/2 formulas and Wilson-Hilferty for df>=3. */
export function chi2Ppf(df: number, prob: number): number {
  if (df <= 0.0 || !(prob > 0.0 && prob < 1.0)) {
    throw new RangeError("df must be > 0 and prob in (0, 1)");
  }
  if (isClose(df, 1.0)) {
    const z = normalInvCdf(0.5 + 0.5 * prob);
    return z * z;
  }
  if (isClose(df, 2.0)) {
    return -2.0 * Math.log(1.0 - prob);
  }
  const z = normalInvCdf(prob);
  const h = 2.0 / (9.0 * df);
  const term = 1.0 - h + z * Math.sqrt(h);
  return term > 0.0 ? df * term ** 3 : 0.0;
}

/** Upper quantile of F(df1, df2) using Paulson's cube-root normal approximation. */
export function fPpf(df1: number, df2: number, prob: number): number {
  const effDf2 = df2 <= 6.0 ? 6.0 : df2;
  const z = normalInvCdf(prob);
  const a1 = 2.0 / (9.0 * df1);
  const a2 = 2.0 / (9.0 * effDf2);
  const w1 = 1.0 - a1;
  const w2 = 1.0 - a2;
  const denom = w2 * w2 - a2 * z * z;
  const disc = w1 * w1 * a2 + w2 * w2 * a1 - a1 * a2 * z * z;
  if (denom <= 1e-6 || disc < 0.0) {
    return chi2Ppf(df1, prob) / df1;
  }
  const root = (w1 * w2 + z * Math.sqrt(disc)) / denom;
  return root > 0.0 ? root ** 3 : 0.0;
}

function maxOffDiagonal(
  mat: readonly (readonly number[])[],
): [number, number, number] {
  const dim = mat.length;
  let best = 0.0;
  let pIdx = 0;
  let qIdx = 1;
  for (let i = 0; i < dim; i += 1) {
    const row = mat[i]!;
    for (let j = i + 1; j < dim; j += 1) {
      const mag = Math.abs(row[j]!);
      if (mag > best) {
        best = mag;
        pIdx = i;
        qIdx = j;
      }
    }
  }
  return [best, pIdx, qIdx];
}

function jacobiRotate(
  mat: number[][],
  vecs: number[][],
  p: number,
  q: number,
): void {
  const apq = mat[p]![q]!;
  const tau = (mat[q]![q]! - mat[p]![p]!) / (2.0 * apq);
  const t =
    tau >= 0.0
      ? 1.0 / (tau + Math.hypot(1.0, tau))
      : -1.0 / (-tau + Math.hypot(1.0, tau));
  const cosT = 1.0 / Math.hypot(1.0, t);
  const sinT = t * cosT;
  mat[p]![p] = mat[p]![p]! - t * apq;
  mat[q]![q] = mat[q]![q]! + t * apq;
  mat[p]![q] = 0.0;
  mat[q]![p] = 0.0;
  for (let i = 0; i < mat.length; i += 1) {
    if (i !== p && i !== q) {
      const aip = mat[i]![p]!;
      const aiq = mat[i]![q]!;
      const newP = cosT * aip - sinT * aiq;
      const newQ = sinT * aip + cosT * aiq;
      mat[i]![p] = newP;
      mat[p]![i] = newP;
      mat[i]![q] = newQ;
      mat[q]![i] = newQ;
    }
    const vip = vecs[i]![p]!;
    const viq = vecs[i]![q]!;
    vecs[i]![p] = cosT * vip - sinT * viq;
    vecs[i]![q] = sinT * vip + cosT * viq;
  }
}

/** Symmetric Jacobi eigendecomposition returning eigenvalues desc and column eigenvectors. */
export function jacobiEigen(
  matrix: readonly (readonly number[])[],
): [number[], number[][]] {
  const dim = matrix.length;
  if (dim === 1) {
    return [[Math.max(0.0, matrix[0]![0]!)], [[1.0]]];
  }
  const mat = matrix.map((row) => [...row]);
  const vecs = Array.from({ length: dim }, (_, i) =>
    Array.from({ length: dim }, (_unused, j) => (i === j ? 1.0 : 0.0)),
  );
  const maxIter = 100 * dim * dim;
  for (let iter = 0; iter < maxIter; iter += 1) {
    const [best, p, q] = maxOffDiagonal(mat);
    if (best < EIG_TOL) break;
    jacobiRotate(mat, vecs, p, q);
  }
  const order = Array.from({ length: dim }, (_, idx) => idx).toSorted(
    (a, b) => mat[b]![b]! - mat[a]![a]!,
  );
  const eigenvalues = order.map((idx) => Math.max(0.0, mat[idx]![idx]!));
  const eigenvectors = Array.from({ length: dim }, (_, row) =>
    order.map((idx) => vecs[row]![idx]!),
  );
  return [eigenvalues, eigenvectors];
}

export function sampleCovariance(
  matrix: readonly (readonly number[])[],
): number[][] {
  const dim = matrix[0]!.length;
  const denom = matrix.length - 1;
  const cov = Array.from({ length: dim }, () =>
    Array.from({ length: dim }, () => 0.0),
  );
  for (let i = 0; i < dim; i += 1) {
    for (let j = i; j < dim; j += 1) {
      let sum = 0.0;
      for (const row of matrix) sum += row[i]! * row[j]!;
      const val = sum / denom;
      cov[i]![j] = val;
      cov[j]![i] = val;
    }
  }
  return cov;
}

/** MEWMA T^2 upper control limit calibrated with finite-sample Hotelling F scaling. */
export function mewmaUcl(
  dim: number,
  baselineN: number,
  alphaT2: number,
): number {
  const df2 = Math.max(6.0, baselineN - dim);
  const fCrit = fPpf(dim, df2, 1.0 - alphaT2);
  const hotellingScale =
    ((baselineN + 1.0) * (baselineN - 1.0) * dim) / (baselineN * df2);
  return Math.max(chi2Ppf(dim, 1.0 - alphaT2), hotellingScale * fCrit);
}

/** Jackson-Mudholkar SPE upper control limit with finite-sample predictive scaling. */
export function jacksonMudholkarUcl(
  residualEigenvalues: readonly number[],
  baselineN: number,
  nComponents: number,
  alphaQ: number,
): number {
  if (residualEigenvalues.length === 0) return 0.0;
  const theta1 = residualEigenvalues.reduce((s, ev) => s + ev, 0.0);
  if (theta1 <= EIG_TOL) return 1e-4;
  const theta2 = residualEigenvalues.reduce((s, ev) => s + ev * ev, 0.0);
  const theta3 = residualEigenvalues.reduce((s, ev) => s + ev * ev * ev, 0.0);
  const h0 = Math.max(
    1e-6,
    1.0 - (2.0 * theta1 * theta3) / (3.0 * theta2 * theta2),
  );
  const inner =
    (normalInvCdf(1.0 - alphaQ) * Math.sqrt(2.0 * theta2 * h0 * h0)) / theta1 +
    1.0 +
    (theta2 * h0 * (h0 - 1.0)) / (theta1 * theta1);
  const effResDf = Math.max(1.0, (theta1 * theta1) / theta2);
  const baseUcl =
    inner > 0.0
      ? theta1 * inner ** (1.0 / h0)
      : (theta2 / theta1) * chi2Ppf(effResDf, 1.0 - alphaQ);
  const df2 = Math.max(6.0, baselineN - nComponents - 1);
  const fRatio =
    fPpf(effResDf, df2, 1.0 - alphaQ) /
    (chi2Ppf(effResDf, 1.0 - alphaQ) / effResDf);
  return baseUcl * ((baselineN + 1.0) / baselineN) * Math.max(1.0, fRatio);
}
