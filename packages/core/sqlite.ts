/**
 * Zero-dependency read-only SQLite query helper for Node >=18 and Bun.
 *
 * Opportunistically tries `bun:sqlite` -> `node:sqlite` -> `sqlite3` CLI.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

export type SqliteBackend =
  "bun:sqlite" | "node:sqlite" | "sqlite3" | "unavailable" | "no_db";

export type SqliteParam = string | number | boolean | null;
export type SqliteRow = Record<string, unknown>;

export interface SqliteQueryOptions {
  readonly disableNativeSqlite?: boolean;
  readonly sqliteCli?: string;
  readonly timeoutMs?: number;
}

export interface SqliteQueryResult<T extends SqliteRow = SqliteRow> {
  readonly rows: T[];
  readonly backend: SqliteBackend;
  readonly ok: boolean;
}

interface NativeHandle {
  readonly backend: "bun:sqlite" | "node:sqlite";
  all(sql: string, params: readonly (string | number | null)[]): SqliteRow[];
  close(): void;
}

const DEFAULT_CLI_TIMEOUT_MS = 5_000;
const SQL_PLACEHOLDER_TOKEN_RE =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|\?/g;

function normalizeParams(
  params: readonly SqliteParam[],
): (string | number | null)[] {
  return params.map((value) => {
    if (typeof value === "boolean") return value ? 1 : 0;
    return value;
  });
}

function tryOpenBunSqlite(
  req: NodeJS.Require,
  dbPath: string,
): NativeHandle | null {
  const spec = `bun:${"sqlite"}`;
  try {
    const mod = req(spec) as {
      Database?: new (
        path: string,
        opts: { readonly: boolean },
      ) => {
        query(sql: string): {
          all(...args: (string | number | null)[]): SqliteRow[];
        };
        close(): void;
      };
    };
    if (typeof mod.Database !== "function") return null;
    const db = new mod.Database(dbPath, { readonly: true });
    return {
      backend: "bun:sqlite",
      all: (sql, params) =>
        db
          .query(sql)
          .all(...params)
          .map((row) => ({ ...row })),
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}

function tryOpenNodeSqlite(
  req: NodeJS.Require,
  dbPath: string,
): NativeHandle | null {
  const spec = `node:${"sqlite"}`;
  try {
    const mod = req(spec) as {
      DatabaseSync?: new (
        path: string,
        opts: { readOnly: boolean },
      ) => {
        prepare(sql: string): {
          all(...args: (string | number | null)[]): SqliteRow[];
        };
        close(): void;
      };
    };
    if (typeof mod.DatabaseSync !== "function") return null;
    const db = new mod.DatabaseSync(dbPath, { readOnly: true });
    return {
      backend: "node:sqlite",
      all: (sql, params) =>
        db
          .prepare(sql)
          .all(...params)
          .map((row) => ({ ...row })),
      close: () => db.close(),
    };
  } catch {
    return null;
  }
}

function openNativeSqlite(dbPath: string): NativeHandle | null {
  const req = createRequire(import.meta.url);
  return tryOpenBunSqlite(req, dbPath) ?? tryOpenNodeSqlite(req, dbPath);
}

function safeClose(handle: NativeHandle): void {
  try {
    handle.close();
  } catch {
    return;
  }
}

function queryNativeSqlite(
  dbPath: string,
  sql: string,
  params: readonly SqliteParam[],
): SqliteQueryResult | null {
  const handle = openNativeSqlite(dbPath);
  if (handle === null) return null;
  try {
    const rows = handle.all(sql, normalizeParams(params));
    return { rows, backend: handle.backend, ok: true };
  } catch {
    return { rows: [], backend: handle.backend, ok: false };
  } finally {
    safeClose(handle);
  }
}

function sqlLiteral(value: SqliteParam): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  return `'${value.replaceAll("'", "''")}'`;
}

function interpolateSqlParams(
  sql: string,
  params: readonly SqliteParam[],
): string {
  if (params.length === 0) return sql;
  let index = 0;
  return sql.replace(SQL_PLACEHOLDER_TOKEN_RE, (token) => {
    if (token !== "?" || index >= params.length) return token;
    const param = params[index] ?? null;
    index += 1;
    return sqlLiteral(param);
  });
}

function querySqliteCli(
  dbPath: string,
  sql: string,
  params: readonly SqliteParam[],
  options: SqliteQueryOptions,
): SqliteQueryResult {
  const cli = options.sqliteCli ?? "sqlite3";
  const timeout = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
  const statement = interpolateSqlParams(sql, params);
  try {
    const stdout = execFileSync(
      cli,
      ["-readonly", "-json", dbPath, statement],
      {
        encoding: "utf8",
        timeout,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (!stdout) return { rows: [], backend: "sqlite3", ok: true };
    const parsed: unknown = JSON.parse(stdout);
    const rows = Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is SqliteRow =>
            entry !== null && typeof entry === "object",
        )
      : [];
    return { rows, backend: "sqlite3", ok: true };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      return { rows: [], backend: "unavailable", ok: false };
    }
    return { rows: [], backend: "sqlite3", ok: false };
  }
}

/** Execute a read-only SQLite query and report the backend used. */
export function querySqliteDetailed(
  dbPath: string,
  sql: string,
  params: readonly SqliteParam[] = [],
  options: SqliteQueryOptions = {},
): SqliteQueryResult {
  if (!dbPath || !existsSync(dbPath)) {
    return { rows: [], backend: "no_db", ok: false };
  }
  const nativeResult = options.disableNativeSqlite
    ? null
    : queryNativeSqlite(dbPath, sql, params);
  return nativeResult ?? querySqliteCli(dbPath, sql, params, options);
}

/** Execute a read-only SQLite query and return matching rows (or `[]`). */
export function querySqliteRows(
  dbPath: string,
  sql: string,
  params: readonly SqliteParam[] = [],
  options: SqliteQueryOptions = {},
): SqliteRow[] {
  return querySqliteDetailed(dbPath, sql, params, options).rows;
}

/** List user table names in a SQLite database sorted alphabetically. */
export function listSqliteTables(
  dbPath: string,
  options: SqliteQueryOptions = {},
): string[] {
  const rows = querySqliteRows(
    dbPath,
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    [],
    options,
  );
  return rows
    .map((row) => row["name"])
    .filter((name): name is string => typeof name === "string");
}

/** List column names for a table in a SQLite database in schema order. */
export function listSqliteTableColumns(
  dbPath: string,
  tableName: string,
  options: SqliteQueryOptions = {},
): string[] {
  if (!tableName || tableName.includes("\0")) return [];
  const quoted = `"${tableName.replaceAll('"', '""')}"`;
  const rows = querySqliteRows(
    dbPath,
    `PRAGMA table_info(${quoted})`,
    [],
    options,
  );
  return rows
    .map((row) => row["name"])
    .filter((name): name is string => typeof name === "string");
}
