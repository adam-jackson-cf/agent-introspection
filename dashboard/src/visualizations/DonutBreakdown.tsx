import type { ReactNode } from "react";
import { HoverTip } from "../components";
import { fmtPct } from "../format";
import { useChartInspection } from "./useChartInspection";

export type DonutSlice = {
  id: string;
  label: string;
  labelNode?: ReactNode;
  tip?: ReactNode | string | undefined;
  value: number;
  sharePct: number;
  color: string;
  valueText: string;
  secondaryText?: string | undefined;
  secondarySub?: string | undefined;
};

const RING_SIZE = 160;
const RING_CX = 80;
const RING_CY = 80;
const RING_R = 56;
const RING_STROKE = 22;
const CIRCUMFERENCE = 2 * Math.PI * RING_R;

type ComputedArc = DonutSlice & {
  dash: number;
  offset: number;
};

function computeArcs(slices: DonutSlice[]): ComputedArc[] {
  const total = slices.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  if (total <= 0) return [];
  let acc = 0;
  return slices
    .filter((s) => s.value > 0)
    .map((s) => {
      const frac = s.value / total;
      const dash = Math.max(1.5, frac * CIRCUMFERENCE);
      const offset = -acc * CIRCUMFERENCE;
      acc += frac;
      return { ...s, dash, offset };
    });
}

function DonutSvg({
  arcs,
  centerValue,
  centerCaption,
  activeId,
  pinnedId,
  ariaLabel,
  onHover,
  onPin,
}: {
  arcs: ComputedArc[];
  centerValue: string;
  centerCaption: string;
  activeId: string | null;
  pinnedId: string | null;
  ariaLabel: string;
  onHover: (id: string | null) => void;
  onPin: (id: string) => void;
}) {
  const activeSlice = arcs.find((a) => a.id === activeId) ?? null;
  const shownValue = activeSlice ? fmtPct(activeSlice.sharePct) : centerValue;
  const shownCaption = activeSlice ? activeSlice.label : centerCaption;
  return (
    <div className="db-donut-rail">
      <svg
        width={RING_SIZE}
        height={RING_SIZE}
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        role="img"
        aria-label={ariaLabel}
        className="db-donut-svg"
      >
        <circle
          cx={RING_CX}
          cy={RING_CY}
          r={RING_R}
          fill="none"
          stroke="var(--color-raised)"
          strokeWidth={RING_STROKE}
        />
        <g transform={`rotate(-90 ${RING_CX} ${RING_CY})`}>
          {arcs.map((arc) => {
            const isHot = activeId === arc.id;
            const dimmed = activeId !== null && !isHot;
            return (
              <circle
                key={arc.id}
                cx={RING_CX}
                cy={RING_CY}
                r={RING_R}
                fill="none"
                stroke={arc.color}
                strokeWidth={isHot ? RING_STROKE + 3 : RING_STROKE}
                strokeDasharray={`${arc.dash} ${CIRCUMFERENCE}`}
                strokeDashoffset={arc.offset}
                opacity={dimmed ? 0.35 : 1}
                className="db-arc"
                role="button"
                tabIndex={0}
                aria-pressed={pinnedId === arc.id}
                aria-label={`${arc.label}: ${fmtPct(arc.sharePct)} (${arc.valueText})`}
                onMouseEnter={() => onHover(arc.id)}
                onMouseLeave={() => onHover(null)}
                onClick={() => onPin(arc.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPin(arc.id);
                  }
                }}
              />
            );
          })}
        </g>
        <text
          x={RING_CX}
          y={RING_CY - 2}
          textAnchor="middle"
          className="db-center-val"
        >
          {shownValue}
        </text>
        <text
          x={RING_CX}
          y={RING_CY + 15}
          textAnchor="middle"
          className="db-center-cap"
        >
          {shownCaption.length > 18
            ? `${shownCaption.slice(0, 17)}…`
            : shownCaption}
        </text>
      </svg>
    </div>
  );
}

function DonutSliceLabel({ slice }: { slice: DonutSlice }) {
  const content = slice.labelNode ?? slice.label;
  if (!slice.tip) return <span>{content}</span>;
  return (
    <HoverTip align="left" underline tip={slice.tip}>
      <span tabIndex={0}>{content}</span>
    </HoverTip>
  );
}

function DonutSliceRow({
  slice,
  active,
  hasSecondary,
  onHover,
  onPin,
}: {
  slice: DonutSlice;
  active: string | null;
  hasSecondary: boolean;
  onHover: (id: string | null) => void;
  onPin: (id: string) => void;
}) {
  const isHot = active === slice.id;
  const dimmed = active !== null && !isHot;
  const cls = [
    "db-row",
    hasSecondary ? "db-has-sec" : "",
    isHot ? "is-hot" : "",
    dimmed ? "is-dim" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      role="listitem"
      className={cls}
      onMouseEnter={() => onHover(slice.id)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onPin(slice.id)}
    >
      <span className="db-item-label">
        <i
          className="db-swatch"
          style={{ background: slice.color }}
          aria-hidden="true"
        />
        <DonutSliceLabel slice={slice} />
      </span>
      <span className="db-share-cell">
        <strong>{fmtPct(slice.sharePct)}</strong>
        <span className="db-sub">{slice.valueText}</span>
      </span>
      <div className="db-bar-track">
        <i className="db-bar-mid" />
        <span
          className="db-bar-fill"
          style={{
            width: `${Math.max(1.5, Math.min(100, slice.sharePct))}%`,
            background: slice.color,
          }}
        />
      </div>
      {hasSecondary && (
        <span className="db-sec-cell">
          <strong>{slice.secondaryText ?? "—"}</strong>
          {slice.secondarySub && (
            <span className="db-sub">{slice.secondarySub}</span>
          )}
        </span>
      )}
    </div>
  );
}

export function DonutBreakdown({
  slices,
  centerValue,
  centerCaption,
  itemHeader,
  secondaryHeader,
  ariaLabel,
  footer,
}: {
  slices: DonutSlice[];
  centerValue: string;
  centerCaption: string;
  itemHeader: string;
  secondaryHeader?: string | undefined;
  ariaLabel: string;
  footer?: ReactNode;
}) {
  const {
    active,
    pinned,
    setHovered: onHover,
    togglePin: onPin,
    clearAll: clear,
  } = useChartInspection<string>();
  const arcs = computeArcs(slices);
  const hasSecondary = Boolean(secondaryHeader);
  return (
    <div
      className="db-wrap"
      onKeyDown={(e) => {
        if (e.key === "Escape") clear();
      }}
    >
      <div className="db-split">
        <DonutSvg
          arcs={arcs}
          centerValue={centerValue}
          centerCaption={centerCaption}
          activeId={active}
          pinnedId={pinned}
          ariaLabel={ariaLabel}
          onHover={onHover}
          onPin={onPin}
        />
        <div className="db-table" role="list" aria-label={ariaLabel}>
          <div
            className={hasSecondary ? "db-head db-has-sec" : "db-head"}
            aria-hidden="true"
          >
            <span>{itemHeader}</span>
            <span className="num">Share</span>
            <span className="db-scale-axis">
              <span>0%</span>
              <span>50%</span>
              <span>100%</span>
            </span>
            {hasSecondary && <span className="num">{secondaryHeader}</span>}
          </div>
          {slices.map((slice) => (
            <DonutSliceRow
              key={slice.id}
              slice={slice}
              active={active}
              hasSecondary={hasSecondary}
              onHover={onHover}
              onPin={onPin}
            />
          ))}
        </div>
      </div>
      {footer && <div className="db-foot">{footer}</div>}
    </div>
  );
}
