import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ALL_TIME_DAYS, filterQuery, lastDays } from "./app-state";
import { DailyChart, PanelContext, seriesAreHarnesses } from "./charts";
import {
  Contributors,
  failedSources,
  InfoNote,
  isMutedRate,
  Panel,
  panelContribution,
  ViewContext,
  ViewLink,
  type ViewContextValue,
} from "./components";
import { HARNESSES, type Filters, type Registry } from "./contracts";
import { HARNESS_COLOR, SERIES } from "./format";
import { HARNESS_TOKENS, PART_TOKENS } from "./tokens";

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
    expect(html).toContain("omp");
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

describe("Panel error state", () => {
  const renderPanel = (
    errors: Record<string, string>,
    source: string | string[],
  ) =>
    renderToStaticMarkup(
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

  test("a panel whose dataset failed shows the failure instead of its body", () => {
    const html = renderPanel({ latency: "Code: 241. Memory limit" }, "latency");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Code: 241. Memory limit");
    expect(html).not.toContain("panel body");
  });

  test("panels on other datasets, or with no source, render normally", () => {
    expect(renderPanel({ latency: "failed" }, "daily")).toContain("panel body");
    expect(renderPanel({ latency: "failed" }, [])).toContain("panel body");
  });

  test("any failed dataset of several fails the panel, each message once", () => {
    expect(
      failedSources({ a: "x", b: "x", c: "y" }, ["a", "b", "c", "missing"]),
    ).toEqual(["x", "y"]);
    const html = renderPanel({ a: "x", b: "x", c: "y" }, ["a", "b", "c"]);
    expect(html).not.toContain("panel body");
    expect(html).toContain("<span>x · y</span>");
    expect(renderPanel({ b: "x" }, ["a", "b"])).not.toContain("panel body");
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

describe("ViewLink", () => {
  const link = (
    filters: Filters,
    destination:
      | "tools"
      | "verification"
      | "cost"
      | "overview"
      | "pipeline" = "tools",
  ) =>
    renderToStaticMarkup(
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

  test("keeps the preset range and the harness, and names its destination", () => {
    const html = link({ ...lastDays(30), range: 30, harness: "claude-code" });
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
    expect(link(long180, "pipeline")).toContain(
      'href="/pipeline?range=90&amp;harness=oh-my-pi"',
    );
    expect(link(allTime, "pipeline")).toContain('href="/pipeline?range=90"');
    expect(link(long180, "tools")).toContain(
      'href="/tools?range=180&amp;harness=oh-my-pi"',
    );
    expect(link(allTime, "verification")).toContain(
      'href="/verification?range=all"',
    );
    expect(link(long180, "cost")).toContain(
      'href="/cost?range=180&amp;harness=oh-my-pi"',
    );
    expect(link(allTime, "overview")).toContain('href="/overview?range=all"');
  });
});
