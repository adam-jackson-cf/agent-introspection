import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ViewContext, type ViewContextValue } from "../../components";
import type { Filters, Registry, Row } from "../../contracts";
import { Context, type ContextTab } from ".";
import {
  aggregateUncachedMix,
  fmtTokensPrecise,
  humanHarnessName,
  medianOf,
  niceRateCeiling,
  pickHarnessPockets,
  pickPeakCompactionDay,
  pickTopRereadHarness,
  rankSearchMatch,
} from "./model";
import { sortMixSlices } from "./models";
import { filterAndSortSessions, toSessionItems } from "./sessions";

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
  signals: [
    {
      signal: "usage.cache_creation",
      view: "context",
      title: "Cache creation",
      question: "",
      unit: "tokens",
      formula: "",
      scope: "harness",
    },
    {
      signal: "context.cache_ttl",
      view: "context",
      title: "Cache creation TTL split",
      question: "",
      unit: "tokens",
      formula: "",
      scope: "harness",
    },
  ],
  routes: [],
  support: [
    {
      signal: "usage.cache_creation",
      harness: "claude-code",
      alignment: "aligned",
      route: "usage",
      note: "",
    },
    {
      signal: "usage.cache_creation",
      harness: "codex_exec",
      alignment: "not emitted",
      route: "usage",
      note: "",
    },
  ],
  exclusions: [],
  hidden: [],
  harnesses: [
    { harness: "claude-code", label: "Claude Code", enabled: 1 },
    { harness: "oh-my-pi", label: "Oh-My-Pi", enabled: 1 },
    { harness: "codex_exec", label: "Codex exec", enabled: 1 },
  ],
  enabled_harnesses: ["claude-code", "oh-my-pi", "codex_exec"],
} as unknown as Registry;

const CTX: ViewContextValue = {
  registry: REGISTRY,
  minRateN: 20,
  contributions: {},
  filters: FILTERS,
  sessionHref: (h, s) => `/session?harness=${h}&session=${s}`,
  viewHref: (id) => `/${id}`,
  navigate: () => undefined,
  errors: {},
};

