import type { Registry, Row } from "../../src/contracts";
import { FIXTURE_DAYS, SYNTH_HARNESSES } from "./fixtures-core";

export function matchPipelineQuery(
  sql: string,
  registry: Registry,
  params: Record<string, string>,
): Row[] | null {
  const harnessFilter = params["harness"] ?? "";
  const filterHarness = (rows: Row[]): Row[] =>
    harnessFilter
      ? rows.filter((r) => !("harness" in r) || r["harness"] === harnessFilter)
      : rows;

  if (sql.includes("FROM system.view_refreshes")) {
    if (sql.includes("countIf(stale = 1) AS failing"))
      return [{ total: 6, failing: 0, ok: 6 }];
    return [
      "load_spans",
      "sweep_spans",
      "load_logs",
      "sweep_logs",
      "refresh_daily_anchor_rollups",
      "refresh_task_diagnostics_snapshot",
    ].map((view) => ({
      view,
      status: "Scheduled",
      last_success: "2026-12-12 11:55:00",
      last_attempt: "2026-12-12 11:55:00",
      next_attempt: "2026-12-12 12:10:00",
      written_rows: 420,
      age_seconds: 300,
      stale: 0,
      refresh_error: 0,
      error_code: "",
      memory_limit: "",
      memory_request: "",
      error_summary: "",
      error_category: "",
    }));
  }
  if (sql.includes("AS max_lag_seconds")) {
    return [{ sources: 6, max_lag_seconds: 120, missing_facts: 0 }];
  }
  if (sql.includes("AS lag_seconds")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness, i) => ({
        harness,
        source: harness === "oh-my-pi" ? "spans" : "logs",
        source_latest: "2026-12-12 11:58:00",
        fact_latest: "2026-12-12 11:56:00",
        source_age_seconds: 120 + i * 15,
        lag_seconds: 120 + i * 10,
        facts_missing: 0,
      })),
    );
  }
  if (sql.includes("AS matching,") && sql.includes("AS window_label")) {
    return [
      {
        harnesses: SYNTH_HARNESSES.length,
        matching: SYNTH_HARNESSES.length,
        window_label: "Last 7 days",
      },
    ];
  }
  if (sql.includes("AS raw_operations")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness) => ({
        harness,
        raw_operations: 42,
        fact_operations: 42,
        raw_input: 420_000,
        fact_input: 420_000,
        raw_output: 62_000,
        fact_output: 62_000,
        raw_cached: 340_000,
        fact_cached: 340_000,
        ok: 1,
        window_start: "2026-12-05 11:50:00",
        window_end: "2026-12-12 11:50:00",
      })),
    );
  }
  return matchPipelineSecondary(sql, registry, filterHarness);
}

function matchPipelineSecondary(
  sql: string,
  registry: Registry,
  filterHarness: (rows: Row[]) => Row[],
): Row[] | null {
  if (sql.includes("AS unlinked_tokens")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness) => ({
        harness,
        usage_calls: 120,
        usage_sessions: 12,
        usage_tokens: 1_500_000,
        tasks: 52,
        task_sessions: 12,
        task_tokens: 1_490_000,
        unlinked_tokens: 10_000,
        unlinked_pct: 0.67,
      })),
    );
  }
  if (sql.includes("AS clean_rate")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness) => ({
        harness,
        rows: 500,
        clean_rows: 500,
        clean_rate: 1,
        violations: 0,
        forbidden_keys: 0,
        home_paths: 0,
        status_over_limit: 0,
      })),
    );
  }
  if (sql.includes("AS forbidden_keys") && sql.includes("AS long_status")) {
    return ["spans", "logs", "hook_events", "canonical_events"].map(
      (source) => ({
        source,
        rows: 1200,
        violations: 0,
        forbidden_keys: 0,
        home_paths: 0,
        long_status: 0,
      }),
    );
  }
  if (sql.includes("AS day, harness, count() AS n")) {
    return filterHarness(
      FIXTURE_DAYS.flatMap((day, i) =>
        SYNTH_HARNESSES.map((harness, j) => ({
          day,
          harness,
          n: 30 + ((i + j) % 8) * 5,
        })),
      ),
    );
  }
  if (sql.includes("AS eligible_prompts")) {
    return [
      {
        calls: 240,
        attempts: 248,
        retries: 8,
        retry_rate: 0.032,
        failed: 2,
        timed: 238,
        p50_latency_ms: 410,
        p95_latency_ms: 1180,
        cost_usd: 0.14,
        prompt_logs: 260,
        eligible_prompts: 250,
        labelled_prompts: 240,
        unlabelled_prompts: 10,
        labelled: 240,
        coverage_pct: 96,
        label_coverage_rate: 0.96,
        root_tasks: 260,
        labelled_tasks: 245,
        task_label_coverage_rate: 0.942,
        question_versions: 2,
        v1_rows: 40,
        v2_rows: 200,
      },
    ];
  }
  if (sql.includes("AS triggered_or_populated")) {
    return [
      {
        judgment: "corrected_next",
        primitive: "bool",
        cases: 240,
        v2_cases: 200,
        attempts: 244,
        failed_cases: 1,
        triggered_or_populated: 32,
        trigger_rate: 0.133,
        avg_confidence_or_score: 0.87,
      },
      {
        judgment: "ignored_instruction",
        primitive: "bool",
        cases: 240,
        v2_cases: 200,
        attempts: 242,
        failed_cases: 0,
        triggered_or_populated: 19,
        trigger_rate: 0.079,
        avg_confidence_or_score: 0.84,
      },
    ];
  }
  return matchPipelineTail(sql, registry, filterHarness);
}

