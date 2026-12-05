import { describe, expect, test } from "bun:test";
import { live } from "./clickhouse";
import {
  EVALUATION_PATH,
  GENERIC_CLASS,
  HARNESS_FILTER,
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

  test("policy_blocked appears only in the guardrails policy-refusal queries", () => {
    const allowed = [
      "guardrails.policy_refusals_by_tool",
      "guardrails.policy_refusals_daily",
      "guardrails.policy_refusals_kpi",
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
});
