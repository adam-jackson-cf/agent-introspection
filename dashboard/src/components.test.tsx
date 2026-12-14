import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ALL_TIME_DAYS, filterQuery, lastDays } from "./app-state";
import { DailyChart, PanelContext, seriesAreHarnesses } from "./charts";
import {
  comparatorWindowLabels,
  Contributors,
  failedSources,
  FoldSection,
  HighlightsStrip,
  InfoNote,
  isMutedRate,
  Panel,
  panelContribution,
  SessionLink,
  SnapshotHorizonNote,
  VerdictBanner,
  ViewContext,
  ViewLink,
  type ViewContextValue,
} from "./components";
import { HARNESSES, type Filters, type Registry } from "./contracts";
import { HARNESS_COLOR, SERIES } from "./format";
import { HARNESS_TOKENS, PART_TOKENS } from "./tokens";
import { FrictionHandoffsTab } from "./views/friction/handoffs";
import {
  describeActiveGuardrailScope,
  isGuardrailsScopeNarrowed,
  VerificationGuardrailsSection,
} from "./views/verification/guardrails";

const chip = (state: string, rows = 0, from: string | null = null) =>
  ({ state, rows, from }) as never;

describe("palette and rate thresholds", () => {
  test("non-harness series never share a harness colour", () => {
    const harness = new Set<string>(HARNESS_TOKENS);
    for (const color of [...PART_TOKENS, ...SERIES]) {
      expect(harness.has(color)).toBe(false);
    }
  });

  test("every registry harness has its own identity slot", () => {
    expect(HARNESS_TOKENS.length).toBeGreaterThanOrEqual(HARNESSES.length);
    const colors = HARNESSES.map((harness) => HARNESS_COLOR[harness]);
    expect(new Set(colors).size).toBe(HARNESSES.length);
    for (const color of colors) {
      expect(HARNESS_TOKENS as readonly string[]).toContain(color);
    }
  });

  test("a rate is muted below the server threshold and not at it", () => {
    expect(isMutedRate(19, 20)).toBe(true);
    expect(isMutedRate(20, 20)).toBe(false);
  });
});

describe("panel chips", () => {
  test("rows win, with the measured signal's start day; otherwise the most telling state", () => {
    expect(
      panelContribution(
        {
          a: { "oh-my-pi": chip("rows", 3, "2026-09-24") },
          b: { "oh-my-pi": chip("rows", 9) },
        },
        ["a", "b"],
        "oh-my-pi",
      ),
    ).toEqual({ state: "rows", rows: 9, from: "2026-09-24" });
    expect(
      panelContribution(
        {
          a: { codex_exec: chip("no activity") },
          b: { codex_exec: chip("route missing") },
        },
        ["a", "b"],
        "codex_exec",
      ),
    ).toEqual({ state: "route missing", rows: 0, from: null });
    expect(panelContribution({}, ["a"], "claude-code").state).toBe(
      "not applicable",
    );
  });
});

const registry = {
  signals: [{ signal: "friction.interrupt", scope: "harness" }],
  harnesses: [
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
  ],
  support: [],
  hidden: [],
} as unknown as Registry;

const view: ViewContextValue = {
  registry,
  contributions: {
    "friction.interrupt": {
      "oh-my-pi": { state: "rows", rows: 12, from: null },
      "claude-code": { state: "no events", rows: 0, from: null },
    },
  },
  filters: { start: "", end: "", harness: "" },
  minRateN: 0,
  sessionHref: () => "",
  viewHref: () => "",
  navigate: () => {},
  errors: {},
};

const chips = (neutral: boolean) =>
  renderToStaticMarkup(
    <ViewContext.Provider value={view}>
      <Contributors signals={["friction.interrupt"]} neutral={neutral} />
    </ViewContext.Provider>,
  );

