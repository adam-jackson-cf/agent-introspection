import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CoverageNotice,
  FilterBar,
  RangeNotice,
  StageNav,
  ViewNav,
} from "../app-parts";
import { filterQuery, lastDays } from "../app-state";
import { ViewContext, type ViewContextValue } from "../components";
import type {
  FacetsResponse,
  Filters,
  Registry,
  Row,
  SnapshotCoverage,
  ViewResponse,
} from "../contracts";
import { readLocation } from "../routes";
import Cost from "./Cost";
import Overview from "./Overview";
import Verification from "./Verification";

const registry = {
  signals: [
    {
      signal: "tools.project_bucket",
      scope: "harness",
      view: "tools",
      title: "Project bucket attribution",
      question: "Which bucket?",
      formula: "project_bucket",
    },
    {
      signal: "tools.failure_rate",
      scope: "harness",
      view: "tools",
      title: "Tool failure rate",
      question: "Failure rate?",
      formula: "failed / explicit",
    },
    {
      signal: "guard.verification",
      scope: "harness",
      view: "guardrails",
      title: "Verification runs",
      question: "Verified?",
      formula: "verified / edited",
    },
    {
      signal: "guard.gate_bypass",
      scope: "harness",
      view: "guardrails",
      title: "Gate bypass",
      question: "Bypassed?",
      formula: "gate_bypass",
    },
    {
      signal: "guard.policy_blocked",
      scope: "harness",
      view: "guardrails",
      title: "Policy refusals",
      question: "Blocked?",
      formula: "policy_blocked",
    },
    {
      signal: "intent.corrected",
      scope: "harness",
      view: "intent",
      title: "Corrected tasks",
      question: "Corrected?",
      formula: "corrected / labelled",
    },
    {
      signal: "usage.input_tokens",
      scope: "harness",
      view: "cache",
      title: "Input tokens",
      question: "Input?",
      formula: "sum(input_tokens)",
    },
    {
      signal: "usage.output_tokens",
      scope: "harness",
      view: "cache",
      title: "Output tokens",
      question: "Output?",
      formula: "sum(output_tokens)",
    },
    {
      signal: "usage.active_sessions",
      scope: "harness",
      view: "cache",
      title: "Active sessions",
      question: "Sessions?",
      formula: "uniqExact(session_id)",
    },
  ],
  harnesses: [
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
  ],
  support: [],
  routes: [],
  hidden: [],
  features: { intervention_outcomes: false },
} as unknown as Registry;

const baseFilters: Filters = {
  start: "2026-09-14T00:00:00.000Z",
  end: "2026-09-28T00:00:00.000Z",
  harness: "",
  range: 14,
  window_mode: "calendar",
};

const viewContext: ViewContextValue = {
  registry,
  contributions: {},
  filters: baseFilters,
  minRateN: 20,
  sessionHref: (harness, session) =>
    `/session?harness=${harness}&session=${session}`,
  viewHref: (id, next) =>
    `/${id}${next?.project_bucket ? `?project_bucket=${next.project_bucket}` : ""}`,
  navigate: () => {},
  errors: {},
};

const renderView = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ViewContext.Provider value={viewContext}>{node}</ViewContext.Provider>,
  );

