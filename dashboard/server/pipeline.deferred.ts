import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Row } from "../src/contracts";
import { LOADERS, PARITY, SANITIZATION_BY_HARNESS } from "./pipeline";
import { PIPELINE_RAW_SPOOL } from "./record-route";
import { safetyByKindQuery, safetySummaryQuery, VIEW_QUERIES } from "./views";

const CONTAINER_SETTING = "AGENT_INTROSPECTION_TEST_CLICKHOUSE";

const container = (): string => {
  const name = process.env[CONTAINER_SETTING];
  if (!name) {
    throw new Error(
      `${CONTAINER_SETTING} names no ClickHouse container; run bash checks/run.sh install, which starts one`,
    );
  }
  return name;
};

async function clickhouse(
  sql: string,
  params: Record<string, string> = {},
): Promise<string> {
  const args = [
    "docker",
    "exec",
    "-i",
    container(),
    "clickhouse-client",
    ...Object.entries(params).map(([key, value]) => `--param_${key}=${value}`),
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
  if (code !== 0) throw new Error(stderr);
  return out;
}

test("loader errors expose bounded diagnostics without returning the exception", async () => {
  const fixture =
    "(SELECT 'introspection' AS database, 'sweep_logs' AS view, 'Scheduled' AS status, now() AS last_success_time, now() AS last_refresh_time, now() + INTERVAL 1 HOUR AS next_refresh_time, 0 AS written_rows, concat('Code: 241. maximum: 1.50 GiB, attempt to allocate chunk of 5.66 MiB. ', repeat('private fixture ', 30000)) AS exception)";
  const result = await clickhouse(
    LOADERS.replace("FROM system.view_refreshes", "FROM " + fixture) +
      " FORMAT JSONEachRow",
  );
  expect(JSON.parse(result)).toMatchObject({
    stale: 1,
    refresh_error: 1,
    error_code: "241",
    memory_limit: "1.50 GiB",
    memory_request: "5.66 MiB",
  });
  expect(result).not.toContain("private fixture");
  expect(JSON.parse(result)).not.toHaveProperty("exception");
});

const ns = (ago: number) =>
  `toUInt64(toUnixTimestamp(now() - INTERVAL ${ago} SECOND)) * 1000000000`;

const spoolLogTuple = (
  kind: "beat" | "record",
  host: string,
  observedAgo: number,
  producedAgo: number,
  opts: {
    sentTotal?: number;
    pending?: number;
    rejected?: number;
    oldestPending?: number;
    eventId?: string;
    cliVersion?: string;
  } = {},
): string => {
  const body =
    kind === "beat"
      ? JSON.stringify({
          schema: "agent-introspection.spool-status/1",
          pending: opts.pending ?? 0,
          rejected: opts.rejected ?? 0,
          oldest_pending_seconds: opts.oldestPending ?? 0,
          last_error_class: "",
          cli_version: opts.cliVersion ?? "0.9.0",
          sent_total: { "hook-event": opts.sentTotal ?? 0 },
        })
      : JSON.stringify({
          schema: "agent-introspection.hook-event/1",
          event_id: opts.eventId ?? "",
        });
  const event =
    kind === "beat"
      ? "agent_introspection.spool_status"
      : "agent_introspection.hook_event";
  return `(${ns(producedAgo)}, ${ns(observedAgo)}, '${body}', map('service.name', 'agent-introspection', 'host.name', '${host}'), map('event.name', '${event}'))`;
};

const extractViewBody = (viewName: string): string => {
  const viewsFile = readFileSync(
    resolve(
      import.meta.dir,
      "../../src/agent_introspection/facts/sql/003_views.sql",
    ),
    "utf8",
  );
  const match = new RegExp(
    `CREATE OR REPLACE VIEW introspection\\.${viewName}[\\s\\S]*?\\nAS\\n([\\s\\S]*?);(?:\\n|$)`,
  ).exec(viewsFile);
  expect(match).not.toBeNull();
  return match![1]!;
};

describe("pipeline_raw_spool view against a ClickHouse server", () => {
  test("computes stale unknown state, out-of-order arrival windows, counter resets, and facts-loading gaps", async () => {
    const spoolDb = `spool_deferred_${process.pid}_${Date.now()}`;
    const hour = 3600;
    const rawRows = [
      // Active host: out-of-order beats + counter reset (100 -> 130 -> 20 => 30 + 20 = 50 sent)
      // plus a fresh reporting status heartbeat at 60s ago (outside the 5m delivery window).
      spoolLogTuple("beat", "active-host", 5 * hour, 5 * hour, {
        sentTotal: 100,
      }),
      spoolLogTuple("beat", "active-host", 2 * hour, 4 * hour, {
        sentTotal: 130,
      }),
      spoolLogTuple("beat", "active-host", 3 * hour, 3 * hour, {
        sentTotal: 20,
      }),
      spoolLogTuple("beat", "active-host", 60, 60, {
        sentTotal: 25,
        pending: 1,
        rejected: 0,
        oldestPending: 12,
      }),
      // Hook records: old-producer inside arrival window (loaded), normal inside window (unloaded),
      // and pre-window (excluded).
      spoolLogTuple("record", "active-host", 3.5 * hour, 3 * 24 * hour, {
        eventId: "ev-loaded-old-prod",
      }),
      spoolLogTuple("record", "active-host", 3.5 * hour, 3.5 * hour, {
        eventId: "ev-unloaded-gap",
      }),
      spoolLogTuple("record", "active-host", 6 * hour, 6 * hour, {
        eventId: "ev-before-window",
      }),
      // Stale host: latest heartbeat > 300s ago -> state='unknown' and NULL backlog metrics.
      spoolLogTuple("beat", "stale-host", 600, 600, {
        sentTotal: 40,
        pending: 7,
        rejected: 2,
        oldestPending: 90,
      }),
    ].join(", ");
    const viewBody = extractViewBody("pipeline_raw_spool")
      .replaceAll("signoz_logs.distributed_logs_v2", `${spoolDb}.raw_logs`)
      .replaceAll("introspection.hook_events", `${spoolDb}.hook_events`);
    try {
      for (const ddl of [
        `CREATE DATABASE ${spoolDb}`,
        `CREATE TABLE ${spoolDb}.raw_logs ENGINE = MergeTree ORDER BY tuple() AS SELECT * FROM values('timestamp UInt64, observed_timestamp UInt64, body String, resources_string Map(String, String), attributes_string Map(String, String)', ${rawRows})`,
        `CREATE TABLE ${spoolDb}.hook_events ENGINE = ReplacingMergeTree ORDER BY event_id AS SELECT 'ev-loaded-old-prod' AS event_id`,
        `CREATE OR REPLACE VIEW ${spoolDb}.pipeline_raw_spool AS\n${viewBody}`,
      ])
        await clickhouse(ddl);

      const out = await clickhouse(
        `${PIPELINE_RAW_SPOOL.replaceAll("introspection.", `${spoolDb}.`)} FORMAT JSONEachRow`,
      );
      const rows = out
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Row);

      const active = rows.find((row) => row["host"] === "active-host");
      const stale = rows.find((row) => row["host"] === "stale-host");
      expect(active).toMatchObject({
        host: "active-host",
        state: "reporting",
        pending: 1,
        rejected: 0,
        oldest_pending_seconds: 12,
        hooks_sent: 50,
        hooks_received: 2,
        hooks_loaded: 1,
      });
      expect(stale).toMatchObject({
        host: "stale-host",
        state: "unknown",
        pending: null,
        rejected: null,
        oldest_pending_seconds: null,
        hooks_sent: 0,
        hooks_received: 0,
        hooks_loaded: 0,
      });
    } finally {
      await clickhouse(`DROP DATABASE IF EXISTS ${spoolDb} SYNC`);
    }
  }, 120000);
});