describe("contributor chips", () => {
  test("harness charts keep coloured chips that act as the legend", () => {
    const html = chips(false);
    expect(html).toContain("<i ");
    expect(html).not.toContain("Data from");
  });

  test("a chart of parts gets neutral source status with no colour swatch", () => {
    const html = chips(true);
    expect(html).toContain("Data from");
    expect(html).toContain("Oh-My-Pi");
    expect(html).toContain("no events");
    expect(html).not.toContain("<i ");
  });
});

describe("chart legend beside chips", () => {
  const rows = [{ day: "2026-09-01", a: 1 }];
  const chart = (series: { key: string; label: string; color: string }[]) =>
    renderToStaticMarkup(
      <PanelContext.Provider
        value={{ label: "P", harnessChips: true, reportSeries: () => {} }}
      >
        <DailyChart
          rows={rows}
          series={series}
          kind="line"
          format={(value) => String(value)}
        />
      </PanelContext.Provider>,
    );
  const harnesses = [
    { key: "oh-my-pi", label: "omp", color: "red" },
    { key: "claude-code", label: "Claude Code", color: "blue" },
  ];
  const parts = [
    { key: "interrupt", label: "Interrupt", color: "green" },
    { key: "steer", label: "Steer", color: "gold" },
  ];

  test("harness series lean on the chips; other series carry their own legend", () => {
    expect(seriesAreHarnesses(harnesses)).toBe(true);
    expect(seriesAreHarnesses(parts)).toBe(false);
    expect(chart(harnesses)).not.toContain('class="legend"');
    expect(chart(parts)).toContain('class="legend"');
  });
});

describe("InfoNote route row counts", () => {
  const noteRegistry = {
    signals: [
      {
        signal: "friction.interrupt",
        title: "Interrupted tasks",
        question: "How often?",
        formula: "interrupted / tasks",
        scope: "harness",
      },
    ],
    harnesses: [
      { harness: "oh-my-pi", label: "omp", enabled: 1 },
      { harness: "claude-code", label: "Claude Code", enabled: 1 },
    ],
    support: [
      {
        signal: "friction.interrupt",
        harness: "oh-my-pi",
        alignment: "aligned",
        route: "omp.tasks",
        note: "",
      },
      {
        signal: "friction.interrupt",
        harness: "claude-code",
        alignment: "aligned",
        route: "claude.tasks",
        note: "",
      },
    ],
    routes: [],
    hidden: [],
  } as unknown as Registry;

  const renderNote = (contributions: ViewContextValue["contributions"]) =>
    renderToStaticMarkup(
      <ViewContext.Provider
        value={{ ...view, registry: noteRegistry, contributions }}
      >
        <InfoNote signals={["friction.interrupt"]} />
      </ViewContext.Provider>,
    );

  test("distinguishes missing route counts from a true zero", () => {
    const missing = renderNote({});
    expect(missing).toContain("Row count unavailable");
    expect(missing).not.toContain("0 rows on this route in the window");

    const present = renderNote({
      "friction.interrupt": {
        "oh-my-pi": { state: "rows", rows: 12, from: null },
        "claude-code": { state: "no events", rows: 0, from: null },
      },
    });
    expect(present).toContain("12 rows on this route in the window");
    expect(present).toContain("0 rows on this route in the window");
    expect(present).not.toContain("Row count unavailable");
  });
});

function renderErrorPanel(
  errors: Record<string, string>,
  source: string | string[],
): string {
  return renderToStaticMarkup(
    <ViewContext.Provider
      value={{
        ...view,
        registry: { signals: [] } as unknown as Registry,
        contributions: {},
        errors,
      }}
    >
      <Panel title="Latency" signals={[]} source={source}>
        <p>panel body</p>
      </Panel>
    </ViewContext.Provider>,
  );
}

