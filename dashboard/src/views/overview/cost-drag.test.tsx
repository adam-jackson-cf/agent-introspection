import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Registry, Row } from "../../contracts";
import {
  buildThemeCostDrivers,
  buildWorkSlices,
  OverviewCostDragSection,
} from "./cost-drag";
import {
  RADAR_H,
  RADAR_PILLAR_LABELS,
  RADAR_W,
  radarSpokeGeometry,
} from "./portfolio-map";
import Overview from ".";

const CTX: ViewContextValue = {
  registry: {
    signals: [
      {
        signal: "overview.theme_trends",
        scope: "harness",
        view: "overview",
        view_title: "Overview",
        title: "Theme and bucket trends",
        question: "Which themes are worsening?",
        unit: "percent",
        formula: "recent_rate / prior_rate",
      },
    ],
    harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
    support: [],
    routes: [],
    strays: [],
    exclusions: [],
    hidden: [],
  } as unknown as Registry,
  contributions: {},
  filters: {
    start: "2026-11-26T00:00:00.000Z",
    end: "2026-12-10T00:00:00.000Z",
    harness: "",
    range: 14,
    window_mode: "calendar",
  },
  minRateN: 20,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => {},
  errors: {},
};

describe("overview-cost-drag buildWorkSlices", () => {
  test("preserves disappearing prior-only categories in the prior share denominator", () => {
    const rows: Row[] = [
      {
        task_type: "feature",
        tasks: 25,
        total_tokens: 1_000_000,
        duration_seconds: 100,
        tokens_per_task: 40_000,
        seconds_per_task: 4,
        top_project: "repo-a",
        prior_tasks: 10,
        prior_tokens: 100_000,
        prior_duration_seconds: 10,
      },
      {
        task_type: "docs",
        tasks: 0,
        total_tokens: 0,
        duration_seconds: 0,
        tokens_per_task: null,
        seconds_per_task: null,
        top_project: "",
        prior_tasks: 90,
        prior_tokens: 900_000,
        prior_duration_seconds: 90,
      },
    ];
    const { slices } = buildWorkSlices(rows, "tokens", "all");
    expect(slices).toHaveLength(1);
    expect(slices[0]!.key).toBe("feature");
    expect(slices[0]!.sharePct).toBeCloseTo(100, 1);
    expect(slices[0]!.priorSharePct).toBeCloseTo(10, 1);
    expect(slices[0]!.trend.kind).toBe("rising");
  });

  test("renders Token volume labels and upfront USD-omission note on Cost & drag", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <OverviewCostDragSection
          workRows={[
            {
              task_type: "feature",
              tasks: 25,
              total_tokens: 1_000_000,
              duration_seconds: 100,
              tokens_per_task: 40_000,
              seconds_per_task: 4,
              top_project: "repo-a",
              prior_tasks: 20,
              prior_tokens: 800_000,
              prior_duration_seconds: 80,
            },
          ]}
          driverRows={[]}
          projectRows={[]}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Token volume by work type");
    expect(html).not.toContain("Spend by work type");
    expect(html).toContain("Why tokens, not USD");
    expect(html).toContain("cached input (~97%)");
    expect(html).toContain("subscription plans (Max/Pro/Enterprise)");
    expect(html).toContain("diagnose session");
  });

  test("renders Verification cost driver row with tokens, tasks, and verify runtime", () => {
    const driverRows: Row[] = [
      {
        total_tasks: 100,
        total_tokens: 10_000_000,
        total_duration_seconds: 3600,
        prior_total_tasks: 80,
        prior_total_tokens: 8_000_000,
        prior_total_duration_seconds: 3000,
        verify_tasks: 42,
        verify_tokens: 4_500_000,
        prior_verify_tokens: 3_200_000,
        no_verify_tasks: 58,
        no_verify_tokens: 5_500_000,
        verify_seconds: 480,
        prior_verify_seconds: 360,
      },
    ];
    const projectRows: Row[] = [
      {
        project_bucket: "agent-introspection",
        verify_calls: 95,
      },
    ];
    const drivers = buildThemeCostDrivers(driverRows, projectRows);
    const verifyRow = drivers.find((d) => d.id === "verification");
    expect(verifyRow).toBeDefined();
    expect(verifyRow?.tasks).toBe(42);
    expect(verifyRow?.durationSeconds).toBe(480);
    expect(verifyRow?.topBucket).toBe("agent-introspection");

    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <OverviewCostDragSection
          workRows={[]}
          driverRows={driverRows}
          projectRows={projectRows}
          initialFocus="drivers"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Verification");
    expect(html).toContain("42 tasks · 8.0m verify");
    expect(html).toContain("95 verify calls");
  });

  test("renders Overview By harness scorecard with inline denominators, Not emitted/N/A cells, and Daily scope_totals", () => {
    const scorecardCtx: ViewContextValue = {
      ...CTX,
      filters: { ...CTX.filters, harness: "claude-code" },
      viewHref: (id, next) =>
        `/${id}${next?.harness ? `?harness=${next.harness}` : ""}`,
      registry: {
        ...CTX.registry,
        harnesses: [
          { harness: "claude-code", label: "Claude Code", enabled: 1 },
          { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
        ],
        support: [
          {
            signal: "context.cache_cliff",
            harness: "antigravity-cli",
            alignment: "not emitted",
            route: "",
            note: "Cache cliffs are not emitted for Antigravity CLI.",
          },
          {
            signal: "instruction.ignored",
            harness: "antigravity-cli",
            alignment: "not applicable",
            route: "",
            note: "Not applicable for Antigravity CLI.",
          },
        ],
      } as unknown as Registry,
    };
    const overviewData: Record<string, Row[]> = {
      by_harness: [
        {
          harness: "claude-code",
          tasks: 400,
          tool_calls: 4200,
          explicit_outcome_calls: 4100,
          failed_tool_calls: 82,
          failure_rate: 2.0,
          edited_source_tasks: 180,
          verified_tasks: 144,
          verify_rate: 80.0,
          abandoned_red_verify_tasks: 3,
          assistant_correction_tasks: 18,
          assistant_correction_den: 120,
          assistant_correction_rate: 15.0,
          ignored_instruction_tasks: 4,
          corrected_next_den: 120,
          ignored_instruction_rate: 3.3,
          cache_cliff_tasks: 8,
          cache_cliff_rate: 2.0,
          total_tokens: 40_000_000,
          tokens_per_task: 100_000,
        },
        {
          harness: "antigravity-cli",
          tasks: 120,
          tool_calls: 900,
          explicit_outcome_calls: 850,
          failed_tool_calls: 17,
          failure_rate: 2.0,
          edited_source_tasks: 12,
          verified_tasks: 9,
          verify_rate: 75.0,
          abandoned_red_verify_tasks: 0,
          assistant_correction_tasks: 2,
          assistant_correction_den: 15,
          assistant_correction_rate: 13.3,
          ignored_instruction_tasks: 0,
          corrected_next_den: 0,
          ignored_instruction_rate: null,
          cache_cliff_tasks: 0,
          cache_cliff_rate: 0,
          total_tokens: 9_600_000,
          tokens_per_task: 80_000,
        },
      ],
      daily: [
        {
          day: "2026-12-09",
          tasks: 400,
          tool_calls: 4200,
          explicit_outcome_calls: 4100,
          failed_tool_calls: 82,
          failure_rate: 2.0,
          edited_source_tasks: 180,
          verified_tasks: 144,
          verify_rate: 80.0,
          assistant_correction_tasks: 18,
          assistant_correction_den: 120,
          assistant_correction_rate: 15.0,
          total_tokens: 40_000_000,
          subagent_tokens: 4_000_000,
        },
      ],
      scope_totals: [
        {
          unfiltered_tasks: 1000,
          unfiltered_tool_calls: 10_000,
          unfiltered_edited_source_tasks: 450,
          unfiltered_labelled_tasks: 300,
        },
      ],
    };

    const harnessHtml = renderToStaticMarkup(
      <ViewContext.Provider value={scorecardCtx}>
        <Overview data={overviewData} initialTab="harnesses" />
      </ViewContext.Provider>,
    );
    expect(harnessHtml).toContain("By harness");
    expect(harnessHtml).toContain("Cross-harness scorecard");
    expect(harnessHtml).toContain("Claude Code");
    expect(harnessHtml).toContain("Antigravity CLI");
    expect(harnessHtml).toContain("Filtered");
    expect(harnessHtml).toContain("Show all harnesses");
    expect(harnessHtml).toContain("144 / 180");
    expect(harnessHtml).toContain("3 red");
    expect(harnessHtml).toContain("Not emitted");
    expect(harnessHtml).toContain("N/A");
    expect(harnessHtml).toContain('href="/overview?harness=antigravity-cli"');

    const dailyHtml = renderToStaticMarkup(
      <ViewContext.Provider value={scorecardCtx}>
        <Overview data={overviewData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(dailyHtml).toContain("400 of 1,000 tasks");
  });

  test("#217 keeps all 6 radar spoke labels and swatches strictly inside SVG bounds", () => {
    for (const [idx, label] of RADAR_PILLAR_LABELS.entries()) {
      const geom = radarSpokeGeometry(idx, label.length);
      expect(geom.minX).toBeGreaterThanOrEqual(8);
      expect(geom.maxX).toBeLessThanOrEqual(RADAR_W - 8);
      expect(geom.swatchX).toBeGreaterThanOrEqual(8);
      expect(geom.y).toBeGreaterThanOrEqual(16);
      expect(geom.y).toBeLessThanOrEqual(RADAR_H - 8);
    }
    const mapHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Overview
          data={{
            project_profiles: [
              {
                project_bucket: "agent-introspection",
                tasks: 40,
                total_tokens: 4_000_000,
                tokens_per_task: 100_000,
                tool_failure_rate: 1.5,
                verify_rate: 80,
                verify_issue_rate: 1,
                ignored_instruction_rate: 2,
                assistant_correction_rate: 10,
                assistant_correction_den: 25,
                cache_cliff_rate: 3,
                errored_task_rate: 0.5,
              },
            ],
          }}
          initialTab="map"
        />
      </ViewContext.Provider>,
    );
    expect(mapHtml).toContain(`viewBox="0 0 ${RADAR_W} ${RADAR_H}"`);
    expect(mapHtml).toContain("Token volume &amp; models");
  });

  test("#218/#219 renders plain-English error notice without leaking dataset IDs or raw DB exceptions", () => {
    const errCtx: ViewContextValue = {
      ...CTX,
      errors: {
        theme_health:
          "Code: 241. DB::Exception: (total) memory limit exceeded: would use 3.68 GiB",
        theme_pockets: "The operation timed out.",
      },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={errCtx}>
        <Overview data={{}} initialTab="failures" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Portfolio trend highlights could not be loaded.");
    expect(html).toContain("Failure trends could not be loaded.");
    expect(html).toContain("exceeded memory limits");
    expect(html).not.toContain("Code: 241");
    expect(html).not.toContain("DB::Exception");
    expect(html).not.toContain("theme_health");
    expect(html).not.toContain("theme_pockets");
  });

  test("#221 marks off-scale low-sample spikes on Daily trajectories with legend note", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Overview
          data={{
            daily: [
              {
                day: "2026-12-01",
                tasks: 80,
                tool_calls: 600,
                explicit_outcome_calls: 600,
                failed_tool_calls: 6,
                failure_rate: 1.0,
                edited_source_tasks: 40,
                verified_tasks: 32,
                verify_rate: 80.0,
                assistant_correction_tasks: 6,
                assistant_correction_den: 60,
                assistant_correction_rate: 10.0,
                total_tokens: 10_000_000,
                subagent_tokens: 1_000_000,
              },
              {
                day: "2026-12-03",
                tasks: 20,
                tool_calls: 150,
                explicit_outcome_calls: 150,
                failed_tool_calls: 2,
                failure_rate: 1.3,
                edited_source_tasks: 10,
                verified_tasks: 7,
                verify_rate: 70.0,
                assistant_correction_tasks: 7,
                assistant_correction_den: 15,
                assistant_correction_rate: 46.7,
                total_tokens: 2_000_000,
                subagent_tokens: 200_000,
              },
            ],
          }}
          initialTab="daily"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Above scale ceiling (hover for value)");
    expect(html).toContain("Assistant corrections (0–20%)");
  });

  test("#222 adds full-label tooltip on Theme cost drivers title link", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <OverviewCostDragSection
          workRows={[]}
          driverRows={[
            {
              total_tasks: 100,
              total_tokens: 10_000_000,
              total_duration_seconds: 1000,
              instr_tasks: 60,
              instr_tokens: 6_000_000,
              no_instr_tasks: 40,
              no_instr_tokens: 4_000_000,
            },
          ]}
          projectRows={[]}
          initialFocus="drivers"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain('title="Instruction &amp; skill loads"');
    expect(html).toContain("Baseline");
  });
});
