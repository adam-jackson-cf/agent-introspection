import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { overviewQueries, VIEW_QUERIES } from "../../server/views";
import { buildViewHref } from "../App";
import {
  CoverageCaveatStrip,
  ViewContext,
  type ViewContextValue,
} from "../components";
import type { Filters, Registry, Row } from "../contracts";
import {
  buildRankedSearchResults,
  buildSupportBySignal,
  CORE_CONCEPTS,
} from "./glossary-helpers";
import { OverviewPortfolioMapSection } from "./overview-portfolio-map";

const BASE_FILTERS: Filters = {
  start: "2026-11-26T00:00:00Z",
  end: "2026-12-10T00:00:00Z",
  harness: "",
  range: 14,
  bucket_class: "code_generation",
  include_unattributed: false,
  window_mode: "calendar",
};

const MINI_REGISTRY: Registry = {
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "antigravity-cli", label: "Antigravity CLI", enabled: 1 },
  ],
  signals: [
    {
      signal: "verification.policy_denial",
      scope: "harness",
      view: "verification",
      view_title: "Verification",
      title: "Policy denials",
      question: "Which tool calls were blocked by policy?",
      unit: "count",
      formula: "count(policy_blocked)",
    },
  ],
  routes: [],
  support: [
    {
      signal: "verification.policy_denial",
      harness: "claude-code",
      harness_label: "Claude Code",
      alignment: "aligned",
      route: "hook",
      note: "",
    },
    {
      signal: "verification.policy_denial",
      harness: "antigravity-cli",
      harness_label: "Antigravity CLI",
      alignment: "not emitted",
      route: "",
      note: "Not emitted",
    },
  ],
  exclusions: [],
  strays: [],
  hidden: [],
};

const MINI_CTX: ViewContextValue = {
  registry: MINI_REGISTRY,
  minRateN: 20,
  contributions: {
    "verification.policy_denial": {
      "antigravity-cli": { state: "rows", rows: 10, from: "2026-12-05" },
    },
  },
  filters: BASE_FILTERS,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => undefined,
  errors: {},
};

describe("Persona UX P0/P1/R6 improvements", () => {
  test("P0-2 & P0-10: CLEAN_DEFAULT_SCOPE keeps single-project clean, active cost_drivers uses ranked_days, and buildViewHref preserves tab", () => {
    expect(VIEW_QUERIES.overview["theme_health"]).not.toContain(
      "{project_bucket:String} = '' AND {bucket_class:String} IN",
    );
    expect(VIEW_QUERIES.overview["project_profiles"]).toContain(
      "ORDER BY (r.project_bucket = {project_bucket:String}) DESC",
    );
    expect(overviewQueries("active")["cost_drivers"]).toContain("ranked_days");
    expect(VIEW_QUERIES.verification["bypass_calls"]).toContain(
      "tool_family = 'shell'",
    );
    expect(VIEW_QUERIES.context["uncached_sessions"]).toContain("cache_cliffs");

    const href = buildViewHref(
      "overview",
      { ...BASE_FILTERS, range: 30 },
      {
        kind: "view",
        view: {
          id: "overview",
          title: "Overview",
          question: "",
          component: () => null,
        },
      },
      "?range=14&tab=cost",
    );
    expect(href).toContain("tab=cost");
  });

  test("P0-11: Portfolio map excludes <10-prompt projects from correction axis and clamps percentage ceilings at 100%", () => {
    const profileRows: Row[] = [
      {
        project_bucket: "dot-agents",
        tasks: 40,
        total_tokens: 10_000_000,
        tokens_per_task: 250_000,
        tool_failure_rate: 2.0,
        assistant_correction_rate: 95.0,
        assistant_correction_den: 25,
        cache_cliff_rate: 5.0,
        errored_task_rate: 0,
      },
      {
        project_bucket: "tiny-repo",
        tasks: 8,
        total_tokens: 1_000_000,
        tokens_per_task: 125_000,
        tool_failure_rate: 1.0,
        assistant_correction_rate: 100.0,
        assistant_correction_den: 2,
        cache_cliff_rate: 2.0,
        errored_task_rate: 0,
      },
    ];
    const html = renderToStaticMarkup(
      <ViewContext.Provider value={MINI_CTX}>
        <OverviewPortfolioMapSection
          profileRows={profileRows}
          trendRows={[]}
          scopedBucket="dot-agents"
        />
      </ViewContext.Provider>,
    );
    expect(html).not.toContain("115%");
    expect(html).toContain("1 project omitted");
    expect(html).toContain("&lt; 10 labelled follow-up prompts");
  });

  test("P1-3 & P1-4 & R6-2: CoverageCaveatStrip surfaces partial coverage and Glossary search matches concepts by theme", () => {
    const stripHtml = renderToStaticMarkup(
      <ViewContext.Provider value={MINI_CTX}>
        <CoverageCaveatStrip
          signals={["verification.policy_denial"]}
          extraNotes={["Extra disclosure note"]}
        />
      </ViewContext.Provider>,
    );
    expect(stripHtml).toContain("Coverage caveats");
    expect(stripHtml).toContain("Policy denials: 1/2 harnesses");
    expect(stripHtml).toContain("Antigravity CLI data starts 2026-12-05");
    expect(stripHtml).toContain("Extra disclosure note");

    const supportMap = buildSupportBySignal(
      MINI_REGISTRY.support,
      new Set(["claude-code", "antigravity-cli"]),
    );
    const hits = buildRankedSearchResults({
      registry: MINI_REGISTRY,
      supportBySignal: supportMap,
      query: "models",
      viewFilter: "",
      alignmentFilter: "",
    });
    expect(hits.some((h) => h.title === "Structural clean")).toBe(true);
    expect(CORE_CONCEPTS.some((c) => c.title === "Cache cliffs")).toBe(true);
    expect(CORE_CONCEPTS.some((c) => c.title === "Replication gap")).toBe(true);
  });
});
