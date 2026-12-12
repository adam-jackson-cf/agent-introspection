import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "./components";
import type { Registry, Row } from "./contracts";
import {
  ChartScopeBadge,
  DAY_KEYS,
  DayRangeContext,
  DailyChart,
  DataTable,
  formatChartScope,
  idleBridges,
  idleDayIndices,
  makePlot,
  sortRows,
  stableRateCeiling,
  valueText,
} from "./charts";
import Overview from "./views/overview";
import { ToolsDailySection } from "./views/tools/daily";

const columns = [
  { key: "subject", label: "Subject" },
  { key: "task_types", label: "Task types" },
];

describe("DataTable", () => {
  test("an array cell, such as a finding's task types, reads as a comma list", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={columns}
        rows={[{ subject: "a", task_types: ["feature", "bugfix"] }]}
      />,
    );
    expect(html).toContain("<td>feature, bugfix</td>");
  });
  test("a table cut by a limit says how many rows it shows", () => {
    const rows = [{ subject: "a" }, { subject: "b" }];
    expect(
      renderToStaticMarkup(
        <DataTable columns={columns} rows={rows} total={500} />,
      ),
    ).toContain("Showing 2 of 500");
    expect(
      renderToStaticMarkup(
        <DataTable columns={columns} rows={rows} total={2} />,
      ),
    ).not.toContain("Showing");
  });
  test("a limited query's total_rows sets the count unless a total is given", () => {
    const rows = [
      { subject: "a", total_rows: 46 },
      { subject: "b", total_rows: 46 },
    ];
    expect(
      renderToStaticMarkup(<DataTable columns={columns} rows={rows} />),
    ).toContain("Showing 2 of 46");
    expect(
      renderToStaticMarkup(
        <DataTable columns={columns} rows={rows} total={2} />,
      ),
    ).not.toContain("Showing");
  });
});

describe("sortRows", () => {
  const rows = [
    { harness: "omp", n: "9" },
    { harness: "", n: "100" },
    { harness: "claude-code", n: "10" },
    { harness: "codex", n: null },
  ];
  const order = (descending: boolean) =>
    sortRows(rows, { key: "n", descending }).map((row) => row["harness"]);

  test("number strings sort as numbers, and the All row keeps its place", () => {
    expect(order(false)).toEqual(["omp", "", "claude-code", "codex"]);
    expect(order(true)).toEqual(["claude-code", "", "omp", "codex"]);
  });

  test("no sort keeps the server's order", () => {
    expect(sortRows(rows, null)).toBe(rows);
  });
});

describe("DailyChart", () => {
  const rows = [
    { day: "2026-09-01", a: 1 },
    { day: "2026-09-03", a: 2 },
  ];
  const series = [{ key: "a", label: "A", color: "var(--color-primary)" }];
  test("is one tab stop: a labelled group with no focusable days", () => {
    const html = renderToStaticMarkup(
      <DailyChart
        rows={rows}
        series={series}
        kind="stack"
        format={(value) => String(value)}
      />,
    );
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain('role="group"');
    expect(html).toContain("A daily chart");
  });
  test("arrows stop at the ends; Home and End jump; the first press lands on day 0", () => {
    expect(DAY_KEYS["ArrowRight"]!(null, 4)).toBe(0);
    expect(DAY_KEYS["ArrowRight"]!(3, 4)).toBe(4);
    expect(DAY_KEYS["ArrowRight"]!(4, 4)).toBe(4);
    expect(DAY_KEYS["ArrowLeft"]!(0, 4)).toBe(0);
    expect(DAY_KEYS["ArrowLeft"]!(3, 4)).toBe(2);
    expect(DAY_KEYS["Home"]!(3, 4)).toBe(0);
    expect(DAY_KEYS["End"]!(1, 4)).toBe(4);
  });
});

