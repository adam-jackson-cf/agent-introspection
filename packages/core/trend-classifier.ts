export const TREND_STATES = [
  "improving_resolved",
  "improving_partial",
  "persistent_flat",
  "worsening_emerging",
  "episodic_spike",
  "insufficient_history",
] as const;

export type TrendState = (typeof TREND_STATES)[number];

export const MIN_TREND_TASKS = 20;
export const MIN_TREND_ACTIVE_DAYS = 14;
export const DEFAULT_RECENT_DAYS = 14;
export const DEFAULT_PRIOR_DAYS = 42;

export const MK_ALPHA = 0.05;
export const RATE_MIN_REL_CHANGE = 0.3;
export const RATE_MIN_ABS_CHANGE = 0.05;
export const RATE_RESOLVED_REDUCTION = 0.7;
export const RATE_RESOLVED_NEAR_ZERO_REDUCTION = 0.5;
export const RATE_RESOLVED_NEAR_ZERO_MAX = 0.05;
export const CONTINUOUS_WORSEN_REL = 0.25;
export const CONTINUOUS_IMPROVE_REL = 0.2;
export const CONTINUOUS_RESOLVED_REL = 0.5;
export const SPIKE_MAX_FRACTION = 0.15;
export const SPIKE_MIN_MAX_DAYS = 3;
export const SPIKE_RATE_MULT = 3.0;
export const SPIKE_RATE_ADD = 0.25;
export const SPIKE_RATE_MEDIAN_DRIFT_MAX = 0.08;
export const SPIKE_MAD_SIGMA_MULT = 3.5;

export const PRIORITY_ROUTES: Record<TrendState, string> = {
  improving_resolved: "replicate_lever",
  improving_partial: "monitor_rollout",
  persistent_flat: "active_gap",
  worsening_emerging: "active_gap",
  episodic_spike: "incident_guard",
  insufficient_history: "hold_low_n",
};

export type TrendWindowMode = "calendar" | "active_days";
export type TrendMetricKind = "rate" | "continuous";
export type TrendWeightKind = "auto" | "counts" | "continuous";

export type TrendDailyPoint = {
  date: string;
  tasks?: number | null | undefined;
  numerator?: number | null | undefined;
  count?: number | null | undefined;
  events?: number | null | undefined;
  successes?: number | null | undefined;
  denominator?: number | null | undefined;
  rate?: number | null | undefined;
  value?: number | null | undefined;
  median?: number | null | undefined;
  weight_kind?: string | null | undefined;
};

export type MannKendallResult = {
  s_stat: number;
  z_score: number;
  p_value: number;
  tau: number;
};

export type ClassifyTrendOptions = {
  metricKind?: TrendMetricKind | undefined;
  weightKind?: TrendWeightKind | undefined;
  lowerIsBetter?: boolean | undefined;
  windowMode?: TrendWindowMode | undefined;
  recentDays?: number | undefined;
  priorDays?: number | undefined;
  asOf?: string | null | undefined;
};

export type TrendClassification = {
  trend_state: TrendState;
  priority_route: string;
  window_mode: TrendWindowMode;
  recent_rate: number | null;
  prior_rate: number | null;
  rate_ratio: number | null;
  wilson_overlap: boolean | null;
  slope: number;
  mk_p_value: number;
  active_days: number;
  total_tasks: number;
};

const DAY_MS = 86_400_000;
const SQRT_PI = Math.sqrt(Math.PI);
const TWO_OVER_SQRT_PI = 2.0 / SQRT_PI;
const DEFAULT_WEIGHTED_Z = 1.959963984540054;
const DEFAULT_WILSON_Z = 1.96;

const roundTo = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
};

function erfSeries(x: number): number {
  const x2 = x * x;
  let term = x;
  let sum = x;
  for (let n = 1; n <= 80; n += 1) {
    term *= (2 * x2) / (2 * n + 1);
    sum += term;
    if (Math.abs(term) <= 1e-16 * Math.abs(sum)) break;
  }
  return TWO_OVER_SQRT_PI * Math.exp(-x2) * sum;
}

