import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DailyChart } from "../charts";
import { QuadrantScatter, type QuadrantPoint } from "./QuadrantScatter";
import {
  PLOT_DATA_PAD,
  applyWarp,
  computeAxisWarp,
  estimateLabelBox,
  findNearbyNeighbors,
  findNearestPoint,
  invertWarp,
  placeQuadrantPoints,
  resolveAxisTickLayout,
  resolveDomain,
  zoomDomain,
  type PlotBounds,
  type QuadrantAxisSpec,
} from "./quadrant-math";
import { resolveDailyZoomCeiling } from "./daily-zoom";
import { RadarProjectSelect, toAllProjectsMedianSpokes } from "./radar-picker";
import { ComparisonRadar } from "./ComparisonRadar";
import { buildRadarGeometry, radarTickPoint } from "./radar-math";

const BOUNDS: PlotBounds = { left: 86, right: 728, top: 28, bottom: 336 };

// Real extreme-outlier Safety dataset from safety?range=30&bucket_class=code_generation
const LIVE_SAFETY_POINTS: QuadrantPoint[] = [
  {
    id: "enaible-analyzers",
    label: "enaible-analyzers",
    x: 11.8,
    y: 115,
    tasks: 575,
    detail: "47 secrets",
  },
  {
    id: "oh-my-pi-config",
    label: "oh-my-pi-config",
    x: 5.9,
    y: 156,
    tasks: 840,
    detail: "25 secrets",
  },
  {
    id: "slop-code-bench",
    label: "slop-code-bench",
    x: 39.2,
    y: 32,
    tasks: 4,
    lowHistory: true,
    detail: "22 secrets",
  },
  {
    id: "agent-introspection",
    label: "agent-introspection",
    x: 1.8,
    y: 25,
    tasks: 2003,
    detail: "10 secrets",
  },
  {
    id: "game-system",
    label: "game-system",
    x: 100.2,
    y: 8,
    tasks: 44,
    detail: "8 secrets",
  },
  {
    id: "ci-gate",
    label: "ci-gate",
    x: 19.6,
    y: 20,
    tasks: 16,
    detail: "5 secrets",
  },
  {
    id: "code-quality-training",
    label: "code-quality-training",
    x: 2.3,
    y: 4,
    tasks: 190,
    detail: "4 secrets",
  },
  {
    id: "pr-lander",
    label: "pr-lander",
    x: 13.1,
    y: 33,
    tasks: 120,
    detail: "2 secrets",
  },
  { id: "agent-rails", label: "agent-rails", x: 7.9, y: 93, tasks: 911 },
  { id: "dot-agents", label: "dot-agents", x: 5.5, y: 4, tasks: 74 },
  {
    id: "research-blog",
    label: "research-blog",
    x: 2207.1,
    y: 1298,
    tasks: 20,
  },
  { id: "raidar", label: "raidar", x: 18.7, y: 13, tasks: 24 },
  { id: "scout", label: "scout", x: 9.0, y: 17, tasks: 33 },
  { id: "skills", label: "skills", x: 14.5, y: 3, tasks: 426 },
];

const SAFETY_X: QuadrantAxisSpec = {
  label: "Safety events per 1k tool calls (cleaner right →)",
  lowerRight: true,
  format: (v) => `${v.toFixed(1)}/1k`,
  readoutFormat: (v) => `${v.toFixed(1)} events/1k calls`,
};

const SAFETY_Y: QuadrantAxisSpec = {
  label: "Secret + PII exposures (fewer up ↑)",
  higherUp: false,
  format: (v) => String(Math.round(v)),
  readoutFormat: (v) => `${Math.round(v)} secret+PII`,
};

