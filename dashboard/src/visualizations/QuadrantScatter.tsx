import { useState, type ReactNode } from "react";
import {
  placeQuadrantPoints,
  resolveAxisTickLayout,
  type PlotBounds,
  type QuadrantAxisSpec,
  type QuadrantPoint,
} from "./quadrant-math";
import { QuadrantAxesLayer, type QuadrantLabels } from "./quadrant-axes";
import {
  EvidenceLegend,
  QuadrantDot,
  QuadrantReadout,
  QuadrantZoomControls,
} from "./quadrant-parts";
import {
  resolveActiveQuadrantDomains,
  useQuadrantZoom,
} from "./useQuadrantZoom";

export type { QuadrantAxisSpec, QuadrantLabels, QuadrantPoint };

const SVG_W = 760;
const BOUNDS: PlotBounds = { left: 86, right: 724, top: 24, bottom: 256 };

function defaultEmptyHint(
  count: number,
  interactive: boolean,
  custom?: string,
): string {
  if (custom) return custom;
  if (count === 0) return "No items with enough sample to plot in this view.";
  return interactive
    ? "Hover or click any dot to inspect"
    : "Hover any dot to inspect";
}

function ClippedNotice({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="qs-clipped-note">
      ◇ {count} {count === 1 ? "item" : "items"} outside current zoom pinned to
      edge (click to inspect or use Show all / Reset).
    </span>
  );
}

function DragSelectionRect({
  drag,
}: {
  drag: { x0: number; y0: number; x1: number; y1: number } | null;
}) {
  if (!drag) return null;
  return (
    <rect
      x={Math.min(drag.x0, drag.x1)}
      y={Math.min(drag.y0, drag.y1)}
      width={Math.abs(drag.x1 - drag.x0)}
      height={Math.abs(drag.y1 - drag.y0)}
      className="qs-zoom-box"
      pointerEvents="none"
    />
  );
}

export function QuadrantScatter({
  points,
  xAxis,
  yAxis,
  quadrants,
  selectedId,
  onSelect,
  ariaLabel,
  subtitle,
  emptyHint,
  unitLabel = "tasks",
  footer,
}: {
  points: QuadrantPoint[];
  xAxis: QuadrantAxisSpec;
  yAxis: QuadrantAxisSpec;
  quadrants: QuadrantLabels;
  selectedId?: string | null | undefined;
  onSelect?: ((id: string) => void) | undefined;
  ariaLabel: string;
  subtitle?: string | undefined;
  emptyHint?: string | undefined;
  unitLabel?: string | undefined;
  footer?: ReactNode;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const svgH = BOUNDS.bottom + 54;

  const base = placeQuadrantPoints({
    points,
    xSpec: xAxis,
    ySpec: yAxis,
    bounds: BOUNDS,
    selectedId,
  });
  const zoom = useQuadrantZoom({
    bounds: BOUNDS,
    svgW: SVG_W,
    svgH,
    pointCount: points.length,
    hasExtremeOutliers: base.hasExtremeOutliers,
    xAxis,
    yAxis,
  });
  const active = resolveActiveQuadrantDomains({
    points,
    selectedId,
    fullX: base.fullXDomain,
    fullY: base.fullYDomain,
    focusX: base.focusXDomain,
    focusY: base.focusYDomain,
    hasExtremeOutliers: base.hasExtremeOutliers,
    xMed: base.xMed,
    yMed: base.yMed,
    showAllOutliers: zoom.showAllOutliers,
    zoomStep: zoom.zoomStep,
    customBox: zoom.customBox,
  });
  const layout = placeQuadrantPoints({
    points,
    xSpec: xAxis,
    ySpec: yAxis,
    bounds: BOUNDS,
    xDomainOverride: active.x,
    yDomainOverride: active.y,
    selectedId,
  });
  const ticks = resolveAxisTickLayout({
    xAxis,
    yAxis,
    xDomain: layout.xDomain,
    yDomain: layout.yDomain,
    xMed: layout.xMed,
    yMed: layout.yMed,
    medX: layout.medX,
    medY: layout.medY,
    medXInView: layout.medXInView,
    medYInView: layout.medYInView,
    bounds: BOUNDS,
  });

  const ordered = [
    ...layout.placed.filter((p) => p.id !== selectedId && p.id !== hoveredId),
    ...layout.placed.filter((p) => p.id === selectedId && p.id !== hoveredId),
    ...layout.placed.filter((p) => p.id === hoveredId),
  ];
  const activePt =
    layout.placed.find((p) => p.id === hoveredId) ??
    layout.placed.find((p) => p.id === selectedId) ??
    null;
  const clippedNow = layout.placed.filter((p) => p.offscale).length;
  const ptr = zoom.makePointerHandlers(layout.xDomain, layout.yDomain);

  return (
    <div className="qs-wrap">
      <div className="pm-top-bar">
        <EvidenceLegend unitLabel={unitLabel} />
        <div className="pm-readout">
          <QuadrantReadout
            point={activePt}
            xSpec={xAxis}
            ySpec={yAxis}
            unitLabel={unitLabel}
            emptyHint={defaultEmptyHint(
              points.length,
              Boolean(onSelect),
              emptyHint,
            )}
          />
        </div>
      </div>
      <div className="pm-svg-frame">
        <div className="qs-frame-head">
          <span>
            {subtitle ?? `Top-right = ${quadrants.topRight.toLowerCase()}`}
          </span>
          {points.length > 0 && (
            <QuadrantZoomControls
              hasOutliers={layout.hasExtremeOutliers}
              outlierCount={layout.outlierCount}
              showingAll={zoom.showAllOutliers && !zoom.isManualZoom}
              zoomLabel={zoom.zoomLabel}
              canZoomIn={zoom.canZoomIn}
              canZoomOut={zoom.canZoomOut}
              isModified={zoom.isManualZoom || zoom.showAllOutliers}
              onToggleOutliers={zoom.toggleOutliers}
              onZoomIn={zoom.zoomIn}
              onZoomOut={zoom.zoomOut}
              onReset={zoom.reset}
            />
          )}
        </div>
        <svg
          ref={zoom.svgRef}
          className="pm-scatter-svg"
          viewBox={`0 0 ${SVG_W} ${svgH}`}
          role="img"
          aria-label={ariaLabel}
          onPointerDown={ptr.onPointerDown}
          onPointerMove={ptr.onPointerMove}
          onPointerUp={ptr.onPointerUp}
          onPointerCancel={ptr.onPointerUp}
        >
          <QuadrantAxesLayer
            bounds={BOUNDS}
            medX={layout.medX}
            medY={layout.medY}
            medXInView={layout.medXInView}
            medYInView={layout.medYInView}
            quadrants={quadrants}
            ticks={ticks}
            xLabel={xAxis.label}
            yLabel={yAxis.label}
          />
          {ordered.map((pt) => (
            <QuadrantDot
              key={pt.id}
              pt={pt}
              xSpec={xAxis}
              ySpec={yAxis}
              selected={pt.id === selectedId}
              hovered={pt.id === hoveredId}
              interactive={Boolean(onSelect)}
              unitLabel={unitLabel}
              onHover={setHoveredId}
              onSelect={onSelect}
            />
          ))}
          <DragSelectionRect drag={zoom.drag} />
        </svg>
      </div>
      {(clippedNow > 0 || footer) && (
        <div className="pm-scatter-foot">
          <ClippedNotice count={clippedNow} />
          {footer}
        </div>
      )}
    </div>
  );
}