describe("Panel error state", () => {
  test("a panel whose dataset failed shows the failure instead of its body", () => {
    const html = renderErrorPanel(
      { latency: "Code: 241. Memory limit" },
      "latency",
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Code: 241. Memory limit");
    expect(html).not.toContain("panel body");
  });

  test("panels on other datasets, or with no source, render normally", () => {
    expect(renderErrorPanel({ latency: "failed" }, "daily")).toContain(
      "panel body",
    );
    expect(renderErrorPanel({ latency: "failed" }, [])).toContain("panel body");
  });

  test("any failed dataset of several fails the panel, each message once", () => {
    expect(
      failedSources({ a: "x", b: "x", c: "y" }, ["a", "b", "c", "missing"]),
    ).toEqual(["x", "y"]);
    const html = renderErrorPanel({ a: "x", b: "x", c: "y" }, ["a", "b", "c"]);
    expect(html).not.toContain("panel body");
    expect(html).toContain("<span>x · y</span>");
    expect(renderErrorPanel({ b: "x" }, ["a", "b"])).not.toContain(
      "panel body",
    );
  });
});

describe("Panel partial signal support", () => {
  const partialRegistry = {
    signals: [
      {
        signal: "provider.retries",
        title: "Provider retries",
        question: "How often did model calls retry?",
        formula: "count(retry)",
        scope: "harness",
      },
    ],
    harnesses: [
      { harness: "claude-code", label: "Claude Code", enabled: 1 },
      { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
    ],
    support: [
      {
        signal: "provider.retries",
        harness: "claude-code",
        harness_label: "Claude Code",
        route: "claude.retries",
        alignment: "aligned",
        note: "Mapped from retry events.",
      },
      {
        signal: "provider.retries",
        harness: "antigravity-cli",
        harness_label: "Antigravity CLI",
        route: "",
        alignment: "not emitted",
        note: "Antigravity CLI does not emit retry attempts.",
      },
    ],
    routes: [],
    hidden: [
      {
        signal: "provider.retries",
        view: "models",
        title: "Provider retries",
        missing: "Antigravity CLI",
        note: "Antigravity CLI does not emit retry attempts.",
      },
    ],
  } as unknown as Registry;

  const renderRetryPanel = (harness: Filters["harness"]) =>
    renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...view,
          registry: partialRegistry,
          contributions: {},
          filters: { ...view.filters, harness },
        }}
      >
        <Panel title="Provider retries" signals={["provider.retries"]}>
          <p>retry table</p>
        </Panel>
      </ViewContext.Provider>,
    );

  test("renders partially-supported panels for All and supporting harnesses, hiding only unsupported harness", () => {
    expect(renderRetryPanel("")).toContain("retry table");
    expect(renderRetryPanel("claude-code")).toContain("retry table");
    expect(renderRetryPanel("antigravity-cli")).toBe("");
  });
});

function renderViewLink(
  filters: Filters,
  destination:
    "tools" | "verification" | "cost" | "overview" | "pipeline" = "tools",
): string {
  return renderToStaticMarkup(
    <ViewContext.Provider
      value={{
        ...view,
        registry: { signals: [] } as unknown as Registry,
        contributions: {},
        filters,
        viewHref: (id, next) => `/${id}?${filterQuery(next ?? filters)}`,
      }}
    >
      <ViewLink view={destination}>Open {destination}</ViewLink>
    </ViewContext.Provider>,
  );
}

