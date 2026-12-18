/**
 * Comprehensive Python parity tests for `theme-drift`, `theme-queries`,
 * `theme-audits`, `theme-extracts`, and `theme-rollups` against `.venv/bin/python`.
 */

import { describe, expect, test } from "bun:test";

import { FactsError } from "../core/clickhouse";
import * as ta from "./theme-audits";
import * as td from "./theme-drift";
import * as te from "./theme-extracts";
import {
  DRIFT_PROBE_FIXTURES,
  PY_DRIFT_SCRIPT,
  PY_EXTRACTS_SCRIPT,
  buildDriftTasks,
  buildExtractFixture,
} from "./theme-extracts-test-fixtures";
import * as tq from "./theme-queries";
import {
  PY_LOADERS_SCRIPT,
  PY_SQL_BUILDERS_SCRIPT,
  SQL_PARITY_BUCKETS,
  SQL_PARITY_SPECS,
  assertZeroDiffs,
  buildLoaderFixture,
  jsonLines,
  queueRunner,
  runPythonJson,
} from "./theme-queries-test-fixtures";
import * as tr from "./theme-rollups";
import {
  PY_ROLLUPS_SCRIPT,
  ROLLUP_FIXTURES,
  SAFETY_DAILY_FIXTURES,
} from "./theme-rollups-test-fixtures";

describe("theme-drift Python parity", () => {
  test("calendar & active_days drift detection, probes, and status resolution match Python", () => {
    const tasks = buildDriftTasks();
    const probes = DRIFT_PROBE_FIXTURES;
    const pyRes = runPythonJson(PY_DRIFT_SCRIPT, {
      tasks,
      probes,
      obs: "2026-10-10",
    });
    const tsRes = {
      cal: td.computeBucketDriftStatus(tasks, {
        windowsMeta: {
          window_mode: "calendar",
          recent_days: 14,
          prior_days: 30,
        },
        observationDate: "2026-10-10",
        probeRows: probes,
      }),
      act: td.computeBucketDriftStatus(tasks, {
        windowsMeta: {
          window_mode: "active_days",
          recent_days: 10,
          prior_days: 20,
        },
        observationDate: "2026-10-10",
        probeRows: probes,
      }),
      reg: td.resolveDriftOverallStatus(
        [],
        td.summarizeBucketProbes(tasks, probes),
      ),
      timeout: td.resolveDriftOverallStatus(
        [],
        td.summarizeBucketProbes(tasks, [{ ...probes[0], completed_runs: 0 }]),
      ),
    };
    expect(assertZeroDiffs(pyRes, tsRes, "theme-drift")).toBe(0);
  });
});

describe("theme-queries & theme-audits SQL and mocked runner parity", () => {
  test("all SQL builders in theme-queries, theme-audits, and theme-rollups match Python verbatim", () => {
    const pyOut = runPythonJson(PY_SQL_BUILDERS_SCRIPT, {
      specs: SQL_PARITY_SPECS.map((s, i) => ({
        ...s,
        bucket: SQL_PARITY_BUCKETS[i]!,
      })),
    });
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
    expect(assertZeroDiffs(pyOut, tsOut, "sql-builders")).toBe(0);
    expect(() => tq.hygieneClause({ days: 14, hygiene: "bogus" })).toThrow(
      RangeError,
    );
  });

  test("mocked SQL loaders in theme-queries & theme-audits match Python with 0 diffs", async () => {
    const spec: tq.ThemeFilterSpec = {
      days: 14,
      hygiene: "clean_interactive",
      safetyTier: "compromise",
      excludePii: true,
    };
    const f = buildLoaderFixture();
    const pyRes = runPythonJson(PY_LOADERS_SCRIPT, f);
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
    const tsRes = {
      task_rows: taskRows,
      sev_trunc: await tq.themeSafetyEvents(q(f.safety_pages), spec, "", {
        pageSize: 2,
        maxPages: 2,
      }),
      sev_live_sc: await tq.themeSafetyEvents(q([]), scSpec, "", {
        useLive: true,
      }),
      sev_err: await tq.themeSafetyEvents(q([errBoom]), spec, ""),
      sd_ok: await tq.themeSafetyDaily(q([f.daily_rows]), spec, ""),
      sd_err: await tq.themeSafetyDaily(q([errTo]), spec, ""),
      err_cl: await tq.themeErrorClusters(q([f.cluster_rows]), spec, ""),
      sj_ok: await tq.themeSidecarJudges(q([f.sidecar_rows]), spec, ""),
      il_ok: await tq.themeInstructionLoads(q([f.il_rows]), spec, "repo:a"),
      he_ok: await tq.themeHookExecutions(q([f.he_rows]), spec, "repo:a"),
      audit,
      probes: await ta.themeProbeRuns(queueRunner([f.probe_rows]), spec, 14),
      lv: await ta.labelerVersionRegimeMarkers(
        queueRunner([f.lv_rows]),
        spec,
        "repo:a",
      ),
      sqls: {
        il: tq.themeInstructionLoadsSql(spec, "repo:a"),
        he: tq.themeHookExecutionsSql(spec, "repo:a"),
        audit: [
          ta.themeTelemetryAuditSql(spec, "repo:a"),
          ta.auditToolCompletenessSql(spec, "repo:a"),
          ta.auditHookOtelParitySql(spec, "repo:a"),
        ],
        lv: ta.labelerVersionRegimeMarkersSql(spec, "repo:a"),
      },
    };
    expect(capturedAuditSql).toEqual(tsRes.sqls.audit);
    expect(assertZeroDiffs(pyRes, tsRes, "queries-and-audits-loaders")).toBe(0);
  });
});

