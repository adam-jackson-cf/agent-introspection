import { describe, expect, test } from "bun:test";
import {
  classifyTrend,
  erfc,
  mannKendallTest,
  selectActiveDayWindows,
  theilSenSlope,
  weightedRatioInterval,
  wilsonInterval,
  type TrendDailyPoint,
} from "./trend-classifier";
import { applyTrendClassificationToViewData } from "./views";

const DAY_MS = 86_400_000;

function makeDailyRateSeries(
  startIso: string,
  specs: readonly [number, number][],
  stepDays = 1,
): TrendDailyPoint[] {
  const originMs = Date.parse(`${startIso}T00:00:00.000Z`);
  return specs.map(([num, den], index) => ({
    date: new Date(originMs + index * stepDays * DAY_MS)
      .toISOString()
      .slice(0, 10),
    tasks: den,
    numerator: num,
    denominator: den,
  }));
}

function makeTrendRow(bucket: string, tasks: number, pts: TrendDailyPoint[]) {
  return {
    project_bucket: bucket,
    bucket_class: "code_repo",
    tasks,
    recent_tasks: 700,
    active_days: 56,
    trend_state: "insufficient_history",
    _trend_dates: pts.map((p) => p.date),
    _trend_tasks: pts.map((p) => Number(p.tasks ?? 0)),
    _trend_num: pts.map((p) => Number(p.numerator ?? 0)),
    _trend_den: pts.map((p) => Number(p.denominator ?? 0)),
  };
}

describe("AE-19 mathematical primitives (Python trends.py parity)", () => {
  test("erfc matches reference values across negative, small, and tail arguments", () => {
    expect(erfc(0)).toBeCloseTo(1.0, 12);
    expect(erfc(0.5)).toBeCloseTo(0.479500122187, 11);
    expect(erfc(1.5)).toBeCloseTo(0.033894853525, 11);
    expect(erfc(2.5)).toBeCloseTo(0.000406952017, 11);
    expect(erfc(4.0)).toBeCloseTo(1.54172579e-8, 13);
    expect(erfc(-0.5)).toBeCloseTo(1.520499877813, 11);
    expect(erfc(-2.5)).toBeCloseTo(1.999593047983, 11);
  });

  test("wilsonInterval matches Python diagnose_stats.wilson_interval percentages", () => {
    expect(wilsonInterval(84, 700)).toEqual([9.8, 14.62]);
    expect(wilsonInterval(210, 2100)).toEqual([8.79, 11.36]);
    expect(wilsonInterval(0, 20)).toEqual([0, 16.11]);
    expect(wilsonInterval(20, 20)).toEqual([83.89, 100]);
    expect(wilsonInterval(0, 0)).toEqual([null, null]);
  });

  test("weightedRatioInterval matches Python trends.weighted_ratio_interval", () => {
    const [lo, hi] = weightedRatioInterval([
      [1.5, 10.0],
      [2.5, 10.0],
      [3.0, 15.0],
    ]);
    expect(lo).not.toBeNull();
    expect(hi).not.toBeNull();
    expect(lo!).toBeGreaterThan(0.1);
    expect(hi!).toBeLessThan(0.3);
    expect(weightedRatioInterval([[1.0, 10.0]])).toEqual([null, null]);
  });

  test("mannKendallTest computes exact tie-adjusted S, Z, p-value, and tau", () => {
    const k1Values = [
      ...Array.from({ length: 42 }, () => 0.1),
      ...Array.from({ length: 14 }, () => 0.12),
    ];
    const mk = mannKendallTest(k1Values);
    expect(mk.s_stat).toBe(588);
    expect(mk.z_score).toBe(5.553575);
    expect(mk.p_value).toBe(0);
    expect(mk.tau).toBe(0.381818);

    expect(mannKendallTest([0.2])).toEqual({
      s_stat: 0,
      z_score: 0,
      p_value: 1,
      tau: 0,
    });
    expect(mannKendallTest([0.2, 0.2, 0.2, 0.2])).toEqual({
      s_stat: 0,
      z_score: 0,
      p_value: 1,
      tau: 0,
    });
  });

  test("theilSenSlope returns exact median pairwise slope", () => {
    expect(theilSenSlope([0, 1, 2, 3], [2, 4, 6, 8])).toBe(2);
    expect(theilSenSlope([0], [5])).toBe(0);
  });
});

