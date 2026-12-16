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
  ViewId,
  ViewResponse,
} from "../contracts";
import { readLocation, VIEWS } from "../routes";
import Overview from "./overview";
import { Glossary } from "./glossary";

type ViewProps = {
  data: Record<string, Row[]>;
  initialTab?: string;
  initialSubTab?: string;
  initialLens?: string;
  initialLookupSubTab?: string;
};
const Tools = VIEWS.find((v) => v.id === "tools")!.component as (
  props: ViewProps,
) => ReturnType<typeof Overview>;
const Verification = VIEWS.find((v) => v.id === "verification")!.component as (
  props: ViewProps,
) => ReturnType<typeof Overview>;
const Cost = VIEWS.find((v) => v.id === "cost")!.component as (
  props: ViewProps,
) => ReturnType<typeof Overview>;

const registry = {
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
    {
      signal: "tools.project_bucket",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Project bucket attribution",
      question: "Which bucket?",
      unit: "count",
      formula: "project_bucket",
    },
    {
      signal: "tools.failure_rate",
      scope: "harness",
      view: "tools",
      view_title: "Tools",
      title: "Tool failure rate",
      question: "Failure rate?",
      unit: "percent",
      formula: "failed / explicit",
    },
    {
      signal: "guard.verification",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Verification runs",
      question: "Verified?",
      unit: "percent",
      formula: "verified / edited",
    },
    {
      signal: "guard.gate_bypass",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Gate bypass",
      question: "Bypassed?",
      unit: "count",
      formula: "gate_bypass",
    },
    {
      signal: "guard.policy_blocked",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Policy refusals",
      question: "Blocked?",
      unit: "count",
      formula: "policy_blocked",
    },
    {
      signal: "instruction.loads",
      scope: "harness",
      view: "instruction",
      view_title: "Instruction",
      title: "Instruction loads",
      question: "Which docs and skills loaded?",
      unit: "count",
      formula: "count(instruction_loads)",
    },
    {
      signal: "intent.corrected",
      scope: "harness",
      view: "friction",
      view_title: "Friction",
      title: "Corrected tasks",
      question: "Corrected?",
      unit: "percent",
      formula: "corrected / labelled",
    },
    {
      signal: "usage.input_tokens",
      scope: "harness",
      view: "context",
      view_title: "Context",
      title: "Input tokens",
      question: "Input?",
      unit: "tokens",
      formula: "sum(input_tokens)",
    },
    {
      signal: "cost.trace_spend",
      scope: "harness",
      view: "cost",
      view_title: "Cost",
      title: "Trace spend",
      question: "How much did traces cost?",
      unit: "usd",
      formula: "sum(cost_usd)",
    },
    {
      signal: "pipeline.jev_decisions",
      scope: "system",
      view: "pipeline",
      view_title: "Pipeline",
      title: "Jev decisions",
      question: "How did prompt classification perform?",
      unit: "count",
      formula: "prompt_labels decisions",
    },
  ],
  harnesses: [
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
  ],
  support: [
    {
      signal: "tools.failure_rate",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "claude.tool_calls",
      alignment: "aligned",
      note: "Mapped from tool execution spans.",
    },
  ],
  routes: [
    {
      route: "claude.tool_calls",
      harness: "claude-code",
      harness_label: "Claude Code",
      source: "spans",
      match: "name = 'tool'",
      expect: "rows",
      description: "Tool execution spans emitted by Claude Code.",
    },
  ],
  strays: [],
  exclusions: [
    {
      signal: "legacy.example",
      view: "tools",
      title: "Unemitted example signal",
      missing: "all harnesses",
      reason: "Retained only for documentation.",
    },
  ],
  hidden: [],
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

const viewOf = (id: ViewId) =>
  VIEWS.find((entry) => entry.id === id)!.component;

const renderView = (
  id: ViewId,
  data: Record<string, Row[]>,
  ctx: ViewContextValue = viewContext,
  initialTab?: string,
) => {
  const Component = viewOf(id) as (
    props: ViewProps,
  ) => ReturnType<typeof Overview>;
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>
      {initialTab ? (
        <Component data={data} initialTab={initialTab} />
      ) : (
        <Component data={data} />
      )}
    </ViewContext.Provider>,
  );
};

const expectNoLegacyLabels = (html: string) => {
  expect(html).not.toContain("clean_completion");
  expect(html).not.toContain("quick_follow_up");
};