describe("DailyChart axis", () => {
  const series = [{ key: "a", label: "A", color: "var(--color-primary)" }];
  const rows = [{ day: "2026-09-01", a: 12 }];
  test("max caps the fitted axis; fixed makes it the whole axis", () => {
    expect(makePlot(rows, series, "line", { max: 100 }, 400).top).toBe(20);
    expect(
      makePlot(rows, series, "line", { max: 100, fixed: true }, 400).top,
    ).toBe(100);
  });
});

const format = (value: number | null) => (value === null ? "—" : `${value}%`);

describe("DailyChart markers", () => {
  const entry = { key: "a", label: "A", color: "var(--color-primary)" };
  const markers = { minN: 20 };
  test("the readout carries n, and says why a day is empty", () => {
    expect(valueText({ day: "d", a: 5, a_n: 12 }, entry, format, markers)).toBe(
      "5% (n 12)",
    );
    expect(
      valueText({ day: "d", a: null, a_n: 0 }, entry, format, markers),
    ).toBe("No outcomes (n 0)");
    expect(valueText({ day: "d" }, entry, format, markers)).toBe("No data");
    expect(valueText({ day: "d" }, entry, format)).toBe("—");
  });
});

describe("DailyChart v2 idle-day bridges and volume bars", () => {
  const series = [{ key: "val", label: "Metric", color: "var(--color-cat-6)" }];
  const sparseRows = [
    { day: "2026-09-01", val: 40 },
    { day: "2026-09-02", val: 50 },
    { day: "2026-09-05", val: 30 },
  ];

  test("idleBridges connects non-adjacent active runs without fabricating zero", () => {
    const points: (readonly [number, number | null])[] = [
      [0, 40],
      [1, 50],
      [2, null],
      [3, null],
      [4, 30],
    ];
    expect(idleBridges(points)).toEqual([
      [
        [1, 50],
        [4, 30],
      ],
    ]);
    expect(
      idleDayIndices(
        [
          { day: "2026-09-01", val: 40 },
          { day: "2026-09-02" },
          { day: "2026-09-03", val: 30 },
        ],
        series,
      ),
    ).toEqual([1]);
  });

  test("seriesKind='rate' renders dashed idle-day bridges, idle ticks, solid adjacent runs, and default 220px height", () => {
    const html = renderToStaticMarkup(
      <DailyChart
        rows={sparseRows}
        series={series}
        seriesKind="rate"
        width={600}
        format={(value) => (value === null ? "—" : `${value}%`)}
      />,
    );
    expect(html).toContain('height="220"');
    expect(html).toContain('class="chart-idle-bridge"');
    expect(html).toContain('stroke-dasharray="3 3"');
    expect(html).toContain('class="series-line"');
    expect(html.match(/class="chart-idle-tick"/g)).toHaveLength(2);
    expect(html.match(/class="point"/g)).toHaveLength(3);
  });

  test("seriesKind='volume' renders vertical calendar bars and leaves idle calendar days empty", () => {
    const html = renderToStaticMarkup(
      <DailyChart
        rows={sparseRows}
        series={series}
        seriesKind="volume"
        height={240}
        width={600}
        format={(value) => String(value ?? "—")}
      />,
    );
    expect(html).toContain('height="240"');
    expect(html.match(/class="chart-bar"/g)).toHaveLength(3);
    expect(html).not.toContain('class="chart-idle-bridge"');
    expect(html).not.toContain('class="series-line"');
  });
});

describe("DailyChart selected-range calendar", () => {
  const series = [{ key: "val", label: "Metric", color: "var(--color-cat-6)" }];
  const render = (
    rows: { day: string; val: number }[],
    range: { start: string; end: string },
  ) =>
    renderToStaticMarkup(
      <DayRangeContext.Provider value={range}>
        <DailyChart
          rows={rows}
          series={series}
          seriesKind="rate"
          width={600}
          format={(value) => String(value ?? "—")}
        />
      </DayRangeContext.Provider>,
    );

  test("activity confined to mid-range keeps leading and trailing idle days of the selected window", () => {
    const html = render([{ day: "2026-09-03", val: 10 }], {
      start: "2026-09-01T00:00:00.000Z",
      end: "2026-09-08T00:00:00.000Z",
    });
    expect(html.match(/class="chart-idle-tick"/g)).toHaveLength(6);
  });

  test("trailing inactivity runs through the window's last partial day", () => {
    const html = render(
      [
        { day: "2026-09-01", val: 10 },
        { day: "2026-09-02", val: 20 },
      ],
      { start: "2026-09-01T00:00:00.000Z", end: "2026-09-05T12:00:00.000Z" },
    );
    expect(html.match(/class="chart-idle-tick"/g)).toHaveLength(3);
  });
});

