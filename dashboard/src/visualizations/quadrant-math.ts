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

export type QuadrantAxisSpec = {
  label: string;
  min?: number | undefined;
  max?: number | undefined;
  lowerRight?: boolean | undefined;
  higherUp?: boolean | undefined;
  format: (v: number) => string;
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
  "var(--viz-evidence-0, #8fa19a)",
  "var(--viz-evidence-1, #758a83)",
  "var(--viz-evidence-2, #4d625c)",
  "var(--viz-evidence-3, #2d423c)",
  "var(--viz-evidence-4, #172623)",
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

export function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function niceCeiling(maxVal: number, floor = 1): number {
  const raw = Math.max(floor, maxVal * 1.12);
  if (raw <= 5) return Math.ceil(raw);
  if (raw <= 25) return Math.ceil(raw / 5) * 5;
  if (raw <= 100) return Math.ceil(raw / 10) * 10;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return Math.ceil(raw / (pow / 2)) * (pow / 2);
}

export type PlotBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type PlacedQuadrantPoint = QuadrantPoint & {
  cx: number;
  cy: number;
  visual: EvidenceVisual;
  labelX: number;
  labelY: number;
  anchor: "start" | "end";
};

function mapCoord(
  val: number,
  domainMin: number,
  domainMax: number,
  rangeStart: number,
  rangeEnd: number,
): number {
  const span = Math.max(1e-9, domainMax - domainMin);
  const clamped = Math.max(domainMin, Math.min(domainMax, val));
  const t = (clamped - domainMin) / span;
  return rangeStart + t * (rangeEnd - rangeStart);
}

export function resolveDomain(
  values: number[],
  spec: QuadrantAxisSpec,
): { min: number; max: number } {
  const dataMin = values.length > 0 ? Math.min(...values) : 0;
  const dataMax = values.length > 0 ? Math.max(...values) : 10;
  const min = spec.min ?? Math.min(0, dataMin);
  const max =
    spec.max ?? niceCeiling(Math.max(dataMax, min + 1), Math.max(1, min + 1));
  return { min, max: Math.max(max, min + 1e-6) };
}

export function placeQuadrantPoints(opts: {
  points: QuadrantPoint[];
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  bounds: PlotBounds;
}): {
  placed: PlacedQuadrantPoint[];
  xMed: number;
  yMed: number;
  medX: number;
  medY: number;
  xDomain: { min: number; max: number };
  yDomain: { min: number; max: number };
} {
  const { points, xSpec, ySpec, bounds } = opts;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xDomain = resolveDomain(xs, xSpec);
  const yDomain = resolveDomain(ys, ySpec);
  const xMed = xs.length > 0 ? medianOf(xs) : (xDomain.min + xDomain.max) / 2;
  const yMed = ys.length > 0 ? medianOf(ys) : (yDomain.min + yDomain.max) / 2;
  const xStart = xSpec.lowerRight ? bounds.right : bounds.left;
  const xEnd = xSpec.lowerRight ? bounds.left : bounds.right;
  const yStart = ySpec.higherUp ? bounds.bottom : bounds.top;
  const yEnd = ySpec.higherUp ? bounds.top : bounds.bottom;
  const maxTasks = Math.max(1, ...points.map((p) => p.tasks));

  const medX = mapCoord(xMed, xDomain.min, xDomain.max, xStart, xEnd);
  const medY = mapCoord(yMed, yDomain.min, yDomain.max, yStart, yEnd);
  const midX = (bounds.left + bounds.right) / 2;

  const placed: PlacedQuadrantPoint[] = points
    .toSorted((a, b) => a.tasks - b.tasks)
    .map((p) => {
      const cx = mapCoord(p.x, xDomain.min, xDomain.max, xStart, xEnd);
      const cy = mapCoord(p.y, yDomain.min, yDomain.max, yStart, yEnd);
      const visual = evidenceVisual(p.tasks, maxTasks, p.lowHistory);
      const onRight = cx > midX;
      const anchor: "start" | "end" = onRight ? "end" : "start";
      const rawLabelX = onRight
        ? cx - visual.radius - 6
        : cx + visual.radius + 6;
      const labelX = Math.max(
        bounds.left + 4,
        Math.min(bounds.right - 4, rawLabelX),
      );
      const shortLabel =
        p.label.length > 22 ? `${p.label.slice(0, 21)}…` : p.label;
      return {
        ...p,
        label: shortLabel,
        cx,
        cy,
        visual,
        labelX,
        labelY: cy + 4,
        anchor,
      };
    });

  nudgeLabels(placed, bounds);
  return { placed, xMed, yMed, medX, medY, xDomain, yDomain };
}

function nudgeLabels(placed: PlacedQuadrantPoint[], bounds: PlotBounds): void {
  const byY = placed.toSorted((a, b) => a.labelY - b.labelY);
  for (let i = 1; i < byY.length; i += 1) {
    const prev = byY[i - 1]!;
    const cur = byY[i]!;
    const closeX = Math.abs(prev.labelX - cur.labelX) < 95;
    const closeY = Math.abs(prev.labelY - cur.labelY) < 14;
    if (closeX && closeY) {
      cur.labelY = Math.min(bounds.bottom - 6, prev.labelY + 14);
    }
  }
}
