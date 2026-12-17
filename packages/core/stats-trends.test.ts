/**
 * Golden fixture parity and unit tests for `packages/core/stats.ts` and
 * `packages/core/trends.ts` against `tests/fixtures/migration/stats_trends.json`.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compareJson, formatDiffs } from "../../migration/compare";
import {
  MIN_RATE_N,
  baselineStats,
  cusumDetect,
  ewmaDetect,
  liftRow,
  mixAdjustedMedian,
  mixAdjustedRate,
  normalInvCdf,
  pcaQMeWmaDetect,
  rateComparison,
  stopHookSideChannel,
  wilsonInterval,
  type MixRateStratum,
} from "./stats";
import {
  NOT_APPLICABLE_ROUTE,
  TREND_STATES,
  VALID_PRIORITY_ROUTES,
  alignRegimeMarkers,
  classifyTrendWithRegimes,
  mannKendallTest,
  selectActiveDayWindowsWithAsOf,
  theilSenSlope,
  weightedRatioInterval,
  type TrendDailyPoint,
} from "./trends";

const FIXTURE_PATH = join(
  resolve(import.meta.dir, "..", ".."),
  "tests",
  "fixtures",
  "migration",
  "stats_trends.json",
);

interface StatsTrendsFixture {
  wilson_interval: Array<{
    successes: number;
    total: number;
    expected: [number | null, number | null];
  }>;
  rate_comparison: {
    args: {
      recent_n: number;
      recent_den: number;
      base_n: number;
      base_den: number;
    };
    expected: Record<string, unknown>;
  };
  mix_adjusted_rate: {
    strata: MixRateStratum[];
    expected: Record<string, unknown>;
  };
  weighted_ratio_interval: Array<{
    pairs: Array<[number, number]>;
    expected: [number | null, number | null];
  }>;
  mann_kendall: Array<{
    values: number[];
    expected: Record<string, number>;
  }>;
  theil_sen_slope: Array<{
    xs: number[];
    ys: number[];
    expected: number;
  }>;
  classify_trend: Array<{
    name: string;
    points: TrendDailyPoint[];
    options: {
      metric_kind?: "rate" | "continuous";
      weight_kind?: "auto" | "counts" | "continuous";
      lower_is_better?: boolean;
      window_mode?: "calendar" | "active_days";
      recent_days?: number;
      prior_days?: number;
      as_of?: string;
    };
    expected: Record<string, unknown>;
  }>;
  drift_primitives: {
    cusum: {
      series: Array<[string, number]>;
      baseline_mean: number;
      baseline_std: number;
      expected: Record<string, unknown>;
    };
    ewma: {
      series: Array<[string, number]>;
      baseline_mean: number;
      baseline_std: number;
      expected: Record<string, unknown>;
    };
    pca_q_mewma: {
      baseline_rows: number[][];
      observed_rows: number[][];
      expected: Record<string, unknown>;
    };
    stop_hook_side_channel: {
      baseline_ms: number[];
      observed_ms: number[];
      expected: Record<string, unknown>;
    };
  };
}

const fixture = JSON.parse(
  readFileSync(FIXTURE_PATH, "utf8"),
) as StatsTrendsFixture;

function assertMatches(expected: unknown, actual: unknown): void {
  const cmp = compareJson(expected, actual, { floatEpsilon: 1e-6 });
  expect(cmp.diffs.length, formatDiffs(cmp.diffs)).toBe(0);
  expect(cmp.matched).toBe(true);
}

describe("stats_trends.json golden parity", () => {
  test("wilson_interval, rate_comparison, mix_adjusted_rate, weighted_ratio_interval", () => {
    assertMatches(
      fixture.wilson_interval.map((c) => c.expected),
      fixture.wilson_interval.map((c) => wilsonInterval(c.successes, c.total)),
    );

    const rc = fixture.rate_comparison.args;
    assertMatches(
      fixture.rate_comparison.expected,
      rateComparison(rc.recent_n, rc.recent_den, rc.base_n, rc.base_den),
    );

    assertMatches(
      fixture.mix_adjusted_rate.expected,
      mixAdjustedRate(fixture.mix_adjusted_rate.strata),
    );

    assertMatches(
      fixture.weighted_ratio_interval.map((c) => c.expected),
      fixture.weighted_ratio_interval.map((c) =>
        weightedRatioInterval(c.pairs),
      ),
    );
  });

  test("mann_kendall, theil_sen_slope, and classify_trend (with regime_markers)", () => {
    assertMatches(
      fixture.mann_kendall.map((c) => c.expected),
      fixture.mann_kendall.map((c) => mannKendallTest(c.values)),
    );

    assertMatches(
      fixture.theil_sen_slope.map((c) => c.expected),
      fixture.theil_sen_slope.map((c) => theilSenSlope(c.xs, c.ys)),
    );

    const expectedTrends = fixture.classify_trend.map((c) => ({
      name: c.name,
      ...c.expected,
    }));
    const actualTrends = fixture.classify_trend.map((c) => ({
      name: c.name,
      ...classifyTrendWithRegimes(c.points, {
        metricKind: c.options.metric_kind,
        weightKind: c.options.weight_kind,
        lowerIsBetter: c.options.lower_is_better,
        windowMode: c.options.window_mode,
        recentDays: c.options.recent_days,
        priorDays: c.options.prior_days,
        asOf: c.options.as_of,
      }),
    }));
    assertMatches(expectedTrends, actualTrends);
  });

  test("drift_primitives: cusum, ewma, pca_q_mewma, stop_hook_side_channel", () => {
    const { cusum, ewma, pca_q_mewma, stop_hook_side_channel } =
      fixture.drift_primitives;

    assertMatches(
      cusum.expected,
      cusumDetect(cusum.series, {
        baselineMean: cusum.baseline_mean,
        baselineStd: cusum.baseline_std,
      }),
    );

    assertMatches(
      ewma.expected,
      ewmaDetect(ewma.series, {
        baselineMean: ewma.baseline_mean,
        baselineStd: ewma.baseline_std,
      }),
    );

    assertMatches(
      pca_q_mewma.expected,
      pcaQMeWmaDetect(pca_q_mewma.baseline_rows, pca_q_mewma.observed_rows),
    );

    assertMatches(
      stop_hook_side_channel.expected,
      stopHookSideChannel(
        stop_hook_side_channel.baseline_ms,
        stop_hook_side_channel.observed_ms,
      ),
    );
  });
});

describe("stats additional parity coverage", () => {
  test("MIN_RATE_N, baselineStats, and normalInvCdf accuracy", () => {
    expect(MIN_RATE_N).toBe(20);
    expect(baselineStats([])).toEqual([0, 0]);
    const [mean, sd] = baselineStats([2, 4, 4, 4, 5, 5, 7, 9, Number.NaN]);
    expect(mean).toBeCloseTo(5.0, 10);
    expect(sd).toBeCloseTo(Math.sqrt(32 / 7), 10);

    expect(normalInvCdf(0.5)).toBeCloseTo(0.0, 9);
    expect(normalInvCdf(0.975)).toBeCloseTo(1.9599639845, 8);
    expect(normalInvCdf(0.025)).toBeCloseTo(-1.9599639845, 8);
    expect(normalInvCdf(0.9995)).toBeCloseTo(3.2905267315, 8);
  });

  test("mixAdjustedMedian standardizes medians by baseline stratum weights", () => {
    const result = mixAdjustedMedian([
      {
        task_type: "bugfix",
        recent_median: 120.0,
        recent_den: 40,
        base_median: 100.0,
        base_den: 80,
      },
      {
        task_type: "feature",
        recent_median: 200.0,
        recent_den: 20,
        base_median: 250.0,
        base_den: 20,
      },
      {
        task_type: "tiny",
        recent_median: 999.0,
        recent_den: 1,
        base_median: 50.0,
        base_den: 2,
      },
    ]);
    assertMatches(
      {
        covered_baseline_share: 0.9804,
        strata_used: ["bugfix", "feature"],
        recent_adjusted: 136.0,
        baseline_adjusted: 130.0,
        delta: 6.0,
        pct_change: 4.62,
        unadjusted_delta: 32.208,
      },
      result,
    );

    const empty = mixAdjustedMedian([
      {
        task_type: "tiny",
        recent_median: 10,
        recent_den: 1,
        base_median: 10,
        base_den: 1,
      },
    ]);
    expect(empty.strata_used).toEqual([]);
    expect(empty.recent_adjusted).toBeNull();
    expect(empty.pct_change).toBeNull();
  });

  test("liftRow computes rate, delta_pp, relative_lift, wilson_ci, and low_n", () => {
    const row = liftRow({
      groupName: "codex",
      groupN: 15,
      groupDen: 50,
      overallN: 40,
      overallDen: 200,
    });
    assertMatches(
      {
        group: "codex",
        n: 15,
        den: 50,
        rate: 30.0,
        overall_rate: 20.0,
        delta_pp: 10.0,
        relative_lift: 1.5,
        wilson_ci: wilsonInterval(15, 50),
        low_n: false,
      },
      row,
    );

    const small = liftRow({
      groupName: "rare",
      groupN: 1,
      groupDen: 4,
      overallN: 0,
      overallDen: 100,
      minN: 10,
    });
    expect(small.low_n).toBe(true);
    expect(small.relative_lift).toBeNull();
  });

  test("pcaQMeWmaDetect flags constant-feature Rule-of-Three shifts", () => {
    const baseline = Array.from({ length: 12 }, () => [0.0, 1.0]);
    const observed = Array.from({ length: 6 }, (_, idx) =>
      idx < 2 ? [0.0, 1.0] : [1.0, 1.0],
    );
    const res = pcaQMeWmaDetect(baseline, observed);
    expect(res.status).toBe("ok");
    expect(res.triggered).toBe(true);
    expect(res.first_alert_index).toBe(2);
    expect(res.dominant_feature_indices).toEqual([0]);
    expect(res.constant_feature_shifts).toEqual([
      {
        feature_index: 0,
        baseline_value: 0,
        departures: 4,
        first_departure_index: 2,
      },
    ]);
  });
});

describe("trends Python-only parity APIs", () => {
  test("TREND_STATES, NOT_APPLICABLE_ROUTE, and VALID_PRIORITY_ROUTES", () => {
    expect(TREND_STATES).toHaveLength(6);
    expect(NOT_APPLICABLE_ROUTE).toBe("not_applicable");
    expect(VALID_PRIORITY_ROUTES.has(NOT_APPLICABLE_ROUTE)).toBe(true);
    expect(VALID_PRIORITY_ROUTES.has("replicate_lever")).toBe(true);
    expect(VALID_PRIORITY_ROUTES.has("hold_low_n")).toBe(true);
  });

  test("selectActiveDayWindowsWithAsOf filters inactive days and respects asOf cutoff", () => {
    const points: TrendDailyPoint[] = [
      { date: "2026-09-05", tasks: 10 },
      { date: "2026-09-01", tasks: 10 },
      { date: "2026-09-02", tasks: 0 },
      { date: "2026-09-03", tasks: 10 },
      { date: "2026-09-04", tasks: 10 },
      { date: "2026-09-06", tasks: 10 },
    ];
    const [recent, prior] = selectActiveDayWindowsWithAsOf(points, {
      recentDays: 2,
      priorDays: 2,
      asOf: "2026-09-05",
    });
    expect(recent.map((p) => p.date)).toEqual(["2026-09-04", "2026-09-05"]);
    expect(prior.map((p) => p.date)).toEqual(["2026-09-01", "2026-09-03"]);
  });

  test("alignRegimeMarkers filters window, normalizes fallbacks, and sorts deterministically", () => {
    const aligned = alignRegimeMarkers(
      [
        {
          ts: "2026-09-12T08:00:00Z",
          category: "model",
          description: "bump",
          extra: 7,
        },
        { date: "2026-09-01", kind: "hook", label: "guard" },
        { date: "2026-08-31", kind: "hook", label: "before" },
        { date: "2026-09-20", kind: "hook", label: "after" },
        { date: "2026-09-12", summary: "fallback" },
      ],
      "2026-09-01",
      "2026-09-15",
    );
    expect(aligned).toEqual([
      { date: "2026-09-01", kind: "hook", label: "guard" },
      {
        ts: "2026-09-12T08:00:00Z",
        category: "model",
        description: "bump",
        extra: 7,
        date: "2026-09-12",
        kind: "model",
        label: "bump",
      },
      {
        date: "2026-09-12",
        summary: "fallback",
        kind: "unknown",
        label: "fallback",
      },
    ]);
    expect(alignRegimeMarkers(aligned, "2026-09-15", "2026-09-01")).toEqual([]);
  });

  test("classifyTrendWithRegimes attaches aligned markers and honors active_days asOf", () => {
    const baseCase = fixture.classify_trend[0]!;
    const result = classifyTrendWithRegimes(baseCase.points, {
      windowMode: "active_days",
      asOf: "2026-09-25",
      regimeMarkers: [
        { date: "2026-09-12", kind: "rollout", label: "prompt-v2" },
        { date: "2026-10-01", kind: "rollout", label: "out-of-window" },
      ],
    });
    expect(result.trend_state).toBe("improving_resolved");
    expect(result.regime_markers).toEqual([
      { date: "2026-09-12", kind: "rollout", label: "prompt-v2" },
    ]);
  });
});
