import { describe, expect, it } from "bun:test";

import { FactsError, type SqlRunner } from "../core/clickhouse";
import * as attrGuard from "./attribution-guard";
import * as driftMod from "./drift";
import {
  makeDriftFixture,
  makeSessionFixture,
  makeSummaryFixture,
  mockRunner,
  runPython,
  toJsonl,
} from "./drift-test-fixtures";
import { PY_SQL_ORACLE, collectTsSqlBundle } from "./drift-test-sql-oracle";
import * as filters from "./filters";
import * as sessionMod from "./session";
import * as sqlMod from "./sql";
import * as summaryMod from "./summary";

describe("sql, filters, and attribution-guard", () => {
  it("validates identifiers, rounds like Python, and paginates cursors", async () => {
    expect(sqlMod.validateDb("introspection")).toBe("introspection");
    expect(() => sqlMod.validateDb("bad-db")).toThrow("invalid database");
    expect(() => sqlMod.validatePositive("days", 0)).toThrow("must be >= 1");
    expect(sqlMod.asInt(2.5)).toBe(2);
    expect(sqlMod.asInt(3.5)).toBe(4);
    expect(sqlMod.pyRound(8.12345, 4)).toBe(8.1235);
    expect(sqlMod.pyRound(1.005, 2)).toBe(1);
    expect(sqlMod.asInt("  ", 7)).toBe(7);
    expect(sqlMod.asOptFloat(Number.NaN)).toBeNull();
    expect(sqlMod.asFloat("1.25")).toBe(1.25);
    expect(filters.defaultHygiene({ includeUnattributed: true })).toBe(
      "structural_clean",
    );
    expect(filters.defaultHygiene({ includeAllClasses: true })).toBe("");
    expect(filters.roundOpt(Number.POSITIVE_INFINITY)).toBeNull();
    expect(filters.pct(1, 0)).toBeNull();
    expect(() => filters.validateBucketClass("invalid_cls")).toThrow(
      "unknown bucket_class",
    );
    let pageCalls = 0;
    const rows = await sqlMod.pagedRows(
      async () => {
        pageCalls += 1;
        return pageCalls === 1
          ? toJsonl([
              { id: "a", ts: "2026-01-01" },
              { id: "b", ts: "2026-01-02" },
            ])
          : toJsonl([{ id: "c", ts: "2026-01-03" }]);
      },
      (after) => `SELECT * ${sqlMod.cursorClause("ts, id", after)}`,
      ["ts", "id"],
      { pageRows: 2 },
    );
    expect(rows).toHaveLength(3);
    expect(pageCalls).toBe(2);
  });

  it("matches Python SQL strings byte-for-byte across all 28 builders", () => {
    const pySql = runPython<Record<string, string>>(PY_SQL_ORACLE, null);
    expect(collectTsSqlBundle()).toEqual(pySql);
  });

  it("handles attribution guard gating and error resilience", async () => {
    const skipped = await attrGuard.attributionCompletenessCaveats(
      async () => {
        throw new FactsError("should not run");
      },
      { database: "introspection", days: 14, includeUnattributed: true },
    );
    expect(skipped).toEqual([]);
    const errRes = await attrGuard.attributionCompletenessCaveats(
      async () => {
        throw new FactsError("connection refused");
      },
      { database: "introspection", days: 14 },
    );
    expect(errRes).toEqual([]);
  });
});

