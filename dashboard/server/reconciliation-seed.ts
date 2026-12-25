import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installStatements, splitStatements } from "../../packages/facts/store";
import type { Row } from "../src/contracts";
import type { Query } from "./clickhouse";

export const CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE";
const REPO_ROOT = resolve(import.meta.dir, "../..");

export function clickhouseContainer(): string {
  const name = process.env[CONTAINER_SETTING];
  if (!name) {
    throw new Error(
      `${CONTAINER_SETTING} names no ClickHouse container; run bash checks/run.sh install`,
    );
  }
  return name;
}

export async function execClickhouse(
  sql: string,
  params: Record<string, string> = {},
): Promise<string> {
  const args = [
    "docker",
    "exec",
    "-i",
    clickhouseContainer(),
    "clickhouse-client",
    ...Object.entries(params).map(([k, v]) => `--param_${k}=${v}`),
  ];
  const proc = Bun.spawn(args, {
    stdin: new TextEncoder().encode(sql),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const [out, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(stderr || `clickhouse exit ${code}`);
  return out;
}

export const budgetedQuery: Query = async (sql, params = {}) => {
  const url = new URL("http://127.0.0.1:8123/");
  url.searchParams.set("readonly", "2");
  url.searchParams.set("default_format", "JSON");
  url.searchParams.set("output_format_json_quote_64bit_integers", "0");
  url.searchParams.set("max_threads", "2");
  url.searchParams.set("max_block_size", "8192");
  url.searchParams.set("max_memory_usage", "268435456");
  url.searchParams.set("max_bytes_before_external_group_by", "134217728");
  url.searchParams.set("max_bytes_before_external_sort", "134217728");
  url.searchParams.set("max_execution_time", "10");
  url.searchParams.set("optimize_aggregation_in_order", "1");
  for (const [k, v] of Object.entries(params))
    url.searchParams.set(`param_${k}`, v);
  const proc = Bun.spawn(
    [
      "docker",
      "exec",
      clickhouseContainer(),
      "wget",
      "-qO-",
      "--content-on-error",
      "--post-data",
      sql,
      url.toString(),
    ],
    { stdout: "pipe", stderr: "pipe", timeout: 60_000 },
  );
  const [out, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      out.trim() || stderr.trim() || `clickhouse http exit ${code}`,
    );
  }
  return (JSON.parse(out) as { data: Row[] }).data;
};

export async function installFactsSchema(): Promise<void> {
  await execClickhouse("DROP DATABASE IF EXISTS introspection SYNC");
  const stubSql = readFileSync(
    resolve(REPO_ROOT, "tests/sandbox/signoz-stub.sql"),
    "utf8",
  );
  for (const stmt of splitStatements(stubSql)) {
    await execClickhouse(stmt);
  }
  const stmts = installStatements([
    "claude-code",
    "codex",
    "oh-my-pi",
    "antigravity-cli",
  ]);
  for (const stmt of stmts) {
    for (const part of splitStatements(stmt)) {
      await execClickhouse(part);
    }
  }
  await execClickhouse("SYSTEM STOP VIEWS");
}

const sumSeedField = (rows: readonly Record<string, unknown>[], key: string) =>
  rows.reduce((acc, r) => acc + Number(r[key] ?? 0), 0);

function deriveDailyRollupTotals(
  tasks: readonly Record<string, unknown>[],
  date: string,
  harness: string,
) {
  const matching = tasks.filter(
    (t) =>
      String(t["harness"]) === harness &&
      String(t["start_ts"] ?? "").slice(0, 10) === date,
  );
  const roots = matching.filter((t) => Number(t["is_subagent"] ?? 0) === 0);
  const children = matching.filter((t) => Number(t["is_subagent"] ?? 0) === 1);
  if (
    children.length > 0 &&
    roots.some((r) => Number(r["subagent_tokens"] ?? 0) > 0)
  ) {
    throw new Error(
      `reconciliation-seed invariant violated on ${date}: root tasks carry non-zero subagent_tokens alongside is_subagent=1 rows`,
    );
  }
  return {
    tasks: roots.length,
    input_tokens: sumSeedField(matching, "input_tokens"),
    output_tokens: sumSeedField(matching, "output_tokens"),
    subagent_tokens:
      sumSeedField(children, "input_tokens") +
      sumSeedField(children, "output_tokens") +
      sumSeedField(roots, "subagent_tokens"),
  };
}

function buildRollupSeed(
  now: Date,
  seededTasks: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const isoDay = (daysAgo: number) =>
    new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const rows: Record<string, unknown>[] = [];
  for (let d = 1; d <= 14; d += 1) {
    const day = isoDay(d);
    const derived = deriveDailyRollupTotals(seededTasks, day, "claude-code");
    rows.push({
      date: day,
      project_bucket: "repo-alpha",
      bucket_class: "code_repo",
      harness: "claude-code",
      model: "claude-opus-4-6",
      effort: "high",
      service_tier: "standard",
      is_clean_interactive: 1,
      tasks: derived.tasks,
      sessions: 1,
      structural_clean_tasks: 3,
      edited_source_tasks: 2,
      verified_tasks: 2,
      tool_calls: 40,
      explicit_outcome_calls: 38,
      failed_tool_calls: 2,
      policy_blocked_calls: 2,
      compaction_count: 2,
      inferred_compaction_count: 1,
      input_tokens: derived.input_tokens,
      cached_input: 320_000,
      output_tokens: derived.output_tokens,
      subagent_tokens: derived.subagent_tokens,
      errored_tokens: 10_000,
      v2_followup_labelled_tasks: 4,
      v2_assistant_correction_next_tasks: 1,
      corrected_next_den: 4,
      corrected_next_tasks: 1,
      session_ids: [`sess-alpha-${d}`],
    });
    rows.push({
      date: isoDay(d),
      project_bucket: "repo-alpha",
      bucket_class: "code_repo",
      harness: "codex_exec",
      model: "gpt-5.4",
      effort: "high",
      service_tier: "standard",
      is_clean_interactive: 0,
      tasks: 3,
      sessions: 1,
      tool_calls: 30,
      explicit_outcome_calls: 30,
      failed_tool_calls: 3,
      input_tokens: 150_000,
      output_tokens: 10_000,
      session_ids: [`sess-exec-${d}`],
    });
  }
  rows.push({
    date: isoDay(115),
    project_bucket: "repo-alpha",
    bucket_class: "code_repo",
    harness: "claude-code",
    model: "claude-opus-4-6",
    effort: "high",
    service_tier: "standard",
    is_clean_interactive: 1,
    tasks: 6,
    sessions: 2,
    edited_source_tasks: 3,
    verified_tasks: 2,
    tool_calls: 60,
    explicit_outcome_calls: 60,
    input_tokens: 600_000,
    output_tokens: 30_000,
    session_ids: ["sess-aged-115"],
  });
  return rows;
}

function buildTaskAndSafetySeed(now: Date): {
  tasks: Record<string, unknown>[];
  safety: Record<string, unknown>[];
} {
  const tsAt = (daysAgo: number, secOffset = 0) =>
    new Date(now.getTime() - daysAgo * 86_400_000 + secOffset * 1000)
      .toISOString()
      .replace("T", " ")
      .replace("Z", "");

  const tasks: Record<string, unknown>[] = [];
  for (let d = 1; d <= 14; d += 1) {
    for (let k = 0; k < 4; k += 1) {
      tasks.push({
        harness: "claude-code",
        session_id: `sess-alpha-${d}`,
        root_session_id: `sess-alpha-${d}`,
        task_id: `task-alpha-${d}-${k}`,
        is_subagent: 0,
        is_clean_interactive: 1,
        start_ts: tsAt(d, k * 60),
        end_ts: tsAt(d, k * 60 + 30),
        project_bucket: "repo-alpha",
        bucket_class: "code_repo",
        task_type: "bugfix",
        model: "claude-opus-4-6",
        effort: "high",
        service_tier: "standard",
        input_tokens: 100_000,
        output_tokens: 5_000,
        subagent_tokens: 0,
        total_tokens: 105_000,
      });
    }
    tasks.push({
      harness: "claude-code",
      session_id: `sess-alpha-sub-${d}`,
      root_session_id: `sess-alpha-${d}`,
      task_id: `task-sub-${d}`,
      is_subagent: 1,
      is_clean_interactive: 1,
      start_ts: tsAt(d, 10),
      end_ts: tsAt(d, 20),
      project_bucket: "repo-alpha",
      bucket_class: "code_repo",
      task_type: "bugfix",
      model: "claude-opus-4-6",
      input_tokens: 45_000,
      output_tokens: 5_000,
      total_tokens: 50_000,
    });
  }

  const safety: Record<string, unknown>[] = [];
  for (let i = 0; i < 110; i += 1) {
    safety.push({
      ts: tsAt(1, i),
      harness: "claude-code",
      session_id: "sess-alpha-1",
      project_bucket: "repo-alpha",
      bucket_class: "code_repo",
      event_family: i % 2 === 0 ? "pii_exposure" : "secret_exposure",
      kind: i % 2 === 0 ? "email" : "prefixed_key",
      surface: "tool_output",
      exposure_tier: i < 5 ? "test_fixture_warning" : "compromise",
      rule_id: "R1",
      detail: `evt-${i}`,
    });
  }
  for (let i = 0; i < 4; i += 1) {
    safety.push({
      ts: tsAt(1, 500 + i),
      harness: "codex_exec",
      session_id: "sess-exec-1",
      project_bucket: "repo-alpha",
      bucket_class: "code_repo",
      event_family: "secret_exposure",
      kind: "prefixed_key",
      surface: "tool_output",
      exposure_tier: "compromise",
      detail: `exec-${i}`,
    });
  }
  return { tasks, safety };
}

export async function seedReconciliationDatabase(now: Date): Promise<void> {
  await installFactsSchema();
  const { tasks, safety } = buildTaskAndSafetySeed(now);
  const rollups = buildRollupSeed(now, tasks);
  await execClickhouse(
    `INSERT INTO introspection.daily_anchor_rollups FORMAT JSONEachRow\n${rollups.map((r) => JSON.stringify(r)).join("\n")}`,
  );
  const recentCutoff = (
    await execClickhouse(
      "SELECT toString(toStartOfDay(now64(9), 'UTC') - INTERVAL 7 DAY)",
    )
  ).trim();
  const recentTasks = tasks.filter(
    (t) => String(t["start_ts"] ?? "") >= recentCutoff,
  );
  const historyTasks = tasks.filter(
    (t) => String(t["start_ts"] ?? "") < recentCutoff,
  );
  if (recentTasks.length > 0) {
    await execClickhouse(
      `INSERT INTO introspection.task_diagnostics_recent FORMAT JSONEachRow\n${recentTasks.map((r) => JSON.stringify(r)).join("\n")}`,
    );
  }
  if (historyTasks.length > 0) {
    await execClickhouse(
      `INSERT INTO introspection.task_diagnostics_history FORMAT JSONEachRow\n${historyTasks.map((r) => JSON.stringify(r)).join("\n")}`,
    );
  }
  await execClickhouse(
    `INSERT INTO introspection.safety_events_recent FORMAT JSONEachRow\n${safety.map((r) => JSON.stringify(r)).join("\n")}`,
  );
}
