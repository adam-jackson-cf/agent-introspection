import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { HARNESSES, type Row } from "../src/contracts";
import { type Query } from "./clickhouse";
import {
  assembleSanitizationBundle,
  buildPipelineVerdict,
  classifyFactLag,
  classifyHostParity,
  classifyLoaderStatus,
  contributions,
  countsFromRollupRows,
  coverageGrid,
  DAILY_ROWS_ROLLUP,
  hookEligibleHarnesses,
  hookOtelParityQuery,
  isWholeUtcDayWindow,
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  pipelineData,
  recombine,
  recombinationQueries,
  routeCountQueries,
  SANITIZATION_BY_HARNESS,
  sanitizationRows,
  summarizeFreshness,
  summarizeLoaders,
  summarizeParity,
  unroutedFromRollupRows,
  unroutedQuery,
  unroutedTotalsQuery,
} from "./pipeline";
import {
  HOME_PATH_CUTOFF,
  PIPELINE_RAW_SPOOL,
  spoolExceptions,
  withDelivery,
} from "./record-route";
import {
  counting,
  enabling,
  registry,
  withHookRoute,
  withTaskRoute,
  withThroughput,
} from "./test-fixtures";

describe("coverage grid", () => {
  test("distinguishes healthy, idle, possible break, not applicable, and strays", async () => {
    const counts = counting(
      [
        { harness: "oh-my-pi", t0: 10, u0: 10 },
        { harness: "claude-code", t0: 3, u0: 0 },
      ],
      [
        { harness: "codex-app-server", t0: 5, u0: 5 },
        { harness: "codex_cli_rs", t0: 0, u0: 0 },
      ],
    );
    const cells = Object.fromEntries(
      coverageGrid(registry(), counts).map((row) => [
        row["harness"],
        row["state"],
      ]),
    );
    expect(cells).toEqual({
      "oh-my-pi": "healthy",
      "codex-app-server": "healthy",
      codex_cli_rs: "idle",
      codex_exec: "idle",
      "claude-code": "stray (explained)",
    });
  });

  test("flags rows on another harness's route that no stray explains", async () => {
    const counts = counting([{ harness: "claude-code", t0: 3, u0: 2 }], []);
    const claude = coverageGrid(registry(), counts).find(
      (row) => row["harness"] === "claude-code",
    );
    expect(claude?.["state"]).toBe("stray (unexplained)");
  });

  test("an emitted route without rows is a possible break only while the harness is active", async () => {
    const withTasks = withTaskRoute();
    const counts = counting(
      [{ harness: "codex_exec", t0: 0, u0: 0, t1: 0, u1: 0 }],
      [{ harness: "codex_exec", t0: 4, u0: 4 }],
      withTasks,
    );
    const exec = coverageGrid(withTasks, counts).find(
      (row) =>
        row["harness"] === "codex_exec" && row["signal"] === "task.count",
    );
    expect(exec?.["state"]).toBe("possible break");
  });

  test("a not-applicable cell without rows says so; with rows it is flagged", async () => {
    const idle = coverageGrid(registry(), counting([], [])).find(
      (row) => row["harness"] === "claude-code",
    );
    expect(idle).toMatchObject({
      state: "not applicable",
      alignment: "not applicable",
    });
    const flagged = coverageGrid(
      registry(),
      counting([{ harness: "claude-code", t0: 4, u0: 4 }], []),
    ).find((row) => row["harness"] === "claude-code");
    expect(flagged?.["state"]).toBe("stray (unexplained)");
  });

  test("hook routes count from hook_rows without FINAL, keyed by event_type", async () => {
    const reg = withHookRoute();
    const queries = routeCountQueries(reg);
    expect(Object.keys(queries).toSorted()).toEqual(["hooks", "logs", "spans"]);
    expect(queries["hooks"]).toContain("FROM introspection.hook_rows WHERE");
    expect(queries["hooks"]).not.toContain("FINAL");
    expect(queries["hooks"]).toContain(
      "countIf((event_type = 'turn_stop') AND ts >= {start:DateTime64(3, 'UTC')}) AS t0",
    );
    expect(queries["spans"]).toContain("FROM introspection.spans FINAL");

    const counts = counting(
      [{ harness: "oh-my-pi", t0: 10, u0: 10 }],
      [],
      reg,
      [{ harness: "claude-code", t0: 7, u0: 7 }],
    );
    expect(counts.total.get("hook.turn_stop")?.get("claude-code")).toBe(7);
    const cell = coverageGrid(reg, counts).find(
      (row) =>
        row["signal"] === "effort.reasoning_tokens" &&
        row["harness"] === "claude-code",
    );
    expect(cell).toMatchObject({ state: "healthy", own: 7 });
    expect(contributions(reg, counts)["effort.reasoning_tokens"]).toMatchObject(
      {
        "claude-code": { state: "rows", rows: 7 },
        "oh-my-pi": { state: "rows", rows: 10 },
      },
    );
  });

  test("unrouted rows include hook events no hook route claims", () => {
    const sql = unroutedQuery(withHookRoute());
    expect(sql).toContain("toString(event_type) AS name, count() AS n,");
    expect(sql).toContain(
      "toUInt8(max(ts) >= now64(3) - INTERVAL 7 DAY) AS active_7d",
    );
    expect(sql).toContain("FROM introspection.hook_rows\nWHERE");
    expect(sql).toContain(
      "(harness = 'claude-code' AND (event_type = 'turn_stop'))",
    );
    expect(sql).not.toContain("hook_rows FINAL");
  });

  test("contribution chips reuse the coverage state for each enabled harness", async () => {
    const counts = counting(
      [{ harness: "oh-my-pi", t0: 10, u0: 10, f0: "" }],
      [{ harness: "codex_exec", t0: 2, u0: 2, f0: "2026-09-24" }],
    );
    expect(contributions(registry(), counts)).toEqual({
      "usage.input_tokens": {
        "oh-my-pi": { state: "rows", rows: 10, from: null },
        "codex-app-server": { state: "no activity", rows: 0, from: null },
        codex_cli_rs: { state: "no activity", rows: 0, from: null },
        codex_exec: { state: "rows", rows: 2, from: "2026-09-24" },
        "claude-code": { state: "not applicable", rows: 0, from: null },
      },
    });
  });

  test("a route with no rows while its harness is active is route missing", async () => {
    const reg = withTaskRoute();
    const counts = counting(
      [{ harness: "codex_exec", t0: 0, u0: 0, t1: 0, u1: 0 }],
      [{ harness: "codex_exec", t0: 4, u0: 4 }],
      reg,
    );
    expect(contributions(reg, counts)["task.count"]?.codex_exec).toEqual({
      state: "route missing",
      rows: 0,
      from: null,
    });
  });

  test("chips and coverage cover only the harnesses this machine enables", async () => {
    const reg = enabling(registry(), ["oh-my-pi", "claude-code"]);
    const counts = counting(
      [{ harness: "oh-my-pi", t0: 10, u0: 10 }],
      [{ harness: "codex_exec", t0: 2, u0: 2 }],
      reg,
    );
    expect(
      Object.keys(contributions(reg, counts)["usage.input_tokens"]!),
    ).toEqual(["oh-my-pi", "claude-code"]);
    const cells = Object.fromEntries(
      coverageGrid(reg, counts).map((row) => [row["harness"], row["state"]]),
    );
    expect(cells).toMatchObject({
      "oh-my-pi": "healthy",
      "codex-app-server": "not in use",
      codex_exec: "not in use, rows present",
    });
  });

  test("partially-emitted signals stay visible with not emitted cells; wholly-unemitted signals stay hidden", async () => {
    const everywhere = enabling(withThroughput(), [...HARNESSES]);
    // oh-my-pi emits provider.throughput -> partially emitted, NOT hidden
    expect(everywhere.hidden).toEqual([]);
    const counts = counting(
      [{ harness: "oh-my-pi", t0: 10, u0: 10 }],
      [{ harness: "codex-app-server", t0: 5, u0: 5 }],
      everywhere,
    );
    expect(contributions(everywhere, counts)["provider.throughput"]).toEqual({
      "oh-my-pi": { state: "rows", rows: 10, from: null },
      "codex-app-server": { state: "not applicable", rows: 0, from: null },
      codex_cli_rs: { state: "not applicable", rows: 0, from: null },
      codex_exec: { state: "not applicable", rows: 0, from: null },
      "claude-code": { state: "not applicable", rows: 0, from: null },
    });
    const throughputCells = Object.fromEntries(
      coverageGrid(everywhere, counts)
        .filter((row) => row["signal"] === "provider.throughput")
        .map((row) => [row["harness"], row["state"]]),
    );
    expect(throughputCells).toEqual({
      "oh-my-pi": "healthy",
      "codex-app-server": "not emitted",
      codex_cli_rs: "not emitted",
      codex_exec: "not emitted",
      "claude-code": "not applicable",
    });

    // When zero enabled harnesses emit it (all enabled are not emitted or not applicable), it stays hidden
    const noEmitter = enabling(withThroughput(), [
      "codex-app-server",
      "codex_cli_rs",
      "codex_exec",
      "claude-code",
    ]);
    expect(noEmitter.hidden).toEqual([
      {
        signal: "provider.throughput",
        view: "models",
        title: "Output throughput",
        missing: "Codex app-server, Codex CLI, Codex exec",
        note: "no per-call duration",
      },
    ]);
    expect(Object.keys(contributions(noEmitter, counts))).not.toContain(
      "provider.throughput",
    );
    expect(
      coverageGrid(noEmitter, counts).some(
        (row) => row["signal"] === "provider.throughput",
      ),
    ).toBe(false);
  });

  test("route counts scan the 90 days before the window to date each route's first row", () => {
    const { spans } = routeCountQueries(registry());
    expect(spans).toContain(
      "WHERE ts >= {start:DateTime64(3, 'UTC')} - INTERVAL 90 DAY AND ts < {end:DateTime64(3, 'UTC')}",
    );
    expect(spans).toContain(
      "countIf((name = 'chat') AND ts >= {start:DateTime64(3, 'UTC')}) AS t0",
    );
    expect(spans).toContain(
      "if(countIf((name = 'chat') AND ts < {start:DateTime64(3, 'UTC')}) = 0, toString(toDate(minIf(ts, name = 'chat'))), '') AS f0",
    );
  });
});

