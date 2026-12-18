/**
 * Unit and pipeline tests for `theme-drift`, `theme-queries`, `theme-audits`,
 * `theme-extracts`, and `theme-rollups`.
 */

import { describe, expect, test } from "bun:test";

import { FactsError } from "../core/clickhouse";
import * as ta from "./theme-audits";
import * as td from "./theme-drift";
import * as te from "./theme-extracts";
import {
  DRIFT_PROBE_FIXTURES,
  buildDriftTasks,
  buildExtractFixture,
} from "./theme-extracts-test-fixtures";
import * as tq from "./theme-queries";
import {
  SQL_PARITY_BUCKETS,
  SQL_PARITY_SPECS,
  buildLoaderFixture,
  jsonLines,
  queueRunner,
} from "./theme-queries-test-fixtures";
import * as tr from "./theme-rollups";
import {
  ROLLUP_FIXTURES,
  SAFETY_DAILY_FIXTURES,
} from "./theme-rollups-test-fixtures";

describe("theme-drift", () => {
  test("detects calendar & active_days drift, probes, and status resolution", () => {
    const tasks = buildDriftTasks();
    const probes = DRIFT_PROBE_FIXTURES;
    const cal = td.computeBucketDriftStatus(tasks, {
      windowsMeta: { window_mode: "calendar", recent_days: 14, prior_days: 30 },
      observationDate: "2026-10-10",
      probeRows: probes,
    });
    const act = td.computeBucketDriftStatus(tasks, {
      windowsMeta: {
        window_mode: "active_days",
        recent_days: 10,
        prior_days: 20,
      },
      observationDate: "2026-10-10",
      probeRows: probes,
    });
    const reg = td.resolveDriftOverallStatus(
      [],
      td.summarizeBucketProbes(tasks, probes),
    );
    const timeout = td.resolveDriftOverallStatus(
      [],
      td.summarizeBucketProbes(tasks, [{ ...probes[0], completed_runs: 0 }]),
    );
    expect(typeof cal.status).toBe("string");
    expect(typeof act.status).toBe("string");
    expect(reg).toBe("probe_regression");
    expect(timeout).toBe("insufficient_data");
  });
});

