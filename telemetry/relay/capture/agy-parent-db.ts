/**
 * Read-only `conversation_summaries.db` parent-conversation linker for
 * Antigravity CLI (`agy`) with zero third-party dependencies.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function candidateSummaryDbs(transcriptPath: string): string[] {
  const candidates: string[] = [];
  if (transcriptPath) {
    let cur = dirname(transcriptPath);
    for (let depth = 0; depth < 8; depth += 1) {
      const db = join(cur, "conversation_summaries.db");
      if (existsSync(db)) {
        candidates.push(db);
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  const fallback = join(
    homedir(),
    ".gemini",
    "antigravity-cli",
    "conversation_summaries.db",
  );
  if (existsSync(fallback) && !candidates.includes(fallback)) {
    candidates.push(fallback);
  }
  return candidates;
}

export type SqliteBackend =
  "bun:sqlite" | "node:sqlite" | "sqlite3" | "unavailable" | "no_db";

export interface ParentLookupResult {
  parentId: string;
  checked: boolean;
  backend: SqliteBackend;
}

export interface ParentLookupOptions {
  disableNativeSqlite?: boolean;
  sqliteCli?: string;
}

const PARENT_QUERIES = [
  "SELECT parent_id AS pid FROM conversation_parents WHERE conversation_id = ? LIMIT 1",
  "SELECT parent_conversation_id AS pid FROM conversation_summaries WHERE conversation_id = ? LIMIT 1",
] as const;

interface QueryHandle {
  backend: "bun:sqlite" | "node:sqlite";
  get(sql: string, param: string): Record<string, unknown> | null | undefined;
  close(): void;
}

function openNativeSqlite(dbPath: string): QueryHandle | null {
  const req = createRequire(import.meta.url);
  const bunSpec = `bun:${"sqlite"}`;
  try {
    const mod = req(bunSpec) as {
      Database?: new (
        p: string,
        opts: { readonly: boolean },
      ) => {
        query(sql: string): {
          get(param: string): Record<string, unknown> | null;
        };
        close(): void;
      };
    };
    if (typeof mod.Database === "function") {
      const db = new mod.Database(dbPath, { readonly: true });
      return {
        backend: "bun:sqlite",
        get: (sql, param) => db.query(sql).get(param),
        close: () => db.close(),
      };
    }
  } catch {
    // not running under Bun
  }
  const nodeSpec = `node:${"sqlite"}`;
  try {
    const mod = req(nodeSpec) as {
      DatabaseSync?: new (
        p: string,
        opts: { readOnly: boolean },
      ) => {
        prepare(sql: string): {
          get(param: string): Record<string, unknown> | undefined;
        };
        close(): void;
      };
    };
    if (typeof mod.DatabaseSync === "function") {
      const db = new mod.DatabaseSync(dbPath, { readOnly: true });
      return {
        backend: "node:sqlite",
        get: (sql, param) => db.prepare(sql).get(param),
        close: () => db.close(),
      };
    }
  } catch {
    // Node < 22.5 without node:sqlite
  }
  return null;
}

function queryNativeSqlite(
  dbPath: string,
  conversationId: string,
): ParentLookupResult | null {
  const handle = openNativeSqlite(dbPath);
  if (!handle) return null;
  try {
    for (const sql of PARENT_QUERIES) {
      try {
        const row = handle.get(sql, conversationId);
        const pid = typeof row?.["pid"] === "string" ? row["pid"].trim() : "";
        if (pid)
          return { parentId: pid, checked: true, backend: handle.backend };
      } catch {
        // table may not exist in this DB version; try next schema
      }
    }
    return { parentId: "", checked: true, backend: handle.backend };
  } finally {
    try {
      handle.close();
    } catch {
      // ignore close errors
    }
  }
}

function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function querySqliteCli(
  dbPath: string,
  conversationId: string,
  sqliteCli = "sqlite3",
): ParentLookupResult {
  const safeId = sqlQuote(conversationId);
  const queries = [
    `SELECT parent_id FROM conversation_parents WHERE conversation_id = ${safeId} LIMIT 1;`,
    `SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ${safeId} LIMIT 1;`,
  ];
  let ranCli = false;
  for (const sql of queries) {
    try {
      const out = execFileSync(sqliteCli, ["-readonly", dbPath, sql], {
        encoding: "utf8",
        timeout: 400,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      ranCli = true;
      const first = out.split(/\r?\n/)[0]?.trim() ?? "";
      if (first) return { parentId: first, checked: true, backend: "sqlite3" };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        return { parentId: "", checked: false, backend: "unavailable" };
      }
    }
  }
  return {
    parentId: "",
    checked: ranCli,
    backend: ranCli ? "sqlite3" : "unavailable",
  };
}

export function lookupParentConversationDetailed(
  conversationId: string,
  transcriptPath: string,
  options: ParentLookupOptions = {},
): ParentLookupResult {
  if (!conversationId) {
    return { parentId: "", checked: true, backend: "no_db" };
  }
  const dbs = candidateSummaryDbs(transcriptPath);
  if (dbs.length === 0) {
    return { parentId: "", checked: true, backend: "no_db" };
  }
  let anyChecked = false;
  let lastBackend: SqliteBackend = "unavailable";
  for (const dbPath of dbs) {
    const nativeRes = options.disableNativeSqlite
      ? null
      : queryNativeSqlite(dbPath, conversationId);
    const res =
      nativeRes ?? querySqliteCli(dbPath, conversationId, options.sqliteCli);
    if (res.parentId) return res;
    if (res.checked) {
      anyChecked = true;
      lastBackend = res.backend;
    }
  }
  return {
    parentId: "",
    checked: anyChecked,
    backend: anyChecked ? lastBackend : "unavailable",
  };
}

export function lookupParentConversation(
  conversationId: string,
  transcriptPath: string,
): string {
  return lookupParentConversationDetailed(conversationId, transcriptPath)
    .parentId;
}
