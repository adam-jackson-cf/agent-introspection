import { describe, expect, test } from "bun:test";
import type { Registry, Row, ViewResponse } from "./src/contracts";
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