function erfcContinuedFraction(x: number): number {
  const tiny = 1e-30;
  let f = x;
  let c = x;
  let d = 0.0;
  for (let n = 1; n <= 120; n += 1) {
    const a = 0.5 * n;
    d = x + a * d;
    if (Math.abs(d) < tiny) d = tiny;
    d = 1.0 / d;
    c = x + a / c;
    if (Math.abs(c) < tiny) c = tiny;
    const delta = c * d;
    f *= delta;
    if (Math.abs(delta - 1.0) <= 1e-15) break;
  }
  return Math.exp(-x * x) / (SQRT_PI * f);
}

export function erfc(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 0 : 2;
  if (x === 0) return 1.0;
  if (x < 0) return 2.0 - erfc(-x);
  if (x > 27) return 0.0;
  return x < 2.0 ? 1.0 - erfSeries(x) : erfcContinuedFraction(x);
}

export function wilsonInterval(
  successes: number,
  total: number,
  z = DEFAULT_WILSON_Z,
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

export function weightedRatioInterval(
  pairs: readonly [number, number][],
  z = DEFAULT_WEIGHTED_Z,
): [number | null, number | null] {
  const positive = pairs.filter(([, den]) => den > 0);
  const n = positive.length;
  let totalDen = 0;
  let totalNum = 0;
  for (const [num, den] of positive) {
    totalNum += num;
    totalDen += den;
  }
  if (n < 2 || totalDen <= 0) return [null, null];
  const pHat = Math.max(0, Math.min(1, totalNum / totalDen));
  let ssRes = 0;
  for (const [num, den] of positive) {
    const diff = num - pHat * den;
    ssRes += diff * diff;
  }
  const variance = (n * ssRes) / ((n - 1) * totalDen * totalDen);
  const se = Math.sqrt(Math.max(0, variance));
  return [Math.max(0, pHat - z * se), Math.min(1, pHat + z * se)];
}

function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2.0;
}

function countPairSigns(clean: readonly number[]): number {
  let sStat = 0;
  for (let i = 0; i < clean.length - 1; i += 1) {
    const vi = clean[i]!;
    for (let j = i + 1; j < clean.length; j += 1) {
      const diff = clean[j]! - vi;
      if (diff > 0) sStat += 1;
      else if (diff < 0) sStat -= 1;
    }
  }
  return sStat;
}

function tieVarianceTerm(clean: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const value of clean) counts.set(value, (counts.get(value) ?? 0) + 1);
  let term = 0;
  for (const t of counts.values()) {
    if (t > 1) term += t * (t - 1) * (2 * t + 5);
  }
  return term;
}

export function mannKendallTest(values: readonly number[]): MannKendallResult {
  const clean = values.filter((v) => Number.isFinite(v));
  const n = clean.length;
  if (n < 2) return { s_stat: 0, z_score: 0, p_value: 1, tau: 0 };
  const sStat = countPairSigns(clean);
  const varS = (n * (n - 1) * (2 * n + 5) - tieVarianceTerm(clean)) / 18.0;
  let zScore = 0;
  if (varS > 0 && sStat > 0) zScore = (sStat - 1.0) / Math.sqrt(varS);
  else if (varS > 0 && sStat < 0) zScore = (sStat + 1.0) / Math.sqrt(varS);
  const pValue = erfc(Math.abs(zScore) / Math.SQRT2);
  const tau = sStat / ((n * (n - 1)) / 2.0);
  return {
    s_stat: sStat,
    z_score: roundTo(zScore, 6),
    p_value: roundTo(pValue, 6),
    tau: roundTo(tau, 6),
  };
}

export function theilSenSlope(
  xs: readonly number[],
  ys: readonly number[],
): number {
  if (xs.length !== ys.length)
    throw new Error("xs and ys must have identical length");
  const pairs: [number, number][] = [];
  for (let i = 0; i < xs.length; i += 1) {
    const x = xs[i]!;
    const y = ys[i]!;
    if (Number.isFinite(x) && Number.isFinite(y)) pairs.push([x, y]);
  }
  const slopes: number[] = [];
  for (let i = 0; i < pairs.length - 1; i += 1) {
    const [xi, yi] = pairs[i]!;
    for (let j = i + 1; j < pairs.length; j += 1) {
      const dx = pairs[j]![0] - xi;
      if (Math.abs(dx) > 1e-12) slopes.push((pairs[j]![1] - yi) / dx);
    }
  }
  return slopes.length === 0 ? 0 : roundTo(medianOf(slopes), 8);
}

