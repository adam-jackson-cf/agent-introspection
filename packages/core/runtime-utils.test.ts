import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import * as ch from "./clickhouse";
import * as cs from "./command-shape";
import * as eg from "./egress";
import * as rd from "./redact";
import * as sq from "./sqlite";

const REPO_ROOT = resolve(import.meta.dir, "../..");

function readJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), "utf8")) as T;
}

function hydrateParts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(hydrateParts);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k.endsWith("_parts") && Array.isArray(v) ? k.slice(0, -6) : k] =
        k.endsWith("_parts") && Array.isArray(v)
          ? v.map(String).join("")
          : hydrateParts(v);
    }
    return out;
  }
  return value;
}

interface RedactFixture {
  text_cases: {
    name: string;
    parts: string[];
    redact_core_secrets_no_emails: string;
    redact_core_secrets_with_emails: string;
    redact_home_paths: string;
    redact_egress: string;
    detect_exposure_kinds: string[];
    exposure_snippet: string;
    redact_error_text: string;
  }[];
  payload_cases: {
    name: string;
    input: unknown;
    sanitized: unknown;
    scrubbed_fields: number;
    detected_kinds: string[];
  }[];
}

interface ShapeRow {
  command: string;
  head: string;
  sub: string;
  segments: number;
  verification_kinds: string[];
  gate_run: number;
}

interface MigrationShapeFixture {
  command_shapes: {
    command: string;
    shape: Omit<ShapeRow, "command">;
    substantive: boolean;
  }[];
}

describe("redact & egress parity", () => {
  const fixture = hydrateParts(
    readJson<RedactFixture>("tests/fixtures/migration/redact_egress.json"),
  ) as RedactFixture;

  it("matches every text_case in redact_egress.json", () => {
    for (const row of fixture.text_cases) {
      const text = row.parts.join("");
      expect([
        rd.redactCoreSecrets(text, false),
        rd.redactCoreSecrets(text, true),
        rd.redactHomePaths(text),
        rd.redactEgress(text),
        rd.detectExposureKinds(text),
        rd.buildExposureSnippet(text),
        eg.redactErrorText(text),
      ]).toEqual([
        row.redact_core_secrets_no_emails,
        row.redact_core_secrets_with_emails,
        row.redact_home_paths,
        row.redact_egress,
        row.detect_exposure_kinds,
        row.exposure_snippet,
        row.redact_error_text,
      ]);
    }
  });

  it("matches every payload_case in redact_egress.json", () => {
    for (const row of fixture.payload_cases) {
      const [sanitized, audit] = eg.sanitizePayload(hydrateParts(row.input), {
        warn: () => undefined,
      });
      expect(sanitized).toEqual(row.sanitized);
      expect(audit.scrubbed_fields).toBe(row.scrubbed_fields);
      expect(audit.detected_kinds).toEqual(row.detected_kinds);
    }
  });

  it("supports sanitizeJson, canonicalJsonStringify, redactLongTokens, and fail-closed errors", () => {
    const [jsonLine, audit] = eg.sanitizeJson({ b: 1, a: "/Users/alice/x" });
    expect(jsonLine).toBe('{"a":"~/x","b":1}');
    expect(audit.scrubbed_fields).toBe(1);
    expect(eg.canonicalJsonStringify({ z: 1, a: 2 }, { sortKeys: true })).toBe(
      '{"a":2,"z":1}',
    );
    expect(rd.redactLongTokens("sha 0123456789abcdef0123456789abcdef")).toBe(
      "sha [REDACTED]",
    );
    expect(rd.sqlParts()["exposure_pattern_jwt"]).toContain("eyJ");
    expect(() =>
      eg.sanitizePayload(
        { ok: "clean" },
        {
          warn: () => undefined,
          dumps: () =>
            `{"leaked":"${"ghp_"}k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2"}`,
        },
      ),
    ).toThrow(eg.EgressSanitizationError);
    expect(eg.REDACTED_EGRESS).toBe("[REDACTED_EGRESS]");
  });
});

describe("command-shape parity", () => {
  const cases = readJson<ShapeRow[]>("tests/fixtures/command_shape.json");
  const migration = readJson<MigrationShapeFixture>(
    "tests/fixtures/migration/command_shape_buckets.json",
  );

  it("matches every case in command_shape.json and migration fixture", () => {
    for (const row of cases) {
      const { command, ...expected } = row;
      expect(cs.commandShape(command)).toEqual(expected);
    }
    for (const row of migration.command_shapes) {
      const shape = cs.commandShape(row.command);
      expect(shape).toEqual(row.shape);
      expect(cs.isSubstantiveVerification(shape)).toBe(row.substantive);
    }
    expect(cs.SUBSTANTIVE_VERIFICATION_KINDS.has("unit_test")).toBe(true);
    expect(cs.NON_SUBSTANTIVE_VERIFICATION_KINDS.has("lint_format")).toBe(true);
    expect(cs.detectGateBypass("git commit --no-verify -m x")).toBe(1);
    expect(
      cs.classifyExposureTier({ targets: ["tests/fixtures/a.json"] }),
    ).toBe("test_fixture_warning");
  });

  it("fills placeholders literally without $-pattern corruption", () => {
    const parts = cs.sqlParts();
    expect(parts["quotes"]).toBe("'^[\x5c\x5c\"\x5c']|[\x5c\x5c\"\x5c']$'");
    expect(cs.fill("A={quotes};B=END", parts)).toBe(
      `A=${parts["quotes"] ?? ""};B=END`,
    );
  });
});

