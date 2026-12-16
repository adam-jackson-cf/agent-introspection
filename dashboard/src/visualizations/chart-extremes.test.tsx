import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DailyChart } from "../charts";
import { QuadrantScatter, type QuadrantPoint } from "./QuadrantScatter";
import {
  detectOutlierFocusDomain,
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

const BOUNDS: PlotBounds = { left: 86, right: 724, top: 24, bottom: 256 };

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

describe("QuadrantScatter data extremes and zoom resilience", () => {
  test("auto-focuses extreme outlier skew, pins outlier to edge, and separates main cluster", () => {
    const xs = LIVE_SAFETY_POINTS.map((p) => p.x);
    const ys = LIVE_SAFETY_POINTS.map((p) => p.y);
    const fullX = resolveDomain(xs, SAFETY_X);
    const fullY = resolveDomain(ys, SAFETY_Y);
    const focusX = detectOutlierFocusDomain(xs, SAFETY_X, fullX);
    const focusY = detectOutlierFocusDomain(ys, SAFETY_Y, fullY);

    expect(focusX.hasOutliers).toBe(true);
    expect(focusY.hasOutliers).toBe(true);
    expect(focusX.domain.max).toBeLessThanOrEqual(150);
    expect(focusY.domain.max).toBeLessThanOrEqual(200);
    expect(focusX.clippedCount).toBe(1);
    expect(focusY.clippedCount).toBe(1);

    const focused = placeQuadrantPoints({
      points: LIVE_SAFETY_POINTS,
      xSpec: SAFETY_X,
      ySpec: SAFETY_Y,
      bounds: BOUNDS,
      xDomainOverride: focusX.domain,
      yDomainOverride: focusY.domain,
      selectedId: "oh-my-pi-config",
    });

    const outlier = focused.placed.find((p) => p.id === "research-blog")!;
    expect(outlier.offscale).toBe(true);
    expect(outlier.cx).toBeGreaterThanOrEqual(BOUNDS.left);
    expect(outlier.cy).toBeLessThanOrEqual(BOUNDS.bottom);

    // Non-outlier projects now span >50% of the horizontal plot instead of being crushed in 4%
    const inliers = focused.placed.filter((p) => !p.offscale);
    expect(inliers.length).toBe(13);
    const xSpanPx =
      Math.max(...inliers.map((p) => p.cx)) -
      Math.min(...inliers.map((p) => p.cx));
    expect(xSpanPx).toBeGreaterThan((BOUNDS.right - BOUNDS.left) * 0.6);

    // Axis ticks never collide or overlap end ticks
    const ticks = resolveAxisTickLayout({
      xAxis: SAFETY_X,
      yAxis: SAFETY_Y,
      xDomain: focused.xDomain,
      yDomain: focused.yDomain,
      xMed: focused.xMed,
      yMed: focused.yMed,
      medX: focused.medX,
      medY: focused.medY,
      medXInView: focused.medXInView,
      medYInView: focused.medYInView,
      bounds: BOUNDS,
    });
    if (ticks.xMedText) {
      expect(ticks.xMedX).toBeGreaterThan(BOUNDS.left + 40);
      expect(ticks.xMedX).toBeLessThan(BOUNDS.right - 40);
    }
    if (ticks.yMedText) {
      expect(ticks.yMedY).toBeGreaterThanOrEqual(BOUNDS.top + 26);
      expect(ticks.yMedY).toBeLessThanOrEqual(BOUNDS.bottom - 16);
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
    expect(html).toContain("Show all (1 outlier)");
    expect(html).toContain('aria-label="Zoom in chart"');
    expect(html).toContain('aria-label="Zoom out chart"');
    expect(html).toContain('data-offscale="true"');
    expect(html).toContain("840 tasks");
    expect(html).toContain("5.9 events/1k calls");
    expect(html).toContain("156 secret+PII");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
  });

  test("handles all-zero, single-point, NaN, and dense 25-point cluster without overlap or NaN", () => {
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
    expect(zeroHtml).not.toContain("Show all");

    const single = placeQuadrantPoints({
      points: [{ id: "only", label: "solo", x: 5, y: 10, tasks: 12 }],
      xSpec: SAFETY_X,
      ySpec: SAFETY_Y,
      bounds: BOUNDS,
    });
    expect(single.hasExtremeOutliers).toBe(false);
    expect(Number.isFinite(single.placed[0]!.cx)).toBe(true);
    expect(Number.isFinite(single.placed[0]!.cy)).toBe(true);

    // Dense cluster of 25 points in one spot produces zero overlapping shown labels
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
    });
    const shown = placedDense.placed.filter((p) => p.showLabel);
    expect(shown.some((p) => p.id === "d-24")).toBe(true);
    expect(shown.length).toBeLessThan(25);

    // zoomDomain shrinks span around anchor and clamps inside fullDomain
    const full = { min: 0, max: 100 };
    const z2 = zoomDomain(full, full, 2, 10);
    expect(z2.min).toBe(0);
    expect(z2.max).toBe(50);
    const z4 = zoomDomain(full, full, 4, 50);
    expect(z4.min).toBe(37.5);
    expect(z4.max).toBe(62.5);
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

describe("ComparisonRadar 2-column split and RadarProjectSelect", () => {
  test("renders pm-radar-split class and unified single dropdown with All projects option", () => {
    const spokes = [
      {
        id: "secret",
        label: "Secret hygiene",
        score: 40,
        baselineScore: 90,
        rawText: "10 (2.0/1k calls)",
        baselineText: "0.2/1k calls",
        color: "var(--color-cat-1)",
      },
    ];
    const allSpokes = toAllProjectsMedianSpokes(spokes);
    expect(allSpokes[0]!.score).toBe(90);
    expect(allSpokes[0]!.rawText).toBe("0.2/1k calls");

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
    expect(html).toContain("All projects (2)");
    expect(html).toContain("repo-a (120 tasks)");
    expect(html).toContain("repo-b (45 tasks)");
  });
});
