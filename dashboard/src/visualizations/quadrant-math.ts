import {
  applyWarp,
  computeAxisWarp,
  coordToDomainValue,
  invertWarp,
  mapCoord,
  medianOf,
  niceCeiling,
  resolveAxisTickLayout,
  resolveDomain,
  zoomDomain,
  type AxisTickLayout,
  type AxisWarp,
  type Domain,
  type GuideTick,
  type PlotBounds,
  type QuadrantAxisSpec,
  type ScaleMode,
} from "./quadrant-scale";
import {
  estimateLabelBox,
  layoutQuadrantLabels,
  selectStandoutIds,
  type LabelMode,
} from "./quadrant-labels";

export {
  applyWarp,
  computeAxisWarp,
  coordToDomainValue,
  estimateLabelBox,
  invertWarp,
  mapCoord,
  medianOf,
  niceCeiling,
  resolveAxisTickLayout,
  resolveDomain,
  selectStandoutIds,
  zoomDomain,
  type AxisTickLayout,
  type AxisWarp,
  type Domain,
  type GuideTick,
  type LabelMode,
  type PlotBounds,
  type QuadrantAxisSpec,
  type ScaleMode,
};

export const PLOT_DATA_PAD = 12;

export type QuadrantPoint = {
  id: string;
  label: string;
  x: number;
  y: number;
  tasks: number;
  lowHistory?: boolean | undefined;
  detail?: string | undefined;
  sublabel?: string | undefined;
};

export type EvidenceVisual = {
  fill: string;
  stroke: string;
  strokeWidth: number;
  radius: number;
  tier: 0 | 1 | 2 | 3 | 4;
  hollow: boolean;
};

export const EVIDENCE_RAMP_COLORS = [
  "var(--viz-evidence-0, #b8c4bf)",
  "var(--viz-evidence-1, #c6d1cc)",
  "var(--viz-evidence-2, #8a9b95)",
  "var(--viz-evidence-3, #4a5f58)",
  "var(--viz-evidence-4, #14221f)",
] as const;

export function evidenceVisual(
  tasks: number,
  maxTasks: number,
  lowHistory = false,
): EvidenceVisual {
  const safeMax = Math.max(1, maxTasks);
  const ratio = Math.sqrt(Math.max(0, tasks) / safeMax);
  const radius = Math.round((5 + ratio * 7.5) * 10) / 10;
  if (lowHistory || tasks < 10) {
    return {
      fill: "var(--color-surface)",
      stroke: EVIDENCE_RAMP_COLORS[0],
      strokeWidth: 1.8,
      radius: Math.max(5, Math.min(radius, 7.5)),
      tier: 0,
      hollow: true,
    };
  }
  const tier: 1 | 2 | 3 | 4 =
    ratio >= 0.72 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.24 ? 2 : 1;
  return {
    fill: EVIDENCE_RAMP_COLORS[tier],
    stroke: "var(--color-surface)",
    strokeWidth: 1.5,
    radius,
    tier,
    hollow: false,
  };
}

export type PlacedQuadrantPoint = QuadrantPoint & {
  cx: number;
  cy: number;
  visual: EvidenceVisual;
  labelX: number;
  labelY: number;
  leaderX: number;
  leaderY: number;
  anchor: "start" | "end";
  clippedX: -1 | 0 | 1;
  clippedY: -1 | 0 | 1;
  offscale: boolean;
  showLabel: boolean;
  labelShifted: boolean;
};

function clipDir(val: number, domain: Domain): -1 | 0 | 1 {
  return val < domain.min ? -1 : val > domain.max ? 1 : 0;
}

function clampEdge(v: number, lo: number, hi: number, pad: number): number {
  return Math.max(lo + pad, Math.min(hi - pad, v));
}

function axisRange(
  lo: number,
  hi: number,
  reverse?: boolean,
): [number, number] {
  return reverse ? [hi, lo] : [lo, hi];
}

function axisMedian(vals: number[], d: Domain): number {
  return vals.length > 0 ? medianOf(vals) : (d.min + d.max) / 2;
}

function placePoint(
  p: QuadrantPoint,
  cfg: {
    xD: Domain;
    yD: Domain;
    xWarp: AxisWarp;
    yWarp: AxisWarp;
    xS: number;
    xE: number;
    yS: number;
    yE: number;
    maxT: number;
    b: PlotBounds;
  },
): PlacedQuadrantPoint {
  const { xD, yD, xWarp, yWarp, xS, xE, yS, yE, maxT, b } = cfg;
  const clippedX = clipDir(p.x, xD);
  const clippedY = clipDir(p.y, yD);
  const offscale = clippedX !== 0 || clippedY !== 0;
  const rawCx = mapCoord(p.x, xD, xS, xE, xWarp);
  const rawCy = mapCoord(p.y, yD, yS, yE, yWarp);
  const cx = offscale ? clampEdge(rawCx, b.left, b.right, 9) : rawCx;
  const cy = offscale ? clampEdge(rawCy, b.top, b.bottom, 9) : rawCy;
  const visual = evidenceVisual(p.tasks, maxT, p.lowHistory);
  const onRight = cx > (b.left + b.right) / 2;
  const rawLabelX = onRight ? cx - visual.radius - 6 : cx + visual.radius + 6;
  const labelX = clampEdge(rawLabelX, b.left, b.right, 6);
  const labelY = cy + 4;
  return {
    ...p,
    label: p.label.length > 22 ? `${p.label.slice(0, 21)}…` : p.label,
    cx,
    cy,
    visual,
    labelX,
    labelY,
    leaderX: labelX,
    leaderY: cy,
    anchor: onRight ? "end" : "start",
    clippedX,
    clippedY,
    offscale,
    showLabel: true,
    labelShifted: false,
  };
}

