import { useState, type ReactNode } from "react";
import { fmtCount } from "../format";
import {
  EVIDENCE_RAMP_COLORS,
  placeQuadrantPoints,
  type PlacedQuadrantPoint,
  type PlotBounds,
  type QuadrantAxisSpec,
  type QuadrantPoint,
} from "./quadrant-math";

export type { QuadrantAxisSpec, QuadrantPoint };

export type QuadrantLabels = {
  topRight: string;
  topLeft: string;
  bottomRight: string;
  bottomLeft: string;
};

const SVG_W = 760;
const BOUNDS: PlotBounds = { left: 86, right: 724, top: 24, bottom: 256 };

function EvidenceLegend({ unitLabel }: { unitLabel: string }) {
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

const fmtUnit = (n: number, unit: string) =>
  `${fmtCount(n)} ${n === 1 && unit.endsWith("s") ? unit.slice(0, -1) : unit}`;

function QuadrantReadout({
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
  return (
    <span className="pm-readout-live">
      <strong>{point.label}</strong>
      <span className="pm-sep">·</span>
      <span>{fmtUnit(point.tasks, unitLabel)}</span>
      <span className="pm-sep">·</span>
      <span>{xSpec.format(point.x)}</span>
      <span className="pm-sep">·</span>
      <span>{ySpec.format(point.y)}</span>
      {point.detail && (
        <>
          <span className="pm-sep">·</span>
          <span>{point.detail}</span>
        </>
      )}
    </span>
  );
}

function QuadrantDot({
  pt,
  selected,
  hovered,
  interactive,
  unitLabel,
  onHover,
  onSelect,
}: {
  pt: PlacedQuadrantPoint;
  selected: boolean;
  hovered: boolean;
  interactive: boolean;
  unitLabel: string;
  onHover: (id: string | null) => void;
  onSelect: ((id: string) => void) | undefined;
}) {
  const active = selected || hovered;
  const a11yProps = interactive
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-pressed": selected,
        className: "qs-dot-group pm-dot-group",
      }
    : {};
  const stroke = active ? "var(--color-text)" : pt.visual.stroke;
  const strokeWidth = active ? 2 : pt.visual.strokeWidth;
  const hitR = Math.max(12, pt.visual.radius + 5);
  const labelW = Math.max(24, pt.label.length * 6.4);
  const hitX =
    pt.anchor === "end"
      ? Math.min(pt.labelX - labelW, pt.cx - hitR)
      : pt.cx - hitR;
  const hitW =
    pt.anchor === "end"
      ? pt.cx + hitR - hitX
      : Math.max(pt.cx + hitR, pt.labelX + labelW) - hitX;
  return (
    <g
      {...a11yProps}
      aria-label={`${pt.label}: ${fmtUnit(pt.tasks, unitLabel)}`}
      onMouseEnter={() => onHover(pt.id)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onSelect?.(pt.id)}
      onKeyDown={(e) => {
        if (interactive && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect?.(pt.id);
        }
      }}
    >
      <rect
        x={hitX}
        y={pt.cy - hitR}
        width={hitW}
        height={hitR * 2}
        fill="transparent"
      />
      {selected && (
        <circle
          cx={pt.cx}
          cy={pt.cy}
          r={pt.visual.radius + 4}
          fill="none"
          stroke="var(--color-text)"
          strokeWidth={1.6}
          strokeDasharray="3 2"
        />
      )}
      <circle
        cx={pt.cx}
        cy={pt.cy}
        r={active ? pt.visual.radius + 1 : pt.visual.radius}
        fill={pt.visual.fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
      <text
        x={pt.labelX}
        y={pt.labelY}
        textAnchor={pt.anchor}
        className={active ? "pm-dot-label is-active" : "pm-dot-label"}
      >
        {pt.label}
      </text>
    </g>
  );
}

function axisEndLabels(
  xAxis: QuadrantAxisSpec,
  yAxis: QuadrantAxisSpec,
  xDomain: { min: number; max: number },
  yDomain: { min: number; max: number },
) {
  return {
    xLeft: xAxis.format(xAxis.lowerRight ? xDomain.max : xDomain.min),
    xRight: xAxis.format(xAxis.lowerRight ? xDomain.min : xDomain.max),
    yTop: yAxis.format(yAxis.higherUp ? yDomain.max : yDomain.min),
    yBot: yAxis.format(yAxis.higherUp ? yDomain.min : yDomain.max),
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
  const svgH = BOUNDS.bottom + 54;
  const { placed, xMed, yMed, medX, medY, xDomain, yDomain } =
    placeQuadrantPoints({ points, xSpec: xAxis, ySpec: yAxis, bounds: BOUNDS });
  const ordered = selectedId
    ? [
        ...placed.filter((p) => p.id !== selectedId),
        ...placed.filter((p) => p.id === selectedId),
      ]
    : placed;
  const activePt =
    placed.find((p) => p.id === hoveredId) ??
    placed.find((p) => p.id === selectedId) ??
    null;
  const ends = axisEndLabels(xAxis, yAxis, xDomain, yDomain);
  const hint =
    emptyHint ??
    (points.length === 0
      ? "No items with enough sample to plot in this view."
      : onSelect
        ? "Hover or click any dot to inspect"
        : "Hover any dot to inspect");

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
            emptyHint={hint}
          />
        </div>
      </div>
      <div className="pm-svg-frame">
        {subtitle && (
          <div className="qs-frame-head">
            <span>{subtitle}</span>
            <span>Top-right = {quadrants.topRight.toLowerCase()}</span>
          </div>
        )}
        <svg
          className="pm-scatter-svg"
          viewBox={`0 0 ${SVG_W} ${svgH}`}
          role="img"
          aria-label={ariaLabel}
        >
          <rect
            x={BOUNDS.left}
            y={BOUNDS.top}
            width={BOUNDS.right - BOUNDS.left}
            height={BOUNDS.bottom - BOUNDS.top}
            fill="var(--color-surface)"
            stroke="var(--color-rule)"
            pointerEvents="none"
          />
          <rect
            x={medX}
            y={BOUNDS.top}
            width={Math.max(0, BOUNDS.right - medX)}
            height={Math.max(0, medY - BOUNDS.top)}
            className="pm-quad-good"
            pointerEvents="none"
          />
          <rect
            x={BOUNDS.left}
            y={medY}
            width={Math.max(0, medX - BOUNDS.left)}
            height={Math.max(0, BOUNDS.bottom - medY)}
            className="pm-quad-watch"
            pointerEvents="none"
          />
          <line
            x1={medX}
            x2={medX}
            y1={BOUNDS.top}
            y2={BOUNDS.bottom}
            className="pm-crosshair"
            pointerEvents="none"
          />
          <line
            x1={BOUNDS.left}
            x2={BOUNDS.right}
            y1={medY}
            y2={medY}
            className="pm-crosshair"
            pointerEvents="none"
          />
          <text
            x={BOUNDS.right - 8}
            y={BOUNDS.top + 16}
            textAnchor="end"
            className="pm-quad-label pm-quad-label-good"
            pointerEvents="none"
          >
            {quadrants.topRight}
          </text>
          <text
            x={BOUNDS.left + 8}
            y={BOUNDS.top + 16}
            textAnchor="start"
            className="pm-quad-label"
            pointerEvents="none"
          >
            {quadrants.topLeft}
          </text>
          <text
            x={BOUNDS.right - 8}
            y={BOUNDS.bottom - 8}
            textAnchor="end"
            className="pm-quad-label"
            pointerEvents="none"
          >
            {quadrants.bottomRight}
          </text>
          <text
            x={BOUNDS.left + 8}
            y={BOUNDS.bottom - 8}
            textAnchor="start"
            className="pm-quad-label pm-quad-label-watch"
            pointerEvents="none"
          >
            {quadrants.bottomLeft}
          </text>

          <text
            x={BOUNDS.left}
            y={BOUNDS.bottom + 18}
            textAnchor="start"
            className="pm-axis-tick"
          >
            {ends.xLeft}
          </text>
          <text
            x={Math.max(BOUNDS.left + 64, Math.min(BOUNDS.right - 64, medX))}
            y={BOUNDS.bottom + 18}
            textAnchor="middle"
            className="pm-axis-tick pm-axis-med"
          >
            Med {xAxis.format(xMed)}
          </text>
          <text
            x={BOUNDS.right}
            y={BOUNDS.bottom + 18}
            textAnchor="end"
            className="pm-axis-tick"
          >
            {ends.xRight}
          </text>
          <text
            x={(BOUNDS.left + BOUNDS.right) / 2}
            y={BOUNDS.bottom + 40}
            textAnchor="middle"
            className="pm-axis-title"
          >
            {xAxis.label}
          </text>

          <text
            x={BOUNDS.left - 8}
            y={BOUNDS.top + 10}
            textAnchor="end"
            className="pm-axis-tick"
          >
            {ends.yTop}
          </text>
          <text
            x={BOUNDS.left - 8}
            y={Math.max(
              BOUNDS.top + 22,
              Math.min(BOUNDS.bottom - 14, medY + 4),
            )}
            textAnchor="end"
            className="pm-axis-tick pm-axis-med"
          >
            {yAxis.format(yMed)}
          </text>
          <text
            x={BOUNDS.left - 8}
            y={BOUNDS.bottom}
            textAnchor="end"
            className="pm-axis-tick"
          >
            {ends.yBot}
          </text>
          <text
            x={18}
            y={(BOUNDS.top + BOUNDS.bottom) / 2}
            textAnchor="middle"
            transform={`rotate(-90 18 ${(BOUNDS.top + BOUNDS.bottom) / 2})`}
            className="pm-axis-title"
          >
            {yAxis.label}
          </text>

          {ordered.map((pt) => (
            <QuadrantDot
              key={pt.id}
              pt={pt}
              selected={pt.id === selectedId}
              hovered={pt.id === hoveredId}
              interactive={Boolean(onSelect)}
              unitLabel={unitLabel}
              onHover={setHoveredId}
              onSelect={onSelect}
            />
          ))}
        </svg>
      </div>
      {footer && <div className="pm-scatter-foot">{footer}</div>}
    </div>
  );
}
