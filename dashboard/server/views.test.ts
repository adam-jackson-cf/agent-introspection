import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  ANALYTICAL_VIEWS,
  COST_TAIL_DURATION_SECONDS_THRESHOLD,
  COST_TAIL_TOKENS_THRESHOLD,
  THEME_VIEW_IDS,
  VERIFY_DEPTHS,
} from "../src/contracts";
import {
  applyTrendClassificationToViewData,
  BUCKET_CLASS_FILTER,
  BUCKET_FILTER,
  buildOverviewVerdict,
  buildThemeVerdict,
  escapeClickHouseString,
  FACET_QUERIES,
  HARNESS_FILTER,
  overviewQueries,
  overviewThemeHealthQuery,
  overviewTrendsQuery,
  probeExecError,
  safetyQueries,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  themeTrendQuery,
  VIEW_QUERIES,
  viewQueriesFor,
} from "./views";

describe("Facts v2 9-view queries", () => {
  const all = [
    ...Object.values(VIEW_QUERIES).flatMap((queries) => Object.values(queries)),
    ...Object.values(SESSION_QUERIES),
  ];

  test("zero legacy task_labels, task_outcomes, clean_completion, quick_follow_up, or raw span/log reads (except mcp_connections and instruction loads)", () => {
    for (const [view, queries] of Object.entries(VIEW_QUERIES)) {
      for (const [key, sql] of Object.entries(queries)) {
        if (view === "tools" && key === "mcp_connections") {
          expect(sql).toContain("FROM introspection.logs AS raw_l");
          expect(sql).toContain("event_name = 'mcp_server_connection'");
          expect(sql).toContain("FROM introspection.session_buckets_cache");
        } else if (
          view === "instruction" &&
          (key === "loads_by_kind" || key === "top_targets")
        ) {
          expect(sql).toContain(
            "FROM introspection.instruction_events_snapshot",
          );
          expect(sql).not.toMatch(/introspection\.(spans|logs)\b/);
        } else {
          expect(sql).not.toMatch(/introspection\.(spans|logs)\b/);
        }
      }
    }
    for (const sql of Object.values(SESSION_QUERIES)) {
      expect(sql).not.toMatch(/introspection\.(spans|logs)\b/);
    }
    for (const sql of all) {
      expect(sql).not.toContain("task_labels");
      expect(sql).not.toContain("task_outcomes");
      expect(sql).not.toContain("clean_completion");
      expect(sql).not.toContain("quick_follow_up");
      expect(sql).not.toContain("session_project");
      expect(sql).not.toContain("project_root");
      expect(sql).not.toMatch(/hook_rows\s+FINAL/);
    }
  });

  test("All is the union of the enabled harnesses in every windowed view query", () => {
    expect(HARNESS_FILTER).toBe(
      "harness IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1) AND ({harness:String} = '' OR harness = {harness:String})",
    );
    for (const queries of Object.values(VIEW_QUERIES))
      for (const sql of Object.values(queries))
        if (sql.includes("{harness:String}"))
          expect(sql).toContain(
            "IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1)",
          );
  });

  test("all 8 analytical views expose their exact canonical dataset keys", () => {
    expect(Object.keys(VIEW_QUERIES).toSorted()).toEqual(
      [...ANALYTICAL_VIEWS].toSorted(),
    );
    expect(Object.keys(VIEW_QUERIES.overview).toSorted()).toEqual([
      "by_harness",
      "cost_by_work_type",
      "cost_drag",
      "cost_drivers",
      "daily",
      "project_profiles",
      "scope_totals",
      "theme_health",
      "theme_pockets",
      "tier_summary",
      "trends",
    ]);
    expect(Object.keys(VIEW_QUERIES.verification).toSorted()).toEqual([
      "abandoned_tasks",
      "by_project",
      "bypass_calls",
      "daily",
      "decisions",
      "hook_executions",
      "kpi",
      "policy_denials",
      "scope_totals",
      "trend",
      "vcs_diff",
      "verification_kinds",
      "verify_depth",
    ]);
    expect(Object.keys(VIEW_QUERIES.instruction).toSorted()).toEqual([
      "by_bucket",
      "daily",
      "kpi",
      "loads_by_kind",
      "scope_totals",
      "top_targets",
      "trend",
    ]);
    expect(Object.keys(VIEW_QUERIES.tools).toSorted()).toEqual([
      "by_mcp_tool",
      "by_tool",
      "daily",
      "env_by_host",
      "error_categories",
      "error_clusters",
      "kpi",
      "mcp_connections",
      "repeated_calls",
      "scope_totals",
      "signatures",
      "trend",
    ]);
    expect(Object.keys(VIEW_QUERIES.models).toSorted()).toEqual([
      "by_model_effort",
      "daily",
      "delegation_summary",
      "kpi",
      "model_drift",
      "probe_summary",
      "provider_errors",
      "provider_latency",
      "provider_retries",
      "scope_totals",
      "trend",
    ]);
    expect(Object.keys(VIEW_QUERIES.context).toSorted()).toEqual([
      "by_model",
      "daily",
      "kpi",
      "scope_totals",
      "trend",
      "uncached_sessions",
    ]);
    expect(Object.keys(VIEW_QUERIES.friction).toSorted()).toEqual([
      "correction_kinds",
      "daily",
      "friction_targets",
      "handoff_and_specificity",
      "kpi",
      "regimes",
      "scope_totals",
      "tasks",
      "trend",
    ]);
    expect(Object.keys(VIEW_QUERIES.cost).toSorted()).toEqual([
      "by_bucket",
      "by_class",
      "by_tier_ttl",
      "daily",
      "kpi",
      "scope_totals",
      "tail_sessions",
      "tail_summary",
      "trend",
    ]);
  });

  test("all daily chart queries standardize on UTC days", () => {
    for (const view of ANALYTICAL_VIEWS) {
      const sql = VIEW_QUERIES[view]["daily"];
      expect(sql).toBeDefined();
      expect(sql).not.toContain("Europe/London");
    }
  });

  test("bucket filter helpers support activity categories, orthogonal include_unattributed, and escape ClickHouse strings", () => {
    expect(BUCKET_FILTER).toBe(
      "({project_bucket:String} = '' OR project_bucket = {project_bucket:String})",
    );
    expect(BUCKET_CLASS_FILTER).toContain(
      "{project_bucket:String} = 'unattributed'",
    );
    expect(BUCKET_CLASS_FILTER).toContain(
      "{include_unattributed:String} = '1'",
    );
    expect(BUCKET_CLASS_FILTER).toContain(
      "{bucket_class:String} = 'code_generation' AND bucket_class IN ('code_repo', 'config_tooling')",
    );
    expect(BUCKET_CLASS_FILTER).toContain(
      "{bucket_class:String} = 'prose_generation' AND bucket_class IN ('docs_planning', 'personal_chat', 'system_memory')",
    );
    expect(BUCKET_CLASS_FILTER).toContain(
      "{bucket_class:String} = 'sandbox_automation' AND bucket_class IN ('eval_sandbox', 'scratch_tmp', 'automated_bot')",
    );
    expect(BUCKET_CLASS_FILTER).toContain(
      "{bucket_class:String} IN ('', 'all', 'all_attributed') AND bucket_class != 'unattributed' AND bucket_class != ''",
    );
    expect(escapeClickHouseString("a'b\\c")).toBe("a\\'b\\\\c");
    for (const [view, queries] of Object.entries(VIEW_QUERIES)) {
      for (const [key, sql] of Object.entries(queries)) {
        if (
          key === "scope_totals" ||
          (view === "models" &&
            (key === "probe_summary" || key === "provider_retries"))
        )
          continue;
        expect(sql).toContain("{project_bucket:String}");
        expect(sql).toContain("{bucket_class:String}");
        expect(sql).toContain("{include_unattributed:String}");
      }
    }
    expect(VIEW_QUERIES.overview["tier_summary"]).toContain(
      "r.is_clean_interactive = 1",
    );
  });

  test("AE-19 trend engine supports calendar vs active window_mode across overview and all 7 themes and delegates exact classification to TS", () => {
    const calOverview = overviewTrendsQuery("calendar");
    const actOverview = overviewTrendsQuery("active");
    const calHealth = overviewThemeHealthQuery("calendar");
    const actHealth = overviewThemeHealthQuery("active");

    for (const sql of [calOverview, actOverview, calHealth, actHealth]) {
      expect(sql).toContain(
        "FROM introspection.daily_anchor_rollups AS r FINAL",
      );
      expect(sql).toContain("r.is_clean_interactive = 1");
      expect(sql).toContain(
        "r.date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)",
      );
      expect(sql).not.toContain("now()");
      expect(sql).toContain("AS _trend_dates");
      expect(sql).toContain("AS _trend_tasks");
      expect(sql).toContain("AS _trend_num");
      expect(sql).toContain("AS _trend_den");
      expect(sql).not.toContain("window_spike_day_share");
      expect(sql).toContain(
        "(r.tasks > 0 OR r.input_tokens > 0 OR r.output_tokens > 0)",
      );
    }

    for (const themeId of [
      "TH-01",
      "TH-02",
      "TH-03",
      "TH-04",
      "TH-05",
      "TH-06",
      "TH-07",
      "TH-09",
      "TH-10",
      "TH-11",
      "TH-12",
    ]) {
      expect(calHealth).toContain(`'${themeId}' AS theme_id`);
    }
    expect(calHealth).toContain("'pipeline' AS view");

    expect(calOverview).toContain(
      "toLowCardinality('calendar') AS window_mode",
    );
    expect(actOverview).toContain(
      "toLowCardinality('active_days') AS window_mode",
    );
    expect(actOverview).toContain("active_day_rank <= 56");

    for (const view of THEME_VIEW_IDS) {
      expect(calHealth).toContain(`'${view}' AS view`);
      const calTheme = themeTrendQuery(view, "calendar");
      const actTheme = themeTrendQuery(view, "active");
      expect(calTheme).toContain("toLowCardinality('calendar') AS window_mode");
      expect(actTheme).toContain(
        "toLowCardinality('active_days') AS window_mode",
      );
      expect(actTheme).toContain("active_day_rank <= 56");
      expect(calTheme).toContain("AS _trend_dates");
      expect(viewQueriesFor(view, "active")["trend"]).toContain(
        "active_day_rank <= 56",
      );
    }

    expect(calHealth).toContain("HAVING day_tasks > 0 OR th09_den > 0");
    expect(themeTrendQuery("cost", "calendar")).toContain(
      "HAVING day_tasks > 0 OR day_den > 0",
    );
    const activeOverview = overviewQueries("active");
    expect(activeOverview["theme_health"]).toContain("active_day_rank <= 56");
    expect(activeOverview["trends"]).toContain("active_day_rank <= 56");
  });

  test("all daily_anchor_rollups queries qualify source columns with r. so aggregate aliases never shadow them", () => {
    const rollupQueries: [string, string][] = [
      ["facets.buckets", FACET_QUERIES["buckets"]!],
      ["facets.bucket_classes", FACET_QUERIES["bucket_classes"]!],
    ];
    for (const view of ANALYTICAL_VIEWS) {
      for (const [key, sql] of Object.entries(VIEW_QUERIES[view])) {
        if (sql.includes("daily_anchor_rollups"))
          rollupQueries.push([`${view}.${key}`, sql]);
      }
    }
    expect(rollupQueries.length).toBeGreaterThan(20);
    const sourceColumns = [
      "tasks",
      "sessions",
      "tool_calls",
      "failed_tool_calls",
      "edited_source_tasks",
      "verified_tasks",
      "abandoned_red_verify_tasks",
      "corrected_next_tasks",
      "corrected_next_den",
      "input_tokens",
      "output_tokens",
      "subagent_tokens",
      "errored_tokens",
      "structural_clean_tokens",
      "verified_edit_tokens",
      "cached_input",
      "reasoning_tokens",
    ];
    for (const [, sql] of rollupQueries) {
      expect(sql).toContain(
        "FROM introspection.daily_anchor_rollups AS r FINAL",
      );
      for (const col of sourceColumns) {
        expect(sql).not.toMatch(new RegExp(`\\bsum\\(${col}\\)`));
      }
      expect(sql).not.toContain("sum(r.sessions)");
      expect(sql).not.toMatch(/\buniqExactIf\(date,/);
      expect(sql).not.toMatch(/\buniqExactIf\([^)]*,\s*tasks\s*>/);
      expect(sql).not.toMatch(/\buniqExact\(project_bucket\)/);
    }
  });

  test("verification covers rollup KPIs, verify_depth, verification_kinds, vcs_diff, bypass_calls, policy_denials, hook_executions, and decisions", () => {
    const v = VIEW_QUERIES.verification;
    expect(v["kpi"]).toContain(
      "FROM introspection.daily_anchor_rollups AS r FINAL",
    );
    expect(v["daily"]).toContain(
      "FROM introspection.daily_anchor_rollups AS r FINAL",
    );
    for (const depth of VERIFY_DEPTHS)
      expect(v["verify_depth"]).toContain(`'${depth}'`);
    expect(v["verification_kinds"]).toContain(
      "shape_v2 = 1 AND tool_family = 'shell'",
    );
    expect(v["verification_kinds"]).toContain("AS p50_ms");
    expect(v["verification_kinds"]).toContain("AS p95_ms");
    expect(v["verification_kinds"]).toMatch(
      /ORDER BY if\(indexOf\(\['unit_test'.*kind\).*indexOf\(\['oh-my-pi'/s,
    );
    expect(v["verify_depth"]).toContain(
      "AND is_subagent = 0 AND edited_source_code = 1",
    );
    expect(v["vcs_diff"]).toContain("post_edit_vcs_diff");
    expect(v["vcs_diff"]).toContain(
      "AND is_subagent = 0 AND edited_source_code = 1",
    );
    expect(v["abandoned_tasks"]).toContain("abandoned_red_verify = 1");
    expect(v["bypass_calls"]).toContain("gate_bypass = 1");
    expect(v["policy_denials"]).toContain("outcome = 'policy_blocked'");
    expect(v["hook_executions"]).toContain(
      "FROM introspection.hook_executions",
    );
    expect(v["hook_executions"]).toContain(
      "ORDER BY (blocks + errors + cancels) DESC, context_chars DESC, calls DESC",
    );
    expect(v["hook_executions"]).toContain("LIMIT 50");
    expect(v["decisions"]).toContain(
      "signal = 'tool_decision' AND detail != ''",
    );
  });

  test("instruction queries instruction_loads and rollup compliance metrics without compaction double-counting", () => {
    const i = VIEW_QUERIES.instruction;
    expect(i["trend"]).toContain("ignored_instruction_rate");
    expect(i["kpi"]).toContain("AS total_compactions");
    expect(i["kpi"]).toContain("AS explicit_compactions");
    expect(i["kpi"]).toContain("AS inferred_compactions");
    expect(i["kpi"]).not.toContain(
      "sum(r.compaction_count) + sum(r.inferred_compaction_count)",
    );
    expect(i["loads_by_kind"]).toContain(
      "FROM introspection.instruction_events_snapshot AS il",
    );
    expect(i["loads_by_kind"]).not.toContain(
      "argMax(td.project_bucket, td.start_ts)",
    );
    expect(i["loads_by_kind"]).toContain("is_clean_interactive = 1");
    expect(i["top_targets"]).toContain(
      "FROM introspection.instruction_events_snapshot AS il",
    );
    expect(i["top_targets"]).toContain("context_chars");
    expect(i["by_bucket"]).toContain("r.ignored_instruction_tasks");
    expect(i["by_bucket"]).toContain("r.missed_context_tasks");
  });

  test("tools covers explicit_outcome_calls denominator, per-server MCP ranking, consecutive repeated_calls, error_categories, env_by_host, and mcp_connections", () => {
    const t = VIEW_QUERIES.tools;
    expect(t["trend"]).toContain("tool_failure_rate");
    expect(t["trend"]).toContain("r.explicit_outcome_calls");
    expect(t["trend"]).toContain("env_failure_rate");
    expect(t["kpi"]).toContain("r.explicit_outcome_calls");
    expect(t["daily"]).toContain("r.explicit_outcome_calls");
    expect(t["error_categories"]).toContain("GROUP BY error_category");
    expect(t["by_tool"]).toContain("p95_duration_ms");
    expect(t["by_tool"]).toContain("mcp_server_name");
    expect(t["by_tool"]).toContain("AND NOT (mcp_server_name != ''");
    expect(t["by_mcp_tool"]).toContain(
      "AND (tc.mcp_server_name != '' OR startsWith(tc.tool, 'mcp__') OR startsWith(tc.tool, 'mcp:'))",
    );
    expect(t["by_mcp_tool"]).toContain("GROUP BY r.harness, r.mcp_server_name");
    expect(t["by_mcp_tool"]).toContain("AS tool_breakdown");
    expect(t["by_mcp_tool"]).toContain("LIMIT 30");
    expect(t["signatures"]).toContain(
      "if(failure_signature_hash != '', failure_signature_hash, failure_signature) AS signature_key",
    );
    expect(t["signatures"]).toContain("GROUP BY harness, tool, signature_key");
    expect(t["repeated_calls"]).toContain(
      "GROUP BY harness, task_id, tool, arguments_hash HAVING longest_run >= 2",
    );
    expect(t["env_by_host"]).toContain("host_name");
    expect(t["env_by_host"]).toContain("path_not_found");
    expect(t["env_by_host"]).toContain("signal = 'sandbox_outcome'");
    expect(t["env_by_host"]).toContain(
      "AND s.project_bucket = t.project_bucket",
    );
    expect(t["env_by_host"]).toContain("AND s.bucket_class = t.bucket_class");
    expect(t["mcp_connections"]).toContain(
      "event_name = 'mcp_server_connection'",
    );
    expect(t["mcp_connections"]).toContain("' / '");
  });

  test("models covers by_model_effort, server-flagged enough_calls on provider_latency, provider_retries, delegation_summary, and probe_summary FINAL", () => {
    const m = VIEW_QUERIES.models;
    expect(m["trend"]).toContain("errored_task_rate");
    expect(m["trend"]).toContain("delegated_error_rate");
    expect(m["by_model_effort"]).toContain(
      "if(r.model = '', 'unknown', r.model) AS model",
    );
    expect(m["by_model_effort"]).toContain(
      "multiIf(r.service_tier = '', 'unreported', r.service_tier IN ('normal', 'default'), 'standard', toString(r.service_tier)) AS service_tier",
    );
    expect(m["by_model_effort"]).toContain(
      "GROUP BY r.harness, model, r.effort, service_tier",
    );
    expect(m["by_model_effort"]).not.toContain("AND r.model != ''");
    expect(m["provider_latency"]).toContain(
      "toUInt8(timed_calls >= 5) AS enough_calls",
    );
    expect(m["provider_latency"]).toContain("duration_seconds >= 0.1");
    expect(m["provider_latency"]).toContain(
      "quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1) AS p50",
    );
    expect(m["provider_latency"]).toContain(
      "quantileExactIf(0.95)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1) AS p95",
    );
    expect(m["provider_latency"]).toContain(
      "if(rate_calls >= 5, sumIf(output_tokens, qualified) / nullIf(sumIf(duration_seconds, qualified), 0), NULL) AS output_rate",
    );
    expect(m["provider_latency"]).toContain("tps_p50");
    expect(m["provider_latency"]).toContain("stream_disconnect");
    expect(m["provider_latency"]).toContain("response_model");
    expect(m["provider_errors"]).toContain(
      "GROUP BY harness, model, error_class",
    );
    expect(m["provider_retries"]).toContain(
      "FROM introspection.model_call_attempts_snapshot",
    );
    expect(m["provider_retries"]).toContain("{bucket_class:String}");
    expect(m["delegation_summary"]).toContain(
      "FROM introspection.delegation_events",
    );
    expect(m["delegation_summary"]).toContain(
      "uniqExact(root_session_id) AS sessions",
    );
    expect(m["probe_summary"]).toContain(
      "FROM introspection.probe_runs AS p FINAL",
    );
    expect(m["probe_summary"]).toContain(
      "if(p.model != '', p.model, p.response_model) AS model",
    );
    expect(m["probe_summary"]).toContain("AS completed_runs");
    expect(m["probe_summary"]).toContain("AS exec_errors");
  });

  test("context covers cache cliffs, cache_write_observed_tasks, 5m/1h TTL creation tokens, non-double-counted compactions, and session-attributed uncached_sessions", () => {
    const c = VIEW_QUERIES.context;
    expect(c["trend"]).toContain("cache_cliff_rate");
    expect(c["kpi"]).toContain("r.cache_write_observed_tasks");
    expect(c["daily"]).toContain("r.cache_write_observed_tasks");
    expect(c["kpi"]).toContain("r.cache_creation_5m_tokens");
    expect(c["kpi"]).toContain("r.cache_creation_1h_tokens");
    expect(c["kpi"]).toContain("AS total_compactions");
    expect(c["kpi"]).toContain("AS explicit_compactions");
    expect(c["kpi"]).toContain("AS inferred_compactions");
    expect(c["kpi"]).not.toContain(
      "sum(r.compaction_count) + sum(r.inferred_compaction_count)",
    );
    expect(c["kpi"]).toContain("r.duplicate_exact_rereads");
    expect(c["by_model"]).toContain("AS total_compactions");
    expect(c["by_model"]).toContain("AS explicit_compactions");
    expect(c["uncached_sessions"]).toContain(
      "HAVING distinct_buckets = 1 AND distinct_classes = 1",
    );
    expect(c["uncached_sessions"]).toContain(
      "FROM introspection.codex_spawn_sessions_cache AS s",
    );
    expect(c["uncached_sessions"]).toContain("ASOF INNER JOIN");
    expect(c["uncached_sessions"]).toContain("x.at <= w.end_at");
  });

  test("friction covers v2 behavioral_regime, outcome_state, friction_target_next, 8 correction_kinds, and preserves Level-0 scores", () => {
    const f = VIEW_QUERIES.friction;
    expect(f["trend"]).toContain("assistant_correction_rate");
    expect(f["trend"]).toContain("r.v2_followup_labelled_tasks");
    expect(f["trend"]).toContain("r.v2_assistant_correction_next_tasks");
    expect(f["kpi"]).toContain("r.interrupt_observed_tasks");
    expect(f["kpi"]).toContain("r.steer_observed_tasks");
    expect(f["kpi"]).toContain("r.v2_followup_labelled_tasks");
    expect(f["kpi"]).toContain("r.v2_assistant_correction_next_tasks");
    expect(f["daily"]).toContain("r.v2_followup_labelled_tasks");
    expect(f["daily"]).toContain("r.steer_observed_tasks");
    expect(f["regimes"]).toContain("GROUP BY behavioral_regime, outcome_state");
    expect(f["friction_targets"]).toContain("friction_target_next");
    expect(f["correction_kinds"]).toContain("correction_kind_next");
    expect(f["correction_kinds"]).not.toContain("rework_severity_next > 0");
    expect(f["handoff_and_specificity"]).toContain(
      "'handoff_intent' AS dimension",
    );
    expect(f["handoff_and_specificity"]).toContain(
      "'prompt_specificity' AS dimension",
    );
    expect(f["handoff_and_specificity"]).toContain(
      "'rework_severity' AS dimension",
    );
    expect(f["handoff_and_specificity"]).not.toContain(
      "prompt_specificity > 0",
    );
    expect(f["handoff_and_specificity"]).not.toContain(
      "rework_severity_next > 0",
    );
    expect(f["handoff_and_specificity"]).toContain("'task_type' AS dimension");
    expect(f["tasks"]).toContain(
      "FROM introspection.task_diagnostics_snapshot",
    );
    expect(f["tasks"]).toContain("outcome_state");
    expect(f["tasks"]).toContain("behavioral_regime");
    expect(f["tasks"]).toContain(
      "ORDER BY (coalesce(corrected_next, 0) = 1 OR friction_target_next NOT IN ('', 'none')) DESC, start_ts DESC",
    );
  });

  test("cost covers errored_token_share, cleanInteractiveScope alignment, tokens_per_clean_task, tokens_per_verified_edit, by_tier_ttl, and server token tail thresholds", () => {
    const c = VIEW_QUERIES.cost;
    expect(c["trend"]).toContain("errored_token_share");
    expect(c["trend"]).toContain("subagent_token_share");
    expect(VIEW_QUERIES.overview["theme_health"]).toContain(
      "errored_token_share",
    );
    expect(VIEW_QUERIES.overview["theme_health"]).toContain(
      "'tokens' AS den_unit",
    );
    expect(VIEW_QUERIES.overview["theme_health"]).toContain(
      "'Cost' AS theme_label",
    );
    for (const key of [
      "kpi",
      "daily",
      "by_bucket",
      "by_class",
      "by_tier_ttl",
    ]) {
      expect(c[key]).toContain("r.is_clean_interactive = 1");
      expect(c[key]).toContain("{bucket_class:String} = 'code_generation'");
      expect(c[key]).toContain(
        "{bucket_class:String} IN ('', 'all', 'all_attributed') AND r.bucket_class != 'unattributed' AND r.bucket_class != ''",
      );
      expect(c[key]).toContain("{include_unattributed:String} = '1'");
    }
    expect(c["by_tier_ttl"]).toContain(
      "multiIf(r.service_tier = '', 'unreported', r.service_tier IN ('normal', 'default'), 'standard', toString(r.service_tier)) AS service_tier",
    );
    expect(c["tail_sessions"]).toContain("d.is_clean_interactive = 1");
    expect(c["kpi"]).toContain("tokens_per_clean_task");
    expect(c["kpi"]).toContain("tokens_per_verified_edit");
    expect(c["kpi"]).toContain("sidecar_judge_calls");
    expect(c["by_tier_ttl"]).toContain("r.cache_creation_5m_tokens");
    expect(c["by_tier_ttl"]).toContain("r.cache_creation_1h_tokens");
    expect(c["tail_summary"]).toContain(
      `toUInt64(${COST_TAIL_TOKENS_THRESHOLD}) AS token_threshold`,
    );
    expect(c["tail_summary"]).toContain(
      `toUInt64(${COST_TAIL_DURATION_SECONDS_THRESHOLD}) AS duration_threshold_seconds`,
    );
    expect(c["tail_sessions"]).toContain(
      "greatest({start:DateTime64(3, 'UTC')}, {end:DateTime64(3, 'UTC')} - INTERVAL 90 DAY, now64(3) - INTERVAL 90 DAY)",
    );
  });

  test("SESSION_QUERIES read task_diagnostics_snapshot with Facts v2 columns", () => {
    const tasks = SESSION_QUERIES["tasks"]!;
    expect(tasks).toContain("FROM introspection.task_diagnostics_snapshot");
    for (const col of [
      "project_bucket",
      "bucket_class",
      "behavioral_regime",
      "outcome_state",
      "is_structural_clean",
      "friction_target_next",
      "proactive_gap_next",
      "verify_depth",
      "input_tokens",
      "output_tokens",
      "total_tokens",
    ])
      expect(tasks).toContain(col);
    expect(SESSION_QUERIES["usage"]).toContain(
      "toUInt64(sum(greatest(0.0, coalesce(cache_creation_input, 0.0)))) AS cache_creation_input",
    );
    expect(SESSION_QUERIES["head_counts"]).toContain(
      "FROM introspection.task_diagnostics_snapshot",
    );
    expect(SESSION_QUERIES["model_calls"]).toContain(
      "quantileExactIf(0.5)(duration_seconds, duration_seconds IS NOT NULL AND duration_seconds >= 0.1), NULL) AS p50",
    );
    expect(SESSION_QUERIES["signal_types"]).toContain(
      "GROUP BY signal ORDER BY n DESC, signal",
    );
    expect(SESSION_SIGNALS_PAGE_QUERIES["rows"]).toContain(
      "({signal_type:String} = '' OR signal = {signal_type:String})",
    );
    expect(SESSION_SIGNALS_PAGE_QUERIES["total"]).toContain(
      "({signal_type:String} = '' OR signal = {signal_type:String})",
    );
  });
});

describe("AE-19 verdict builders", () => {
  test("overview verdict returns insufficient when rollups are empty or all buckets lack history", () => {
    const empty = buildOverviewVerdict([], [], "calendar");
    expect(empty.tone).toBe("insufficient");
    expect(empty.buckets_total).toBe(0);
    expect(empty.headline).toContain("Insufficient history");

    const sparse = buildOverviewVerdict(
      [
        {
          trend_state: "insufficient_history",
          tasks: 8,
          recent_tasks: 3,
          active_days: 4,
        },
        {
          trend_state: "unknown_state",
          tasks: 5,
          recent_tasks: 2,
          active_days: 2,
        },
      ],
      [{ day: "2026-09-21" }],
      "active",
    );
    expect(sparse.tone).toBe("insufficient");
    expect(sparse.insufficient_history).toBe(2);
    expect(sparse.window_mode).toBe("active");
    expect(sparse.headline).toContain("14 active days vs. prior 42");
  });

  test("overview verdict prioritizes worsening, then episodic, then improving, then flat", () => {
    const worsening = buildOverviewVerdict(
      [
        {
          trend_state: "worsening_emerging",
          tasks: 40,
          recent_tasks: 12,
          active_days: 20,
        },
        {
          trend_state: "episodic_spike",
          tasks: 30,
          recent_tasks: 10,
          active_days: 18,
        },
        {
          trend_state: "improving_resolved",
          tasks: 50,
          recent_tasks: 15,
          active_days: 25,
        },
      ],
      [],
      "calendar",
    );
    expect(worsening).toMatchObject({
      tone: "worsening",
      buckets_total: 3,
      worsening_emerging: 1,
      episodic_spike: 1,
      improving_resolved: 1,
      tasks: 120,
      recent_tasks: 37,
      active_days: 25,
    });
    expect(worsening.headline).toContain("1 bucket worsening");

    const episodic = buildOverviewVerdict(
      [
        {
          trend_state: "episodic_spike",
          tasks: 30,
          recent_tasks: 10,
          active_days: 18,
        },
        {
          trend_state: "persistent_flat",
          tasks: 25,
          recent_tasks: 8,
          active_days: 16,
        },
      ],
      [],
      "calendar",
    );
    expect(episodic.tone).toBe("episodic");

    const improving = buildOverviewVerdict(
      [
        {
          trend_state: "improving_partial",
          tasks: 35,
          recent_tasks: 12,
          active_days: 20,
        },
      ],
      [],
      "active",
    );
    expect(improving.tone).toBe("improving");

    const flat = buildOverviewVerdict(
      [
        {
          trend_state: "persistent_flat",
          tasks: 40,
          recent_tasks: 14,
          active_days: 22,
        },
      ],
      [],
      "calendar",
    );
    expect(flat.tone).toBe("flat");
  });

  test("theme verdict builds closed-template headlines for every trend state and window_mode", () => {
    const empty = buildThemeVerdict("verification", [], [], "calendar");
    expect(empty).toMatchObject({
      tone: "insufficient",
      trend_state: "insufficient_history",
      metric: "abandoned_red_verify_rate",
      tasks: 0,
    });

    const worsening = buildThemeVerdict(
      "tools",
      [
        {
          trend_state: "worsening_emerging",
          tasks: 85,
          recent_tasks: 30,
          active_days: 24,
          recent_rate: 12.5,
          prior_rate: 5.0,
          rate_ratio: 2.5,
        },
      ],
      [],
      "active",
    );
    expect(worsening).toMatchObject({
      tone: "worsening",
      window_mode: "active",
      trend_state: "worsening_emerging",
      metric: "tool_failure_rate",
      recent_rate: 12.5,
      prior_rate: 5.0,
      rate_ratio: 2.5,
      tasks: 85,
      recent_tasks: 30,
      active_days: 24,
    });
    expect(worsening.headline).toContain("Tool failure rate is worsening");
    expect(worsening.headline).toContain("14 active days vs. prior 42");

    const resolved = buildThemeVerdict(
      "friction",
      [
        {
          trend_state: "improving_resolved",
          tasks: 60,
          recent_tasks: 20,
          active_days: 18,
          recent_rate: 2.0,
          prior_rate: 14.0,
          rate_ratio: 0.14,
        },
      ],
      [],
      "calendar",
    );
    expect(resolved.tone).toBe("improving");
    expect(resolved.headline).toContain("is improving (resolved)");
    expect(resolved).toMatchObject({
      comparator_active_days: 18,
      comparator_recent_days: 14,
      comparator_prior_days: 42,
      comparator_unit: "calendar_days",
    });

    // Long selected-range daily series (e.g. 180 days) must NEVER inflate comparator active_days
    const longRangeDaily = Array.from({ length: 180 }, (_, i) => ({
      day: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
    }));
    const uninflatedTheme = buildThemeVerdict(
      "tools",
      [
        {
          trend_state: "insufficient_history",
          tasks: 12,
          recent_tasks: 5,
          active_days: 6,
        },
      ],
      longRangeDaily,
      "active",
    );
    expect(uninflatedTheme).toMatchObject({
      active_days: 6,
      comparator_active_days: 6,
      comparator_recent_days: 14,
      comparator_prior_days: 42,
      comparator_unit: "active_days",
    });
    const uninflatedOverview = buildOverviewVerdict(
      [
        {
          trend_state: "insufficient_history",
          tasks: 12,
          recent_tasks: 5,
          active_days: 6,
        },
      ],
      longRangeDaily,
      "calendar",
    );
    expect(uninflatedOverview).toMatchObject({
      active_days: 6,
      comparator_active_days: 6,
      comparator_recent_days: 14,
      comparator_prior_days: 42,
      comparator_unit: "calendar_days",
    });
  });

  test("overview verdict combines theme health and bucket trends into one server verdict and projects recent_tool_calls", () => {
    expect(overviewTrendsQuery("calendar")).toContain(
      "s.recent_tool_calls AS recent_tool_calls",
    );
    const combined = buildOverviewVerdict(
      [
        {
          trend_state: "persistent_flat",
          tasks: 40,
          recent_tasks: 12,
          active_days: 20,
        },
      ],
      [],
      "calendar",
      [
        { theme_id: "TH-01", trend_state: "worsening_emerging" },
        { theme_id: "TH-02", trend_state: "improving_partial" },
      ],
    );
    expect(combined.tone).toBe("worsening");
    expect(combined.headline).toContain("1 quality measure worsening");
    expect(combined.headline).not.toContain("14d vs. prior 42d");
    expect(combined.headline).not.toContain("Buckets:");
  });

  test("Round-2 SQL fixes: straddling thread.id, per-row explicit_outcome_calls, instruction trace map, legacy probe status, call-loop adjacency, and root-only abandoned_tasks", () => {
    // R2-T3-K2: straddling Codex session thread.id in spans branch
    const spansBranch = SESSION_PREDATES_SNAPSHOT_QUERY.split("OR exists(")[0]!;
    expect(spansBranch).toContain(
      "attrs_string['thread.id'] = {session:String}",
    );

    // R2-T3-K3: per-row EXPLICIT_OUTCOME_DEN fallback before summing (respecting 100%-policy-blocked rows)
    const expectedExplicitDen =
      "sum(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls))";
    expect(VIEW_QUERIES.tools["kpi"]).toContain(expectedExplicitDen);
    expect(VIEW_QUERIES.tools["daily"]).toContain(expectedExplicitDen);
    expect(VIEW_QUERIES.overview["daily"]).toContain(expectedExplicitDen);
    expect(VIEW_QUERIES.overview["tier_summary"]).toContain(
      expectedExplicitDen,
    );
    expect(overviewTrendsQuery("calendar")).toContain(expectedExplicitDen);
    expect(overviewTrendsQuery("calendar")).toContain(
      "s.recent_explicit_outcome_calls AS recent_explicit_outcome_calls",
    );

    const instrViewSql = readFileSync(
      resolve(import.meta.dir, "../../packages/facts/sql/005_instruction.sql"),
      "utf8",
    );
    expect(instrViewSql).toContain("instruction_trace_map AS (");
    expect(instrViewSql).toContain("name = 'session_task.turn'");
    expect(instrViewSql).toContain("name = 'claude_code.interaction'");
    expect(instrViewSql).toContain(
      "ON tm.harness = l.harness AND tm.trace_id = l.trace_id",
    );
    expect(instrViewSql).not.toContain("tm.task_id = l.trace_id");
    for (const key of ["loads_by_kind", "top_targets"] as const) {
      expect(VIEW_QUERIES.instruction[key]!).toContain(
        "FROM introspection.instruction_events_snapshot AS il",
      );
    }

    // R2-T3-K5: legacy probe execution errors match details_json status values
    const probeExpr = probeExecError("p");
    expect(probeExpr).toContain(
      "JSONExtractString(p.details_json, 'status') IN ('error', 'timeout', 'missing_binary', 'exec_error')",
    );
    expect(probeExpr).toContain("IN (-1, 127)");

    // R2-T3-K7: repeated_calls computes lagInFrame / runs before filtering blank arguments_hash
    const repSql = VIEW_QUERIES.tools["repeated_calls"]!;
    const orderedSection = repSql.split("runs AS (")[0]!;
    const sizedSection = repSql.split("sized AS (")[1]!;
    expect(orderedSection).not.toContain("AND arguments_hash != ''");
    expect(repSql).toContain("call_key = '' OR call_key != previous");
    expect(sizedSection).toContain("WHERE arguments_hash != ''");

    // R2-T3-K8: verification abandoned_tasks is root-only
    expect(VIEW_QUERIES.verification["abandoned_tasks"]).toContain(
      "AND is_subagent = 0 AND abandoned_red_verify = 1",
    );
  });

  test("Track 2 fixes: root-only subagent filtering, compaction non-double-count, policy_blocked exclusion, CLEAN_DEFAULT_SCOPE, TH-11, correction rates, prior_verify_rate, active-day den>0, and session child activity", () => {
    // #1 & #30: root-only filters and subagent_tokens parity
    expect(VIEW_QUERIES.overview["cost_by_work_type"]).toContain(
      "AND d.is_subagent = 0",
    );
    expect(VIEW_QUERIES.overview["cost_drivers"]).toContain(
      "AND d.is_subagent = 0",
    );
    expect(VIEW_QUERIES.overview["cost_drivers"]).toContain(
      "AND d.is_subagent = 0)) AS total_tasks",
    );
    expect(VIEW_QUERIES.overview["cost_drivers"]).toContain(
      "if(d.is_subagent = 1,",
    );
    expect(VIEW_QUERIES.overview["cost_drivers"]).toContain(
      "AND d.is_subagent = 0 AND d.errored = 1)) AS errored_tokens",
    );
    expect(VIEW_QUERIES.overview["cost_drivers"]).toContain(
      "toFloat64(coalesce(d.subagent_tokens, 0))",
    );
    expect(VIEW_QUERIES.cost["tail_summary"]).toContain("codex_spawn_sessions");
    expect(VIEW_QUERIES.cost["tail_sessions"]).toContain(
      "codex_spawn_sessions",
    );

    // #45: friction detail queries filter is_subagent = 0
    for (const key of [
      "regimes",
      "friction_targets",
      "correction_kinds",
      "handoff_and_specificity",
      "tasks",
    ] as const) {
      expect(VIEW_QUERIES.friction[key]).toContain("AND is_subagent = 0");
    }

    // #37: OVERVIEW_COST_DRAG does not double-count inferred compactions
    expect(VIEW_QUERIES.overview["cost_drag"]).toContain(
      "sumIf(r.compaction_count,",
    );
    expect(VIEW_QUERIES.overview["cost_drag"]).not.toContain(
      "r.compaction_count + r.inferred_compaction_count",
    );

    // #21: tools.error_categories and tools.env_by_host exclude policy_blocked
    expect(VIEW_QUERIES.tools["error_categories"]).toContain(
      "AND outcome = 'failed' AND error_category != ''",
    );
    expect(VIEW_QUERIES.tools["error_categories"]).not.toContain(
      "policy_blocked",
    );
    expect(VIEW_QUERIES.tools["env_by_host"]).toContain(
      "countIf(outcome = 'failed' AND error_category IN",
    );

    // #17: CLEAN_DEFAULT_SCOPE applies to code_generation and prose_generation
    expect(VIEW_QUERIES.instruction["trend"]).toContain(
      "{bucket_class:String} IN ('', 'code_generation', 'prose_generation')",
    );

    // #3 & #24: TH-11 uses env_failure_tasks / tasks and prior_verify_rate is TH-01 only
    const calHealth = overviewThemeHealthQuery("calendar");
    expect(calHealth).toContain(
      "toFloat64(sum(r.env_failure_tasks)) AS th11_num",
    );
    expect(calHealth).toContain("toFloat64(sum(r.tasks)) AS th11_den");
    expect(calHealth).toContain(
      "if(s.theme_id = 'TH-01', vp.prior_verify_rate, CAST(NULL, 'Nullable(Float64)')) AS prior_verify_rate",
    );

    // #5: project_profiles and tier_summary expose both correction_rate (all-cause) and assistant_correction_rate
    expect(VIEW_QUERIES.overview["project_profiles"]).toContain(
      "sum(r.corrected_next_tasks)",
    );
    expect(VIEW_QUERIES.overview["project_profiles"]).toContain(
      "AS correction_rate",
    );
    expect(VIEW_QUERIES.overview["project_profiles"]).toContain(
      "AS assistant_correction_rate",
    );
    expect(VIEW_QUERIES.overview["tier_summary"]).toContain(
      "AS assistant_correction_rate",
    );

    // #6 & #48: OVERVIEW_DAILY preserves zero-task token days and context.by_model keeps unattributed models
    expect(VIEW_QUERIES.overview["daily"]).toContain(
      "HAVING tasks > 0 OR total_tokens > 0",
    );
    expect(VIEW_QUERIES.context["by_model"]).toContain("'(unattributed)'");
    expect(VIEW_QUERIES.context["by_model"]).not.toContain("AND r.model != ''");

    // #26: active mode filters den > 0 before ranking active_day_rank
    expect(themeTrendQuery("instruction", "active")).toContain(
      "WHERE d.day_den > 0",
    );
    expect(overviewThemeHealthQuery("active")).toContain(
      "WHERE d.th02_den > 0",
    );

    // #34: SESSION_QUERIES include delegated child tool_calls and usage_events
    expect(SESSION_QUERIES["calls"]).toContain(
      "root_session_id = {session:String}",
    );
    expect(SESSION_QUERIES["head_counts"]).toContain(
      "root_session_id = {session:String}",
    );
    expect(SESSION_QUERIES["usage"]).toContain(
      "root_session_id = {session:String}",
    );

    // PR #60 review: retain prior-only work types so priorTotalVal stays unshrunk
    expect(VIEW_QUERIES.overview["cost_by_work_type"]).toContain(
      "HAVING tasks > 0 OR prior_tasks > 0",
    );
  });

  test("Wave 2C: scope_totals, overview.by_harness, verification cost/projects, and session host_name", () => {
    for (const viewId of [
      "overview",
      "verification",
      "instruction",
      "friction",
      "tools",
    ] as const) {
      const sql = VIEW_QUERIES[viewId]["scope_totals"]!;
      expect(sql).toContain("unfiltered_tasks");
      expect(sql).toContain("unfiltered_tool_calls");
      expect(sql).toContain("unfiltered_edited_source_tasks");
      expect(sql).toContain("unfiltered_labelled_tasks");
      expect(sql).toContain(
        "r.harness IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1)",
      );
      expect(sql).not.toContain("{harness:String}");
      expect(sql).not.toContain("{project_bucket:String}");
      expect(sql).not.toContain("{bucket_class:String}");
    }

    const propagated = applyTrendClassificationToViewData(
      "tools",
      {
        trend: [{ trend_state: "persistent_flat", tasks: 100 }],
        scope_totals: [
          {
            unfiltered_tasks: 500,
            unfiltered_tool_calls: 9000,
            unfiltered_edited_source_tasks: 120,
            unfiltered_labelled_tasks: 80,
          },
        ],
      },
      "calendar",
      "2026-12-10T00:00:00.000Z",
    );
    expect(propagated["trend"]?.[0]?.["unfiltered_tool_calls"]).toBe(9000);
    expect(propagated["trend"]?.[0]?.["unfiltered_tasks"]).toBe(500);

    const byHarness = VIEW_QUERIES.overview["by_harness"]!;
    for (const col of [
      "AS harness",
      "AS tasks",
      "AS tool_calls",
      "AS explicit_outcome_calls",
      "AS failed_tool_calls",
      "AS failure_rate",
      "AS edited_source_tasks",
      "AS verified_tasks",
      "AS verify_rate",
      "AS abandoned_red_verify_tasks",
      "AS assistant_correction_tasks",
      "AS assistant_correction_den",
      "AS assistant_correction_rate",
      "AS ignored_instruction_tasks",
      "AS corrected_next_den",
      "AS ignored_instruction_rate",
      "AS cache_cliff_tasks",
      "AS cache_cliff_rate",
      "AS total_tokens",
      "AS tokens_per_task",
    ]) {
      expect(byHarness).toContain(col);
    }
    expect(byHarness).toContain("GROUP BY r.harness");
    expect(byHarness).not.toContain("{harness:String}");

    for (const mode of ["calendar", "active"] as const) {
      const drivers = overviewQueries(mode)["cost_drivers"]!;
      expect(drivers).toContain("AS verify_tasks");
      expect(drivers).toContain("AS verify_tokens");
      expect(drivers).toContain("AS verify_seconds");
      expect(drivers).toContain("AS prior_verify_seconds");
      expect(drivers).toContain("eligible_tasks AS (");
      expect(drivers).toContain(
        "INNER JOIN eligible_tasks AS t\n        ON t.harness = tc.harness AND t.task_id = tc.task_id",
      );
    }

    expect(VIEW_QUERIES.verification["kpi"]).toContain("AS duration_seconds");
    expect(VIEW_QUERIES.verification["verification_kinds"]).toContain(
      "AS total_duration_s",
    );
    const byProject = VIEW_QUERIES.verification["by_project"]!;
    for (const col of [
      "AS project_bucket",
      "AS bucket_class",
      "AS tasks",
      "AS edited_source_tasks",
      "AS verified_tasks",
      "AS verify_rate",
      "AS abandoned_red_verify",
      "AS gate_bypasses",
      "AS policy_blocked_calls",
      "AS verify_calls",
      "AS verify_duration_s",
    ]) {
      expect(byProject).toContain(col);
    }
    expect(byProject).toContain("eligible_tasks AS (");
    expect(byProject).toContain(
      "INNER JOIN eligible_tasks AS t\n            ON t.harness = tc.harness AND t.task_id = tc.task_id",
    );

    expect(SESSION_QUERIES["head_counts"]).toContain("AS host_name");
    expect(SESSION_QUERIES["head_counts"]).not.toMatch(
      /introspection\.(spans|logs)\b/,
    );
    expect(VIEW_QUERIES.friction["tasks"]).toContain(
      "SELECT harness, session_id, task_id, turn_index, project_bucket, bucket_class,",
    );
  });

  test("Wave 2D: safetyQueries supports task-type volume normalization, rule_id attribution, window_mode=active, hygiene=interactive, and scope_totals", () => {
    const defaultSafety = safetyQueries("calendar", "all");
    expect(defaultSafety["scope_totals"]).toContain("AS unfiltered_tool_calls");
    expect(defaultSafety["scope_totals"]).toContain("AS unfiltered_tasks");
    expect(defaultSafety["by_task_type"]).toContain("AS total_sessions");
    expect(defaultSafety["by_task_type"]).toContain("AS total_calls");
    expect(defaultSafety["by_task_type"]).toContain(
      "argMinIf(task_type, start_ts, task_type != '') AS task_type",
    );
    expect(defaultSafety["by_task_type"]).toContain("FROM session_meta");
    expect(defaultSafety["by_task_type"]).toContain(
      "round(1000.0 * e.total_events / nullIf(coalesce(d.total_calls, 0), 0), 2) AS rate_per_1k_calls",
    );
    expect(defaultSafety["by_tool"]).toContain("AS top_rule_id");
    expect(defaultSafety["by_tool"]).toContain(
      "arraySlice(arrayDistinct(groupArrayIf(toString(rule_id), rule_id != '')), 1, 3) AS rule_ids",
    );
    expect(defaultSafety["summary"]).not.toContain("is_clean_interactive");
    expect(defaultSafety["summary"]).not.toContain("active_days_ranked");
    expect(defaultSafety["by_kind"]).not.toContain("active_days_ranked");

    const activeInteractive = safetyQueries("active", "interactive");
    expect(activeInteractive["summary"]).toContain("active_days_ranked AS (");
    expect(activeInteractive["summary"]).toContain(
      "r.is_clean_interactive = 1",
    );
    expect(activeInteractive["summary"]).toContain(
      "td_hyg.is_clean_interactive = 1",
    );
    expect(activeInteractive["by_kind"]).toContain("active_days_ranked AS (");
    expect(activeInteractive["by_kind"]).toContain(
      "td_hyg.is_clean_interactive = 1",
    );
    expect(activeInteractive["daily"]).toContain("r.is_clean_interactive = 1");
    expect(activeInteractive["by_task_type"]).toContain(
      "is_clean_interactive = 1",
    );
    expect(activeInteractive["by_tool"]).toContain(
      "td_hyg.is_clean_interactive = 1",
    );
    expect(activeInteractive["sessions"]).toContain("is_clean_interactive = 1");

    expect(SESSION_QUERIES["safety"]).toContain("toString(rule_id) AS rule_id");
    expect(SESSION_SAFETY_PAGE_QUERIES.rows).toContain(
      "toString(rule_id) AS rule_id",
    );
  });

  test("context.uncached_sessions does not shadow project_bucket in session_meta WHERE", () => {
    const sql = VIEW_QUERIES.context["uncached_sessions"]!;
    const sessionMeta = sql
      .split("session_meta AS (")[1]!
      .split(")\nSELECT")[0]!;
    expect(sessionMeta).toContain(
      "argMax(project_bucket, start_ts) AS latest_project_bucket",
    );
    expect(sessionMeta).not.toContain(
      "argMax(project_bucket, start_ts) AS project_bucket",
    );
    expect(sql).toContain(
      "coalesce(m.latest_project_bucket, '') AS project_bucket",
    );
  });
});
