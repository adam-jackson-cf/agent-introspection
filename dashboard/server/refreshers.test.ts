import { describe, expect, test } from "bun:test";
import { asOfFor, readyPipelineRollups, refreshersFor } from "./refreshers";
import { VIEW_QUERIES } from "./views";

const viewScope = (view: keyof typeof VIEW_QUERIES, snapshots = true) =>
  refreshersFor(VIEW_QUERIES[view], snapshots);

describe("refreshers feeding a view", () => {
  const rows = [
    { view: "load_spans", as_of: "2026-09-30 11:59:00", stale: 0 },
    { view: "load_logs", as_of: "2026-09-30 11:59:00", stale: 0 },
    {
      view: "refresh_usage_events_recent",
      as_of: "2026-09-30 11:50:00",
      stale: 0,
    },
    {
      view: "refresh_usage_events_history",
      as_of: "2026-09-30 03:00:00",
      stale: 0,
    },
    {
      view: "refresh_model_calls_history",
      as_of: "2026-09-29 03:00:00",
      stale: 1,
    },
  ];

  test("a failed history refresher marks only the views that read its snapshot", () => {
    expect(viewScope("context")).toContain("refresh_usage_events_recent");
    expect(viewScope("context")).toContain("refresh_task_diagnostics_history");
    expect(viewScope("context")).not.toContain("refresh_model_calls_history");
    expect(asOfFor(rows, viewScope("context"))).toMatchObject({
      stale: false,
      historyStale: false,
      failing: [],
    });
    expect(viewScope("verification")).toContain("refresh_tool_calls_history");
    expect(viewScope("verification")).toContain("refresh_tool_calls_recent");
    expect(viewScope("friction")).toEqual(
      expect.arrayContaining([
        "refresh_daily_anchor_rollups_today",
        "refresh_daily_anchor_rollups_history",
        "refresh_task_diagnostics_history",
      ]),
    );
    expect(viewScope("friction")).not.toContain("refresh_task_labels_history");
    expect(viewScope("models")).toContain("refresh_model_calls_history");
    expect(asOfFor(rows, viewScope("models"))).toMatchObject({
      stale: false,
      historyStale: true,
      failing: ["refresh_model_calls_history"],
    });
    expect(asOfFor(rows, null)).toMatchObject({
      historyStale: true,
      failing: ["refresh_model_calls_history"],
    });
  });

  test("models tracks model_call_attempts snapshot refreshers for provider retries", () => {
    expect(viewScope("models")).toEqual(
      expect.arrayContaining([
        "refresh_model_call_attempts_recent",
        "refresh_model_call_attempts_history",
      ]),
    );
  });

  test("windows past the snapshot horizon depend on the minute, session bucket, and rollup loaders", () => {
    expect(refreshersFor(VIEW_QUERIES.models, false)).toEqual([
      "load_spans",
      "sweep_spans",
      "load_logs",
      "sweep_logs",
      "refresh_session_buckets",
      "refresh_codex_spawn_sessions",
      "refresh_daily_anchor_rollups_today",
      "refresh_daily_anchor_rollups_history",
    ]);
  });

  test("readyPipelineRollups requires both recent and history refreshers to have succeeded", () => {
    expect(
      readyPipelineRollups([
        {
          view: "refresh_daily_route_counts_recent",
          as_of: "2026-09-30 11:50:00",
        },
        {
          view: "refresh_daily_route_counts_history",
          as_of: "1970-01-01 00:00:00",
        },
        {
          view: "refresh_daily_ingest_counts_recent",
          as_of: "2026-09-30 11:52:00",
        },
        {
          view: "refresh_daily_ingest_counts_history",
          as_of: "2026-09-30 02:55:00",
        },
        {
          view: "refresh_daily_unrouted_counts_recent",
          as_of: "2026-09-30 11:58:00",
        },
      ]),
    ).toEqual(new Set(["daily_ingest_counts"]));
  });

  test("a view reading hook tables depends on their record loaders, even past the snapshots", () => {
    const hooks = { a: "SELECT 1 FROM introspection.hook_rows" };
    expect(refreshersFor(hooks, false)).toEqual([
      "load_spans",
      "sweep_spans",
      "load_logs",
      "sweep_logs",
      "load_hook_events",
      "sweep_hook_events",
    ]);
    expect(refreshersFor({ a: "SELECT 1" }, true)).toEqual([
      "load_spans",
      "sweep_spans",
      "load_logs",
      "sweep_logs",
    ]);
  });

  test("a failed loader or recent refresher is stale; with nothing in scope the time is unknown", () => {
    const loader = rows.map((row) =>
      row.view === "load_logs" ? { ...row, stale: 1 } : row,
    );
    expect(asOfFor(loader, ["load_logs"])).toMatchObject({
      stale: true,
      historyStale: false,
    });
    expect(asOfFor(rows, ["missing"])).toBeNull();
    const never = { view: "load_logs", as_of: null, stale: 1 };
    expect(asOfFor([never], null)).toBeNull();
    expect(asOfFor([never, ...rows], null)?.at).toBe("2026-09-30T11:50:00Z");
    expect(
      asOfFor(rows, ["load_spans", "refresh_usage_events_recent"])?.at,
    ).toBe("2026-09-30T11:50:00Z");
    expect(
      asOfFor(rows, ["load_spans", "refresh_usage_events_history"])?.at,
    ).toBe("2026-09-30T11:59:00Z");
  });

  test("a failing sweep is stale and named, but never lowers the as-of time", () => {
    const sweeps = [
      { view: "sweep_spans", as_of: "2026-09-30 11:00:00", stale: 0 },
      { view: "sweep_logs", as_of: "2026-09-30 11:00:00", stale: 1 },
    ];
    const withSweeps = [...rows, ...sweeps];
    const scope = ["load_spans", "sweep_spans", "load_logs", "sweep_logs"];
    expect(asOfFor(withSweeps, scope)).toEqual({
      at: "2026-09-30T11:59:00Z",
      stale: true,
      historyStale: false,
      failing: ["sweep_logs"],
    });
    expect(asOfFor(withSweeps, ["sweep_spans"])).toBeNull();
  });

  test("all analytical rollup views track their rollup and snapshot refreshers", () => {
    for (const view of [
      "overview",
      "verification",
      "instruction",
      "tools",
      "models",
      "context",
      "friction",
      "cost",
    ] as const) {
      expect(viewScope(view)).toEqual(
        expect.arrayContaining([
          "refresh_daily_anchor_rollups_today",
          "refresh_daily_anchor_rollups_history",
        ]),
      );
    }
    expect(viewScope("cost")).toEqual(
      expect.arrayContaining([
        "refresh_task_diagnostics_recent",
        "refresh_task_diagnostics_history",
      ]),
    );
    expect(viewScope("verification")).toEqual(
      expect.arrayContaining([
        "refresh_task_diagnostics_recent",
        "refresh_task_diagnostics_history",
        "refresh_tool_calls_recent",
        "refresh_tool_calls_history",
        "refresh_user_signals_recent",
        "refresh_user_signals_history",
      ]),
    );
  });

  test("an active refresher that has an exception is still reported failing", () => {
    const runningRows = [
      {
        view: "load_spans",
        status: "Scheduled",
        as_of: "2026-09-30 11:59:00",
        stale: 0,
      },
      {
        view: "refresh_usage_events_history",
        status: "Running",
        as_of: "2026-09-30 11:50:00",
        stale: 1,
      },
      {
        view: "refresh_tool_calls_recent",
        status: "WaitingForDependencies",
        as_of: "2026-09-30 11:55:00",
        stale: 1,
      },
    ];
    expect(asOfFor(runningRows, null)).toEqual({
      at: "2026-09-30T11:55:00Z",
      stale: true,
      historyStale: true,
      failing: ["refresh_tool_calls_recent", "refresh_usage_events_history"],
    });
  });
});
