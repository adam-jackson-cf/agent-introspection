import {
  coordToDomainValue,
  detectOutlierFocusDomain,
  mapCoord,
  medianOf,
  niceCeiling,
  resolveAxisTickLayout,
  resolveDomain,
  zoomDomain,
  type AxisTickLayout,
  type Domain,
  type PlotBounds,
  type QuadrantAxisSpec,
} from "./quadrant-scale";

export {
  coordToDomainValue,
  detectOutlierFocusDomain,
  mapCoord,
  medianOf,
  niceCeiling,
  resolveAxisTickLayout,
  resolveDomain,
  zoomDomain,
  type AxisTickLayout,
  type Domain,
  type PlotBounds,
  type QuadrantAxisSpec,
};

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
  anchor: "start" | "end";
  clippedX: -1 | 0 | 1;
  clippedY: -1 | 0 | 1;
  offscale: boolean;
  showLabel: boolean;
  labelShifted: boolean;
};

type LabelBox = { left: number; right: number; top: number; bottom: number };
type Candidate = { labelX: number; labelY: number; anchor: "start" | "end" };

const LABEL_H = 13;
const CHAR_W = 6.6;

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return (
    a.left < b.right + 4 &&
    a.right + 4 > b.left &&
    a.top < b.bottom + 2 &&
    a.bottom + 2 > b.top
  );
}

function makeLabelBox(
  labelX: number,
  labelY: number,
  anchor: "start" | "end",
  width: number,
): LabelBox {
  const left = anchor === "end" ? labelX - width : labelX;
  return {
    left,
    right: left + width,
    top: labelY - LABEL_H + 2,
    bottom: labelY + 2,
  };
}

function insideLabelBounds(box: LabelBox, bounds: PlotBounds): boolean {
  return (
    box.left >= bounds.left + 4 &&
    box.right <= bounds.right - 4 &&
    box.top >= bounds.top + 22 &&
    box.bottom <= bounds.bottom - 18
  );
}

function labelCandidates(pt: PlacedQuadrantPoint, midX: number): Candidate[] {
  const r = pt.visual.radius;
  const preferRight = pt.cx <= midX;
  const primaryAnchor: "start" | "end" = preferRight ? "start" : "end";
  const altAnchor: "start" | "end" = preferRight ? "end" : "start";
  const primaryX = preferRight ? pt.cx + r + 6 : pt.cx - r - 6;
  const altX = preferRight ? pt.cx - r - 6 : pt.cx + r + 6;
  const baseY = pt.cy + 4;
  return [
    { labelX: primaryX, labelY: baseY, anchor: primaryAnchor },
    { labelX: primaryX, labelY: baseY - 15, anchor: primaryAnchor },
    { labelX: primaryX, labelY: baseY + 15, anchor: primaryAnchor },
    { labelX: altX, labelY: baseY, anchor: altAnchor },
    { labelX: altX, labelY: baseY - 15, anchor: altAnchor },
    { labelX: altX, labelY: baseY + 15, anchor: altAnchor },
    { labelX: primaryX, labelY: baseY - 30, anchor: primaryAnchor },
    { labelX: primaryX, labelY: baseY + 30, anchor: primaryAnchor },
  ];
}

function layoutLabels(
  placed: PlacedQuadrantPoint[],
  bounds: PlotBounds,
  selectedId?: string | null,
): void {
  const midX = (bounds.left + bounds.right) / 2;
  const priority = placed.toSorted((a, b) => {
    const aSel = a.id === selectedId ? 1 : 0;
    const bSel = b.id === selectedId ? 1 : 0;
    if (aSel !== bSel) return bSel - aSel;
    if (a.offscale !== b.offscale) return a.offscale ? -1 : 1;
    return b.tasks - a.tasks;
  });
  const occupied: LabelBox[] = [];
  for (const pt of priority) {
    const width = Math.max(24, pt.label.length * CHAR_W);
    let chosen: Candidate | null = null;
    for (const cand of labelCandidates(pt, midX)) {
      const box = makeLabelBox(cand.labelX, cand.labelY, cand.anchor, width);
      if (!insideLabelBounds(box, bounds)) continue;
      if (occupied.every((occ) => !boxesOverlap(box, occ))) {
        chosen = cand;
        occupied.push(box);
        break;
      }
    }
    if (chosen) {
      pt.labelX = chosen.labelX;
      pt.labelY = chosen.labelY;
      pt.anchor = chosen.anchor;
      pt.showLabel = true;
      pt.labelShifted = Math.abs(chosen.labelY - (pt.cy + 4)) >= 14;
    } else {
      pt.labelY = Math.max(
        bounds.top + 34,
        Math.min(bounds.bottom - 20, pt.cy + 4),
      );
      pt.showLabel = pt.id === selectedId;
      pt.labelShifted = false;
      if (pt.showLabel) {
        occupied.push(makeLabelBox(pt.labelX, pt.labelY, pt.anchor, width));
      }
    }
  }
}

