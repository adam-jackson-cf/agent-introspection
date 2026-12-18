import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row, SessionResponse } from "../../contracts";
import {
  overviewThemeHealthQuery,
  overviewThemePocketsQuery,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  VIEW_QUERIES,
  viewQueriesFor,
} from "../../../server/views";
import { SessionSafetyTab } from "../session/safety";
import { THEME_COPY } from "../overview/model";
import { Safety, type SafetyTab } from ".";
import { Session } from "../session";
import {
  compare14dVs42d,
  compareRate14dVs42d,
  humanSafetyFamily,
  humanSafetyKind,
  humanSafetySurface,
  parseKindTags,
  topRowBy,
} from "./model";

const FILTERS: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const REGISTRY: Registry = {
  signals: [],
  routes: [],
  support: [
    {
      signal: "safety.tool_refusals",
      harness: "claude-code",
      alignment: "differs",
      route: "claude.tool_decision",
      note: "",
    },
    {
      signal: "safety.tool_refusals",
      harness: "antigravity-cli",
      alignment: "not emitted",
      route: "",
      note: "",
    },
  ],
  exclusions: [],
  hidden: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex_exec", label: "Codex exec", enabled: 1 },
    { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
  ],
  enabled_harnesses: ["claude-code", "codex_exec", "antigravity-cli"],
} as unknown as Registry;

const CTX: ViewContextValue = {
  registry: REGISTRY,
  minRateN: 20,
  contributions: {},
  errors: {},
  datasetStatus: {},
  filters: FILTERS,
  sessionHref: (harness, session) =>
    `/session?harness=${encodeURIComponent(harness)}&session=${encodeURIComponent(session)}`,
  viewHref: () => "/safety",
  navigate: () => {},
};

