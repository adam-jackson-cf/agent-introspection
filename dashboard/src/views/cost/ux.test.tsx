import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import Cost from ".";
import {
  buildBucketDonutSlices,
  buildBucketItems,
  buildClassItems,
  buildTailSessionItems,
  buildTierItems,
  classifySubagentShift,
  COMPACT_STATE_LABELS,
  findCleanEfficiencyPockets,
  findSubagentPockets,
  niceRateCeiling,
  rankSearchMatch,
} from "./model";
import { compareBuckets, compareClasses, compareTiers } from "./breakdown";
import { compareTailSessions, filterTailSessions } from "./tail";

const registry = {
  signals: [
    {
      signal: "cost.trace_spend",
      scope: "harness",
      view: "cost",
      view_title: "Cost",
      title: "Trace token spend",
      question: "How many tokens were spent?",
      unit: "tokens",
      formula: "sum(input_tokens + output_tokens)",
    },
    {
      signal: "cost.errored_spend",
      scope: "harness",
      view: "cost",
      view_title: "Cost",
      title: "Errored token share",
      question: "How much spend went to errored tasks?",
      unit: "percent",
      formula: "errored_tokens / total_tokens",
    },
  ],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "oh-my-pi", label: "omp", enabled: 1 },
  ],
  support: [],
  routes: [],
  strays: [],
  exclusions: [],
  hidden: [],
} as unknown as Registry;

const filters: Filters = {
  start: "2026-11-26T00:00:00.000Z",
  end: "2026-12-10T00:00:00.000Z",
  harness: "",
  range: 14,
  window_mode: "calendar",
};

const ctx: ViewContextValue = {
  registry,
  contributions: {},
  filters,
  minRateN: 20,
  sessionHref: (harness, session) =>
    `/session?harness=${harness}&session=${session}`,
  viewHref: (id, next) =>
    `/${id}${next?.project_bucket ? `?project_bucket=${next.project_bucket}` : ""}`,
  navigate: () => {},
  errors: {},
};