describe("recombination", () => {
  test("compares the direct All aggregate with the sum of per-harness aggregates across diagnostics and rollups", () => {
    const perHarness: Row[] = [
      {
        harness: "a",
        operations: 2,
        input: 5,
        cached: 1,
        output: 1,
        sessions: 1,
        tasks: 1,
        structural_clean_tasks: 1,
        edited_source_tasks: 1,
        verified_tasks: 1,
        errored_tasks: 0,
        interrupted_tasks: 0,
        tool_calls: 4,
        failed_tool_calls: 1,
        calls: 1,
        failed: 0,
        explicit: 1,
      },
      {
        harness: "b",
        operations: 3,
        input: 5,
        cached: 2,
        output: 1,
        sessions: 2,
        tasks: 1,
        structural_clean_tasks: 0,
        edited_source_tasks: 1,
        verified_tasks: 0,
        errored_tasks: 1,
        interrupted_tasks: 1,
        tool_calls: 6,
        failed_tool_calls: 2,
        calls: 1,
        failed: 1,
        explicit: 1,
      },
    ];
    const all: Row[] = [
      {
        operations: 5,
        input: 10,
        cached: 3,
        output: 2,
        sessions: 4,
        tasks: 2,
        structural_clean_tasks: 1,
        edited_source_tasks: 2,
        verified_tasks: 1,
        errored_tasks: 1,
        interrupted_tasks: 1,
        tool_calls: 10,
        failed_tool_calls: 3,
        calls: 2,
        failed: 1,
        explicit: 2,
      },
    ];
    const results = Object.fromEntries(
      ["usage", "diagnostics", "rollups", "tools", "provider"].flatMap(
        (check) => [
          [`${check}:all`, all],
          [`${check}:harness`, perHarness],
        ],
      ),
    );
    const rows = recombine(results);
    expect(rows.find((row) => row["measure"] === "sessions")).toMatchObject({
      all: 4,
      sum_of_harnesses: 3,
      ok: false,
    });
    expect(
      rows
        .filter((row) => row["measure"] !== "sessions")
        .every((row) => row["ok"]),
    ).toBe(true);
  });

  test("recombination queries validate task_diagnostics_snapshot and daily_anchor_rollups without clean_completion or task_labels", () => {
    const queries = recombinationQueries();
    expect(Object.keys(queries).toSorted()).toEqual([
      "recomb:diagnostics",
      "recomb:provider",
      "recomb:rollups",
      "recomb:tools",
      "recomb:usage",
    ]);
    for (const sql of Object.values(queries)) {
      expect(sql).toContain(
        "harness IN (SELECT harness FROM introspection.harnesses WHERE enabled = 1)",
      );
      expect(sql).toContain("GROUP BY ROLLUP(harness)");
      expect(sql).not.toContain("{harness:String}");
      expect(sql).not.toContain("clean_completion");
      expect(sql).not.toContain("task_labels");
      expect(sql).not.toContain("task_outcomes");
    }
    expect(queries["recomb:diagnostics"]).toContain(
      "FROM introspection.task_diagnostics_snapshot",
    );
    expect(queries["recomb:rollups"]).toContain(
      "FROM introspection.daily_anchor_rollups FINAL",
    );

    const rollupResults: Record<string, Row[]> = {
      "recomb:usage": [
        {
          harness: "",
          operations: 10,
          input: 100,
          cached: 20,
          output: 30,
          sessions: 4,
        },
        {
          harness: "claude-code",
          operations: 6,
          input: 60,
          cached: 12,
          output: 18,
          sessions: 2,
        },
        {
          harness: "oh-my-pi",
          operations: 4,
          input: 40,
          cached: 8,
          output: 12,
          sessions: 2,
        },
      ],
    };
    const recombined = recombine(rollupResults);
    expect(recombined.find((r) => r["measure"] === "operations")).toMatchObject(
      { all: 10, sum_of_harnesses: 10, harnesses: 2, ok: true },
    );
  });
});

