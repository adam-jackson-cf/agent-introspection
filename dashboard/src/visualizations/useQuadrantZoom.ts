import { useRef, useState, type PointerEvent } from "react";
import {
  coordToDomainValue,
  zoomDomain,
  type Domain,
  type PlotBounds,
  type QuadrantAxisSpec,
  type QuadrantPoint,
} from "./quadrant-math";

const ZOOM_STEP_FACTOR = 1.8;
const MAX_ZOOM_STEP = 5;

export type DragBox = { x0: number; y0: number; x1: number; y1: number };
export type ZoomBox = { x: Domain; y: Domain };

function inDomain(val: number, d: Domain): boolean {
  return val >= d.min && val <= d.max;
}

function pickAnchor(
  val: number | undefined,
  domain: Domain,
  fallback: number,
): number {
  return val !== undefined && inDomain(val, domain) ? val : fallback;
}

export function resolveActiveQuadrantDomains(opts: {
  points: QuadrantPoint[];
  selectedId?: string | null | undefined;
  fullX: Domain;
  fullY: Domain;
  focusX: Domain;
  focusY: Domain;
  hasExtremeOutliers: boolean;
  xMed: number;
  yMed: number;
  showAllOutliers: boolean;
  zoomStep: number;
  customBox: ZoomBox | null;
}): ZoomBox {
  const { customBox, hasExtremeOutliers, showAllOutliers, zoomStep } = opts;
  if (customBox) return customBox;
  const useFocus = hasExtremeOutliers && !showAllOutliers;
  const baseX = useFocus ? opts.focusX : opts.fullX;
  const baseY = useFocus ? opts.focusY : opts.fullY;
  if (zoomStep <= 0) return { x: baseX, y: baseY };
  const sel = opts.points.find((p) => p.id === opts.selectedId);
  const factor = ZOOM_STEP_FACTOR ** zoomStep;
  return {
    x: zoomDomain(
      baseX,
      opts.fullX,
      factor,
      pickAnchor(sel?.x, baseX, opts.xMed),
    ),
    y: zoomDomain(
      baseY,
      opts.fullY,
      factor,
      pickAnchor(sel?.y, baseY, opts.yMed),
    ),
  };
}

function svgPoint(
  svg: SVGSVGElement | null,
  clientX: number,
  clientY: number,
  svgW: number,
  svgH: number,
): { x: number; y: number } | null {
  if (!svg) return null;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * svgW,
    y: ((clientY - rect.top) / rect.height) * svgH,
  };
}

function insideBounds(pt: { x: number; y: number }, b: PlotBounds): boolean {
  return pt.x >= b.left && pt.x <= b.right && pt.y >= b.top && pt.y <= b.bottom;
}

export function useQuadrantZoom(opts: {
  bounds: PlotBounds;
  svgW: number;
  svgH: number;
  pointCount: number;
  hasExtremeOutliers: boolean;
  xAxis: QuadrantAxisSpec;
  yAxis: QuadrantAxisSpec;
}) {
  const { bounds, svgW, svgH, pointCount, hasExtremeOutliers, xAxis, yAxis } =
    opts;
  const [showAllOutliers, setShowAllOutliers] = useState(false);
  const [zoomStep, setZoomStep] = useState(0);
  const [customBox, setCustomBox] = useState<ZoomBox | null>(null);
  const [drag, setDrag] = useState<DragBox | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const isManualZoom = customBox !== null || zoomStep > 0;
  const zoomLabel = customBox
    ? "Zoomed"
    : zoomStep > 0
      ? `${(ZOOM_STEP_FACTOR ** zoomStep).toFixed(1)}×`
      : null;

  const zoomIn = () => {
    setCustomBox(null);
    setZoomStep((s) => Math.min(MAX_ZOOM_STEP, s + 1));
  };
  const zoomOut = () => {
    if (customBox) return setCustomBox(null);
    if (zoomStep > 0) return setZoomStep((s) => Math.max(0, s - 1));
    if (hasExtremeOutliers && !showAllOutliers) setShowAllOutliers(true);
  };
  const reset = () => {
    setCustomBox(null);
    setZoomStep(0);
    setShowAllOutliers(false);
  };
  const toggleOutliers = () => {
    setCustomBox(null);
    setZoomStep(0);
    setShowAllOutliers((cur) => !cur);
  };

  const makePointerHandlers = (xDomain: Domain, yDomain: Domain) => ({
    onPointerDown: (e: PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0 || pointCount === 0) return;
      if ((e.target as Element).closest(".qs-dot-group")) return;
      const raw = svgPoint(svgRef.current, e.clientX, e.clientY, svgW, svgH);
      if (raw && insideBounds(raw, bounds)) {
        setDrag({ x0: raw.x, y0: raw.y, x1: raw.x, y1: raw.y });
      }
    },
    onPointerMove: (e: PointerEvent<SVGSVGElement>) => {
      if (!drag) return;
      const raw = svgPoint(svgRef.current, e.clientX, e.clientY, svgW, svgH);
      if (!raw) return;
      const x1 = Math.max(bounds.left, Math.min(bounds.right, raw.x));
      const y1 = Math.max(bounds.top, Math.min(bounds.bottom, raw.y));
      setDrag((cur) => (cur ? { ...cur, x1, y1 } : null));
    },
    onPointerUp: () => {
      if (!drag) return;
      if (
        Math.abs(drag.x1 - drag.x0) >= 14 &&
        Math.abs(drag.y1 - drag.y0) >= 14
      ) {
        const xS = xAxis.lowerRight ? bounds.right : bounds.left;
        const xE = xAxis.lowerRight ? bounds.left : bounds.right;
        const yS = yAxis.higherUp ? bounds.bottom : bounds.top;
        const yE = yAxis.higherUp ? bounds.top : bounds.bottom;
        const vx0 = coordToDomainValue(drag.x0, xS, xE, xDomain);
        const vx1 = coordToDomainValue(drag.x1, xS, xE, xDomain);
        const vy0 = coordToDomainValue(drag.y0, yS, yE, yDomain);
        const vy1 = coordToDomainValue(drag.y1, yS, yE, yDomain);
        setCustomBox({
          x: { min: Math.min(vx0, vx1), max: Math.max(vx0, vx1) },
          y: { min: Math.min(vy0, vy1), max: Math.max(vy0, vy1) },
        });
        setZoomStep(0);
      }
      setDrag(null);
    },
  });

  return {
    svgRef,
    showAllOutliers,
    zoomStep,
    customBox,
    drag,
    isManualZoom,
    zoomLabel,
    canZoomIn: pointCount > 0 && zoomStep < MAX_ZOOM_STEP,
    canZoomOut: isManualZoom || (hasExtremeOutliers && !showAllOutliers),
    zoomIn,
    zoomOut,
    reset,
    toggleOutliers,
    makePointerHandlers,
  };
}