function buildRouteCountRows(registry: Registry): Row[] {
  const routes = registry.routes;
  return SYNTH_HARNESSES.map((harness, hIdx) => {
    const row: Row = { harness };
    routes.forEach((_, rIdx) => {
      const active = !(hIdx === 5 && rIdx === 0);
      row[`t${rIdx}`] = active ? 25 : 0;
      row[`u${rIdx}`] = active ? 25 : 0;
      row[`f${rIdx}`] = "";
    });
    return row;
  });
}

function matchPipelineTail(
  sql: string,
  registry: Registry,
  filterHarness: (rows: Row[]) => Row[],
): Row[] | null {
  if (sql.includes("AS question_version")) {
    return [
      {
        question_version: "v2.1",
        judge_model: "synth-judge-mini",
        prompts: 200,
        decisions: 1800,
        first_seen: "2026-12-01 00:00:00",
        last_seen: "2026-12-12 11:50:00",
      },
    ];
  }
  if (sql.includes("AS judge_kind")) {
    return [
      {
        judge_kind: "task_outcome",
        calls: 42,
        fired: 6,
        fire_rate: 0.143,
        total_seconds: 18.4,
        cost_usd: 0.03,
      },
    ];
  }
  if (sql.includes("AS distinct_hosts")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness) => ({
        harness,
        calls: 420,
        with_host: 420,
        fill_rate: 1,
        distinct_hosts: 1,
      })),
    );
  }
  if (sql.includes("AS hook_only_sessions")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness) => ({
        harness,
        eligible_sessions: 14,
        hook_sessions: 14,
        otel_sessions: 14,
        matched_sessions: 14,
        hook_only_sessions: 0,
        otel_only_sessions: 0,
        hook_only_events: 0,
        parity_rate: 1,
        parity_applicability: "applicable",
      })),
    );
  }
  if (sql.includes("AS truncation_rate")) {
    return filterHarness(
      SYNTH_HARNESSES.map((harness) => ({
        harness,
        calls: 420,
        populated_calls: 416,
        null_calls: 4,
        null_rate: 0.0095,
        truncated_calls: 12,
        truncation_rate: 0.029,
      })),
    );
  }
  if (sql.includes("agent_introspection.spool_status")) {
    return [
      {
        host: "synth-host-1",
        reported_at: "2026-12-12 11:58:00",
        age_seconds: 120,
        pending: 0,
        rejected: 0,
        oldest_pending_seconds: 0,
        last_error_class: "",
        cli_version: "0.9.0",
        hooks_loaded: 140,
        hooks_received: 140,
        hooks_sent: 140,
      },
    ];
  }
  if (sql.includes("AS active_7d")) {
    return [
      {
        source: "logs",
        harness: "oh-my-pi",
        name: "synth.debug_ping",
        n: 4,
        active_7d: 1,
        last_seen: "2026-12-12 11:00:00",
      },
    ];
  }
  if (sql.includes("AS t0,")) return buildRouteCountRows(registry);
  return [];
}