describe("Overview view", () => {
  test("renders server verdict, AE-19 human labels without snake_case leaks, and daily/tier panels", () => {
    const html = renderView(
      <Overview
        data={{
          verdict: [
            {
              tone: "worsening",
              window_mode: "calendar",
              headline:
                "1 bucket worsening (14d vs. prior 42d); 0 episodic, 0 flat, 1 improving.",
              buckets_total: 2,
              worsening_emerging: 1,
              episodic_spike: 0,
              persistent_flat: 0,
              improving_partial: 0,
              improving_resolved: 1,
              insufficient_history: 0,
              tasks: 80,
              recent_tasks: 35,
              active_days: 14,
            },
          ],
          trends: [
            {
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              window_mode: "calendar",
              active_days: 14,
              recent_active_days: 10,
              prior_active_days: 20,
              tasks: 50,
              recent_tasks: 25,
              prior_tasks: 25,
              recent_failure_rate: 18.5,
              prior_failure_rate: 10.0,
              recent_verify_rate: 84.0,
              prior_verify_rate: 80.0,
              recent_correction_rate: 12.0,
              prior_correction_rate: 10.0,
              recent_cost_per_task: 0.45,
              prior_cost_per_task: 0.4,
              rate_ratio: 1.85,
              trend_state: "worsening_emerging",
            },
            {
              project_bucket: "docs-site",
              bucket_class: "docs_planning",
              window_mode: "calendar",
              active_days: 14,
              recent_active_days: 8,
              prior_active_days: 15,
              tasks: 30,
              recent_tasks: 10,
              prior_tasks: 20,
              recent_failure_rate: 2.0,
              prior_failure_rate: 9.0,
              recent_verify_rate: 95.0,
              prior_verify_rate: 90.0,
              recent_correction_rate: 5.0,
              prior_correction_rate: 8.0,
              recent_cost_per_task: 0.2,
              prior_cost_per_task: 0.25,
              rate_ratio: 0.22,
              trend_state: "improving_resolved",
            },
          ],
          daily: [
            {
              day: "2026-09-20",
              tasks: 12,
              failure_rate: 10.0,
              verify_rate: 80.0,
              cost_usd: 5.5,
            },
          ],
          tier_summary: [
            {
              bucket_class: "code_repo",
              buckets: 1,
              active_days: 14,
              tasks: 50,
              tool_calls: 200,
              edited_source_tasks: 30,
              corrected_next_den: 25,
              failure_rate: 12.5,
              verify_rate: 83.3,
              correction_rate: 8.0,
              cost_usd: 22.5,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("verdict-banner verdict-worsening");
    expect(html).toContain("1 bucket worsening (14d vs. prior 42d)");
    expect(html).toContain("Worsening (emerging)");
    expect(html).toContain("Improving (resolved)");
    expect(html).toContain("Code repository");
    expect(html).toContain("Docs and planning");
    expect(html).toContain("18.5%");
    expect(html).toContain("10.0%");
    expect(html).toContain("84.0%");
    expect(html).toContain("2.0%");
    expect(html).toContain("9.0%");
    expect(html).toContain("95.0%");
    expect(html).toContain("1.85×");
    expect(html).toContain("$22.50");
    expect(html).not.toContain(">worsening_emerging<");
    expect(html).not.toContain(">improving_resolved<");
    expect(html).not.toContain(">code_repo<");
    expect(html).not.toContain(">docs_planning<");
  });

  test("renders insufficient-history verdict and empty states cleanly", () => {
    const html = renderView(
      <Overview
        data={{
          verdict: [
            {
              tone: "insufficient",
              window_mode: "active",
              headline:
                "Insufficient history in the selected scope (0 buckets in daily rollups).",
              buckets_total: 0,
              tasks: 0,
              active_days: 0,
            },
          ],
          trends: [],
          daily: [],
          tier_summary: [],
        }}
      />,
    );
    expect(html).toContain("verdict-insufficient");
    expect(html).toContain("Insufficient history");
    expect(html).toContain("Active days");
    expect(html).toContain("No project bucket trends in the selected scope.");
  });
});

describe("Verification view", () => {
  test("renders verify_depth human labels, vcs_diff, abandoned_tasks, and policy_denials", () => {
    const html = renderView(
      <Verification
        data={{
          kpi: [
            {
              harness: "",
              tasks: 40,
              edited_source_tasks: 30,
              verified_tasks: 24,
              verified_rate: 80.0,
              abandoned_red_verify: 3,
              abandoned_red_rate: 10.0,
              post_edit_vcs_diff: 18,
              vcs_diff_rate: 60.0,
              gate_bypasses: 2,
              zero_edit_verify_flakes: 1,
            },
          ],
          verify_depth: [
            {
              verify_depth: "V_GREEN_FULL_GATE",
              tasks: 20,
              edited_source_tasks: 20,
              share_rate: 66.7,
              corrected_n: 1,
              corrected_den: 20,
              corrected_rate: 5.0,
              abandoned_red_verify: 0,
            },
            {
              verify_depth: "V_NONE",
              tasks: 10,
              edited_source_tasks: 10,
              share_rate: 33.3,
              corrected_n: 4,
              corrected_den: 10,
              corrected_rate: 40.0,
              abandoned_red_verify: 0,
            },
          ],
          vcs_diff: [
            {
              post_edit_vcs_diff: 1,
              tasks: 18,
              share_rate: 60.0,
              corrected_n: 2,
              corrected_den: 18,
              corrected_rate: 11.1,
              abandoned_red_verify: 1,
            },
          ],
          abandoned_tasks: [
            {
              harness: "claude-code",
              session_id: "sess-12345678",
              task_id: "t-1",
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              started: "2026-09-27T10:00:00Z",
              verify_depth: "V_RED",
              edit_calls: 4,
              verify_calls: 2,
              failed_tool_calls: 1,
              total_rows: 1,
            },
          ],
          policy_denials: [
            {
              harness: "oh-my-pi",
              tool: "bash",
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              denied: 5,
              tasks: 3,
              last_seen: "2026-09-27T11:00:00Z",
              total_rows: 1,
            },
          ],
          daily: [
            {
              day: "2026-09-27",
              tasks: 10,
              edited_source_tasks: 8,
              verified_tasks: 6,
              abandoned_red_verify: 1,
              post_edit_vcs_diff: 5,
              verify_rate: 75.0,
              vcs_diff_rate: 62.5,
              abandoned_red_rate: 12.5,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("Full gate green");
    expect(html).toContain("No verification");
    expect(html).toContain("Failed verification");
    expect(html).toContain("Diff checked");
    expect(html).toContain("sess-123");
    expect(html).toContain("bash");
    expect(html).not.toContain("V_GREEN_FULL_GATE");
    expect(html).not.toContain("V_NONE");
    expect(html).not.toContain("V_RED");
    expect(html).not.toContain(">code_repo<");
  });
});

describe("Cost view", () => {
  test("renders KPI strip, bucket/class breakdowns, and tail sessions with SessionLink", () => {
    const html = renderView(
      <Cost
        data={{
          kpi: [
            {
              tasks: 100,
              active_days: 12,
              cost_usd: 142.5,
              subagent_cost_usd: 42.75,
              root_cost_usd: 99.75,
              subagent_share_rate: 30.0,
              cost_per_task: 1.425,
            },
          ],
          tail_summary: [
            {
              sessions: 25,
              total_cost_usd: 142.5,
              tail_sessions: 2,
              tail_cost_usd: 110.0,
              tail_cost_share_rate: 77.2,
              cost_ge_50_sessions: 1,
              duration_ge_60m_sessions: 2,
            },
          ],
          daily: [
            {
              day: "2026-09-27",
              tasks: 10,
              cost_usd: 25.0,
              subagent_cost_usd: 5.0,
              root_cost_usd: 20.0,
              subagent_share_rate: 20.0,
              cost_per_task: 2.5,
            },
          ],
          by_bucket: [
            {
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              tasks: 80,
              active_days: 10,
              cost_usd: 120.0,
              subagent_cost_usd: 40.0,
              subagent_share_rate: 33.3,
              cost_per_task: 1.5,
              share_of_total_rate: 84.2,
              total_rows: 1,
            },
          ],
          by_class: [
            {
              bucket_class: "code_repo",
              buckets: 2,
              tasks: 100,
              cost_usd: 142.5,
              subagent_cost_usd: 42.75,
              subagent_share_rate: 30.0,
              cost_per_task: 1.425,
              share_of_total_rate: 100.0,
            },
          ],
          tail_sessions: [
            {
              harness: "claude-code",
              session_id: "tail-abcdef12",
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              model: "claude-opus-4",
              tasks: 12,
              duration_seconds: 4200,
              cost_usd: 64.2,
              subagent_cost_usd: 20.0,
              subagent_share_rate: 31.2,
              is_cost_tail: 1,
              is_duration_tail: 1,
              started: "2026-09-26T14:00:00Z",
              total_rows: 1,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("$142.50");
    expect(html).toContain("30.0%");
    expect(html).toContain("$64.20");
    expect(html).toContain("1.2 h");
    expect(html).toContain("tail-abc");
    expect(html).toContain("Code repository");
    expect(html).toContain("grid-strip");
    expect(html).not.toContain(">code_repo<");
  });

  test("discloses tail coverage when the range precedes or crosses the 90-day snapshot horizon", () => {
    const render = (tail: Row) =>
      renderView(<Cost data={{ tail_summary: [tail], tail_sessions: [] }} />);
    const unavailable = render({
      sessions: 0,
      tail_sessions: 0,
      covered_start: "2026-09-08 12:00:00.000",
      tail_unavailable: 1,
      tail_partial: 0,
    });
    expect(unavailable).toContain(
      "Tail sessions unavailable: selected range ends before the 90-day session snapshot horizon.",
    );
    expect(unavailable).not.toContain("No tail sessions");
    const partial = render({
      sessions: 3,
      tail_sessions: 0,
      covered_start: "2026-09-08 12:00:00.000",
      tail_unavailable: 0,
      tail_partial: 1,
    });
    expect(partial).toContain("covers 2026-09-08 onward only");
    expect(partial).toContain("No tail sessions");
  });

  test("surfaces tail_summary failure on the tail table and avoids fabricating zero sessions", () => {
    const ctx: ViewContextValue = {
      registry,
      minRateN: 20,
      contributions: {},
      filters: baseFilters,
      sessionHref: (harness, session) =>
        `/session?harness=${harness}&session=${session}`,
      viewHref: (id) => `/${id}`,
      navigate: () => {},
      errors: { tail_summary: "Code: 241. DB::Exception: Memory limit" },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Cost
          data={{
            kpi: [
              { tasks: 10, active_days: 2, cost_usd: 15, cost_per_task: 1.5 },
            ],
            tail_summary: [],
            tail_sessions: [],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("session count unavailable");
    expect(html).not.toContain("0 distinct sessions");
    expect(html).not.toContain("No tail sessions");
    expect(
      html.match(/Query failed\. Try a shorter range or retry\./g)?.length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("Two-level navigation and filter bar", () => {
  test("StageNav renders 4 stages with active stage and ViewNav scopes sidebar to active stage", () => {
    const loc = readLocation("/cost", "");
    const stageHtml = renderToStaticMarkup(
      <StageNav
        location={loc}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(stageHtml).toContain("Overview");
    expect(stageHtml).toContain("Themes");
    expect(stageHtml).toContain("Actions");
    expect(stageHtml).toContain("Reference");
    expect(stageHtml.match(/aria-current="page"/g)).toHaveLength(1);
    expect(stageHtml).toContain('class="stage-tab active"');

    const navHtml = renderToStaticMarkup(
      <ViewNav
        location={loc}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(navHtml).toContain("Verification");
    expect(navHtml).toContain("Cost");
    expect(navHtml).not.toContain("Glossary");
    expect(navHtml.match(/aria-current="page"/g)).toHaveLength(1);
  });

  test("FilterBar renders range, window_mode, harness, bucket_class, and project_bucket controls", () => {
    const facets: FacetsResponse = {
      queriedAt: "",
      buckets: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 50,
          active_days: 10,
          cost_usd: 25.0,
        },
      ],
      bucket_classes: [
        { bucket_class: "code_repo", buckets: 1, tasks: 50, cost_usd: 25.0 },
      ],
    };
    const html = renderToStaticMarkup(
      <FilterBar
        viewId="overview"
        filters={baseFilters}
        harnesses={["claude-code", "oh-my-pi"]}
        facets={facets}
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(html).toContain('data-zone="filters"');
    expect(html).toContain('id="window-mode"');
    expect(html).toContain('id="bucket-class"');
    expect(html).toContain('id="project-bucket"');
    expect(html).toContain("Last 14 days");
    expect(html).toContain("Last 180 days");
    expect(html).toContain("All time");
    expect(html).toContain("Code repository (50)");
    expect(html).toContain("agent-introspection");

    const rawViewHtml = renderToStaticMarkup(
      <FilterBar
        viewId="verification"
        filters={baseFilters}
        harnesses={["claude-code", "oh-my-pi"]}
        facets={facets}
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(rawViewHtml).toContain("Last 90 days");

    const pipelineHtml = renderToStaticMarkup(
      <FilterBar
        viewId="pipeline"
        filters={{ ...baseFilters, project_bucket: "agent-introspection" }}
        harnesses={["claude-code", "oh-my-pi"]}
        facets={facets}
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(pipelineHtml).not.toContain('id="bucket-class"');
    expect(pipelineHtml).not.toContain('id="project-bucket"');
    expect(pipelineHtml).toContain('data-scope="unbucketed"');
    expect(rawViewHtml).not.toContain("Last 180 days");
    expect(rawViewHtml).not.toContain("All time");

    const longFilters = { ...baseFilters, ...lastDays(180), range: 180 };
    const stageLongHtml = renderToStaticMarkup(
      <StageNav
        location={readLocation("/overview", "?range=180")}
        filters={longFilters}
        viewHref={(id, next) => `/${id}?${filterQuery(next ?? longFilters)}`}
        navigate={() => {}}
      />,
    );
    expect(stageLongHtml).toContain('href="/overview?range=180"');
    expect(stageLongHtml).toContain('href="/verification?range=90"');
    expect(stageLongHtml).toContain('href="/interventions?range=90"');
    expect(stageLongHtml).toContain('href="/pipeline?range=90"');
  });
});

describe("Snapshot coverage disclosure", () => {
  const unavailableCoverage: SnapshotCoverage = {
    source: "task_diagnostics_snapshot",
    horizonDays: 90,
    horizonStart: "2026-09-08T12:00:00.000Z",
    coveredStart: "2026-08-31T00:00:00.000Z",
    state: "unavailable",
    reason: "verification",
    scope: "datasets",
    datasets: ["kpi", "verify_depth", "vcs_diff", "abandoned_tasks", "daily"],
  };

  test("CoverageNotice explains unavailable and partial snapshot ranges while RangeNotice stays quiet when unavailable", () => {
    const baseResponse: ViewResponse = {
      view: "verification",
      filters: baseFilters,
      queriedAt: "2026-12-07T12:00:00.000Z",
      elapsedMs: 10,
      timings: { registryMs: 1, routeCountsMs: 2, sqlMs: 7 },
      asOf: null,
      data: { kpi: [], policy_denials: [] },
      errors: {},
      thresholds: { minRateN: 20 },
      contributions: {},
      coverage: unavailableCoverage,
    };
    const unavailableHtml = renderToStaticMarkup(
      <>
        <CoverageNotice response={baseResponse} />
        <RangeNotice response={baseResponse} />
      </>,
    );
    expect(unavailableHtml).toContain("90-day task_diagnostics_snapshot");
    expect(unavailableHtml).toContain("2026-09-08");
    expect(unavailableHtml).not.toContain(
      "No data for this view in the selected range or harness.",
    );

    const partialHtml = renderToStaticMarkup(
      <CoverageNotice
        response={{
          ...baseResponse,
          view: "cache",
          coverage: {
            ...unavailableCoverage,
            state: "partial",
            reason: "bucket_filter",
            scope: "view",
            coveredStart: unavailableCoverage.horizonStart,
          },
        }}
      />,
    );
    expect(partialHtml).toContain("covers 2026-09-08 onward only");
    expect(partialHtml).toContain("Clear the project or class filter");
  });

  test("Verification panels show unavailable horizon notice instead of silent zeros while keeping policy_denials", () => {
    const ctx: ViewContextValue = {
      registry,
      minRateN: 20,
      contributions: {},
      filters: baseFilters,
      sessionHref: (harness, session) =>
        `/session?harness=${harness}&session=${session}`,
      viewHref: (id) => `/${id}`,
      navigate: () => {},
      errors: {},
      coverage: unavailableCoverage,
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Verification
          data={{
            kpi: [],
            verify_depth: [],
            vcs_diff: [],
            abandoned_tasks: [],
            daily: [],
            policy_denials: [
              {
                harness: "oh-my-pi",
                tool: "bash",
                project_bucket: "agent-introspection",
                bucket_class: "code_repo",
                denied: 4,
                tasks: 2,
                last_seen: "2026-08-20T10:00:00Z",
                total_rows: 1,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Unavailable beyond 90 days");
    expect(html).toContain("2026-09-08");
    expect(html).not.toContain("0 of 0 source-editing tasks");
    expect(html).toContain("bash");
  });
});
