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

function QuadrantMarkerShape({
  pt,
  active,
}: {
  pt: PlacedQuadrantPoint;
  active: boolean;
}) {
  const r = active ? pt.visual.radius + 1 : pt.visual.radius;
  if (pt.offscale) {
    return (
      <polygon
        points={diamondPoints(pt.cx, pt.cy, Math.max(6, r))}
        className="qs-offscale-marker"
        fill="var(--color-surface)"
        stroke={active ? "var(--color-text)" : "var(--color-warn, #b45309)"}
        strokeWidth={active ? 2.2 : 1.8}
      />
    );
  }
  return (
    <circle
      cx={pt.cx}
      cy={pt.cy}
      r={r}
      fill={pt.visual.fill}
      stroke={active ? "var(--color-text)" : pt.visual.stroke}
      strokeWidth={active ? 2 : pt.visual.strokeWidth}
    />
  );
}

function QuadrantDotLabel({
  pt,
  active,
  labelText,
}: {
  pt: PlacedQuadrantPoint;
  active: boolean;
  labelText: string;
}) {
  const cls = active
    ? "pm-dot-label is-active"
    : pt.offscale
      ? "pm-dot-label qs-offscale-label"
      : "pm-dot-label";
  return (
    <>
      {pt.labelShifted && (
        <line
          x1={pt.cx}
          y1={pt.cy}
          x2={pt.labelX}
          y2={pt.labelY - 4}
          className="qs-leader"
          pointerEvents="none"
        />
      )}
      <text x={pt.labelX} y={pt.labelY} textAnchor={pt.anchor} className={cls}>
        {labelText}
      </text>
    </>
  );
}

function formatDotTitle(
  pt: PlacedQuadrantPoint,
  xSpec: QuadrantAxisSpec,
  ySpec: QuadrantAxisSpec,
  unitLabel: string,
) {
  const xStr = (xSpec.readoutFormat ?? xSpec.format)(pt.x);
  const yStr = (ySpec.readoutFormat ?? ySpec.format)(pt.y);
  return `${pt.label} · ${fmtDotUnit(pt.tasks, unitLabel)} · ${xStr} · ${yStr}${pt.offscale ? " (pinned off-scale)" : ""}`;
}

export function QuadrantDot({
  pt,
  xSpec,
  ySpec,
  selected,
  hovered,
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
  interactive: boolean;
  unitLabel: string;
  onHover: (id: string | null) => void;
  onSelect: ((id: string) => void) | undefined;
}) {
  const active = selected || hovered;
  const displayLabel = pt.showLabel || active;
  const a11yProps = interactive
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-pressed": selected,
        className: "qs-dot-group pm-dot-group",
      }
    : {};
  const labelText = pt.offscale
    ? `${offscaleArrow(pt, xSpec, ySpec)} ${pt.label}`
    : pt.label;
  const hitR = Math.max(10, pt.visual.radius + 3);
  const handleSelect = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    onSelect?.(pt.id);
  };

  return (
    <>
      <g
        {...a11yProps}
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
      {displayLabel && (
        <g
          className="qs-dot-group"
          onMouseEnter={() => onHover(pt.id)}
          onMouseLeave={() => onHover(null)}
          onClick={handleSelect}
        >
          <QuadrantDotLabel pt={pt} active={active} labelText={labelText} />
        </g>
      )}
    </>
  );
}