describe("Python parity for drift, session, and summary", () => {
  it("matches Python drift() output exactly", async () => {
    const fx = makeDriftFixture();
    const { run } = mockRunner([
      ["drift_window AS window", toJsonl(fx.mvRows)],
      ["hook_window AS window", toJsonl(fx.hookRows)],
      ["cache_cliff_n", toJsonl(fx.taskStrata)],
      ["AS day,", toJsonl(fx.dailyTasks)],
      ["rated_calls", toJsonl(fx.calls)],
      ["unattributed_tasks", toJsonl(fx.attrRows)],
    ]);
    const routed: SqlRunner = async (sql) =>
      sql.includes("AS day,") && sql.includes("model_calls_snapshot")
        ? toJsonl(fx.dailyCalls)
        : run(sql);
    const tsOut = await driftMod.drift(routed, {
      baselineDays: 60,
      recentDays: 14,
      harness: "claude_code",
    });
    const pyOut = runPython<driftMod.DriftResult>(
      `import json, sys
from agent_introspection.diagnosis import drift as m
fx = json.load(sys.stdin)
jl = lambda rows: "\\n".join(json.dumps(r) for r in rows)
def run(s):
    if "drift_window AS window" in s: return jl(fx["mvRows"])
    if "hook_window AS window" in s: return jl(fx["hookRows"])
    if "cache_cliff_n" in s: return jl(fx["taskStrata"])
    if "AS day," in s and "model_calls_snapshot" in s: return jl(fx["dailyCalls"])
    if "AS day," in s: return jl(fx["dailyTasks"])
    if "rated_calls" in s: return jl(fx["calls"])
    if "unattributed_tasks" in s: return jl(fx["attrRows"])
    return ""
print(json.dumps(m.drift(run, baseline_days=60, recent_days=14, harness="claude_code")))`,
      fx,
    );
    expect(tsOut).toEqual(pyOut);
    expect(tsOut.alerts.length).toBeGreaterThan(0);
    expect(tsOut.models[0]?.status).toBe("multivariate_drift");
    expect(tsOut.data_caveats).toHaveLength(2);
  });

  it("matches Python session() output and handles SafetyPage + safety errors", async () => {
    expect(() => new sessionMod.SafetyPage({ limit: 0 })).toThrow(
      "safety_limit",
    );
    expect(() => new sessionMod.SafetyPage({ offset: -1 })).toThrow(
      "safety_offset",
    );
    expect(() => new sessionMod.SafetyPage({ tier: "bogus" })).toThrow(
      "unknown safety_tier",
    );
    const fx = makeSessionFixture();
    const { run } = mockRunner([
      ["has_pre_horizon_data", toJsonl(fx.preHorizon)],
      ["AS found,", toJsonl(fx.bounds)],
      ["task_diagnostics_snapshot", toJsonl(fx.tasks)],
      ["FROM introspection.tool_calls AS tc", toJsonl(fx.calls)],
      ["FROM introspection.usage_events", toJsonl(fx.usage)],
      ["FROM introspection.user_signals", toJsonl(fx.signals)],
      ["GROUP BY s.event_family", toJsonl(fx.safetySummary)],
      ["FROM introspection.safety_events_snapshot", toJsonl(fx.safetyEvents)],
    ]);
    const page = new sessionMod.SafetyPage({ limit: 1, offset: 0 });
    const tsOut = await sessionMod.session(run, {
      harness: "claude_code",
      sessionId: "s1",
      safetyPage: page,
    });
    const pyOut = runPython<sessionMod.SessionResult>(
      `import json, sys
from agent_introspection.diagnosis import session as m
fx = json.load(sys.stdin)
jl = lambda rows: "\\n".join(json.dumps(r) for r in rows)
def run(s):
    if "has_pre_horizon_data" in s: return jl(fx["preHorizon"])
    if "AS found," in s: return jl(fx["bounds"])
    if "task_diagnostics_snapshot" in s: return jl(fx["tasks"])
    if "FROM introspection.tool_calls AS tc" in s: return jl(fx["calls"])
    if "FROM introspection.usage_events" in s: return jl(fx["usage"])
    if "FROM introspection.user_signals" in s: return jl(fx["signals"])
    if "GROUP BY s.event_family" in s: return jl(fx["safetySummary"])
    if "FROM introspection.safety_events_snapshot" in s: return jl(fx["safetyEvents"])
    return ""
print(json.dumps(m.session(run, harness="claude_code", session_id="s1", safety_page=m.SafetyPage(limit=1, offset=0))))`,
      fx,
    );
    expect(tsOut).toEqual(pyOut);
    const errRunner = mockRunner([
      [
        "safety_events_snapshot",
        () => {
          throw new FactsError("failed for /Users/alice/secret");
        },
      ],
    ]);
    const errOut = await sessionMod.session(errRunner.run, {
      harness: "claude_code",
      sessionId: "s2",
    });
    expect(errOut.safety_events.status).toBe("unavailable");
    expect(errOut.safety_events.error).not.toContain("/Users/alice");
  });

  it("matches Python summary() output and handles unavailable safety_daily", async () => {
    const fx = makeSummaryFixture();
    const { run } = mockRunner([
      ["unattributed_tasks", toJsonl(fx.attr)],
      ["GROUP BY project_bucket, bucket_class, date", toJsonl(fx.daily)],
      ["GROUP BY project_bucket, bucket_class", toJsonl(fx.buckets)],
      ["GROUP BY harness", toJsonl(fx.harnesses)],
      ["structural_clean_tasks", toJsonl(fx.overview)],
      ["GROUP BY error_category", toJsonl(fx.errors)],
      ["th13_affected_calls", toJsonl(fx.safetyDaily)],
      ["cliff_tokens", toJsonl(fx.drivers)],
      ["GROUP BY task_type", toJsonl(fx.workTypes)],
    ]);
    const tsOut = await summaryMod.summary(run, {
      days: 100,
      windowMode: "active",
      asOf: "2026-03-20",
    });
    const pyOut = runPython<summaryMod.SummaryResult>(
      `import datetime as dt, json, sys
from agent_introspection.diagnosis import summary as m
fx = json.load(sys.stdin)
jl = lambda rows: "\\n".join(json.dumps(r) for r in rows)
def run(s):
    if "unattributed_tasks" in s: return jl(fx["attr"])
    if "GROUP BY project_bucket, bucket_class, date" in s: return jl(fx["daily"])
    if "GROUP BY project_bucket, bucket_class" in s: return jl(fx["buckets"])
    if "GROUP BY harness" in s: return jl(fx["harnesses"])
    if "structural_clean_tasks" in s: return jl(fx["overview"])
    if "GROUP BY error_category" in s: return jl(fx["errors"])
    if "th13_affected_calls" in s: return jl(fx["safetyDaily"])
    if "cliff_tokens" in s: return jl(fx["drivers"])
    if "GROUP BY task_type" in s: return jl(fx["workTypes"])
    return ""
print(json.dumps(m.summary(run, days=100, window_mode="active", as_of=dt.date(2026, 3, 20))))`,
      fx,
    );
    expect(tsOut).toEqual(pyOut);
    const unavailableRunner = mockRunner([
      ["GROUP BY project_bucket, bucket_class, date", toJsonl(fx.daily)],
      ["structural_clean_tasks", toJsonl(fx.overview)],
      [
        "th13_affected_calls",
        () => {
          throw new FactsError("safety table missing");
        },
      ],
    ]);
    const unavailOut = await summaryMod.summary(unavailableRunner.run, {
      days: 30,
      windowMode: "calendar",
      asOf: "2026-03-20",
    });
    const th13 = unavailOut.theme_health.find((t) => t.theme_id === "TH-13");
    expect(th13?.status).toBe("unavailable");
    expect(th13?.data_caveats?.[0]?.code).toBe("safety_daily_unavailable");
    await expect(
      summaryMod.summary(run, { windowMode: "invalid" }),
    ).rejects.toThrow("window_mode");
  });

  it("covers drift status precedence, session edge cases, and multi-bucket pockets", async () => {
    const sig = [{ metric: "x" }];
    const empty = { pca: [], cusum: [], ewma: [], watch: [] };
    expect(driftMod.driftStatus(5, 5, { ...empty, pca: sig })[0]).toBe(
      "multivariate_drift",
    );
    expect(driftMod.driftStatus(5, 30, { ...empty, cusum: sig })).toEqual([
      "insufficient_data",
      [],
    ]);
    expect(driftMod.driftStatus(30, 30, { ...empty, cusum: sig })[0]).toBe(
      "step_regression",
    );
    expect(driftMod.driftStatus(30, 30, { ...empty, ewma: sig })[0]).toBe(
      "gradual_erosion",
    );
    expect(driftMod.driftStatus(30, 30, { ...empty, watch: sig })[0]).toBe(
      "watch",
    );
    expect(driftMod.driftStatus(30, 30, empty)).toEqual(["stable", []]);
    expect(sessionMod.parseTsSeconds("2026-02-30 00:00:00")).toBeNull();
    expect(sessionMod.parseTsSeconds("2026-03-01T00:00:00+01:00")).toBe(
      sessionMod.parseTsSeconds("2026-02-28 23:00:00"),
    );
    expect(
      sessionMod.compressPhases([
        { action_kind: "explore_read", outcome: "succeeded" },
        { action_kind: "explore_search", outcome: "succeeded" },
        { action_kind: "verify", outcome: "succeeded" },
      ])[0],
    ).toBe("explore(2) -> verify:ok(1)");
    const preLive = mockRunner([
      ["has_pre_horizon_data", toJsonl([{ has_pre_horizon_data: 1 }])],
      ["AS found,", toJsonl([{ found: 0, min_ts: "", max_ts: "" }])],
    ]);
    const preOut = await sessionMod.session(preLive.run, {
      harness: "codex",
      sessionId: "old-1",
    });
    expect(preOut.predates_snapshot).toBe(true);
    expect(preOut.source).toBe("live");
    const pockets = summaryMod.computePortfolioThemeHealth(
      [
        {
          date: "2026-03-19",
          project_bucket: "good-repo",
          tasks: 12,
          errored_tasks: 1,
        },
        {
          date: "2026-03-19",
          project_bucket: "bad-repo",
          tasks: 12,
          errored_tasks: 6,
        },
      ],
      { asOf: "2026-03-20" },
    );
    const th04 = pockets.find((p) => p.theme_id === "TH-04");
    expect(th04?.qualifying_projects).toBe(2);
    expect(th04?.best_bucket).toBe("good-repo");
    expect(th04?.worst_bucket).toBe("bad-repo");
    expect(th04?.spread_pp).toBe(41.67);
  });
});
