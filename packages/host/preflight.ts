/**
 * Read-only ClickHouse and SigNoz preflight checks before installing or
 * refreshing the facts store.
 *
 * Parity port of `src/agent_introspection/host/preflight.py`.
 */

import { FactsError, sqlString, type SqlRunner } from "../core/clickhouse";
import {
  ConfigurationError,
  OTLP_HTTP_PORT,
  collectorEndpoint,
  type AppConfig,
} from "../core/config";
import { registryHarnesses } from "../facts/registry";
import {
  LOG_COLUMNS,
  LOG_TABLE,
  MINIMUM_VERSION,
  REQUIRED_PRIVILEGES,
  SPAN_COLUMNS,
  SPAN_TABLE,
  checkGrants,
  makeCheck,
  missingPrivileges,
  parseGrants,
  type ParsedGrants,
  type PreflightCheck,
  type PreflightReport,
} from "./preflight-grants";

export {
  LOG_COLUMNS,
  LOG_TABLE,
  MINIMUM_VERSION,
  REQUIRED_PRIVILEGES,
  SPAN_COLUMNS,
  SPAN_TABLE,
  missingPrivileges,
  parseGrants,
  type ParsedGrants,
  type PreflightCheck,
  type PreflightReport,
};

const VERSION_RE = /^(\d+)\.(\d+)/;

function quoteSingle(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function parseJsonLines(text: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object") {
      rows.push(parsed as Record<string, unknown>);
    }
  }
  return rows;
}

async function checkVersion(run: SqlRunner): Promise<PreflightCheck> {
  const version = (await run("SELECT version()")).trim();
  const match = VERSION_RE.exec(version);
  const minimum = MINIMUM_VERSION.join(".");
  if (match === null) {
    return makeCheck(
      "clickhouse_version",
      "fail",
      `unparseable version ${quoteSingle(version)}`,
    );
  }
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  const ok =
    major > MINIMUM_VERSION[0] ||
    (major === MINIMUM_VERSION[0] && minor >= MINIMUM_VERSION[1]);
  return makeCheck(
    "clickhouse_version",
    ok ? "pass" : "fail",
    `ClickHouse ${version}; refreshable materialized views with APPEND and ` +
      `DEPENDS ON need ${minimum} or later`,
    { version, minimum },
  );
}

function checkTransport(config: AppConfig): PreflightCheck {
  const url = new URL(config.signoz.clickhouseUrl);
  const scheme = url.protocol.replace(/:$/, "");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  return makeCheck(
    "transport",
    "pass",
    `${scheme} to ${hostname} on this machine`,
  );
}

async function checkSource(
  run: SqlRunner,
  table: readonly [string, string],
  columns: readonly string[],
): Promise<PreflightCheck> {
  const [database, name] = table;
  const checkName = `${database}.${name}`;
  const found = await run(
    "SELECT name, type FROM system.columns WHERE database = " +
      `${sqlString(database)} AND table = ${sqlString(name)} FORMAT JSONEachRow`,
  );
  const types: Record<string, string> = {};
  for (const row of parseJsonLines(found)) {
    types[String(row["name"])] = String(row["type"]);
  }
  const missing = columns.filter((col) => !Object.hasOwn(types, col));
  if (missing.length > 0) {
    return makeCheck(checkName, "fail", "missing or not visible columns", {
      missing,
    });
  }
  if (
    columns.includes("resource") &&
    !String(types["resource"] ?? "").startsWith("JSON")
  ) {
    return makeCheck(
      checkName,
      "fail",
      `resource is ${types["resource"]}, expected JSON`,
    );
  }
  let probe = columns.map((col) => `\`${col}\``).join(", ");
  if (columns.includes("resource")) {
    probe += ", resource.`service.name`::String";
  }
  await run(`SELECT ${probe} FROM ${database}.${name} WHERE 0 FORMAT Null`);
  return makeCheck(
    checkName,
    "pass",
    `${columns.length} columns present and readable`,
  );
}

async function checkViewRefreshes(run: SqlRunner): Promise<PreflightCheck> {
  await run(
    "SELECT view, status FROM system.view_refreshes WHERE 0 FORMAT Null",
  );
  return makeCheck(
    "view_refreshes_readable",
    "pass",
    "facts status can read loader state",
  );
}

