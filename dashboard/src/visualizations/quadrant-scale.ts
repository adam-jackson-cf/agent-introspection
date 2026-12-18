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

export type ScaleMode = "spread" | "linear";

export type AxisWarp =
  { kind: "linear" } | { kind: "symlog"; k: number; flip: boolean };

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

function solveLogK(anchorU: number, targetT: number): number {
  const clampedU = Math.max(1e-4, Math.min(0.45, anchorU));
  if (clampedU >= targetT - 0.02) return 0;
  let lo = 0;
  let hi = Math.log(50_000);
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    const k = Math.exp(mid) - 1;
    const mapped = Math.log(1 + k * clampedU) / Math.log(1 + k);
    if (mapped < targetT) lo = mid;
    else hi = mid;
  }
  const k = Math.exp((lo + hi) / 2) - 1;
  return k >= 1.5 ? k : 0;
}

function buildSkewWarp(
  primaryU: number,
  fallbackU: number,
  flip: boolean,
): AxisWarp {
  const anchor =
    primaryU >= 0.008 ? primaryU : fallbackU > 0.004 ? fallbackU : 0;
  if (anchor <= 0) return { kind: "linear" };
  const k = solveLogK(anchor, primaryU >= 0.008 ? 0.42 : 0.55);
  return k > 0 ? { kind: "symlog", k, flip } : { kind: "linear" };
}

export function computeAxisWarp(
  values: number[],
  domain: Domain,
  scaleMode: ScaleMode,
): AxisWarp {
  if (scaleMode === "linear") return { kind: "linear" };
  const finite = values.filter((v) => Number.isFinite(v));
  const span = domain.max - domain.min;
  if (finite.length < 3 || span <= 1e-9) return { kind: "linear" };
  const sorted = finite.toSorted((a, b) => a - b);
  const norm = (v: number) => Math.max(0, Math.min(1, (v - domain.min) / span));
  const m = norm(medianOf(sorted));
  if (m < 0.35) {
    return buildSkewWarp(
      m,
      norm(sorted[Math.floor((sorted.length - 1) * 0.75)]!),
      false,
    );
  }
  if (m > 0.65) {
    return buildSkewWarp(
      1 - m,
      1 - norm(sorted[Math.floor((sorted.length - 1) * 0.25)]!),
      true,
    );
  }
  return { kind: "linear" };
}

export function applyWarp(u: number, warp: AxisWarp): number {
  const clamped = Math.max(0, Math.min(1, u));
  if (warp.kind === "linear" || warp.k <= 0) return clamped;
  const x = warp.flip ? 1 - clamped : clamped;
  const t = Math.log(1 + warp.k * x) / Math.log(1 + warp.k);
  return warp.flip ? 1 - t : t;
}

export function invertWarp(t: number, warp: AxisWarp): number {
  const clamped = Math.max(0, Math.min(1, t));
  if (warp.kind === "linear" || warp.k <= 0) return clamped;
  const y = warp.flip ? 1 - clamped : clamped;
  const u = (Math.exp(y * Math.log(1 + warp.k)) - 1) / warp.k;
  return warp.flip ? 1 - u : u;
}

export function mapCoord(
  val: number,
  domain: Domain,
  rangeStart: number,
  rangeEnd: number,
  warp: AxisWarp = { kind: "linear" },
): number {
  const span = Math.max(1e-9, domain.max - domain.min);
  const safeVal = Number.isFinite(val) ? val : domain.min;
  const clamped = Math.max(domain.min, Math.min(domain.max, safeVal));
  const t = applyWarp((clamped - domain.min) / span, warp);
  return rangeStart + t * (rangeEnd - rangeStart);
}

export function coordToDomainValue(
  px: number,
  rangeStart: number,
  rangeEnd: number,
  domain: Domain,
  warp: AxisWarp = { kind: "linear" },
): number {
  const rSpan = rangeEnd - rangeStart;
  if (Math.abs(rSpan) < 1e-6) return domain.min;
  const t = Math.max(0, Math.min(1, (px - rangeStart) / rSpan));
  const u = invertWarp(t, warp);
  return domain.min + u * (domain.max - domain.min);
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

export type GuideTick = {
  pos: number;
  label: string;
};

export type AxisTickLayout = {
  xLeft: string;
  xRight: string;
  xMedText: string | null;
  xMedX: number;
  xGuides: GuideTick[];
  yTop: string;
  yBot: string;
  yMedText: string | null;
  yMedY: number;
  yGuides: GuideTick[];
};

type AxisTickLayoutOpts = {
  xAxis: QuadrantAxisSpec;
  yAxis: QuadrantAxisSpec;
  xDomain: Domain;
  yDomain: Domain;
  xWarp: AxisWarp;
  yWarp: AxisWarp;
  xMed: number;
  yMed: number;
  medX: number;
  medY: number;
  medXInView: boolean;
  medYInView: boolean;
  bounds: PlotBounds;
  dataPad: number;
};

function roundNiceTick(v: number): number {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-9) return 0;
  const sign = Math.sign(v);
  const abs = Math.abs(v);
  const pow = 10 ** Math.floor(Math.log10(abs));
  const scaled = abs / pow;
  const nice = scaled <= 1.4 ? 1 : scaled <= 3 ? 2 : scaled <= 7 ? 5 : 10;
  return sign * nice * pow;
}

