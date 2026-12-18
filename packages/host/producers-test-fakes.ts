/**
 * Deterministic in-memory ClickHouse SQL fakes and fixtures shared by
 * Layer 0 and producer unit tests.
 */

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { FactsError, type SqlRunner } from "../core/clickhouse";
import { LOG_COLUMNS, SPAN_COLUMNS } from "./preflight-grants";
import { SPAN_TABLE } from "./producers-sql";

const SVC_RE =
  /(?:\bserviceName|resource\.`service\.name`::String) = '([^']*)'/;

export interface FakePreflightOpts {
  readonly ver?: string;
  readonly spanCols?: readonly string[];
  readonly show?: string;
}

export interface FakeSvc {
  readonly s?: number;
  readonly l?: number;
  readonly spans?: Record<string, number>;
  readonly events?: Record<string, number>;
  readonly sk?: Record<string, Record<string, number>>;
  readonly lk?: Record<string, Record<string, number>>;
}

export function runPythonCliJson(
  repoRoot: string,
  args: readonly string[],
): unknown {
  const cli = join(repoRoot, ".venv/bin/agent-introspection");
  const out = execFileSync(cli, [...args], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return JSON.parse(out);
}

function preflightColsJson(sql: string, opts: FakePreflightOpts): string {
  const cols = sql.includes("index_v3")
    ? (opts.spanCols ?? SPAN_COLUMNS)
    : LOG_COLUMNS;
  return cols
    .map((name) =>
      JSON.stringify({ name, type: name === "resource" ? "JSON" : "String" }),
    )
    .join("\n");
}

function preflightGrantReply(sql: string, opts: FakePreflightOpts): string {
  if (sql.startsWith("CHECK GRANT ")) {
    if (opts.show !== undefined) throw new FactsError("no check grant");
    return "1\n";
  }
  return opts.show ?? "GRANT ALL ON *.* TO u";
}

export function makeFakePreflightRunner(opts: FakePreflightOpts = {}): {
  readonly sqls: string[];
  readonly run: SqlRunner;
} {
  const sqls: string[] = [];
  const run: SqlRunner = async (sql) => {
    sqls.push(sql);
    if (sql === "SELECT version()") return `${opts.ver ?? "25.3.1"}\n`;
    if (sql.includes("system.columns")) return preflightColsJson(sql, opts);
    if (sql.includes("system.databases")) {
      return opts.show !== undefined ? "1\n" : "0\n";
    }
    if (sql.startsWith("CHECK GRANT ") || sql === "SHOW GRANTS FINAL") {
      return preflightGrantReply(sql, opts);
    }
    if (!sql.includes("GROUP BY source")) return "";
    return JSON.stringify({
      source: "spans",
      service: "claude-code",
      rows: "12",
    });
  };
  return { sqls, run };
}

function topJson(map: Record<string, number> | undefined, lim: number): string {
  const all = Object.entries(map ?? {}).sort(
    (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
  );
  return all
    .slice(0, lim)
    .map(([name, rows]) =>
      JSON.stringify({ name, rows, distinct_names: all.length }),
    )
    .join("\n");
}

function keyJson(
  byFam: Record<string, Record<string, number>> | undefined,
  lim: number,
): string {
  return Object.entries(byFam ?? {})
    .flatMap(([family, keys]) => {
      const all = Object.entries(keys).sort(
        (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
      );
      return all
        .slice(0, lim)
        .map(([key, rows]) =>
          JSON.stringify({ family, key, rows, distinct_names: all.length }),
        );
    })
    .join("\n");
}

function activityJson(
  svcs: Readonly<Record<string, FakeSvc>>,
  target: string | null,
): string {
  return Object.entries(svcs)
    .filter(([name]) => target === null || name === target)
    .map(([service, v]) =>
      JSON.stringify({
        service,
        span_rows: v.s ?? 0,
        log_rows: v.l ?? 0,
        first_ns: "1790999999000000000",
        last_ns: "1791000000000000000",
      }),
    )
    .join("\n");
}

function parseLimit(sql: string): number {
  const match = /LIMIT (\d+)/.exec(sql);
  return match ? Number(match[1]) : 200;
}

function queryProducer(
  sql: string,
  svcs: Readonly<Record<string, FakeSvc>>,
): string {
  const target = SVC_RE.exec(sql)?.[1] ?? null;
  if (sql.includes("sum(span_rows)")) return activityJson(svcs, target);
  const v = svcs[target ?? ""] ?? {};
  const lim = parseLimit(sql);
  if (sql.includes("event.name")) return topJson(v.events, lim);
  if (sql.includes("SELECT name, count()")) return topJson(v.spans, lim);
  return keyJson(sql.includes(SPAN_TABLE) ? v.sk : v.lk, lim);
}

export function makeFakeProducerRunner(
  svcs: Readonly<Record<string, FakeSvc>>,
): {
  readonly queries: string[];
  readonly run: SqlRunner;
} {
  const queries: string[] = [];
  const run: SqlRunner = async (sql) => {
    queries.push(sql);
    return queryProducer(sql, svcs);
  };
  return { queries, run };
}

export const SAMPLE_DOCTOR: Record<string, unknown> = {
  passed: true,
  summary: { pass: 2, warn: 1, fail: 0, off: 1, info: 0 },
  checks: [
    { name: "config", status: "pass", detail: "ok", fix: "" },
    { name: "prompt", status: "off", detail: "off", harness: "codex" },
    {
      name: "telemetry",
      status: "warn",
      detail: "none",
      fix: "use",
      harness: "claude-code",
    },
  ],
};

export const SAMPLE_SERVICES: Record<string, FakeSvc> = {
  "Codex Desktop": { l: 42 },
  "agent-introspection-canonical": { l: 100 },
  "": { s: 3 },
  toolbox: {
    s: 55,
    l: 16,
    spans: { "Tool.execute": 40, "/Users/alice/build": 5 },
    events: { api_request: 12 },
    sk: {
      string: { "tool.arguments": 40, "tool.name": 40 },
      resource: { "service.name": 55 },
    },
    lk: {
      string: { prompt: 4 },
      number: { input_tokens: 12 },
      resource: { "service.name": 16 },
    },
  },
};
