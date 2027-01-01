import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DAILY_ROWS_ROLLUP,
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  PARITY,
  ROUTE_COUNTS_PRIOR_ROLLUP_QUERY,
  ROUTE_COUNTS_ROLLUP_QUERY,
  SANITIZATION_BY_HARNESS,
  SANITIZATION_ROLLUP_QUERY,
  UNROUTED_ROLLUP_QUERY,
  recombinationQueries,
} from "../dashboard/server/pipeline";
import {
  FACET_QUERIES,
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  viewQueriesFor,
} from "../dashboard/server/views";
import { ANALYTICAL_VIEWS } from "../dashboard/src/contracts";
import { attributionSql } from "../packages/diagnosis/attribution-guard";
import {
  modelCallWhere,
  rollupWhere,
  taskWhere,
  toolWhere,
} from "../packages/diagnosis/filters";
import { loadSqlAsset } from "../packages/facts/sql-assets";
import {
  derivedCacheStatements,
  enabledHarnesses,
  loadRegistry,
  registryStatements,
  renderViewSql,
  routeCheckStatements,
  sessionBucketsCacheStatements,
  SNAPSHOTS,
  snapshotStatements,
  splitStatements,
  VIEW_FILES,
} from "../packages/facts/store";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SIGNOZ_STUB_PATH = resolve(
  REPO_ROOT,
  "tests",
  "sandbox",
  "signoz-stub.sql",
);

const DEFINER_RE =
  /\bDEFINER\s*=\s*CURRENT_USER\s+SQL\s+SECURITY\s+DEFINER\b/gi;
const REFRESH_MV_RE =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?MATERIALIZED\s+VIEW\b[\s\S]*?\bREFRESH\b/i;
const VIEW_NAME_RE =
  /CREATE\s+OR\s+REPLACE\s+VIEW\s+(introspection\.[A-Za-z0-9_]+)\b/gi;
const PLACEHOLDER_RE = /\{([A-Za-z0-9_]+):([^}]+)\}/g;
const TRAILING_FORMAT_RE = /\s+FORMAT\s+[A-Za-z0-9_]+\s*;?\s*$/i;
const JSON_EACH_ROW_RE = /\bFORMAT\s+JSONEachRow\b/i;

export function formatMultiqueryBatch(statements: readonly string[]): string {
  const parts: string[] = [];
  for (const raw of statements) {
    const stmt = raw.trim();
    if (!stmt) continue;
    if (JSON_EACH_ROW_RE.test(stmt)) {
      parts.push(`${stmt}\n\n`);
    } else {
      const clean = stmt.replace(/;+$/, "").trimEnd();
      if (clean) parts.push(`${clean};\n`);
    }
  }
  return parts.join("");
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

function formatUtcMs(dt: Date): string {
  return (
    `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())} ` +
    `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}.000`
  );
}

function filterLocalStatements(rawStatements: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of rawStatements) {
    for (const stmt of splitStatements(raw)) {
      const cleaned = stmt.replace(DEFINER_RE, "").trim();
      if (cleaned && !REFRESH_MV_RE.test(cleaned)) {
        out.push(cleaned);
      }
    }
  }
  return out;
}

function snapshotDdlForViewFile(viewsFile: string): string[] {
  const raw = SNAPSHOTS.filter((s) => s.views_file === viewsFile).flatMap((s) =>
    snapshotStatements(s),
  );
  return filterLocalStatements(raw);
}

export function buildDdlStatements(): string[] {
  const registry = loadRegistry();
  const harnesses = enabledHarnesses(registry, null);
  const [sessionBucketsView, primaryViews, ...dependentViews] = VIEW_FILES;
  const statements: string[] = [];

  if (existsSync(SIGNOZ_STUB_PATH)) {
    statements.push(
      ...filterLocalStatements([readFileSync(SIGNOZ_STUB_PATH, "utf8")]),
    );
  }
  statements.push(
    ...filterLocalStatements([loadSqlAsset("001_tables.sql")]),
    ...filterLocalStatements([loadSqlAsset("002_registry.sql")]),
    ...filterLocalStatements(registryStatements(registry, harnesses)),
    ...filterLocalStatements([renderViewSql(sessionBucketsView)]),
    ...filterLocalStatements(sessionBucketsCacheStatements()),
    ...filterLocalStatements([renderViewSql(primaryViews)]),
    ...snapshotDdlForViewFile(primaryViews),
    ...filterLocalStatements(derivedCacheStatements()),
  );
  for (const viewFile of dependentViews) {
    statements.push(
      ...filterLocalStatements([renderViewSql(viewFile)]),
      ...snapshotDdlForViewFile(viewFile),
    );
  }
  statements.push(
    ...filterLocalStatements([loadSqlAsset("006_rollups.sql")]),
    ...filterLocalStatements([loadSqlAsset("007_pipeline_rollups.sql")]),
    ...filterLocalStatements(routeCheckStatements(registry)),
  );
  return statements;
}