const SAMPLE_DATA: Record<string, Row[]> = {
  summary: [
    {
      secret_exposures: 48,
      fixture_warnings: 24,
      pii_exposures: 107,
      tool_refusals: 190,
      sensitive_access: 41,
      total_events: 410,
      flagged_sessions: 27,
      prompt_exposures: 4,
      tool_io_exposures: 151,
      otel_attr_exposures: 0,
      policy_blocked: 140,
      approval_rejected: 38,
      sandbox_denied: 12,
      tasks: 420,
      tool_calls: 12000,
      sessions: 110,
      secret_per_1k_calls: 4.0,
      fixture_warnings_per_1k_calls: 2.0,
      refusal_rate: 1.58,
      recent_14d_secrets: 48,
      prior_42d_secrets: 60,
      recent_14d_fixture_warnings: 24,
      prior_42d_fixture_warnings: 12,
      recent_14d_pii: 107,
      prior_42d_pii: 300,
      recent_14d_refusals: 190,
      prior_42d_refusals: 570,
      recent_14d_sensitive: 41,
      prior_42d_sensitive: 120,
    },
  ],
  daily: [
    {
      day: "2026-12-08",
      secret_exposures: 22,
      fixture_warnings: 10,
      pii_exposures: 51,
      tool_refusals: 90,
      sensitive_access: 19,
      policy_blocked: 60,
      approval_rejected: 20,
      sandbox_denied: 10,
      prompt_exposures: 2,
      tool_io_exposures: 71,
      otel_attr_exposures: 0,
      total_events: 182,
      tasks: 200,
      tool_calls: 5800,
      sessions: 52,
      secret_per_1k_calls: 3.79,
      pii_per_1k_calls: 8.79,
      refusal_rate: 1.55,
      sensitive_per_1k_calls: 3.28,
    },
    {
      day: "2026-12-09",
      secret_exposures: 26,
      fixture_warnings: 14,
      pii_exposures: 56,
      tool_refusals: 100,
      sensitive_access: 22,
      policy_blocked: 80,
      approval_rejected: 18,
      sandbox_denied: 2,
      prompt_exposures: 2,
      tool_io_exposures: 80,
      otel_attr_exposures: 0,
      total_events: 204,
      tasks: 220,
      tool_calls: 6200,
      sessions: 58,
      secret_per_1k_calls: 4.19,
      pii_per_1k_calls: 9.03,
      refusal_rate: 1.61,
      sensitive_per_1k_calls: 3.55,
    },
  ],
  by_kind: [
    {
      event_family: "secret_exposure",
      kind: "prefixed_key",
      surface: "tool_output",
      events: 48,
      sessions: 9,
      recent_14d: 48,
      prior_42d: 60,
      top_harness: "codex_exec",
      top_project: "agent-introspection",
    },
    {
      event_family: "tool_refusal",
      kind: "policy_blocked",
      surface: "tool_call",
      events: 140,
      sessions: 15,
      recent_14d: 140,
      prior_42d: 420,
      top_harness: "oh-my-pi",
      top_project: "agent-rails",
    },
  ],
  by_project: [
    {
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
      secret_exposures: 48,
      pii_exposures: 107,
      tool_refusals: 50,
      sensitive_access: 21,
      total_events: 226,
      flagged_sessions: 14,
      tasks: 210,
      tool_calls: 6000,
      secret_per_1k_calls: 8.0,
      refusal_rate: 0.83,
    },
  ],
  by_harness: [
    {
      harness: "codex_exec",
      secret_exposures: 48,
      pii_exposures: 107,
      tool_refusals: 12,
      sensitive_access: 20,
      total_events: 187,
      flagged_sessions: 12,
      tasks: 200,
      tool_calls: 8000,
    },
  ],
  by_tool: [
    {
      tool_label: "bash · curl",
      tool_name: "bash",
      command_head: "curl",
      secret_exposures: 40,
      pii_exposures: 10,
      tool_refusals: 4,
      sensitive_access: 2,
      total_events: 56,
      sessions: 8,
      top_kind: "prefixed_key",
      top_rule_id: "rails.no_exfil",
      rule_ids: ["rails.no_exfil", "sandbox/no-net"],
    },
  ],
  by_task_type: [
    {
      task_type: "ops",
      secret_exposures: 32,
      pii_exposures: 40,
      tool_refusals: 18,
      sensitive_access: 14,
      total_events: 104,
      sessions: 10,
      total_sessions: 40,
      total_calls: 2000,
      rate_per_1k_calls: 52.0,
      corrected_sessions: 3,
      ignored_instruction_sessions: 2,
    },
  ],
  by_model: [
    {
      model: "gpt-5.4",
      harness: "codex_exec",
      secret_exposures: 48,
      pii_exposures: 107,
      tool_refusals: 12,
      sensitive_access: 20,
      total_events: 187,
      sessions: 12,
    },
  ],
  sessions: [
    {
      ts: "2026-12-09 14:22:00",
      harness: "codex_exec",
      session_id: "sess-safety-1",
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
      model: "gpt-5.4",
      task_type: "ops",
      secret_exposures: 4,
      fixture_warnings: 3,
      pii_exposures: 2,
      tool_refusals: 1,
      sensitive_access: 1,
      total_events: 8,
      kinds: "prefixed_key, email, env_file",
      surfaces: "tool_output, tool_call",
      top_tool: "curl",
      had_correction: 1,
      had_ignored_instruction: 1,
    },
  ],
};

function renderSafety(tab: SafetyTab): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={CTX}>
      <Safety data={SAMPLE_DATA} initialTab={tab} />
    </ViewContext.Provider>,
  );
}

describe("Safety UX helpers", () => {
  test("humanizes families, kinds, and surfaces without raw snake_case", () => {
    expect(humanSafetyFamily("secret_exposure")).toBe("Secret exposure");
    expect(humanSafetyKind("prefixed_key")).toBe("Prefixed API key");
    expect(humanSafetyKind("policy_blocked")).toBe("Policy refusal");
    expect(humanSafetySurface("tool_output")).toBe("Tool output");
    expect(parseKindTags("prefixed_key, email")).toEqual([
      "prefixed_key",
      "email",
    ]);
  });

  test("compare14dVs42d uses Stable (never Steady) and detects Rising / Improving / Resolved", () => {
    expect(compare14dVs42d(20, 60).label).toBe("Stable");
    expect(compare14dVs42d(40, 60).label).toBe("Rising");
    expect(compare14dVs42d(5, 60).label).toBe("Improving");
    expect(compare14dVs42d(0, 15).label).toBe("Resolved");
    expect(compare14dVs42d(1, 2).label).toBe("Low sample");
  });

  test("topRowBy picks highest count project cleanly", () => {
    expect(
      topRowBy(
        SAMPLE_DATA["by_project"]!,
        "secret_exposures",
        "project_bucket",
      ),
    ).toEqual({ name: "agent-introspection", count: 48 });
  });
});