describe("source parity against a ClickHouse server", () => {
  test("antigravity-cli deduplicates chat spans, reconciles uncached and total input forms, and excludes zero-token spans", async () => {
    const emptyLogs =
      "(SELECT toUInt64(0) AS timestamp, CAST(map(), 'Map(LowCardinality(String), String)') AS attributes_string, CAST(map(), 'Map(LowCardinality(String), Float64)') AS attributes_number, CAST('{}', 'JSON') AS resource WHERE 0)";
    const rawSpans = `(
      SELECT toDateTime64('2026-12-01 10:00:01.000', 9, 'UTC') AS timestamp, 'antigravity-cli' AS serviceName, 'c1' AS spanID,
        CAST(map('gen_ai.operation.name', 'chat', 'gen_ai.conversation.id', 'conv-a', 'gen_ai.request.model', 'gemini-3-pro', 'gen_ai.response.model', 'gemini-3-pro'), 'Map(LowCardinality(String), String)') AS attributes_string,
        CAST(map('gen_ai.usage.input_tokens', toFloat64(1000), 'gen_ai.usage.cache_read.input_tokens', toFloat64(400), 'agy.usage.uncached_input_tokens', toFloat64(600), 'gen_ai.usage.output_tokens', toFloat64(200)), 'Map(LowCardinality(String), Float64)') AS attributes_number
      UNION ALL
      -- Duplicate copy of c1 should be deduplicated by spanID.
      SELECT toDateTime64('2026-12-01 10:00:01.000', 9, 'UTC'), 'antigravity-cli', 'c1',
        CAST(map('gen_ai.operation.name', 'chat', 'gen_ai.conversation.id', 'conv-a', 'gen_ai.request.model', 'gemini-3-pro', 'gen_ai.response.model', 'gemini-3-pro'), 'Map(LowCardinality(String), String)'),
        CAST(map('gen_ai.usage.input_tokens', toFloat64(1000), 'gen_ai.usage.cache_read.input_tokens', toFloat64(400), 'agy.usage.uncached_input_tokens', toFloat64(600), 'gen_ai.usage.output_tokens', toFloat64(200)), 'Map(LowCardinality(String), Float64)')
      UNION ALL
      -- Legacy span without agy.usage.uncached_input_tokens adds cache_read into total input (300 + 100 = 400).
      SELECT toDateTime64('2026-12-01 10:00:20.000', 9, 'UTC'), 'antigravity-cli', 'c2',
        CAST(map('gen_ai.operation.name', 'chat', 'gen_ai.conversation.id', 'conv-a', 'gen_ai.response.model', 'gemini-3-pro'), 'Map(LowCardinality(String), String)'),
        CAST(map('gen_ai.usage.input_tokens', toFloat64(300), 'gen_ai.usage.cache_read.input_tokens', toFloat64(100), 'gen_ai.usage.output_tokens', toFloat64(50)), 'Map(LowCardinality(String), Float64)')
      UNION ALL
      -- Zero-token cancelled chat span must be excluded.
      SELECT toDateTime64('2026-12-01 10:02:01.000', 9, 'UTC'), 'antigravity-cli', 'c3',
        CAST(map('gen_ai.operation.name', 'chat', 'gen_ai.conversation.id', 'conv-a', 'gen_ai.request.model', 'gemini-3-flash'), 'Map(LowCardinality(String), String)'),
        CAST(map('gen_ai.usage.input_tokens', toFloat64(0), 'gen_ai.usage.output_tokens', toFloat64(0)), 'Map(LowCardinality(String), Float64)')
    )`;
    const factRows = `(
      SELECT 'antigravity-cli' AS harness, toDateTime64('2026-12-01 10:00:01.000', 9, 'UTC') AS ts,
        toFloat64(1000) AS input_tokens, toFloat64(400) AS cached_input, toFloat64(200) AS output_tokens
      UNION ALL
      SELECT 'antigravity-cli', toDateTime64('2026-12-01 10:00:20.000', 9, 'UTC'),
        toFloat64(400), toFloat64(100), toFloat64(50)
    )`;
    const harnesses = `(SELECT 'antigravity-cli' AS harness, toUInt8(1) AS enabled)`;

    const viewsFile = readFileSync(
      resolve(
        import.meta.dir,
        "../../src/agent_introspection/facts/sql/003_views.sql",
      ),
      "utf8",
    );
    const parityViewMatch =
      /CREATE OR REPLACE VIEW introspection\.pipeline_raw_parity[\s\S]*?\nAS\n([\s\S]*?);\n/.exec(
        viewsFile,
      );
    expect(parityViewMatch).not.toBeNull();
    const parityViewBody = parityViewMatch![1]!
      .replaceAll("{canonical_log_service}", "resource.`service.name`::String")
      .replaceAll("signoz_logs.distributed_logs_v2", emptyLogs)
      .replaceAll("signoz_traces.distributed_signoz_index_v3", rawSpans);

    const sql =
      PARITY.replaceAll(
        "introspection.pipeline_raw_parity",
        `(${parityViewBody})`,
      )
        .replaceAll("introspection.usage_events_snapshot", factRows)
        .replaceAll("introspection.harnesses", harnesses) +
      " FORMAT JSONEachRow";

    const out = await clickhouse(sql, {
      start: "2026-12-01 09:00:00.000",
      end: "2026-12-01 11:00:00.000",
      harness: "antigravity-cli",
    });
    const rows = out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);

    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!["raw_operations"])).toBe(2);
    expect(Number(rows[0]!["fact_operations"])).toBe(2);
    expect(rows[0]).toMatchObject({
      harness: "antigravity-cli",
      raw_input: 1400,
      fact_input: 1400,
      raw_cached: 500,
      fact_cached: 500,
      raw_output: 250,
      fact_output: 250,
      ok: 1,
    });
  }, 120000);
});