const SAMPLE_DATA: Record<string, Row[]> = {
  trend: [
    {
      trend_state: "improving_resolved",
      window_mode: "calendar",
      recent_rate: 0,
      prior_rate: 5.1,
      recent_den: 6_564_000_000,
      recent_tasks: 2016,
      active_days: 51,
      recent_subagent_token_share: 25.1,
      prior_subagent_token_share: 44.5,
    },
  ],
  kpi: [
    {
      tasks: 2020,
      active_days: 15,
      input_tokens: 6_531_000_000,
      output_tokens: 34_100_000,
      total_tokens: 6_565_100_000,
      subagent_tokens: 1_650_000_000,
      root_tokens: 4_915_100_000,
      subagent_token_share: 25.1,
      errored_tokens: 0,
      errored_token_share: 0,
      structural_clean_tasks: 1403,
      tokens_per_clean_task: 3_916_000,
      verified_tasks: 222,
      verified_edit_tokens: 2_274_000_000,
      tokens_per_verified_edit: 10_243_000,
      sidecar_judge_calls: 213,
    },
  ],
  daily: [
    {
      day: "2026-11-26",
      tasks: 4,
      total_tokens: 1_580_000,
      root_tokens: 1_580_000,
      subagent_tokens: 0,
      errored_tokens: 0,
      subagent_token_share: 0,
      errored_token_share: 0,
      tokens_per_task: 395_000,
    },
    {
      day: "2026-11-27",
      tasks: 96,
      total_tokens: 844_900_000,
      root_tokens: 57_300_000,
      subagent_tokens: 787_600_000,
      errored_tokens: 0,
      subagent_token_share: 93.2,
      errored_token_share: 0,
      tokens_per_task: 8_800_000,
    },
  ],
  by_bucket: Array.from({ length: 10 }, (_, idx) => ({
    project_bucket: idx === 0 ? "agent-introspection" : `project-${idx}`,
    bucket_class: idx % 2 === 0 ? "code_repo" : "config_tooling",
    tasks: 100 - idx * 8,
    structural_clean_tasks: idx === 9 ? 0 : 80 - idx * 8,
    active_days: 10,
    total_tokens: (10 - idx) * 100_000_000,
    subagent_tokens: idx === 1 ? 500_000_000 : 10_000_000,
    errored_tokens: 0,
    subagent_token_share: idx === 1 ? 55.6 : 1.0,
    tokens_per_task: 2_000_000,
    tokens_per_clean_task: idx === 9 ? null : 2_000_000 + idx * 500_000,
    share_of_total_rate: ((10 - idx) / 55) * 100,
    total_rows: 10,
  })),
  by_class: [
    {
      bucket_class: "code_repo",
      buckets: 5,
      tasks: 1369,
      total_tokens: 4_033_000_000,
      subagent_tokens: 707_000_000,
      errored_tokens: 0,
      subagent_token_share: 17.5,
      tokens_per_task: 2_946_000,
      share_of_total_rate: 61.4,
    },
    {
      bucket_class: "config_tooling",
      buckets: 5,
      tasks: 651,
      total_tokens: 2_532_000_000,
      subagent_tokens: 942_000_000,
      errored_tokens: 0,
      subagent_token_share: 37.2,
      tokens_per_task: 3_890_000,
      share_of_total_rate: 38.6,
    },
  ],
  by_tier_ttl: [
    {
      service_tier: "standard",
      tasks: 1739,
      total_tokens: 5_797_000_000,
      share_of_total_rate: 88.3,
      input_tokens: 5_765_000_000,
      output_tokens: 31_000_000,
      cached_input: 5_593_000_000,
      cache_creation_5m_tokens: 38_300_000,
      cache_creation_1h_tokens: 14_700_000,
      cache_hit_rate: 97.0,
    },
    {
      service_tier: "priority",
      tasks: 281,
      total_tokens: 768_000_000,
      share_of_total_rate: 11.7,
      input_tokens: 765_000_000,
      output_tokens: 3_100_000,
      cached_input: 741_000_000,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      cache_hit_rate: 96.8,
    },
  ],
  tail_summary: [
    {
      sessions: 776,
      total_tokens: 6_595_000_000,
      tail_sessions: 124,
      tail_tokens: 5_897_000_000,
      tail_token_share_rate: 89.4,
      tokens_ge_threshold_sessions: 122,
      duration_ge_threshold_sessions: 29,
      token_threshold: 5_000_000,
      duration_threshold_seconds: 1800,
      covered_start: "2026-11-26 00:00:00.000",
      tail_unavailable: 0,
      tail_partial: 0,
    },
  ],
  tail_sessions: [
    {
      harness: "claude-code",
      session_id: "6adb2363-7197-47fa-9fe7-3484986ee11c",
      project_bucket: "enaible-analyzers",
      bucket_class: "code_repo",
      model: "claude-opus-5-5",
      tasks: 95,
      duration_seconds: 62228,
      total_tokens: 991_992_488,
      input_tokens: 988_459_833,
      output_tokens: 3_532_655,
      cache_hit_rate: 98.5,
      is_token_tail: 1,
      is_duration_tail: 1,
      started: "2026-11-27 11:47:31.961000000",
      total_rows: 124,
    },
  ],
};