const noRows: Query = async () => [];

const run = async (
  params: Record<string, string> = {},
  list: Row[] = [],
  totals: Row[] = [],
) => {
  const sent: string[] = [];
  const query: Query = async (sql) => {
    sent.push(sql);
    return [];
  };
  const counts = counting([{ harness: "claude-code", t0: 3, u0: 2 }], []);
  const { data } = await pipelineData(query, registry(), params, true, {
    counts: Promise.resolve(counts),
    sanitization: sanitizationRows(query),
    unrouted: Promise.resolve({ list, totals }),
  });
  return { data, sent, sql: sent.join("\n;\n") };
};

describe("pipeline checks", () => {
  test("sanitization asserts hook events hold no raw-text keys, and daily rows count hooks", async () => {
    const { sql } = await run();
    expect(sql).toContain("FROM introspection.hook_events");
    for (const key of [
      "prompt",
      "user_prompt",
      "tool_input",
      "tool_response",
      "arguments",
      "output",
      "content",
      "message",
    ])
      expect(sql).toContain(`'${key}'`);
    expect(sql).toContain(
      "SELECT ts, harness, 'hooks' FROM introspection.hook_rows",
    );
  });

  test("every read of the agent-introspection service names its event and schema", async () => {
    for (const sql of (await run()).sent) {
      const reads = sql.split(
        "resources_string['service.name'] = 'agent-introspection'",
      );
      for (const read of reads.slice(1)) {
        expect(read).toContain("attributes_string['event.name'] = '");
        expect(read).toContain("JSONExtractString(body, 'schema') = '");
      }
    }
  });

  test("freshness, parity, sanitization, and spool read SQL SECURITY DEFINER views with zero direct raw SigNoz access", async () => {
    const { sql, sent } = await run();
    expect(sql).toContain("FROM introspection.hook_events FINAL");
    expect(sql).toContain("FROM introspection.canonical_events FINAL");
    expect(sql).toContain("FROM introspection.pipeline_raw_freshness");
    expect(sql).toContain("FROM introspection.pipeline_raw_parity");
    expect(sql).toContain("FROM introspection.pipeline_raw_sanitization");
    expect(sql).toContain("FROM introspection.pipeline_raw_spool");
    expect(sql).toContain(
      "FROM introspection.pipeline_raw_unregistered_services",
    );
    expect(sql).not.toContain("session_project");
    // Layer 3 RBAC isolation: reader queries NEVER touch raw signoz_logs or signoz_traces directly.
    for (const q of sent) {
      expect(q).not.toContain("signoz_logs.distributed_logs_v2");
      expect(q).not.toContain("signoz_traces.distributed_signoz_index_v3");
    }
  });

  test("home paths count only rows loaded after the cutoff, on both machines' paths", async () => {
    const { sql } = await run();
    expect(HOME_PATH_CUTOFF).toBe("2026-10-13 00:00:00");
    expect(sql).toContain(
      "loaded_at >= toDateTime64('2026-10-13 00:00:00', 3, 'UTC')",
    );
    expect(sql).toContain("(Users|home)/[A-Za-z0-9._-]+|/root");
    expect(sql).not.toContain("match(name, '/Users/");
    expect(sql).toContain("'signoz_hook_logs'");
  });

  test("a host silent for over 5 minutes is unknown with no backlog figures", async () => {
    const rows: Row[] = [
      {
        host: "mac",
        state: "reporting",
        pending: 0,
        rejected: 0,
        last_error_class: "",
      },
      {
        host: "nuc",
        state: "unknown",
        pending: null,
        rejected: null,
        last_error_class: "",
      },
      {
        host: "bad",
        state: "reporting",
        pending: 3,
        rejected: 2,
        last_error_class: "",
      },
    ];
    const query: Query = async (sql) =>
      sql.includes("FROM introspection.pipeline_raw_spool") ? rows : [];
    const { data } = await pipelineData(query, registry(), {}, true, {
      counts: Promise.resolve(counting([], [])),
      sanitization: Promise.resolve([]),
      unrouted: Promise.resolve({ list: [], totals: [] }),
    });
    expect(data["spool_exceptions"]!.map((row) => row["host"])).toEqual([
      "nuc",
      "bad",
    ]);
    expect(data["spool_summary"]).toEqual([{ reporting: 2, unknown: 1 }]);
    const spoolView = readFileSync(
      resolve(import.meta.dir, "../../packages/facts/sql/003_views.sql"),
      "utf8",
    ).split("CREATE OR REPLACE VIEW introspection.pipeline_raw_spool")[1]!;
    expect(PIPELINE_RAW_SPOOL).toContain(
      "FROM introspection.pipeline_raw_spool",
    );
    expect(spoolView).toContain(
      "toLowCardinality(if(age_seconds > 300, 'unknown', 'reporting')) AS state",
    );
    expect(spoolView).toContain(
      "if(state = 'unknown', NULL, JSONExtract(latest, 'pending'",
    );
    expect(spoolView).toContain(
      "if(state = 'unknown', NULL, JSONExtract(latest, 'rejected'",
    );
    expect(spoolView).toContain(
      "if(state = 'unknown', NULL, JSONExtract(latest, 'oldest_pending_seconds'",
    );
  });
});

