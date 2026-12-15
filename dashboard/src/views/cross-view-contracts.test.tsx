import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { overviewQueries, VIEW_QUERIES } from "../../server/views";
import { buildViewHref } from "../App";
import { CoverageNotice } from "../app-parts";
import {
  CoverageCaveatStrip,
  ViewContext,
  type ViewContextValue,
} from "../components";
import {
  ANALYTICAL_VIEWS,
  type Filters,
  type Registry,
  type Row,
  type ViewId,
  type ViewResponse,
} from "../contracts";
import { readLocation, VIEWS } from "../routes";
import { coverageHref } from "./pipeline/Coverage";

const CALENDAR_COPY_RE =
  /\b(?:Prior 42d|prior 42-day|14d vs\.? 42d|Trailing 14d)\b/;

const REGISTRY: Registry = {
  signals: [
    {
      signal: "guard.policy_blocked",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Policy refusals",
      question: "Which tool calls were blocked by policy?",
      unit: "count",
      formula: "count(policy_blocked)",
    },
  ],
  support: [
    {
      signal: "guard.policy_blocked",
      harness: "claude-code",
      harness_label: "Claude Code",
      alignment: "aligned",
      route: "hook",
      note: "",
    },
    {
      signal: "guard.policy_blocked",
      harness: "antigravity-cli",
      harness_label: "Antigravity CLI",
      alignment: "not emitted",
      route: "",
      note: "Not emitted",
    },
  ],
  routes: [],
  strays: [],
  exclusions: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex-app-server", label: "Codex Desktop", enabled: 1 },
    { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
  ],
  hidden: [],
};