describe("Cost UX helpers", () => {
  test("uses Stable (never Steady) and neutral Rising/Falling vocabulary for subagent mix", () => {
    expect(COMPACT_STATE_LABELS.persistent_flat).toBe("Stable");
    expect(Object.values(COMPACT_STATE_LABELS)).not.toContain("Steady");
    expect(classifySubagentShift(25.1, 44.5).label).toBe("Falling");
    expect(classifySubagentShift(50.0, 30.0).label).toBe("Rising");
    expect(classifySubagentShift(25.1, 25.8).label).toBe("Stable");
    expect(classifySubagentShift(25.1, null).label).toBe("Low history");
  });

  test("caps project donut slices at top 6 plus Other and respects minRateN pocket guards", () => {
    const items = buildBucketItems(SAMPLE_DATA["by_bucket"]!, 20);
    const slices = buildBucketDonutSlices(items);
    expect(slices.length).toBe(7);
    expect(slices[6]?.key).toBe("__other__");
    expect(slices[6]?.projectCount).toBe(4);

    const subPockets = findSubagentPockets(items, 20);
    expect(subPockets.high?.bucket).toBe("project-1");
    expect(subPockets.low).not.toBeNull();

    const cleanPockets = findCleanEfficiencyPockets(items, 20);
    expect(cleanPockets.low?.bucket).toBe("agent-introspection");
    expect(cleanPockets.high?.bucket).not.toBe("project-9");
  });

  test("normalizes unreported tier TTL splits to null, computes dynamic ceilings, and ranks prefix matches first", () => {
    const tiers = buildTierItems(SAMPLE_DATA["by_tier_ttl"]!);
    expect(tiers[0]?.writes5m).toBe(38_300_000);
    expect(tiers[1]?.writes5m).toBeNull();
    expect(tiers[1]?.writes1h).toBeNull();
    const mapped = buildTierItems([
      { service_tier: "", tasks: 3, total_tokens: 100 },
      { service_tier: null, tasks: 2, total_tokens: 50 },
      { service_tier: "unreported", tasks: 1, total_tokens: 25 },
      { service_tier: "scale", tasks: 1, total_tokens: 25 },
    ]);
    expect(mapped.map((t) => [t.rawTier, t.label])).toEqual([
      ["unreported", "Unreported"],
      ["unreported", "Unreported"],
      ["unreported", "Unreported"],
      ["scale", "Scale"],
    ]);
    expect(niceRateCeiling([0, 5.1], 10)).toBe(10);
    expect(niceRateCeiling([0, 93.2], 25)).toBe(100);
    expect(rankSearchMatch("agent", "agent-introspection")).toBeGreaterThan(
      rankSearchMatch("agent", "my-agent-tool"),
    );
  });
});

function renderCostTab(tab: "daily" | "breakdown" | "tail") {
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>
      <Cost data={SAMPLE_DATA} initialTab={tab} />
    </ViewContext.Provider>,
  );
}

