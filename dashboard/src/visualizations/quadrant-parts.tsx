import { fmtCount } from "../format";
import {
  EVIDENCE_RAMP_COLORS,
  type PlacedQuadrantPoint,
  type QuadrantAxisSpec,
} from "./quadrant-math";

export const fmtUnit = (n: number, unit: string) =>
  `${fmtCount(n)} ${n === 1 && unit.endsWith("s") ? unit.slice(0, -1) : unit}`;

export function EvidenceLegend({ unitLabel }: { unitLabel: string }) {
  return (
    <span
      className="qs-legend-ramp"
      aria-label={`Dot shade and size encode historical ${unitLabel} volume`}
    >
      <span>
        <i
          className="qs-ramp-dot"
          style={{
            width: 9,
            height: 9,
            background: "var(--color-surface)",
            borderColor: EVIDENCE_RAMP_COLORS[0],
            borderWidth: 1.6,
          }}
        />{" "}
        Low history
      </span>
      <span className="qs-ramp-steps">
        <i
          className="qs-ramp-dot"
          style={{ width: 7, height: 7, background: EVIDENCE_RAMP_COLORS[1] }}
        />
        <i
          className="qs-ramp-dot"
          style={{ width: 9, height: 9, background: EVIDENCE_RAMP_COLORS[2] }}
        />
        <i
          className="qs-ramp-dot"
          style={{ width: 11, height: 11, background: EVIDENCE_RAMP_COLORS[4] }}
        />{" "}
        Darker &amp; larger = more {unitLabel}
      </span>
    </span>
  );
}

export function QuadrantReadout({
  point,
  xSpec,
  ySpec,
  unitLabel,
  emptyHint,
}: {
  point: PlacedQuadrantPoint | null;
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  unitLabel: string;
  emptyHint: string;
}) {
  if (!point) return <span className="pm-readout-hint">{emptyHint}</span>;
  const xText = (xSpec.readoutFormat ?? xSpec.format)(point.x);
  const yText = (ySpec.readoutFormat ?? ySpec.format)(point.y);
  return (
    <span className="pm-readout-live">
      <strong>{point.label}</strong>
      <span className="pm-sep">·</span>
      <span>{fmtUnit(point.tasks, unitLabel)}</span>
      <span className="pm-sep">·</span>
      <span>{xText}</span>
      <span className="pm-sep">·</span>
      <span>{yText}</span>
      {point.detail && (
        <>
          <span className="pm-sep">·</span>
          <span>{point.detail}</span>
        </>
      )}
    </span>
  );
}

export function QuadrantZoomControls({
  hasOutliers,
  outlierCount,
  showingAll,
  zoomLabel,
  canZoomIn,
  canZoomOut,
  isModified,
  onToggleOutliers,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  hasOutliers: boolean;
  outlierCount: number;
  showingAll: boolean;
  zoomLabel: string | null;
  canZoomIn: boolean;
  canZoomOut: boolean;
  isModified: boolean;
  onToggleOutliers: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}) {
  return (
    <div className="qs-controls" role="group" aria-label="Chart zoom controls">
      {hasOutliers && (
        <button
          type="button"
          className={
            showingAll ? "qs-pill-btn" : "qs-pill-btn qs-pill-btn-active"
          }
          onClick={onToggleOutliers}
          title={
            showingAll
              ? "Zoom to main cluster and pin extreme outliers to the edge"
              : "Expand axes to include extreme outliers at full linear scale"
          }
        >
          {showingAll
            ? "Focus cluster"
            : `Show all (${outlierCount} outlier${outlierCount === 1 ? "" : "s"})`}
        </button>
      )}
      {zoomLabel && <span className="qs-zoom-badge">{zoomLabel}</span>}
      <button
        type="button"
        className="qs-zoom-btn"
        aria-label="Zoom out chart"
        title="Zoom out"
        disabled={!canZoomOut}
        onClick={onZoomOut}
      >
        −
      </button>
      <button
        type="button"
        className="qs-zoom-btn"
        aria-label="Zoom in chart"
        title="Zoom in (or drag across plot)"
        disabled={!canZoomIn}
        onClick={onZoomIn}
      >
        +
      </button>
      {isModified && (
        <button
          type="button"
          className="qs-pill-btn"
          aria-label="Reset chart zoom"
          onClick={onReset}
        >
          Reset
        </button>
      )}
    </div>
  );
}

export { QuadrantDot } from "./quadrant-dot";