async function checkProducerData(run: SqlRunner): Promise<PreflightCheck> {
  const services = registryHarnesses().map(sqlString).join(", ");
  const raw = await run(
    "SELECT source, service, count() AS rows FROM (" +
      "SELECT 'spans' AS source, serviceName AS service " +
      `FROM ${SPAN_TABLE.join(".")} WHERE serviceName IN (${services}) ` +
      "AND timestamp > now() - INTERVAL 7 DAY " +
      "UNION ALL SELECT 'logs' AS source, if(resource.`service.name`::String = 'Codex Desktop', " +
      "'codex-app-server', resource.`service.name`::String) AS service " +
      `FROM ${LOG_TABLE.join(".")} WHERE service IN (${services}) ` +
      "AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 7 DAY)) * 1000000000" +
      ") GROUP BY source, service ORDER BY source, service FORMAT JSONEachRow",
  );
  const counts: Record<string, unknown>[] = parseJsonLines(raw).map((row) => ({
    ...row,
    rows: Number.parseInt(String(row["rows"]), 10),
  }));
  const uniqueServices = new Set(counts.map((row) => String(row["service"])));
  const detail =
    counts.length > 0
      ? `${uniqueServices.size} producer services sent data in 7 days`
      : "no producer data in 7 days; configure producers' OTLP export before install";
  return makeCheck("producer_data", "info", detail, { counts });
}

function checkOtlp(config: AppConfig): PreflightCheck {
  const endpoint = collectorEndpoint(config);
  const detail =
    endpoint !== null
      ? `producers should export to ${endpoint}`
      : `no signoz.otlp_endpoint; producers use the default http://127.0.0.1:${OTLP_HTTP_PORT}`;
  return makeCheck("otlp_endpoint", "info", detail, { endpoint });
}

async function guarded(
  name: string,
  check: () => Promise<PreflightCheck>,
  failureStatus = "fail",
): Promise<PreflightCheck> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof FactsError) {
      return makeCheck(name, failureStatus, error.message);
    }
    throw error;
  }
}

function setupFailure(name: string, error: ConfigurationError): PreflightCheck {
  return makeCheck(name, "fail", `${error.name}: ${error.message}`);
}

async function runServerChecks(run: SqlRunner): Promise<PreflightCheck[]> {
  let version: PreflightCheck;
  try {
    version = await guarded("clickhouse_version", () => checkVersion(run));
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return [setupFailure("connection", error)];
    }
    throw error;
  }
  if (version.status !== "pass" && !Object.hasOwn(version, "version")) {
    return [version];
  }
  return [
    version,
    await guarded(SPAN_TABLE.join("."), () =>
      checkSource(run, SPAN_TABLE, SPAN_COLUMNS),
    ),
    await guarded(LOG_TABLE.join("."), () =>
      checkSource(run, LOG_TABLE, LOG_COLUMNS),
    ),
    await guarded("facts_database_grants", () => checkGrants(run)),
    await guarded("view_refreshes_readable", () => checkViewRefreshes(run)),
    await guarded("producer_data", () => checkProducerData(run), "info"),
  ];
}

function buildReport(
  config: AppConfig,
  serverChecks: readonly PreflightCheck[],
): PreflightReport {
  const checks = [checkTransport(config), ...serverChecks, checkOtlp(config)];
  return {
    passed: checks.every((item) => item.status !== "fail"),
    checks,
  };
}

export async function preflight(
  run: SqlRunner,
  config: AppConfig,
): Promise<PreflightReport> {
  return buildReport(config, await runServerChecks(run));
}

export async function report(
  load: () => AppConfig | Promise<AppConfig>,
  connect: (config: AppConfig) => SqlRunner | Promise<SqlRunner>,
): Promise<PreflightReport> {
  let config: AppConfig;
  try {
    config = await load();
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return { passed: false, checks: [setupFailure("configuration", error)] };
    }
    throw error;
  }
  let run: SqlRunner;
  try {
    run = await connect(config);
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return buildReport(config, [setupFailure("connection", error)]);
    }
    throw error;
  }
  return preflight(run, config);
}
