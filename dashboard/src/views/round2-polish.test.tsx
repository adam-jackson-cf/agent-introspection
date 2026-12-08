import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildViewHref } from "../App";
import { CoverageNotice } from "../app-parts";
import { ViewContext, type ViewContextValue } from "../components";
import type { Registry, Row, ViewId, ViewResponse } from "../contracts";
import { readLocation, VIEWS } from "../routes";
import { coverageHref } from "./PipelineCoverage";

const registry: Registry = {
  signals: [],
  support: [],
  routes: [],
  strays: [],
  exclusions: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex-app-server", label: "Codex Desktop", enabled: 1 },
  ],
  hidden: [],
};

const baseCtx: ViewContextValue = {
  registry,
  minRateN: 20,
  contributions: {},
  filters: {
    start: "2026-11-24T00:00:00Z",
    end: "2026-12-08T00:00:00Z",
    harness: "",
    range: 14,
  },
  sessionHref: (harness, session) =>
    `/session?harness=${harness}&session=${session}`,
  viewHref: (id) => `/${id}`,
  navigate: () => {},
  errors: {},
};

const renderView = (id: ViewId, data: Record<string, Row[]>) => {
  const Component = VIEWS.find((view) => view.id === id)!.component;
  const node: ReactElement = <Component data={data} />;
  return renderToStaticMarkup(
    <ViewContext.Provider value={baseCtx}>{node}</ViewContext.Provider>,
  );
};