describe("ViewLink", () => {
  test("keeps the preset range and the harness, and names its destination", () => {
    const html = renderViewLink({
      ...lastDays(30),
      range: 30,
      harness: "claude-code",
    });
    expect(html).toContain('href="/tools?range=30&amp;harness=claude-code"');
    expect(html).toContain("Open tools");
  });

  test("clamps long-range presets to 90d when linking to pipeline while keeping them on analytical views", () => {
    const long180 = {
      ...lastDays(180),
      range: 180,
      harness: "oh-my-pi" as const,
    };
    const allTime = {
      ...lastDays(ALL_TIME_DAYS),
      range: ALL_TIME_DAYS,
      harness: "" as const,
    };
    expect(renderViewLink(long180, "pipeline")).toContain(
      'href="/pipeline?range=90&amp;harness=oh-my-pi"',
    );
    expect(renderViewLink(allTime, "pipeline")).toContain(
      'href="/pipeline?range=90"',
    );
    expect(renderViewLink(long180, "tools")).toContain(
      'href="/tools?range=180&amp;harness=oh-my-pi"',
    );
    expect(renderViewLink(allTime, "verification")).toContain(
      'href="/verification?range=all"',
    );
    expect(renderViewLink(long180, "cost")).toContain(
      'href="/cost?range=180&amp;harness=oh-my-pi"',
    );
    expect(renderViewLink(allTime, "overview")).toContain(
      'href="/overview?range=all"',
    );
  });
});

describe("FoldSection dataset status and VerdictBanner comparator labels", () => {
  test("FoldSection shows historical horizon notice and error instead of 0 rows when dataset is skipped or failed", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...view,
          datasetStatus: { policy_denials: "skipped_historical" },
          errors: { hook_executions: "Query timeout" },
          coverage: {
            source: "task_diagnostics_snapshot",
            horizonDays: 90,
            horizonStart: "2026-09-08T00:00:00.000Z",
            coveredStart: "2026-09-08T00:00:00.000Z",
            state: "partial",
            reason: "snapshot_horizon",
            scope: "datasets",
            datasets: ["policy_denials"],
          },
        }}
      >
        <FoldSection
          summary="Policy refusals"
          source="policy_denials"
          count={0}
        >
          <p>No policy-blocked tool calls</p>
        </FoldSection>
        <FoldSection
          summary="Lifecycle hooks"
          source="hook_executions"
          count={0}
        >
          <p>No hooks</p>
        </FoldSection>
      </ViewContext.Provider>,
    );
    expect(html).toContain("Unavailable (&gt;90d)");
    expect(html).toContain(
      "Detail unavailable beyond the 90-day snapshot horizon",
    );
    expect(html).not.toContain("No policy-blocked tool calls");
    expect(html).toContain("Query timeout");
    expect(html).not.toContain("No hooks");
  });

  test("comparatorWindowLabels and VerdictBanner render active-days labels when active mode is selected", () => {
    const activeLabels = comparatorWindowLabels({
      window_mode: "active",
      comparator_unit: "active_days",
      comparator_recent_days: 14,
      comparator_prior_days: 42,
    });
    expect(activeLabels.comparison).toBe(
      "14 active days vs. prior 42 active days",
    );
    expect(activeLabels.pairCompact).toBe("14+42 active days");

    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{ ...view, filters: { ...view.filters, window_mode: "active" } }}
      >
        <VerdictBanner
          verdict={{
            tone: "flat",
            window_mode: "active",
            comparator_unit: "active_days",
            comparator_active_days: 31,
            headline: "Steady rate across active days.",
            tasks: 210,
            recent_tasks: 75,
            active_days: 19,
          }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Comparator tasks (14+42 active days)");
    expect(html).toContain(">31<");
    expect(html).not.toContain("14d+42d");
  });

  test("HighlightsStrip defaults to compact redux mode and supports expanded state", () => {
    const compact = renderToStaticMarkup(
      <HighlightsStrip ariaLabel="Summary highlights" dataQ="Q1">
        <article className="highlight-card">
          <div className="highlight-head">
            <span className="highlight-kicker">Needs attention</span>
          </div>
          <div className="highlight-title">Assistant corrections</div>
          <div className="highlight-hero">15.1%</div>
        </article>
      </HighlightsStrip>,
    );
    expect(compact).toContain(
      'class="highlights-shell highlights-shell-compact"',
    );
    expect(compact).toContain('data-expanded="false"');
    expect(compact).toContain('aria-expanded="false"');
    expect(compact).toContain('aria-label="Expand summary details"');

    const expanded = renderToStaticMarkup(
      <HighlightsStrip
        ariaLabel="Summary highlights"
        dataQ="Q1"
        defaultExpanded
      >
        <article className="highlight-card">
          <div className="highlight-title">Assistant corrections</div>
        </article>
      </HighlightsStrip>,
    );
    expect(expanded).toContain(
      'class="highlights-shell highlights-shell-expanded"',
    );
    expect(expanded).toContain('data-expanded="true"');
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain('aria-label="Collapse summary details"');
  });

  test("SnapshotHorizonNote renders disclosure when coverage is partial or unavailable for matching dataset", () => {
    expect(renderHorizonNote(undefined)).toBe("");
    const partialHtml = renderHorizonNote({
      source: "task_diagnostics_snapshot",
      horizonDays: 90,
      horizonStart: "2026-09-11T00:00:00.000Z",
      coveredStart: "2026-09-11T00:00:00.000Z",
      state: "partial",
      reason: "snapshot_horizon",
      scope: "datasets",
      datasets: ["cost_by_work_type"],
    });
    expect(partialHtml).toContain("snapshot-horizon-note");
    expect(partialHtml).toContain(
      "Token usage by work type uses the 90-day live snapshot",
    );
    expect(partialHtml).toContain("2026-09-11");

    const unmatchedHtml = renderHorizonNote({
      source: "task_diagnostics_snapshot",
      horizonDays: 90,
      horizonStart: "2026-09-11T00:00:00.000Z",
      coveredStart: "2026-09-11T00:00:00.000Z",
      state: "partial",
      reason: "snapshot_horizon",
      scope: "datasets",
      datasets: ["other_dataset"],
    });
    expect(unmatchedHtml).toBe("");
  });
});