describe("QuadrantScatter spread scale, label avoidance, and zoom resilience", () => {
  test("spread symlog scale separates skewed clusters while keeping all outliers truthfully in view", () => {
    const xs = LIVE_SAFETY_POINTS.map((p) => p.x);
    const fullX = resolveDomain(xs, SAFETY_X);
    const warpX = computeAxisWarp(xs, fullX, "spread");
    expect(warpX.kind).toBe("symlog");
    // Exact inverse round-trip
    for (const u of [0, 0.01, 0.1, 0.4, 0.85, 1]) {
      expect(invertWarp(applyWarp(u, warpX), warpX)).toBeCloseTo(u, 6);
    }

    const spread = placeQuadrantPoints({
      points: LIVE_SAFETY_POINTS,
      xSpec: SAFETY_X,
      ySpec: SAFETY_Y,
      bounds: BOUNDS,
      selectedId: "oh-my-pi-config",
      scaleMode: "spread",
      labelMode: "key",
    });

    // Zero offscale clipping in unzoomed spread view: every point renders at a real coordinate
    expect(spread.placed.every((p) => !p.offscale)).toBe(true);
    const outlier = spread.placed.find((p) => p.id === "research-blog")!;
    expect(outlier.cx).toBeGreaterThanOrEqual(BOUNDS.left);
    expect(outlier.cy).toBeLessThanOrEqual(BOUNDS.bottom);

    // Main cluster of 13 inliers expands across >35% of horizontal plot instead of being crushed in 4%
    const inliers = spread.placed.filter((p) => p.id !== "research-blog");
    const xSpanPx =
      Math.max(...inliers.map((p) => p.cx)) -
      Math.min(...inliers.map((p) => p.cx));
    expect(xSpanPx).toBeGreaterThan((BOUNDS.right - BOUNDS.left) * 0.35);

    // Largest dots sorted first so smaller dots paint on top
    expect(spread.placed[0]!.id).toBe("agent-introspection");
    expect(spread.placed[spread.placed.length - 1]!.id).toBe("slop-code-bench");

    // Axis ticks never collide
    const ticks = resolveAxisTickLayout({
      xAxis: SAFETY_X,
      yAxis: SAFETY_Y,
      xDomain: spread.xDomain,
      yDomain: spread.yDomain,
      xWarp: spread.xWarp,
      yWarp: spread.yWarp,
      xMed: spread.xMed,
      yMed: spread.yMed,
      medX: spread.medX,
      medY: spread.medY,
      medXInView: spread.medXInView,
      medYInView: spread.medYInView,
      bounds: BOUNDS,
      dataPad: PLOT_DATA_PAD,
    });
    if (ticks.xMedText) {
      expect(ticks.xMedX).toBeGreaterThan(BOUNDS.left + 40);
      expect(ticks.xMedX).toBeLessThan(BOUNDS.right - 40);
    }
    if (ticks.yMedText) {
      expect(ticks.yMedY).toBeGreaterThanOrEqual(BOUNDS.top + 28);
      expect(ticks.yMedY).toBeLessThanOrEqual(BOUNDS.bottom - 20);
    }

    const html = renderToStaticMarkup(
      <QuadrantScatter
        points={LIVE_SAFETY_POINTS}
        selectedId="oh-my-pi-config"
        onSelect={() => {}}
        ariaLabel="Safety map"
        subtitle="Projects by safety density"
        xAxis={SAFETY_X}
        yAxis={SAFETY_Y}
        quadrants={{
          topRight: "Clean posture",
          topLeft: "Frequent blocks, low leak",
          bottomRight: "Isolated leaks",
          bottomLeft: "High exposure risk",
        }}
      />,
    );
    expect(html).toContain("Spread");
    expect(html).toContain("Linear");
    expect(html).toContain("Key");
    expect(html).toContain("All");
    expect(html).not.toContain("Show all");
    expect(html).not.toContain("Focus cluster");
    expect(html).not.toContain('data-offscale="true"');
    expect(html).toContain('aria-label="Zoom in chart"');
    expect(html).toContain('aria-label="Zoom out chart"');
    expect(html).toContain("840 tasks");
    expect(html).toContain("5.9 events/1k calls");
    expect(html).toContain("156 secret+PII");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
  });

  test("handles all-zero, single-point, dense cluster with zero label/dot overlaps, and Voronoi picking", () => {
    const allZero: QuadrantPoint[] = Array.from({ length: 6 }, (_, i) => ({
      id: `z-${i}`,
      label: `zero-project-${i}`,
      x: 0,
      y: 0,
      tasks: 10 + i,
    }));
    const zeroHtml = renderToStaticMarkup(
      <QuadrantScatter
        points={allZero}
        ariaLabel="Zero test"
        xAxis={SAFETY_X}
        yAxis={SAFETY_Y}
        quadrants={{
          topRight: "Good",
          topLeft: "TL",
          bottomRight: "BR",
          bottomLeft: "Watch",
        }}
      />,
    );
    expect(zeroHtml).not.toContain("NaN");
    expect(zeroHtml).not.toContain("Infinity");

    const single = placeQuadrantPoints({
      points: [{ id: "only", label: "solo", x: 5, y: 10, tasks: 12 }],
      xSpec: SAFETY_X,
      ySpec: SAFETY_Y,
      bounds: BOUNDS,
    });
    expect(single.isWarped).toBe(false);
    expect(Number.isFinite(single.placed[0]!.cx)).toBe(true);
    expect(Number.isFinite(single.placed[0]!.cy)).toBe(true);

    // Dense 25-point cluster: Key mode caps labels, always includes selected, zero pairwise label overlaps
    const dense: QuadrantPoint[] = Array.from({ length: 25 }, (_, i) => ({
      id: `d-${i}`,
      label: `project-cluster-${i}`,
      x: 10 + (i % 5) * 0.2,
      y: 20 + Math.floor(i / 5) * 0.2,
      tasks: 500 - i * 10,
    }));
    const placedDense = placeQuadrantPoints({
      points: dense,
      xSpec: SAFETY_X,
      ySpec: SAFETY_Y,
      bounds: BOUNDS,
      selectedId: "d-24",
      labelMode: "key",
    });
    const shown = placedDense.placed.filter((p) => p.showLabel);
    expect(shown.some((p) => p.id === "d-24")).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(10);

    for (let i = 0; i < shown.length; i += 1) {
      const a = estimateLabelBox(
        shown[i]!.labelX,
        shown[i]!.labelY,
        shown[i]!.anchor,
        shown[i]!.label,
      );
      for (let j = i + 1; j < shown.length; j += 1) {
        const b = estimateLabelBox(
          shown[j]!.labelX,
          shown[j]!.labelY,
          shown[j]!.anchor,
          shown[j]!.label,
        );
        const overlap =
          a.left < b.right &&
          a.right > b.left &&
          a.top < b.bottom &&
          a.bottom > b.top;
        expect(overlap).toBe(false);
      }
    }

    // Voronoi nearest-point picker and stacked neighbor detection
    const target = placedDense.placed[0]!;
    const hit = findNearestPoint(
      placedDense.placed,
      target.cx + 1,
      target.cy + 1,
    );
    expect(hit).not.toBeNull();
    const near = findNearbyNeighbors(placedDense.placed, target.id, 40);
    expect(near.length).toBeGreaterThan(0);

    // zoomDomain shrinks span around anchor and clamps inside fullDomain
    const full = { min: 0, max: 100 };
    const z2 = zoomDomain(full, full, 2, 10);
    expect(z2.min).toBe(0);
    expect(z2.max).toBe(50);
    const z4 = zoomDomain(full, full, 4, 50);
    expect(z4.min).toBe(37.5);
    expect(z4.max).toBe(62.5);
  });

  test("overlapping identical dots resolve consistently with SVG top-most paint order and avoid hover flicker", () => {
    // Mirrors Verification map: multiple 1-task projects stacked at (0%, 100%)
    const stacked: QuadrantPoint[] = [
      {
        id: "research-blog",
        label: "research-blog",
        x: 0,
        y: 100,
        tasks: 1,
        lowHistory: true,
        detail: "0 red · 0 bypasses",
      },
      {
        id: "eval:enaible-sandboxes",
        label: "eval:enaible-sandboxes",
        x: 0,
        y: 100,
        tasks: 1,
        lowHistory: true,
        detail: "0 red · 0 bypasses",
      },
      {
        id: "warrior-cats",
        label: "warrior-cats",
        x: 0,
        y: 100,
        tasks: 1,
        lowHistory: true,
        detail: "0 red · 0 bypasses",
      },
    ];
    const placed = placeQuadrantPoints({
      points: stacked,
      xSpec: {
        label: "Abandoned red + bypass rate",
        lowerRight: true,
        format: (v) => `${v.toFixed(1)}%`,
      },
      ySpec: {
        label: "Verified after edit",
        higherUp: true,
        min: 0,
        max: 100,
        format: (v) => `${Math.round(v)}%`,
      },
      bounds: BOUNDS,
    }).placed;

    const topDomDot = placed[placed.length - 1]!;
    // Exact coordinate & radius tie picks the top-most painted dot (last in placed)
    const initialHit = findNearestPoint(placed, topDomDot.cx, topDomDot.cy);
    expect(initialHit?.id).toBe(topDomDot.id);

    // Passing preferredId preserves the hovered dot across tiny pointer jitter
    const firstDot = placed[0]!;
    const stableHit = findNearestPoint(
      placed,
      firstDot.cx + 0.25,
      firstDot.cy - 0.25,
      30,
      firstDot.id,
    );
    expect(stableHit?.id).toBe(firstDot.id);

    // Fixed-height top bar + non-interactive active overlay + stable dots layer prevent layout shift & hover ping-pong
    const html = renderToStaticMarkup(
      <QuadrantScatter
        points={stacked}
        selectedId="warrior-cats"
        onSelect={() => {}}
        ariaLabel="Verification map"
        subtitle="Project verification discipline vs. abandoned-red & bypass rate"
        xAxis={{
          label: "Abandoned red + bypass rate",
          lowerRight: true,
          format: (v) => `${v.toFixed(1)}%`,
        }}
        yAxis={{
          label: "Verified after edit",
          higherUp: true,
          min: 0,
          max: 100,
          format: (v) => `${Math.round(v)}%`,
        }}
        quadrants={{
          topRight: "Exemplar discipline",
          topLeft: "Verified w/ bypasses",
          bottomRight: "Low verify, low bypass",
          bottomLeft: "Needs guardrails",
        }}
      />,
    );
    expect(html).toContain('class="pm-top-bar qs-top-bar"');
    expect(html).toContain('class="pm-readout qs-readout"');
    expect(html).toContain('class="qs-frame-title"');
    expect(html).toContain(
      'class="qs-active-layer" pointer-events="none" aria-hidden="true"',
    );
    expect(html).toContain('class="qs-labels-layer" pointer-events="none"');
    // All 3 dots remain stably mounted in qs-dots-layer even when one is selected
    for (const pt of stacked) {
      expect(html).toContain(`data-qs-dot-id="${pt.id}"`);
    }
  });
});

