import { fmtCount } from "../format";
import type { PlacedQuadrantPoint, QuadrantAxisSpec } from "./quadrant-math";

const fmtDotUnit = (n: number, unit: string) =>
  `${fmtCount(n)} ${n === 1 && unit.endsWith("s") ? unit.slice(0, -1) : unit}`;

const OFFSCALE_ARROWS = [
  ["↖", "↑", "↗"],
  ["←", "↓", "→"],
  ["↙", "↓", "↘"],
] as const;

function offscaleArrow(
  pt: PlacedQuadrantPoint,
  xSpec: QuadrantAxisSpec,
  ySpec: QuadrantAxisSpec,
): string {
  const dirX = Math.sign(xSpec.lowerRight ? -pt.clippedX : pt.clippedX);
  const dirY = Math.sign(ySpec.higherUp ? -pt.clippedY : pt.clippedY);
  return OFFSCALE_ARROWS[dirY + 1]?.[dirX + 1] ?? "↓";
}

const diamondPoints = (cx: number, cy: number, r: number) =>
  `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;

function formatDotTitle(
  pt: PlacedQuadrantPoint,
  xSpec: QuadrantAxisSpec,
  ySpec: QuadrantAxisSpec,
  unitLabel: string,
) {
  const xStr = (xSpec.readoutFormat ?? xSpec.format)(pt.x);
  const yStr = (ySpec.readoutFormat ?? ySpec.format)(pt.y);
  return `${pt.label} · ${fmtDotUnit(pt.tasks, unitLabel)} · ${xStr} · ${yStr}${pt.offscale ? " (outside zoom)" : ""}`;
}

function QuadrantMarkerShape({
  pt,
  active,
}: {
  pt: PlacedQuadrantPoint;
  active: boolean;
}) {
  const r = active ? pt.visual.radius + 1.2 : pt.visual.radius;
  if (pt.offscale) {
    return (
      <polygon
        points={diamondPoints(pt.cx, pt.cy, Math.max(6, r))}
        className="qs-offscale-marker"
        fill="var(--color-surface)"
        stroke={active ? "var(--color-text)" : "var(--color-muted)"}
        strokeWidth={active ? 2.2 : 1.7}
      />
    );
  }
  return (
    <circle
      cx={pt.cx}
      cy={pt.cy}
      r={r}
      fill={pt.visual.fill}
      fillOpacity={pt.visual.hollow || active ? 1 : 0.86}
      stroke={active ? "var(--color-text)" : pt.visual.stroke}
      strokeWidth={active ? 2 : pt.visual.strokeWidth}
    />
  );
}

export function QuadrantDotMarker({
  pt,
  xSpec,
  ySpec,
  selected,
  hovered,
  dimmed,
  interactive,
  unitLabel,
  onHover,
  onSelect,
}: {
  pt: PlacedQuadrantPoint;
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  selected: boolean;
  hovered: boolean;
  dimmed: boolean;
  interactive: boolean;
  unitLabel: string;
  onHover: (id: string | null) => void;
  onSelect: ((id: string) => void) | undefined;
}) {
  const active = selected || hovered;
  const hitR = Math.max(10, pt.visual.radius + 3);
  const a11yProps = interactive
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-pressed": selected,
      }
    : {};
  const handleSelect = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onSelect?.(pt.id);
  };

  return (
    <g
      {...a11yProps}
      className={
        dimmed
          ? "qs-dot-group pm-dot-group is-dim"
          : "qs-dot-group pm-dot-group"
      }
      data-offscale={pt.offscale ? "true" : undefined}
      aria-label={`${pt.label}: ${fmtDotUnit(pt.tasks, unitLabel)}`}
      onMouseEnter={() => onHover(pt.id)}
      onMouseLeave={() => onHover(null)}
      onClick={handleSelect}
      onKeyDown={(e) => {
        if (interactive && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect?.(pt.id);
        }
      }}
    >
      <title>{formatDotTitle(pt, xSpec, ySpec, unitLabel)}</title>
      <circle cx={pt.cx} cy={pt.cy} r={hitR} fill="transparent" />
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
      <QuadrantMarkerShape pt={pt} active={active} />
    </g>
  );
}

export function QuadrantDotLabel({
  pt,
  xSpec,
  ySpec,
  active,
  dimmed,
  onHover,
  onSelect,
}: {
  pt: PlacedQuadrantPoint;
  xSpec: QuadrantAxisSpec;
  ySpec: QuadrantAxisSpec;
  active: boolean;
  dimmed: boolean;
  onHover: (id: string | null) => void;
  onSelect: ((id: string) => void) | undefined;
}) {
  const labelText = pt.offscale
    ? `${offscaleArrow(pt, xSpec, ySpec)} ${pt.label}`
    : pt.label;
  const cls = active ? "pm-dot-label is-active" : "pm-dot-label";
  return (
    <g
      className={dimmed ? "qs-dot-group is-dim" : "qs-dot-group"}
      onMouseEnter={() => onHover(pt.id)}
      onMouseLeave={() => onHover(null)}
      onClick={(e) => {
        e.stopPropagation();
        onSelect?.(pt.id);
      }}
    >
      {(pt.labelShifted || active) &&
        Math.hypot(pt.leaderX - pt.cx, pt.leaderY - pt.cy) >
          pt.visual.radius + 8 && (
          <line
            x1={pt.cx}
            y1={pt.cy}
            x2={pt.leaderX}
            y2={pt.leaderY}
            className={active ? "qs-leader is-active" : "qs-leader"}
            pointerEvents="none"
          />
        )}
      <text x={pt.labelX} y={pt.labelY} textAnchor={pt.anchor} className={cls}>
        {labelText}
      </text>
    </g>
  );
}

export function QuadrantActiveLayer({
  points,
  xAxis,
  yAxis,
  selectedId,
  hoveredId,
  unitLabel,
  onHover,
  onSelect,
}: {
  points: PlacedQuadrantPoint[];
  xAxis: QuadrantAxisSpec;
  yAxis: QuadrantAxisSpec;
  selectedId?: string | null | undefined;
  hoveredId: string | null;
  unitLabel: string;
  onHover: (id: string | null) => void;
  onSelect: ((id: string) => void) | undefined;
}) {
  const isHovering = hoveredId !== null;
  return (
    <g className="qs-active-layer">
      {points.map((pt) => {
        const isHov = pt.id === hoveredId;
        const isSel = pt.id === selectedId;
        const dimSel = isHovering && !isHov;
        return (
          <g key={`top-${pt.id}`}>
            <QuadrantDotMarker
              pt={pt}
              xSpec={xAxis}
              ySpec={yAxis}
              selected={isSel}
              hovered={isHov}
              dimmed={dimSel}
              interactive={Boolean(onSelect)}
              unitLabel={unitLabel}
              onHover={onHover}
              onSelect={onSelect}
            />
            <QuadrantDotLabel
              pt={pt}
              xSpec={xAxis}
              ySpec={yAxis}
              active={isHov || isSel}
              dimmed={dimSel}
              onHover={onHover}
              onSelect={onSelect}
            />
          </g>
        );
      })}
    </g>
  );
}