const SAMPLE_DATA: Record<string, Row[]> = {
  trend: [
    {
      trend_state: "improving_partial",
      window_mode: "calendar",
      recent_rate: 7.1,
      prior_rate: 13.0,
      rate_ratio: 0.55,
      recent_tasks: 2020,
      active_days: 15,
      recent_cache_hit_rate: 97.0,
      prior_cache_hit_rate: 96.7,
    },
  ],
  kpi: [
    {
      harness: "",
      tasks: 2020,
      input_tokens: 6_530_000_000,
      cached_input: 6_333_000_000,
      uncached_input: 197_000_000,
      cache_hit_rate: 97.0,
      cache_cliff_tasks: 144,
      cache_cliff_rate: 7.1,
      cache_creation_input: 76_900_000,
      cache_creation_5m_tokens: 38_400_000,
      cache_creation_1h_tokens: 14_700_000,
      cache_write_observed_tasks: 668,
      total_compactions: 89,
      explicit_compactions: 16,
      inferred_compactions: 73,
      duplicate_exact_rereads: 898,
    },
    {
      harness: "claude-code",
      tasks: 418,
      input_tokens: 2_590_000_000,
      cached_input: 2_533_800_000,
      uncached_input: 56_200_000,
      cache_hit_rate: 97.8,
      cache_cliff_tasks: 32,
      cache_cliff_rate: 7.7,
      cache_creation_input: 53_100_000,
      cache_creation_5m_tokens: 38_300_000,
      cache_creation_1h_tokens: 14_700_000,
      cache_write_observed_tasks: 418,
      total_compactions: 16,
      explicit_compactions: 16,
      inferred_compactions: 0,
      duplicate_exact_rereads: 564,
    },
    {
      harness: "oh-my-pi",
      tasks: 252,
      input_tokens: 711_000_000,
      cached_input: 673_300_000,
      uncached_input: 37_700_000,
      cache_hit_rate: 94.7,
      cache_cliff_tasks: 27,
      cache_cliff_rate: 10.7,
      cache_creation_input: 23_800_000,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      cache_write_observed_tasks: 250,
      total_compactions: 42,
      explicit_compactions: 0,
      inferred_compactions: 42,
      duplicate_exact_rereads: 35,
    },
    {
      harness: "codex_exec",
      tasks: 434,
      input_tokens: 844_000_000,
      cached_input: 808_600_000,
      uncached_input: 35_400_000,
      cache_hit_rate: 95.8,
      cache_cliff_tasks: 18,
      cache_cliff_rate: 4.1,
      cache_creation_input: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      cache_write_observed_tasks: 0,
      total_compactions: 0,
      explicit_compactions: 0,
      inferred_compactions: 0,
      duplicate_exact_rereads: 24,
    },
  ],
  daily: [
    {
      day: "2026-12-01",
      tasks: 139,
      input_tokens: 826_000_000,
      cached_input: 808_200_000,
      uncached_input: 17_800_000,
      cache_creation_input: 16_200_000,
      cache_write_observed_tasks: 80,
      cache_hit_rate: 97.8,
      cache_cliff_tasks: 23,
      cache_cliff_rate: 16.5,
      total_compactions: 36,
      explicit_compactions: 2,
      inferred_compactions: 34,
    },
    {
      day: "2026-12-04",
      tasks: 42,
      input_tokens: 120_000_000,
      cached_input: 110_760_000,
      uncached_input: 9_240_000,
      cache_creation_input: 0,
      cache_write_observed_tasks: 0,
      cache_hit_rate: 92.3,
      cache_cliff_tasks: 1,
      cache_cliff_rate: 2.4,
      total_compactions: 0,
      explicit_compactions: 0,
      inferred_compactions: 0,
    },
  ],
  by_model: [
    {
      harness: "claude-code",
      model: "claude-opus-5-5",
      tasks: 407,
      input_tokens: 2_420_000_000,
      cached_input: 2_371_300_000,
      uncached_input: 48_700_000,
      cache_hit_rate: 98.0,
      cache_cliff_tasks: 31,
      cache_cliff_rate: 7.6,
      cache_creation_input: 46_000_000,
      cache_creation_5m_tokens: 32_600_000,
      cache_creation_1h_tokens: 13_400_000,
      cache_write_observed_tasks: 407,
      total_compactions: 16,
      explicit_compactions: 16,
      inferred_compactions: 0,
      duplicate_exact_rereads: 543,
    },
    {
      harness: "codex_exec",
      model: "gpt-6.2-sol",
      tasks: 255,
      input_tokens: 659_000_000,
      cached_input: 639_200_000,
      uncached_input: 19_800_000,
      cache_hit_rate: 97.0,
      cache_cliff_tasks: 14,
      cache_cliff_rate: 5.5,
      cache_creation_input: 0,
      cache_creation_5m_tokens: 0,
      cache_creation_1h_tokens: 0,
      cache_write_observed_tasks: 0,
      total_compactions: 0,
      explicit_compactions: 0,
      inferred_compactions: 0,
      duplicate_exact_rereads: 24,
    },
    {
      harness: "claude-code",
      model: "claude-haiku-5-5",
      tasks: 10,
      input_tokens: 167_000_000,
      cached_input: 159_670_000,
      uncached_input: 7_330_000,
      cache_hit_rate: 95.6,
      cache_cliff_tasks: 1,
      cache_cliff_rate: 10.0,
      cache_creation_input: 6_940_000,
      cache_creation_5m_tokens: 5_700_000,
      cache_creation_1h_tokens: 1_240_000,
      cache_write_observed_tasks: 10,
      total_compactions: 0,
      explicit_compactions: 0,
      inferred_compactions: 0,
      duplicate_exact_rereads: 21,
    },
  ],
  uncached_sessions: [
    {
      harness: "claude-code",
      session_id: "6adb2363-7197-47fa-9fe7-3484986ee11c",
      models: "claude-haiku-5-5, claude-opus-5-5",
      uncached: 14_800_000,
      input: 988_000_000,
      cached: 973_200_000,
      cache_rate: 98.5,
      creation: 13_200_000,
      output: 3_540_000,
      operations: 4961,
      first_seen: "2026-11-27T11:47:00Z",
      last_seen: "2026-12-01T11:03:00Z",
    },
  ],
};

function renderContext(
  tab: ContextTab,
  data: Record<string, Row[]> = SAMPLE_DATA,
  ctx: ViewContextValue = CTX,
): string {
  return renderToStaticMarkup(
    <ViewContext.Provider value={ctx}>
      <Context data={data} initialTab={tab} />
    </ViewContext.Provider>,
  );
}

