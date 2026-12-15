import { useState, type ReactNode } from "react";
import { HoverTip } from "../components";
import {
  buildRadarGeometry,
  clampScore,
  type RadarSpoke,
  type RadarVertex,
} from "./radar-math";
import { deltaSummary, RadarVertexTooltip } from "./radar-tooltip";

export type { RadarSpoke };

const RADAR_W = 420;
const RADAR_H = 308;
const CX = 210;
const CY = 154;
const MAX_R = 96;
const RINGS = [100, 75, 50, 25];

function ringPolygon(n: number, pct: number): string {
  const r = (pct / 100) * MAX_R;
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, n);
    return `${(CX + r * Math.cos(a)).toFixed(1)},${(CY + r * Math.sin(a)).toFixed(1)}`;
  }).join(" ");
}

const VERTEX_COLOR: Record<RadarVertex["tone"], string> = {
  good: "var(--color-ok)",
  flat: "var(--color-text-2)",
  bad: "var(--color-err)",
  missing: "var(--color-rule-strong)",
};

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
  const geom = buildRadarGeometry(spokes, CX, CY, MAX_R);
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
          {RINGS.map((pct) => (
            <polygon
              key={pct}
              points={ringPolygon(spokes.length, pct)}
              className={
                pct === 100
                  ? "pm-radar-ring pm-radar-ring-outer"
                  : "pm-radar-ring"
              }
            />
          ))}
          {RINGS.map((pct) => (
            <text
              key={`t-${pct}`}
              x={CX + 4}
              y={CY - (pct / 100) * MAX_R + 12}
              className="pm-radar-ring-tick"
            >
              {pct}
            </text>
          ))}
          {geom.vertices.map((v) => (
            <line
              key={`s-${v.spoke.id}`}
              x1={CX}
              y1={CY}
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
          {geom.vertices.map((v) => {
            const hot = hotId === v.spoke.id;
            const vx = v.pointX ?? v.missingX;
            const vy = v.pointY ?? v.missingY;
            return (
              <g
                key={`v-${v.spoke.id}`}
                className="cr-vertex-group"
                onMouseEnter={() => onHover(v.spoke.id)}
                onMouseLeave={() => onHover(null)}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePin(v.spoke.id);
                }}
              >
                <circle
                  cx={vx}
                  cy={vy}
                  r={15}
                  fill="transparent"
                  className="hit"
                />
                {v.pointX !== null && v.pointY !== null ? (
                  <circle
                    cx={v.pointX}
                    cy={v.pointY}
                    r={hot ? 6.5 : 4.8}
                    fill={VERTEX_COLOR[v.tone]}
                    stroke="var(--color-surface)"
                    strokeWidth={1.6}
                  />
                ) : (
                  <circle
                    cx={v.missingX}
                    cy={v.missingY}
                    r={hot ? 6 : 4.5}
                    className="pm-radar-dot-missing"
                  />
                )}
                <text
                  x={v.labelX}
                  y={v.labelY + 4}
                  textAnchor={v.anchor}
                  className={hot ? "pm-radar-axis is-hot" : "pm-radar-axis"}
                >
                  {v.spoke.shortLabel ?? v.spoke.label}
                </text>
              </g>
            );
          })}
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
