/**
 * Test fixtures and mock runner helpers for `theme-queries` and `theme-audits`.
 */

import { type SqlRunner } from "../core/clickhouse";
import { type ThemeFilterSpec } from "./theme-queries";

export function jsonLines(rows: readonly Record<string, unknown>[]): string {
  return rows.map((r) => JSON.stringify(r)).join("\n");
}

export function queueRunner(responses: readonly (string | Error)[]): SqlRunner {
  let idx = 0;
  return async () => {
    const next = responses[idx++];
    if (next instanceof Error) throw next;
    return next ?? "";
  };
}

export const SQL_PARITY_SPECS: readonly ThemeFilterSpec[] = [
  { days: 14 },
  {
    days: 30,
    database: "custom_db",
    harness: "codex",
    since: "2026-09-01T00:00:00Z",
    until: "2026-09-30T23:59:59Z",
    hygiene: "clean_interactive",
    bucketClass: "code_generation",
    includeUnattributed: true,
    safetyFamilies: ["secret_exposure", "sensitive_access"],
    excludePii: true,
    safetyTier: "compromise",
  },
  {
    days: 14,
    until: "2026-10-15T12:00:00Z",
    hygiene: "structural_clean",
    bucketClass: "code_repo",
    safetyTier: "test_fixture_warning",
  },
];

export const SQL_PARITY_BUCKETS = ["", "repo:app", ""] as const;

export function buildLoaderFixture() {
  return {
    task_pages: [
      jsonLines([
        {
          start_ts: "2026-10-01 00:00:00",
          task_id: "t1",
          harness: "claude-code",
          session_id: "s1",
        },
        {
          start_ts: "2026-10-01 00:01:00",
          task_id: "t2",
          harness: "claude-code",
          session_id: "s1",
        },
      ]),
      jsonLines([
        {
          start_ts: "2026-10-01 00:02:00",
          task_id: "t3",
          harness: "claude-code",
          session_id: "s2",
        },
      ]),
    ],
    outcome_rows: jsonLines([
      {
        harness: "claude-code",
        task_id: "t1",
        env_failure_calls: 2,
        unknown_outcome_calls: 1,
      },
    ]),
    safety_pages: [
      jsonLines([
        {
          project_bucket: "repo:a",
          event_family: "secret_exposure",
          exposure_tier: "compromise",
        },
        {
          project_bucket: "repo:a",
          event_family: "pii_exposure",
          exposure_tier: "compromise",
        },
      ]),
      jsonLines([
        {
          project_bucket: "repo:a",
          event_family: "sensitive_access",
          exposure_tier: "test_fixture_warning",
        },
        {
          project_bucket: "",
          event_family: "sensitive_access",
          exposure_tier: "compromise",
        },
      ]),
    ],
    daily_rows: jsonLines([
      { date: "2026-10-01", project_bucket: "repo:a", th13_affected_calls: 3 },
      { date: "bad", project_bucket: "repo:a", th13_affected_calls: 1 },
    ]),
    cluster_rows: jsonLines([
      {
        project_bucket: "repo:a",
        failure_signature: "ENOENT /tmp/a.txt",
        command_head: "cat",
        error_category: "not_found",
        harness: "claude-code",
        calls: 4,
      },
      {
        project_bucket: "repo:a",
        failure_signature: "ENOENT /tmp/b.txt",
        command_head: "cat",
        error_category: "not_found",
        harness: "claude-code",
        calls: 3,
      },
    ]),
    sidecar_rows: jsonLines([
      {
        project_bucket: "repo:a",
        judge_name: "jev",
        calls: 5,
        seconds: 2.5,
        cost_usd: 0.01,
        fire_count: 1,
      },
    ]),
    il_rows: jsonLines([
      {
        project_bucket: "repo:a",
        load_kind: "skill",
        target_name: "test-guidance",
        loads: 4,
        context_chars: 800,
      },
    ]),
    he_rows: jsonLines([
      {
        project_bucket: "repo:a",
        harness: "claude-code",
        hook_name: "rails",
        hook_event: "PreToolUse",
        invocations: 5,
        blocks: 1,
      },
    ]),
    audit_pages: [
      jsonLines([
        {
          project_bucket: "repo:a",
          total_tasks: 10,
          labelled_tasks: 8,
          v2_labelled_tasks: 6,
        },
      ]),
      jsonLines([
        {
          project_bucket: "repo:a",
          tool_call_rows: 20,
          host_name_filled_rows: 15,
          output_length_null_rows: 4,
          output_length_truncated_rows: 2,
        },
      ]),
      jsonLines([
        {
          project_bucket: "repo:a",
          hook_sessions: 10,
          otel_sessions: 8,
          hook_otel_matched_sessions: 6,
        },
      ]),
    ],
    probe_rows: jsonLines([
      { probe_id: "p1", runs: 4, completed_runs: 4, pass_rate: 0.75 },
      { ignored: 1 },
    ]),
    lv_rows: jsonLines([
      {
        project_bucket: "repo:a",
        day: "2026-10-01",
        classifier_version: 1,
        question_version: "q1",
        label_rows: 5,
      },
      {
        project_bucket: "repo:a",
        day: "2026-10-02",
        classifier_version: 2,
        question_version: "q2",
        label_rows: 5,
      },
    ]),
  };
}