describe("DailyChart Y-axis zoom under extreme spikes", () => {
  test("computes stepped Y zoom ceilings and expands to full when base clips off-scale spikes", () => {
    const base = resolveDailyZoomCeiling({
      baseTop: 100,
      rawMax: 95,
      zoomLevel: 0,
    });
    expect(base.top).toBe(100);
    expect(base.canZoomIn).toBe(true);
    expect(base.canZoomOut).toBe(false);

    const zoomedIn = resolveDailyZoomCeiling({
      baseTop: 100,
      rawMax: 95,
      zoomLevel: 2,
    });
    expect(zoomedIn.top).toBe(25);
    expect(zoomedIn.zoomLabel).toBe("4×");
    expect(zoomedIn.canZoomOut).toBe(true);

    const offscale = resolveDailyZoomCeiling({
      baseTop: 20,
      rawMax: 1200,
      zoomLevel: -1,
    });
    expect(offscale.top).toBe(2000);
    expect(offscale.zoomLabel).toBe("Full");

    const rows = [
      { day: "2026-12-01", pii: 2 },
      { day: "2026-12-02", pii: 3 },
      { day: "2026-12-03", pii: 1298 },
      { day: "2026-12-04", pii: 4 },
    ];
    const html = renderToStaticMarkup(
      <DailyChart
        rows={rows}
        series={[{ key: "pii", label: "PII", color: "#7c3aed" }]}
        format={(v) => (v === null ? "—" : String(Math.round(v)))}
        width={640}
        height={160}
        trackTitle="PII / email"
      />,
    );
    expect(html).toContain('aria-label="Zoom in Y-axis"');
    expect(html).toContain('aria-label="Zoom out Y-axis"');
  });
});

