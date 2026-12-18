import type { PlacedQuadrantPoint } from "./quadrant-math";
import type { PlotBounds } from "./quadrant-scale";

export type LabelMode = "key" | "all";
export const MAX_KEY_LABELS = 10;

type LabelBox = { left: number; right: number; top: number; bottom: number };
type DotObstacle = { id: string; cx: number; cy: number; r: number };
type Candidate = {
  labelX: number;
  labelY: number;
  anchor: "start" | "end";
  box: LabelBox;
  dist: number;
};

const LABEL_H = 14;
const CHAR_W = 7.4;
const PAD_X = 4;

export function estimateLabelBox(
  labelX: number,
  labelY: number,
  anchor: "start" | "end",
  label: string,
): LabelBox {
  const width = Math.max(26, label.length * CHAR_W + PAD_X);
  const left = anchor === "end" ? labelX - width : labelX;
  return {
    left,
    right: left + width,
    top: labelY - LABEL_H + 3,
    bottom: labelY + 3,
  };
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return (
    a.left < b.right + 5 &&
    a.right + 5 > b.left &&
    a.top < b.bottom + 3 &&
    a.bottom + 3 > b.top
  );
}

function circleHitsBox(dot: DotObstacle, box: LabelBox): boolean {
  const nearX = Math.max(box.left - 2, Math.min(dot.cx, box.right + 2));
  const nearY = Math.max(box.top - 2, Math.min(dot.cy, box.bottom + 2));
  const dx = dot.cx - nearX;
  const dy = dot.cy - nearY;
  return dx * dx + dy * dy < dot.r * dot.r;
}

function insidePlot(box: LabelBox, bounds: PlotBounds): boolean {
  return (
    box.left >= bounds.left + 4 &&
    box.right <= bounds.right - 4 &&
    box.top >= bounds.top + 4 &&
    box.bottom <= bounds.bottom - 4
  );
}

const EXTREME_SCORERS: Array<(p: PlacedQuadrantPoint) => number> = [
  (p) => p.cx,
  (p) => -p.cx,
  (p) => p.cy,
  (p) => -p.cy,
  (p) => p.cx - p.cy,
  (p) => -p.cx + p.cy,
];

export function selectStandoutIds(
  placed: PlacedQuadrantPoint[],
  selectedId: string | null | undefined,
  mode: LabelMode,
): Set<string> {
  if (mode === "all" || placed.length <= MAX_KEY_LABELS) {
    return new Set(placed.map((p) => p.id));
  }
  const ids = new Set<string>();
  if (selectedId && placed.some((p) => p.id === selectedId))
    ids.add(selectedId);
  for (const score of EXTREME_SCORERS) {
    const best = placed.reduce((a, b) => (score(b) > score(a) ? b : a));
    ids.add(best.id);
  }
  for (const p of placed.toSorted((a, b) => b.tasks - a.tasks)) {
    if (ids.size >= MAX_KEY_LABELS) break;
    ids.add(p.id);
  }
  return ids;
}

function buildCandidates(pt: PlacedQuadrantPoint, midX: number): Candidate[] {
  const r = pt.visual.radius;
  const preferRight = pt.cx <= midX;
  const pAnchor: "start" | "end" = preferRight ? "start" : "end";
  const aAnchor: "start" | "end" = preferRight ? "end" : "start";
  const s = preferRight ? 1 : -1;
  const out: Candidate[] = [];
  for (const dx of [r + 6, r + 18, r + 32]) {
    for (const dy of [0, -14, 14, -28, 28, -42, 42]) {
      for (const [sign, anchor] of [
        [s, pAnchor],
        [-s, aAnchor],
      ] as const) {
        const labelX = pt.cx + sign * dx;
        const labelY = pt.cy + 4 + dy;
        out.push({
          labelX,
          labelY,
          anchor,
          box: estimateLabelBox(labelX, labelY, anchor, pt.label),
          dist: Math.hypot(dx, dy),
        });
      }
    }
  }
  return out;
}

type CrosshairSpec = {
  medX: number;
  medY: number;
  medXInView: boolean;
  medYInView: boolean;
};

type PlaceCtx = {
  bounds: PlotBounds;
  occupied: LabelBox[];
  dots: DotObstacle[];
  med: CrosshairSpec;
};

function candidatePenalty(
  cand: Candidate,
  pt: PlacedQuadrantPoint,
  med: CrosshairSpec,
): number {
  let score = cand.dist;
  if (
    med.medXInView &&
    cand.box.left < med.medX + 3 &&
    cand.box.right > med.medX - 3
  )
    score += 22;
  if (
    med.medYInView &&
    cand.box.top < med.medY + 3 &&
    cand.box.bottom > med.medY - 3
  )
    score += 22;
  if (med.medXInView) {
    const labelCenterX = (cand.box.left + cand.box.right) / 2;
    if (pt.cx >= med.medX !== labelCenterX >= med.medX) score += 10;
  }
  return score;
}

function repelForceY(box: LabelBox, dots: DotObstacle[]): number {
  const cx = (box.left + box.right) / 2;
  const cy = (box.top + box.bottom) / 2;
  const halfW = (box.right - box.left) / 2;
  let fy = 0;
  for (const dot of dots) {
    const dy = cy - dot.cy;
    const dx = cx - dot.cx;
    if (Math.hypot(dx, dy) < dot.r + 16 && Math.abs(dx) < halfW + dot.r + 6) {
      fy += dy >= 0 ? 2 : -2;
    }
  }
  return fy;
}

