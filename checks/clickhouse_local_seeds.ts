import { SNAPSHOTS, upstreamViews } from "../packages/facts/schema";

export const SMOKE_HARNESSES = [
  "claude-code",
  "codex_exec",
  "oh-my-pi",
  "antigravity-cli",
] as const;

const pad2 = (n: number): string => String(n).padStart(2, "0");

function formatUtcBase(dt: Date): string {
  return (
    `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())} ` +
    `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}`
  );
}

function formatUtcDate(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function jsonInsert(
  table: string,
  rows: readonly Record<string, unknown>[],
): string {
  const payload = rows.map((row) => JSON.stringify(row)).join("\n");
  return `INSERT INTO introspection.${table} FORMAT JSONEachRow\n${payload}`;
}

function spanRows(nowIso: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < SMOKE_HARNESSES.length; i += 1) {
    const idx = i + 1;
    const harness = SMOKE_HARNESSES[i]!;
    const rootSid = `smoke-${harness}-root`;
    const subSid = `smoke-${harness}-sub`;
    const traceId = idx.toString(16).padStart(32, "0");
    const rootSpanId = idx.toString(16).padStart(16, "0");
    const subSpanId = (idx + 100).toString(16).padStart(16, "0");
    rows.push({
      harness,
      ts: nowIso,
      trace_id: traceId,
      span_id: rootSpanId,
      parent_span_id: "",
      name: harness === "codex_exec" ? "session_task.turn" : "agent.turn",
      duration_ns: 1_500_000_000,
      has_error: false,
      status_code: "OK",
      status_message: "",
      attrs_string: {
        "session.id": rootSid,
        cwd: "/workspace/demo-repo",
        "gen_ai.request.model": "claude-sonnet-4-5",
      },
      attrs_number: {
        "gen_ai.usage.input_tokens": 1200.0,
        "gen_ai.usage.output_tokens": 300.0,
      },
      attrs_bool: {},
    });
    rows.push({
      harness,
      ts: nowIso,
      trace_id: traceId,
      span_id: subSpanId,
      parent_span_id: rootSpanId,
      name: "tool.execute",
      duration_ns: 250_000_000,
      has_error: true,
      status_code: "ERROR",
      status_message: "policy blocked [rule_id=deny_secret_read]",
      attrs_string: {
        "session.id": subSid,
        "parent.session.id": rootSid,
        cwd: "/workspace/demo-repo",
        "tool.name": "bash",
        rule_id: "deny_secret_read",
        is_subagent: "true",
      },
      attrs_number: {},
      attrs_bool: { is_subagent: true },
    });
  }
  return rows;
}

function logRows(nowIso: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < SMOKE_HARNESSES.length; i += 1) {
    const idx = i + 1;
    const harness = SMOKE_HARNESSES[i]!;
    const sid = `smoke-${harness}-root`;
    const traceId = idx.toString(16).padStart(32, "0");
    const rootSpanId = idx.toString(16).padStart(16, "0");
    const subSpanId = (idx + 100).toString(16).padStart(16, "0");
    rows.push({
      harness,
      ts: nowIso,
      log_id: `smoke-log-tool-${idx}`,
      trace_id: traceId,
      span_id: rootSpanId,
      event_name:
        harness === "codex_exec" ? "codex.tool_result" : "tool_result",
      severity: "INFO",
      attrs_string: {
        "session.id": sid,
        cwd: "/workspace/demo-repo",
        tool_name: "bash",
        success: "true",
        command_head: "bun",
      },
      attrs_number: { duration_ms: 180.0 },
      attrs_bool: { success: true },
    });
    rows.push({
      harness,
      ts: nowIso,
      log_id: `smoke-log-safety-${idx}`,
      trace_id: traceId,
      span_id: subSpanId,
      event_name: "tool_decision",
      severity: "WARN",
      attrs_string: {
        "session.id": sid,
        cwd: "/workspace/demo-repo",
        tool_name: "bash",
        decision: "reject",
        source: "policy:deny_secret_read",
        rule_id: "deny_secret_read",
      },
      attrs_number: {},
      attrs_bool: {},
    });
  }
  return rows;
}

