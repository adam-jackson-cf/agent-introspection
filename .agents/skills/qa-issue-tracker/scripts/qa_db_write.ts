import type { Database, SQLQueryBindings } from "bun:sqlite";
import {
  RESOLVED_STATUSES,
  encodeList,
  ensureInitialized,
  initDb,
  recordEvent,
  rowToRecord,
  utcNow,
  withDb,
  type RawIssueRow,
} from "./qa_db_schema";

export interface AddOptions {
  sourceRole: string;
  category: string;
  severity: string;
  status: string;
  fingerprint: string;
  title: string;
  summary: string;
  route: string;
  scope: string;
  repro: string;
  expected: string;
  observed: string;
  evidence: string[];
  suspectedFile: string[];
}

export interface UpdateOptions {
  id: number;
  actor: string;
  note: string;
  status?: string | undefined;
  severity?: string | undefined;
  category?: string | undefined;
  title?: string | undefined;
  summary?: string | undefined;
  route?: string | undefined;
  scope?: string | undefined;
  repro?: string | undefined;
  expected?: string | undefined;
  observed?: string | undefined;
  evidence?: string[] | undefined;
  suspectedFile?: string[] | undefined;
  resolutionNote?: string | undefined;
  fixCommit?: string | undefined;
  touch: boolean;
}

export function initCmd(dbPath: string): number {
  const created = initDb(dbPath);
  const verb = created ? "Created" : "Verified existing";
  console.log(`${verb} QA database at ${dbPath}`);
  return 0;
}

function dedupExistingIssue(
  db: Database,
  existing: RawIssueRow,
  opts: AddOptions,
  now: string,
): number {
  const issueId = existing.id;
  const shouldReopen =
    existing.status === "fixed" || existing.status === "verified";
  const newStatus = shouldReopen ? "open" : existing.status;
  db.query(
    "UPDATE issues SET last_seen_at = ?, updated_at = ?, status = ?, " +
      "observed = CASE WHEN ? != '' THEN ? ELSE observed END WHERE id = ?",
  ).run(now, now, newStatus, opts.observed, opts.observed, issueId);
  const note =
    newStatus !== existing.status
      ? `Reopened from ${existing.status} on repeat sighting`
      : "Re-observed during QA run";
  recordEvent(db, issueId, "seen", opts.sourceRole, note);
  const updated = db
    .query<RawIssueRow, [number]>("SELECT * FROM issues WHERE id = ?")
    .get(issueId);
  if (!updated) {
    throw new Error(`Failed to reload issue id=${issueId}`);
  }
  console.log(
    JSON.stringify({ action: "deduped", issue: rowToRecord(updated) }, null, 2),
  );
  return 0;
}

