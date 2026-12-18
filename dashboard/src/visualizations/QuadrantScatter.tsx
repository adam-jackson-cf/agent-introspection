import { useState, type ReactNode } from "react";
import {
  PLOT_DATA_PAD,
  findNearbyNeighbors,
  placeQuadrantPoints,
  resolveAxisTickLayout,
  type PlotBounds,
  type QuadrantAxisSpec,
  type QuadrantPoint,
} from "./quadrant-math";
import { QuadrantAxesLayer, type QuadrantLabels } from "./quadrant-axes";
import {
  EvidenceLegend,
  QuadrantActiveLayer,
  QuadrantDotLabel,
  QuadrantDotMarker,
  QuadrantReadout,
  QuadrantToolbarControls,
} from "./quadrant-parts";
import {
  resolveActiveQuadrantDomains,
  useQuadrantZoom,
} from "./useQuadrantZoom";

export type { QuadrantAxisSpec, QuadrantLabels, QuadrantPoint };

const SVG_W = 760;
const BOUNDS: PlotBounds = { left: 86, right: 728, top: 28, bottom: 336 };

function defaultEmptyHint(
  count: number,
  interactive: boolean,
  custom?: string,
): string {
  if (custom) return custom;
  if (count === 0) return "No items with enough sample to plot in this view.";
  return interactive
    ? "Hover or click any dot to inspect · drag plot to zoom"
    : "Hover any dot to inspect · drag plot to zoom";
}

function ClippedNotice({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="qs-clipped-note">
      ◇ {count} {count === 1 ? "item" : "items"} outside current zoom (use Reset
      to restore full view).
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

function partitionQuadrantLayers(
  placed: ReturnType<typeof placeQuadrantPoints>["placed"],
  selectedId: string | null | undefined,
  hoveredId: string | null,
) {
  const activeId = hoveredId ?? selectedId ?? null;
  return {
    isHovering: hoveredId !== null,
    activePt: placed.find((p) => p.id === activeId) ?? null,
    neighbors: hoveredId !== null ? findNearbyNeighbors(placed, hoveredId) : [],
    basePoints: placed.filter((p) => p.id !== selectedId && p.id !== hoveredId),
    topPoints: [
      ...placed.filter((p) => p.id === selectedId && p.id !== hoveredId),
      ...placed.filter((p) => p.id === hoveredId),
    ],
    clippedNow: placed.filter((p) => p.offscale).length,
  };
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
  const svgH = BOUNDS.bottom + 64;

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
    xAxis,
    yAxis,
  });
  const active = resolveActiveQuadrantDomains({
    points,
    selectedId,
    fullX: base.fullXDomain,
    fullY: base.fullYDomain,
    xMed: base.xMed,
    yMed: base.yMed,
    zoomStep: zoom.zoomStep,
    customBox: zoom.customBox,
  });
  const layout = placeQuadrantPoints({
    points,
    xSpec: xAxis,
    ySpec: yAxis,
    bounds: BOUNDS,
    xDomainOverride: zoom.isManualZoom ? active.x : undefined,
    yDomainOverride: zoom.isManualZoom ? active.y : undefined,
    selectedId,
    scaleMode: zoom.scaleMode,
    labelMode: zoom.labelMode,
  });
  const ticks = resolveAxisTickLayout({
    xAxis,
    yAxis,
    xDomain: layout.xDomain,
    yDomain: layout.yDomain,
    xWarp: layout.xWarp,
    yWarp: layout.yWarp,
    xMed: layout.xMed,
    yMed: layout.yMed,
    medX: layout.medX,
    medY: layout.medY,
    medXInView: layout.medXInView,
    medYInView: layout.medYInView,
    bounds: BOUNDS,
    dataPad: PLOT_DATA_PAD,
  });

  const { isHovering, activePt, neighbors, basePoints, topPoints, clippedNow } =
    partitionQuadrantLayers(layout.placed, selectedId, hoveredId);
  const frameTitle =
    subtitle ?? `Top-right = ${quadrants.topRight.toLowerCase()}`;
  const ptr = zoom.makePointerHandlers({
    xDomain: layout.xDomain,
    yDomain: layout.yDomain,
    xWarp: layout.xWarp,
    yWarp: layout.yWarp,
    placed: layout.placed,
    hoveredId,
    onVoronoiHover: setHoveredId,
  });

  return (
    <div className="qs-wrap">
      <div className="pm-top-bar qs-top-bar">
        <EvidenceLegend unitLabel={unitLabel} />
        <div className="pm-readout qs-readout" aria-live="polite">
          <QuadrantReadout
            point={activePt}
            neighbors={neighbors}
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
          <span className="qs-frame-title" title={frameTitle}>
            {frameTitle}
          </span>
          {points.length > 0 && (
            <QuadrantToolbarControls
              scaleMode={zoom.scaleMode}
              labelMode={zoom.labelMode}
              zoomLabel={zoom.zoomLabel}
              canZoomIn={zoom.canZoomIn}
              canZoomOut={zoom.canZoomOut}
              isManualZoom={zoom.isManualZoom}
              onScaleMode={zoom.setScaleMode}
              onLabelMode={zoom.setLabelMode}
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
          onPointerLeave={ptr.onPointerLeave}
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
          <g className="qs-dots-layer">
            {layout.placed.map((pt) => {
              const isSel = pt.id === selectedId;
              const isHov = pt.id === hoveredId;
              return (
                <QuadrantDotMarker
                  key={`d-${pt.id}`}
                  pt={pt}
                  xSpec={xAxis}
                  ySpec={yAxis}
                  selected={isSel}
                  hovered={isHov}
                  dimmed={isHovering && !isHov}
                  visualHidden={isSel || isHov}
                  interactive={Boolean(onSelect)}
                  unitLabel={unitLabel}
                  onFocusHover={setHoveredId}
                  onSelect={onSelect}
                />
              );
            })}
          </g>
          <g className="qs-labels-layer" pointerEvents="none">
            {basePoints
              .filter((pt) => pt.showLabel)
              .map((pt) => (
                <QuadrantDotLabel
                  key={`l-${pt.id}`}
                  pt={pt}
                  xSpec={xAxis}
                  ySpec={yAxis}
                  active={false}
                  dimmed={isHovering}
                />
              ))}
          </g>
          <QuadrantActiveLayer
            points={topPoints}
            xAxis={xAxis}
            yAxis={yAxis}
            selectedId={selectedId}
            hoveredId={hoveredId}
          />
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
