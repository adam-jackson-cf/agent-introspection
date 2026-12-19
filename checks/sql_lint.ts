import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const DASHBOARD_SQL_FILES = [
  "dashboard/server/views.ts",
  "dashboard/server/pipeline.ts",
] as const;
export const DIAGNOSIS_DIR = "packages/diagnosis";
export const FACTS_DIR = "packages/facts";
export const FACTS_SQL_DIR = "packages/facts/sql";

const LEGACY_RE =
  /\b(?:task_labels|clean_completion|quick_follow_up|session_project|project_root)\b|\bhook_rows\s+FINAL\b/g;
const COMPACTION_DOUBLE_RE =
  /\b(?:r\.)?compaction_count\s*\+\s*(?:r\.)?inferred_compaction_count\b/g;
const RAW_TOOL_FAIL_RATE_RE =
  /failed_tool_calls\s*\)\s*\/\s*(?:nullIf\s*\(\s*)?sum\s*\(\s*(?:r\.)?tool_calls\b/gi;
const ZERO_REFRESH_OFFSET_RE =
  /\bREFRESH\s+EVERY\s+(?:\d+|\$\{[^}]+\})\s+(?:SECOND|MINUTE|HOUR|DAY)\s+OFFSET\s+0\s+(?:SECOND|MINUTE|HOUR|DAY)\b/gi;
const RMT_TABLE_RE =
  /\bFROM\s+introspection\.(spans|logs|hook_events|canonical_events)\b(?!\s+(?:AS\s+\w+\s+)?FINAL\b)(?!\s+FINAL\b)/gi;
const BACKTICK_SQL_RE = /`([^`]{40,})`/g;
const COUNTING_AGG_RE = /\b(?:count|countIf|sum|sumIf)\s*\(/i;
const SESSION_BUCKETS_CACHE_SELECT_HARNESS_RE =
  /\bSELECT\b(?:(?!\b(?:SELECT|FROM)\b)[\s\S])*?\bharness\b(?:(?!\b(?:SELECT|FROM)\b)[\s\S])*?\bFROM\s+(?:[\w${}.]+\.)?session_buckets_cache\b/gi;
const SESSION_BUCKETS_CACHE_QUALIFIED_HARNESS_RE =
  /\bsession_buckets_cache\.harness\b/gi;
const SESSION_BUCKETS_CACHE_ALIAS_RE =
  /\b(?:[\w${}.]+\.)?session_buckets_cache\b(?:\s+FINAL)?(?:\s+AS)?\s+([A-Za-z_]\w*)\b/gi;
const PIPELINE_CONST_RE =
  /(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*`([^`]+)`/g;
const TEST_FILE_RE =
  /(?:\.test|-test-(?:fixtures|fakes|helpers|sql-oracle))\.ts$/;

const SQL_KEYWORDS = new Set([
  "WHERE",
  "ON",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "CROSS",
  "JOIN",
  "GROUP",
  "ORDER",
  "LIMIT",
  "HAVING",
  "UNION",
  "SETTINGS",
  "FORMAT",
  "FINAL",
  "PREWHERE",
  "GLOBAL",
  "ANY",
  "ALL",
  "AND",
  "OR",
  "AS",
  "SELECT",
  "FROM",
]);

function toPosix(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function lineNo(text: string, pos: number): number {
  let count = 1;
  for (let i = 0; i < pos; i += 1) {
    if (text[i] === "\n") count += 1;
  }
  return count;
}

function hasAllow(text: string, pos: number, rule: string): boolean {
  const lookback = Math.max(0, pos - 200);
  const prevNl = text.lastIndexOf("\n", lookback);
  const start = Math.max(0, prevNl);
  const end = text.indexOf("\n", pos);
  const snippet = text.slice(start, end < 0 ? text.length : end);
  return snippet.includes(`sql-lint: allow(${rule})`);
}

function sqlBlockBounds(text: string, pos: number): [number, number] {
  const start =
    Math.max(text.lastIndexOf("`", pos), text.lastIndexOf(";", pos)) + 1;
  const nextTick = text.indexOf("`", pos);
  const nextSemi = text.indexOf(";", pos);
  const ends = [nextTick, nextSemi].filter((idx) => idx >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : text.length;
  return [start, end];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkSessionBucketsCacheHarness(
  filePath: string,
  text: string,
): string[] {
  const violations: string[] = [];
  const reportedLines = new Set<number>();

  const pushCacheMsg = (pos: number, message: string): void => {
    const line = lineNo(text, pos);
    if (
      reportedLines.has(line) ||
      hasAllow(text, pos, "session-buckets-cache-schema")
    ) {
      return;
    }
    reportedLines.add(line);
    violations.push(`${filePath}:${line}: ${message}`);
  };

  for (const match of text.matchAll(SESSION_BUCKETS_CACHE_SELECT_HARNESS_RE)) {
    pushCacheMsg(
      match.index ?? 0,
      "introspection.session_buckets_cache has no harness column (only session_id, project_bucket, bucket_class)",
    );
  }
  for (const match of text.matchAll(
    SESSION_BUCKETS_CACHE_QUALIFIED_HARNESS_RE,
  )) {
    pushCacheMsg(
      match.index ?? 0,
      "introspection.session_buckets_cache has no harness column (only session_id, project_bucket, bucket_class)",
    );
  }
  for (const match of text.matchAll(SESSION_BUCKETS_CACHE_ALIAS_RE)) {
    const alias = match[1]!;
    if (SQL_KEYWORDS.has(alias.toUpperCase())) continue;
    const [blockStart, blockEnd] = sqlBlockBounds(text, match.index ?? 0);
    const block = text.slice(blockStart, blockEnd);
    const aliasMatch = new RegExp(
      `\\b${escapeRegExp(alias)}\\.harness\\b`,
    ).exec(block);
    if (!aliasMatch) continue;
    pushCacheMsg(
      blockStart + aliasMatch.index,
      `alias '${alias}' for introspection.session_buckets_cache has no harness column (only session_id, project_bucket, bucket_class)`,
    );
  }
  return violations;
}

function checkCommonPatterns(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const match of text.matchAll(COMPACTION_DOUBLE_RE)) {
    const pos = match.index ?? 0;
    if (!hasAllow(text, pos, "no-compaction-double-count")) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: compaction_count already includes inferred_compaction_count (no-compaction-double-count)`,
      );
    }
  }
  for (const match of text.matchAll(RAW_TOOL_FAIL_RATE_RE)) {
    const pos = match.index ?? 0;
    if (!hasAllow(text, pos, "explicit-outcome-den")) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: divide failed_tool_calls by explicit_outcome_calls/EXPLICIT_OUTCOME_DEN, not tool_calls`,
      );
    }
  }
  for (const match of text.matchAll(ZERO_REFRESH_OFFSET_RE)) {
    const pos = match.index ?? 0;
    if (!hasAllow(text, pos, "no-zero-refresh-offset")) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: omit OFFSET 0 in REFRESH schedules (ClickHouse 25.5 serializes zero offsets as invalid metadata on restart)`,
      );
    }
  }
  violations.push(...checkSessionBucketsCacheHarness(filePath, text));
  return violations;
}

function checkLegacyRefs(
  filePath: string,
  text: string,
  context: string,
): string[] {
  const violations: string[] = [];
  for (const match of text.matchAll(LEGACY_RE)) {
    const pos = match.index ?? 0;
    if (!hasAllow(text, pos, "no-legacy-sql")) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: legacy facts identifier '${match[0]}' forbidden in ${context}`,
      );
    }
  }
  return violations;
}

