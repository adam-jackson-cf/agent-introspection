import { describe, expect, test } from "bun:test";
import {
  batch,
  batchSettled,
  BRANCH_CONCURRENCY,
  clickhouse,
  clickhouseLanes,
  clickhouseUrl,
  credentialsFromEnv,
  dashboardPort,
  DEFAULT_CLICKHOUSE_URL,
  DEFAULT_PORT,
  live,
  PIPELINE_CONCURRENCY,
  type Query,
} from "./clickhouse";

const ENV = { AGENT_INTROSPECTION_CONFIG: "/etc/ai.toml" };
const config = (text: string | undefined) => () => text;

describe("dashboard port", () => {
  test("the dashboard port defaults to 4173 without a [dashboard] port", () => {
    expect(dashboardPort(ENV, () => undefined)).toBe(DEFAULT_PORT);
    expect(dashboardPort(ENV, () => "[signoz]\n")).toBe(4173);
  });

  test("the dashboard port is read from the config file the CLI writes", () => {
    const read: string[] = [];
    const port = dashboardPort(ENV, (path) => {
      read.push(path);
      return "[dashboard]\nport = 5174\n";
    });
    expect(port).toBe(5174);
    expect(read).toEqual(["/etc/ai.toml"]);
  });

  test.each(["0", "65536", '"5174"', "51.5"])(
    "the dashboard port refuses %s, which is not a TCP port",
    (value) => {
      const text = `[dashboard]\nport = ${value}\n`;
      expect(() => dashboardPort(ENV, config(text))).toThrow(
        "must be a TCP port",
      );
    },
  );
});

describe("ClickHouse client", () => {
  test("sends read-only statements with bound parameters and surfaces the exception line", async () => {
    let url = "";
    const ok = clickhouse("http://localhost:8123", async (input) => {
      url = String(input);
      return new Response(JSON.stringify({ data: [{ n: 1 }] }));
    });
    expect(
      await ok("SELECT {harness:String}", { harness: "codex_exec" }),
    ).toEqual([{ n: 1 }]);
    expect(url).toContain("readonly=2");
    expect(url).toContain("max_threads=2");
    expect(url).toContain("max_bytes_before_external_group_by=1500000000");
    expect(url).toContain("max_bytes_before_external_sort=1500000000");
    expect(url).toContain("optimize_aggregation_in_order=1");
    expect(url).toContain("cancel_http_readonly_queries_on_client_close=1");
    expect(url).toContain("param_harness=codex_exec");
    const failing = clickhouse(
      "http://localhost:8123",
      async () =>
        new Response("Code: 62. DB::Exception: Syntax error\ntrace", {
          status: 500,
        }),
    );
    await expect(failing("SELECT")).rejects.toThrow(
      "Code: 62. DB::Exception: Syntax error",
    );
  });
});

describe("ClickHouse credentials", () => {
  test("sends basic auth from the environment and keeps readonly=2", async () => {
    let init: RequestInit | undefined;
    let url = "";
    const credentials = credentialsFromEnv({
      INTROSPECTION_CLICKHOUSE_USER: "reader",
      INTROSPECTION_CLICKHOUSE_PASSWORD: "s3cret",
    });
    const query = clickhouse(
      "https://signoz-clickhouse.orb.local:8443",
      async (input, requestInit) => {
        url = String(input);
        init = requestInit;
        return new Response(JSON.stringify({ data: [] }));
      },
      credentials,
    );
    await query("SELECT 1");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      `Basic ${btoa("reader:s3cret")}`,
    );
    expect(url).toContain("readonly=2");
    expect(credentialsFromEnv({})).toBeUndefined();
    expect(
      credentialsFromEnv({ INTROSPECTION_CLICKHOUSE_PASSWORD: "p" }),
    ).toEqual({ user: "default", password: "p" });
  });

  test("sends no Authorization header without credentials", async () => {
    let init: RequestInit | undefined;
    const query = clickhouse(
      "http://localhost:8123",
      async (_input, requestInit) => {
        init = requestInit;
        return new Response(JSON.stringify({ data: [] }));
      },
    );
    await query("SELECT 1");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });

  test("refuses non-local addresses before sending credentials", async () => {
    let called = false;
    const fetchFn = async () => {
      called = true;
      return new Response(JSON.stringify({ data: [] }));
    };
    const credentials = { user: "reader", password: "s3cret" };
    for (const remote of [
      "https://ch.example.com:8443",
      "http://10.0.0.5:8123",
      "http://127.0.0.1.evil.com:8123",
    ])
      expect(() => clickhouse(remote, fetchFn, credentials)).toThrow(
        "not local",
      );
    for (const local of [
      "http://127.0.0.1:8123",
      "http://localhost:8123",
      "http://[::1]:8123",
      "http://signoz-clickhouse.orb.local:8123",
    ])
      await clickhouse(local, fetchFn, credentials)("SELECT 1");
    expect(called).toBe(true);
  });

  test("retries once on transient ECONNRESET socket close and succeeds", async () => {
    let attempts = 0;
    const query = clickhouse("http://127.0.0.1:8123", async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error(
          "ECONNRESET: The socket connection was closed unexpectedly.",
        );
        throw err;
      }
      return new Response(JSON.stringify({ data: [{ ok: 1 }] }));
    });
    const rows = await query("SELECT 1");
    expect(attempts).toBe(2);
    expect(rows).toEqual([{ ok: 1 }]);
  });
});

