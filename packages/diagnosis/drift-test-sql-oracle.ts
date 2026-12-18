/**
 * Byte-for-byte SQL parity bundle and Python oracle script for diagnosis SQL builders.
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

export const PY_SQL_ORACLE = `
import json
from agent_introspection.diagnosis import attribution_guard, drift_sql, filters, session, summary, theme_queries
fs = filters._FilterSpec(days=30, harness="codex", bucket="agent-introspection", bucket_class="code_generation", include_unattributed=True, model="gpt-5", database="introspection")
ds = filters._DriftSpec(database="introspection", baseline_days=45, recent_days=14, harness="claude_code", bucket_class="code_repo", by_effort=True)
bounds = session._SessionBounds(found=True, min_ts="2026-01-01 00:00:00", max_ts="2026-01-01 02:00:00")
scope = session._SessionScope(db="introspection", h_lit="'claude_code'", s_lit="'sess-1'", use_live=True, ts_prefix=session._ts_bounds_prefix(bounds))
page = session.SafetyPage(limit=25, offset=10, family="secret_exposure", tier="compromise")
cap = []
def rec(s):
    cap.append(s)
    return ""
session._session_tasks(rec, scope)
session._session_tool_calls(rec, scope, [{"task_id": "t1"}])
session._session_usage_rows(rec, scope)
session._session_user_signals(rec, scope)
session._session_safety_summary(rec, "introspection", "'claude_code'", "'sess-1'")
session._session_safety_events(rec, "introspection", "'claude_code'", "'sess-1'", page)
summary._summary_error_categories(rec, "introspection", fs)
summary._summary_cost_snapshot_breakdowns(rec, fs)
tspec = theme_queries._ThemeFilterSpec(days=56, database=fs.database, harness=fs.harness, hygiene=filters._default_hygiene(bucket=fs.bucket, bucket_class=fs.bucket_class, include_unattributed=fs.include_unattributed, include_all_classes=fs.include_all_classes), bucket_class=fs.bucket_class, include_unattributed=fs.include_unattributed)
print(json.dumps({
    "rollup_where": filters._rollup_where(fs, alias="r."), "task_where": filters._task_where(fs, structural_clean=True),
    "tool_where": filters._tool_where(fs), "model_call_where": filters._model_call_where(14, harness="codex", model="gpt-5", database="introspection"),
    "attr_sql": attribution_guard._attribution_sql("introspection", 14, "codex"),
    "drift_strata": drift_sql._drift_task_strata_sql(ds), "drift_calls": drift_sql._drift_calls_sql(ds),
    "drift_daily_tasks": drift_sql._drift_daily_tasks_sql(ds), "drift_daily_calls": drift_sql._drift_daily_calls_sql(ds),
    "drift_mv": drift_sql._drift_multivariate_tasks_sql(ds), "drift_hook": drift_sql._drift_stop_hook_sql(ds),
    "sess_pre": session._session_pre_horizon_sql("introspection", "'claude_code'", "'sess-1'"),
    "sess_bounds": session._session_bounds_sql("introspection", "'claude_code'", "'sess-1'"),
    "sess_tasks": cap[0], "sess_tools": cap[1], "sess_usage": cap[2], "sess_signals": cap[3],
    "sess_safety_sum": cap[4], "sess_safety_ev": cap[5],
    "sum_overview": summary._summary_overview_sql(fs), "sum_harnesses": summary._summary_harnesses_sql(fs),
    "sum_buckets": summary._summary_buckets_sql(fs), "sum_daily": summary._summary_bucket_daily_sql(fs),
    "sum_err": cap[6], "sum_drivers": cap[7], "sum_work_types": cap[8],
    "sum_safety_cal": theme_queries._theme_safety_daily_sql(tspec, fs.bucket, lookback_days=56, unbounded_lookback=False),
    "sum_safety_act": theme_queries._theme_safety_daily_sql(tspec, fs.bucket, lookback_days=56, unbounded_lookback=True),
}))
`;