describe("Overview view", () => {
  test("renders server verdict, theme health, AE-19 human labels without snake_case leaks, and daily/tier panels", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Overview
          initialTab="failures"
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
            theme_health: [
              {
                view: "verification",
                theme_id: "TH-01",
                theme_label: "Verification",
                metric: "abandoned_red_rate",
                metric_label: "Abandoned red rate",
                window_mode: "calendar",
                active_days: 14,
                recent_active_days: 10,
                prior_active_days: 20,
                tasks: 80,
                recent_tasks: 35,
                prior_tasks: 45,
                recent_rate: 11.4,
                prior_rate: 6.2,
                rate_ratio: 1.84,
                trend_state: "worsening_emerging",
              },
              {
                view: "pipeline",
                theme_id: "TH-12",
                theme_label: "Telemetry Trust",
                metric: "host_missing_rate",
                metric_label: "Host missing rate",
                window_mode: "calendar",
                active_days: 14,
                recent_active_days: 10,
                prior_active_days: 20,
                tasks: 80,
                recent_tasks: 35,
                prior_tasks: 45,
                recent_rate: 2.0,
                prior_rate: 4.0,
                rate_ratio: 0.5,
                trend_state: "improving_partial",
              },
            ],
            theme_pockets: [
              {
                theme_id: "TH-01",
                metric: "abandoned_red_rate",
                den_unit: "tasks",
                min_den: 10,
                min_unit: "tasks",
                qualifying_projects: 2,
                projects_above_best: 1,
                spread_pp: 16,
                excluded_num: 0,
                excluded_projects: 0,
                pocket_state: "spread",
                uniform_rate: null,
                best_bucket: "docs-site",
                best_rate: 0.0,
                best_num: 0,
                best_den: 30,
                worst_bucket: "agent-introspection",
                worst_rate: 16.0,
                worst_num: 8,
                worst_den: 50,
              },
            ],
            highlights: [
              {
                kind: "attention",
                target_kind: "theme",
                theme_id: "TH-01",
                view: "verification",
                trend_state: "worsening_emerging",
                recent_rate: 11.4,
                prior_rate: 6.2,
                den_unit: "tasks",
                best_bucket: "docs-site",
                best_rate: 0.0,
                worst_bucket: "agent-introspection",
                worst_rate: 16.0,
              },
              {
                kind: "win",
                target_kind: "theme",
                theme_id: "TH-12",
                view: "pipeline",
                trend_state: "improving_partial",
                recent_rate: 2.0,
                prior_rate: 4.0,
                den_unit: "corrected tasks",
              },
              {
                kind: "opportunity",
                target_kind: "theme",
                theme_id: "TH-01",
                view: "verification",
                trend_state: "worsening_emerging",
                den_unit: "tasks",
                best_bucket: "docs-site",
                best_rate: 0.0,
                worst_bucket: "agent-introspection",
                worst_rate: 16.0,
                qualifying_projects: 2,
                projects_above_best: 1,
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
                total_tokens: 4_500_000,
                recent_tokens_per_task: 90_000,
                prior_tokens_per_task: 80_000,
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
                total_tokens: 1_200_000,
                recent_tokens_per_task: 40_000,
                prior_tokens_per_task: 50_000,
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
                total_tokens: 1_100_000,
                subagent_tokens: 200_000,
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
                total_tokens: 4_500_000,
                tokens_per_task: 90_000,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).not.toContain("highlights-strip");
    expect(html).toContain("Portfolio map");
    expect(html).toContain("Failure trends");
    expect(html).toContain("Cost &amp; drag");
    expect(html).toContain("Daily trajectories");
    expect(html).toContain("How to read Failure trends");
    expect(html).toContain("Abandoned red checks");
    expect(html).toContain("Verification");
    expect(html).toContain("Unclassified corrections");
    expect(html).toContain("Health");
    expect(html).toContain('href="/pipeline');
    expect(html).toContain('href="/verification');
    expect(html).toContain("Best");
    expect(html).toContain("Worst");
    expect(html).toContain("docs-site");
    expect(html).not.toContain("Deeper code-quality analysis runs in the CLI");
    expect(html).toContain("How to read this chart");
    expect(html).toContain("About this data");
    expect(html).toContain("Sort by State");
    expect(html).not.toContain("For agent");
    expect(html).toContain("theme-icon-badge");
    expect(html).toContain("Toggle trend chart for");
    expect(html).not.toContain("spark-chart-drawer");
    expect(html).toContain("popover-bullets");
    expect(html).not.toContain("Toggle details for");
    expect(html).toContain("Worsening");
    expect(html).toContain("14d vs 42d");
    expect(html).not.toContain(">worsening_emerging<");
    expect(html).not.toContain(">improving_resolved<");
    expect(html).not.toContain(">code_repo<");
    expect(html).not.toContain(">docs_planning<");
    expectNoLegacyLabels(html);

    const dailyTabHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Overview
          initialTab="daily"
          data={{
            daily: [
              {
                day: "2026-09-20",
                tasks: 12,
                failure_rate: 10.0,
                verify_rate: 80.0,
                total_tokens: 1_100_000,
                subagent_tokens: 200_000,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(dailyTabHtml).toContain("Daily rates");
    expect(dailyTabHtml).toContain("Daily volume");
    expect(dailyTabHtml).toContain("Tool failure rate");
    expect(dailyTabHtml).toContain("Lower is better ↓");
    expect(dailyTabHtml).toContain("Higher is better ↑");
  });

  test("renders 4-up cost driver highlight and greater-whole Cost & drag views", () => {
    const costTabHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Overview
          initialTab="cost"
          data={{
            highlights: [
              {
                kind: "attention",
                target_kind: "calm",
              },
            ],
            cost_by_work_type: [
              {
                task_type: "feature",
                tasks: 40,
                total_tokens: 400_000_000,
                duration_seconds: 12_000,
                tokens_per_task: 10_000_000,
                seconds_per_task: 300,
                top_project: "agent-introspection",
                top_project_tokens: 300_000_000,
                prior_tasks: 50,
                prior_tokens: 200_000_000,
                prior_duration_seconds: 9_000,
              },
              {
                task_type: "",
                tasks: 60,
                total_tokens: 600_000_000,
                duration_seconds: 18_000,
                tokens_per_task: 10_000_000,
                seconds_per_task: 300,
                top_project: "scout",
                top_project_tokens: 400_000_000,
                prior_tasks: 50,
                prior_tokens: 800_000_000,
                prior_duration_seconds: 21_000,
              },
            ],
            cost_drivers: [
              {
                total_tasks: 100,
                total_tokens: 1_000_000_000,
                total_duration_seconds: 30_000,
                prior_total_tasks: 100,
                prior_total_tokens: 1_000_000_000,
                prior_total_duration_seconds: 30_000,
                cliff_tasks: 12,
                cliff_tokens: 380_000_000,
                prior_cliff_tokens: 600_000_000,
                no_cliff_tasks: 88,
                no_cliff_tokens: 620_000_000,
                compacted_tasks: 6,
                compacted_tokens: 210_000_000,
                no_compact_tasks: 94,
                no_compact_tokens: 790_000_000,
                subagent_tasks: 18,
                subagent_tokens: 280_000_000,
                instr_tasks: 30,
                instr_tokens: 500_000_000,
                no_instr_tasks: 70,
                no_instr_tokens: 500_000_000,
                corr_tasks: 10,
                corr_tokens: 110_000_000,
                recovery_tokens: 40_000_000,
                recovery_seconds: 1_800,
                errored_tasks: 2,
                errored_tokens: 20_000_000,
              },
            ],
            cost_drag: [
              {
                project_bucket: "agent-introspection",
                tasks: 40,
                total_tokens: 400_000_000,
                duration_seconds: 12_000,
                seconds_per_task: 300,
                failure_recovery_seconds: 900,
                failure_recovery_tokens: 20_000_000,
                cache_cliff_tasks: 8,
                compactions: 4,
                instruction_load_calls: 25,
                subagent_tokens: 180_000_000,
                assistant_correction_tasks: 5,
                errored_tokens: 10_000_000,
                error_burst_tasks: 3,
                edit_ping_pong_tasks: 2,
                duplicate_rereads: 6,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(costTabHtml).not.toContain("highlights-strip-4");
    expect(costTabHtml).toContain("Token volume by work type");
    expect(costTabHtml).toContain("Why tokens, not USD");
    expect(costTabHtml).toContain("Time &amp; rework drag");
    expect(costTabHtml).toContain("Theme cost drivers");
    expect(costTabHtml).toContain("Intensity vs. drag");
    expect(costTabHtml.indexOf("Time &amp; rework drag")).toBeLessThan(
      costTabHtml.indexOf("Theme cost drivers"),
    );
    expect(costTabHtml).toContain("aa-donut-svg");
    expect(costTabHtml).toContain("Feature build");
    expect(costTabHtml).toContain("Unlabelled / automated");
    expect(costTabHtml).not.toContain("aa-whole-strip");
    expect(costTabHtml).toContain("Rising");
    expect(costTabHtml).toContain("Falling");
    expect(costTabHtml).not.toContain("For agent");
  });

  test("renders Portfolio map with 4-quadrant crosshair and 6-pillar football radar as default tab", () => {
    const mapHtml = renderView("overview", {
      project_profiles: [
        {
          project_bucket: "pr-lander",
          bucket_class: "code_repo",
          tasks: 30,
          total_tokens: 60_000_000,
          tokens_per_task: 2_000_000,
          tool_failure_rate: 0.5,
          verify_rate: 80.0,
          verify_issue_rate: 0.0,
          ignored_instruction_rate: 0.0,
          correction_rate: 8.0,
          cache_cliff_rate: 5.0,
          errored_task_rate: 0.0,
        },
        {
          project_bucket: "omp-scratchpad",
          bucket_class: "code_repo",
          tasks: 25,
          total_tokens: 150_000_000,
          tokens_per_task: 6_000_000,
          tool_failure_rate: 3.4,
          verify_rate: 45.0,
          verify_issue_rate: 4.0,
          ignored_instruction_rate: 6.0,
          correction_rate: 30.0,
          cache_cliff_rate: 15.0,
          errored_task_rate: 1.0,
        },
      ],
      trends: [
        {
          project_bucket: "pr-lander",
          bucket_class: "code_repo",
          tasks: 30,
          active_days: 15,
          recent_failure_rate: 0.5,
          prior_failure_rate: 1.5,
          trend_state: "improving_partial",
        },
      ],
    });
    expect(mapHtml).toContain("Portfolio map");
    expect(mapHtml).toContain("pm-scatter-svg");
    expect(mapHtml).toContain("pm-radar-svg");
    expect(mapHtml).toContain("Exemplars");
    expect(mapHtml).toContain("Needs intervention");
    expect(mapHtml).toContain("Execution vs. Friction");
    expect(mapHtml).toContain("Context vs. Token volume");
    expect(mapHtml).toContain("pr-lander");
    expect(mapHtml).toContain("omp-scratchpad");
    expect(mapHtml).toContain("Scope median");
    expect(mapHtml).toContain("Inspect project");
    expect(mapHtml).not.toContain("Compare radar baseline");
  });

  test("renders insufficient-history verdict and empty states cleanly", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Overview
          initialTab="failures"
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
            theme_health: [],
            theme_pockets: [],
            trends: [],
            daily: [],
            tier_summary: [],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).not.toContain("verdict-insufficient");
    expect(html).toContain("Baseline: 14 active d vs. prior 42 active d");
    expect(html).toContain("No failure trend rows in the selected scope.");
  });
});

describe("Verification view", () => {
  test("renders highlight strip, verify_depth human labels, vcs_diff, abandoned_tasks, and policy_denials across tabs", () => {
    const payload = {
      trend: [
        {
          trend_state: "improving_partial",
          window_mode: "calendar",
          recent_rate: 7.5,
          prior_rate: 12.0,
          recent_tasks: 20,
          active_days: 14,
          recent_verify_rate: 80.0,
          prior_verify_rate: 72.0,
          recent_gate_bypass_rate: 5.0,
          prior_gate_bypass_rate: 5.0,
        },
      ],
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
          gate_bypass_tasks: 2,
          gate_bypass_rate: 5.0,
          zero_edit_verify_flakes: 1,
          policy_blocked_calls: 5,
          verify_calls: 64,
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
      verification_kinds: [
        {
          kind: "unit_test",
          harness: "claude-code",
          runs: 25,
          explicit: 25,
          failed: 3,
          failed_rate: 12.0,
          p50_ms: 420,
          p95_ms: 2500,
          caught: 2,
          tasks: 14,
          last_seen: "2026-09-27T11:30:00Z",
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
          verify_calls: 15,
          gate_bypasses: 1,
          policy_blocked_calls: 2,
          verify_rate: 75.0,
          vcs_diff_rate: 62.5,
          abandoned_red_rate: 12.5,
        },
      ],
    };
    const renderTab = (
      initialTab: "daily" | "depth" | "guardrails",
      initialSubTab?: "abandoned" | "denials" | "kinds",
    ) =>
      renderToStaticMarkup(
        <ViewContext.Provider value={viewContext}>
          <Verification
            data={payload}
            initialTab={initialTab}
            {...(initialSubTab ? { initialSubTab } : {})}
          />
        </ViewContext.Provider>,
      );

    const dailyHtml = renderTab("daily");
    expect(dailyHtml).toContain("highlights-strip-4");
    expect(dailyHtml).toContain("Post-edit diff");
    expect(dailyHtml).toContain("60.0%");
    expect(dailyHtml).toContain("62.5%");
    expect(dailyHtml).not.toContain("Blank pending");

    const depthHtml = renderTab("depth");
    expect(depthHtml).toContain("Full gate green");
    expect(depthHtml).toContain("No verification");
    expect(depthHtml).toContain("Failed verification");
    expect(depthHtml).toContain("Diff checked");
    expect(depthHtml).not.toContain(">V_GREEN_FULL_GATE<");
    expect(depthHtml).not.toContain(">V_NONE<");
    expect(depthHtml).not.toContain(">V_RED<");

    const abandonedHtml = renderTab("guardrails", "abandoned");
    expect(abandonedHtml).toContain('aria-label="View session sess…5678"');
    expect(abandonedHtml).toContain(">View<");
    expect(abandonedHtml).not.toContain(">code_repo<");

    const denialsHtml = renderTab("guardrails", "denials");
    expect(denialsHtml).toContain("Shell bash");

    const kindsHtml = renderTab("guardrails", "kinds");
    expect(kindsHtml).toContain("420 ms");
    expect(kindsHtml).toContain("2.5 s");

    const combined =
      dailyHtml + depthHtml + abandonedHtml + denialsHtml + kindsHtml;
    expect(combined).not.toContain("undefined");
    expectNoLegacyLabels(combined);
  });
});

describe("Instruction view", () => {
  test("renders 4-up highlight strip, tabbed lenses, human load kinds, targets, and bucket compliance", () => {
    const sampleData = {
      trend: [
        {
          trend_state: "persistent_flat",
          window_mode: "calendar",
          recent_rate: 6.5,
          prior_rate: 6.2,
          rate_ratio: 1.05,
          tasks: 90,
          recent_tasks: 40,
          recent_den: 46,
          active_days: 14,
          prior_missed_context_rate: 10.5,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 90,
          instruction_load_calls: 135,
          corrected_next_den: 46,
          ignored_instruction_tasks: 3,
          ignored_instruction_rate: 6.5,
          missed_context_tasks: 5,
          missed_context_rate: 10.9,
          total_compactions: 14,
          explicit_compactions: 9,
          inferred_compactions: 5,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 12,
          corrected_next_den: 8,
          instruction_load_calls: 19,
          ignored_instruction_tasks: 1,
          ignored_instruction_rate: 12.5,
          missed_context_tasks: 0,
          missed_context_rate: 0.0,
          total_compactions: 3,
          explicit_compactions: 2,
          inferred_compactions: 1,
        },
      ],
      loads_by_kind: [
        {
          harness: "claude-code",
          load_kind: "skill",
          loads: 42,
          sessions: 18,
          unique_targets: 6,
          context_chars: 12400,
        },
        {
          harness: "oh-my-pi",
          load_kind: "hook_context",
          loads: 15,
          sessions: 7,
          unique_targets: 2,
          context_chars: 3200,
        },
        {
          harness: "claude-code",
          load_kind: "agents_doc",
          loads: 28,
          sessions: 21,
          unique_targets: 4,
          context_chars: 8100,
        },
      ],
      top_targets: [
        {
          load_kind: "claude_doc",
          target_name: "CLAUDE.md",
          loads: 30,
          sessions: 20,
          harnesses: "claude-code, oh-my-pi",
          context_chars: 18000,
          avg_context_chars: 600,
          last_seen: "2026-09-27T14:20:00Z",
        },
      ],
      by_bucket: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 60,
          instruction_load_calls: 90,
          loads_per_task: 1.5,
          corrected_next_den: 30,
          ignored_instruction_tasks: 2,
          ignored_instruction_rate: 6.7,
          missed_context_tasks: 3,
          missed_context_rate: 10.0,
          compaction_count: 6,
        },
      ],
    };
    const html = renderView(
      "instruction",
      sampleData,
      viewContext,
      "compliance",
    );
    expect(html).toContain("highlights-strip highlights-strip-4");
    expect(html).toContain("Instruction map");
    expect(html).toContain("Load mix &amp; targets");
    expect(html).toContain("Daily trajectories");
    expect(html).toContain("3 / 46 prompts");
    expect(html).toContain("46 of 90 tasks");
    expect(html).toContain("51.1%");
    expect(html).not.toContain("(low)");
    expect(html).toContain("9 (64%)");
    expect(html).toContain("5 (36%)");
    expect(html).toContain("Daily compliance rates");
    expect(html).toContain("Daily loads and compactions");
    expect(html).not.toContain(">hook_context<");
    expect(html).not.toContain(">agents_doc<");
    expect(html).not.toContain(">claude_doc<");
    expect(html).not.toContain(">code_repo<");
    expectNoLegacyLabels(html);
  });

  test("marks low label coverage in Instruction highlight strip when under 20%", () => {
    const html = renderView(
      "instruction",
      {
        kpi: [{ harness: "", tasks: 100, corrected_next_den: 12 }],
      },
      {
        ...viewContext,
        filters: {
          ...baseFilters,
          bucket_class: "all",
          include_unattributed: true,
        },
      },
    );
    expect(html).toContain("12 of 100 tasks");
    expect(html).toContain("12.0% (low)");
  });
});

describe("Tools view", () => {
  test("renders 4-up highlights, daily trajectories, error breakdown, tools/MCP ranking, and lookup tabs", () => {
    const toolsData: Record<string, Row[]> = {
      trend: [
        {
          trend_state: "worsening_emerging",
          recent_rate: 9.2,
          prior_rate: 5.0,
          recent_den: 1500,
          prior_env_failure_rate: 1.5,
          recent_env_failure_rate: 3.0,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 120,
          tool_calls: 1500,
          explicit_outcome_calls: 1500,
          failed_tool_calls: 138,
          failure_rate: 9.2,
          error_burst_tasks: 11,
          error_burst_rate: 9.2,
          edit_ping_pong_tasks: 4,
          env_failure_calls: 45,
          env_failure_tasks: 19,
          env_failure_rate: 3.0,
          failure_recovery_seconds: 24.5,
          failure_recovery_tokens: 4800,
          build_compile_errors: 17,
          env_friction_next_tasks: 6,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 120,
          tool_calls: 200,
          explicit_outcome_calls: 200,
          failed_tool_calls: 18,
          failure_rate: 9.0,
          env_failure_calls: 6,
          env_failure_rate: 3.0,
          build_compile_errors: 3,
        },
      ],
      error_categories: [
        {
          error_category: "permission_sandbox",
          failures: 24,
          share_rate: 40.0,
          tasks: 12,
          harnesses: "claude-code, oh-my-pi",
          last_seen: "2026-09-27T15:00:00Z",
        },
        {
          error_category: "build_compile",
          failures: 17,
          share_rate: 28.3,
          tasks: 9,
          harnesses: "claude-code",
          last_seen: "2026-09-27T14:00:00Z",
        },
      ],
      by_tool: [
        {
          harness: "claude-code",
          tool: "mcp__github__list_prs",
          mcp_server_name: "github",
          calls: 40,
          failed: 6,
          explicit: 40,
          failure_rate: 15.0,
          failed_tasks: 4,
          p95_duration_ms: 820,
        },
      ],
      signatures: [
        {
          harness: "claude-code",
          tool: "bash",
          error_category: "timeout_oom",
          signature: "Command timed out after 120s",
          occurrences: 8,
          tasks: 5,
          sessions: 3,
          example_session: "tool-sess-99887766",
          total_rows: 8,
        },
      ],
      repeated_calls: [
        {
          harness: "oh-my-pi",
          example_session: "repeat-11223344",
          tool: "read",
          command: "src/index.ts",
          attempts: 4,
          longest_run: 3,
          failed: 0,
          started: "2026-09-27T13:00:00Z",
          total_rows: 1,
        },
      ],
      env_by_host: [
        {
          host_name: "mac-studio",
          project_bucket: "agent-introspection",
          bucket_class: "config_tooling",
          tool_calls: 300,
          env_failures: 12,
          env_failure_rate: 4.0,
          permission_sandbox: 7,
          env_missing: 2,
          path_not_found: 2,
          timeout_oom: 1,
          build_compile: 2,
          host_sandbox_denied: 5,
          host_sandbox_outcomes: 18,
          total_rows: 1,
        },
      ],
      mcp_connections: [
        {
          harness: "claude-code",
          server_name: "github",
          transport_type: "stdio",
          server_scope: "project",
          events: 20,
          failed: 2,
          failure_rate: 10.0,
          p50_duration_ms: 150,
          p95_duration_ms: 920,
          last_error_code: "ECONNREFUSED",
          last_seen: "2026-09-27T15:00:00Z",
          total_rows: 1,
        },
      ],
    };
    const dailyHtml = renderView("tools", toolsData, viewContext, "daily");
    const errorsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Tools data={toolsData} initialTab="errors" />
      </ViewContext.Provider>,
    );
    const toolsTabHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Tools data={toolsData} initialTab="tools" />
      </ViewContext.Provider>,
    );
    const sigHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Tools
          data={toolsData}
          initialTab="lookup"
          initialLookupSubTab="signatures"
        />
      </ViewContext.Provider>,
    );
    const loopsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Tools
          data={toolsData}
          initialTab="lookup"
          initialLookupSubTab="loops"
        />
      </ViewContext.Provider>,
    );
    const hostsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Tools
          data={toolsData}
          initialTab="lookup"
          initialLookupSubTab="hosts"
        />
      </ViewContext.Provider>,
    );
    const combined = [
      dailyHtml,
      errorsHtml,
      toolsTabHtml,
      sigHtml,
      loopsHtml,
      hostsHtml,
    ].join("\n");
    expect(dailyHtml).toContain("highlights-strip-4");
    expect(dailyHtml).toContain("Worsening");
    expect(dailyHtml).toContain("Daily failure trajectories");
    expect(errorsHtml).toContain("Permission or sandbox");
    expect(errorsHtml).toContain("Build or compile");
    expect(toolsTabHtml).toContain("MCP server connections");
    expect(toolsTabHtml).toContain("Top failing MCP servers");
    expect(toolsTabHtml).toContain("ECONNREFUSED");
    expect(sigHtml).toContain("Timeout or out of memory");
    expect(sigHtml).toContain('aria-label="View session tool…7766"');
    expect(loopsHtml).toContain('aria-label="View session repe…3344"');
    expect(hostsHtml).toContain("Config and tooling");
    expect(hostsHtml).toContain("5 / 18");
    expect(combined).not.toContain(">permission_sandbox<");
    expect(combined).not.toContain(">build_compile<");
    expect(combined).not.toContain(">timeout_oom<");
    expect(combined).not.toContain(">config_tooling<");
    expectNoLegacyLabels(combined);
  });

  test("reads by_mcp_tool directly when provided so MCP servers are not truncated by by_tool", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Tools
          initialTab="tools"
          data={{
            by_tool: [
              {
                harness: "claude-code",
                tool: "bash",
                mcp_server_name: "",
                calls: 50,
                failed: 5,
                explicit: 50,
                failure_rate: 10.0,
                failed_tasks: 4,
                p95_duration_ms: 400,
              },
            ],
            by_mcp_tool: [
              {
                harness: "claude-code",
                tool: "mcp__linear__list_issues",
                mcp_server_name: "linear",
                calls: 15,
                failed: 3,
                explicit: 15,
                failure_rate: 20.0,
                failed_tasks: 2,
                p95_duration_ms: 610,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Linear");
    expect(html).toContain("Shell bash");
    expect(html).toContain("Claude Code");
  });
});

describe("Models view", () => {
  test("renders 4-up highlight strip, effort/tier labels, provider errors, delegation, and probes across tabs", () => {
    const payload = {
      trend: [
        {
          trend_state: "improving_partial",
          delegated_error_rate_trend_state: "improving_partial",
          window_mode: "calendar",
          recent_rate: 4.1,
          prior_rate: 8.4,
          rate_ratio: 0.49,
          tasks: 140,
          recent_tasks: 70,
          active_days: 14,
        },
      ],
      kpi: [
        {
          harness: "",
          tasks: 140,
          model_steps: 980,
          avg_duration_seconds: 52.3,
          errored_tasks: 6,
          errored_rate: 4.3,
          structural_clean_tasks: 126,
          structural_clean_rate: 90.0,
          delegated_tasks: 28,
          delegated_task_share_rate: 20.0,
          delegated_error_rate: 3.6,
          subagent_token_share: 25.0,
          subagent_tokens: 3_250_000,
          reasoning_tokens: 420000,
          delegations: 45,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 20,
          delegated_tasks: 4,
          structural_clean_rate: 90.0,
          errored_rate: 5.0,
          delegated_error_rate: 0.0,
          reasoning_tokens: 55000,
        },
      ],
      by_model_effort: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          effort: "xhigh",
          service_tier: "priority",
          tasks: 50,
          structural_clean_rate: 92.0,
          errored_rate: 2.0,
          duration_per_task: 48.0,
          total_tokens: 7_500_000,
          tokens_per_task: 150_000,
          reasoning_tokens: 210000,
          model_steps: 340,
        },
      ],
      provider_latency: [
        {
          model: "claude-opus-4",
          calls: 90,
          rated_calls: 90,
          error_rate: 1.11,
          disconnects: 1,
          mismatched_response_model: 0,
          p50: 3.4,
          p95: 12.2,
          ttft_p50: 0.9,
          ttft_p95: 2.1,
          output_rate: 54,
          output_rate_p50: 51,
          output_rate_p10: 29,
          tps_p50: 76,
          enough_calls: 1,
          enough_rate_calls: 1,
          enough_gen_calls: 1,
        },
      ],
      provider_errors: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          error_class: "rate_limit",
          n: 4,
          last_seen: "2026-09-27T11:30:00Z",
        },
      ],
      provider_retries: [
        {
          harness: "oh-my-pi",
          model: "claude-opus-4",
          kind: "api_error",
          events: 7,
          p50_seconds: 1.8,
          p95_seconds: 6.4,
          last_seen: "2026-09-27T11:35:00Z",
        },
      ],
      delegation_summary: [
        {
          harness: "oh-my-pi",
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          sessions: 12,
          delegation_calls: 34,
          max_depth: 2,
          child_sessions: 19,
        },
      ],
      probe_summary: [
        {
          harness: "claude-code",
          model: "claude-opus-4",
          runs: 24,
          pass_rate: 95.8,
          avg_score: 0.94,
          proactive_pass_rate: 87.5,
          last_run_at: "2026-09-27T12:00:00Z",
        },
      ],
    };
    const html = renderView("models", payload, viewContext, "daily");
    expect(html).toContain("highlights-strip-4");
    expect(html).toContain("Root task error");
    expect(html).toContain("Delegated error");
    expect(html).toContain("Structural clean");
    expect(html).toContain("Model volume");
    expect(html).toContain("Daily reliability rates");
    expect(html).toContain("Daily task volume &amp; reasoning");
    expect(html).toContain("Models map");
    expect(html).toContain("Provider &amp; latency");
    expect(html).toContain("Subagents &amp; probes");
    expect(html).not.toContain("Under the default Clean interactive scope");
    expect(html).not.toContain("Under the All classes interactive scope");
    expectNoLegacyLabels(html);
  });
});

