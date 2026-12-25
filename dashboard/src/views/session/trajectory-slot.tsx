import type { OutcomeVisual } from "./model";

export type TrajectorySlotGeometry = {
  x: number;
  cx: number;
  slotW: number;
  barW: number;
  nodeR: number;
  barTop: number;
  barBottom: number;
  railY: number;
  h: number;
  failH: number;
  hasFailedCap: boolean;
  metricColor: string;
  showTick: boolean;
  labelText: string;
};

export function OutcomeNodeSvg({
  cx,
  cy,
  r,
  vis,
  selected,
}: {
  cx: number;
  cy: number;
  r: number;
  vis: OutcomeVisual;
  selected: boolean;
}) {
  const sq = r * 1.8;
  return (
    <g>
      {selected && (
        <circle
          cx={cx}
          cy={cy}
          r={r + 3.4}
          fill="none"
          stroke="var(--color-primary)"
          strokeWidth={1.8}
        />
      )}
      {vis.tier === "critical" ? (
        <rect
          x={cx - sq / 2}
          y={cy - sq / 2}
          width={sq}
          height={sq}
          rx={1}
          fill={vis.swatch}
        />
      ) : vis.tier === "amber" ? (
        <>
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="var(--color-paper)"
            stroke={vis.swatch}
            strokeWidth={1.5}
          />
          <path
            d={`M ${cx} ${cy - r} A ${r} ${r} 0 0 0 ${cx} ${cy + r} Z`}
            fill={vis.swatch}
          />
        </>
      ) : vis.tier === "healthy" ? (
        <circle cx={cx} cy={cy} r={r} fill={vis.swatch} />
      ) : (
        <circle
          cx={cx}
          cy={cy}
          r={Math.max(2.2, r - 0.4)}
          fill="var(--color-paper)"
          stroke={vis.swatch}
          strokeWidth={1.5}
        />
      )}
    </g>
  );
}

function SlotMetricBars({
  slot,
  barOpacity,
  nodeOpacity,
}: {
  slot: TrajectorySlotGeometry;
  barOpacity: number;
  nodeOpacity: number;
}) {
  const capY = Math.max(slot.barTop + 3, slot.barBottom - slot.h - 6);
  const barX = slot.cx - slot.barW / 2;
  return (
    <>
      {slot.h > 0 && (
        <rect
          x={barX}
          y={slot.barBottom - slot.h}
          width={slot.barW}
          height={slot.h}
          rx={1.5}
          fill={slot.metricColor}
          opacity={barOpacity}
        />
      )}
      {slot.failH > 0 && (
        <rect
          x={barX}
          y={slot.barBottom - slot.failH}
          width={slot.barW}
          height={slot.failH}
          rx={1}
          fill="var(--color-status-stray-unexplained)"
          opacity={nodeOpacity}
        />
      )}
      {slot.hasFailedCap && (
        <path
          d={`M ${slot.cx} ${capY - 3} L ${slot.cx + 3.2} ${capY + 2.4} L ${slot.cx - 3.2} ${capY + 2.4} Z`}
          fill="var(--color-status-stray-unexplained)"
          opacity={nodeOpacity}
        />
      )}
    </>
  );
}

export function TrajectorySlotSvg({
  turn,
  slot,
  state,
  onHover,
  onSelect,
}: {
  turn: { idx: number; turnNumber: number; outcomeVis: OutcomeVisual };
  slot: TrajectorySlotGeometry;
  state: { isSelected: boolean; isHovered: boolean; dimmed: boolean };
  onHover: (idx: number | null) => void;
  onSelect: () => void;
}) {
  const highlighted = state.isSelected || state.isHovered;
  const slotFill = state.isSelected
    ? "var(--color-selection)"
    : "var(--color-raised)";
  const barOpacity = state.dimmed ? 0.3 : 0.92;
  const nodeOpacity = state.dimmed ? 0.45 : 1;
  return (
    <g
      className="ses-bar-hit"
      role="button"
      tabIndex={0}
      aria-pressed={state.isSelected}
      aria-label={slot.labelText}
      onMouseEnter={() => onHover(turn.idx)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(turn.idx)}
      onBlur={() => onHover(null)}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <rect
        x={slot.x}
        y={slot.barTop - 4}
        width={slot.slotW}
        height={slot.railY - slot.barTop + 24}
        fill={slotFill}
        opacity={highlighted ? 0.75 : 0}
        className="ses-bar-focus-ring"
      />
      <SlotMetricBars
        slot={slot}
        barOpacity={barOpacity}
        nodeOpacity={nodeOpacity}
      />
      <g opacity={nodeOpacity}>
        <OutcomeNodeSvg
          cx={slot.cx}
          cy={slot.railY}
          r={slot.nodeR}
          vis={turn.outcomeVis}
          selected={state.isSelected}
        />
      </g>
      {slot.showTick && (
        <text
          x={slot.cx}
          y={198}
          textAnchor="middle"
          className="ses-svg-tick"
          aria-hidden="true"
        >
          T{turn.turnNumber}
        </text>
      )}
    </g>
  );
}
