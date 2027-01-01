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
    expect(await cached("k", load, true)).toBe(3);
    expect(calls).toBe(3);
  });

  test("moves force-refreshed keys to the tail so capacity eviction drops the oldest entry", async () => {
    let now = 0;
    const cached = ttlCache<string>(60_000, 2, () => now);
    let seq = 0;
    const load = (tag: string) => async () => `${tag}:${(seq += 1)}`;

    expect(await cached("k1", load("k1"))).toBe("k1:1");
    expect(await cached("k2", load("k2"))).toBe("k2:2");
    now = 1;
    expect(await cached("k1", load("k1"), true)).toBe("k1:3");
    expect(await cached("k3", load("k3"))).toBe("k3:4");
    expect(await cached("k1", load("k1"))).toBe("k1:3");
    expect(await cached("k2", load("k2"))).toBe("k2:5");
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
    const app = createApp({
      query,
      now: () => new Date("2026-09-30T12:00:10.000Z"),
    });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=context&start=${START}&end=${END}&harness=oh-my-pi`,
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
        include_unattributed: "0",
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
    const app = createApp({ query, now: () => NOW });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=${view}&start=${START}&end=${END}&harness=`,
        { headers: HOST },
      ),
    );
    return { response, body: (await response.json()) as ViewResponse };
  };

  test("one failing branch returns 200 with that dataset empty and named in errors", async () => {
    const failing = VIEW_QUERIES.models["provider_latency"]!;
    const query: Query = async (sql) => {
      if (sql === failing)
        throw new Error("Code: 241. DB::Exception: Memory limit exceeded");
      return registryRows(registry(), sql);
    };
    const { response, body } = await load(query, "models");
    expect(response.status).toBe(200);
    expect(Object.keys(body.errors)).toEqual(["provider_latency"]);
    expect(body.errors["provider_latency"]).toContain("Code: 241");
    expect(body.data["provider_latency"]).toEqual([]);
    expect(Object.keys(body.data)).toEqual(
      expect.arrayContaining(Object.keys(VIEW_QUERIES.models)),
    );
  });

  test("a pipeline part failing leaves the rest of the view", async () => {
    const { response, body } = await load(failSanitization, "pipeline");
    expect(response.status).toBe(200);
    expect(body.errors).toEqual({ sanitization: "Timeout exceeded" });
  });

  test("every branch failing fails the request", async () => {
    for (const view of ["models", "pipeline"]) {
      const { response, body } = await load(failEveryBranch, view);
      expect(response.status).toBe(503);
      expect(JSON.stringify(body)).toContain("Code: 241");
      expect(body).not.toHaveProperty("data");
    }
  });
});