describe("Context view", () => {
  test("renders 4-up highlight strip, 5m/1h cache writes, compactions, duplicate re-reads, and daily rates", () => {
    const html = renderView(
      "context",
      {
        trend: [
          {
            trend_state: "episodic_spike",
            window_mode: "calendar",
            recent_rate: 8.2,
            prior_rate: 5.8,
            rate_ratio: 1.42,
            recent_tasks: 50,
            active_days: 14,
            prior_cache_hit_rate: 87.0,
          },
        ],
        kpi: [
          {
            harness: "",
            tasks: 110,
            input_tokens: 9200000,
            uncached_input: 1200000,
            cached_input: 8000000,
            cache_hit_rate: 87.0,
            cache_cliff_tasks: 9,
            cache_cliff_rate: 8.2,
            cache_creation_input: 750000,
            cache_creation_5m_tokens: 500000,
            cache_creation_1h_tokens: 250000,
            cache_write_observed_tasks: 110,
            total_compactions: 16,
            explicit_compactions: 11,
            inferred_compactions: 5,
            duplicate_exact_rereads: 23,
          },
        ],
        daily: [
          {
            day: "2026-09-27",
            tasks: 22,
            input_tokens: 1500000,
            cached_input: 1300000,
            cache_creation_input: 120000,
            cache_write_observed_tasks: 22,
            uncached_input: 200000,
            cache_hit_rate: 86.7,
            cache_cliff_tasks: 2,
            cache_cliff_rate: 9.1,
            total_compactions: 16,
            explicit_compactions: 11,
            inferred_compactions: 5,
          },
        ],
        by_model: [
          {
            harness: "claude-code",
            model: "claude-opus-4",
            tasks: 80,
            input_tokens: 7100000,
            cache_hit_rate: 88.5,
            uncached_input: 815000,
            cache_creation_5m_tokens: 410000,
            cache_creation_1h_tokens: 190000,
            cache_cliff_rate: 42.5,
            total_compactions: 8,
            explicit_compactions: 5,
            inferred_compactions: 3,
            duplicate_exact_rereads: 14,
          },
        ],
        uncached_sessions: [
          {
            harness: "claude-code",
            session_id: "ctx-session-87654321",
            models: "claude-opus-4",
            uncached: 420000,
            cache_rate: 51.2,
            creation: 310000,
            output: 24000,
            operations: 38,
            last_seen: "2026-09-27T16:15:00Z",
          },
        ],
      },
      viewContext,
      "daily",
    );
    expect(html).toContain("highlights-strip-4");
    expect(html).toContain("Spike");
    expect(html).toContain("Daily cache efficiency rates");
    expect(html).toContain("Daily token volume and compactions");
    expect(html).toContain("13.3%");
    expect(html).toContain("86.7%");
    expect(html).toContain("87.0%");
    expect(html).toContain("8.2%");
    expect(html).toContain("500K tokens");
    expect(html).toContain("250K tokens");
    expect(html).toContain("11 (69%)");
    expect(html).toContain("5 (31%)");
    expect(html).toContain("23 file reads");
    expectNoLegacyLabels(html);
  });
});