function renderHorizonNote(coverage: ViewContextValue["coverage"]): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={{ ...view, coverage }}>
      <SnapshotHorizonNote
        dataset="cost_by_work_type"
        subject="Token usage by work type"
      />
    </ViewContext.Provider>,
  );
}

function renderSessionLink(
  props: Parameters<typeof SessionLink>[0],
  sessionHref: ViewContextValue["sessionHref"] = (h, s) =>
    `/session?harness=${h}&session=${s}`,
): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={{ ...view, sessionHref }}>
      <SessionLink {...props} />
    </ViewContext.Provider>,
  );
}

describe("SessionLink context-preserving drill-down", () => {
  test("appends tab, turn, from, and outcome query params cleanly", () => {
    const html = renderSessionLink({
      harness: "claude-code",
      session: "sess-1234-5678",
      tab: "calls",
      turn: 3,
      from: "tools",
      outcome: "failed",
    });
    expect(html).toContain(
      'href="/session?harness=claude-code&amp;session=sess-1234-5678&amp;tab=calls&amp;turn=3&amp;from=tools&amp;outcome=failed"',
    );
  });

  test("replaces existing from param cleanly and ignores non-positive or non-integer turn values", () => {
    const html = renderSessionLink(
      {
        harness: "oh-my-pi",
        session: "sess-abcd",
        tab: "calls",
        turn: 0,
        from: "verification",
      },
      (h, s) => `/session?harness=${h}&session=${s}&from=%2Foverview`,
    );
    expect(html).toContain("from=verification");
    expect(html).not.toContain("from=%2Foverview");
    expect(html).not.toContain("turn=");
    expect(renderSessionLink({ harness: "oh-my-pi", session: "" })).toBe(
      "<span>—</span>",
    );
  });

  test("FrictionHandoffsTab passes from=friction and 1-based turn index when present on task rows", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...view,
          sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
          viewHref: (id) => `/${id}`,
        }}
      >
        <FrictionHandoffsTab
          handoffRows={[]}
          rollupLabelledDen={0}
          minRateN={20}
          frictionTasks={[
            {
              harness: "claude-code",
              session_id: "sess-with-turn",
              task_id: "t1",
              turn_index: 4,
              project_bucket: "agent-introspection",
              outcome_state: "corrected",
              started: "2026-12-09 12:00:00",
            },
            {
              harness: "claude-code",
              session_id: "sess-no-turn",
              task_id: "t2",
              project_bucket: "agent-introspection",
              outcome_state: "corrected",
              started: "2026-12-09 11:00:00",
            },
          ]}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain(
      'href="/session?harness=claude-code&amp;session=sess-with-turn&amp;turn=4&amp;from=friction"',
    );
    expect(html).toContain(
      'href="/session?harness=claude-code&amp;session=sess-no-turn&amp;from=friction"',
    );
  });
});

