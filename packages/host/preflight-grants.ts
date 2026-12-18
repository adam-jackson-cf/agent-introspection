/**
 * ClickHouse preflight constants, schema definitions, and grant analysis.
 *
 * Parity port of the grant and schema definitions in
 * `src/agent_introspection/host/preflight.py`.
 */

import { FactsError, sqlString, type SqlRunner } from "../core/clickhouse";
import { DATABASE } from "../facts/registry";

export const MINIMUM_VERSION = [24, 10] as const;

export const SPAN_TABLE = [
  "signoz_traces",
  "distributed_signoz_index_v3",
] as const;

export const SPAN_COLUMNS = [
  "timestamp",
  "duration_nano",
  "serviceName",
  "name",
  "traceID",
  "spanID",
  "parentSpanID",
  "has_error",
  "status_code_string",
  "status_message",
  "attributes_string",
  "attributes_number",
  "attributes_bool",
] as const;

export const LOG_TABLE = ["signoz_logs", "distributed_logs_v2"] as const;

export const LOG_COLUMNS = [
  "timestamp",
  "observed_timestamp",
  "id",
  "trace_id",
  "span_id",
  "severity_text",
  "attributes_string",
  "attributes_number",
  "attributes_bool",
  "resources_string",
  "resource",
] as const;

export const REQUIRED_PRIVILEGES: Readonly<Record<string, readonly string[]>> =
  {
    "CREATE DATABASE": ["CREATE"],
    "CREATE TABLE": ["CREATE"],
    "CREATE VIEW": ["CREATE"],
    "DROP TABLE": ["DROP"],
    "DROP VIEW": ["DROP"],
    INSERT: [],
    SELECT: [],
  };

const ALL_PRIVILEGES = ["ALL", "ALL PRIVILEGES"] as const;
const FACTS_SCOPES = ["*.*", `${DATABASE}.*`] as const;
const GRANT_LINE_RE = /^(GRANT|REVOKE) (.+?) ON (\S+) (?:TO|FROM) /;

export interface PreflightCheck {
  readonly name: string;
  readonly status: string;
  readonly detail: string;
  readonly [key: string]: unknown;
}

export interface PreflightReport {
  readonly passed: boolean;
  readonly checks: PreflightCheck[];
}

export interface ParsedGrants {
  readonly granted: readonly (readonly [string, string])[];
  readonly revoked: readonly (readonly [string, string])[];
}

export function makeCheck(
  name: string,
  status: string,
  detail: string,
  extra?: Readonly<Record<string, unknown>>,
): PreflightCheck {
  return { name, status, detail, ...extra };
}

export function parseGrants(text: string): ParsedGrants {
  const grantedMap = new Map<string, readonly [string, string]>();
  const revokedMap = new Map<string, readonly [string, string]>();
  for (const line of text.split(/\r?\n/)) {
    const match = GRANT_LINE_RE.exec(line.trim());
    if (match === null) continue;
    const action = match[1]!;
    const privileges = match[2]!.replace(/\([^)]*\)/g, "()");
    const scope = match[3]!;
    const target = action === "GRANT" ? grantedMap : revokedMap;
    for (const raw of privileges.split(",")) {
      const priv = raw.trim();
      target.set(`${priv}\u0000${scope}`, [priv, scope]);
    }
  }
  return {
    granted: Array.from(grantedMap.values()),
    revoked: Array.from(revokedMap.values()),
  };
}

function requiredForDatabase(databaseExists: boolean): string[] {
  return Object.keys(REQUIRED_PRIVILEGES).filter(
    (priv) => !(priv === "CREATE DATABASE" && databaseExists),
  );
}

function isPrivilegeMissing(
  required: string,
  granted: readonly (readonly [string, string])[],
  revoked: readonly (readonly [string, string])[],
): boolean {
  const names = new Set<string>([
    required,
    ...(REQUIRED_PRIVILEGES[required] ?? []),
    ...ALL_PRIVILEGES,
  ]);
  const has = granted.some(
    ([name, scope]) =>
      names.has(name) && (FACTS_SCOPES as readonly string[]).includes(scope),
  );
  const blocked = revoked.some(
    ([name, scope]) =>
      names.has(name) && (scope === "*.*" || scope.startsWith(`${DATABASE}.`)),
  );
  return !has || blocked;
}

export function missingPrivileges(
  text: string,
  databaseExists: boolean,
): string[] {
  const { granted, revoked } = parseGrants(text);
  return requiredForDatabase(databaseExists).filter((required) =>
    isPrivilegeMissing(required, granted, revoked),
  );
}

async function grantGaps(
  run: SqlRunner,
  databaseExists: boolean,
): Promise<readonly [string[], string]> {
  try {
    const missing: string[] = [];
    for (const privilege of requiredForDatabase(databaseExists)) {
      const answer = await run(`CHECK GRANT ${privilege} ON ${DATABASE}.*`);
      if (answer.trim() !== "1") missing.push(privilege);
    }
    return [missing, "CHECK GRANT"];
  } catch (error) {
    if (!(error instanceof FactsError)) throw error;
  }
  try {
    const text = await run("SHOW GRANTS FINAL");
    return [missingPrivileges(text, databaseExists), "SHOW GRANTS FINAL"];
  } catch (error) {
    if (!(error instanceof FactsError)) throw error;
    const text = await run("SHOW GRANTS");
    return [
      missingPrivileges(text, databaseExists),
      "SHOW GRANTS without role expansion",
    ];
  }
}

export async function checkGrants(run: SqlRunner): Promise<PreflightCheck> {
  const exists = await run(
    `SELECT count() FROM system.databases WHERE name = ${sqlString(DATABASE)}`,
  );
  const databaseExists = exists.trim() === "1";
  const [missing, method] = await grantGaps(run, databaseExists);
  const detail =
    missing.length > 0
      ? `missing on ${DATABASE}.*: ${missing.join(", ")}`
      : `database ${DATABASE} ${databaseExists ? "exists" : "can be created"}`;
  return makeCheck(
    "facts_database_grants",
    missing.length > 0 ? "fail" : "pass",
    `${detail} (via ${method})`,
    { database_exists: databaseExists, missing },
  );
}
