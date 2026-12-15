import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Filters, Registry, Row } from "../contracts";
import { ViewContext, type ViewContextValue } from "../components";
import { OverviewHarnessScorecardSection } from "../views/overview/harness-scorecard";
import { ComparisonRadar } from "./ComparisonRadar";
import { DonutBreakdown } from "./DonutBreakdown";
import { QuadrantScatter } from "./QuadrantScatter";
import { evidenceVisual } from "./quadrant-math";
import { buildRadarGeometry, vertexTone } from "./radar-math";

const BASE_FILTERS: Filters = {
  start: "2026-11-01T00:00:00Z",
  end: "2026-12-01T00:00:00Z",
  harness: "",
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const TEST_REGISTRY: Registry = {
  signals: [],
  routes: [],
  strays: [],
  exclusions: [],
  harnesses: [],
  hidden: [],
  support: [
    {
      signal: "instruction.ignored",
      harness: "codex_exec",
      harness_label: "Codex exec",
      alignment: "not applicable",
      route: "",
      note: "Headless one-shot runs have no follow-up prompts.",
    },
    {
      signal: "intent.corrected",
      harness: "codex_exec",
      harness_label: "Codex exec",
      alignment: "not applicable",
      route: "",
      note: "Headless one-shot runs have no follow-up prompts.",
    },
  ],
};

const TEST_CTX: ViewContextValue = {
  registry: TEST_REGISTRY,
  minRateN: 20,
  contributions: {},
  filters: BASE_FILTERS,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => {},
  errors: {},
  taskScope: { filtered: 540, unfiltered: 1200 },
};

describe("QuadrantScatter grayscale + size evidence ramp", () => {
  test("encodes low history hollow and scales grayscale darkness + radius monotonically with volume", () => {
    const low = evidenceVisual(5, 1000, true);
    const mid = evidenceVisual(120, 1000, false);
    const high = evidenceVisual(950, 1000, false);
    expect(low.hollow).toBe(true);
    expect(low.tier).toBe(0);
    expect(mid.hollow).toBe(false);
    expect(high.tier).toBeGreaterThan(mid.tier);
    expect(high.radius).toBeGreaterThan(mid.radius);
    expect(mid.radius).toBeGreaterThan(low.radius);

    const html = renderToStaticMarkup(
      <QuadrantScatter
        points={[
          { id: "a", label: "proj-a", x: 1.2, y: 4.5, tasks: 900 },
          {
            id: "b",
            label: "proj-b",
            x: 6.4,
            y: 12.0,
            tasks: 6,
            lowHistory: true,
          },
        ]}
        selectedId="a"
        onSelect={() => {}}
        ariaLabel="Test quadrant"
        xAxis={{ label: "Tool fail", lowerRight: true, format: (v) => `${v}%` }}
        yAxis={{
          label: "Corrections",
          higherUp: false,
          format: (v) => `${v}%`,
        }}
        quadrants={{
          topRight: "Exemplars",
          topLeft: "Tool drag",
          bottomRight: "Friction",
          bottomLeft: "Needs intervention",
        }}
      />,
    );
    expect(html).toContain("Darker &amp; larger = more tasks");
    expect(html).toContain("Low history");
    expect(html).toContain("proj-a");
    expect(html).toContain("proj-b");
    expect(html).toContain('stroke-dasharray="3 2"');
  });
});

describe("ComparisonRadar strict null-honesty", () => {
  test("leaves polygon edges open across missing spokes and renders hollow dashed markers", () => {
    const spokes = [
      {
        id: "a",
        label: "Verify",
        score: 82,
        baselineScore: 70,
        rawText: "82%",
        color: "var(--color-cat-1)",
      },
      {
        id: "b",
        label: "Instruct",
        score: null,
        baselineScore: 75,
        rawText: "N/A",
        missingLabel: "Not emitted",
        color: "var(--color-cat-2)",
      },
      {
        id: "c",
        label: "Tools",
        score: 90,
        baselineScore: 88,
        rawText: "1.2%",
        color: "var(--color-cat-3)",
      },
      {
        id: "d",
        label: "Context",
        score: 60,
        baselineScore: 72,
        rawText: "12%",
        color: "var(--color-cat-4)",
      },
    ];
    const geom = buildRadarGeometry(spokes, 180, 150, 100);
    expect(geom.closedPath).toBeNull();
    expect(geom.openSegments.length).toBe(2);
    expect(geom.missingCount).toBe(1);
    expect(vertexTone(82, 70)).toBe("good");
    expect(vertexTone(90, 88)).toBe("flat");
    expect(vertexTone(60, 72)).toBe("bad");
    expect(vertexTone(null, 75)).toBe("missing");

    const html = renderToStaticMarkup(
      <ComparisonRadar
        spokes={spokes}
        subjectLabel="Codex"
        baselineLabel="Median"
      />,
    );
    expect(html).toContain("pm-poly-segment");
    expect(html).toContain("pm-radar-dot-missing");
    expect(html).toContain("Not emitted");
    expect(html).not.toContain("cr-poly-subject");
  });
});

describe("DonutBreakdown and Overview By harness visuals", () => {
  test("renders interactive donut slices and ranked breakdown bars", () => {
    const html = renderToStaticMarkup(
      <DonutBreakdown
        slices={[
          {
            id: "code",
            label: "Code repo",
            value: 700,
            sharePct: 70,
            color: "var(--color-cat-1)",
            valueText: "700M",
            secondaryText: "1.2M/task",
          },
          {
            id: "docs",
            label: "Docs",
            value: 300,
            sharePct: 30,
            color: "var(--color-cat-2)",
            valueText: "300M",
            secondaryText: "400K/task",
          },
        ]}
        centerValue="1.0B"
        centerCaption="total tokens"
        itemHeader="Bucket class"
        secondaryHeader="Tokens / task"
        ariaLabel="Bucket class donut"
      />,
    );
    expect(html).toContain("db-donut-svg");
    expect(html).toContain("Code repo");
    expect(html).toContain("1.2M/task");
  });

  test("Overview By harness renders Quadrant + null-honest Radar + Inspect above retained scorecard", () => {
    const rows: Row[] = [
      {
        harness: "claude-code",
        tasks: 320,
        tool_calls: 4200,
        explicit_outcome_calls: 4000,
        failed_tool_calls: 60,
        failure_rate: 1.5,
        edited_source_tasks: 180,
        verified_tasks: 144,
        verify_rate: 80.0,
        assistant_correction_tasks: 12,
        assistant_correction_den: 200,
        assistant_correction_rate: 6.0,
        ignored_instruction_tasks: 8,
        corrected_next_den: 200,
        ignored_instruction_rate: 4.0,
        cache_cliff_tasks: 24,
        cache_cliff_rate: 7.5,
        total_tokens: 320_000_000,
        tokens_per_task: 1_000_000,
      },
      {
        harness: "codex_exec",
        tasks: 120,
        tool_calls: 1500,
        explicit_outcome_calls: 1400,
        failed_tool_calls: 42,
        failure_rate: 3.0,
        edited_source_tasks: 60,
        verified_tasks: 51,
        verify_rate: 85.0,
        cache_cliff_tasks: 6,
        cache_cliff_rate: 5.0,
        total_tokens: 96_000_000,
        tokens_per_task: 800_000,
      },
    ];
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={TEST_CTX}>
        <OverviewHarnessScorecardSection rows={rows} />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Harnesses vs themes");
    expect(html).toContain("Claude Code vs harness median");
    expect(html).toContain("Cross-harness scorecard");
    expect(html).toContain("Inspecting");
    expect(html).not.toContain("chart-scope-badge");
    expect(html).not.toContain("2 active harnesses");
  });
});