describe("Verification guardrails compliance scope pill and drill-down", () => {
  const guardrailsData = {
    abandoned_tasks: [
      {
        harness: "claude-code",
        session_id: "sess-aband-1",
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        edit_calls: 2,
        verify_calls: 1,
        failed_tool_calls: 1,
        started: "2026-12-09 10:00:00",
        total_rows: 1,
      },
    ],
    bypass_calls: [
      {
        at: "2026-12-09 10:05:00",
        harness: "claude-code",
        session_id: "sess-bypass-ok",
        project_bucket: "agent-introspection",
        command: "git commit --no-verify",
        outcome: "ok",
        total_rows: 2,
      },
      {
        at: "2026-12-09 10:06:00",
        harness: "claude-code",
        session_id: "sess-bypass-fail",
        project_bucket: "agent-introspection",
        command: "git push --no-verify",
        outcome: "failed",
        total_rows: 2,
      },
    ],
  };

  test("shows compliance scope banner when filters narrow coverage and hides it under full compliance scope", () => {
    const narrowedFilters: Filters = {
      start: "2026-11-26T00:00:00Z",
      end: "2026-12-10T00:00:00Z",
      harness: "",
      bucket_class: "code_generation",
      include_unattributed: false,
    };
    expect(isGuardrailsScopeNarrowed(narrowedFilters)).toBe(true);
    expect(describeActiveGuardrailScope(narrowedFilters)).toBe(
      "Code generation, excluding unattributed",
    );

    const narrowedHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...view,
          filters: narrowedFilters,
          sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
          viewHref: (id) => `/${id}`,
        }}
      >
        <VerificationGuardrailsSection
          data={guardrailsData}
          initialSubTab="abandoned"
        />
      </ViewContext.Provider>,
    );
    expect(narrowedHtml).toContain("Compliance scope");
    expect(narrowedHtml).toContain(
      "Scope narrowed to Code generation, excluding unattributed",
    );
    expect(narrowedHtml).toContain("Include all categories &amp; unattributed");
    expect(narrowedHtml).toContain(
      'href="/session?harness=claude-code&amp;session=sess-aband-1&amp;tab=calls&amp;from=verification&amp;outcome=failed"',
    );

    const fullScopeFilters: Filters = {
      ...narrowedFilters,
      bucket_class: "all",
      include_unattributed: true,
    };
    expect(isGuardrailsScopeNarrowed(fullScopeFilters)).toBe(false);

    const fullScopeHtml = renderToStaticMarkup(
      <ViewContext.Provider
        value={{
          ...view,
          filters: fullScopeFilters,
          sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
          viewHref: (id) => `/${id}`,
        }}
      >
        <VerificationGuardrailsSection
          data={guardrailsData}
          initialSubTab="bypasses"
        />
      </ViewContext.Provider>,
    );
    expect(fullScopeHtml).not.toContain(
      "Include all categories &amp; unattributed",
    );
    expect(fullScopeHtml).toContain(
      'href="/session?harness=claude-code&amp;session=sess-bypass-ok&amp;tab=calls&amp;from=verification"',
    );
    expect(fullScopeHtml).toContain(
      'href="/session?harness=claude-code&amp;session=sess-bypass-fail&amp;tab=calls&amp;from=verification&amp;outcome=failed"',
    );
  });
});
