import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = resolve(SCRIPT_DIR, "..");
export const REPO_ROOT = resolve(SKILL_DIR, "..", "..", "..");
export const DEFAULT_DB = join(REPO_ROOT, ".qa", "issues.sqlite3");
export const SCHEMA_PATH = join(SKILL_DIR, "assets", "schema.sql");

export const SOURCE_ROLES = ["browser-qa", "data-qa"] as const;
export const CATEGORIES = [
  "runtime-error",
  "interaction-bug",
  "layout-visual",
  "data-inconsistency",
  "missing-data",
  "facts-health",
  "surface-gap",
] as const;
export const SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
export const STATUSES = [
  "open",
  "triaged",
  "in-progress",
  "fixed",
  "verified",
  "wont-fix",
  "duplicate",
] as const;

export const RESOLVED_STATUSES: ReadonlySet<string> = new Set([
  "fixed",
  "verified",
  "wont-fix",
  "duplicate",
]);

export type SourceRole = (typeof SOURCE_ROLES)[number];
export type Category = (typeof CATEGORIES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type Status = (typeof STATUSES)[number];

export interface RawIssueRow {
  id: number;
  fingerprint: string | null;
  source_role: string;
  category: string;
  severity: string;
  status: string;
  title: string;
  summary: string;
  route_or_surface: string;
  scope_params: string;
  repro_steps: string;
  expected: string;
  observed: string;
  evidence_paths: string;
  suspected_files: string;
  resolution_note: string;
  fix_commit: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
  resolved_at: string | null;
}

export interface IssueRecord extends Omit<
  RawIssueRow,
  "evidence_paths" | "suspected_files"
> {
  evidence_paths: string[];
  suspected_files: string[];
}

export interface IssueEventRow {
  id: number;
  event_type: string;
  actor: string;
  note: string;
  created_at: string;
}

export function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function openDb(dbPath: string): Database {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA busy_timeout = 30000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  return db;
}

export function withDb<T>(dbPath: string, fn: (db: Database) => T): T {
  const db = openDb(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export function initDb(dbPath: string): boolean {
  const created = !existsSync(dbPath);
  mkdirSync(dirname(dbPath), { recursive: true });
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  withDb(dbPath, (db) => {
    db.exec(schema);
  });
  return created;
}

export function ensureInitialized(dbPath: string): boolean {
  return initDb(dbPath);
}

export function encodeList(items: readonly string[] | undefined): string {
  return JSON.stringify(items ?? []);
}

function decodeStringList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item));
    }
    return raw ? [raw] : [];
  } catch {
    return raw ? [raw] : [];
  }
}

export function rowToRecord(row: RawIssueRow): IssueRecord {
  return {
    ...row,
    evidence_paths: decodeStringList(row.evidence_paths),
    suspected_files: decodeStringList(row.suspected_files),
  };
}

export function recordEvent(
  db: Database,
  issueId: number,
  eventType: string,
  actor: string,
  note: string,
): void {
  db.query(
    "INSERT INTO issue_events (issue_id, event_type, actor, note, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(issueId, eventType, actor, note, utcNow());
}