const DB = `views_deferred_${process.pid}`;
const DAY_MS = 86_400_000;

const ts = (ms: number): string =>
  new Date(ms).toISOString().replace("T", " ").replace("Z", "");

async function viewRows(
  sql: string,
  params: Record<string, string>,
): Promise<Row[]> {
  const out = await clickhouse(
    `${sql.replaceAll("introspection.", `${DB}.`)} FORMAT JSONEachRow`,
    params,
  );
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Row);
}

const scope = (
  start: number,
  end: number,
  project_bucket = "",
): Record<string, string> => ({
  start: ts(start),
  end: ts(end),
  harness: "",
  project_bucket,
  bucket_class: "",
  include_unattributed: "1",
});

const now = Date.now();
const day = Math.floor(now / DAY_MS) * DAY_MS - 2 * DAY_MS;
const at = (minutes: number): string => ts(day + minutes * 60_000);

beforeAll(async () => {
  const diagnostics = [
    ["s1", "t1", at(600), at(610), "alpha", 1_000, 200],
    ["s1", "t2", at(620), at(630), "beta", 2_000, 400],
    [
      "old",
      "t3",
      ts(now - 100 * DAY_MS),
      ts(now - 100 * DAY_MS),
      "alpha",
      5_500_000,
      700_000,
    ],
    [
      "new",
      "t4",
      ts(now - 10 * DAY_MS),
      ts(now - 10 * DAY_MS),
      "alpha",
      4_800_000,
      600_000,
    ],
  ]
    .map(
      ([session, task, start, end, bucket, input, output]) =>
        `('codex_exec', '${session}', '${task}', toDateTime64('${start}', 9, 'UTC'), toDateTime64('${end}', 9, 'UTC'), '${bucket}', 'code_repo', 'm', 60.0, 0.0, 0.0, ${input}, ${output}, 0, 1, 0, 0)`,
    )
    .join(", ");
  const usage = [
    ["s1", at(605), 100],
    ["s1", at(615), 10],
    ["s1", at(625), 1000],
    ["c1", at(608), 5],
    ["c2", at(627), 7],
  ]
    .map(
      ([session, when, input]) =>
        `('codex_exec', '${session}', 'm', toDateTime64('${when}', 9, 'UTC'), ${input}, 0, 0, 1)`,
    )
    .join(", ");
  const spawnedFromAlphaTask = [
    ["c1", "s1", at(602)],
    ["c2", "c1", at(625)],
  ]
    .map(
      ([child, parent, when]) =>
        `('codex_exec', '${child}', '${parent}', toDateTime64('${when}', 9, 'UTC'))`,
    )
    .join(", ");
  for (const sql of [
    `CREATE DATABASE ${DB}`,
    `CREATE TABLE ${DB}.harnesses ENGINE = Memory AS SELECT 'codex_exec' AS harness, toUInt8(1) AS enabled`,
    `CREATE TABLE ${DB}.task_diagnostics_snapshot ENGINE = ReplacingMergeTree ORDER BY (harness, start_ts) AS SELECT * FROM values('harness String, session_id String, task_id String, start_ts DateTime64(9, \\'UTC\\'), end_ts DateTime64(9, \\'UTC\\'), project_bucket String, bucket_class String, model String, duration_seconds Nullable(Float64), cost_usd Nullable(Float64), subagent_cost_usd Nullable(Float64), input_tokens UInt64, output_tokens Nullable(Float64), cached_input UInt64, is_clean_interactive UInt8, is_subagent UInt8, cache_cliff UInt8', ${diagnostics})`,
    `CREATE TABLE ${DB}.usage_events_snapshot ENGINE = Memory AS SELECT * FROM values('harness String, session_id String, model String, ts DateTime64(9, \\'UTC\\'), input_tokens UInt64, cached_input UInt64, cache_creation_input Nullable(UInt64), output_tokens UInt64', ${usage})`,
    `CREATE TABLE ${DB}.codex_spawn_sessions ENGINE = Memory AS SELECT * FROM values('harness String, child_session_id String, parent_session_id String, spawn_ts DateTime64(9, \\'UTC\\')', ${spawnedFromAlphaTask})`,
  ])
    await clickhouse(sql);
});