describe("ClickHouse address", () => {
  test("the environment variable wins, then [signoz] clickhouse_url", () => {
    expect(
      clickhouseUrl(
        { INTROSPECTION_CLICKHOUSE_URL: "http://127.0.0.1:1", HOME: "/h" },
        config('[signoz]\nclickhouse_url = "http://127.0.0.1:3"'),
      ),
    ).toBe("http://127.0.0.1:1");
    expect(
      clickhouseUrl(
        { HOME: "/h" },
        config('[signoz]\nclickhouse_url = "http://127.0.0.1:3"'),
      ),
    ).toBe("http://127.0.0.1:3");
  });

  test("without a configured address it reads the CLI's default", () => {
    expect(clickhouseUrl({ HOME: "/h" }, config("[harnesses]\n"))).toBe(
      DEFAULT_CLICKHOUSE_URL,
    );
    expect(clickhouseUrl({ HOME: "/h" }, config(undefined))).toBe(
      "http://127.0.0.1:8123",
    );
  });

  test("the retired [dashboard] clickhouse_url is refused, not skipped", () => {
    expect(() =>
      clickhouseUrl(
        { HOME: "/h" },
        config(
          '[dashboard]\nclickhouse_url = "http://clickhouse.orb.local:8123"',
        ),
      ),
    ).toThrow("[dashboard] clickhouse_url is retired");
  });
});

describe("batch", () => {
  const named = {
    first: "SELECT 1 AS n",
    empty: "SELECT 1 WHERE 0",
    third: "SELECT today() AS day",
    fourth: "SELECT 4 AS n",
    fifth: "SELECT 5 AS n",
  };

  test("sends each named query as its own request, a few at a time, and keeps each result", async () => {
    let active = 0;
    let peak = 0;
    const sent: string[] = [];
    const firstWave = Promise.withResolvers<void>();
    const query: Query = async (sql) => {
      sent.push(sql);
      active += 1;
      peak = Math.max(peak, active);
      await firstWave.promise;
      active -= 1;
      return sql === named.empty ? [] : [{ sql }];
    };
    const pending = batch(query, named);
    firstWave.resolve();
    const results = await pending;
    expect(sent.toSorted()).toEqual(Object.values(named).toSorted());
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(BRANCH_CONCURRENCY);
    expect(results["first"]).toEqual([{ sql: named.first }]);
    expect(results["empty"]).toEqual([]);
  });

  test("a failing branch leaves the others intact and is named with a short message", async () => {
    const query: Query = async (sql) => {
      if (sql === named.third)
        throw new Error(
          `Code: 241. DB::Exception: Memory limit\n${"x".repeat(500)}`,
        );
      return [{ ok: 1 }];
    };
    const { data, errors } = await batchSettled(query, named);
    expect(Object.keys(errors)).toEqual(["third"]);
    expect(errors["third"]!.length).toBeLessThanOrEqual(200);
    expect(errors["third"]).toContain("Code: 241");
    expect(data["third"]).toEqual([]);
    expect(data["first"]).toEqual([{ ok: 1 }]);
    await expect(batch(query, named)).rejects.toThrow("Code: 241");
  });
});

describe("live query rewrite", () => {
  test("rewrites snapshot tables to live views except task_diagnostics_snapshot and safety_events_snapshot", () => {
    const rewritten = live({
      raw: "SELECT * FROM introspection.usage_events_snapshot JOIN introspection.task_diagnostics_snapshot USING (session_id)",
      tools: "SELECT * FROM introspection.tool_calls_snapshot",
      safety: "SELECT count() FROM introspection.safety_events_snapshot",
    });
    expect(rewritten["raw"]).toBe(
      "SELECT * FROM introspection.usage_events JOIN introspection.task_diagnostics_snapshot USING (session_id)",
    );
    expect(rewritten["tools"]).toBe("SELECT * FROM introspection.tool_calls");
    expect(rewritten["safety"]).toBe(
      "SELECT count() FROM introspection.safety_events_snapshot",
    );
  });
});

describe("clickhouseLanes", () => {
  test("control lane completes immediately even when all pipeline lane slots are saturated", async () => {
    const blocked = Array.from({ length: PIPELINE_CONCURRENCY }, () =>
      Promise.withResolvers<Response>(),
    );
    let pipelineStarted = 0;
    const fetchFn = async (_input: string | URL, init?: RequestInit) => {
      const sql = String(init?.body ?? "");
      if (sql.startsWith("SELECT 'pipe'")) {
        const idx = pipelineStarted++;
        return blocked[idx]!.promise;
      }
      return new Response(JSON.stringify({ data: [{ ok: 1 }] }));
    };
    const lanes = clickhouseLanes("http://127.0.0.1:8123", fetchFn);
    const pendingPipe = Array.from({ length: PIPELINE_CONCURRENCY }, () =>
      lanes.pipeline("SELECT 'pipe'"),
    );
    const controlResult = await lanes.control("SELECT 1 AS ok");
    expect(controlResult).toEqual([{ ok: 1 }]);
    expect(pipelineStarted).toBe(PIPELINE_CONCURRENCY);
    for (const gate of blocked) {
      gate.resolve(new Response(JSON.stringify({ data: [{ done: 1 }] })));
    }
    const pipeResults = await Promise.all(pendingPipe);
    expect(pipeResults).toHaveLength(PIPELINE_CONCURRENCY);
  });
});