describe("Friction view", () => {
  test("renders 4-up highlight strip, tabbed lenses, and daily rates without snake_case leaks", () => {
    const html = renderView(
      "friction",
      {
        trend: [
          {
            trend_state: "worsening_emerging",
            window_mode: "calendar",
            recent_rate: 14.0,
            prior_rate: 7.5,
            rate_ratio: 1.87,
            tasks: 100,
            recent_tasks: 45,
            recent_den: 50,
            active_days: 14,
            prior_proactive_gap_rate: 30.0,
          },
        ],
        kpi: [
          {
            harness: "",
            tasks: 100,
            structural_clean_tasks: 86,
            structural_clean_rate: 86.0,
            corrected_next_den: 50,
            assistant_correction_next_tasks: 7,
            assistant_correction_den: 50,
            assistant_correction_rate: 14.0,
            env_friction_rate: 4.0,
            proactive_gap_next_den: 40,
            proactive_gap_next_tasks: 5,
            proactive_gap_rate: 12.5,
            interrupted_tasks: 6,
            interrupted_rate: 6.0,
            steered_tasks: 9,
            steered_rate: 9.0,
            ended_on_failed_tool_tasks: 3,
            ended_on_failed_tool_rate: 3.0,
            frustrated_next_tasks: 2,
            frustrated_rate: 4.0,
          },
        ],
        daily: [
          {
            day: "2026-09-27",
            tasks: 25,
            corrected_next_tasks: 3,
            corrected_next_den: 12,
            assistant_correction_next_tasks: 2,
            assistant_correction_den: 12,
            assistant_correction_rate: 16.7,
            correction_rate: 25.0,
            interrupted_tasks: 2,
            steered_tasks: 3,
            ended_on_failed_tool_tasks: 1,
          },
        ],
        friction_targets: [
          {
            friction_target: "environment_or_tooling",
            tasks: 9,
            share_rate: 18.0,
            corrected_n: 3,
            frustrated_n: 1,
          },
        ],
      },
      viewContext,
      "trends",
    );
    expect(html).toContain("highlights-strip highlights-strip-4");
    expect(html).toContain("Attribution &amp; regimes");
    expect(html).toContain("Handoffs &amp; tasks");
    expect(html).toContain("Daily trajectories");
    expect(html).toContain("Assistant corrections");
    expect(html).toContain("7 / 50 prompts");
    expect(html).toContain("Proactive gaps");
    expect(html).toContain("50 / 100 tasks");
    expect(html).toContain("Interrupts &amp; steers");
    expect(html).toContain("Daily correction rates");
    expect(html).toContain("Daily friction signals");
    expect(html).not.toContain(">environment_or_tooling<");
    expect(html).not.toContain(">worsening_emerging<");
    expectNoLegacyLabels(html);
  });

  test("surfaces label coverage fraction in Friction highlight strip without client-side status cutoffs", () => {
    const html = renderView("friction", {
      kpi: [{ harness: "", tasks: 1353, corrected_next_den: 184 }],
    });
    expect(html).toContain("184 / 1,353 tasks");
    expect(html).toContain("13.6%");
    expect(html).not.toContain("&lt;20% low");
  });
});

