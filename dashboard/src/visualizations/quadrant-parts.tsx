import { fmtCount } from "../format";
import {
  EVIDENCE_RAMP_COLORS,
  type LabelMode,
  type PlacedQuadrantPoint,
  type QuadrantAxisSpec,
  type ScaleMode,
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
  neighbors,
  xSpec,
  ySpec,
  unitLabel,
  emptyHint,
}: {
  point: PlacedQuadrantPoint | null;
  neighbors?: PlacedQuadrantPoint[] | undefined;
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  unitLabel: string;
  emptyHint: string;
}) {
  if (!point) {
    return (
      <span className="pm-readout-hint" title={emptyHint}>
        {emptyHint}
      </span>
    );
  }
  const unitText = fmtUnit(point.tasks, unitLabel);
  const xText = (xSpec.readoutFormat ?? xSpec.format)(point.x);
  const yText = (ySpec.readoutFormat ?? ySpec.format)(point.y);
  const near = neighbors ?? [];
  const nearSummary =
    near.length > 0
      ? `+${near.length} nearby (${near
          .slice(0, 2)
          .map((n) => n.label)
          .join(", ")}${near.length > 2 ? ", …" : ""})`
      : null;
  const fullSummary = [
    point.label,
    unitText,
    xText,
    yText,
    point.detail,
    nearSummary,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className="pm-readout-live" title={fullSummary}>
      <strong>{point.label}</strong>
      <span className="pm-sep">·</span>
      <span>{unitText}</span>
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
      {nearSummary && (
        <>
          <span className="pm-sep">·</span>
          <span className="qs-near-hint">{nearSummary}</span>
        </>
      )}
    </span>
  );
}

export function QuadrantToolbarControls({
  scaleMode,
  labelMode,
  zoomLabel,
  canZoomIn,
  canZoomOut,
  isManualZoom,
  onScaleMode,
  onLabelMode,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  scaleMode: ScaleMode;
  labelMode: LabelMode;
  zoomLabel: string | null;
  canZoomIn: boolean;
  canZoomOut: boolean;
  isManualZoom: boolean;
  onScaleMode: (next: ScaleMode) => void;
  onLabelMode: (next: LabelMode) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}) {
  return (
    <div className="qs-controls" role="group" aria-label="Chart controls">
      <div className="qs-seg" role="group" aria-label="Axis scale">
        <button
          type="button"
          className={
            scaleMode === "spread" ? "qs-seg-btn is-active" : "qs-seg-btn"
          }
          aria-pressed={scaleMode === "spread"}
          title="Non-linear spread scale expands dense clusters while keeping outliers in view"
          onClick={() => onScaleMode("spread")}
        >
          Spread
        </button>
        <button
          type="button"
          className={
            scaleMode === "linear" ? "qs-seg-btn is-active" : "qs-seg-btn"
          }
          aria-pressed={scaleMode === "linear"}
          title="Strict linear axis scale"
          onClick={() => onScaleMode("linear")}
        >
          Linear
        </button>
      </div>
      <div className="qs-seg" role="group" aria-label="Label density">
        <button
          type="button"
          className={
            labelMode === "key" ? "qs-seg-btn is-active" : "qs-seg-btn"
          }
          aria-pressed={labelMode === "key"}
          title="Label key standouts and selected point; hover any dot to reveal its label"
          onClick={() => onLabelMode("key")}
        >
          Key
        </button>
        <button
          type="button"
          className={
            labelMode === "all" ? "qs-seg-btn is-active" : "qs-seg-btn"
          }
          aria-pressed={labelMode === "all"}
          title="Place non-overlapping labels for as many points as fit"
          onClick={() => onLabelMode("all")}
        >
          All
        </button>
      </div>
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
      {isManualZoom && (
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

export {
  QuadrantActiveLayer,
  QuadrantDotLabel,
  QuadrantDotMarker,
} from "./quadrant-dot";