function buildGuideTicks(opts: {
  domain: Domain;
  warp: AxisWarp;
  rangeStart: number;
  rangeEnd: number;
  format: (v: number) => string;
  takenPos: number[];
  takenLabels: Set<string>;
  minGapPx: number;
}): GuideTick[] {
  const {
    domain,
    warp,
    rangeStart,
    rangeEnd,
    format,
    takenPos,
    takenLabels,
    minGapPx,
  } = opts;
  const fracs = warp.kind === "symlog" ? [0.22, 0.52, 0.78] : [0.25, 0.5, 0.75];
  const guides: GuideTick[] = [];
  const usedPos = [...takenPos];
  const usedLabels = new Set(takenLabels);

  for (const frac of fracs) {
    const rawVal =
      domain.min + invertWarp(frac, warp) * (domain.max - domain.min);
    const val = roundNiceTick(rawVal);
    if (val <= domain.min || val >= domain.max) continue;
    const label = format(val);
    if (usedLabels.has(label)) continue;
    const pos = mapCoord(val, domain, rangeStart, rangeEnd, warp);
    if (usedPos.some((p) => Math.abs(p - pos) < minGapPx)) continue;
    guides.push({ pos, label });
    usedPos.push(pos);
    usedLabels.add(label);
  }
  return guides;
}

function resolveXAxisTicks(opts: AxisTickLayoutOpts) {
  const { xAxis, xDomain, xWarp, xMed, medX, medXInView, bounds, dataPad } =
    opts;
  const xS = xAxis.lowerRight ? bounds.right - dataPad : bounds.left + dataPad;
  const xE = xAxis.lowerRight ? bounds.left + dataPad : bounds.right - dataPad;
  const xLeft = xAxis.format(xAxis.lowerRight ? xDomain.max : xDomain.min);
  const xRight = xAxis.format(xAxis.lowerRight ? xDomain.min : xDomain.max);
  const formattedMed = xAxis.format(xMed);
  const rawXMed = `Med ${formattedMed}`;
  const medHalfW = (rawXMed.length * 7.2) / 2;
  const xMinSafe = bounds.left + xLeft.length * 7.2 + 16 + medHalfW;
  const xMaxSafe = bounds.right - xRight.length * 7.2 - 16 - medHalfW;
  const fits =
    medXInView &&
    xMinSafe < xMaxSafe &&
    formattedMed !== xLeft &&
    formattedMed !== xRight;
  const xMedX = Math.max(xMinSafe, Math.min(xMaxSafe, medX));
  const takenPos = [bounds.left + 20, bounds.right - 20];
  if (fits) takenPos.push(xMedX);
  const xGuides = buildGuideTicks({
    domain: xDomain,
    warp: xWarp,
    rangeStart: xS,
    rangeEnd: xE,
    format: xAxis.format,
    takenPos,
    takenLabels: new Set([xLeft, xRight, formattedMed]),
    minGapPx: 68,
  });
  return {
    xLeft,
    xRight,
    xMedText: fits ? rawXMed : null,
    xMedX,
    xGuides,
  };
}

function resolveYAxisTicks(opts: AxisTickLayoutOpts) {
  const { yAxis, yDomain, yWarp, yMed, medY, medYInView, bounds, dataPad } =
    opts;
  const yS = yAxis.higherUp ? bounds.bottom - dataPad : bounds.top + dataPad;
  const yE = yAxis.higherUp ? bounds.top + dataPad : bounds.bottom - dataPad;
  const yTop = yAxis.format(yAxis.higherUp ? yDomain.max : yDomain.min);
  const yBot = yAxis.format(yAxis.higherUp ? yDomain.min : yDomain.max);
  const rawYMed = yAxis.format(yMed);
  const yMinSafe = bounds.top + 28;
  const yMaxSafe = bounds.bottom - 20;
  const fits =
    medYInView && yMinSafe < yMaxSafe && rawYMed !== yTop && rawYMed !== yBot;
  const yMedY = Math.max(yMinSafe, Math.min(yMaxSafe, medY + 4));
  const takenPos = [bounds.top + 10, bounds.bottom];
  if (fits) takenPos.push(yMedY);
  const yGuides = buildGuideTicks({
    domain: yDomain,
    warp: yWarp,
    rangeStart: yS,
    rangeEnd: yE,
    format: yAxis.format,
    takenPos,
    takenLabels: new Set([yTop, yBot, rawYMed]),
    minGapPx: 26,
  });
  return {
    yTop,
    yBot,
    yMedText: fits ? rawYMed : null,
    yMedY,
    yGuides,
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
