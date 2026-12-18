import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FacetsResponse, Filters, Registry } from "./contracts";
import { FilterBar } from "./app-parts";
import { Panel, ViewContext, type ViewContextValue } from "./components";
import { formatFilterScopeRatio, scopeSharePct } from "./filter-scope";
import { popFilterHistory, pushFilterHistory } from "./app-state";

const BASE_FILTERS: Filters = {
  start: "2026-12-01T00:00:00.000Z",
  end: "2026-12-15T00:00:00.000Z",
  range: 14,
  harness: "",
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const FACETS: FacetsResponse = {
  queriedAt: "2026-12-15T00:00:00.000Z",
  buckets: [
    {
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
      tasks: 252,
      active_days: 14,
      total_tokens: 1_200_000,
    },
  ],
  bucket_classes: [
    {
      bucket_class: "code_repo",
      buckets: 1,
      tasks: 252,
      total_tokens: 1_200_000,
    },
  ],
};

const REGISTRY: Registry = {
  signals: [
    {
      signal: "verification.rate",
      view: "verification",
      view_title: "Verification",
      title: "Verified after edit",
      question: "Share of edited tasks verified",
      unit: "%",
      formula: "verified / edited",
      scope: "harness",
    },
  ],
  support: [
    {
      signal: "verification.rate",
      harness: "claude-code",
      harness_label: "Claude Code",
      route: "spans",
      alignment: "aligned",
      note: "",
    },
  ],
  routes: [],
  strays: [],
  exclusions: [],
  harnesses: [{ harness: "claude-code", label: "Claude Code", enabled: 1 }],
  hidden: [],
};

describe("Sticky FilterBar Variation A & Scope consolidation", () => {
  test("formatFilterScopeRatio includes explicit tasks label and share percentage", () => {
    expect(formatFilterScopeRatio({ filtered: 252, unfiltered: 318 })).toBe(
      "252 / 318 tasks",
    );
    expect(formatFilterScopeRatio({ filtered: 2252, unfiltered: 3180 })).toBe(
      "2,252 / 3,180 tasks",
    );
    expect(formatFilterScopeRatio({ filtered: 318, unfiltered: null })).toBe(
      "318 tasks",
    );
    expect(scopeSharePct({ filtered: 252, unfiltered: 318 })).toBe(79);
  });

  test("FilterBar renders split-pill with tasks count, filter-driven HoverTip, popover banner, and Reset to default", () => {
    const html = renderToStaticMarkup(
      <FilterBar
        viewId="overview"
        filters={{ ...BASE_FILTERS, harness: "claude-code" }}
        harnesses={["claude-code"]}
        facets={FACETS}
        taskScope={{ filtered: 252, unfiltered: 318 }}
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );

    expect(html).toContain("aa-filter-split");
    expect(html).toContain("252 / 318 tasks");
    expect(html).toContain("252 of 318 tasks");
    expect(html).toContain("66 tasks excluded by active filters");
    expect(html).toContain("Showing <strong>252 of 318 tasks</strong> (79%)");
    expect(html).toContain("66 excluded");
    expect(html).toContain("aa-bar-reset");
    expect(html).toContain("aa-bar-undo");
    expect(html).toContain('aria-label="Undo last filter change"');
    expect(html).toContain(">Reset</button>");
    expect(html).not.toContain('class="filter-clear aa-bar-reset" disabled=""');
  });

  test("pushFilterHistory and popFilterHistory track distinct filter steps in LIFO order", () => {
    const step1: Filters = { ...BASE_FILTERS, range: 30 };
    const step2: Filters = { ...step1, harness: "claude-code" };
    let stack: Filters[] = [];
    stack = pushFilterHistory(stack, BASE_FILTERS, BASE_FILTERS);
    expect(stack).toHaveLength(0);
    stack = pushFilterHistory(stack, BASE_FILTERS, step1);
    stack = pushFilterHistory(stack, step1, step2);
    expect(stack).toHaveLength(2);
    const firstUndo = popFilterHistory(stack);
    expect(firstUndo.restored).toEqual(step1);
    const secondUndo = popFilterHistory(firstUndo.remaining);
    expect(secondUndo.restored).toEqual(BASE_FILTERS);
    expect(popFilterHistory(secondUndo.remaining).restored).toBeNull();
  });

  test("FilterBar disables Reset to default when already on default filters", () => {
    const html = renderToStaticMarkup(
      <FilterBar
        viewId="overview"
        filters={BASE_FILTERS}
        harnesses={["claude-code"]}
        facets={FACETS}
        taskScope={{ filtered: 318, unfiltered: 318 }}
        custom={false}
        setCustom={() => {}}
        setRange={() => {}}
        change={() => {}}
      />,
    );

    expect(html).toContain("318 / 318 tasks");
    expect(html).toContain(
      "All tasks in the selected date range are included.",
    );
    expect(html).toContain('class="filter-clear aa-bar-reset" disabled=""');
  });

  test("Panel suppresses duplicate Scope badge when sticky FilterBar already displays taskScope", () => {
    const ctxWithStickyScope: ViewContextValue = {
      registry: REGISTRY,
      contributions: {},
      errors: {},
      filters: BASE_FILTERS,
      sessionHref: () => "/session",
      minRateN: 20,
      viewHref: () => "/overview",
      navigate: () => {},
      taskScope: { filtered: 252, unfiltered: 318 },
    };

    const html = renderToStaticMarkup(
      <ViewContext.Provider value={ctxWithStickyScope}>
        <Panel
          title="Sample panel"
          signals={["verification.rate"]}
          scope={{ filtered: 252, unfiltered: 318 }}
        >
          <div>Body</div>
        </Panel>
      </ViewContext.Provider>,
    );

    expect(html).not.toContain("chart-scope-badge");
    expect(html).not.toContain("252 of 318 tasks");
  });
});
