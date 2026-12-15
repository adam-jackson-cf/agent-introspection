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
  const leftPct = Math.max(14, Math.min(86, (vx / radarWidth) * 100));
  const topPct = (vy / radarHeight) * 100;
  const below = topPct < 34;
  return (
    <div
      className={below ? "cr-vertex-tip is-below" : "cr-vertex-tip"}
      role="status"
      style={{ left: `${leftPct.toFixed(1)}%`, top: `${topPct.toFixed(1)}%` }}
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
