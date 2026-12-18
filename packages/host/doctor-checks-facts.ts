/**
 * Facts store schema, view refresher health, and retention backup checks
 * for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";
import { DATABASE } from "../facts/registry";
import { check, type Check } from "./doctor-harness";
import {
  doctorCmd,
  errorName,
  noRunReason,
  parseJsonRows,
  REQUIRED_FACTS_REFRESHERS,
  REQUIRED_FACTS_TABLES,
  type DoctorState,
} from "./doctor-types";

const CH_CODE_RE = /\bCode:\s*(\d+)\b/;
const CH_ERROR_NAME_RE = /\b([A-Z]{2,}(?:_[A-Z0-9]+)+)\b/;

export type RefresherIssueKind =
  "failed" | "waiting" | "never_succeeded" | "disabled";

export function isQueryParseError(error: unknown): boolean {
  return (
    error instanceof FactsError ||
    error instanceof SyntaxError ||
    error instanceof TypeError ||
    error instanceof RangeError
  );
}

export function isEmptyClickhouseTime(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  const text = String(raw).trim();
  return (
    !text || text.startsWith("1970-01-01") || text.startsWith("0000-00-00")
  );
}

export function safeExceptionTag(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const codeMatch = CH_CODE_RE.exec(text);
  const nameMatch = CH_ERROR_NAME_RE.exec(text);
  if (codeMatch && nameMatch) {
    return `Code: ${codeMatch[1]} ${nameMatch[1]}`;
  }
  if (nameMatch) return nameMatch[1]!;
  if (codeMatch) return `Code: ${codeMatch[1]}`;
  return "";
}

function exceptionIssue(
  name: string,
  row: Readonly<Record<string, unknown>>,
): readonly [RefresherIssueKind, string] | null {
  const exc = String(row["exception"] || row["last_exception"] || "").trim();
  if (!exc) return null;
  const tag = safeExceptionTag(exc);
  return [
    "failed",
    `${name} reported a refresh error${tag ? ` (${tag})` : ""}`,
  ];
}

function hasNeverSucceeded(row: Readonly<Record<string, unknown>>): boolean {
  return (
    Object.hasOwn(row, "last_success_time") &&
    isEmptyClickhouseTime(row["last_success_time"])
  );
}

function statusIssue(
  name: string,
  status: string,
  neverSucceeded: boolean,
  anyRunning: boolean,
): readonly [RefresherIssueKind, string] | null {
  if (status === "Disabled") return ["disabled", `${name} is Disabled`];
  if (status === "WaitingForDependencies") {
    return anyRunning && !neverSucceeded
      ? null
      : ["waiting", `${name} is WaitingForDependencies`];
  }
  if (neverSucceeded && status !== "Running" && !name.startsWith("sweep_")) {
    return [
      "never_succeeded",
      `${name} has never succeeded (last_success_time is empty)`,
    ];
  }
  return null;
}

export function refresherRowIssue(
  name: string,
  row: Readonly<Record<string, unknown>>,
  anyRunning = false,
): readonly [RefresherIssueKind, string] | null {
  const excIssue = exceptionIssue(name, row);
  if (excIssue !== null) return excIssue;
  const status = String(row["status"] ?? "").trim();
  return statusIssue(name, status, hasNeverSucceeded(row), anyRunning);
}

async function queryAllViewRefreshes(
  run: SqlRunner,
): Promise<Record<string, unknown>[]> {
  const raw = await run(
    "SELECT view, status, last_success_time, last_refresh_time, exception " +
      `FROM system.view_refreshes WHERE database = '${DATABASE}' ORDER BY view FORMAT JSONEachRow`,
  );
  return parseJsonRows(raw);
}

function collectRefresherIssues(refreshes: readonly Record<string, unknown>[]) {
  const byKind: Record<RefresherIssueKind, string[]> = {
    failed: [],
    waiting: [],
    never_succeeded: [],
    disabled: [],
  };
  const issues: string[] = [];
  const anyRunning = refreshes.some(
    (row) => String(row["status"] ?? "").trim() === "Running",
  );
  for (const row of refreshes) {
    const viewName = String(row["view"] ?? "").trim();
    if (!viewName) continue;
    const found = refresherRowIssue(viewName, row, anyRunning);
    if (found !== null) {
      byKind[found[0]].push(viewName);
      issues.push(found[1]);
    }
  }
  return { byKind, issues };
}

function unhealthyRefresherCheck(
  state: DoctorState,
  byKind: Readonly<Record<RefresherIssueKind, readonly string[]>>,
  issues: readonly string[],
): Check {
  const refreshFix =
    "inspect `agent-introspection facts status` and rerun " +
    `\`${doctorCmd(state.options, "facts refresh <view>")}\` or \`${doctorCmd(state.options, "facts install")}\``;
  const extra: Record<string, unknown> = {};
  for (const [kind, views] of Object.entries(byKind)) {
    if (views.length > 0) extra[`${kind}_refreshers`] = views;
  }
  return check(
    "facts_store",
    "fail",
    `${DATABASE} view refreshers unhealthy (${issues.join("; ")})`,
    refreshFix,
    extra,
  );
}

async function factsRefresherHealthCheck(
  state: DoctorState,
  run: SqlRunner,
  installFix: string,
): Promise<Check | null> {
  let refreshes: Record<string, unknown>[];
  try {
    refreshes = await queryAllViewRefreshes(run);
  } catch (error) {
    if (isQueryParseError(error)) return null;
    throw error;
  }
  const { byKind, issues } = collectRefresherIssues(refreshes);
  if (
    byKind.failed.length +
      byKind.waiting.length +
      byKind.never_succeeded.length >
    0
  ) {
    return unhealthyRefresherCheck(state, byKind, issues);
  }
  if (byKind.disabled.length > 0) {
    return check(
      "facts_store",
      "warn",
      `${DATABASE} view refreshers disabled (${issues.join("; ")})`,
      installFix,
      {
        disabled_refreshers: byKind.disabled,
      },
    );
  }
  return null;
}

function missingSchemaCheck(
  present: ReadonlySet<string>,
  installFix: string,
): Check | null {
  const missingTables = REQUIRED_FACTS_TABLES.filter((n) => !present.has(n));
  const missingRefreshers = REQUIRED_FACTS_REFRESHERS.filter(
    (n) => !present.has(n),
  );
  if (missingTables.length === 0 && missingRefreshers.length === 0) return null;
  const parts: string[] = [];
  if (missingTables.length > 0)
    parts.push(`missing tables: ${missingTables.join(", ")}`);
  if (missingRefreshers.length > 0)
    parts.push(`missing refreshers: ${missingRefreshers.join(", ")}`);
  return check(
    "facts_store",
    "fail",
    `${DATABASE} schema incomplete (${parts.join("; ")})`,
    installFix,
    {
      missing_tables: missingTables,
      missing_refreshers: missingRefreshers,
    },
  );
}

export async function factsStoreCheck(state: DoctorState): Promise<Check> {
  if (state.run === null) {
    return check(
      "facts_store",
      "info",
      `not checked: ${noRunReason(state.config)}`,
    );
  }
  const installFix = `run \`${doctorCmd(state.options, "facts install")}\``;
  const present = new Set<string>();
  try {
    const raw = await state.run(
      `SELECT name FROM system.tables WHERE database = '${DATABASE}' FORMAT JSONEachRow`,
    );
    for (const row of parseJsonRows(raw)) {
      if (typeof row["name"] === "string") present.add(row["name"]);
    }
  } catch (error) {
    if (isQueryParseError(error)) {
      return check(
        "facts_store",
        "fail",
        `could not inspect ${DATABASE} schema (${errorName(error)})`,
        installFix,
      );
    }
    throw error;
  }
  const missing = missingSchemaCheck(present, installFix);
  if (missing !== null) return missing;
  const refresherIssue = await factsRefresherHealthCheck(
    state,
    state.run,
    installFix,
  );
  return (
    refresherIssue ??
    check(
      "facts_store",
      "pass",
      `${DATABASE} tables and core refreshers are installed`,
    )
  );
}
