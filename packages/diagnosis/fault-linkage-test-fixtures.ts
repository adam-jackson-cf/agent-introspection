/**
 * Deterministic fault-linkage fixture builders for `fault-linkage-bridges.test.ts`.
 */

import type * as fl from "./fault-linkage";

export interface FaultLinkageFixture {
  readonly e: fl.RawMapping[];
  readonly ev: fl.RawMapping[];
  readonly c: fl.RawMapping[];
  readonly cut: string;
}

export function buildFaultLinkageFixture(
  ts: (sec?: number) => string,
): FaultLinkageFixture {
  const D = 86400;
  const e: fl.RawMapping[] = [
    {
      project_bucket: "repo",
      commit_sha: "c0",
      commit_ts: ts(0),
      file_path: "./src/app.py",
      qualified_name: "app.run",
      change_type: "created",
      cognitive_delta: 2,
      sloc_delta: 20,
      session_id: "s0",
      harness: "claude-code",
      model: "claude-sonnet-4-6",
      effort: "high",
      post_compaction: true,
      commit_author_mode: "agent_matched",
    },
    {
      project_bucket: "repo",
      commit_sha: "c0",
      commit_ts: ts(0),
      file_path: "src/app.py",
      qualified_name: "app.other",
      change_type: "created",
      cognitive_delta: 1,
      sloc_delta: 5,
      session_id: "s0",
      harness: "codex-app-server",
      model: "gpt-5.4",
      effort: "medium",
      post_compaction: false,
    },
    {
      project_bucket: "repo",
      commit_sha: "c_t1",
      commit_ts: ts(7200),
      file_path: "tests/test_app.py",
      qualified_name: "test_run",
      is_test_file: true,
      sloc_delta: 8,
      session_id: "s0",
    },
    {
      project_bucket: "repo",
      commit_sha: "c1",
      commit_ts: ts(2 * D),
      file_path: "src/app.py",
      qualified_name: "app.run",
      cognitive_delta: 3,
      sloc_delta: 10,
      gross_churn_lines: 12,
      session_id: "s2",
    },
    {
      project_bucket: "repo",
      commit_sha: "c2",
      commit_ts: ts(5 * D),
      file_path: "src/app.py",
      qualified_name: "app.run",
      cognitive_delta: -4,
      sloc_delta: -6,
      session_id: "s3",
    },
    {
      project_bucket: "repo",
      commit_sha: "c3",
      commit_ts: ts(31 * D),
      file_path: "src/app.py",
      qualified_name: "app.run",
      cognitive_delta: 5,
      sloc_delta: 9,
      session_id: "s4",
    },
  ];
  const ev: fl.RawMapping[] = [
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(-1),
      event_kind: "tool_failure",
      session_id: "pre",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(0),
      event_kind: "tool_failure",
      session_id: "eq",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(1),
      event_kind: "AE-01",
      session_id: "s1",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(D),
      event_kind: "user_correction",
      session_id: "s1",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(D + 1),
      event_kind: "verify_failure",
      session_id: "s2",
      qualified_name: "app.run",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(7 * D),
      event_kind: "AE-05",
      session_id: "s3",
      qualified_name: "app.other",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(30 * D),
      event_kind: "AE-04",
      session_id: "s5",
    },
    {
      project_bucket: "repo",
      file_path: "src/app.py",
      ts: ts(30 * D + 1),
      event_kind: "build_error",
      session_id: "late",
    },
  ];
  const c: fl.RawMapping[] = [
    {
      project_bucket: "repo",
      commit_sha: "c1",
      commit_ts: ts(2 * D),
      file_path: "src/app.py",
      commit_kind: "fixup",
      churn_lines: 18,
      session_id: "s2",
      qualified_name: "app.run",
      touched_test_files: ["tests/test_edge.py"],
    },
    {
      project_bucket: "repo",
      commit_sha: "c_file",
      commit_ts: ts(10 * D),
      file_path: "src/app.py",
      is_revert: true,
      churn_lines: 7,
      session_id: "s6",
      touched_test_files: ["tests/test_int.py"],
    },
  ];
  return { e, ev, c, cut: ts(20 * D) };
}
