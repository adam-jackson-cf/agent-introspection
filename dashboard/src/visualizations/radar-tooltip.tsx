import { clampScore, type RadarVertex } from "./radar-math";

export function deltaSummary(
  score: number | null,
  baseline: number | null,
): { text: string; tone: "good" | "flat" | "bad" } {
  if (score === null || baseline === null) return { text: "—", tone: "flat" };
  const diff = Math.round(score - baseline);
  if (diff >= 3) return { text: `+${diff}`, tone: "good" };
  if (diff <= -3) return { text: `${diff}`, tone: "bad" };
  return {
    text: diff === 0 ? "0" : `${diff > 0 ? "+" : ""}${diff}`,
    tone: "flat",
  };
}

export function RadarVertexTooltip({
  vertex,
  pinned,
  radarWidth,
  radarHeight,
}: {
  vertex: RadarVertex;
  pinned: boolean;
  radarWidth: number;
  radarHeight: number;
}) {
  const vx = vertex.pointX ?? vertex.missingX;
  const vy = vertex.pointY ?? vertex.missingY;
  const score = clampScore(vertex.spoke.score);
  const base = clampScore(vertex.spoke.baselineScore);
  const delta = deltaSummary(score, base);
  const leftPct = (vx / radarWidth) * 100;
  const topPct = (vy / radarHeight) * 100;
  const below = topPct < 34;
  return (
    <div
      className={below ? "cr-vertex-tip is-below" : "cr-vertex-tip"}
      role="status"
      style={{
        left: `clamp(120px, ${leftPct.toFixed(1)}%, 100% - 120px)`,
        top: `${topPct.toFixed(1)}%`,
      }}
    >
      <div className="cr-vertex-tip-title">
        <strong>{vertex.spoke.label}</strong>
        {score !== null ? (
          <span className={`cr-delta-${delta.tone}`}>
            {Math.round(score)}/100 ({delta.text})
          </span>
        ) : (
          <span className="cr-delta-missing">
            {vertex.spoke.missingLabel ?? "Not emitted"}
          </span>
        )}
      </div>
      <div className="cr-vertex-tip-sub">
        <span>
          {score !== null
            ? vertex.spoke.rawText
            : "No measured data in current scope"}
        </span>
        {pinned && <span className="cr-vertex-tip-pin">Pinned</span>}
      </div>
    </div>
  );
}

const VERTEX_COLOR: Record<RadarVertex["tone"], string> = {
  good: "var(--color-ok)",
  flat: "var(--color-text-2)",
  bad: "var(--color-err)",
  missing: "var(--color-rule-strong)",
};

function splitSpokeLabel(text: string, anchor: "start" | "middle" | "end") {
  if (anchor === "middle" || text.length <= 12) return [text];
  const idx = text.indexOf(" ");
  return idx > 0 && idx < text.length - 1
    ? [text.slice(0, idx), text.slice(idx + 1)]
    : [text];
}

export function RadarVertexNode({
  v,
  hot,
  onHover,
  onTogglePin,
}: {
  v: RadarVertex;
  hot: boolean;
  onHover: (id: string | null) => void;
  onTogglePin: (id: string | null) => void;
}) {
  const vx = v.pointX ?? v.missingX;
  const vy = v.pointY ?? v.missingY;
  const lines = splitSpokeLabel(v.spoke.shortLabel ?? v.spoke.label, v.anchor);
  const labelY = lines.length > 1 ? v.labelY - 2 : v.labelY + 4;
  return (
    <g
      className="cr-vertex-group"
      onMouseEnter={() => onHover(v.spoke.id)}
      onMouseLeave={() => onHover(null)}
      onClick={(event) => {
        event.stopPropagation();
        onTogglePin(v.spoke.id);
      }}
    >
      <circle cx={vx} cy={vy} r={15} fill="transparent" className="hit" />
      {v.pointX !== null && v.pointY !== null ? (
        <circle
          cx={v.pointX}
          cy={v.pointY}
          r={hot ? 6.5 : 4.8}
          fill={VERTEX_COLOR[v.tone]}
          stroke="var(--color-surface)"
          strokeWidth={1.8}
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
        y={labelY}
        textAnchor={v.anchor}
        className={hot ? "pm-radar-axis is-hot" : "pm-radar-axis"}
      >
        {lines.map((line, i) => (
          <tspan key={line} x={v.labelX} dy={i === 0 ? 0 : 13}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
}