export function extractViewNames(): string[] {
  const seen: string[] = [];
  const seenSet = new Set<string>();
  for (const viewFile of VIEW_FILES) {
    const rendered = renderViewSql(viewFile);
    for (const match of rendered.matchAll(VIEW_NAME_RE)) {
      const name = match[1]!;
      if (!seenSet.has(name)) {
        seenSet.add(name);
        seen.push(name);
      }
    }
  }
  return seen;
}

export function defaultPlaceholders(
  now: Date = new Date(),
): Record<string, string> {
  const dayMs = 86_400_000;
  const startStr = formatUtcMs(new Date(now.getTime() - 30 * dayMs));
  const endStr = formatUtcMs(new Date(now.getTime() + dayMs));
  return {
    start: `toDateTime64('${startStr}', 3, 'UTC')`,
    end: `toDateTime64('${endStr}', 3, 'UTC')`,
    harness: "'claude-code'",
    project_bucket: "''",
    bucket_class: "'code_generation'",
    include_unattributed: "'0'",
    session: "'smoke-claude-code-root'",
    limit: "toUInt32(50)",
    offset: "toUInt32(0)",
    after_ts: "''",
    before_ts: "''",
    event_family: "''",
    exposure_tier: "'all'",
    outcome: "''",
    signal_type: "''",
    task_id: "''",
    turn_id: "''",
  };
}

function fallbackLiteral(chType: string): string {
  const lowered = chType.trim().toLowerCase();
  if (lowered.startsWith("datetime64")) return "now64(3)";
  if (lowered.startsWith("datetime")) return "now()";
  if (lowered.startsWith("date")) return "today()";
  if (lowered.startsWith("uint") || lowered.startsWith("int")) return "0";
  if (lowered.startsWith("float")) return "0.0";
  return "''";
}

export function substitutePlaceholders(
  sql: string,
  values?: Readonly<Record<string, string>>,
  now?: Date,
): string {
  const table: Record<string, string> = {
    ...defaultPlaceholders(now),
    ...values,
  };
  return sql.replace(PLACEHOLDER_RE, (_m, name: string, chType: string) => {
    return Object.hasOwn(table, name) ? table[name]! : fallbackLiteral(chType);
  });
}

export function stripTrailingFormat(sql: string): string {
  return sql.trim().replace(TRAILING_FORMAT_RE, "").replace(/;+$/, "").trim();
}

export function extractDashboardQueries(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const viewId of ANALYTICAL_VIEWS) {
    for (const mode of ["calendar", "active"] as const) {
      for (const [key, sql] of Object.entries(viewQueriesFor(viewId, mode))) {
        out[`view:${viewId}:${mode}:${key}`] = sql;
      }
    }
  }
  for (const [key, sql] of Object.entries(FACET_QUERIES)) {
    out[`facet:${key}`] = sql;
  }
  for (const [key, sql] of Object.entries(SESSION_QUERIES)) {
    out[`session:${key}`] = sql;
  }
  out["session:bounds"] = SESSION_BOUNDS_QUERY;
  out["session:predates_snapshot"] = SESSION_PREDATES_SNAPSHOT_QUERY;
  for (const [key, sql] of Object.entries(SESSION_CALLS_PAGE_QUERIES)) {
    out[`session_calls_page:${key}`] = sql;
  }
  for (const [key, sql] of Object.entries(SESSION_SIGNALS_PAGE_QUERIES)) {
    out[`session_signals_page:${key}`] = sql;
  }
  for (const [key, sql] of Object.entries(SESSION_SAFETY_PAGE_QUERIES)) {
    out[`session_safety_page:${key}`] = sql;
  }
  out["view:pipeline:parity"] = PARITY;
  out["view:pipeline:sanitization_by_harness"] = SANITIZATION_BY_HARNESS;
  out["view:pipeline:jev_rubric_versions"] = JEV_RUBRIC_VERSIONS;
  out["view:pipeline:jev_judgments"] = JEV_JUDGMENTS;
  out["view:pipeline:rollup:route_counts"] = ROUTE_COUNTS_ROLLUP_QUERY;
  out["view:pipeline:rollup:route_counts_prior"] =
    ROUTE_COUNTS_PRIOR_ROLLUP_QUERY;
  out["view:pipeline:rollup:daily_rows"] = DAILY_ROWS_ROLLUP;
  out["view:pipeline:rollup:unrouted"] = UNROUTED_ROLLUP_QUERY;
  out["view:pipeline:rollup:sanitization"] = SANITIZATION_ROLLUP_QUERY;
  for (const [key, sql] of Object.entries(recombinationQueries())) {
    out[`view:pipeline:recomb:${key}`] = sql;
  }
  return out;
}

