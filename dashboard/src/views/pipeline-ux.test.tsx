import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Filters, Registry, Row } from "../contracts";
import { ViewContext, type ViewContextValue } from "../components";
import { Pipeline } from "./Pipeline";
import {
  coverageHref,
  PipelineCoverage,
  readCoverageStateFilter,
} from "./PipelineCoverage";
import {
  countDistinctHiddenSignals,
  countMatchingCells,
  humanizeRouteText,
  summarizeHarnessParity,
  type HarnessCoverageStats,
} from "./pipeline-coverage-helpers";
import {
  displayHarnessName,
  fmtPreciseTokens,
  humanizeHarnessList,
  humanLoaderView,
  humanScheduleState,
  summarizeLoaderIssues,
} from "./pipeline-helpers";

const sampleRegistry: Registry = {
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "codex_cli_rs", label: "Codex CLI", enabled: 1 },
    { harness: "codex-app-server", label: "Codex app-server", enabled: 1 },
    { harness: "codex_exec", label: "Codex exec", enabled: 1 },
    { harness: "oh-my-pi", label: "Oh-My-Pi", enabled: 1 },
    { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
  ],
  signals: [
    {
      signal: "tools.calls",
      view: "tools",
      view_title: "Tools",
      title: "Tool calls",
      question: "How many tool calls ran?",
      unit: "calls",
      formula: "count()",
      scope: "harness",
    },
    {
      signal: "delegation.subagent",
      view: "overview",
      view_title: "Overview",
      title: "Subagent delegation",
      question: "How often are subagents spawned?",
      unit: "count",
      formula: "count()",
      scope: "harness",
    },
  ],
  support: [],
  routes: [
    {
      harness: "codex_cli_rs",
      harness_label: "Codex CLI",
      route: "codex.agent_communication",
      source: "logs",
      match: "codex.agent_communication",
      expect: "rows",
      description: "codex.agent_communication (invoke_agent <agent>)",
    },
  ],
  strays: [],
  exclusions: [
    {
      signal: "x.one",
      view: "tools",
      title: "X one",
      missing: "All",
      reason: "none",
    },
    {
      signal: "x.two",
      view: "tools",
      title: "X two",
      missing: "All",
      reason: "none",
    },
  ],
  hidden: [
    {
      signal: "h.1",
      view: "tools",
      title: "H1",
      missing: "A",
      note: "not emitted",
    },
    {
      signal: "h.1",
      view: "tools",
      title: "H1",
      missing: "B",
      note: "not emitted",
    },
    {
      signal: "h.2",
      view: "tools",
      title: "H2",
      missing: "A",
      note: "not emitted",
    },
  ],
};

const baseFilters: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  window_mode: "calendar",
};

function renderWithCtx(
  node: ReactElement,
  overrides: Partial<ViewContextValue> = {},
): string {
  const ctx: ViewContextValue = {
    filters: baseFilters,
    registry: sampleRegistry,
    contributions: {},
    minRateN: 20,
    sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
    errors: {},
    viewHref: (id, next = baseFilters) => {
      const p = new URLSearchParams({ start: next.start });
      if (next.harness) p.set("harness", next.harness);
      return `/${id}?${p.toString()}`;
    },
    navigate: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>{node}</ViewContext.Provider>,
  );
}