describe("theme-extracts & theme-rollups Python parity", () => {
  test("extract normalizers, observation-date cutoffs, bridges, and Jev candidates match Python", () => {
    const extract = buildExtractFixture();
    const pyRes = runPythonJson(PY_EXTRACTS_SCRIPT, extract);
    const [idx, allEx] = te.indexExtractInputs(extract, {
      "repo:app": extract,
    });
    const tsRes = {
      none: te.extractFieldsForBucket(null),
      full: te.extractFieldsForBucket(extract, null),
      cut: te.extractFieldsForBucket(extract, "2026-10-12"),
      hooks_app: te.collectHookEvents(allEx, "repo:app", "2026-10-12"),
      hooks_other: te.collectHookEvents(allEx, "repo:other", "2026-10-12"),
      bridge_buckets: Array.from(te.extractBridgeBuckets(extract)).sort(),
      indexed_keys: Object.keys(idx).sort(),
      all_count: allEx.length,
      git_only: te.faultTelemetryAvailable({
        fault_linkage: { summary: { fault_evidence: "git_only" } },
      }),
    };
    expect(assertZeroDiffs(pyRes, tsRes, "theme-extracts")).toBe(0);
  });

  test("rollup windows, loader, daily series, regime shifts, and portfolio health match Python", async () => {
    const pyRes = runPythonJson(PY_ROLLUPS_SCRIPT, {
      rollups: ROLLUP_FIXTURES,
      safety: SAFETY_DAILY_FIXTURES,
    });
    const spS: tq.ThemeFilterSpec = { days: 14 };
    const tsRes = {
      exceeds: [
        tr.rangeExceedsSnapshotWindow(spS, "2026-10-10", {
          today: "2026-10-10",
        }),
        tr.rangeExceedsSnapshotWindow({ days: 120 }, "2026-10-10", {
          today: "2026-10-10",
        }),
      ],
      uses: [
        tr.usesLongitudinalRollups(spS, "2026-10-10", { today: "2026-10-10" }),
        tr.usesLongitudinalRollups({ days: 90 }, "2026-10-10", {
          today: "2026-10-10",
        }),
        tr.usesLongitudinalRollups({ days: 90 }, "2026-10-10", {
          windowMode: "active_days",
          today: "2026-10-10",
        }),
      ],
      loaded: await tr.themeRollupRows(
        queueRunner([jsonLines(ROLLUP_FIXTURES)]),
        spS,
        "",
      ),
      hyg_warn: await tr.themeRollupRows(
        queueRunner([jsonLines(ROLLUP_FIXTURES)]),
        { days: 14, hygiene: "structural_clean" },
        "",
      ),
      err_warn: await tr.themeRollupRows(
        queueRunner([new FactsError("offline")]),
        spS,
        "",
      ),
      filtered: tr.filterRollupsToRequestedWindow(
        ROLLUP_FIXTURES,
        spS,
        "2026-10-10",
      ),
      series_unified: tr.dailySeriesFromRollups(
        "repo:a",
        ROLLUP_FIXTURES.slice(0, 3),
        SAFETY_DAILY_FIXTURES,
      ),
      series_legacy: tr.dailySeriesFromRollups(
        "unattributed",
        ROLLUP_FIXTURES.slice(0, 3),
        [{ date: "2026-10-05", compromise_secret_exposures: 2 }],
      ),
      merged_bucket: tr.mergeBucketDays(
        ROLLUP_FIXTURES.slice(0, 3),
        SAFETY_DAILY_FIXTURES.slice(0, 1),
        true,
      ),
      regimes: tr.telemetryShareRegimeMarkers([], ROLLUP_FIXTURES.slice(0, 3)),
      merged_markers: tr.mergeRegimeMarkers(
        [{ date: "2026-10-05", kind: "model_shift", label: "m1 -> m2" }],
        [
          { date: "2026-10-05", kind: "model_shift", label: "m1 -> m2" },
          { date: "2026-09-25", kind: "ci", label: "add ci" },
        ],
      ),
      health_cal: tr.computePortfolioThemeHealth(ROLLUP_FIXTURES, {
        safetyDailyRows: SAFETY_DAILY_FIXTURES,
        asOf: "2026-10-10",
        windowMode: "calendar",
      }),
      health_act: tr.computePortfolioThemeHealth(ROLLUP_FIXTURES, {
        safetyDailyRows: SAFETY_DAILY_FIXTURES,
        asOf: "2026-10-10",
        windowMode: "active_days",
      }),
      health_unavail: tr.computePortfolioThemeHealth(ROLLUP_FIXTURES, {
        safetyDailyAvailable: false,
        asOf: "2026-10-10",
      }),
    };
    expect(assertZeroDiffs(pyRes, tsRes, "theme-rollups")).toBe(0);
  });
});