describe("sqlite read-only helper", () => {
  const dir = mkdtempSync(join(tmpdir(), "ai-sqlite-test-"));
  const dbPath = join(dir, "sample.db");
  const db = new Database(dbPath);
  db.run(
    "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, active INTEGER, note TEXT);" +
      "INSERT INTO items VALUES (1, 'alpha', 1, 'hello');" +
      "INSERT INTO items VALUES (2, 'o''reilly', 0, NULL);" +
      "CREATE TABLE meta (k TEXT, v TEXT);",
  );
  db.close();
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads tables, columns, and parameterized rows via native and optional CLI backends", () => {
    const hasSqliteCli =
      sq.querySqliteDetailed(dbPath, "SELECT 1", [], {
        disableNativeSqlite: true,
      }).backend === "sqlite3";
    const modes = hasSqliteCli ? [false, true] : [false];
    for (const disableNativeSqlite of modes) {
      const opts = { disableNativeSqlite };
      expect(sq.listSqliteTables(dbPath, opts)).toEqual(["items", "meta"]);
      expect(sq.listSqliteTableColumns(dbPath, "items", opts)).toEqual([
        "id",
        "name",
        "active",
        "note",
      ]);
      expect(
        sq.querySqliteRows(
          dbPath,
          "SELECT id, name, active, note FROM items WHERE name = ? AND active = ?",
          ["o'reilly", false],
          opts,
        ),
      ).toEqual([{ id: 2, name: "o'reilly", active: 0, note: null }]);
    }
    expect(
      sq.querySqliteDetailed(join(dir, "missing.db"), "SELECT 1").backend,
    ).toBe("no_db");
    expect(
      sq.querySqliteDetailed(dbPath, "SELECT 1", [], {
        disableNativeSqlite: true,
        sqliteCli: "nonexistent-sqlite3-binary-xyz",
      }).backend,
    ).toBe("unavailable");
  });
});

describe("clickhouse HTTP client & SQL helpers", () => {
  const baseConfig: ch.ClickHouseAppConfig = {
    signoz: {
      clickhouseUrl: "http://127.0.0.1:8123",
      clickhouseUser: "default",
      clickhousePasswordEnv: null,
      clickhousePasswordCommand: null,
    },
    machine: { role: "host", additional: false },
  };

  it("handles sqlString, insertChunks, splitStatements, and passwords", () => {
    expect(ch.sqlString("it's \\ok")).toBe("'it\\'s \\\\ok'");
    expect(ch.insertChunks([])).toEqual([]);
    const many = Array.from(
      { length: ch.INSERT_CHUNK_ROWS + 5 },
      (_, i) => `r${i}`,
    );
    expect(ch.insertChunks(many).map((c) => c.length)).toEqual([
      ch.INSERT_CHUNK_ROWS,
      5,
    ]);
    expect(
      ch.insertChunks(["x".repeat(ch.INSERT_CHUNK_BYTES - 10), "y".repeat(20)]),
    ).toHaveLength(2);
    expect(
      ch.splitStatements(
        "-- lead; comment\nSELECT ';' AS a, /* block; */ `b;c`;\nSELECT \"d;e\" FROM t;",
      ),
    ).toEqual([
      "-- lead; comment\nSELECT ';' AS a, /* block; */ `b;c`",
      'SELECT "d;e" FROM t',
    ]);
    const pwEnv = { ...baseConfig.signoz, clickhousePasswordEnv: "CH_PW" };
    const pwCmd = { ...baseConfig.signoz, clickhousePasswordCommand: ["get"] };
    expect(ch.clickhousePassword(baseConfig.signoz)).toBe("");
    expect(ch.clickhousePassword(pwEnv, { env: { CH_PW: "secret" } })).toBe(
      "secret",
    );
    expect(() => ch.clickhousePassword(pwEnv, { env: {} })).toThrow(
      ch.ClickHouseConfigError,
    );
    expect(
      ch.clickhousePassword(pwCmd, {
        runCommand: () => ({ returncode: 0, stdout: " cmd-pw \n" }),
      }),
    ).toBe("cmd-pw");
  });

  it("executes statements, formats errors, handles timeouts, and enforces host role", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const mockFetch: ch.FetchLike = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: input, auth: headers.get("Authorization") });
      return new Response(`${String(init?.body ?? "")}\n`, { status: 200 });
    };
    const out = await ch.httpRunner(baseConfig, { fetch: mockFetch })(
      "SELECT 1; SELECT 2;",
    );
    expect(out).toBe("SELECT 1\nSELECT 2\n");
    expect(calls[0]?.url).toBe("http://127.0.0.1:8123/?wait_end_of_query=1");
    expect(calls[0]?.auth).toBe(
      `Basic ${Buffer.from("default:").toString("base64")}`,
    );

    const errRun = ch.httpRunner(baseConfig, {
      fetch: async () =>
        new Response("Header\nCode: 60. DB::Exception: Table missing\n", {
          status: 500,
        }),
    });
    await expect(errRun("SELECT 1")).rejects.toThrow(ch.FactsError);
    await expect(errRun("SELECT 1")).rejects.toThrow(
      "DB::Exception: Table missing",
    );

    const timeoutRun = ch.httpRunner(baseConfig, {
      fetch: async () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      },
    });
    await expect(timeoutRun("SELECT 1")).rejects.toThrow(
      ch.StatementTimeoutError,
    );
    expect(() =>
      ch.runner({
        ...baseConfig,
        machine: { role: "additional", additional: true },
      }),
    ).toThrow(ch.ClickHouseConfigError);
  });
});
