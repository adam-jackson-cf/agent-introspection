import { describe, expect, test } from "bun:test";
import { type Row } from "../src/contracts";
import { LOADERS, PARITY } from "./pipeline";
import {
  ORDERED_TOTALS,
  SENT_FROM_TOTALS,
  spoolDelivery,
} from "./record-route";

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

const sentFor = async (totals: number[]): Promise<number> => {
  const rows = totals
    .map((total, index) => `(${index + 1}, ${total})`)
    .toReversed()
    .join(", ");
  const sql = `SELECT ${SENT_FROM_TOTALS("totals")} AS sent FROM (SELECT ${ORDERED_TOTALS} AS totals FROM values('produced_ns UInt64, sent_total Int64', ${rows})) FORMAT TSV`;
  const out = await clickhouse(sql);
  return Number(out.trim());
};

const ns = (ago: number) =>
  `toUInt64(toUnixTimestamp(now() - INTERVAL ${ago} SECOND)) * 1000000000`;

const logRow = (
  kind: "beat" | "record",
  host: string,
  observedAgo: number,
  producedAgo: number,
  sentTotal = 0,
): string => {
  const body =
    kind === "beat"
      ? `{"schema":"agent-introspection.spool-status/1","sent_total":{"hook-event":${sentTotal},"session-project":0}}`
      : `{"schema":"agent-introspection.hook-event/1"}`;
  const event =
    kind === "beat"
      ? "agent_introspection.spool_status"
      : "agent_introspection.hook_event";
  return `SELECT ${ns(producedAgo)} AS timestamp, ${ns(observedAgo)} AS observed_timestamp, '${body}' AS body, map('service.name', 'agent-introspection', 'host.name', '${host}') AS resources_string, map('event.name', '${event}') AS attributes_string`;
};

const deliveryFor = async (rows: string[]): Promise<Row[]> => {
  const sql = `${spoolDelivery(`(${rows.join(" UNION ALL ")})`)} FORMAT JSONEachRow`;
  const out = await clickhouse(sql);
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Row);
};

describe("spool delivery against a ClickHouse server", () => {
  test("sent sums positive counter increments and counts a post-reset value as its own increment", async () => {
    expect(await sentFor([100, 0, 150])).toBe(150);
    expect(await sentFor([100, 120, 0, 30])).toBe(50);
    expect(await sentFor([10, 20, 35])).toBe(25);
    expect(await sentFor([40])).toBe(0);
  }, 120000);

  test("SPOOL_DELIVERY counts a window by arrival, keeps old-producer records, and ignores shipping order", async () => {
    const hour = 3600;
    const beats = [
      logRow("beat", "h", 5 * hour, 5 * hour, 100),
      logRow("beat", "h", 3 * hour, 3 * hour, 160),
      logRow("beat", "h", 2 * hour, 4 * hour, 130),
    ];
    const records = [
      logRow("record", "h", 3.5 * hour, 3 * 24 * hour),
      logRow("record", "h", 3.5 * hour, 3.5 * hour),
      logRow("record", "h", 6 * hour, 6 * hour),
    ];
    const rows = await deliveryFor([...beats, ...records]);
    const hook = rows.find((row) => row["family"] === "hook-event");
    expect(Number(hook!["sent"])).toBe(60);
    expect(Number(hook!["received"])).toBe(2);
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

    const sql =
      PARITY.replaceAll("signoz_logs.distributed_logs_v2", emptyLogs)
        .replaceAll("signoz_traces.distributed_signoz_index_v3", rawSpans)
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
