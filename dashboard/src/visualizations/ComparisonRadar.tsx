import { useState, type ReactNode } from "react";
import { HoverTip } from "../components";
import {
  buildRadarGeometry,
  clampScore,
  radarScoreRadius,
  radarTickPoint,
  type RadarSpoke,
} from "./radar-math";
import {
  deltaSummary,
  RadarVertexNode,
  RadarVertexTooltip,
} from "./radar-tooltip";

export type { RadarSpoke };

const RADAR_W = 420;
const RADAR_H = 308;
const CX = 210;
const CY = 154;
const MAX_R = 108;
const INNER_R = 14;
const RING_BANDS = [100, 75, 50, 25, 0] as const;
const RING_TICKS = [100, 75, 50, 25] as const;

const RING_CLASS: Record<number, string> = {
  100: "pm-radar-ring pm-radar-ring-outer",
  75: "pm-radar-ring pm-radar-ring-alt",
  50: "pm-radar-ring pm-radar-ring-even",
  25: "pm-radar-ring pm-radar-ring-alt",
  0: "pm-radar-ring pm-radar-ring-zero",
};

function ringPolygon(n: number, pct: number): string {
  const r = radarScoreRadius(pct, MAX_R, INNER_R);
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, n);
    return `${(CX + r * Math.cos(a)).toFixed(1)},${(CY + r * Math.sin(a)).toFixed(1)}`;
  }).join(" ");
}

function RadarSvg({
  spokes,
  subjectLabel,
  baselineLabel,
  stageTitle,
  hotId,
  pinnedId,
  onHover,
  onTogglePin,
}: {
  spokes: RadarSpoke[];
  subjectLabel: string;
  baselineLabel: string;
  stageTitle?: string | undefined;
  hotId: string | null;
  pinnedId: string | null;
  onHover: (id: string | null) => void;
  onTogglePin: (id: string | null) => void;
}) {
  const geom = buildRadarGeometry(spokes, CX, CY, MAX_R, INNER_R);
  const activeVertex =
    hotId !== null
      ? (geom.vertices.find((v) => v.spoke.id === hotId) ?? null)
      : null;

  return (
    <div className="pm-radar-stage">
      <div className="pm-radar-stage-head">
        <span>{stageTitle ?? "Calibrated 0–100 (outward = healthier)"}</span>
        <div className="pm-radar-legend">
          <span>
            <i className="cr-legend-line" />
            {subjectLabel}
          </span>
          <span>
            <i className="cr-legend-dash" />
            {baselineLabel}
          </span>
        </div>
      </div>
      <div className="cr-radar-canvas">
        <svg
          className="pm-radar-svg"
          viewBox={`0 0 ${RADAR_W} ${RADAR_H}`}
          role="img"
          aria-label={`${subjectLabel} vs ${baselineLabel} radar across ${spokes.length} pillars`}
          onClick={() => onTogglePin(null)}
        >
          {RING_BANDS.map((pct) => (
            <polygon
              key={pct}
              points={ringPolygon(spokes.length, pct)}
              className={RING_CLASS[pct]}
            />
          ))}
          {geom.vertices.map((v) => (
            <line
              key={`s-${v.spoke.id}`}
              x1={v.innerX}
              y1={v.innerY}
              x2={v.axisX}
              y2={v.axisY}
              className={
                hotId === v.spoke.id
                  ? "pm-radar-spoke is-hot"
                  : "pm-radar-spoke"
              }
            />
          ))}
          {geom.baselineClosedPath && (
            <polygon
              points={geom.baselineClosedPath}
              className="cr-poly-baseline"
            />
          )}
          {geom.baselineOpenSegments.map((d) => (
            <path key={`bs-${d}`} d={d} className="cr-poly-baseline" />
          ))}
          {geom.closedPath && (
            <polygon points={geom.closedPath} className="cr-poly-subject" />
          )}
          {geom.openSegments.map((d) => (
            <path key={`ms-${d}`} d={d} className="pm-poly-segment" />
          ))}
          {RING_TICKS.map((pct) => {
            const tp = radarTickPoint({
              spokesCount: spokes.length,
              pct,
              cx: CX,
              cy: CY,
              maxRadius: MAX_R,
              innerRadius: INNER_R,
            });
            return (
              <text
                key={`t-${pct}`}
                x={tp.x}
                y={tp.y + 3}
                textAnchor="middle"
                className="pm-radar-ring-tick cr-ring-tick-halo"
                pointerEvents="none"
              >
                {pct}
              </text>
            );
          })}
          {geom.vertices.map((v) => (
            <RadarVertexNode
              key={`v-${v.spoke.id}`}
              v={v}
              hot={hotId === v.spoke.id}
              onHover={onHover}
              onTogglePin={onTogglePin}
            />
          ))}
        </svg>
        {activeVertex && (
          <RadarVertexTooltip
            vertex={activeVertex}
            pinned={pinnedId === activeVertex.spoke.id}
            radarWidth={RADAR_W}
            radarHeight={RADAR_H}
          />
        )}
      </div>
      {geom.missingCount > 0 && (
        <p className="qs-empty-note">
          Dashed hollow markers show pillars not emitted or below sample
          threshold — polygon edges stay open rather than imputing zero.
        </p>
      )}
    </div>
  );
}

