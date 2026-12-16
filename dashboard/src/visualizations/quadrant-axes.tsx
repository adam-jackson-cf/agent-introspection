import type { AxisTickLayout, PlotBounds } from "./quadrant-math";

export type QuadrantLabels = {
  topRight: string;
  topLeft: string;
  bottomRight: string;
  bottomLeft: string;
};

export function QuadrantAxesLayer({
  bounds,
  medX,
  medY,
  medXInView,
  medYInView,
  quadrants,
  ticks,
  xLabel,
  yLabel,
}: {
  bounds: PlotBounds;
  medX: number;
  medY: number;
  medXInView: boolean;
  medYInView: boolean;
  quadrants: QuadrantLabels;
  ticks: AxisTickLayout;
  xLabel: string;
  yLabel: string;
}) {
  return (
    <>
      <rect
        x={bounds.left}
        y={bounds.top}
        width={bounds.right - bounds.left}
        height={bounds.bottom - bounds.top}
        fill="var(--color-surface)"
        stroke="var(--color-rule)"
        pointerEvents="none"
      />
      <rect
        x={medX}
        y={bounds.top}
        width={Math.max(0, bounds.right - medX)}
        height={Math.max(0, medY - bounds.top)}
        className="pm-quad-good"
        pointerEvents="none"
      />
      <rect
        x={bounds.left}
        y={medY}
        width={Math.max(0, medX - bounds.left)}
        height={Math.max(0, bounds.bottom - medY)}
        className="pm-quad-watch"
        pointerEvents="none"
      />
      {medXInView && (
        <line
          x1={medX}
          x2={medX}
          y1={bounds.top}
          y2={bounds.bottom}
          className="pm-crosshair"
          pointerEvents="none"
        />
      )}
      {medYInView && (
        <line
          x1={bounds.left}
          x2={bounds.right}
          y1={medY}
          y2={medY}
          className="pm-crosshair"
          pointerEvents="none"
        />
      )}
      <text
        x={bounds.right - 8}
        y={bounds.top + 16}
        textAnchor="end"
        className="pm-quad-label pm-quad-label-good"
        pointerEvents="none"
      >
        {quadrants.topRight}
      </text>
      <text
        x={bounds.left + 8}
        y={bounds.top + 16}
        textAnchor="start"
        className="pm-quad-label"
        pointerEvents="none"
      >
        {quadrants.topLeft}
      </text>
      <text
        x={bounds.right - 8}
        y={bounds.bottom - 8}
        textAnchor="end"
        className="pm-quad-label"
        pointerEvents="none"
      >
        {quadrants.bottomRight}
      </text>
      <text
        x={bounds.left + 8}
        y={bounds.bottom - 8}
        textAnchor="start"
        className="pm-quad-label pm-quad-label-watch"
        pointerEvents="none"
      >
        {quadrants.bottomLeft}
      </text>

      <text
        x={bounds.left}
        y={bounds.bottom + 18}
        textAnchor="start"
        className="pm-axis-tick"
      >
        {ticks.xLeft}
      </text>
      {ticks.xMedText && (
        <text
          x={ticks.xMedX}
          y={bounds.bottom + 18}
          textAnchor="middle"
          className="pm-axis-tick pm-axis-med"
        >
          {ticks.xMedText}
        </text>
      )}
      <text
        x={bounds.right}
        y={bounds.bottom + 18}
        textAnchor="end"
        className="pm-axis-tick"
      >
        {ticks.xRight}
      </text>
      <text
        x={(bounds.left + bounds.right) / 2}
        y={bounds.bottom + 40}
        textAnchor="middle"
        className="pm-axis-title"
      >
        {xLabel}
      </text>

      <text
        x={bounds.left - 8}
        y={bounds.top + 10}
        textAnchor="end"
        className="pm-axis-tick"
      >
        {ticks.yTop}
      </text>
      {ticks.yMedText && (
        <text
          x={bounds.left - 8}
          y={ticks.yMedY}
          textAnchor="end"
          className="pm-axis-tick pm-axis-med"
        >
          {ticks.yMedText}
        </text>
      )}
      <text
        x={bounds.left - 8}
        y={bounds.bottom}
        textAnchor="end"
        className="pm-axis-tick"
      >
        {ticks.yBot}
      </text>
      <text
        x={18}
        y={(bounds.top + bounds.bottom) / 2}
        textAnchor="middle"
        transform={`rotate(-90 18 ${(bounds.top + bounds.bottom) / 2})`}
        className="pm-axis-title"
      >
        {yLabel}
      </text>
    </>
  );
}
