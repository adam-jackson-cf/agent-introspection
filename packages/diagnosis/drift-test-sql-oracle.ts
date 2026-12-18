/**
 * Deterministic SQL builder bundle for diagnosis SQL tests.
 */

import * as attrGuard from "./attribution-guard";
import * as driftSql from "./drift-sql";
import * as filters from "./filters";
import { SafetyPage } from "./session";
import * as sessionHorizon from "./session-horizon";
import * as sessionSafety from "./session-safety";
import * as sessionSql from "./session-sql";
import * as summarySafety from "./summary-safety-daily";
import * as summarySql from "./summary-sql";

export function collectTsSqlBundle(): Record<string, string> {
  const filterSpec: filters.FilterSpec = {
    days: 30,
    harness: "codex",
    bucket: "agent-introspection",
    bucketClass: "code_generation",
    includeUnattributed: true,
    model: "gpt-5",
    database: "introspection",
  };
  const driftCfg: filters.DriftSpec = {
    database: "introspection",
    baselineDays: 45,
    recentDays: 14,
    harness: "claude_code",
    bucketClass: "code_repo",
    byEffort: true,
  };
  const scope: sessionHorizon.SessionScope = {
    db: "introspection",
    hLit: "'claude_code'",
    sLit: "'sess-1'",
    useLive: true,
    tsPrefix: sessionHorizon.tsBoundsPrefix({
      found: true,
      minTs: "2026-01-01 00:00:00",
      maxTs: "2026-01-01 02:00:00",
    }),
  };
  const page = new SafetyPage({
    limit: 25,
    offset: 10,
    family: "secret_exposure",
    tier: "compromise",
  });
  return {
    rollup_where: filters.rollupWhere(filterSpec, { alias: "r." }),
    task_where: filters.taskWhere(filterSpec, { structuralClean: true }),
    tool_where: filters.toolWhere(filterSpec),
    model_call_where: filters.modelCallWhere({
      days: 14,
      harness: "codex",
      model: "gpt-5",
      database: "introspection",
    }),
    attr_sql: attrGuard.attributionSql("introspection", 14, "codex"),
    drift_strata: driftSql.driftTaskStrataSql(driftCfg),
    drift_calls: driftSql.driftCallsSql(driftCfg),
    drift_daily_tasks: driftSql.driftDailyTasksSql(driftCfg),
    drift_daily_calls: driftSql.driftDailyCallsSql(driftCfg),
    drift_mv: driftSql.driftMultivariateTasksSql(driftCfg),
    drift_hook: driftSql.driftStopHookSql(driftCfg),
    sess_pre: sessionHorizon.sessionPreHorizonSql(
      "introspection",
      "'claude_code'",
      "'sess-1'",
    ),
    sess_bounds: sessionHorizon.sessionBoundsSql(
      "introspection",
      "'claude_code'",
      "'sess-1'",
    ),
    sess_tasks: sessionSql.sessionTasksSql(scope),
    sess_tools: sessionSql.sessionToolCallsSql(scope, [{ task_id: "t1" }]),
    sess_usage: sessionSql.sessionUsageRowsSql(scope),
    sess_signals: sessionSql.sessionUserSignalsSql(scope),
    sess_safety_sum: sessionSafety.sessionSafetySummarySql(
      "introspection",
      "'claude_code'",
      "'sess-1'",
    ),
    sess_safety_ev: sessionSafety.sessionSafetyEventsSql(
      "introspection",
      "'claude_code'",
      "'sess-1'",
      page,
    ),
    sum_overview: summarySql.summaryOverviewSql(filterSpec),
    sum_harnesses: summarySql.summaryHarnessesSql(filterSpec),
    sum_buckets: summarySql.summaryBucketsSql(filterSpec),
    sum_daily: summarySql.summaryBucketDailySql(filterSpec),
    sum_err: summarySql.summaryErrorCategoriesSql("introspection", filterSpec),
    sum_drivers: summarySql.summaryCostDriversSql(filterSpec),
    sum_work_types: summarySql.summaryWorkTypesSql(filterSpec),
    sum_safety_cal: summarySafety.summarySafetyDailySql(filterSpec, "calendar"),
    sum_safety_act: summarySafety.summarySafetyDailySql(
      filterSpec,
      "active_days",
    ),
  };
}