afterAll(async () => {
  await clickhouse(`DROP DATABASE IF EXISTS ${DB} SYNC`);
});

describe("bucket attribution against a ClickHouse server", () => {
  test("session rows count only toward the bucket of the task interval that contains them, including spawned Codex children", async () => {
    const window = [day, day + DAY_MS] as const;
    const inputFor = async (bucket: string): Promise<number> => {
      const sessions = await viewRows(
        VIEW_QUERIES.context["uncached_sessions"]!,
        scope(...window, bucket),
      );
      return sessions
        .filter((row) => row["harness"] === "codex_exec")
        .reduce((total, row) => total + Number(row["input"] ?? 0), 0);
    };
    expect(await inputFor("alpha")).toBe(112);
    expect(await inputFor("beta")).toBe(1000);
    expect(await inputFor("")).toBe(1122);
  }, 120000);
});

describe("cost tail coverage against a ClickHouse server", () => {
  test("a range ending before the snapshot horizon reports tails as unavailable", async () => {
    const [summary] = await viewRows(
      VIEW_QUERIES.cost["tail_summary"]!,
      scope(now - 200 * DAY_MS, now - 150 * DAY_MS),
    );
    expect(summary).toMatchObject({
      tail_unavailable: 1,
      tail_partial: 0,
      sessions: 0,
    });
  }, 120000);

  test("a range crossing the snapshot horizon discloses the covered start and drops older sessions", async () => {
    const params = scope(now - 120 * DAY_MS, now);
    const [summary] = await viewRows(
      VIEW_QUERIES.cost["tail_summary"]!,
      params,
    );
    expect(summary).toMatchObject({
      tail_unavailable: 0,
      tail_partial: 1,
      tail_sessions: 1,
    });
    const covered = Date.parse(
      `${String(summary!["covered_start"]).replace(" ", "T")}Z`,
    );
    expect(Math.abs(covered - (now - 90 * DAY_MS))).toBeLessThan(DAY_MS);
    const sessions = await viewRows(
      VIEW_QUERIES.cost["tail_sessions"]!,
      params,
    );
    expect(sessions.map((row) => row["session_id"])).toEqual(["new"]);
  }, 120000);
});