const BASE_FILTERS: Filters = {
  start: "2026-11-24T00:00:00Z",
  end: "2026-12-08T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

function makeCtx(overrides: Partial<ViewContextValue> = {}): ViewContextValue {
  return {
    registry: REGISTRY,
    minRateN: 20,
    contributions: {
      "guard.policy_blocked": {
        "antigravity-cli": { state: "rows", rows: 10, from: "2026-12-05" },
      },
    },
    filters: BASE_FILTERS,
    sessionHref: (harness, session) =>
      `/session?harness=${harness}&session=${session}`,
    viewHref: (id) => `/${id}`,
    navigate: () => undefined,
    errors: {},
    ...overrides,
  };
}

function renderView(
  id: ViewId,
  data: Record<string, Row[]>,
  ctxOverrides: Partial<ViewContextValue> = {},
  initialTab?: string,
): string {
  const Component = VIEWS.find((view) => view.id === id)!.component as (props: {
    data: Record<string, Row[]>;
    initialTab?: string;
  }) => ReactElement;
  const node: ReactElement = initialTab ? (
    <Component data={data} initialTab={initialTab} />
  ) : (
    <Component data={data} />
  );
  return renderToStaticMarkup(
    <ViewContext.Provider value={makeCtx(ctxOverrides)}>
      {node}
    </ViewContext.Provider>,
  );
}

describe("Parametrized cross-view contracts (all analytical views)", () => {
  for (const viewId of [...ANALYTICAL_VIEWS, "safety" as const]) {
    test(`${viewId}: active window_mode emits zero calendar-42d copy, legacy slugs, or AE-19`, () => {
      const html = renderView(
        viewId,
        {},
        { filters: { ...BASE_FILTERS, window_mode: "active" } },
      );
      expect(html).not.toMatch(CALENDAR_COPY_RE);
      expect(html).not.toContain("clean_completion");
      expect(html).not.toContain("quick_follow_up");
      expect(html).not.toMatch(/\bAE-19\b/);
    });

    test(`${viewId}: degraded dataset error renders without raw DB exceptions`, () => {
      const html = renderView(
        viewId,
        {},
        { errors: { kpi: "timeout", summary: "timeout" } },
      );
      expect(html).not.toContain("DB::Exception");
      expect(html).not.toContain("NaN%");
    });
  }
});

describe("Cross-view routing, metrics, and disclosure contracts", () => {
  test("preserves valid state param on pipeline/coverage, tab on overview, and updates cleanly via coverageHref", () => {
    const coverageLoc = readLocation(
      "/pipeline/coverage",
      "?state=unexplained",
    );
    const pipelineLoc = readLocation("/pipeline", "?state=unexplained");
    const preserved = buildViewHref(
      "pipeline/coverage",
      { ...BASE_FILTERS, harness: "codex-app-server" },
      coverageLoc,
      "?range=30&state=unexplained",
    );
    expect(preserved).toContain("state=unexplained");
    expect(
      buildViewHref(
        "pipeline/coverage",
        BASE_FILTERS,
        coverageLoc,
        "?state=bogus",
      ),
    ).not.toContain("state=");
    expect(
      buildViewHref(
        "pipeline/coverage",
        BASE_FILTERS,
        pipelineLoc,
        "?state=unexplained",
      ),
    ).not.toContain("state=");
    expect(
      buildViewHref(
        "overview",
        BASE_FILTERS,
        coverageLoc,
        "?state=unexplained",
      ),
    ).not.toContain("state=");
    const switched = coverageHref(() => preserved, BASE_FILTERS, "healthy");
    expect(switched).toContain("state=healthy");
    expect(switched).not.toContain("state=unexplained");
    expect(coverageHref(() => preserved, BASE_FILTERS, "")).not.toContain(
      "state=",
    );

    const overviewHref = buildViewHref(
      "overview",
      { ...BASE_FILTERS, range: 30 },
      {
        kind: "view",
        view: {
          id: "overview",
          title: "Overview",
          question: "",
          component: () => null,
        },
      },
      "?range=14&tab=cost",
    );
    expect(overviewHref).toContain("tab=cost");
  });

  test("Verification unavailable banner omits policy-denials promise when skipped and CLEAN_DEFAULT_SCOPE stays clean", () => {
    const response: ViewResponse = {
      view: "verification",
      filters: BASE_FILTERS,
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
    expect(VIEW_QUERIES.overview["theme_health"]).not.toContain(
      "{project_bucket:String} = '' AND {bucket_class:String} IN",
    );
    expect(overviewQueries("active")["cost_drivers"]).toContain("ranked_days");
  });

  test("Friction, Tools, Overview, and Context honor exact denominators and unmeasured day disclosures", () => {
    const frictionHtml = renderView("friction", {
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
    expect(frictionHtml).toContain("6 / 30 prompts");
    expect(frictionHtml).toContain("12/20 (60.0%)");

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
    expect(toolsHtml).not.toContain("20.0% (n=100)");

    const overviewHtml = renderView("overview", {
      daily: [
        {
          day: "2026-12-01",
          tasks: 30,
          tool_calls: 100,
          explicit_outcome_calls: 5,
          failure_rate: 20,
        },
        {
          day: "2026-12-02",
          tasks: 30,
          tool_calls: 100,
          explicit_outcome_calls: 0,
          failure_rate: 10,
        },
      ],
    });
    expect(overviewHtml).toContain("Daily trajectories");

    const ctxHtml = renderView(
      "context",
      {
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
      },
      {},
      "daily",
    );
    expect(ctxHtml).toContain(
      "1 of 2 UTC days had zero cache-write observations (uncached split unmeasured on those days).",
    );
  });

  test("Portfolio map omits <10-prompt projects and CoverageCaveatStrip discloses partial coverage", () => {
    const mapHtml = renderView("overview", {
      project_profiles: [
        {
          project_bucket: "dot-agents",
          tasks: 40,
          total_tokens: 10_000_000,
          tokens_per_task: 250_000,
          tool_failure_rate: 2.0,
          assistant_correction_rate: 95.0,
          assistant_correction_den: 25,
          cache_cliff_rate: 5.0,
          errored_task_rate: 0,
        },
        {
          project_bucket: "tiny-repo",
          tasks: 8,
          total_tokens: 1_000_000,
          tokens_per_task: 125_000,
          tool_failure_rate: 1.0,
          assistant_correction_rate: 100.0,
          assistant_correction_den: 2,
          cache_cliff_rate: 2.0,
          errored_task_rate: 0,
        },
      ],
    });
    expect(mapHtml).not.toContain("115%");
    expect(mapHtml).toContain("1 project omitted");

    const stripHtml = renderToStaticMarkup(
      <ViewContext.Provider value={makeCtx()}>
        <CoverageCaveatStrip
          signals={["guard.policy_blocked"]}
          extraNotes={["Extra disclosure note"]}
        />
      </ViewContext.Provider>,
    );
    expect(stripHtml).toContain("Coverage caveats");
    expect(stripHtml).toContain("Antigravity CLI data starts 2026-12-05");
    expect(stripHtml).toContain("Extra disclosure note");
  });
});