describe("Context view Lab Notebook UX", () => {
  test("renders 4-up highlight strip, 3-tab toolbar, and synced daily charts on Tab 1", () => {
    const html = renderContext("daily");
    expect(html).toContain("highlights-strip-4");
    expect(html).toContain("Cache cliff rate");
    expect(html).toContain("Cache hit rate");
    expect(html).toContain("Cache writes");
    expect(html).toContain("Compactions");
    expect(html).toContain("Improving");
    expect(html).toContain("Stable");
    expect(html).not.toContain("Steady");
    expect(html).toContain("No TTL split");
    expect(html).toContain("23.8M tokens");
    expect(html).toContain("highlight-tag");
    expect(html).toContain("highlight-dot-context");
    expect(html).toContain("highlight-dot-warn");
    expect(html).toContain("Split events");
    expect(html).toContain("toolbar-scope-note");
    expect(html).toContain("Ranked among harnesses with ≥ 20 tasks");
    expect(html).not.toContain("ctx-dl-note");
    expect(html).not.toContain("ctx-card-hint");
    expect(html).toContain("Daily trajectories");
    expect(html).toContain("Context &amp; cache mix");
    expect(html).toContain("Uncached sessions");
    expect(html).toContain("Daily cache efficiency rates");
    expect(html).toContain("Daily token volume and compactions");
    expect(html).toContain("1 of 2 UTC days had zero cache-write observations");
    expect(html).not.toContain("For agent");
    expect(html).not.toContain("View as table");
    expect(html).not.toContain("Data from");
  });

  test("renders Model cache comparison and Uncached mix donut on Tab 2 with collapsed drawers and honest blanks", () => {
    const html = renderContext("models");
    expect(html).toContain("Model cache comparison");
    expect(html).toContain("Uncached input and write mix");
    expect(html).toContain("All models");
    expect(html).toContain("≥ 20 tasks");
    expect(html).toContain("Input tokens");
    expect(html).toContain("Write tokens");
    expect(html).toContain("Uncached tokens");
    expect(html).toContain("By harness");
    expect(html).toContain("By model");
    expect(html).toContain("ctx-low-diamond");
    expect(html).toContain("Cache writes not emitted by harness");
    expect(html).not.toContain("ctx-row-drawer");
    expect(html).toContain("Scope: Root-task rollups");
  });

  test("renders Top uncached sessions lookup table on Tab 3 with copyable session link and scope note", () => {
    const html = renderContext("sessions");
    expect(html).toContain("Top uncached sessions");
    expect(html).toContain('aria-label="View session 6adb…e11c"');
    expect(html).toContain(">View<");
    expect(html).toContain("Uncached tokens");
    expect(html).toContain("Input tokens");
    expect(html).toContain("Write tokens");
    expect(html).toContain("Scope: Filtered usage sessions (incl. subagents)");
    expect(html).not.toContain("ctx-row-drawer");
  });

  test("shows Unmeasured when registry marks cache writes unsupported for selected harness", () => {
    const html = renderContext(
      "daily",
      {
        ...SAMPLE_DATA,
        kpi: [SAMPLE_DATA["kpi"]![3]!],
      },
      {
        ...CTX,
        filters: { ...FILTERS, harness: "codex_exec" },
      },
    );
    expect(html).toContain("Unmeasured");
    expect(html).toContain("Not emitted");
  });

  test("renders CoverageCaveatStrip, deduplicated pocket tooltips, active-days labels, and honest Claude pre-TTL copy", () => {
    const html = renderContext("daily");
    expect(html).toContain("Coverage caveats");
    expect(html).toContain("Cache creation");
    expect(html).toContain("(18 / 434 tasks)");
    expect(html).not.toContain("tasks, 434 tasks");
    expect(html).toContain("historical pre-TTL Claude Code writes");

    const claudeHtml = renderContext(
      "daily",
      {
        ...SAMPLE_DATA,
        kpi: [
          {
            ...SAMPLE_DATA["kpi"]![1]!,
            harness: "",
            cache_creation_input: 514_000_000,
            cache_creation_5m_tokens: 200_000_000,
            cache_creation_1h_tokens: 72_000_000,
          },
        ],
      },
      { ...CTX, filters: { ...FILTERS, harness: "claude-code" } },
    );
    expect(claudeHtml).toContain(
      "observed Claude Code cache-write tokens pre-date 5m vs. 1h TTL logging",
    );
    expect(claudeHtml).not.toContain("Oh-My-Pi");

    const activeHtml = renderContext("daily", SAMPLE_DATA, {
      ...CTX,
      filters: { ...FILTERS, window_mode: "active" },
    });
    expect(activeHtml).toContain("Prior 42 active days");
    expect(activeHtml).toContain("Prior 42 active-day avg");
    expect(activeHtml).toContain("prior 42-active-day average");
    expect(activeHtml).not.toContain("Prior 42d");
    expect(activeHtml).not.toContain("prior 42-day average");
  });
});

