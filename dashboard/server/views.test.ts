import { describe, expect, test } from "bun:test";
import { VERIFY_DEPTHS } from "../src/contracts";
import { live } from "./clickhouse";
import {
  BUCKET_CLASS_FILTER,
  BUCKET_FILTER,
  buildOverviewVerdict,
  escapeClickHouseString,
  EVALUATION_PATH,
  FACET_QUERIES,
  GENERIC_CLASS,
  HARNESS_FILTER,
  overviewQueries,
  overviewTrendsQuery,
  SESSION_QUERIES,
  VIEW_QUERIES,
} from "./views";

describe("view queries", () => {
  const all = [
    ...Object.values(VIEW_QUERIES).flatMap((queries) => Object.values(queries)),
    ...Object.values(SESSION_QUERIES),
  ];

  test("hook_rows is a view and is never read with FINAL", () => {
    for (const sql of all) expect(sql).not.toMatch(/hook_rows\s+FINAL/);
    expect(VIEW_QUERIES.provider["retries"]).toContain(
      "event_type = 'retry' AND attrs_string['phase'] = 'start'",
    );
  });

  test("view queries read snapshots and lookup views, never the raw spans or logs", () => {
    for (const sql of all)
      expect(sql).not.toMatch(/introspection\.(spans|logs)\b/);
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
    expect(VIEW_QUERIES.intent["recent"]).toContain(
      "l.harness IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1)",
    );
  });

  test("signals hidden on some machines are still queried, for machines that show them", () => {
    const text = all.join("\n");
    for (const column of [
      "cache_creation_input",
      "stream_disconnect",
      "response_model",
      "sandbox_outcome",
      "tps_p50",
    ])
      expect(text).toContain(column);
  });

  test("intent queries read task_labels snapshots with bound parameters", () => {
    const intent = VIEW_QUERIES.intent;
    expect(Object.keys(intent).toSorted()).toEqual([
      "correction_kind_totals",
      "correction_kinds",
      "daily",
      "effort_payoff",
      "kpi",
      "recent",
      "task_type_mix",
      "task_types",
    ]);
    for (const sql of Object.values(intent)) {
      expect(sql).toContain("introspection.task_labels_snapshot");
      expect(sql).toContain("{start:DateTime64(3, 'UTC')}");
      expect(sql).toContain("{harness:String}");
    }
    expect(intent["kpi"]).toContain(
      "countIf(harness != 'codex_exec' AND corrected_next IS NOT NULL)",
    );
    expect(live(intent)["kpi"]).toContain(
      "FROM introspection.task_labels WHERE",
    );
    for (const sql of Object.values(intent))
      expect(sql).not.toContain("session_project");
  });

  test("Claude Code reasoning comes from tasks, and failures cluster across harnesses", () => {
    expect(VIEW_QUERIES.effort["usage"]).toContain(
      "harness = 'claude-code' AND reasoning_tokens IS NOT NULL",
    );
    expect(VIEW_QUERIES.effort["daily_reasoning"]).toContain(
      "FROM introspection.task_outcomes_snapshot",
    );
    expect(VIEW_QUERIES.guardrails["bypass"]).not.toContain("codex%");
    expect(VIEW_QUERIES.recurrence["actionable"]).toContain(
      "GROUP BY tool_family, failure_class HAVING ((occurrences >= 3 AND tasks >= 2 AND days >= 2) OR (occurrences >= 5 AND tasks >= 3))",
    );
    for (const key of ["actionable", "actionable_summary"])
      expect(VIEW_QUERIES.recurrence[key]).toContain(
        `AND NOT match(failure_class, '${GENERIC_CLASS}')`,
      );
    expect(VIEW_QUERIES.tools["repeated_calls"]).toContain(
      "GROUP BY harness, task_id, tool, arguments_hash HAVING attempts >= 2\n    ORDER BY failed DESC, longest_run DESC, attempts DESC LIMIT 25",
    );
    expect(VIEW_QUERIES.interventions["cluster_daily"]).toContain(
      "GROUP BY day, harness, tool_family, failure_class",
    );
    expect(SESSION_QUERIES["tasks"]).toContain(
      "l.corrected_next AS corrected_next",
    );
  });

  test("failure signatures group by the full-line hash so a shared prefix does not merge", () => {
    const tools = VIEW_QUERIES.tools["signatures"];
    expect(tools).toContain(
      "argMax(failure_signature, (ts, session_id)) AS signature",
    );
    expect(tools).toContain(
      "if(failure_signature_hash != '', failure_signature_hash, failure_signature) AS signature_key",
    );
    expect(tools).toContain("GROUP BY harness, tool, signature_key");
  });

  test("evaluation workspaces are excluded by each tool call's working directory", () => {
    const path = `'${EVALUATION_PATH}'`;
    for (const key of ["clusters", "targets", "target_summary", "actionable"])
      expect(VIEW_QUERIES.recurrence[key]).toContain(
        `NOT match(c.workdir, ${path})`,
      );
    const text = Object.values(VIEW_QUERIES)
      .flatMap((queries) => Object.values(queries))
      .join("\n");
    expect(text).not.toContain("session_project");
    expect(text).not.toContain("project_root");
  });

  test("verification queries read only rows that carry the command shape", () => {
    for (const key of [
      "verification_kpi",
      "verification_kinds",
      "verification_caught",
      "gate_runs",
    ])
      expect(VIEW_QUERIES.guardrails[key]).toContain(
        "shape_v2 = 1 AND tool_family = 'shell'",
      );
  });

  test("policy_blocked appears only in the guardrails and verification policy-denial queries", () => {
    const allowed = [
      "guardrails.policy_refusals_by_tool",
      "guardrails.policy_refusals_daily",
      "guardrails.policy_refusals_kpi",
      "verification.policy_denials",
    ];
    const found: string[] = [];
    for (const [view, queries] of Object.entries(VIEW_QUERIES)) {
      for (const [key, sql] of Object.entries(queries)) {
        if (sql.includes("policy_blocked")) found.push(`${view}.${key}`);
      }
    }
    expect(found.toSorted()).toEqual(allowed);
    expect(VIEW_QUERIES.tools["kpi"]).toContain(
      "outcome IN ('succeeded', 'failed', 'aborted')",
    );
    expect(VIEW_QUERIES.guardrails["policy_refusals_by_tool"]).toContain(
      "count() OVER () AS total_rows",
    );
  });

  test("kind rows order by a fixed kind order, then harness order, never by value", () => {
    expect(VIEW_QUERIES.guardrails["verification_kinds"]).toMatch(
      /ORDER BY if\(indexOf\(\['unit_test'.*kind\).*indexOf\(\['oh-my-pi'/s,
    );
  });

  test("kind rows count the failures caught later in the same task", () => {
    const kinds = VIEW_QUERIES.guardrails["verification_kinds"]!;
    expect(kinds).toContain(
      "countIf(failed > 0 AND arrayExists(t -> t > first_failure, successes)) AS caught",
    );
    expect(kinds).toContain("coalesce(k.caught, 0) AS caught");
    expect(kinds).toContain("toString(max(ts)) AS last_seen");
    expect(kinds).toContain("k.harness = r.harness AND k.kind = r.kind");
    expect(VIEW_QUERIES.effort["intervals"]).toContain(
      "quantilesExact(0.25, 0.5, 0.75)",
    );
  });

  test("truncated cache.models and friction.tasks queries return total_rows", () => {
    expect(VIEW_QUERIES.cache["models"]).toContain(
      "count() OVER () AS total_rows",
    );
    expect(VIEW_QUERIES.friction["tasks"]).toContain(
      "count() OVER () AS total_rows",
    );
  });

  test("all daily chart queries standardize on UTC days", () => {
    const dailyQueries = [
      VIEW_QUERIES.cache["daily"],
      VIEW_QUERIES.effort["daily_tasks"],
      VIEW_QUERIES.effort["daily_reasoning"],
      VIEW_QUERIES.tools["daily"],
      VIEW_QUERIES.friction["daily"],
      VIEW_QUERIES.friction["daily_signals"],
      VIEW_QUERIES.guardrails["decisions_daily"],
      VIEW_QUERIES.guardrails["sandbox_daily"],
      VIEW_QUERIES.guardrails["policy_refusals_daily"],
      VIEW_QUERIES.provider["daily"],
      VIEW_QUERIES.provider["throughput_daily"],
      VIEW_QUERIES.recurrence["daily"],
      VIEW_QUERIES.intent["daily"],
      VIEW_QUERIES.overview["daily"],
      VIEW_QUERIES.verification["daily"],
      VIEW_QUERIES.cost["daily"],
      VIEW_QUERIES.interventions["cluster_daily"],
      VIEW_QUERIES.interventions["task_daily"],
      VIEW_QUERIES.interventions["baseline_daily"],
    ];
    for (const sql of dailyQueries) {
      expect(sql).toBeDefined();
      expect(sql).not.toContain("Europe/London");
    }
  });

  test("interventions cluster_daily buckets by task start_ts so midnight-spanning tasks count once", () => {
    const sql = VIEW_QUERIES.interventions["cluster_daily"]!;
    expect(sql).toContain("toString(toDate(t.start_ts)) AS day");
    expect(sql).toContain("FROM introspection.task_outcomes_snapshot");
    expect(sql).toContain("ON t.harness = f.harness AND t.task_id = f.task_id");
  });

  test("friction kpi derives observed components deterministically across all rows", () => {
    const sql = VIEW_QUERIES.friction["kpi"]!;
    expect(sql).not.toContain("any(friction_observed)");
    expect(sql).toContain("if(interrupted_den > 0, 'interrupt', '')");
    expect(sql).toContain("if(errored_den > 0, 'error', '')");
    expect(sql).toContain("if(follow_up_den > 0, 'follow_up', '')");
    expect(VIEW_QUERIES.friction["tasks"]).not.toContain("t.steered = 1");
    expect(VIEW_QUERIES.friction["where_to_look"]).not.toContain("steered = 1");
  });

  test("guardrails tool_decision queries exclude blank detail values", () => {
    for (const key of [
      "decisions",
      "decision_kpi",
      "decision_sources",
      "decisions_daily",
    ]) {
      expect(VIEW_QUERIES.guardrails[key]).toContain(
        "signal = 'tool_decision' AND detail != ''",
      );
    }
  });

  test("provider output-rate queries break down by model, require >=50 tokens for P50/P10, and guard <5 calls", () => {
    const latency = VIEW_QUERIES.provider["latency"]!;
    expect(latency).toContain("GROUP BY model ORDER BY calls DESC");
    expect(latency).not.toContain("GROUP BY harness, model");
    expect(latency).toContain("output_tokens >= 50");
    expect(latency).toContain(
      "sumIf(output_tokens, timed) / nullIf(sumIf(duration_seconds, timed), 0)",
    );
    expect(latency).toContain(
      "if(rate_calls >= 5, quantileExactIf(0.5)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p50",
    );
    expect(latency).toContain(
      "if(rate_calls >= 5, quantileExactIf(0.1)(output_tokens / duration_seconds, qualified), NULL) AS output_rate_p10",
    );
    expect(latency).toContain(
      "if(gen_calls >= 5, quantileExactIf(0.5)(output_tokens / (duration_seconds - ttft_seconds), gen_qualified), NULL) AS tps_p50",
    );

    const kpi = VIEW_QUERIES.provider["throughput_kpi"]!;
    expect(kpi).toContain("toStartOfHour(least(");
    expect(kpi).toContain("AS hour_output_rate");
    expect(kpi).toContain("AS output_rate");

    const daily = VIEW_QUERIES.provider["throughput_daily"]!;
    expect(daily).toContain("toString(toDate(ts)) AS day, model");
    expect(daily).toContain("GROUP BY day, model ORDER BY day, model");
  });

  test("task outcome reads use task_diagnostics bucket membership, so tasks resolved from scratch sessions to a repository are kept", () => {
    const reads = [
      ...all
        .join("\n")
        .matchAll(
          /FROM introspection\.task_outcomes_snapshot(?: AS (\w+))?[\s\S]*?\bWHERE ([^\n]*)/g,
        ),
    ].filter(([, , where]) => where!.includes("{start:DateTime64(3, 'UTC')}"));
    expect(reads.length).toBeGreaterThanOrEqual(15);
    for (const [, alias, where] of reads) {
      const prefix = alias ? `${alias}.` : "";
      expect(where).toContain(
        `(${prefix}harness, ${prefix}task_id) IN (SELECT harness, task_id FROM introspection.task_diagnostics_snapshot`,
      );
      expect(where!.match(/OR [\w.]+ = \{project_bucket:String\}/g)).toEqual([
        "OR project_bucket = {project_bucket:String}",
      ]);
    }
  });

  test("session-window bucket filtering resolves untasked Codex child sessions through codex_spawn_sessions to parent tasks", () => {
    const cacheKpi = VIEW_QUERIES.cache["kpi"]!;
    expect(cacheKpi).toContain("FROM introspection.codex_spawn_sessions AS s");
    expect(cacheKpi).toContain("LEFT ANTI JOIN");
    expect(cacheKpi).toContain(
      "ON w.harness = e.harness AND w.session_id = e.ancestor_session_id AND e.root_spawn_at >= w.start_at",
    );
    expect(cacheKpi).toContain("WHERE e.root_spawn_at <= w.end_at");
  });

  test("bucket filter helpers bind safely as no-ops when empty and escape ClickHouse strings", () => {
    expect(BUCKET_FILTER).toBe(
      "({project_bucket:String} = '' OR project_bucket = {project_bucket:String})",
    );
    expect(BUCKET_CLASS_FILTER).toBe(
      "({bucket_class:String} = '' OR bucket_class = {bucket_class:String})",
    );
    expect(escapeClickHouseString("a'b\\c")).toBe("a\\'b\\\\c");
    for (const sql of Object.values(VIEW_QUERIES).flatMap((queries) =>
      Object.values(queries),
    )) {
      expect(sql).toContain("{project_bucket:String}");
      expect(sql).toContain("{bucket_class:String}");
    }
  });

  test("overview queries compute calendar vs active trends over daily_anchor_rollups with harness scope and percentage rates", () => {
    const cal = overviewTrendsQuery("calendar");
    const act = overviewTrendsQuery("active");
    for (const sql of [cal, act]) {
      expect(sql).toContain(
        "FROM introspection.daily_anchor_rollups AS r FINAL",
      );
      expect(sql).toContain(
        "r.harness IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1) AND ({harness:String} = '' OR r.harness = {harness:String})",
      );
      expect(sql).toContain("r.project_bucket = {project_bucket:String}");
      expect(sql).toContain("r.bucket_class = {bucket_class:String}");
      expect(sql).toContain(
        "GROUP BY r.project_bucket, r.bucket_class, r.date",
      );
      expect(sql).toContain("r.tasks > 0 AND r.is_clean_interactive = 1");
      expect(sql).toContain(
        "r.date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)",
      );
      expect(sql).not.toContain("now()");
      expect(sql).not.toContain("daily_anchor_trends_calendar");
      expect(sql).not.toContain("daily_anchor_trends_active");
      expect(sql).toContain(
        "s.recent_failure_rate * 100.0 AS recent_failure_rate",
      );
      expect(sql).toContain(
        "s.prior_failure_rate * 100.0 AS prior_failure_rate",
      );
      expect(sql).toContain(
        "s.recent_verify_rate * 100.0 AS recent_verify_rate",
      );
      expect(sql).toContain("s.prior_verify_rate * 100.0 AS prior_verify_rate");
      expect(sql).toContain(
        "s.recent_correction_rate * 100.0 AS recent_correction_rate",
      );
      expect(sql).toContain(
        "s.prior_correction_rate * 100.0 AS prior_correction_rate",
      );
      for (const state of [
        "insufficient_history",
        "episodic_spike",
        "worsening_emerging",
        "improving_resolved",
        "improving_partial",
        "persistent_flat",
      ])
        expect(sql).toContain(`'${state}'`);
    }
    expect(cal).toContain("toLowCardinality('calendar') AS window_mode");
    expect(cal).toContain("a.ref_date - INTERVAL 55 DAY");
    expect(act).toContain("toLowCardinality('active_days') AS window_mode");
    expect(act).toContain("active_day_rank <= 56");

    const active = overviewQueries("active");
    expect(Object.keys(active).toSorted()).toEqual([
      "daily",
      "tier_summary",
      "trends",
    ]);
    expect(active["daily"]).toContain(
      "FROM introspection.daily_anchor_rollups AS r FINAL",
    );
    expect(active["tier_summary"]).toContain("GROUP BY r.bucket_class");
  });

  test("all daily_anchor_rollups queries qualify source columns with r. so aggregate aliases never shadow them", () => {
    const rollupQueries: [string, string][] = [
      ["facets.buckets", FACET_QUERIES["buckets"]!],
      ["facets.bucket_classes", FACET_QUERIES["bucket_classes"]!],
      ["overview.trends.calendar", overviewTrendsQuery("calendar")],
      ["overview.trends.active", overviewTrendsQuery("active")],
      ["overview.daily", VIEW_QUERIES.overview["daily"]!],
      ["overview.tier_summary", VIEW_QUERIES.overview["tier_summary"]!],
      ["cost.kpi", VIEW_QUERIES.cost["kpi"]!],
      ["cost.daily", VIEW_QUERIES.cost["daily"]!],
      ["cost.by_bucket", VIEW_QUERIES.cost["by_bucket"]!],
      ["cost.by_class", VIEW_QUERIES.cost["by_class"]!],
    ];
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
      "cost_usd",
      "subagent_cost_usd",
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

  test("verification queries cover all verify_depth values, post_edit_vcs_diff, abandoned_red_verify, and policy_denials", () => {
    const v = VIEW_QUERIES.verification;
    expect(Object.keys(v).toSorted()).toEqual([
      "abandoned_tasks",
      "daily",
      "kpi",
      "policy_denials",
      "vcs_diff",
      "verify_depth",
    ]);
    for (const depth of VERIFY_DEPTHS)
      expect(v["verify_depth"]).toContain(`'${depth}'`);
    expect(v["vcs_diff"]).toContain("post_edit_vcs_diff");
    for (const key of ["kpi", "daily", "abandoned_tasks"])
      expect(v[key]).toContain(
        "edited_source_code = 1 AND abandoned_red_verify = 1",
      );
    expect(VIEW_QUERIES.cache["kpi"]).toContain(
      "ASOF INNER JOIN (SELECT harness, session_id, toDateTime64(start_ts, 9, 'UTC') AS start_at",
    );
    expect(VIEW_QUERIES.cache["kpi"]).toContain(
      "WHERE x.at <= w.end_at AND ({project_bucket:String} = '' OR w.project_bucket = {project_bucket:String})",
    );
    expect(v["policy_denials"]).toContain("outcome = 'policy_blocked'");
    expect(v["daily"]).toContain(
      "FROM introspection.task_diagnostics_snapshot",
    );
  });

  test("cost queries use daily_anchor_rollups for spend and clamp session tail queries to 90 days", () => {
    const c = VIEW_QUERIES.cost;
    expect(Object.keys(c).toSorted()).toEqual([
      "by_bucket",
      "by_class",
      "daily",
      "kpi",
      "tail_sessions",
      "tail_summary",
    ]);
    for (const key of ["kpi", "daily", "by_bucket", "by_class"])
      expect(c[key]).toContain(
        "FROM introspection.daily_anchor_rollups AS r FINAL",
      );
    expect(c["kpi"]).toContain("r.subagent_cost_usd");
    expect(c["tail_summary"]).toContain("cost_usd >= 50.0");
    expect(c["tail_summary"]).toContain("duration_seconds >= 3600.0");
    expect(c["tail_sessions"]).toContain(
      "greatest({start:DateTime64(3, 'UTC')}, {end:DateTime64(3, 'UTC')} - INTERVAL 90 DAY, now64(3) - INTERVAL 90 DAY)",
    );
    for (const column of ["covered_start", "tail_unavailable", "tail_partial"])
      expect(c["tail_summary"]).toContain(`AS ${column}`);
    for (const key of ["tail_sessions", "tail_summary"]) {
      expect(c[key]).toContain("d.project_bucket = {project_bucket:String}");
      expect(c[key]).toContain("d.bucket_class = {bucket_class:String}");
      expect(c[key]).not.toMatch(/OR project_bucket = /);
      expect(c[key]).not.toMatch(/OR bucket_class = /);
    }
    expect(FACET_QUERIES["buckets"]).toContain(
      "FROM introspection.daily_anchor_rollups AS r FINAL",
    );
    expect(FACET_QUERIES["bucket_classes"]).toContain(
      "GROUP BY r.bucket_class",
    );
  });
});

describe("overview verdict builder", () => {
  test("returns insufficient when rollups are empty or all buckets lack history", () => {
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

  test("prioritizes worsening, then episodic, then improving, then flat", () => {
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
    expect(episodic.headline).toContain("1 bucket showing an episodic spike");

    const improving = buildOverviewVerdict(
      [
        {
          trend_state: "improving_partial",
          tasks: 35,
          recent_tasks: 12,
          active_days: 20,
        },
        {
          trend_state: "persistent_flat",
          tasks: 25,
          recent_tasks: 8,
          active_days: 15,
        },
      ],
      [],
      "active",
    );
    expect(improving.tone).toBe("improving");
    expect(improving.headline).toContain("1 bucket improving and 1 flat");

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
    expect(flat.headline).toContain("All 1 classified bucket steady");
  });
});