describe("Cost UX rendering", () => {
  test("renders 4-up highlight strip, 3 tabs, dual popovers, and zero legacy chrome across tabs", () => {
    const dailyHtml = renderCostTab("daily");
    expect(dailyHtml).toContain("highlights-strip-4");
    expect(dailyHtml).toContain("toolbar-scope-note");
    expect(dailyHtml).toContain("pocket-tag cost-pocket-top");
    expect(dailyHtml).toContain("pocket-tag pocket-tag-best");
    expect(dailyHtml).toContain("pocket-tag pocket-tag-worst");
    expect(dailyHtml).not.toContain("pocket-tag-only");
    expect(dailyHtml).not.toContain(
      'hover-tip-underline"><span class="highlight-kicker"',
    );
    expect(dailyHtml).toContain("Daily trajectories");
    expect(dailyHtml).toContain("Cost breakdown");
    expect(dailyHtml).toContain("Total token volume");
    expect(dailyHtml).toContain("Unit token volume");
    expect(dailyHtml).toContain("Why tokens, not USD");
    expect(dailyHtml).toContain("cached input (~97%)");
    expect(dailyHtml).toContain("subscription plans (Max/Pro/Enterprise)");
    expect(dailyHtml).toContain("diagnose session");
    expect(dailyHtml).toContain("Long-tail sessions");
    expect(dailyHtml).toContain("Lower is better ↓");
    expect(dailyHtml).toContain("How to read this chart");
    expect(dailyHtml).toContain("About this data");
    expect(dailyHtml).not.toContain("Spend breakdown");
    expect(dailyHtml).not.toContain("Total token spend");
    expect(dailyHtml).not.toContain("Unit spend");
    expect(dailyHtml).not.toContain("View as table");
    expect(dailyHtml).not.toContain("Data from");
    expect(dailyHtml).not.toContain("For agent");
    expect(dailyHtml).not.toContain("Steady");

    const breakdownHtml = renderCostTab("breakdown");
    expect(breakdownHtml).toContain("aa-donut-svg");
    expect(breakdownHtml).toContain("Token volume by project bucket");
    expect(breakdownHtml).toContain("Token volume by bucket class");
    expect(breakdownHtml).toContain("Token volume by service tier");
    expect(breakdownHtml).toContain("100% share");
    expect(breakdownHtml).not.toContain("cost-drawer");

    const tailHtml = renderCostTab("tail");
    expect(tailHtml).toContain("Tail concentration");
    expect(tailHtml).toContain("89.4% of selected tokens");
    expect(tailHtml).toContain("652 sessions (10.6% tokens)");
    expect(tailHtml).toContain("Tokens + time");
    expect(tailHtml).toContain('aria-label="View session 6adb…e11c"');
    expect(tailHtml).toContain(">View<");
    expect(tailHtml).not.toContain("cost-tail-drawer-row");
  });

  test("uses selected-range KPI for hero and keeps 14d vs 42d trend separately labeled", () => {
    const data30d: Record<string, Row[]> = {
      ...SAMPLE_DATA,
      kpi: [
        {
          ...SAMPLE_DATA["kpi"]![0],
          errored_token_share: 12.4,
          subagent_token_share: 50.0,
        },
      ],
      trend: [
        {
          ...SAMPLE_DATA["trend"]![0],
          recent_rate: 1.5,
          prior_rate: 3.0,
          recent_subagent_token_share: 10.0,
          prior_subagent_token_share: 44.5,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <ViewContext.Provider
        value={{ ...ctx, filters: { ...filters, range: 30 } }}
      >
        <Cost data={data30d} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(html).toContain('<div class="highlight-hero">12.4%<span');
    expect(html).toContain('<div class="highlight-hero">50.0%<span');
    expect(html).toContain("hero-delta is-good");
    expect(html).toContain("14d vs 42d");
    expect(html).toContain("1.5% vs 3.0%");
    expect(html).toContain("10.0% vs 44.5%");
  });

  test("#226 #227 #228: nullable columns always sort last, tail search matches harness labels, and 0% subagent omits High pocket", () => {
    // #226: buckets, classes, tiers, tail sessions keep nulls last in asc and desc
    const buckets = buildBucketItems(SAMPLE_DATA["by_bucket"]!, 20);
    const ascBuckets = buckets.toSorted((a, b) =>
      compareBuckets(a, b, { key: "tokensPerClean", dir: "asc" }),
    );
    const descBuckets = buckets.toSorted((a, b) =>
      compareBuckets(a, b, { key: "tokensPerClean", dir: "desc" }),
    );
    expect(ascBuckets[ascBuckets.length - 1]?.tokensPerClean).toBeNull();
    expect(descBuckets[descBuckets.length - 1]?.tokensPerClean).toBeNull();

    const tiers = buildTierItems(SAMPLE_DATA["by_tier_ttl"]!);
    const ascTiers = tiers.toSorted((a, b) =>
      compareTiers(a, b, { key: "writes5m", dir: "asc" }),
    );
    expect(ascTiers[0]?.rawTier).toBe("standard");
    expect(ascTiers[ascTiers.length - 1]?.writes5m).toBeNull();

    const classes = buildClassItems([
      {
        bucket_class: "code_repo",
        tasks: 0,
        total_tokens: 0,
        tokens_per_task: null,
      },
      {
        bucket_class: "config_tooling",
        tasks: 10,
        total_tokens: 1000,
        tokens_per_task: 100,
      },
    ]);
    const ascClasses = classes.toSorted((a, b) =>
      compareClasses(a, b, { key: "tokensPerTask", dir: "asc" }),
    );
    expect(ascClasses[0]?.rawClass).toBe("config_tooling");
    expect(ascClasses[1]?.tokensPerTask).toBeNull();

    const tailSessions = buildTailSessionItems([
      {
        ...SAMPLE_DATA["tail_sessions"]![0],
        session_id: "s-null",
        cache_hit_rate: null,
      },
      {
        ...SAMPLE_DATA["tail_sessions"]![0],
        session_id: "s-ok",
        harness: "antigravity-cli",
        cache_hit_rate: 80.5,
      },
      {
        ...SAMPLE_DATA["tail_sessions"]![0],
        session_id: "s-omp",
        harness: "oh-my-pi",
        cache_hit_rate: 92.0,
      },
    ]);
    const ascTail = tailSessions.toSorted((a, b) =>
      compareTailSessions(a, b, { key: "cacheHitRate", dir: "asc" }),
    );
    expect(ascTail[ascTail.length - 1]?.cacheHitRate).toBeNull();

    // #227: tail search matches displayed harness labels
    expect(
      filterTailSessions(tailSessions, "all", "Claude Code", {
        key: "totalTokens",
        dir: "desc",
      }),
    ).toHaveLength(1);
    expect(
      filterTailSessions(tailSessions, "all", "Antigravity CLI", {
        key: "totalTokens",
        dir: "desc",
      }),
    ).toHaveLength(1);
    expect(
      filterTailSessions(tailSessions, "all", "Oh-My-Pi", {
        key: "totalTokens",
        dir: "desc",
      }),
    ).toHaveLength(1);

    // #228: omit High pocket when all qualifying projects have 0.0% subagent share
    const zeroSubBuckets = buildBucketItems(
      SAMPLE_DATA["by_bucket"]!.map((row) => ({
        ...row,
        subagent_tokens: 0,
        subagent_token_share: 0,
      })),
      20,
    );
    expect(findSubagentPockets(zeroSubBuckets, 20)).toEqual({
      high: null,
      low: null,
    });
  });

  test("#230 #231: capped project donut discloses top-30 cap and active-days mode removes hardcoded 42d copy", () => {
    // #230: capped 30 of 41 projects
    const cappedBuckets: Row[] = Array.from({ length: 30 }, (_, idx) => ({
      project_bucket: `proj-${idx}`,
      bucket_class: "code_repo",
      tasks: 50,
      structural_clean_tasks: 40,
      active_days: 10,
      total_tokens: 100_000_000,
      subagent_tokens: 0,
      errored_tokens: 0,
      subagent_token_share: 0,
      tokens_per_task: 2_000_000,
      tokens_per_clean_task: 2_000_000,
      share_of_total_rate: 3.1,
      total_rows: 41,
    }));
    const breakdownHtml = renderToStaticMarkup(
      <ViewContext.Provider value={ctx}>
        <Cost
          data={{
            ...SAMPLE_DATA,
            kpi: [{ ...SAMPLE_DATA["kpi"]![0], total_tokens: 3_225_806_452 }],
            by_bucket: cappedBuckets,
          }}
          initialTab="breakdown"
        />
      </ViewContext.Provider>,
    );
    expect(breakdownHtml).toContain("Top 30 projects");
    expect(breakdownHtml).toContain("93.0% · of 41");
    expect(breakdownHtml).not.toContain("100% of volume");
    expect(breakdownHtml).toContain("41 total in range");

    // #231: active-days baseline copy
    const activeCtx: ViewContextValue = {
      ...ctx,
      filters: { ...filters, window_mode: "active" },
    };
    const activeDailyHtml = renderToStaticMarkup(
      <ViewContext.Provider value={activeCtx}>
        <Cost data={SAMPLE_DATA} initialTab="daily" />
      </ViewContext.Provider>,
    );
    expect(activeDailyHtml).toContain("14 vs 42 active days");
    expect(activeDailyHtml).toContain("Prior 42 active-day avg");
    expect(activeDailyHtml).toContain("fixed prior 42-active-day averages");
    expect(activeDailyHtml).not.toContain("14d vs 42d");
    expect(activeDailyHtml).not.toContain("Prior 42d avg");
    expect(activeDailyHtml).not.toContain("prior 42-day averages");
    expect(classifySubagentShift(25.1, 44.5, "active").tip).toContain(
      "recent 14 active days",
    );
  });
});