describe("spool delivery: sent counters against records received", () => {
  const status: Row[] = [
    {
      host: "mac",
      state: "reporting",
      pending: 0,
      rejected: 0,
      last_error_class: "",
    },
    {
      host: "nuc",
      state: "reporting",
      pending: 0,
      rejected: 0,
      last_error_class: "",
    },
    {
      host: "new",
      state: "reporting",
      pending: 0,
      rejected: 0,
      last_error_class: "",
    },
  ];
  const delivery: Row[] = [
    { host: "mac", family: "hook-event", sent: 500, received: 499 },
    { host: "nuc", family: "hook-event", sent: 500, received: 480 },
  ];

  test("a host short of sent beyond the tolerance is flagged, a small lag is not", () => {
    const merged = withDelivery(status, delivery);
    expect(merged[0]).toMatchObject({
      hooks_sent: 500,
      hooks_received: 499,
      delivery_gap: 0,
    });
    expect(merged[1]).toMatchObject({ hooks_received: 480, delivery_gap: 1 });
    expect(spoolExceptions(merged).map((row) => row["host"])).toEqual(["nuc"]);
  });

  test("a host with no windowed heartbeat has unknown counts and no flag", () => {
    expect(withDelivery(status, delivery)[2]).toMatchObject({
      hooks_sent: null,
      hooks_received: null,
      delivery_gap: 0,
    });
  });

  test("pipeline_raw_spool orders heartbeats by producer timestamp, windows arrivals without the 4d prune cutoff, handles counter resets, and reconciles facts-store loads", () => {
    const spoolView = readFileSync(
      resolve(import.meta.dir, "../../packages/facts/sql/003_views.sql"),
      "utf8",
    ).split("CREATE OR REPLACE VIEW introspection.pipeline_raw_spool")[1]!;
    expect(spoolView).toContain("observed_timestamp AS observed_ns");
    expect(spoolView).toContain("timestamp AS produced_ns");
    expect(spoolView).toContain("INTERVAL 4 DAY");
    expect(spoolView).toContain("INTERVAL 25 HOUR");
    expect(spoolView).toContain("FROM introspection.hook_events FINAL");
    expect(spoolView).toContain("AS hooks_loaded");
    expect(spoolView).toContain(
      "arrayMap(beat -> beat.2, arraySort(groupArray((produced_ns, sent_total))))",
    );
    expect(spoolView).toContain(
      "arrayMap((cur, prev) -> if(cur >= prev, cur - prev, cur), arrayPopFront(totals), arrayPopBack(totals))",
    );
    expect(spoolView).toContain("GROUP BY host, cli_version");
    expect(spoolView).toContain("INTERVAL 5 MINUTE");
    expect(spoolView).toContain(
      "a.observed_ns > b.first_ns AND a.observed_ns <= b.last_ns",
    );
    expect(spoolView).toContain(
      "JSONExtractInt(body, 'sent_total', 'hook-event')",
    );
    expect(spoolView).not.toMatch(/timestamp AS ts\b/);

    // Stage-aware delivery gap flagging: Signoz receipt gap vs facts-store loader gap
    const reconciled = withDelivery(
      status.slice(0, 2),
      [
        { host: "mac", family: "hook-event", sent: 500, received: 500 },
        { host: "nuc", family: "hook-event", sent: 500, received: 450 },
      ],
      [
        { host: "mac", family: "hook-event", facts_loaded: 460 },
        { host: "nuc", family: "hook-event", facts_loaded: 450 },
      ],
    );
    expect(reconciled[0]).toMatchObject({
      hooks_sent: 500,
      hooks_received: 500,
      hooks_loaded: 460,
      delivery_gap: 1,
      delivery_gap_stage: "facts_store",
    });
    expect(reconciled[1]).toMatchObject({
      hooks_sent: 500,
      hooks_received: 450,
      hooks_loaded: 450,
      delivery_gap: 1,
      delivery_gap_stage: "signoz",
    });
  });

  test("pipeline_raw_spool selects and ages the latest heartbeat by collector arrival", () => {
    const spoolView = readFileSync(
      resolve(import.meta.dir, "../../packages/facts/sql/003_views.sql"),
      "utf8",
    ).split("CREATE OR REPLACE VIEW introspection.pipeline_raw_spool")[1]!;
    expect(spoolView).toContain("argMax(body, observed_timestamp)");
    expect(spoolView).toContain("max(observed_timestamp)");
    expect(spoolView).not.toContain("max(timestamp)");
  });

  test("the pipeline response carries the delivery columns", async () => {
    const viewRows: Row[] = [
      { ...status[0], hooks_sent: 500, hooks_received: 499, hooks_loaded: 499 },
      { ...status[1], hooks_sent: 500, hooks_received: 480, hooks_loaded: 480 },
    ];
    const query: Query = async (sql) =>
      sql.includes("FROM introspection.pipeline_raw_spool") ? viewRows : [];
    const { data } = await pipelineData(query, registry(), {}, true, {
      counts: Promise.resolve(counting([], [])),
      sanitization: Promise.resolve([]),
      unrouted: Promise.resolve({ list: [], totals: [] }),
    });
    expect(data["spool_status"]!.map((row) => row["delivery_gap"])).toEqual([
      0, 1,
    ]);
    expect(data["spool_exceptions"]!.map((row) => row["host"])).toEqual([
      "nuc",
    ]);
  });
});