export function placeQuadrantPoints(opts: {
  points: QuadrantPoint[];
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  bounds: PlotBounds;
  xDomainOverride?: Domain | undefined;
  yDomainOverride?: Domain | undefined;
  selectedId?: string | null | undefined;
  scaleMode?: ScaleMode | undefined;
  labelMode?: LabelMode | undefined;
}) {
  const {
    points,
    xSpec,
    ySpec,
    bounds,
    selectedId,
    scaleMode = "spread",
    labelMode = "key",
  } = opts;
  const xs = points.map((p) => p.x).filter((v) => Number.isFinite(v));
  const ys = points.map((p) => p.y).filter((v) => Number.isFinite(v));
  const fullXDomain = resolveDomain(xs, xSpec);
  const fullYDomain = resolveDomain(ys, ySpec);
  const xDomain = opts.xDomainOverride ?? fullXDomain;
  const yDomain = opts.yDomainOverride ?? fullYDomain;
  const isManualZoom =
    opts.xDomainOverride !== undefined || opts.yDomainOverride !== undefined;
  // When manually zoomed into a box, linear mapping inside the zoomed sub-box feels natural
  const effectiveScale: ScaleMode = isManualZoom ? "linear" : scaleMode;
  const xWarp = computeAxisWarp(xs, xDomain, effectiveScale);
  const yWarp = computeAxisWarp(ys, yDomain, effectiveScale);
  const xMed = axisMedian(xs, fullXDomain);
  const yMed = axisMedian(ys, fullYDomain);
  const [xS, xE] = axisRange(
    bounds.left + PLOT_DATA_PAD,
    bounds.right - PLOT_DATA_PAD,
    xSpec.lowerRight,
  );
  const [yS, yE] = axisRange(
    bounds.top + PLOT_DATA_PAD,
    bounds.bottom - PLOT_DATA_PAD,
    ySpec.higherUp,
  );
  const cfg = {
    xD: xDomain,
    yD: yDomain,
    xWarp,
    yWarp,
    xS,
    xE,
    yS,
    yE,
    maxT: Math.max(1, ...points.map((p) => p.tasks)),
    b: bounds,
  };
  // Sort largest-first so smaller dots paint on top of larger dots and stay visible/clickable
  const placed = points
    .toSorted((a, b) => b.tasks - a.tasks)
    .map((p) => placePoint(p, cfg));
  const medX = mapCoord(xMed, xDomain, xS, xE, xWarp);
  const medY = mapCoord(yMed, yDomain, yS, yE, yWarp);
  const medXInView = xMed >= xDomain.min && xMed <= xDomain.max;
  const medYInView = yMed >= yDomain.min && yMed <= yDomain.max;

  layoutQuadrantLabels(placed, bounds, {
    medX,
    medY,
    medXInView,
    medYInView,
    selectedId,
    labelMode,
  });

  return {
    placed,
    xMed,
    yMed,
    medX,
    medY,
    medXInView,
    medYInView,
    xDomain,
    yDomain,
    fullXDomain,
    fullYDomain,
    xWarp,
    yWarp,
    isWarped: xWarp.kind === "symlog" || yWarp.kind === "symlog",
  };
}

export function findNearestPoint(
  placed: PlacedQuadrantPoint[],
  px: number,
  py: number,
  maxRadius = 30,
  preferredId?: string | null,
): PlacedQuadrantPoint | null {
  let best: PlacedQuadrantPoint | null = null;
  let bestDist = Infinity;
  let preferred: PlacedQuadrantPoint | null = null;
  let preferredDist = Infinity;
  for (const pt of placed) {
    const d = Math.hypot(pt.cx - px, pt.cy - py);
    if (d > maxRadius) continue;
    const effective = d - (14 - pt.visual.radius) * 0.08;
    // Use <= so exact coordinate/radius ties resolve to the last dot in `placed`,
    // matching SVG paint order (top-most dot in `.qs-dots-layer`).
    if (effective <= bestDist) {
      bestDist = effective;
      best = pt;
    }
    if (preferredId && pt.id === preferredId) {
      preferred = pt;
      preferredDist = effective;
    }
  }
  if (preferred && preferredDist <= bestDist + 0.5) {
    return preferred;
  }
  return best;
}

export function findNearbyNeighbors(
  placed: PlacedQuadrantPoint[],
  targetId: string,
  radius = 12,
): PlacedQuadrantPoint[] {
  const target = placed.find((p) => p.id === targetId);
  if (!target) return [];
  return placed
    .filter(
      (p) =>
        p.id !== targetId &&
        Math.hypot(p.cx - target.cx, p.cy - target.cy) <= radius,
    )
    .toSorted((a, b) => b.tasks - a.tasks);
}
