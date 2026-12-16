import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import { OverviewPortfolioMapSection } from "./portfolio-map";

const FILTERS: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const CTX: ViewContextValue = {
  registry: {
    signals: [],
    routes: [],
    support: [],
    exclusions: [],
    hidden: [],
    harnesses: [{ harness: "codex_exec", label: "Codex exec", enabled: 1 }],
    enabled_harnesses: ["codex_exec"],
  } as unknown as Registry,
  filters: FILTERS,
  contributions: {},
  errors: {},
  datasetStatus: {},
  minRateN: 20,
  sessionHref: (h, id) => `/session/${h}/${id}`,
  viewHref: () => "/overview",
  navigate: () => {},
};

const PROFILES: Row[] = [
  {
    project_bucket: "repo-alpha",
    tasks: 120,
    total_tokens: 12_000_000,
    tokens_per_task: 100_000,
    tool_failure_rate: 1.5,
    verify_rate: 80,
    verify_issue_rate: 1,
    ignored_instruction_rate: 2,
    assistant_correction_rate: 10,
    assistant_correction_den: 40,
    cache_cliff_rate: 3,
    errored_task_rate: 0.5,
  },
  {
    project_bucket: "repo-beta",
    tasks: 40,
    total_tokens: 3_200_000,
    tokens_per_task: 80_000,
    tool_failure_rate: 2.5,
    verify_rate: 70,
    verify_issue_rate: 2,
    ignored_instruction_rate: 4,
    assistant_correction_rate: 14,
    assistant_correction_den: 20,
    cache_cliff_rate: 5,
    errored_task_rate: 1.0,
  },
];

describe("OverviewPortfolioMapSection radar default selection", () => {
  test("defaults to All projects when no global project filter is active", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <OverviewPortfolioMapSection profileRows={PROFILES} trendRows={[]} />
      </ViewContext.Provider>,
    );
    expect(html).toContain(
      "All projects median · 0–100 (pick a project to compare)",
    );
    expect(html).toContain(
      '<option value="" selected="">All projects (2)</option>',
    );
    expect(html).not.toContain('<option value="repo-alpha" selected="">');
  });

  test("selects the scoped project when a global project filter is active", () => {
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={CTX}>
        <OverviewPortfolioMapSection
          profileRows={PROFILES}
          trendRows={[]}
          scopedBucket="repo-beta"
        />
      </ViewContext.Provider>,
    );
    expect(html).toContain("Selected project vs portfolio median · 0–100");
    expect(html).toContain('<option value="repo-beta" selected="">');
  });
});