describe("Chart scale & volume context helpers", () => {
  test("formatChartScope and ChartScopeBadge distinguish filtered (N of M) vs unfiltered (N)", () => {
    expect(formatChartScope(4_000, "tasks", 10_000)).toBe("4,000 of 10K tasks");
    expect(formatChartScope(351, "prompts", 1_420)).toBe(
      "351 of 1,420 prompts",
    );
    expect(formatChartScope(12_400, "tool calls")).toBe("12.4K tool calls");
    expect(formatChartScope(620, "edited-source tasks", 620)).toBe(
      "620 edited-source tasks",
    );

    const badgeFiltered = renderToStaticMarkup(
      <ChartScopeBadge
        filteredTotal={351}
        unfilteredTotal={1_420}
        unit="prompts"
      />,
    );
    expect(badgeFiltered).toContain("chart-scope-badge");
    expect(badgeFiltered).toContain("Scope:");
    expect(badgeFiltered).toContain("351 of 1,420 prompts");

    const badgePlain = renderToStaticMarkup(
      <ChartScopeBadge filteredTotal={12_400} unit="tool calls" prefix="" />,
    );
    expect(badgePlain).toContain("12.4K tool calls");
    expect(badgePlain).not.toContain("chart-scope-prefix");
  });

  test("stableRateCeiling excludes low-sample (< 50) buckets and respects baselines", () => {
    const rows: Row[] = [
      { day: "2026-12-01", rate: 85, n: 6 },
      { day: "2026-12-02", rate: 4.2, n: 500 },
      { day: "2026-12-03", rate: 3.1, n: 620 },
    ];
    expect(stableRateCeiling(rows, "rate", "n")).toBe(5);
    expect(
      stableRateCeiling(rows, "rate", "n", {
        minN: 50,
        minCeiling: 5,
        extraValues: [12],
      }),
    ).toBe(15);

    const allThin: Row[] = [
      { day: "2026-12-01", rate: 40, n: 10 },
      { day: "2026-12-02", rate: 12, n: 8 },
    ];
    expect(
      stableRateCeiling(allThin, "rate", "n", { minN: 50, minCeiling: 5 }),
    ).toBe(50);
    expect(
      stableRateCeiling([], "rate", "n", { minN: 50, minCeiling: 10 }),
    ).toBe(10);
  });

  test("valueText formats rate (num / denom) when numerator and denominator are present", () => {
    const entry = {
      key: "rate",
      label: "Failure rate",
      color: "var(--color-primary)",
      numKey: "failed",
      denKey: "calls",
    };
    expect(
      valueText(
        { day: "2026-12-01", rate: 4.2, failed: 21, calls: 500 },
        entry,
        (v) => (v === null ? "—" : `${v}%`),
        { minN: 20 },
      ),
    ).toBe("4.2% (21 / 500)");
  });

  test("DailyChart renders compact synchronized denominator volume strips cleanly", () => {
    const html = renderToStaticMarkup(
      <DailyChart
        rows={[
          { day: "2026-12-01", calls: 120 },
          { day: "2026-12-02", calls: 340 },
        ]}
        series={[{ key: "calls", label: "Calls", color: "var(--color-muted)" }]}
        seriesKind="volume"
        height={88}
        width={600}
        syncDay="2026-12-02"
        format={(v) => String(v ?? "—")}
        trackTitle="Daily denominator volume"
        polarityHint="Volume context"
      />,
    );
    expect(html).toContain("chart-volume-strip");
    expect(html).toContain('data-series-kind="volume"');
    expect(html).toContain('height="88"');
    expect(html).toContain("Daily denominator volume");
    expect(html).toContain("Volume context");
    expect(html).toContain('class="day-focus"');
  });
});