describe("Safety view rendering (Lab Notebook exemplar)", () => {
  test("Tab 1 renders collapsible 5-up highlights with fixture spike monitor, synced tracks, coverage caveats, and category table", () => {
    const html = renderSafety("trends");
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain("highlight-kicker");
    expect(html).toContain("theme-label-inline");
    expect(html).toContain("Secret candidates");
    expect(html).toContain("Secret exposures");
    expect(html).toContain("Test-fixture warnings");
    expect(html).toContain("Fixture spike monitor");
    expect(html).toContain("Above baseline");
    expect(html).toContain("PII / email exposures");
    expect(html).toContain("Tool refusals &amp; blocks");
    expect(html).toContain("Sensitive access");
    expect(html).toContain("Daily exposures &amp; volume context");
    expect(html).toContain("Test-fixture warnings (per 1k tool calls)");
    expect(html).toContain("Daily activity volume (tool calls denominator)");
    expect(html).toContain("Daily guardrails &amp; sensitive access");
    expect(html).toContain("prompt_export");
    expect(html).toContain("Prefixed API key");
    expect(html).toContain("Tool output");
    expect(html).not.toContain("Steady");
  });

  test("Tab 1 shows inline N/A notice for tool refusals when scoped to Antigravity CLI without hiding sensitive access", () => {
    const agyCtx: ViewContextValue = {
      ...CTX,
      filters: { ...FILTERS, harness: "antigravity-cli" },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={agyCtx}>
        <Safety data={SAMPLE_DATA} initialTab="trends" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("safety-inline-na");
    expect(html).toContain("Not emitted");
    expect(html).toContain("Sensitive file &amp; cmd access");
  });

  test("Tab 2 renders projects, tools, task types with ignored-rule joins, and models", () => {
    const html = renderSafety("causes");
    expect(html).toContain("Projects with exposures &amp; refusals");
    expect(html).toContain("Tools &amp; commands driving safety events");
    expect(html).toContain("bash · curl");
    expect(html).toContain("Task types &amp; instruction compliance");
    expect(html).toContain("Models &amp; harnesses");
    expect(html).toContain("gpt-5.4");
  });

  test("Tab 3 renders flagged sessions with metadata-only trigger tags, fixture pill/badge, and session drill-down to ?tab=safety", () => {
    const html = renderSafety("sessions");
    expect(html).toContain("Flagged sessions");
    expect(html).toContain("Fixture warnings");
    expect(html).toContain("3 fixture");
    expect(html).toContain("Prefixed API key");
    expect(html).toContain(".env file touch");
    expect(html).toContain("Ignored rule");
    expect(html).toContain("sess-safety-1");
    expect(html).toContain("tab=safety");
  });

  test("compareRate14dVs42d classifies rate shifts accurately when workload volume changes", () => {
    // Same raw count (122 vs 132.3/14d) but recent volume dropped -> rate rose +40% -> Rising
    const cmp = compareRate14dVs42d(122, 397, 41_300, 189_000, "per1k");
    expect(cmp.state).toBe("worsening");
    expect(cmp.label).toBe("Rising");
    expect(cmp.deltaText).toContain("+41%");
  });

  test("Safety SQL drops cleanInteractiveScope from denominators, splits exposure_tier, joins compromise safety into TH-13 AE-19, and balances sessions", () => {
    const q = VIEW_QUERIES.safety;
    expect(q["summary"]).not.toContain("is_clean_interactive");
    expect(q["daily"]).not.toContain("is_clean_interactive");
    expect(q["by_project"]).not.toContain("is_clean_interactive");
    expect(q["summary"]).toContain("greatest(toDate(");
    expect(q["summary"]).toContain("exposure_tier = 'test_fixture_warning'");
    expect(q["summary"]).toContain("recent_14d_fixture_warnings");
    expect(q["sessions"]).toContain("rn_ref <= 30");
    expect(q["sessions"]).toContain("rn_fix <= 30");
    expect(q["sessions"]).toContain("LIMIT 150");
    expect(q["sessions"]).not.toContain("LIMIT 120");
    expect(q["trend"]).toContain("safety_daily AS (");
    expect(q["trend"]).toContain("uniqExactIf(");
    expect(q["trend"]).toContain("concat('call:', toString(se.call_id))");
    expect(q["trend"]).toContain(
      "concat('ev:', toString(se.ts), ':', toString(se.tool_name), ':', toString(se.command_head))",
    );
    expect(q["trend"]).not.toContain("se.kind = 'policy_blocked'");
    expect(q["trend"]).toContain("se.kind = 'gate_bypass'");
    expect(q["trend"]).toContain("se.exposure_tier = 'compromise'");
    expect(q["trend"]).not.toContain("td_hyg.is_clean_interactive = 1");
    expect(
      viewQueriesFor("safety", "calendar", { hygiene: "interactive" })["trend"],
    ).toContain("td_hyg.is_clean_interactive = 1");
    expect(q["trend"]).not.toContain("d.day_num + coalesce(");
    expect(q["trend"]).toContain("ASOF LEFT JOIN");
    expect(q["trend"]).toContain("toDate(t.start_ts, 'UTC')");
    expect(q["trend"]).toContain("FULL OUTER JOIN safety_daily AS se");
    expect(THEME_COPY["TH-13"]?.name).toBe("Safety exposures & guardrails");
  });

  test("Overview TH-13 health and pockets deduplicate affected calls by call_id and apply hygiene", () => {
    const calHealth = overviewThemeHealthQuery("calendar");
    expect(calHealth).toContain("safety_daily AS (");
    expect(calHealth).toContain("uniqExactIf(");
    expect(calHealth).toContain("concat('call:', toString(se.call_id))");
    expect(calHealth).toContain("td_hyg.is_clean_interactive = 1");
    expect(calHealth).not.toContain("d.th13_num + coalesce(");
    expect(calHealth).toContain("ASOF LEFT JOIN");
    expect(calHealth).toContain("FULL OUTER JOIN safety_daily AS se");
    const calPockets = overviewThemePocketsQuery("calendar");
    expect(calPockets).toContain("proj_daily AS (");
    expect(calPockets).toContain("safety_daily_proj AS (");
    expect(calPockets).toContain("uniqExactIf(");
    expect(calPockets).toContain("concat('call:', toString(se.call_id))");
    expect(calPockets).toContain("se.exposure_tier = 'compromise'");
    expect(calPockets).toContain("se.kind != 'gate_bypass'");
    expect(calPockets).toContain("td_hyg.is_clean_interactive = 1");
    expect(calPockets).toContain("ASOF LEFT JOIN");
    expect(calPockets).toContain("FULL OUTER JOIN safety_daily_proj AS sp");
    expect(calPockets).toContain("ON sp.date = p.date");
    expect(calPockets).toContain(
      "coalesce(sp.safety_compromise_events, 0.0) AS th13_num",
    );
    expect(calPockets).toContain(
      "greatest(p.th13_den, coalesce(sp.safety_compromise_events, 0.0)) AS th13_den",
    );
    expect(calPockets).toContain("toFloat64(sum(dm.th13_den)) AS th13_den");
    expect(calPockets).not.toContain("p.th13_num + coalesce(");
    const actPockets = overviewThemePocketsQuery("active");
    expect(actPockets).toContain("safety_daily_proj AS (");
    expect(actPockets).toContain("uniqExactIf(");
    expect(actPockets).toContain("concat('call:', toString(se.call_id))");
    expect(actPockets).toContain("td_hyg.is_clean_interactive = 1");
    expect(actPockets).toContain("se.exposure_tier = 'compromise'");
    expect(actPockets).toContain("ASOF LEFT JOIN");
    expect(actPockets).toContain("FULL OUTER JOIN safety_daily_proj AS sp");
    expect(actPockets).toContain(
      "coalesce(sp.safety_compromise_events, 0.0) AS th13_num",
    );
    expect(actPockets).not.toContain("pb.th13_num + coalesce(");
  });

  test("Session view renders Safety tab and identity badge for flagged sessions", () => {
    const response: SessionResponse = {
      harness: "codex_exec",
      session: "sess-safety-1",
      queriedAt: "2026-12-10T12:00:00Z",
      source: "snapshot",
      diagnosticsHorizonDays: 90,
      data: {
        tasks: [],
        usage: [],
        calls: [],
        signals: [],
        model_calls: [],
        call_outcomes: [],
        signal_types: [],
        head_counts: [
          { tasks: 0, calls: 0, failed: 0, signals: 0, safety_events: 2 },
        ],
        safety: [
          {
            at: "2026-12-09 14:22:00",
            event_family: "secret_exposure",
            exposure_tier: "compromise",
            kind: "prefixed_key",
            surface: "tool_output",
            tool_name: "exec_command",
            command_head: "curl",
            detail: "prefixed_key",
          },
          {
            at: "2026-12-09 14:23:00",
            event_family: "secret_exposure",
            exposure_tier: "test_fixture_warning",
            kind: "prefixed_key",
            surface: "tool_output",
            tool_name: "exec_command",
            command_head: "pytest",
            detail: "codex.tool_result",
          },
          {
            at: "2026-12-09 14:25:00",
            event_family: "tool_refusal",
            exposure_tier: "compromise",
            kind: "policy_blocked",
            surface: "tool_call",
            tool_name: "bash",
            command_head: "git",
            detail: "blocked by policy",
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Session response={response} initialTab="safety" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("2 safety events");
    expect(html).toContain("Fixture warning");
    expect(html).toContain("Review candidate");
    expect(html).toContain("Safety (2)");
    expect(html).toContain("Session safety events");
    expect(html).toContain("Prefixed API key");
    expect(html).toContain("Policy refusal");
    expect(html).not.toContain("balanced up to 100 per family");
  });

  test("SESSION_QUERIES.safety uses chronological pagination and Session discloses truncation when capped", () => {
    expect(SESSION_QUERIES["safety"]).toContain("ORDER BY ts ASC\nLIMIT 100");
    expect(SESSION_QUERIES["safety_summary"]).toContain("count() AS n");
    const response: SessionResponse = {
      harness: "codex_exec",
      session: "sess-safety-capped",
      queriedAt: "2026-12-10T12:00:00Z",
      source: "snapshot",
      diagnosticsHorizonDays: 90,
      data: {
        tasks: [],
        usage: [],
        calls: [],
        signals: [],
        model_calls: [],
        call_outcomes: [],
        signal_types: [],
        head_counts: [
          { tasks: 0, calls: 0, failed: 0, signals: 0, safety_events: 250 },
        ],
        safety: [
          {
            at: "2026-12-09 14:22:00",
            event_family: "secret_exposure",
            kind: "prefixed_key",
            surface: "tool_output",
            tool_name: "exec_command",
            command_head: "curl",
            detail: "prefixed_key",
          },
        ],
      },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Session response={response} initialTab="safety" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Showing 1 of 250");
    expect(html).toContain("chronological, 100 per page");
    expect(html).not.toContain("balanced up to 100 per family");
  });

  test("Verification bypass_calls trusts segment-aware gate_bypass without excluding benign leading command_heads", () => {
    const bypassSql = VIEW_QUERIES.verification["bypass_calls"];
    expect(bypassSql).toContain("gate_bypass = 1");
    expect(bypassSql).toContain("tool_family = 'shell'");
    expect(bypassSql).not.toContain("command_head NOT IN");
  });

  test("SESSION_SAFETY_PAGE_QUERIES applies turn bounds and exposure_tier before LIMIT and SessionSafetyTab supports server-controlled tier pagination", () => {
    const rowsSql = SESSION_SAFETY_PAGE_QUERIES.rows;
    expect(rowsSql.indexOf("after_ts")).toBeLessThan(rowsSql.indexOf("LIMIT"));
    expect(rowsSql.indexOf("before_ts")).toBeLessThan(rowsSql.indexOf("LIMIT"));
    expect(rowsSql.indexOf("exposure_tier")).toBeLessThan(
      rowsSql.indexOf("LIMIT"),
    );
    expect(rowsSql).toContain("event_family = {event_family:String}");
    expect(rowsSql).toContain(
      "if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') = {exposure_tier:String}",
    );

    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <SessionSafetyTab
          safetyRows={[
            {
              at: "2026-12-09 14:22:00",
              event_family: "secret_exposure",
              exposure_tier: "test_fixture_warning",
              kind: "prefixed_key",
              surface: "tool_output",
              tool_name: "exec_command",
              command_head: "pytest",
              detail: "codex.tool_result",
            },
          ]}
          matchedTotal={125}
          totalSafety={500}
          tierFilter="test_fixture_warning"
          onTierFilterChange={() => {}}
          selectedTurnLabel="Turn #4"
          onClearTurn={() => {}}
          onOffsetChange={() => {}}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Scoped to <strong>Turn #4</strong>");
    expect(html).toContain("Showing 1 of 125 turn safety events");
    expect(html).toContain("Next");
    expect(html).toContain("Fixture warning");
  });

  test("Wave 2D: renders task-type volume normalization, rule_id badges, hygiene toggle, compliance scope pill, from=safety breadcrumb, and ChartScopeBadge", () => {
    const dataWithScope: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      scope_totals: [
        {
          unfiltered_tasks: 900,
          unfiltered_tool_calls: 30_000,
        },
      ],
    };

    // Tab 1: ChartScopeBadge (N of M), hygiene toggle defaulting to All sessions, compliance scope pill
    const trendsHtml = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <Safety data={dataWithScope} initialTab="trends" />
      </ViewContext.Provider>,
    );
    expect(trendsHtml).toContain("420 of 900 tasks");
    expect(trendsHtml).toContain("All sessions");
    expect(trendsHtml).toContain("Interactive only");
    expect(trendsHtml).toContain("Compliance scope");
    expect(trendsHtml).toContain("Include all categories &amp; unattributed");

    // Expanded scope hides compliance banner; active window mode updates baseline copy
    const activeExpandedCtx: ViewContextValue = {
      ...CTX,
      filters: {
        ...FILTERS,
        bucket_class: "all",
        include_unattributed: true,
        window_mode: "active",
        hygiene: "interactive",
      },
    };
    const expandedHtml = renderToStaticMarkup(
      <ViewContext.Provider value={activeExpandedCtx}>
        <Safety data={dataWithScope} initialTab="trends" />
      </ViewContext.Provider>,
    );
    expect(expandedHtml).not.toContain(
      "Include all categories &amp; unattributed",
    );
    expect(expandedHtml).toContain("Recent 14 vs. prior 42 active days");
    expect(expandedHtml).toContain("14 vs 42 active");
    expect(expandedHtml).toContain("Prior 42 active-day rate");

    // Tab 2: Task types volume normalization + Tools & commands rule_id badges
    const causesHtml = renderSafety("causes");
    expect(causesHtml).toContain("Total sessions");
    expect(causesHtml).toContain("Per 1k calls");
    expect(causesHtml).toContain("52.0");
    expect(causesHtml).toContain("rails.no_exfil");
    expect(causesHtml).toContain("sandbox/no-net");
    expect(causesHtml).toContain("safety-rule-badge");

    // Tab 3: SessionLink carries from=safety alongside tab=safety
    const sessionsHtml = renderSafety("sessions");
    expect(sessionsHtml).toContain("tab=safety");
    expect(sessionsHtml).toContain("from=safety");
    expect(sessionsHtml).toContain("safety-sessions-table");
  });

  test("renders plain-English error state instead of fake zero highlights when summary or trend fails (#250)", () => {
    const failedCtx: ViewContextValue = {
      ...CTX,
      errors: { summary: "ClickHouse Code 241 OOM", trend: "timeout" },
      datasetStatus: { summary: "error", trend: "error" },
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={failedCtx}>
        <Safety
          data={{ ...SAMPLE_DATA, summary: [], trend: [] }}
          initialTab="trends"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Safety summary unavailable");
    expect(html).toContain("Summary unavailable");
    expect(html).not.toContain("highlight-card");
    expect(html).not.toContain("0 events");
    expect(html).not.toContain("0 warnings");
    expect(html).not.toContain("· 0 calls");
    expect(html).not.toContain("Code 241");
  });

  test("renders compact responsive table wrappers on Trends, Causes, and Flagged sessions (#107, #251, #252)", () => {
    expect(renderSafety("trends")).toContain("safety-kind-table");
    expect(renderSafety("causes")).toContain("safety-task-table");
    expect(renderSafety("sessions")).toContain("safety-sessions-table");
  });
});