describe("theme-queries & theme-audits SQL and mocked loaders", () => {
  test("all SQL builders in theme-queries, theme-audits, and theme-rollups render deterministically", () => {
    const cursor = ["2026-09-10 00:00:00", "t1", "claude-code", "s1"] as const;
    const lb = { lookbackDays: 56, unboundedLookback: false };
    const unb = { lookbackDays: null, unboundedLookback: true };
    const tsOut = SQL_PARITY_SPECS.map((sp, i) => {
      const b = SQL_PARITY_BUCKETS[i]!;
      return {
        tasks: tq.themeTasksSql(sp, b, 500, cursor),
        tools: tq.themeToolsSql(sp, b),
        outcomes: tq.themeTaskToolOutcomesSql(sp, b),
        clusters: tq.themeErrorClustersSql(sp, b),
        safety_ev: tq.themeSafetyEventsSql(sp, b, {
          limit: 100,
          offset: 50,
          useLive: false,
        }),
        safety_ev_live: tq.themeSafetyEventsSql(sp, b, {
          limit: 100,
          offset: 0,
          useLive: true,
        }),
        safety_daily: tq.themeSafetyDailySql(sp, b, lb),
        safety_daily_unb: tq.themeSafetyDailySql(sp, b, unb),
        sidecar: tq.themeSidecarJudgesSql(sp, b),
        probe_runs: ta.probeRunsSql(sp, 14),
        rollups: tr.themeRollupRowsSql(sp, b, lb),
        rollups_unb: tr.themeRollupRowsSql(sp, b, unb),
      };
    });
    expect(tsOut).toHaveLength(3);
    for (const bundle of tsOut) {
      for (const sql of Object.values(bundle)) {
        expect(sql.length).toBeGreaterThan(20);
      }
    }
    expect(tsOut[1]!.tasks).toContain("custom_db.");
    expect(tsOut[1]!.safety_ev).toContain("OFFSET 50");
    expect(tsOut[1]!.safety_ev_live).toContain("safety_events");
    expect(tsOut[0]!.rollups).toContain("INTERVAL 55 DAY");
    expect(tsOut[0]!.rollups_unb).not.toContain("INTERVAL 55 DAY");
    expect(() => tq.hygieneClause({ days: 14, hygiene: "bogus" })).toThrow(
      RangeError,
    );
  });

  test("mocked SQL loaders in theme-queries & theme-audits paginate, redact errors, and compute audits", async () => {
    const spec: tq.ThemeFilterSpec = {
      days: 14,
      hygiene: "clean_interactive",
      safetyTier: "compromise",
      excludePii: true,
    };
    const f = buildLoaderFixture();
    const q = queueRunner;
    const taskRows = await tq.themeTaskRows(q(f.task_pages), spec, "", 2);
    await tq.attachTaskToolOutcomes(q([f.outcome_rows]), spec, taskRows, "");
    const capturedAuditSql: string[] = [];
    let auditIdx = 0;
    const audit = await ta.themeTelemetryAudit(
      async (sql) => {
        capturedAuditSql.push(sql);
        return f.audit_pages[auditIdx++] ?? "";
      },
      spec,
      "repo:a",
    );
    const errBoom = new FactsError("boom /Users/alice/x");
    const errTo = new FactsError("timeout");
    const scSpec: tq.ThemeFilterSpec = {
      days: 14,
      hygiene: "structural_clean",
    };
    const sevTrunc = await tq.themeSafetyEvents(q(f.safety_pages), spec, "", {
      pageSize: 2,
      maxPages: 2,
    });
    const sevLiveSc = await tq.themeSafetyEvents(q([]), scSpec, "", {
      useLive: true,
    });
    const sevErr = await tq.themeSafetyEvents(q([errBoom]), spec, "");
    const sdOk = await tq.themeSafetyDaily(q([f.daily_rows]), spec, "");
    const sdErr = await tq.themeSafetyDaily(q([errTo]), spec, "");
    const errCl = await tq.themeErrorClusters(q([f.cluster_rows]), spec, "");
    const sjOk = await tq.themeSidecarJudges(q([f.sidecar_rows]), spec, "");
    const ilOk = await tq.themeInstructionLoads(q([f.il_rows]), spec, "repo:a");
    const heOk = await tq.themeHookExecutions(q([f.he_rows]), spec, "repo:a");
    const probes = await ta.themeProbeRuns(
      queueRunner([f.probe_rows]),
      spec,
      14,
    );
    const lv = await ta.labelerVersionRegimeMarkers(
      queueRunner([f.lv_rows]),
      spec,
      "repo:a",
    );
    expect(capturedAuditSql).toEqual([
      ta.themeTelemetryAuditSql(spec, "repo:a"),
      ta.auditToolCompletenessSql(spec, "repo:a"),
      ta.auditHookOtelParitySql(spec, "repo:a"),
    ]);
    expect(taskRows).toHaveLength(3);
    expect(taskRows[0]?.["env_failure_calls"]).toBe(2);
    expect(sevTrunc[1].some((c) => c.code === "safety_events_truncated")).toBe(
      true,
    );
    expect(sevLiveSc[1].length).toBeGreaterThan(0);
    expect(sevErr[1].length).toBeGreaterThan(0);
    expect(JSON.stringify(sevErr[1])).not.toContain("/Users/alice");
    expect(sdOk[0]["repo:a"]?.length).toBe(1);
    expect(sdErr[1].length).toBeGreaterThan(0);
    expect(errCl["repo:a"]?.length).toBeGreaterThan(0);
    expect(sjOk[0]["repo:a"]?.length).toBe(1);
    expect(ilOk["repo:a"]?.length).toBe(1);
    expect(heOk["repo:a"]?.length).toBe(1);
    expect(audit["repo:a"]).toBeDefined();
    expect(probes).toHaveLength(1);
    expect(lv["repo:a"]?.length).toBeGreaterThan(0);
  });
});

