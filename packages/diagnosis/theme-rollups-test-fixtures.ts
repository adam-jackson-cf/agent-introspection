/**
 * Test fixtures and Python parity oracle script for `theme-rollups`.
 */

export const ROLLUP_FIXTURES: readonly Record<string, unknown>[] = [
  {
    date: "2026-09-20",
    project_bucket: "repo:a",
    model: "m1",
    harness: "claude-code",
    effort: "low",
    tasks: 12,
    abandoned_red_verify_tasks: 2,
    tool_calls: 40,
    failed_tool_calls: 4,
    explicit_outcome_calls: 40,
    errored_tasks: 1,
    cost_usd: 10,
    errored_cost_usd: 1,
    input_tokens: 1000,
    output_tokens: 200,
    errored_tokens: 100,
    v2_followup_labelled_tasks: 10,
    v2_assistant_correction_next_tasks: 2,
  },
  {
    date: "2026-10-05",
    project_bucket: "repo:a",
    model: "m2",
    harness: "claude-code",
    effort: "high",
    tasks: 15,
    abandoned_red_verify_tasks: 1,
    tool_calls: 50,
    failed_tool_calls: 2,
    explicit_outcome_calls: 50,
    errored_tasks: 1,
    cost_usd: 12,
    errored_cost_usd: 0.5,
    input_tokens: 1200,
    output_tokens: 300,
    errored_tokens: 50,
    corrected_next_den: 12,
    assistant_correction_next_tasks: 1,
  },
  {
    date: "2026-10-06",
    project_bucket: "repo:a",
    model: "m2",
    harness: "claude-code",
    effort: "high",
    tasks: 14,
    abandoned_red_verify_tasks: 0,
    tool_calls: 45,
    failed_tool_calls: 1,
    explicit_outcome_calls: 45,
    errored_tasks: 0,
    cost_usd: 9,
    errored_cost_usd: 0,
    input_tokens: 900,
    output_tokens: 200,
    errored_tokens: 0,
  },
  {
    date: "2026-10-06",
    project_bucket: "repo:b",
    model: "m1",
    harness: "codex",
    effort: "high",
    tasks: 12,
    errored_tasks: 4,
    tool_calls: 30,
    failed_tool_calls: 9,
    explicit_outcome_calls: 30,
    cost_usd: 8,
    errored_cost_usd: 3,
    input_tokens: 800,
    output_tokens: 100,
    errored_tokens: 300,
  },
];

export const SAFETY_DAILY_FIXTURES: readonly Record<string, unknown>[] = [
  { date: "2026-10-05", project_bucket: "repo:a", th13_affected_calls: 2 },
  { date: "2026-10-06", project_bucket: "repo:b", th13_affected_calls: 5 },
];

export const PY_ROLLUPS_SCRIPT = `
import datetime as dt, json, sys
from agent_introspection.diagnosis import theme_queries as tq, theme_rollups as tr
from agent_introspection.facts import store as facts
d = json.load(sys.stdin)
today = obs = dt.date(2026, 10, 10)
sp_s, sp_l = tq._ThemeFilterSpec(days=14), tq._ThemeFilterSpec(days=120)
ok_run = lambda sql: "\\n".join(json.dumps(r) for r in d["rollups"])
def err_run(sql):
    raise facts.FactsError("offline")
print(json.dumps({
    "exceeds": [
        tr._range_exceeds_snapshot_window(sp_s, obs, today=today),
        tr._range_exceeds_snapshot_window(sp_l, obs, today=today),
    ],
    "uses": [
        tr._uses_longitudinal_rollups(sp_s, obs, today=today),
        tr._uses_longitudinal_rollups(tq._ThemeFilterSpec(days=90), obs, today=today),
        tr._uses_longitudinal_rollups(tq._ThemeFilterSpec(days=90), obs, window_mode="active_days", today=today),
    ],
    "loaded": tr._theme_rollup_rows(ok_run, sp_s, ""),
    "hyg_warn": tr._theme_rollup_rows(ok_run, tq._ThemeFilterSpec(days=14, hygiene="structural_clean"), ""),
    "err_warn": tr._theme_rollup_rows(err_run, sp_s, ""),
    "filtered": tr._filter_rollups_to_requested_window(d["rollups"], sp_s, obs),
    "series_unified": tr._daily_series_from_rollups("repo:a", d["rollups"][:3], d["safety"]),
    "series_legacy": tr._daily_series_from_rollups("unattributed", d["rollups"][:3], [{"date": "2026-10-05", "compromise_secret_exposures": 2}]),
    "merged_bucket": tr._merge_bucket_days(d["rollups"][:3], d["safety"][:1], unified=True),
    "regimes": tr._telemetry_share_regime_markers([], d["rollups"][:3]),
    "merged_markers": tr._merge_regime_markers(
        [{"date": "2026-10-05", "kind": "model_shift", "label": "m1 -> m2"}],
        [{"date": "2026-10-05", "kind": "model_shift", "label": "m1 -> m2"}, {"date": "2026-09-25", "kind": "ci", "label": "add ci"}],
    ),
    "health_cal": tr.compute_portfolio_theme_health(d["rollups"], safety_daily_rows=d["safety"], as_of=obs, window_mode="calendar"),
    "health_act": tr.compute_portfolio_theme_health(d["rollups"], safety_daily_rows=d["safety"], as_of=obs, window_mode="active_days"),
    "health_unavail": tr.compute_portfolio_theme_health(d["rollups"], safety_daily_available=False, as_of=obs),
}))
`;
