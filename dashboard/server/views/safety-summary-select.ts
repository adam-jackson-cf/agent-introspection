const projectCols = (alias: string, cols: readonly string[]): string =>
  cols.map((col) => `    ${alias}.${col} AS ${col}`).join(",\n");

const WINDOW_COLS = [
  "secret_exposures",
  "all_secret_exposures",
  "fixture_warnings",
  "fixture_warning_secrets",
  "compromise_events",
  "pii_exposures",
  "tool_refusals",
  "sensitive_access",
  "total_events",
  "flagged_sessions",
  "secret_prompt_exposures",
  "secret_tool_io_exposures",
  "secret_otel_attr_exposures",
  "pii_prompt_exposures",
  "pii_tool_io_exposures",
  "prompt_exposures",
  "tool_io_exposures",
  "otel_attr_exposures",
  "policy_blocked",
  "approval_rejected",
  "sandbox_denied",
] as const;

const COMPARE_DEN_COLS = [
  "recent_14d_tasks",
  "recent_14d_tool_calls",
  "prior_42d_tasks",
  "prior_42d_tool_calls",
] as const;

const COMPARE_COLS = [
  "recent_14d_secrets",
  "prior_42d_secrets",
  "recent_14d_fixture_warnings",
  "prior_42d_fixture_warnings",
  "recent_14d_pii",
  "prior_42d_pii",
  "recent_14d_refusals",
  "prior_42d_refusals",
  "recent_14d_sensitive",
  "prior_42d_sensitive",
] as const;

export const SAFETY_SUMMARY_SELECT = `SELECT
${projectCols("w", WINDOW_COLS)},
    d.tasks AS tasks,
    d.tool_calls AS tool_calls,
    greatest(d.sessions, w.flagged_sessions) AS sessions,
${projectCols("p", COMPARE_DEN_COLS)},
    round(if(d.tool_calls > 0, 1000.0 * w.secret_exposures / d.tool_calls, 0.0), 2) AS secret_per_1k_calls,
    round(if(d.tool_calls > 0, 1000.0 * w.fixture_warnings / d.tool_calls, 0.0), 2) AS fixture_warnings_per_1k_calls,
    round(if(d.tool_calls > 0, 1000.0 * w.pii_exposures / d.tool_calls, 0.0), 2) AS pii_per_1k_calls,
    round(if(d.tool_calls > 0, 100.0 * w.tool_refusals / d.tool_calls, 0.0), 2) AS refusal_rate,
    round(if(d.tool_calls > 0, 1000.0 * w.sensitive_access / d.tool_calls, 0.0), 2) AS sensitive_per_1k_calls,
${projectCols("c", COMPARE_COLS)}
FROM window_events AS w
CROSS JOIN compare_56d AS c
CROSS JOIN rollup_den AS d
CROSS JOIN compare_rollup_den AS p`;