function renderCostTail(tail: Row): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={viewContext}>
      <Cost
        data={{ tail_summary: [tail], tail_sessions: [] }}
        initialTab="tail"
      />
    </ViewContext.Provider>,
  );
}

describe("Cost view", () => {
  test("renders 4-up highlight strip, daily shares/volume, bucket/class/tier breakdowns, and tail sessions with server token thresholds", () => {
    const costData = {
      trend: [
        {
          trend_state: "persistent_flat",
          window_mode: "calendar",
          recent_rate: 8.8,
          prior_rate: 8.6,
          recent_den: 14_250_000,
          recent_tasks: 48,
          active_days: 12,
          recent_subagent_token_share: 30.0,
          prior_subagent_token_share: 32.0,
        },
      ],
      kpi: [
        {
          tasks: 100,
          active_days: 12,
          input_tokens: 12_000_000,
          output_tokens: 2_250_000,
          total_tokens: 14_250_000,
          subagent_tokens: 4_275_000,
          root_tokens: 9_975_000,
          subagent_token_share: 30.0,
          errored_tokens: 1_250_000,
          errored_token_share: 8.8,
          structural_clean_tasks: 75,
          clean_interactive_tasks: 75,
          tokens_per_clean_task: 190_000,
          verified_tasks: 40,
          verified_edit_tokens: 9_400_000,
          tokens_per_verified_edit: 235_000,
          sidecar_judge_calls: 18,
        },
      ],
      tail_summary: [
        {
          sessions: 25,
          total_tokens: 14_250_000,
          tail_sessions: 2,
          tail_tokens: 11_000_000,
          tail_token_share_rate: 77.2,
          tokens_ge_threshold_sessions: 1,
          duration_ge_threshold_sessions: 2,
          token_threshold: 5_000_000,
          duration_threshold_seconds: 1800,
          covered_start: "2026-09-08 12:00:00.000",
          tail_unavailable: 0,
          tail_partial: 0,
        },
      ],
      daily: [
        {
          day: "2026-09-27",
          tasks: 10,
          total_tokens: 2_500_000,
          subagent_tokens: 500_000,
          root_tokens: 2_000_000,
          errored_tokens: 300_000,
          subagent_token_share: 20.0,
          errored_token_share: 12.0,
          tokens_per_task: 250_000,
        },
      ],
      by_bucket: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 80,
          structural_clean_tasks: 75,
          active_days: 10,
          total_tokens: 12_000_000,
          subagent_tokens: 4_000_000,
          errored_tokens: 1_000_000,
          subagent_token_share: 33.3,
          tokens_per_clean_task: 185_000,
          share_of_total_rate: 84.2,
          total_rows: 1,
        },
      ],
      by_class: [
        {
          bucket_class: "code_repo",
          buckets: 2,
          tasks: 100,
          total_tokens: 14_250_000,
          subagent_tokens: 4_275_000,
          errored_tokens: 1_250_000,
          subagent_token_share: 30.0,
          share_of_total_rate: 100.0,
        },
      ],
      by_tier_ttl: [
        {
          service_tier: "priority",
          tasks: 65,
          total_tokens: 9_800_000,
          share_of_total_rate: 68.8,
          input_tokens: 8_200_000,
          output_tokens: 1_600_000,
          cache_hit_rate: 86.5,
          cache_creation_5m_tokens: 320000,
          cache_creation_1h_tokens: 180000,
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
          total_tokens: 6_420_000,
          input_tokens: 5_420_000,
          output_tokens: 1_000_000,
          cache_hit_rate: 81.2,
          is_token_tail: 1,
          is_duration_tail: 1,
          started: "2026-09-26T14:00:00Z",
          total_rows: 1,
        },
      ],
    };
    const dailyHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Cost data={costData} initialTab="daily" />
      </ViewContext.Provider>,
    );
    const breakdownHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Cost data={costData} initialTab="breakdown" />
      </ViewContext.Provider>,
    );
    const tailHtml = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <Cost data={costData} initialTab="tail" />
      </ViewContext.Provider>,
    );
    expect(dailyHtml).toContain("highlights-strip-4");
    expect(dailyHtml).toContain("Stable");
    expect(dailyHtml).not.toContain("Steady");
    expect(dailyHtml).toContain("14.3M");
    expect(dailyHtml).toContain("30.0%");
    expect(dailyHtml).toContain("8.8%");
    expect(dailyHtml).toContain("190K");
    expect(dailyHtml).toContain("235K");
    expect(dailyHtml).toContain("Daily token shares");
    expect(dailyHtml).toContain("Daily token volume");

    expect(breakdownHtml).toContain("Token volume by project bucket");
    expect(breakdownHtml).toContain("Token volume by bucket class");
    expect(breakdownHtml).toContain("Token volume by service tier");
    expect(breakdownHtml).toContain("Priority");
    expect(breakdownHtml).toContain("Code repository");
    expect(breakdownHtml).not.toContain(">code_repo<");
    expect(breakdownHtml).not.toContain(">priority<");

    expect(tailHtml).toContain("Long-tail sessions");
    expect(tailHtml).toContain("At least 5M tokens or 30 min duration");
    expect(tailHtml).toContain("2 of 25 sessions");
    expect(tailHtml).toContain("77.2% of selected tokens");
    expect(tailHtml).toContain("6.4M");
    expect(tailHtml).toContain("1.2 h");
    expect(tailHtml).toContain('aria-label="View session tail…ef12"');
    expect(tailHtml).toContain(">View<");
    expectNoLegacyLabels(dailyHtml + breakdownHtml + tailHtml);
  });

  test("discloses tail coverage and server threshold copy when range precedes or crosses the snapshot horizon", () => {
    const unavailable = renderCostTail({
      sessions: 0,
      tail_sessions: 0,
      token_threshold: 5_000_000,
      duration_threshold_seconds: 1800,
      covered_start: "2026-09-08 12:00:00.000",
      tail_unavailable: 1,
      tail_partial: 0,
    });
    expect(unavailable).toContain(
      "Tail sessions unavailable: selected range ends before the snapshot horizon.",
    );
    expect(unavailable).toContain("At least 5M tokens or 30 min duration");
    expect(unavailable).not.toContain("No long-tail sessions");

    const partial = renderCostTail({
      sessions: 3,
      tail_sessions: 0,
      token_threshold: 2_500_000,
      duration_threshold_seconds: 1800,
      covered_start: "2026-09-08 12:00:00.000",
      tail_unavailable: 0,
      tail_partial: 1,
    });
    expect(partial).toContain("At least 2.5M tokens or 30 min duration");
    expect(partial).toContain("covers 2026-09-08 onward only");
    expect(partial).toContain(
      "No long-tail sessions (at least 2.5m tokens or 30 min duration) in the selected range.",
    );
  });

  test("surfaces tail_summary failure on the tail panel without fabricating zero sessions", () => {
    const ctx: ViewContextValue = {
      ...viewContext,
      errors: { tail_summary: "Code: 241. DB::Exception: Memory limit" },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Cost
          initialTab="tail"
          data={{
            kpi: [
              {
                tasks: 10,
                active_days: 2,
                total_tokens: 1_500_000,
                tokens_per_task: 150_000,
              },
            ],
            tail_summary: [],
            tail_sessions: [],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("1.5M");
    expect(html).toContain("Long-tail sessions");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Query failed. Try a shorter range or retry.");
    expect(html).toContain("Code: 241. DB::Exception: Memory limit");
    expect(html).not.toContain("0 distinct sessions");
    expect(html).not.toContain("No tail sessions");
  });
});

describe("Glossary view", () => {
  test("renders Facts v2 core concepts, signal definitions, and exclusions across tabs without legacy terms", () => {
    const signalsHtml = renderToStaticMarkup(
      <Glossary registry={registry} initialTab="signals" />,
    );
    expect(signalsHtml).toContain("Signal definitions");
    expect(signalsHtml).toContain("Core concepts");
    expect(signalsHtml).toContain("Excluded signals");
    expect(signalsHtml).toContain("Tool failure rate");
    expect(signalsHtml).toContain("Aligned: 1");
    expect(signalsHtml).toContain("Lineage");
    expect(signalsHtml).toContain(">System<");
    expectNoLegacyLabels(signalsHtml);

    const conceptsHtml = renderToStaticMarkup(
      <Glossary registry={registry} initialTab="concepts" />,
    );
    for (const term of [
      "Longitudinal trend states",
      "Project bucket",
      "Bucket class and activity categories",
      "Verification depth",
      "Behavioral regime",
      "Outcome state",
      "Structural clean",
      "Friction target",
      "Proactive gap",
      "Jev decisions",
      "Sidecar judges",
      "Token volume",
    ]) {
      expect(conceptsHtml).toContain(term);
    }
    expect(conceptsHtml).toContain("Trend classification thresholds");
    expectNoLegacyLabels(conceptsHtml);

    const excludedHtml = renderToStaticMarkup(
      <Glossary registry={registry} initialTab="excluded" />,
    );
    expect(excludedHtml).toContain("Excluded signals");
    expect(excludedHtml).toContain("Unemitted example signal");
    expectNoLegacyLabels(excludedHtml);
  });
});

describe("Two-level navigation and filter bar", () => {
  test("StageNav renders 3 stages with active stage and ViewNav scopes sidebar to all 7 themes", () => {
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
    expect(stageHtml).not.toContain("Actions");
    expect(stageHtml).toContain("Health");
    expect(stageHtml.match(/aria-current="page"/g)).toHaveLength(1);
    expect(stageHtml).toContain('class="stage-tab active"');

    const overviewNavHtml = renderToStaticMarkup(
      <ViewNav
        location={readLocation("/overview", "")}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(overviewNavHtml).toContain("Overview");
    expect(overviewNavHtml).toContain("Glossary");
    expect(overviewNavHtml.match(/aria-current="page"/g)).toHaveLength(1);

    const healthNavHtml = renderToStaticMarkup(
      <ViewNav
        location={readLocation("/pipeline", "")}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    expect(healthNavHtml).toContain("Health");
    expect(healthNavHtml).toContain("Overview");
    expect(healthNavHtml).toContain("Coverage grid");
    expect(healthNavHtml).not.toContain("Glossary");
    expect(healthNavHtml.match(/aria-current="page"/g)).toHaveLength(1);

    const navHtml = renderToStaticMarkup(
      <ViewNav
        location={loc}
        filters={baseFilters}
        viewHref={(id) => `/${id}`}
        navigate={() => {}}
      />,
    );
    for (const title of [
      "Verification",
      "Instruction",
      "Tools",
      "Models",
      "Context",
      "Friction",
      "Cost",
    ]) {
      expect(navHtml).toContain(title);
    }
    expect(navHtml).not.toContain("Glossary");
    expect(navHtml.match(/aria-current="page"/g)).toHaveLength(1);
  });

  test("FilterBar preserves 180d/all on analytical views and clamps only pipeline to 90d", () => {
    const facets: FacetsResponse = {
      queriedAt: "",
      buckets: [
        {
          project_bucket: "agent-introspection",
          bucket_class: "code_repo",
          tasks: 50,
          active_days: 10,
          total_tokens: 2_500_000,
        },
        {
          project_bucket: "(unattributed)",
          bucket_class: "unattributed",
          tasks: 12,
          active_days: 3,
          total_tokens: 400_000,
        },
      ],
      bucket_classes: [
        {
          bucket_class: "code_repo",
          buckets: 1,
          tasks: 50,
          total_tokens: 2_500_000,
        },
        {
          bucket_class: "unattributed",
          buckets: 1,
          tasks: 12,
          total_tokens: 400_000,
        },
      ],
    };
    const renderBar = (viewId: ViewId, filters: Filters = baseFilters) =>
      renderToStaticMarkup(
        <FilterBar
          viewId={viewId}
          filters={filters}
          harnesses={["claude-code", "oh-my-pi"]}
          facets={facets}
          custom={false}
          setCustom={() => {}}
          setRange={() => {}}
          change={() => {}}
        />,
      );

    for (const analyticalView of [
      "overview",
      "verification",
      "tools",
      "cost",
    ] as const) {
      const html = renderBar(analyticalView);
      expect(html).toContain('data-zone="filters"');
      expect(html).toContain('id="window-mode"');
      expect(html).toContain('id="bucket-class"');
      expect(html).toContain('id="include-unattributed"');
      expect(html).toContain('id="project-bucket"');
      expect(html).toContain("Last 14 days");
      expect(html).toContain("Last 180 days");
      expect(html).toContain("All time");
      expect(html).toContain('<optgroup label="Activity categories">');
      expect(html).toContain('<optgroup label="Specific classes">');
      expect(html).toContain(">Code generation</option>");
      expect(html).toContain(">Prose generation</option>");
      expect(html).toContain(">Sandbox &amp; automation</option>");
      expect(html).toContain(">All categories</option>");
      expect(html).toContain(">Code repository</option>");
      expect(html).not.toContain('value="all_attributed"');
      expect(html).not.toContain('value="unattributed"');
      expect(html.indexOf('value="code_generation"')).toBeLessThan(
        html.indexOf('value="all"'),
      );
      expect(html.indexOf('value="all"')).toBeLessThan(
        html.indexOf('value="code_repo"'),
      );
      expect(html).toContain("agent-introspection");
      expect(html).not.toContain("(unattributed)");
    }

    const withUnattributedHtml = renderBar("overview", {
      ...baseFilters,
      include_unattributed: true,
    });
    expect(withUnattributedHtml).toContain("(unattributed)");

    const pipelineHtml = renderBar("pipeline", {
      ...baseFilters,
      project_bucket: "agent-introspection",
    });
    expect(pipelineHtml).toContain("Last 90 days");
    expect(pipelineHtml).not.toContain("Last 180 days");
    expect(pipelineHtml).not.toContain("All time");
    expect(pipelineHtml).not.toContain('id="bucket-class"');
    expect(pipelineHtml).not.toContain('id="include-unattributed"');
    expect(pipelineHtml).not.toContain('id="project-bucket"');
    expect(pipelineHtml).toContain('data-scope="unbucketed"');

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
    expect(stageLongHtml).toContain('href="/verification?range=180"');
    expect(stageLongHtml).toContain('href="/pipeline?range=90"');
    expect(stageLongHtml).not.toContain("/interventions");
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
    expect(unavailableHtml).toContain("90-day live snapshot");
    expect(unavailableHtml).toContain("2026-09-08");
    expect(unavailableHtml).not.toContain(
      "No data for this view in the selected range or harness.",
    );

    const partialHtml = renderToStaticMarkup(
      <CoverageNotice
        response={{
          ...baseResponse,
          view: "context",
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
    expect(partialHtml).toContain("Clear the project or category filter");
  });

  test("Verification panels show unavailable horizon notice instead of silent zeros while keeping policy_denials", () => {
    const payload = {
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
    };
    const dailyHtml = renderView(
      "verification",
      payload,
      {
        ...viewContext,
        coverage: unavailableCoverage,
      },
      "daily",
    );
    const denialsHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={{ ...viewContext, coverage: unavailableCoverage }}
      >
        <Verification
          data={payload}
          initialTab="guardrails"
          initialSubTab="denials"
        />
      </ViewContext.Provider>,
    );
    expect(dailyHtml).toContain("Unavailable beyond 90 days");
    expect(dailyHtml).toContain("2026-09-08");
    expect(dailyHtml).not.toContain("0 of 0 source-editing tasks");
    expect(denialsHtml).toContain("bash");
  });

  test("Coverage grid floats unexplained signals first above the fold in the paginated matrix", () => {
    const CoverageView = VIEWS.find((v) => v.id === "pipeline")!.details![0]!
      .component;
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={viewContext}>
        <CoverageView
          data={{
            coverage_summary: [{ cells: 2, unexplained: 1 }],
            coverage: [
              {
                signal: "pipeline.jev_decisions",
                title: "Jev decisions",
                view: "pipeline",
                harness: "claude-code",
                alignment: "aligned",
                route: "claude.jev",
                own: 10,
                foreign: 0,
                unexplained: 0,
                state: "healthy",
              },
              {
                signal: "tools.failure_rate",
                title: "Tool failure rate",
                view: "tools",
                harness: "claude-code",
                alignment: "aligned",
                route: "claude.tool_calls",
                own: 0,
                foreign: 0,
                unexplained: 1,
                state: "possible break",
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html.indexOf("Tool failure rate")).toBeGreaterThan(-1);
    expect(html.indexOf("Jev decisions")).toBeGreaterThan(-1);
    expect(html.indexOf("Tool failure rate")).toBeLessThan(
      html.indexOf("Jev decisions"),
    );
  });

  test("FilterBar hides Window mode on pipeline and displays facetsError on analytical views", () => {
    const facets: FacetsResponse = {
      queriedAt: "",
      buckets: [],
      bucket_classes: [],
    };
    const pipeHtml = renderToStaticMarkup(
      <FilterBar
        viewId="pipeline"
        filters={baseFilters}
        harnesses={["claude-code"]}
        facets={facets}
        facetsError="Project options could not be refreshed"
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(pipeHtml).not.toContain('id="window-mode"');
    expect(pipeHtml).not.toContain("data-facets-error");

    const overviewHtml = renderToStaticMarkup(
      <FilterBar
        viewId="overview"
        filters={baseFilters}
        harnesses={["claude-code"]}
        facets={facets}
        facetsError="Project options could not be refreshed"
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );
    expect(overviewHtml).toContain('id="window-mode"');
    expect(overviewHtml).toContain("Project options could not be refreshed");
  });

  test("CoverageNotice omits filter-clearing advice when canRestoreByClearingFilters is false", () => {
    const html = renderToStaticMarkup(
      <CoverageNotice
        response={{
          view: "tools",
          filters: baseFilters,
          queriedAt: "2026-12-07T12:00:00.000Z",
          elapsedMs: 10,
          timings: { registryMs: 1, routeCountsMs: 2, sqlMs: 7 },
          asOf: null,
          data: {},
          errors: {},
          thresholds: { minRateN: 20 },
          contributions: {},
          coverage: {
            ...unavailableCoverage,
            reason: "bucket_filter",
            canRestoreByClearingFilters: false,
          },
        }}
      />,
    );
    expect(html).toContain("90-day live snapshot");
    expect(html).not.toContain("Clear the project or category filter");
  });

  test("Round-1 view fidelity: active-days labels, Context unmeasured cache writes, Friction steer N/A and v2 targets, Cost >90d tail qualifier, and Glossary categories", () => {
    const activeCtx: ViewContextValue = {
      ...viewContext,
      filters: { ...baseFilters, window_mode: "active" },
    };
    const overviewActive = renderToStaticMarkup(
      <ViewContext.Provider value={activeCtx}>
        <Overview
          initialTab="failures"
          data={{
            verdict: [
              {
                tone: "flat",
                window_mode: "active",
                comparator_unit: "active_days",
                headline: "Steady.",
                tasks: 120,
                recent_tasks: 40,
                active_days: 28,
              },
            ],
            theme_health: [
              {
                theme_id: "TH-03",
                view: "tools",
                metric_label: "Tool failures",
                theme_label: "Tools",
                trend_state: "persistent_flat",
                recent_rate: 3.2,
                prior_rate: 4.1,
                recent_den: 400,
                prior_den: 1200,
              },
            ],
            trends: [],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(overviewActive).toContain("14 active days vs. prior 42 active days");
    expect(overviewActive).toContain("14 active d vs 42 active d");
    expect(overviewActive).toContain("Recent 14 active days:");
    expect(overviewActive).not.toContain("14d vs 42d");

    const contextUnmeasured = renderView(
      "context",
      {
        kpi: [
          {
            harness: "",
            tasks: 40,
            input_tokens: 500_000,
            cached_input: 300_000,
            uncached_input: 200_000,
            cache_hit_rate: 60,
            cache_creation_input: 0,
            cache_write_observed_tasks: 0,
          },
        ],
        daily: [
          {
            day: "2026-09-27",
            tasks: 10,
            input_tokens: 100_000,
            cached_input: 60_000,
            uncached_input: 40_000,
            cache_creation_input: 0,
            cache_write_observed_tasks: 0,
          },
        ],
      },
      viewContext,
      "daily",
    );
    expect(contextUnmeasured).toContain("Unmeasured");
    expect(contextUnmeasured).toContain(
      "Daily uncached input (write split unmeasured)",
    );

    const antigravityRegistry = {
      ...registry,
      harnesses: [
        { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
      ],
      support: [
        {
          signal: "friction.interrupt",
          harness: "antigravity-cli",
          harness_label: "Antigravity CLI",
          route: "agy.interrupt",
          alignment: "aligned",
          note: "",
        },
        {
          signal: "friction.steer",
          harness: "antigravity-cli",
          harness_label: "Antigravity CLI",
          route: "",
          alignment: "not applicable",
          note: "Antigravity CLI does not emit mid-task steers.",
        },
      ],
    } as unknown as Registry;
    const frictionAgy = renderView(
      "friction",
      {
        kpi: [
          {
            harness: "",
            tasks: 50,
            interrupted_tasks: 2,
            interrupted_rate: 4.0,
            interrupt_observed_tasks: 50,
            steered_tasks: 0,
            steered_rate: 0.0,
            steer_observed_tasks: 0,
            corrected_next_den: 20,
            v2_followup_labelled_tasks: 12,
          },
        ],
        friction_targets: [
          {
            friction_target: "assistant",
            tasks: 12,
            share_rate: 100,
            corrected_n: 4,
            frustrated_n: 1,
          },
        ],
      },
      {
        ...viewContext,
        registry: antigravityRegistry,
        filters: { ...baseFilters, harness: "antigravity-cli" },
      },
    );
    expect(frictionAgy).toContain("Not applicable");
    expect(frictionAgy).toContain(
      "Antigravity CLI does not emit mid-task steers.",
    );
    expect(frictionAgy).toContain("Explicit assistant");
    expect(frictionAgy).toContain("12 target-attributed follow-ups");

    const costLong = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          filters: { ...baseFilters, ...lastDays(180), range: 180 },
        }}
      >
        <Cost
          initialTab="tail"
          data={{
            tail_summary: [
              {
                sessions: 10,
                tail_sessions: 2,
                tail_token_share_rate: 42.5,
                token_threshold: 5_000_000,
                duration_threshold_seconds: 1800,
                covered_start: "2026-09-08 00:00:00",
                tail_unavailable: 0,
                tail_partial: 1,
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(costLong).toContain("42.5% of snapshot-covered tokens (last 90d)");
    expect(costLong).not.toContain("42.5% of selected tokens");

    const glossaryHtml = renderToStaticMarkup(
      <Glossary registry={registry} initialTab="concepts" />,
    );
    expect(glossaryHtml).toContain("Bucket class and activity categories");
    expect(glossaryHtml).toContain("Activity categories and work-tier filters");
    expect(glossaryHtml).not.toContain("Code repository (default filter)");
  });

  test("Coverage grid keeps state=unexplained in affected-harness links and shows Unavailable banner on route_counts error", () => {
    const CoverageView = VIEWS.find((v) => v.id === "pipeline")!.details![0]!
      .component;
    const htmlWithUnexplained = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          viewHref: (id, next) => `/${id}?${filterQuery(next ?? baseFilters)}`,
        }}
      >
        <CoverageView
          data={{
            coverage_summary: [{ cells: 1, unexplained: 1 }],
            coverage: [
              {
                signal: "tools.failure_rate",
                title: "Tool failure rate",
                view: "tools",
                harness: "claude-code",
                alignment: "aligned",
                route: "claude.tool_calls",
                own: 0,
                foreign: 0,
                unexplained: 1,
                state: "possible break",
              },
            ],
          }}
        />
      </ViewContext.Provider>,
    );
    expect(htmlWithUnexplained).toContain("state=unexplained");

    const htmlUnavailable = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...viewContext,
          errors: { route_counts: "ClickHouse unavailable" },
        }}
      >
        <CoverageView data={{ coverage_summary: [], coverage: [] }} />
      </ViewContext.Provider>,
    );
    expect(htmlUnavailable).toContain('data-state="insufficient"');
    expect(htmlUnavailable).toContain("Unavailable");
    expect(htmlUnavailable).not.toContain('data-state="improving"');
    expect(htmlUnavailable).not.toContain("Zero unexplained coverage cells");
  });
});
