/**
 * Test fixtures and Python parity oracle scripts for `theme-queries` and `theme-audits`.
 */

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compareJson, formatDiffs } from "../../migration/compare";
import { type SqlRunner } from "../core/clickhouse";
import { type ThemeFilterSpec } from "./theme-queries";

const THIS_DIR = resolve(fileURLToPath(import.meta.url), "..");
const REPO_ROOT = resolve(THIS_DIR, "..", "..");
const PYTHON_BIN = resolve(REPO_ROOT, ".venv", "bin", "python");

export function runPythonJson(code: string, payload: unknown): unknown {
  const res = spawnSync(PYTHON_BIN, ["-c", code], {
    cwd: REPO_ROOT,
    input: JSON.stringify(payload),
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`Python failed (${res.status}): ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

export function assertZeroDiffs(
  expected: unknown,
  actual: unknown,
  label: string,
): number {
  const result = compareJson(expected, actual, {
    suite: label,
    floatEpsilon: 1e-9,
  });
  if (!result.matched) {
    throw new Error(`${label} parity diffs:\n${formatDiffs(result.diffs)}`);
  }
  return result.diffs.length;
}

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

export const PY_SQL_BUILDERS_SCRIPT = `
import json, sys
from agent_introspection.diagnosis import theme_queries as tq, theme_audits as ta, theme_rollups as tr
d = json.load(sys.stdin)
out = []
for s in d["specs"]:
    sp = tq._ThemeFilterSpec(
        days=s["days"],
        database=s.get("database", "introspection"),
        harness=s.get("harness", ""),
        since=s.get("since"),
        until=s.get("until"),
        hygiene=s.get("hygiene", ""),
        bucket_class=s.get("bucketClass", ""),
        include_unattributed=s.get("includeUnattributed", False),
        safety_families=tuple(s.get("safetyFamilies", ())),
        exclude_pii=s.get("excludePii", False),
        safety_tier=s.get("safetyTier", "all"),
    )
    b = s.get("bucket", "")
    out.append({
        "tasks": tq._theme_tasks_sql(sp, b, 500, ("2026-09-10 00:00:00", "t1", "claude-code", "s1")),
        "tools": tq._theme_tools_sql(sp, b),
        "outcomes": tq._theme_task_tool_outcomes_sql(sp, b),
        "clusters": tq._theme_error_clusters_sql(sp, b),
        "safety_ev": tq._theme_safety_events_sql(sp, b, limit=100, offset=50, use_live=False),
        "safety_ev_live": tq._theme_safety_events_sql(sp, b, limit=100, offset=0, use_live=True),
        "safety_daily": tq._theme_safety_daily_sql(sp, b, lookback_days=56, unbounded_lookback=False),
        "safety_daily_unb": tq._theme_safety_daily_sql(sp, b, lookback_days=None, unbounded_lookback=True),
        "sidecar": tq._theme_sidecar_judges_sql(sp, b),
        "probe_runs": ta._probe_runs_sql(sp, 14),
        "rollups": tr._theme_rollup_rows_sql(sp, b, lookback_days=56, unbounded_lookback=False),
        "rollups_unb": tr._theme_rollup_rows_sql(sp, b, lookback_days=None, unbounded_lookback=True),
    })
print(json.dumps(out))
`;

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

export const PY_LOADERS_SCRIPT = `
import json, sys
from agent_introspection.diagnosis import theme_queries as tq, theme_audits as ta
from agent_introspection.facts import store as facts
d = json.load(sys.stdin)
sp = tq._ThemeFilterSpec(days=14, hygiene="clean_interactive", safety_tier="compromise", exclude_pii=True)
def mk(items):
    it = iter(items)
    def run(sql):
        v = next(it, "")
        if isinstance(v, dict) and v.get("__err__"):
            raise facts.FactsError(v["__err__"])
        return v
    return run
tr = tq._theme_task_rows(mk(d["task_pages"]), sp, "", page_rows=2)
tq._attach_task_tool_outcomes(mk([d["outcome_rows"]]), sp, tr, "")
tq._SAFETY_EVENTS_PAGE_SIZE = 2
tq._SAFETY_EVENTS_MAX_PAGES = 2
il_s, he_s, au_s, lv_s = [], [], [], []
au_it = iter(d["audit_pages"])
print(json.dumps({
    "task_rows": tr,
    "sev_trunc": tq._theme_safety_events(mk(d["safety_pages"]), sp, ""),
    "sev_live_sc": tq._theme_safety_events(mk([]), tq._ThemeFilterSpec(days=14, hygiene="structural_clean"), "", use_live=True),
    "sev_err": tq._theme_safety_events(mk([{"__err__": "boom /Users/alice/x"}]), sp, ""),
    "sd_ok": tq._theme_safety_daily(mk([d["daily_rows"]]), sp, ""),
    "sd_err": tq._theme_safety_daily(mk([{"__err__": "timeout"}]), sp, ""),
    "err_cl": tq._theme_error_clusters(mk([d["cluster_rows"]]), sp, ""),
    "sj_ok": tq._theme_sidecar_judges(mk([d["sidecar_rows"]]), sp, ""),
    "il_ok": tq._theme_instruction_loads(lambda s: (il_s.append(s), d["il_rows"])[1], sp, "repo:a"),
    "he_ok": tq._theme_hook_executions(lambda s: (he_s.append(s), d["he_rows"])[1], sp, "repo:a"),
    "audit": ta._theme_telemetry_audit(lambda s: (au_s.append(s), next(au_it))[1], sp, "repo:a"),
    "probes": ta._theme_probe_runs(mk([d["probe_rows"]]), sp, 14),
    "lv": ta._labeler_version_regime_markers(lambda s: (lv_s.append(s), d["lv_rows"])[1], sp, "repo:a"),
    "sqls": {"il": il_s[0], "he": he_s[0], "audit": au_s, "lv": lv_s[0]},
}))
`;