const SAMPLE_REGISTRY = {
  signals: [],
  routes: [],
  support: [],
  exclusions: [],
  hidden: [],
  harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
  enabled_harnesses: ["claude-code"],
} as unknown as Registry;

const SAMPLE_CTX: ViewContextValue = {
  registry: SAMPLE_REGISTRY,
  minRateN: 20,
  contributions: {},
  filters: {
    start: "2026-11-26T00:00:00Z",
    end: "2026-12-10T00:00:00Z",
    harness: "",
    range: 14,
  },
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => undefined,
  errors: {},
};

describe("Overview P2-3 Token volume copy and daily volume context", () => {
  test("Overview uses Token volume copy (not Spend) and pins synchronized task volume strip with < 50 ceiling exclusion", () => {
    const data: Record<string, Row[]> = {
      highlights: [{ kind: "attention", target_kind: "calm" }],
      cost_drivers: [
        {
          total_tasks: 100,
          total_tokens: 1_000_000_000,
          total_duration_seconds: 30_000,
          cliff_tasks: 12,
          cliff_tokens: 380_000_000,
          no_cliff_tasks: 88,
          no_cliff_tokens: 620_000_000,
        },
      ],
      daily: [
        {
          day: "2026-12-01",
          tasks: 4,
          tool_calls: 8,
          explicit_outcome_calls: 8,
          failed_tool_calls: 6,
          failure_rate: 75.0,
          edited_source_tasks: 4,
          verify_rate: 100,
          corrected_next_den: 4,
          assistant_correction_rate: 75.0,
          total_tokens: 200_000,
          subagent_tokens: 40_000,
        },
        {
          day: "2026-12-02",
          tasks: 120,
          tool_calls: 600,
          explicit_outcome_calls: 600,
          failed_tool_calls: 24,
          failure_rate: 4.0,
          edited_source_tasks: 80,
          verify_rate: 75.0,
          corrected_next_den: 70,
          assistant_correction_rate: 10.0,
          total_tokens: 4_800_000,
          subagent_tokens: 900_000,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={SAMPLE_CTX}>
        <Overview data={data} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Daily token volume (root + subagent)");
    expect(html).not.toContain("Daily token spend");
    expect(html).toContain("of token volume");
    expect(html).not.toContain("of spend");
    expect(html).toContain("USD is omitted");
    expect(html).toContain("chart-scope-badge");
    expect(html).toContain("124 tasks");
    expect(html).toContain("Daily activity volume (root tasks denominator)");
    expect(html).toContain("chart-volume-strip");
    expect(html).toContain("Tool failure rate (0–10%)");
    expect(html).toContain("Assistant corrections (0–20%)");
  });

  test("ToolsDailySection renders scope badge, compact denominator strip, and excludes < 50 call outliers from ceiling", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={SAMPLE_CTX}>
        <ToolsDailySection
          daily={[
            {
              day: "2026-12-01",
              tasks: 2,
              tool_calls: 6,
              explicit_outcome_calls: 6,
              failed_tool_calls: 4,
              env_failure_calls: 1,
              failure_rate: 66.7,
              env_failure_rate: 16.7,
            },
            {
              day: "2026-12-02",
              tasks: 110,
              tool_calls: 2_000,
              explicit_outcome_calls: 1_980,
              failed_tool_calls: 72,
              env_failure_calls: 12,
              failure_rate: 3.6,
              env_failure_rate: 0.6,
            },
          ]}
          trend={{ prior_rate: 3.2, prior_env_failure_rate: 0.8 }}
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("chart-scope-badge");
    expect(html).toContain("1,986 of 2,006 tool calls");
    expect(html).toContain("Daily denominator volume (root tool calls)");
    expect(html).toContain("chart-volume-strip");
    expect(html).toContain("Explicit tool failure rate (0–5%)");
    expect(html).toContain("Environment failure call rate (0–2%)");
  });
});
