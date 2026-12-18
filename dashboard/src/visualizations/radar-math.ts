export type RadarSpoke = {
  id: string;
  label: string;
  shortLabel?: string | undefined;
  score: number | null;
  baselineScore: number | null;
  rawText: string;
  baselineText?: string | undefined;
  missingLabel?: string | undefined;
  color: string;
  desc?: string | undefined;
};

export type RadarVertex = {
  spoke: RadarSpoke;
  angle: number;
  innerX: number;
  innerY: number;
  axisX: number;
  axisY: number;
  labelX: number;
  labelY: number;
  anchor: "start" | "middle" | "end";
  pointX: number | null;
  pointY: number | null;
  baseX: number | null;
  baseY: number | null;
  missingX: number;
  missingY: number;
  tone: "good" | "flat" | "bad" | "missing";
};

export type RadarGeometry = {
  vertices: RadarVertex[];
  closedPath: string | null;
  openSegments: string[];
  baselineClosedPath: string | null;
  baselineOpenSegments: string[];
  missingCount: number;
};

export function clampScore(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

export function vertexTone(
  score: number | null,
  baseline: number | null,
): "good" | "flat" | "bad" | "missing" {
  if (score === null) return "missing";
  if (baseline === null) return "flat";
  const diff = score - baseline;
  if (diff >= 3) return "good";
  if (diff <= -3) return "bad";
  return "flat";
}

export function radarScoreRadius(
  pct: number,
  maxRadius: number,
  innerRadius = 0,
): number {
  const clamped = Math.max(0, Math.min(100, pct));
  return innerRadius + (clamped / 100) * (maxRadius - innerRadius);
}

export function radarTickPoint(opts: {
  spokesCount: number;
  pct: number;
  cx: number;
  cy: number;
  maxRadius: number;
  innerRadius: number;
}): { x: number; y: number } {
  const n = Math.max(3, opts.spokesCount);
  // Bisector midway between spoke 0 (top) and spoke 1: zero spokes or vertices sit here
  const bisector = -Math.PI / 2 + Math.PI / n;
  const r = radarScoreRadius(opts.pct, opts.maxRadius, opts.innerRadius);
  const apothem = r * Math.cos(Math.PI / n);
  return {
    x: Math.round((opts.cx + apothem * Math.cos(bisector)) * 10) / 10,
    y: Math.round((opts.cy + apothem * Math.sin(bisector)) * 10) / 10,
  };
}

function polarPoint(
  cx: number,
  cy: number,
  radius: number,
  angle: number,
): [number, number] {
  return [
    Math.round((cx + radius * Math.cos(angle)) * 10) / 10,
    Math.round((cy + radius * Math.sin(angle)) * 10) / 10,
  ];
}

function buildPaths(coords: ([number, number] | null)[]): {
  closed: string | null;
  segments: string[];
} {
  if (coords.length >= 3 && coords.every((c) => c !== null)) {
    const pts = coords.map((c) => `${c![0]},${c![1]}`).join(" ");
    return { closed: pts, segments: [] };
  }
  const segments: string[] = [];
  const n = coords.length;
  for (let i = 0; i < n; i += 1) {
    const a = coords[i];
    const b = coords[(i + 1) % n];
    if (a && b) {
      segments.push(`M ${a[0]} ${a[1]} L ${b[0]} ${b[1]}`);
    }
  }
  return { closed: null, segments };
}

export function buildRadarGeometry(
  spokes: RadarSpoke[],
  cx: number,
  cy: number,
  maxRadius: number,
  innerRadius = 0,
): RadarGeometry {
  const n = Math.max(1, spokes.length);
  const labelRadius = maxRadius + 19;
  const vertices: RadarVertex[] = spokes.map((spoke, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / n;
    const [innerX, innerY] = polarPoint(cx, cy, innerRadius, angle);
    const [axisX, axisY] = polarPoint(cx, cy, maxRadius, angle);
    const [labelX, labelY] = polarPoint(cx, cy, labelRadius, angle);
    const cos = Math.cos(angle);
    const anchor: "start" | "middle" | "end" =
      Math.abs(cos) < 0.2 ? "middle" : cos > 0 ? "start" : "end";
    const s = clampScore(spoke.score);
    const b = clampScore(spoke.baselineScore);
    const pt =
      s !== null
        ? polarPoint(cx, cy, radarScoreRadius(s, maxRadius, innerRadius), angle)
        : null;
    const bp =
      b !== null
        ? polarPoint(cx, cy, radarScoreRadius(b, maxRadius, innerRadius), angle)
        : null;
    const [missingX, missingY] = polarPoint(
      cx,
      cy,
      radarScoreRadius(50, maxRadius, innerRadius),
      angle,
    );
    return {
      spoke,
      angle,
      innerX,
      innerY,
      axisX,
      axisY,
      labelX,
      labelY,
      anchor,
      pointX: pt ? pt[0] : null,
      pointY: pt ? pt[1] : null,
      baseX: bp ? bp[0] : null,
      baseY: bp ? bp[1] : null,
      missingX,
      missingY,
      tone: vertexTone(s, b),
    };
  });

  const mainCoords = vertices.map((v): [number, number] | null =>
    v.pointX !== null && v.pointY !== null ? [v.pointX, v.pointY] : null,
  );
  const baseCoords = vertices.map((v): [number, number] | null =>
    v.baseX !== null && v.baseY !== null ? [v.baseX, v.baseY] : null,
  );
  const main = buildPaths(mainCoords);
  const base = buildPaths(baseCoords);
  const missingCount = vertices.filter((v) => v.tone === "missing").length;

  return {
    vertices,
    closedPath: main.closed,
    openSegments: main.segments,
    baselineClosedPath: base.closed,
    baselineOpenSegments: base.segments,
    missingCount,
  };
}