describe("Round-2 UI polish regressions", () => {
  test("R2-T4-K1: preserves valid state param on pipeline/coverage and updates cleanly via coverageHref", () => {
    const coverageLoc = readLocation(
      "/pipeline/coverage",
      "?state=unexplained",
    );
    const pipelineLoc = readLocation("/pipeline", "?state=unexplained");
    const preserved = buildViewHref(
      "pipeline/coverage",
      { ...baseCtx.filters, harness: "codex-app-server" },
      coverageLoc,
      "?range=30&state=unexplained",
    );
    expect(preserved).toContain("state=unexplained");
    expect(
      buildViewHref(
        "pipeline/coverage",
        baseCtx.filters,
        coverageLoc,
        "?state=bogus",
      ),
    ).not.toContain("state=");
    expect(
      buildViewHref(
        "pipeline/coverage",
        baseCtx.filters,
        pipelineLoc,
        "?state=unexplained",
      ),
    ).not.toContain("state=");
    expect(
      buildViewHref(
        "overview",
        baseCtx.filters,
        coverageLoc,
        "?state=unexplained",
      ),
    ).not.toContain("state=");

    const mockViewHref = () => preserved;
    const switched = coverageHref(mockViewHref, baseCtx.filters, "healthy");
    expect(switched).toContain("state=healthy");
    expect(switched).not.toContain("state=unexplained");
    expect(coverageHref(mockViewHref, baseCtx.filters, "")).not.toContain(
      "state=",
    );
  });

  test("R2-T4-K2: Verification unavailable banner omits policy-denials promise when policy_denials is skipped", () => {
    const response: ViewResponse = {
      view: "verification",
      filters: baseCtx.filters,
      queriedAt: "2026-12-08T00:00:00Z",
      elapsedMs: 10,
      timings: { registryMs: 1, routeCountsMs: 1, sqlMs: 8 },
      asOf: null,
      data: {},
      errors: {},
      thresholds: { minRateN: 20 },
      contributions: {},
      coverage: {
        source: "fact_snapshots",
        horizonDays: 90,
        horizonStart: "2026-09-09T00:00:00Z",
        coveredStart: "2026-09-09T00:00:00Z",
        state: "unavailable",
        reason: "verification",
        scope: "datasets",
        datasets: ["verify_depth", "policy_denials"],
      },
    };
    const html = renderToStaticMarkup(<CoverageNotice response={response} />);
    expect(html).not.toContain("policy denials remain available");
    expect(html).toContain("rollup KPIs and daily trends remain available");
  });

  test("R2-T4-K4: Friction KPI denominator uses assistant_correction_den and HeadContext matches targetTotal", () => {
    const html = renderView("friction", {
      kpi: [
        {
          harness: "",
          tasks: 100,
          corrected_next_den: 40,
          v2_followup_labelled_tasks: 30,
          assistant_correction_next_tasks: 6,
          assistant_correction_den: 30,
          assistant_correction_rate: 20,
          interrupted_tasks: 2,
          interrupt_observed_tasks: 100,
          interrupted_rate: 2,
          steered_tasks: 1,
          steer_observed_tasks: 100,
          steered_rate: 1,
        },
      ],
      trend: [
        {
          trend_state: "persistent_flat",
          recent_rate: 20,
          prior_rate: 20,
          recent_den: 0,
          recent_tasks: 0,
        },
      ],
      friction_targets: [
        {
          friction_target: "assistant",
          tasks: 12,
          share_rate: 60,
          corrected_n: 6,
          frustrated_n: 1,
        },
        {
          friction_target: "none",
          tasks: 8,
          share_rate: 40,
          corrected_n: 0,
          frustrated_n: 0,
        },
      ],
    });
    expect(html).toContain("6 of 30 labelled follow-up tasks");
    expect(html).toContain("20 of 40 labelled follow-ups");
    expect(html).toContain("Share of 20 v2 target-attributed follow-ups");
  });

  test("R2-T4-K5: Tools and Overview use explicit_outcome_calls for failure_rate_n", () => {
    const toolsHtml = renderView("tools", {
      kpi: [
        {
          harness: "",
          tasks: 30,
          tool_calls: 100,
          explicit_outcome_calls: 5,
          failed_tool_calls: 1,
          failure_rate: 20,
        },
      ],
      daily: [
        {
          day: "2026-12-01",
          tasks: 30,
          tool_calls: 100,
          explicit_outcome_calls: 5,
          failure_rate: 20,
          env_failure_rate: 1,
        },
      ],
    });
    expect(toolsHtml).toContain("n=5");
    expect(toolsHtml).toContain("muted-rate");
    expect(toolsHtml).not.toContain("20.0% (n=100)");

    const overviewHtml = renderView("overview", {
      daily: [
        {
          day: "2026-12-01",
          tasks: 30,
          tool_calls: 100,
          explicit_outcome_calls: 5,
          failure_rate: 20,
          verify_rate: 80,
          edited_source_tasks: 25,
          correction_rate: 10,
          corrected_next_den: 25,
        },
      ],
      tier_summary: [
        {
          bucket_class: "code_repo",
          buckets: 1,
          active_days: 5,
          tasks: 30,
          tool_calls: 100,
          explicit_outcome_calls: 5,
          failure_rate: 20,
          edited_source_tasks: 25,
          verify_rate: 80,
          corrected_next_den: 25,
          correction_rate: 10,
          total_tokens: 1000,
          tokens_per_task: 33,
        },
      ],
    });
    expect(overviewHtml).toContain("n=5");
  });

  test("R2-T4-K6: Context daily table marks per-day unmeasured cache-write splits", () => {
    const html = renderView("context", {
      kpi: [
        {
          harness: "",
          tasks: 20,
          input_tokens: 2000,
          cached_input: 1000,
          uncached_input: 1000,
          cache_creation_input: 200,
          cache_write_observed_tasks: 10,
          cache_hit_rate: 50,
          cache_cliff_rate: 5,
        },
      ],
      daily: [
        {
          day: "2026-12-01",
          tasks: 10,
          input_tokens: 1000,
          cached_input: 500,
          uncached_input: 500,
          cache_creation_input: 200,
          cache_write_observed_tasks: 10,
          cache_hit_rate: 50,
          cache_cliff_rate: 0,
        },
        {
          day: "2026-12-02",
          tasks: 10,
          input_tokens: 1000,
          cached_input: 500,
          uncached_input: 500,
          cache_creation_input: 0,
          cache_write_observed_tasks: 0,
          cache_hit_rate: 50,
          cache_cliff_rate: 0,
        },
      ],
    });
    expect(html).toContain("500 (unmeasured)");
  });
});
