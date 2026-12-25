import { useRef, useState, type PointerEvent } from "react";
import {
  PLOT_DATA_PAD,
  coordToDomainValue,
  findNearestPoint,
  zoomDomain,
  type AxisWarp,
  type Domain,
  type LabelMode,
  type PlacedQuadrantPoint,
  type PlotBounds,
  type QuadrantAxisSpec,
  type QuadrantPoint,
  type ScaleMode,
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
  xMed: number;
  yMed: number;
  zoomStep: number;
  customBox: ZoomBox | null;
}): ZoomBox {
  const { customBox, zoomStep, fullX, fullY } = opts;
  if (customBox) return customBox;
  if (zoomStep <= 0) return { x: fullX, y: fullY };
  const sel = opts.points.find((p) => p.id === opts.selectedId);
  const factor = ZOOM_STEP_FACTOR ** zoomStep;
  return {
    x: zoomDomain(fullX, fullX, factor, pickAnchor(sel?.x, fullX, opts.xMed)),
    y: zoomDomain(fullY, fullY, factor, pickAnchor(sel?.y, fullY, opts.yMed)),
  };
}

function svgPointFromRect(
  rect: DOMRect | null,
  clientX: number,
  clientY: number,
  svgW: number,
  svgH: number,
): { x: number; y: number } | null {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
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
  xAxis: QuadrantAxisSpec;
  yAxis: QuadrantAxisSpec;
}) {
  const { bounds, svgW, svgH, pointCount, xAxis, yAxis } = opts;
  const [scaleMode, setScaleMode] = useState<ScaleMode>("spread");
  const [labelMode, setLabelMode] = useState<LabelMode>("key");
  const [zoomStep, setZoomStep] = useState(0);
  const [customBox, setCustomBox] = useState<ZoomBox | null>(null);
  const [drag, setDrag] = useState<DragBox | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const rectRef = useRef<DOMRect | null>(null);

  const measureRect = (): DOMRect | null => {
    const rect = svgRef.current?.getBoundingClientRect() ?? null;
    rectRef.current = rect;
    return rect;
  };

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
    if (zoomStep > 0) setZoomStep((s) => Math.max(0, s - 1));
  };
  const reset = () => {
    setCustomBox(null);
    setZoomStep(0);
  };
  const changeScaleMode = (next: ScaleMode) => {
    setScaleMode(next);
    setCustomBox(null);
    setZoomStep(0);
  };

  const makePointerHandlers = (cfg: {
    xDomain: Domain;
    yDomain: Domain;
    xWarp: AxisWarp;
    yWarp: AxisWarp;
    placed: PlacedQuadrantPoint[];
    hoveredId: string | null;
    onVoronoiHover: (id: string | null) => void;
  }) => ({
    onPointerEnter: () => {
      measureRect();
    },
    onPointerDown: (e: PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0 || pointCount === 0) return;
      if ((e.target as Element).closest(".qs-dot-group")) return;
      const raw = svgPointFromRect(
        measureRect(),
        e.clientX,
        e.clientY,
        svgW,
        svgH,
      );
      if (raw && insideBounds(raw, bounds)) {
        setDrag({ x0: raw.x, y0: raw.y, x1: raw.x, y1: raw.y });
      }
    },
    onPointerMove: (e: PointerEvent<SVGSVGElement>) => {
      const rect = rectRef.current ?? measureRect();
      const raw = svgPointFromRect(rect, e.clientX, e.clientY, svgW, svgH);
      if (!raw) return;
      if (drag) {
        const x1 = Math.max(bounds.left, Math.min(bounds.right, raw.x));
        const y1 = Math.max(bounds.top, Math.min(bounds.bottom, raw.y));
        setDrag((cur) => (cur ? { ...cur, x1, y1 } : null));
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      const directDotId = target
        ?.closest("[data-qs-dot-id]")
        ?.getAttribute("data-qs-dot-id");
      if (directDotId) {
        cfg.onVoronoiHover(directDotId);
        return;
      }
      if (insideBounds(raw, bounds)) {
        const hit = findNearestPoint(
          cfg.placed,
          raw.x,
          raw.y,
          30,
          cfg.hoveredId,
        );
        cfg.onVoronoiHover(hit ? hit.id : null);
      } else {
        cfg.onVoronoiHover(null);
      }
    },
    onPointerLeave: () => {
      rectRef.current = null;
      cfg.onVoronoiHover(null);
    },
    onPointerUp: () => {
      if (!drag) return;
      if (
        Math.abs(drag.x1 - drag.x0) >= 14 &&
        Math.abs(drag.y1 - drag.y0) >= 14
      ) {
        const loX = bounds.left + PLOT_DATA_PAD;
        const hiX = bounds.right - PLOT_DATA_PAD;
        const loY = bounds.top + PLOT_DATA_PAD;
        const hiY = bounds.bottom - PLOT_DATA_PAD;
        const xS = xAxis.lowerRight ? hiX : loX;
        const xE = xAxis.lowerRight ? loX : hiX;
        const yS = yAxis.higherUp ? hiY : loY;
        const yE = yAxis.higherUp ? loY : hiY;
        const vx0 = coordToDomainValue(drag.x0, xS, xE, cfg.xDomain, cfg.xWarp);
        const vx1 = coordToDomainValue(drag.x1, xS, xE, cfg.xDomain, cfg.xWarp);
        const vy0 = coordToDomainValue(drag.y0, yS, yE, cfg.yDomain, cfg.yWarp);
        const vy1 = coordToDomainValue(drag.y1, yS, yE, cfg.yDomain, cfg.yWarp);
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
    scaleMode,
    setScaleMode: changeScaleMode,
    labelMode,
    setLabelMode,
    zoomStep,
    customBox,
    drag,
    isManualZoom,
    zoomLabel,
    canZoomIn: pointCount > 0 && zoomStep < MAX_ZOOM_STEP,
    canZoomOut: isManualZoom,
    zoomIn,
    zoomOut,
    reset,
    makePointerHandlers,
  };
}
