import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DAY_KEYS,
  DayRangeContext,
  DailyChart,
  DataTable,
  idleBridges,
  idleDayIndices,
  makePlot,
  sortRows,
  valueText,
} from "./charts";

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