const finiteNonneg = (value: unknown): number => {
  if (typeof value === "boolean" || value === null || value === undefined)
    return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const isNonIntegerNumber = (value: unknown): boolean => {
  if (typeof value === "boolean" || value === null || value === undefined)
    return false;
  const parsed = Number(value);
  return (
    Number.isFinite(parsed) && Math.abs(parsed - Math.round(parsed)) > 1e-9
  );
};

const pointTasks = (point: TrendDailyPoint): number => {
  if (point.tasks !== undefined && point.tasks !== null)
    return Math.max(0, Math.trunc(Number(point.tasks)));
  if (point.denominator === undefined || point.denominator === null) return 0;
  return Math.max(0, Math.trunc(Number(point.denominator)));
};

const pointIsActive = (point: TrendDailyPoint): boolean => {
  if (finiteNonneg(point.denominator) > 0) return true;
  if (point.tasks !== undefined && point.tasks !== null)
    return pointTasks(point) > 0;
  return false;
};

const pointDate = (point: TrendDailyPoint): string =>
  typeof point.date === "string" && point.date.length >= 10
    ? point.date.slice(0, 10)
    : "";

const parseIsoDayMs = (isoDay: string): number =>
  Date.parse(`${isoDay.slice(0, 10)}T00:00:00.000Z`);

export function selectActiveDayWindows(
  dailyPoints: readonly TrendDailyPoint[],
  recentDays = DEFAULT_RECENT_DAYS,
  priorDays = DEFAULT_PRIOR_DAYS,
): [TrendDailyPoint[], TrendDailyPoint[]] {
  if (recentDays < 1 || priorDays < 1)
    throw new Error("recentDays and priorDays must be >= 1");
  const active = dailyPoints
    .filter((pt) => pointIsActive(pt) && pointDate(pt) !== "")
    .sort((a, b) => pointDate(a).localeCompare(pointDate(b)));
  const recent = active.slice(-recentDays);
  const beforeRecent =
    active.length > recentDays ? active.slice(0, -recentDays) : [];
  const prior = beforeRecent.slice(-priorDays);
  return [recent, prior];
}

export function selectCalendarWindows(
  dailyPoints: readonly TrendDailyPoint[],
  recentDays: number,
  priorDays: number,
  asOf: string | null | undefined,
): [TrendDailyPoint[], TrendDailyPoint[]] {
  const dated = dailyPoints
    .map((pt): [string, TrendDailyPoint] => [pointDate(pt), pt])
    .filter(([day]) => day !== "")
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (dated.length === 0) return [[], []];
  const endMs = parseIsoDayMs(asOf ?? dated[dated.length - 1]![0]);
  const recentStartMs = endMs - (recentDays - 1) * DAY_MS;
  const priorEndMs = recentStartMs - DAY_MS;
  const priorStartMs = priorEndMs - (priorDays - 1) * DAY_MS;
  const recent: TrendDailyPoint[] = [];
  const prior: TrendDailyPoint[] = [];
  for (const [isoDay, pt] of dated) {
    if (!pointIsActive(pt)) continue;
    const dayMs = parseIsoDayMs(isoDay);
    if (dayMs >= recentStartMs && dayMs <= endMs) recent.push(pt);
    else if (dayMs >= priorStartMs && dayMs <= priorEndMs) prior.push(pt);
  }
  return [recent, prior];
}

const NUMERATOR_KEYS = ["numerator", "count", "events", "successes"] as const;

const firstNumeratorField = (point: TrendDailyPoint): number | null => {
  for (const key of NUMERATOR_KEYS) {
    const raw = point[key];
    if (raw !== undefined && raw !== null) return Number(raw);
  }
  return null;
};

function resolveWeightKind(
  points: readonly TrendDailyPoint[],
  weightKind: TrendWeightKind,
): "counts" | "continuous" {
  if (weightKind === "counts" || weightKind === "continuous") return weightKind;
  for (const pt of points) {
    if (String(pt.weight_kind ?? "") === "continuous") return "continuous";
    if (isNonIntegerNumber(pt.denominator)) return "continuous";
    for (const key of NUMERATOR_KEYS) {
      if (isNonIntegerNumber(pt[key])) return "continuous";
    }
  }
  return "counts";
}

function pointRateCounts(point: TrendDailyPoint): [number, number] {
  const rawDen =
    point.denominator !== undefined && point.denominator !== null
      ? Math.trunc(Number(point.denominator))
      : pointTasks(point);
  const den = Math.max(0, rawDen);
  if (den <= 0) return [0, 0];
  const rawNum = firstNumeratorField(point);
  if (rawNum !== null) {
    const num = Math.trunc(rawNum);
    return [Math.max(0, Math.min(num, den)), den];
  }
  if (
    point.rate !== undefined &&
    point.rate !== null &&
    Number.isFinite(Number(point.rate))
  ) {
    const num = Math.round(Number(point.rate) * den);
    return [Math.max(0, Math.min(num, den)), den];
  }
  return [0, den];
}

function pointRateFloats(point: TrendDailyPoint): [number, number] {
  const den = finiteNonneg(point.denominator ?? point.tasks ?? 0);
  if (den <= 0) return [0, 0];
  const rawNum = firstNumeratorField(point);
  if (rawNum !== null) return [Math.min(finiteNonneg(rawNum), den), den];
  if (
    point.rate !== undefined &&
    point.rate !== null &&
    Number.isFinite(Number(point.rate))
  ) {
    const clamped = Math.max(0, Math.min(1, Number(point.rate)));
    return [clamped * den, den];
  }
  return [0, den];
}

const intervalsOverlap = (
  first: readonly [number | null, number | null],
  second: readonly [number | null, number | null],
): boolean | null => {
  const [rLo, rHi] = first;
  const [pLo, pHi] = second;
  if (rLo === null || rHi === null || pLo === null || pHi === null) return null;
  return !(rLo > pHi || pLo > rHi);
};

const firstFiniteField = (
  point: TrendDailyPoint,
  keys: readonly ("value" | "median" | "rate")[],
): number => {
  for (const key of keys) {
    const raw = point[key];
    if (raw !== undefined && raw !== null && Number.isFinite(Number(raw)))
      return Number(raw);
  }
  return 0;
};

function pointMetricValue(
  point: TrendDailyPoint,
  metricKind: TrendMetricKind,
  weightKind: "counts" | "continuous",
): number {
  if (metricKind !== "rate")
    return firstFiniteField(point, ["value", "median", "rate"]);
  if (firstNumeratorField(point) === null)
    return firstFiniteField(point, ["rate"]);
  const [num, den] =
    weightKind === "continuous"
      ? pointRateFloats(point)
      : pointRateCounts(point);
  return den > 0 ? num / den : 0;
}

type WindowSummary = {
  recentRate: number | null;
  priorRate: number | null;
  wilsonOverlap: boolean | null;
};

function rateWindowSummary(
  recent: readonly TrendDailyPoint[],
  prior: readonly TrendDailyPoint[],
  weightKind: "counts" | "continuous",
): WindowSummary {
  const extract =
    weightKind === "continuous" ? pointRateFloats : pointRateCounts;
  const rPairs = recent.map(extract);
  const pPairs = prior.map(extract);
  const rNum = rPairs.reduce((sum, [n]) => sum + n, 0);
  const rDen = rPairs.reduce((sum, [, d]) => sum + d, 0);
  const pNum = pPairs.reduce((sum, [n]) => sum + n, 0);
  const pDen = pPairs.reduce((sum, [, d]) => sum + d, 0);
  if (rDen <= 0 || pDen <= 0)
    return { recentRate: null, priorRate: null, wilsonOverlap: null };
  const overlap =
    weightKind === "continuous"
      ? intervalsOverlap(
          weightedRatioInterval(rPairs),
          weightedRatioInterval(pPairs),
        )
      : intervalsOverlap(
          wilsonInterval(rNum, rDen),
          wilsonInterval(pNum, pDen),
        );
  return {
    recentRate: rNum / rDen,
    priorRate: pNum / pDen,
    wilsonOverlap: overlap,
  };
}

function weightedMean(
  points: readonly TrendDailyPoint[],
  metricKind: TrendMetricKind,
  weightKind: "counts" | "continuous",
): number | null {
  let totalW = 0;
  let weightedSum = 0;
  for (const pt of points) {
    const w = pointTasks(pt);
    totalW += w;
    weightedSum += pointMetricValue(pt, metricKind, weightKind) * w;
  }
  return totalW > 0 ? weightedSum / totalW : null;
}

function windowSummary(
  recent: readonly TrendDailyPoint[],
  prior: readonly TrendDailyPoint[],
  metricKind: TrendMetricKind,
  weightKind: "counts" | "continuous",
): WindowSummary {
  if (recent.length === 0 || prior.length === 0)
    return { recentRate: null, priorRate: null, wilsonOverlap: null };
  if (metricKind === "rate")
    return rateWindowSummary(recent, prior, weightKind);
  return {
    recentRate: weightedMean(recent, metricKind, weightKind),
    priorRate: weightedMean(prior, metricKind, weightKind),
    wilsonOverlap: null,
  };
}

const toBadness = (
  value: number,
  metricKind: TrendMetricKind,
  lowerIsBetter: boolean,
): number => {
  if (lowerIsBetter) return value;
  return metricKind === "rate" ? Math.max(0, 1.0 - value) : -value;
};

function spikeCounts(
  priorBad: readonly number[],
  recentBad: readonly number[],
  metricKind: TrendMetricKind,
): [boolean, number] {
  const allBad = [...priorBad, ...recentBad];
  const activeDays = allBad.length;
  if (
    activeDays < MIN_TREND_ACTIVE_DAYS ||
    priorBad.length === 0 ||
    recentBad.length === 0
  )
    return [false, 0];
  const baseMed = medianOf(allBad);
  const recentMed = medianOf(recentBad);
  const priorMed = medianOf(priorBad);
  const maxSpikeDays = Math.max(
    SPIKE_MIN_MAX_DAYS,
    Math.trunc(SPIKE_MAX_FRACTION * activeDays),
  );
  if (metricKind === "rate") {
    const spikeThresh = Math.max(
      baseMed * SPIKE_RATE_MULT,
      baseMed + SPIKE_RATE_ADD,
    );
    const spikeDays = allBad.filter((v) => v >= spikeThresh).length;
    const recentSpikes = recentBad.filter((v) => v >= spikeThresh).length;
    const isSpike =
      spikeDays >= 1 &&
      spikeDays <= maxSpikeDays &&
      Math.abs(recentMed - priorMed) <= SPIKE_RATE_MEDIAN_DRIFT_MAX;
    return [isSpike, recentSpikes];
  }
  const mad = medianOf(allBad.map((v) => Math.abs(v - baseMed)));
  const madSigma = Math.max(1.4826 * mad, Math.abs(baseMed) * 0.15, 1e-6);
  const spikeThresh = baseMed + SPIKE_MAD_SIGMA_MULT * madSigma;
  const spikeDays = allBad.filter((v) => v >= spikeThresh).length;
  const recentSpikes = recentBad.filter((v) => v >= spikeThresh).length;
  const isSpike =
    spikeDays >= 1 &&
    spikeDays <= maxSpikeDays &&
    Math.abs(recentMed - priorMed) <= madSigma;
  return [isSpike, recentSpikes];
}

const isResolvedRate = (recentBad: number, priorBad: number): boolean => {
  if (priorBad <= 0 || recentBad >= priorBad) return false;
  const reduction = (priorBad - recentBad) / priorBad;
  return (
    reduction >= RATE_RESOLVED_REDUCTION ||
    (reduction >= RATE_RESOLVED_NEAR_ZERO_REDUCTION &&
      recentBad <= RATE_RESOLVED_NEAR_ZERO_MAX)
  );
};

const rateWorseningState = (
  recentBad: number,
  priorBad: number,
  ciSep: boolean,
  mkWorsen: boolean,
): TrendState => {
  const delta = recentBad - priorBad;
  const relWorse =
    priorBad > 0
      ? delta / priorBad
      : recentBad >= RATE_MIN_ABS_CHANGE
        ? 1.0
        : 0.0;
  const largeEnough =
    relWorse >= RATE_MIN_REL_CHANGE && delta >= RATE_MIN_ABS_CHANGE;
  return ciSep || mkWorsen || largeEnough
    ? "worsening_emerging"
    : "persistent_flat";
};

const rateImprovingState = (
  recentBad: number,
  priorBad: number,
  ciSep: boolean,
  mkImprove: boolean,
): TrendState => {
  const absDelta = priorBad - recentBad;
  const reduction = priorBad > 0 ? absDelta / priorBad : 0.0;
  const largeEnough =
    reduction >= RATE_MIN_REL_CHANGE && absDelta >= RATE_MIN_ABS_CHANGE;
  if (!(ciSep || mkImprove || largeEnough)) return "persistent_flat";
  return isResolvedRate(recentBad, priorBad)
    ? "improving_resolved"
    : "improving_partial";
};

function classifyRateState(
  recentBad: number,
  priorBad: number,
  wilsonOverlap: boolean | null,
  mkP: number,
  orientedMkZ: number,
): TrendState {
  const delta = recentBad - priorBad;
  const ciSep = wilsonOverlap === false;
  if (delta > 0)
    return rateWorseningState(
      recentBad,
      priorBad,
      ciSep,
      mkP < MK_ALPHA && orientedMkZ < 0,
    );
  if (delta < 0)
    return rateImprovingState(
      recentBad,
      priorBad,
      ciSep,
      mkP < MK_ALPHA && orientedMkZ > 0,
    );
  return "persistent_flat";
}

const isMkWorsen = (mkP: number, orientedMkZ: number): boolean =>
  mkP < MK_ALPHA && orientedMkZ < 0;

const isMkImprove = (mkP: number, orientedMkZ: number): boolean =>
  mkP < MK_ALPHA && orientedMkZ > 0;

function classifyContinuousState(
  recentBad: number,
  priorBad: number,
  priorRaw: number,
  mkP: number,
  orientedMkZ: number,
): TrendState {
  const delta = recentBad - priorBad;
  const scale = Math.abs(priorRaw) > 1e-9 ? Math.abs(priorRaw) : 1.0;
  const rel = Math.abs(delta) / scale;
  if (
    delta > 0 &&
    (isMkWorsen(mkP, orientedMkZ) || rel >= CONTINUOUS_WORSEN_REL)
  )
    return "worsening_emerging";
  if (
    delta < 0 &&
    (isMkImprove(mkP, orientedMkZ) || rel >= CONTINUOUS_IMPROVE_REL)
  )
    return rel >= CONTINUOUS_RESOLVED_REL
      ? "improving_resolved"
      : "improving_partial";
  return "persistent_flat";
}

function seriesTrendStats(
  orderedPoints: readonly TrendDailyPoint[],
  metricKind: TrendMetricKind,
  weightKind: "counts" | "continuous",
): [number, MannKendallResult] {
  if (orderedPoints.length === 0)
    return [0, { s_stat: 0, z_score: 0, p_value: 1, tau: 0 }];
  const originMs = parseIsoDayMs(pointDate(orderedPoints[0]!));
  const xs = orderedPoints.map(
    (pt) => (parseIsoDayMs(pointDate(pt)) - originMs) / DAY_MS,
  );
  const ys = orderedPoints.map((pt) =>
    pointMetricValue(pt, metricKind, weightKind),
  );
  return [theilSenSlope(xs, ys), mannKendallTest(ys)];
}

type ResolveContext = {
  recentWin: readonly TrendDailyPoint[];
  priorWin: readonly TrendDailyPoint[];
  summary: WindowSummary;
  mk: MannKendallResult;
  metricKind: TrendMetricKind;
  lowerIsBetter: boolean;
  weightKind: "counts" | "continuous";
};

function resolveTrendState(ctx: ResolveContext): TrendState {
  const { recentRate, priorRate, wilsonOverlap } = ctx.summary;
  if (recentRate === null || priorRate === null) return "insufficient_history";
  const priorBadSeries = ctx.priorWin.map((pt) =>
    toBadness(
      pointMetricValue(pt, ctx.metricKind, ctx.weightKind),
      ctx.metricKind,
      ctx.lowerIsBetter,
    ),
  );
  const recentBadSeries = ctx.recentWin.map((pt) =>
    toBadness(
      pointMetricValue(pt, ctx.metricKind, ctx.weightKind),
      ctx.metricKind,
      ctx.lowerIsBetter,
    ),
  );
  const recentBad = toBadness(recentRate, ctx.metricKind, ctx.lowerIsBetter);
  const priorBad = toBadness(priorRate, ctx.metricKind, ctx.lowerIsBetter);
  const orientedZ = ctx.lowerIsBetter ? -ctx.mk.z_score : ctx.mk.z_score;
  const baseState =
    ctx.metricKind === "rate"
      ? classifyRateState(
          recentBad,
          priorBad,
          wilsonOverlap,
          ctx.mk.p_value,
          orientedZ,
        )
      : classifyContinuousState(
          recentBad,
          priorBad,
          priorRate,
          ctx.mk.p_value,
          orientedZ,
        );
  const [isSpike, recentSpikes] = spikeCounts(
    priorBadSeries,
    recentBadSeries,
    ctx.metricKind,
  );
  if (isSpike) {
    const priorOnlyResolved =
      recentSpikes === 0 &&
      (baseState === "improving_resolved" ||
        (ctx.metricKind === "rate" && isResolvedRate(recentBad, priorBad)));
    if (!priorOnlyResolved) return "episodic_spike";
  }
  return baseState;
}

type NormalizedTrendOptions = {
  metricKind: TrendMetricKind;
  weightKind: TrendWeightKind;
  lowerIsBetter: boolean;
  windowMode: TrendWindowMode;
  recentDays: number;
  priorDays: number;
  asOf: string | null | undefined;
};

function normalizeOptions(
  options: ClassifyTrendOptions,
): NormalizedTrendOptions {
  const recentDays = options.recentDays ?? DEFAULT_RECENT_DAYS;
  const priorDays = options.priorDays ?? DEFAULT_PRIOR_DAYS;
  if (recentDays < 1 || priorDays < 1)
    throw new Error("recentDays and priorDays must be >= 1");
  return {
    metricKind: options.metricKind ?? "rate",
    weightKind: options.weightKind ?? "auto",
    lowerIsBetter: options.lowerIsBetter ?? true,
    windowMode: options.windowMode ?? "calendar",
    recentDays,
    priorDays,
    asOf: options.asOf,
  };
}

const computeRateRatio = (
  recentRate: number | null,
  priorRate: number | null,
): number | null =>
  recentRate !== null && priorRate !== null && priorRate > 0
    ? roundTo(recentRate / priorRate, 4)
    : null;

const roundNullable = (value: number | null, digits: number): number | null =>
  value !== null ? roundTo(value, digits) : null;

export function classifyTrend(
  dailyPoints: readonly TrendDailyPoint[],
  options: ClassifyTrendOptions = {},
): TrendClassification {
  const opts = normalizeOptions(options);
  const [recentWin, priorWin] =
    opts.windowMode === "active_days"
      ? selectActiveDayWindows(dailyPoints, opts.recentDays, opts.priorDays)
      : selectCalendarWindows(
          dailyPoints,
          opts.recentDays,
          opts.priorDays,
          opts.asOf,
        );
  return classifyWindowedTrend(recentWin, priorWin, opts);
}

export function classifyTrendWindows(
  recentWin: readonly TrendDailyPoint[],
  priorWin: readonly TrendDailyPoint[],
  options: ClassifyTrendOptions = {},
): TrendClassification {
  return classifyWindowedTrend(recentWin, priorWin, normalizeOptions(options));
}

function classifyWindowedTrend(
  recentWin: readonly TrendDailyPoint[],
  priorWin: readonly TrendDailyPoint[],
  opts: NormalizedTrendOptions,
): TrendClassification {
  const ordered = [...priorWin, ...recentWin];
  const activeDays = ordered.length;
  const totalTasks = ordered.reduce((sum, pt) => sum + pointTasks(pt), 0);
  const resolvedWeight =
    opts.metricKind === "rate"
      ? resolveWeightKind(ordered, opts.weightKind)
      : "counts";
  const summary = windowSummary(
    recentWin,
    priorWin,
    opts.metricKind,
    resolvedWeight,
  );
  const [slope, mk] = seriesTrendStats(
    ordered,
    opts.metricKind,
    resolvedWeight,
  );
  const state: TrendState =
    totalTasks < MIN_TREND_TASKS || activeDays < MIN_TREND_ACTIVE_DAYS
      ? "insufficient_history"
      : resolveTrendState({
          recentWin,
          priorWin,
          summary,
          mk,
          metricKind: opts.metricKind,
          lowerIsBetter: opts.lowerIsBetter,
          weightKind: resolvedWeight,
        });

  return {
    trend_state: state,
    priority_route: PRIORITY_ROUTES[state],
    window_mode: opts.windowMode,
    recent_rate: roundNullable(summary.recentRate, 6),
    prior_rate: roundNullable(summary.priorRate, 6),
    rate_ratio: computeRateRatio(summary.recentRate, summary.priorRate),
    wilson_overlap: summary.wilsonOverlap,
    slope,
    mk_p_value: mk.p_value,
    active_days: activeDays,
    total_tasks: totalTasks,
  };
}