function formatBarTip(
  spoke: RadarSpoke,
  score: number | null,
  base: number | null,
): string {
  if (score === null)
    return `${spoke.label}: ${spoke.missingLabel ?? "Not emitted"}`;
  const basePart = base !== null ? ` vs baseline ${Math.round(base)}/100` : "";
  return `${spoke.label}: score ${Math.round(score)}/100${basePart}`;
}

function PillarRow({
  spoke,
  hot,
  onHover,
  renderLabel,
}: {
  spoke: RadarSpoke;
  hot: boolean;
  onHover: (id: string | null) => void;
  renderLabel?: ((spoke: RadarSpoke) => ReactNode) | undefined;
}) {
  const score = clampScore(spoke.score);
  const base = clampScore(spoke.baselineScore);
  const delta = deltaSummary(score, base);
  const labelNode = renderLabel ? (
    renderLabel(spoke)
  ) : (
    <span>{spoke.label}</span>
  );
  const observed =
    score === null ? (spoke.missingLabel ?? "Not emitted") : spoke.rawText;

  return (
    <div
      className={hot ? "cr-pillar-row is-hot" : "cr-pillar-row"}
      role="listitem"
      onMouseEnter={() => onHover(spoke.id)}
      onMouseLeave={() => onHover(null)}
    >
      {spoke.desc ? (
        <HoverTip align="left" tip={spoke.desc}>
          {labelNode}
        </HoverTip>
      ) : (
        labelNode
      )}
      <span className="pm-pillar-metric">{observed}</span>
      <div className="pm-pillar-bar-cell">
        <HoverTip
          align="left"
          underline={false}
          tip={formatBarTip(spoke, score, base)}
        >
          <div className="pm-pillar-track" tabIndex={0}>
            {score !== null && (
              <span
                className="pm-pillar-fill"
                style={{
                  width: `${Math.max(2, score)}%`,
                  background: spoke.color,
                }}
              />
            )}
            {base !== null && (
              <i className="pm-pillar-med-mark" style={{ left: `${base}%` }} />
            )}
          </div>
        </HoverTip>
      </div>
      <span className="pm-pillar-score-num">
        {score !== null ? Math.round(score) : "—"}
      </span>
      <span className={`pm-pillar-delta cr-delta-${delta.tone}`}>
        {delta.text}
      </span>
    </div>
  );
}

export function ComparisonRadar({
  spokes,
  subjectLabel,
  baselineLabel,
  stageTitle,
  renderLabel,
}: {
  spokes: RadarSpoke[];
  subjectLabel: string;
  baselineLabel: string;
  stageTitle?: string | undefined;
  renderLabel?: ((spoke: RadarSpoke) => ReactNode) | undefined;
}) {
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const activeId = hoverId ?? pinnedId;
  const togglePin = (id: string | null) =>
    setPinnedId((cur) => (id === null || cur === id ? null : id));
  return (
    <div className="pm-radar-wrap pm-radar-split">
      <RadarSvg
        spokes={spokes}
        subjectLabel={subjectLabel}
        baselineLabel={baselineLabel}
        stageTitle={stageTitle}
        hotId={activeId}
        pinnedId={pinnedId}
        onHover={setHoverId}
        onTogglePin={togglePin}
      />
      <div
        className="pm-pillar-table"
        role="list"
        aria-label={`${subjectLabel} pillar breakdown`}
      >
        <div className="cr-pillar-head-row" aria-hidden="true">
          <span>Pillar</span>
          <span className="num">Observed</span>
          <span>Score (0–100)</span>
          <span className="num">Pts</span>
          <span className="num">vs Med</span>
        </div>
        {spokes.map((spoke) => (
          <PillarRow
            key={spoke.id}
            spoke={spoke}
            hot={activeId === spoke.id}
            onHover={setHoverId}
            renderLabel={renderLabel}
          />
        ))}
      </div>
    </div>
  );
}