function clipDir(val: number, domain: Domain): -1 | 0 | 1 {
  return val < domain.min ? -1 : val > domain.max ? 1 : 0;
}

function clampEdge(v: number, lo: number, hi: number, pad: number): number {
  return Math.max(lo + pad, Math.min(hi - pad, v));
}

function placePoint(
  p: QuadrantPoint,
  cfg: {
    xD: Domain;
    yD: Domain;
    xS: number;
    xE: number;
    yS: number;
    yE: number;
    maxT: number;
    b: PlotBounds;
  },
): PlacedQuadrantPoint {
  const { xD, yD, xS, xE, yS, yE, maxT, b } = cfg;
  const clippedX = clipDir(p.x, xD);
  const clippedY = clipDir(p.y, yD);
  const offscale = clippedX !== 0 || clippedY !== 0;
  const rawCx = mapCoord(p.x, xD.min, xD.max, xS, xE);
  const rawCy = mapCoord(p.y, yD.min, yD.max, yS, yE);
  const cx = offscale ? clampEdge(rawCx, b.left, b.right, 9) : rawCx;
  const cy = offscale ? clampEdge(rawCy, b.top, b.bottom, 9) : rawCy;
  const visual = evidenceVisual(p.tasks, maxT, p.lowHistory);
  const onRight = cx > (b.left + b.right) / 2;
  const rawLabelX = onRight ? cx - visual.radius - 6 : cx + visual.radius + 6;
  return {
    ...p,
    label: p.label.length > 22 ? `${p.label.slice(0, 21)}…` : p.label,
    cx,
    cy,
    visual,
    labelX: clampEdge(rawLabelX, b.left, b.right, 6),
    labelY: cy + 4,
    anchor: onRight ? "end" : "start",
    clippedX,
    clippedY,
    offscale,
    showLabel: true,
    labelShifted: false,
  };
}

function countOutliers(
  points: QuadrantPoint[],
  fx: Domain,
  fy: Domain,
  active: boolean,
): number {
  if (!active) return 0;
  return points.filter(
    (p) => p.x > fx.max || p.x < fx.min || p.y > fy.max || p.y < fy.min,
  ).length;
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

export function placeQuadrantPoints(opts: {
  points: QuadrantPoint[];
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  bounds: PlotBounds;
  xDomainOverride?: Domain | undefined;
  yDomainOverride?: Domain | undefined;
  selectedId?: string | null | undefined;
}) {
  const { points, xSpec, ySpec, bounds, selectedId } = opts;
  const xs = points.map((p) => p.x).filter((v) => Number.isFinite(v));
  const ys = points.map((p) => p.y).filter((v) => Number.isFinite(v));
  const fullXDomain = resolveDomain(xs, xSpec);
  const fullYDomain = resolveDomain(ys, ySpec);
  const focusX = detectOutlierFocusDomain(xs, xSpec, fullXDomain);
  const focusY = detectOutlierFocusDomain(ys, ySpec, fullYDomain);
  const hasExtremeOutliers = focusX.hasOutliers || focusY.hasOutliers;
  const xDomain = opts.xDomainOverride ?? fullXDomain;
  const yDomain = opts.yDomainOverride ?? fullYDomain;
  const xMed = axisMedian(xs, fullXDomain);
  const yMed = axisMedian(ys, fullYDomain);
  const [xS, xE] = axisRange(bounds.left, bounds.right, xSpec.lowerRight);
  const [yS, yE] = axisRange(bounds.top, bounds.bottom, ySpec.higherUp);
  const cfg = {
    xD: xDomain,
    yD: yDomain,
    xS,
    xE,
    yS,
    yE,
    maxT: Math.max(1, ...points.map((p) => p.tasks)),
    b: bounds,
  };
  const placed = points
    .toSorted((a, b) => a.tasks - b.tasks)
    .map((p) => placePoint(p, cfg));
  layoutLabels(placed, bounds, selectedId);
  return {
    placed,
    xMed,
    yMed,
    medX: mapCoord(xMed, xDomain.min, xDomain.max, xS, xE),
    medY: mapCoord(yMed, yDomain.min, yDomain.max, yS, yE),
    medXInView: xMed >= xDomain.min && xMed <= xDomain.max,
    medYInView: yMed >= yDomain.min && yMed <= yDomain.max,
    xDomain,
    yDomain,
    fullXDomain,
    fullYDomain,
    focusXDomain: focusX.domain,
    focusYDomain: focusY.domain,
    hasExtremeOutliers,
    outlierCount: countOutliers(
      points,
      focusX.domain,
      focusY.domain,
      hasExtremeOutliers,
    ),
  };
}