describe("Pipeline & Coverage UX helpers", () => {
  test("humanizes harness names, loader views, schedule states, and precise tokens", () => {
    expect(displayHarnessName("oh-my-pi")).toBe("Oh-My-Pi");
    expect(displayHarnessName(["o", "mp"].join(""))).toBe("Oh-My-Pi");
    expect(
      humanizeHarnessList(`${["o", "mp"].join("")}, Claude Code, Codex CLI`),
    ).toBe("Oh-My-Pi, Claude Code, Codex CLI");
    expect(humanLoaderView("refresh_task_diagnostics_history")).toBe(
      "Task diagnostics (history)",
    );
    expect(humanLoaderView("refresh_task_outcomes_history")).toBe(
      "Task outcomes (history)",
    );
    expect(humanScheduleState("WaitingForDependencies")).toBe(
      "Waiting for dependencies",
    );
    expect(fmtPreciseTokens(2_948_100_000)).toBe("2.95B");
    expect(fmtPreciseTokens(2_940_000_000)).toBe("2.94B");
    expect(fmtPreciseTokens(-8_100_000)).toBe("−8.10M");
  });

  test("distinguishes failing vs overdue loaders in action labels", () => {
    const res = summarizeLoaderIssues({
      loader_summary: [{ ok: 20, total: 22, failing: 2 }],
      loaders: [
        {
          view: "refresh_task_diagnostics_history",
          stale: 1,
          refresh_error: 1,
        },
        {
          view: "refresh_daily_anchor_rollups_history",
          stale: 1,
          refresh_error: 0,
        },
      ],
    });
    expect(res.errorCount).toBe(1);
    expect(res.overdueOnly).toBe(1);
    expect(res.actionLabel).toBe("1 failing, 1 overdue →");
  });

  test("deduplicates hidden signals, counts matching cells, humanizes routes, and detects ties", () => {
    expect(countDistinctHiddenSignals(sampleRegistry.hidden)).toBe(2);
    expect(
      humanizeRouteText("codex.agent_communication (invoke_agent <agent>)", ""),
    ).toBe("Codex agent communication (invoke agent)");

    const lookup = new Map<string, Row>([
      [
        "s1:claude-code",
        { signal: "s1", harness: "claude-code", state: "no events" },
      ],
      [
        "s1:oh-my-pi",
        { signal: "s1", harness: "oh-my-pi", state: "no events" },
      ],
      [
        "s2:claude-code",
        { signal: "s2", harness: "claude-code", state: "healthy" },
      ],
    ]);
    expect(
      countMatchingCells(
        [{ signal: "s1" }, { signal: "s2" }],
        ["claude-code", "oh-my-pi"],
        lookup,
        "no events",
      ),
    ).toBe(2);

    const stats: HarnessCoverageStats[] = [
      {
        harness: "oh-my-pi",
        label: "Oh-My-Pi",
        healthy: 60,
        applicable: 60,
        unexplained: 0,
        explained: 0,
        noEvents: 0,
        notApplicable: 5,
        share: 100,
      },
      {
        harness: "antigravity-cli",
        label: "Antigravity CLI",
        healthy: 60,
        applicable: 60,
        unexplained: 0,
        explained: 0,
        noEvents: 0,
        notApplicable: 5,
        share: 100,
      },
      {
        harness: "codex-app-server",
        label: "Codex app-server",
        healthy: 59,
        applicable: 62,
        unexplained: 0,
        explained: 0,
        noEvents: 3,
        notApplicable: 3,
        share: 95.16,
      },
    ];
    const parity = summarizeHarnessParity(stats);
    expect(parity.bestTied.length).toBe(2);
    expect(parity.median).toBe(100);
    expect(readCoverageStateFilter("?state=no+events")).toBe("no events");
    expect(
      coverageHref((id) => `/${id}?preset=14d`, baseFilters, "unexplained"),
    ).toBe("/pipeline/coverage?preset=14d&state=unexplained");
  });
});

