import { describe, expect, test } from "bun:test";
import { type Row } from "../src/contracts";
import { LOADERS } from "./pipeline";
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

async function clickhouse(sql: string): Promise<string> {
  const proc = Bun.spawn(
    ["docker", "exec", "-i", container(), "clickhouse-client"],
    {
      stdin: new TextEncoder().encode(sql),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    },
  );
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