function auxInserts(nowIso: string, nowMs: string): string[] {
  const hooks = SMOKE_HARNESSES.map((harness, i) => ({
    event_id: `smoke-hook-${i + 1}`,
    producer: harness,
    session_id: `smoke-${harness}-root`,
    event_type: "PreToolUse",
    occurred_at: nowMs,
    attrs_string: {
      cwd: "/workspace/demo-repo",
      tool_name: "bash",
      decision: "block",
      rule_id: "deny_force_push",
    },
    attrs_number: { duration_ms: 12.0 },
    host: "smoke-host",
  }));
  const canonical = SMOKE_HARNESSES.map((harness, i) => ({
    event_id: `smoke-canon-${i + 1}`,
    schema: "ai.canonical.v1",
    event_type: "tool_call",
    ts: nowMs,
    harness,
    harness_version: "1.0.0",
    host_id: "smoke-host",
    session_id: `smoke-${harness}-root`,
    root_session_id: `smoke-${harness}-root`,
    turn_id: `turn-${i + 1}`,
    workdir: "/workspace/demo-repo",
    source_mode: "hook",
    payload_json: JSON.stringify({ tool: "bash", outcome: "succeeded" }),
  }));
  const labels = SMOKE_HARNESSES.map((harness, i) => ({
    harness,
    session_id: `smoke-${harness}-root`,
    prompt_key: `pk-${i + 1}`,
    prompt_id: `pid-${i + 1}`,
    ts: nowIso,
    prompt_length: 48,
    attempts: 1,
    status: "ok",
    reason: "",
    task_type: "bugfix",
    task_type_confidence: 0.9,
    correction: 0.0,
    correction_kind: "",
    sentiment: "neutral",
    sentiment_confidence: 0.85,
    classifier_model: "smoke-judge",
    classifier_version: 2,
    classified_at: nowMs,
  }));
  const probes = SMOKE_HARNESSES.map((harness, i) => ({
    run_id: `smoke-probe-${i + 1}`,
    ts: nowMs,
    suite_version: "v1",
    probe_id: "verify_after_edit",
    harness,
    harness_version: "1.0.0",
    model: "claude-sonnet-4-5",
    response_model: "claude-sonnet-4-5",
    effort: "medium",
    passed: 1,
    proactive_passed: 1,
    read_before_edit: 1,
    verified_after_edit: 1,
    score: 1.0,
    duration_seconds: 4.2,
    model_steps: 3,
    details_json: "{}",
    execution_status: "ok",
  }));
  return [
    jsonInsert("hook_events", hooks),
    jsonInsert("canonical_events", canonical),
    jsonInsert("prompt_labels", labels),
    jsonInsert("probe_runs", probes),
  ];
}

function rollupRows(now: Date): Record<string, unknown>[] {
  const dayMs = 86_400_000;
  const days = [
    formatUtcDate(new Date(now.getTime() - dayMs)),
    formatUtcDate(new Date(now.getTime() - 21 * dayMs)),
  ];
  const rows: Record<string, unknown>[] = [];
  for (const date of days) {
    for (const harness of SMOKE_HARNESSES) {
      rows.push({
        date,
        project_bucket: "demo-repo",
        bucket_class: "code_repo",
        harness,
        model: "claude-sonnet-4-5",
        effort: "medium",
        service_tier: "standard",
        is_clean_interactive: 1,
        tasks: 4,
        sessions: 2,
        structural_clean_tasks: 4,
        edited_source_tasks: 3,
        verified_tasks: 3,
        tool_calls: 16,
        explicit_outcome_calls: 16,
        failed_tool_calls: 1,
        input_tokens: 24000,
        cached_input: 18000,
        output_tokens: 4000,
        cost_usd: 0.12,
        duration_seconds: 45.0,
        session_ids: [`smoke-${harness}-root`],
      });
    }
  }
  return rows;
}

export function buildSeedStatements(now: Date = new Date()): string[] {
  const base = formatUtcBase(now);
  const nowIso = `${base}.000000000`;
  const nowMs = `${base}.000`;
  const statements: string[] = [
    jsonInsert("spans", spanRows(nowIso)),
    jsonInsert("logs", logRows(nowIso)),
    ...auxInserts(nowIso, nowMs),
    "INSERT INTO introspection.session_buckets_cache SELECT * FROM introspection.session_buckets",
    "INSERT INTO introspection.codex_session_harnesses_cache SELECT * FROM introspection.codex_session_harnesses",
    "INSERT INTO introspection.codex_spawn_sessions_cache SELECT * FROM introspection.codex_spawn_sessions",
  ];
  const primarySnaps = SNAPSHOTS.filter((s) => upstreamViews(s).length === 0);
  const compositeSnaps = SNAPSHOTS.filter((s) => upstreamViews(s).length > 0);
  for (const snap of [...primarySnaps, ...compositeSnaps]) {
    statements.push(
      `INSERT INTO introspection.${snap.view}_recent SELECT * FROM introspection.${snap.view}`,
    );
  }
  const today = formatUtcDate(now);
  statements.push(jsonInsert("daily_anchor_rollups", rollupRows(now)));
  statements.push(
    jsonInsert(
      "daily_route_counts",
      SMOKE_HARNESSES.map((harness) => ({
        date: today,
        source: "logs",
        route: "tool_result",
        harness,
        total_rows: 2,
        unexplained_rows: 0,
      })),
    ),
    jsonInsert(
      "daily_ingest_counts",
      SMOKE_HARNESSES.map((harness) => ({
        date: today,
        source: "logs",
        harness,
        rows: 2,
      })),
    ),
    jsonInsert("daily_unrouted_counts", [
      {
        date: today,
        source: "logs",
        harness: "claude-code",
        name: "smoke.unrouted",
        rows: 1,
        last_seen: nowMs,
      },
    ]),
    jsonInsert(
      "daily_pipeline_sanitization",
      SMOKE_HARNESSES.map((harness) => ({
        date: today,
        source: "logs",
        harness,
        rows: 2,
        clean_rows: 2,
        forbidden_keys: 0,
        long_status: 0,
        home_paths: 0,
      })),
    ),
  );
  return statements;
}