describe("Pipeline & Coverage view rendering (Lab Notebook exemplar)", () => {
  const sampleData: Record<string, Row[]> = {
    verdict: [
      {
        tone: "worsening",
        mark: "✕",
        label: "Inspect",
        headline: "Inspect 1 failing loader.",
      },
    ],
    loader_summary: [{ ok: 20, total: 22, failing: 2 }],
    loaders: [
      {
        view: "refresh_task_diagnostics_history",
        status: "WaitingForDependencies",
        status_label: "Memory limit exceeded",
        stale: 1,
        refresh_error: 1,
        error_summary: "Memory limit exceeded",
        last_success: "2026-12-09 10:00:00",
        age_seconds: 120,
        written_rows: 0,
      },
      {
        view: "refresh_daily_anchor_rollups_history",
        status: "WaitingForDependencies",
        status_label: "Overdue",
        stale: 1,
        refresh_error: 0,
        last_success: "2026-12-09 10:00:00",
        age_seconds: 90,
        written_rows: 10,
      },
    ],
    spool_summary: [{ reporting: 3, unknown: 0 }],
    spool_status: [
      { host: "mac-1", state: "ok", age_seconds: 30, pending: 0, rejected: 0 },
    ],
    freshness_summary: [{ missing_facts: 0, max_lag_seconds: 0 }],
    freshness: [
      {
        harness: "claude-code",
        source: "spans",
        facts_missing: 0,
        lag_seconds: 0,
        source_age_seconds: 12,
      },
    ],
    parity_summary: [{ window_label: "Trailing 7d" }],
    parity: [
      {
        harness: "antigravity-cli",
        raw_operations: 12598,
        fact_operations: 12525,
        raw_input: 2_948_100_000,
        fact_input: 2_940_000_000,
        raw_cached: 100,
        fact_cached: 100,
        raw_output: 50,
        fact_output: 50,
        ok: 0,
      },
    ],
    host_parity: [
      {
        harness: "",
        calls: 1000,
        with_host: 999,
        fill_rate: 99.9,
        distinct_hosts: 2,
      },
      {
        harness: "claude-code",
        calls: 1000,
        with_host: 999,
        fill_rate: 99.9,
        distinct_hosts: 2,
        parity_status: "healthy",
      },
    ],
    hook_otel_parity: [
      {
        harness: "oh-my-pi",
        hook_sessions: 10,
        otel_sessions: 50,
        eligible_sessions: 50,
        matched_sessions: 9,
        parity_rate: 18.0,
        parity_applicability: "applicable",
      },
    ],
    sanitization: [
      {
        source: "",
        rows: 1000,
        violations: 100,
        forbidden_keys: 0,
        long_status: 100,
        home_paths: 0,
      },
      {
        source: "logs",
        rows: 1000,
        violations: 100,
        forbidden_keys: 0,
        long_status: 100,
        home_paths: 0,
      },
    ],
    coverage_summary: [{ cells: 12, unexplained: 0 }],
    coverage: [
      {
        signal: "tools.calls",
        view: "tools",
        title: "Tool calls",
        harness: "claude-code",
        state: "healthy",
        own: 10,
        foreign: 0,
        unexplained: 0,
      },
      {
        signal: "tools.calls",
        view: "tools",
        title: "Tool calls",
        harness: "oh-my-pi",
        state: "no events",
        own: 0,
        foreign: 0,
        unexplained: 0,
      },
      {
        signal: "delegation.subagent",
        view: "overview",
        title: "Subagent delegation",
        harness: "claude-code",
        state: "not applicable",
        own: 0,
        foreign: 0,
        unexplained: 0,
      },
    ],
    daily_rows: [
      { day: "2026-12-08", harness_key: "claude-code", n: 400 },
      { day: "2026-12-09", harness_key: "oh-my-pi", n: 600 },
    ],
    jev_decisions: [
      {
        calls: 100,
        attempts: 100,
        retry_rate: 0,
        cost_usd: 0.27,
        p50_latency_ms: 248,
        p95_latency_ms: 490,
        failed: 0,
        v2_rows: 100,
        v1_rows: 0,
        question_versions: 2,
        labelled: 100,
      },
    ],
    jev_judgments: [
      {
        judgment: "correction",
        primitive: "noul",
        trigger_rate: 42.5,
        cases: 100,
        triggered_or_populated: 42,
        attempts: 100,
        v2_cases: 100,
        failed_cases: 0,
        avg_confidence_or_score: 0.42,
      },
    ],
    jev_failures: [],
  };

  test("Pipeline Health tab omits duplicate Host panel, ghost pills, and Steady", () => {
    const html = renderWithCtx(
      <Pipeline data={sampleData} initialTab="health" />,
    );
    expect(html).toContain("Per-harness health matrix");
    expect(html).toContain("Sanitization audit (selected range)");
    expect(html).not.toContain("(all-time)");
    expect(html).not.toContain("Host attribution by harness");
    expect(html).not.toContain("state-chip");
    expect(html).not.toContain("Steady");
    expect(html).toContain("1 failing, 1 overdue →");
    expect(html).toContain("Oh-My-Pi 18.0%");
    expect(html).toContain("Status &gt; 160 chars");
  });

  test("Pipeline Jev tab uses neutral categorical bars, active default sort, and mixed-window rubric notice", () => {
    const html = renderWithCtx(<Pipeline data={sampleData} initialTab="jev" />);
    expect(html).toContain("var(--color-cat-5)");
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain("2 versions (mixed window)");
    expect(html).not.toContain("P95 490 ms");
    expect(html).not.toContain("Zero Jev classification failures recorded");
  });

  test("Pipeline Ingest tab shows single Daily chart without redundant share table or mystery track swatch", () => {
    const html = renderWithCtx(
      <Pipeline data={sampleData} initialTab="ingest" />,
    );
    expect(html).toContain("Daily telemetry rows by harness");
    expect(html).not.toContain("Ingest share by harness");
    expect(html).toContain("var(--color-cat-5)");
  });

  test("Pipeline Lookup tab humanizes loader views/schedules and displays precise token deltas", () => {
    const loadersHtml = renderWithCtx(
      <Pipeline
        data={sampleData}
        initialTab="lookup"
        initialLookupSubTab="loaders"
      />,
    );
    expect(loadersHtml).toContain("Task diagnostics (history)");
    expect(loadersHtml).toContain("Waiting for dependencies");
    expect(loadersHtml).not.toContain(">WaitingForDependencies<");

    const parityHtml = renderWithCtx(
      <Pipeline
        data={sampleData}
        initialTab="lookup"
        initialLookupSubTab="parity"
      />,
    );
    expect(parityHtml).toContain("2.95B");
    expect(parityHtml).toContain("2.94B");
    expect(parityHtml).toContain("−8.10M");
    expect(parityHtml).toContain("Differs");
    expect(parityHtml).not.toContain("possible break");
  });

  test("PipelineCoverage renders deduplicated hidden count, fixed matrix, reference tick, and conditional Investigate panel", () => {
    const matrixHtml = renderWithCtx(
      <PipelineCoverage data={sampleData} initialTab="matrix" />,
    );
    expect(matrixHtml).toContain("pl-table-fixed");
    expect(matrixHtml).toContain("2 signals");
    expect(matrixHtml).toContain("pl-view-tag");
    expect(matrixHtml).toContain("Filter by view");

    const summaryCleanHtml = renderWithCtx(
      <PipelineCoverage data={sampleData} initialTab="summary" />,
    );
    expect(summaryCleanHtml).not.toContain("Filter by view");
    expect(summaryCleanHtml).not.toContain("Investigate unexplained cells");
    expect(summaryCleanHtml).toContain("pl-bar-tick");
    expect(summaryCleanHtml).toContain("Matrix →");
    expect(summaryCleanHtml).toContain("Open Claude Code in coverage matrix");

    const summaryBadHtml = renderWithCtx(
      <PipelineCoverage
        data={{
          ...sampleData,
          coverage_summary: [{ cells: 3, unexplained: 1 }],
          coverage: [
            {
              signal: "tools.calls",
              view: "tools",
              title: "Tool calls",
              harness: "claude-code",
              state: "stray (unexplained)",
              own: 0,
              foreign: 4,
              unexplained: 4,
            },
          ],
        }}
        initialTab="summary"
      />,
    );
    expect(summaryBadHtml).toContain("Investigate unexplained cells");
  });

  test("Pipeline and Coverage grid highlight strips match Overview 5-band card anatomy and toolbar scope note", () => {
    const pipelineHtml = renderWithCtx(
      <Pipeline data={sampleData} initialTab="health" />,
    );
    expect(pipelineHtml).toContain("highlights-strip highlights-strip-4");
    expect(pipelineHtml.match(/class="highlight-card"/g)?.length).toBe(4);
    expect(pipelineHtml.match(/class="theme-icon-badge"/g)?.length).toBe(4);
    expect(
      pipelineHtml.match(/class="highlight-tag(?:\s+highlight-tag-btn)?"/g)
        ?.length,
    ).toBe(4);
    expect(pipelineHtml).toContain("Data trust summary:");
    expect(pipelineHtml).toContain("Scheduled refresh");
    expect(pipelineHtml).toContain("Raw vs. facts");
    expect(pipelineHtml).toContain("Route matrix");
    expect(pipelineHtml).toContain("Window ingest");
    expect(pipelineHtml).toContain("view-link pl-card-action");
    expect(pipelineHtml).not.toContain("pl-action-chip");
    expect(pipelineHtml).toContain("toolbar-scope-note");
    expect(pipelineHtml).not.toContain("pl-scope-pill");

    const coverageHtml = renderWithCtx(
      <PipelineCoverage data={sampleData} initialTab="matrix" />,
    );
    expect(coverageHtml).toContain("highlights-strip highlights-strip-4");
    expect(coverageHtml.match(/class="highlight-card"/g)?.length).toBe(4);
    expect(coverageHtml.match(/class="theme-icon-badge"/g)?.length).toBe(4);
    expect(coverageHtml.match(/class="highlight-tag"/g)?.length).toBe(4);
    expect(coverageHtml).toContain("highlight-dot-context");
    expect(coverageHtml).toContain("highlight-dot-models");
    expect(coverageHtml).not.toContain("pl-card-meta");
    expect(coverageHtml).toContain("Unexplained cells");
    expect(coverageHtml).toContain("Healthy capture");
    expect(coverageHtml).toContain("Visible signals");
    expect(coverageHtml).toContain("Harness spread");
    expect(coverageHtml).toContain("pocket-tag pocket-tag-best");
    expect(coverageHtml).toContain("pocket-tag pocket-tag-worst");
  });

  test("Pipeline trust summary reports sanitization check unavailable when sanitization fails or is missing", () => {
    const failedHtml = renderWithCtx(
      <Pipeline
        data={{ ...sampleData, sanitization: [] }}
        initialTab="health"
      />,
      {
        errors: { sanitization: "ClickHouse timeout" },
        datasetStatus: { sanitization: "error" },
      },
    );
    expect(failedHtml).toContain("sanitization check unavailable");
    expect(failedHtml).not.toContain("0 sanitization violations in window");

    const missingHtml = renderWithCtx(
      <Pipeline
        data={{ ...sampleData, sanitization: [] }}
        initialTab="health"
      />,
    );
    expect(missingHtml).toContain("sanitization check unavailable");
    expect(missingHtml).not.toContain("0 sanitization violations in window");
  });
});