function hasSubagentGuard(body: string): boolean {
  return (
    body.includes("is_subagent") ||
    body.includes("inSessionWindow") ||
    body.includes("session_id")
  );
}

export function checkDashboardViews(filePath: string, text: string): string[] {
  const violations = checkLegacyRefs(filePath, text, "dashboard SQL");
  for (const match of text.matchAll(BACKTICK_SQL_RE)) {
    const body = match[1] ?? "";
    const pos = match.index ?? 0;
    if (
      body.includes("task_diagnostics_snapshot") &&
      !hasSubagentGuard(body) &&
      !hasAllow(text, pos, "subagent-guard")
    ) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: query on task_diagnostics_snapshot must filter or handle is_subagent (subagent-guard)`,
      );
    }
  }
  return violations;
}

function checkRmtFinal(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const match of text.matchAll(RMT_TABLE_RE)) {
    const pos = match.index ?? 0;
    if (hasAllow(text, pos, "replacing-merge-tree-final")) continue;
    const window = text.slice(Math.max(0, pos - 400), pos);
    const lastSelect = window.lastIndexOf("SELECT");
    const selectHead = lastSelect >= 0 ? window.slice(lastSelect) : window;
    if (COUNTING_AGG_RE.test(selectHead)) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: counting query on ReplacingMergeTree table introspection.${match[1]} must use FINAL`,
      );
    }
  }
  return violations;
}

function checkUnionAllOrderBy(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const match of text.matchAll(PIPELINE_CONST_RE)) {
    const name = match[1] ?? "";
    const body = match[2] ?? "";
    const pos = match.index ?? 0;
    if (
      !name.endsWith("_CTES") &&
      body.includes("UNION ALL") &&
      !body.includes("ORDER BY") &&
      !hasAllow(text, pos, "union-all-order-by")
    ) {
      violations.push(
        `${filePath}:${lineNo(text, pos)}: pipeline SQL constant ${name} uses UNION ALL without an outer ORDER BY`,
      );
    }
  }
  return violations;
}

export function checkDashboardPipeline(
  filePath: string,
  text: string,
): string[] {
  return [
    ...checkLegacyRefs(filePath, text, "pipeline SQL"),
    ...checkRmtFinal(filePath, text),
    ...checkUnionAllOrderBy(filePath, text),
  ];
}

function lintFile(filePath: string): string[] {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return [];
  const text = readFileSync(filePath, "utf8");
  const violations = checkCommonPatterns(filePath, text);
  const posix = toPosix(filePath);
  if (posix === "dashboard/server/views.ts") {
    violations.push(...checkDashboardViews(filePath, text));
  } else if (posix === "dashboard/server/pipeline.ts") {
    violations.push(...checkDashboardPipeline(filePath, text));
  }
  return violations;
}

function listDirFiles(
  dirPath: string,
  predicate: (name: string) => boolean,
): string[] {
  if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return [];
  return readdirSync(dirPath)
    .filter(predicate)
    .toSorted()
    .map((name) => join(dirPath, name));
}

export function defaultPaths(): string[] {
  return [
    ...DASHBOARD_SQL_FILES,
    ...listDirFiles(
      DIAGNOSIS_DIR,
      (name) => name.endsWith(".ts") && !TEST_FILE_RE.test(name),
    ),
    ...listDirFiles(
      FACTS_DIR,
      (name) => name.endsWith(".ts") && !TEST_FILE_RE.test(name),
    ),
    ...listDirFiles(FACTS_SQL_DIR, (name) => name.endsWith(".sql")),
  ];
}

export function checkPaths(paths: readonly string[]): string[] {
  return paths.flatMap((filePath) => lintFile(filePath));
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const paths = argv.length > 0 ? [...argv] : defaultPaths();
  const violations = checkPaths(paths);
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    return 1;
  }
  console.log(`checks.sql_lint: ${paths.length} files, 0 violations`);
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
