import { describe, expect, test } from "bun:test";
import type {
  FacetsResponse,
  Registry,
  Row,
  ViewResponse,
} from "./src/contracts";
import { createApp, parseFilters, ttlCache } from "./server";
import { live, SNAPSHOT_DAYS, type Query } from "./server/clickhouse";
import { VIEW_QUERIES } from "./server/views";
import {
  enabling,
  END,
  HOST,
  registry,
  registryRows,
  START,
  withThroughput,
} from "./server/test-fixtures";

const parse = (query: string) =>
  parseFilters(new URL(`http://x/api/view?${query}`));

const failEveryBranch: Query = async (sql) => {
  if (sql.includes("introspection.signal"))
    return registryRows(registry(), sql);
  throw new Error("Code: 241. DB::Exception: Memory limit exceeded");
};

const failSanitization: Query = async (sql) => {
  if (sql.includes("AS long_status")) throw new Error("Timeout exceeded");
  return registryRows(registry(), sql);
};

describe("ttlCache", () => {
  test("shares a pending load, and drops a rejected one so the next load retries", async () => {
    const cached = ttlCache<number>(60_000, 4, () => 0);
    let calls = 0;
    const load = async () => {
      calls += 1;
      if (calls === 1) throw new Error("Code: 241");
      return calls;
    };
    await expect(cached("k", load)).rejects.toThrow("Code: 241");
    expect(await cached("k", load)).toBe(2);
    expect(await cached("k", load)).toBe(2);
    expect(calls).toBe(2);
  });
});