describe("ComparisonRadar R1 classic spider layout and RadarProjectSelect", () => {
  test("places ring ticks off spoke axes, keeps inner 0-ring separation, and renders unified dropdown", () => {
    const spokes = [
      {
        id: "verify",
        label: "Verification",
        shortLabel: "Verify",
        score: 100,
        baselineScore: 51,
        rawText: "100% verified",
        baselineText: "51% verified",
        color: "var(--color-cat-1)",
      },
      {
        id: "rules",
        label: "Instructions",
        shortLabel: "Rules",
        score: 100,
        baselineScore: 95,
        rawText: "0.0% ignored",
        baselineText: "1.0% ignored",
        color: "var(--color-cat-2)",
      },
      {
        id: "tools",
        label: "Tool reliability",
        shortLabel: "Tools",
        score: 69,
        baselineScore: 67,
        rawText: "1.7% fail",
        baselineText: "1.9% fail",
        color: "var(--color-cat-3)",
      },
      {
        id: "context",
        label: "Context & cache",
        shortLabel: "Context",
        score: 13,
        baselineScore: 59,
        rawText: "25% cliffs",
        baselineText: "10% cliffs",
        color: "var(--color-cat-4)",
      },
      {
        id: "friction",
        label: "Low friction",
        shortLabel: "Friction",
        score: 29,
        baselineScore: 94,
        rawText: "28.6% corr.",
        baselineText: "2.6% corr.",
        color: "var(--color-cat-5)",
      },
      {
        id: "tokens",
        label: "Token volume & models",
        shortLabel: "Tokens",
        score: 0,
        baselineScore: 74,
        rawText: "45.8M/task",
        baselineText: "3.6M/task",
        color: "var(--color-cat-6)",
      },
    ];

    // Inner 0-ring prevents 0-score vertex from collapsing to center (CX, CY)
    const geom = buildRadarGeometry(spokes, 210, 152, 108, 14);
    const zeroVert = geom.vertices.find((v) => v.spoke.id === "tokens")!;
    expect(
      Math.hypot(zeroVert.pointX! - 210, zeroVert.pointY! - 152),
    ).toBeCloseTo(14, 0);

    // 100 ring tick sits on the bisector between spoke 0 and spoke 1, far from spoke 0 vertex (210, 44)
    const tick100 = radarTickPoint({
      spokesCount: 6,
      pct: 100,
      cx: 210,
      cy: 152,
      maxRadius: 108,
      innerRadius: 14,
    });
    const topVert = geom.vertices[0]!;
    expect(
      Math.hypot(tick100.x - topVert.pointX!, tick100.y - topVert.pointY!),
    ).toBeGreaterThan(40);

    const allSpokes = toAllProjectsMedianSpokes(spokes);
    expect(allSpokes[0]!.score).toBe(51);

    const html = renderToStaticMarkup(
      <>
        <RadarProjectSelect
          projects={[
            { id: "repo-a", label: "repo-a", count: 120, unit: "tasks" },
            { id: "repo-b", label: "repo-b", count: 45, unit: "tasks" },
          ]}
          selectedId="repo-a"
          onSelectLocal={() => {}}
        />
        <ComparisonRadar
          spokes={spokes}
          subjectLabel="repo-a"
          baselineLabel="Active median"
        />
      </>,
    );
    expect(html).toContain("pm-radar-wrap pm-radar-split");
    expect(html).toContain("pm-radar-ring-zero");
    expect(html).toContain("pm-radar-ring-alt");
    expect(html).toContain("cr-ring-tick-halo");
    expect(html).toContain("All projects (2)");
    expect(html).toContain("repo-a (120 tasks)");
    expect(html).toContain("repo-b (45 tasks)");
  });
});