describe("Context view helpers", () => {
  test("formats 3-significant-figure tokens and nice ceilings", () => {
    expect(fmtTokensPrecise(6_530_000_000)).toBe("6.53B");
    expect(fmtTokensPrecise(76_900_000)).toBe("76.9M");
    expect(fmtTokensPrecise(155_000)).toBe("155K");
    expect(fmtTokensPrecise(917)).toBe("917");
    expect(niceRateCeiling([25], 15)).toBe(30);
    expect(niceRateCeiling([8.9], 10)).toBe(10);
    expect(niceRateCeiling([50], 15, 1)).toBe(50);
  });

  test("computes harness pockets, medians, peak compaction, rereads, and mix slices", () => {
    const pockets = pickHarnessPockets({
      kpiRows: SAMPLE_DATA["kpi"]!,
      rateKey: "cache_cliff_rate",
      numKey: "cache_cliff_tasks",
      denKey: "tasks",
      minTasks: 20,
      higherIsBetter: false,
    });
    expect(pockets.best?.harness).toBe("codex_exec");
    expect(pockets.worst?.harness).toBe("oh-my-pi");
    expect(medianOf([98, 97, 95.6])).toBe(97);
    expect(pickPeakCompactionDay(SAMPLE_DATA["daily"]!)?.day).toBe(
      "2026-12-01",
    );
    expect(pickTopRereadHarness(SAMPLE_DATA["kpi"]!)?.label).toBe(
      "Claude Code",
    );
    expect(humanHarnessName("oh-my-pi")).toBe("Oh-My-Pi");
    expect(rankSearchMatch("opus", "claude-opus-5-5")).toBe(2);

    const mix = aggregateUncachedMix({
      kpiRows: SAMPLE_DATA["kpi"]!,
      byModel: SAMPLE_DATA["by_model"]!,
      mode: "harness",
      registryUnsupported: false,
    });
    expect(mix.slices.length).toBe(3);
    expect(mix.distinctCount).toBe(3);
    expect(mix.slices[0]?.label).toBe("Claude Code");
    expect(mix.slices[2]?.writesObserved).toBe(false);

    const nineModels: Row[] = Array.from({ length: 9 }, (_, i) => ({
      harness: "claude-code",
      model: `model-${i + 1}`,
      tasks: 100 - i * 5,
      input_tokens: 1_000_000,
      cached_input: 900_000,
      uncached_input: (10 - i) * 10_000,
      cache_creation_input: 10_000,
      cache_write_observed_tasks: 10,
    }));
    const modelMix = aggregateUncachedMix({
      kpiRows: SAMPLE_DATA["kpi"]!,
      byModel: nineModels,
      mode: "model",
      registryUnsupported: false,
    });
    expect(modelMix.slices.length).toBe(8);
    expect(modelMix.distinctCount).toBe(9);
    const sortedAsc = sortMixSlices(modelMix.slices, {
      key: "uncachedTokens",
      dir: "asc",
    });
    const sortedDesc = sortMixSlices(modelMix.slices, {
      key: "uncachedTokens",
      dir: "desc",
    });
    expect(sortedAsc[sortedAsc.length - 1]?.key).toBe("__other__");
    expect(sortedDesc[sortedDesc.length - 1]?.key).toBe("__other__");
  });

  test("sorts unemitted/null session metrics last in both ascending and descending order", () => {
    const items = toSessionItems([
      {
        harness: "antigravity-cli",
        session_id: "s-unemitted",
        uncached: 500,
        input: 1000,
        cached: 500,
        cache_rate: null,
        creation: 0,
        output: 100,
        operations: 5,
      },
      {
        harness: "claude-code",
        session_id: "s-low",
        uncached: 400,
        input: 1000,
        cached: 600,
        cache_rate: 60,
        creation: 200,
        output: 100,
        operations: 5,
      },
      {
        harness: "claude-code",
        session_id: "s-high",
        uncached: 300,
        input: 1000,
        cached: 700,
        cache_rate: 70,
        creation: 900,
        output: 100,
        operations: 5,
      },
    ]);
    const ascCreation = filterAndSortSessions(items, "", "", {
      key: "creation",
      dir: "asc",
    });
    const descCreation = filterAndSortSessions(items, "", "", {
      key: "creation",
      dir: "desc",
    });
    expect(ascCreation.map((r) => r.sessionId)).toEqual([
      "s-low",
      "s-high",
      "s-unemitted",
    ]);
    expect(descCreation.map((r) => r.sessionId)).toEqual([
      "s-high",
      "s-low",
      "s-unemitted",
    ]);
    const ascRate = filterAndSortSessions(items, "", "", {
      key: "cacheRate",
      dir: "asc",
    });
    expect(ascRate[ascRate.length - 1]?.sessionId).toBe("s-unemitted");
  });
});
