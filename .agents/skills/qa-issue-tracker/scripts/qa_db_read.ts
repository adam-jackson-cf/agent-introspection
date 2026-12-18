import type { Database, SQLQueryBindings } from "bun:sqlite";
import {
  ensureInitialized,
  rowToRecord,
  withDb,
  type IssueEventRow,
  type RawIssueRow,
} from "./qa_db_schema";

export interface ListOptions {
  status?: string | undefined;
  sourceRole?: string | undefined;
  category?: string | undefined;
  severity?: string | undefined;
  route: string;
  json: boolean;
}

export function getIssue(dbPath: string, id: number): number {
  ensureInitialized(dbPath);
  return withDb(dbPath, (db) => {
    const row = db
      .query<RawIssueRow, [number]>("SELECT * FROM issues WHERE id = ?")
      .get(id);
    if (!row) {
      console.error(`Issue not found: id=${id}`);
      return 2;
    }
    const events = db
      .query<IssueEventRow, [number]>(
        "SELECT id, event_type, actor, note, created_at FROM issue_events " +
          "WHERE issue_id = ? ORDER BY id ASC",
      )
      .all(id);
    console.log(JSON.stringify({ ...rowToRecord(row), events }, null, 2));
    return 0;
  });
}

function buildListFilter(opts: ListOptions): {
  where: string[];
  params: SQLQueryBindings[];
} {
  const where: string[] = [];
  const params: SQLQueryBindings[] = [];
  const exactFilters: readonly [string, string | undefined][] = [
    ["status", opts.status],
    ["source_role", opts.sourceRole],
    ["category", opts.category],
    ["severity", opts.severity],
  ];
  for (const [col, val] of exactFilters) {
    if (val) {
      where.push(`${col} = ?`);
      params.push(val);
    }
  }
  if (opts.route) {
    where.push("route_or_surface LIKE ?");
    params.push(`%${opts.route}%`);
  }
  return { where, params };
}

export function listIssues(dbPath: string, opts: ListOptions): number {
  ensureInitialized(dbPath);
  const { where, params } = buildListFilter(opts);
  const whereSql = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
  const sql =
    `SELECT * FROM issues${whereSql} ` +
    "ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 " +
    "WHEN 'P2' THEN 2 ELSE 3 END, id DESC";

  const rows = withDb(dbPath, (db) =>
    db
      .query<RawIssueRow, SQLQueryBindings[]>(sql)
      .all(...params)
      .map((row) => rowToRecord(row)),
  );

  if (opts.json) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    console.log("No matching QA issues.");
    return 0;
  }

  const header =
    `${"ID".padStart(4)}  ${"SEV".padEnd(3)}  ${"STATUS".padEnd(11)}  ` +
    `${"ROLE".padEnd(10)}  ${"CATEGORY".padEnd(18)}  ${"ROUTE".padEnd(24)}  TITLE`;
  console.log(header);
  for (const r of rows) {
    const route = (r.route_or_surface || "-").slice(0, 24);
    console.log(
      `${String(r.id).padStart(4)}  ${r.severity.padEnd(3)}  ${r.status.padEnd(11)}  ` +
        `${r.source_role.padEnd(10)}  ${r.category.padEnd(18)}  ${route.padEnd(24)}  ${r.title}`,
    );
  }
  return 0;
}

function groupCounts(db: Database, column: string): Record<string, number> {
  const rows = db
    .query<{ key: string; count: number }, []>(
      `SELECT ${column} AS key, COUNT(*) AS count FROM issues GROUP BY ${column} ORDER BY ${column} ASC`,
    )
    .all();
  const result: Record<string, number> = {};
  for (const row of rows) {
    result[row.key] = row.count;
  }
  return result;
}

export function summaryIssues(dbPath: string): number {
  ensureInitialized(dbPath);
  const summary = withDb(dbPath, (db) => {
    const totalRow = db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM issues")
      .get();
    return {
      total: totalRow?.count ?? 0,
      by_status: groupCounts(db, "status"),
      by_severity: groupCounts(db, "severity"),
      by_source_role: groupCounts(db, "source_role"),
      by_category: groupCounts(db, "category"),
    };
  });
  console.log(JSON.stringify(summary, null, 2));
  return 0;
}