describe("SANITIZATION_BY_HARNESS against a ClickHouse server", () => {
  test("executes without ClickHouse alias shadowing and aggregates violations and clean_rate per harness", async () => {
    const tLoaded = "toDateTime64('2026-12-01 10:10:00.000', 3, 'UTC')";
    for (const ddl of [
      `CREATE TABLE ${DB}.spans ENGINE = ReplacingMergeTree(loaded_at) ORDER BY (harness, ts) AS
        SELECT toDateTime64('2026-12-01 10:00:00.000', 9, 'UTC') AS ts, 'claude-code' AS harness, 'ok' AS name,
          CAST(map(), 'Map(LowCardinality(String), String)') AS attrs_string, 'ok' AS status_message, ${tLoaded} AS loaded_at
        UNION ALL
        SELECT toDateTime64('2026-12-01 10:05:00.000', 9, 'UTC'), 'claude-code', 'ok',
          CAST(map('prompt', 'secret'), 'Map(LowCardinality(String), String)'), 'ok', ${tLoaded}`,
      `CREATE TABLE ${DB}.logs ENGINE = ReplacingMergeTree(loaded_at) ORDER BY (harness, ts) AS
        SELECT toDateTime64('2026-12-01 10:01:00.000', 9, 'UTC') AS ts, 'oh-my-pi' AS harness,
          CAST(map(), 'Map(LowCardinality(String), String)') AS attrs_string, ${tLoaded} AS loaded_at`,
      `CREATE TABLE ${DB}.hook_events ENGINE = ReplacingMergeTree(loaded_at) ORDER BY (session_id, occurred_at) AS
        SELECT toDateTime64('2026-12-01 10:02:00.000', 6, 'UTC') AS occurred_at, 'omp' AS producer, 'sess-1' AS session_id,
          CAST(map(), 'Map(LowCardinality(String), String)') AS attrs_string, ${tLoaded} AS loaded_at`,
      `CREATE TABLE ${DB}.canonical_events (ts DateTime64(9, 'UTC'), harness String, workdir String, payload_json String, loaded_at DateTime64(3, 'UTC'))
        ENGINE = ReplacingMergeTree(loaded_at) ORDER BY (harness, ts)`,
    ])
      await clickhouse(ddl);
    const sql =
      SANITIZATION_BY_HARNESS.replaceAll("introspection.", `${DB}.`) +
      " FORMAT JSONEachRow";
    const out = await clickhouse(sql, {
      start: "2026-12-01 09:00:00.000",
      end: "2026-12-01 11:00:00.000",
      harness: "",
    });
    const rows = out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const r = JSON.parse(line) as Row;
        return {
          harness: r["harness"],
          rows: Number(r["rows"]),
          clean_rows: Number(r["clean_rows"]),
          forbidden_keys: Number(r["forbidden_keys"]),
          status_over_limit: Number(r["status_over_limit"]),
          home_paths: Number(r["home_paths"]),
          violations: Number(r["violations"]),
          clean_rate: Number(r["clean_rate"]),
        };
      });
    expect(rows).toEqual([
      {
        harness: "claude-code",
        rows: 2,
        clean_rows: 1,
        forbidden_keys: 1,
        status_over_limit: 0,
        home_paths: 0,
        violations: 1,
        clean_rate: 50,
      },
      {
        harness: "oh-my-pi",
        rows: 2,
        clean_rows: 2,
        forbidden_keys: 0,
        status_over_limit: 0,
        home_paths: 0,
        violations: 0,
        clean_rate: 100,
      },
    ]);
  }, 120000);
});

