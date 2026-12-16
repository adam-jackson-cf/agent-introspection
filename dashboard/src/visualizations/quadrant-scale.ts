export type Domain = {
  min: number;
  max: number;
};

export type PlotBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type QuadrantAxisSpec = {
  label: string;
  min?: number | undefined;
  max?: number | undefined;
  lowerRight?: boolean | undefined;
  higherUp?: boolean | undefined;
  format: (v: number) => string;
  readoutFormat?: ((v: number) => string) | undefined;
};

export function medianOf(values: number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return 0;
  const sorted = finite.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function niceCeiling(maxVal: number, floor = 1): number {
  const safe = Number.isFinite(maxVal) ? maxVal : floor;
  const raw = Math.max(floor, safe * 1.12);
  if (raw <= 5) return Math.ceil(raw);
  if (raw <= 25) return Math.ceil(raw / 5) * 5;
  if (raw <= 100) return Math.ceil(raw / 10) * 10;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return Math.ceil(raw / (pow / 2)) * (pow / 2);
}

export function mapCoord(
  val: number,
  domainMin: number,
  domainMax: number,
  rangeStart: number,
  rangeEnd: number,
): number {
  const span = Math.max(1e-9, domainMax - domainMin);
  const safeVal = Number.isFinite(val) ? val : domainMin;
  const clamped = Math.max(domainMin, Math.min(domainMax, safeVal));
  const t = (clamped - domainMin) / span;
  return rangeStart + t * (rangeEnd - rangeStart);
}

export function coordToDomainValue(
  px: number,
  rangeStart: number,
  rangeEnd: number,
  domain: Domain,
): number {
  const rSpan = rangeEnd - rangeStart;
  if (Math.abs(rSpan) < 1e-6) return domain.min;
  const t = Math.max(0, Math.min(1, (px - rangeStart) / rSpan));
  return domain.min + t * (domain.max - domain.min);
}

export function resolveDomain(
  values: number[],
  spec: QuadrantAxisSpec,
): Domain {
  const finite = values.filter((v) => Number.isFinite(v));
  const dataMin = finite.length > 0 ? Math.min(...finite) : 0;
  const dataMax = finite.length > 0 ? Math.max(...finite) : 10;
  const min = spec.min ?? Math.min(0, dataMin);
  const max =
    spec.max ?? niceCeiling(Math.max(dataMax, min + 1), Math.max(1, min + 1));
  return { min, max: Math.max(max, min + 1e-6) };
}

function findInlierEndIndex(
  sorted: readonly number[],
  startIdx: number,
  p75: number,
  minVal: number,
  span: number,
): number {
  let idx = startIdx;
  while (idx + 1 < sorted.length) {
    const cur = sorted[idx]!;
    const next = sorted[idx + 1]!;
    const withinSpan = next < minVal + span * 0.38;
    const stepCap = Math.max((cur - minVal) * 3.5, (p75 - minVal) * 6);
    if (!withinSpan || next - minVal > stepCap) break;
    idx += 1;
  }
  return idx;
}

export function detectOutlierFocusDomain(
  values: number[],
  spec: QuadrantAxisSpec,
  fullDomain: Domain,
): { domain: Domain; clippedCount: number; hasOutliers: boolean } {
  const noOutliers = {
    domain: fullDomain,
    clippedCount: 0,
    hasOutliers: false,
  };
  const finite = values.filter((v) => Number.isFinite(v));
  const span = fullDomain.max - fullDomain.min;
  if (finite.length < 4 || spec.max !== undefined || span <= 0) {
    return noOutliers;
  }
  const sorted = finite.toSorted((a, b) => a - b);
  const n = sorted.length;
  const p75 = sorted[Math.floor((n - 1) * 0.75)]!;
  const idx85 = Math.floor((n - 1) * 0.85);
  if (sorted[idx85]! >= fullDomain.min + span * 0.32) return noOutliers;

  const inlierIdx = findInlierEndIndex(
    sorted,
    idx85,
    p75,
    fullDomain.min,
    span,
  );
  const inlierMax = sorted[inlierIdx]!;
  if (inlierMax <= fullDomain.min) return noOutliers;

  const focusedMax = niceCeiling(inlierMax, Math.max(1, fullDomain.min + 1));
  const clippedCount = sorted.filter((v) => v > focusedMax).length;
  const maxAllowedClipped = Math.max(1, Math.floor(n * 0.25));
  if (
    focusedMax <= fullDomain.max * 0.5 &&
    clippedCount >= 1 &&
    clippedCount <= maxAllowedClipped
  ) {
    return {
      domain: { min: fullDomain.min, max: focusedMax },
      clippedCount,
      hasOutliers: true,
    };
  }
  return noOutliers;
}

export function zoomDomain(
  base: Domain,
  full: Domain,
  factor: number,
  anchor: number,
): Domain {
  const safeFactor = Math.max(1, factor);
  if (safeFactor <= 1.001) return base;
  const baseSpan = Math.max(1e-6, base.max - base.min);
  const targetSpan = Math.max(baseSpan / safeFactor, 1e-4);
  const clampedAnchor = Math.max(full.min, Math.min(full.max, anchor));
  let min = clampedAnchor - targetSpan / 2;
  let max = clampedAnchor + targetSpan / 2;
  if (min < full.min) {
    min = full.min;
    max = Math.min(full.max, min + targetSpan);
  }
  if (max > full.max) {
    max = full.max;
    min = Math.max(full.min, max - targetSpan);
  }
  return { min, max: Math.max(max, min + 1e-6) };
}

export type AxisTickLayout = {
  xLeft: string;
  xRight: string;
  xMedText: string | null;
  xMedX: number;
  yTop: string;
  yBot: string;
  yMedText: string | null;
  yMedY: number;
};

type AxisTickLayoutOpts = {
  xAxis: QuadrantAxisSpec;
  yAxis: QuadrantAxisSpec;
  xDomain: Domain;
  yDomain: Domain;
  xMed: number;
  yMed: number;
  medX: number;
  medY: number;
  medXInView: boolean;
  medYInView: boolean;
  bounds: PlotBounds;
};

function resolveXAxisTicks(opts: AxisTickLayoutOpts) {
  const { xAxis, xDomain, xMed, medX, medXInView, bounds } = opts;
  const xLeft = xAxis.format(xAxis.lowerRight ? xDomain.max : xDomain.min);
  const xRight = xAxis.format(xAxis.lowerRight ? xDomain.min : xDomain.max);
  const formattedMed = xAxis.format(xMed);
  const rawXMed = `Med ${formattedMed}`;
  const medHalfW = (rawXMed.length * 7.2) / 2;
  const xMinSafe = bounds.left + xLeft.length * 7.2 + 14 + medHalfW;
  const xMaxSafe = bounds.right - xRight.length * 7.2 - 14 - medHalfW;
  const fits =
    medXInView &&
    xMinSafe < xMaxSafe &&
    formattedMed !== xLeft &&
    formattedMed !== xRight;
  return {
    xLeft,
    xRight,
    xMedText: fits ? rawXMed : null,
    xMedX: Math.max(xMinSafe, Math.min(xMaxSafe, medX)),
  };
}

function resolveYAxisTicks(opts: AxisTickLayoutOpts) {
  const { yAxis, yDomain, yMed, medY, medYInView, bounds } = opts;
  const yTop = yAxis.format(yAxis.higherUp ? yDomain.max : yDomain.min);
  const yBot = yAxis.format(yAxis.higherUp ? yDomain.min : yDomain.max);
  const rawYMed = yAxis.format(yMed);
  const yMinSafe = bounds.top + 26;
  const yMaxSafe = bounds.bottom - 16;
  const fits =
    medYInView && yMinSafe < yMaxSafe && rawYMed !== yTop && rawYMed !== yBot;
  return {
    yTop,
    yBot,
    yMedText: fits ? rawYMed : null,
    yMedY: Math.max(yMinSafe, Math.min(yMaxSafe, medY + 4)),
  };
}

export function resolveAxisTickLayout(
  opts: AxisTickLayoutOpts,
): AxisTickLayout {
  return {
    ...resolveXAxisTicks(opts),
    ...resolveYAxisTicks(opts),
  };
}