describe("request handling", () => {
  test("rejects untrusted hosts and non-GET methods", async () => {
    const app = createApp({ query: async () => [] });
    expect(
      (
        await app(
          new Request("http://127.0.0.1:4173/api/registry", {
            headers: { host: "evil:4173" },
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app(
          new Request("http://127.0.0.1:4173/api/registry", {
            method: "POST",
            headers: HOST,
          }),
        )
      ).status,
    ).toBe(405);
  });

  test("validates the window and harness before any query runs", () => {
    expect(parse(`start=${START}&end=${END}&harness=`)).toEqual({
      start: START,
      end: END,
      harness: "",
    });
    expect(parse(`start=${END}&end=${START}`)).toBeInstanceOf(Response);
    expect(parse(`start=2026-01-01T00:00:00Z&end=${END}`)).toBeInstanceOf(
      Response,
    );
    expect(parse(`start=${START}&end=${END}&harness=codex`)).toBeInstanceOf(
      Response,
    );
  });

  test("binds the window and harness as parameters, never as SQL text", async () => {
    const seen: { sql: string; params?: Record<string, string> | undefined }[] =
      [];
    const query: Query = async (sql, params) => {
      seen.push({ sql, params });
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, workflow: () => ({}) });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=cache&start=${START}&end=${END}&harness=oh-my-pi`,
        {
          headers: HOST,
        },
      ),
    );
    expect(response.status).toBe(200);
    const viewQueries = seen.filter((entry) =>
      entry.sql.includes("usage_events_snapshot"),
    );
    expect(viewQueries.length).toBeGreaterThan(0);
    for (const entry of viewQueries) {
      expect(entry.sql).not.toContain("oh-my-pi");
      expect(entry.params).toEqual({
        start: "2026-09-21 00:00:00.000",
        end: "2026-09-28 00:00:00.000",
        harness: "oh-my-pi",
        project_bucket: "",
        bucket_class: "",
      });
    }
  });

  test("reports an empty registry as unavailable instead of rendering without notes", async () => {
    const app = createApp({ query: async () => [] });
    const response = await app(
      new Request("http://127.0.0.1:4173/api/registry", { headers: HOST }),
    );
    expect(response.status).toBe(503);
  });
});

describe("partial views", () => {
  const NOW = new Date("2026-09-30T12:00:10.000Z");
  const load = async (query: Query, view: string) => {
    const app = createApp({ query, workflow: () => ({}), now: () => NOW });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=${view}&start=${START}&end=${END}&harness=`,
        { headers: HOST },
      ),
    );
    return { response, body: (await response.json()) as ViewResponse };
  };

  test("one failing branch returns 200 with that dataset empty and named in errors", async () => {
    const failing = VIEW_QUERIES.provider!["latency"]!;
    const query: Query = async (sql) => {
      if (sql === failing)
        throw new Error("Code: 241. DB::Exception: Memory limit exceeded");
      return registryRows(registry(), sql);
    };
    const { response, body } = await load(query, "provider");
    expect(response.status).toBe(200);
    expect(Object.keys(body.errors)).toEqual(["latency"]);
    expect(body.errors["latency"]).toContain("Code: 241");
    expect(body.data["latency"]).toEqual([]);
    expect(Object.keys(body.data)).toEqual(
      expect.arrayContaining(Object.keys(VIEW_QUERIES.provider!)),
    );
  });

  test("a pipeline part failing leaves the rest of the view", async () => {
    const { response, body } = await load(failSanitization, "pipeline");
    expect(response.status).toBe(200);
    expect(body.errors).toEqual({ sanitization: "Timeout exceeded" });
  });

  test("every branch failing fails the request", async () => {
    for (const view of ["provider", "pipeline"]) {
      const { response, body } = await load(failEveryBranch, view);
      expect(response.status).toBe(503);
      expect(JSON.stringify(body)).toContain("Code: 241");
      expect(body).not.toHaveProperty("data");
    }
  });
});

describe("snapshot horizon", () => {
  test("live queries read the fact views and the horizon matches facts.py", async () => {
    expect(
      live({ q: "SELECT 1 FROM introspection.tool_calls_snapshot AS c" }),
    ).toEqual({ q: "SELECT 1 FROM introspection.tool_calls AS c" });
    const facts = await Bun.file(
      `${import.meta.dir}/../src/agent_introspection/facts.py`,
    ).text();
    expect(facts).toContain(`SNAPSHOT_DAYS = ${SNAPSHOT_DAYS}\n`);
  });

  test("a 90-day window computed just before the request still reads the snapshots", async () => {
    const now = new Date("2026-09-30T12:00:00.000Z");
    const start = new Date(now.getTime() - SNAPSHOT_DAYS * 86_400_000 - 5_000);
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, workflow: () => ({}), now: () => now });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=cache&start=${start.toISOString()}&end=${now.toISOString()}&harness=`,
        { headers: HOST },
      ),
    );
    expect(response.status).toBe(200);
    const view = seen.filter((sql) => sql.includes("usage_events"));
    expect(view.length).toBeGreaterThan(0);
    expect(view.every((sql) => sql.includes("usage_events_snapshot"))).toBe(
      true,
    );
  });

  test("live-preset loads in one 10-minute slot share the route count queries; the next slot counts again", async () => {
    let now = new Date("2026-09-30T12:00:10.000Z");
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, workflow: () => ({}), now: () => now });
    const load = async (end: Date) => {
      const start = new Date(end.getTime() - 7 * 86_400_000);
      const response = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=cache&start=${start.toISOString()}&end=${end.toISOString()}&harness=`,
          { headers: HOST },
        ),
      );
      expect(response.status).toBe(200);
    };
    const countQueries = () =>
      seen.filter((sql) =>
        sql.includes("AND ts < {end:DateTime64(3, 'UTC')} GROUP BY harness"),
      ).length;

    await load(now);
    const perSlot = countQueries();
    expect(perSlot).toBeGreaterThan(0);
    now = new Date("2026-09-30T12:09:50.000Z");
    await load(now);
    expect(countQueries()).toBe(perSlot);
    now = new Date("2026-09-30T12:10:05.000Z");
    await load(now);
    expect(countQueries()).toBe(2 * perSlot);
  });

  test("a view reports its timings and the facts' freshness, loaded once per 10 minutes", async () => {
    const now = new Date("2026-09-30T12:00:10.000Z");
    let refreshes = 0;
    const query: Query = async (sql) => {
      if (sql.includes("system.view_refreshes")) {
        refreshes += 1;
        return [
          { view: "load_spans", as_of: "2026-09-30 11:58:00", stale: 1 },
          { view: "load_logs", as_of: "2026-09-30 11:57:00", stale: 0 },
        ];
      }
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, workflow: () => ({}), now: () => now });
    const load = async () =>
      (await (
        await app(
          new Request(
            `http://127.0.0.1:4173/api/view?view=cache&start=${START}&end=${END}&harness=`,
            { headers: HOST },
          ),
        )
      ).json()) as ViewResponse;
    const first = await load();
    await load();
    expect(first.asOf).toEqual({
      at: "2026-09-30T11:57:00Z",
      stale: true,
      historyStale: false,
      failing: ["load_spans"],
    });
    expect(Object.keys(first.timings)).toEqual([
      "registryMs",
      "routeCountsMs",
      "sqlMs",
    ]);
    expect(refreshes).toBe(1);
  });

  test("pipeline's whole-history checks are shared for 10 minutes and a failed check is retried", async () => {
    let now = new Date("2026-09-30T12:00:10.000Z");
    let fail = true;
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      if (sql.includes("AS long_status") && fail) {
        fail = false;
        throw new Error("Timeout exceeded");
      }
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, workflow: () => ({}), now: () => now });
    const load = async () => {
      const start = new Date(now.getTime() - 7 * 86_400_000);
      const response = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=pipeline&start=${start.toISOString()}&end=${now.toISOString()}&harness=`,
          { headers: HOST },
        ),
      );
      const body = (await response.json()) as ViewResponse;
      return { status: response.status, failed: Object.keys(body.errors) };
    };
    const runs = (marker: string) =>
      seen.filter((sql) => sql.includes(marker)).length;
    const SANITIZATION = "AS long_status";
    const UNROUTED = "ORDER BY n DESC LIMIT 40";

    expect(await load()).toEqual({ status: 200, failed: ["sanitization"] });
    now = new Date("2026-09-30T12:03:00.000Z");
    expect(await load()).toEqual({ status: 200, failed: [] });
    now = new Date("2026-09-30T12:09:50.000Z");
    expect(await load()).toEqual({ status: 200, failed: [] });
    expect(runs(SANITIZATION)).toBe(2);
    expect(runs(UNROUTED)).toBe(1);
    now = new Date("2026-09-30T12:13:30.000Z");
    expect((await load()).status).toBe(200);
    expect(runs(SANITIZATION)).toBe(3);
    expect(runs(UNROUTED)).toBe(2);
  });
});

describe("registry", () => {
  test("serves the excluded signals with the registry and in the Pipeline view", async () => {
    const reg = registry();
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(reg, sql);
    };
    const app = createApp({ query, workflow: () => ({}) });
    const served = (await (
      await app(
        new Request("http://127.0.0.1:4173/api/registry", { headers: HOST }),
      )
    ).json()) as Registry;
    expect(served.exclusions).toEqual(reg.exclusions);
    expect(
      seen.some((sql) => sql.includes("FROM introspection.signal_exclusions")),
    ).toBe(true);

    const view = (await (
      await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=pipeline&start=${START}&end=${END}&harness=`,
          { headers: HOST },
        ),
      )
    ).json()) as { data: Record<string, Row[]> };
    expect(view.data["exclusions"]).toEqual(reg.exclusions as unknown as Row[]);
  });

  test("loads this machine's harnesses and derives the signals hidden here", async () => {
    const reg = enabling(withThroughput(), [
      "oh-my-pi",
      "codex_cli_rs",
      "claude-code",
    ]);
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(reg, sql);
    };
    const app = createApp({ query, workflow: () => ({}) });
    const served = (await (
      await app(
        new Request("http://127.0.0.1:4173/api/registry", { headers: HOST }),
      )
    ).json()) as Registry;
    expect(
      seen.some((sql) =>
        sql.includes(
          "SELECT harness, label, enabled FROM introspection.harnesses",
        ),
      ),
    ).toBe(true);
    expect(served.harnesses).toEqual(reg.harnesses);
    expect(served.hidden).toEqual([
      {
        signal: "provider.throughput",
        view: "provider",
        title: "Output throughput",
        missing: "Codex CLI",
        note: "no per-call duration",
      },
    ]);

    const pipeline = (await (
      await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=pipeline&start=${START}&end=${END}&harness=`,
          { headers: HOST },
        ),
      )
    ).json()) as { data: Record<string, Row[]> };
    expect(pipeline.data["hidden"]).toEqual(served.hidden as unknown as Row[]);
    const disabled = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=cache&start=${START}&end=${END}&harness=codex_exec`,
        { headers: HOST },
      ),
    );
    expect(disabled.status).toBe(400);
    const queried: string[] = [];
    const sessionApp = createApp({
      query: async (sql) => {
        queried.push(sql);
        return registryRows(reg, sql);
      },
      workflow: () => ({}),
    });
    const before = queried.length;
    const session = await sessionApp(
      new Request(
        "http://127.0.0.1:4173/api/session?harness=codex_exec&session=s1",
        { headers: HOST },
      ),
    );
    expect(session.status).toBe(400);
    expect(
      queried.slice(before).some((sql) => sql.includes("{session:String}")),
    ).toBe(false);
  });

  test("a machine with no enabled harness is reported as not installed", async () => {
    const reg = enabling(registry(), []);
    const app = createApp({
      query: async (sql) => registryRows(reg, sql),
    });
    const response = await app(
      new Request("http://127.0.0.1:4173/api/registry", { headers: HOST }),
    );
    expect(response.status).toBe(503);
  });

  test("refresh=1 bypasses the 60s registry cache and serves updated harnesses", async () => {
    let current = enabling(registry(), ["oh-my-pi"]);
    let loads = 0;
    const now = new Date("2026-09-30T12:00:00.000Z");
    const app = createApp({
      query: async (sql) => {
        if (sql.includes("FROM introspection.harnesses")) loads += 1;
        return registryRows(current, sql);
      },
      now: () => now,
    });
    const fetchReg = async (path: string) =>
      (await (
        await app(
          new Request(`http://127.0.0.1:4173${path}`, { headers: HOST }),
        )
      ).json()) as Registry;

    const first = await fetchReg("/api/registry");
    expect(
      first.harnesses.filter((h) => h.enabled === 1).map((h) => h.harness),
    ).toEqual(["oh-my-pi"]);
    current = enabling(registry(), ["oh-my-pi", "claude-code"]);
    const cached = await fetchReg("/api/registry");
    expect(
      cached.harnesses.filter((h) => h.enabled === 1).map((h) => h.harness),
    ).toEqual(["oh-my-pi"]);
    expect(loads).toBe(1);

    const refreshed = await fetchReg("/api/registry?refresh=1");
    expect(
      refreshed.harnesses.filter((h) => h.enabled === 1).map((h) => h.harness),
    ).toEqual(["oh-my-pi", "claude-code"]);
    expect(loads).toBe(2);
  });
});