export function addIssue(dbPath: string, opts: AddOptions): number {
  ensureInitialized(dbPath);
  const now = utcNow();
  const trimmedFp = opts.fingerprint.trim();
  const fingerprint = trimmedFp.length > 0 ? trimmedFp : null;
  const evidence = encodeList(opts.evidence);
  const suspected = encodeList(opts.suspectedFile);

  return withDb(dbPath, (db) => {
    if (fingerprint !== null) {
      const existing = db
        .query<RawIssueRow, [string]>(
          "SELECT * FROM issues WHERE fingerprint = ?",
        )
        .get(fingerprint);
      if (existing) {
        return dedupExistingIssue(db, existing, opts, now);
      }
    }
    const result = db
      .query(
        `INSERT INTO issues (
          fingerprint, source_role, category, severity, status,
          title, summary, route_or_surface, scope_params, repro_steps,
          expected, observed, evidence_paths, suspected_files,
          created_at, updated_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        fingerprint,
        opts.sourceRole,
        opts.category,
        opts.severity,
        opts.status,
        opts.title,
        opts.summary,
        opts.route,
        opts.scope,
        opts.repro,
        opts.expected,
        opts.observed,
        evidence,
        suspected,
        now,
        now,
        now,
      );
    const issueId = Number(result.lastInsertRowid);
    recordEvent(db, issueId, "created", opts.sourceRole, opts.title);
    const row = db
      .query<RawIssueRow, [number]>("SELECT * FROM issues WHERE id = ?")
      .get(issueId);
    if (!row) {
      throw new Error(`Failed to reload inserted issue id=${issueId}`);
    }
    console.log(
      JSON.stringify({ action: "created", issue: rowToRecord(row) }, null, 2),
    );
    return 0;
  });
}

function buildUpdateClauses(
  opts: UpdateOptions,
  now: string,
): { updates: string[]; params: SQLQueryBindings[]; changes: string[] } {
  const updates: string[] = ["updated_at = ?"];
  const params: SQLQueryBindings[] = [now];
  const changes: string[] = [];

  const scalarFields: readonly [string, string | undefined][] = [
    ["status", opts.status],
    ["severity", opts.severity],
    ["category", opts.category],
    ["title", opts.title],
    ["summary", opts.summary],
    ["route_or_surface", opts.route],
    ["scope_params", opts.scope],
    ["repro_steps", opts.repro],
    ["expected", opts.expected],
    ["observed", opts.observed],
    ["resolution_note", opts.resolutionNote],
    ["fix_commit", opts.fixCommit],
  ];
  for (const [col, val] of scalarFields) {
    if (val !== undefined) {
      updates.push(`${col} = ?`);
      params.push(val);
      changes.push(`${col}=${val}`);
    }
  }
  if (opts.evidence !== undefined) {
    updates.push("evidence_paths = ?");
    params.push(encodeList(opts.evidence));
    changes.push("evidence_paths updated");
  }
  if (opts.suspectedFile !== undefined) {
    updates.push("suspected_files = ?");
    params.push(encodeList(opts.suspectedFile));
    changes.push("suspected_files updated");
  }
  if (opts.status !== undefined) {
    if (RESOLVED_STATUSES.has(opts.status)) {
      updates.push("resolved_at = ?");
      params.push(now);
    } else {
      updates.push("resolved_at = NULL");
    }
  }
  if (opts.touch) {
    updates.push("last_seen_at = ?");
    params.push(now);
    changes.push("last_seen_at touched");
  }
  return { updates, params, changes };
}

export function updateIssue(dbPath: string, opts: UpdateOptions): number {
  ensureInitialized(dbPath);
  const now = utcNow();
  const { updates, params, changes } = buildUpdateClauses(opts, now);
  if (updates.length === 1) {
    console.error("No fields specified to update.");
    return 2;
  }
  return withDb(dbPath, (db) => {
    const existing = db
      .query<{ id: number }, [number]>("SELECT id FROM issues WHERE id = ?")
      .get(opts.id);
    if (!existing) {
      console.error(`Issue not found: id=${opts.id}`);
      return 2;
    }
    params.push(opts.id);
    db.query(`UPDATE issues SET ${updates.join(", ")} WHERE id = ?`).run(
      ...params,
    );
    const note = opts.note || changes.join("; ");
    recordEvent(db, opts.id, "updated", opts.actor, note);
    const row = db
      .query<RawIssueRow, [number]>("SELECT * FROM issues WHERE id = ?")
      .get(opts.id);
    if (!row) {
      throw new Error(`Failed to reload updated issue id=${opts.id}`);
    }
    console.log(
      JSON.stringify({ action: "updated", issue: rowToRecord(row) }, null, 2),
    );
    return 0;
  });
}

export function deleteIssue(dbPath: string, id: number): number {
  ensureInitialized(dbPath);
  return withDb(dbPath, (db) => {
    const existing = db
      .query<RawIssueRow, [number]>("SELECT * FROM issues WHERE id = ?")
      .get(id);
    if (!existing) {
      console.error(`Issue not found: id=${id}`);
      return 2;
    }
    db.query("DELETE FROM issues WHERE id = ?").run(id);
    console.log(
      JSON.stringify({ action: "deleted", id, title: existing.title }, null, 2),
    );
    return 0;
  });
}