describe("retained active-mode safety queries with floor against ClickHouse", () => {
  test("safetySummaryQuery and safetyByKindQuery prune retained events older than floor while preserving event-only days within floor", async () => {
    const safetyEvents = `(
      SELECT
        toDateTime64('2026-06-01 12:00:00.000', 3, 'UTC') AS ts,
        'claude-code' AS harness,
        's-old' AS session_id,
        'repo-a' AS project_bucket,
        'code_repo' AS bucket_class,
        'secret_exposure' AS event_family,
        'prefixed_key' AS kind,
        'prompt' AS surface,
        'compromise' AS exposure_tier
      UNION ALL
      SELECT
        toDateTime64('2026-10-15 12:00:00.000', 3, 'UTC'),
        'claude-code',
        's-event-only',
        'repo-a',
        'code_repo',
        'secret_exposure',
        'prefixed_key',
        'prompt',
        'compromise'
      UNION ALL
      SELECT
        toDateTime64('2026-12-05 12:00:00.000', 3, 'UTC'),
        'claude-code',
        's-recent',
        'repo-a',
        'code_repo',
        'secret_exposure',
        'prefixed_key',
        'prompt',
        'compromise'
    )`;
    const rollups = `(
      SELECT
        toDate('2026-12-05') AS date,
        'claude-code' AS harness,
        'repo-a' AS project_bucket,
        'code_repo' AS bucket_class,
        toUInt8(1) AS is_clean_interactive,
        toUInt64(5) AS tasks,
        toUInt64(20) AS tool_calls,
        ['s-recent'] AS session_ids
    )`;
    const harnesses = `(SELECT 'claude-code' AS harness, toUInt8(1) AS enabled)`;
    const bind = {
      start: "2026-12-01 00:00:00.000",
      end: "2026-12-10 00:00:00.000",
      harness: "",
      project_bucket: "",
      bucket_class: "all",
      include_unattributed: "1",
    };
    const rewrite = (sql: string) =>
      sql
        .replaceAll("introspection.safety_events", safetyEvents)
        .replaceAll(
          "introspection.daily_anchor_rollups AS r FINAL",
          `${rollups} AS r`,
        )
        .replaceAll("introspection.harnesses", harnesses) +
      " FORMAT JSONEachRow";

    const sumOut = await clickhouse(
      rewrite(safetySummaryQuery(true, "active", "all", "2026-10-01")),
      bind,
    );
    const sumRows = sumOut
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);
    expect(sumRows).toHaveLength(1);
    // 2026-06-01 (pre-floor) is pruned; 2026-10-15 (event-only within floor) and 2026-12-05 are both kept
    expect(Number(sumRows[0]!["recent_14d_secrets"])).toBe(2);
    expect(Number(sumRows[0]!["prior_42d_secrets"])).toBe(0);

    const kindOut = await clickhouse(
      rewrite(safetyByKindQuery(true, "active", "all", "2026-10-01")),
      bind,
    );
    const kindRows = kindOut
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);
    expect(kindRows).toHaveLength(1);
    expect(Number(kindRows[0]!["recent_14d"])).toBe(2);
    expect(Number(kindRows[0]!["prior_42d"])).toBe(0);
  }, 120000);
});