describe("dashboard v2 filters, facets, and views", () => {
  test("validates project_bucket, bucket_class, and window_mode strictly", () => {
    expect(
      parse(
        `view=overview&start=${START}&end=${END}&harness=&project_bucket=eval:scout-benchmarks&bucket_class=code_repo&window_mode=active`,
      ),
    ).toEqual({
      start: START,
      end: END,
      harness: "",
      project_bucket: "eval:scout-benchmarks",
      bucket_class: "code_repo",
      window_mode: "active",
    });
    expect(
      parse(
        `view=tools&start=${START}&end=${END}&project_bucket=agent-introspection/sub_1.0`,
      ),
    ).toMatchObject({ project_bucket: "agent-introspection/sub_1.0" });

    expect(
      parse(`view=tools&start=${START}&end=${END}&project_bucket=My Project`),
    ).toMatchObject({ project_bucket: "My Project" });
    expect(
      parse(`view=tools&start=${START}&end=${END}&project_bucket=bad%0Abucket`),
    ).toBeInstanceOf(Response);
    expect(
      parse(
        `view=tools&start=${START}&end=${END}&project_bucket=${"a".repeat(513)}`,
      ),
    ).toBeInstanceOf(Response);
    expect(
      parse(`view=tools&start=${START}&end=${END}&bucket_class=unknown_tier`),
    ).toBeInstanceOf(Response);
    expect(
      parse(`view=overview&start=${START}&end=${END}&window_mode=weekly`),
    ).toBeInstanceOf(Response);
  });

  test("allows 180d and 365d ranges on rollup views while keeping 92d cap on raw views", async () => {
    const end = "2026-12-01T00:00:00.000Z";
    const start180 = "2026-06-04T00:00:00.000Z";
    const start365 = "2025-12-01T00:00:00.000Z";
    const start900 = "2024-05-01T00:00:00.000Z";

    expect(parse(`view=overview&start=${start180}&end=${end}`)).toMatchObject({
      start: start180,
      end,
    });
    expect(parse(`view=cost&start=${start365}&end=${end}`)).toMatchObject({
      start: start365,
      end,
    });
    expect(parse(`view=overview&start=${start900}&end=${end}`)).toBeInstanceOf(
      Response,
    );
    expect(parse(`view=cache&start=${start180}&end=${end}`)).toBeInstanceOf(
      Response,
    );
    expect(
      parse(`view=verification&start=${start180}&end=${end}`),
    ).toBeInstanceOf(Response);

    // 365d on cost must stay on daily_anchor_rollups and task_diagnostics_snapshot (never live task_diagnostics)
    const seen: string[] = [];
    const app = createApp({
      query: async (sql) => {
        seen.push(sql);
        return registryRows(registry(), sql);
      },
      now: () => new Date(end),
    });
    const res = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=cost&start=${start365}&end=${end}&harness=`,
        { headers: HOST },
      ),
    );
    expect(res.status).toBe(200);
    expect(
      seen.some((sql) => sql.includes("introspection.daily_anchor_rollups")),
    ).toBe(true);
    expect(
      seen.some((sql) =>
        sql.includes("introspection.task_diagnostics_snapshot"),
      ),
    ).toBe(true);
    expect(
      seen.some((sql) => /introspection\.task_diagnostics\b/.test(sql)),
    ).toBe(false);
  });

  test("overview computes harness-scoped trends over daily_anchor_rollups, binds bucket params, and builds server verdict", async () => {
    const seen: { sql: string; params?: Record<string, string> | undefined }[] =
      [];
    const trendRows: Row[] = [
      {
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        window_mode: "active_days",
        active_days: 22,
        recent_active_days: 14,
        prior_active_days: 8,
        tasks: 64,
        recent_tasks: 28,
        prior_tasks: 36,
        recent_failure_rate: 14.0,
        prior_failure_rate: 6.0,
        recent_verify_rate: 85.0,
        rate_ratio: 2.33,
        trend_state: "worsening_emerging",
      },
    ];
    const query: Query = async (sql, bound) => {
      seen.push({ sql, params: bound });
      if (sql.includes("AS trend_state"))
        return bound?.["harness"] === "claude-code" ? [] : trendRows;
      return registryRows(registry(), sql);
    };
    const app = createApp({ query });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=overview&start=${START}&end=${END}&harness=oh-my-pi&project_bucket=agent-introspection&bucket_class=code_repo&window_mode=active`,
        { headers: HOST },
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ViewResponse;
    expect(body.verdict).toMatchObject({
      tone: "worsening",
      window_mode: "active",
      buckets_total: 1,
      worsening_emerging: 1,
      tasks: 64,
      recent_tasks: 28,
    });
    expect(body.data["verdict"]).toEqual([body.verdict as unknown as Row]);
    const trendCall = seen.find((entry) =>
      entry.sql.includes("AS trend_state"),
    );
    expect(trendCall).toBeDefined();
    expect(trendCall?.sql).toContain(
      "FROM introspection.daily_anchor_rollups AS r FINAL",
    );
    expect(trendCall?.sql).toContain("active_day_rank");
    expect(trendCall?.sql).toContain("r.harness = {harness:String}");
    expect(trendCall?.sql).not.toContain("agent-introspection");
    expect(trendCall?.params).toMatchObject({
      harness: "oh-my-pi",
      project_bucket: "agent-introspection",
      bucket_class: "code_repo",
    });

    // A harness with zero rollup activity must return empty trends and insufficient verdict
    const quiet = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=overview&start=${START}&end=${END}&harness=claude-code&window_mode=active`,
        { headers: HOST },
      ),
    );
    expect(quiet.status).toBe(200);
    const quietBody = (await quiet.json()) as ViewResponse;
    expect(quietBody.data["trends"]).toEqual([]);
    expect(quietBody.verdict).toMatchObject({
      tone: "insufficient",
      buckets_total: 0,
      tasks: 0,
    });
  });

  test("overview falls back gracefully to insufficient verdict when rollups are empty", async () => {
    const app = createApp({
      query: async (sql) => registryRows(registry(), sql),
    });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=overview&start=${START}&end=${END}&harness=`,
        { headers: HOST },
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ViewResponse;
    expect(body.verdict).toMatchObject({
      tone: "insufficient",
      window_mode: "calendar",
      buckets_total: 0,
    });
    expect(body.data["trends"]).toEqual([]);
  });

  test("overview omits verdict when the trends query fails", async () => {
    const app = createApp({
      query: async (sql) => {
        if (sql.includes("AS trend_state"))
          throw new Error("trends rollup query failed");
        return registryRows(registry(), sql);
      },
    });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=overview&start=${START}&end=${END}&harness=`,
        { headers: HOST },
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ViewResponse;
    expect(body.errors?.["trends"]).toContain("trends rollup query failed");
    expect(body.verdict).toBeUndefined();
    expect(body.data["verdict"]).toBeUndefined();
  });

  test("serves verification, cost, and SPA routes for overview/verification/cost", async () => {
    const assets = new Map([["/index.html", new Response("<html></html>")]]);
    const app = createApp({
      query: async (sql) => registryRows(registry(), sql),
      assets,
    });
    for (const view of ["verification", "cost"] as const) {
      const res = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=${view}&start=${START}&end=${END}&harness=`,
          { headers: HOST },
        ),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as ViewResponse;
      expect(Object.keys(body.data).toSorted()).toEqual(
        Object.keys(VIEW_QUERIES[view]).toSorted(),
      );
    }
    for (const path of ["/overview", "/verification", "/cost"]) {
      const page = await app(
        new Request(`http://127.0.0.1:4173${path}`, { headers: HOST }),
      );
      expect(page.status).toBe(200);
      expect(await page.text()).toBe("<html></html>");
    }
  });

  test("overview, verification, and cost report contributions for signals other views own", async () => {
    const app = createApp({
      query: async (sql) =>
        sql.includes("FROM introspection.spans FINAL") &&
        sql.includes("GROUP BY harness")
          ? [{ harness: "oh-my-pi", t0: 10, u0: 10, f0: "" }]
          : registryRows(registry(), sql),
    });
    for (const view of ["overview", "verification", "cost"] as const) {
      const res = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=${view}&start=${START}&end=${END}&harness=`,
          { headers: HOST },
        ),
      );
      const body = (await res.json()) as ViewResponse;
      expect(body.contributions["usage.input_tokens"]?.["oh-my-pi"]).toEqual({
        state: "rows",
        rows: 10,
        from: null,
      });
    }
  });

  test("rollup views widen a partial-day window to whole UTC days; raw views keep exact bounds", () => {
    const start = "2026-09-21T12:00:00.000Z";
    const end = "2026-09-22T12:00:00.000Z";
    for (const view of ["overview", "cost"])
      expect(parse(`view=${view}&start=${start}&end=${end}`)).toMatchObject({
        start: "2026-09-21T00:00:00.000Z",
        end: "2026-09-23T00:00:00.000Z",
      });
    expect(parse(`view=cache&start=${start}&end=${end}`)).toMatchObject({
      start,
      end,
    });
    expect(
      parse(
        "view=overview&start=2024-12-01T12:00:00.000Z&end=2026-12-01T12:00:00.000Z",
      ),
    ).toMatchObject({
      start: "2024-12-01T00:00:00.000Z",
      end: "2026-12-02T00:00:00.000Z",
    });
  });

  test("GET /api/facets serves cached bucket metadata and falls back cleanly on empty or failed rollups", async () => {
    let facetLoads = 0;
    const now = new Date("2026-09-30T12:00:00.000Z");
    const app = createApp({
      now: () => now,
      query: async (sql) => {
        if (sql.includes("GROUP BY r.project_bucket, r.bucket_class")) {
          facetLoads += 1;
          return [
            {
              project_bucket: "agent-introspection",
              bucket_class: "code_repo",
              tasks: 42,
              active_days: 15,
              cost_usd: 12.5,
            },
          ];
        }
        if (sql.includes("GROUP BY r.bucket_class")) {
          return [
            {
              bucket_class: "code_repo",
              buckets: 1,
              tasks: 42,
              cost_usd: 12.5,
            },
          ];
        }
        return registryRows(registry(), sql);
      },
    });

    const first = (await (
      await app(
        new Request("http://127.0.0.1:4173/api/facets", { headers: HOST }),
      )
    ).json()) as FacetsResponse;
    await app(
      new Request("http://127.0.0.1:4173/api/facets", { headers: HOST }),
    );
    expect(facetLoads).toBe(1);
    expect(first.buckets).toEqual([
      {
        project_bucket: "agent-introspection",
        bucket_class: "code_repo",
        tasks: 42,
        active_days: 15,
        cost_usd: 12.5,
      },
    ]);
    expect(first.bucket_classes).toEqual([
      { bucket_class: "code_repo", buckets: 1, tasks: 42, cost_usd: 12.5 },
    ]);

    await app(
      new Request("http://127.0.0.1:4173/api/facets?refresh=1", {
        headers: HOST,
      }),
    );
    expect(facetLoads).toBe(2);

    // Graceful fallback when daily_anchor_rollups errors
    const degraded = createApp({
      query: async () => {
        throw new Error("Code: 60. DB::Exception: Table does not exist");
      },
    });
    const fallbackRes = await degraded(
      new Request("http://127.0.0.1:4173/api/facets", { headers: HOST }),
    );
    expect(fallbackRes.status).toBe(200);
    expect((await fallbackRes.json()) as FacetsResponse).toMatchObject({
      buckets: [],
      bucket_classes: [],
    });
  });

  test("discloses 90-day task_diagnostics_snapshot coverage on older verification and bucket-filtered ranges", async () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const horizon = "2026-09-08T12:00:00.000Z";
    const oldStart = "2026-08-01T00:00:00.000Z";
    const oldEnd = "2026-08-31T00:00:00.000Z";
    const straddleStart = "2026-08-15T00:00:00.000Z";
    const straddleEnd = "2026-10-15T00:00:00.000Z";

    const run = async (queryString: string) => {
      const seen: string[] = [];
      const app = createApp({
        now: () => now,
        query: async (sql) => {
          seen.push(sql);
          if (sql.includes("system.view_refreshes"))
            return [
              {
                view: "load_spans",
                as_of: "2026-12-07 11:59:00",
                stale: 0,
              },
              {
                view: "refresh_task_diagnostics_recent",
                as_of: "2026-12-07 11:45:00",
                stale: 0,
              },
            ];
          return registryRows(registry(), sql);
        },
      });
      const res = await app(
        new Request(`http://127.0.0.1:4173/api/view?${queryString}`, {
          headers: HOST,
        }),
      );
      expect(res.status).toBe(200);
      return { body: (await res.json()) as ViewResponse, seen };
    };

    // 1. Verification fully before the 90d horizon: skips task_diagnostics_snapshot queries, still queries live tool_calls for policy_denials
    const verOld = await run(
      `view=verification&start=${oldStart}&end=${oldEnd}&harness=`,
    );
    expect(verOld.body.coverage).toEqual({
      source: "task_diagnostics_snapshot",
      horizonDays: 90,
      horizonStart: horizon,
      coveredStart: oldEnd,
      state: "unavailable",
      reason: "verification",
      scope: "datasets",
      datasets: ["kpi", "verify_depth", "vcs_diff", "abandoned_tasks", "daily"],
    });
    expect(
      verOld.seen.some((sql) => sql.includes("introspection.task_diagnostics")),
    ).toBe(false);
    expect(
      verOld.seen.some((sql) => /FROM introspection\.tool_calls\b/.test(sql)),
    ).toBe(true);
    expect(verOld.body.data["kpi"]).toEqual([]);

    // 2. Verification straddling the 90d horizon: partial coverage, keeps task_diagnostics_snapshot (never live task_diagnostics)
    const verPartial = await run(
      `view=verification&start=${straddleStart}&end=${straddleEnd}&harness=`,
    );
    expect(verPartial.body.coverage).toMatchObject({
      state: "partial",
      reason: "verification",
      horizonStart: horizon,
      coveredStart: horizon,
    });
    expect(
      verPartial.seen.some((sql) =>
        sql.includes("introspection.task_diagnostics_snapshot"),
      ),
    ).toBe(true);
    expect(
      verPartial.seen.some((sql) =>
        /introspection\.task_diagnostics\b/.test(sql),
      ),
    ).toBe(false);
    expect(verPartial.body.asOf?.at).toBe("2026-12-07T11:45:00Z");

    // 3. Bucket-filtered cache fully before horizon: whole view unavailable, skips all dataset queries
    const cacheBucketOld = await run(
      `view=cache&start=${oldStart}&end=${oldEnd}&harness=&project_bucket=agent-introspection`,
    );
    expect(cacheBucketOld.body.coverage).toMatchObject({
      state: "unavailable",
      reason: "bucket_filter",
      scope: "view",
    });
    expect(
      cacheBucketOld.seen.some((sql) =>
        sql.includes("introspection.usage_events"),
      ),
    ).toBe(false);

    // 4. Unfiltered cache fully before horizon: full historical live coverage, no coverage notice
    const cacheUnfilteredOld = await run(
      `view=cache&start=${oldStart}&end=${oldEnd}&harness=`,
    );
    expect(cacheUnfilteredOld.body.coverage).toBeUndefined();
    expect(
      cacheUnfilteredOld.seen.some((sql) =>
        /FROM introspection\.usage_events\b/.test(sql),
      ),
    ).toBe(true);

    // 5. Bucket-filtered guardrails fully before horizon: datasets scope (user_signals skipped, tool_calls still run live)
    const guardrailsBucketOld = await run(
      `view=guardrails&start=${oldStart}&end=${oldEnd}&harness=&bucket_class=code_repo`,
    );
    expect(guardrailsBucketOld.body.coverage).toMatchObject({
      state: "unavailable",
      reason: "bucket_filter",
      scope: "datasets",
    });
    expect(guardrailsBucketOld.body.coverage?.datasets).toContain(
      "decision_kpi",
    );
    expect(guardrailsBucketOld.body.coverage?.datasets).not.toContain("bypass");
    expect(
      guardrailsBucketOld.seen.some((sql) =>
        /FROM introspection\.tool_calls\b/.test(sql),
      ),
    ).toBe(true);
    expect(
      guardrailsBucketOld.seen.some((sql) =>
        /FROM introspection\.user_signals\b/.test(sql),
      ),
    ).toBe(false);
  });
});