export function buildDiagnosisQueries(): Record<string, string> {
  const defaultSpec = { days: 14 };
  const harnessSpec = { days: 14, harness: "claude-code" };
  const unattrSpec = { days: 14, includeUnattributed: true };
  const mWhere = modelCallWhere({
    days: 14,
    harness: "claude-code",
    model: "",
    database: "introspection",
  });
  return {
    "diagnosis:task_where:default": `SELECT count() FROM introspection.task_diagnostics_snapshot WHERE ${taskWhere(defaultSpec)}`,
    "diagnosis:task_where:harness": `SELECT count() FROM introspection.task_diagnostics_snapshot WHERE ${taskWhere(harnessSpec, { structuralClean: true })}`,
    "diagnosis:task_where:unattributed": `SELECT count() FROM introspection.task_diagnostics_snapshot WHERE ${taskWhere(unattrSpec)}`,
    "diagnosis:rollup_where:default": `SELECT count() FROM introspection.daily_anchor_rollups FINAL WHERE ${rollupWhere(defaultSpec)}`,
    "diagnosis:rollup_where:harness": `SELECT count() FROM introspection.daily_anchor_rollups FINAL WHERE ${rollupWhere(harnessSpec)}`,
    "diagnosis:tool_where:default": `SELECT count() FROM introspection.tool_calls_snapshot WHERE ${toolWhere(defaultSpec)}`,
    "diagnosis:model_call_where:default": `SELECT count() FROM introspection.model_calls_snapshot WHERE ${mWhere}`,
    "diagnosis:attribution_guard:all": attributionSql("introspection", 14, ""),
    "diagnosis:attribution_guard:harness": attributionSql(
      "introspection",
      14,
      "claude-code",
    ),
  };
}

function collectDashboardSmokeQueries(
  extractor: () => Record<string, string>,
  now?: Date,
): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const [name, rawSql] of Object.entries(extractor())) {
    const resolved = stripTrailingFormat(
      substitutePlaceholders(rawSql, undefined, now),
    );
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push([name, resolved]);
    }
  }
  return out;
}

function scopeMatches(
  scope: "all" | "views" | "dashboard" | "diagnosis",
  target: "views" | "dashboard" | "diagnosis",
): boolean {
  return scope === "all" || scope === target;
}

export function collectSmokeQueries(
  options: {
    readonly scope?: "all" | "views" | "dashboard" | "diagnosis";
    readonly includeDashboard?: boolean;
    readonly dashboardExtractor?: () => Record<string, string>;
    readonly now?: Date;
  } = {},
): [string, string][] {
  const scope = options.scope ?? "all";
  const queries: [string, string][] = [];
  if (scopeMatches(scope, "views")) {
    queries.push(
      ...extractViewNames().map((v): [string, string] => [
        `view:${v}`,
        `SELECT * FROM ${v} LIMIT 5`,
      ]),
    );
  }
  if (scopeMatches(scope, "dashboard") && (options.includeDashboard ?? true)) {
    queries.push(
      ...collectDashboardSmokeQueries(
        options.dashboardExtractor ?? extractDashboardQueries,
        options.now,
      ),
    );
  }
  if (scopeMatches(scope, "diagnosis")) {
    queries.push(
      ...Object.entries(buildDiagnosisQueries()).map(
        ([name, sql]): [string, string] => [name, stripTrailingFormat(sql)],
      ),
    );
  }
  return queries;
}