describe("pipeline calculations come from the server", () => {
  test("coverage summary counts cells and unexplained cells after the harness filter", async () => {
    const all = await run({});
    const grid = all.data["coverage"]!;
    const unexplained = grid.filter((row) =>
      [
        "possible break",
        "stray (unexplained)",
        "not in use, rows present",
      ].includes(String(row["state"])),
    ).length;
    expect(all.data["coverage_summary"]).toEqual([
      { cells: grid.length, unexplained },
    ]);
    expect(unexplained).toBeGreaterThan(0);
    const one = await run({ harness: "claude-code" });
    expect(
      one.data["coverage"]!.every((row) => row["harness"] === "claude-code"),
    ).toBe(true);
    expect(one.data["coverage_summary"]).toEqual([
      {
        cells: one.data["coverage"]!.length,
        unexplained: one.data["coverage"]!.filter(
          (row) => row["state"] === "stray (unexplained)",
        ).length,
      },
    ]);
  });

  test("the selected harness filters coverage, strays and unrouted on the server", async () => {
    const unrouted: Row[] = [
      { harness: "claude-code", source: "logs", name: "a", n: 2 },
      { harness: "oh-my-pi", source: "spans", name: "b", n: 1 },
      { harness: "", source: "hooks", name: "c", n: 4 },
    ];
    expect((await run({}, unrouted)).data["unrouted"]).toHaveLength(3);
    expect(
      (await run({ harness: "oh-my-pi" }, unrouted)).data["unrouted"],
    ).toEqual([unrouted[1]!]);
    const strays = (await run({ harness: "oh-my-pi" })).data["strays"]!;
    expect(strays.every((row) => row["harness"] === "oh-my-pi")).toBe(true);
  });

  test("coverage states and per-view rows partition the filtered grid, and the unrouted totals are exact and filtered", async () => {
    const totals: Row[] = [
      { harness: "claude-code", names: 3, rows: 240_000 },
      { harness: "oh-my-pi", names: 1, rows: 7 },
    ];
    const { data } = await run({ harness: "claude-code" }, [], totals);
    const grid = data["coverage"]!;
    const states = data["coverage_states"]!;
    expect(states.map((row) => row["state"])[0]).toBe("healthy");
    expect(states).toHaveLength(10);
    expect(states.map((row) => row["state"])).toContain("not emitted");
    expect(states.reduce((sum, row) => sum + Number(row["cells"]), 0)).toBe(
      grid.length,
    );
    const byView = data["coverage_by_view"]!;
    expect(byView.reduce((sum, row) => sum + Number(row["cells"]), 0)).toBe(
      grid.length,
    );
    expect(data["unrouted_summary"]).toEqual([
      { names: 3, rows: 240_000, active_names: 0, active_rows: 0 },
    ]);
    expect((await run({}, [], totals)).data["unrouted_summary"]).toEqual([
      { names: 4, rows: 240_007, active_names: 0, active_rows: 0 },
    ]);
  });

  test("the unrouted totals query has no limit, the list stays capped, and harness filter applies BEFORE LIMIT 40", () => {
    const listSql = unroutedQuery(registry());
    const totalsSql = unroutedTotalsQuery(registry());
    expect(totalsSql).not.toContain("LIMIT");
    expect(listSql).toContain("LIMIT 40");
    const harnessFilterPos = listSql.indexOf(
      "({harness:String} = '' OR harness = {harness:String})",
    );
    const limitPos = listSql.indexOf("LIMIT 40");
    expect(harnessFilterPos).toBeGreaterThan(-1);
    expect(harnessFilterPos).toBeLessThan(limitPos);
  });

  test("hookOtelParityQuery restricts parity denominator to harnesses declaring hook routes", () => {
    const reg = withHookRoute();
    expect(hookEligibleHarnesses(reg)).toEqual(["claude-code"]);
    const sql = hookOtelParityQuery(reg);
    expect(sql).toContain("IN ('claude-code')) AS hook_eligible");
    expect(sql).toContain("AS parity_applicability");
    expect(sql).toContain("'not_applicable'");
  });

  test("SQL carries the detail queries, daily sums and harness filter while summaries aggregate in JS", async () => {
    const { sql } = await run({ harness: "oh-my-pi" });
    expect(sql).toContain("FROM system.view_refreshes");
    expect(sql).toContain("FROM introspection.pipeline_raw_freshness");
    expect(sql).toContain("FROM introspection.pipeline_raw_parity");
    expect(sql).toContain("count() AS n FROM (");
    expect(sql).toContain("GROUP BY day, harness ORDER BY day, harness");
    expect(
      sql.split("{harness:String} = '' OR harness = {harness:String}").length,
    ).toBeGreaterThan(2);

    expect(
      summarizeLoaders([
        { view: "load_spans", stale: 0 },
        { view: "load_logs", stale: 1 },
      ]),
    ).toEqual([{ total: 2, failing: 1, ok: 1 }]);
    expect(
      summarizeFreshness([
        { source: "spans", facts_missing: 0, lag_seconds: 15 },
        { source: "logs", facts_missing: 1, lag_seconds: null },
      ]),
    ).toEqual([{ sources: 2, missing_facts: 1, max_lag_seconds: 15 }]);
    expect(summarizeFreshness([])).toEqual([
      { sources: 0, missing_facts: 0, max_lag_seconds: null },
    ]);
    expect(
      summarizeParity([
        {
          harness: "claude-code",
          ok: 1,
          window_start: "2026-09-23 00:00:00.000",
          window_end: "2026-09-30 00:00:00.000",
        },
        {
          harness: "oh-my-pi",
          ok: 0,
          window_start: "2026-09-23 00:00:00.000",
          window_end: "2026-09-30 00:00:00.000",
        },
      ]),
    ).toEqual([
      {
        harnesses: 2,
        matching: 1,
        window_label: "2026-09-23 00:00 → 2026-09-30 00:00 UTC",
      },
    ]);
  });

  test("pipeline rollup helpers assemble route counts, unrouted lists, sanitization bundles, and UTC-day detection", () => {
    expect(
      isWholeUtcDayWindow({
        start: "2026-09-01 00:00:00.000",
        end: "2026-10-01 00:00:00.000",
      }),
    ).toBe(true);
    expect(
      isWholeUtcDayWindow({
        start: "2026-09-01 12:30:00.000",
        end: "2026-10-01 12:30:00.000",
      }),
    ).toBe(false);
    expect(DAILY_ROWS_ROLLUP).toContain(
      "FROM introspection.daily_ingest_counts FINAL",
    );

    const reg = registry();
    const firstRoute = reg.routes[0]!;
    const routeCounts = countsFromRollupRows(reg, [
      {
        source: firstRoute.source,
        route: firstRoute.route,
        harness: firstRoute.harness,
        t: 42,
        u: 3,
        f: "2026-09-10",
      },
    ]);
    expect(
      routeCounts.total.get(firstRoute.route)?.get(firstRoute.harness),
    ).toBe(42);
    expect(
      routeCounts.unexplained.get(firstRoute.route)?.get(firstRoute.harness),
    ).toBe(3);
    expect(
      routeCounts.first.get(firstRoute.route)?.get(firstRoute.harness),
    ).toBe("2026-09-10");

    const unrouted = unroutedFromRollupRows([
      {
        source: "spans",
        harness: "claude-code",
        name: "low_inactive",
        n: 100,
        last_seen: "2026-09-01 00:00:00",
        active_7d: 0,
      },
      {
        source: "logs",
        harness: "claude-code",
        name: "recent_active",
        n: 5,
        last_seen: "2026-09-30 00:00:00",
        active_7d: 1,
      },
    ]);
    expect(unrouted.list.map((r) => r["name"])).toEqual([
      "recent_active",
      "low_inactive",
    ]);
    expect(unrouted.totals).toEqual([
      {
        harness: "claude-code",
        names: 2,
        rows: 105,
        active_names: 1,
        active_rows: 5,
      },
    ]);

    const bundle = assembleSanitizationBundle([
      {
        source: "spans",
        harness: "claude-code",
        rows: 10,
        clean_rows: 9,
        forbidden_keys: 1,
        long_status: 0,
        home_paths: 0,
      },
      {
        source: "signoz_hook_logs",
        harness: "",
        rows: 5,
        clean_rows: 5,
        forbidden_keys: 0,
        long_status: 0,
        home_paths: 0,
      },
    ]);
    expect(bundle.bySource.map((r) => r["source"])).toEqual([
      "",
      "spans",
      "logs",
      "hook_events",
      "canonical_events",
      "signoz_hook_logs",
    ]);
    expect(bundle.bySource[0]).toMatchObject({ rows: 15, violations: 1 });
    expect(bundle.byHarness).toEqual([
      {
        harness: "claude-code",
        rows: 10,
        clean_rows: 9,
        forbidden_keys: 1,
        status_over_limit: 0,
        home_paths: 0,
        violations: 1,
        clean_rate: 90,
      },
    ]);
  });

  test("sanitization totals violations per table with an All row", async () => {
    const sent: string[] = [];
    await sanitizationRows(async (sql) => {
      sent.push(sql);
      return [];
    });
    expect(sent[0]).toContain(
      "forbidden_keys + long_status + home_paths AS violations",
    );
    expect(sent[0]).toContain("GROUP BY ROLLUP(source)");
    expect(sent[0]?.trimEnd().endsWith("SETTINGS max_threads = 2")).toBe(true);
    for (const key of [
      "body",
      "prompt_text",
      "response",
      "sessionFile",
      "rolloutPath",
      "email",
      "extensionPath",
      "err",
      "access",
      "refresh",
      "access_token",
      "refresh_token",
      "cwd",
      "server.address",
      "dockerfile",
      "context",
      "exception.stacktrace",
    ]) {
      expect(sent[0]).toContain(`'${key}'`);
    }
    expect(sent[0]).toContain("mapValues(attrs_string)");
    expect(sent[0]).toContain("k != 'x.targets' AND lengthUTF8(v) > 512");
    expect(sent[0]).toContain(
      "JSONExtractString(payload_json, 'failure_signature')) > 160",
    );
    expect(sent[0]).not.toContain("toUInt64(0),");
  });

  test("pipeline queries Jev decisions/judgments/failures, sidecar judges, probe runs, host parity, and decorates loaders/daily_rows", async () => {
    const sent: string[] = [];
    const routes: [string, Row[]][] = [
      [
        "error_code",
        [
          { view: "load_spans", stale: 0, refresh_error: 0, error_code: "" },
          { view: "sweep_logs", stale: 1, refresh_error: 1, error_code: "241" },
          { view: "load_logs", stale: 1, refresh_error: 0, error_code: "" },
        ],
      ],
      [
        "GROUP BY day, harness ORDER BY day, harness",
        [
          { day: "2026-09-27", harness: "", n: 5 },
          { day: "2026-09-27", harness: "oh-my-pi", n: 10 },
        ],
      ],
      [
        "AS p50_latency_ms",
        [
          {
            calls: 12,
            attempts: 15,
            retries: 3,
            retry_rate: 25,
            labelled: 9,
            failed: 3,
            cost_usd: 0.0123,
            timed: 12,
            p50_latency_ms: 420,
            p95_latency_ms: 1450,
            v2_rows: 10,
            v1_rows: 2,
            question_versions: 1,
          },
        ],
      ],
      [
        "AS triggered_or_populated",
        [
          {
            judgment: "task_type",
            primitive: "choice",
            cases: 9,
            attempts: 10,
            triggered_or_populated: 9,
            trigger_rate: 100,
            avg_confidence_or_score: 0.92,
            v2_cases: 9,
            failed_cases: 3,
          },
        ],
      ],
      [
        "GROUP BY reason, status",
        [
          {
            reason: "request_failed",
            status: "failed",
            failures: 3,
            attempts: 6,
            last_seen: "2026-09-27 12:00:00",
          },
        ],
      ],
      [
        "GROUP BY question_version, judge_model",
        [
          {
            question_version: "rubric-v2.1",
            judge_model: "gemini-2.5-flash",
            first_seen: "2026-09-25 00:00:00",
            last_seen: "2026-09-27 12:00:00",
            prompts: 9,
            decisions: 12,
          },
        ],
      ],
      [
        "AS clean_rate",
        [
          {
            harness: "claude-code",
            rows: 500,
            clean_rows: 498,
            forbidden_keys: 1,
            status_over_limit: 1,
            home_paths: 0,
            violations: 2,
            clean_rate: 99.6,
          },
        ],
      ],
      [
        "FROM introspection.sidecar_judges",
        [
          {
            judge_kind: "advise",
            calls: 4,
            fired: 1,
            fire_rate: 25,
            total_seconds: 8.5,
            cost_usd: 0.02,
          },
        ],
      ],
      [
        "FROM introspection.probe_runs",
        [
          {
            harness: "claude-code",
            model: "claude-sonnet-4-6",
            runs: 3,
            passed: 3,
            pass_rate: 100,
            avg_score: 0.95,
            last_run_at: "2026-09-27 10:00:00",
          },
        ],
      ],
      [
        "AS with_host",
        [
          {
            harness: "",
            calls: 100,
            with_host: 95,
            fill_rate: 95,
            distinct_hosts: 2,
          },
        ],
      ],
      [
        "AS matched_sessions",
        [
          {
            harness: "",
            hook_sessions: 10,
            otel_sessions: 12,
            matched_sessions: 9,
            parity_rate: 69.2,
          },
        ],
      ],
      [
        "AS truncation_rate",
        [
          {
            harness: "",
            calls: 100,
            populated_calls: 80,
            null_calls: 20,
            null_rate: 20,
            truncated_calls: 4,
            truncation_rate: 5,
          },
        ],
      ],
    ];
    const query: Query = async (sql) => {
      sent.push(sql);
      return routes.find(([needle]) => sql.includes(needle))?.[1] ?? [];
    };
    const { data } = await pipelineData(
      query,
      registry(),
      { harness: "claude-code" },
      true,
      {
        counts: Promise.resolve(counting([], [])),
        sanitization: Promise.resolve([]),
        unrouted: Promise.resolve({ list: [], totals: [] }),
      },
    );
    const freshnessSql = sent.find((sql) =>
      sql.includes("FROM introspection.pipeline_raw_freshness"),
    )!;
    expect(freshnessSql).toContain("FROM introspection.pipeline_raw_freshness");
    const decisionsSql = sent.find((sql) => sql.includes("AS p50_latency_ms"))!;
    expect(decisionsSql).toContain(
      "FROM introspection.prompt_labels AS pl FINAL",
    );
    expect(decisionsSql).toContain("{harness:String}");
    expect(decisionsSql).toContain("pl.status != 'relabel_failed'");
    expect(decisionsSql).toContain("position(pl.prompt_key, '#attempt:') = 0");
    expect(decisionsSql).toContain("v2_rows");
    expect(decisionsSql).toContain("question_versions");

    const failuresSql = sent.find((sql) =>
      sql.includes("GROUP BY reason, status"),
    )!;
    expect(failuresSql).toContain("{harness:String}");
    expect(failuresSql).not.toContain("relabel_failed");

    const probeSql = sent.find((sql) =>
      sql.includes("FROM introspection.probe_runs"),
    )!;
    expect(probeSql).toContain("FROM introspection.probe_runs AS p FINAL");
    expect(probeSql).toContain(
      "if(p.model != '', p.model, p.response_model) AS model",
    );
    expect(probeSql).toContain("p.passed = 1");
    expect(probeSql).toContain("AS completed_runs");
    expect(probeSql).toContain("AS exec_errors");

    expect(JEV_JUDGMENTS).toContain("{harness:String}");
    expect(JEV_JUDGMENTS).toContain("status != 'relabel_failed'");
    expect(JEV_JUDGMENTS).toContain("position(prompt_key, '#attempt:') = 0");
    expect(JEV_JUDGMENTS).toContain(
      "avgIf(prompt_specificity_score, status = 'labelled' AND classifier_version >= 2)",
    );
    expect(JEV_JUDGMENTS).toContain(
      "avgIf(complexity_score, status = 'labelled' AND classifier_version >= 2)",
    );
    expect(JEV_JUDGMENTS).toContain(
      "avgIf(rework_severity_score, status = 'labelled' AND classifier_version >= 2 AND correction >= 0.5)",
    );

    for (const judgment of [
      "task_type",
      "sentiment",
      "correction",
      "correction_kind",
      "proactive_gap",
      "handoff_any_fits",
      "handoff_intent",
      "prompt_specificity",
      "complexity",
      "rework_severity",
      "friction_target",
    ])
      expect(JEV_JUDGMENTS).toContain(`'${judgment}' AS judgment`);

    expect(data["jev_decisions"]).toHaveLength(1);
    expect(data["jev_judgments"]).toHaveLength(1);
    expect(data["jev_rubric_versions"]).toEqual([
      {
        question_version: "rubric-v2.1",
        judge_model: "gemini-2.5-flash",
        first_seen: "2026-09-25 00:00:00",
        last_seen: "2026-09-27 12:00:00",
        prompts: 9,
        decisions: 12,
      },
    ]);
    expect(data["sanitization_by_harness"]).toHaveLength(1);
    expect(data["sanitization_by_harness"]![0]).toMatchObject({
      harness: "claude-code",
      clean_rows: 498,
      forbidden_keys: 1,
      clean_rate: 99.6,
    });
    expect(data["jev_failures"]).toEqual([
      {
        reason: "request_failed",
        status: "failed",
        failures: 3,
        attempts: 6,
        last_seen: "2026-09-27 12:00:00",
      },
    ]);
    expect(data["sidecar_judges"]).toHaveLength(1);
    expect(data["probe_runs"]).toHaveLength(1);
    expect(data["host_parity"]).toHaveLength(1);
    expect(data["hook_otel_parity"]).toHaveLength(1);
    expect(data["output_length_parity"]).toHaveLength(1);

    // Server-side loader & daily row decoration
    expect(data["loaders"]![0]).toMatchObject({
      status_label: "OK",
      error_category: "ok",
      error_summary: "—",
    });
    expect(data["loaders"]![1]).toMatchObject({
      status_label: "Memory limit exceeded",
      error_category: "memory_limit_exceeded",
      error_summary: "Memory limit exceeded",
    });
    expect(data["loaders"]![2]).toMatchObject({
      status_label: "Overdue",
      error_category: "overdue",
      error_summary: "Overdue",
    });
    expect(data["loader_exceptions"]).toHaveLength(2);
    expect(
      classifyLoaderStatus({ refresh_error: 1, error_code: "62", stale: 1 }),
    ).toEqual({
      status_label: "Refresh failed",
      error_category: "clickhouse_error",
      error_summary: "Refresh failed",
    });
    expect(data["daily_rows"]).toEqual([
      {
        day: "2026-09-27",
        harness: "",
        n: 5,
        harness_key: "unresolved",
        harness_label: "unresolved (Codex hook)",
      },
      {
        day: "2026-09-27",
        harness: "oh-my-pi",
        n: 10,
        harness_key: "oh-my-pi",
        harness_label: "omp",
      },
    ]);
    expect(data["verdict"]).toHaveLength(1);
    expect(data["host_parity"]![0]).toMatchObject({ parity_status: "healthy" });
  });

  test("classifies fact lag and host parity thresholds and builds server pipeline verdict", () => {
    expect(classifyFactLag({ facts_missing: 1, lag_seconds: 0 })).toBe(
      "missing",
    );
    expect(classifyFactLag({ facts_missing: 0, lag_seconds: 3600 })).toBe(
      "healthy",
    );
    expect(classifyFactLag({ facts_missing: 0, lag_seconds: 3601 })).toBe(
      "warning",
    );
    expect(classifyFactLag({ facts_missing: 0, lag_seconds: 21_601 })).toBe(
      "critical",
    );

    expect(classifyHostParity({ calls: 0, fill_rate: null })).toBe("empty");
    expect(classifyHostParity({ calls: 100, fill_rate: 95 })).toBe("healthy");
    expect(classifyHostParity({ calls: 100, fill_rate: 72 })).toBe("warning");
    expect(classifyHostParity({ calls: 100, fill_rate: 49.9 })).toBe(
      "critical",
    );

    expect(
      buildPipelineVerdict({
        unexplained: 0,
        parity: [{ harness: "claude-code", ok: 1 }],
        sanitization: [{ source: "", violations: 0 }],
        loadersFailing: 0,
        spoolExceptions: 0,
        freshness: [{ lag_status: "healthy" }],
        hostParity: [{ harness: "claude-code", parity_status: "healthy" }],
        unavailable: [],
      }),
    ).toMatchObject({ tone: "improving", label: "Healthy" });

    expect(
      buildPipelineVerdict({
        unexplained: 0,
        parity: [{ harness: "claude-code", ok: 1 }],
        sanitization: [{ source: "", violations: 0 }],
        loadersFailing: 0,
        spoolExceptions: 0,
        freshness: [{ lag_status: "warning" }],
        hostParity: [{ harness: "claude-code", parity_status: "warning" }],
        unavailable: [],
      }),
    ).toMatchObject({ tone: "episodic", label: "Degraded", warning_count: 2 });

    expect(
      buildPipelineVerdict({
        unexplained: 0,
        parity: [{ harness: "claude-code", ok: 1 }],
        sanitization: [{ source: "", violations: 0 }],
        loadersFailing: 0,
        spoolExceptions: 0,
        freshness: [{ lag_status: "critical" }],
        hostParity: [{ harness: "claude-code", parity_status: "critical" }],
        unavailable: [],
      }),
    ).toMatchObject({ tone: "worsening", label: "Inspect", critical_count: 2 });
  });

  test("a failed required check makes the verdict unavailable instead of healthy", async () => {
    const { data, errors } = await pipelineData(noRows, registry(), {}, true, {
      counts: Promise.resolve(
        counting([{ harness: "claude-code", t0: 3, u0: 2 }], []),
      ),
      sanitization: Promise.reject(new Error("sanitization query failed")),
      unrouted: Promise.resolve({ list: [], totals: [] }),
    });
    expect(errors["sanitization"]).toBeDefined();
    const verdict = data["verdict"]![0]!;
    expect(verdict["label"]).not.toBe("Healthy");
    expect(String(verdict["headline"])).toContain(
      "sanitization check failed to run",
    );
    expect(verdict["unavailable_count"]).toBe(1);
  });

  test("Track 2 pipeline fixes: Running/WaitingForDependencies loaders, unrouted/sidecar unavailable verdict, hook_otel_parity outage verdict, spans subagent parity, windowed sanitization, and Jev coverage", async () => {
    // #53: Running and WaitingForDependencies are distinguished from Overdue
    expect(
      classifyLoaderStatus({ status: "Running", refresh_error: 0, stale: 0 }),
    ).toEqual({
      status_label: "Running",
      error_category: "running",
      error_summary: "—",
    });
    expect(
      classifyLoaderStatus({
        status: "WaitingForDependencies",
        refresh_error: 0,
        stale: 0,
      }),
    ).toEqual({
      status_label: "Waiting for dependencies",
      error_category: "waiting",
      error_summary: "—",
    });

    // #42: unrouted and sidecar_judges failures increment unavailable_count
    const { data: unroutedFail } = await pipelineData(
      async (sql) => {
        if (sql.includes("FROM introspection.sidecar_judges"))
          throw new Error("Code: 241");
        return [];
      },
      registry(),
      {},
      true,
      {
        counts: Promise.resolve(counting([], [])),
        sanitization: Promise.resolve([{ source: "", violations: 0 }]),
        unrouted: Promise.reject(new Error("Code: 241")),
      },
    );
    expect(unroutedFail["verdict"]![0]!["unavailable_count"]).toBe(2);
    expect(unroutedFail["verdict"]![0]!["label"]).toBe("Unavailable");

    // #54: hook_otel_parity complete outage triggers critical Inspect verdict
    const outageVerdict = buildPipelineVerdict({
      unexplained: 0,
      parity: [{ harness: "oh-my-pi", ok: 1 }],
      sanitization: [{ source: "", violations: 0 }],
      loadersFailing: 0,
      spoolExceptions: 0,
      freshness: [{ lag_status: "healthy" }],
      hostParity: [{ harness: "oh-my-pi", parity_status: "healthy" }],
      hookOtelParity: [
        {
          harness: "oh-my-pi",
          hook_sessions: 0,
          otel_sessions: 214,
          matched_sessions: 0,
          eligible_sessions: 214,
          parity_rate: 0,
          parity_applicability: "applicable",
        },
      ],
      unavailable: [],
    });
    expect(outageVerdict).toMatchObject({
      tone: "worsening",
      label: "Inspect",
      critical_count: 1,
    });
    expect(String(outageVerdict["headline"])).toContain("hook outage");

    // #55: hookOtelParityQuery includes spans for subagent sessions
    const paritySql = hookOtelParityQuery(withHookRoute());
    expect(paritySql).toContain("FROM introspection.spans");
    expect(paritySql).toContain("attrs_string['gen_ai.conversation.id']");

    // #43: windowed sanitization excludes agent_name and bounds to start..end
    const sent: string[] = [];
    await sanitizationRows(
      async (sql) => {
        sent.push(sql);
        return [];
      },
      { start: "2026-11-26 00:00:00.000", end: "2026-12-10 00:00:00.000" },
    );
    expect(sent[0]).toContain("k != 'agent_name'");
    expect(sent[0]).toContain("WHERE ts >= {start:DateTime64(3, 'UTC')}");
    expect(sent[0]).toContain("/root([/[:space:];:,\"]|$)'");

    // #56 & P2-4: JEV_DECISIONS exposes eligible_prompts, labelled_prompts, unlabelled_prompts, coverage_pct
    const { sql: allSql } = await run();
    expect(allSql).toContain("AS prompt_logs");
    expect(allSql).toContain("AS eligible_prompts");
    expect(allSql).toContain("AS labelled_prompts");
    expect(allSql).toContain("AS unlabelled_prompts");
    expect(allSql).toContain("AS label_coverage_rate");
    expect(allSql).toContain("AS coverage_pct");
    expect(allSql).toContain("AS task_label_coverage_rate");

    // P2-4: JEV_RUBRIC_VERSIONS returns version IDs, judge model, cutover timestamps, prompts, and decisions
    expect(JEV_RUBRIC_VERSIONS).toContain("AS question_version");
    expect(JEV_RUBRIC_VERSIONS).toContain("AS judge_model");
    expect(JEV_RUBRIC_VERSIONS).toContain("AS first_seen");
    expect(JEV_RUBRIC_VERSIONS).toContain("AS last_seen");
    expect(JEV_RUBRIC_VERSIONS).toContain("AS prompts");
    expect(JEV_RUBRIC_VERSIONS).toContain("AS decisions");
    expect(JEV_RUBRIC_VERSIONS).toContain(
      "GROUP BY question_version, judge_model",
    );

    // P2-7: SANITIZATION_BY_HARNESS reads only reader-safe facts tables (zero direct raw SigNoz access)
    expect(SANITIZATION_BY_HARNESS).toContain("FROM introspection.spans");
    expect(SANITIZATION_BY_HARNESS).toContain("FROM introspection.logs");
    expect(SANITIZATION_BY_HARNESS).toContain("FROM introspection.hook_events");
    expect(SANITIZATION_BY_HARNESS).toContain("AS clean_rows");
    expect(SANITIZATION_BY_HARNESS).toContain("AS clean_rate");
    expect(SANITIZATION_BY_HARNESS).toContain("AS forbidden_keys");
    expect(SANITIZATION_BY_HARNESS).not.toContain(
      "signoz_logs.distributed_logs_v2",
    );
    expect(SANITIZATION_BY_HARNESS).not.toContain(
      "signoz_traces.distributed_signoz_index_v3",
    );

    // Data QA #71, #73/#74, #77, #79: directional hook-OTel, usage-to-task parity, snapshot watermark
    expect(paritySql).toContain("AS hook_only_sessions");
    expect(paritySql).toContain("AS otel_only_sessions");
    expect(paritySql).toContain("AS hook_only_events");
    expect(allSql).toContain("refresh_usage_events_recent");
    expect(allSql).toContain("AS unlinked_tokens");
    expect(allSql).toContain("AS unlinked_pct");
  });

  test("SANITIZATION_BY_HARNESS avoids ClickHouse aggregate alias shadowing", () => {
    expect(SANITIZATION_BY_HARNESS).toContain("per_source AS (");
    expect(SANITIZATION_BY_HARNESS).toContain("agg AS (");
    expect(SANITIZATION_BY_HARNESS).toContain(
      "toUInt64(sum(s.src_rows)) AS total_rows",
    );
    expect(SANITIZATION_BY_HARNESS).toContain(
      "toUInt64(a.total_forbidden_keys + a.total_status_over_limit + a.total_home_paths) AS violations",
    );
    expect(SANITIZATION_BY_HARNESS).not.toMatch(
      /sum\((?:rows|clean_rows|forbidden_keys|status_over_limit|home_paths)\)/,
    );
  });
});