describe("snapshot horizon", () => {
  test("live queries read the fact views and the horizon matches packages/facts/schema-constants.ts", async () => {
    expect(
      live({ q: "SELECT 1 FROM introspection.tool_calls_snapshot AS c" }),
    ).toEqual({ q: "SELECT 1 FROM introspection.tool_calls AS c" });
    const factsSchema = await Bun.file(
      `${import.meta.dir}/../packages/facts/schema-constants.ts`,
    ).text();
    expect(factsSchema).toContain(
      `export const SNAPSHOT_DAYS = ${SNAPSHOT_DAYS};`,
    );
  });

  test("a 90-day window computed just before the request still reads the snapshots", async () => {
    const now = new Date("2026-09-30T12:00:00.000Z");
    const start = new Date(now.getTime() - SNAPSHOT_DAYS * 86_400_000 - 5_000);
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, now: () => now });
    const response = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=context&start=${start.toISOString()}&end=${now.toISOString()}&harness=`,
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

  test("exact-key routeCountCache shares identical windows within TTL, separates changed windows, and invalidates on refresh=1", async () => {
    let now = new Date("2026-09-30T12:00:10.000Z");
    const seen: string[] = [];
    const query: Query = async (sql) => {
      seen.push(sql);
      return registryRows(registry(), sql);
    };
    const app = createApp({ query, now: () => now });
    const load = async (start: string, end: string, extra = "") => {
      const response = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=pipeline&start=${start}&end=${end}&harness=${extra}`,
          { headers: HOST },
        ),
      );
      expect(response.status).toBe(200);
    };
    const countQueries = () =>
      seen.filter((sql) =>
        sql.includes("AND ts < {end:DateTime64(3, 'UTC')} GROUP BY harness"),
      ).length;

    const startA = "2026-09-23T12:00:10.000Z";
    const endA = "2026-09-30T12:00:10.000Z";
    await load(startA, endA);
    const perCall = countQueries();
    expect(perCall).toBeGreaterThan(0);

    // Same exact window within 10-minute TTL reuses routeCountCache
    now = new Date("2026-09-30T12:05:00.000Z");
    await load(startA, endA);
    expect(countQueries()).toBe(perCall);

    // Changed exact window inside the same 10-minute slot does NOT hit stale cache
    await load("2026-09-23T12:03:00.000Z", "2026-09-30T12:03:00.000Z");
    expect(countQueries()).toBe(2 * perCall);

    // Explicit refresh=1 bypasses routeCountCache even for identical window
    await load(startA, endA, "&refresh=1");
    expect(countQueries()).toBe(3 * perCall);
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
    const app = createApp({ query, now: () => now });
    const load = async () =>
      (await (
        await app(
          new Request(
            `http://127.0.0.1:4173/api/view?view=context&start=${START}&end=${END}&harness=`,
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

  test("pipeline caches share identical keys within TTL, separate harness keys, retry failures, and invalidate on refresh=1", async () => {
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
    const app = createApp({ query, now: () => now });
    const startFixed = "2026-09-23T12:00:10.000Z";
    const endFixed = "2026-09-30T12:00:10.000Z";
    const load = async (harness = "", extra = "") => {
      const response = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=pipeline&start=${startFixed}&end=${endFixed}&harness=${harness}${extra}`,
          { headers: HOST },
        ),
      );
      const body = (await response.json()) as ViewResponse;
      return { status: response.status, failed: Object.keys(body.errors) };
    };
    const runs = (marker: string) =>
      seen.filter((sql) => sql.includes(marker)).length;
    const SANITIZATION = "AS long_status";
    const UNROUTED = "ORDER BY active_7d DESC, n DESC LIMIT 40";

    expect(await load()).toEqual({ status: 200, failed: ["sanitization"] });
    now = new Date("2026-09-30T12:03:00.000Z");
    expect(await load()).toEqual({ status: 200, failed: [] });
    now = new Date("2026-09-30T12:09:50.000Z");
    expect(await load()).toEqual({ status: 200, failed: [] });
    expect(runs(SANITIZATION)).toBe(2);
    expect(runs(UNROUTED)).toBe(1);

    // Selecting a specific harness uses distinct unrouted and sanitization cache entries
    expect(await load("oh-my-pi")).toEqual({ status: 200, failed: [] });
    expect(runs(UNROUTED)).toBe(2);
    expect(runs(SANITIZATION)).toBe(3);

    // Explicit refresh=1 invalidates sanitization, unrouted, and refreshers caches
    expect(await load("", "&refresh=1")).toEqual({ status: 200, failed: [] });
    expect(runs(SANITIZATION)).toBe(4);
    expect(runs(UNROUTED)).toBe(3);

    // After 10-minute TTL expires, caches reload again
    now = new Date("2026-09-30T12:25:00.000Z");
    expect((await load()).status).toBe(200);
    expect(runs(SANITIZATION)).toBe(5);
    expect(runs(UNROUTED)).toBe(4);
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
    const app = createApp({
      query,
      now: () => new Date("2026-09-30T12:00:10.000Z"),
    });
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
    const app = createApp({
      query,
      now: () => new Date("2026-09-30T12:00:10.000Z"),
    });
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
    expect(served.hidden).toEqual([]);

    const pipeline = (await (
      await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=pipeline&start=${START}&end=${END}&harness=`,
          { headers: HOST },
        ),
      )
    ).json()) as { data: Record<string, Row[]> };
    expect(pipeline.data["hidden"]).toEqual([]);

    const noThroughputReg = enabling(withThroughput(), [
      "codex_cli_rs",
      "claude-code",
    ]);
    const noThroughputApp = createApp({
      query: async (sql) => registryRows(noThroughputReg, sql),
    });
    const noThroughputServed = (await (
      await noThroughputApp(
        new Request("http://127.0.0.1:4173/api/registry", { headers: HOST }),
      )
    ).json()) as Registry;
    expect(noThroughputServed.hidden).toEqual([
      {
        signal: "provider.throughput",
        view: "models",
        title: "Output throughput",
        missing: "Codex CLI",
        note: "no per-call duration",
      },
    ]);
    const disabled = await app(
      new Request(
        `http://127.0.0.1:4173/api/view?view=context&start=${START}&end=${END}&harness=codex_exec`,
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

const retainedOnlyRows = (
  sql: string,
  params: Record<string, string> | undefined,
) => {
  const total = sql.includes("count() AS total");
  if (sql.includes("_snapshot")) return total ? [{ total: 0 }] : [];
  if (!total) return [{ at: "2026-01-01 00:00:00", outcome: "failed" }];
  const filtered = Boolean(params?.["outcome"] || params?.["signal_type"]);
  return [{ total: filtered ? 7 : 150 }];
};

describe("dashboard v2 filters, facets, and views", () => {
  test("validates project_bucket, bucket_class, and window_mode strictly", () => {
    expect(
      parse(
        `view=overview&start=${START}&end=${END}&harness=&project_bucket=eval:scout-benchmarks&bucket_class=code_generation&include_unattributed=1&window_mode=active`,
      ),
    ).toEqual({
      start: START,
      end: END,
      harness: "",
      project_bucket: "eval:scout-benchmarks",
      bucket_class: "code_generation",
      include_unattributed: true,
      window_mode: "active",
    });
    expect(
      parse(
        `view=overview&start=${START}&end=${END}&bucket_class=prose_generation&include_unattributed=0`,
      ),
    ).toMatchObject({
      bucket_class: "prose_generation",
      include_unattributed: false,
    });
    expect(
      parse(
        `view=overview&start=${START}&end=${END}&bucket_class=sandbox_automation`,
      ),
    ).toMatchObject({
      bucket_class: "sandbox_automation",
    });
    expect(
      parse(`view=overview&start=${START}&end=${END}&include_unattributed=yes`),
    ).toBeInstanceOf(Response);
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

  test("allows 180d and 365d ranges on all 8 analytical rollup views while keeping 92d cap on pipeline", async () => {
    const end = "2026-12-01T00:00:00.000Z";
    const start180 = "2026-06-04T00:00:00.000Z";
    const start365 = "2025-12-01T00:00:00.000Z";
    const start900 = "2024-05-01T00:00:00.000Z";

    for (const view of [
      "overview",
      "verification",
      "instruction",
      "tools",
      "models",
      "context",
      "friction",
      "cost",
    ]) {
      expect(parse(`view=${view}&start=${start180}&end=${end}`)).toMatchObject({
        start: start180,
        end,
      });
      expect(parse(`view=${view}&start=${start365}&end=${end}`)).toMatchObject({
        start: start365,
        end,
      });
      expect(parse(`view=${view}&start=${start900}&end=${end}`)).toBeInstanceOf(
        Response,
      );
    }
    expect(parse(`view=pipeline&start=${start180}&end=${end}`)).toBeInstanceOf(
      Response,
    );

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
    const app = createApp({
      query,
      now: () => new Date("2026-09-30T12:00:10.000Z"),
    });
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
        if (sql.includes("GROUP BY w.project_bucket, w.bucket_class"))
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

  test("all 7 theme views support window_mode=active and attach a server verdict", async () => {
    const assets = new Map([["/index.html", new Response("<html></html>")]]);
    const seen: string[] = [];
    const app = createApp({
      query: async (sql) => {
        seen.push(sql);
        if (sql.includes("AS trend_state")) {
          return [
            {
              trend_state: "worsening_emerging",
              tasks: 45,
              recent_tasks: 18,
              active_days: 19,
              recent_rate: 12.0,
              prior_rate: 4.0,
              rate_ratio: 3.0,
            },
          ];
        }
        return registryRows(registry(), sql);
      },
      assets,
    });
    const themeViews = [
      "verification",
      "instruction",
      "tools",
      "models",
      "context",
      "friction",
      "cost",
    ] as const;
    for (const view of themeViews) {
      const res = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=${view}&start=${START}&end=${END}&harness=&window_mode=active`,
          { headers: HOST },
        ),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as ViewResponse;
      expect(Object.keys(body.data).toSorted()).toEqual(
        [...Object.keys(VIEW_QUERIES[view]), "verdict"].toSorted(),
      );
      expect(body.verdict).toMatchObject({
        tone: "worsening",
        window_mode: "active",
        trend_state: "worsening_emerging",
        tasks: 45,
        recent_tasks: 18,
      });
      expect(body.data["verdict"]).toEqual([body.verdict as unknown as Row]);
    }
    expect(seen.some((sql) => sql.includes("active_day_rank <= 56"))).toBe(
      true,
    );
    for (const path of [
      "/overview",
      "/verification",
      "/instruction",
      "/tools",
      "/models",
      "/context",
      "/friction",
      "/cost",
      "/pipeline",
    ]) {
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

  test("analytical rollup views widen a partial-day window to whole UTC days; pipeline keeps exact bounds", () => {
    const start = "2026-09-21T12:00:00.000Z";
    const end = "2026-09-22T12:00:00.000Z";
    for (const view of [
      "overview",
      "verification",
      "instruction",
      "tools",
      "models",
      "context",
      "friction",
      "cost",
    ])
      expect(parse(`view=${view}&start=${start}&end=${end}`)).toMatchObject({
        start: "2026-09-21T00:00:00.000Z",
        end: "2026-09-23T00:00:00.000Z",
      });
    expect(parse(`view=pipeline&start=${start}&end=${end}`)).toMatchObject({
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

    expect(
      parse(
        "view=overview&start=2026-09-01T00:00:00.000Z&end=2026-09-15T00:00:00.000Z&bucket_class=all_attributed",
      ),
    ).toMatchObject({ bucket_class: "all_attributed" });
    expect(
      parse(
        "view=overview&start=2026-09-01T00:00:00.000Z&end=2026-09-15T00:00:00.000Z&bucket_class=all",
      ),
    ).toMatchObject({ bucket_class: "all" });
    expect(
      parse(
        "view=overview&start=2026-09-01T00:00:00.000Z&end=2026-09-15T00:00:00.000Z&bucket_class=invalid_class",
      ),
    ).toBeInstanceOf(Response);

    // Reversed same-day custom range must be rejected BEFORE UTC day snapping
    expect(
      parse(
        "view=overview&start=2026-09-21T18:00:00.000Z&end=2026-09-21T09:00:00.000Z",
      ),
    ).toBeInstanceOf(Response);
    expect(
      parse(
        "view=tools&start=2026-09-21T12:00:00.000Z&end=2026-09-21T12:00:00.000Z",
      ),
    ).toBeInstanceOf(Response);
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
              total_tokens: 1_250_000,
            },
          ];
        }
        if (sql.includes("GROUP BY r.bucket_class")) {
          return [
            {
              bucket_class: "code_repo",
              buckets: 1,
              tasks: 42,
              total_tokens: 1_250_000,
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
        total_tokens: 1_250_000,
      },
    ]);
    expect(first.bucket_classes).toEqual([
      {
        bucket_class: "code_repo",
        buckets: 1,
        tasks: 42,
        total_tokens: 1_250_000,
      },
    ]);

    await app(
      new Request("http://127.0.0.1:4173/api/facets?refresh=1", {
        headers: HOST,
      }),
    );
    expect(facetLoads).toBe(2);

    // Failing facets returns HTTP 503 and is NOT cached so recovery succeeds on retry
    let shouldFail = true;
    const degraded = createApp({
      now: () => now,
      query: async (sql) => {
        if (shouldFail)
          throw new Error("Code: 60. DB::Exception: Table does not exist");
        if (sql.includes("GROUP BY r.project_bucket, r.bucket_class"))
          return [
            {
              project_bucket: "recovered-repo",
              bucket_class: "code_repo",
              tasks: 5,
              active_days: 2,
              total_tokens: 1000,
            },
          ];
        return [];
      },
    });
    const failedRes = await degraded(
      new Request("http://127.0.0.1:4173/api/facets", { headers: HOST }),
    );
    expect(failedRes.status).toBe(503);
    shouldFail = false;
    const recoveredRes = await degraded(
      new Request("http://127.0.0.1:4173/api/facets", { headers: HOST }),
    );
    expect(recoveredRes.status).toBe(200);
    expect(((await recoveredRes.json()) as FacetsResponse).buckets).toEqual([
      {
        project_bucket: "recovered-repo",
        bucket_class: "code_repo",
        tasks: 5,
        active_days: 2,
        total_tokens: 1000,
      },
    ]);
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

    // 1. Verification fully before the 90d horizon: skips snapshot drilldown queries, still runs rollup KPI/daily/trend and hook_executions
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
      datasets: [
        "verify_depth",
        "verification_kinds",
        "vcs_diff",
        "abandoned_tasks",
        "bypass_calls",
        "policy_denials",
        "hook_executions",
        "decisions",
      ],
      canRestoreByClearingFilters: false,
    });
    expect(verOld.body.datasetStatus?.["verify_depth"]).toBe(
      "skipped_historical",
    );
    expect(verOld.body.datasetStatus?.["kpi"]).toBe("available");
    expect(verOld.body.datasetStatus?.["daily"]).toBe("available");
    expect(verOld.body.datasetStatus?.["by_project"]).toBe("available");
    expect(
      verOld.seen.some((sql) => sql.includes("abandoned_red_verify = 1")),
    ).toBe(false);
    expect(
      verOld.seen.some((sql) =>
        sql.includes("FROM introspection.daily_anchor_rollups AS r FINAL"),
      ),
    ).toBe(true);
    expect(verOld.body.data["verify_depth"]).toEqual([]);

    // 2. Verification straddling the 90d horizon: partial coverage, keeps task_diagnostics_snapshot (never live task_diagnostics)
    const verPartial = await run(
      `view=verification&start=${straddleStart}&end=${straddleEnd}&harness=`,
    );
    expect(verPartial.body.coverage).toMatchObject({
      state: "partial",
      reason: "verification",
      horizonStart: horizon,
      coveredStart: horizon,
      canRestoreByClearingFilters: false,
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

    // 3. Context fully before horizon: snapshot-only uncached_sessions is unavailable due to snapshot_horizon (clearing filters cannot restore it)
    const contextBucketOld = await run(
      `view=context&start=${oldStart}&end=${oldEnd}&harness=&project_bucket=agent-introspection`,
    );
    expect(contextBucketOld.body.coverage).toMatchObject({
      state: "unavailable",
      reason: "snapshot_horizon",
      scope: "datasets",
      datasets: ["uncached_sessions"],
      canRestoreByClearingFilters: false,
    });
    expect(contextBucketOld.body.datasetStatus?.["uncached_sessions"]).toBe(
      "skipped_historical",
    );
    expect(contextBucketOld.body.datasetStatus?.["kpi"]).toBe("available");
    expect(
      contextBucketOld.seen.some((sql) =>
        sql.includes("introspection.usage_events"),
      ),
    ).toBe(false);
    expect(
      contextBucketOld.seen.some((sql) =>
        sql.includes("FROM introspection.daily_anchor_rollups AS r FINAL"),
      ),
    ).toBe(true);

    // 4. Instruction fully before horizon: loads_by_kind and top_targets are snapshot-only regardless of bucket filters
    const instrOld = await run(
      `view=instruction&start=${oldStart}&end=${oldEnd}&harness=&include_unattributed=1`,
    );
    expect(instrOld.body.coverage).toMatchObject({
      source: "task_diagnostics_snapshot",
      horizonDays: 90,
      state: "unavailable",
      reason: "snapshot_horizon",
      scope: "datasets",
      datasets: ["loads_by_kind", "top_targets"],
      canRestoreByClearingFilters: false,
    });
    const instrFiltered = await run(
      `view=instruction&start=${oldStart}&end=${oldEnd}&harness=&bucket_class=all`,
    );
    expect(instrFiltered.body.coverage).toMatchObject({
      state: "unavailable",
      reason: "snapshot_horizon",
      canRestoreByClearingFilters: false,
    });
    expect(
      instrOld.seen.some((sql) =>
        sql.includes("FROM introspection.daily_anchor_rollups AS r FINAL"),
      ),
    ).toBe(true);
    expect(instrOld.body.data["loads_by_kind"]).toEqual([]);
    expect(instrOld.body.data["top_targets"]).toEqual([]);

    // 5. Friction straddling the 90d horizon: snapshot_horizon partial coverage when fully unfiltered
    const frictionPartial = await run(
      `view=friction&start=${straddleStart}&end=${straddleEnd}&harness=&bucket_class=all&include_unattributed=1`,
    );
    expect(frictionPartial.body.coverage).toMatchObject({
      state: "partial",
      reason: "snapshot_horizon",
      scope: "datasets",
    });
    expect(frictionPartial.body.coverage?.datasets).toContain("regimes");
    expect(frictionPartial.body.coverage?.datasets).not.toContain("kpi");
  });

  test("GET /api/session/calls and /api/session/signals paginate with strict parameter validation", async () => {
    const callsSeen: {
      sql: string;
      params: Record<string, string> | undefined;
    }[] = [];
    const app = createApp({
      query: async (sql, params) => {
        if (sql.includes("FROM introspection.tool_calls")) {
          callsSeen.push({ sql, params });
          if (sql.includes("count() AS total")) return [{ total: 245 }];
          return [
            { at: "2026-09-28 01:00:00", tool: "bash", outcome: "failed" },
          ];
        }
        if (sql.includes("FROM introspection.user_signals")) {
          callsSeen.push({ sql, params });
          if (sql.includes("count() AS total")) return [{ total: 130 }];
          return [
            { at: "2026-09-28 01:00:01", signal: "steer", detail: "redirect" },
          ];
        }
        return registryRows(registry(), sql);
      },
    });

    const bad = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/calls?harness=claude-code&session=s1&offset=-5",
        { headers: HOST },
      ),
    );
    expect(bad.status).toBe(400);

    const badLimit = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/calls?harness=claude-code&session=s1&limit=999",
        { headers: HOST },
      ),
    );
    expect(badLimit.status).toBe(400);

    const pageRes = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/calls?harness=claude-code&session=s1&offset=100&limit=50&task_id=t1&outcome=failed",
        { headers: HOST },
      ),
    );
    expect(pageRes.status).toBe(200);
    expect(await pageRes.json()).toEqual({
      harness: "claude-code",
      session: "s1",
      offset: 100,
      limit: 50,
      total: 245,
      rows: [{ at: "2026-09-28 01:00:00", tool: "bash", outcome: "failed" }],
    });
    expect(callsSeen[0]?.params).toMatchObject({
      harness: "claude-code",
      session: "s1",
      offset: "100",
      limit: "50",
      task_id: "t1",
      outcome: "failed",
    });

    const sigRes = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/signals?harness=claude-code&session=s1&offset=100&limit=100&turn_id=t2&signal=steer",
        { headers: HOST },
      ),
    );
    expect(sigRes.status).toBe(200);
    expect(await sigRes.json()).toMatchObject({
      harness: "claude-code",
      session: "s1",
      offset: 100,
      limit: 100,
      total: 130,
    });
    const sigCall = callsSeen.find((entry) =>
      entry.sql.includes("FROM introspection.user_signals"),
    );
    expect(sigCall?.params).toMatchObject({
      harness: "claude-code",
      session: "s1",
      turn_id: "t2",
      signal_type: "steer",
    });

    const badSignal = await app(
      new Request(
        `http://127.0.0.1:4173/api/session/signals?harness=claude-code&session=s1&signal=${"x".repeat(65)}`,
        { headers: HOST },
      ),
    );
    expect(badSignal.status).toBe(400);
  });

  test("session pages for aged-out sessions stay on retained facts when filtered", async () => {
    const app = createApp({
      query: async (sql, params) =>
        /FROM introspection\.(?:tool_calls|user_signals)/.test(sql)
          ? retainedOnlyRows(sql, params)
          : registryRows(registry(), sql),
    });

    for (const [path, filter] of [
      ["calls", "outcome=failed"],
      ["signals", "signal=steer"],
    ] as const) {
      const res = await app(
        new Request(
          `http://127.0.0.1:4173/api/session/${path}?harness=claude-code&session=old&${filter}`,
          { headers: HOST },
        ),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        total: 7,
        rows: [{ at: "2026-01-01 00:00:00", outcome: "failed" }],
      });
    }

    const snapApp = createApp({
      query: async (sql, params) => {
        if (!sql.includes("FROM introspection.tool_calls"))
          return registryRows(registry(), sql);
        expect(sql).toContain("tool_calls_snapshot");
        if (!sql.includes("count() AS total")) return [];
        return [{ total: (params?.["outcome"] ?? "") === "" ? 40 : 0 }];
      },
    });
    const snapRes = await snapApp(
      new Request(
        "http://127.0.0.1:4173/api/session/calls?harness=claude-code&session=s1&outcome=failed",
        { headers: HOST },
      ),
    );
    expect(await snapRes.json()).toMatchObject({ total: 0, rows: [] });
  });

  test("straddling sessions that predate the 90d snapshot horizon route /api/session and /api/session/{calls,signals} to retained live views", async () => {
    const seen: string[] = [];
    const app = createApp({
      query: async (sql) => {
        seen.push(sql);
        if (sql.includes("AS predates")) return [{ predates: 1 }];
        if (sql.includes("count() AS total")) return [{ total: 42 }];
        if (sql.includes("FROM introspection.tool_calls "))
          return [
            { at: "2026-01-01 00:00:00", tool: "bash", outcome: "failed" },
          ];
        if (sql.includes("FROM introspection.user_signals "))
          return [
            { at: "2026-01-01 00:00:05", signal: "steer", detail: "fix" },
          ];
        if (sql.includes("FROM introspection.usage_events "))
          return [
            { model: "claude-sonnet-4-6", effort: "high", operations: 8 },
          ];
        return registryRows(registry(), sql);
      },
    });

    const sessionRes = await app(
      new Request(
        "http://127.0.0.1:4173/api/session?harness=claude-code&session=straddle-1",
        { headers: HOST },
      ),
    );
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as Record<string, unknown>;
    expect(sessionBody["source"]).toBe("live");
    expect(sessionBody["predatesSnapshot"]).toBe(true);
    expect(sessionBody["diagnosticsHorizonDays"]).toBe(SNAPSHOT_DAYS);
    expect(
      seen.some((sql) => sql.includes("FROM introspection.usage_events ")),
    ).toBe(true);
    expect(seen.some((sql) => sql.includes("usage_events_snapshot"))).toBe(
      false,
    );

    seen.length = 0;
    const callsRes = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/calls?harness=claude-code&session=straddle-1",
        { headers: HOST },
      ),
    );
    expect(callsRes.status).toBe(200);
    expect(await callsRes.json()).toMatchObject({ total: 42 });
    expect(seen.some((sql) => sql.includes("tool_calls_snapshot"))).toBe(false);
    expect(
      seen.some((sql) => sql.includes("FROM introspection.tool_calls")),
    ).toBe(true);

    seen.length = 0;
    const signalsRes = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/signals?harness=claude-code&session=straddle-1",
        { headers: HOST },
      ),
    );
    expect(signalsRes.status).toBe(200);
    expect(await signalsRes.json()).toMatchObject({ total: 42 });
    expect(seen.some((sql) => sql.includes("user_signals_snapshot"))).toBe(
      false,
    );
    expect(
      seen.some((sql) => sql.includes("FROM introspection.user_signals")),
    ).toBe(true);
  });

  test("recent non-straddling sessions read snapshots and report source=snapshot with diagnosticsHorizonDays", async () => {
    const app = createApp({
      query: async (sql) => {
        if (sql.includes("AS predates")) return [{ predates: 0 }];
        if (sql.includes("FROM introspection.usage_events_snapshot"))
          return [
            { model: "claude-sonnet-4-6", effort: "high", operations: 3 },
          ];
        return registryRows(registry(), sql);
      },
    });
    const res = await app(
      new Request(
        "http://127.0.0.1:4173/api/session?harness=claude-code&session=recent-1",
        { headers: HOST },
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      source: "snapshot",
      diagnosticsHorizonDays: SNAPSHOT_DAYS,
    });

    // R2-T4-K3: brand-new empty snapshot falling back to live must NOT set predatesSnapshot=true
    const liveFallbackApp = createApp({
      query: async (sql) => {
        if (sql.includes("AS predates")) return [{ predates: 0 }];
        return registryRows(registry(), sql);
      },
    });
    const fallbackRes = await liveFallbackApp(
      new Request(
        "http://127.0.0.1:4173/api/session?harness=claude-code&session=brand-new-1",
        { headers: HOST },
      ),
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackBody = (await fallbackRes.json()) as Record<string, unknown>;
    expect(fallbackBody["source"]).toBe("live");
    expect(fallbackBody["predatesSnapshot"]).toBeUndefined();
  });

  test("AE-19 end-to-end: /api/view classifies Track 05 K1 daily arrays in TS via Mann-Kendall parity", async () => {
    const originMs = Date.parse("2026-08-01T00:00:00.000Z");
    const dates = Array.from({ length: 56 }, (_, i) =>
      new Date(originMs + i * 86_400_000).toISOString().slice(0, 10),
    );
    const tasks = Array.from({ length: 56 }, () => 50);
    const nums = Array.from({ length: 56 }, (_, i) => (i < 42 ? 5 : 6));
    const dens = Array.from({ length: 56 }, () => 50);
    const app = createApp({
      now: () => new Date("2026-09-26T00:00:00.000Z"),
      query: async (sql) => {
        if (
          sql.includes("AS _trend_dates") &&
          sql.includes("'tools' AS view")
        ) {
          return [
            {
              view: "tools",
              theme_id: "TH-03",
              metric: "tool_failure_rate",
              window_mode: "calendar",
              active_days: 56,
              recent_active_days: 14,
              prior_active_days: 42,
              tasks: 2800,
              recent_tasks: 700,
              prior_tasks: 2100,
              recent_rate: 12.0,
              prior_rate: 10.0,
              rate_ratio: 1.2,
              trend_state: "insufficient_history",
              _trend_dates: dates,
              _trend_tasks: tasks,
              _trend_num: nums,
              _trend_den: dens,
            },
          ];
        }
        return registryRows(registry(), sql);
      },
    });
    const res = await app(
      new Request(
        "http://127.0.0.1:4173/api/view?view=tools&start=2026-08-01T00:00:00.000Z&end=2026-09-26T00:00:00.000Z&harness=",
        { headers: HOST },
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ViewResponse;
    expect(body.data["trend"]?.[0]?.["trend_state"]).toBe("worsening_emerging");
    expect(body.data["trend"]?.[0]).not.toHaveProperty("_trend_dates");
    expect(body.verdict).toMatchObject({
      tone: "worsening",
      trend_state: "worsening_emerging",
      active_days: 56,
      comparator_active_days: 56,
      comparator_recent_days: 14,
      comparator_prior_days: 42,
      comparator_unit: "calendar_days",
    });
    expect(body.datasetStatus?.["trend"]).toBe("available");
  });

  test("canary secret egress gate strips secrets across /api/view, /api/session*, and 503 errors", async () => {
    const canaries = [
      {
        text: `${"sk-"}k9Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
        secret: "k9Mp2qR7vN4bL8zW1cFh",
      },
      {
        text: `${"ghp_"}k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2`,
        secret: "k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2",
      },
      { text: `${"AKIA"}W3M5N7P2Q4R6S2T4`, secret: "W3M5N7P2Q4R6S2T4" },
      {
        text: "postgres://admin:HttpUriPass99@db.internal:5432/app",
        secret: "HttpUriPass99",
      },
      {
        text: "Authorization: Bearer HttpCanaryBearer987654321",
        secret: "HttpCanaryBearer987654321",
      },
      {
        text: [
          "-----BEGIN RSA ",
          "PRIVATE KEY-----\nMIIEpAIBAAKCAQEA9kLmNoPqRsTuVwXyZ0123456789AbCdEfGh\n-----END RSA ",
          "PRIVATE KEY-----",
        ].join(""),
        secret: "MIIEpAIBAAKCAQEA9kLmNoPqRsTuVwXyZ0123456789AbCdEfGh",
      },
      {
        text: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJodHRwY2FuYXJ5In0.HttpCanaryJwtSig123456",
        secret: "HttpCanaryJwtSig123456",
      },
    ];
    const joined = canaries.map((c) => c.text).join(" | ");
    const query: Query = async (sql) => {
      if (
        sql.includes("introspection.signal") ||
        sql.includes("introspection.harnesses")
      ) {
        return registryRows(registry(), sql);
      }
      if (sql.includes("safety_events_snapshot")) {
        return [
          {
            at: "2026-09-25 10:00:00",
            event_family: "secret_exposure",
            kind: "prefixed_key",
            surface: "tool_output",
            tool_name: "exec_command",
            command_head: "curl",
            detail: joined,
            snippet: joined,
            targets: ["~/repo/.env"],
            secret_exposures: 1,
            pii_exposures: 0,
            tool_refusals: 0,
            sensitive_access: 0,
            total_events: 1,
          },
        ];
      }
      if (sql.includes("tool_calls_snapshot")) {
        return [
          {
            ts: "2026-09-25 10:00:00",
            tool: "bash",
            outcome: "failed",
            failure_signature: joined,
            total: 1,
          },
        ];
      }
      if (sql.includes("user_signals_snapshot")) {
        return [
          {
            ts: "2026-09-25 10:00:00",
            signal: "tool_decision",
            detail: joined,
            total: 1,
          },
        ];
      }
      return [];
    };
    const app = createApp({
      query,
      now: () => new Date("2026-09-30T12:00:10.000Z"),
    });
    const urls = [
      `http://127.0.0.1:4173/api/view?view=safety&start=${START}&end=${END}&harness=`,
      "http://127.0.0.1:4173/api/session?harness=codex_exec&session=sess-canary-1",
      "http://127.0.0.1:4173/api/session/calls?harness=codex_exec&session=sess-canary-1",
      "http://127.0.0.1:4173/api/session/signals?harness=codex_exec&session=sess-canary-1",
    ];
    for (const url of urls) {
      const res = await app(new Request(url, { headers: HOST }));
      expect(res.status).toBe(200);
      const wire = await res.text();
      for (const c of canaries) {
        expect(wire).not.toContain(c.secret);
      }
    }

    const failingApp = createApp({
      query: async (sql) => {
        if (
          sql.includes("introspection.signal") ||
          sql.startsWith(
            "SELECT harness, label, enabled FROM introspection.harnesses",
          )
        ) {
          return registryRows(registry(), sql);
        }
        throw new Error(`ClickHouse failed with ${joined}`);
      },
    });
    const errRes = await failingApp(
      new Request(
        `http://127.0.0.1:4173/api/view?view=safety&start=${START}&end=${END}&harness=`,
        { headers: HOST },
      ),
    );
    expect(errRes.status).toBe(503);
    const errWire = await errRes.text();
    for (const c of canaries) {
      expect(errWire).not.toContain(c.secret);
    }
  });

  test("GET /api/session/safety filters turn bounds and family before server-side pagination", async () => {
    const seen: { sql: string; params: Record<string, string> | undefined }[] =
      [];
    const app = createApp({
      query: async (sql, params) => {
        if (
          sql.includes("introspection.signal") ||
          sql.startsWith(
            "SELECT harness, label, enabled FROM introspection.harnesses",
          )
        ) {
          return registryRows(registry(), sql);
        }
        if (sql.includes("introspection.safety_events")) {
          seen.push({ sql, params });
          if (sql.includes("count() AS total")) return [{ total: 140 }];
          return [
            {
              at: "2026-12-09 14:22:00",
              event_family: "secret_exposure",
              kind: "prefixed_key",
              surface: "tool_output",
              tool_name: "exec_command",
              command_head: "curl",
              detail: "codex.tool_result",
              snippet: "KEY=[REDACTED]",
              targets: [".env"],
            },
          ];
        }
        return [];
      },
    });
    const res = await app(
      new Request(
        "http://127.0.0.1:4173/api/session/safety?harness=codex_exec&session=sess-turn-1&after_ts=2026-12-09+14:20:00&before_ts=2026-12-09+14:30:00&event_family=secret_exposure&exposure_tier=test_fixture_warning&offset=100&limit=50",
        { headers: HOST },
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      total: number;
      offset: number;
      limit: number;
      rows: Row[];
    };
    expect(body.total).toBe(140);
    expect(body.offset).toBe(100);
    expect(body.limit).toBe(50);
    expect(body.rows.length).toBe(1);
    const rowsQuery = seen.find((s) => s.sql.includes("LIMIT {limit:UInt32}"));
    expect(rowsQuery).toBeDefined();
    expect(rowsQuery!.params?.["after_ts"]).toBe("2026-12-09 14:20:00");
    expect(rowsQuery!.params?.["before_ts"]).toBe("2026-12-09 14:30:00");
    expect(rowsQuery!.params?.["event_family"]).toBe("secret_exposure");
    expect(rowsQuery!.params?.["exposure_tier"]).toBe("test_fixture_warning");

    // Empty tier-filtered page probes unfiltered snapshot with exposure_tier=""
    const probeParams: (Record<string, string> | undefined)[] = [];
    const emptyTierApp = createApp({
      query: async (sql, params) => {
        if (
          sql.includes("introspection.signal") ||
          sql.startsWith(
            "SELECT harness, label, enabled FROM introspection.harnesses",
          )
        ) {
          return registryRows(registry(), sql);
        }
        if (
          sql.includes("introspection.safety_events_snapshot") &&
          sql.includes("count() AS total")
        ) {
          probeParams.push(params);
          return params?.["exposure_tier"] === ""
            ? [{ total: 5 }]
            : [{ total: 0 }];
        }
        return [];
      },
    });
    const emptyRes = await emptyTierApp(
      new Request(
        "http://127.0.0.1:4173/api/session/safety?harness=codex_exec&session=sess-tier-0&exposure_tier=test_fixture_warning",
        { headers: HOST },
      ),
    );
    expect(emptyRes.status).toBe(200);
    // Bounded snapshot query does not fall back to OOMing live safety_events on 0-row sessions
    expect(probeParams.map((p) => p?.["exposure_tier"])).toEqual([
      "test_fixture_warning",
    ]);
  });

  test("historical overview keeps theme_health and theme_pockets available and active mode queries retained safety views", async () => {
    const fixedNow = new Date("2026-12-10T12:00:00Z");
    const run = async (queryString: string) => {
      const seen: string[] = [];
      const app = createApp({
        now: () => fixedNow,
        query: async (sql) => {
          if (sql.includes("system.view_refreshes")) return [];
          if (
            sql.includes("introspection.signal") ||
            sql.startsWith(
              "SELECT harness, label, enabled FROM introspection.harnesses",
            )
          ) {
            return registryRows(registry(), sql);
          }
          seen.push(sql);
          if (sql.includes("AS prior_verify_rate")) {
            return [
              {
                view: "safety",
                theme_id: "TH-13",
                theme_label: "Safety & Hygiene",
                metric: "safety_incident_rate",
                metric_label: "Safety incident rate",
                den_unit: "tool calls",
                window_mode: "calendar",
                active_days: 20,
                recent_active_days: 14,
                prior_active_days: 6,
                tasks: 40,
                recent_tasks: 28,
                prior_tasks: 12,
                recent_num: 1,
                recent_den: 500,
                prior_num: 2,
                prior_den: 500,
                recent_rate: 0.2,
                prior_rate: 0.4,
                rate_ratio: 0.5,
                prior_verify_rate: null,
                trend_state: "persistent_flat",
                _trend_dates: [],
                _trend_tasks: [],
                _trend_num: [],
                _trend_den: [],
              },
            ];
          }
          if (sql.includes("AS th13_den") && sql.includes("project_bucket")) {
            return [
              {
                project_bucket: "acme-app",
                bucket_class: "code_repo",
                tasks: 30,
                th01_num: 10,
                th01_den: 20,
                th02_num: 1,
                th02_den: 20,
                th03_num: 2,
                th03_den: 100,
                th04_num: 1,
                th04_den: 30,
                th06_num: 1,
                th06_den: 30,
                th09_num: 100,
                th09_den: 1000,
                th10_num: 1,
                th10_den: 30,
                th11_num: 1,
                th11_den: 30,
                th13_num: 3,
                th13_den: 200,
              },
            ];
          }
          return [];
        },
      });
      const res = await app(
        new Request(`http://127.0.0.1:4173/api/view?${queryString}`, {
          headers: HOST,
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: Record<string, Row[]>;
        datasetStatus: Record<string, string>;
        coverage?: { state: string; datasets: string[] };
      };
      return { body, seen };
    };

    // 1. Historical overview (end > 90d ago): theme_health and theme_pockets MUST NOT be skipped
    const histOverview = await run(
      "view=overview&start=2026-07-01T00:00:00Z&end=2026-08-01T00:00:00Z&window_mode=calendar&harness=&bucket_class=all&include_unattributed=1",
    );
    expect(histOverview.body.datasetStatus["theme_health"]).toBe("available");
    expect(histOverview.body.datasetStatus["theme_pockets"]).toBe("available");
    expect(histOverview.body.coverage?.datasets ?? []).not.toContain(
      "theme_health",
    );
    expect(histOverview.body.coverage?.datasets ?? []).not.toContain(
      "theme_pockets",
    );
    expect(histOverview.body.data["theme_health"]).toHaveLength(1);
    expect(histOverview.body.data["theme_pockets"]).not.toEqual([]);
    const histHealthSql = histOverview.seen.find((sql) =>
      sql.includes("AS prior_verify_rate"),
    );
    const histPocketsSql = histOverview.seen.find(
      (sql) =>
        sql.includes("safety_daily_proj AS (") &&
        sql.includes("FULL OUTER JOIN"),
    );
    expect(histHealthSql).toContain(
      "FROM introspection.safety_events_snapshot AS se",
    );
    expect(histHealthSql).toContain(
      "FROM introspection.task_diagnostics_snapshot",
    );
    expect(histPocketsSql).toContain(
      "FROM introspection.safety_events_snapshot AS se",
    );
    expect(histPocketsSql).toContain(
      "FROM introspection.task_diagnostics_snapshot",
    );

    // 2. Sparse active-day overview & safety: uses bounded safety_events_snapshot (never OOMs live safety_events)
    const activeOverview = await run(
      "view=overview&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&window_mode=active&harness=&bucket_class=all&include_unattributed=1",
    );
    const activeHealthSql = activeOverview.seen.find((sql) =>
      sql.includes("AS prior_verify_rate"),
    );
    const activePocketsSql = activeOverview.seen.find((sql) =>
      sql.includes("safety_daily_proj AS ("),
    );
    expect(activeHealthSql).toContain(
      "FROM introspection.safety_events_snapshot AS se",
    );
    expect(activeHealthSql).not.toContain("FROM introspection.safety_events\n");
    expect(activePocketsSql).toContain(
      "FROM introspection.safety_events_snapshot AS se",
    );

    const activeSafety = await run(
      "view=safety&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&window_mode=active&harness=&bucket_class=all&include_unattributed=1",
    );
    const activeTrendSql = activeSafety.seen.find(
      (sql) =>
        sql.includes("safety_daily AS (") &&
        sql.includes("FULL OUTER JOIN safety_daily"),
    );
    expect(activeTrendSql).toContain(
      "FROM introspection.safety_events_snapshot AS se",
    );
    expect(activeTrendSql).not.toContain("FROM introspection.safety_events\n");

    // 3. Recent calendar overview within 90d snapshot horizon keeps fast materialized snapshots
    const recentCalendar = await run(
      "view=overview&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&window_mode=calendar&harness=&bucket_class=all&include_unattributed=1",
    );
    const recentHealthSql = recentCalendar.seen.find((sql) =>
      sql.includes("AS prior_verify_rate"),
    );
    expect(recentHealthSql).toContain(
      "FROM introspection.safety_events_snapshot AS se",
    );
    expect(recentHealthSql).toContain(
      "FROM introspection.task_diagnostics_snapshot\n",
    );
  });

  test("safety summary queries retained safety_events when 56d lookback predates snapshot horizon", async () => {
    const fixedNow = new Date("2026-12-10T12:00:00Z");
    const runSafety = async (queryString: string) => {
      const seen: string[] = [];
      const app = createApp({
        now: () => fixedNow,
        query: async (sql) => {
          if (sql.includes("system.view_refreshes")) return [];
          if (
            sql.includes("introspection.signal") ||
            sql.startsWith(
              "SELECT harness, label, enabled FROM introspection.harnesses",
            )
          ) {
            return registryRows(registry(), sql);
          }
          seen.push(sql);
          if (sql.includes("compare_56d AS (")) {
            // Simulate constant 1 fixture warning/day & 100 calls/day across all 56d:
            // retained view sees full 42 prior warnings; snapshot would truncate prior to 16!
            const usesRetained =
              sql.includes("FROM introspection.safety_events\n") &&
              !sql.includes("safety_events_snapshot");
            return [
              {
                fixture_warnings: 14,
                fixture_warnings_per_1k_calls: 10.0,
                recent_14d_fixture_warnings: 14,
                prior_42d_fixture_warnings: usesRetained ? 42 : 16,
                recent_14d_tool_calls: 1400,
                prior_42d_tool_calls: 4200,
              },
            ];
          }
          return [];
        },
      });
      const res = await app(
        new Request(`http://127.0.0.1:4173/api/view?${queryString}`, {
          headers: HOST,
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: Record<string, Row[]>;
        datasetStatus: Record<string, string>;
      };
      return { body, seen };
    };

    // Safety ending 60d ago and horizon-crossing 178d ranges ALWAYS stay on bounded
    // safety_events_snapshot (avoiding ClickHouse OOM on unpushed live safety_events).
    const hist = await runSafety(
      "view=safety&start=2026-09-27T00:00:00Z&end=2026-10-11T00:00:00Z&window_mode=calendar&harness=&bucket_class=all&include_unattributed=1",
    );
    const summary60dSql = hist.seen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    expect(summary60dSql).toContain(
      "FROM introspection.safety_events_snapshot\n",
    );
    expect(summary60dSql).toContain("now64(3) - INTERVAL 90 DAY");
    expect(hist.body.datasetStatus["summary"]).toBe("available");

    const crossing = await runSafety(
      "view=safety&start=2026-06-15T00:00:00Z&end=2026-12-10T00:00:00Z&window_mode=calendar&harness=&bucket_class=all&include_unattributed=1",
    );
    const crossingSummarySql = crossing.seen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    expect(crossingSummarySql).toContain(
      "FROM introspection.safety_events_snapshot\n",
    );
    expect(crossingSummarySql).toContain("now64(3) - INTERVAL 90 DAY");
    expect(crossing.body.datasetStatus["summary"]).toBe("available");

    // Recent calendar Safety window within 90d keeps fast safety_events_snapshot for summary
    const recent = await runSafety(
      "view=safety&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&window_mode=calendar&harness=&bucket_class=all&include_unattributed=1",
    );
    const recentSummarySql = recent.seen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    expect(recentSummarySql).toContain(
      "FROM introspection.safety_events_snapshot\n",
    );
    expect(recentSummarySql).toContain("now64(3) - INTERVAL 90 DAY");
  });

  test("Wave 2D: Safety accepts hygiene=all|interactive, aligns window_mode=active, and returns rule_id in /api/session/safety", async () => {
    const fixedNow = new Date("2026-12-10T12:00:00Z");
    const runView = async (queryString: string) => {
      const seen: string[] = [];
      const app = createApp({
        now: () => fixedNow,
        query: async (sql) => {
          if (sql.includes("system.view_refreshes")) return [];
          if (
            sql.includes("introspection.signal") ||
            sql.startsWith(
              "SELECT harness, label, enabled FROM introspection.harnesses",
            )
          ) {
            return registryRows(registry(), sql);
          }
          seen.push(sql);
          return [];
        },
      });
      const res = await app(
        new Request(`http://127.0.0.1:4173/api/view?${queryString}`, {
          headers: HOST,
        }),
      );
      return { res, seen };
    };

    const invalid = await runView(
      "view=safety&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&harness=&hygiene=bogus",
    );
    expect(invalid.res.status).toBe(400);

    const interactive = await runView(
      "view=safety&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&harness=&hygiene=interactive&window_mode=active",
    );
    expect(interactive.res.status).toBe(200);
    const body = (await interactive.res.json()) as ViewResponse;
    expect(body.filters.hygiene).toBe("interactive");
    expect(body.filters.window_mode).toBe("active");
    const summarySql = interactive.seen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    expect(summarySql).toContain("active_days_ranked AS (");
    expect(summarySql).toContain("r.is_clean_interactive = 1");
    expect(summarySql).toContain("td_hyg.is_clean_interactive = 1");
    const byKindSql = interactive.seen.find((sql) =>
      sql.includes("in_win AS ("),
    );
    expect(byKindSql).toContain("active_days_ranked AS (");
    expect(byKindSql).toContain("td_hyg.is_clean_interactive = 1");
    expect(
      interactive.seen.some((sql) => sql.includes("AS unfiltered_tool_calls")),
    ).toBe(true);

    const pageSeen: string[] = [];
    const pageApp = createApp({
      now: () => fixedNow,
      query: async (sql) => {
        if (
          sql.includes("introspection.signal") ||
          sql.startsWith(
            "SELECT harness, label, enabled FROM introspection.harnesses",
          )
        ) {
          return registryRows(registry(), sql);
        }
        pageSeen.push(sql);
        if (sql.includes("count() AS total")) return [{ total: 1 }];
        if (sql.includes("FROM introspection.safety_events")) {
          return [
            {
              at: "2026-12-09 14:25:00",
              event_family: "tool_refusal",
              kind: "policy_blocked",
              surface: "tool_call",
              tool_name: "bash",
              command_head: "git",
              detail: "blocked by policy",
              snippet: "",
              targets: [],
              exposure_tier: "compromise",
              rule_id: "rails.no_force_push",
            },
          ];
        }
        return [];
      },
    });
    const pageRes = await pageApp(
      new Request(
        "http://127.0.0.1:4173/api/session/safety?harness=codex_exec&session=sess-rule-1",
        { headers: HOST },
      ),
    );
    expect(pageRes.status).toBe(200);
    const pageBody = (await pageRes.json()) as { rows: Row[] };
    expect(pageBody.rows[0]?.["rule_id"]).toBe("rails.no_force_push");
    expect(
      pageSeen.some((sql) => sql.includes("toString(rule_id) AS rule_id")),
    ).toBe(true);
  });

  test("active-mode Safety uses safety_events_snapshot when 56 active days fit within 90d and throttles retained fallback when older", async () => {
    const fixedNow = new Date("2026-12-10T12:00:00Z");
    const runActive = async (
      boundsRow: Row[],
      extraQuery = "&window_mode=active&hygiene=all",
    ) => {
      const seen: string[] = [];
      const app = createApp({
        now: () => fixedNow,
        query: async (sql) => {
          if (sql.includes("system.view_refreshes")) return [];
          if (
            sql.includes("introspection.signal") ||
            sql.startsWith(
              "SELECT harness, label, enabled FROM introspection.harnesses",
            )
          ) {
            return registryRows(registry(), sql);
          }
          if (sql.includes("AS oldest_day")) {
            seen.push(sql);
            return boundsRow;
          }
          seen.push(sql);
          return [];
        },
      });
      const res = await app(
        new Request(
          `http://127.0.0.1:4173/api/view?view=safety&start=2026-11-26T00:00:00Z&end=2026-12-10T00:00:00Z&harness=${extraQuery}`,
          { headers: HOST },
        ),
      );
      expect(res.status).toBe(200);
      return seen;
    };

    // 56 clean-interactive tool-call active days inside 90d horizon -> fast safety_events_snapshot
    const fastSeen = await runActive([
      { active_days: 56, oldest_day: "2026-10-12" },
    ]);
    const boundsSql = fastSeen.find((sql) => sql.includes("AS oldest_day"));
    expect(boundsSql).toContain("r.tool_calls > 0");
    expect(boundsSql).toContain("r.is_clean_interactive = 1");
    const fastSummary = fastSeen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    const fastKind = fastSeen.find((sql) => sql.includes("in_win AS ("));
    const fastTrend = fastSeen.find((sql) => sql.includes("safety_daily AS ("));
    expect(fastSummary).toContain("FROM introspection.safety_events_snapshot");
    expect(fastKind).toContain("FROM introspection.safety_events_snapshot");
    expect(fastTrend).toContain("FROM introspection.safety_events_snapshot");

    // Bounded safety_events_snapshot is used even when active lookback predates 90d (prevents OOM)
    const interactiveAllBucketsSeen = await runActive(
      [{ active_days: 56, oldest_day: "2026-08-01" }],
      "&window_mode=active&hygiene=interactive&bucket_class=all&include_unattributed=1",
    );
    const interactiveBoundsSql = interactiveAllBucketsSeen.find((sql) =>
      sql.includes("AS oldest_day"),
    );
    expect(interactiveBoundsSql).toContain("AND r.is_clean_interactive = 1");
    const interactiveSummary = interactiveAllBucketsSeen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    const interactiveKind = interactiveAllBucketsSeen.find((sql) =>
      sql.includes("in_win AS ("),
    );
    expect(interactiveSummary).toContain(
      "FROM introspection.safety_events_snapshot",
    );
    expect(interactiveKind).toContain(
      "FROM introspection.safety_events_snapshot",
    );

    const retainedSeen = await runActive([
      { active_days: 56, oldest_day: "2026-08-01" },
    ]);
    const retSummary = retainedSeen.find((sql) =>
      sql.includes("compare_56d AS ("),
    );
    const retKind = retainedSeen.find((sql) => sql.includes("in_win AS ("));
    const retTrend = retainedSeen.find((sql) =>
      sql.includes("safety_daily AS ("),
    );
    expect(retSummary).toContain("FROM introspection.safety_events_snapshot");
    expect(retKind).toContain("FROM introspection.safety_events_snapshot");
    expect(retTrend).toContain("FROM introspection.safety_events_snapshot");
  });

  test("GET /api/health probes ClickHouse live without caching and returns 503 when unreachable", async () => {
    let healthy = true;
    const seen: string[] = [];
    const app = createApp({
      now: () => new Date("2026-12-19T10:40:00.000Z"),
      query: async (sql) => {
        seen.push(sql);
        if (!healthy) throw new Error("ECONNREFUSED");
        return [{ ok: 1 }];
      },
    });

    const okRes = await app(
      new Request("http://127.0.0.1:4173/api/health", { headers: HOST }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      status: "ok",
      clickhouse: "ok",
      checkedAt: "2026-12-19T10:40:00.000Z",
    });

    healthy = false;
    const errRes = await app(
      new Request("http://127.0.0.1:4173/api/health", { headers: HOST }),
    );
    expect(errRes.status).toBe(503);
    expect(await errRes.json()).toEqual({
      status: "error",
      clickhouse: "unreachable",
      error: "ECONNREFUSED",
      checkedAt: "2026-12-19T10:40:00.000Z",
    });
    expect(seen).toEqual(["SELECT 1 AS ok", "SELECT 1 AS ok"]);
  });

  test("compresses large API responses with gzip when requested and leaves uncompressed responses plain", async () => {
    const app = createApp({
      now: () => new Date("2026-12-19T10:40:00.000Z"),
      query: async (sql) => registryRows(registry(), sql),
    });
    const plain = await app(
      new Request("http://127.0.0.1:4173/api/registry", { headers: HOST }),
    );
    expect(plain.status).toBe(200);
    expect(plain.headers.get("content-encoding")).toBeNull();
    const plainBody = await plain.text();
    expect(plainBody.length).toBeGreaterThan(1024);

    const zipped = await app(
      new Request("http://127.0.0.1:4173/api/registry", {
        headers: { ...HOST, "accept-encoding": "gzip, deflate" },
      }),
    );
    expect(zipped.status).toBe(200);
    expect(zipped.headers.get("content-encoding")).toBe("gzip");
    expect(zipped.headers.get("vary")).toBe("Accept-Encoding");
    const unzipped = new TextDecoder().decode(
      Bun.gunzipSync(new Uint8Array(await zipped.arrayBuffer())),
    );
    expect(JSON.parse(unzipped)).toEqual(JSON.parse(plainBody));
  });

  test("pipeline uses daily rollup tables on whole-UTC-day windows only when both recent and history refreshers succeeded", async () => {
    const partialSql = await runPipelineWithRollupState(false);
    expect(partialSql).not.toContain("FROM introspection.daily_route_counts");
    expect(partialSql).not.toContain("FROM introspection.daily_ingest_counts");
    expect(partialSql).not.toContain(
      "FROM introspection.daily_unrouted_counts",
    );
    expect(partialSql).not.toContain(
      "FROM introspection.daily_pipeline_sanitization",
    );

    const readySql = await runPipelineWithRollupState(true);
    expect(readySql).toContain("FROM introspection.daily_route_counts FINAL");
    expect(readySql).toContain("FROM introspection.daily_ingest_counts FINAL");
    expect(readySql).toContain(
      "FROM introspection.daily_unrouted_counts FINAL",
    );
    expect(readySql).toContain(
      "FROM introspection.daily_pipeline_sanitization FINAL",
    );
  });
});

async function runPipelineWithRollupState(
  includeHistory: boolean,
): Promise<string> {
  const seen: string[] = [];
  const app = createApp({
    now: () => new Date("2026-09-30T12:00:00.000Z"),
    query: async (sql) => {
      seen.push(sql);
      if (sql.includes("FROM system.view_refreshes"))
        return readyPipelineRefresherRows(includeHistory);
      return registryRows(registry(), sql);
    },
  });
  const res = await app(
    new Request(
      "http://127.0.0.1:4173/api/view?view=pipeline&start=2026-09-01T00:00:00.000Z&end=2026-10-01T00:00:00.000Z&harness=",
      { headers: HOST },
    ),
  );
  expect(res.status).toBe(200);
  return seen.join("\n");
}

function readyPipelineRefresherRows(includeHistory: boolean): Row[] {
  return [
    {
      view: "refresh_daily_route_counts_recent",
      as_of: "2026-09-30 11:50:00",
      stale: 0,
    },
    {
      view: "refresh_daily_ingest_counts_recent",
      as_of: "2026-09-30 11:52:00",
      stale: 0,
    },
    {
      view: "refresh_daily_unrouted_counts_recent",
      as_of: "2026-09-30 11:58:00",
      stale: 0,
    },
    {
      view: "refresh_daily_pipeline_sanitization_recent",
      as_of: "2026-09-30 11:59:00",
      stale: 0,
    },
    ...(includeHistory
      ? [
          {
            view: "refresh_daily_route_counts_history",
            as_of: "2026-09-30 02:45:00",
            stale: 0,
          },
          {
            view: "refresh_daily_ingest_counts_history",
            as_of: "2026-09-30 02:55:00",
            stale: 0,
          },
          {
            view: "refresh_daily_unrouted_counts_history",
            as_of: "2026-09-30 03:05:00",
            stale: 0,
          },
          {
            view: "refresh_daily_pipeline_sanitization_history",
            as_of: "2026-09-30 03:15:00",
            stale: 0,
          },
        ]
      : []),
  ];
}