describe("theme-extracts & theme-rollups", () => {
  test("extract normalizers, observation-date cutoffs, bridges, and Jev candidates work deterministically", () => {
    const extract = buildExtractFixture();
    const [idx, allEx] = te.indexExtractInputs(extract, {
      "repo:app": extract,
    });
    const none = te.extractFieldsForBucket(null);
    const full = te.extractFieldsForBucket(extract, null);
    const cut = te.extractFieldsForBucket(extract, "2026-10-12");
    expect(none[0]).toEqual({});
    expect(Object.keys(full[0]).length).toBeGreaterThan(0);
    expect(cut[1].length).toBeLessThan(full[1].length);
    expect(
      te.collectHookEvents(allEx, "repo:app", "2026-10-12").length,
    ).toBeGreaterThan(0);
    expect(te.collectHookEvents(allEx, "repo:other", "2026-10-12")).toEqual([
      {
        blocked: false,
        cancelled: true,
        latency_ms: null,
        source: "agent_rails:Pre",
        triggered: true,
      },
    ]);
    expect(Array.from(te.extractBridgeBuckets(extract)).sort()).toEqual([
      "repo:other",
    ]);
    expect(Object.keys(idx).sort()).toEqual(["repo:app"]);
    expect(allEx.length).toBe(1);
    expect(
      te.faultTelemetryAvailable({
        fault_linkage: { summary: { fault_evidence: "git_only" } },
      }),
    ).toBe(false);
  });

  test("rollup windows, loader, daily series, regime shifts, and portfolio health work deterministically", async () => {
    const spS: tq.ThemeFilterSpec = { days: 14 };
    expect([
      tr.rangeExceedsSnapshotWindow(spS, "2026-10-10", { today: "2026-10-10" }),
      tr.rangeExceedsSnapshotWindow({ days: 120 }, "2026-10-10", {
        today: "2026-10-10",
      }),
    ]).toEqual([false, true]);
    expect([
      tr.usesLongitudinalRollups(spS, "2026-10-10", { today: "2026-10-10" }),
      tr.usesLongitudinalRollups({ days: 90 }, "2026-10-10", {
        today: "2026-10-10",
      }),
      tr.usesLongitudinalRollups({ days: 90 }, "2026-10-10", {
        windowMode: "active_days",
        today: "2026-10-10",
      }),
    ]).toEqual([true, false, true]);
    const loaded = await tr.themeRollupRows(
      queueRunner([jsonLines(ROLLUP_FIXTURES)]),
      spS,
      "",
    );
    const hygWarn = await tr.themeRollupRows(
      queueRunner([jsonLines(ROLLUP_FIXTURES)]),
      { days: 14, hygiene: "structural_clean" },
      "",
    );
    const errWarn = await tr.themeRollupRows(
      queueRunner([new FactsError("offline")]),
      spS,
      "",
    );
    expect(Object.keys(loaded[0]).length).toBeGreaterThan(0);
    expect(hygWarn[1].length).toBeGreaterThan(0);
    expect(errWarn[1].length).toBeGreaterThan(0);
    expect(
      tr.filterRollupsToRequestedWindow(ROLLUP_FIXTURES, spS, "2026-10-10")
        .length,
    ).toBeGreaterThan(0);
    expect(
      Object.keys(
        tr.dailySeriesFromRollups(
          "repo:a",
          ROLLUP_FIXTURES.slice(0, 3),
          SAFETY_DAILY_FIXTURES,
        ),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      Object.keys(
        tr.dailySeriesFromRollups("unattributed", ROLLUP_FIXTURES.slice(0, 3), [
          { date: "2026-10-05", compromise_secret_exposures: 2 },
        ]),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      Number(
        tr.mergeBucketDays(
          ROLLUP_FIXTURES.slice(0, 3),
          SAFETY_DAILY_FIXTURES.slice(0, 1),
          true,
        )["tasks"],
      ),
    ).toBeGreaterThan(0);
    expect(
      Array.isArray(
        tr.telemetryShareRegimeMarkers([], ROLLUP_FIXTURES.slice(0, 3)),
      ),
    ).toBe(true);
    expect(
      tr.mergeRegimeMarkers(
        [{ date: "2026-10-05", kind: "model_shift", label: "m1 -> m2" }],
        [
          { date: "2026-10-05", kind: "model_shift", label: "m1 -> m2" },
          { date: "2026-09-25", kind: "ci", label: "add ci" },
        ],
      ),
    ).toHaveLength(2);
    const healthCal = tr.computePortfolioThemeHealth(ROLLUP_FIXTURES, {
      safetyDailyRows: SAFETY_DAILY_FIXTURES,
      asOf: "2026-10-10",
      windowMode: "calendar",
    });
    const healthAct = tr.computePortfolioThemeHealth(ROLLUP_FIXTURES, {
      safetyDailyRows: SAFETY_DAILY_FIXTURES,
      asOf: "2026-10-10",
      windowMode: "active_days",
    });
    const healthUnavail = tr.computePortfolioThemeHealth(ROLLUP_FIXTURES, {
      safetyDailyAvailable: false,
      asOf: "2026-10-10",
    });
    expect(healthCal).toHaveLength(12);
    expect(healthAct).toHaveLength(12);
    expect(
      healthUnavail.find((h) => h["theme_id"] === "TH-13")?.["status"],
    ).toBe("unavailable");
  });
});