function tryShiftLabel(
  pt: PlacedQuadrantPoint,
  boxes: Map<string, LabelBox>,
  dots: DotObstacle[],
  bounds: PlotBounds,
): void {
  const fy = repelForceY(boxes.get(pt.id)!, dots);
  if (fy === 0) return;
  const nextY = pt.labelY + Math.max(-4, Math.min(4, fy));
  const nextBox = estimateLabelBox(pt.labelX, nextY, pt.anchor, pt.label);
  if (
    !insidePlot(nextBox, bounds) ||
    dots.some((d) => circleHitsBox(d, nextBox))
  )
    return;
  const blocked = [...boxes].some(
    ([id, other]) => id !== pt.id && boxesOverlap(nextBox, other),
  );
  if (!blocked) {
    pt.labelY = nextY;
    boxes.set(pt.id, nextBox);
  }
}

function relaxLabels(
  shown: PlacedQuadrantPoint[],
  dots: DotObstacle[],
  bounds: PlotBounds,
): void {
  const boxes = new Map(
    shown.map((p) => [
      p.id,
      estimateLabelBox(p.labelX, p.labelY, p.anchor, p.label),
    ]),
  );
  for (let pass = 0; pass < 4; pass += 1) {
    for (const pt of shown) tryShiftLabel(pt, boxes, dots, bounds);
  }
}

function assignCandidate(pt: PlacedQuadrantPoint, cand: Candidate): void {
  pt.labelX = cand.labelX;
  pt.labelY = cand.labelY;
  pt.anchor = cand.anchor;
}

function applyHoverFallback(
  pt: PlacedQuadrantPoint,
  cands: Candidate[],
  bounds: PlotBounds,
): void {
  const slot = cands.find((c) => insidePlot(c.box, bounds));
  if (slot) assignCandidate(pt, slot);
  pt.showLabel = false;
  pt.labelShifted = false;
}

function pickBestCandidate(
  pt: PlacedQuadrantPoint,
  cands: Candidate[],
  ctx: PlaceCtx,
): Candidate | null {
  let best: Candidate | null = null;
  let bestScore = Infinity;
  for (const c of cands) {
    const blocked =
      !insidePlot(c.box, ctx.bounds) ||
      ctx.occupied.some((o) => boxesOverlap(c.box, o)) ||
      ctx.dots.some((d) => circleHitsBox(d, c.box));
    if (blocked) continue;
    const score = candidatePenalty(c, pt, ctx.med);
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function placeSelectedFallback(
  pt: PlacedQuadrantPoint,
  cands: Candidate[],
  occupied: LabelBox[],
  bounds: PlotBounds,
): void {
  const fb = cands.find(
    (c) =>
      insidePlot(c.box, bounds) &&
      occupied.every((o) => !boxesOverlap(c.box, o)),
  );
  if (fb) {
    assignCandidate(pt, fb);
    occupied.push(fb.box);
  } else {
    pt.labelY = Math.max(
      bounds.top + 16,
      Math.min(bounds.bottom - 8, pt.cy + 4),
    );
  }
  pt.showLabel = true;
}

function finalizeLeaders(placed: PlacedQuadrantPoint[]): void {
  for (const pt of placed) {
    const box = estimateLabelBox(pt.labelX, pt.labelY, pt.anchor, pt.label);
    const nearX = Math.max(box.left, Math.min(pt.cx, box.right));
    const nearY = Math.max(box.top, Math.min(pt.cy, box.bottom));
    const dist = Math.hypot(nearX - pt.cx, nearY - pt.cy);
    pt.leaderX = pt.anchor === "start" ? box.left - 2 : box.right + 2;
    pt.leaderY = (box.top + box.bottom) / 2;
    pt.labelShifted =
      pt.showLabel &&
      (dist > pt.visual.radius + 9 || Math.abs(pt.labelY - (pt.cy + 4)) >= 11);
  }
}

export function layoutQuadrantLabels(
  placed: PlacedQuadrantPoint[],
  bounds: PlotBounds,
  opts: CrosshairSpec & {
    selectedId?: string | null | undefined;
    labelMode: LabelMode;
  },
): void {
  const { selectedId, labelMode } = opts;
  const midX = (bounds.left + bounds.right) / 2;
  const eligible = selectStandoutIds(placed, selectedId, labelMode);
  const dots: DotObstacle[] = placed.map((p) => ({
    id: p.id,
    cx: p.cx,
    cy: p.cy,
    r: p.visual.radius + 3.5,
  }));
  const priority = placed.toSorted((a, b) => {
    const sel = Number(b.id === selectedId) - Number(a.id === selectedId);
    if (sel !== 0) return sel;
    const elig = Number(eligible.has(b.id)) - Number(eligible.has(a.id));
    return elig !== 0 ? elig : b.tasks - a.tasks;
  });

  const ctx: PlaceCtx = { bounds, occupied: [], dots, med: opts };
  const shown: PlacedQuadrantPoint[] = [];

  for (const pt of priority) {
    const cands = buildCandidates(pt, midX);
    if (!eligible.has(pt.id)) {
      applyHoverFallback(pt, cands, bounds);
      continue;
    }
    const best = pickBestCandidate(pt, cands, ctx);
    if (best) {
      assignCandidate(pt, best);
      pt.showLabel = true;
      ctx.occupied.push(best.box);
      shown.push(pt);
    } else if (pt.id === selectedId) {
      placeSelectedFallback(pt, cands, ctx.occupied, bounds);
      shown.push(pt);
    } else {
      applyHoverFallback(pt, cands, bounds);
    }
  }

  relaxLabels(shown, dots, bounds);
  finalizeLeaders(placed);
}