describe("AE-19 classifyTrend parity", () => {
  test("Track 05 K1 reproduction: 42 days at 5/50 vs 14 days at 6/50 classifies as worsening_emerging", () => {
    const points = makeDailyRateSeries("2026-08-01", [
      ...Array.from({ length: 42 }, (): [number, number] => [5, 50]),
      ...Array.from({ length: 14 }, (): [number, number] => [6, 50]),
    ]);
    const result = classifyTrend(points, { windowMode: "calendar" });
    expect(result.trend_state).toBe("worsening_emerging");
    expect(result.priority_route).toBe("active_gap");
    expect(result.recent_rate).toBe(0.12);
    expect(result.prior_rate).toBe(0.1);
    expect(result.rate_ratio).toBe(1.2);
    expect(result.wilson_overlap).toBe(true);
    expect(result.mk_p_value).toBeLessThan(0.05);
    expect(result.active_days).toBe(56);
    expect(result.total_tasks).toBe(2800);
  });

  test("classifies improving_resolved, improving_partial, persistent_flat, episodic_spike, and insufficient_history", () => {
    const resolved = classifyTrend(
      makeDailyRateSeries("2026-08-01", [
        ...Array.from({ length: 42 }, (): [number, number] => [10, 50]),
        ...Array.from({ length: 14 }, (): [number, number] => [2, 50]),
      ]),
      { windowMode: "calendar" },
    );
    expect(resolved.trend_state).toBe("improving_resolved");
    expect(resolved.priority_route).toBe("replicate_lever");

    const partial = classifyTrend(
      makeDailyRateSeries("2026-08-01", [
        ...Array.from({ length: 42 }, (): [number, number] => [10, 50]),
        ...Array.from({ length: 14 }, (): [number, number] => [6, 50]),
      ]),
      { windowMode: "calendar" },
    );
    expect(partial.trend_state).toBe("improving_partial");
    expect(partial.priority_route).toBe("monitor_rollout");

    const flat = classifyTrend(
      makeDailyRateSeries(
        "2026-08-01",
        Array.from({ length: 56 }, (): [number, number] => [5, 50]),
      ),
      { windowMode: "calendar" },
    );
    expect(flat.trend_state).toBe("persistent_flat");

    const episodic = classifyTrend(
      makeDailyRateSeries("2026-08-01", [
        ...Array.from({ length: 42 }, (): [number, number] => [2, 50]),
        ...Array.from({ length: 12 }, (): [number, number] => [2, 50]),
        [30, 50],
        [28, 50],
      ]),
      { windowMode: "calendar" },
    );
    expect(episodic.trend_state).toBe("episodic_spike");
    expect(episodic.priority_route).toBe("incident_guard");

    const priorOnlyResolved = classifyTrend(
      makeDailyRateSeries("2026-08-01", [
        [30, 50],
        [28, 50],
        ...Array.from({ length: 40 }, (): [number, number] => [10, 50]),
        ...Array.from({ length: 14 }, (): [number, number] => [1, 50]),
      ]),
      { windowMode: "calendar" },
    );
    expect(priorOnlyResolved.trend_state).toBe("improving_resolved");

    const lowDays = classifyTrend(
      makeDailyRateSeries(
        "2026-08-01",
        Array.from({ length: 13 }, (): [number, number] => [5, 50]),
      ),
      { windowMode: "calendar" },
    );
    expect(lowDays.trend_state).toBe("insufficient_history");

    const lowTasks = classifyTrend(
      makeDailyRateSeries(
        "2026-08-01",
        Array.from({ length: 18 }, (): [number, number] => [0, 1]),
      ),
      { windowMode: "calendar" },
    );
    expect(lowTasks.trend_state).toBe("insufficient_history");
  });

  test("active_days mode ignores calendar gaps and selects 14 recent vs prior 42 active days", () => {
    const sparse = makeDailyRateSeries(
      "2026-06-01",
      [
        ...Array.from({ length: 20 }, (): [number, number] => [2, 25]),
        ...Array.from({ length: 14 }, (): [number, number] => [8, 25]),
      ],
      3,
    );
    const [recent, prior] = selectActiveDayWindows(sparse);
    expect(recent).toHaveLength(14);
    expect(prior).toHaveLength(20);
    const result = classifyTrend(sparse, { windowMode: "active_days" });
    expect(result.trend_state).toBe("worsening_emerging");
    expect(result.active_days).toBe(34);
  });

  test("supports continuous metrics and higher-is-better orientation", () => {
    const originMs = Date.parse("2026-08-01T00:00:00.000Z");
    const continuousPoints: TrendDailyPoint[] = Array.from(
      { length: 56 },
      (_, i) => ({
        date: new Date(originMs + i * DAY_MS).toISOString().slice(0, 10),
        tasks: 10,
        value: i < 42 ? 100 : 150,
      }),
    );
    const worse = classifyTrend(continuousPoints, {
      metricKind: "continuous",
      lowerIsBetter: true,
    });
    expect(worse.trend_state).toBe("worsening_emerging");
    const better = classifyTrend(continuousPoints, {
      metricKind: "continuous",
      lowerIsBetter: false,
    });
    expect(better.trend_state).toBe("improving_resolved");
  });

  test("applyTrendClassificationToViewData classifies rows from _trend_* arrays, strips internal fields, and re-sorts overview trends", () => {
    const k1 = makeDailyRateSeries("2026-08-01", [
      ...Array.from({ length: 42 }, (): [number, number] => [5, 50]),
      ...Array.from({ length: 14 }, (): [number, number] => [6, 50]),
    ]);
    const flat = makeDailyRateSeries(
      "2026-08-01",
      Array.from({ length: 56 }, (): [number, number] => [5, 50]),
    );
    const out = applyTrendClassificationToViewData(
      "overview",
      {
        trends: [
          makeTrendRow("steady-repo", 5000, flat),
          makeTrendRow("k1-repo", 2800, k1),
        ],
        theme_health: [
          {
            theme_id: "TH-03",
            tasks: 2800,
            recent_tasks: 700,
            active_days: 56,
            trend_state: "insufficient_history",
            _trend_dates: k1.map((p) => p.date),
            _trend_tasks: k1.map((p) => Number(p.tasks ?? 0)),
            _trend_num: k1.map((p) => Number(p.numerator ?? 0)),
            _trend_den: k1.map((p) => Number(p.denominator ?? 0)),
          },
        ],
      },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    );
    expect(out["trends"]?.map((r) => r["project_bucket"])).toEqual([
      "k1-repo",
      "steady-repo",
    ]);
    expect(out["trends"]?.[0]?.["trend_state"]).toBe("worsening_emerging");
    expect(out["trends"]?.[1]?.["trend_state"]).toBe("persistent_flat");
    expect(out["trends"]?.[0]).not.toHaveProperty("_trend_dates");
    expect(out["theme_health"]?.[0]?.["trend_state"]).toBe(
      "worsening_emerging",
    );
    expect(out["theme_health"]?.[0]).not.toHaveProperty("_trend_dates");
  });

  test("R2-T3-K1: sparse task-subset rates exclude den=0 days and clamp tasks to den (560 tasks / 14 labelled -> insufficient_history)", () => {
    const originMs = Date.parse("2026-08-01T00:00:00.000Z");
    const dates = Array.from({ length: 56 }, (_, i) =>
      new Date(originMs + i * DAY_MS).toISOString().slice(0, 10),
    );
    const dayTasks = Array.from({ length: 56 }, () => 10);
    // 7 labelled prior days (1/1) + 7 labelled recent days (0/1) = 14 labelled follow-ups across 560 total tasks.
    const dens = dates.map((_, i) => (i < 7 || i >= 49 ? 1 : 0));
    const nums = dates.map((_, i) => (i < 7 ? 1 : 0));
    const sparseFrictionRow = {
      view: "friction",
      theme_id: "TH-07",
      metric: "assistant_correction_rate",
      den_unit: "labelled prompts",
      tasks: 560,
      recent_tasks: 140,
      prior_tasks: 420,
      active_days: 56,
      recent_active_days: 14,
      prior_active_days: 42,
      trend_state: "insufficient_history",
      _trend_dates: dates,
      _trend_tasks: dayTasks,
      _trend_num: nums,
      _trend_den: dens,
    };

    const frictionRow = applyTrendClassificationToViewData(
      "friction",
      { trend: [{ ...sparseFrictionRow }] },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    )["trend"]![0]!;
    expect(frictionRow).toMatchObject({
      trend_state: "insufficient_history",
      active_days: 14,
      tasks: 14,
      recent_active_days: 7,
      prior_active_days: 7,
    });

    const healthRow = applyTrendClassificationToViewData(
      "overview",
      { trends: [], theme_health: [{ ...sparseFrictionRow }] },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    )["theme_health"]![0]!;
    expect(healthRow).toMatchObject({
      trend_state: "insufficient_history",
      active_days: 14,
      tasks: 14,
    });

    // Call-denominated rates (tools) filter den=0 days and drop zero-den days' tasks to match active_days and CLI.
    const toolsRow = applyTrendClassificationToViewData(
      "tools",
      {
        trend: [
          {
            ...sparseFrictionRow,
            view: "tools",
            theme_id: "TH-03",
            metric: "tool_failure_rate",
            den_unit: "tool calls",
          },
        ],
      },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    )["trend"]![0]!;
    expect(toolsRow).toMatchObject({
      active_days: 14,
      tasks: 140,
    });
  });

  test("active-day windows keep the SQL assignment when zero-denominator days are dropped", () => {
    const originMs = Date.parse("2026-08-01T00:00:00.000Z");
    const dates = Array.from({ length: 56 }, (_, i) =>
      new Date(originMs + i * DAY_MS).toISOString().slice(0, 10),
    );
    const dayPairs: [number, number][] = [
      ...Array.from({ length: 35 }, (): [number, number] => [10, 50]),
      ...Array.from({ length: 7 }, (): [number, number] => [25, 50]),
      ...Array.from({ length: 14 }, (_, i): [number, number] =>
        i % 2 === 0 ? [0, 0] : [10, 50],
      ),
    ];
    const row = applyTrendClassificationToViewData(
      "tools",
      {
        trend: [
          {
            view: "tools",
            theme_id: "TH-03",
            metric: "tool_failure_rate",
            tasks: 2800,
            active_days: 56,
            recent_active_days: 14,
            prior_active_days: 42,
            trend_state: "insufficient_history",
            _trend_dates: dates,
            _trend_tasks: dates.map(() => 50),
            _trend_num: dayPairs.map(([num]) => num),
            _trend_den: dayPairs.map(([, den]) => den),
          },
        ],
      },
      "active",
      "2026-09-26T00:00:00.000Z",
    )["trend"]![0]!;
    expect(row).toMatchObject({
      recent_active_days: 7,
      prior_active_days: 42,
      trend_state: "persistent_flat",
    });
  });

  test("token-share series use weighted-ratio intervals, not binomial counts over tokens", () => {
    const originMs = Date.parse("2026-08-01T00:00:00.000Z");
    const dates = Array.from({ length: 56 }, (_, i) =>
      new Date(originMs + i * DAY_MS).toISOString().slice(0, 10),
    );
    const dailyShare = [0.04, 0.16, 0.07, 0.13, 0.1, 0.05, 0.15];
    const dens = dates.map((_, i) => 2_000_000 + (i % 5) * 250_000);
    const nums = dens.map((den, i) =>
      Math.round(den * dailyShare[i % 7]! * (i >= 42 ? 0.88 : 1)),
    );
    const tokenRow = {
      view: "cost",
      theme_id: "TH-09",
      metric: "errored_token_share",
      den_unit: "tokens",
      tasks: 2240,
      active_days: 56,
      trend_state: "insufficient_history",
      _trend_dates: dates,
      _trend_tasks: dates.map(() => 40),
      _trend_num: nums,
      _trend_den: dens,
    };
    const costRow = applyTrendClassificationToViewData(
      "cost",
      { trend: [{ ...tokenRow }] },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    )["trend"]![0]!;
    expect(costRow["trend_state"]).toBe("persistent_flat");
    const healthRow = applyTrendClassificationToViewData(
      "overview",
      { trends: [], theme_health: [{ ...tokenRow }] },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    )["theme_health"]![0]!;
    expect(healthRow["trend_state"]).toBe("persistent_flat");
  });

  test("delegated-error gate classifies sparse delegated cohorts through AE-19 instead of raw percentages", () => {
    const originMs = Date.parse("2026-08-01T00:00:00.000Z");
    const dates = Array.from({ length: 56 }, (_, i) =>
      new Date(originMs + i * DAY_MS).toISOString().slice(0, 10),
    );
    const row = applyTrendClassificationToViewData(
      "models",
      {
        trend: [
          {
            view: "models",
            theme_id: "TH-04",
            metric: "errored_task_rate",
            tasks: 2800,
            recent_delegated_error_rate: 100,
            prior_delegated_error_rate: 0,
            trend_state: "insufficient_history",
            _trend_dates: dates,
            _trend_tasks: dates.map(() => 50),
            _trend_num: dates.map(() => 5),
            _trend_den: dates.map(() => 50),
            _trend_delegated_error_rate_num: dates.map((_, i) =>
              i === 50 ? 1 : 0,
            ),
            _trend_delegated_error_rate_den: dates.map((_, i) =>
              i === 10 || i === 50 ? 1 : 0,
            ),
          },
        ],
      },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    )["trend"]![0]!;
    expect(row["trend_state"]).toBe("persistent_flat");
    expect(row["delegated_error_rate_trend_state"]).toBe(
      "insufficient_history",
    );
    expect(row).not.toHaveProperty("_trend_delegated_error_rate_num");
  });

  test("#7: insufficient_history overview trends null out one-sided failure rates and TH-03 explicit calls are not task-clamped", () => {
    const originMs = Date.parse("2026-09-12T00:00:00.000Z");
    const dates = Array.from({ length: 5 }, (_, i) =>
      new Date(originMs + i * DAY_MS).toISOString().slice(0, 10),
    );
    const out = applyTrendClassificationToViewData(
      "overview",
      {
        trends: [
          {
            project_bucket: "agent-rails",
            bucket_class: "code_repo",
            tasks: 12,
            recent_tasks: 12,
            prior_tasks: 0,
            active_days: 5,
            recent_failure_rate: 3.6,
            prior_failure_rate: null,
            rate_ratio: null,
            trend_state: "insufficient_history",
            _trend_dates: dates,
            _trend_tasks: [3, 2, 3, 2, 2],
            _trend_num: [1, 0, 1, 0, 0],
            _trend_den: [10, 10, 15, 10, 10],
          },
        ],
        theme_health: [
          {
            view: "tools",
            theme_id: "TH-03",
            metric: "tool_failure_rate",
            den_unit: "explicit calls",
            tasks: 2800,
            active_days: 56,
            trend_state: "insufficient_history",
            _trend_dates: Array.from({ length: 56 }, (_, i) =>
              new Date(Date.parse("2026-08-01T00:00:00.000Z") + i * DAY_MS)
                .toISOString()
                .slice(0, 10),
            ),
            _trend_tasks: Array.from({ length: 56 }, () => 50),
            _trend_num: Array.from({ length: 56 }, () => 1),
            _trend_den: Array.from({ length: 56 }, () => 5),
          },
        ],
      },
      "calendar",
      "2026-09-26T00:00:00.000Z",
    );
    expect(out["trends"]?.[0]).toMatchObject({
      trend_state: "insufficient_history",
      recent_failure_rate: null,
      prior_failure_rate: null,
      rate_ratio: null,
    });
    expect(out["theme_health"]?.[0]).toMatchObject({
      theme_id: "TH-03",
      tasks: 2800,
    });
  });

  test("classifyTrend preserves safety-only days where tasks=0 but denominator>0", () => {
    const pts = [
      { date: "2026-11-10", tasks: 5, numerator: 0, denominator: 50 },
      { date: "2026-12-01", tasks: 5, numerator: 1, denominator: 50 },
      { date: "2026-12-03", tasks: 0, numerator: 2, denominator: 2 },
    ];
    const cal = classifyTrend(pts, {
      windowMode: "calendar",
      asOf: "2026-12-03",
    });
    expect(cal.active_days).toBe(3);
    expect(cal.recent_rate).toBeCloseTo(3 / 52, 5);

    const active = classifyTrend(pts, {
      windowMode: "active_days",
      recentDays: 2,
      priorDays: 1,
      asOf: "2026-12-03",
    });
    expect(active.active_days).toBe(3);
    expect(active.recent_rate).toBeCloseTo(3 / 52, 5);
  });
});
